package deploy

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"
)

// A home page that sends its visitors to a login or to a language is one that works. A status asked for by name is still
// the only one accepted.
func TestHTTPCheckAcceptsARedirectUnlessAStatusIsAsked(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/ok":
			w.WriteHeader(http.StatusNoContent)
		case "/moved":
			http.Redirect(w, r, "/gone", http.StatusFound)
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()
	e := &Engine{http: &http.Client{CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}}
	for _, c := range []struct {
		path   string
		status int
		fine   bool
	}{{"/ok", 0, true}, {"/moved", 0, true}, {"/gone", 0, false}, {"/moved", 200, false}, {"/moved", 302, true}, {"/gone", 404, true}} {
		if err := e.httpCheck(context.Background(), srv.URL+c.path, c.status); (err == nil) != c.fine {
			t.Errorf("%s, status %d: %v", c.path, c.status, err)
		}
	}
}
