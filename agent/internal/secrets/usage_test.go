package secrets

import (
	"os"
	"path/filepath"
	"slices"
	"testing"

	"github.com/0x2u/keelson/agent/internal/model"
)

const examplesDir = "../../../docs/examples"

// loadExamples loads the examples of the documentation as the configuration of a server, like the model's own tests.
func loadExamples(t *testing.T) *model.Config {
	t.Helper()
	dir := t.TempDir()
	copyFile := func(from, to string) {
		b, err := os.ReadFile(filepath.Join(examplesDir, from))
		if err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(dir, to), b, 0o644); err != nil {
			t.Fatal(err)
		}
	}
	copyFile("server.yaml", model.ServerFileName)
	if err := os.Mkdir(filepath.Join(dir, model.ProjectsDirName), 0o755); err != nil {
		t.Fatal(err)
	}
	files, err := filepath.Glob(filepath.Join(examplesDir, "projects", "*.yaml"))
	if err != nil || len(files) == 0 {
		t.Fatalf("no examples: %v", err)
	}
	for _, f := range files {
		copyFile(filepath.Join("projects", filepath.Base(f)), filepath.Join(model.ProjectsDirName, filepath.Base(f)))
	}
	cfg, issues := model.LoadDir(dir)
	if cfg == nil {
		t.Fatalf("LoadDir: %v", issues)
	}
	return cfg
}

func refs(list ...string) []model.Ref {
	var out []model.Ref
	for _, s := range list {
		if s == "" {
			out = append(out, model.Ref{})
			continue
		}
		r, err := model.ParseRef(s)
		if err != nil {
			panic(err)
		}
		out = append(out, r)
	}
	return out
}

func TestUsageOfTheExamples(t *testing.T) {
	usage := Usage(loadExamples(t))
	want := map[string][]model.Ref{
		// The channels and the registries of the server.
		"telegram/ops":         refs(""),
		"webhook/pager":        refs(""),
		"heartbeat/hc":         refs(""),
		"slack_webhook/alerts": refs(""),
		"smtp/alerts":          refs(""),
		"registry/ghcr":        refs(""),
		// A service through `uses`; the staging and the previews of shop live on node-b, not on this server.
		"telegram/shop-bot": refs("shop/web@production"),
		// The notification channels of a project: a Ref with a project and no service.
		"telegram/shop-alerts": {{Project: "shop"}},
		"variables/queue":      refs("orders-api/api@production", "orders-api/consumer@production"),
		"discord/helper":       refs("helper-bot/gateway@production", "helper-bot/interactions@production"),
		// Backup destinations.
		"s3/backups": refs("memos/data-files@production", "orders-api/db@production", "shop/db@production"),
	}
	for name, w := range want {
		if got := usage[name]; !slices.Equal(got, w) {
			t.Errorf("%s: got %v, want %v", name, got, w)
		}
	}
	for name := range usage {
		if _, ok := want[name]; !ok {
			t.Errorf("unexpected connection in the graph: %s (%v)", name, usage[name])
		}
	}
}

func TestSecretUsersOfTheExamples(t *testing.T) {
	cfg := loadExamples(t)
	for name, want := range map[string][]model.Ref{
		// Listed by a service, and used as the bearer token of a job's HTTP action.
		"CRON_SECRET":    refs("shop/purge-analytics@production", "shop/web@production"),
		"SESSION_SECRET": refs("shop/web@production"),
		// Listed by a step only, in two projects.
		"WEB_EXT_API_KEY": refs("tab-saver/extension@production", "toolbox/extension@production"),
		"SMTP_PASSWORD":   refs("blog/mailer@production"),
		"NOBODY":          nil,
	} {
		if got := SecretUsers(cfg, name); !slices.Equal(got, want) {
			t.Errorf("%s: got %v, want %v", name, got, want)
		}
	}
}

// publish targets, a step and a bearer token, on services built by hand: the examples have no publish with a connection.
func TestUsageOfPublishTargetsAndEnvironmentUses(t *testing.T) {
	web := &model.Service{Name: "web", Kind: "container", Spec: &model.Container{
		Common: model.Common{Uses: []model.Use{{Connection: "telegram/own"}}},
		Recipe: model.Recipe{Publish: []model.PublishTarget{{Target: "s3", Connection: "s3/downloads"}, {Target: "local"}}},
	}}
	site := &model.Service{Name: "site", Kind: "static", Spec: &model.Static{
		Recipe: model.Recipe{Publish: []model.PublishTarget{{Target: "s3", Connection: "s3/downloads"}}},
	}}
	lib := &model.Service{Name: "lib", Kind: "files", Spec: &model.Files{
		Steps: []model.Step{{Name: "publish", Action: model.Action{HTTP: &model.HTTPAction{Bearer: &model.Bearer{Secret: "NPM_TOKEN"}}}, Secrets: []string{"OTHER"}}},
	}}
	cfg := &model.Config{
		Server: &model.Server{Name: "node-a"},
		Projects: []*model.Project{{
			Name:     "p",
			Uses:     []model.Use{{Connection: "variables/shared"}},
			Services: map[string]*model.Service{"web": web, "site": site, "lib": lib},
		}},
	}
	usage := Usage(cfg)
	if got, want := usage["s3/downloads"], refs("p/site@production", "p/web@production"); !slices.Equal(got, want) {
		t.Errorf("s3/downloads: %v", got)
	}
	if got, want := usage["telegram/own"], refs("p/web@production"); !slices.Equal(got, want) {
		t.Errorf("telegram/own: %v", got)
	}
	// A use of the project applies to every service of every environment.
	if got, want := usage["variables/shared"], refs("p/lib@production", "p/site@production", "p/web@production"); !slices.Equal(got, want) {
		t.Errorf("variables/shared: %v", got)
	}
	for _, name := range []string{"NPM_TOKEN", "OTHER"} {
		if got := SecretUsers(cfg, name); !slices.Equal(got, refs("p/lib@production")) {
			t.Errorf("%s: %v", name, got)
		}
	}
}

func TestUsageIgnoresWhatAnotherServerRuns(t *testing.T) {
	svc := func() *model.Service {
		return &model.Service{Name: "web", Kind: "container", Spec: &model.Container{
			Common: model.Common{Uses: []model.Use{{Connection: "telegram/ops"}}, Secrets: []string{"K"}},
		}}
	}
	elsewhere := svc()
	elsewhere.Spec.(*model.Container).Server = "node-b"
	cfg := &model.Config{
		Server: &model.Server{Name: "node-a"},
		Projects: []*model.Project{{
			Name:     "p",
			Services: map[string]*model.Service{"web": svc(), "worker": elsewhere},
			Environments: map[string]*model.Environment{
				"production": {Server: "node-a"},
				"staging":    {Server: "node-b"},
			},
		}},
	}
	if got, want := Usage(cfg)["telegram/ops"], refs("p/web@production"); !slices.Equal(got, want) {
		t.Errorf("got %v, want %v", got, want)
	}
	if got := SecretUsers(cfg, "K"); !slices.Equal(got, refs("p/web@production")) {
		t.Errorf("SecretUsers: %v", got)
	}
}
