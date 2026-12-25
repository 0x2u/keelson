package main

import (
	"crypto/x509"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/0x2u/keelson/agent/internal/install"
)

// The listener picks a renewed certificate up without a restart, and keeps serving the old pair while the files do not
// make one.
func TestServedCertificateFollowsItsFiles(t *testing.T) {
	ca, _, err := install.NewCA("t", time.Now())
	if err != nil {
		t.Fatal(err)
	}
	pair := func() install.Leaf {
		leaf, err := ca.IssueServer([]string{"127.0.0.1"}, time.Now())
		if err != nil {
			t.Fatal(err)
		}
		return leaf
	}
	dir := t.TempDir()
	certFile, keyFile := filepath.Join(dir, "server.crt"), filepath.Join(dir, "server.key")
	stamp := time.Now()
	write := func(path string, data []byte) {
		t.Helper()
		if err := os.WriteFile(path, data, 0o600); err != nil {
			t.Fatal(err)
		}
		// A file system's clock is coarse: make every write visibly a new one.
		stamp = stamp.Add(time.Second)
		if err := os.Chtimes(path, stamp, stamp); err != nil {
			t.Fatal(err)
		}
	}
	first, second := pair(), pair()
	write(certFile, first.CertPEM)
	write(keyFile, first.KeyPEM)
	served, err := loadServerCert(certFile, keyFile)
	if err != nil {
		t.Fatal(err)
	}
	var renewed []*x509.Certificate
	failures := 0
	served.renewed = func(c *x509.Certificate) { renewed = append(renewed, c) }
	served.failed = func(error) { failures++ }
	original := served.current().Leaf

	write(certFile, second.CertPEM) // the key of another certificate is still there
	served.current()
	if !served.current().Leaf.Equal(original) || failures != 1 || len(renewed) != 0 {
		t.Fatalf("a pair that does not match: %d failures, %d renewals", failures, len(renewed))
	}
	write(keyFile, second.KeyPEM)
	if got := served.current().Leaf; got.Equal(original) || len(renewed) != 1 || !renewed[0].Equal(got) {
		t.Fatalf("the new pair was not taken: %d renewals", len(renewed))
	}
}
