package proxy

import (
	"bufio"
	"crypto/tls"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
	"time"
)

func TestAVersionedAssetIsNamedAfterItsContent(t *testing.T) {
	re := regexp.MustCompile(versionedAsset)
	for _, path := range []string{
		"/_next/static/chunks/main-app.js", "/base/_next/static/css/a.css", "/_astro/hoisted.B1x.js", "/_nuxt/entry.js", "/_app/immutable/nodes/0.js",
		"/assets/index-DkL3x9aB.js", "/assets/index-DkL3x9aB.css", "/static/js/main.8f14e45f.js", "/main.8f14e45f.js.map", "/chunk-ABCDEFGH.mjs", "/media/font-0a1b2c3d.woff2",
	} {
		if !re.MatchString(path) {
			t.Errorf("%s belongs to a version", path)
		}
	}
	for _, path := range []string{"/", "/app.js", "/style.css", "/logo-dark.svg", "/_next/data/abc/index.json", "/_next/image", "/report-2026-final.pdf", "/blog/a-very-long-title", "/index-DkL3x9aB.html"} {
		if re.MatchString(path) {
			t.Errorf("%s may be another file under the same name", path)
		}
	}
}

func linkTo(t *testing.T, dir, version, name string) {
	t.Helper()
	tmp := filepath.Join(dir, ".tmp")
	if err := os.Symlink(version, tmp); err != nil {
		t.Fatal(err)
	}
	if err := os.Rename(tmp, filepath.Join(dir, name)); err != nil {
		t.Fatal(err)
	}
}

// The page of a version goes on finding its files after the next one took over, even on a site that answers every unknown
// path with its index.
func TestRealCaddyServesTheFilesOfTheVersionBefore(t *testing.T) {
	long := strings.Repeat("compress me ", 200)
	dir := siteDir(t, map[string]string{
		"v1/index.html": "one", "v1/assets/app-11111111.js": "js one " + long, "v1/old.html": "gone", "v1/_next/static/a.js": "next one",
		"v2/index.html": "two " + long, "v2/assets/app-22222222.js": "js two",
	})
	linkTo(t, dir, "v1", "current")
	caddy := StartRealCaddy(t, dir)
	caddy.Apply(Desired{Platform: caddy.Platform(), Vhosts: []Vhost{{
		ID: "site", Hosts: []string{"site.kv.test"}, Rules: []Rule{{Handler: Files{Sources: []FileSource{{
			Root: filepath.Join(dir, "current"), Older: []string{filepath.Join(dir, ".older-1"), filepath.Join(dir, ".older-2")},
			TryFiles: []string{"{path}", "/index.html"},
		}}}}},
	}}})
	const host = "site.kv.test"
	if r := caddy.Get(host, "/_next/static/a.js", nil); r.Header.Get("Cache-Control") != ImmutableCacheControl {
		t.Errorf("a framework's versioned directory is immutable without a word in the file: %q", r.Header.Get("Cache-Control"))
	}
	linkTo(t, dir, "v1", ".older-1") // no reload: the links are all that changes
	linkTo(t, dir, "v2", "current")

	for _, tc := range []struct{ path, body, cache string }{
		{"/", "two " + long, RevalidateCacheControl},
		{"/assets/app-22222222.js", "js two", RevalidateCacheControl},
		{"/assets/app-11111111.js", "js one " + long, RevalidateCacheControl},
		{"/_next/static/a.js", "next one", RevalidateCacheControl},
		// Only what is named after its content: a page that was removed is gone.
		{"/old.html", "two " + long, RevalidateCacheControl},
		// Not in any version: the site's own answer, which no browser may keep as the script it asked for.
		{"/_next/static/nowhere.js", "two " + long, RevalidateCacheControl},
		{"/../v2/assets/app-22222222.js", "two " + long, RevalidateCacheControl},
	} {
		if r := caddy.Get(host, tc.path, nil); r.Status != 200 || r.Body != tc.body || r.Header.Get("Cache-Control") != tc.cache {
			t.Errorf("GET %s = %d %.20q, Cache-Control %q; want %.20q, %q", tc.path, r.Status, r.Body, r.Header.Get("Cache-Control"), tc.body, tc.cache)
		}
	}

	r := caddy.Get(host, "/", map[string]string{"Accept-Encoding": "gzip"})
	if r.Header.Get("Content-Encoding") != "gzip" || len(r.Body) >= len(long) {
		t.Errorf("a page is compressed: %d bytes, %v", len(r.Body), r.Header)
	}
	if r := caddy.Get(host, "/", map[string]string{"Accept-Encoding": "gzip", "If-None-Match": r.Header.Get("Etag")}); r.Status != 304 {
		t.Errorf("a compressed page that did not change is not sent again: %d", r.Status)
	}
}

// serveOn answers with h on every address; the container reaches it at the address returned.
func serveOn(t *testing.T, c *RealCaddy, port int, h http.HandlerFunc) string {
	t.Helper()
	ln, err := net.Listen("tcp", fmt.Sprintf("0.0.0.0:%d", port))
	if err != nil {
		t.Fatal(err)
	}
	srv := &http.Server{Handler: h}
	go srv.Serve(ln)
	t.Cleanup(func() { srv.Close() })
	return net.JoinHostPort(c.Gateway, fmt.Sprint(ln.Addr().(*net.TCPAddr).Port))
}

func TestRealCaddyAsksTheVersionBeforeForItsFiles(t *testing.T) {
	caddy := StartRealCaddy(t)
	version := func(name, asset string) string {
		return serveOn(t, caddy, 0, func(w http.ResponseWriter, r *http.Request) {
			if r.URL.Path != "/" && r.URL.Path != asset {
				w.WriteHeader(404)
			}
			fmt.Fprint(w, name)
		})
	}
	before, now := version("before", "/_next/static/before.js"), version("now", "/_next/static/now.js")
	caddy.Apply(Desired{Platform: caddy.Platform(), Vhosts: []Vhost{{
		ID: "web", Hosts: []string{"web.kv.test"}, Rules: []Rule{{Handler: Upstream{Address: now, Previous: before}}},
	}}})
	for _, tc := range []struct {
		path   string
		status int
		body   string
	}{
		{"/", 200, "now"},
		{"/_next/static/now.js", 200, "now"},
		{"/_next/static/before.js", 200, "before"},
		{"/_next/static/nowhere.js", 404, "before"},
		{"/missing", 404, "now"}, // not a versioned file: the new version alone answers
	} {
		if r := caddy.Get("web.kv.test", tc.path, nil); r.Status != tc.status || r.Body != tc.body {
			t.Errorf("GET %s = %d %q, want %d %q", tc.path, r.Status, r.Body, tc.status, tc.body)
		}
	}
}

// Any change of any route replaces Caddy's configuration: the live connections of the other sites must not notice.
func TestRealCaddyKeepsLiveConnectionsAcrossADeployment(t *testing.T) {
	caddy := StartRealCaddy(t)
	socket := serveOn(t, caddy, 0, func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Upgrade") == "" {
			return
		}
		conn, rw, err := w.(http.Hijacker).Hijack()
		if err != nil {
			return
		}
		defer conn.Close()
		rw.WriteString("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n")
		rw.Flush()
		io.Copy(conn, rw) // an echo
	})
	other := func(name string) string {
		return serveOn(t, caddy, 0, func(w http.ResponseWriter, _ *http.Request) { fmt.Fprint(w, name) })
	}
	desired := func(web string) Desired {
		return Desired{Platform: caddy.Platform(), Vhosts: []Vhost{
			{ID: "chat", Hosts: []string{"chat.kv.test"}, Rules: []Rule{{Handler: Upstream{Address: socket}}}},
			{ID: "web", Hosts: []string{"web.kv.test"}, Rules: []Rule{{Handler: Upstream{Address: web}}}},
		}}
	}
	caddy.Apply(desired(other("one")))
	caddy.Get("chat.kv.test", "/", nil)

	conn, err := tls.Dial("tcp", caddy.IP+":443", &tls.Config{InsecureSkipVerify: true, ServerName: "chat.kv.test"})
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	conn.SetDeadline(time.Now().Add(20 * time.Second))
	fmt.Fprint(conn, "GET / HTTP/1.1\r\nHost: chat.kv.test\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n")
	in := bufio.NewReader(conn)
	for {
		line, err := in.ReadString('\n')
		if err != nil {
			t.Fatal(err)
		}
		if line == "\r\n" {
			break
		}
	}
	echo := func(text string) {
		t.Helper()
		fmt.Fprintln(conn, text)
		if got, err := in.ReadString('\n'); err != nil || got != text+"\n" {
			t.Fatalf("the live connection answered %q %v, want %q", got, err, text)
		}
	}
	echo("before")
	caddy.Apply(desired(other("two")))
	if r := caddy.Get("web.kv.test", "/", nil); r.Body != "two" {
		t.Fatalf("the deployment did not switch: %q", r.Body)
	}
	time.Sleep(300 * time.Millisecond)
	echo("after")
}

func TestRealCaddyHoldsRequestsUntilTheServiceIsBack(t *testing.T) {
	caddy := StartRealCaddy(t)
	ln, err := net.Listen("tcp", "0.0.0.0:0")
	if err != nil {
		t.Fatal(err)
	}
	port := ln.Addr().(*net.TCPAddr).Port
	ln.Close() // nothing listens there now
	caddy.Apply(Desired{Platform: caddy.Platform(), Vhosts: []Vhost{{
		ID: "web", Hosts: []string{"web.kv.test"}, Rules: []Rule{
			{PathPrefix: "/ready", Handler: Down{}},
			{Handler: Upstream{Address: net.JoinHostPort(caddy.Gateway, fmt.Sprint(port))}},
		},
	}}})
	caddy.Get("web.kv.test", "/ready", nil) // the host has its certificate
	type answer struct {
		status int
		body   string
		err    error
	}
	got := make(chan answer, 1)
	go func() {
		resp, err := caddy.Client().Post("https://web.kv.test/", "text/plain", strings.NewReader("an order"))
		if err != nil {
			got <- answer{err: err}
			return
		}
		defer resp.Body.Close()
		b, err := io.ReadAll(resp.Body)
		got <- answer{resp.StatusCode, string(b), err}
	}()
	time.Sleep(1500 * time.Millisecond)
	select {
	case a := <-got:
		t.Fatalf("answered while nothing listened: %+v", a)
	default:
	}
	serveOn(t, caddy, port, func(w http.ResponseWriter, r *http.Request) { io.Copy(w, r.Body) })
	if a := <-got; a.err != nil || a.status != 200 || a.body != "an order" {
		t.Errorf("the request that waited: %+v", a)
	}
}
