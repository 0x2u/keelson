package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"gopkg.in/yaml.v3"
)

const testServerFile = "schema: 2\nkind: server\nserver: node-a\n"

// configDir writes a configuration directory: the server file and the project files by name.
func configDir(t *testing.T, server string, projects map[string]string) string {
	t.Helper()
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "server.yaml"), []byte(server), 0o640); err != nil {
		t.Fatal(err)
	}
	for name, content := range projects {
		if err := os.MkdirAll(filepath.Join(dir, "projects.d"), 0o750); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(dir, "projects.d", name+".yaml"), []byte(content), 0o640); err != nil {
			t.Fatal(err)
		}
	}
	return dir
}

func project(name, services string) string {
	return "schema: 2\nproject: " + name + "\nservices:\n" + services
}

func exitCode(err error) int {
	var e *exitError
	if errors.As(err, &e) {
		return e.code
	}
	if err != nil {
		return -1
	}
	return 0
}

func TestConfigValidateAcceptsAValidConfigurationAndCountsWhatItRuns(t *testing.T) {
	dir := configDir(t, testServerFile, map[string]string{
		"shop": project("shop", "  web: {kind: container, image: ghcr.io/acme/shop:1}\n  cron: {kind: job, schedule: '@daily', run: {image: alpine, command: [true]}}\n"),
		"blog": project("blog", "  web: {kind: container, image: ghcr.io/acme/blog:1}\n"),
	})
	var out bytes.Buffer
	if err := configValidate([]string{"--config-dir", dir}, &out); err != nil {
		t.Fatalf("%v\n%s", err, out.String())
	}
	if got := strings.TrimSpace(out.String()); got != "valid: 2 projects, 3 service instances" {
		t.Errorf("summary: %q", got)
	}
}

func TestConfigValidateNamesTheFileAndLineOfEachErrorAndExitsOne(t *testing.T) {
	dir := configDir(t, testServerFile+"platforme: {}\n", map[string]string{
		"shop": project("shop", "  web:\n    kind: container\n    image: ghcr.io/acme/shop:1\n    helth_path: /x\n"),
	})
	var out bytes.Buffer
	err := configValidate([]string{"--config-dir", dir}, &out)
	if exitCode(err) != 1 {
		t.Fatalf("an invalid configuration exits 1, got %v", err)
	}
	for _, want := range []string{
		filepath.Join(dir, "server.yaml") + ":4: error: ",
		filepath.Join(dir, "projects.d", "shop.yaml") + ":7: error: ",
		"invalid: 2 errors, 0 warnings",
	} {
		if !strings.Contains(out.String(), want) {
			t.Errorf("%q missing:\n%s", want, out.String())
		}
	}
}

// An issue of the checks of the whole carries no file: the one of the project its path starts with is named.
func TestConfigValidateReportsAWarningInTheFileOfItsProject(t *testing.T) {
	dir := configDir(t, testServerFile, map[string]string{
		"shop": project("shop", "  web:\n    kind: container\n    image: ghcr.io/acme/shop:1\n    uses: [{connection: variables/stripe}]\n"),
	})
	shop := filepath.Join(dir, "projects.d", "shop.yaml")

	var out bytes.Buffer
	if err := configValidate([]string{"--config-dir", dir}, &out); err != nil {
		t.Fatalf("a service blocked for want of a connection is a warning, not a failure: %v\n%s", err, out.String())
	}
	if !strings.Contains(out.String(), shop+": warning: ") || !strings.Contains(out.String(), "variables/stripe") || !strings.Contains(out.String(), "1 warning") {
		t.Errorf("the warning must name the file of the project:\n%s", out.String())
	}

	out.Reset()
	if err := configValidate([]string{"--config-dir", dir, "--strict"}, &out); exitCode(err) != 1 {
		t.Fatalf("--strict must refuse a warning, got %v\n%s", err, out.String())
	}
	if !strings.Contains(out.String(), "refused by --strict") {
		t.Errorf("the refusal says why:\n%s", out.String())
	}
}

func TestConfigValidateJSONAndGitHubFormats(t *testing.T) {
	dir := configDir(t, testServerFile, map[string]string{
		"shop": project("shop", "  web:\n    kind: container\n    image: ghcr.io/acme/shop:1\n    helth_path: /x\n"),
	})
	shop := filepath.Join(dir, "projects.d", "shop.yaml")

	var out bytes.Buffer
	if err := configValidate([]string{"--config-dir", dir, "--format", "json"}, &out); exitCode(err) != 1 {
		t.Fatalf("json output keeps the exit code: %v", err)
	}
	var got struct {
		Valid  bool `json:"valid"`
		Issues []struct {
			Severity, File string
			Line           int
		}
	}
	if err := json.Unmarshal(out.Bytes(), &got); err != nil {
		t.Fatalf("%v\n%s", err, out.String())
	}
	if got.Valid || len(got.Issues) != 1 || got.Issues[0].Line != 7 || got.Issues[0].Severity != "error" || got.Issues[0].File != shop {
		t.Errorf("json: %+v", got)
	}

	out.Reset()
	configValidate([]string{"--config-dir", dir, "--format", "github"}, &out)
	if want := "::error file=" + githubEscape(shop, true) + ",line=7::"; !strings.HasPrefix(out.String(), want) {
		t.Errorf("github annotation: %q, want it to start with %q", out.String(), want)
	}

	out.Reset()
	ok := configDir(t, testServerFile, nil)
	if err := configValidate([]string{"--config-dir", ok, "--format", "json"}, &out); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(out.String(), `"valid": true`) || !strings.Contains(out.String(), `"issues": []`) {
		t.Errorf("a valid configuration has an empty list of issues, not null:\n%s", out.String())
	}
}

func TestConfigValidateExitsTwoForUsageAndUnreadableDirectories(t *testing.T) {
	for name, args := range map[string][]string{
		"unknown format": {"--config-dir", t.TempDir(), "--format", "xml"},
		"unknown flag":   {"--config-dir", t.TempDir(), "--nope"},
		"an argument":    {"--config-dir", t.TempDir(), "extra"},
		"no server file": {"--config-dir", t.TempDir()},
		"missing dir":    {"--config-dir", filepath.Join(t.TempDir(), "absent")},
	} {
		var out bytes.Buffer
		if c := exitCode(configValidate(args, &out)); c != 2 {
			t.Errorf("%s: exit %d, want 2", name, c)
		}
	}
	if c := exitCode(configCmd(nil, nil)); c != 2 {
		t.Errorf("config without a subcommand: exit %d, want 2", c)
	}
}

// config show prints the instances as the engine sees them: the patches of an environment are applied, and what is not
// said stays out.
func TestConfigShowPrintsTheEffectiveInstancesWithTheEnvironmentsApplied(t *testing.T) {
	dir := configDir(t, testServerFile, map[string]string{
		"shop": "schema: 2\nproject: shop\nservices:\n  web: {kind: container, image: ghcr.io/acme/shop:1, env: {LEVEL: info}}\n" +
			"environments:\n  production: {}\n  staging:\n    services:\n      web: {env: {LEVEL: debug}}\n",
	})
	var out bytes.Buffer
	if err := configShow([]string{"--config-dir", dir}, &out); err != nil {
		t.Fatalf("%v\n%s", err, out.String())
	}
	var got []struct {
		Service string         `yaml:"service"`
		Kind    string         `yaml:"kind"`
		Enabled bool           `yaml:"enabled"`
		Spec    map[string]any `yaml:"spec"`
	}
	if err := yaml.Unmarshal(out.Bytes(), &got); err != nil {
		t.Fatalf("%v\n%s", err, out.String())
	}
	if len(got) != 2 || got[0].Service != "shop/web@production" || got[1].Service != "shop/web@staging" {
		t.Fatalf("instances: %+v\n%s", got, out.String())
	}
	level := func(i int) any { return got[i].Spec["env"].(map[string]any)["LEVEL"] }
	if level(0) != "info" || level(1) != "debug" {
		t.Errorf("the staging patch is applied to staging only: %v %v", level(0), level(1))
	}
	if got[0].Kind != "container" || !got[0].Enabled {
		t.Errorf("instance: %+v", got[0])
	}
	if strings.Contains(out.String(), "null") || strings.Contains(out.String(), `""`) {
		t.Errorf("what is not said stays out:\n%s", out.String())
	}

	out.Reset()
	if err := configShow([]string{"--config-dir", dir, "--format", "json"}, &out); err != nil || !json.Valid(out.Bytes()) {
		t.Errorf("json: %v\n%s", err, out.String())
	}
}

func TestConfigShowRefusesAnInvalidConfigurationAndExitsOne(t *testing.T) {
	dir := configDir(t, testServerFile, map[string]string{
		"shop": project("shop", "  web: {kind: container, image: ghcr.io/acme/shop:1, helth_path: /x}\n"),
	})
	var out bytes.Buffer
	if c := exitCode(configShow([]string{"--config-dir", dir}, &out)); c != 1 || out.Len() != 0 {
		t.Errorf("exit %d, output %q", c, out.String())
	}
	if c := exitCode(configShow([]string{"--config-dir", dir, "--format", "toml"}, &out)); c != 2 {
		t.Errorf("unknown format: exit %d", c)
	}
}
