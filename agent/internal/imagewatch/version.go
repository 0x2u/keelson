package imagewatch

import (
	"regexp"
	"slices"
	"strconv"
	"strings"
)

// version is a tag read as numbers in a shape. Two tags compare when all but their numbers is the same: 1.30-alpine follows
// 1.29-alpine, and 1.30, 1.30-alpine-slim and 1.30.0-rc1 do not.
type version struct {
	shape string
	// nums are all its numbers, of which the first main are the version itself. The others (a build, a base image) do not say
	// which of two images is the later one: build counters start again at 1.
	nums []uint64
	main int
}

var (
	versioned = regexp.MustCompile(`^v?(\d+(?:\.\d+)*)(?:[-_+].*)?$`)
	digits    = regexp.MustCompile(`\d+`)
)

// parseVersion reads a tag; false for one that is no version: a name (latest, alpine), a date or a commit.
func parseVersion(tag string) (version, bool) {
	m := versioned.FindStringSubmatch(tag)
	if m == nil || (len(m[1]) > 6 && !strings.Contains(m[1], ".")) {
		return version{}, false
	}
	v := version{shape: digits.ReplaceAllString(tag, "#"), main: strings.Count(m[1], ".") + 1}
	for _, d := range digits.FindAllString(tag, -1) {
		n, err := strconv.ParseUint(d, 10, 64)
		if err != nil {
			return version{}, false
		}
		v.nums = append(v.nums, n)
	}
	return v, true
}

// patchTag finds the latest tag that follows a tag within its minor version: the first two numbers stay. A tag of fewer
// than three numbers has none, its own patches being rebuilds of it.
func patchTag(current string, tags []string) string {
	cur, ok := parseVersion(current)
	if !ok || cur.main < 3 {
		return ""
	}
	var found string
	var best []uint64
	for _, t := range tags {
		v, ok := parseVersion(t)
		if ok && v.shape == cur.shape && slices.Equal(v.nums[:2], cur.nums[:2]) && slices.Compare(v.nums[:v.main], cur.nums[:cur.main]) > 0 && slices.Compare(v.nums, best) > 0 {
			found, best = t, v.nums
		}
	}
	return found
}

// Older reports whether tag a is an earlier version than tag b of the same form; false for tags that do not compare.
func Older(a, b string) bool {
	x, okx := parseVersion(a)
	y, oky := parseVersion(b)
	return okx && oky && x.shape == y.shape && slices.Compare(x.nums[:x.main], y.nums[:y.main]) < 0
}

// newerTags finds, among the tags of a repository, the latest that follows a tag within its major version, and the latest of a
// later major version. Either is empty when there is none.
func newerTags(current string, tags []string) (newer, major string) {
	cur, ok := parseVersion(current)
	if !ok {
		return "", ""
	}
	var best, bestMajor []uint64
	for _, t := range tags {
		v, ok := parseVersion(t)
		if !ok || v.shape != cur.shape || slices.Compare(v.nums[:v.main], cur.nums[:cur.main]) <= 0 {
			continue
		}
		if v.nums[0] > cur.nums[0] {
			if slices.Compare(v.nums, bestMajor) > 0 {
				major, bestMajor = t, v.nums
			}
		} else if slices.Compare(v.nums, best) > 0 {
			newer, best = t, v.nums
		}
	}
	return newer, major
}
