package proxy

import (
	"errors"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"

	"github.com/0x2u/keelson/agent/internal/docker"
)

const tcpHeader = "  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode\n"

func writeNet(t *testing.T, proc, name, rows string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Join(proc, "net"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(proc, "net", name), []byte(tcpHeader+rows), 0o644); err != nil {
		t.Fatal(err)
	}
}

func TestListeningReadsTheSocketsInTheListenState(t *testing.T) {
	proc := t.TempDir()
	writeNet(t, proc, "tcp", strings.Join([]string{
		"   0: 0100007F:0050 00000000:0000 0A 00000000:00000000 00:00000000 00000000     0        0 1 1 0", // 127.0.0.1:80 listening
		"   1: 0100007F:01BB 0100007F:9C40 01 00000000:00000000 00:00000000 00000000     0        0 2 1 0", // :443, but a connection, not a listener
		"   2: 00000000:1F90 00000000:0000 0A 00000000:00000000 00:00000000 00000000     0        0 3 1 0", // :8080, not asked about
	}, "\n")+"\n")
	writeNet(t, proc, "tcp6", "   0: 00000000000000000000000000000000:01BB 00000000000000000000000000000000:0000 0A 00000000:00000000 00:00000000 00000000     0        0 4 1 0\n")

	if got := listening(proc, 80, 443); !reflect.DeepEqual(got, []int{80, 443}) {
		t.Errorf("both: %v", got)
	}
	writeNet(t, proc, "tcp6", "")
	if got := listening(proc, 80, 443); !reflect.DeepEqual(got, []int{80}) {
		t.Errorf("a connection to a port is not a listener on it: %v", got)
	}
}

func TestListeningSaysNothingWhereTheSocketsCannotBeRead(t *testing.T) {
	if got := listening(t.TempDir(), 80, 443); len(got) != 0 {
		t.Errorf("%v", got)
	}
}

func TestPortsAreNamedInOneSentence(t *testing.T) {
	for _, c := range []struct {
		ports []int
		want  string
	}{{[]int{80, 443}, "80 and 443"}, {[]int{80, 443, 8080}, "80, 443 and 8080"}} {
		if got := joinInts(c.ports); got != c.want {
			t.Errorf("%v: %q, want %q", c.ports, got, c.want)
		}
	}
}

func TestAnEnginesRefusalIsShownAsItsFirstLineAndAnUnreachableEngineIsNot(t *testing.T) {
	refused := engineFailure("start keelson-proxy", &docker.Error{Status: 403, Message: "permission denied\nsecond line"})
	var se *SetupError
	if !errors.As(refused, &se) || !strings.Contains(se.Msg, "(permission denied)") || strings.Contains(se.Msg, "second line") {
		t.Errorf("%v", refused)
	}
	down := engineFailure("read keelson-proxy", errors.New("dial unix /var/run/docker.sock: connect: no such file or directory"))
	if !errors.As(down, &se) || strings.Contains(se.Msg, "/var/run") || !strings.Contains(se.Msg, "does not answer") {
		t.Errorf("a socket path or a system error has no place in the sentence: %v", down)
	}
}

func TestAFailedPullIsExplainedInTheWordsOfTheFix(t *testing.T) {
	for text, want := range map[string]string{
		`failed to resolve reference "docker.io/library/caddy:2-alpine": Head "https://registry-1.docker.io/v2/": dial tcp: lookup registry-1.docker.io: no such host`: "the registry's name does not resolve",
		"toomanyrequests: You have reached your pull rate limit": "Docker Hub's pull limit is reached",
		"manifest for caddy:nope not found: manifest unknown":    "the image or its tag does not exist",
		"something the table does not know\nand a second line":   "the engine says: something the table does not know",
	} {
		if got := pullReason(&docker.Error{Status: 500, Message: text}); got != want {
			t.Errorf("%q: %q, want %q", text, got, want)
		}
	}
}
