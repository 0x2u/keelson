package install

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"syscall"
	"time"

	"github.com/0x2u/keelson/agent/internal/restart"
)

func (p Paths) RestartDir() string     { return filepath.Join(p.DataDir(), restart.Dir) }
func (p Paths) RestartRequest() string { return filepath.Join(p.RestartDir(), restart.RequestName) }

// RestartOptions are for RestartHost. Sys, Now and Log may be nil.
type RestartOptions struct {
	Root string
	Sys  System
	Now  func() time.Time
	Log  func(format string, args ...any)
}

// RestartHost is `keelson-agent restart-host`, run as root by its unit when the agent leaves a request: it restarts the
// machine, and does nothing else. The request was written by the agent, which is not root: it is only a date, and it is
// deleted before anything happens, so that the machine that comes back does not find it and restart again.
func RestartHost(o RestartOptions) error {
	if o.Sys == nil {
		o.Sys = HostSystem()
	}
	if o.Now == nil {
		o.Now = time.Now
	}
	if o.Log == nil {
		o.Log = func(string, ...any) {}
	}
	var req restart.Request
	err := takeJSON(Paths{rootOrSlash(o.Root)}.RestartRequest(), 4<<10, &req)
	if errors.Is(err, os.ErrNotExist) {
		return nil // nothing was asked: another run took it
	}
	if err != nil {
		return fmt.Errorf("the restart request: %w", err)
	}
	if err := req.CheckFresh(o.Now()); err != nil {
		return fmt.Errorf("the server is not restarted: %w", err)
	}
	o.Log("restarting the server, as asked at %s", req.RequestedAt.UTC().Format(time.RFC3339))
	return o.Sys.Systemctl("reboot")
}

// takeJSON reads a request the agent left at path and deletes it. A link is not followed (it is removed, itself), and what
// is not a regular file of at most max bytes is refused: in every case it is gone when this returns without an error, and
// an error to delete it is returned before it is read.
func takeJSON(path string, max int64, v any) error {
	f, err := os.OpenFile(path, os.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_NONBLOCK, 0)
	if err != nil {
		if !errors.Is(err, os.ErrNotExist) {
			_ = os.Remove(path)
			return errors.New("it is not a regular file")
		}
		return err
	}
	defer f.Close()
	// Deleted first: a request that fails must not make the path unit start again.
	if err := os.Remove(path); err != nil {
		return err
	}
	info, err := f.Stat()
	if err != nil || !info.Mode().IsRegular() {
		return errors.New("it is not a regular file")
	}
	b, err := io.ReadAll(io.LimitReader(f, max+1))
	if err != nil {
		return err
	}
	if int64(len(b)) > max {
		return errors.New("it is too large")
	}
	if json.Unmarshal(b, v) != nil {
		return errors.New("it is not valid")
	}
	return nil
}
