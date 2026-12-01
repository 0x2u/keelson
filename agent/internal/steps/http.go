package steps

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"slices"
	"strings"
)

// responseBytes is how much of the response body of an `http` step goes to the output: the first bytes, which say what
// went wrong far more often than they leak anything the step's author did not ask for. It never goes in an error.
const responseBytes = 2 << 10

// callHTTP makes the request of an `http` step. It succeeds when the status is one of expect_status (any 2xx without it).
// The bearer token is the request's Env entry named by Bearer.Secret or Bearer.Env.
func (r *DockerRunner) callHTTP(ctx context.Context, req Request, o *output) error {
	h := req.Step.HTTP
	method := strings.ToUpper(h.Method)
	if method == "" {
		method = http.MethodGet
	}
	shown := displayURL(h.URL)

	var body io.Reader
	if h.Body != "" {
		body = strings.NewReader(h.Body)
	}
	hreq, err := http.NewRequestWithContext(ctx, method, h.URL, body)
	if err != nil {
		return fmt.Errorf("%s %s: %s", method, shown, requestError(err))
	}
	hreq.Header.Set("User-Agent", "keelson-agent")
	for k, v := range h.Headers {
		hreq.Header.Set(k, v)
	}
	if b := h.Bearer; b != nil {
		name := b.Secret
		if name == "" {
			name = b.Env
		}
		token := req.Env[name]
		if token == "" {
			return fmt.Errorf("the bearer token %s is not set", name)
		}
		hreq.Header.Set("Authorization", "Bearer "+token)
	}

	o.note("%s %s", method, shown)
	resp, err := r.http.Do(hreq)
	if err != nil {
		return fmt.Errorf("%s %s: %s", method, shown, requestError(err))
	}
	defer resp.Body.Close()
	sample, _ := io.ReadAll(io.LimitReader(resp.Body, responseBytes))
	_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 1<<20)) // let the connection be reused
	for _, l := range strings.Split(strings.TrimRight(strings.ToValidUTF8(string(sample), "?"), "\r\n"), "\n") {
		if l = strings.TrimRight(l, "\r"); l != "" {
			o.line(l)
		}
	}

	if !statusExpected(resp.StatusCode, h.ExpectStatus) {
		return fmt.Errorf("HTTP %d", resp.StatusCode)
	}
	o.note("HTTP %d", resp.StatusCode)
	return nil
}

func statusExpected(code int, expect []int) bool {
	if len(expect) == 0 {
		return code >= 200 && code < 300
	}
	return slices.Contains(expect, code)
}

// displayURL is the URL without what could hold a secret: its credentials, its query and its fragment.
func displayURL(raw string) string {
	u, err := url.Parse(raw)
	if err != nil {
		return "(invalid URL)"
	}
	u.User, u.RawQuery, u.Fragment = nil, "", ""
	return u.String()
}

// requestError is the reason of a failed request without the URL a *url.Error repeats.
func requestError(err error) string {
	var ue *url.Error
	if errors.As(err, &ue) {
		err = ue.Err
	}
	return err.Error()
}
