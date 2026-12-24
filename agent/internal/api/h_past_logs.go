package api

import (
	"net/http"
	"strconv"
	"time"

	"github.com/0x2u/keelson/agent/internal/apitypes"
	"github.com/0x2u/keelson/agent/internal/model"
	"github.com/0x2u/keelson/agent/internal/pastlogs"
)

const (
	defaultPastLines = 1000
	maxPastLines     = 5000
	// maxPastBytes bounds the text of an answer.
	maxPastBytes = 4 << 20
)

// pastRef resolves the service whose past logs are asked for, answering the failure itself.
func (s *Server) pastRef(w http.ResponseWriter, r *http.Request) (model.Ref, bool) {
	if s.d.PastLogs == nil {
		unavailable(w, "the history of logs")
		return model.Ref{}, false
	}
	c, cancel := reqCtx(r)
	defer cancel()
	in, ok := s.serviceOf(w, r, c)
	return in.Ref, ok
}

// pastLogs is GET /v2/services/{ref}/logs/past.
func (s *Server) pastLogs(w http.ResponseWriter, r *http.Request) {
	ref, ok := s.pastRef(w, r)
	if !ok {
		return
	}
	list, err := s.d.PastLogs.List(ref)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	out := apitypes.PastLogs{Items: make([]apitypes.PastLog, len(list))}
	for i, l := range list {
		out.Items[i] = pastLogView(l)
	}
	writeJSON(w, r, http.StatusOK, out)
}

// pastLog is GET /v2/services/{ref}/logs/past/{id}.
func (s *Server) pastLog(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	limit := defaultPastLines
	if v := q.Get("limit"); v != "" {
		n, err := strconv.Atoi(v)
		if err != nil || n < 1 || n > maxPastLines {
			writeError(w, apitypes.CodeInvalid, "limit must be a number of lines between 1 and "+strconv.Itoa(maxPastLines))
			return
		}
		limit = n
	}
	stream := apitypes.LogStream(q.Get("stream"))
	if stream != "" && stream != apitypes.LogStdout && stream != apitypes.LogStderr {
		writeError(w, apitypes.CodeInvalid, "stream must be stdout or stderr")
		return
	}
	ref, ok := s.pastRef(w, r)
	if !ok {
		return
	}
	c, cancel := reqCtx(r)
	defer cancel()
	l, lines, matched, err := s.d.PastLogs.Read(c, ref, r.PathValue("id"), pastlogs.Query{Text: q.Get("q"), Stream: string(stream), Limit: limit, MaxBytes: maxPastBytes})
	if err != nil {
		s.fail(w, r, err)
		return
	}
	out := apitypes.PastLogLines{Log: pastLogView(l), Lines: make([]apitypes.LogLine, len(lines)), Matched: matched}
	for i, x := range lines {
		out.Lines[i] = apitypes.LogLine{Time: x.Time.UTC(), Stream: apitypes.LogStream(x.Stream), Line: x.Line}
	}
	writeJSON(w, r, http.StatusOK, out)
}

func pastLogView(l pastlogs.Log) apitypes.PastLog {
	at := func(t time.Time) *time.Time {
		if t.IsZero() {
			return nil
		}
		return &t
	}
	return apitypes.PastLog{
		ID: l.ID, Container: l.Container, Version: l.Version, DeploymentID: l.Deployment, EndedAt: l.KeptAt,
		From: at(l.From), To: at(l.To), Lines: l.Lines, Bytes: l.Bytes, Truncated: l.Truncated,
	}
}
