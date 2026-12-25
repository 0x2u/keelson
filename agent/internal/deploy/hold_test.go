package deploy

import (
	"errors"
	"testing"

	"github.com/0x2u/keelson/agent/internal/model"
)

func TestServicesAreHeldAllOrNone(t *testing.T) {
	a, b := model.Of("shop", "a", "production"), model.Of("shop", "b", "production")
	e := &Engine{slots: map[model.Ref]*slot{}, swapping: map[model.Ref]int{}}

	release, ok := e.hold(b, "restart")
	if !ok {
		t.Fatal("not held")
	}
	if _, err := e.HoldServices([]model.Ref{a, b}); !errors.Is(err, ErrBusy) {
		t.Fatalf("a busy service refuses the hold: %v", err)
	}
	if e.busyRef(a) {
		t.Error("the other one is given back")
	}
	release()

	release, err := e.HoldServices([]model.Ref{a, b})
	if err != nil {
		t.Fatal(err)
	}
	if !e.busyRef(a) || !e.busyRef(b) || !e.SwapOpen(a) {
		t.Error("held services take no other operation, and are not judged by the watcher")
	}
	release()
	if e.busyRef(a) || e.busyRef(b) || e.SwapOpen(a) {
		t.Error("released")
	}
}
