package proxy

import (
	"bytes"
	"encoding/base64"
	"os/exec"
	"strings"
	"testing"

	"golang.org/x/crypto/bcrypt"
)

func basicHeader(user, password string) map[string]string {
	return map[string]string{"Authorization": "Basic " + base64.StdEncoding.EncodeToString([]byte(user+":"+password))}
}

func TestRealCaddyAsksForAPassword(t *testing.T) {
	caddy := StartRealCaddy(t)
	upAddr, up := caddy.Upstream("up")
	hash, err := bcrypt.GenerateFromPassword([]byte("s3cret-kv"), bcrypt.DefaultCost)
	if err != nil {
		t.Fatal(err)
	}
	const host = "private.kv.test"
	const logFile = "/var/log/caddy/access.log"
	desired := func(a *Auth, allow ...string) Desired {
		p := caddy.Platform()
		p.TrustedProxies = []string{caddy.Gateway}
		p.ClientIPHeader = "CF-Connecting-IP"
		p.AccessLog = logFile
		return Desired{Platform: p, Vhosts: []Vhost{{ID: "private", Hosts: []string{host}, Allow: allow, Auth: a, Rules: []Rule{{Handler: Upstream{Address: upAddr}}}}}}
	}
	auth := &Auth{Realm: "Staging", Users: []Account{{Name: "alice", Hash: string(hash)}}, Except: []string{"/healthz", "/webhooks/"}}
	good := basicHeader("alice", "s3cret-kv")
	get := func(path string, headers map[string]string, status int) reply {
		t.Helper()
		r := caddy.Get(host, path, headers)
		if r.Status != status {
			t.Errorf("GET %s = %d %q, want %d", path, r.Status, r.Body, status)
		}
		return r
	}

	caddy.Apply(desired(auth)) // also checks that Caddy serves exactly what was generated
	if r := get("/", nil, 401); r.Header.Get("Www-Authenticate") != `Basic realm="Staging"` {
		t.Errorf("WWW-Authenticate = %q", r.Header.Get("Www-Authenticate"))
	}
	get("/", basicHeader("alice", "wrong"), 401)
	get("/", basicHeader("mallory", "s3cret-kv"), 401)
	if r := get("/page", good, 200); r.Body != "up /page" || up.Header("Authorization") != "" {
		t.Errorf("the password must not reach the upstream: %q, Authorization %q", r.Body, up.Header("Authorization"))
	}

	// The excepted paths need no password, keep another scheme and lose a Basic one.
	get("/healthz", map[string]string{"Authorization": "Bearer hook-token"}, 200)
	if up.Header("Authorization") != "Bearer hook-token" {
		t.Errorf("a token on an open path is the application's: %q", up.Header("Authorization"))
	}
	get("/webhooks/github?x=1", good, 200)
	if up.Header("Authorization") != "" {
		t.Errorf("the password reached the upstream on an open path: %q", up.Header("Authorization"))
	}
	for _, path := range []string{
		"/healthzadmin", "/Healthz", "//healthz/../admin", "/healthz/../admin", "/healthz/%2e%2e/admin", "/healthz%2f..%2fadmin",
		"/healthz/..;/admin", "/healthz//admin", "/healthz/%252e%252e/admin", "/admin/../healthz", "/{http.request.uri.query}?/healthz",
	} {
		get(path, nil, 401)
	}

	auth.Forward, auth.Except = true, nil
	caddy.Apply(desired(auth))
	get("/", good, 200)
	if up.Header("Authorization") != good["Authorization"] {
		t.Errorf("forward: true hands the header on: %q", up.Header("Authorization"))
	}

	// With an IP rule, a visitor passes both.
	caddy.Apply(desired(auth, "203.0.113.0/24"))
	inside := map[string]string{"CF-Connecting-IP": "203.0.113.7"}
	outside := map[string]string{"CF-Connecting-IP": "198.51.100.1", "Authorization": good["Authorization"]}
	get("/", inside, 401)
	get("/", outside, 403)
	inside["Authorization"] = good["Authorization"]
	get("/", inside, 200)

	caddy.Apply(desired(&Auth{Closed: "no password", Except: []string{"/healthz"}}))
	if r := get("/healthz", good, 503); r.Body != ClosedBody {
		t.Errorf("closed: %q", r.Body)
	}

	log, err := exec.Command("docker", "exec", caddy.Name, "cat", logFile).Output()
	if err != nil || !bytes.Contains(log, []byte(host)) {
		t.Fatalf("no access log: %v", err)
	}
	for _, secret := range []string{"s3cret-kv", strings.TrimPrefix(good["Authorization"], "Basic "), string(hash), "hook-token"} {
		if bytes.Contains(log, []byte(secret)) {
			t.Errorf("the access log holds %q", secret)
		}
	}
}

func TestRealCaddyLimitsTheRequestBody(t *testing.T) {
	caddy := StartRealCaddy(t)
	upAddr, _ := caddy.Upstream("up")
	caddy.Apply(Desired{Platform: caddy.Platform(), Vhosts: []Vhost{{
		ID: "up", Hosts: []string{"upload.kv.test"}, Tuning: Tuning{MaxBody: 1024, ReadTimeout: 30e9, FlushInterval: -1},
		Rules: []Rule{{Handler: Upstream{Address: upAddr}}},
	}}})
	caddy.Get("upload.kv.test", "/", nil) // waits for the certificate
	for size, status := range map[int]int{100: 200, 4096: 413} {
		resp, err := caddy.Client().Post("https://upload.kv.test/", "application/octet-stream", bytes.NewReader(make([]byte, size)))
		if err != nil {
			t.Fatal(err)
		}
		resp.Body.Close()
		if resp.StatusCode != status {
			t.Errorf("%d bytes: %s, want %d", size, resp.Status, status)
		}
	}
}
