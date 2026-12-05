package steps

import (
	"fmt"
	"io"
	"sort"
	"strings"
	"sync"
)

// minScrubbed is the shortest value that is hidden from the output. A shorter one ("1", "on") would blank ordinary
// words out of every line, and a value that short protects nothing anyway.
const minScrubbed = 6

const redacted = "[redacted]"

// maxStepLines is how many lines of one Run are kept: the first ones as they come, then a note of how many were left out.
const maxStepLines = 2000

// scrubber hides the values a step was given from what it prints and from the errors it returns. It covers a value as it
// is and each line of a multi-line one (a private key). A value that the step transforms (encoded, split across lines) is
// not recognised: the step's author keeps those out of the log. The values of the names that are public by convention
// (publicName) stay: hiding "production" would blank ordinary words out of the log, and protect nothing.
type scrubber struct{ values []string }

func newScrubber(env map[string]string) *scrubber {
	s := &scrubber{}
	for name, v := range env {
		if publicName(name) {
			continue
		}
		for _, part := range append([]string{v}, strings.Split(v, "\n")...) {
			if p := strings.TrimSpace(part); len(p) >= minScrubbed {
				s.values = append(s.values, p)
			}
		}
	}
	// Longest first, so that a value that contains another one is replaced whole.
	sort.Slice(s.values, func(i, j int) bool { return len(s.values[i]) > len(s.values[j]) })
	return s
}

// publicNames are variables whose value says how a program runs, never a credential.
var publicNames = map[string]bool{
	"NODE_ENV": true, "APP_ENV": true, "RAILS_ENV": true, "RACK_ENV": true, "ENV": true, "ENVIRONMENT": true,
	"PORT": true, "HOST": true, "HOSTNAME": true, "TZ": true, "LANG": true, "LC_ALL": true, "PATH": true, "HOME": true,
	"LOG_LEVEL": true, "NEXT_TELEMETRY_DISABLED": true,
}

// publicPrefixes are the prefixes a framework puts into the code it sends to browsers: anyone can read those values.
var publicPrefixes = []string{"NEXT_PUBLIC_", "PUBLIC_", "VITE_", "REACT_APP_", "NUXT_PUBLIC_"}

// publicName says whether the value of the variable is public by convention: hiding it from a log protects nothing.
func publicName(name string) bool {
	if publicNames[name] {
		return true
	}
	for _, p := range publicPrefixes {
		if strings.HasPrefix(name, p) {
			return true
		}
	}
	return false
}

// clean returns s with every known value replaced.
func (s *scrubber) clean(text string) string {
	for _, v := range s.values {
		if strings.Contains(text, v) {
			text = strings.ReplaceAll(text, v, redacted)
		}
	}
	return text
}

// err returns err with its text scrubbed. The chain is kept, for errors.Is and errors.As.
func (s *scrubber) err(err error) error {
	if err == nil {
		return nil
	}
	if msg := s.clean(err.Error()); msg != err.Error() {
		return &scrubbedError{msg: msg, err: err}
	}
	return err
}

type scrubbedError struct {
	msg string
	err error
}

func (e *scrubbedError) Error() string { return e.msg }
func (e *scrubbedError) Unwrap() error { return e.err }

// output is what a step writes: lines scrubbed of the step's values, one per call, and bounded.
type output struct {
	mu      sync.Mutex
	w       io.Writer
	scrub   *scrubber
	lines   int
	dropped int
}

// line writes one line of the step's own output, which counts toward the bound.
func (o *output) line(text string) {
	o.mu.Lock()
	defer o.mu.Unlock()
	if o.lines++; o.lines > maxStepLines {
		o.dropped++
		return
	}
	o.write(text)
}

// note writes a line the runner itself says (what it pulls, what it runs, a retry): never left out.
func (o *output) note(format string, args ...any) {
	o.mu.Lock()
	defer o.mu.Unlock()
	o.write(fmt.Sprintf(format, args...))
}

func (o *output) write(text string) {
	_, _ = io.WriteString(o.w, o.scrub.clean(text)+"\n")
}

// finish says how many lines were left out.
func (o *output) finish() {
	o.mu.Lock()
	defer o.mu.Unlock()
	if o.dropped > 0 {
		o.write(fmt.Sprintf("%d more line(s) of this step were left out of the log", o.dropped))
		o.dropped = 0
	}
}
