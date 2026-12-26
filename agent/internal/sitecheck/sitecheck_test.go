package sitecheck

import (
	"context"
	"crypto/tls"
	"crypto/x509"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"net/url"
	"testing"

	"github.com/0x2u/keelson/agent/internal/apitypes"
)

func anyAddress(netip.Addr) bool { return true }

func portOf(t *testing.T, raw string) string {
	t.Helper()
	u, err := url.Parse(raw)
	if err != nil {
		t.Fatal(err)
	}
	return u.Port()
}

func TestAVisitSaysWhatAVisitorGets(t *testing.T) {
	status := http.StatusOK
	var agent string
	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		agent = r.UserAgent()
		w.Header().Set("Location", "https://elsewhere.example.com/")
		w.WriteHeader(status)
	}))
	defer srv.Close()
	roots := x509.NewCertPool()
	roots.AddCert(srv.Certificate())
	port := portOf(t, srv.URL)
	visit := func(c *Checker) apitypes.SiteVisit { return c.Check(context.Background(), []string{"127.0.0.1"})[0] }

	trusting := newChecker(port, roots, anyAddress)
	for code, want := range map[int]apitypes.SiteOutcome{200: apitypes.SiteUp, 302: apitypes.SiteUp, 401: apitypes.SiteUp, 404: apitypes.SiteUp, 502: apitypes.SiteError} {
		status = code
		if v := visit(trusting); v.Outcome != want || v.Status != code {
			t.Errorf("%d: %+v", code, v)
		}
	}
	if agent != UserAgent {
		t.Errorf("the traffic cannot leave out %q", agent)
	}
	if v := visit(newChecker(port, nil, anyAddress)); v.Outcome != apitypes.SiteBadCertificate || v.Status != 0 {
		t.Errorf("a certificate nobody trusts: %+v", v)
	}
	if v := visit(newChecker(port, roots, public)); v.Outcome != apitypes.SitePrivate {
		t.Errorf("an address of this machine: %+v", v)
	}
	srv.Close()
	if v := visit(trusting); v.Outcome != apitypes.SiteUnreachable {
		t.Errorf("a closed port: %+v", v)
	}
}

// Caddy ends the handshake with an alert for a name it has no certificate for.
func TestAProxyWithoutACertificateForTheName(t *testing.T) {
	srv := httptest.NewUnstartedServer(http.NotFoundHandler())
	srv.TLS = &tls.Config{GetCertificate: func(*tls.ClientHelloInfo) (*tls.Certificate, error) { return nil, errors.New("none") }}
	srv.Config.ErrorLog = nil
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	tl := tls.NewListener(l, srv.TLS)
	defer tl.Close()
	go func() {
		for {
			c, err := tl.Accept()
			if err != nil {
				return
			}
			_ = c.(*tls.Conn).Handshake()
			c.Close()
		}
	}()
	_, port, _ := net.SplitHostPort(l.Addr().String())
	if v := newChecker(port, nil, anyAddress).Check(context.Background(), []string{"127.0.0.1"})[0]; v.Outcome != apitypes.SiteBadCertificate {
		t.Errorf("%+v", v)
	}
}

func TestANameThatLeadsNowhereIsNotAResolverThatFails(t *testing.T) {
	wrap := func(e *net.DNSError) error {
		return &url.Error{Op: "Get", Err: &net.OpError{Op: "dial", Err: fmt.Errorf("lookup: %w", e)}}
	}
	if got := outcomeOf(wrap(&net.DNSError{IsNotFound: true})); got != apitypes.SiteNoName {
		t.Error(got)
	}
	if got := outcomeOf(wrap(&net.DNSError{IsTimeout: true})); got != apitypes.SiteUnresolved {
		t.Error(got)
	}
}

func TestEveryHostGetsItsAnswerInOrder(t *testing.T) {
	hosts := make([]string, 3*atOnce)
	for i := range hosts {
		hosts[i] = fmt.Sprintf("127.0.0.%d", i+1)
	}
	for i, v := range newChecker("1", nil, public).Check(context.Background(), hosts) {
		if v.Host != hosts[i] || v.Outcome != apitypes.SitePrivate {
			t.Errorf("%d: %+v", i, v)
		}
	}
}

func TestOnlyPublicAddressesAreVisited(t *testing.T) {
	for addr, want := range map[string]bool{
		"203.0.113.9": true, "2001:db8::1": true,
		"127.0.0.1": false, "::1": false, "10.0.0.1": false, "172.17.0.1": false, "192.168.1.1": false, "169.254.169.254": false,
		"100.100.1.1": false, "0.0.0.0": false, "0.1.2.3": false, "::": false, "fd00::1": false, "fe80::1": false, "224.0.0.1": false,
		"255.255.255.255": false, "64:ff9b::a00:1": false, "2002:a00:1::1": false,
	} {
		if got := public(netip.MustParseAddr(addr)); got != want {
			t.Errorf("%s: %v", addr, got)
		}
	}
}

func TestValidHost(t *testing.T) {
	for host, want := range map[string]bool{
		"shop.example.com": true, "xn--caf-dma.example.com": true, "a_b.example.com": true,
		"": false, "localhost": false, "*.example.com": false, "203.0.113.9": false, "example.com:8443": false, "example.com/x": false,
		"user@example.com": false, "Shop.example.com": false, "a..com": false, "-a.com": false, "example.com.": false,
	} {
		if got := ValidHost(host); got != want {
			t.Errorf("%q: %v", host, got)
		}
	}
}
