package databases

import (
	"context"
	"errors"
	"strings"
	"testing"
	"time"

	"filippo.io/age"

	"github.com/0x2u/keelson/agent/internal/apitypes"
	"github.com/0x2u/keelson/agent/internal/model"
	"github.com/0x2u/keelson/agent/internal/store"
)

// run starts a drill and waits for its end.
func runDrill(t *testing.T, s *Service, identity string) apitypes.RecoveryDrill {
	t.Helper()
	started, err := s.StartRecoveryDrill(identity)
	if err != nil || !started.Running {
		t.Fatalf("%+v %v", started, err)
	}
	s.wg.Wait()
	d := s.RecoveryDrill()
	if d.Running || d.EndedAt == nil {
		t.Fatalf("not over: %+v", d)
	}
	return d
}

// awayDoc is the project of the harness with its backups in an s3 connection, or on the machine.
func awayDoc(dest string) string {
	return `schema: 2
project: shop
services:
  db:
    kind: database
    engine: postgres
    host: 127.0.0.1
    database: shop
    user: shop
    version: 16
    uses: [{connection: postgres/main}]
    backups: {schedule: "0 3 * * *", recipients: [RECIPIENT], destinations: [` + dest + `]}
`
}

func drillHarness(t *testing.T, dest string) *harness {
	t.Helper()
	id, err := age.GenerateX25519Identity()
	if err != nil {
		t.Fatal(err)
	}
	h := harnessOf(t, id, t.TempDir(), strings.ReplaceAll(awayDoc(dest), "RECIPIENT", id.Recipient().String()))
	h.eng.tables["scratch"] = []string{"public.users|2"}
	h.eng.tables["shop"] = []string{"public.users|3"}
	return h
}

func TestADrillRestoresTheDataFromTheCopiesThatAreAway(t *testing.T) {
	h := drillHarness(t, "{connection: s3/backups}, {local: /var/backups/keelson}")
	at := testNow.AddDate(0, 0, -1)
	h.seed(at, h.id)
	asked := map[string]bool{}
	h.svc.newDest = func(d model.Destination) (Destination, error) { asked[describe(d)] = true; return h.dest, nil }

	d := runDrill(t, h.svc, h.id.String())
	if len(d.Lines) != 2 {
		t.Fatalf("%+v", d.Lines)
	}
	if l := d.Lines[1]; l.Kind != apitypes.RecoveryData || l.State != apitypes.RecoveryReady || *l.Service != shopRef || !l.BackupAt.Equal(at) {
		t.Errorf("%+v", l)
	}
	if asked["local:/var/backups/keelson"] || !asked["s3/backups"] {
		t.Errorf("a copy that is lost with the machine counts: %v", asked)
	}
	// The server itself has no copy anywhere: the whole is not ready, whatever its databases are.
	if d.Ready || d.Lines[0].Kind != apitypes.RecoveryServer || d.Lines[0].State != apitypes.RecoveryLost {
		t.Errorf("%+v", d)
	}
	if len(h.dbsLeft()) != 0 || len(h.stagingLeft()) != 0 {
		t.Errorf("left %v and %v", h.dbsLeft(), h.stagingLeft())
	}
	if again := h.newService().RecoveryDrill(); len(again.Lines) != 2 || again.EndedAt == nil {
		t.Errorf("a restart forgets the drill: %+v", again)
	}
}

func TestADrillSaysWhichDataWouldBeLost(t *testing.T) {
	stranger, err := age.GenerateX25519Identity()
	if err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		name, dest string
		seed, key  bool
		want       string
	}{
		{"on this machine only", "{local: /var/backups/keelson}", true, true, "stay on this machine"},
		{"never backed up", "{connection: s3/backups}", false, true, "no scheduled backup"},
		{"another key", "{connection: s3/backups}", true, false, "key"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			h := drillHarness(t, tc.dest)
			if tc.seed {
				h.seed(testNow.AddDate(0, 0, -1), h.id)
			}
			identity := h.id.String()
			if !tc.key {
				identity = stranger.String()
			}
			l := runDrill(t, h.svc, identity).Lines[1]
			if l.State != apitypes.RecoveryLost || !strings.Contains(l.Detail, tc.want) {
				t.Errorf("%+v", l)
			}
			if strings.Contains(h.logs.String(), identity) {
				t.Error("the key is in the log")
			}
		})
	}
}

func TestADrillWaitsForABackupThatRuns(t *testing.T) {
	was := drillLook
	drillLook = 5 * time.Millisecond
	t.Cleanup(func() { drillLook = was })
	h := drillHarness(t, "{connection: s3/backups}")
	h.seed(testNow.AddDate(0, 0, -1), h.id)
	busy := func(n int) { h.svc.mu.Lock(); h.svc.backups[shopRef] = n; h.svc.mu.Unlock() }
	busy(1)
	if _, err := h.svc.StartRecoveryDrill(h.id.String()); err != nil {
		t.Fatal(err)
	}
	if _, err := h.svc.StartRecoveryDrill(h.id.String()); !errors.Is(err, ErrDrillBusy) {
		t.Errorf("two drills at once: %v", err)
	}
	time.Sleep(20 * time.Millisecond)
	if d := h.svc.RecoveryDrill(); !d.Running || len(d.Lines) != 1 {
		t.Errorf("what is done so far must show: %+v", d)
	}
	busy(0)
	h.svc.wg.Wait()
	if l := h.svc.RecoveryDrill().Lines[1]; l.State != apitypes.RecoveryReady {
		t.Errorf("%+v", l)
	}
	if _, err := h.svc.StartRecoveryDrill("not a key"); err == nil {
		t.Error("what is not a key starts a drill")
	}
}

const drillProject = `schema: 2
project: shop
services:
  web: {kind: container, image: "nginx", run: {port: 80, volumes: ["uploads:/data"]}}
  built: {kind: container, image: "shop/built", build: {dockerfile: Dockerfile}, run: {port: 80}}
source: {repo: acme/shop}
resources: {volumes: {uploads: {}}}
`

func TestADrillOpensTheServerAndAsksForTheImages(t *testing.T) {
	id, err := age.GenerateX25519Identity()
	if err != nil {
		t.Fatal(err)
	}
	server := strings.ReplaceAll(serverYAML("atlas", id.Recipient().String(), "X"), "{local: X}", "{connection: s3/backups}") +
		"connections:\n  s3/backups: {type: s3, access_key_id: k, endpoint: \"https://s3.example.com\", region: eu, bucket: b}\n"
	m := newMachine(t, server, map[string]string{"shop": drillProject})
	dest := &fakeDest{rec: &recorder{}, objects: map[string][]byte{}}
	m.svc.newDest = func(model.Destination) (Destination, error) { return dest, nil }
	gone := errors.New("the registry does not show this image")
	m.svc.SetImageCheck(func(_ context.Context, image string) error {
		if image != "nginx:1" {
			t.Errorf("asked for %s", image)
		}
		return gone
	})
	for svc, v := range map[string]string{"web": "nginx:1", "built": "shop/built:abc"} {
		if err := m.st.SetServiceState(t.Context(), store.ServiceState{Ref: model.Of("shop", svc, "production"), Kind: "container", Version: v}, m.clock); err != nil {
			t.Fatal(err)
		}
	}
	if run := m.backup(); !run.OK {
		t.Fatalf("%+v", run)
	}
	d := runDrill(t, m.svc, id.String())
	if len(d.Lines) != 4 || !d.Ready {
		t.Fatalf("%+v", d)
	}
	states := map[string]apitypes.RecoveryState{}
	for _, l := range d.Lines {
		name := string(l.Kind)
		if l.Service != nil {
			name += " " + l.Service.Service
		}
		states[name] = l.State
	}
	want := map[string]apitypes.RecoveryState{"server": "ready", "data web": "doubt", "image web": "doubt", "image built": "ready"}
	for k, v := range want {
		if states[k] != v {
			t.Errorf("%s is %q, want %q: %+v", k, states[k], v, d.Lines)
		}
	}
	if !d.Lines[0].BackupAt.Equal(m.clock) {
		t.Errorf("%+v", d.Lines[0])
	}
}
