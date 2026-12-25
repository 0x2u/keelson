package store

import (
	"context"
	"math"
	"testing"
	"time"
)

func TestDiskForecast(t *testing.T) {
	const gib = 1 << 30
	now := time.Date(2026, 5, 10, 12, 0, 0, 0, time.UTC)
	// used is the disk used, in GiB of 100, by the hours since the first reading.
	series := func(hours int, used func(h int) float64) []diskReading {
		var out []diskReading
		for h := range hours {
			out = append(out, diskReading{now.Add(time.Duration(h-hours+1) * time.Hour), 100 * gib, uint64((100 - used(h)) * gib)})
		}
		return out
	}
	steady := func(h int) float64 { return 40 + float64(h)*6/24 } // 6 GiB a day

	for _, tc := range []struct {
		name     string
		readings []diskReading
		days     float64 // 0: no forecast
	}{
		{"nothing measured", nil, 0},
		{"fills steadily", series(120, steady), (60 - 119*6.0/24) / 6},
		{"a step each night", series(168, func(h int) float64 { return 50 + 5*float64(h/24) }), 4},
		{"flat, with noise", series(168, func(h int) float64 { return 50 + 0.1*float64(h%3) }), 0},
		{"one large copy", series(168, func(h int) float64 { return 40 + 30*float64(h/84) }), 0},
		{"cleaned up every day", series(168, func(h int) float64 { return 40 + float64(h%24) }), 0},
		{"cleaned up every day, and still fills", series(168, func(h int) float64 { return 40 + float64(h%24) + 5*float64(h/24) }), (100 - 93) / 5.0},
		{"empties", series(168, func(h int) float64 { return 90 - float64(h)/10 }), 0},
		{"one day of it", series(24, steady), 0},
		{"slow enough not to matter", series(168, func(h int) float64 { return 10 + float64(h)*0.5/24 }), 0},
	} {
		t.Run(tc.name, func(t *testing.T) {
			f := forecastDisk(tc.readings, now)
			switch {
			case tc.days == 0 && f != nil:
				t.Fatalf("forecast %+v, want none", f)
			case tc.days != 0 && f == nil:
				t.Fatal("no forecast")
			case tc.days != 0:
				if got := f.FullAt.Sub(now).Hours() / 24; math.Abs(got-tc.days) > 1 {
					t.Errorf("full in %.1f days, want about %.1f", got, tc.days)
				}
			}
		})
	}
	if f := forecastDisk(series(120, steady), now.Add(6*time.Hour)); f != nil {
		t.Errorf("a forecast from readings that stopped: %+v", f)
	}
	grown := series(120, steady)
	for i := range 100 {
		grown[i].total, grown[i].free = 50*gib, 5*gib
	}
	if f := forecastDisk(grown, now); f != nil {
		t.Errorf("a disk that was just enlarged has a forecast from before: %+v", f)
	}
}

// The trend needs days while the stats are kept for one: the hourly readings outlive them.
func TestTheDiskIsRememberedLongerThanTheStats(t *testing.T) {
	s, ctx := open(t), context.Background()
	now := time.Date(2026, 5, 10, 12, 0, 0, 0, time.UTC)
	for m := 0; m <= 5*24*60; m += 20 {
		at := now.Add(time.Duration(m-5*24*60) * time.Minute)
		if err := s.AddHostSample(ctx, HostSample{Time: at, DiskTotal: 100 << 30, DiskFree: uint64(60<<30) - uint64(m)<<30/(24*60)*5}); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := s.Prune(ctx, RetentionPolicy{Stats: 24 * time.Hour}, now); err != nil {
		t.Fatal(err)
	}
	f, err := s.DiskForecast(ctx, now)
	if err != nil || f == nil {
		t.Fatalf("forecast %+v, %v", f, err)
	}
	if got := f.FullAt.Sub(now).Hours() / 24; math.Abs(got-7) > 0.5 {
		t.Errorf("full in %.1f days, want 7", got)
	}
	if _, err := s.Prune(ctx, RetentionPolicy{}, now.Add(31*24*time.Hour)); err != nil {
		t.Fatal(err)
	}
	var left int
	if err := s.db.QueryRowContext(ctx, `SELECT COUNT(*) FROM host_disk`).Scan(&left); err != nil || left != 0 {
		t.Errorf("%d readings left after 31 days, %v", left, err)
	}
}
