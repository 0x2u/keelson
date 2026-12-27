package databases

import (
	"context"
	"fmt"
	"regexp"
	"strconv"
	"strings"
)

// tocEntry matches a line of "pg_restore --list" that names an object ("1259; 16385 ..."); the header lines start
// with a semicolon. tocVersion is one of the two that name a version.
var (
	tocEntry   = regexp.MustCompile(`^\d+;`)
	tocVersion = regexp.MustCompile(`^;\s+Dumped (from database|by pg_dump) version: (\d+)\.(\d+)`)
)

// pgVersion is the version of a PostgreSQL, the zero value when it is not known.
type pgVersion struct{ major, minor int }

func (v pgVersion) String() string { return fmt.Sprintf("%d.%d", v.major, v.minor) }

// dumpInfo is what the list of a dump says: how many objects it holds, the server it was taken from and the pg_dump that
// wrote it.
type dumpInfo struct {
	objects      int
	server, tool pgVersion
}

func readTOC(lines []string) (info dumpInfo) {
	for _, l := range lines {
		if tocEntry.MatchString(l) {
			info.objects++
		} else if m := tocVersion.FindStringSubmatch(l); m != nil {
			var v pgVersion
			v.major, _ = strconv.Atoi(m[2])
			v.minor, _ = strconv.Atoi(m[3])
			if m[1] == "by pg_dump" {
				info.tool = v
			} else {
				info.server = v
			}
		}
	}
	return info
}

// behind says that the dump was written by a pg_dump older than its server, of the same major version. A minor release may
// change what the server keeps in its catalog: a pg_dump that does not know of it copies it, and the PostgreSQL of the same
// age refuses it (pg_attver, November 2026).
func (i dumpInfo) behind() bool {
	return i.tool.major != 0 && i.tool.major == i.server.major && i.tool.minor < i.server.minor
}

// refreshTools pulls the image of the tools again: its tag names a major version, and the engine keeps the minor release it
// first had. It reports whether it could; the caller goes on with the old one otherwise, which is no worse than before.
func (s *Service) refreshTools(ctx context.Context, image string, info dumpInfo, out func(string)) bool {
	out(fmt.Sprintf("the server runs PostgreSQL %s and the dump was written by pg_dump %s: pulling %s again", info.server, info.tool, image))
	repo, tag, _ := strings.Cut(image, ":")
	if err := s.eng.Pull(ctx, repo, tag, "", nil); err != nil {
		out(fmt.Sprintf("%s could not be pulled, the one that is here is used: %v", image, err))
		return false
	}
	return true
}
