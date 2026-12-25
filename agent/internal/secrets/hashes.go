package secrets

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"io/fs"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"strings"

	"golang.org/x/crypto/bcrypt"
)

// hashesFile holds the password hashes, next to the values they were made from (0600 in a 0700 directory).
const hashesFile = "password-hashes"

// MaxPasswordBytes is the longest password bcrypt takes.
const MaxPasswordBytes = 72

// Login is a user and the password that proves it.
type Login struct {
	User     string
	Password Value
}

// PasswordHashes returns the bcrypt hash of each login, in order, for a proxy to check a password against without being
// given it. bcrypt salts at random and the agent compares what the proxy serves with what it generates, so a login must
// keep its hash from one reconcile to the next and across restarts: the hashes are kept, under an HMAC of the login.
// Only those asked for are kept: a password that was replaced or a user that was removed leaves nothing behind.
//
// The hashes are returned even when keeping them failed, with that error: they are good until the agent restarts, and
// keeping is tried again at the next call. An error with a nil result is a password bcrypt cannot take.
func (s *Store) PasswordHashes(logins []Login) ([]string, error) {
	s.hmu.Lock()
	defer s.hmu.Unlock()
	path := filepath.Join(s.root, hashesFile)
	if s.hashes == nil {
		stored, err := readHashes(path)
		if err != nil {
			return nil, err
		}
		s.hashes = stored
	}
	keep := make(map[string]string, len(logins))
	out := make([]string, len(logins))
	for i, l := range logins {
		id := s.loginID(l)
		hash, ok := keep[id]
		if !ok {
			hash, ok = s.hashes[id]
		}
		if !ok {
			b, err := bcrypt.GenerateFromPassword([]byte(l.Password.value), bcrypt.DefaultCost)
			if err != nil {
				return nil, err // bcrypt's errors do not carry the password
			}
			hash = string(b)
		}
		keep[id], out[i] = hash, hash
	}
	if !maps.Equal(keep, s.hashes) {
		s.hashes, s.hashesDirty = keep, true
	}
	if s.hashesDirty {
		if err := writeHashes(path, s.hashes); err != nil {
			return out, err
		}
		s.hashesDirty = false
	}
	return out, nil
}

func (s *Store) loginID(l Login) string {
	mac := hmac.New(sha256.New, s.key)
	frame(mac, "password-hash", l.User, l.Password.value)
	return hex.EncodeToString(mac.Sum(nil))
}

// readHashes reads "<id> <hash>" lines. A line that is not one is dropped: its hash is made again.
func readHashes(path string) (map[string]string, error) {
	data, err := os.ReadFile(path)
	if err != nil && !errors.Is(err, fs.ErrNotExist) {
		return nil, err
	}
	out := map[string]string{}
	for line := range strings.Lines(string(data)) {
		id, hash, ok := strings.Cut(strings.TrimSpace(line), " ")
		if _, err := bcrypt.Cost([]byte(hash)); ok && err == nil {
			out[id] = hash
		}
	}
	return out, nil
}

func writeHashes(path string, hashes map[string]string) error {
	if len(hashes) == 0 {
		if err := os.Remove(path); err != nil && !errors.Is(err, fs.ErrNotExist) {
			return err
		}
		return nil
	}
	var b strings.Builder
	for _, id := range slices.Sorted(maps.Keys(hashes)) {
		b.WriteString(id + " " + hashes[id] + "\n")
	}
	return replace(path, []byte(b.String()))
}
