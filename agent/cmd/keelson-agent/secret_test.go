package main

import (
	"bytes"
	"log/slog"
	"os"
	"path/filepath"
	"testing"
)

// The install writes the secret files 0640 (root's, readable by the agent's group): that mode must not be warned about,
// and one that lets any account in, or the group write, must.
func TestLoadSecretWarnsOnlyAboutAFileOpenToMore(t *testing.T) {
	for mode, warns := range map[os.FileMode]bool{0o600: false, 0o640: false, 0o644: true, 0o660: true} {
		file := filepath.Join(t.TempDir(), "token")
		if err := os.WriteFile(file, []byte("secret\n"), 0o600); err != nil {
			t.Fatal(err)
		}
		if err := os.Chmod(file, mode); err != nil {
			t.Fatal(err)
		}
		var out bytes.Buffer
		got, err := loadSecret(file, "", "API token", "--token-file", slog.New(slog.NewTextHandler(&out, nil)))
		if err != nil || got != "secret" {
			t.Fatalf("%04o: %q %v", mode, got, err)
		}
		if warned := out.Len() > 0; warned != warns {
			t.Errorf("%04o: warned %v, want %v: %s", mode, warned, warns, out.String())
		}
	}
}
