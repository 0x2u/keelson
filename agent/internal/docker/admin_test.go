package docker

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"slices"
	"strings"
	"testing"
	"time"
)

func newAdmin(t *testing.T, f *fakeEngine) *Admin { return &Admin{Client: newClient(t, f)} }

func TestPullSendsCredentialsAndReportsMilestones(t *testing.T) {
	var auth string
	f := &fakeEngine{handler: func(w http.ResponseWriter, r *http.Request) {
		auth = r.Header.Get("X-Registry-Auth")
		io.WriteString(w, `{"status":"Pulling from o/web","id":"v1"}`+"\n")
		io.WriteString(w, `{"status":"Downloading","progress":"[=>  ]","id":"layer"}`+"\n")
		io.WriteString(w, `{"status":"Digest: sha256:abc"}`+"\n")
		io.WriteString(w, `{"status":"Status: Downloaded newer image for ghcr.io/o/web:v1"}`+"\n")
	}}
	var got []string
	err := newAdmin(t, f).Pull(context.Background(), "ghcr.io/o/web", "v1", RegistryAuth("ghcr.io", "bot", "pw"), func(s string) { got = append(got, s) })
	if err != nil {
		t.Fatal(err)
	}
	if reqs := f.requests(); len(reqs) != 1 || reqs[0] != "POST /images/create?fromImage=ghcr.io%2Fo%2Fweb&tag=v1" {
		t.Errorf("unexpected request: %v", reqs)
	}
	if !strings.HasPrefix(auth, "eyJ") { // base64 of a JSON object
		t.Errorf("registry auth header not sent: %q", auth)
	}
	if len(got) != 3 || strings.Contains(strings.Join(got, "|"), "Downloading") {
		t.Errorf("layer noise must be filtered out, got %v", got)
	}
}

func TestPullReportsErrorsFromTheStream(t *testing.T) {
	f := &fakeEngine{handler: func(w http.ResponseWriter, r *http.Request) {
		// The engine answers 200 and fails inside the stream.
		io.WriteString(w, `{"status":"Pulling from o/web"}`+"\n")
		io.WriteString(w, `{"error":"manifest unknown","errorDetail":{"message":"manifest unknown"}}`+"\n")
	}}
	err := newAdmin(t, f).Pull(context.Background(), "o/web", "nope", "", nil)
	if err == nil || !strings.Contains(err.Error(), "manifest unknown") {
		t.Fatalf("want the stream error, got %v", err)
	}
}

func TestCreateBuildsEngineRequest(t *testing.T) {
	var body map[string]any
	f := &fakeEngine{handler: func(w http.ResponseWriter, r *http.Request) {
		json.NewDecoder(r.Body).Decode(&body)
		w.WriteHeader(201)
		io.WriteString(w, `{"Id":"cid"}`)
	}}
	id, err := newAdmin(t, f).Create(context.Background(), ContainerSpec{
		Name: "web", Image: "o/web:v1", Env: []string{"A=1"}, Labels: map[string]string{"k": "v"},
		Ports:         []PortBinding{{HostIP: "127.0.0.1", HostPort: "8080", ContainerPort: "80", Proto: "tcp"}},
		Binds:         []string{"/data:/data:ro"},
		NetworkMode:   "host",
		RestartPolicy: "unless-stopped",
		StopTimeout:   7,
	})
	if err != nil || id != "cid" {
		t.Fatalf("got %q, %v", id, err)
	}
	if reqs := f.requests(); reqs[0] != "POST /containers/create?name=web" {
		t.Errorf("unexpected request: %v", reqs)
	}
	host := body["HostConfig"].(map[string]any)
	pb := host["PortBindings"].(map[string]any)["80/tcp"].([]any)[0].(map[string]any)
	switch {
	case body["Image"] != "o/web:v1",
		body["StopTimeout"] != float64(7),
		host["NetworkMode"] != "host",
		host["Binds"].([]any)[0] != "/data:/data:ro",
		host["RestartPolicy"].(map[string]any)["Name"] != "unless-stopped",
		pb["HostIp"] != "127.0.0.1" || pb["HostPort"] != "8080":
		t.Errorf("unexpected body: %v", body)
	}
}

func TestMutationsUseTheRightVerbs(t *testing.T) {
	f := &fakeEngine{handler: func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(204) }}
	a := newAdmin(t, f)
	ctx := context.Background()
	for _, err := range []error{a.Start(ctx, "web"), a.Stop(ctx, "web", 5), a.Rename(ctx, "web", "web.prev"), a.Remove(ctx, "web"), a.RemoveThrowaway(ctx, "web-job")} {
		if err != nil {
			t.Fatal(err)
		}
	}
	want := []string{
		"POST /containers/web/start",
		"POST /containers/web/stop?t=5",
		"POST /containers/web/rename?name=web.prev",
		"DELETE /containers/web?force=1",         // an app's volumes stay
		"DELETE /containers/web-job?force=1&v=1", // a throwaway's anonymous volumes go
	}
	got := f.requests()
	for i := range want {
		if got[i] != want[i] {
			t.Errorf("request %d: want %q, got %q", i, want[i], got[i])
		}
	}
}

func TestNotModifiedCountsAsSuccessButOtherErrorsDoNot(t *testing.T) {
	status := 304
	f := &fakeEngine{handler: func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(status)
		if status != 304 {
			io.WriteString(w, `{"message":"No such container: web"}`)
		}
	}}
	a := newAdmin(t, f)
	if err := a.Stop(context.Background(), "web", 1); err != nil {
		t.Errorf("304 means already stopped: %v", err)
	}
	status = 404
	if err := a.Start(context.Background(), "web"); !IsNotFound(err) {
		t.Errorf("want not found, got %v", err)
	}
}

func TestAdminRejectsInvalidNamesWithoutRequests(t *testing.T) {
	f := &fakeEngine{handler: func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(204) }}
	a := newAdmin(t, f)
	ctx := context.Background()
	bad := "../x"
	_, createErr := a.Create(ctx, ContainerSpec{Name: bad})
	for _, err := range []error{
		a.Start(ctx, bad), a.Stop(ctx, bad, 1), a.Remove(ctx, bad), a.RemoveThrowaway(ctx, bad), a.Rename(ctx, "web", bad), a.Rename(ctx, bad, "web"), createErr,
	} {
		if !errors.Is(err, ErrInvalidID) {
			t.Errorf("want ErrInvalidID, got %v", err)
		}
	}
	if reqs := f.requests(); len(reqs) != 0 {
		t.Errorf("invalid names reached the engine: %v", reqs)
	}
}

func TestWaitReturnsTheExitCode(t *testing.T) {
	f := &fakeEngine{handler: func(w http.ResponseWriter, r *http.Request) {
		io.WriteString(w, `{"StatusCode":3,"Error":null}`)
	}}
	code, err := newAdmin(t, f).Wait(context.Background(), "job")
	if err != nil || code != 3 {
		t.Fatalf("got %d, %v", code, err)
	}
	if reqs := f.requests(); reqs[0] != "POST /containers/job/wait?condition=not-running" {
		t.Errorf("unexpected request: %v", reqs)
	}
}

func TestWaitReportsEngineErrorsAndStopsWithItsContext(t *testing.T) {
	f := &fakeEngine{handler: func(w http.ResponseWriter, r *http.Request) {
		io.WriteString(w, `{"StatusCode":125,"Error":{"Message":"container failed to start"}}`)
	}}
	if _, err := newAdmin(t, f).Wait(context.Background(), "job"); err == nil || !strings.Contains(err.Error(), "failed to start") {
		t.Errorf("want the engine's message, got %v", err)
	}
	if _, err := newAdmin(t, f).Wait(context.Background(), "../x"); !errors.Is(err, ErrInvalidID) {
		t.Errorf("want ErrInvalidID, got %v", err)
	}

	block := &fakeEngine{handler: func(w http.ResponseWriter, r *http.Request) { <-r.Context().Done() }}
	ctx, cancel := context.WithTimeout(context.Background(), 50*time.Millisecond)
	defer cancel()
	if _, err := newAdmin(t, block).Wait(ctx, "job"); err == nil {
		t.Error("a cancelled context must end the wait")
	}
}

func TestCreateSendsTheOptionsOfTheDockerBlock(t *testing.T) {
	var body map[string]any
	f := &fakeEngine{handler: func(w http.ResponseWriter, r *http.Request) {
		json.NewDecoder(r.Body).Decode(&body)
		w.WriteHeader(201)
		io.WriteString(w, `{"Id":"cid"}`)
	}}
	_, err := newAdmin(t, f).Create(context.Background(), ContainerSpec{
		Name: "web", Image: "o/web:v1", Entrypoint: []string{"/bin/run"},
		CapAdd: []string{"NET_ADMIN"}, CapDrop: []string{"MKNOD"},
		Devices:    []Device{{PathOnHost: "/dev/fuse"}},
		ExtraHosts: []string{"db:10.0.0.5"}, DNS: []string{"1.1.1.1"},
		Sysctls: map[string]string{"net.core.somaxconn": "1024"}, Init: true, ShmSize: 64 << 20,
		Ulimits: []Ulimit{{Name: "nofile", Soft: 1024, Hard: 2048}},
		Tmpfs:   map[string]string{"/tmp": "size=16m"}, ReadOnly: true,
		Privileged: true, PidMode: "host", IpcMode: "host",
	})
	if err != nil {
		t.Fatal(err)
	}
	host := body["HostConfig"].(map[string]any)
	dev := host["Devices"].([]any)[0].(map[string]any)
	ul := host["Ulimits"].([]any)[0].(map[string]any)
	switch {
	case body["Entrypoint"].([]any)[0] != "/bin/run",
		host["CapAdd"].([]any)[0] != "NET_ADMIN", host["CapDrop"].([]any)[0] != "MKNOD",
		dev["PathOnHost"] != "/dev/fuse" || dev["PathInContainer"] != "/dev/fuse" || dev["CgroupPermissions"] != "rwm",
		host["ExtraHosts"].([]any)[0] != "db:10.0.0.5", host["Dns"].([]any)[0] != "1.1.1.1",
		host["Sysctls"].(map[string]any)["net.core.somaxconn"] != "1024",
		host["Init"] != true, host["ShmSize"] != float64(64<<20),
		ul["Name"] != "nofile" || ul["Soft"] != float64(1024) || ul["Hard"] != float64(2048),
		host["Tmpfs"].(map[string]any)["/tmp"] != "size=16m", host["ReadonlyRootfs"] != true,
		host["Privileged"] != true, host["PidMode"] != "host", host["IpcMode"] != "host":
		t.Errorf("unexpected body: %v", body)
	}
}

func TestCreateWithoutOptionsSendsNoneOfThem(t *testing.T) {
	var body map[string]any
	f := &fakeEngine{handler: func(w http.ResponseWriter, r *http.Request) {
		json.NewDecoder(r.Body).Decode(&body)
		w.WriteHeader(201)
		io.WriteString(w, `{"Id":"cid"}`)
	}}
	if _, err := newAdmin(t, f).Create(context.Background(), ContainerSpec{Name: "web", Image: "o/web"}); err != nil {
		t.Fatal(err)
	}
	host := body["HostConfig"].(map[string]any)
	for _, k := range []string{"CapAdd", "CapDrop", "Devices", "ExtraHosts", "Dns", "Sysctls", "Init", "ShmSize", "Ulimits", "Tmpfs", "ReadonlyRootfs", "Privileged", "PidMode", "IpcMode"} {
		if _, ok := host[k]; ok {
			t.Errorf("%s must not be sent when unset", k)
		}
	}
	if _, ok := body["Entrypoint"]; ok {
		t.Error("Entrypoint must not be sent when unset")
	}
}

func TestExecReturnsTheExitCodeAndTheOutput(t *testing.T) {
	f := &fakeEngine{handler: func(w http.ResponseWriter, r *http.Request) {
		switch {
		case strings.HasSuffix(r.URL.Path, "/containers/web/exec"):
			var req struct{ Cmd []string }
			json.NewDecoder(r.Body).Decode(&req)
			if len(req.Cmd) != 2 || req.Cmd[0] != "pg_isready" {
				t.Errorf("unexpected command: %v", req.Cmd)
			}
			w.WriteHeader(201)
			io.WriteString(w, `{"Id":"e1"}`)
		case strings.HasSuffix(r.URL.Path, "/exec/e1/start"):
			w.Write(frame(1, "accepting "))
			w.Write(frame(2, "connections\n"))
		case strings.HasSuffix(r.URL.Path, "/exec/e1/json"):
			io.WriteString(w, `{"ExitCode":3,"Running":false}`)
		default:
			t.Errorf("unexpected request %s", r.URL.Path)
		}
	}}
	code, out, err := newAdmin(t, f).Exec(context.Background(), "web", []string{"pg_isready", "-q"})
	if err != nil || code != 3 || out != "accepting connections" {
		t.Fatalf("got %d %q %v", code, out, err)
	}
}

func TestExecRefusesWhatCannotRun(t *testing.T) {
	f := &fakeEngine{handler: func(w http.ResponseWriter, r *http.Request) { t.Errorf("no request expected, got %s", r.URL.Path) }}
	a := newAdmin(t, f)
	if _, _, err := a.Exec(context.Background(), "../x", []string{"true"}); !errors.Is(err, ErrInvalidID) {
		t.Errorf("an invalid id: %v", err)
	}
	if _, _, err := a.Exec(context.Background(), "web", nil); err == nil {
		t.Error("an empty command must be refused")
	}
}

func TestRemoveVolumeSaysWhatWentAndWhatIsUsed(t *testing.T) {
	f := &fakeEngine{handler: func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path[strings.LastIndex(r.URL.Path, "/")+1:] {
		case "gone":
			w.WriteHeader(404)
		case "used":
			w.WriteHeader(409)
		default:
			w.WriteHeader(204)
		}
	}}
	a, ctx := newAdmin(t, f), context.Background()
	if removed, err := a.RemoveVolume(ctx, "data"); !removed || err != nil {
		t.Errorf("a volume: %v %v", removed, err)
	}
	if removed, err := a.RemoveVolume(ctx, "gone"); removed || err != nil {
		t.Errorf("one that is not there: %v %v", removed, err)
	}
	if _, err := a.RemoveVolume(ctx, "used"); err == nil {
		t.Error("a volume still in use counts as removed")
	}
	if _, err := a.RemoveVolume(ctx, "../containers/x"); err == nil {
		t.Error("a name that is a path was sent")
	}
	if got, want := f.requests(), []string{"DELETE /volumes/data", "DELETE /volumes/gone", "DELETE /volumes/used"}; !slices.Equal(got, want) {
		t.Errorf("asked %q", got)
	}
}

func TestRemoveNetworkLetsGoOfTheContainersItIsGiven(t *testing.T) {
	f := &fakeEngine{handler: func(w http.ResponseWriter, r *http.Request) {
		switch {
		case strings.Contains(r.URL.Path, "gone"), strings.HasSuffix(r.URL.Path, "/disconnect"):
			w.WriteHeader(404) // no such network; and a container that is not on it, which is fine
		case strings.Contains(r.URL.Path, "used") && r.Method == "DELETE":
			w.WriteHeader(403)
		case r.Method == "DELETE":
			w.WriteHeader(204)
		default:
			io.WriteString(w, `{}`)
		}
	}}
	a, ctx := newAdmin(t, f), context.Background()
	if err := a.RemoveNetwork(ctx, "gone", "pg"); err != nil {
		t.Errorf("a network that is not there: %v", err)
	}
	if err := a.RemoveNetwork(ctx, "net", "pg"); err != nil {
		t.Error(err)
	}
	if err := a.RemoveNetwork(ctx, "used"); err == nil {
		t.Error("a network still in use counts as removed")
	}
	want := []string{"GET /networks/gone", "GET /networks/net", "POST /networks/net/disconnect", "DELETE /networks/net", "GET /networks/used", "DELETE /networks/used"}
	if got := f.requests(); !slices.Equal(got, want) {
		t.Errorf("asked %q", got)
	}
}
