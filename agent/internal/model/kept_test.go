package model

import (
	"strings"
	"testing"
)

func keptIssues(t *testing.T, build, run, more string) string {
	t.Helper()
	_, issues := ParseProjects([]byte("schema: 2\nproject: shop\nresources: {volumes: {data: {}}}\nservices:\n  web:\n    kind: container\n    build: "+build+"\n    run: "+run+"\n"+more), "shop.yaml")
	var out []string
	for _, i := range issues {
		out = append(out, i.Error())
	}
	return strings.Join(out, "\n")
}

func TestKeptFilesNeedAVolumeWhereTheImageLooksForThem(t *testing.T) {
	const keep = "{preset: python, start: python app.py, keep: [uploads/, data/app.db]}"
	if got := keptIssues(t, keep, `{port: 8000, volumes: ["data:/data"]}`, ""); got != "" {
		t.Errorf("a kept file with its volume: %s", got)
	}
	for _, run := range []string{"{port: 8000}", `{port: 8000, volumes: ["data:/var/data"]}`, `{port: 8000, volumes: ["data:/data:ro"]}`} {
		if got := keptIssues(t, keep, run, ""); !strings.Contains(got, `volumes: ["data:/data"]`) {
			t.Errorf("%s: %q does not say what to add", run, got)
		}
	}
	// A preview inherits no volume: what it writes goes with it.
	previews := "environments:\n  production: {}\n  previews: {from: production, per: pull_request, ttl: 72h, max: 5}\n"
	if got := keptIssues(t, keep, `{port: 8000, volumes: ["data:/data"]}`, previews); got != "" {
		t.Errorf("with previews: %s", got)
	}
}

func TestKeptPathsStayInTheProjectAndApart(t *testing.T) {
	const run = `{port: 8000, volumes: ["data:/data"]}`
	for _, bad := range []string{"/etc/passwd", "../x", "a/../../x", "./x", "a b", "$(id)", `"a\"b"`, "a;b", `""`, "a//b"} {
		if keptIssues(t, "{preset: node, keep: ["+bad+"]}", run, "") == "" {
			t.Errorf("%s was accepted", bad)
		}
	}
	for _, bad := range []string{"uploads/, uploads", "uploads/, uploads/a/", "data/app.db, data/"} {
		if got := keptIssues(t, "{preset: node, keep: ["+bad+"]}", run, ""); !strings.Contains(got, "same files") {
			t.Errorf("%s: %q", bad, got)
		}
	}
	if got := keptIssues(t, "{preset: node, keep: [data/a.db, data/b.db, database/]}", run, ""); got != "" {
		t.Errorf("neighbours: %s", got)
	}
}

func TestOnlyAContainerThatRunsAProgramKeepsFiles(t *testing.T) {
	const run = `{port: 8000, volumes: ["data:/data"]}`
	for build, want := range map[string]string{
		"{preset: vite, keep: [uploads/]}":           "nginx",
		"{dockerfile: Dockerfile, keep: [uploads/]}": "tunes a preset",
	} {
		if got := keptIssues(t, build, run, ""); !strings.Contains(got, want) {
			t.Errorf("%s: %q", build, got)
		}
	}
	_, issues := ParseProjects([]byte("schema: 2\nproject: shop\nservices:\n  report:\n    kind: job\n    build: {preset: python, start: python report.py, keep: [out/]}\n"), "shop.yaml")
	if len(issues) != 1 || !strings.Contains(issues[0].Error(), "a job has no volume") {
		t.Errorf("a job: %+v", issues)
	}
}
