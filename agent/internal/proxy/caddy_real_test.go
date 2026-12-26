package proxy

import (
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/pem"
	"fmt"
	"io"
	"math/big"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

// realCaddyImage is the image the real-Caddy tests run. They are skipped when Docker or the image is missing: the image
// is never pulled by a test.
const realCaddyImage = "caddy:2"

var realCaddyCount atomic.Int32

// RealCaddy is a throwaway Caddy container for tests that need the real thing. It runs on Docker's bridge network, in a
// namespace of its own, so that it never touches the Caddy of the machine the tests run on (host ports 80, 443 and
// 2019 are not used): the tests reach it by its address on the bridge, and it reaches the tests' upstreams by the
// bridge's gateway.
type RealCaddy struct {
	t    *testing.T
	Name string
	// IP is the container's address, Gateway the host's on the container's network.
	IP, Gateway string
}

// StartRealCaddy starts the container with each of mounts (host directory) read-only at the same path.
func StartRealCaddy(t *testing.T, mounts ...string) *RealCaddy {
	t.Helper()
	if _, err := exec.LookPath("docker"); err != nil {
		t.Skip("docker is not installed")
	}
	if out, err := exec.Command("docker", "image", "inspect", realCaddyImage).CombinedOutput(); err != nil {
		t.Skipf("docker or the image %s is not available: %s", realCaddyImage, strings.TrimSpace(string(out)))
	}
	c := &RealCaddy{t: t, Name: fmt.Sprintf("kv-caddy-%d-%d", os.Getpid(), realCaddyCount.Add(1))}
	// CADDY_ADMIN keeps the admin API reachable from outside the container after Apply replaced the configuration,
	// which names no admin address.
	args := []string{"run", "-d", "--name", c.Name, "-e", "CADDY_ADMIN=0.0.0.0:2019"}
	for _, m := range mounts {
		args = append(args, "-v", m+":"+m+":ro")
	}
	args = append(args, realCaddyImage)
	if out, err := exec.Command("docker", args...).CombinedOutput(); err != nil {
		t.Skipf("docker run: %v: %s", err, out)
	}
	t.Cleanup(func() { exec.Command("docker", "rm", "-f", c.Name).Run() })
	c.addresses()
	c.WaitAdmin(30 * time.Second)
	return c
}

func (c *RealCaddy) addresses() {
	c.t.Helper()
	format := func(field string) string {
		out, err := exec.Command("docker", "inspect", c.Name, "--format", "{{range .NetworkSettings.Networks}}{{."+field+"}}{{end}}").Output()
		if err != nil {
			c.t.Fatalf("docker inspect: %v", err)
		}
		return strings.TrimSpace(string(out))
	}
	c.IP, c.Gateway = format("IPAddress"), format("Gateway")
	if c.IP == "" || c.Gateway == "" {
		c.t.Fatalf("the container has no address on a network: ip %q, gateway %q", c.IP, c.Gateway)
	}
}

// Admin is the container's admin API.
func (c *RealCaddy) Admin() string { return "http://" + c.IP + ":2019" }

// Platform is a platform that drives this container with Caddy's own CA.
func (c *RealCaddy) Platform() Platform { return Platform{Admin: c.Admin(), TLS: "internal"} }

// WaitAdmin returns once the admin API answers.
func (c *RealCaddy) WaitAdmin(timeout time.Duration) {
	c.t.Helper()
	deadline := time.Now().Add(timeout)
	for time.Now().Before(deadline) {
		if resp, err := http.Get(c.Admin() + "/config/"); err == nil {
			resp.Body.Close()
			return
		}
		time.Sleep(200 * time.Millisecond)
	}
	c.t.Fatal("caddy admin API did not come up")
}

// Restart kills the container's Caddy and starts it again: it comes back with its default, empty configuration.
func (c *RealCaddy) Restart() {
	c.t.Helper()
	if out, err := exec.Command("docker", "restart", "-t", "0", c.Name).CombinedOutput(); err != nil {
		c.t.Fatalf("docker restart: %v: %s", err, out)
	}
	c.addresses()
	c.WaitAdmin(30 * time.Second)
}

// Client returns an HTTP client that reaches the container's HTTPS port whatever the host name, accepts its
// internal certificates and does not follow redirects.
func (c *RealCaddy) Client() *http.Client {
	return &http.Client{
		Timeout: 20 * time.Second,
		Transport: &http.Transport{
			DialContext: func(ctx context.Context, network, _ string) (net.Conn, error) {
				return (&net.Dialer{}).DialContext(ctx, network, c.IP+":443")
			},
			TLSClientConfig: &tls.Config{InsecureSkipVerify: true},
		},
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}
}

type reply struct {
	Status int
	Header http.Header
	Body   string
	// Cert is the certificate the server presented.
	Cert *x509.Certificate
}

// Get requests https://host/path with extra headers. The first request of a host waits for its certificate.
func (c *RealCaddy) Get(host, path string, headers map[string]string) reply {
	c.t.Helper()
	var last error
	for range 30 {
		req, _ := http.NewRequest("GET", "https://"+host+path, nil)
		for k, v := range headers {
			req.Header.Set(k, v)
		}
		resp, err := c.Client().Do(req)
		if err == nil {
			defer resp.Body.Close()
			b, _ := io.ReadAll(resp.Body)
			r := reply{Status: resp.StatusCode, Header: resp.Header, Body: string(b)}
			if resp.TLS != nil && len(resp.TLS.PeerCertificates) > 0 {
				r.Cert = resp.TLS.PeerCertificates[0]
			}
			return r
		}
		last = err
		time.Sleep(500 * time.Millisecond)
	}
	c.t.Fatalf("GET %s%s: %v", host, path, last)
	return reply{}
}

// Apply loads d into the container and checks that Caddy then serves exactly what the agent generated: a difference
// would make the reconciler push the configuration again at every tick.
func (c *RealCaddy) Apply(d Desired) *Caddy {
	c.t.Helper()
	drv := New()
	if err := drv.Apply(c.t.Context(), d); err != nil {
		c.t.Fatalf("Caddy refused the configuration: %v", err)
	}
	if in := drv.Inspect(c.t.Context(), d); in.InSync == nil || !*in.InSync {
		c.t.Fatalf("Caddy must serve exactly what was applied: %+v", in)
	}
	return drv
}

// Upstream starts a server the container can reach, which answers with what it was asked and what it received, and
// returns its address as the container sees it.
func (c *RealCaddy) Upstream(name string) (address string, u *echoUpstream) {
	c.t.Helper()
	ln, err := net.Listen("tcp", "0.0.0.0:0")
	if err != nil {
		c.t.Fatal(err)
	}
	u = &echoUpstream{name: name}
	u.Server = httptest.NewUnstartedServer(http.HandlerFunc(u.serve))
	u.Server.Listener = ln
	u.Server.Start()
	c.t.Cleanup(u.Close)
	return net.JoinHostPort(c.Gateway, fmt.Sprint(ln.Addr().(*net.TCPAddr).Port)), u
}

func writeFiles(t *testing.T, root string, files map[string]string) {
	t.Helper()
	for name, content := range files {
		p := filepath.Join(root, name)
		if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(p, []byte(content), 0o644); err != nil {
			t.Fatal(err)
		}
	}
}

// siteDir makes a directory Caddy's container can read, with files.
func siteDir(t *testing.T, files map[string]string) string {
	t.Helper()
	root := t.TempDir()
	if err := os.Chmod(root, 0o755); err != nil {
		t.Fatal(err)
	}
	writeFiles(t, root, files)
	return root
}

// echoUpstream answers with its name and the path it was asked, and remembers the headers it received.
type echoUpstream struct {
	*httptest.Server
	name string
	mu   sync.Mutex
	last http.Header
}

func (u *echoUpstream) serve(w http.ResponseWriter, r *http.Request) {
	// Read before answering: a body over the limit of a route is only found while it is read.
	_, _ = io.Copy(io.Discard, r.Body)
	u.mu.Lock()
	u.last = r.Header.Clone()
	u.mu.Unlock()
	w.Header().Set("X-Upstream", "yes")
	fmt.Fprintf(w, "%s %s", u.name, r.URL.Path)
}

func (u *echoUpstream) Header(name string) string {
	u.mu.Lock()
	defer u.mu.Unlock()
	return u.last.Get(name)
}

func TestRealCaddyServesVhosts(t *testing.T) {
	root := siteDir(t, map[string]string{
		"index.html":            "home",
		"404.html":              "custom not found",
		"about.html":            "about page",
		"blog/index.html":       "blog index",
		"_next/static/chunk.js": "chunk",
		"logo.png":              "png",
		"other.txt":             "plain",
	})
	caddy := StartRealCaddy(t, root)
	upAddr, up := caddy.Upstream("up")

	p := caddy.Platform()
	p.TrustedProxies = []string{caddy.Gateway}
	p.ClientIPHeader = "CF-Connecting-IP"
	desired := Desired{Platform: p, Vhosts: []Vhost{
		{
			ID: "www", Hosts: []string{"www.kv-static.test"},
			Headers: map[string]string{"X-Content-Type-Options": "nosniff", "X-Frame-Options": "DENY", "Referrer-Policy": "strict-origin-when-cross-origin"},
			Rules: []Rule{{Handler: Files{Sources: []FileSource{{
				Root: root, NotFound: "404.html", Immutable: []string{"/_next/static/*", "*.png"},
			}}}}},
		},
		{ID: "apex", Hosts: []string{"kv-static.test"}, Rules: []Rule{{Handler: Redirect{To: "https://www.kv-static.test{uri}", Code: 301}}}},
		{ID: "site", Hosts: []string{"app.kv-static.test"}, Headers: map[string]string{"X-Site": "app"}, Rules: []Rule{{Handler: Proxy{URL: "http://" + upAddr}}}},
		{ID: "web", Hosts: []string{"web.kv-static.test"}, Rules: []Rule{{Handler: Upstream{Address: upAddr}}}},
	}}
	drv := caddy.Apply(desired)

	const www = "www.kv-static.test"
	check := func(name, path string, status int, body string) reply {
		t.Helper()
		r := caddy.Get(www, path, nil)
		if r.Status != status || (body != "" && r.Body != body) {
			t.Errorf("%s: GET %s = %d %q, want %d %q", name, path, r.Status, r.Body, status, body)
		}
		return r
	}
	home := check("index", "/", 200, "home")
	for h, want := range map[string]string{"X-Content-Type-Options": "nosniff", "X-Frame-Options": "DENY", "Referrer-Policy": "strict-origin-when-cross-origin"} {
		if got := home.Header.Get(h); got != want {
			t.Errorf("header %s = %q, want %q", h, got, want)
		}
	}
	if cc := home.Header.Get("Cache-Control"); cc != RevalidateCacheControl {
		t.Errorf("the home page is asked again at every visit: %q", cc)
	}
	check("try_files .html", "/about", 200, "about page")
	check("exact file", "/other.txt", 200, "plain")
	check("directory index", "/blog/", 200, "blog index")
	// A directory asked without its slash is redirected to it, as every static server does.
	if r := caddy.Get(www, "/blog", nil); r.Status != 308 || r.Header.Get("Location") != "/blog/" {
		t.Errorf("directory without slash = %d %q", r.Status, r.Header.Get("Location"))
	}

	chunk := check("immutable prefix", "/_next/static/chunk.js", 200, "chunk")
	if cc := chunk.Header.Get("Cache-Control"); cc != ImmutableCacheControl {
		t.Errorf("immutable path Cache-Control = %q", cc)
	}
	if png := check("immutable suffix", "/logo.png", 200, "png"); png.Header.Get("Cache-Control") != ImmutableCacheControl {
		t.Errorf("png Cache-Control = %q", png.Header.Get("Cache-Control"))
	}
	if chunk.Header.Get("X-Frame-Options") != "DENY" {
		t.Error("immutable responses keep the vhost headers")
	}

	nf := check("not found page", "/nope", 404, "custom not found")
	if nf.Header.Get("X-Frame-Options") != "DENY" {
		t.Error("the not found page carries the vhost headers")
	}
	check("traversal is not served", "/../../etc/passwd", 404, "custom not found")

	// Redirect, keeping path and query.
	r := caddy.Get("kv-static.test", "/a/b?x=1", nil)
	if r.Status != 301 || r.Header.Get("Location") != "https://www.kv-static.test/a/b?x=1" {
		t.Errorf("redirect = %d %q", r.Status, r.Header.Get("Location"))
	}

	// A fixed upstream behind trusted proxies: the real client, never what the client wrote.
	r = caddy.Get("app.kv-static.test", "/hello", map[string]string{"CF-Connecting-IP": "203.0.113.7", "X-Forwarded-For": "6.6.6.6"})
	if r.Status != 200 || r.Body != "up /hello" || r.Header.Get("X-Site") != "app" {
		t.Errorf("proxy vhost = %d %q %v", r.Status, r.Body, r.Header)
	}
	if got := up.Header("X-Forwarded-For"); got != "203.0.113.7" {
		t.Errorf("upstream saw X-Forwarded-For %q, want exactly 203.0.113.7", got)
	}
	// The service upstream next to it behaves the same.
	caddy.Get("web.kv-static.test", "/", map[string]string{"CF-Connecting-IP": "198.51.100.9", "X-Forwarded-For": "6.6.6.6"})
	if got := up.Header("X-Forwarded-For"); got != "198.51.100.9" {
		t.Errorf("service upstream saw X-Forwarded-For %q, want 198.51.100.9", got)
	}

	// The agent finds what it applied in sync, then finds a restarted Caddy empty.
	if got := drv.Inspect(t.Context(), desired); got.InSync == nil || !*got.InSync {
		t.Errorf("after Apply the proxy must be in sync: %+v", got)
	}
	caddy.Restart()
	desired.Platform.Admin = caddy.Admin()
	if !drv.Drifted(t.Context(), desired) {
		t.Error("a restarted Caddy is empty, so it has drifted")
	}
	if err := drv.Apply(t.Context(), desired); err != nil {
		t.Fatal(err)
	}
	if drv.Drifted(t.Context(), desired) {
		t.Error("after re-applying the proxy must be in sync")
	}
	check("served again", "/about", 200, "about page")
}

func TestRealCaddyIgnoresForwardedHeadersFromUntrustedPeers(t *testing.T) {
	caddy := StartRealCaddy(t)
	upAddr, up := caddy.Upstream("up")
	p := caddy.Platform()
	p.TrustedProxies = []string{"10.255.255.0/24"} // the test client is not in it
	p.ClientIPHeader = "CF-Connecting-IP"
	caddy.Apply(Desired{Platform: p, Vhosts: []Vhost{{ID: "a", Hosts: []string{"app.kv-static.test"}, Rules: []Rule{{Handler: Upstream{Address: upAddr}}}}}})
	caddy.Get("app.kv-static.test", "/", map[string]string{"CF-Connecting-IP": "203.0.113.7", "X-Forwarded-For": "6.6.6.6"})
	if got := up.Header("X-Forwarded-For"); got != caddy.Gateway {
		t.Errorf("an untrusted peer must not choose the client address: upstream saw %q, want its own address %s", got, caddy.Gateway)
	}
}

func TestRealCaddyServesFileSourcesInOrder(t *testing.T) {
	first := siteDir(t, map[string]string{
		"app.js":      "first app.js",
		"only1.txt":   "only in first",
		"docs/a.html": "first docs a",
	})
	second := siteDir(t, map[string]string{
		"app.js":          "second app.js",
		"only2.txt":       "only in second",
		"index.html":      "second home",
		"docs/b.html":     "second docs b",
		"docs/index.html": "second docs index",
		"blog/index.html": "second blog",
		"404.html":        "second not found",
		"logo.png":        "png",
	})
	caddy := StartRealCaddy(t, first, second)
	caddy.Apply(Desired{Platform: caddy.Platform(), Vhosts: []Vhost{{
		ID: "site", Hosts: []string{"layers.kv.test"},
		Headers: map[string]string{"X-Layered": "yes"},
		Rules: []Rule{{Handler: Files{Sources: []FileSource{
			{Root: first, NotFound: "ignored.html"},
			{Root: second, NotFound: "404.html", Immutable: []string{"*.png"}},
		}}}},
	}}})

	const host = "layers.kv.test"
	for _, tc := range []struct {
		path   string
		status int
		body   string
	}{
		{"/app.js", 200, "first app.js"},       // both have it: the first answers
		{"/only1.txt", 200, "only in first"},   // only the first
		{"/only2.txt", 200, "only in second"},  // falls through to the second
		{"/docs/a.html", 200, "first docs a"},  // in a directory of the first
		{"/docs/b.html", 200, "second docs b"}, // the same directory, in the second
		{"/docs/a", 200, "first docs a"},       // try_files adds .html in the first
		{"/docs/b", 200, "second docs b"},      // and in the second
		{"/", 200, "second home"},              // the first has no index: the second answers
		{"/blog/", 200, "second blog"},         // a directory only the second has
		{"/docs/", 200, "second docs index"},   // a directory both have, the index only in the second
		{"/nowhere", 404, "second not found"},  // none has it: the last source's page
		{"/docs/nowhere.txt", 404, "second not found"},
	} {
		r := caddy.Get(host, tc.path, nil)
		if r.Status != tc.status || r.Body != tc.body {
			t.Errorf("GET %s = %d %q, want %d %q", tc.path, r.Status, r.Body, tc.status, tc.body)
		}
		if r.Header.Get("X-Layered") != "yes" {
			t.Errorf("GET %s lost the vhost headers: %v", tc.path, r.Header)
		}
	}
	if r := caddy.Get(host, "/logo.png", nil); r.Header.Get("Cache-Control") != ImmutableCacheControl {
		t.Errorf("a file served by the source that declares it immutable: Cache-Control %q", r.Header.Get("Cache-Control"))
	}
	if r := caddy.Get(host, "/app.js", nil); r.Header.Get("Cache-Control") != RevalidateCacheControl {
		t.Errorf("a file of the other source is not immutable: Cache-Control %q", r.Header.Get("Cache-Control"))
	}
	if r := caddy.Get(host, "/blog", nil); r.Status != 308 || r.Header.Get("Location") != "/blog/" {
		t.Errorf("a directory of the second source without its slash = %d %q", r.Status, r.Header.Get("Location"))
	}
}

func TestRealCaddySendsPathRulesInOrder(t *testing.T) {
	site := siteDir(t, map[string]string{"index.html": "site home", "app.js": "site js", "404.html": "site not found"})
	caddy := StartRealCaddy(t, site)
	apiAddr, _ := caddy.Upstream("api")
	adminAddr, _ := caddy.Upstream("admin")
	caddy.Apply(Desired{Platform: caddy.Platform(), Vhosts: []Vhost{{
		ID: "shop", Hosts: []string{"shop.kv.test"},
		Rules: []Rule{
			{PathPrefix: "/api/*", Handler: Upstream{Address: apiAddr}},
			{PathPrefix: "/api/admin", Handler: Upstream{Address: adminAddr}}, // shadowed by the rule above: first match wins
			{PathPrefix: "/old", Handler: Redirect{To: "https://shop.kv.test/new{path}", Code: 308}},
			{Handler: Files{Sources: []FileSource{{Root: site, NotFound: "404.html"}}}},
		},
	}}})
	for _, tc := range []struct {
		path   string
		status int
		body   string
	}{
		{"/api/users", 200, "api /api/users"},
		{"/api", 200, "api /api"},
		{"/api/admin/x", 200, "api /api/admin/x"},
		{"/apis", 404, "site not found"}, // a prefix is a path, not a string
		{"/app.js", 200, "site js"},
		{"/", 200, "site home"},
		{"/missing", 404, "site not found"},
	} {
		if r := caddy.Get("shop.kv.test", tc.path, nil); r.Status != tc.status || r.Body != tc.body {
			t.Errorf("GET %s = %d %q, want %d %q", tc.path, r.Status, r.Body, tc.status, tc.body)
		}
	}
	if r := caddy.Get("shop.kv.test", "/old/page", nil); r.Status != 308 || r.Header.Get("Location") != "https://shop.kv.test/new/old/page" {
		t.Errorf("redirect rule = %d %q", r.Status, r.Header.Get("Location"))
	}

	// With no default rule, what no rule matches is a 404.
	caddy.Apply(Desired{Platform: caddy.Platform(), Vhosts: []Vhost{{
		ID: "shop", Hosts: []string{"shop.kv.test"}, Rules: []Rule{{PathPrefix: "/api", Handler: Upstream{Address: apiAddr}}},
	}}})
	if r := caddy.Get("shop.kv.test", "/other", nil); r.Status != 404 {
		t.Errorf("no rule matches: %d %q", r.Status, r.Body)
	}
	if r := caddy.Get("shop.kv.test", "/api/ok", nil); r.Status != 200 || r.Body != "api /api/ok" {
		t.Errorf("the rule still answers: %d %q", r.Status, r.Body)
	}
}

func TestRealCaddyAllowAnswers403OutsideTheRanges(t *testing.T) {
	caddy := StartRealCaddy(t)
	upAddr, _ := caddy.Upstream("up")
	vhost := func(allow ...string) Desired {
		p := caddy.Platform()
		p.TrustedProxies = []string{caddy.Gateway}
		p.ClientIPHeader = "CF-Connecting-IP"
		return Desired{Platform: p, Vhosts: []Vhost{{
			ID: "int", Hosts: []string{"internal.kv.test"}, Allow: allow, Headers: map[string]string{"X-Guarded": "yes"},
			Rules: []Rule{{Handler: Upstream{Address: upAddr}}},
		}}}
	}

	// The direct peer is the gateway, but behind a trusted proxy the client is the one it reports.
	caddy.Apply(vhost("203.0.113.0/24"))
	if r := caddy.Get("internal.kv.test", "/", map[string]string{"CF-Connecting-IP": "203.0.113.7"}); r.Status != 200 || r.Body != "up /" {
		t.Errorf("a client in the range gets through: %d %q", r.Status, r.Body)
	}
	r := caddy.Get("internal.kv.test", "/", map[string]string{"CF-Connecting-IP": "198.51.100.1"})
	if r.Status != 403 || r.Body == "up /" || r.Header.Get("X-Guarded") != "yes" {
		t.Errorf("a client outside the range gets 403: %d %q %v", r.Status, r.Body, r.Header)
	}

	caddy.Apply(vhost(caddy.Gateway)) // a bare address is a range of one
	if r := caddy.Get("internal.kv.test", "/", map[string]string{"CF-Connecting-IP": "203.0.113.7"}); r.Status != 403 {
		t.Errorf("the trusted proxy's own address does not decide: %d", r.Status)
	}

	caddy.Apply(vhost())
	if r := caddy.Get("internal.kv.test", "/", map[string]string{"CF-Connecting-IP": "198.51.100.1"}); r.Status != 200 {
		t.Errorf("no allow list, no guard: %d", r.Status)
	}
}

func TestRealCaddyAnswers503ForADownServiceAndRoutesWildcardsBehindExactHosts(t *testing.T) {
	caddy := StartRealCaddy(t)
	addr, _ := caddy.Upstream("exact")
	wild, _ := caddy.Upstream("wild")
	narrow, _ := caddy.Upstream("narrow")
	caddy.Apply(Desired{Platform: caddy.Platform(), Vhosts: []Vhost{
		// Listed first on purpose: the order of the input must not decide.
		{ID: "wild", Hosts: []string{"*.kv.test"}, Rules: []Rule{{Handler: Upstream{Address: wild}}}},
		{ID: "narrow", Hosts: []string{"*.eu.kv.test"}, Rules: []Rule{{Handler: Upstream{Address: narrow}}}},
		{ID: "exact", Hosts: []string{"www.kv.test"}, Rules: []Rule{{Handler: Upstream{Address: addr}}}},
		{ID: "off", Hosts: []string{"off.kv.test"}, Rules: []Rule{{Handler: Down{}}}},
	}})
	for host, want := range map[string]string{"www.kv.test": "exact /", "shop.kv.test": "wild /", "a.eu.kv.test": "narrow /"} {
		if r := caddy.Get(host, "/", nil); r.Status != 200 || r.Body != want {
			t.Errorf("%s = %d %q, want %q", host, r.Status, r.Body, want)
		}
	}
	// off.kv.test is exact, so it wins over the wildcard that would proxy it.
	if r := caddy.Get("off.kv.test", "/", nil); r.Status != 503 || r.Body != DownBody {
		t.Errorf("a down service answers 503: %d %q", r.Status, r.Body)
	}
}

// selfSigned writes a certificate for names and returns its file names and serial number.
func selfSigned(t *testing.T, dir, name string, names ...string) (certFile, keyFile string, serial *big.Int) {
	t.Helper()
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	serial, _ = rand.Int(rand.Reader, big.NewInt(1<<60))
	tpl := &x509.Certificate{
		SerialNumber: serial, Subject: pkix.Name{CommonName: names[0]}, DNSNames: names,
		NotBefore: time.Now().Add(-time.Hour), NotAfter: time.Now().Add(24 * time.Hour),
		KeyUsage: x509.KeyUsageDigitalSignature, ExtKeyUsage: []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth},
	}
	der, err := x509.CreateCertificate(rand.Reader, tpl, tpl, &key.PublicKey, key)
	if err != nil {
		t.Fatal(err)
	}
	keyDER, _ := x509.MarshalECPrivateKey(key)
	certFile, keyFile = filepath.Join(dir, name+".pem"), filepath.Join(dir, name+".key")
	if err := os.WriteFile(certFile, pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der}), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(keyFile, pem.EncodeToMemory(&pem.Block{Type: "EC PRIVATE KEY", Bytes: keyDER}), 0o644); err != nil {
		t.Fatal(err)
	}
	return certFile, keyFile, serial
}

func TestRealCaddyServesTheCertificateAVhostNames(t *testing.T) {
	dir := siteDir(t, nil)
	certA, keyA, serialA := selfSigned(t, dir, "origin-a", "a.kv.test", "*.kv.test")
	certB, keyB, serialB := selfSigned(t, dir, "origin-b", "*.kv.test")
	caddy := StartRealCaddy(t, dir)
	upAddr, _ := caddy.Upstream("up")
	p := caddy.Platform()
	p.Certificates = []Certificate{{Name: "origin-a", CertFile: certA, KeyFile: keyA}, {Name: "origin-b", CertFile: certB, KeyFile: keyB}}
	caddy.Apply(Desired{Platform: p, Vhosts: []Vhost{
		{ID: "a", Hosts: []string{"a.kv.test"}, Certificate: "origin-a", Rules: []Rule{{Handler: Upstream{Address: upAddr}}}},
		{ID: "b", Hosts: []string{"b.kv.test"}, Certificate: "origin-b", Rules: []Rule{{Handler: Upstream{Address: upAddr}}}},
	}})
	for host, want := range map[string]*big.Int{"a.kv.test": serialA, "b.kv.test": serialB} {
		r := caddy.Get(host, "/", nil)
		if r.Status != 200 || r.Cert == nil || r.Cert.SerialNumber.Cmp(want) != 0 {
			t.Errorf("%s must be served with the certificate it names: status %d, cert %v", host, r.Status, r.Cert)
		}
	}
}
