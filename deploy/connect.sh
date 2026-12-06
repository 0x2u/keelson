#!/bin/sh
# Installs the Keelson agent on this machine and connects it to the dashboard that runs here, when the dashboard asks for it. Run
# as root by the systemd unit keelson-connect.service, which keelson-connect.path starts when the dashboard writes
# DIR/run/connect-request.json; install.sh installs all three beside the updater. Not meant to be run by hand, but safe to:
# `sh connect.sh --dir /opt/keelson` handles a request file that is there and does nothing otherwise.
#
#   connect.sh [--dir /opt/keelson]
#
# DIR/run is shared with the dashboard container (mounted at /run/keelson), which can write there: the request file is UNTRUSTED
# input. Only the "code" string is read from it, and only when it has exactly the shape of the single-use codes the dashboard
# makes (32 characters of A-Z a-z 0-9 - _); nothing else of the file is used, and nothing from it reaches a command line but
# that code, validated. The file is deleted before anything is done, so a failing run cannot loop. The address the agent connects
# to is built here, never taken from the request: http://127.0.0.1:KEELSON_PORT (default 3000) from DIR/.env. The dashboard
# publishes that port on the loopback address whether it is served over HTTPS or not, so the agent of this machine does not depend
# on the public address, its certificate or its DNS record (and keeps its connection when the address is changed). The machine's
# name is its hostname.
#
# What it does, as the connect command the dashboard shows for any server does: downloads ADDRESS/install, runs it with
# --code and --name (it downloads the agent from the dashboard, checks it and installs it as the systemd service keelson-agent;
# the agent then dials the dashboard). It refuses when an agent is already installed here (/etc/keelson or the keelson-agent
# unit exists) and when Docker is missing, before the code is spent. It takes the lock update.sh takes: one of the two at a time.
# DIR/run/connect-status.json tells how far it got:
#   {"state":"running|done|failed","phase":"validating|downloading|installing|done","name":"server-a",
#    "message":"...","started_at":"<ISO>","finished_at":"<ISO or empty>"}
# and the output of the run is DIR/connect.log (it never holds the code).
#
# Testing hooks: KEELSON_AGENT_DIR (default /etc/keelson) and KEELSON_SYSTEMD_DIR (default /etc/systemd/system) are where an
# existing agent is looked for.
set -eu
umask 077
HOME=${HOME:-/root}
LC_ALL=C # character ranges below mean ASCII
export HOME LC_ALL

dir=/opt/keelson
agent_dir=${KEELSON_AGENT_DIR:-/etc/keelson}
sysdir=${KEELSON_SYSTEMD_DIR:-/etc/systemd/system}

log_ready=
say() {
  printf 'keelson connect: %s\n' "$*"
  [ -z "$log_ready" ] || printf 'keelson connect: %s\n' "$*" >>"$log"
}
die() { printf 'keelson connect: %s\n' "$*" >&2; exit 1; }

while [ $# -gt 0 ]; do
  case $1 in
    --dir) [ $# -ge 2 ] || die "--dir needs a directory"; dir=$2; shift 2 ;;
    -h | --help) say "usage: connect.sh [--dir /opt/keelson]"; exit 0 ;;
    *) die "unknown option $1 (try --help)" ;;
  esac
done
dir=$(cd "$dir" 2>/dev/null && pwd) || die "$dir is not a directory"
run=$dir/run
req=$run/connect-request.json
status=$run/connect-status.json
log=$dir/connect.log
[ -d "$run" ] || die "$run does not exist: run install.sh again to set the updater up"

now() { date -u +%Y-%m-%dT%H:%M:%SZ; }

# ---- the lock --------------------------------------------------------------------------------------------------------
# The lock of update.sh: an update and a connection never run together. A second run leaves the request file alone: it is
# handled when the first one is over (the path unit looks at the file again then).
lockdir=
cleanup_lock() { [ -z "$lockdir" ] || rm -rf "$lockdir"; }
if command -v flock >/dev/null 2>&1; then
  exec 9>"$dir/.update.lock"
  flock -n 9 || die "another update or connection is running: this request waits for it"
else
  lockdir=$dir/.update.lock.d
  if ! mkdir "$lockdir" 2>/dev/null; then
    holder=$(cat "$lockdir/pid" 2>/dev/null || true)
    if [ -n "$holder" ] && ! kill -0 "$holder" 2>/dev/null; then
      rm -rf "$lockdir"
      mkdir "$lockdir" 2>/dev/null || die "another update or connection is running: this request waits for it"
    else
      lockdir=
      die "another update or connection is running: this request waits for it"
    fi
  fi
  printf '%s' "$$" >"$lockdir/pid"
fi

# ---- the status ------------------------------------------------------------------------------------------------------
name=
phase=validating
started_at=$(now)
have_status=
final=
work=

# Strips what would break the JSON out of a sentence: control characters, backslashes and double quotes; keeps it short.
jstr() { printf '%s' "$1" | tr -d '\000-\037\177' | sed -e 's/\\/\\\\/g' -e 's/"/\\"/g' | cut -c1-400; }

# mv -T never moves a file into a directory that sits where the target should be; where it is missing the target is cleared first.
mv_t=
status_move() { # file target
  if [ -L "$2" ] || [ -d "$2" ]; then rm -rf "$2"; fi
  if [ -z "$mv_t" ]; then
    : >"$dir/.connect-probe"
    if mv -T "$dir/.connect-probe" "$dir/.connect-probe2" 2>/dev/null; then mv_t=-T; else mv_t=none; fi
    rm -f "$dir/.connect-probe" "$dir/.connect-probe2"
  fi
  if [ "$mv_t" = -T ]; then mv -fT "$1" "$2"; else mv -f "$1" "$2"; fi
}

write_status() { # state phase message
  phase=$2
  finished=
  case $1 in running) ;; *) finished=$(now); final=1 ;; esac
  have_status=1
  {
    printf '{"state":"%s","phase":"%s","name":"%s","message":"%s","started_at":"%s","finished_at":"%s"}\n' \
      "$1" "$2" "$(jstr "$name")" "$(jstr "$3")" "$started_at" "$finished" >"$dir/.connect-status.$$" &&
      chmod 644 "$dir/.connect-status.$$" &&
      status_move "$dir/.connect-status.$$" "$status"
  } || say "warning: could not write $status"
  rm -f "$dir/.connect-status.$$"
}

# Whatever ends the script, the status says how: a run that stops unexpectedly (a signal, a failing command) is a failure.
on_exit() {
  code=$?
  trap - EXIT
  if [ -n "$have_status" ] && [ -z "$final" ]; then
    write_status failed "$phase" "The connection stopped unexpectedly. The log is $log."
  fi
  [ -z "$work" ] || rm -rf "$work"
  cleanup_lock
  exit "$code"
}
trap on_exit EXIT
trap 'exit 130' INT
trap 'exit 143' TERM HUP

fail() { # message
  say "$1"
  write_status failed "$phase" "$1"
  exit 1
}

# ---- the request -----------------------------------------------------------------------------------------------------
if [ ! -e "$req" ] && [ ! -L "$req" ]; then
  say "no connect request in $run: nothing to do"
  exit 0
fi
: >"$log"
chmod 600 "$log"
log_ready=1
raw=
if [ -f "$req" ] && [ ! -L "$req" ]; then raw=$(dd if="$req" bs=4096 count=1 2>/dev/null || true); fi
rm -rf -- "$req" # first, so a request that fails once does not come back
write_status running validating "Checking the request."

# The one "code" member of the request (more than one, or none, is not a request this dashboard writes), and its exact shape.
# It is looked for line by line: the dashboard writes one line, and a code broken over two is not one.
hits=$(printf '%s\n' "$raw" | grep -o '"code"[[:space:]]*:[[:space:]]*"[^"]*"' || true)
case $hits in
  "" | *"
"*) fail "The request is not valid: it must carry one code." ;;
esac
code=$(printf '%s' "$hits" | sed 's/^"code"[[:space:]]*:[[:space:]]*"\(.*\)"$/\1/')
case $code in
  *[!A-Za-z0-9_-]*) fail "The request is not valid: the code has characters a code never has." ;;
esac
[ "${#code}" -eq 32 ] || fail "The request is not valid: the code is not the length of the codes the dashboard makes."

if [ -e "$agent_dir" ] || [ -L "$agent_dir" ] || [ -e "$sysdir/keelson-agent.service" ]; then
  fail "A Keelson agent is already installed on this machine ($agent_dir or the keelson-agent service exists). If it is a server of this dashboard it is listed under Servers; if not, run keelson-agent uninstall on this machine, then try again."
fi
command -v docker >/dev/null 2>&1 || fail "Docker is not installed or not on the PATH of this service: install Docker Engine first (https://docs.docker.com/engine/install/), then try again."

# The address of the dashboard, from .env: the loopback address and the port it is published on, a name built here from a setting
# it validates, never from the request.
env_get() { sed -n "s/^$1=//p" "$dir/.env" 2>/dev/null | tail -1 || true; }
port=$(env_get KEELSON_PORT)
port=${port:-3000}
case $port in
  *[!0-9]* | "") fail "KEELSON_PORT in $dir/.env is not a port number." ;;
esac
{ [ "${#port}" -le 5 ] && [ "$port" -ge 1 ] && [ "$port" -le 65535 ]; } || fail "KEELSON_PORT in $dir/.env is not a port number."
origin=http://127.0.0.1:$port

# What the dashboard calls this machine: its hostname, reduced to what a server name holds.
name=$({ hostname 2>/dev/null || uname -n 2>/dev/null || true; } | tr -d '\n\r' | tr -c 'A-Za-z0-9._-' '-' | sed -e 's/^[^A-Za-z0-9]*//' | cut -c1-60)
[ -n "$name" ] || name=this-machine

# ---- download ADDRESS/install ------------------------------------------------------------------------------------------
write_status running downloading "Downloading the installer from this dashboard."
work=$(mktemp -d "$dir/.connect.XXXXXX") || fail "cannot write in $dir."
if command -v curl >/dev/null 2>&1; then
  curl -fsSL --max-time 120 "$origin/install" -o "$work/install" || fail "Could not download $origin/install: is the dashboard answering at that address? Nothing was changed."
elif command -v wget >/dev/null 2>&1; then
  wget -qO "$work/install" -T 120 "$origin/install" || fail "Could not download $origin/install: is the dashboard answering at that address? Nothing was changed."
else
  fail "Neither curl nor wget is installed. Nothing was changed."
fi
if [ ! -s "$work/install" ] || ! sh -n "$work/install" 2>/dev/null; then
  fail "What was downloaded from $origin/install is not a script. Nothing was changed."
fi

# The script the dashboard serves has its own public address baked in (KEELSON_PUBLIC_URL, which is what a server on another machine
# must use). This machine reaches the dashboard on the loopback address it was just downloaded from: the agent downloads itself and
# connects there, so it depends on neither the public name, its certificate or its DNS record, nor on this machine being able to
# reach its own public address, and keeps its connection when the address is changed. $origin is built above from a validated port.
sed "s#^ORIGIN=.*#ORIGIN=$origin#" "$work/install" >"$work/install.local" && mv "$work/install.local" "$work/install"
grep -q "^ORIGIN=$origin\$" "$work/install" || fail "What was downloaded from $origin/install does not name its dashboard: it is not the install script. Nothing was changed."

# ---- the install -----------------------------------------------------------------------------------------------------
say "installing the agent as $name, connecting to $origin"
write_status running installing "Installing the agent as $name."
: >"$work/rc"
: >"$work/last"
(
  rc=0
  # TMPDIR in our own directory: the installer unpacks the agent there and runs it, which a /tmp mounted noexec would refuse.
  TMPDIR=$work sh "$work/install" --code "$code" --name "$name" </dev/null 2>&1 || rc=$?
  printf '%s' "$rc" >"$work/rc"
) | while IFS= read -r line; do
  printf '%s\n' "$line" >>"$log"
  [ -z "$line" ] || printf '%s' "$line" >"$work/last"
done
install_rc=$(cat "$work/rc" 2>/dev/null || true)
if [ "$install_rc" != 0 ]; then
  last=$(sed -e 's/^keelson: //' "$work/last" 2>/dev/null || true)
  fail "The agent could not be installed: ${last:-the installer exited with status ${install_rc:-unknown}}. The log is $log."
fi
# The dashboard's own address, when it is served at a domain (the one Caddy of this machine serves it): the Keelson agent that was
# just installed drives that Caddy once the proxy is enabled, and replaces its configuration with the routes of its projects. The
# route of the dashboard must be one of them before that happens, or the dashboard would go dark when the agent takes over: it is
# the project `keelson`, written here, with the name .env holds (validated again) and the loopback port the dashboard is
# published on. Settings, Address (address.sh) moves its host when the address changes.
domain=$(env_get KEELSON_DOMAIN)
projects=$agent_dir/config/projects.d
if [ -n "$domain" ]; then
  case $domain in
    *[!A-Za-z0-9.-]* | .* | *. | -* | *..*) say "warning: KEELSON_DOMAIN in $dir/.env is not a domain name: the route of the dashboard was not written." ;;
    *)
      if [ -d "$projects" ] && [ ! -e "$projects/keelson.yaml" ]; then
        cat >"$projects/keelson.yaml.new" <<ROUTE
# The route that keeps this dashboard reachable once the Keelson agent of this machine drives its Caddy. Managed by Keelson:
# Settings, Address changes the host; removing the route makes the dashboard unreachable at its address.
schema: 2
kind: project
project: keelson
labels:
  keelson.dashboard: "true"
routes:
  - {host: $domain, upstream: "http://127.0.0.1:$port"}
ROUTE
        chmod 644 "$projects/keelson.yaml.new"
        chown keelson:keelson "$projects/keelson.yaml.new" 2>/dev/null || true
        mv "$projects/keelson.yaml.new" "$projects/keelson.yaml"
        say "wrote the route of the dashboard ($domain) in $projects/keelson.yaml"
      fi
      ;;
  esac
fi
write_status "done" "done" "The agent is installed as $name and connects to the dashboard."
say "installed the agent as $name"
