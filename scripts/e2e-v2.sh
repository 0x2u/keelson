#!/usr/bin/env bash
# End-to-end check of the agent against a real Docker engine and a real Caddy, driven only through its HTTP API, signed the way
# the dashboard signs (dashboard/lib/sign.ts).
#
#   scripts/e2e-v2.sh                    # builds the agent, runs the scenarios, cleans up
#   KLS_E2E_AGENT=/path/to/keelson-agent scripts/e2e-v2.sh      # use this binary instead of building one
#   KLS_E2E_PORT_BASE=39000 scripts/e2e-v2.sh                   # other ports (the default base is 38000)
#   KLS_E2E_KEEP=1 scripts/e2e-v2.sh     # keep the working directory (logs, files) when it ends
#
# It is isolated from whatever else runs on the machine:
#   - every Docker resource it makes is named kls-e2e-*: containers, images, the registry and Caddy; nothing else is ever
#     stopped, removed or pruned, and the script removes what it made, by that prefix, when it ends (and leftovers of a run
#     that was killed, when it starts);
#   - it listens on 127.0.0.1 only, on ports from the base up (38000 + 19, 20, 70, 80, 171, 443, 500), and refuses to run when
#     one of them is taken. It never uses 80, 443 or Caddy's default admin port 2019;
#   - it never pulls an image: nginx:alpine, alpine:3, caddy:2 and registry:2 must be on the engine already.
#
# What it checks, in order: the container service (deploy, a second version, rollback, a version that fails its health
# check while the old one keeps serving, a secret and a connection that reach the container), a static service built from a
# directory and a files service publishing a versioned set (both served by Caddy), a pull request environment (created, then
# removed), an unmanaged container that is observed and adopted, and a restart of the agent that keeps serving.
#
# Caddy runs on the host network (the agent reaches the containers it starts on 127.0.0.1) and the agent configures it with a
# server listening on :443, which on a machine that already has a web server would collide with it. A small relay between the
# agent and Caddy's admin API moves that one server to the ports above; it changes nothing else of what the agent sends.
set -euo pipefail

root=$(cd "$(dirname "$0")/.." && pwd)
base=${KLS_E2E_PORT_BASE:-38000}
P_SHIM=$((base + 19)) P_ADMIN=$((base + 20)) P_API=$((base + 70)) P_HTTP=$((base + 80)) P_LEGACY=$((base + 171))
P_HTTPS=$((base + 443)) P_REG=$((base + 500)) P_TAKE_A=$((base + 301)) P_TAKE_B=$((base + 302))
PREFIX=kls-e2e-
PROJECT=${PREFIX}shop
REF_WEB="${PROJECT}%2Fweb"
REGISTRY=127.0.0.1:$P_REG
IMAGE=$REGISTRY/${PREFIX}web
LEGACY=${PREFIX}legacy
CADDY=${PREFIX}caddy
REGISTRY_NAME=${PREFIX}registry
TOKEN=kls-e2e-token-0123456789-0123456789-0123456789
SECRET=kls-e2e-deploy-secret-0123456789-0123456789
FAILURES=0

say() { printf '%s\n' "$*"; }
fail() { printf 'FAIL  %s\n' "$*" >&2; FAILURES=$((FAILURES + 1)); }
ok() { printf 'ok    %s\n' "$*"; }
die() { printf 'error: %s\n' "$*" >&2; exit 2; }

for tool in docker curl jq openssl python3 sha256sum; do
  command -v "$tool" >/dev/null || die "$tool is needed"
done

# ---- what this run owns ------------------------------------------------------------------------------------------------

# own_containers lists the containers whose name starts with the prefix (Docker's name filter matches anywhere in the name).
own_containers() { docker ps -a --format '{{.Names}}' | grep "^${PREFIX}" || true; }
own_images() { docker images --format '{{.Repository}}:{{.Tag}}' | grep -E "^(${REGISTRY//./\\.}/)?${PREFIX}" || true; }

remove_owned() {
  local names images
  names=$(own_containers)
  [ -z "$names" ] || printf '%s\n' "$names" | xargs docker rm -f -v >/dev/null 2>&1 || true
  images=$(own_images)
  [ -z "$images" ] || printf '%s\n' "$images" | xargs docker rmi -f >/dev/null 2>&1 || true
}

AGENT_PID='' SHIM_PID='' work=''
cleanup() {
  local code=$?
  set +e
  [ -z "$AGENT_PID" ] || { kill "$AGENT_PID" 2>/dev/null; wait "$AGENT_PID" 2>/dev/null; }
  [ -z "${PROBE_PID:-}" ] || { kill "$PROBE_PID" 2>/dev/null; wait "$PROBE_PID" 2>/dev/null; }
  [ -z "$SHIM_PID" ] || { kill "$SHIM_PID" 2>/dev/null; wait "$SHIM_PID" 2>/dev/null; }
  if [ "$code" -ne 0 ] && [ -n "$work" ] && [ -f "$work/agent.log" ]; then
    say "--- the agent's log (last lines) ---"; tail -n 25 "$work/agent.log" >&2
  fi
  remove_owned
  if [ -n "$work" ]; then
    if [ -n "${KLS_E2E_KEEP:-}" ]; then say "kept $work"; else rm -rf "$work"; fi
  fi
  exit "$code"
}
trap cleanup EXIT
trap 'exit 130' INT TERM

# ---- refuse to run on taken ports, without the images -----------------------------------------------------------------

taken() { (exec 3<>"/dev/tcp/127.0.0.1/$1") 2>/dev/null; }

remove_owned # what a run that was killed left behind
for port in $P_SHIM $P_ADMIN $P_API $P_HTTP $P_LEGACY $P_HTTPS $P_REG $P_TAKE_A $P_TAKE_B; do
  if taken "$port"; then die "port $port is taken: this script needs 127.0.0.1:$P_SHIM,$P_ADMIN,$P_API,$P_HTTP,$P_LEGACY,$P_HTTPS,$P_REG (KLS_E2E_PORT_BASE moves them)"; fi
done
for img in nginx:alpine alpine:3 caddy:2 registry:2; do
  docker image inspect "$img" >/dev/null 2>&1 || die "the image $img is not on this engine (the script never pulls)"
done

work=$(mktemp -d "${TMPDIR:-/tmp}/keelson-e2e.XXXXXX")
data=$work/data cfg=$work/config src=$work/src
mkdir -p "$data" "$cfg/projects.d" "$src/site"
printf %s "$TOKEN" >"$work/token"; chmod 600 "$work/token"
say "working in $work"

# ---- the agent --------------------------------------------------------------------------------------------------------

agent=${KLS_E2E_AGENT:-}
if [ -z "$agent" ]; then
  agent=$work/keelson-agent
  (cd "$root/agent" && go build -o "$agent" ./cmd/keelson-agent)
fi

# ---- signed requests --------------------------------------------------------------------------------------------------

BASE=http://127.0.0.1:$P_API
get() { curl -sS --max-time 20 -H "Authorization: Bearer $TOKEN" "$BASE$1"; }

# send METHOD PATH [BODY]: a write, signed over <timestamp>\n<nonce>\n<method>\n<path with query>\n<sha256 of the body>. The status
# is left in $STATUS and the answer in $OUT (not on stdout: a command substitution would lose $STATUS).
STATUS='' OUT=''
send() {
  local method=$1 path=$2 body=${3:-} ts nonce bodyhash sig raw
  ts=$(date +%s)
  nonce=$(openssl rand -hex 16)
  bodyhash=$(printf %s "$body" | sha256sum | cut -d' ' -f1)
  sig=$(printf '%s\n%s\n%s\n%s\n%s' "$ts" "$nonce" "$method" "$path" "$bodyhash" | openssl dgst -sha256 -hmac "$SECRET" -hex | sed 's/^.* //')
  raw=$(curl -sS --max-time 60 -w '\n%{http_code}' -X "$method" -H "Authorization: Bearer $TOKEN" \
    -H "X-Keelson-Timestamp: $ts" -H "X-Keelson-Nonce: $nonce" -H "X-Keelson-Signature: $sig" -H 'Content-Type: application/json' \
    ${body:+--data-binary "$body"} "$BASE$path")
  STATUS=${raw##*$'\n'}
  OUT=${raw%$'\n'*}
}

# ---- what Caddy answers ------------------------------------------------------------------------------------------------

# via HOST PATH: what Caddy answers for HOST, over its HTTPS port (its own CA: -k), "-" and nothing when it does not answer.
via() { curl -sk --max-time 5 --resolve "$1:$P_HTTPS:127.0.0.1" "https://$1:$P_HTTPS$2" 2>/dev/null || true; }

# expect_via DESCRIPTION HOST PATH WANT: retries for a while, the proxy follows a deployment within a moment.
expect_via() {
  local what=$1 host=$2 path=$3 want=$4 got=''
  for _ in $(seq 1 30); do
    got=$(via "$host" "$path")
    [ "$got" = "$want" ] && { ok "$what: $host$path answers \"$want\""; return 0; }
    sleep 1
  done
  fail "$what: $host$path answered \"$got\", wanted \"$want\""
  return 1
}

# ---- deployments ------------------------------------------------------------------------------------------------------

# wait_deployment ID: the final status, once the deployment is over.
wait_deployment() {
  local id=$1 status=''
  for _ in $(seq 1 120); do
    status=$(get "/v2/deployments/$id" | jq -r '.status // "?"')
    case $status in pending | running | '?') sleep 1 ;; *) printf %s "$status"; return 0 ;; esac
  done
  printf %s "$status"
}

# deploy SERVICE [BODY]: starts a deployment; its id is left in $DEPLOYED.
DEPLOYED=''
deploy() {
  send POST "/v2/services/${PROJECT}%2F$1/deployments" "${2:-{\}}"
  case $STATUS in 200 | 201 | 202) DEPLOYED=$(jq -r .id <<<"$OUT") ;; *) fail "deploy $1: HTTP $STATUS: $OUT"; return 1 ;; esac
}

# expect_deployment DESCRIPTION SERVICE BODY STATUS...: deploys, waits, and checks the final status is one of those.
LAST_ID=''
expect_deployment() {
  local what=$1 svc=$2 body=$3 id status want
  shift 3
  deploy "$svc" "$body" || return 1
  id=$DEPLOYED
  LAST_ID=$id
  status=$(wait_deployment "$id")
  for want in "$@"; do
    [ "$status" = "$want" ] && { ok "$what: deployment $id is $status"; return 0; }
  done
  fail "$what: deployment $id is $status, wanted $*: $(get "/v2/deployments/$id" | jq -r '.error // ""')"
  return 1
}

assert() { # assert DESCRIPTION COMMAND...
  local what=$1
  shift
  if "$@" >/dev/null 2>&1; then ok "$what"; else fail "$what"; fi
}

web_containers() { docker ps -a --format '{{.Names}}' | grep "^${PROJECT}-web-" || true; }
running_web() { docker ps --format '{{.Names}}' | grep -c "^${PROJECT}-web-[0-9a-f]*$" || true; }

# ---- the images -------------------------------------------------------------------------------------------------------

mkdir -p "$work/img-good" "$work/img-bad"
cat >"$work/img-good/Dockerfile" <<'EOF'
FROM nginx:alpine
ARG V=1
RUN echo "web v$V" > /usr/share/nginx/html/index.html && echo ok > /usr/share/nginx/html/health
EOF
# A version that never answers its health check: it runs and listens to nothing.
cat >"$work/img-bad/Dockerfile" <<'EOF'
FROM alpine:3
CMD ["sleep", "600"]
EOF
docker run -d --name "$REGISTRY_NAME" -p "127.0.0.1:$P_REG:5000" registry:2 >/dev/null
for _ in $(seq 1 30); do curl -s "http://$REGISTRY/v2/" >/dev/null && break; sleep 0.5; done
docker build -q --pull=false -t "$IMAGE:1" --build-arg V=1 "$work/img-good" >/dev/null
docker build -q --pull=false -t "$IMAGE:2" --build-arg V=2 "$work/img-good" >/dev/null
docker build -q --pull=false -t "$IMAGE:bad" "$work/img-bad" >/dev/null
for tag in 1 2 bad; do docker push -q "$IMAGE:$tag" >/dev/null; done
# What the agent pulls must come from the registry: the local copies go.
docker rmi "$IMAGE:1" "$IMAGE:2" "$IMAGE:bad" >/dev/null

# ---- Caddy, and the relay in front of its admin API ------------------------------------------------------------------

cat >"$work/relay.py" <<'EOF'
import http.server, json, sys, urllib.error, urllib.request

admin, listen, http_port, https_port = sys.argv[1], int(sys.argv[2]), int(sys.argv[3]), int(sys.argv[4])


class Handler(http.server.BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def relay(self):
        length = int(self.headers.get("Content-Length") or 0)
        body = self.rfile.read(length) if length else None
        if self.command == "POST" and self.path == "/load" and body:
            # The one change: where the server the agent describes listens.
            cfg = json.loads(body)
            app = cfg["apps"]["http"]
            app["http_port"], app["https_port"] = http_port, https_port
            for server in app["servers"].values():
                server["listen"] = ["127.0.0.1:%d" % https_port]
            body = json.dumps(cfg).encode()
        req = urllib.request.Request(admin + self.path, data=body, method=self.command)
        for key, value in self.headers.items():
            if key.lower() not in ("host", "content-length"):
                req.add_header(key, value)
        try:
            resp = urllib.request.urlopen(req, timeout=30)
            code, data, headers = resp.status, resp.read(), resp.headers
        except urllib.error.HTTPError as err:
            code, data, headers = err.code, err.read(), err.headers
        self.send_response(code)
        self.send_header("Content-Type", headers.get("Content-Type", "application/json"))
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    do_GET = do_POST = do_PUT = do_DELETE = do_PATCH = relay


http.server.ThreadingHTTPServer(("127.0.0.1", listen), Handler).serve_forever()
EOF

# The image starts with a Caddyfile that listens on :80: it is replaced by an empty configuration with its admin API on our
# port (CADDY_ADMIN keeps it there after the agent loads a configuration that names none). The sites the agent publishes are
# mounted read-only where the agent writes them.
docker run -d --name "$CADDY" --network host -e "CADDY_ADMIN=127.0.0.1:$P_ADMIN" -v "$data:$data:ro" caddy:2 \
  sh -c "echo '{\"admin\":{\"listen\":\"127.0.0.1:$P_ADMIN\"}}' >/tmp/boot.json && exec caddy run --config /tmp/boot.json" >/dev/null
for _ in $(seq 1 60); do taken "$P_ADMIN" && break; sleep 0.5; done
taken "$P_ADMIN" || { docker logs "$CADDY" 2>&1 | tail -5 >&2; die "Caddy's admin API does not answer on $P_ADMIN"; }
python3 "$work/relay.py" "http://127.0.0.1:$P_ADMIN" "$P_SHIM" "$P_HTTP" "$P_HTTPS" >"$work/relay.log" 2>&1 &
SHIM_PID=$!
for _ in $(seq 1 30); do taken "$P_SHIM" && break; sleep 0.2; done

# ---- the configuration ------------------------------------------------------------------------------------------------

# An unmanaged container, there before the agent: it is observed, then adopted.
docker run -d --name "$LEGACY" -p "127.0.0.1:$P_LEGACY:80" --restart unless-stopped nginx:alpine >/dev/null
LEGACY_ID=$(docker inspect --format '{{.Id}}' "$LEGACY")

cat >"$cfg/server.yaml" <<EOF
schema: 2
kind: server
server: e2e
platform:
  proxy: {type: caddy, admin: "http://127.0.0.1:$P_SHIM", tls: internal}
connections:
  variables/queue: {type: variables, keys: [QUEUE_URL]}
observed:
  - {container: $LEGACY}
EOF

# project_file [WITH_USES]: the project. With uses, the web service reads a secret and a connection.
project_file() {
  cat <<EOF
schema: 2
kind: project
project: $PROJECT
source: {dir: $src}
environments:
  production: {server: e2e}
  previews:
    from: production
    per: pull_request
    ttl: 1h
    max: 3
    routes: [{host: "pr-{pr}.kls-e2e.test", to: web}]
    services:                       # a preview is the web service only; a generated environment does not inherit publish
      site: {enabled: false}
      dist: {enabled: false, publish: [{target: local, from: ["out/*"]}]}
services:
  web:
    kind: container
    image: $IMAGE
    run:
      port: 80
      health: {path: /health, timeout: 15s}
      soak: 3s
EOF
  if [ "${1:-}" = uses ]; then
    cat <<EOF
    secrets: [SESSION_SECRET]
    uses:
      - {connection: variables/queue, env: {QUEUE_URL: QUEUE_URL}}
EOF
  fi
  cat <<EOF
  site:
    kind: static
    from: ["site/**"]
  dist:
    kind: files
    steps:
      - name: make
        run: {image: "alpine:3", command: [sh, -c, "mkdir -p out && cp VERSION out/version.txt"]}
    publish:
      - {target: local, from: ["out/*"]}
routes:
  - {host: web.kls-e2e.test, to: web}
  - {host: site.kls-e2e.test, to: [site, dist]}
EOF
  # A service can only use a secret the project declares.
  if [ "${1:-}" = uses ]; then echo 'secrets: [SESSION_SECRET]'; fi
}
project_file >"$cfg/projects.d/$PROJECT.yaml"
echo "site v1" >"$src/site/index.html"
echo 1 >"$src/VERSION"

"$agent" config validate --config-dir "$cfg" >"$work/validate.log" 2>&1 || { cat "$work/validate.log" >&2; die "the configuration of the script is invalid"; }

start_agent() {
  KEELSON_DEPLOY_SECRET=$SECRET "$agent" run --listen "127.0.0.1:$P_API" --token-file "$work/token" \
    --config-dir "$cfg" --data-dir "$data" --enroll-dir "" >>"$work/agent.log" 2>&1 &
  AGENT_PID=$!
  for _ in $(seq 1 60); do
    curl -sf "$BASE/v2/health" >/dev/null 2>&1 && return 0
    kill -0 "$AGENT_PID" 2>/dev/null || { tail -n 10 "$work/agent.log" >&2; die "the agent stopped"; }
    sleep 0.5
  done
  die "the agent does not answer on $BASE"
}
stop_agent() {
  kill "$AGENT_PID"
  wait "$AGENT_PID" 2>/dev/null || true
  AGENT_PID=''
}
start_agent

# ---- scenarios --------------------------------------------------------------------------------------------------------

say "--- the API"
assert "the server is named by its file" test "$(get /v2/info | jq -r .name)" = e2e
out=$(curl -s -o /dev/null -w '%{http_code}' -X POST "$BASE/v2/services/$REF_WEB/deployments" -d '{}' -H 'Content-Type: application/json' -H "Authorization: Bearer $TOKEN")
assert "a write without a signature is refused (HTTP $out)" test "$out" = 401
out=$(curl -s -o /dev/null -w '%{http_code}' "$BASE/v2/projects")
assert "a read without the token is refused (HTTP $out)" test "$out" = 401

say "--- a container service"
expect_deployment "deploy web:1" web '{"tag":"1"}' succeeded && expect_via "web v1" web.kls-e2e.test / "web v1"
expect_deployment "deploy web:2" web '{"tag":"2"}' succeeded && expect_via "web v2" web.kls-e2e.test / "web v2"
assert "the first version's container is gone once the second serves" test "$(running_web)" = 1
send POST "/v2/services/$REF_WEB/rollback"
assert "rollback is accepted (HTTP $STATUS)" test "$STATUS" -lt 300
if [ "$STATUS" -lt 300 ]; then
  id=$(jq -r .id <<<"$OUT")
  assert "rollback deployment ends succeeded" test "$(wait_deployment "$id")" = succeeded
  assert "rollback says so" test "$(get "/v2/deployments/$id" | jq -r .trigger)" = rollback
  expect_via "rolled back to v1" web.kls-e2e.test / "web v1"
fi
before=$(get "/v2/services/$REF_WEB" | jq -r '.version // empty')
expect_deployment "a version that fails its health check" web '{"tag":"bad"}' failed rolled_back
assert "the failed deployment says why" test -n "$(get "/v2/deployments/$LAST_ID" | jq -r '.error // empty')"
expect_via "the old version still serves" web.kls-e2e.test / "web v1"
assert "one container of the service runs, the broken one is gone" test "$(running_web)" = 1
after=$(get "/v2/services/$REF_WEB" | jq -r '.version // empty')
assert "what serves did not change (\"$before\")" test "$before" = "$after"

say "--- a secret and a connection"
send PUT "/v2/projects/$PROJECT/config" "$(jq -n --arg c "$(project_file uses)" --arg h "$(get "/v2/projects/$PROJECT/config" | jq -r .hash)" '{content:$c, base_hash:$h, comment:"web uses a secret and a connection"}')"
assert "the project file is replaced through the API (HTTP $STATUS)" test "$STATUS" = 200
[ "$STATUS" = 200 ] || printf '%s\n' "$OUT" >&2
expect_deployment "deploy without the connection's secret" web '{"tag":"2"}' blocked failed
send PUT /v2/connections/variables/queue '{"secrets":{"QUEUE_URL":"amqp://e2e-queue-secret"}}'
assert "the connection's secret is written (HTTP $STATUS)" test "$STATUS" = 200
assert "the connection says which secrets are set, never their value" test "$(printf %s "$OUT" | jq -r '.secrets_set | join(",")')" = QUEUE_URL
send PUT /v2/secrets "$(jq -n --arg s "project:$PROJECT" '{scope:$s, set:{SESSION_SECRET:"e2e-session-secret"}}')"
assert "the secret is written (HTTP $STATUS)" test "$STATUS" = 200
assert "no listing shows a value" test "$(get "/v2/secrets?scope=project:$PROJECT" | grep -c 'e2e-session-secret')" = 0
expect_deployment "deploy with the secret and the connection" web '{"tag":"2"}' succeeded
cname=$(docker ps --format '{{.Names}}' | grep "^${PROJECT}-web-[0-9a-f]*$" | head -n 1)
env_of_web=$(docker inspect --format '{{range .Config.Env}}{{println .}}{{end}}' "$cname")
assert "the container receives the secret" grep -qx 'SESSION_SECRET=e2e-session-secret' <<<"$env_of_web"
assert "the container receives the connection's variable" grep -qx 'QUEUE_URL=amqp://e2e-queue-secret' <<<"$env_of_web"
send PUT /v2/secrets "$(jq -n --arg s "project:$PROJECT" '{scope:$s, set:{SESSION_SECRET:"e2e-session-rotated"}}')"
assert "a changed secret makes the service stale" test "$(printf %s "$OUT" | jq -r '[.stale[].service] | index("web") != null')" = true
send DELETE "/v2/connections/variables/queue"
assert "a connection a service uses is not deleted (HTTP $STATUS)" test "$STATUS" = 409 -o "$STATUS" = 400 -o "$STATUS" = 422
expect_deployment "deploy after the rotation" web '{"tag":"2"}' succeeded

say "--- a static service and a files service"
expect_deployment "deploy site" site '' succeeded && expect_via "site v1" site.kls-e2e.test / "site v1"
v_site1=$(get "/v2/deployments/$LAST_ID" | jq -r .version)
expect_deployment "deploy dist" dist '' succeeded && expect_via "dist v1" site.kls-e2e.test /version.txt 1
v_dist1=$(get "/v2/deployments/$LAST_ID" | jq -r .version)
echo "site v2" >"$src/site/index.html"
echo 2 >"$src/VERSION"
expect_deployment "deploy site again" site '' succeeded && expect_via "site v2" site.kls-e2e.test / "site v2"
expect_deployment "deploy dist again" dist '' succeeded && expect_via "dist v2" site.kls-e2e.test /version.txt 2
expect_deployment "site goes back to the first version" site "{\"version\":\"$v_site1\"}" succeeded && expect_via "site v1 again" site.kls-e2e.test / "site v1"
expect_deployment "dist goes back to the first version" dist "{\"version\":\"$v_dist1\"}" succeeded && expect_via "dist v1 again" site.kls-e2e.test /version.txt 1
send POST "/v2/services/${PROJECT}%2Fsite/deployments" '{"version":"20000101T000000Z-nothere"}'
assert "a version that does not exist is refused (HTTP $STATUS)" test "$STATUS" -ge 400

say "--- a pull request environment"
send PUT "/v2/projects/$PROJECT/environments/7" '{"services":{"web":{"tag":"2"}}}'
assert "the environment is created (HTTP $STATUS)" test "$STATUS" = 200 -o "$STATUS" = 201
[ "$STATUS" -lt 300 ] || printf '%s\n' "$OUT" >&2
if [ "$STATUS" -lt 300 ]; then
  assert "it is new" test "$(printf %s "$OUT" | jq -r .created)" = true
  for id in $(printf %s "$OUT" | jq -r '.deployments[].id'); do
    assert "its deployment ends succeeded" test "$(wait_deployment "$id")" = succeeded
  done
  expect_via "the preview serves" pr-7.kls-e2e.test / "web v2"
  assert "the preview has a container of its own" test -n "$(docker ps --format '{{.Names}}' | grep "^${PROJECT}-web-pr-7-" || true)"
  assert "the production one keeps serving" test "$(via web.kls-e2e.test /)" = "web v2"
fi
send DELETE "/v2/projects/$PROJECT/environments/7"
assert "the environment is removed (HTTP $STATUS)" test "$STATUS" -lt 300
for _ in $(seq 1 30); do [ -z "$(docker ps -a --format '{{.Names}}' | grep "^${PROJECT}-web-pr-7-" || true)" ] && break; sleep 1; done
assert "its container is gone" test -z "$(docker ps -a --format '{{.Names}}' | grep "^${PROJECT}-web-pr-7-" || true)"
for _ in $(seq 1 30); do [ "$(via pr-7.kls-e2e.test /)" != "web v2" ] && break; sleep 1; done
assert "its route is gone" test "$(via pr-7.kls-e2e.test /)" != "web v2"
assert "the production one still serves" test "$(via web.kls-e2e.test /)" = "web v2"

say "--- an unmanaged container"
obs=$(get /v2/server/observed | jq -c ".items[] | select(.container==\"$LEGACY\")")
assert "the unmanaged container is observed" test -n "$obs"
assert "and can be adopted" test "$(printf %s "$obs" | jq -r .adoptable)" = true
send POST "/v2/server/observed/$LEGACY/adopt" "$(jq -n --arg p "$PROJECT" --arg h "$(get "/v2/projects/$PROJECT/config" | jq -r .hash)" '{ref:{project:$p, service:"legacy", env:"production"}, base_hash:$h, comment:"adopt the legacy container"}')"
assert "adoption is accepted (HTTP $STATUS)" test "$STATUS" = 200
[ "$STATUS" = 200 ] || printf '%s\n' "$OUT" >&2
for _ in $(seq 1 20); do [ -z "$(get /v2/server/observed | jq -r ".items[] | select(.container==\"$LEGACY\") | .container")" ] && break; sleep 1; done
assert "it is no longer observed" test -z "$(get /v2/server/observed | jq -r ".items[] | select(.container==\"$LEGACY\") | .container")"
assert "the project file has the service" grep -q '^  legacy:' "$cfg/projects.d/$PROJECT.yaml"
assert "the service is listed" test "$(get "/v2/projects/$PROJECT/services" | jq -r '[.items[].service] | index("legacy") != null')" = true
assert "the container itself was not touched" test "$(docker inspect --format '{{.Id}}' "$LEGACY")" = "$LEGACY_ID"
assert "and still answers" test "$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:$P_LEGACY/")" = 200

say "--- a new project"
FRESH=${PREFIX}fresh
send PUT "/v2/projects/$FRESH/config" "$(jq -n --arg c "schema: 2
project: $FRESH
services:
  api:
    kind: container
    image: nginx:alpine
    run: {port: 80}
" '{content:$c, comment:"a project created through the API"}')"
assert "the file is accepted (HTTP $STATUS)" test "$STATUS" = 200 -o "$STATUS" = 201
[ "$STATUS" -lt 300 ] || printf '%s\n' "$OUT" >&2
assert "the project is there at once" test "$(curl -s -o /dev/null -w '%{http_code}' -H "Authorization: Bearer $TOKEN" "$BASE/v2/projects/$FRESH")" = 200
assert "it lists its service" test "$(get "/v2/projects/$FRESH" | jq -r '[.services[].service] | index("api") != null')" = true
rm -f "$cfg/projects.d/$FRESH.yaml"

say "--- taking over a service that another agent runs"
# What a server managed by an older agent looks like: a container the new agent has never heard of (another name, no labels it
# knows), on the host network, on one of the two ports of the pair, already serving through the proxy. The new agent must take
# the route over and move the service onto its own containers without a single request failing, and without touching that
# container until the operator removes it. (A local-only image: nothing is pulled.)
TAKE=${PREFIX}take
OLD=${PREFIX}take-old
mkdir -p "$work/img-port"
cat >"$work/img-port/Dockerfile" <<'EOF'
FROM nginx:alpine
ARG MSG=new
ENV MSG=$MSG
COPY default.conf.template /etc/nginx/templates/default.conf.template
EOF
cat >"$work/img-port/default.conf.template" <<'EOF'
server {
  listen 127.0.0.1:${PORT};
  location /health { return 200 "ok"; }
  location / { return 200 "take ${MSG}"; }
}
EOF
docker build -q --pull=false -t "${PREFIX}port:old" --build-arg MSG=old "$work/img-port" >/dev/null
docker build -q --pull=false -t "${PREFIX}port:1" --build-arg MSG=new "$work/img-port" >/dev/null
docker run -d --name "$OLD" --network host -e "PORT=$P_TAKE_B" --restart unless-stopped "${PREFIX}port:old" >/dev/null
OLD_ID=$(docker inspect --format '{{.Id}}' "$OLD")
for _ in $(seq 1 30); do taken "$P_TAKE_B" && break; sleep 0.3; done
take_file() { # take_file ROUTE: the project, with the given route
  cat <<EOF
schema: 2
kind: project
project: $TAKE
services:
  web:
    kind: container
    image: ${PREFIX}port
    build: {dockerfile: Dockerfile}
    run:
      network: host
      strategy: switch
      port: {host: [$P_TAKE_A, $P_TAKE_B], env: PORT}
      health: {path: /health, timeout: 15s}
      soak: 3s
      drain: 2s
routes:
  - $1
EOF
}
TAKE_HOST=take.kls-e2e.test
send PUT "/v2/projects/$TAKE/config" "$(jq -n --arg c "$(take_file "{host: $TAKE_HOST, upstream: \"http://127.0.0.1:$P_TAKE_B\"}")" '{content:$c, comment:"the route points at what runs today"}')"
assert "the project is accepted with the route on what runs today (HTTP $STATUS)" test "$STATUS" -lt 300
[ "$STATUS" -lt 300 ] || printf '%s\n' "$OUT" >&2
expect_via "the old container serves through the new agent's proxy" "$TAKE_HOST" / "take old"
: >"$work/probe.log"
( while :; do
    got=$(curl -sk --max-time 2 --resolve "$TAKE_HOST:$P_HTTPS:127.0.0.1" "https://$TAKE_HOST:$P_HTTPS/" 2>/dev/null || true)
    printf '%s\n' "${got:-FAIL}" >>"$work/probe.log"
    sleep 0.1
  done ) &
PROBE_PID=$!
sleep 1
send POST "/v2/services/${TAKE}%2Fweb/deployments" '{"tag":"1"}'
assert "the first deployment is accepted (HTTP $STATUS)" test "$STATUS" -lt 300
[ "$STATUS" -lt 300 ] || printf '%s\n' "$OUT" >&2
TAKE_DEP=$(jq -r .id <<<"$OUT")
assert "the first deployment ends succeeded" test "$(wait_deployment "$TAKE_DEP")" = succeeded
[ "$(get "/v2/deployments/$TAKE_DEP" | jq -r .status)" = succeeded ] || get "/v2/deployments/$TAKE_DEP" | jq -r '.error // "", (.steps[]? | "\(.name) \(.status) \(.error // "")")' >&2
assert "the new agent runs its own container" test "$(docker ps --format '{{.Names}}' | grep -c "^${TAKE}-web-")" = 1
assert "the old container was not touched" test "$(docker inspect --format '{{.Id}} {{.State.Running}}' "$OLD")" = "$OLD_ID true"
assert "the route still goes to the old container until it is changed" test "$(via "$TAKE_HOST" /)" = "take old"
send PUT "/v2/projects/$TAKE/config" "$(jq -n --arg c "$(take_file "{host: $TAKE_HOST, to: web}")" --arg h "$(get "/v2/projects/$TAKE/config" | jq -r .hash)" '{content:$c, base_hash:$h, comment:"the route goes to the service"}')"
assert "the route is moved to the service (HTTP $STATUS)" test "$STATUS" -lt 300
expect_via "the new agent's container serves" "$TAKE_HOST" / "take new"
docker stop -t 2 "$OLD" >/dev/null
docker rm "$OLD" >/dev/null
send POST "/v2/services/${TAKE}%2Fweb/deployments" '{"tag":"1"}'
assert "the next deployment, onto the port the old one held (HTTP $STATUS)" test "$STATUS" -lt 300
assert "it ends succeeded" test "$(wait_deployment "$(jq -r .id <<<"$OUT")")" = succeeded
expect_via "still served" "$TAKE_HOST" / "take new"
sleep 1
kill "$PROBE_PID" 2>/dev/null; wait "$PROBE_PID" 2>/dev/null || true
PROBE_PID=''
probes=$(wc -l <"$work/probe.log"); failed=$(grep -vcE '^take (old|new)$' "$work/probe.log" || true)
assert "not one request was lost across the takeover ($probes probes, $failed failed)" test "$failed" = 0 -a "$probes" -gt 50
assert "both versions were seen, in that order" test "$(grep -n 'take new' "$work/probe.log" | head -1 | cut -d: -f1)" -gt "$(grep -n 'take old' "$work/probe.log" | tail -1 | cut -d: -f1)"
rm -f "$cfg/projects.d/$TAKE.yaml"

say "--- the agent restarts"
stop_agent
assert "the sites keep serving while the agent is down" test "$(via site.kls-e2e.test /)" = "site v1"
start_agent
expect_via "web after the restart" web.kls-e2e.test / "web v2"
assert "the proxy is in step" test "$(get /v2/server/proxy | jq -r .in_sync)" = true
assert "the history is kept" test "$(get '/v2/deployments?limit=100' | jq -r '.items | length')" -gt 10

say
if [ "$FAILURES" -ne 0 ]; then
  say "$FAILURES check(s) failed"
  exit 1
fi
say "all checks passed"
