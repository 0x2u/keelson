package deploy

import (
	"bytes"
	"context"
	"fmt"
	"sync"
)

// maxStepLines bounds how much of a step's output goes into the deployment log: a chatty migration must not fill the
// database.
const maxStepLines = 500

// Log writes the log of one deployment. The lines are the events of the record, shown next to the steps.
type Log struct {
	e  *Engine
	id string
}

// Info records a progress line.
func (l Log) Info(format string, args ...any) { l.e.event(l.id, "info", format, args...) }

// Warn records something that did not stop the deployment.
func (l Log) Warn(format string, args ...any) { l.e.event(l.id, "warn", format, args...) }

// Error records what ended the deployment, or a step of it.
func (l Log) Error(format string, args ...any) { l.e.event(l.id, "error", format, args...) }

// event appends a line to the log of deployment id, and to the agent's own log. A line that cannot be recorded does not
// fail the deployment: the final status is what it is judged by.
func (e *Engine) event(id, level, format string, args ...any) {
	msg := fmt.Sprintf(format, args...)
	e.log.Info("deployment", "id", id, "level", level, "msg", msg)
	if id == "" {
		return
	}
	if err := e.st.AddEvent(context.Background(), id, level, msg, e.now()); err != nil {
		e.log.Error("record deployment event", "id", id, "err", err)
	}
}

// lineWriter turns what a step writes into lines of the deployment log, up to a cap. It is safe for concurrent use: a
// container's stdout and stderr may arrive on two goroutines.
type lineWriter struct {
	log    Log
	prefix string

	mu    sync.Mutex
	buf   []byte
	lines int
}

func newLineWriter(l Log, prefix string) *lineWriter { return &lineWriter{log: l, prefix: prefix} }

func (w *lineWriter) Write(p []byte) (int, error) {
	w.mu.Lock()
	defer w.mu.Unlock()
	w.buf = append(w.buf, p...)
	for {
		i := bytes.IndexByte(w.buf, '\n')
		if i < 0 {
			break
		}
		w.line(string(bytes.TrimSuffix(w.buf[:i], []byte{'\r'})))
		w.buf = w.buf[i+1:]
	}
	return len(p), nil
}

// flush writes a last line that has no newline.
func (w *lineWriter) flush() {
	w.mu.Lock()
	defer w.mu.Unlock()
	if len(w.buf) > 0 {
		w.line(string(w.buf))
		w.buf = nil
	}
}

func (w *lineWriter) line(s string) {
	w.lines++
	switch {
	case w.lines <= maxStepLines:
		w.log.Info("%s %s", w.prefix, s)
	case w.lines == maxStepLines+1:
		w.log.Warn("%s further output is not recorded", w.prefix)
	}
}
