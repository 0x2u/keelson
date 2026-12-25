#!/bin/sh
# A deployment that goes wrong, on this machine, with nothing but Docker and Go: version 1 of a site serves, version 2
# has a typo in its web server configuration and cannot start. The agent deploys it, sees it fail, puts version 1 back
# and records what happened. Nothing is installed and everything this script makes is removed when it ends.
#
#   scripts/demo-rollback.sh
#
# It starts the real agent with a server file and a project file in a temporary directory, and talks to it through its HTTP
# API like the dashboard does (signed writes). It needs Docker (the images nginx:alpine and registry:2 are pulled once), Go,
# curl, jq and openssl, and two loopback ports: 38201 (a throwaway registry the agent pulls from, as it would from ghcr.io)
# and 38200 (the site); DEMO_REGISTRY_PORT and DEMO_PORT change them. The agent itself listens on DEMO_AGENT_PORT (38202).
# KEELSON_AGENT=/path/to/keelson-agent uses a binary you already built instead of building one.
#
# Everything it creates is named kls-e2e-demo (containers, project, network), so that it never touches anything else.
#
# This is an in-place deployment (no reverse proxy), which stops the old container before it starts the new one: the
# site is unreachable for those few seconds, and the script measures how many. Behind Caddy or nginx (blue/green) the old
# version keeps serving until the new one is healthy.
set -eu

root=$(cd "$(dirname "$0")/.." && pwd)
reg_port=${DEMO_REGISTRY_PORT:-38201}
port=${DEMO_PORT:-38200}
agent_port=${DEMO_AGENT_PORT:-38202}
registry=localhost:$reg_port
image=$registry/demo/web
url=http://127.0.0.1:$port/
project=kls-e2e-demo
api=http://127.0.0.1:$agent_port

say() { printf '\n\033[1m== %s\033[0m\n' "$*"; }
need() { command -v "$1" >/dev/null 2>&1 || { echo "$1 is needed and was not found" >&2; exit 1; }; }
need docker
need curl
need jq
need openssl
[ -n "${KEELSON_AGENT:-}" ] || need go
docker info >/dev/null 2>&1 || { echo "the Docker engine does not answer: start it first" >&2; exit 1; }

work=$(mktemp -d)
probe_pid=
agent_pid=
cleanup() {
  status=$?
  trap - EXIT INT TERM
  [ -z "$probe_pid" ] || kill "$probe_pid" 2>/dev/null || true
  [ -z "$agent_pid" ] || kill "$agent_pid" 2>/dev/null || true
  [ -z "$agent_pid" ] || wait "$agent_pid" 2>/dev/null || true
  if [ "$status" -ne 0 ] && [ -f "$work/agent.log" ]; then
    echo "--- agent log" >&2
    tail -n 40 "$work/agent.log" >&2
  fi
  # Only what carries this demo's name or label: the agent's containers of the project, the registry, the images.
  docker ps -aq --filter "label=keelson.project=$project" | xargs -r docker rm -f >/dev/null 2>&1 || true
  docker rm -fv kls-e2e-demo-registry >/dev/null 2>&1 || true
  docker network ls -q --filter "name=^$project" | xargs -r docker network rm >/dev/null 2>&1 || true
  docker rmi "$image:v1" "$image:v2" >/dev/null 2>&1 || true
  rm -rf "$work"
  exit "$status"
}
trap cleanup EXIT INT TERM

if [ -n "${KEELSON_AGENT:-}" ]; then
  agent=$KEELSON_AGENT
else
  say "Building the agent"
  (cd "$root/agent" && go build -o "$work/keelson-agent" ./cmd/keelson-agent)
  agent=$work/keelson-agent
fi

say "Preparing two versions of a site in a throwaway registry on $registry"
docker rm -fv kls-e2e-demo-registry >/dev/null 2>&1 || true
docker run -d --name kls-e2e-demo-registry -p "127.0.0.1:$reg_port:5000" registry:2 >/dev/null
docker pull -q nginx:alpine >/dev/null
docker tag nginx:alpine "$image:v1"
# Version 2 is what a typo ships: the image builds and pushes fine, the server inside refuses its own configuration.
printf 'FROM nginx:alpine\nRUN echo "this is not a valid nginx directive;" > /etc/nginx/conf.d/default.conf\n' | docker build -q -t "$image:v2" - >/dev/null
tries=0
until docker push -q "$image:v1" >/dev/null 2>&1; do
  tries=$((tries + 1))
  [ "$tries" -lt 20 ] || { echo "the throwaway registry did not come up on $registry" >&2; exit 1; }
  sleep 0.5
done
docker push -q "$image:v2" >/dev/null
docker rmi "$image:v1" "$image:v2" >/dev/null # the agent must pull them, as it does in real life

mkdir -p "$work/config/projects.d" "$work/data"
cat >"$work/config/server.yaml" <<EOF
schema: 2
kind: server
server: demo
EOF
cat >"$work/config/projects.d/$project.yaml" <<EOF
schema: 2
project: $project
services:
  web:
    kind: container
    image: $image
    run:
      strategy: replace
      order: stop_first
      publish: ["127.0.0.1:$port:80"]
      port: 80
      health: {tcp: {port: 80}, timeout: 20s, stable_after: 3s}
      stop_timeout: 2s
EOF
"$agent" config validate --strict --config-dir "$work/config"

token=$(openssl rand -hex 32)
secret=$(openssl rand -hex 32)
KEELSON_TOKEN=$token KEELSON_DEPLOY_SECRET=$secret "$agent" run --listen "127.0.0.1:$agent_port" \
  --config-dir "$work/config" --data-dir "$work/data" --enroll-dir "" >"$work/agent.log" 2>&1 &
agent_pid=$!
tries=0
until curl -fsS "$api/v2/health" >/dev/null 2>&1; do
  tries=$((tries + 1))
  [ "$tries" -lt 100 ] || { echo "the agent did not become healthy" >&2; exit 1; }
  sleep 0.2
done

# What the dashboard does: reads carry the token, writes are signed (agent/internal/api/signed.go).
get() { curl -fsS -H "Authorization: Bearer $token" "$api$1"; }
post() {
  ts=$(date +%s)
  nonce=$(openssl rand -hex 16)
  digest=$(printf '%s' "$2" | openssl dgst -sha256 | awk '{print $NF}')
  sig=$(printf '%s\n%s\n%s\n%s\n%s' "$ts" "$nonce" POST "$1" "$digest" | openssl dgst -sha256 -hmac "$secret" | awk '{print $NF}')
  curl -fsS -X POST -H 'Content-Type: application/json' -H "X-Keelson-Timestamp: $ts" -H "X-Keelson-Nonce: $nonce" -H "X-Keelson-Signature: $sig" -d "$2" "$api$1"
}
ref="$project%2Fweb%40production"
# deploy TAG: starts the deployment and waits for its end; prints the status it ended with.
deploy() {
  id=$(post "/v2/services/$ref/deployments" "{\"tag\":\"$1\"}" | jq -r .id)
  tries=0
  while :; do
    state=$(get "/v2/deployments/$id" | jq -r .status)
    case $state in pending | running) ;; *) break ;; esac
    tries=$((tries + 1))
    [ "$tries" -lt 600 ] || { echo "the deployment of $1 did not end" >&2; exit 1; }
    sleep 0.5
  done
  echo "$state"
}
answer() { curl -s -o /dev/null -m 2 -w '%{http_code}' "$url" || true; }
running() { docker ps -a --filter "label=keelson.project=$project" --filter "label=keelson.role=service" --format '{{.Image}} ({{.State}})' | head -n 1; }

say "Deploying version 1"
state=$(deploy v1)
echo "the deployment $state; the site answers: HTTP $(answer), running $(running)"
[ "$state" = succeeded ] || { echo "version 1 was expected to succeed" >&2; exit 1; }

say "Deploying version 2, which cannot start (the site is probed about five times a second meanwhile)"
(
  while :; do
    { answer; echo; } >>"$work/probes"
    sleep 0.2
  done
) &
probe_pid=$!
sleep 1
state=$(deploy v2)
sleep 1
kill "$probe_pid" 2>/dev/null || true
probe_pid=

say "What is left"
echo "the deployment of version 2: $state"
echo "the site answers: HTTP $(answer), running $(running)"
total=$(wc -l <"$work/probes" | tr -d ' ')
down=$(grep -vc '^200$' "$work/probes" || true)
echo "probes: $total, answered: $((total - down)), unanswered: $down (the window in which the old container was stopped and the new one tried)"
echo
get "/v2/deployments?project=$project" | jq -r '.items[] | "\(.status)\t\(.version)\t\(.error // "")"'

case $state in failed | rolled_back) ;; *) echo "the broken version was expected to fail, it ended $state" >&2; exit 1 ;; esac
case $(running) in "$image:v1 (running)") ;; *) echo "version 1 is not serving" >&2; exit 1 ;; esac
[ "$(answer)" = 200 ] || { echo "the site does not answer" >&2; exit 1; }
