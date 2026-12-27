package imagewatch

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/0x2u/keelson/agent/internal/docker"
	"github.com/0x2u/keelson/agent/internal/model"
	"github.com/0x2u/keelson/agent/internal/notify"
)

func TestAnImageNameIsReadAsItsRegistryKnowsIt(t *testing.T) {
	for name, want := range map[string]reference{
		"nginx":                        {"docker.io", "registry-1.docker.io", "library/nginx", "latest"},
		"docker.io/library/nginx:1.29": {"docker.io", "registry-1.docker.io", "library/nginx", "1.29"},
		"portainer/portainer-ce:lts":   {"docker.io", "registry-1.docker.io", "portainer/portainer-ce", "lts"},
		"ghcr.io/acme/shop/web:v1":     {"ghcr.io", "ghcr.io", "acme/shop/web", "v1"},
		"registry.example:5000/web":    {"registry.example:5000", "registry.example:5000", "web", "latest"},
		"localhost/web:1":              {"localhost", "localhost", "web", "1"},
	} {
		if got, ok := parseReference(name); !ok || got != want {
			t.Errorf("%s: %+v %v", name, got, ok)
		}
	}
	for _, name := range []string{"web@sha256:" + strings.Repeat("a", 64), "web:v1@sha256:" + strings.Repeat("a", 64), "sha256:" + strings.Repeat("a", 64)} {
		if got, ok := parseReference(name); ok {
			t.Errorf("%s has a digest, no tag to follow: %+v", name, got)
		}
	}
}

func TestOnlyTagsOfTheSameFormFollowATag(t *testing.T) {
	nginx := []string{"latest", "alpine", "1.29-alpine", "1.29.4-alpine", "1.30-alpine", "1.31-alpine", "1.31", "1.31-alpine-slim", "1.32-alpine3.23", "2.0-alpine", "3.1-alpine", "1.9-alpine", "1.99-alpine-rc1"}
	for _, c := range []struct {
		current      string
		tags         []string
		newer, major string
	}{
		{"1.29-alpine", nginx, "1.31-alpine", "3.1-alpine"},
		{"1.31", nginx, "", ""},
		{"alpine", nginx, "", ""},
		{"latest", nginx, "", ""},
		{"v3.5.2", []string{"v3.5.10", "3.6.0", "v3.6.0-beta.1", "v3.5.9"}, "v3.5.10", ""},
		{"4.0.20.3014-ls10", []string{"4.0.20.3014-ls9", "4.0.21.1-ls1"}, "4.0.21.1-ls1", ""},
		// A build counter that started again: ls329 is two months older than ls10.
		{"4.0.20.3014-ls10", []string{"4.0.20.3014-ls329", "4.0.20.3014-ls10"}, "", ""},
		{"16-alpine", []string{"15-alpine", "17-alpine", "18-alpine"}, "", "18-alpine"},
		// Dates and commits are no versions, however they sort.
		{"3", []string{"20251224", "7654321"}, "", ""},
		{"20251201", []string{"20251224"}, "", ""},
		{"12e4567", []string{"13e4567"}, "", ""},
	} {
		if newer, major := newerTags(c.current, c.tags); newer != c.newer || major != c.major {
			t.Errorf("%s: %q %q, want %q %q", c.current, newer, major, c.newer, c.major)
		}
	}
}

// fakeRegistry is a registry that asks for a token, on 127.0.0.1 with a certificate the watcher under test trusts.
type fakeRegistry struct {
	*httptest.Server
	host    string
	digests map[string]string // by repo:tag
	tags    map[string][]string
	private string // the repository shown only with the login
	realm   string // instead of its own
	next    string // instead of its own second page
	down    bool
	asked   []string
}

func newRegistry(t *testing.T) *fakeRegistry {
	t.Helper()
	r := &fakeRegistry{digests: map[string]string{}, tags: map[string][]string{}}
	r.Server = httptest.NewTLSServer(http.HandlerFunc(r.serve))
	t.Cleanup(r.Close)
	r.host = strings.TrimPrefix(r.URL, "https://")
	r.realm = r.URL + "/token"
	return r
}

func (r *fakeRegistry) serve(w http.ResponseWriter, q *http.Request) {
	if r.down {
		w.WriteHeader(http.StatusBadGateway)
		return
	}
	if q.URL.Path == "/token" {
		user, pass, _ := q.BasicAuth()
		_ = json.NewEncoder(w).Encode(map[string]string{"token": q.URL.Query().Get("scope") + "|" + user + ":" + pass})
		return
	}
	scope, login, ok := strings.Cut(strings.TrimPrefix(q.Header.Get("Authorization"), "Bearer "), "|")
	repo := strings.TrimSuffix(strings.TrimPrefix(scope, "repository:"), ":pull")
	if !ok || !strings.HasPrefix(q.URL.Path, "/v2/"+repo+"/") || (repo == r.private && login != "bot:pw") {
		w.Header().Set("WWW-Authenticate", fmt.Sprintf(`Bearer realm="%s",service="reg",scope="x"`, r.realm))
		w.WriteHeader(http.StatusUnauthorized)
		return
	}
	r.asked = append(r.asked, q.Method+" "+strings.TrimPrefix(q.URL.Path, "/v2/"))
	if tag, ok := strings.CutPrefix(q.URL.Path, "/v2/"+repo+"/manifests/"); ok {
		d, ok := r.digests[repo+":"+tag]
		if !ok {
			w.WriteHeader(http.StatusNotFound)
			return
		}
		w.Header().Set("Docker-Content-Digest", d)
		return
	}
	// Two pages: the first tag, then the others.
	tags := r.tags[repo]
	if q.URL.Query().Get("last") == "" && len(tags) > 1 {
		w.Header().Set("Link", "<"+max(r.next, "/v2/"+repo+"/tags/list?last=x&n=1000")+`>; rel="next"`)
		tags = tags[:1]
	} else if len(tags) > 1 {
		tags = tags[1:]
	}
	_ = json.NewEncoder(w).Encode(map[string]any{"name": repo, "tags": tags})
}

type fakeCredentials map[string][2]string

func (f fakeCredentials) Credentials(host string) (string, string, bool, error) {
	c, ok := f[host]
	return c[0], c[1], ok, nil
}

type fakeEngine struct {
	list      []docker.Container
	digests   map[string][]string // by image ID
	inspected int
}

func (f *fakeEngine) ListContainers(context.Context, bool) ([]docker.Container, error) {
	return f.list, nil
}
func (f *fakeEngine) Inspect(_ context.Context, id string) (*docker.Detail, error) {
	f.inspected++
	return &docker.Detail{ID: id, Image: strings.TrimPrefix(id, "of ")}, nil
}
func (f *fakeEngine) ImageRepoDigests(_ context.Context, id string) ([]string, error) {
	d, ok := f.digests[id]
	if !ok {
		return nil, &docker.Error{Status: http.StatusNotFound}
	}
	return d, nil
}

func sha(c string) string { return "sha256:" + strings.Repeat(c, 64) }

type rig struct {
	*Watcher
	reg  *fakeRegistry
	eng  *fakeEngine
	at   time.Time
	on   bool
	told []notify.Event
	mute bool // nobody gets the notifications
}

func newRig(t *testing.T) *rig {
	t.Helper()
	r := &rig{reg: newRegistry(t), eng: &fakeEngine{digests: map[string][]string{}}, at: time.Date(2026, 12, 24, 22, 0, 0, 0, time.UTC), on: true}
	r.restart(t, filepath.Join(t.TempDir(), "image-updates.json"))
	return r
}

func (r *rig) restart(t *testing.T, file string) {
	t.Helper()
	r.Watcher = New(r.eng, fakeCredentials{r.reg.host: {"bot", "pw"}}, file, func() (time.Duration, bool) { return 24 * time.Hour, r.on }, r.emit, nil)
	r.now = func() time.Time { return r.at }
	r.hc.Transport = r.reg.Client().Transport
}

func (r *rig) emit(e notify.Event) {
	if !r.mute {
		r.told = append(r.told, e)
	}
	e.Done(!r.mute)
}

// run adds a running container of an image, by the digest its registry knows it by.
func (r *rig) run(container, image, id, digest string) {
	r.eng.list = append(r.eng.list, docker.Container{ID: container, Name: container, Image: image, ImageID: sha(id)})
	if digest != "" {
		r.eng.digests[sha(id)] = []string{"any@" + sha(digest)}
	}
}

func (r *rig) look(t *testing.T) []Image {
	t.Helper()
	if err := r.Watcher.look(context.Background()); err != nil {
		t.Fatal(err)
	}
	return r.State().Images
}

func TestAnUpdateIsATagThatMovedOrALaterVersion(t *testing.T) {
	r := newRig(t)
	h := r.reg.host + "/"
	r.reg.digests = map[string]string{"web:1.0": sha("1"), "cache:latest": sha("2"), "kept:1.0": sha("3"), "tool:1.0": sha("4"), "secret/app:v1": sha("5")}
	r.reg.tags = map[string][]string{"web": {"1.0", "1.1", "2.0"}, "kept": {"1.0"}, "tool": {"1.0"}, "secret/app": {"v1", "v1.0"}}
	r.reg.private = "secret/app"
	r.run("a-web", h+"web:1.0", "a", "1")
	r.run("b-cache", h+"cache", "b", "9")
	r.run("c-kept", h+"kept:1.0", "3", "") // the engine names it by the registry's digest
	r.run("of "+h+"tool:1.0", sha("d"), "d", "")
	r.run("e-app", h+"secret/app:v1", "e", "5")
	r.run("f-built", h+"built:here", "f", "")
	r.run("g-pinned", h+"web@"+sha("1"), "a", "1")
	got := map[string]Image{}
	for _, im := range r.look(t) {
		got[strings.TrimPrefix(im.Name, h)] = im
	}
	want := map[string]Image{
		"web:1.0":         {Newer: "1.1", Major: "2.0"},
		"cache":           {Rebuilt: true},
		"kept:1.0":        {},
		"tool:1.0":        {Rebuilt: true},
		"secret/app:v1":   {},
		"built:here":      {Unlisted: true},
		"web@" + sha("1"): {Pinned: true},
	}
	if len(got) != len(want) {
		t.Fatalf("%d images: %+v", len(got), got)
	}
	for name, w := range want {
		g := got[name]
		if g.Newer != w.Newer || g.Major != w.Major || g.Rebuilt != w.Rebuilt || g.Unlisted != w.Unlisted || g.Pinned != w.Pinned || g.Error != "" || g.CheckedAt.IsZero() != w.Pinned {
			t.Errorf("%s: %+v", name, g)
		}
	}
	if slices.ContainsFunc(r.reg.asked, func(a string) bool { return strings.HasPrefix(a, "GET cache/") }) {
		t.Errorf("a tag that is no version needs no list of tags: %v", r.reg.asked)
	}
	r.look(t)
	if r.eng.inspected != 1 {
		t.Errorf("the container whose tag moved was inspected %d times", r.eng.inspected)
	}
}

func TestAnUpdateIsToldOnceThenAtMostWeekly(t *testing.T) {
	r := newRig(t)
	name := r.reg.host + "/web:1.0"
	r.reg.digests["web:1.0"], r.reg.tags["web"] = sha("2"), []string{"1.0"}
	r.reg.digests["db:latest"] = sha("3")
	r.run("shop-web-1", name, "a", "1")
	r.eng.list[0].Labels = model.Ref{Project: "shop", Service: "web", Env: "production"}.Labels(model.RoleService)
	r.run("db", r.reg.host+"/db", "b", "3")
	r.look(t)
	r.look(t)
	if len(r.told) != 1 || r.told[0].Type != notify.EventImageOutdated || r.told[0].Message != name+" was rebuilt (shop/web@production)" {
		t.Fatalf("%+v", r.told)
	}
	asked := len(r.reg.asked)
	r.restart(t, r.file)
	if im := r.look(t); !im[1].Rebuilt || len(r.told) != 1 || len(r.reg.asked) != asked {
		t.Errorf("a restart asks and tells again: %+v %v", im, r.told)
	}
	// A later version two days after waits for the week to end.
	r.reg.tags["web"] = []string{"1.0", "1.1"}
	r.at = r.at.Add(48 * time.Hour)
	if im := r.look(t); im[1].Newer != "1.1" || len(r.told) != 1 {
		t.Errorf("%+v %v", im, r.told)
	}
	r.at = r.at.Add(6 * 24 * time.Hour)
	r.look(t)
	if len(r.told) != 2 || r.told[1].Message != name+" is followed by 1.1 (shop/web@production)" {
		t.Errorf("%+v", r.told)
	}
	// Once deployed, it is up to date without asking anybody.
	r.reg.down = true
	r.eng.list[0].ID, r.eng.list[0].Image, r.eng.list[0].ImageID = "new", r.reg.host+"/db", sha("b")
	if im := r.look(t); len(im) != 1 || im[0].Outdated() || len(im[0].UsedBy) != 2 {
		t.Errorf("%+v", im)
	}
}

func TestAnUpdateThatReachedNobodyIsToldLater(t *testing.T) {
	r := newRig(t)
	r.reg.digests["web:latest"] = sha("2")
	r.run("web", r.reg.host+"/web", "a", "1")
	r.mute = true
	r.look(t)
	r.mute = false
	r.look(t)
	if len(r.told) != 0 {
		t.Error("told again at once")
	}
	r.at = r.at.Add(time.Hour)
	r.look(t)
	r.look(t)
	if len(r.told) != 1 {
		t.Errorf("%+v", r.told)
	}
	r.restart(t, r.file)
	if r.look(t); len(r.told) != 1 {
		t.Error("told again after a restart")
	}
}

func TestARegistryThatFailsKeepsWhatItSaidAndIsAskedAgainAnHourLater(t *testing.T) {
	r := newRig(t)
	r.reg.digests["web:latest"] = sha("2")
	r.run("web", r.reg.host+"/web", "a", "1")
	r.look(t)
	r.reg.down = true
	r.at = r.at.Add(24 * time.Hour)
	im := r.look(t)[0]
	if !im.Rebuilt || im.Error != r.reg.host+" answered 502" || !im.CheckedAt.Equal(r.at.Add(-24*time.Hour)) {
		t.Errorf("%+v", im)
	}
	r.reg.down = false
	r.reg.digests["web:latest"] = sha("1")
	r.at = r.at.Add(59 * time.Minute)
	if im := r.look(t)[0]; im.Error == "" {
		t.Error("asked again within the hour")
	}
	r.at = r.at.Add(time.Minute)
	if im := r.look(t)[0]; im.Error != "" || im.Rebuilt {
		t.Errorf("%+v", im)
	}
}

func TestTheLoginGoesNowhereWithoutTLSAndPagesStayOnTheRegistry(t *testing.T) {
	r := newRig(t)
	leak := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { t.Error("the other server was asked") }))
	defer leak.Close()
	r.reg.digests["web:1.0"], r.reg.tags["web"] = sha("1"), []string{"1.0", "1.1"}
	r.run("web", r.reg.host+"/web:1.0", "a", "1")
	own := r.reg.realm
	r.reg.realm = leak.URL + "/token"
	if im := r.look(t)[0]; !strings.Contains(im.Error, "does not trust") {
		t.Errorf("%+v", im)
	}
	r.reg.realm, r.reg.next = own, leak.URL+"/v2/web/tags/list"
	r.at = r.at.Add(time.Hour)
	if im := r.look(t)[0]; !strings.Contains(im.Error, "another host") {
		t.Errorf("%+v", im)
	}
}

func TestTurningTheWatchOffForgetsEverything(t *testing.T) {
	r := newRig(t)
	r.reg.digests["web:latest"] = sha("2")
	r.run("web", r.reg.host+"/web", "a", "1")
	r.look(t)
	if _, err := os.Stat(r.file); err != nil {
		t.Fatal(err)
	}
	r.on = false
	if im := r.look(t); im != nil {
		t.Errorf("%+v", im)
	}
	if _, err := os.Stat(r.file); !os.IsNotExist(err) {
		t.Errorf("the file is still there: %v", err)
	}
}

func TestHasAsksForAnImageByTagOrDigest(t *testing.T) {
	digestA := "sha256:" + strings.Repeat("a", 64)
	reg := newRegistry(t)
	reg.digests["acme/web:1"], reg.digests["acme/web:"+digestA] = digestA, digestA
	w := New(nil, fakeCredentials{}, "", nil, nil, nil)
	w.hc = reg.Client()
	for name, want := range map[string]bool{"acme/web:1": true, "acme/web@" + digestA: true, "acme/web:1@" + digestA: true, "acme/web:2": false} {
		if err := w.Has(t.Context(), reg.host+"/"+name); (err == nil) != want {
			t.Errorf("%s: %v", name, err)
		}
	}
	if err := w.Has(t.Context(), "sha256:abc"); err == nil {
		t.Error("an image without a name is in no registry")
	}
}

// What the registry said yesterday must not make an image pulled today look out of date.
func TestAContainerMadeOfANewerImageThanTheAnswerAsksAgain(t *testing.T) {
	r := newRig(t)
	name := r.reg.host + "/web:latest"
	r.reg.digests = map[string]string{"web:latest": sha("1")}
	r.run("web", name, "a", "1")
	if im := r.look(t)[0]; im.Rebuilt {
		t.Fatalf("up to date at first: %+v", im)
	}
	// The tag moves, and its image is deployed before the registry is asked again.
	r.reg.digests["web:latest"] = sha("2")
	r.at = r.at.Add(time.Hour)
	r.eng.list = nil
	r.run("web again", name, "b", "2")
	r.eng.list[0].Created = r.at.Unix()
	if im := r.look(t)[0]; im.Rebuilt {
		t.Errorf("the image that was just deployed has an update: %+v", im)
	}
	asked := len(r.reg.asked)
	r.look(t)
	if len(r.reg.asked) != asked {
		t.Error("the registry is asked at every look")
	}
}
