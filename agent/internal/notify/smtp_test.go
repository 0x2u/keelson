package notify

import (
	"bufio"
	"context"
	"crypto/tls"
	"crypto/x509"
	"encoding/base64"
	"io"
	"mime"
	"mime/quotedprintable"
	"net"
	"net/http"
	"net/http/httptest"
	"net/mail"
	"net/textproto"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"
)

const smtpPassword = "hunter2-PASSWORD"

// fakeSMTP is an SMTP relay that records what it is told.
type fakeSMTP struct {
	cert      tls.Certificate
	roots     *x509.CertPool
	implicit  bool
	startTLS  bool
	auth      string // the mechanisms offered, "" for none
	authReply string // "" accepts
	rcptReply string // "" accepts
	mute      bool   // accepts the connection and says nothing

	addr string

	mu       sync.Mutex
	commands []string // the verbs, with "TLS" where the connection was upgraded
	logins   []string // the decoded credentials
	messages []string
}

// newFakeSMTP starts the relay once options has set it up. Its certificate is httptest's, valid for *.example.com.
func newFakeSMTP(t *testing.T, options func(*fakeSMTP)) *fakeSMTP {
	t.Helper()
	web := httptest.NewTLSServer(http.NotFoundHandler())
	t.Cleanup(web.Close)
	f := &fakeSMTP{cert: web.TLS.Certificates[0], roots: x509.NewCertPool(), startTLS: true, auth: "PLAIN LOGIN"}
	f.roots.AddCert(web.Certificate())
	if options != nil {
		options(f)
	}
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { l.Close() })
	f.addr = l.Addr().String()
	go func() {
		for {
			conn, err := l.Accept()
			if err != nil {
				return
			}
			go f.serve(conn)
		}
	}()
	return f
}

func (f *fakeSMTP) record(s string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.commands = append(f.commands, s)
}

func (f *fakeSMTP) serve(conn net.Conn) {
	defer func() { conn.Close() }()
	if f.mute {
		_, _ = io.Copy(io.Discard, conn)
		return
	}
	tlsConfig := &tls.Config{Certificates: []tls.Certificate{f.cert}}
	if f.implicit {
		conn = tls.Server(conn, tlsConfig)
		f.record("TLS")
	}
	r := textproto.NewReader(bufio.NewReader(conn))
	say := func(line string) { _, _ = io.WriteString(conn, line+"\r\n") }
	decode := func(s string) string {
		b, _ := base64.StdEncoding.DecodeString(s)
		return string(b)
	}
	secure := f.implicit
	say("220 relay ready")
	for {
		line, err := r.ReadLine()
		if err != nil {
			return
		}
		verb, rest, _ := strings.Cut(line, " ")
		verb = strings.ToUpper(verb)
		f.record(verb)
		switch verb {
		case "EHLO":
			ext := []string{"relay"}
			if f.startTLS && !secure {
				ext = append(ext, "STARTTLS")
			}
			if f.auth != "" {
				ext = append(ext, "AUTH "+f.auth)
			}
			for i, e := range ext {
				if i < len(ext)-1 {
					say("250-" + e)
				} else {
					say("250 " + e)
				}
			}
		case "STARTTLS":
			say("220 go on")
			conn, secure = tls.Server(conn, tlsConfig), true
			r = textproto.NewReader(bufio.NewReader(conn))
			f.record("TLS")
		case "AUTH":
			mechanism, initial, _ := strings.Cut(rest, " ")
			login := decode(initial)
			if mechanism == "LOGIN" {
				say("334 " + base64.StdEncoding.EncodeToString([]byte("Username:")))
				name, _ := r.ReadLine()
				say("334 " + base64.StdEncoding.EncodeToString([]byte("Password:")))
				password, _ := r.ReadLine()
				login = decode(name) + " " + decode(password)
			}
			f.mu.Lock()
			f.logins = append(f.logins, login)
			f.mu.Unlock()
			if f.authReply != "" {
				say(f.authReply)
				continue
			}
			say("235 2.7.0 ok")
		case "MAIL":
			say("250 ok")
		case "RCPT":
			if f.rcptReply != "" {
				say(f.rcptReply)
				continue
			}
			say("250 ok")
		case "DATA":
			say("354 go on")
			b, err := r.ReadDotBytes() // undoes the dot-stuffing, and only ends at a lone dot
			if err != nil {
				return
			}
			f.mu.Lock()
			f.messages = append(f.messages, string(b))
			f.mu.Unlock()
			say("250 queued")
		case "QUIT":
			say("221 bye")
			return
		default:
			say("502 no")
		}
	}
}

func (f *fakeSMTP) seen() (commands, logins, messages []string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return slices.Clone(f.commands), slices.Clone(f.logins), slices.Clone(f.messages)
}

// sender is the mail channel of an smtp connection to the relay, whatever host and port it names.
func (f *fakeSMTP) sender(t *testing.T, plain map[string]string) *Email {
	t.Helper()
	fields := map[string]string{"host": "smtp.example.com", "from": "Keelson <alerts@example.com>", "to": "ops@example.com, On call <oncall@example.com>", "username": "alerts@example.com"}
	for k, v := range plain {
		if fields[k] = v; v == "" {
			delete(fields, k)
		}
	}
	conns := fakeConns{"smtp/x": {fields, {"password": smtpPassword}}}
	p, err := buildPlan(loadConfig(t, connectionBlock(conns, "smtp/x")+"notifications: {channels: [smtp/x]}\n"), conns)
	if err != nil {
		t.Fatal(err)
	}
	m := p.senders[0].(*Email)
	m.roots = f.roots
	m.dial = func(ctx context.Context, network, _ string) (net.Conn, error) {
		return (&net.Dialer{}).DialContext(ctx, network, f.addr)
	}
	return m
}

func TestAMailIsSentOverSTARTTLSWithAPlainTextBody(t *testing.T) {
	f := newFakeSMTP(t, nil)
	e := event(EventDeploymentFailed)
	e.Title, e.Message = "web: déploiement raté", "line one\n.\n.hidden\nRCPT TO:<evil@example.com>\n"+strings.Repeat("long ", 300)
	if err := f.sender(t, nil).Send(context.Background(), e); err != nil {
		t.Fatal(err)
	}
	commands, logins, messages := f.seen()
	want := []string{"EHLO", "STARTTLS", "TLS", "EHLO", "AUTH", "MAIL", "RCPT", "RCPT", "DATA", "QUIT"}
	if !slices.Equal(commands, want) {
		t.Errorf("the conversation was %v, want %v", commands, want)
	}
	if len(logins) != 1 || logins[0] != "\x00alerts@example.com\x00"+smtpPassword {
		t.Errorf("logins %q", logins)
	}
	if len(messages) != 1 {
		t.Fatalf("%d messages", len(messages))
	}
	msg, err := mail.ReadMessage(strings.NewReader(messages[0]))
	if err != nil {
		t.Fatal(err)
	}
	subject, err := new(mime.WordDecoder).DecodeHeader(msg.Header.Get("Subject"))
	if err != nil || subject != "[vps-1] web: déploiement raté" {
		t.Errorf("subject %q (%v)", subject, err)
	}
	if _, err := msg.Header.Date(); err != nil {
		t.Errorf("date: %v", err)
	}
	if id := msg.Header.Get("Message-Id"); !strings.HasSuffix(id, "@example.com>") || len(id) < 30 {
		t.Errorf("message id %q", id)
	}
	to, err := msg.Header.AddressList("To")
	if err != nil || len(to) != 2 || to[1].Name != "On call" {
		t.Errorf("to %v (%v)", to, err)
	}
	if ct := msg.Header.Get("Content-Type"); ct != "text/plain; charset=utf-8" || msg.Header.Get("Mime-Version") != "1.0" {
		t.Errorf("content type %q", ct)
	}
	body, err := io.ReadAll(quotedprintable.NewReader(msg.Body))
	if err != nil {
		t.Fatal(err)
	}
	// The fake has turned CRLF into LF and removed the stuffed dots: what is left is the event's own text.
	if got, want := strings.ReplaceAll(string(body), "\r\n", "\n"), PlainText(e)+"\n"; got != want {
		t.Errorf("body:\n%q\nwant\n%q", got, want)
	}
}

func TestNothingAnEventSaysBecomesAHeader(t *testing.T) {
	f := newFakeSMTP(t, nil)
	e := event(EventServiceDown)
	e.Server, e.Title = "vps\r\nBcc: a@evil.example", "down\r\n\r\nforged body\nX-Forged: yes "+strings.Repeat("é", 500)
	if err := f.sender(t, nil).Send(context.Background(), e); err != nil {
		t.Fatal(err)
	}
	_, _, messages := f.seen()
	msg, err := mail.ReadMessage(strings.NewReader(messages[0]))
	if err != nil {
		t.Fatal(err)
	}
	if msg.Header.Get("Bcc") != "" || msg.Header.Get("X-Forged") != "" {
		t.Errorf("injected headers: %v", msg.Header)
	}
	head, _, _ := strings.Cut(messages[0], "\n\n")
	for _, line := range strings.Split(head, "\n") {
		if len(line) > 200 {
			t.Errorf("a header line of %d bytes: %q", len(line), line)
		}
	}
}

func TestTLSFromTheStartOnPort465(t *testing.T) {
	f := newFakeSMTP(t, func(f *fakeSMTP) { f.implicit = true })
	if err := f.sender(t, map[string]string{"port": "465"}).Send(context.Background(), event("x")); err != nil {
		t.Fatal(err)
	}
	if commands, _, messages := f.seen(); commands[0] != "TLS" || slices.Contains(commands, "STARTTLS") || len(messages) != 1 {
		t.Errorf("%v", commands)
	}
}

func TestARelayThatDoesNotEncryptIsToldNothing(t *testing.T) {
	f := newFakeSMTP(t, func(f *fakeSMTP) { f.startTLS = false })
	err := f.sender(t, nil).Send(context.Background(), event("x"))
	if err == nil || !strings.Contains(err.Error(), "STARTTLS") || !permanent(err) || Reason(err) != "rejected" {
		t.Errorf("%v", err)
	}
	if commands, _, _ := f.seen(); slices.Contains(commands, "AUTH") || slices.Contains(commands, "MAIL") {
		t.Errorf("sent in clear: %v", commands)
	}
}

func TestACertificateNobodyVouchesForIsRefusedBeforeTheLogin(t *testing.T) {
	for name, plain := range map[string]map[string]string{"unknown authority": nil, "another name": {"host": "smtp.other.test"}} {
		f := newFakeSMTP(t, nil)
		m := f.sender(t, plain)
		if name == "unknown authority" {
			m.roots = x509.NewCertPool()
		}
		err := m.Send(context.Background(), event("x"))
		if err == nil || !strings.Contains(err.Error(), "certificate") {
			t.Errorf("%s: %v", name, err)
		}
		if _, logins, messages := f.seen(); len(logins)+len(messages) != 0 {
			t.Errorf("%s: told %v %v", name, logins, messages)
		}
	}
}

func TestARelayOnTheMachineIsSpokenToInClear(t *testing.T) {
	f := newFakeSMTP(t, nil) // it offers STARTTLS, which a relay on the machine usually cannot back with a certificate
	if err := f.sender(t, map[string]string{"host": "127.0.0.1", "username": ""}).Send(context.Background(), event("x")); err != nil {
		t.Fatal(err)
	}
	if commands, logins, messages := f.seen(); slices.Contains(commands, "STARTTLS") || len(logins) != 0 || len(messages) != 1 {
		t.Errorf("%v %v", commands, logins)
	}
}

func TestLOGINIsUsedByARelayThatKnowsNothingElse(t *testing.T) {
	f := newFakeSMTP(t, func(f *fakeSMTP) { f.auth = "LOGIN" })
	if err := f.sender(t, nil).Send(context.Background(), event("x")); err != nil {
		t.Fatal(err)
	}
	if _, logins, _ := f.seen(); len(logins) != 1 || logins[0] != "alerts@example.com "+smtpPassword {
		t.Errorf("%q", logins)
	}
}

func TestARefusalOfTheRelayIsFinalOrNotByItsCodeAndNeverRepeatsTheAnswer(t *testing.T) {
	echo := " you said " + smtpPassword + " " + base64.StdEncoding.EncodeToString([]byte("\x00alerts@example.com\x00"+smtpPassword))
	for name, tc := range map[string]struct {
		options   func(*fakeSMTP)
		says      string
		permanent bool
		attempts  int
	}{
		"bad password":            {func(f *fakeSMTP) { f.authReply = "535 5.7.8" + echo }, "authentication: the server answered 535 5.7.8", true, 1},
		"unknown recipient":       {func(f *fakeSMTP) { f.rcptReply = "550 5.1.1" + echo }, "recipient: the server answered 550 5.1.1", true, 1},
		"busy, try again":         {func(f *fakeSMTP) { f.rcptReply = "451 4.3.0" + echo }, "recipient: the server answered 451 4.3.0", false, attempts},
		"no authentication there": {func(f *fakeSMTP) { f.auth = "" }, "no authentication", true, 1},
	} {
		t.Run(name, func(t *testing.T) {
			f := newFakeSMTP(t, tc.options)
			if tc.says == "no authentication" {
				tc.says = "neither PLAIN nor LOGIN"
			}
			m := f.sender(t, nil)
			err := m.Send(context.Background(), event("x"))
			if err == nil || !strings.Contains(err.Error(), tc.says) || permanent(err) != tc.permanent || Reason(err) != "rejected" {
				t.Fatalf("%v (permanent %v)", err, permanent(err))
			}
			if strings.Contains(err.Error(), "PASSWORD") || strings.Contains(err.Error(), "you said") {
				t.Errorf("the error repeats the server's words: %v", err)
			}
			n := New(quiet)
			n.sleep = func(context.Context, time.Duration) error { return nil }
			before, _, _ := f.seen()
			if err := n.sendWithRetry(context.Background(), m, event("x")); err == nil {
				t.Fatal("delivered")
			}
			after, _, messages := f.seen()
			tries := 0
			for _, c := range after[len(before):] {
				if c == "TLS" {
					tries++
				}
			}
			if tries != tc.attempts || len(messages) != 0 {
				t.Errorf("%d attempts, want %d; %d messages", tries, tc.attempts, len(messages))
			}
		})
	}
}

func TestARelayThatSaysNothingTimesOut(t *testing.T) {
	f := newFakeSMTP(t, func(f *fakeSMTP) { f.mute = true })
	ctx, cancel := context.WithTimeout(context.Background(), 100*time.Millisecond)
	defer cancel()
	err := f.sender(t, nil).Send(ctx, event("x"))
	if Reason(err) != "timeout" {
		t.Errorf("%v: %s", err, Reason(err))
	}
}

func TestWhatMakesAnSmtpConnectionAChannel(t *testing.T) {
	build := func(plain, secret map[string]string) (*Email, error) {
		conns := fakeConns{"smtp/x": {plain, secret}}
		p, err := buildPlan(loadConfig(t, "connections:\n  smtp/x: {type: smtp, host: smtp.example.com}\nnotifications: {channels: [smtp/x]}\n"), conns)
		if err != nil || len(p.senders) == 0 {
			return nil, err
		}
		return p.senders[0].(*Email), nil
	}
	m, err := build(map[string]string{"host": "smtp.example.com", "username": "bot@example.com", "to": "a@example.com"}, map[string]string{"password": " p\n"})
	if err != nil || m.port != 587 || m.from.Address != "bot@example.com" || m.password != "p" {
		t.Errorf("the port and the sender default: %+v (%v)", m, err)
	}
	for name, tc := range map[string]struct {
		fields map[string]string
		want   string
	}{
		"nobody to write to": {map[string]string{"host": "h", "from": "a@example.com"}, "no recipient"},
		"a second line":      {map[string]string{"host": "h", "from": "a@example.com", "to": "a@example.com\r\nBcc: x@evil.example"}, "one line"},
		"not addresses":      {map[string]string{"host": "h", "from": "a@example.com", "to": "ops"}, "mail addresses"},
		"nobody to be":       {map[string]string{"host": "h", "username": "apikey", "to": "a@example.com"}, `"from" is not set`},
		"a port in the host": {map[string]string{"host": "h:587", "from": "a@example.com", "to": "a@example.com"}, "without a scheme or a port"},
		"a port of words":    {map[string]string{"host": "h", "port": "tls", "from": "a@example.com", "to": "a@example.com"}, "port number"},
	} {
		if _, err := build(tc.fields, map[string]string{"password": "p"}); err == nil || !strings.Contains(err.Error(), tc.want) || !strings.Contains(err.Error(), "smtp/x") {
			t.Errorf("%s: %v", name, err)
		}
	}
}

// A file written before `to` existed keeps working: the connection serves services, and only naming it as a channel asks
// for a recipient.
func TestAnSmtpConnectionOfBeforeIsStillGoodForAService(t *testing.T) {
	conns := fakeConns{"smtp/x": {{"host": "smtp.example.com", "from": "a@example.com"}, {"password": "p"}}, "telegram/ops": connections["telegram/ops"]}
	cfg := loadConfig(t, connectionBlock(conns, "smtp/x", "telegram/ops")+"notifications: {channels: [telegram/ops]}\n",
		"project: shop\nservices:\n  web:\n    kind: container\n    image: nginx\n    uses: [{connection: smtp/x}]\n")
	if p, err := buildPlan(cfg, conns); err != nil || names(p.senders) != "telegram/ops" {
		t.Errorf("%v %+v", err, p)
	}
}
