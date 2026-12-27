package platformdb

import (
	"context"
	"encoding/hex"
	"errors"
	"fmt"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/0x2u/keelson/agent/internal/docker"
	"github.com/0x2u/keelson/agent/internal/store"
)

// An upgrade moves every database to a new major version, by copying them into a new volume:
//
//  1. the copy is tried while the instance serves. What the new version refuses shows here, and nothing is interrupted;
//  2. the instance stops. Its data are copied again, from a container only the agent knows, and each table is counted on
//     both sides;
//  3. the record names the new volume, and the instance starts on it.
//
// The old volume is only read. Until step 3 a failure, or a crash of the agent, starts the instance on it again as it was;
// after it, the volume is kept until someone deletes it, and Revert goes back to it.

const (
	// upgradeTarget and upgradeSource are the containers of an upgrade: the new version being filled, and the old data being
	// read while the instance is stopped.
	upgradeTarget = "keelson-postgres-upgrade"
	upgradeSource = Container + asideSuffix

	upgradeTimeout = 24 * time.Hour
	// quietTimeout is how long an upgrade waits for the backups and deployments that run before it gives up.
	quietTimeout = 30 * time.Minute
	undoTimeout  = 90 * time.Second
	stopSeconds  = 60
)

// majors are the versions an instance can be upgraded to.
var majors = []int{14, 15, 16, 17, 18, 19}

// UpgradePhase is where an upgrade is.
type UpgradePhase string

const (
	UpgradePreparing UpgradePhase = "preparing"
	UpgradeTrying    UpgradePhase = "trying"
	UpgradeWaiting   UpgradePhase = "waiting"
	UpgradeCopying   UpgradePhase = "copying"
	UpgradeStarting  UpgradePhase = "starting"
	UpgradeDone      UpgradePhase = "done"
	UpgradeFailed    UpgradePhase = "failed"
)

// Upgrade is how an upgrade goes, or how the last one went.
type Upgrade struct {
	From    int          `json:"from"`
	To      int          `json:"to"`
	TryOnly bool         `json:"try_only,omitempty"`
	Phase   UpgradePhase `json:"phase"`
	// Error is why it failed. The instance then runs on its old data, as before.
	Error     string    `json:"error,omitempty"`
	StartedAt time.Time `json:"started_at"`
	// EndedAt is zero while it runs.
	EndedAt time.Time `json:"ended_at,omitzero"`
	// TrialSeconds is how long the copy took while the instance served: about how long the databases will be away.
	// AwaySeconds is how long they were.
	TrialSeconds int `json:"trial_seconds,omitempty"`
	AwaySeconds  int `json:"away_seconds,omitempty"`
}

// newer are the versions the instance can be upgraded to, the latest first.
func newer(than int) []int {
	out := []int{}
	for _, v := range majors {
		if v > than {
			out = append(out, v)
		}
	}
	slices.Reverse(out)
	return out
}

// StartUpgrade starts moving the instance to a newer major version, and returns once it runs: Status says how it goes. With
// tryOnly it stops after the trial.
func (m *Manager) StartUpgrade(caller context.Context, to int, tryOnly bool) error {
	end, err := m.begin()
	if err != nil {
		return err
	}
	in, password, err := m.upgradable(caller, to)
	if err != nil {
		end()
		return err
	}
	from := m.recorded().Version
	err = m.saveRecord(func(r *record) {
		r.Upgrade = &Upgrade{From: from, To: to, TryOnly: tryOnly, Phase: UpgradePreparing, StartedAt: m.now().UTC()}
	})
	if err != nil {
		end()
		return err
	}
	m.log.Info("upgrading the managed PostgreSQL", "from", from, "to", to, "try_only", tryOnly)
	go func() {
		ctx, cancel := context.WithTimeout(m.ctx, upgradeTimeout)
		defer cancel()
		err := m.upgrade(ctx, in, password, to, tryOnly)
		m.endUpgrade(err, password)
		end()
		if err == nil && !tryOnly {
			// The planner has no statistics of the new data until then. The databases are already served.
			m.analyze(ctx, password)
		}
	}()
	return nil
}

// upgradable checks that the instance can be moved to a version now, and returns it with the superuser's password.
func (m *Manager) upgradable(caller context.Context, to int) (instance, string, error) {
	ctx, cancel := context.WithTimeout(caller, sqlTimeout)
	defer cancel()
	if m.recErr != nil {
		return instance{}, "", m.recErr
	}
	if err := m.settleUpgrade(); err != nil {
		return instance{}, "", err
	}
	r := m.recorded()
	d, err := m.inspect(ctx)
	switch {
	case err != nil:
		return instance{}, "", err
	case d == nil || !d.State.Running || r.Version == 0:
		return instance{}, "", &ConflictError{Msg: "the managed PostgreSQL does not run: it can be upgraded once it does"}
	case !slices.Contains(newer(r.Version), to):
		return instance{}, "", &RequestError{Msg: fmt.Sprintf("PostgreSQL %d cannot be upgraded to %d", r.Version, to)}
	case r.Previous != nil:
		return instance{}, "", &ConflictError{Msg: fmt.Sprintf("the data of PostgreSQL %d are still kept from the last change of version: delete them first", r.Previous.Version)}
	}
	password, err := readSecret(m.superFile())
	if err != nil {
		return instance{}, "", fmt.Errorf("read the superuser password: %w", err)
	}
	return m.instanceOf(d), password, nil
}

func (m *Manager) setPhase(p UpgradePhase) error {
	m.log.Info("upgrade of the managed PostgreSQL", "phase", string(p))
	return m.changeUpgrade(func(u *Upgrade) { u.Phase = p })
}

// changeUpgrade changes a copy: Status hands the pointer out.
func (m *Manager) changeUpgrade(change func(*Upgrade)) error {
	return m.saveRecord(func(r *record) {
		if r.Upgrade == nil {
			return
		}
		u := *r.Upgrade
		change(&u)
		r.Upgrade = &u
	})
}

func (m *Manager) endUpgrade(err error, password string) {
	m.forgetProbe()
	saveErr := m.changeUpgrade(func(u *Upgrade) {
		u.EndedAt = m.now().UTC()
		if u.Phase = UpgradeDone; err != nil {
			u.Phase, u.Error = UpgradeFailed, m.scrub(err.Error(), password)
			if m.ctx.Err() != nil {
				u.Error = interrupted
			}
		}
	})
	if err != nil {
		m.log.Warn("the managed PostgreSQL was not upgraded and runs as before", "err", m.scrub(err.Error(), password))
	} else {
		m.log.Info("the upgrade of the managed PostgreSQL ended")
		if r := m.recorded(); !r.Upgrade.TryOnly {
			m.moved(r.Version)
		}
	}
	if saveErr != nil {
		m.log.Error("could not record how the upgrade of the managed PostgreSQL ended", "err", saveErr)
	}
}

const interrupted = "the agent stopped before the end"

// upgrade is the work of StartUpgrade.
func (m *Manager) upgrade(ctx context.Context, in instance, password string, to int, tryOnly bool) error {
	image := versionImage(to)
	if err := m.ensureImage(ctx, image); err != nil {
		return err
	}
	_, size, err := m.serverInfo(ctx, in.detail.Image, password)
	if err != nil {
		return err
	}

	if err := m.setPhase(UpgradeTrying); err != nil {
		return err
	}
	start := m.now()
	if err := m.tryCopy(ctx, image, password, size); err != nil {
		return err
	}
	trial := seconds(m.now().Sub(start))
	if err := m.changeUpgrade(func(u *Upgrade) { u.TrialSeconds = trial }); err != nil || tryOnly {
		return err
	}

	if err := m.setPhase(UpgradeWaiting); err != nil {
		return err
	}
	if err := m.waitQuiet(ctx); err != nil {
		return err
	}
	if err := m.setPhase(UpgradeCopying); err != nil {
		return err
	}
	away := m.now()
	if err := m.move(ctx, in, image, password, to, size); err != nil {
		return err
	}
	if err := m.changeUpgrade(func(u *Upgrade) { u.AwaySeconds = seconds(m.now().Sub(away)) }); err != nil {
		m.log.Warn("could not record how long the upgrade took", "err", err)
	}
	return nil
}

func seconds(d time.Duration) int { return int((d + time.Second - 1) / time.Second) }

// tryCopy copies the databases of the instance while it serves, and throws the copy away.
func (m *Manager) tryCopy(ctx context.Context, image, password string, size int64) error {
	volume, err := m.newVolume(ctx, image, size)
	defer m.discard(ctx)
	if err != nil {
		return err
	}
	if err := m.fill(ctx, Container, image, volume, password); err != nil {
		return fmt.Errorf("the copy was tried and failed, nothing was interrupted: %w", err)
	}
	return nil
}

// move is the part of an upgrade during which the databases are away. When it fails, the instance runs as before.
func (m *Manager) move(ctx context.Context, in instance, image, password string, to int, size int64) (err error) {
	volume, err := m.newVolume(ctx, image, size)
	if err != nil {
		m.discard(ctx)
		return err
	}
	old := m.recorded()
	defer func() {
		if err == nil {
			return
		}
		undo, cancel := context.WithTimeout(context.WithoutCancel(ctx), undoTimeout)
		defer cancel()
		// ensureInstance removes what is left of the upgrade before it starts the instance on its old data.
		if m.recorded().Version != old.Version {
			if saveErr := m.saveRecord(func(r *record) { r.Version, r.Volume, r.Previous, r.Pending = old.Version, old.Volume, nil, volume }); saveErr != nil {
				err = errors.Join(err, saveErr)
				return
			}
		}
		if _, startErr := m.ensureInstance(undo); startErr != nil {
			err = errors.Join(err, fmt.Errorf("the instance did not start again: %w", startErr))
		}
	}()

	if err := m.eng.Stop(ctx, Container, stopSeconds); err != nil {
		return m.wrapInstance("stop %s: %v", Container, err)
	}
	if err := m.startServer(ctx, upgradeSource, in.detail.Image, old.Volume, password); err != nil {
		return err
	}
	if err := m.fill(ctx, upgradeSource, image, volume, password); err != nil {
		return err
	}
	if err := m.compare(ctx, image, password); err != nil {
		return err
	}
	for _, name := range []string{upgradeTarget, upgradeSource} {
		if err := m.eng.Stop(ctx, name, stopSeconds); err != nil {
			return m.wrapInstance("stop %s: %v", name, err)
		}
		if err := m.eng.RemoveThrowaway(ctx, name); err != nil {
			return m.wrapInstance("remove %s: %v", name, err)
		}
	}
	if err := m.setPhase(UpgradeStarting); err != nil {
		return err
	}
	if err := m.saveRecord(func(r *record) {
		r.Previous = &Previous{Version: old.Version, Volume: old.Volume, SizeBytes: size, LeftAt: m.now().UTC()}
		r.Version, r.Volume, r.Pending = to, volume, ""
	}); err != nil {
		return err
	}
	_, err = m.ensureInstance(ctx)
	return err
}

// waitQuiet waits until no backup, restore or deployment runs: each would fail with the instance away.
func (m *Manager) waitQuiet(ctx context.Context) error {
	deadline := m.now().Add(quietTimeout)
	for {
		what := m.occupied(ctx)
		if what == "" {
			return nil
		}
		if !m.now().Before(deadline) {
			return errors.New(what + " still runs: try again once it ended")
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(m.pollEvery):
		}
	}
}

// occupied names what runs that would fail with the instance away, "" for nothing.
func (m *Manager) occupied(ctx context.Context) string {
	for _, ref := range m.current().managed {
		if m.busy(ref) {
			return "a backup or a restore of " + ref.String()
		}
	}
	if m.deploying(ctx) {
		return "a deployment"
	}
	return ""
}

// newVolume makes the volume an upgrade fills, and checks that the copy has room there.
func (m *Manager) newVolume(ctx context.Context, image string, size int64) (string, error) {
	if err := m.discard(ctx); err != nil {
		return "", err
	}
	name := fmt.Sprintf("%s-%d-%s", Volume, majorOf(image), store.NewID()[:8])
	// Recorded first: a crash right after must not leave a volume nobody knows.
	if err := m.saveRecord(func(r *record) { r.Pending = name }); err != nil {
		return "", err
	}
	if _, err := m.eng.EnsureVolume(ctx, name, map[string]string{m.kind.label(): "true"}); err != nil {
		return "", m.wrapInstance("create the volume of the new version: %v", err)
	}
	lines, err := m.run(ctx, docker.ContainerSpec{Image: image, Cmd: []string{"df", "-Pk", "/target"}, Binds: []string{name + ":/target"}, NetworkMode: "none"}, sqlTimeout)
	if err != nil {
		return "", err
	}
	free, ok := freeOf(lines)
	// The copy is about as large as the original; its journal adds up to a gigabyte.
	if need := size + size/4 + 1<<30; ok && free < need {
		return "", fmt.Errorf("not enough room on the disk: the copy needs %s, and %s are free", gigabytes(need), gigabytes(free))
	}
	return name, nil
}

func gigabytes(n int64) string { return fmt.Sprintf("%.1f GB", float64(n)/1e9) }

// freeOf reads the free bytes in the answer of `df -Pk`.
func freeOf(lines []string) (int64, bool) {
	for i := len(lines) - 1; i >= 0; i-- {
		f := strings.Fields(lines[i])
		if len(f) < 6 {
			continue
		}
		if n, err := strconv.ParseInt(f[3], 10, 64); err == nil {
			return n * 1024, true
		}
	}
	return 0, false
}

// discard removes what an upgrade or an update that is over left: its containers, then the volume it was filling. Two servers on the
// same data would destroy them, so nothing starts the instance while the containers cannot be removed.
func (m *Manager) discard(ctx context.Context) error {
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), undoTimeout)
	defer cancel()
	left := []string{m.kind.aside()}
	if m.kind.upgrades {
		left = append(left, upgradeTarget)
	}
	for _, name := range left {
		if err := m.eng.RemoveThrowaway(ctx, name); err != nil && !docker.IsNotFound(err) {
			return m.wrapInstance("remove %s: %v", name, err)
		}
	}
	r := m.recorded()
	if r.Pending == "" {
		return nil
	}
	if r.Pending != r.Volume && (r.Previous == nil || r.Pending != r.Previous.Volume) {
		if _, err := m.eng.RemoveVolume(ctx, r.Pending); err != nil {
			// The next start of the instance tries again.
			m.log.Warn("could not remove the volume of an upgrade", "volume", r.Pending, "err", err)
			return nil
		}
	}
	return m.saveRecord(func(r *record) { r.Pending = "" })
}

// settleUpgrade ends the record of an upgrade the agent stopped in the middle of. The first operation after a start calls it.
func (m *Manager) settleUpgrade() error {
	if m.settled {
		return nil
	}
	m.settled = true
	r := m.recorded()
	if r.Upgrade == nil || !r.Upgrade.EndedAt.IsZero() {
		return nil
	}
	if r.Version == r.Upgrade.To {
		m.moved(r.Version)
	}
	return m.changeUpgrade(func(u *Upgrade) {
		u.EndedAt = m.now().UTC()
		if u.Phase = UpgradeDone; r.Version != u.To {
			u.Phase, u.Error = UpgradeFailed, interrupted
		}
	})
}

// startServer runs a server for the agent alone: on a volume, published nowhere, under a name no service knows.
func (m *Manager) startServer(ctx context.Context, name, image, volume, password string) error {
	spec := m.serverSpec(name, image, volume, m.settings().Memory.Bytes())
	spec.Labels = map[string]string{jobLabel: "true", m.kind.adminLabel(): "true"}
	spec.RestartPolicy = "no"
	spec.Healthcheck.Interval = time.Second
	// The volume is thrown away if anything fails before a clean stop writes it all.
	spec.Cmd = append(spec.Cmd, "-c", "synchronous_commit=off")
	if err := m.createServer(ctx, spec, password); err != nil {
		return err
	}
	return m.waitHealthy(ctx, name)
}

// Each script pipes the client of the new version, which reads an older server, into the new server. The first error stops
// it, on either side.
const (
	copyRoles = `set -eo pipefail
pg_dumpall -h "$FROM_HOST" -U ` + Superuser + ` --no-password --roles-only | grep -v '^CREATE ROLE ` + Superuser + `;$' | ` + intoTarget
	copyDatabase = `set -eo pipefail
pg_dump -h "$FROM_HOST" -U ` + Superuser + ` --no-password --create -d "$FROM_DB" | ` + intoTarget
	// The database "postgres" exists in every new server.
	copyPostgres = `set -eo pipefail
pg_dump -h "$FROM_HOST" -U ` + Superuser + ` --no-password -d postgres | ` + intoTarget
	intoTarget = `psql -h ` + upgradeTarget + ` -U ` + Superuser + ` -d postgres --no-password -X -q -v ON_ERROR_STOP=1 -o /dev/null`
)

// fill starts the new version on an empty volume and copies every role and database of a server into it.
func (m *Manager) fill(ctx context.Context, from, image, volume, password string) error {
	if err := m.startServer(ctx, upgradeTarget, image, volume, password); err != nil {
		return err
	}
	pipe := func(script, db string) error {
		_, err := m.run(ctx, docker.ContainerSpec{
			Image: image, Cmd: []string{"sh", "-c", script}, NetworkMode: Network,
			Env: []string{"PGCONNECT_TIMEOUT=10", "PGPASSWORD=" + password, "FROM_HOST=" + from, "FROM_DB=" + db},
		}, upgradeTimeout, password)
		return err
	}
	if err := pipe(copyRoles, ""); err != nil {
		return fmt.Errorf("copy the users: %w", err)
	}
	if err := pipe(copyPostgres, ""); err != nil {
		return fmt.Errorf("copy the database postgres: %w", err)
	}
	names, err := m.databaseNames(ctx, from, image, password)
	if err != nil {
		return err
	}
	for _, name := range names {
		if err := pipe(copyDatabase, conninfo(name)); err != nil {
			return fmt.Errorf("copy the database %s: %w", name, err)
		}
	}
	return nil
}

// conninfo names a database to a client: a bare name with "=" in it would be read as more than a name.
func conninfo(name string) string {
	return "dbname='" + strings.NewReplacer(`\`, `\\`, `'`, `\'`).Replace(name) + "'"
}

// databaseNames are the databases of a server besides "postgres" and the templates.
func (m *Manager) databaseNames(ctx context.Context, host, image, password string) ([]string, error) {
	lines, err := m.query(ctx, host, image, password, "dbname=postgres", sqlTimeout,
		`SELECT encode(convert_to(datname, 'UTF8'), 'hex') FROM pg_database WHERE NOT datistemplate AND datname <> 'postgres' ORDER BY datname`)
	if err != nil {
		return nil, err
	}
	out := make([]string, 0, len(lines))
	for _, l := range lines {
		raw, err := hex.DecodeString(l)
		if err != nil {
			return nil, errors.New("the list of databases could not be read")
		}
		out = append(out, string(raw))
	}
	return out, nil
}

// countRows lists every table of a database with its rows.
const countRows = `SELECT quote_ident(n.nspname) || '.' || quote_ident(c.relname) || ' ' ||
(xpath('/row/n/text()', query_to_xml(format('SELECT count(*) AS n FROM ONLY %I.%I', n.nspname, c.relname), false, true, '')))[1]::text
FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE c.relkind = 'r' AND n.nspname !~ '^pg_' AND n.nspname <> 'information_schema'`

// compare checks that the copy has the databases, the tables and the rows of the original, which nobody writes to any more.
func (m *Manager) compare(ctx context.Context, image, password string) error {
	want, err := m.databaseNames(ctx, upgradeSource, image, password)
	if err != nil {
		return err
	}
	got, err := m.databaseNames(ctx, upgradeTarget, image, password)
	if err != nil {
		return err
	}
	slices.Sort(want)
	slices.Sort(got)
	if !slices.Equal(want, got) {
		return errors.New("the copy does not have the same databases")
	}
	for _, name := range append(want, "postgres") {
		var rows [2][]string
		for i, host := range []string{upgradeSource, upgradeTarget} {
			if rows[i], err = m.query(ctx, host, image, password, conninfo(name), upgradeTimeout, countRows); err != nil {
				return fmt.Errorf("count the rows of %s: %w", name, err)
			}
			slices.Sort(rows[i])
		}
		if !slices.Equal(rows[0], rows[1]) {
			return fmt.Errorf("the copy of %s does not have the same rows", name)
		}
	}
	return nil
}

// analyze gathers the statistics the planner chooses its plans with. A failure is no harm: PostgreSQL does it by itself later.
func (m *Manager) analyze(ctx context.Context, password string) {
	_, err := m.run(ctx, docker.ContainerSpec{
		Image: versionImage(m.Major()), Cmd: []string{"vacuumdb", "-h", Container, "-U", Superuser, "--no-password", "--all", "--analyze-only", "--quiet"},
		NetworkMode: Network, Env: []string{"PGCONNECT_TIMEOUT=10", "PGPASSWORD=" + password},
	}, upgradeTimeout, password)
	if err != nil {
		m.log.Warn("could not analyze the upgraded databases; PostgreSQL will do it by itself", "err", err)
	}
}

// Revert puts the instance back on the data from before the last change of version. What was written since stays in the
// data it leaves, which are kept in their turn. The version is the one to go back to, as the caller knows it.
func (m *Manager) Revert(caller context.Context, version int) error {
	end, err := m.beginWhenFree(caller)
	if err != nil {
		return err
	}
	defer end()
	ctx, cancel := m.opContext()
	defer cancel()
	if m.recErr != nil {
		return m.recErr
	}
	old := m.recorded()
	if old.Previous == nil || old.Previous.Version != version {
		return &ConflictError{Msg: fmt.Sprintf("no data of PostgreSQL %d are kept", version)}
	}
	for _, ref := range m.current().managed {
		if m.busy(ref) {
			return &ConflictError{Msg: "a backup or a restore of " + ref.String() + " is running: wait for it to end"}
		}
	}
	back := *old.Previous
	exists, err := m.eng.VolumeExists(ctx, back.Volume)
	if err != nil {
		return err
	}
	if !exists {
		return &ConflictError{Msg: "the volume " + back.Volume + " does not exist any more"}
	}
	if err := m.ensureImage(ctx, versionImage(back.Version)); err != nil {
		return err
	}
	err = m.saveRecord(func(r *record) {
		r.Previous = &Previous{Version: old.Version, Volume: old.Volume, SizeBytes: back.SizeBytes, LeftAt: m.now().UTC()}
		r.Version, r.Volume, r.Upgrade = back.Version, back.Volume, nil
	})
	if err != nil {
		return err
	}
	m.forgetProbe()
	if _, err := m.ensureInstance(ctx); err != nil {
		if saveErr := m.saveRecord(func(r *record) { *r = old }); saveErr != nil {
			return errors.Join(err, saveErr)
		}
		undo, cancel := context.WithTimeout(context.WithoutCancel(ctx), undoTimeout)
		defer cancel()
		if _, startErr := m.ensureInstance(undo); startErr != nil {
			return errors.Join(err, fmt.Errorf("the instance did not start again: %w", startErr))
		}
		return err
	}
	m.log.Info("the managed PostgreSQL is back on its data from before", "from", old.Version, "to", back.Version)
	m.moved(back.Version)
	return nil
}

// DropPrevious deletes the data kept from before the last change of version.
func (m *Manager) DropPrevious(caller context.Context) error {
	end, err := m.beginWhenFree(caller)
	if err != nil {
		return err
	}
	defer end()
	ctx, cancel := m.opContext()
	defer cancel()
	if m.recErr != nil {
		return m.recErr
	}
	r := m.recorded()
	if r.Previous == nil {
		return nil
	}
	if r.Previous.Volume == r.Volume {
		return &ConflictError{Msg: "the instance uses these data"}
	}
	if _, err := m.eng.RemoveVolume(ctx, r.Previous.Volume); err != nil {
		return m.wrapInstance("remove the volume %s: %v", r.Previous.Volume, err)
	}
	m.log.Info("deleted the data of the managed PostgreSQL from before its upgrade", "volume", r.Previous.Volume)
	return m.saveRecord(func(r *record) { r.Previous = nil })
}
