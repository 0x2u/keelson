package platformdb

import (
	"context"
	"crypto/sha1"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"regexp"
	"strings"

	"github.com/0x2u/keelson/agent/internal/docker"
	"github.com/0x2u/keelson/agent/internal/model"
	"github.com/0x2u/keelson/agent/internal/secrets"
)

// MySQLImage is the image of the instance and of every client of it: the release with long-term support.
const MySQLImage = "mysql:8.4"

// maxMySQLUserLen is the longest name MySQL takes for a user; that of a database is 64.
const maxMySQLUserLen = 32

// MySQL is the platform's MySQL.
//
// Its users log in with mysql_native_password: the drivers that came before MySQL 8 know no other way, and the newer ones
// ask for TLS or for the server's key before they use what replaced it. The passwords are 32 random bytes, so that how fast
// the hash is does not matter.
var MySQL = &Kind{
	Engine: "mysql", Name: "MySQL", Container: "keelson-mysql", Volume: "keelson-mysql-data", Port: 3306, Scheme: "mysql",
	superuser: "root",
	settings:  (*model.Server).MySQLSettings, image: func(int) string { return MySQLImage }, User: mysqlUser,
	uid: 999, data: "/var/lib/mysql", args: mysqlArgs,
	env:        []string{"MYSQL_ROOT_PASSWORD_FILE=" + superSecretDir + "/" + superSecretName},
	health:     "mysqladmin ping --silent -h 127.0.0.1",
	createRole: (*Manager).createMySQLUser, setPassword: (*Manager).setMySQLPassword,
	createDatabase: (*Manager).createMySQLDatabase, dropDatabases: (*Manager).dropMySQLDatabases, serverInfo: (*Manager).mysqlInfo,
}

// mysqlArgs are the settings the server starts with, sized from the container's memory cap. The performance schema takes
// more memory than the databases of a small server, and the binary log is for replicas: there is none.
func mysqlArgs(memory int64) []string {
	pool := min(max(memory/(1<<20)/4, 64), 4096)
	return []string{
		"mysqld",
		"--mysql-native-password=ON",
		"--performance-schema=OFF",
		"--skip-log-bin",
		"--skip-name-resolve",
		"--mysqlx=OFF",
		"--max-connections=100",
		"--max-allowed-packet=64M",
		fmt.Sprintf("--innodb-buffer-pool-size=%dM", pool),
	}
}

// mysqlUser is the user of a database: its identifier, cut like Identifier does when MySQL would refuse its length.
func mysqlUser(identifier string) string {
	if len(identifier) <= maxMySQLUserLen {
		return identifier
	}
	sum := sha256.Sum256([]byte(identifier))
	return identifier[:maxMySQLUserLen-9] + "_" + hex.EncodeToString(sum[:4])
}

// nativeHash is what MySQL stores for a password under mysql_native_password: the statement carries it in place of the
// password.
func nativeHash(password string) string {
	once := sha1.Sum([]byte(password))
	twice := sha1.Sum(once[:])
	return "*" + strings.ToUpper(hex.EncodeToString(twice[:]))
}

// Names are validated long before they reach SQL (see ident): the quotes are a second line of defence.
func backtick(s string) string { return "`" + strings.ReplaceAll(s, "`", "``") + "`" }
func mysqlLiteral(s string) string {
	return "'" + strings.NewReplacer(`\`, `\\`, "'", "''").Replace(s) + "'"
}
func account(user string) string { return mysqlLiteral(user) + "@'%'" }

// schemaPattern is a database as GRANT names it: there, _ and % stand for other characters unless they are escaped.
func schemaPattern(name string) string {
	return backtick(strings.NewReplacer("_", `\_`, "%", `\%`).Replace(name))
}

// mysql runs statements as the superuser with the client of the instance's image, and returns the lines of the answers.
func (m *Manager) mysql(ctx context.Context, image, superPassword string, statements ...string) ([]string, error) {
	return m.run(ctx, docker.ContainerSpec{
		Image: image, Env: []string{"MYSQL_PWD=" + superPassword}, NetworkMode: Network,
		Cmd: []string{"mysql", "-h", m.kind.Container, "-u", m.kind.superuser, "--connect-timeout=10", "--default-character-set=utf8mb4", "-N", "-B", "-e", strings.Join(statements, "; ")},
	}, sqlTimeout, superPassword)
}

func (m *Manager) createMySQLUser(ctx context.Context, image, superPassword, name, password string) error {
	hash := nativeHash(password)
	_, err := m.mysql(ctx, image, superPassword,
		fmt.Sprintf("CREATE USER IF NOT EXISTS %s IDENTIFIED WITH mysql_native_password AS '%s'", account(mysqlUser(name)), hash),
		fmt.Sprintf("ALTER USER %s IDENTIFIED WITH mysql_native_password AS '%s'", account(mysqlUser(name)), hash))
	return m.noSecret(err, password, hash)
}

func (m *Manager) setMySQLPassword(ctx context.Context, image, superPassword, name, password string) error {
	hash := nativeHash(password)
	_, err := m.mysql(ctx, image, superPassword,
		fmt.Sprintf("ALTER USER %s IDENTIFIED WITH mysql_native_password AS '%s'", account(mysqlUser(name)), hash))
	return m.noSecret(err, password, hash)
}

// createMySQLDatabase creates the database, unless it exists, and gives its user every right on it and on nothing else.
func (m *Manager) createMySQLDatabase(ctx context.Context, image, superPassword, name string) error {
	_, err := m.mysql(ctx, image, superPassword,
		fmt.Sprintf("CREATE DATABASE IF NOT EXISTS %s CHARACTER SET utf8mb4", backtick(name)),
		fmt.Sprintf("GRANT ALL PRIVILEGES ON %s.* TO %s", schemaPattern(name), account(mysqlUser(name))))
	return err
}

// databasesOf are the databases a user has rights on: its own, and those made for it (CreateDatabase).
func (m *Manager) databasesOf(ctx context.Context, image, superPassword, name string) ([]string, error) {
	// The names come hex-encoded, as GRANT wrote them.
	lines, err := m.mysql(ctx, image, superPassword, fmt.Sprintf(
		"SELECT DISTINCT HEX(TABLE_SCHEMA) FROM information_schema.SCHEMA_PRIVILEGES WHERE GRANTEE = %s ORDER BY 1", mysqlLiteral(account(mysqlUser(name)))))
	if err != nil {
		return nil, err
	}
	var out []string
	for _, l := range lines {
		if l = strings.TrimSpace(l); l == "" {
			continue
		}
		raw, err := hex.DecodeString(l)
		if err != nil {
			return nil, fmt.Errorf("the list of databases of user %s could not be read", name)
		}
		out = append(out, strings.ReplaceAll(string(raw), `\`, ""))
	}
	return out, nil
}

func (m *Manager) dropMySQLDatabases(ctx context.Context, image, superPassword, name string) error {
	names, err := m.databasesOf(ctx, image, superPassword, name)
	if err != nil {
		return err
	}
	var statements []string
	for _, n := range names {
		statements = append(statements, "DROP DATABASE IF EXISTS "+backtick(n))
	}
	_, err = m.mysql(ctx, image, superPassword, append(statements, "DROP USER IF EXISTS "+account(mysqlUser(name)))...)
	return err
}

func (m *Manager) mysqlInfo(ctx context.Context, image, superPassword string) (version string, size int64, err error) {
	lines, err := m.mysql(ctx, image, superPassword, "SELECT CONCAT(VERSION(), '|', (SELECT COALESCE(SUM(DATA_LENGTH + INDEX_LENGTH), 0) FROM information_schema.TABLES))")
	if err != nil {
		return "", 0, err
	}
	return readInfo(lines)
}

// ErrDatabaseExists: the database a restore would create is there already.
var ErrDatabaseExists = errors.New("the database already exists")

var extraDatabase = regexp.MustCompile(`^[A-Za-z_][A-Za-z0-9_]{0,62}$`)

// CreateDatabase makes one more database for the user of a declared one, empty: what a restore, or its test, writes into. In
// MySQL a user cannot make a database it has no right on yet, where the role of a PostgreSQL database can.
func (m *Manager) CreateDatabase(caller context.Context, ref model.Ref, name string) error {
	return m.extra(caller, ref, name, func(ctx context.Context, image, superPassword, id string) error {
		_, err := m.mysql(ctx, image, superPassword, fmt.Sprintf("CREATE DATABASE %s CHARACTER SET utf8mb4", backtick(name)))
		if err != nil {
			var se *ServerError
			if errors.As(err, &se) && strings.Contains(se.Err.Error(), "database exists") {
				return ErrDatabaseExists
			}
			return err
		}
		_, err = m.mysql(ctx, image, superPassword, fmt.Sprintf("GRANT ALL PRIVILEGES ON %s.* TO %s", schemaPattern(name), account(mysqlUser(id))))
		return err
	})
}

// DropDatabase drops a database CreateDatabase made, and the right on it. One that is not the user's is left alone.
func (m *Manager) DropDatabase(caller context.Context, ref model.Ref, name string) error {
	return m.extra(caller, ref, name, func(ctx context.Context, image, superPassword, id string) error {
		names, err := m.databasesOf(ctx, image, superPassword, id)
		if err != nil {
			return err
		}
		for _, n := range names {
			if n == name {
				_, err := m.mysql(ctx, image, superPassword, "DROP DATABASE IF EXISTS "+backtick(name),
					fmt.Sprintf("REVOKE ALL PRIVILEGES ON %s.* FROM %s", schemaPattern(name), account(mysqlUser(id))))
				return err
			}
		}
		return nil
	})
}

// extra runs what changes a database of a user that is not its own.
func (m *Manager) extra(caller context.Context, ref model.Ref, name string, change func(ctx context.Context, image, superPassword, id string) error) error {
	id, err := m.declared(ref)
	if err != nil {
		return err
	}
	// The identifiers have a dash: a name that passes is nobody's own database.
	if !extraDatabase.MatchString(name) {
		return &RequestError{Msg: fmt.Sprintf("%q is not a name for a database: letters, digits and _ only", name)}
	}
	end, err := m.beginWhenFree(caller)
	if err != nil {
		return err
	}
	defer end()
	ctx, cancel := m.opContext()
	defer cancel()
	in, superPassword, err := m.ready(ctx)
	if err != nil {
		return err
	}
	return change(ctx, in.detail.Image, superPassword, id)
}

// accessOf is how a service reaches the database called id.
func (m *Manager) accessOf(id, password string) Access {
	return Access{Host: m.kind.Container, Port: m.kind.Port, Network: Network, Database: id, User: m.kind.User(id), Password: secrets.NewValue(password, secrets.Scope{}, m.now()), Major: m.Major()}
}
