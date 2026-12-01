package store

import (
	"errors"
	"testing"
	"time"
)

func TestIdempotencyAnswersARetryWithTheFirstAnswer(t *testing.T) {
	s := open(t)
	if _, ok, err := s.Idempotent(ctx, "k1", "POST", "/v2/services/a/deployments", t0); ok || err != nil {
		t.Fatalf("an unknown key is no replay: %v %v", ok, err)
	}
	must(t, s.RememberIdempotent(ctx, "k1", "POST", "/v2/services/a/deployments", 202, []byte(`{"id":"d1"}`), t0))
	must(t, s.RememberIdempotent(ctx, "k1", "POST", "/v2/services/a/deployments", 500, []byte(`{"id":"d2"}`), t0.Add(time.Second)))

	got, ok, err := s.Idempotent(ctx, "k1", "POST", "/v2/services/a/deployments", t0.Add(time.Minute))
	if err != nil || !ok || got.Status != 202 || string(got.Body) != `{"id":"d1"}` {
		t.Errorf("the first answer wins: %+v %v %v", got, ok, err)
	}
	if _, ok, _ := s.Idempotent(ctx, "k2", "POST", "/v2/services/a/deployments", t0); ok {
		t.Error("another key is another request")
	}
}

func TestIdempotencyKeyReusedForAnotherRequestIsAConflict(t *testing.T) {
	s := open(t)
	must(t, s.RememberIdempotent(ctx, "k", "POST", "/v2/a", 200, nil, t0))
	for _, other := range [][2]string{{"PUT", "/v2/a"}, {"POST", "/v2/b"}} {
		if _, _, err := s.Idempotent(ctx, "k", other[0], other[1], t0); !errors.Is(err, ErrIdempotencyConflict) {
			t.Errorf("%v: %v", other, err)
		}
	}
	got, ok, err := s.Idempotent(ctx, "k", "POST", "/v2/a", t0)
	if err != nil || !ok || got.Status != 200 || len(got.Body) != 0 {
		t.Errorf("an empty body replays as empty: %+v %v %v", got, ok, err)
	}
}

func TestIdempotencyKeysExpire(t *testing.T) {
	s := open(t)
	must(t, s.RememberIdempotent(ctx, "k", "POST", "/v2/a", 200, []byte("old"), t0))
	after := t0.Add(IdempotencyTTL + time.Second)
	if _, ok, _ := s.Idempotent(ctx, "k", "POST", "/v2/a", after); ok {
		t.Error("an expired key is forgotten")
	}
	// The key can be used again, even for another request; the old row is gone.
	must(t, s.RememberIdempotent(ctx, "k", "PUT", "/v2/b", 201, []byte("new"), after))
	got, ok, err := s.Idempotent(ctx, "k", "PUT", "/v2/b", after)
	if err != nil || !ok || got.Status != 201 || string(got.Body) != "new" {
		t.Errorf("%+v %v %v", got, ok, err)
	}
}
