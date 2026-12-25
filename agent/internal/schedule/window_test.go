package schedule

import (
	"testing"
	"time"
)

func TestWindow(t *testing.T) {
	paris, err := time.LoadLocation("Europe/Paris")
	if err != nil {
		t.Fatal(err)
	}
	// Wall clock of Paris. In 2026 the clock jumps from 02:00 to 03:00 on 29 March and goes back from 03:00 to 02:00 on 25 October.
	at := func(month time.Month, day, hour, min int) time.Time {
		return time.Date(2026, month, day, hour, min, 0, 0, paris)
	}
	utc := func(month time.Month, day, hour, min int) time.Time {
		return time.Date(2026, month, day, hour, min, 0, 0, time.UTC)
	}
	for _, c := range []struct {
		name       string
		days       []string
		from, to   string
		t          time.Time
		open       bool
		next       time.Time // zero: t itself
		wantNoNext bool
	}{
		{name: "inside", days: []string{"sat", "sun"}, from: "03:00", to: "05:00", t: at(1, 3, 3, 0), open: true},
		{name: "the end is out", days: []string{"sat", "sun"}, from: "03:00", to: "05:00", t: at(1, 3, 5, 0), next: at(1, 4, 3, 0)},
		{name: "another day", days: []string{"sat", "sun"}, from: "03:00", to: "05:00", t: at(1, 5, 4, 0), next: at(1, 10, 3, 0)},
		{name: "every day", from: "03:00", to: "05:00", t: at(1, 7, 12, 0), next: at(1, 8, 3, 0)},
		{name: "whole days", days: []string{"sun"}, t: at(1, 2, 12, 0), next: at(1, 4, 0, 0)},
		// Across midnight: the small hours of Saturday belong to Friday's window, those of Friday do not.
		{name: "after midnight", days: []string{"fri"}, from: "23:00", to: "02:00", t: at(1, 3, 1, 59), open: true},
		{name: "before the day", days: []string{"fri"}, from: "23:00", to: "02:00", t: at(1, 2, 1, 0), next: at(1, 2, 23, 0)},
		{name: "evening", days: []string{"fri"}, from: "23:00", to: "02:00", t: at(1, 2, 23, 30), open: true},
		{name: "after the end", days: []string{"fri"}, from: "23:00", to: "02:00", t: at(1, 3, 2, 0), next: at(1, 9, 23, 0)},
		// Sunday into Monday wraps the week.
		{name: "week wrap", days: []string{"sun"}, from: "22:00", to: "01:00", t: at(1, 5, 0, 30), open: true},
		// The wall clock hours are kept on both sides of a change of time.
		{name: "winter", from: "04:00", to: "05:00", t: utc(3, 28, 0, 0), next: utc(3, 28, 3, 0)},
		{name: "summer", from: "04:00", to: "05:00", t: utc(3, 29, 0, 0), next: utc(3, 29, 2, 0)},
		// From a time the clock skips: it opens when the clock reaches the window.
		{name: "starts in the gap", from: "02:30", to: "04:00", t: at(3, 29, 1, 0), next: utc(3, 29, 1, 0)},
		// Entirely in the gap: not that day.
		{name: "all in the gap", days: []string{"sun"}, from: "02:00", to: "03:00", t: at(3, 29, 0, 0), next: at(4, 5, 2, 0)},
		// The repeated hour is inside both times.
		{name: "first 02:30", from: "02:00", to: "03:00", t: utc(10, 25, 0, 30), open: true},
		{name: "second 02:30", from: "02:00", to: "03:00", t: utc(10, 25, 1, 30), open: true},
		{name: "opens on the first", from: "02:00", to: "03:00", t: at(10, 25, 0, 0), next: utc(10, 25, 0, 0)},
	} {
		w, err := ParseWindow(c.days, c.from, c.to, paris)
		if err != nil {
			t.Fatalf("%s: %v", c.name, err)
		}
		if got := w.Open(c.t); got != c.open {
			t.Errorf("%s: open %v", c.name, got)
		}
		want := c.next
		if want.IsZero() {
			want = c.t
		}
		if got := w.From(c.t); !got.Equal(want) {
			t.Errorf("%s: from %v is %v, want %v", c.name, c.t, got.In(paris), want.In(paris))
		}
	}
}

func TestAWindowThatSaysNothingIsRefused(t *testing.T) {
	for _, c := range []struct {
		days     []string
		from, to string
	}{
		{from: "03:00"}, {to: "05:00"}, {from: "03:00", to: "03:00"}, {from: "24:00", to: "05:00"}, {from: "3h", to: "05:00"}, {days: []string{"saturday"}},
	} {
		if _, err := ParseWindow(c.days, c.from, c.to, nil); err == nil {
			t.Errorf("%+v was accepted", c)
		}
	}
}
