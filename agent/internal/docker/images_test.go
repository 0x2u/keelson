package docker

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"maps"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"testing"
)

func TestCreateSendsLogRotationOnlyWhenAsked(t *testing.T) {
	var bodies []map[string]any
	f := &fakeEngine{handler: func(w http.ResponseWriter, r *http.Request) {
		var b map[string]any
		_ = json.NewDecoder(r.Body).Decode(&b)
		bodies = append(bodies, b)
		w.WriteHeader(201)
		io.WriteString(w, `{"Id":"cid"}`)
	}}
	a := newAdmin(t, f)
	if _, err := a.Create(context.Background(), ContainerSpec{Name: "plain", Image: "o/web:v1"}); err != nil {
		t.Fatal(err)
	}
	if _, err := a.Create(context.Background(), ContainerSpec{Name: "rotated", Image: "o/web:v1", LogDriver: "json-file", LogMaxSize: "10m", LogMaxFile: 3}); err != nil {
		t.Fatal(err)
	}
	if _, ok := bodies[0]["HostConfig"].(map[string]any)["LogConfig"]; ok {
		t.Error("no log option asked: the engine default must stay")
	}
	lc := bodies[1]["HostConfig"].(map[string]any)["LogConfig"].(map[string]any)
	cfg := lc["Config"].(map[string]any)
	if lc["Type"] != "json-file" || cfg["max-size"] != "10m" || cfg["max-file"] != "3" {
		t.Errorf("unexpected log config: %v", lc)
	}
}

func TestCreateRunsAsAUserOnlyWhenAsked(t *testing.T) {
	var bodies []map[string]any
	f := &fakeEngine{handler: func(w http.ResponseWriter, r *http.Request) {
		var b map[string]any
		_ = json.NewDecoder(r.Body).Decode(&b)
		bodies = append(bodies, b)
		w.WriteHeader(201)
		io.WriteString(w, `{"Id":"cid"}`)
	}}
	a := newAdmin(t, f)
	if _, err := a.Create(context.Background(), ContainerSpec{Name: "plain", Image: "o/web:v1"}); err != nil {
		t.Fatal(err)
	}
	if _, err := a.Create(context.Background(), ContainerSpec{Name: "owned", Image: "o/web:v1", User: "1001:1002"}); err != nil {
		t.Fatal(err)
	}
	if _, ok := bodies[0]["User"]; ok {
		t.Error("no user asked: the image's user must stay")
	}
	if bodies[1]["User"] != "1001:1002" {
		t.Errorf("unexpected user: %v", bodies[1]["User"])
	}
}

func TestImageEnvReadsTheImageConfig(t *testing.T) {
	f := &fakeEngine{handler: func(w http.ResponseWriter, r *http.Request) {
		io.WriteString(w, `{"Id":"sha256:a","Config":{"Env":["PATH=/bin","PORT=3140"]}}`)
	}}
	env, err := newClient(t, f).ImageEnv(context.Background(), "sha256:a")
	if err != nil || len(env) != 2 || env[1] != "PORT=3140" {
		t.Fatalf("got %v, %v", env, err)
	}
	if u, _ := url.Parse("http://x" + f.requests()[0][len("GET "):]); u.Path != "/images/sha256:a/json" {
		t.Errorf("unexpected request %q", f.requests()[0])
	}
	if _, err := newClient(t, f).ImageEnv(context.Background(), "../x"); err != ErrInvalidImageRef {
		t.Errorf("an invalid reference: %v", err)
	}
}

func TestListImagesFiltersByRepository(t *testing.T) {
	f := &fakeEngine{handler: func(w http.ResponseWriter, r *http.Request) {
		io.WriteString(w, `[{"Id":"sha256:a","RepoTags":["o/web:v1"],"RepoDigests":["o/web@sha256:d"],"Created":5}]`)
	}}
	imgs, err := newClient(t, f).ListImages(context.Background(), "o/web")
	if err != nil || len(imgs) != 1 || imgs[0].RepoTags[0] != "o/web:v1" || imgs[0].RepoDigests[0] != "o/web@sha256:d" {
		t.Fatalf("got %+v, %v", imgs, err)
	}
	q := f.requests()[0]
	u, _ := url.Parse("http://x" + q[len("GET "):])
	if u.Path != "/images/json" || u.Query().Get("filters") != `{"reference":["o/web"]}` {
		t.Errorf("unexpected request %q", q)
	}
}

func TestListDanglingImagesAsksForTheDanglingFilter(t *testing.T) {
	f := &fakeEngine{handler: func(w http.ResponseWriter, r *http.Request) {
		io.WriteString(w, `[{"Id":"sha256:stage","RepoTags":null,"RepoDigests":null,"Created":5}]`)
	}}
	imgs, err := newClient(t, f).ListDanglingImages(context.Background())
	if err != nil || len(imgs) != 1 || imgs[0].ID != "sha256:stage" || len(imgs[0].RepoTags) != 0 {
		t.Fatalf("got %+v, %v", imgs, err)
	}
	u, _ := url.Parse("http://x" + f.requests()[0][len("GET "):])
	if u.Path != "/images/json" || u.Query().Get("filters") != `{"dangling":["true"]}` {
		t.Errorf("unexpected request %q", f.requests()[0])
	}
}

func TestRemoveImageNeverForcesAndTellsInUseFromFailure(t *testing.T) {
	status := 200
	f := &fakeEngine{handler: func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.Method == http.MethodGet:
			io.WriteString(w, `{"Id":"sha256:a","Parent":""}`)
		case status == 200:
			io.WriteString(w, `[{"Untagged":"ghcr.io/o/web:v1"},{"Deleted":"sha256:a"}]`)
		default:
			w.WriteHeader(status)
			io.WriteString(w, `{"message":"conflict: unable to delete, image is being used by running container"}`)
		}
	}}
	a := newAdmin(t, f)
	ctx := context.Background()

	if err := a.RemoveImage(ctx, "ghcr.io/o/web:v1"); err != nil {
		t.Fatal(err)
	}
	if got := f.requests()[1]; got != "DELETE /images/ghcr.io/o/web:v1?force=0&noprune=1" {
		t.Errorf("unexpected request %q", got)
	}
	status = 409
	if err := a.RemoveImage(ctx, "o/web@sha256:abc"); !errors.Is(err, ErrImageInUse) {
		t.Errorf("a 409 means in use, got %v", err)
	}
	status = 404
	if err := a.RemoveImage(ctx, "o/web:gone"); err != nil {
		t.Errorf("an image already gone is not an error: %v", err)
	}
	status = 500
	if err := a.RemoveImage(ctx, "o/web:v2"); err == nil || errors.Is(err, ErrImageInUse) {
		t.Errorf("an engine failure must surface, got %v", err)
	}
	n := len(f.requests())
	for _, bad := range []string{"", "o/web:v1?force=1", "o/web v1", "-rf", "../x"} {
		if err := a.RemoveImage(ctx, bad); !errors.Is(err, ErrInvalidImageRef) {
			t.Errorf("%q must be refused, got %v", bad, err)
		}
	}
	if len(f.requests()) != n {
		t.Error("an invalid reference must not reach the engine")
	}
}

// The steps under a removed image go with it, down to the first one something else needs.
func TestRemoveImageRemovesTheStepsNothingElseNeeds(t *testing.T) {
	type img struct {
		parent, tag string
		used        bool
	}
	for name, tc := range map[string]struct {
		images map[string]img
		ref    string
		left   []string
	}{
		"a step another image is built on": {
			images: map[string]img{"base": {tag: "node:22"}, "deps": {parent: "base"}, "a1": {parent: "deps"}, "a2": {parent: "a1"}, "b1": {parent: "deps"}},
			ref:    "a2", left: []string{"b1", "base", "deps"},
		},
		"down to an image with a name": {
			images: map[string]img{"base": {tag: "node:22"}, "deps": {parent: "base"}, "web": {parent: "deps", tag: "o/web:v1"}},
			ref:    "o/web:v1", left: []string{"base"},
		},
		"a step a container uses": {
			images: map[string]img{"one": {}, "two": {parent: "one", used: true}, "three": {parent: "two"}},
			ref:    "three", left: []string{"one", "two"},
		},
		"a step that is missing": {
			images: map[string]img{"one": {parent: "gone"}, "two": {parent: "one"}},
			ref:    "two",
		},
		"an image that has children keeps everything": {
			images: map[string]img{"one": {}, "web": {parent: "one", tag: "o/web:v1"}, "next": {parent: "web"}},
			ref:    "o/web:v1", left: []string{"next", "one", "web"},
		},
	} {
		t.Run(name, func(t *testing.T) {
			f := &fakeEngine{handler: func(w http.ResponseWriter, r *http.Request) {
				if r.URL.Path == "/images/json" {
					var list []map[string]any
					for id, i := range tc.images {
						e := map[string]any{"Id": id, "ParentId": i.parent}
						if i.tag != "" {
							e["RepoTags"] = []string{i.tag}
						}
						list = append(list, e)
					}
					_ = json.NewEncoder(w).Encode(list)
					return
				}
				ref := strings.TrimSuffix(strings.TrimPrefix(r.URL.Path, "/images/"), "/json")
				id, hasChildren := ref, false
				for i, v := range tc.images {
					if v.tag == ref {
						id = i
					}
				}
				i, ok := tc.images[id]
				for _, v := range tc.images {
					hasChildren = hasChildren || v.parent == id
				}
				switch {
				case !ok:
					w.WriteHeader(404)
				case r.Method == http.MethodGet:
					_ = json.NewEncoder(w).Encode(map[string]string{"Id": id, "Parent": i.parent})
				case i.used:
					w.WriteHeader(409)
				case hasChildren: // only the name goes
					i.tag = ""
					tc.images[id] = i
					io.WriteString(w, `[{"Untagged":"x"}]`)
				default:
					delete(tc.images, id)
					_ = json.NewEncoder(w).Encode([]map[string]string{{"Deleted": id}})
				}
			}}
			if err := newAdmin(t, f).RemoveImage(context.Background(), tc.ref); err != nil {
				t.Fatal(err)
			}
			if left := slices.Sorted(maps.Keys(tc.images)); !slices.Equal(left, tc.left) {
				t.Errorf("left %v, want %v", left, tc.left)
			}
		})
	}
}

func TestImageRepoDigestsReadsTheDigestsAnImageIsKnownBy(t *testing.T) {
	f := &fakeEngine{handler: func(w http.ResponseWriter, r *http.Request) {
		io.WriteString(w, `{"Id":"sha256:abc","RepoDigests":["o/web@sha256:d1","mirror/web@sha256:d1"]}`)
	}}
	c := newClient(t, f)
	got, err := c.ImageRepoDigests(context.Background(), "sha256:abc")
	if err != nil || len(got) != 2 || got[0] != "o/web@sha256:d1" {
		t.Fatalf("got %v, %v", got, err)
	}
	if req := f.requests()[0]; req != "GET /images/sha256:abc/json" {
		t.Errorf("request %q", req)
	}
	if _, err := c.ImageRepoDigests(context.Background(), "../etc"); err == nil {
		t.Error("an id that is not an image reference must be refused before any request")
	}
}

// A pipeline step runs in the workspace with a CPU cap: both reach the engine, and neither is sent when it is not asked for.
func TestCreateSendsWorkingDirAndCPUCapOnlyWhenAsked(t *testing.T) {
	var bodies []map[string]any
	f := &fakeEngine{handler: func(w http.ResponseWriter, r *http.Request) {
		var b map[string]any
		_ = json.NewDecoder(r.Body).Decode(&b)
		bodies = append(bodies, b)
		w.WriteHeader(201)
		io.WriteString(w, `{"Id":"cid"}`)
	}}
	a := newAdmin(t, f)
	if _, err := a.Create(context.Background(), ContainerSpec{Name: "plain", Image: "o/web:v1"}); err != nil {
		t.Fatal(err)
	}
	if _, err := a.Create(context.Background(), ContainerSpec{Name: "capped", Image: "o/web:v1", WorkingDir: "/workspace/server", NanoCPUs: 1_500_000_000}); err != nil {
		t.Fatal(err)
	}
	if _, ok := bodies[0]["WorkingDir"]; ok {
		t.Error("no working directory asked: the image's must stay")
	}
	if _, ok := bodies[0]["HostConfig"].(map[string]any)["NanoCpus"]; ok {
		t.Error("no CPU cap asked: none must be sent")
	}
	if bodies[1]["WorkingDir"] != "/workspace/server" {
		t.Errorf("unexpected working dir: %v", bodies[1]["WorkingDir"])
	}
	if got := bodies[1]["HostConfig"].(map[string]any)["NanoCpus"]; got != float64(1_500_000_000) {
		t.Errorf("unexpected CPU cap: %v", got)
	}
}
