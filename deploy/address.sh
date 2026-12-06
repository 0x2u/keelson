#!/bin/sh
# Moves the Keelson dashboard to another domain when the dashboard asks for it (Settings, Address). Run as root by the systemd unit
# keelson-address.service, which keelson-address.path starts when the dashboard writes DIR/run/address-request.json; install.sh
# installs all three beside the updater. Not meant to be run by hand, but safe to: `sh address.sh --dir /opt/keelson` handles a
# request file that is there and does nothing otherwise.
#
#   address.sh [--dir /opt/keelson]
#
# DIR/run is shared with the dashboard container (mounted at /run/keelson), which can write there: the request file is UNTRUSTED
# input. Only the "domain" string is read from it, and only when it is a DNS name (lowercase letters, digits, hyphens and dots:
# two labels at least, each of 1 to 63 characters that neither starts nor ends with a hyphen, and a last label that is not all
# digits, so an IP address is not one); nothing else of the file is used, and nothing from it reaches a command line or a file but
# that name, validated. The file is deleted before anything is done, so a failing run cannot loop.
#
# What it does: sets KEELSON_DOMAIN in DIR/.env to the new name and, when the Keelson agent of this machine drives Caddy, the host
# of the route `keelson` of its configuration (KEELSON_AGENT_DIR/config/projects.d/keelson.yaml, the route that keeps the dashboard
# reachable once the agent drives Caddy: the agent applies a changed file by itself); then `docker compose up -d`, which restarts
# the dashboard with its new KEELSON_PUBLIC_URL and the Caddy of the compose project with the new name. It then waits for
# https://NEW/api/health to answer from this machine, which it does once Caddy has a certificate for the new name (a certificate
# authority only issues one when the name reaches this machine and ports 80 and 443 are open). If that does not happen in time, or
# the stack does not start, the files are put back and the old name is served again: the old address works again. The old address
# stops working once the new one answers. DIR/run/address-status.json tells how far it got:
#   {"state":"running|done|failed|rolled_back","phase":"validating|applying|checking|rolling-back|done","from":"keelson.example.com",
#    "to":"keelson.example.org","message":"...","started_at":"<ISO>","finished_at":"<ISO or empty>"}
# and the output of the run is DIR/address.log.
#
# Testing hooks: KEELSON_AGENT_DIR (default /etc/keelson) is where the agent's configuration is, KEELSON_ADDRESS_WAIT is how many
# 3-second turns the new address is waited for (default 60).
set -eu
umask 077
HOME=${HOME:-/root}
LC_ALL=C # character ranges below mean ASCII
export HOME LC_ALL

dir=/opt/keelson
agent_dir=${KEELSON_AGENT_DIR:-/etc/keelson}

log_ready=
say() {
  printf 'keelson address: %s\n' "$*"
  [ -z "$log_ready" ] || printf 'keelson address: %s\n' "$*" >>"$log"
}
die() { printf 'keelson address: %s\n' "$*" >&2; exit 1; }

while [ $# -gt 0 ]; do
  case $1 in
    --dir) [ $# -ge 2 ] || die "--dir needs a directory"; dir=$2; shift 2 ;;
    -h | --help) say "usage: address.sh [--dir /opt/keelson]"; exit 0 ;;
    *) die "unknown option $1 (try --help)" ;;
  esac
done
dir=$(cd "$dir" 2>/dev/null && pwd) || die "$dir is not a directory"
run=$dir/run
req=$run/address-request.json
status=$run/address-status.json
log=$dir/address.log
[ -d "$run" ] || die "$run does not exist: run install.sh again to set the updater up"

now() { date -u +%Y-%m-%dT%H:%M:%SZ; }

# ---- the lock --------------------------------------------------------------------------------------------------------
# The lock of update.sh and connect.sh: an update, a connection and an address change never run together. A second run leaves the
# request file alone: it is handled when the first one is over (the path unit looks at the file again then).
lockdir=
cleanup_lock() { [ -z "$lockdir" ] || rm -rf "$lockdir"; }
if command -v flock >/dev/null 2>&1; then
  exec 9>"$dir/.update.lock"
  flock -n 9 || die "another update or change is running: this request waits for it"
else
  lockdir=$dir/.update.lock.d
  if ! mkdir "$lockdir" 2>/dev/null; then
    holder=$(cat "$lockdir/pid" 2>/dev/null || true)
    if [ -n "$holder" ] && ! kill -0 "$holder" 2>/dev/null; then
      rm -rf "$lockdir"
      mkdir "$lockdir" 2>/dev/null || die "another update or change is running: this request waits for it"
    else
      lockdir=
      die "another update or change is running: this request waits for it"
    fi
  fi
  printf '%s' "$$" >"$lockdir/pid"
fi

# ---- the status ------------------------------------------------------------------------------------------------------
from=
to=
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
    : >"$dir/.address-probe"
    if mv -T "$dir/.address-probe" "$dir/.address-probe2" 2>/dev/null; then mv_t=-T; else mv_t=none; fi
    rm -f "$dir/.address-probe" "$dir/.address-probe2"
  fi
  if [ "$mv_t" = -T ]; then mv -fT "$1" "$2"; else mv -f "$1" "$2"; fi
}

write_status() { # state phase message
  phase=$2
  finished=
  case $1 in running) ;; *) finished=$(now); final=1 ;; esac
  have_status=1
  {
    printf '{"state":"%s","phase":"%s","from":"%s","to":"%s","message":"%s","started_at":"%s","finished_at":"%s"}\n' \
      "$1" "$2" "$(jstr "$from")" "$(jstr "$to")" "$(jstr "$3")" "$started_at" "$finished" >"$dir/.address-status.$$" &&
      chmod 644 "$dir/.address-status.$$" &&
      status_move "$dir/.address-status.$$" "$status"
  } || say "warning: could not write $status"
  rm -f "$dir/.address-status.$$"
}

# Whatever ends the script, the status says how: a run that stops unexpectedly (a signal, a failing command) is a failure.
on_exit() {
  code=$?
  trap - EXIT
  if [ -n "$have_status" ] && [ -z "$final" ]; then
    write_status failed "$phase" "The change of address stopped unexpectedly. The log is $log."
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
  say "no address request in $run: nothing to do"
  exit 0
fi
: >"$log"
chmod 600 "$log"
log_ready=1
raw=
if [ -f "$req" ] && [ ! -L "$req" ]; then raw=$(dd if="$req" bs=4096 count=1 2>/dev/null || true); fi
rm -rf -- "$req" # first, so a request that fails once does not come back
write_status running validating "Checking the request."

# A DNS name: what a certificate is issued for, and the only thing of the request that goes any further.
valid_domain() { # text
  d=$1
  [ "${#d}" -le 253 ] || return 1
  case $d in "" | *[!a-z0-9.-]* | .* | *. | *..*) return 1 ;; esac
  old_ifs=$IFS
  IFS=.
  # shellcheck disable=SC2086
  set -- $d
  IFS=$old_ifs
  [ $# -ge 2 ] || return 1
  for label in "$@"; do
    [ "${#label}" -le 63 ] || return 1
    case $label in -* | *-) return 1 ;; esac
  done
  case ${d##*.} in *[!0-9]*) return 0 ;; esac # a last label of digits only makes an address, not a name
  return 1
}

# The one "domain" member of the request (more than one, or none, is not a request this dashboard writes). It is looked for line by
# line: the dashboard writes one line, and a name broken over two is not one.
hits=$(printf '%s\n' "$raw" | grep -o '"domain"[[:space:]]*:[[:space:]]*"[^"]*"' || true)
case $hits in
  "" | *"
"*) fail "The request is not valid: it must carry one domain." ;;
esac
to=$(printf '%s' "$hits" | sed 's/^"domain"[[:space:]]*:[[:space:]]*"\(.*\)"$/\1/')
if ! valid_domain "$to"; then
  shown=$(printf '%s' "$to" | tr -cd 'A-Za-z0-9.-' | cut -c1-80)
  to=
  fail "The request is not valid: ${shown:-that} is not a domain name (lowercase letters, digits, hyphens and dots, such as keelson.example.com)."
fi

env_get() { sed -n "s/^$1=//p" "$dir/.env" 2>/dev/null | tail -1 || true; }
from=$(env_get KEELSON_DOMAIN)
[ -n "$from" ] || fail "This dashboard is not served over HTTPS at a domain yet: run install.sh again with --domain $to first."
case $from in
  *[!A-Za-z0-9.-]* | "") fail "KEELSON_DOMAIN in $dir/.env is not a domain name." ;;
esac
[ "$to" != "$from" ] || fail "The dashboard is already served at $to."
command -v docker >/dev/null 2>&1 || fail "docker is not installed or not on the PATH of this service."

# ---- what a way back needs ---------------------------------------------------------------------------------------------
work=$(mktemp -d "$dir/.address.XXXXXX") || fail "cannot write in $dir."
cp -p "$dir/.env" "$work/env" || fail "cannot read $dir/.env."
route=$agent_dir/config/projects.d/keelson.yaml
route_saved=
if [ -f "$route" ] && [ ! -L "$route" ]; then
  cp -p "$route" "$work/route" || fail "cannot read $route."
  route_saved=1
fi
cd "$dir"

# Replaces $2 by the content of $1 and keeps the owner and mode of the file it replaces: written beside it, then renamed.
put_back() { # source target
  cp -p "$2" "$2.keelson-address" 2>/dev/null || cp -p "$1" "$2.keelson-address"
  cat "$1" >"$2.keelson-address"
  mv -f "$2.keelson-address" "$2"
}

env_set() {
  { grep -v "^$1=" "$dir/.env" 2>/dev/null || true; printf '%s=%s\n' "$1" "$2"; } >"$work/env.new"
  chmod 600 "$work/env.new"
  mv "$work/env.new" "$dir/.env"
}

# Whether https://$1 answers from this machine, asked of Caddy here under that name (so a DNS record that has not spread, or a
# firewall that keeps this machine from its own public address, does not matter: the dashboard checked the record before asking).
insecure=
[ -z "$(env_get KEELSON_PROXY_TLS)" ] || insecure=-k
answers() { # name
  command -v curl >/dev/null 2>&1 || return 1
  # shellcheck disable=SC2086
  curl -fsS $insecure --max-time 5 --resolve "$1:443:127.0.0.1" -o /dev/null "https://$1/api/health" >/dev/null 2>&1
}

wait_for() { # name turns
  turn=0
  while [ "$turn" -lt "$2" ]; do
    if answers "$1"; then return 0; fi
    turn=$((turn + 1))
    sleep 3
  done
  return 1
}

# The old files and the old name served again.
rollback() { # cause
  say "$1: going back to $from"
  write_status running rolling-back "$1: going back to $from."
  put_back "$work/env" "$dir/.env"
  chmod 600 "$dir/.env"
  if [ -n "$route_saved" ]; then put_back "$work/route" "$route"; fi
  if docker compose up -d --wait --wait-timeout 180 >>"$log" 2>&1 && wait_for "$from" 20; then
    write_status rolled_back rolling-back "$1. The dashboard is back at $from."
    exit 1
  fi
  write_status failed rolling-back "$1, and the dashboard could not be started again at $from. Look at the log ($log) and at: cd $dir && docker compose ps"
  exit 1
}

# ---- the change --------------------------------------------------------------------------------------------------------
write_status running applying "Moving the dashboard to $to."
say "moving from $from to $to"
env_set KEELSON_DOMAIN "$to"
if [ -n "$route_saved" ]; then
  # Only the name of the route changes: the rest of the file stays as it is (the agent's own edits, comments).
  from_re=$(printf '%s' "$from" | sed 's/\./\\./g')
  sed -e "s/\\(host:[[:space:]]*\"\\{0,1\\}\\)$from_re\\([^A-Za-z0-9.-]\\)/\\1$to\\2/" -e "s/\\(host:[[:space:]]*\"\\{0,1\\}\\)$from_re\$/\\1$to/" "$work/route" >"$work/route.new"
  if cmp -s "$work/route" "$work/route.new"; then
    say "the route of the dashboard in $route does not name $from: left as it is"
  else
    put_back "$work/route.new" "$route"
    say "the route of the dashboard in $route now names $to"
  fi
fi
docker compose up -d --wait --wait-timeout 180 >>"$log" 2>&1 || rollback "The dashboard did not start at the new address"

write_status running checking "Waiting for https://$to to answer: Caddy asks for its certificate."
turns=${KEELSON_ADDRESS_WAIT:-60}
wait_for "$to" "$turns" || rollback "https://$to did not answer within $((turns * 3)) seconds (is $to pointing at this machine, and are ports 80 and 443 open?)"
write_status "done" "done" "The dashboard is served at https://$to."
say "the dashboard is served at https://$to"
