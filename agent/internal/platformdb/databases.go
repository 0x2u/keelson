package platformdb

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"strings"

	"github.com/0x2u/keelson/agent/internal/model"
	"github.com/0x2u/keelson/agent/internal/secrets"
)

// maxIdentifierLen is the longest name PostgreSQL keeps for a database or a role; it cuts a longer one without saying so.
const maxIdentifierLen = 63

// Identifier is the name of the database and of the role of a managed database service. It is the reference's Base:
// "project-service" in production, "project-service-env" in another environment, which the model keeps unique per server.
// It is made of lowercase letters, digits, '-' and '_' and starts with a letter or a digit, so it is a valid PostgreSQL
// name once quoted (every SQL statement of this package quotes it) and safe as a command-line argument and a file name.
// A name longer than PostgreSQL's 63 bytes is cut to 54 and given "_" and 8 hex digits of its hash, so two
// long names never become the same. A name PostgreSQL reserves (a role cannot start with "pg_") is refused.
func Identifier(ref model.Ref) (string, error) {
	id := ref.Base()
	if len(id) > maxIdentifierLen {
		sum := sha256.Sum256([]byte(id))
		id = id[:maxIdentifierLen-9] + "_" + hex.EncodeToString(sum[:4])
	}
	if strings.HasPrefix(id, "pg_") {
		return "", &RequestError{Msg: fmt.Sprintf("%s would be named %q, which PostgreSQL reserves: rename the project or the service", ref, id)}
	}
	return id, nil
}

// Access is how the databases package reaches a managed database from a throwaway container: the instance's name on its
// Docker network, the role and database of the service, and the role's password.
type Access struct {
	Host     string
	Port     int
	Network  string
	Database string
	User     string
	Password secrets.Value
	// Major is the version of the server.
	Major int
}

// declared returns the identifier of a managed database the projects declare, or that a preview has of its own.
func (m *Manager) declared(ref model.Ref) (string, error) {
	st := m.current()
	if st.byRef[ref] {
		return Identifier(ref)
	}
	if _, preview := model.ParsePreviewEnv(ref.Env); !preview || !st.previews[model.Of(ref.Project, ref.Service, "")] {
		return "", ErrUnknownDatabase
	}
	return m.unshared(ref)
}

// unshared is the identifier of ref, refused when a declared database has the same one: a preview must neither reach the
// data of another database nor drop it.
func (m *Manager) unshared(ref model.Ref) (string, error) {
	id, err := Identifier(ref)
	if err != nil {
		return "", err
	}
	for other := range m.current().byRef {
		if other == ref {
			continue
		}
		if taken, err := Identifier(other); err == nil && taken == id {
			return "", &ConflictError{Msg: fmt.Sprintf("%s would be named %q, which is the database of %s", ref, id, other)}
		}
	}
	return id, nil
}

// password reads the password of a role, ErrNotProvisioned when Ensure has not made it yet.
func (m *Manager) password(identifier string) (string, error) {
	pw, err := readSecret(m.roleFile(identifier))
	if errors.Is(err, fs.ErrNotExist) {
		return "", ErrNotProvisioned
	}
	if err != nil {
		return "", fmt.Errorf("read the password of %s: %w", identifier, err)
	}
	return pw, nil
}

// Access says how a declared managed database is reached. It reads the password file now, so a rotated password is used
// by the next run, and starts nothing.
func (m *Manager) Access(ref model.Ref) (Access, error) {
	id, err := m.declared(ref)
	if err != nil {
		return Access{}, err
	}
	pw, err := m.password(id)
	if err != nil {
		return Access{}, err
	}
	return m.accessOf(id, pw), nil
}

// URL is the connection URL of a declared managed database for a service on a Docker network (`uses: [{database: db, env:
// DATABASE_URL}]`): the instance is reached by the name of its container on the keelson network, which the service joins.
// The password is the one of the file under the data directory, percent-encoded; it is in no project file.
func (m *Manager) URL(ref model.Ref) (string, error) {
	id, err := m.declared(ref)
	if err != nil {
		return "", err
	}
	pw, err := m.password(id)
	if err != nil {
		return "", err
	}
	return connectionURL(m.kind.Scheme, m.kind.Container, m.kind.Port, m.kind.User(id), pw, id), nil
}

// HostURL is URL for a service on the host network: the instance is reached on loopback, through the port it is
// published on. It asks the engine for that port, since a container that exists keeps the settings it was created with.
func (m *Manager) HostURL(ctx context.Context, ref model.Ref) (string, error) {
	id, err := m.declared(ref)
	if err != nil {
		return "", err
	}
	pw, err := m.password(id)
	if err != nil {
		return "", err
	}
	d, err := m.inspect(ctx)
	if err != nil {
		return "", err
	}
	if d == nil {
		return "", &InstanceError{Msg: "the " + m.title() + " does not exist"}
	}
	port := m.instanceOf(d).hostPort
	if port == 0 {
		return "", &InstanceError{Msg: "the instance is not published on a loopback port, which a service on the host network needs"}
	}
	return connectionURL(m.kind.Scheme, "127.0.0.1", port, m.kind.User(id), pw, id), nil
}

// Ensure makes the role and the database of a declared managed database exist, bringing the instance up first, and
// returns how to reach it. The order is the order in which a crash does the least harm, and every step can be repeated:
// the instance, the password file, the role and the database. A request repeated after a crash finishes what the first
// started. The caller's context bounds the wait for the operation in progress; the work itself runs under the agent's: a
// caller that goes away must not leave a role made and a database not.
func (m *Manager) Ensure(caller context.Context, ref model.Ref) (Access, error) {
	id, err := m.declared(ref)
	if err != nil {
		return Access{}, err
	}
	end, err := m.beginWhenFree(caller)
	if err != nil {
		return Access{}, err
	}
	defer end()
	ctx, cancel := m.opContext()
	defer cancel()

	in, superPassword, err := m.ready(ctx)
	if err != nil {
		return Access{}, err
	}
	// The password is written before the role exists: a crash after the role was made must never lose it.
	password, err := readSecret(m.roleFile(id))
	if err != nil {
		if !errors.Is(err, os.ErrNotExist) {
			return Access{}, fmt.Errorf("read the password of %s: %w", id, err)
		}
		if password, err = generatePassword(); err != nil {
			return Access{}, err
		}
		if err := writeSecret(m.roleFile(id), password); err != nil {
			return Access{}, fmt.Errorf("store the password of %s: %w", id, err)
		}
	}
	image := in.detail.Image
	if err := m.kind.createRole(m, ctx, image, superPassword, id, password); err != nil {
		return Access{}, m.fail("create the role of "+id, err, password, superPassword)
	}
	if err := m.kind.createDatabase(m, ctx, image, superPassword, id); err != nil {
		return Access{}, m.fail("create the database "+id, err, password, superPassword)
	}
	m.forgetProbe()
	m.log.Info("managed database ready", "database", ref.String(), "name", id)
	return m.accessOf(id, password), nil
}

// ready brings the instance up and returns it with the superuser's password.
func (m *Manager) ready(ctx context.Context) (instance, string, error) {
	in, err := m.ensureInstance(ctx)
	if err != nil {
		return instance{}, "", err
	}
	pw, err := readSecret(m.superFile())
	if err != nil {
		return instance{}, "", fmt.Errorf("read the superuser password: %w", err)
	}
	return in, pw, nil
}

// fail turns an error of a command run against the server into one the log can hold.
func (m *Manager) fail(what string, err error, secrets ...string) error {
	if errors.Is(err, context.Canceled) || errors.Is(err, context.DeadlineExceeded) {
		return err
	}
	return fmt.Errorf("%s: %w", what, m.noSecret(err, secrets...))
}

// Manages says the reference is a database declared on this server for the instance to hold.
func (m *Manager) Manages(ref model.Ref) bool {
	_, err := m.declared(ref)
	return err == nil
}

// Holds says a database was made for the reference and not dropped since, whether or not it is still declared.
func (m *Manager) Holds(ref model.Ref) bool {
	id, err := Identifier(ref)
	if err != nil {
		return false
	}
	_, err = os.Stat(m.roleFile(id))
	return err == nil
}

// Drop drops the database and the role of a managed database service (and any database the role made, such as a restore
// into a new one) and removes the password file. The backups are not touched. It is called for the database of a preview
// that goes away: the reference need not be declared any more, and a name another declared database has is refused. The
// password file goes last, so a request repeated after a crash finds it and finishes the job. The caller's context bounds
// the wait for the operation in progress.
func (m *Manager) Drop(caller context.Context, ref model.Ref) error {
	id, err := m.unshared(ref)
	if err != nil {
		return err
	}
	end, err := m.beginWhenFree(caller)
	if err != nil {
		return err
	}
	defer end()
	ctx, cancel := m.opContext()
	defer cancel()

	if m.busy(ref) {
		return &ConflictError{Msg: "a backup or a restore of " + ref.String() + " is running: wait for it to end"}
	}
	d, err := m.inspect(ctx)
	if err != nil {
		return err
	}
	if d != nil {
		in, superPassword, err := m.ready(ctx)
		if err != nil {
			return err
		}
		if err := m.kind.dropDatabases(m, ctx, in.detail.Image, superPassword, id); err != nil {
			return m.fail("drop the database "+id, err, superPassword)
		}
	} else {
		m.log.Warn("the "+m.title()+" does not exist: nothing to drop on the server", "database", ref.String())
	}
	if err := os.Remove(m.roleFile(id)); err != nil && !errors.Is(err, os.ErrNotExist) {
		return fmt.Errorf("remove the password file of %s: %w", id, err)
	}
	m.forgetProbe()
	m.log.Info("managed database dropped", "database", ref.String(), "name", id)
	return nil
}

// RotatePassword gives the role of a declared managed database a new password. The services that use it keep their old
// connections until they close and cannot open new ones until they are redeployed with the new URL: redeploy at once.
func (m *Manager) RotatePassword(_ context.Context, ref model.Ref) error {
	id, err := m.declared(ref)
	if err != nil {
		return err
	}
	end, err := m.begin()
	if err != nil {
		return err
	}
	defer end()
	ctx, cancel := m.opContext()
	defer cancel()

	if m.busy(ref) {
		// A backup or restore authenticates again at every step, with the password it read at its start.
		return &ConflictError{Msg: "a backup or a restore of " + ref.String() + " is running: wait for it to end"}
	}
	in, superPassword, err := m.ready(ctx)
	if err != nil {
		return err
	}
	password, err := generatePassword()
	if err != nil {
		return err
	}
	// The file first: the backups read it, and a rotation that stops half way must leave them able to log in once the
	// rotation is repeated, not before the role has changed.
	if err := writeSecret(m.roleFile(id), password); err != nil {
		return fmt.Errorf("store the password of %s: %w", id, err)
	}
	if err := m.kind.setPassword(m, ctx, in.detail.Image, superPassword, id, password); err != nil {
		return m.fail("change the password of "+id, err, password, superPassword)
	}
	m.log.Info("managed database password rotated", "database", ref.String(), "name", id)
	return nil
}

// forgetProbe drops the remembered size: it is no longer what the server holds.
func (m *Manager) forgetProbe() {
	m.mu.Lock()
	m.probe = nil
	m.mu.Unlock()
}
