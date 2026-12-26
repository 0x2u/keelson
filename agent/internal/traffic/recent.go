package traffic

import (
	"time"

	"github.com/0x2u/keelson/agent/internal/model"
)

// recentKept is how long the latest requests are counted by the second: longer than a new version is watched for, except by
// the longest canary steps, which are then judged by their last minutes.
const recentKept = 15 * time.Minute

// answered counts the requests of a service that began in one second.
type answered struct{ requests, errors int64 }

// Recent returns how many requests of the service that began after since were answered, and how many of them with a 5xx.
// They are counted when their answer is read from the access log, a few seconds after it was given. ok is false when no
// access log is read: nothing is known then.
func (r *Recorder) Recent(ref model.Ref, since time.Time) (requests, errors int64, ok bool) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if !r.status.Reading {
		return 0, 0, false
	}
	// The second since falls in is left out: some of its requests began before.
	from := since.Unix()
	for second, a := range r.recent[ref] {
		if second > from {
			requests += a.requests
			errors += a.errors
		}
	}
	return requests, errors, true
}

// countRecent adds one request to the second it began in. r.mu is held.
func (r *Recorder) countRecent(ref model.Ref, e Entry) {
	seconds := r.recent[ref]
	if seconds == nil {
		seconds = map[int64]answered{}
		r.recent[ref] = seconds
	}
	at := e.Time.Add(-time.Duration(e.DurationMs * float64(time.Millisecond))).Unix()
	a := seconds[at]
	a.requests++
	if e.Status >= 500 && e.Status <= 599 {
		a.errors++
	}
	seconds[at] = a
}

// forgetRecent drops what is older than recentKept.
func (r *Recorder) forgetRecent(now time.Time) {
	oldest := now.Add(-recentKept).Unix()
	r.mu.Lock()
	defer r.mu.Unlock()
	for ref, seconds := range r.recent {
		for at := range seconds {
			if at < oldest {
				delete(seconds, at)
			}
		}
		if len(seconds) == 0 {
			delete(r.recent, ref)
		}
	}
}
