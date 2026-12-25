package relay

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"
)

// During a rotation the machine holds two credentials: it uses the new one when the dashboard takes it, falls back to
// the old one while it does not, and only gives up when both are refused.
func TestCredentialsAreTriedInOrderAndRefusingAllStops(t *testing.T) {
	var mu sync.Mutex
	takes, drop := "old-credential", make(chan struct{})
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		ok, dropped := strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer ") == takes, drop
		mu.Unlock()
		if !ok {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		fmt.Fprintln(w, `{"type":"hello"}`)
		w.(http.Flusher).Flush()
		select {
		case <-dropped:
		case <-r.Context().Done():
		}
	}))
	defer srv.Close()
	// The dashboard takes another credential from now on, and closes the connection.
	switchTo := func(credential string) {
		mu.Lock()
		defer mu.Unlock()
		takes = credential
		close(drop)
		drop = make(chan struct{})
	}

	candidates := []string{"old-credential"}
	accepted := make(chan string, 8)
	opt := Options{
		Dashboard: srv.URL, Name: "m", Handler: http.NotFoundHandler(),
		Candidates: func() []string { mu.Lock(); defer mu.Unlock(); return candidates },
		Accepted:   func(c string) { accepted <- c },
	}
	opt.timing.sleep = func(ctx context.Context, _ time.Duration) bool { return ctx.Err() == nil }
	done := make(chan error, 1)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go func() { done <- Run(ctx, opt) }()

	connected := func(want string) {
		t.Helper()
		select {
		case got := <-accepted:
			if got != want {
				t.Fatalf("connected with %s, want %s", got, want)
			}
		case err := <-done:
			t.Fatalf("Run ended: %v", err)
		case <-time.After(5 * time.Second):
			t.Fatal("not connected")
		}
	}
	connected("old-credential")

	// Prepared, but the dashboard does not know the new one yet: the old one still connects.
	mu.Lock()
	candidates = []string{"new-credential", "old-credential"}
	mu.Unlock()
	switchTo("old-credential")
	connected("old-credential")

	switchTo("new-credential")
	connected("new-credential")

	switchTo("neither")
	select {
	case err := <-done:
		if !errors.Is(err, ErrRevoked) {
			t.Fatalf("%v", err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("Run did not give up")
	}
}
