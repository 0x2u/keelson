package notify

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"mime"
	"mime/quotedprintable"
	"net"
	"net/mail"
	"net/smtp"
	"net/textproto"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode"
)

// defaultSMTPPort is the submission port, where the connection starts in clear and is upgraded with STARTTLS.
const defaultSMTPPort = 587

// Email sends events as plain text mail through an SMTP relay.
//
// The connection is encrypted before anything but the greeting is said: TLS from the start on ports 465 and 2465,
// STARTTLS on the others, with the relay's certificate verified either way. A relay on the machine itself (a loopback
// address) is the exception: what is said to it never leaves, and its certificate is usually one nobody signed.
type Email struct {
	name     string
	host     string
	port     int
	username string
	password string
	from     mail.Address
	to       []*mail.Address

	// dial and roots are replaced by the tests; nil is the network and the system's certificate authorities.
	dial  func(ctx context.Context, network, addr string) (net.Conn, error)
	roots *x509.CertPool
}

// Name is the connection.
func (m *Email) Name() string { return m.name }

func implicitTLS(port int) bool { return port == 465 || port == 2465 }

func isLoopback(host string) bool {
	ip := net.ParseIP(host)
	return strings.EqualFold(host, "localhost") || ip != nil && ip.IsLoopback()
}

// enhancedStatus is the class.subject.detail code of an SMTP answer (RFC 3463).
var enhancedStatus = regexp.MustCompile(`^[245]\.\d{1,3}\.\d{1,3}`)

// smtpError says which step failed. An answer of the relay keeps its codes and loses its words, which may repeat what it
// was sent, the password included. A 5xx is final, a 4xx asks to be tried again.
func smtpError(step string, err error) error {
	var answer *textproto.Error
	if errors.As(err, &answer) {
		msg := fmt.Sprintf("smtp: %s: the server answered %d", step, answer.Code)
		if s := enhancedStatus.FindString(answer.Msg); s != "" {
			msg += " " + s
		}
		return rejection{msg: msg, permanent: answer.Code >= 500}
	}
	return fmt.Errorf("smtp: %s: %w", step, err)
}

// Send delivers the event to every recipient, or to none: a relay that refuses one of them fails the delivery, so that a
// mistyped address is seen at once instead of one person silently never being told.
func (m *Email) Send(ctx context.Context, e Event) (err error) {
	ctx, cancel := context.WithTimeout(ctx, sendTimeout)
	defer cancel()
	// A conversation cut by the deadline ends in whatever error the closed connection gives: say it was the time.
	defer func() {
		if err != nil && ctx.Err() != nil {
			err = fmt.Errorf("smtp: %w", ctx.Err())
		}
	}()

	dial := m.dial
	if dial == nil {
		dial = (&net.Dialer{}).DialContext
	}
	conn, err := dial(ctx, "tcp", net.JoinHostPort(m.host, strconv.Itoa(m.port)))
	if err != nil {
		return fmt.Errorf("smtp: connect: %w", err)
	}
	defer conn.Close()
	// net/smtp knows no context: the deadline and the cancellation act on the connection.
	if d, ok := ctx.Deadline(); ok {
		if err := conn.SetDeadline(d); err != nil {
			return fmt.Errorf("smtp: connect: %w", err)
		}
	}
	defer context.AfterFunc(ctx, func() { conn.Close() })()

	secure := &tls.Config{ServerName: m.host, RootCAs: m.roots, MinVersion: tls.VersionTLS12}
	if implicitTLS(m.port) {
		conn = tls.Client(conn, secure)
	}
	c, err := smtp.NewClient(conn, m.host)
	if err != nil {
		return smtpError("greeting", err)
	}
	defer c.Close()
	if !implicitTLS(m.port) && !isLoopback(m.host) {
		if ok, _ := c.Extension("STARTTLS"); !ok {
			return rejection{msg: "smtp: the server offers no STARTTLS, so nothing was sent", permanent: true}
		}
		if err := c.StartTLS(secure); err != nil {
			return smtpError("STARTTLS", err)
		}
	}
	if m.username != "" {
		if err := m.authenticate(c); err != nil {
			return err
		}
	}
	if err := c.Mail(m.from.Address); err != nil {
		return smtpError("sender", err)
	}
	for _, r := range m.to {
		if err := c.Rcpt(r.Address); err != nil {
			return smtpError("recipient", err)
		}
	}
	w, err := c.Data()
	if err != nil {
		return smtpError("data", err)
	}
	// The writer of net/smtp doubles a leading dot, so a line of the message cannot end it.
	if _, err := w.Write(m.message(e, time.Now())); err != nil {
		return smtpError("data", err)
	}
	if err := w.Close(); err != nil {
		return smtpError("data", err)
	}
	// The relay has taken the message: how the goodbye goes changes nothing.
	_ = c.Quit()
	return nil
}

// authenticate uses PLAIN, or LOGIN for the relays that only know that one. Send has made sure the connection is
// encrypted or stays on this machine.
func (m *Email) authenticate(c *smtp.Client) error {
	_, mechanisms := c.Extension("AUTH")
	offered := strings.Fields(strings.ToUpper(mechanisms))
	var auth smtp.Auth
	switch {
	case slices.Contains(offered, "PLAIN"):
		auth = smtp.PlainAuth("", m.username, m.password, m.host)
	case slices.Contains(offered, "LOGIN"):
		auth = &loginAuth{username: m.username, password: m.password}
	default:
		return rejection{msg: "smtp: the server offers neither PLAIN nor LOGIN authentication", permanent: true}
	}
	if err := c.Auth(auth); err != nil {
		return smtpError("authentication", err)
	}
	return nil
}

// loginAuth is the LOGIN mechanism: the server asks for the name, then for the password.
type loginAuth struct {
	username, password string
	asked              int
}

func (a *loginAuth) Start(*smtp.ServerInfo) (string, []byte, error) {
	a.asked = 0
	return "LOGIN", nil, nil
}

func (a *loginAuth) Next(_ []byte, more bool) ([]byte, error) {
	if !more {
		return nil, nil
	}
	a.asked++
	switch a.asked {
	case 1:
		return []byte(a.username), nil
	case 2:
		return []byte(a.password), nil
	}
	return nil, errors.New("the server asked for more than a name and a password")
}

// maxSubject bounds the subject, in characters: a title is one line, whatever it was made of.
const maxSubject = 200

// headerText makes text safe in a header: no control character (a line break would start a header of its own), encoded
// words for what is not ASCII (RFC 2047), folded between them.
func headerText(s string) string {
	s = strings.Map(func(r rune) rune {
		if unicode.IsControl(r) {
			return ' '
		}
		return r
	}, s)
	if r := []rune(s); len(r) > maxSubject {
		s = string(r[:maxSubject]) + "…"
	}
	return strings.ReplaceAll(mime.QEncoding.Encode("utf-8", s), "?= =?", "?=\r\n =?")
}

// message writes the mail. The addresses were parsed and are written back by net/mail; everything an event says is
// either in the subject, through headerText, or in the body, after the blank line.
func (m *Email) message(e Event, now time.Time) []byte {
	to := make([]string, len(m.to))
	for i, a := range m.to {
		to[i] = a.String()
	}
	id := make([]byte, 16)
	_, _ = rand.Read(id) // crypto/rand does not fail
	_, domain, _ := strings.Cut(m.from.Address, "@")

	var b bytes.Buffer
	header := func(name, value string) { b.WriteString(name + ": " + value + "\r\n") }
	header("Date", now.Format(time.RFC1123Z))
	header("From", m.from.String())
	header("To", strings.Join(to, ",\r\n "))
	header("Subject", headerText("["+e.Server+"] "+e.Title))
	header("Message-ID", "<"+hex.EncodeToString(id)+"@"+domain+">")
	header("Auto-Submitted", "auto-generated")
	header("MIME-Version", "1.0")
	header("Content-Type", "text/plain; charset=utf-8")
	header("Content-Transfer-Encoding", "quoted-printable")
	b.WriteString("\r\n")
	// The writer ends every line with CRLF, whatever the text used, and keeps them short.
	q := quotedprintable.NewWriter(&b)
	_, _ = io.WriteString(q, PlainText(e)+"\n")
	_ = q.Close()
	return b.Bytes()
}
