package databases

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"github.com/0x2u/keelson/agent/internal/apitypes"
	"github.com/0x2u/keelson/agent/internal/model"
	"github.com/0x2u/keelson/agent/internal/notify"
)

// The copies of a dashboard's own data. A dashboard has no destination and no key of its own: it hands its copy to a server
// it manages, which encrypts it to the keys of platform.backups and stores it with its other backups.
const (
	// dashboardPrefix holds the copies of dashboards in a destination; like serverPrefix, no database can be named so.
	dashboardPrefix = "_dashboard/"
	dashboardSuffix = ".db.gz.age"
	// dashboardBackupTimeout bounds storing one copy.
	dashboardBackupTimeout = 10 * time.Minute
	// maxDashboardKeep is how many copies of a dashboard may be asked to stay.
	maxDashboardKeep = 365
)

// dashboardKey is where a copy taken at t is stored: "_dashboard/<name>-<YYYYMMDDTHHMMSSZ>.db.gz.age".
func dashboardKey(name string, t time.Time) string {
	return dashboardPrefix + name + "-" + t.UTC().Format(keyTimeLayout) + dashboardSuffix
}

// isDashboardKey says a key is a copy of the dashboard of that name.
func isDashboardKey(key, name string) bool {
	stamp, ok := strings.CutPrefix(key, dashboardPrefix+name+"-")
	if !ok {
		return false
	}
	if stamp, ok = strings.CutSuffix(stamp, dashboardSuffix); !ok {
		return false
	}
	_, err := time.Parse(keyTimeLayout, stamp)
	return err == nil
}

// StoreDashboardBackup reads the copy of a dashboard's data, checks it against its digest, encrypts it and stores it, then
// deletes the oldest copies of that dashboard beyond keep. The channels of this server are told when it cannot be stored,
// once a day while that lasts, and when it can again.
func (s *Service) StoreDashboardBackup(ctx context.Context, p apitypes.DashboardBackupParams, body io.Reader) (apitypes.DashboardBackup, error) {
	s.mu.Lock()
	if s.closed {
		s.mu.Unlock()
		return apitypes.DashboardBackup{}, ErrShuttingDown
	}
	s.wg.Add(1)
	s.mu.Unlock()
	defer s.wg.Done()
	ctx, cancel := context.WithTimeout(ctx, dashboardBackupTimeout)
	defer cancel()
	defer context.AfterFunc(s.ctx, cancel)()

	dir, cleanup, err := s.stage()
	if err != nil {
		return apitypes.DashboardBackup{}, err
	}
	defer cleanup()
	// The body is read before anything is refused: a client that still sends would not see why it was.
	plain, encrypted := filepath.Join(dir, "dashboard"), filepath.Join(dir, "dashboard.age")
	digest, err := receive(plain, body)
	switch {
	case err != nil:
		return apitypes.DashboardBackup{}, err
	case digest != p.SHA256:
		return apitypes.DashboardBackup{}, &RequestError{"the body does not match the sha256 announced"}
	case !model.ValidName(p.Name):
		return apitypes.DashboardBackup{}, &RequestError{"name is lower-case letters, digits, - and _, 63 at most"}
	case p.Keep < 1 || p.Keep > maxDashboardKeep:
		return apitypes.DashboardBackup{}, &RequestError{fmt.Sprintf("keep is between 1 and %d", maxDashboardKeep)}
	}
	_, plan := s.serverPlan()
	if len(plan.Recipients) == 0 {
		return apitypes.DashboardBackup{}, &RequestError{"this server has no key to encrypt backups with: add an age public key to platform.backups.recipients"}
	}
	out, err := s.storeDashboardCopy(ctx, plan, p, plain, encrypted)
	s.tellDashboardBackup(p.Name, err)
	return out, err
}

func (s *Service) storeDashboardCopy(ctx context.Context, plan model.BackupDefaults, p apitypes.DashboardBackupParams, plain, encrypted string) (apitypes.DashboardBackup, error) {
	out := apitypes.DashboardBackup{Destinations: []string{}}
	for _, d := range s.destinations(&model.Backups{Destinations: plan.Destinations}) {
		out.Destinations = append(out.Destinations, describe(d))
		out.OffServer = out.OffServer || d.Connection != ""
	}
	dests, err := s.serverDests(plan)
	if err != nil {
		return out, classify(ErrDestination, err)
	}
	if out.SizeBytes, err = encryptFile(plain, encrypted, plan.Recipients); err != nil {
		return out, fmt.Errorf("encrypt: %w", err)
	}
	if err := os.Remove(plain); err != nil {
		return out, err
	}
	if out.Key, err = putNew(ctx, dests, func(t time.Time) string { return dashboardKey(p.Name, t) }, s.now().UTC(), encrypted, func(string) {}); err != nil {
		return out, classify(ErrDestination, fmt.Errorf("store %s: %w", out.Key, err))
	}
	for _, d := range dests {
		s.pruneDashboardCopies(ctx, d, p.Name, out.Key, p.Keep)
	}
	return out, nil
}

// pruneDashboardCopies deletes the oldest copies of this dashboard beyond keep, never the one just made. A failure is
// logged: the copy is good.
func (s *Service) pruneDashboardCopies(ctx context.Context, d namedDest, name, fresh string, keep int) {
	objects, err := d.dest.List(ctx, dashboardPrefix)
	if err != nil {
		s.log.Warn("could not list the copies of the dashboard to delete the old ones", "destination", d.name, "err", err)
		return
	}
	var keys []string
	for _, o := range objects {
		if isDashboardKey(o.Key, name) {
			keys = append(keys, o.Key)
		}
	}
	// The time in a key sorts as text.
	slices.Sort(keys)
	slices.Reverse(keys)
	for i, key := range keys {
		if i < keep || key == fresh {
			continue
		}
		if err := d.dest.Delete(ctx, key); err != nil {
			s.log.Warn("could not delete an old copy of the dashboard", "destination", d.name, "key", key, "err", err)
		}
	}
}

func (s *Service) tellDashboardBackup(name string, err error) {
	now := s.now()
	s.mu.Lock()
	since, told := s.dashboardAlerted[name]
	var ev *notify.Event
	switch {
	case err == nil && told:
		delete(s.dashboardAlerted, name)
		ev = &notify.Event{Type: notify.EventJobRecovered, Severity: notify.SeverityInfo, Title: "the backup of the dashboard is working again"}
	case err != nil && (!told || now.Sub(since) >= serverRealert):
		if s.dashboardAlerted == nil {
			s.dashboardAlerted = map[string]time.Time{}
		}
		s.dashboardAlerted[name] = now
		ev = &notify.Event{Type: notify.EventJobFailed, Severity: notify.SeverityWarning, Title: "the backup of the dashboard failed", Message: err.Error()}
	}
	s.mu.Unlock()
	if ev != nil && s.emit != nil {
		s.emit.Emit(*ev)
	}
}

// receive writes a body to a new file and returns its digest.
func receive(path string, body io.Reader) (string, error) {
	f, err := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if err != nil {
		return "", err
	}
	defer f.Close()
	sum := sha256.New()
	if _, err := io.Copy(io.MultiWriter(f, sum), body); err != nil {
		return "", err
	}
	return hex.EncodeToString(sum.Sum(nil)), f.Close()
}
