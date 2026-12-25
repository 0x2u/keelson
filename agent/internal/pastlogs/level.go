package pastlogs

import (
	"regexp"
	"slices"
	"strings"
)

// Level is how serious a line says it is. A program writes it in its own way; what is not recognised has none.
type Level int

// The levels, from none to the worst.
const (
	LevelNone Level = iota
	LevelDebug
	LevelInfo
	LevelWarn
	LevelError
)

var levelNames = map[string]Level{
	"trace": LevelDebug, "debug": LevelDebug, "dbg": LevelDebug, "dbug": LevelDebug, "verbose": LevelDebug,
	"info": LevelInfo, "inf": LevelInfo, "information": LevelInfo, "notice": LevelInfo, "log": LevelInfo,
	"warn": LevelWarn, "warning": LevelWarn, "wrn": LevelWarn,
	"error": LevelError, "err": LevelError, "ftl": LevelError, "fatal": LevelError, "panic": LevelError, "critical": LevelError, "crit": LevelError,
	"severe": LevelError, "alert": LevelError, "emerg": LevelError, "emergency": LevelError,
}

func (l Level) String() string {
	return [...]string{"", "debug", "info", "warn", "error"}[l]
}

// ParseLevel reads the name of a level, as String writes it.
func ParseLevel(s string) (Level, bool) {
	for l := LevelDebug; l <= LevelError; l++ {
		if l.String() == s {
			return l, true
		}
	}
	return LevelNone, false
}

// levelHead is how much of a line is looked at for a level written as a word: further on it is what the line is about.
const levelHead = 160

var (
	ansiCode = regexp.MustCompile("\x1b\\[[0-9;]*m")
	// levelField is a level in JSON or key=value: "level":"error", severity=WARNING, "level":50.
	levelField = regexp.MustCompile(`(?i)(?:^|[\s{,"'])(?:level|lvl|severity|levelname|log\.level)["']?\s*[:=]\s*["']?([a-z]+|[1-6]0\b)`)
)

// fieldNames are what the names levelField looks for have in common: the expression is slow and most lines have none.
var fieldNames = []string{"level", "lvl", "severity", "Level", "LEVEL", "Severity", "SEVERITY"}

func fieldLevel(s string) Level {
	m := levelField.FindStringSubmatch(s)
	if m == nil {
		return LevelNone
	}
	if d := m[1][0]; d >= '1' && d <= '6' { // pino and bunyan: 10 trace, 20 debug, 30 info, 40 warn, 50 error, 60 fatal
		return [...]Level{LevelDebug, LevelDebug, LevelInfo, LevelWarn, LevelError, LevelError}[d-'1']
	}
	return levelNames[strings.ToLower(m[1])]
}

// wordLevel finds a level in capitals that stands by itself (2026/01/02 ERROR failed, FATAL: no such role, npm ERR!), or in
// any case in brackets ([error]) or as what the line starts with (warning: x).
func wordLevel(s string) Level {
	for i := 0; i < len(s); {
		if !letter(s[i]) {
			i++
			continue
		}
		start, upper := i, true
		for ; i < len(s) && letter(s[i]); i++ {
			upper = upper && s[i] <= 'Z'
		}
		before, after := byte(' '), byte(' ')
		if start > 0 {
			before = s[start-1]
		}
		if i < len(s) {
			after = s[i]
		}
		if (upper && strings.IndexByte(" \t[(|<", before) >= 0 && strings.IndexByte(" \t]):|>,!", after) >= 0) ||
			(before == '[' && after == ']') || (start == 0 && after == ':') {
			if l := levelNames[strings.ToLower(s[start:i])]; l != LevelNone {
				return l
			}
		}
	}
	return LevelNone
}

func letter(b byte) bool { return b|0x20 >= 'a' && b|0x20 <= 'z' }

// LevelOf reads the level a line gives itself.
func LevelOf(line string) Level {
	if strings.Contains(line, "\x1b[") {
		line = ansiCode.ReplaceAllString(line, "")
	}
	if slices.ContainsFunc(fieldNames, func(n string) bool { return strings.Contains(line, n) }) {
		if l := fieldLevel(line); l != LevelNone {
			return l
		}
	}
	if l := wordLevel(line[:min(len(line), levelHead)]); l != LevelNone {
		return l
	}
	if strings.HasPrefix(line, "Traceback (most recent call last)") {
		return LevelError
	}
	return LevelNone
}
