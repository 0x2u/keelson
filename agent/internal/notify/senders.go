package notify

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"html"
	"io"
	"log/slog"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"syscall"
	"time"

	"github.com/0x2u/keelson/agent/internal/model"
)

var httpClient = &http.Client{Timeout: sendTimeout}

// pinnedClient is for an address that is itself the credential: a redirect is an answer, never followed with the message.
var pinnedClient = &http.Client{Timeout: sendTimeout, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}

// redact turns a transport error into one that is safe to log: Go puts the
// full URL in it, and the URL of a webhook or of the Telegram API carries a
// secret (a token in the path).
func redact(err error) error {
	var ue *url.Error
	if errors.As(err, &ue) {
		return fmt.Errorf("%s request failed: %w", strings.ToLower(ue.Op), ue.Err)
	}
	return err
}

// rejection is a channel that answered and refused the message (a status that is not 2xx, a bot that said not ok), as
// opposed to one that could not be reached. A permanent one would be answered the same way a second time.
type rejection struct {
	msg       string
	permanent bool
}

func (r rejection) Error() string { return r.msg }

// refusedWith is the refusal of an HTTP answer. A 4xx is about the request and stays true; a timeout (408, 425), a rate
// limit (429) and anything else may pass.
func refusedWith(status int, msg string) rejection {
	permanent := status/100 == 4 && status != http.StatusRequestTimeout && status != http.StatusTooEarly && status != http.StatusTooManyRequests
	return rejection{msg: msg, permanent: permanent}
}

func permanent(err error) bool {
	var rej rejection
	return errors.As(err, &rej) && rej.permanent
}

// Reason names why a delivery failed without quoting the error, which may carry a URL or a token: "timeout", "refused" (nothing
// listens there), "rejected" (the channel answered no) or "other".
func Reason(err error) string {
	var rej rejection
	var timeout interface{ Timeout() bool }
	switch {
	case errors.As(err, &rej):
		return "rejected"
	case errors.Is(err, context.DeadlineExceeded) || errors.As(err, &timeout) && timeout.Timeout():
		return "timeout"
	case errors.Is(err, syscall.ECONNREFUSED):
		return "refused"
	}
	return "other"
}

// Webhook posts events as JSON.
type Webhook struct {
	name   string
	url    string
	secret string
}

// NewWebhook returns the sender of the webhook connection name, posting to rawURL. A non-empty secret signs the body.
func NewWebhook(name, rawURL, secret string) *Webhook {
	return &Webhook{name: name, url: rawURL, secret: secret}
}

// Name is the connection, never the URL: its path often is the secret.
func (w *Webhook) Name() string { return w.name }

// Signature returns the value of X-Keelson-Signature for a body.
func Signature(secret string, body []byte) string {
	mac := hmac.New(sha256.New, []byte(secret))
	mac.Write(body)
	return "sha256=" + hex.EncodeToString(mac.Sum(nil))
}

// payload is what a webhook receives: the event, with no ref when it is about the server instead of three empty names.
func payload(e Event) any {
	type plain Event
	w := struct {
		plain
		Ref *model.Ref `json:"ref,omitempty"`
	}{plain: plain(e)}
	if e.Ref != (model.Ref{}) {
		w.Ref = &e.Ref
	}
	return w
}

// Send posts the event. Any 2xx answer is success.
func (w *Webhook) Send(ctx context.Context, e Event) error {
	body, err := json.Marshal(payload(e))
	if err != nil {
		return err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, w.url, bytes.NewReader(body))
	if err != nil {
		return redact(err)
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("User-Agent", "keelson-agent")
	req.Header.Set("X-Keelson-Event", e.Type)
	if w.secret != "" {
		req.Header.Set("X-Keelson-Signature", Signature(w.secret, body))
	}
	resp, err := httpClient.Do(req)
	if err != nil {
		return redact(err)
	}
	defer resp.Body.Close()
	_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 1<<16))
	if resp.StatusCode/100 != 2 {
		return refusedWith(resp.StatusCode, fmt.Sprintf("answered %d", resp.StatusCode))
	}
	return nil
}

// Telegram sends events to a chat through a bot.
type Telegram struct {
	name   string
	api    string
	token  string
	chatID string
	// thread is the topic of a forum group, 0 for the chat itself.
	thread int
}

// NewTelegram returns the sender of the telegram connection name, using the Bot API at api.
func NewTelegram(name, api, token, chatID string) *Telegram {
	return &Telegram{name: name, api: strings.TrimRight(api, "/"), token: token, chatID: chatID}
}

// Name is the connection.
func (t *Telegram) Name() string { return t.name }

var icons = map[string]string{SeverityInfo: "✅", SeverityWarning: "⚠️", SeverityCritical: "🔥"}

// linkText is what the link of a message reads.
const linkText = "Open in Keelson"

func icon(severity string) string {
	if i := icons[severity]; i != "" {
		return i
	}
	return "ℹ️"
}

// Text renders an event as Telegram HTML. Every dynamic part is escaped: an
// error message or an image tag must not be able to inject markup.
func Text(e Event) string {
	var b strings.Builder
	fmt.Fprintf(&b, "%s <b>%s</b>", icon(e.Severity), html.EscapeString(e.Title))
	where := html.EscapeString(e.Server)
	if s := e.subject(); s != "" {
		where += " · <code>" + html.EscapeString(s) + "</code>"
	}
	if e.Version != "" {
		where += " · <code>" + html.EscapeString(e.Version) + "</code>"
	}
	if where != "" {
		b.WriteString("\n" + where)
	}
	if e.Message != "" {
		b.WriteString("\n" + html.EscapeString(e.Message))
	}
	if e.URL != "" {
		b.WriteString("\n<a href=\"" + html.EscapeString(e.URL) + "\">" + linkText + "</a>")
	}
	return b.String()
}

// Send posts the message with sendMessage.
func (t *Telegram) Send(ctx context.Context, e Event) error {
	message := map[string]any{
		"chat_id":                  t.chatID,
		"text":                     Text(e),
		"parse_mode":               "HTML",
		"disable_web_page_preview": true,
	}
	if t.thread != 0 {
		message["message_thread_id"] = t.thread
	}
	payload, err := json.Marshal(message)
	if err != nil {
		return err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, t.api+"/bot"+t.token+"/sendMessage", bytes.NewReader(payload))
	if err != nil {
		return redact(err)
	}
	req.Header.Set("Content-Type", "application/json")
	resp, err := httpClient.Do(req)
	if err != nil {
		return redact(err)
	}
	defer resp.Body.Close()

	var out struct {
		OK          bool   `json:"ok"`
		Description string `json:"description"`
	}
	_ = json.NewDecoder(io.LimitReader(resp.Body, 1<<16)).Decode(&out)
	if resp.StatusCode != http.StatusOK || !out.OK {
		// The token is in the address: an answer that quotes the request must not carry it into a log.
		msg := strings.ReplaceAll(out.Description, t.token, "***")
		if msg == "" {
			msg = fmt.Sprintf("status %d", resp.StatusCode)
		}
		return refusedWith(resp.StatusCode, "telegram: "+msg)
	}
	return nil
}

// Slack posts events to a Slack channel as a bot.
//
// A slack connection has a bot token, a signing secret and an app id, and no channel: the channel is the name of the
// connection. slack/alerts posts to #alerts, so the operator names the connection after the channel and invites the app
// there (or gives it the chat:write.public scope). Channel names and connection names share their alphabet, lower case
// letters, digits, '-' and '_'.
type Slack struct {
	name    string
	api     string
	token   string
	channel string
}

// NewSlack returns the sender of the slack connection name, using the Web API at api and posting to channel.
func NewSlack(name, api, token, channel string) *Slack {
	return &Slack{name: name, api: strings.TrimRight(api, "/"), token: token, channel: channel}
}

// Name is the connection.
func (s *Slack) Name() string { return s.name }

// slackEscape escapes what Slack's message markup treats as control characters (&, < and >), as its documentation asks.
var slackEscape = strings.NewReplacer("&", "&amp;", "<", "&lt;", ">", "&gt;")

// SlackText renders an event as a Slack message: every dynamic part is escaped, so that a message or an image tag
// cannot make a mention or a link.
func SlackText(e Event) string {
	var b strings.Builder
	fmt.Fprintf(&b, "%s *%s*", icon(e.Severity), slackEscape.Replace(e.Title))
	where := slackEscape.Replace(e.Server)
	if s := e.subject(); s != "" {
		where += " · `" + slackEscape.Replace(s) + "`"
	}
	if e.Version != "" {
		where += " · `" + slackEscape.Replace(e.Version) + "`"
	}
	if where != "" {
		b.WriteString("\n" + where)
	}
	if e.Message != "" {
		b.WriteString("\n" + slackEscape.Replace(e.Message))
	}
	if e.URL != "" {
		// "|" ends the address in Slack's markup.
		b.WriteString("\n<" + strings.ReplaceAll(slackEscape.Replace(e.URL), "|", "%7C") + "|" + linkText + ">")
	}
	return b.String()
}

// Send posts the message with chat.postMessage. Slack answers 200 with ok=false and an error code when it refuses.
func (s *Slack) Send(ctx context.Context, e Event) error {
	payload, err := json.Marshal(map[string]any{
		"channel":      s.channel,
		"text":         SlackText(e),
		"mrkdwn":       true,
		"unfurl_links": false,
	})
	if err != nil {
		return err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, s.api+"/chat.postMessage", bytes.NewReader(payload))
	if err != nil {
		return redact(err)
	}
	req.Header.Set("Content-Type", "application/json; charset=utf-8")
	req.Header.Set("Authorization", "Bearer "+s.token)
	req.Header.Set("User-Agent", "keelson-agent")
	resp, err := httpClient.Do(req)
	if err != nil {
		return redact(err)
	}
	defer resp.Body.Close()

	var out struct {
		OK    bool   `json:"ok"`
		Error string `json:"error"`
	}
	_ = json.NewDecoder(io.LimitReader(resp.Body, 1<<16)).Decode(&out)
	if resp.StatusCode != http.StatusOK || !out.OK {
		msg := out.Error
		if msg == "" {
			msg = fmt.Sprintf("status %d", resp.StatusCode)
		}
		return refusedWith(resp.StatusCode, "slack: "+msg)
	}
	return nil
}

// SlackWebhook posts events to the channel an incoming webhook was made for. The whole address is the secret.
type SlackWebhook struct {
	name string
	url  string
}

// NewSlackWebhook returns the sender of the slack_webhook connection name.
func NewSlackWebhook(name, rawURL string) *SlackWebhook {
	return &SlackWebhook{name: name, url: rawURL}
}

// Name is the connection.
func (s *SlackWebhook) Name() string { return s.name }

// slackCode is what Slack answers a refused webhook with: a word such as no_service. Anything else in the body is left
// out of the error.
var slackCode = regexp.MustCompile(`^[a-z][a-z_]{0,63}$`)

// Send posts the message. Slack answers 200 when it took it.
func (s *SlackWebhook) Send(ctx context.Context, e Event) error {
	payload, err := json.Marshal(map[string]any{"text": SlackText(e), "unfurl_links": false})
	if err != nil {
		return err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, s.url, bytes.NewReader(payload))
	if err != nil {
		return redact(err)
	}
	req.Header.Set("Content-Type", "application/json; charset=utf-8")
	req.Header.Set("User-Agent", "keelson-agent")
	resp, err := pinnedClient.Do(req)
	if err != nil {
		return redact(err)
	}
	defer resp.Body.Close()
	body, _ := io.ReadAll(io.LimitReader(resp.Body, 1<<12))
	if resp.StatusCode/100 != 2 {
		msg := fmt.Sprintf("slack: answered %d", resp.StatusCode)
		if code := strings.TrimSpace(string(body)); slackCode.MatchString(code) {
			msg += " (" + code + ")"
		}
		return refusedWith(resp.StatusCode, msg)
	}
	return nil
}

// PlainText renders an event without markup, in the words the other channels use.
func PlainText(e Event) string {
	var b strings.Builder
	fmt.Fprintf(&b, "%s %s", icon(e.Severity), e.Title)
	where := e.Server
	if s := e.subject(); s != "" {
		where += " · " + s
	}
	if e.Version != "" {
		where += " · " + e.Version
	}
	if where != "" {
		b.WriteString("\n" + where)
	}
	if e.Message != "" {
		b.WriteString("\n" + e.Message)
	}
	if e.URL != "" {
		b.WriteString("\n" + e.URL)
	}
	return b.String()
}

// RunHeartbeat pings url every interval until ctx ends, starting at once. The
// external service alerts when the pings stop, which is how a dead server or a
// dead agent gets noticed: nothing local can report its own death.
func RunHeartbeat(ctx context.Context, rawURL string, every time.Duration, log *slog.Logger) {
	ping := func() {
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, rawURL, nil)
		if err != nil {
			log.Warn("heartbeat failed", "err", redact(err))
			return
		}
		req.Header.Set("User-Agent", "keelson-agent")
		resp, err := httpClient.Do(req)
		if err != nil {
			if ctx.Err() == nil {
				log.Warn("heartbeat failed", "err", redact(err))
			}
			return
		}
		_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 1<<16))
		resp.Body.Close()
		if resp.StatusCode/100 != 2 {
			log.Warn("heartbeat failed", "status", resp.StatusCode)
		}
	}

	ping()
	t := time.NewTicker(every)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
			ping()
		}
	}
}
