package databases

import (
	"context"
	"errors"
	"slices"
	"strings"
	"testing"
	"time"
)

const rehearsalCopy = "shop_keelson_rehearsal"

func rehearsalHarness(t *testing.T) *harness {
	t.Helper()
	h := newHarness(t, "version: 16", "")
	h.eng.restoreOK = true
	was := dropWait
	dropWait = time.Millisecond
	t.Cleanup(func() { dropWait = was })
	return h
}

func TestARehearsalIsACopyBesideTheDatabaseUntilItIsDropped(t *testing.T) {
	h := rehearsalHarness(t)
	h.eng.databases[rehearsalCopy] = true // a crash left it
	name, drop, err := h.svc.Rehearse(t.Context(), shopRef, func(string) {})
	if err != nil {
		t.Fatal(err)
	}
	if name != rehearsalCopy || !slices.Contains(h.dbsLeft(), name) {
		t.Fatalf("copy %q, databases %v", name, h.dbsLeft())
	}
	if specs := h.eng.specsOf("pg_restore"); len(specs) != 1 || !strings.Contains(strings.Join(specs[0].Cmd, " "), "-d "+rehearsalCopy) || slices.Contains(specs[0].Cmd, "--clean") {
		t.Errorf("restored with %v", specs)
	}
	if h.svc.Busy(shopRef) {
		t.Error("the database counts as busy once it is copied: a backup step would be refused")
	}

	// A second deployment waits for its turn, and gives up with its context.
	ctx, cancel := context.WithTimeout(t.Context(), 20*time.Millisecond)
	defer cancel()
	if _, _, err := h.svc.Rehearse(ctx, shopRef, func(string) {}); !errors.Is(err, context.DeadlineExceeded) {
		t.Errorf("two rehearsals share one copy: %v", err)
	}
	if err := drop(); err != nil || slices.Contains(h.dbsLeft(), rehearsalCopy) {
		t.Errorf("%v, left %v", err, h.dbsLeft())
	}
	if _, drop, err = h.svc.Rehearse(t.Context(), shopRef, func(string) {}); err != nil {
		t.Fatalf("the turn is not given back: %v", err)
	}
	_ = drop()
	if left := h.stagingLeft(); len(left) != 0 {
		t.Errorf("dumps left on the disk: %v", left)
	}
}

func TestARehearsalTheDiskHasNoRoomForIsSkippedAndSaysSo(t *testing.T) {
	h := rehearsalHarness(t)
	was := freeSpace
	t.Cleanup(func() { freeSpace = was })
	freeSpace = func(string) (uint64, error) { return 100 << 20, nil }
	var said []string
	for range 2 { // and its turn is given back
		name, drop, err := h.svc.Rehearse(t.Context(), shopRef, func(l string) { said = append(said, l) })
		if name != "" || drop != nil || err != nil {
			t.Fatalf("%q %v", name, err)
		}
	}
	if len(said) != 2 || !strings.Contains(said[0], "no rehearsal") || len(h.eng.specsOf("pg_dump")) != 0 {
		t.Errorf("said %q", said)
	}
}

func TestARehearsalThatCannotCopyLeavesNothing(t *testing.T) {
	h := rehearsalHarness(t)
	h.eng.restoreOK = false
	if _, _, err := h.svc.Rehearse(t.Context(), shopRef, func(string) {}); err == nil || !strings.Contains(err.Error(), "already exists") {
		t.Fatalf("%v", err)
	}
	if slices.Contains(h.dbsLeft(), rehearsalCopy) || len(h.stagingLeft()) != 0 {
		t.Errorf("left %v and %v", h.dbsLeft(), h.stagingLeft())
	}
	h.eng.restoreOK, h.eng.dropCode = true, 1
	if _, _, err := h.svc.Rehearse(t.Context(), shopRef, func(string) {}); err == nil || !strings.Contains(err.Error(), "could not be dropped") {
		t.Errorf("a copy of another day is used: %v", err)
	}
}

// The first deployment of a project migrates a database that holds nothing yet.
func TestTheCopyOfAnEmptyDatabaseIsEmpty(t *testing.T) {
	h := rehearsalHarness(t)
	h.eng.toc = []string{"; Archive created at", ";     dbname: shop"}
	name, drop, err := h.svc.Rehearse(t.Context(), shopRef, func(string) {})
	if err != nil || !slices.Contains(h.dbsLeft(), name) || len(h.eng.specsOf("pg_restore")) != 0 {
		t.Fatalf("%q %v, databases %v", name, err, h.dbsLeft())
	}
	if err := drop(); err != nil {
		t.Error(err)
	}
}
