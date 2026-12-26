package build

import (
	"slices"
	"strings"
)

// The presets of the languages other than JavaScript. Like the others, they only know the names at the top of the context:
// what takes reading a file (the framework, how it starts) is told by the project file, which the dashboard proposes.

// ---- Python -------------------------------------------------------------------------------------------------------------

// pythonInstall is how the dependencies of a Python project are installed, told by the file that lists them.
type pythonInstall struct {
	// file tells it; manifests are the other files the installation reads.
	file      string
	manifests []string
	// install runs with the manifests alone; project, when set, runs again once the source is there, for the project itself.
	install, project string
}

// Each tool other than pip lives in a virtual environment of its own, out of the image that runs.
var pythonInstalls = []pythonInstall{
	{"uv.lock", []string{"pyproject.toml", ".python-version"},
		"python -m venv /opt/uv && /opt/uv/bin/pip install uv && /opt/uv/bin/uv sync --frozen --no-dev --no-install-workspace", "/opt/uv/bin/uv sync --frozen --no-dev"},
	{"poetry.lock", []string{"pyproject.toml", "poetry.toml"},
		"python -m venv /opt/poetry && /opt/poetry/bin/pip install poetry && /opt/poetry/bin/poetry install --only main --no-root", ""},
	{"Pipfile.lock", []string{"Pipfile"},
		"python -m venv /opt/pipenv && /opt/pipenv/bin/pip install pipenv && /opt/pipenv/bin/pipenv requirements > /tmp/requirements.txt && pip install -r /tmp/requirements.txt", ""},
	{"requirements.txt", nil, "pip install -r requirements.txt", ""},
	{"pyproject.toml", nil, "", "pip install ."},
	{"setup.py", nil, "", "pip install ."},
}

// pythonEntries are the scripts that start a project whose file does not say how, the likeliest first.
var pythonEntries = []string{"main.py", "app.py", "bot.py", "server.py", "run.py"}

// python writes the image of a Python project: the dependencies in a virtual environment, made where there is a compiler
// and copied to an image that has none.
func (in presetInput) python(d *dockerfileWriter) error {
	b := in.Build
	start := b.Start
	if start == "" {
		i := slices.IndexFunc(pythonEntries, func(name string) bool { return in.Root[name] })
		if i < 0 {
			return archiveErr("the python preset does not know how to start this project: set `start`, such as `gunicorn app:app --bind 0.0.0.0:$PORT`, or add a main.py at the root of the build context (context: %q)", b.ContextDir())
		}
		start = "python " + pythonEntries[i]
	}

	d.line("FROM python:%s-slim AS build", b.PythonVersion())
	d.run("apt-get update && apt-get install -y --no-install-recommends build-essential git libpq-dev pkg-config")
	d.line("ENV VIRTUAL_ENV=/opt/venv PATH=/opt/venv/bin:$PATH PIP_NO_CACHE_DIR=1 PIP_DISABLE_PIP_VERSION_CHECK=1 PIP_ROOT_USER_ACTION=ignore")
	d.line("ENV UV_PROJECT_ENVIRONMENT=/opt/venv UV_PYTHON_DOWNLOADS=never UV_LINK_MODE=copy UV_NO_CACHE=1")
	d.run("python -m venv /opt/venv")
	d.line("WORKDIR /app")
	var how pythonInstall
	if i := slices.IndexFunc(pythonInstalls, func(p pythonInstall) bool { return in.Root[p.file] }); i >= 0 {
		how = pythonInstalls[i]
	}
	if b.Install != "" {
		how.install, how.project = b.Install, ""
	}
	if how.install != "" {
		in.copyPythonManifests(d, how)
		d.run(how.install)
	}
	in.copySource(d)
	if how.project != "" {
		d.run(how.project)
	}
	if b.BuildCommand != "" {
		d.run(b.BuildCommand)
	}

	d.line("FROM python:%s-slim", b.PythonVersion())
	d.run("apt-get update && apt-get install -y --no-install-recommends libpq5 tini && rm -rf /var/lib/apt/lists/* && useradd --uid 1000 --create-home app")
	// Modules are found at the root of the project and in src, the two usual places. The proxy is the only way in, whatever the
	// address it comes from: uvicorn and gunicorn may trust what it says of the visitor (https, its address).
	d.line("ENV VIRTUAL_ENV=/opt/venv PATH=/opt/venv/bin:$PATH PYTHONPATH=/app:/app/src PYTHONUNBUFFERED=1 FORWARDED_ALLOW_IPS=* PORT=%d", in.port())
	in.healthEnv(d)
	d.line("WORKDIR /app")
	d.run("chown app:app /app")
	d.line("COPY --from=build /opt/venv /opt/venv")
	d.line("COPY --from=build --chown=app:app /app /app")
	in.serverTail(d, "app", "/usr/bin/tini", start, pythonChecks)
	return nil
}

// copyPythonManifests copies what the installation reads. A requirements file may name others: all of them come, and the
// folder they are often in.
func (in presetInput) copyPythonManifests(d *dockerfileWriter, how pythonInstall) {
	var names []string
	for name := range in.Root {
		if name == how.file || slices.Contains(how.manifests, name) || strings.HasPrefix(name, "requirements") && strings.HasSuffix(name, ".txt") {
			names = append(names, name)
		}
	}
	if len(names) > 0 {
		slices.Sort(names)
		d.exec("COPY", append(names, "./")...)
	}
	if in.Root["requirements"] {
		d.line("COPY requirements ./requirements")
	}
}

// ---- Go -----------------------------------------------------------------------------------------------------------------

// goBuild builds the program of the module: the one at its root, or the only one there is.
const goBuild = `if [ "$(go list -f '{{.Name}}' . 2>/dev/null)" = main ]; then main=.; ` +
	`else main=$(go list -f '{{if eq .Name "main"}}{{.ImportPath}}{{end}}' ./...); fi; ` +
	`if [ "$(echo "$main" | grep -c .)" != 1 ]; then printf 'keelson: this module has not one program but these:\n%s\nset build_command: go build -o /out/app ./cmd/NAME\n' "$main" >&2; exit 1; fi; ` +
	`go build -trimpath -ldflags=-s -o /out/app "$main"`

// golang writes the image of a Go project. The two stages are the same system, so a program that uses cgo (SQLite) runs too.
// The source comes along: a program may read its templates or its migrations from the folder it starts in.
func (in presetInput) golang(d *dockerfileWriter) error {
	b := in.Build
	if !in.Root["go.mod"] {
		return archiveErr("the %s preset needs a go.mod at the root of the build context (context: %q)", b.Preset, b.ContextDir())
	}
	d.line("FROM golang:alpine AS build")
	d.run("apk add --no-cache build-base git")
	// A module that asks for a newer Go than the image's gets it.
	d.line("ENV GOTOOLCHAIN=auto GOFLAGS=-buildvcs=false")
	d.line("WORKDIR /app")
	if b.Install == "" && !in.Root["vendor"] {
		manifests := []string{"go.mod"}
		if in.Root["go.sum"] {
			manifests = append(manifests, "go.sum")
		}
		d.exec("COPY", append(manifests, "./")...)
		d.run("go mod download")
	}
	in.copySource(d)
	if b.Install != "" {
		d.run(b.Install)
	}
	build := b.BuildCommand
	if build == "" {
		build = goBuild
	}
	d.run(build)

	d.line("FROM alpine")
	d.run("apk add --no-cache ca-certificates tini tzdata && adduser -D -u 1000 app")
	d.line("ENV PORT=%d", in.port())
	in.healthEnv(d)
	d.line("WORKDIR /app")
	d.run("chown app:app /app")
	d.line("COPY --from=build --chown=app:app /app /app")
	d.line("COPY --from=build /out/ /usr/local/bin/")
	start := b.Start
	if start == "" {
		start = "app"
	}
	in.serverTail(d, "app", "/sbin/tini", start, busyboxChecks)
	return nil
}
