#!/usr/bin/env bash
# End-to-end check of `build.on` against a real Docker engine: two agents, one that BUILDS a service and one that RUNS it, the
# way the dashboard drives them (signed requests), and the image moving between them as an archive.
#
#   scripts/e2e-build-on.sh                                      # builds the agent, runs the scenario, cleans up
#   KLS_E2E_AGENT=/path/to/keelson-agent scripts/e2e-build-on.sh # use this binary instead of building one
#   KLS_E2E_PORT_BASE=39100 scripts/e2e-build-on.sh              # other ports (the default base is 38700)
#   KLS_E2E_KEEP=1 scripts/e2e-build-on.sh                       # keep the working directory when it ends
#
# Isolation, as in e2e-v2.sh: everything it makes on Docker is named kls-e2e-bo*, it listens on 127.0.0.1 only (base+1 and
# base+2), it never pulls (nginx:alpine must be on the engine) and it removes what it made, by that prefix, when it ends.
#
# The two agents share one engine, so the script removes the image after the builder made it: what the serving agent then
# deploys can only have come out of the archive.
#
# What it checks: the server that runs the service refuses to build a commit of it; the builder builds it without starting
# anything, needing none of the service's runtime inputs (an environment file that exists nowhere here); the image leaves as an
# archive whose SHA-256 travels with it; the serving agent imports it, twice (the second time nothing is written), deploys it
# as a version already on its engine, and the container answers with what the builder built.
set -euo pipefail

root=$(cd "$(dirname "$0")/.." && pwd)
base=${KLS_E2E_PORT_BASE:-38700}
P_BUILD=$((base + 1)) P_SERVE=$((base + 2))
PREFIX=kls-e2e-bo
PROJECT=$PREFIX
IMAGE=$PREFIX/web
REF="${PROJECT}%2Fweb"
TOKEN=kls-e2e-token-0123456789-0123456789-0123456789
SECRET=kls-e2e-deploy-secret-0123456789-0123456789
SHA=$(printf 'ab%.0s' $(seq 1 20))
FAILURES=0

say() { printf '%s\n' "$*"; }
fail() { printf 'FAIL  %s\n' "$*" >&2; FAILURES=$((FAILURES + 1)); }
ok() { printf 'ok    %s\n' "$*"; }
die() { printf 'error: %s\n' "$*" >&2; exit 2; }
assert() { local what=$1; shift; if "$@" >/dev/null 2>&1; then ok "$what"; else fail "$what"; fi; }

for tool in docker curl jq openssl sha256sum; do command -v "$tool" >/dev/null || die "$tool is needed"; done
docker image inspect nginx:alpine >/dev/null 2>&1 || die "the image nginx:alpine is not on this engine (the script never pulls)"

own_containers() { docker ps -a --format '{{.Names}}' | grep "^${PREFIX}" || true; }
own_images() { docker images --format '{{.Repository}}:{{.Tag}}' | grep "^${PREFIX}" || true; }
remove_owned() {
  local names images
  names=$(own_containers); [ -z "$names" ] || printf '%s\n' "$names" | xargs docker rm -f -v >/dev/null 2>&1 || true
  images=$(own_images); [ -z "$images" ] || printf '%s\n' "$images" | xargs docker rmi -f >/dev/null 2>&1 || true
}

PID_B='' PID_S='' work=''
cleanup() {
  local code=$?
  set +e
  for p in "$PID_B" "$PID_S"; do [ -z "$p" ] || { kill "$p" 2>/dev/null; wait "$p" 2>/dev/null; }; done
  if [ "$code" -ne 0 ] && [ -n "$work" ]; then
    for f in builder serving; do [ -f "$work/$f.log" ] && { say "--- the $f agent's log (last lines) ---"; tail -n 15 "$work/$f.log" >&2; }; done
  fi
  remove_owned
  if [ -n "$work" ]; then if [ -n "${KLS_E2E_KEEP:-}" ]; then say "kept $work"; else rm -rf "$work"; fi; fi
  exit "$code"
}
trap cleanup EXIT
trap 'exit 130' INT TERM

taken() { (exec 3<>"/dev/tcp/127.0.0.1/$1") 2>/dev/null; }
remove_owned
for port in $P_BUILD $P_SERVE; do taken "$port" && die "port $port is taken (KLS_E2E_PORT_BASE moves them)"; done

work=$(mktemp -d "${TMPDIR:-/tmp}/keelson-e2e-bo.XXXXXX")
mkdir -p "$work/src" "$work/b/config/projects.d" "$work/b/data" "$work/s/config/projects.d" "$work/s/data"
printf %s "$TOKEN" >"$work/token"; chmod 600 "$work/token"
say "working in $work"

agent=${KLS_E2E_AGENT:-}
if [ -z "$agent" ]; then agent=$work/keelson-agent; (cd "$root/agent" && go build -o "$agent" ./cmd/keelson-agent); fi

# The code of the service: a page that says it was built by the builder, and a health path.
cat >"$work/src/Dockerfile" <<'EOF'
FROM nginx:alpine
RUN echo "built on the builder" > /usr/share/nginx/html/index.html && echo ok > /usr/share/nginx/html/health
EOF

# The SAME project file on both servers. The environment file does not exist on this machine: the builder must not need it.
cat >"$work/project.yaml" <<EOF
schema: 2
project: $PROJECT
source: {dir: $work/src}
environments:
  production: {server: serving}
services:
  web:
    kind: container
    image: $IMAGE
    env_file: $work/runtime-only.env
    build: {dockerfile: Dockerfile, on: builder, memory: 1g, cpus: 2, timeout: 5m}
    run:
      port: 80
      strategy: switch
      health: {path: /health, interval: 1s, timeout: 10s}
      soak: 1s
      drain: 0s
EOF
printf 'schema: 2\nkind: server\nserver: builder\nplatform: {build_limits: {memory: 2g, cpus: 4, timeout: 10m, keep_images: 2}}\n' >"$work/b/config/server.yaml"
printf 'schema: 2\nkind: server\nserver: serving\n' >"$work/s/config/server.yaml"
cp "$work/project.yaml" "$work/b/config/projects.d/$PROJECT.yaml"
cp "$work/project.yaml" "$work/s/config/projects.d/$PROJECT.yaml"
printf 'FROM_THE_RUNTIME=1\n' >"$work/runtime-only.env"   # only the serving side reads it; removed below for the builder's check

start_agent() { # NAME PORT -> sets PID
  KEELSON_DEPLOY_SECRET=$SECRET "$agent" run --listen "127.0.0.1:$2" --token-file "$work/token" \
    --config-dir "$work/$1/config" --data-dir "$work/$1/data" --enroll-dir "" >>"$work/$3.log" 2>&1 &
  local pid=$!
  for _ in $(seq 1 60); do
    curl -sf "http://127.0.0.1:$2/v2/health" >/dev/null 2>&1 && { echo "$pid"; return 0; }
    kill -0 "$pid" 2>/dev/null || { tail -n 10 "$work/$3.log" >&2; die "the $3 agent stopped"; }
    sleep 0.5
  done
  die "the $3 agent does not answer on port $2"
}
# The builder never reads the environment file: take it away from the one place both could look.
rm -f "$work/runtime-only.env"
PID_B=$(start_agent b "$P_BUILD" builder)
PID_S=$(start_agent s "$P_SERVE" serving)

# ---- signed requests ---------------------------------------------------------------------------------------------------

STATUS='' OUT=''
sign() { # METHOD PATH-WITH-QUERY BODYFILE -> TS NONCE SIG
  local ts nonce bodyhash
  ts=$(date +%s); nonce=$(openssl rand -hex 16); bodyhash=$(sha256sum <"$3" | cut -d' ' -f1)
  printf '%s %s %s\n' "$ts" "$nonce" "$(printf '%s\n%s\n%s\n%s\n%s' "$ts" "$nonce" "$1" "$2" "$bodyhash" | openssl dgst -sha256 -hmac "$SECRET" -hex | sed 's/^.* //')"
}
call() { # PORT METHOD PATH [BODY] [extra curl args...]: status in $STATUS, answer in $OUT
  local port=$1 method=$2 path=$3 body=${4:-} f ts nonce sig raw
  f=$(mktemp "$work/body.XXXXXX"); printf %s "$body" >"$f"
  read -r ts nonce sig < <(sign "$method" "$path" "$f")
  raw=$(curl -sS --max-time 120 -w '\n%{http_code}' -X "$method" -H "Authorization: Bearer $TOKEN" \
    -H "X-Keelson-Timestamp: $ts" -H "X-Keelson-Nonce: $nonce" -H "X-Keelson-Signature: $sig" -H 'Content-Type: application/json' \
    ${body:+--data-binary "@$f"} "http://127.0.0.1:$port$path")
  rm -f "$f"; STATUS=${raw##*$'\n'}; OUT=${raw%$'\n'*}
}
get() { curl -sS --max-time 20 -H "Authorization: Bearer $TOKEN" "http://127.0.0.1:$1$2"; }
wait_deployment() { # PORT ID
  local s=''
  case $2 in '' | null) printf 'no-id'; return 0 ;; esac
  for _ in $(seq 1 180); do
    s=$(get "$1" "/v2/deployments/$2" | jq -r '.status // "?"')
    case $s in pending | running | '?') sleep 1 ;; *) printf %s "$s"; return 0 ;; esac
  done
  printf %s "$s"
}

# ---- the scenario ------------------------------------------------------------------------------------------------------

say "--- who builds and who runs"
v=$(get "$P_SERVE" "/v2/services/$REF@production")
assert "the serving agent says the service is built on 'builder'" test "$(jq -r .build_on <<<"$v")" = builder
v=$(get "$P_BUILD" "/v2/services/$REF@production")
assert "the builder says it only builds it" test "$(jq -r .build_only <<<"$v")" = true
assert "the builder lists no service of this project as running" test "$(get "$P_BUILD" "/v2/projects/$PROJECT" | jq -r '.services | length')" = 0

call "$P_SERVE" POST "/v2/services/$REF@production/deployments" "{\"sha\":\"$SHA\"}"
assert "the server that runs the service refuses to build its commit (HTTP $STATUS)" test "$STATUS" = 409
assert "and says where it is built" grep -q builder <<<"$OUT"
call "$P_BUILD" POST "/v2/services/$REF@production/deployments" '{"tag":"1"}'
assert "the builder refuses anything but a commit (HTTP $STATUS)" test "$STATUS" = 409

say "--- the builder builds, and only builds"
call "$P_BUILD" POST "/v2/services/$REF@production/deployments" "{\"sha\":\"$SHA\",\"branch\":\"main\"}"
assert "the commit is accepted (HTTP $STATUS)" test "$STATUS" -lt 300
id=$(jq -r .id <<<"$OUT")
assert "the build ends succeeded" test "$(wait_deployment "$P_BUILD" "$id")" = succeeded
d=$(get "$P_BUILD" "/v2/deployments/$id")
assert "its version is the image of the commit" test "$(jq -r .version <<<"$d")" = "$IMAGE:$SHA"
assert "it built" test "$(jq -r '.steps[] | select(.name=="build") | .status' <<<"$d")" = "done"
assert "it activated nothing" test "$(jq -r '.steps[] | select(.name=="activate") | .status' <<<"$d")" = skipped
assert "it serves nothing" test "$(jq -r '.serving_version // ""' <<<"$d")" = ""
assert "no container was started by the builder" test -z "$(own_containers)"
assert "the image exists on the engine" docker image inspect "$IMAGE:$SHA"

say "--- the image leaves the builder as an archive"
body="{\"project\":\"$PROJECT\",\"service\":\"web\",\"env\":\"production\",\"version\":\"$IMAGE:$SHA\",\"kind\":\"image\"}"
f=$(mktemp "$work/body.XXXXXX"); printf %s "$body" >"$f"
read -r ts nonce sig < <(sign POST /v2/artifacts/export "$f")
code=$(curl -sS --max-time 300 -o "$work/image.tar" -D "$work/export.headers" -w '%{http_code}' -X POST -H "Authorization: Bearer $TOKEN" \
  -H "X-Keelson-Timestamp: $ts" -H "X-Keelson-Nonce: $nonce" -H "X-Keelson-Signature: $sig" -H 'Content-Type: application/json' \
  --data-binary "@$f" "http://127.0.0.1:$P_BUILD/v2/artifacts/export")
assert "the export is accepted (HTTP $code)" test "$code" = 200
sum=$(grep -i '^x-keelson-sha256:' "$work/export.headers" | tr -d '\r' | awk '{print $2}')
assert "its SHA-256 is announced and is the archive's" test "$sum" = "$(sha256sum <"$work/image.tar" | cut -d' ' -f1)"

docker rmi "$IMAGE:$SHA" >/dev/null 2>&1 || true
assert "the image is gone from the engine: what comes next can only come out of the archive" bash -c "! docker image inspect '$IMAGE:$SHA'"

say "--- the serving agent receives it and deploys it"
q="project=$PROJECT&service=web&env=production&version=$(jq -rn --arg v "$IMAGE:$SHA" '$v|@uri')&kind=image&sha256=$sum"
import() {
  local f ts nonce sig
  f=$work/image.tar
  # The archive is streamed: the signature covers the request without it (an empty body), and the SHA-256 in the signed query
  # is what the agent checks the archive against.
  read -r ts nonce sig < <(sign PUT "/v2/artifacts/import?$q" /dev/null)
  OUT=$(curl -sS --max-time 300 -w '\n%{http_code}' -X PUT -H "Authorization: Bearer $TOKEN" -H "X-Keelson-Timestamp: $ts" \
    -H "X-Keelson-Nonce: $nonce" -H "X-Keelson-Signature: $sig" -H 'Content-Type: application/x-tar' \
    --data-binary "@$f" "http://127.0.0.1:$P_SERVE/v2/artifacts/import?$q")
  STATUS=${OUT##*$'\n'}; OUT=${OUT%$'\n'*}
}
import
assert "the import is accepted (HTTP $STATUS)" test "$STATUS" = 200
assert "it wrote the image" test "$(jq -r .existed <<<"$OUT")" = false
assert "the image is on the engine again" docker image inspect "$IMAGE:$SHA"
import
assert "a second import writes nothing" test "$(jq -r .existed <<<"$OUT")" = true

echo "FROM_THE_RUNTIME=1" >"$work/runtime-only.env"   # the serving side reads it when it runs the service
call "$P_SERVE" POST "/v2/services/$REF@production/deployments" "{\"version\":\"$IMAGE:$SHA\"}"
assert "the deployment of that version is accepted (HTTP $STATUS)" test "$STATUS" -lt 300
id=$(jq -r .id <<<"$OUT")
assert "it ends succeeded" test "$(wait_deployment "$P_SERVE" "$id")" = succeeded
assert "it pulled nothing: the image came from the archive" bash -c "! grep -qi 'pulling' <(curl -s -H 'Authorization: Bearer $TOKEN' 'http://127.0.0.1:$P_SERVE/v2/deployments/$id/events' --max-time 5)"
c=$(own_containers | head -1)
assert "a container runs the service" test -n "$c"
port=$(docker port "$c" 80/tcp 2>/dev/null | head -1 | sed 's/.*://')
page=$(curl -s --max-time 5 "http://127.0.0.1:$port/" || true)
assert "it answers with what the builder built" test "$page" = "built on the builder"

say
if [ "$FAILURES" -ne 0 ]; then say "$FAILURES check(s) failed"; exit 1; fi
say "all checks passed"
