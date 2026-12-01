package main

import (
	"bytes"
	"context"
	"database/sql"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/0x2u/keelson/agent/internal/model"
	"github.com/0x2u/keelson/agent/internal/store"
	"github.com/0x2u/keelson/agent/internal/sysinfo"
)

func levels(cs []check) []level {
	out := make([]level, len(cs))
	for i, c := range cs {
		out[i] = c.level
	}
	return out
}

func TestDoctorConfigurationIsFailureForInvalidFilesAndNamesTheLine(t *testing.T) {
	dir := configDir(t, testServerFile, map[string]string{
		"shop": project("shop", "  web:\n    kind: container\n    image: ghcr.io/acme/shop:1\n    helth_path: /x\n"),
	})
	c, cfg := checkConfig(dir)
	if c.level != levelFail || cfg != nil || !strings.Contains(c.detail, "shop.yaml:7") || !strings.Contains(c.fix, "config validate --config-dir "+dir) {
		t.Errorf("%+v", c)
	}
	if c, cfg = checkConfig(filepath.Join(t.TempDir(), "absent")); c.level != levelFail || cfg != nil {
		t.Errorf("no directory: %+v", c)
	}

	ok := configDir(t, testServerFile, map[string]string{"shop": project("shop", "  web: {kind: container, image: ghcr.io/acme/shop:1}\n")})
	if c, cfg = checkConfig(ok); c.level != levelOK || cfg == nil || !strings.Contains(c.detail, "1 project, 1 service instance") {
		t.Errorf("a valid configuration: %+v", c)
	}
	warn := configDir(t, testServerFile, map[string]string{"shop": project("shop", "  web: {kind: container, image: x, uses: [{connection: variables/stripe}]}\n")})
	if c, cfg = checkConfig(warn); c.level != levelWarn || cfg == nil {
		t.Errorf("a warning keeps the configuration: %+v", c)
	}
}

func TestDoctorConnectionsMustBeDefinedAndHoldTheirSecrets(t *testing.T) {
	data := t.TempDir()
	cfgOf := func(server string) *model.Config {
		r := newRig(t, server, map[string]string{
			"shop": project("shop", "  web: {kind: container, image: x, uses: [{connection: s3/backups}, {connection: variables/stripe}]}\n  cron: {kind: job, schedule: '@daily', http: {url: 'http://x'}, uses: [{connection: s3/backups}]}\n"),
		})
		return r.cfg
	}
	// Defined nowhere: a failure, and the users are named.
	got := checkConnections(cfgOf(testServerFile), data)
	if !slices.Equal(levels(got), []level{levelFail, levelFail}) || !strings.Contains(got[0].detail, "shop/web@production") {
		t.Fatalf("%+v", got)
	}

	// Defined with no secret on this server: the services stay blocked, which is a warning.
	server := testServerFile + "connections:\n  s3/backups: {type: s3, bucket: b, access_key_id: AKIA}\n  variables/stripe: {type: variables, keys: [KEY]}\n"
	got = checkConnections(cfgOf(server), data)
	if !slices.Equal(levels(got), []level{levelWarn, levelWarn}) || !strings.Contains(got[0].name, "s3/backups") || !strings.Contains(got[0].detail, "shop/cron@production, shop/web@production") {
		t.Fatalf("%+v", got)
	}

	// With the secrets in place (the files the secret store writes), all is well.
	sec, err := secretsAt(data)
	if err != nil {
		t.Fatal(err)
	}
	if err := sec.PutConnection("s3/backups", map[string]string{"secret_access_key": "x"}); err != nil {
		t.Fatal(err)
	}
	if err := sec.PutConnection("variables/stripe", map[string]string{"KEY": "x"}); err != nil {
		t.Fatal(err)
	}
	got = checkConnections(cfgOf(server), data)
	if len(got) != 1 || got[0].level != levelOK || !strings.Contains(got[0].detail, "2, all defined") {
		t.Errorf("%+v", got)
	}
}

func TestDoctorPrivilegesNameWhatTheServerGrantsToProjects(t *testing.T) {
	r := newRig(t, testServerFile, nil)
	if c := checkPrivileges(r.cfg); c.level != levelOK {
		t.Errorf("nothing granted: %+v", c)
	}
	r = newRig(t, testServerFile+"platform: {allow: [host_steps, docker_socket]}\n", nil)
	if c := checkPrivileges(r.cfg); c.level != levelWarn || !strings.Contains(c.detail, "host_steps, docker_socket") {
		t.Errorf("a granted privilege is a decision, said as a warning: %+v", c)
	}
}

func TestDoctorNotificationsWarnWhenNothingWouldBeTold(t *testing.T) {
	if c := checkNotifications(newRig(t, testServerFile, nil).cfg); c.level != levelWarn {
		t.Errorf("%+v", c)
	}
	server := testServerFile + "connections:\n  webhook/pager: {type: webhook, url: https://example.com/x}\nnotifications:\n  channels: [webhook/pager]\n"
	if c := checkNotifications(newRig(t, server, nil).cfg); c.level != levelOK || !strings.Contains(c.detail, "1 channel") {
		t.Errorf("%+v", c)
	}
}

func TestDoctorDeploySecret(t *testing.T) {
	dir := t.TempDir()
	write := func(content string, mode os.FileMode) string {
		p := filepath.Join(dir, "secret")
		os.Remove(p)
		if err := os.WriteFile(p, []byte(content), mode); err != nil {
			t.Fatal(err)
		}
		return p
	}
	if c := checkDeploySecret(write(testSecret+"\n", 0o600)); c.level != levelOK {
		t.Errorf("a good secret: %+v", c)
	}
	if c := checkDeploySecret(write("short", 0o600)); c.level != levelFail || !strings.Contains(c.detail, "5 characters") {
		t.Errorf("too short: %+v", c)
	}
	if c := checkDeploySecret(write(testSecret, 0o644)); c.level != levelWarn {
		t.Errorf("readable by everyone: %+v", c)
	}
	if c := checkDeploySecret(filepath.Join(dir, "absent")); c.level != levelFail {
		t.Errorf("absent: %+v", c)
	}
	t.Setenv("KEELSON_DEPLOY_SECRET", "")
	if c := checkDeploySecret(""); c.level != levelWarn {
		t.Errorf("none given: %+v", c)
	}
	t.Setenv("KEELSON_DEPLOY_SECRET", testSecret)
	if c := checkDeploySecret(""); c.level != levelOK {
		t.Errorf("from the environment: %+v", c)
	}
}

func TestDoctorRefusesADatabaseFromANewerAgentAndLeavesItAlone(t *testing.T) {
	dir := t.TempDir()
	db := filepath.Join(dir, "agent.db")
	st, err := store.Open(db)
	if err != nil {
		t.Fatal(err)
	}
	st.Close()

	got, _ := checkData(dir)
	if !slices.Equal(levels(got), []level{levelOK, levelOK}) || !strings.Contains(got[1].detail, "current") {
		t.Fatalf("a current database is fine: %+v", got)
	}

	raw, err := sql.Open("sqlite", "file:"+db)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := raw.Exec("PRAGMA user_version = 999"); err != nil {
		t.Fatal(err)
	}
	raw.Close()
	before, _ := os.ReadFile(db)

	got, _ = checkData(dir)
	if got[len(got)-1].level != levelFail || !strings.Contains(got[len(got)-1].detail, "newer agent") {
		t.Errorf("a newer schema must fail: %+v", got)
	}
	if after, _ := os.ReadFile(db); !bytes.Equal(before, after) {
		t.Error("doctor must not change the database")
	}
	if matches, _ := filepath.Glob(db + ".before-upgrade*"); len(matches) != 0 {
		t.Errorf("doctor must not make upgrade copies: %v", matches)
	}
}

func TestDoctorADataDirectoryThatDoesNotExistYetIsOnlyAWarning(t *testing.T) {
	got, disk := checkData(filepath.Join(t.TempDir(), "absent"))
	if len(got) != 1 || got[0].level != levelWarn || disk != nil {
		t.Errorf("%+v %v", got, disk)
	}
}

func TestDoctorDiskLevels(t *testing.T) {
	const gib = 1 << 30
	for name, tc := range map[string]struct {
		total, free uint64
		want        level
	}{
		"plenty":                {100 * gib, 60 * gib, levelOK},
		"nine tenths":           {100 * gib, 9 * gib, levelWarn},
		"under two gigabytes":   {20 * gib, 1 * gib, levelWarn},
		"under 1% free":         {100 * gib, 1 * gib / 2, levelFail},
		"98.5% of a big disk":   {1000 * gib, 15 * gib, levelWarn}, // a percentage alone does not fail a disk with room left
		"under 200 MiB free":    {10 * gib, 100 << 20, levelFail},
		"unknown size":          {0, 0, levelOK},
		"exactly 90 percent":    {100 * gib, 10 * gib, levelWarn},
		"just under 90 percent": {100 * gib, 11 * gib, levelOK},
	} {
		if got := diskCheck("d", &sysinfo.Disk{Total: tc.total, Free: tc.free}); got.level != tc.want {
			t.Errorf("%s: level %d, want %d (%s)", name, got.level, tc.want, got.detail)
		}
	}
}

func TestDoctorCaddyIsAFailureOnlyWhenAServiceHasARoute(t *testing.T) {
	up := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/config/" {
			t.Errorf("path %s", r.URL.Path)
		}
	}))
	defer up.Close()
	down := httptest.NewServer(nil)
	downURL := down.URL
	down.Close()

	proxyOf := func(admin string) string {
		return testServerFile + "platform:\n  proxy: {type: caddy, admin: " + admin + "}\n"
	}
	routed := project("shop", "  web: {kind: container, image: x, run: {port: 3000}}\n") + "routes:\n  - {host: www.example.com, to: web}\n"
	plain := project("shop", "  web: {kind: container, image: x}\n")
	for name, tc := range map[string]struct {
		server, project string
		want            level
	}{
		"answers":                        {proxyOf(up.URL), routed, levelOK},
		"down and a service has a route": {proxyOf(downURL), routed, levelFail},
		"down and no route needs it yet": {proxyOf(downURL), plain, levelWarn},
	} {
		r := newRig(t, tc.server, map[string]string{"shop": tc.project})
		c, ok := checkCaddy(context.Background(), r.cfg)
		if !ok || c.level != tc.want {
			t.Errorf("%s: %+v (checked %v), want level %d", name, c, ok, tc.want)
		}
	}
	if _, ok := checkCaddy(context.Background(), newRig(t, testServerFile, nil).cfg); ok {
		t.Error("without a proxy section there is nothing to check")
	}
}

func TestDoctorDashboardReachability(t *testing.T) {
	status := http.StatusOK
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/health" {
			t.Errorf("path %s", r.URL.Path)
		}
		w.WriteHeader(status)
	}))
	relay := func(url string) string {
		p := filepath.Join(t.TempDir(), "relay.json")
		os.WriteFile(p, []byte(`{"dashboard":"`+url+`","credential":"c","server_id":"s","name":"n"}`), 0o600)
		return p
	}
	if c := checkDashboard(context.Background(), relay(srv.URL)); c.level != levelOK {
		t.Errorf("reachable: %+v", c)
	}
	status = http.StatusBadGateway
	if c := checkDashboard(context.Background(), relay(srv.URL)); c.level != levelWarn {
		t.Errorf("a dashboard that fails is a warning: %+v", c)
	}
	srv.Close()
	if c := checkDashboard(context.Background(), relay(srv.URL)); c.level != levelFail {
		t.Errorf("unreachable: %+v", c)
	}
	if c := checkDashboard(context.Background(), filepath.Join(t.TempDir(), "absent.json")); c.level != levelFail {
		t.Errorf("no relay file: %+v", c)
	}
}

func TestDoctorExitsOneWhenACheckFails(t *testing.T) {
	var out bytes.Buffer
	err := runDoctor(context.Background(), &out, doctorOptions{socket: filepath.Join(t.TempDir(), "no.sock"), configDir: t.TempDir(), dataDir: t.TempDir()})
	if exitCode(err) != 1 || !strings.Contains(out.String(), "FAIL  Docker engine") || !strings.Contains(out.String(), "FAIL  Configuration") {
		t.Fatalf("exit %d:\n%s", exitCode(err), out.String())
	}
}

// With everything in place, a healthy machine reports no failure.
func TestDoctorIsHappyWithAHealthyMachine(t *testing.T) {
	cfg := configDir(t, testServerFile, nil)
	secret := filepath.Join(t.TempDir(), "deploy-secret")
	os.WriteFile(secret, []byte(testSecret), 0o600)
	var out bytes.Buffer
	err := runDoctor(context.Background(), &out, doctorOptions{socket: fakeDocker(t), configDir: cfg, dataDir: t.TempDir(), secretFile: secret})
	if err != nil || !strings.Contains(out.String(), "ok    Docker engine") || !strings.Contains(out.String(), "0 failures") {
		t.Fatalf("%v\n%s", err, out.String())
	}
}
