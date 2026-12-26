package store

import (
	"context"
	"fmt"
	"math"
	"slices"
	"time"
)

// diskKept is how long the hourly readings of the disk are kept.
const diskKept = 30 * 24 * time.Hour

// The bounds of a forecast: what it looks at, and what it needs to say anything.
const (
	forecastWindow = 7 * 24 * time.Hour
	forecastSpan   = 48 * time.Hour      // measured over less, a busy afternoon looks like a trend
	forecastPoints = 24                  // the agent may have been down in between
	forecastFar    = 90 * 24 * time.Hour // further, it is not worth a word
	forecastStale  = 3 * time.Hour       // without a recent reading there is nothing to continue from
	forecastGrowth = 0.005               // of the disk, over the window: less is noise
	forecastSteady = 0.25                // how much of the trend each half of the window must show by itself
)

// DiskForecast is when the disk will be full if it keeps filling as it did over the last week.
type DiskForecast struct {
	FullAt time.Time `json:"full_at"`
	// BytesPerDay is how fast it fills.
	BytesPerDay uint64 `json:"bytes_per_day"`
	// Free is what was free at the last reading.
	Free uint64 `json:"free"`
}

// In says when, for a sentence: "in 3 days", "in less than a day".
func (f *DiskForecast) In(now time.Time) string {
	switch days := int(f.FullAt.Sub(now) / (24 * time.Hour)); {
	case days < 1:
		return "in less than a day"
	case days == 1:
		return "in 1 day"
	default:
		return fmt.Sprintf("in %d days", days)
	}
}

type diskReading struct {
	at          time.Time
	total, free uint64
}

// DiskForecast says when the disk will be full, or nil when nothing says it will be soon: it does not fill, it filled once
// and stopped, a clean-up brings it back each time, or it has not been measured long enough.
func (s *Store) DiskForecast(ctx context.Context, now time.Time) (*DiskForecast, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT ts, total, free FROM host_disk WHERE ts >= ? ORDER BY ts`, ms(now.Add(-forecastWindow)))
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var got []diskReading
	for rows.Next() {
		var at, total, free int64
		if err := rows.Scan(&at, &total, &free); err != nil {
			return nil, err
		}
		got = append(got, diskReading{time.UnixMilli(at), uint64(total), uint64(free)})
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return forecastDisk(got, now), nil
}

func forecastDisk(readings []diskReading, now time.Time) *DiskForecast {
	if len(readings) == 0 {
		return nil
	}
	last := readings[len(readings)-1]
	// A disk that was resized is another disk: only what followed counts.
	for i := len(readings) - 1; i >= 0; i-- {
		if readings[i].total != last.total {
			readings = readings[i+1:]
			break
		}
	}
	span := last.at.Sub(readings[0].at)
	if len(readings) < forecastPoints || span < forecastSpan || now.Sub(last.at) > forecastStale {
		return nil
	}
	// What fills during the day and is cleaned up at night does not fill: the peaks and the lows of the days must rise too.
	peaks, lows := days(readings)
	perHour := min(slope(readings), slope(peaks), slope(lows))
	if perHour*span.Hours() < forecastGrowth*float64(last.total) {
		return nil
	}
	// One large file copied once lifts the trend of the whole and of neither half.
	half := len(readings) / 2
	if slope(readings[:half]) < forecastSteady*perHour || slope(readings[half:]) < forecastSteady*perHour {
		return nil
	}
	left := float64(last.free) / perHour * float64(time.Hour)
	if left > float64(forecastFar) {
		return nil
	}
	return &DiskForecast{FullAt: last.at.Add(time.Duration(left)).UTC(), BytesPerDay: uint64(math.Round(perHour * 24)), Free: last.free}
}

// days is the fullest and the emptiest reading of each 24 hours, counted back from the last reading. A day measured for less
// than half of it is left out.
func days(readings []diskReading) (peaks, lows []diskReading) {
	last := readings[len(readings)-1].at
	for i := 0; i < len(readings); {
		day := int(last.Sub(readings[i].at) / (24 * time.Hour))
		peak, low, n := readings[i], readings[i], 0
		for ; i < len(readings) && int(last.Sub(readings[i].at)/(24*time.Hour)) == day; i++ {
			if readings[i].free < peak.free {
				peak = readings[i]
			}
			if readings[i].free > low.free {
				low = readings[i]
			}
			n++
		}
		if n >= 12 {
			// Both stand for their day, wherever in it they were.
			at := last.Add(-time.Duration(day) * 24 * time.Hour)
			peak.at, low.at = at, at
			peaks, lows = append(peaks, peak), append(lows, low)
		}
	}
	return peaks, lows
}

// slope is how many bytes an hour the disk fills by: the median of the slopes between every two readings, which a spike
// or one clean-up does not move.
func slope(r []diskReading) float64 {
	all := make([]float64, 0, len(r)*(len(r)-1)/2)
	for i := range r {
		for j := i + 1; j < len(r); j++ {
			all = append(all, (float64(r[i].free)-float64(r[j].free))/r[j].at.Sub(r[i].at).Hours())
		}
	}
	if len(all) == 0 {
		return 0
	}
	slices.Sort(all)
	return all[len(all)/2]
}
