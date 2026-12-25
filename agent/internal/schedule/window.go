package schedule

import (
	"errors"
	"fmt"
	"time"
)

// Window is a span of the wall clock that comes back on some days of the week: "Saturday and Sunday, 03:00 to 05:00". One
// whose end is before its start crosses midnight and belongs to the day it starts on. It is judged on what the clock of its
// location shows, so it keeps its hours through a change of daylight saving time: a window that lies entirely in the hour
// the clock skips does not open that day, and the repeated hour of the autumn is inside both times.
type Window struct {
	days     uint64 // bit set of time.Weekday
	from, to int    // minutes of the day
	loc      *time.Location
}

const dayMinutes = 24 * 60

// ParseWindow reads a window: days by their names (mon..sun, none: every day), from and to as HH:MM (both empty: the whole
// day), in loc (nil means UTC).
func ParseWindow(days []string, from, to string, loc *time.Location) (Window, error) {
	if loc == nil {
		loc = time.UTC
	}
	w := Window{loc: loc, to: dayMinutes}
	for _, d := range days {
		n, err := value(d, dowB)
		if err != nil {
			return Window{}, fmt.Errorf("day %q: use mon, tue, wed, thu, fri, sat or sun", d)
		}
		w.days |= 1 << uint(n%7)
	}
	if w.days == 0 {
		w.days = 1<<7 - 1
	}
	if from == "" && to == "" {
		return w, nil
	}
	var err error
	if w.from, err = minuteOfDay(from); err != nil {
		return Window{}, fmt.Errorf("from: %w", err)
	}
	if w.to, err = minuteOfDay(to); err != nil {
		return Window{}, fmt.Errorf("to: %w", err)
	}
	if w.from == w.to {
		return Window{}, errors.New("from and to are the same time: leave both out for the whole day")
	}
	return w, nil
}

func minuteOfDay(s string) (int, error) {
	t, err := time.Parse("15:04", s)
	if err != nil {
		return 0, fmt.Errorf("%q is not a time of day (HH:MM)", s)
	}
	return t.Hour()*60 + t.Minute(), nil
}

// Open reports whether t is inside the window.
func (w Window) Open(t time.Time) bool {
	t = t.In(w.loc)
	m := t.Hour()*60 + t.Minute()
	today := w.on(t.Weekday())
	if w.from < w.to {
		return today && m >= w.from && m < w.to
	}
	return today && m >= w.from || w.on((t.Weekday()+6)%7) && m < w.to
}

func (w Window) on(d time.Weekday) bool { return w.days&(1<<uint(d)) != 0 }

// From is the first instant at or after t at which the window is open, or the zero time when none is found within two
// weeks (a window that only ever falls in a skipped hour).
func (w Window) From(t time.Time) time.Time {
	if w.Open(t) {
		return t
	}
	local := t.In(w.loc)
	for day := range 15 {
		// The clock may not show the start on that day (it jumped over it) or show it twice: look at the minutes around it.
		start := time.Date(local.Year(), local.Month(), local.Day()+day, w.from/60, w.from%60, 0, 0, w.loc)
		for at := start.Add(-2 * time.Hour); at.Before(start.Add(2 * time.Hour)); at = at.Add(time.Minute) {
			if at.After(t) && w.Open(at) {
				return at
			}
		}
	}
	return time.Time{}
}
