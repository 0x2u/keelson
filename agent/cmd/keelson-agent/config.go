package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"sort"
	"strings"

	"gopkg.in/yaml.v3"

	"github.com/0x2u/keelson/agent/internal/model"
)

const configUsage = "usage: keelson-agent config validate [--config-dir DIR] [--format text|json|github] [--strict]\n" +
	"       keelson-agent config show [--config-dir DIR] [--format yaml|json]"

// configCmd runs `keelson-agent config ...`: commands on the configuration files, which work on the files and need no
// running agent (a running one picks the change up like a hand edit, within seconds).
func configCmd(_ context.Context, args []string) error {
	if len(args) == 0 {
		return &exitError{exitUsage, errors.New(configUsage)}
	}
	switch args[0] {
	case "validate":
		return configValidate(args[1:], os.Stdout)
	case "show":
		return configShow(args[1:], os.Stdout)
	}
	return &exitError{exitUsage, errors.New(configUsage)}
}

// loaded is a configuration directory read the way the agent reads it, with the file of each project.
type loaded struct {
	dir string
	cfg *model.Config // nil when there are errors
	// issues are every error and warning of the files, then those of the checks of the whole (privileges, certificates,
	// hosts two projects would answer on), which need a configuration that loaded.
	issues model.Issues
	// files maps a project to the file that defines it.
	files map[string]string
}

// loadConfigDir reads dir/server.yaml and dir/projects.d and checks them. It reads the files and nothing else: no secret,
// no Docker, no running agent. An error that is about reading (no server.yaml) is returned apart from the issues of
// the content: it is a usage error, not an invalid file.
func loadConfigDir(dir string) (*loaded, error) {
	if _, err := os.Stat(filepath.Join(dir, model.ServerFileName)); err != nil {
		return nil, fmt.Errorf("no configuration in %s: %s (--config-dir names the directory that holds %s)", dir, unwrapPathError(err), model.ServerFileName)
	}
	cfg, issues := model.LoadDir(dir)
	l := &loaded{dir: dir, cfg: cfg, issues: issues, files: projectFiles(dir)}
	if cfg != nil {
		l.issues = append(l.issues, cfg.Check()...)
		if l.issues.Errors() > 0 {
			l.cfg = nil
		}
	}
	return l, nil
}

// projectFiles maps the projects of a directory to the files that define them, for the issues that name a project and no
// file.
func projectFiles(dir string) map[string]string {
	out := map[string]string{}
	entries, _ := os.ReadDir(filepath.Join(dir, model.ProjectsDirName))
	for _, e := range entries {
		if e.IsDir() || (!strings.HasSuffix(e.Name(), ".yaml") && !strings.HasSuffix(e.Name(), ".yml")) {
			continue
		}
		path := filepath.Join(dir, model.ProjectsDirName, e.Name())
		data, err := os.ReadFile(path)
		if err != nil {
			continue
		}
		projects, _ := model.ParseProjects(data, path)
		for _, p := range projects {
			if _, dup := out[p.Name]; !dup {
				out[p.Name] = path
			}
		}
	}
	return out
}

// fileOf is the file an issue is in: the one the loader recorded, else the one of the project its path starts with,
// else server.yaml.
func (l *loaded) fileOf(is model.Issue) string {
	if is.File != "" {
		return is.File
	}
	project := is.Path
	if i := strings.IndexAny(project, "/@."); i >= 0 {
		project = project[:i]
	}
	if f, ok := l.files[project]; ok {
		return f
	}
	return filepath.Join(l.dir, model.ServerFileName)
}

// counts says how many errors and warnings the issues hold.
func counts(issues model.Issues) (errs, warnings int) {
	for _, is := range issues {
		if is.Severity == model.SeverityError {
			errs++
		} else {
			warnings++
		}
	}
	return errs, warnings
}

// configValidate checks the configuration the way the agent does when it loads it, and says what is wrong with the file
// and line of each problem.
//
// Exit codes: 0 valid (warnings do not change that, unless --strict), 1 invalid, 2 usage or a directory that cannot be
// read.
func configValidate(args []string, out io.Writer) error {
	fs := flag.NewFlagSet("config validate", flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	dir := fs.String("config-dir", env("KEELSON_CONFIG_DIR", defaultConfigDir), "directory of the configuration: server.yaml and projects.d")
	format := fs.String("format", "text", "text, json or github (workflow annotations)")
	strict := fs.Bool("strict", false, "a warning fails the check too")
	if err := fs.Parse(args); err != nil {
		return &exitError{exitUsage, fmt.Errorf("%w\n%s", err, configUsage)}
	}
	if fs.NArg() != 0 || (*format != "text" && *format != "json" && *format != "github") {
		return &exitError{exitUsage, errors.New(configUsage)}
	}
	l, err := loadConfigDir(*dir)
	if err != nil {
		return &exitError{exitUsage, err}
	}

	errorsFound, warnings := counts(l.issues)
	failed := errorsFound > 0 || (*strict && warnings > 0)

	switch *format {
	case "json":
		type issue struct {
			model.Issue
			File string `json:"file"`
		}
		list := make([]issue, 0, len(l.issues))
		for _, is := range l.issues {
			list = append(list, issue{is, l.fileOf(is)})
		}
		b, err := json.MarshalIndent(struct {
			Valid  bool    `json:"valid"`
			Issues []issue `json:"issues"`
		}{!failed, list}, "", "  ")
		if err != nil {
			return err
		}
		fmt.Fprintf(out, "%s\n", b)
	case "github":
		for _, is := range l.issues {
			level := "error"
			if is.Severity != model.SeverityError {
				level = "warning"
			}
			props := "file=" + githubEscape(l.fileOf(is), true)
			if is.Line > 0 {
				props += fmt.Sprintf(",line=%d", is.Line)
			}
			fmt.Fprintf(out, "::%s %s::%s\n", level, props, githubEscape(issueText(is), false))
		}
	default:
		for _, is := range l.issues {
			where := l.fileOf(is)
			if is.Line > 0 {
				where += fmt.Sprintf(":%d", is.Line)
			}
			fmt.Fprintf(out, "%s: %s: %s\n", where, is.Severity, issueText(is))
		}
		switch {
		case errorsFound > 0:
			fmt.Fprintf(out, "invalid: %s, %s\n", plural(errorsFound, "error"), plural(warnings, "warning"))
		case failed:
			fmt.Fprintf(out, "refused by --strict: %s\n", plural(warnings, "warning"))
		default:
			services := len(l.cfg.Instances())
			fmt.Fprintf(out, "valid: %s, %s", plural(len(l.cfg.Projects), "project"), plural(services, "service instance"))
			if warnings > 0 {
				fmt.Fprintf(out, ", %s", plural(warnings, "warning"))
			}
			fmt.Fprintln(out)
		}
	}
	if failed {
		return &exitError{code: exitRefused}
	}
	return nil
}

// issueText is what is wrong, with where in the model when the message does not already say.
func issueText(is model.Issue) string {
	if is.Path == "" || strings.Contains(is.Message, is.Path) {
		return is.Message
	}
	return is.Message + " (" + is.Path + ")"
}

// githubEscape escapes a workflow command's message, and its properties when prop is set.
func githubEscape(s string, prop bool) string {
	s = strings.NewReplacer("%", "%25", "\r", "%0D", "\n", "%0A").Replace(s)
	if prop {
		s = strings.NewReplacer(":", "%3A", ",", "%2C").Replace(s)
	}
	return s
}

func plural(n int, word string) string {
	if n == 1 {
		return fmt.Sprintf("1 %s", word)
	}
	return fmt.Sprintf("%d %ss", n, word)
}

// configShow prints what the configuration makes this server run: every service of every environment that applies to
// it, as the engine sees it, with the changes of the environment applied. The same text for the same runtime whatever
// the spelling of the YAML, so a diff before and after an edit shows what the edit does to what runs. It reads the files
// and nothing else; the secrets are never read, and a service lists their names only.
func configShow(args []string, out io.Writer) error {
	fs := flag.NewFlagSet("config show", flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	dir := fs.String("config-dir", env("KEELSON_CONFIG_DIR", defaultConfigDir), "directory of the configuration: server.yaml and projects.d")
	format := fs.String("format", "yaml", "yaml or json")
	if err := fs.Parse(args); err != nil {
		return &exitError{exitUsage, fmt.Errorf("%w\n%s", err, configUsage)}
	}
	if fs.NArg() != 0 || (*format != "yaml" && *format != "json") {
		return &exitError{exitUsage, errors.New(configUsage)}
	}
	l, err := loadConfigDir(*dir)
	if err != nil {
		return &exitError{exitUsage, err}
	}
	if l.cfg == nil {
		for _, is := range l.issues {
			if is.Severity == model.SeverityError {
				fmt.Fprintf(os.Stderr, "%s: %s\n", l.fileOf(is), issueText(is))
			}
		}
		return &exitError{code: exitRefused, err: errors.New("the configuration is invalid: `keelson-agent config validate` lists every problem")}
	}
	view, err := effectiveInstances(l.cfg)
	if err != nil {
		return err
	}
	if *format == "json" {
		b, err := json.MarshalIndent(view, "", "  ")
		if err != nil {
			return err
		}
		_, err = fmt.Fprintf(out, "%s\n", b)
		return err
	}
	b, err := yaml.Marshal(view)
	if err != nil {
		return err
	}
	_, err = out.Write(b)
	return err
}

// effectiveInstances describes the instances of the configuration as plain data: the service as the model reads it, after
// the patches of its environment, so that what is printed is what runs.
func effectiveInstances(cfg *model.Config) ([]map[string]any, error) {
	instances := cfg.Instances()
	out := make([]map[string]any, 0, len(instances))
	for _, in := range instances {
		spec, err := plainData(in.Service.Spec)
		if err != nil {
			return nil, fmt.Errorf("%s: %w", in.Ref, err)
		}
		entry := map[string]any{
			"service": in.Ref.String(),
			"project": in.Ref.Project,
			"name":    in.Ref.Service,
			"env":     in.Ref.Env,
			"kind":    in.Service.Kind,
			"enabled": in.Enabled(),
			"spec":    spec,
		}
		if uses := effectiveUses(in); len(uses) > 0 {
			entry["uses"] = uses
		}
		out = append(out, entry)
	}
	sort.SliceStable(out, func(i, j int) bool { return out[i]["service"].(string) < out[j]["service"].(string) })
	return out, nil
}

// effectiveUses lists what a service uses: its environment's (which holds the project's), then its own.
func effectiveUses(in model.Instance) []string {
	var out []string
	for _, u := range append(append([]model.Use{}, in.Env.Uses...), in.Service.Common().Uses...) {
		switch {
		case u.Connection != "":
			out = append(out, "connection "+u.Connection)
		case u.Database != "":
			out = append(out, "database "+u.Database)
		}
	}
	return out
}

// plainData turns a value of the model into maps and lists through its YAML form, which is the one that is stable and
// that says durations and sizes the way the files do.
func plainData(v any) (any, error) {
	b, err := yaml.Marshal(v)
	if err != nil {
		return nil, err
	}
	var out any
	if err := yaml.Unmarshal(b, &out); err != nil {
		return nil, err
	}
	return prune(out), nil
}

// prune removes what says nothing from plain data: absent values, empty strings and empty collections. A false or a 0 stays,
// because it may be an explicit choice against a default.
func prune(v any) any {
	switch x := v.(type) {
	case map[string]any:
		for k, e := range x {
			if e = prune(e); e == nil {
				delete(x, k)
			} else {
				x[k] = e
			}
		}
		if len(x) == 0 {
			return nil
		}
	case []any:
		for i, e := range x {
			x[i] = prune(e)
		}
		if len(x) == 0 {
			return nil
		}
	case string:
		if x == "" {
			return nil
		}
	}
	return v
}
