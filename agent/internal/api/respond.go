package api

import (
	"bytes"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/0x2u/keelson/agent/internal/apitypes"
	"github.com/0x2u/keelson/agent/internal/model"
	"github.com/0x2u/keelson/agent/internal/store"
)

// writeJSON answers v. A successful GET carries an ETag, a hash of the body, and is answered 304 with no body when the
// client holds that version already.
func writeJSON(w http.ResponseWriter, r *http.Request, status int, v any) {
	var buf bytes.Buffer
	if err := json.NewEncoder(&buf).Encode(v); err != nil {
		writeError(w, apitypes.CodeInternal, "internal error")
		return
	}
	h := w.Header()
	h.Set("Content-Type", "application/json")
	h.Set("Cache-Control", "no-store")
	if r != nil && r.Method == http.MethodGet && status == http.StatusOK {
		sum := sha256.Sum256(buf.Bytes())
		tag := `"` + hex.EncodeToString(sum[:16]) + `"`
		h.Set(apitypes.HeaderETag, tag)
		if matchesETag(r.Header.Get(apitypes.HeaderIfNoneMatch), tag) {
			w.WriteHeader(http.StatusNotModified)
			return
		}
	}
	w.WriteHeader(status)
	_, _ = w.Write(buf.Bytes())
}

// matchesETag reads an If-None-Match: a list of tags (weak ones compare like strong ones) or "*".
func matchesETag(header, tag string) bool {
	for _, t := range strings.Split(header, ",") {
		t = strings.TrimPrefix(strings.TrimSpace(t), "W/")
		if t == "*" || t == tag {
			return true
		}
	}
	return false
}

func writeError(w http.ResponseWriter, code apitypes.ErrorCode, msg string) {
	writeErrorBody(w, code.Status(), apitypes.ErrorBody{Error: msg, Code: code})
}

// writeErrorStatus answers a failure with a status other than the one of its code (429 for a busy stream cap, 507 for a
// full disk, 413 for a body that is too large).
func writeErrorStatus(w http.ResponseWriter, status int, code apitypes.ErrorCode, msg string) {
	writeErrorBody(w, status, apitypes.ErrorBody{Error: msg, Code: code})
}

func writeErrorBody(w http.ResponseWriter, status int, b apitypes.ErrorBody) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(b)
}

// decode reads the JSON body of a request into v, refusing unknown fields and trailing data. An empty body is the zero
// value when it is optional and an error otherwise. It answers the failure itself and reports whether v is usable.
func decode(w http.ResponseWriter, r *http.Request, v any, required bool) bool {
	dec := json.NewDecoder(r.Body)
	dec.DisallowUnknownFields()
	err := dec.Decode(v)
	switch {
	case errors.Is(err, io.EOF) && !required:
		return true
	case err != nil:
		var tooBig *http.MaxBytesError
		if errors.As(err, &tooBig) {
			writeErrorStatus(w, http.StatusRequestEntityTooLarge, apitypes.CodeInvalid, "request body too large")
			return false
		}
		writeError(w, apitypes.CodeInvalid, "the body is not valid JSON of the expected shape: "+jsonProblem(err))
		return false
	}
	if _, err := dec.Token(); !errors.Is(err, io.EOF) {
		writeError(w, apitypes.CodeInvalid, "the body holds more than one JSON value")
		return false
	}
	return true
}

// jsonProblem is the part of a decoding error that is safe to show: where, never what the value was.
func jsonProblem(err error) string {
	var te *json.UnmarshalTypeError
	if errors.As(err, &te) {
		return "field " + te.Field + " must be " + te.Type.String()
	}
	if strings.HasPrefix(err.Error(), "json: unknown field") {
		return strings.TrimPrefix(err.Error(), "json: ")
	}
	return "syntax error"
}

// ---- pagination

// pageArgs reads ?cursor= and ?limit=. A limit above the maximum is lowered to it.
func pageArgs(w http.ResponseWriter, r *http.Request) (cursor string, limit int, ok bool) {
	q := r.URL.Query()
	limit = apitypes.DefaultPageSize
	if v := q.Get("limit"); v != "" {
		n, err := strconv.Atoi(v)
		if err != nil || n < 1 {
			writeError(w, apitypes.CodeInvalid, "limit must be a positive number")
			return "", 0, false
		}
		limit = min(n, apitypes.MaxPageSize)
	}
	return q.Get("cursor"), limit, true
}

// pageByKey pages a list that is ordered by a unique key, ascending: the cursor is the last key sent, so a page stays
// stable when items appear or vanish between two requests.
func pageByKey[T any](items []T, key func(T) string, cursor string, limit int) (apitypes.Page[T], error) {
	after := ""
	if cursor != "" {
		b, err := base64.RawURLEncoding.DecodeString(cursor)
		if err != nil || !strings.HasPrefix(string(b), "k:") {
			return apitypes.Page[T]{}, errBadCursor
		}
		after = string(b[2:])
	}
	out := apitypes.Page[T]{Items: []T{}}
	for _, it := range items {
		if cursor != "" && key(it) <= after {
			continue
		}
		if len(out.Items) == limit {
			out.Next = base64.RawURLEncoding.EncodeToString([]byte("k:" + key(out.Items[len(out.Items)-1])))
			break
		}
		out.Items = append(out.Items, it)
	}
	return out, nil
}

var errBadCursor = errors.New("invalid cursor")

// convPage copies a page of the store into the type the API answers with.
func convPage[From, To any](p store.Page[From], conv func(From) To) apitypes.Page[To] {
	out := apitypes.Page[To]{Items: make([]To, 0, len(p.Items)), Next: p.Next}
	for _, it := range p.Items {
		out.Items = append(out.Items, conv(it))
	}
	return out
}

// ---- references

// refOf reads the {ref} segment: "project/service@env", the slash escaped as %2F, the environment defaulting to
// production. The mux has already unescaped the segment.
func refOf(w http.ResponseWriter, r *http.Request) (model.Ref, bool) {
	ref, err := model.ParseRef(r.PathValue("ref"))
	if err != nil {
		writeError(w, apitypes.CodeInvalid, err.Error())
		return model.Ref{}, false
	}
	return ref, true
}

// pageNewest pages a list that is ordered newest first by (time, key): the cursor is the position of the last item sent,
// so a page stays stable when items appear or vanish between two requests.
func pageNewest[T any](items []T, at func(T) (time.Time, string), cursor string, limit int) (apitypes.Page[T], error) {
	var ct time.Time
	ck := ""
	if cursor != "" {
		b, err := base64.RawURLEncoding.DecodeString(cursor)
		stamp, key, ok := strings.Cut(string(b), "|")
		if err != nil || !ok || !strings.HasPrefix(stamp, "n:") {
			return apitypes.Page[T]{}, errBadCursor
		}
		n, err := strconv.ParseInt(stamp[2:], 10, 64)
		if err != nil {
			return apitypes.Page[T]{}, errBadCursor
		}
		ct, ck = time.Unix(0, n), key
	}
	out := apitypes.Page[T]{Items: []T{}}
	for _, it := range items {
		t, k := at(it)
		if cursor != "" && (t.After(ct) || (t.Equal(ct) && k >= ck)) {
			continue
		}
		if len(out.Items) == limit {
			lt, lk := at(out.Items[len(out.Items)-1])
			out.Next = base64.RawURLEncoding.EncodeToString([]byte("n:" + strconv.FormatInt(lt.UnixNano(), 10) + "|" + lk))
			break
		}
		out.Items = append(out.Items, it)
	}
	return out, nil
}
