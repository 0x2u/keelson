// Package sitecheck visits sites the way a visitor from the internet does: the name is resolved, the certificate must
// verify, and the answer must not be an error of the server. It is what one server does for the sites of another, whose own
// checks cannot see a broken name, a closed port or an expired certificate.
package sitecheck

import (
	"context"
	"crypto/tls"
	"crypto/x509"
	"errors"
	"net"
	"net/http"
	"net/netip"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/0x2u/keelson/agent/internal/apitypes"
)

// UserAgent is what a check calls itself: the counts of the traffic leave out the requests that carry it.
const UserAgent = "keelson-site-check"

const (
	// visitTimeout bounds one visit, from the name to the headers of the answer.
	visitTimeout = 10 * time.Second
	// atOnce is how many sites are visited at the same time.
	atOnce = 10
)

// errPrivate refuses to connect to an address that is not on the internet: this server's own network is not the caller's
// to look into.
var errPrivate = errors.New("the address is not public")

// Checker visits sites.
type Checker struct {
	client *http.Client
}

// New returns a checker that connects to public addresses only.
func New() *Checker {
	return newChecker("443", nil, func(a netip.Addr) bool { return public(a) })
}

func newChecker(port string, roots *x509.CertPool, allowed func(netip.Addr) bool) *Checker {
	dialer := &net.Dialer{Timeout: visitTimeout, Control: func(_, address string, _ syscall.RawConn) error {
		// Asked for each address the name resolved to, just before the connection: a name cannot change in between.
		a, err := netip.ParseAddrPort(address)
		if err != nil || !allowed(a.Addr().Unmap()) {
			return errPrivate
		}
		return nil
	}}
	return &Checker{client: &http.Client{
		Timeout: visitTimeout,
		// A redirect is an answer: where it leads is another site.
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
		Transport: &http.Transport{
			DialContext: func(ctx context.Context, network, address string) (net.Conn, error) {
				host, _, err := net.SplitHostPort(address)
				if err != nil {
					return nil, err
				}
				return dialer.DialContext(ctx, network, net.JoinHostPort(host, port))
			},
			TLSClientConfig:        &tls.Config{MinVersion: tls.VersionTLS12, RootCAs: roots},
			ForceAttemptHTTP2:      true,
			DisableKeepAlives:      true, // each visit is a new visitor
			MaxResponseHeaderBytes: 64 << 10,
		},
	}}
}

// ValidHost says whether a name can be visited: a full host name, and neither an address nor a wildcard.
func ValidHost(host string) bool {
	if len(host) == 0 || len(host) > 253 || !strings.Contains(host, ".") {
		return false
	}
	if _, err := netip.ParseAddr(host); err == nil {
		return false
	}
	for label := range strings.SplitSeq(host, ".") {
		if len(label) == 0 || len(label) > 63 || label[0] == '-' || label[len(label)-1] == '-' {
			return false
		}
		for _, c := range []byte(label) {
			if (c < 'a' || c > 'z') && (c < '0' || c > '9') && c != '-' && c != '_' {
				return false
			}
		}
	}
	return true
}

// Check visits every host and returns what it found, in their order.
func (c *Checker) Check(ctx context.Context, hosts []string) []apitypes.SiteVisit {
	out := make([]apitypes.SiteVisit, len(hosts))
	slots := make(chan struct{}, atOnce)
	var wg sync.WaitGroup
	for i, host := range hosts {
		slots <- struct{}{}
		wg.Go(func() {
			defer func() { <-slots }()
			out[i] = c.visit(ctx, host)
		})
	}
	wg.Wait()
	return out
}

func (c *Checker) visit(ctx context.Context, host string) apitypes.SiteVisit {
	v := apitypes.SiteVisit{Host: host}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, "https://"+host+"/", nil)
	if err != nil {
		v.Outcome = apitypes.SiteUnreachable
		return v
	}
	req.Header.Set("User-Agent", UserAgent)
	req.Header.Set("Accept", "*/*")
	start := time.Now()
	resp, err := c.client.Do(req)
	v.DurationMs = time.Since(start).Milliseconds()
	if err != nil {
		v.Outcome = outcomeOf(err)
		return v
	}
	resp.Body.Close()
	v.Status = resp.StatusCode
	v.Outcome = apitypes.SiteUp
	if resp.StatusCode >= 500 {
		v.Outcome = apitypes.SiteError
	}
	return v
}

func outcomeOf(err error) apitypes.SiteOutcome {
	var (
		dns  *net.DNSError
		cert *tls.CertificateVerificationError
		// The proxy has no certificate for the name: it ends the handshake with an alert.
		alert tls.AlertError
		op    *net.OpError
	)
	switch {
	case errors.Is(err, errPrivate):
		return apitypes.SitePrivate
	case errors.As(err, &dns):
		if dns.IsNotFound {
			return apitypes.SiteNoName
		}
		return apitypes.SiteUnresolved
	case errors.As(err, &cert), errors.As(err, &alert), errors.As(err, &op) && op.Op == "remote error":
		return apitypes.SiteBadCertificate
	}
	return apitypes.SiteUnreachable
}

// Addresses that are global by their form and lead nowhere on the internet.
var reserved = []netip.Prefix{
	netip.MustParsePrefix("0.0.0.0/8"), netip.MustParsePrefix("100.64.0.0/10"), netip.MustParsePrefix("192.0.0.0/24"),
	netip.MustParsePrefix("198.18.0.0/15"), netip.MustParsePrefix("240.0.0.0/4"),
	// IPv4 addresses written as IPv6 ones: a translator would take the connection to the address inside.
	netip.MustParsePrefix("64:ff9b::/96"), netip.MustParsePrefix("64:ff9b:1::/48"), netip.MustParsePrefix("2002::/16"),
}

func public(a netip.Addr) bool {
	if !a.IsGlobalUnicast() || a.IsPrivate() {
		return false
	}
	for _, p := range reserved {
		if p.Contains(a) {
			return false
		}
	}
	return true
}
