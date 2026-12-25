package api

import (
	"context"
	"errors"
	"net/http"
	"net/url"
	"slices"
	"strconv"
	"time"

	"github.com/0x2u/keelson/agent/internal/apitypes"
	"github.com/0x2u/keelson/agent/internal/docker"
	"github.com/0x2u/keelson/agent/internal/pastlogs"
)

const (
	defaultHits = 500
	maxHits     = 2000
	// searchTime is how long a search may read before it answers with what it found.
	searchTime = 20 * time.Second
	// searchTail is how far back the log of the running container is read.
	searchTail = 200_000
)

// logQuery reads the filters of a search; the message says what is wrong.
func logQuery(q url.Values) (pastlogs.Query, string) {
	out := pastlogs.Query{Text: q.Get("q"), Stream: q.Get("stream"), Limit: defaultHits, MaxBytes: maxPastBytes}
	if v := q.Get("limit"); v != "" {
		n, err := strconv.Atoi(v)
		if err != nil || n < 1 || n > maxHits {
			return out, "limit must be a number of lines between 1 and " + strconv.Itoa(maxHits)
		}
		out.Limit = n
	}
	if s := apitypes.LogStream(out.Stream); s != "" && s != apitypes.LogStdout && s != apitypes.LogStderr {
		return out, "stream must be stdout or stderr"
	}
	if v := q.Get("level"); v != "" {
		l, ok := pastlogs.ParseLevel(v)
		if !ok {
			return out, "level must be debug, info, warn or error"
		}
		out.Level = l
	}
	for name, dst := range map[string]*time.Time{"since": &out.Since, "until": &out.Until} {
		if v := q.Get(name); v != "" {
			t, err := time.Parse(time.RFC3339, v)
			if err != nil {
				return out, name + " must be an RFC 3339 time"
			}
			*dst = t
		}
	}
	return out, ""
}

// searchLogs is GET /v2/services/{ref}/logs/search. It reads the logs from the newest on and stops when it has enough
// lines: an older log only holds older ones.
func (s *Server) searchLogs(w http.ResponseWriter, r *http.Request) {
	q, problem := logQuery(r.URL.Query())
	if problem != "" {
		writeError(w, apitypes.CodeInvalid, problem)
		return
	}
	ref, ok := s.pastRef(w, r)
	if !ok {
		return
	}
	past, err := s.d.PastLogs.List(ref)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	release, ok := s.acquire(w)
	if !ok {
		return
	}
	defer release()
	ctx, cancel := context.WithTimeout(r.Context(), searchTime)
	defer cancel()

	out := apitypes.LogSearch{Lines: []apitypes.LogHit{}, Of: len(past)}
	add := func(lines []docker.LogLine, matched int, log string) {
		out.Logs++
		for _, l := range slices.Backward(lines) {
			out.Lines = append(out.Lines, apitypes.LogHit{LogLine: apitypes.LogLine{Time: l.Time.UTC(), Stream: apitypes.LogStream(l.Stream), Line: l.Line},
				Level: apitypes.LogLevel(pastlogs.LevelOf(l.Line).String()), Log: log})
			q.MaxBytes -= len(l.Line)
		}
		q.Limit -= len(lines)
		out.More = out.More || matched > len(lines)
	}

	if s.d.Docker != nil {
		id, err := s.containerOf(ctx, ref)
		switch {
		case errors.Is(err, errNoContainer):
		case err != nil:
			s.fail(w, r, err)
			return
		default:
			out.Of++
			opt := docker.LogOptions{Tail: strconv.Itoa(searchTail)}
			if !q.Since.IsZero() {
				opt.Since = strconv.FormatInt(q.Since.Unix(), 10)
			}
			kept := pastlogs.NewNewest(q)
			err := s.d.Docker.Logs(ctx, id, opt, func(l docker.LogLine) error {
				kept.Add(l)
				return nil
			})
			if err != nil && ctx.Err() == nil {
				s.fail(w, r, err)
				return
			}
			if ctx.Err() == nil { // cut short, what was read are its oldest lines, not its newest
				add(kept.Lines(), kept.Matched, "")
			}
		}
	}
	for _, l := range past {
		if ctx.Err() != nil || out.More || q.Limit <= 0 || q.MaxBytes <= 0 {
			break
		}
		// A log with no line in the period is not opened.
		if (!q.Since.IsZero() && !l.To.IsZero() && l.To.Before(q.Since)) || (!q.Until.IsZero() && !l.From.IsZero() && l.From.After(q.Until)) {
			out.Logs++
			continue
		}
		_, lines, matched, err := s.d.PastLogs.Read(ctx, ref, l.ID, q)
		switch {
		case errors.Is(err, pastlogs.ErrNotFound): // pruned meanwhile
			out.Of--
		case err != nil && ctx.Err() == nil:
			s.fail(w, r, err)
			return
		case err == nil:
			add(lines, matched, l.ID)
		}
	}
	if r.Context().Err() != nil {
		return
	}
	out.More = out.More || out.Logs < out.Of
	writeJSON(w, r, http.StatusOK, out)
}
