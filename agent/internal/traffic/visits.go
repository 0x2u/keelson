package traffic

import (
	"bytes"
	"context"
	"errors"
	"io/fs"
	"os"
	"strings"
	"time"
	"unicode"

	"github.com/0x2u/keelson/agent/internal/model"
	"github.com/0x2u/keelson/agent/internal/store"
)

const (
	// visitsEvery is how often the access log is read for who follows the visits of a service.
	visitsEvery = time.Second
	// The end of the access log where the last visits of a service are looked for: a little first, more when it holds too few.
	firstWindow = 2 << 20
	maxWindow   = 32 << 20
	// maxAgent bounds the user agent kept of a visit.
	maxAgent = 300
)

// NoVisits says, in the operator's terms, why a service has no visits to show.
type NoVisits string

func (n NoVisits) Error() string { return string(n) }

const (
	ErrNoAccessLog = NoVisits("the server's file names no access log (platform.proxy.access_log), so the visits are not known")
	ErrNoHost      = NoVisits("no domain leads to this service, so it has no visits of its own")
)

// Visit is one request to a service, as the proxy answered it.
type Visit struct {
	Entry
	// IP is the visitor's address: the one a trusted proxy gave, when there is one.
	IP        string
	UserAgent string
}

// Visits reads the requests to one service from the access log: Tail first, once, then Follow. Like the counts, it leaves
// out Keelson's own check of the site and the query of the address.
type Visits struct {
	o       Options
	ref     model.Ref
	path    string
	hosts   map[string]model.Ref
	needles [][]byte
	tail    *Tailer
}

// Visits returns the visits of a service, or a NoVisits when they cannot be read.
func (r *Recorder) Visits(ctx context.Context, ref model.Ref) (*Visits, error) {
	v := &Visits{o: r.o, ref: ref, path: r.o.Path()}
	if v.path == "" {
		return nil, ErrNoAccessLog
	}
	if err := v.readHosts(ctx); err != nil {
		return nil, err
	}
	if len(v.needles) == 0 {
		return nil, ErrNoHost
	}
	f, err := os.Open(v.path)
	if err != nil {
		return nil, NoVisits("the access log " + v.path + " is not read: " + describe(err))
	}
	f.Close()
	return v, nil
}

// readHosts asks which hosts lead to the service.
func (v *Visits) readHosts(ctx context.Context) error {
	hosts, err := v.o.Hosts(ctx)
	if err != nil {
		return err
	}
	v.hosts, v.needles = hosts, nil
	for host, ref := range hosts {
		if ref == v.ref {
			v.needles = append(v.needles, []byte(strings.TrimPrefix(host, "*")))
		}
	}
	return nil
}

// Tail returns the last n visits that the end of the access log holds, oldest first.
func (v *Visits) Tail(n int) ([]Visit, error) {
	v.tail = NewTailer(v.path, store.TrafficCursor{})
	f, err := os.Open(v.path)
	if errors.Is(err, fs.ErrNotExist) {
		return nil, nil // it is being rotated
	}
	if err != nil {
		return nil, err
	}
	defer f.Close()
	fi, err := f.Stat()
	if err != nil {
		return nil, err
	}
	var out []Visit
	for window := int64(firstWindow); ; window *= 4 {
		from := max(0, fi.Size()-window)
		out = out[:0]
		cut := from > 0 // the first line is read from somewhere in its middle
		v.tail.skip = false
		end, err := v.tail.readFrom(f, from, func(line []byte) {
			if cut {
				cut = false
				return
			}
			if x, ok := v.parse(line); ok {
				out = append(out, x)
			}
		})
		if err != nil {
			return nil, err
		}
		if from == 0 || len(out) >= n || window >= maxWindow {
			v.tail = NewTailer(v.path, store.TrafficCursor{Path: v.path, Inode: inode(fi), Offset: end})
			return out[max(0, len(out)-n):], nil
		}
	}
}

// Follow hands each visit that comes after the Tail to send, until ctx ends or send fails.
func (v *Visits) Follow(ctx context.Context, send func(Visit) error) error {
	defer v.tail.Close()
	tick := time.NewTicker(visitsEvery)
	defer tick.Stop()
	asked := time.Now()
	for {
		select {
		case <-ctx.Done():
			return nil
		case <-tick.C:
		}
		if time.Since(asked) >= hostsEvery {
			asked = time.Now()
			if err := v.readHosts(ctx); err != nil && ctx.Err() == nil {
				v.o.Log.Warn("could not list the hosts of the proxy for the visits of a service", "err", err)
			}
		}
		var failed error
		err := v.tail.Poll(func(line []byte) {
			if failed != nil {
				return
			}
			if x, ok := v.parse(line); ok {
				failed = send(x)
			}
		})
		if err := errors.Join(failed, err); err != nil {
			return err
		}
	}
}

// parse reads a line of the access log when it is a visit of the service.
func (v *Visits) parse(line []byte) (Visit, bool) {
	// Most lines are of other services: they are not decoded.
	about := false
	for _, n := range v.needles {
		about = about || bytes.Contains(line, n)
	}
	if !about {
		return Visit{}, false
	}
	l, e, ok := parse(line)
	if !ok {
		return Visit{}, false
	}
	if _, ref := matchHost(v.hosts, e.Host); ref != v.ref {
		return Visit{}, false
	}
	x := Visit{Entry: e, IP: l.Request.ClientIP}
	if x.IP == "" {
		x.IP = l.Request.RemoteIP
	}
	x.Path = clip(printable(e.Path), maxPath)
	if ua := l.Request.Headers.UserAgent; len(ua) > 0 {
		x.UserAgent = clip(printable(ua[0]), maxAgent)
	}
	return x, true
}

// printable takes out what a visitor may have put in a request to disturb who reads it: control and invisible characters.
func printable(s string) string {
	return strings.Map(func(r rune) rune {
		if unicode.In(r, unicode.Cc, unicode.Cf) {
			return -1
		}
		return r
	}, s)
}
