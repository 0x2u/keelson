package build

import (
	"bytes"
	"encoding/json"
	"fmt"
	"regexp"
	"slices"
	"strconv"
	"strings"

	"github.com/0x2u/keelson/agent/internal/model"
)

// contextFile is a file the agent adds to the build context.
type contextFile struct {
	Name string
	Data []byte
}

// presetInput is everything a preset's Dockerfile depends on.
type presetInput struct {
	// Build is the service's build block (defaults applied, so its preset options are valid).
	Build *model.Build
	// Port is the service's port; Health its probe, which the image's HEALTHCHECK follows.
	Port   int
	Health model.Probe
	// Args are the names of the build arguments: the generated Dockerfile declares them for the build stage.
	Args []string
	// Root holds the names at the top of the build context, files and directories alike.
	Root map[string]bool
}

// ignoreFile is the .dockerignore the agent adds when the repository has none.
const (
	ignoreName = ".dockerignore"
	ignoreBody = ".git\n.next\nnode_modules\n**/node_modules\n.venv\n**/__pycache__\n"
)

// packageManager is the Node.js package manager of a project, told by its lockfile.
type packageManager struct {
	name string
	// lockfile is the file that tells it ("" for none).
	lockfile string
	// install is the default install command.
	install string
	// run runs a package.json script; exec runs a binary of node_modules.
	run, exec string
	// corepack is true for one that comes through corepack.
	corepack bool
}

var (
	pnpm = packageManager{"pnpm", "pnpm-lock.yaml", "pnpm install --frozen-lockfile", "pnpm run ", "pnpm exec ", true}
	yarn = packageManager{"yarn", "yarn.lock", "yarn install --frozen-lockfile", "yarn run ", "yarn ", true}
	npm  = packageManager{"npm", "package-lock.json", "npm ci", "npm run ", "npm exec -- ", false}
	bun  = packageManager{"bun", "bun.lock", "bun install --frozen-lockfile", "bun run ", "bunx ", false}
	// bunBinary is Bun with the lockfile it wrote before 1.2.
	bunBinary = packageManager{"bun", "bun.lockb", "bun install --frozen-lockfile", "bun run ", "bunx ", false}
	// npmNoLock is npm for a project without a lockfile.
	npmNoLock = packageManager{"npm", "", "npm install", "npm run ", "npm exec -- ", false}
	// bunNoLock is Bun for a project without a lockfile, whose commands name it.
	bunNoLock = packageManager{"bun", "", "bun install", "bun run ", "bunx ", false}
)

func (in presetInput) packageManager() packageManager {
	for _, pm := range []packageManager{pnpm, yarn, npm, bun, bunBinary} {
		if in.Root[pm.lockfile] {
			return pm
		}
	}
	if in.namesBun() {
		return bunNoLock
	}
	return npmNoLock
}

var bunWord = regexp.MustCompile(`(^|[\s;&|(])bunx?(\s|$)`)

// namesBun says whether a command of the service calls Bun, which a project of another package manager may do too.
func (in presetInput) namesBun() bool {
	b := in.Build
	return slices.ContainsFunc([]string{b.Install, b.BuildCommand, b.Start}, bunWord.MatchString)
}

// bunImage is where the Bun of an image comes from: a single file, which runs beside the Node.js that a script may call.
const bunImage = "oven/bun:1-"

// addBun adds it where the project uses it. system is that of the image, "alpine" or "slim": each has its own Bun.
func (in presetInput) addBun(d *dockerfileWriter, pm packageManager, system string) {
	if pm.name == "bun" || in.namesBun() {
		d.line("COPY --from=%s%s /usr/local/bin/bun /usr/local/bin/bun", bunImage, system)
		d.run("ln -sf bun /usr/local/bin/bunx")
	}
}

// corepack is the packages managers pnpm and yarn come through: Node.js images ship it (not the newest ones, hence the
// fallback), and it picks the version package.json's packageManager field names.
const corepackSetup = "command -v corepack >/dev/null 2>&1 || npm install -g corepack; corepack enable"

// presetFiles returns the files to add to the build context for the service's preset: the Dockerfile, and a .dockerignore
// unless the repository has one.
func presetFiles(in presetInput) ([]contextFile, error) {
	dockerfile, err := in.dockerfile()
	if err != nil {
		return nil, err
	}
	files := []contextFile{{Name: model.PresetDockerfile, Data: []byte(dockerfile)}}
	if !in.Root[ignoreName] {
		files = append(files, contextFile{Name: ignoreName, Data: []byte(ignoreBody)})
	}
	return files, nil
}

func (in presetInput) port() int { return model.PresetPort(in.Build.Preset, in.Port) }

func (in presetInput) dockerfile() (string, error) {
	b := in.Build
	var d dockerfileWriter
	switch b.Preset {
	case model.PresetPython:
		err := in.python(&d)
		return d.String(), err
	case model.PresetGo:
		err := in.golang(&d)
		return d.String(), err
	case model.PresetPHP:
		err := in.php(&d)
		return d.String(), err
	}
	pm := in.packageManager()
	if b.Preset != model.PresetStatic && !in.Root["package.json"] {
		return "", archiveErr("the %s preset needs a package.json at the root of the build context (context: %q)", b.Preset, b.ContextDir())
	}
	if b.HasBuildStage() {
		in.buildStage(&d, pm)
	}
	switch b.Preset {
	case model.PresetNextJS:
		in.nextRunner(&d, pm)
	case model.PresetNode:
		in.nodeRunner(&d, pm)
	default:
		in.nginxRunner(&d)
	}
	return d.String(), nil
}

// buildStage installs the dependencies and builds the project. The manifests are copied first, so the install layer is
// reused while they do not change.
func (in presetInput) buildStage(d *dockerfileWriter, pm packageManager) {
	b := in.Build
	d.line("FROM node:%s-alpine AS build", b.NodeVersion())
	if b.Preset == model.PresetNextJS {
		d.line("ENV NEXT_TELEMETRY_DISABLED=1")
	}
	in.addBun(d, pm, "alpine")
	if pm.corepack {
		d.line("ENV COREPACK_HOME=%s COREPACK_ENABLE_DOWNLOAD_PROMPT=0", corepackHome)
		d.run(corepackSetup)
	}
	d.line("WORKDIR /app")
	if in.Root["package.json"] {
		manifests := []string{"package.json"}
		if pm.lockfile != "" {
			manifests = append(manifests, pm.lockfile)
		}
		for _, name := range []string{".npmrc", ".yarnrc", ".yarnrc.yml", "pnpm-workspace.yaml", "bunfig.toml"} {
			if in.Root[name] {
				manifests = append(manifests, name)
			}
		}
		d.exec("COPY", append(manifests, "./")...)
		install := b.Install
		if install == "" {
			install = pm.install
		}
		d.run(install)
	} else if b.Install != "" {
		d.run(b.Install)
	}
	in.copySource(d)
	switch {
	case b.BuildCommand != "":
		d.run(b.BuildCommand)
	case b.Preset == model.PresetNode:
		// A plain Node.js app often has nothing to build.
		d.run("if " + hasBuildScript + "; then " + pm.run + "build; fi")
	default:
		d.run(pm.run + "build")
	}
	if b.Preset == model.PresetNextJS && b.Standalone {
		d.run("mkdir -p public && test -f .next/standalone/server.js || { echo 'keelson: standalone is on, but the build wrote no .next/standalone/server.js: set output: \"standalone\" in next.config' >&2; exit 1; }")
	}
}

// hasBuildScript is the test of a package.json that has something to build.
const hasBuildScript = `node -e 'const s=require("./package.json").scripts||{};process.exit(s.build?0:1)'`

// copySource brings the whole context, and declares the build arguments after it: before the installation, changing one would
// install again.
func (in presetInput) copySource(d *dockerfileWriter) {
	d.line("COPY . .")
	for _, name := range in.Args {
		d.line("ARG %s", name)
	}
}

// corepackHome is where the package manager corepack fetched stays, so the runtime stage can use it offline.
const corepackHome = "/opt/corepack"

// nodeRuntime starts a runtime stage of a Node.js app: tini as init (a Node.js process alone as PID 1 ignores
// SIGTERM), the port and health path, and the files of the build owned by the non-root user.
func (in presetInput) nodeRuntime(d *dockerfileWriter, pm packageManager, withPM bool) {
	b := in.Build
	d.line("FROM node:%s-alpine", b.NodeVersion())
	d.run("apk add --no-cache tini")
	if withPM {
		in.addBun(d, pm, "alpine")
	}
	if withPM && pm.corepack {
		d.line("ENV COREPACK_HOME=%s COREPACK_ENABLE_DOWNLOAD_PROMPT=0", corepackHome)
		d.run(corepackSetup)
		d.line("COPY --from=build %s %s", corepackHome, corepackHome)
	}
	d.line("ENV NODE_ENV=production PORT=%d HOSTNAME=0.0.0.0", in.port())
	in.healthEnv(d)
	d.line("WORKDIR /app")
	d.run("chown node:node /app")
}

func (in presetInput) nodeTail(d *dockerfileWriter, start string) {
	in.serverTail(d, "node", "/sbin/tini", start, busyboxChecks)
}

// seedDir is where the image holds what the repository has of the kept files; keepScript copies it to the volume when it is
// not there, which is each time a path is added to `keep`, and then runs the program.
const (
	seedDir    = "/opt/kept"
	keepScript = "/usr/local/bin/keelson-keep"
)

// keep replaces the kept files of /app by links to the volume. The paths hold no character a shell reads (model.Build).
func (in presetInput) keep(d *dockerfileWriter, user string) {
	kept := in.Build.Keep
	if len(kept) == 0 {
		return
	}
	names := make([]string, len(kept))
	folders := []string{"mkdir -p", model.KeptDir, seedDir}
	for i, p := range kept {
		names[i] = strings.TrimSuffix(p, "/")
		if names[i] != p {
			folders = append(folders, names[i])
		}
	}
	list := strings.Join(names, " ")
	d.run(strings.Join(folders, " ") + "; for p in " + list + `; do up=$(dirname "$p"); mkdir -p "$up" "` + seedDir + `/$up"; if [ -e "$p" ]; then mv "$p" "` + seedDir + `/$p"; fi; ` +
		`ln -s "` + model.KeptDir + `/$p" "$p"; chown ` + user + ":" + user + ` "$up"; done; chown -R ` + user + ":" + user + " " + model.KeptDir + " " + seedDir)
	d.writeFile([]string{
		"#!/bin/sh",
		`lost() { echo "keelson: $(id -un) cannot write in ` + model.KeptDir + `, so $p cannot be kept: check who owns the files of the volume" >&2; exit 1; }`,
		"for p in " + list + "; do",
		`  mkdir -p "$(dirname "` + model.KeptDir + `/$p")" || lost`,
		`  if [ ! -e "` + model.KeptDir + `/$p" ] && [ -e "` + seedDir + `/$p" ]; then cp -a "` + seedDir + `/$p" "` + model.KeptDir + `/$p" || lost; fi`,
		"done",
		`exec "$@"`,
	}, keepScript, "chmod 755 "+keepScript)
}

// serverTail ends the image of a program that listens: the files it keeps, who runs it, its health check, and its command
// under tini.
func (in presetInput) serverTail(d *dockerfileWriter, user, tini, start string, checks healthChecks) {
	in.keep(d, user)
	d.line("USER %s", user)
	d.line("EXPOSE %d", in.port())
	in.healthcheck(d, "10s", checks)
	d.line("STOPSIGNAL SIGTERM")
	if len(in.Build.Keep) > 0 {
		d.line(`ENTRYPOINT [%q, "-g", "--", %q]`, tini, keepScript)
	} else {
		d.line(`ENTRYPOINT [%q, "-g", "--"]`, tini)
	}
	d.exec("CMD", "sh", "-c", start)
}

func (in presetInput) healthEnv(d *dockerfileWriter) {
	if in.Health.Path != "" {
		d.line("ENV HEALTH_PATH=%q", in.Health.Path)
	}
}

// healthChecks are the commands an image checks itself with, %s being the port: a page that has to answer, and a port
// that has to be open.
type healthChecks struct{ http, tcp string }

var (
	busyboxChecks = healthChecks{
		http: "wget -qO- http://127.0.0.1:%s${HEALTH_PATH:-/} >/dev/null || exit 1",
		tcp:  "nc -z 127.0.0.1 %s || exit 1",
	}
	// PHP's images have curl, and no nc.
	phpChecks = healthChecks{
		http: "curl -fsS -o /dev/null http://127.0.0.1:%s${HEALTH_PATH:-/} || exit 1",
		tcp:  `php -r "exit(@fsockopen('127.0.0.1', %s) ? 0 : 1);"`,
	}
	// Python's slim images have neither wget nor nc.
	pythonChecks = healthChecks{
		http: `python -c "import urllib.request as r; r.urlopen('http://127.0.0.1:%s${HEALTH_PATH:-/}', timeout=3)" || exit 1`,
		tcp:  `python -c "import socket; socket.create_connection(('127.0.0.1', %s), 3)" || exit 1`,
	}
)

// healthcheck writes a HEALTHCHECK that asks what the probe of the file asks. A service whose probe is a command of its
// own, or that has none (a bot, a worker), gets no HEALTHCHECK: one that asks for a page would call it unhealthy.
func (in presetInput) healthcheck(d *dockerfileWriter, startPeriod string, checks healthChecks) {
	h := in.Health
	check := checks.http
	switch {
	case h.Kind == model.ProbeNone || h.Kind == model.ProbeExec:
		return
	case h.Kind == model.ProbeTCP, h.Status != 0 && h.Status/100 != 2: // neither command can be told to expect an error
		check = checks.tcp
	}
	port := "$PORT"
	if h.Port != 0 && h.Port != in.port() {
		port = strconv.Itoa(h.Port)
	}
	d.line("HEALTHCHECK --interval=5s --timeout=3s --start-period=%s --retries=3 CMD %s", startPeriod, fmt.Sprintf(check, port))
}

func (in presetInput) nodeRunner(d *dockerfileWriter, pm packageManager) {
	in.nodeRuntime(d, pm, true)
	d.line("COPY --from=build --chown=node:node /app /app")
	start := in.Build.Start
	if start == "" {
		start = pm.name + " start"
	}
	in.nodeTail(d, start)
}

func (in presetInput) nextRunner(d *dockerfileWriter, pm packageManager) {
	b := in.Build
	in.nodeRuntime(d, pm, !b.Standalone)
	start := b.Start
	if b.Standalone {
		d.line("COPY --from=build --chown=node:node /app/.next/standalone /app")
		d.line("COPY --from=build --chown=node:node /app/.next/static /app/.next/static")
		d.line("COPY --from=build --chown=node:node /app/public /app/public")
		if start == "" {
			start = "node server.js"
		}
	} else {
		d.line("COPY --from=build --chown=node:node /app /app")
		if start == "" {
			start = pm.exec + `next start -p "$PORT"`
		}
	}
	in.nodeTail(d, start)
}

// nginxRunner serves the site with nginx, as the nginx user: its configuration is ours, with temporary files under
// /tmp and the port filled in when the container starts (PORT, as for the Node.js images).
func (in presetInput) nginxRunner(d *dockerfileWriter) {
	b := in.Build
	d.line("FROM nginx:alpine")
	d.writeFile(nginxConf(b.Preset == model.PresetVite, b.SPAEnabled()), "/etc/nginx/keelson.conf.tpl", "rm -rf /usr/share/nginx/html/*")
	d.line("ENV PORT=%d", in.port())
	in.healthEnv(d)
	if b.HasBuildStage() {
		d.exec("COPY --from=build --chown=nginx:nginx", "/app/"+b.OutputDirectory(), "/usr/share/nginx/html")
	} else {
		d.exec("COPY --chown=nginx:nginx", b.OutputDirectory(), "/usr/share/nginx/html")
	}
	d.line("USER nginx")
	d.line("EXPOSE %d", in.port())
	in.healthcheck(d, "5s", busyboxChecks)
	d.line("STOPSIGNAL SIGQUIT")
	d.exec("CMD", "sh", "-c", `case "$PORT" in ''|*[!0-9]*) echo "keelson: PORT must be a number" >&2; exit 1;; esac; `+
		`sed "s/__PORT__/$PORT/" /etc/nginx/keelson.conf.tpl > /tmp/nginx.conf && exec nginx -c /tmp/nginx.conf -g 'daemon off;'`)
}

// nginxConf is the whole nginx configuration of the static presets, one line per element. Dotfiles are never served
// (a static site rooted at the repository would otherwise offer .env and .git). With spa, an unknown path answers with
// /index.html so the client-side router can take over.
func nginxConf(vite, spa bool) []string {
	fallback := "try_files $uri $uri/ =404;"
	if spa {
		fallback = "try_files $uri $uri/index.html /index.html;"
	}
	conf := []string{
		"worker_processes auto;",
		"pid /tmp/nginx.pid;",
		"error_log /dev/stderr warn;",
		"events { worker_connections 1024; }",
		"http {",
		"  include /etc/nginx/mime.types;",
		"  default_type application/octet-stream;",
		"  access_log /dev/stdout;",
		"  client_body_temp_path /tmp/client_temp;",
		"  proxy_temp_path /tmp/proxy_temp;",
		"  fastcgi_temp_path /tmp/fastcgi_temp;",
		"  uwsgi_temp_path /tmp/uwsgi_temp;",
		"  scgi_temp_path /tmp/scgi_temp;",
		"  server_tokens off;",
		"  sendfile on;",
		"  gzip on;",
		"  gzip_vary on;",
		"  gzip_types text/plain text/css text/javascript application/javascript application/json image/svg+xml;",
		"  server {",
		"    listen __PORT__ default_server;",
		"    server_name _;",
		"    root /usr/share/nginx/html;",
		"    index index.html;",
		`    location ~ /\. { return 404; }`,
	}
	if vite {
		// Vite names its built assets after their content: they never change.
		conf = append(conf, `    location /assets/ { add_header Cache-Control "public, max-age=31536000, immutable"; try_files $uri =404; }`)
	}
	return append(conf, "    location / { "+fallback+" }", "  }", "}")
}

// ArgNames returns the names of the build arguments, sorted.
func argNames(args map[string]string) []string {
	names := make([]string, 0, len(args))
	for k := range args {
		names = append(names, k)
	}
	slices.Sort(names)
	return names
}

// dockerfileWriter writes Dockerfile text. Commands are never put in the text as they are: they go through JSON
// (exec form), so no character of an option can end an instruction or start another.
type dockerfileWriter struct{ bytes.Buffer }

func (d *dockerfileWriter) line(format string, args ...any) {
	fmt.Fprintf(d, format+"\n", args...)
}

// exec writes an instruction in exec form: INSTR ["a", "b"].
func (d *dockerfileWriter) exec(instr string, args ...string) {
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	_ = enc.Encode(args) // a slice of strings always encodes
	d.line("%s %s", instr, strings.TrimSuffix(buf.String(), "\n"))
}

// run writes RUN with a shell command, in exec form.
func (d *dockerfileWriter) run(cmd string) { d.exec("RUN", "sh", "-c", cmd) }

// writeFile writes RUN printf of lines into path (shell form, continued over lines, one quoted line each) and then runs
// after. The lines are ours, never an option's: they are quoted for sh all the same.
func (d *dockerfileWriter) writeFile(lines []string, path, after string) {
	d.line("RUN printf '%%s\\n' \\")
	for _, l := range lines {
		d.line("  '%s' \\", strings.ReplaceAll(l, "'", `'\''`))
	}
	d.line("  > %s && %s", path, after)
}
