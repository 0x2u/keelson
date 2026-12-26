package main

import (
	"crypto/tls"
	"crypto/x509"
	"fmt"
	"net"
	"net/http"
	"os"
	"sync"
	"time"
)

// serverCert is the listener's certificate, read again when its files change: `keelson-agent sync-host` renews them
// while the agent runs. A pair that cannot be read (one file written and not yet the other) leaves the one in use.
type serverCert struct {
	certFile, keyFile string
	// renewed and failed are told what happened to a changed file; both may be nil.
	renewed func(*x509.Certificate)
	failed  func(error)

	mu           sync.Mutex
	cert         *tls.Certificate
	seen, broken [2]fileStamp
}

type fileStamp struct {
	modTime time.Time
	size    int64
}

func stamps(files ...string) (out [2]fileStamp) {
	for i, f := range files {
		if fi, err := os.Stat(f); err == nil {
			out[i] = fileStamp{fi.ModTime(), fi.Size()}
		}
	}
	return out
}

func loadServerCert(certFile, keyFile string) (*serverCert, error) {
	s := &serverCert{certFile: certFile, keyFile: keyFile, seen: stamps(certFile, keyFile)}
	cert, err := tls.LoadX509KeyPair(certFile, keyFile)
	if err != nil {
		return nil, fmt.Errorf("the TLS certificate: %w", err)
	}
	s.cert = &cert
	return s, nil
}

// current returns the certificate to serve with.
func (s *serverCert) current() *tls.Certificate {
	s.mu.Lock()
	defer s.mu.Unlock()
	now := stamps(s.certFile, s.keyFile)
	if now == s.seen {
		return s.cert
	}
	cert, err := tls.LoadX509KeyPair(s.certFile, s.keyFile)
	if err != nil {
		if now != s.broken && s.failed != nil {
			s.failed(err)
		}
		s.broken = now
		return s.cert
	}
	changed := !cert.Leaf.Equal(s.cert.Leaf)
	s.cert, s.seen = &cert, now
	if changed && s.renewed != nil {
		s.renewed(cert.Leaf)
	}
	return s.cert
}

func (s *serverCert) get(*tls.ClientHelloInfo) (*tls.Certificate, error) { return s.current(), nil }

const (
	// tlsHandshakeTimeout is how long a new connection has to finish its TLS handshake and send its first request byte.
	// Go's server leaves a stalled handshake alone, so a few hundred idle sockets would hold the agent's whole budget.
	tlsHandshakeTimeout = 10 * time.Second
	// maxConns caps the connections the agent holds at once; a connection past it waits in the kernel's backlog.
	maxConns = 256
)

// handshakeDeadline is an http.Server.ConnState hook: a connection must be active (its handshake done, a request on
// its way) within d of being accepted. After that the server's own timeouts apply.
func handshakeDeadline(d time.Duration) func(net.Conn, http.ConnState) {
	return func(c net.Conn, s http.ConnState) {
		switch s {
		case http.StateNew:
			_ = c.SetDeadline(time.Now().Add(d))
		case http.StateActive:
			_ = c.SetDeadline(time.Time{})
		}
	}
}

// capListener limits how many accepted connections are open at once: Accept waits for a slot, which a closing
// connection gives back.
func capListener(ln net.Listener, max int) net.Listener {
	return &cappedListener{Listener: ln, slots: make(chan struct{}, max), done: make(chan struct{})}
}

type cappedListener struct {
	net.Listener
	slots chan struct{}
	done  chan struct{}
	once  sync.Once
}

func (l *cappedListener) Accept() (net.Conn, error) {
	select {
	case l.slots <- struct{}{}:
	case <-l.done:
		return nil, net.ErrClosed
	}
	c, err := l.Listener.Accept()
	if err != nil {
		<-l.slots
		return nil, err
	}
	return &cappedConn{Conn: c, release: func() { <-l.slots }}, nil
}

func (l *cappedListener) Close() error {
	l.once.Do(func() { close(l.done) })
	return l.Listener.Close()
}

type cappedConn struct {
	net.Conn
	once    sync.Once
	release func()
}

func (c *cappedConn) Close() error {
	err := c.Conn.Close()
	c.once.Do(c.release)
	return err
}
