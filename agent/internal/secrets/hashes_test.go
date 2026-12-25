package secrets

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"golang.org/x/crypto/bcrypt"
)

func login(user, password string) Login {
	return Login{User: user, Password: NewValue(password, ProjectScope("shop"), time.Now())}
}

func TestPasswordHashesAreStableAndOnlyTheOnesInUseAreKept(t *testing.T) {
	dir := t.TempDir()
	open := func() *Store {
		s, err := Open(dir, []byte("deploy-secret"))
		if err != nil {
			t.Fatal(err)
		}
		return s
	}
	hashes := func(s *Store, logins ...Login) []string {
		h, err := s.PasswordHashes(logins)
		if err != nil {
			t.Fatal(err)
		}
		return h
	}
	s := open()
	first := hashes(s, login("alice", "correct horse"), login("bob", "correct horse"))
	for i, h := range first {
		if bcrypt.CompareHashAndPassword([]byte(h), []byte("correct horse")) != nil {
			t.Fatalf("hash %d does not check its password", i)
		}
	}
	if first[0] == first[1] {
		t.Error("two users with one password must not show it by sharing a hash")
	}
	if again := hashes(s, login("alice", "correct horse"), login("bob", "correct horse")); again[0] != first[0] || again[1] != first[1] {
		t.Error("a hash changed between two calls")
	}
	if restarted := hashes(open(), login("alice", "correct horse")); restarted[0] != first[0] {
		t.Error("a hash changed across a restart")
	}

	path := filepath.Join(dir, secretsDir, hashesFile)
	info, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	if info.Mode().Perm() != 0o600 {
		t.Errorf("mode %v", info.Mode())
	}
	data, _ := os.ReadFile(path)
	if strings.Contains(string(data), "correct horse") || strings.Contains(string(data), first[1]) {
		t.Errorf("the file holds a password or the hash of a user that is gone:\n%s", data)
	}

	rotated := hashes(open(), login("alice", "battery staple"))
	if rotated[0] == first[0] || bcrypt.CompareHashAndPassword([]byte(rotated[0]), []byte("battery staple")) != nil {
		t.Error("a new password needs a new hash")
	}
	hashes(s)
	hashes(open())
	if _, err := os.Stat(path); !os.IsNotExist(err) {
		// s still remembers what it kept before the other stores wrote, so it is the one asked again here.
		t.Errorf("nothing is protected: no hash should be left (%v)", err)
	}
}

func TestPasswordHashesSurviveADamagedFile(t *testing.T) {
	dir := t.TempDir()
	s, err := Open(dir, []byte("deploy-secret"))
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, secretsDir, hashesFile), []byte("garbage\nid not-a-hash\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	h, err := s.PasswordHashes([]Login{login("alice", "pw")})
	if err != nil || bcrypt.CompareHashAndPassword([]byte(h[0]), []byte("pw")) != nil {
		t.Fatalf("%v %v", h, err)
	}
}
