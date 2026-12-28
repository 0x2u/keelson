package traffic

import (
	"cmp"
	"context"
	"errors"
	"io/fs"
	"log/slog"
	"slices"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/0x2u/keelson/agent/internal/model"
	"github.com/0x2u/keelson/agent/internal/store"
)

const (
	// Every is how often the access log is read and what was read is written to the store.
	Every = 5 * time.Second
	// hostsEvery is how often the hosts the proxy serves are asked again.
	hostsEvery = 30 * time.Second
	// errorsPerHost is how many of the latest 5xx answers of a host one write keeps (the store keeps as many).
	errorsPerHost = 20
	// maxPath bounds the path kept of a request.
	maxPath = 300
)

// Sink stores what was read and where the reading stands (*store.Store).
type Sink interface {
	ReadTrafficCursor(ctx context.Context) (store.TrafficCursor, error)
	AddTraffic(ctx context.Context, rows []store.TrafficRow, errs []store.TrafficError, cur store.TrafficCursor) error
}

// Options are what a Recorder is made of.
type Options struct {
	// Path returns the access log in force (platform.proxy.access_log); empty when there is none. It is asked at every
	// cycle, so a reload of the server file starts, moves or stops the reading.
	Path func() string
	// Hosts returns the hosts the proxy serves, each with the service its route sends visitors to (zero for a redirect or
	// an address). A wildcard host is written "*.example.com".
	Hosts func(ctx context.Context) (map[string]model.Ref, error)
	Sink  Sink
	Log   *slog.Logger
}

// Status says whether the access log is being read.
type Status struct {
	// Path is the access log in force; empty for none.
	Path string
	// Reading is true while the file is open and read.
	Reading bool
	// Error is why it is not, or why the last read failed.
	Error string
	// LastLine is when the latest line was read; zero before the first.
	LastLine time.Time
}

// Recorder reads the access log and records what it says.
type Recorder struct {
	o Options

	// What the reading loop owns.
	tail      *Tailer
	hosts     map[string]model.Ref
	hostsAt   time.Time
	pending   map[rowKey]*store.TrafficRow
	errs      []store.TrafficError
	saved     store.TrafficCursor
	savedRead bool

	mu     sync.Mutex
	status Status
	totals map[totalKey]*HostTotals
	// recent is what each service answered lately, by the second its requests began (recent.go).
	recent map[model.Ref]map[int64]answered
}

// HostTotals is what one host served for one service since the agent started: numbers that only grow, which is what a
// Prometheus counter is. The history is in the store.
type HostTotals struct {
	// Host is the host of the route; empty for the requests no route answers for.
	Host string
	// Ref is the service the host sent its visitors to; zero for none.
	model.Ref
	store.TrafficCounts
	// DurationMs is how long the requests took, added up.
	DurationMs float64
}

type totalKey struct {
	host string
	ref  model.Ref
}

type rowKey struct {
	minute int64
	host   string
}

// New returns a Recorder.
func New(o Options) *Recorder {
	if o.Log == nil {
		o.Log = slog.Default()
	}
	return &Recorder{o: o, pending: map[rowKey]*store.TrafficRow{}, totals: map[totalKey]*HostTotals{}, recent: map[model.Ref]map[int64]answered{}}
}

// Status says whether the access log is being read, and why not.
func (r *Recorder) Status() Status {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.status
}

// Totals is what every host served since the agent started, by host then service.
func (r *Recorder) Totals() []HostTotals {
	r.mu.Lock()
	out := make([]HostTotals, 0, len(r.totals))
	for _, t := range r.totals {
		out = append(out, *t)
	}
	r.mu.Unlock()
	slices.SortFunc(out, func(a, b HostTotals) int {
		return cmp.Or(strings.Compare(a.Host, b.Host), strings.Compare(a.Ref.String(), b.Ref.String()))
	})
	return out
}

// Run reads every Every until ctx ends, starting at once, and writes what was read one last time on the way out.
func (r *Recorder) Run(ctx context.Context) {
	t := time.NewTicker(Every)
	defer t.Stop()
	for {
		r.Cycle(ctx)
		select {
		case <-ctx.Done():
			if r.tail != nil {
				r.tail.Close()
			}
			return
		case <-t.C:
		}
	}
}

// Cycle reads what was written since the last one and stores it, with where the reading stands. When the store refuses,
// what was read stays in memory and goes with the next write: the cursor only moves with the counts.
func (r *Recorder) Cycle(ctx context.Context) {
	path := r.o.Path()
	if r.tail == nil || r.tail.path != path {
		if r.tail != nil {
			r.tail.Close()
			r.tail = nil
		}
		if path == "" {
			r.setStatus(Status{})
			return
		}
		if !r.savedRead {
			cur, err := r.o.Sink.ReadTrafficCursor(ctx)
			if err != nil {
				r.setStatus(Status{Path: path, Error: "the agent's database could not be read: " + err.Error()})
				return
			}
			r.saved, r.savedRead = cur, true
		}
		r.tail = NewTailer(path, r.saved)
	}
	if r.hosts == nil || time.Since(r.hostsAt) >= hostsEvery {
		if hosts, err := r.o.Hosts(ctx); err != nil {
			r.o.Log.Warn("could not list the hosts of the proxy for its traffic", "err", err)
		} else {
			r.hosts, r.hostsAt = hosts, time.Now()
		}
	}

	read := 0
	var last time.Time
	err := r.tail.Poll(func(line []byte) {
		if e, ok := Parse(line); ok {
			r.add(e)
			read++
			last = time.Now()
		}
	})
	r.mu.Lock()
	r.status.Path, r.status.Reading, r.status.Error = path, r.tail.Open(), ""
	if !last.IsZero() {
		r.status.LastLine = last
	}
	switch {
	case err != nil:
		r.status.Error = describe(err)
	case !r.tail.Open():
		r.status.Error = describe(fs.ErrNotExist)
	}
	r.mu.Unlock()

	r.forgetRecent(time.Now())

	cur := r.tail.Cursor()
	if len(r.pending) == 0 && len(r.errs) == 0 && cur == r.saved {
		return
	}
	rows := make([]store.TrafficRow, 0, len(r.pending))
	for _, row := range r.pending {
		rows = append(rows, *row)
	}
	if err := r.o.Sink.AddTraffic(ctx, rows, r.errs, cur); err != nil {
		if ctx.Err() == nil {
			r.o.Log.Warn("could not record the traffic of the proxy", "err", err, "lines", read)
		}
		return
	}
	r.saved = cur
	clear(r.pending)
	r.errs = r.errs[:0]
}

// add counts one request under its minute and host.
func (r *Recorder) add(e Entry) {
	host, ref := matchHost(r.hosts, e.Host)
	k := rowKey{e.Time.Truncate(time.Minute).UnixMilli(), host}
	row := r.pending[k]
	if row == nil {
		row = &store.TrafficRow{Minute: time.UnixMilli(k.minute).UTC(), Host: host, Ref: ref}
		r.pending[k] = row
	}
	row.Add(e.Status, e.DurationMs, e.Size)
	r.count(host, ref, e)
	if e.Status >= 500 && e.Status <= 599 {
		var rp *model.Ref
		if ref != (model.Ref{}) {
			rp = &ref
		}
		r.errs = append(r.errs, store.TrafficError{Host: host, Ref: rp, Time: e.Time, Method: e.Method, Path: clip(e.Path, maxPath), Status: e.Status, DurationMs: e.DurationMs})
		// A burst of errors keeps only the latest of each host.
		if len(r.errs) > 4*errorsPerHost {
			r.errs = latestPerHost(r.errs, errorsPerHost)
		}
	}
}

// count adds one request to the totals of its host.
func (r *Recorder) count(host string, ref model.Ref, e Entry) {
	r.mu.Lock()
	defer r.mu.Unlock()
	k := totalKey{host, ref}
	t := r.totals[k]
	if t == nil {
		t = &HostTotals{Host: host, Ref: ref}
		r.totals[k] = t
	}
	t.Add(e.Status, e.DurationMs, e.Size)
	t.DurationMs += max(e.DurationMs, 0)
	if ref != (model.Ref{}) {
		r.countRecent(ref, e)
	}
}

// matchHost finds the host of the proxy a request was for: the name itself, else the wildcard that covers it. A name no route
// answers for is counted under "": its requests are counted, its names are not kept, so that a scanner trying names
// cannot fill the store.
func matchHost(hosts map[string]model.Ref, name string) (string, model.Ref) {
	if ref, ok := hosts[name]; ok {
		return name, ref
	}
	if i := strings.IndexByte(name, '.'); i > 0 {
		if ref, ok := hosts["*"+name[i:]]; ok {
			return "*" + name[i:], ref
		}
	}
	return "", model.Ref{}
}

func (r *Recorder) setStatus(s Status) {
	r.mu.Lock()
	r.status = s
	r.mu.Unlock()
}

// latestPerHost keeps the last n errors of each host, in order.
func latestPerHost(errs []store.TrafficError, n int) []store.TrafficError {
	count := map[string]int{}
	keep := make([]bool, len(errs))
	for i := len(errs) - 1; i >= 0; i-- {
		if count[errs[i].Host] < n {
			count[errs[i].Host]++
			keep[i] = true
		}
	}
	out := errs[:0]
	for i, e := range errs {
		if keep[i] {
			out = append(out, e)
		}
	}
	return out
}

// clip bounds a text to n bytes, on a character boundary.
func clip(p string, n int) string {
	if len(p) <= n {
		return p
	}
	p = p[:n]
	for len(p) > 0 && !utf8.ValidString(p) {
		p = p[:len(p)-1]
	}
	return p + "…"
}

// describe says why the file cannot be read, in the operator's terms.
func describe(err error) string {
	if errors.Is(err, fs.ErrNotExist) {
		return "the file does not exist (yet): Caddy creates it at its first request. With Caddy in a container, it must write to a directory mounted at the same path on the host."
	}
	if errors.Is(err, fs.ErrPermission) {
		return "the agent may not read the file: Caddy must write it readable (the agent asks for mode 0644) in a directory the agent can enter."
	}
	return err.Error()
}
