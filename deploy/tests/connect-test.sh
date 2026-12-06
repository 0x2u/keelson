#!/bin/sh
# Tests deploy/connect.sh, the host side of "Use this machine": it runs as root on a file the dashboard container wrote and installs
# the agent here. docker, curl, hostname and the /install script it downloads are stand-ins (stubs on a PATH of their own, so a
# real docker on the machine never counts), so it runs anywhere with a POSIX shell, in CI too.
#
#   sh deploy/tests/connect-test.sh
#   CONNECT_SH=/tmp/changed-connect.sh sh deploy/tests/connect-test.sh    # a changed copy: the checks must fail (mutation check)
set -u

here=$(cd "$(dirname "$0")" && pwd)
connect_sh=${CONNECT_SH:-$here/../connect.sh}
root=$(mktemp -d "${TMPDIR:-/tmp}/keelson-connect-test.XXXXXX") || exit 1
root=$(cd "$root" && pwd) || exit 1
trap 'rm -rf "$root"' EXIT INT TERM
export FAKE="$root/fake"
mkdir -p "$FAKE" "$root/bin" "$root/bin-nodocker"
failures=0
checks=0

# ---- stand-ins --------------------------------------------------------------------------------------------------------
# The tools connect.sh uses, found once and linked into the two PATH folders the tests use (a real docker is not among them).
for tool in sh date sed tr cut grep dd cat rm mv mkdir mktemp chmod uname flock kill head tail; do
  p=$(command -v "$tool" 2>/dev/null || true)
  case $p in /*) ;; *) p=; for d in /usr/bin /bin; do [ -x "$d/$tool" ] && { p=$d/$tool; break; }; done ;; esac
  [ -z "$p" ] || { ln -s "$p" "$root/bin/$tool"; ln -s "$p" "$root/bin-nodocker/$tool"; }
done
sh_bin=$root/bin/sh

# The machine's hostname is whatever $FAKE/hostname holds.
cat >"$root/bin/hostname" <<'EOF'
#!/bin/sh
cat "$FAKE/hostname"
EOF
cp "$root/bin/hostname" "$root/bin-nodocker/hostname"
cat >"$root/bin/docker" <<'EOF'
#!/bin/sh
exit 0
EOF
# curl records the address and writes the "/install script" of the dashboard into the file it is given.
cat >"$root/bin/curl" <<'EOF'
#!/bin/sh
out=
url=
while [ $# -gt 0 ]; do
  case $1 in
    -o) out=$2; shift 2 ;;
    --max-time) shift 2 ;;
    -*) shift ;;
    *) url=$1; shift ;;
  esac
done
printf '%s\n' "$url" >>"$FAKE/curl.log"
[ ! -f "$FAKE/curl-fails" ] || exit 22
cat "$FAKE/install-script" >"$out"
EOF
cp "$root/bin/curl" "$root/bin-nodocker/curl"
chmod +x "$root/bin/hostname" "$root/bin/docker" "$root/bin/curl" "$root/bin-nodocker/hostname" "$root/bin-nodocker/curl"

# What the /install script of the dashboard does, per scenario ($FAKE/scenario): records its arguments, then succeeds or fails the way
# the real one does (it prints "keelson: ..." lines), or waits for $FAKE/go.
cat >"$FAKE/install-script.src" <<'EOF'
ORIGIN=https://public.example.com
printf '%s\n' "$*" >>"$FAKE/install.args"
printf '%s\n' "$ORIGIN" >"$FAKE/install.origin"
printf '%s\n' "${TMPDIR:-}" >"$FAKE/install.tmpdir"
echo "keelson: downloading the agent for linux/amd64"
case $(cat "$FAKE/scenario") in
  fail)
    echo "keelson: the agent did not start: boom" >&2
    exit 1
    ;;
  block)
    : >"$FAKE/blocked"
    while [ ! -f "$FAKE/go" ]; do command -p sleep 0.2; done
    ;;
esac
# The real installer creates the agent's configuration; the fake does it when a case asks ($FAKE/projects-dir).
[ ! -f "$FAKE/projects-dir" ] || mkdir -p "${KEELSON_AGENT_DIR:?}/config/projects.d"
echo "keelson: the agent is running"
EOF

# ---- helpers ----------------------------------------------------------------------------------------------------------
pass() { checks=$((checks + 1)); }
fail() { checks=$((checks + 1)); failures=$((failures + 1)); printf 'FAIL %s: %s\n' "$case_name" "$*"; }
check() { # description, then a test command
  desc=$1
  shift
  if "$@"; then pass; else fail "$desc"; fi
}
not() { ! "$@"; }
has() { grep -qF -- "$2" "$1"; }
lacks() { ! grep -qF -- "$2" "$1"; }

CODE=AbCdEfGhIjKlMnOpQrStUvWxYz012345 # 32 characters of the alphabet the dashboard's codes use

# A fresh install directory beside a machine without an agent.
new_case() { # name
  case_name=$1
  dir=$root/$1/keelson
  agent_dir=$root/$1/etc-keelson
  sysd=$root/$1/systemd
  out=$root/$1/out
  rm -rf "${root:?}/$1" "$FAKE/projects-dir" "$FAKE/curl.log" "$FAKE/install.args" "$FAKE/blocked" "$FAKE/go" "$FAKE/curl-fails"
  mkdir -p "$dir/run" "$sysd"
  chmod 755 "$dir/run"
  printf 'KEELSON_VERSION=v0.1.0\nKEELSON_PORT=3999\n' >"$dir/.env"
  cp "$FAKE/install-script.src" "$FAKE/install-script"
  echo ok >"$FAKE/scenario"
  echo server-a >"$FAKE/hostname"
  : >"$FAKE/curl.log"
  status_file=$dir/run/connect-status.json
}
request() { printf '%s' "$1" >"$dir/run/connect-request.json"; }
request_code() { request "{\"code\":\"$1\",\"requested_at\":\"2026-01-01T00:00:00Z\"}"; }
connect() {
  PATH=${path_for:-$root/bin} KEELSON_AGENT_DIR=$agent_dir KEELSON_SYSTEMD_DIR=$sysd "$sh_bin" "$connect_sh" --dir "$dir" >"$out" 2>&1
  rc=$?
}
field() { # name: a string member of the status file
  sed -n "s/.*\"$1\":\"\([^\"]*\)\".*/\1/p" "$status_file"
}
status_is() { [ -f "$status_file" ] && [ "$(field state)" = "$1" ]; }
no_leftovers() { [ -z "$(find "$dir" -maxdepth 1 \( -name '.connect.??????' -o -name '.connect-status.*' -o -name '.connect-probe*' \) | head -n 1)" ]; }
json_valid() { command -v python3 >/dev/null 2>&1 || return 0; python3 -m json.tool "$status_file" >/dev/null 2>&1; }
curl_calls() { wc -l <"$FAKE/curl.log" | tr -d ' '; }
install_ran() { [ -s "$FAKE/install.args" ]; }
path_for=

# ---- a request that goes through --------------------------------------------------------------------------------------
new_case valid
request_code "$CODE"
connect
check "exits zero" [ "$rc" -eq 0 ]
check "status is done" status_is "done"
check "the phase is done" [ "$(field phase)" = "done" ]
check "the status names the machine" [ "$(field name)" = server-a ]
check "the message says what happened" has "$status_file" "The agent is installed as server-a"
check "finished_at is set" [ -n "$(field finished_at)" ]
check "started_at is a UTC time" [ -n "$(field started_at | grep -E '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9:]{8}Z$')" ]
check "status is valid JSON" json_valid
# shellcheck disable=SC2012
check "the status file is readable by the dashboard (0644)" [ "$(ls -l "$status_file" | cut -c1-10)" = "-rw-r--r--" ]
check "the request file is gone" [ ! -e "$dir/run/connect-request.json" ]
check "the installer is downloaded from the loopback address of .env" [ "$(cat "$FAKE/curl.log")" = "http://127.0.0.1:3999/install" ]
check "the installer is pointed at the loopback address, not the public name baked in the script" [ "$(cat "$FAKE/install.origin")" = "http://127.0.0.1:3999" ]
check "the installer gets the code and the hostname, nothing else" [ "$(cat "$FAKE/install.args")" = "--code $CODE --name server-a" ]
check "the installer works in a directory of the install, not in /tmp (which may be mounted noexec)" [ "$(sed 's#/\.connect\.[A-Za-z0-9]*$##' "$FAKE/install.tmpdir")" = "$dir" ]
check "the log is there" [ -f "$dir/connect.log" ]
check "the log holds what the installer printed" has "$dir/connect.log" "the agent is running"
check "the log does not hold the code" lacks "$dir/connect.log" "$CODE"
check "the output does not show the code" lacks "$out" "$CODE"
check "the status does not hold the code" lacks "$status_file" "$CODE"
# shellcheck disable=SC2012
check "the log is private (0600)" [ "$(ls -l "$dir/connect.log" | cut -c1-10)" = "-rw-------" ]
check "no temporary files left" no_leftovers
check "the lock is released: a second request goes through" sh -c "! [ -e '$dir/.update.lock.d' ]"
request_code "$CODE"
rm -f "$FAKE/install.args"
connect
check "a request after a finished run is handled" status_is "done"

# What the request holds besides the code is not used: not as an address, not as a name.
new_case extra-fields
request "{\"code\":\"$CODE\",\"origin\":\"http://evil.example\",\"name\":\"x; touch $root/pwned\",\"dashboard\":\"https://evil.example\",\"requested_at\":\"2026-01-01T00:00:00Z\"}"
connect
check "status is done" status_is "done"
check "the address is still the loopback one" [ "$(cat "$FAKE/curl.log")" = "http://127.0.0.1:3999/install" ]
check "the name is still the hostname" [ "$(cat "$FAKE/install.args")" = "--code $CODE --name server-a" ]
check "nothing was executed from the request" [ ! -e "$root/pwned" ]

# ---- the address comes from .env, built here ---------------------------------------------------------------------------
new_case default-port
printf 'KEELSON_VERSION=v0.1.0\n' >"$dir/.env"
request_code "$CODE"
connect
check "without KEELSON_PORT the port is 3000" [ "$(cat "$FAKE/curl.log")" = "http://127.0.0.1:3000/install" ]

new_case domain
printf 'KEELSON_VERSION=v0.1.0\nKEELSON_PORT=3999\nKEELSON_DOMAIN=keelson.example.com\n' >"$dir/.env"
: >"$FAKE/projects-dir"
request_code "$CODE"
connect
check "an install served at a domain still uses the loopback address: the agent does not depend on the public name" [ "$(cat "$FAKE/curl.log")" = "http://127.0.0.1:3999/install" ]
check "and it goes through" status_is "done"
check "it writes the route of the dashboard for the agent that will drive Caddy" has "$agent_dir/config/projects.d/keelson.yaml" '{host: keelson.example.com, upstream: "http://127.0.0.1:3999"}'
check "the route belongs to a project named keelson, marked as the dashboard's" has "$agent_dir/config/projects.d/keelson.yaml" 'keelson.dashboard: "true"'
check "no temporary file is left beside it" [ -z "$(find "$agent_dir/config/projects.d" -name '*.new')" ]

new_case no-domain-no-route
request_code "$CODE"
connect
check "an install served on the loopback address writes no route" [ ! -e "$agent_dir/config/projects.d/keelson.yaml" ]

bad_env() { # name, .env content, expected text
  new_case "env-$1"
  printf '%s\n' "$2" >"$dir/.env"
  request_code "$CODE"
  connect
  check "($1) exits non-zero" [ "$rc" -ne 0 ]
  check "($1) status is failed" status_is failed
  check "($1) the message says why" has "$status_file" "$3"
  check "($1) nothing was downloaded" [ "$(curl_calls)" = 0 ]
  check "($1) nothing was executed" [ ! -e "$root/pwned" ]
}
bad_env port-injection "KEELSON_PORT=3000; touch $root/pwned" "KEELSON_PORT"
bad_env port-text "KEELSON_PORT=abc" "KEELSON_PORT"
bad_env port-zero "KEELSON_PORT=0" "KEELSON_PORT"
bad_env port-too-big "KEELSON_PORT=70000" "KEELSON_PORT"
bad_env port-long "KEELSON_PORT=0000000003000" "KEELSON_PORT"

# ---- requests that must be refused ------------------------------------------------------------------------------------
refused() { # name, request body, expected text in the message
  new_case "refused-$1"
  request "$2"
  connect
  check "($1) exits non-zero" [ "$rc" -ne 0 ]
  check "($1) status is failed" status_is failed
  check "($1) the message says why" has "$status_file" "$3"
  check "($1) status is valid JSON" json_valid
  check "($1) the request file is gone" [ ! -e "$dir/run/connect-request.json" ]
  check "($1) nothing was downloaded" [ "$(curl_calls)" = 0 ]
  check "($1) the installer was not run" not install_ran
  check "($1) nothing was executed from the request" [ ! -e "$root/pwned" ]
  check "($1) no temporary files left" no_leftovers
}
refused_code() { # name, code text: as a request the dashboard could never write
  refused "$1" "$(printf '{"code":"%s","requested_at":"x"}' "$2")" "The request is not valid"
}
refused_code semicolon "aaaaaaaaaaaaaaaaaaaaaaaa;touch $root/pwned"
refused_code semicolon-exact-length "aaaaaaaaaaaaaaaaaaaaaaaaaaaaa;t;"
refused_code subshell "\$(touch $root/pwned)"
refused_code subshell-exact-length "aaaaaaaaaaaaaaaaaaaaaaaaa\$(id)aa"
refused_code backtick "aaaaaaaaaaaaaaaaaaaaaaaaaa\`id\`aaaa"
refused_code quote "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'"
refused_code space "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa "
refused_code newline "aaaaaaaaaaaaaaaa
aaaaaaaaaaaaaaaa"
refused_code escaped-newline 'aaaaaaaaaaaaaaaa\naaaaaaaaaaaaaaa'
refused_code too-short "AbCdEfGhIjKlMnOpQrStUvWxYz01234"
refused_code too-long "AbCdEfGhIjKlMnOpQrStUvWxYz0123456"
refused_code empty ""
refused_code slash "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/a"
refused_code plus "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaa+a"
refused_code dot "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.a"
refused_code non-ascii "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaé"
refused "no-code" '{"requested_at":"2026-01-01T00:00:00Z"}' "it must carry one code"
refused "number-code" '{"code":12345678901234567890123456789012}' "it must carry one code"
refused "two-codes" "{\"code\":\"$CODE\",\"code\":\"$CODE\"}" "it must carry one code"
refused "garbage" 'not json at all' "it must carry one code"
refused "empty-file" '' "it must carry one code"
refused "array" "[\"$CODE\"]" "it must carry one code"

# A request that is a link to somewhere else is not followed, and the link is removed.
new_case symlink
printf '{"code":"%s"}' "$CODE" >"$root/symlink/target.json"
ln -s "$root/symlink/target.json" "$dir/run/connect-request.json"
connect
check "a request that is a symbolic link is refused" status_is failed
check "the link is gone" [ ! -L "$dir/run/connect-request.json" ]
check "what it pointed at is untouched" [ -f "$root/symlink/target.json" ]
check "nothing was downloaded" [ "$(curl_calls)" = 0 ]

# A request far larger than anything the dashboard writes is read only as far as its first block.
new_case huge
{ printf '{"requested_at":"%s",' "$(head -c 20000 /dev/zero | tr '\0' 'a')"; printf '"code":"%s"}' "$CODE"; } >"$dir/run/connect-request.json"
connect
check "a request with the code past the first 4 KiB is refused" status_is failed
check "nothing was downloaded" [ "$(curl_calls)" = 0 ]

# ---- nothing to do ----------------------------------------------------------------------------------------------------
new_case no-request
connect
check "no request: exits zero" [ "$rc" -eq 0 ]
check "no request: no status is written" [ ! -e "$status_file" ]
check "no request: no log is written" [ ! -e "$dir/connect.log" ]
check "no request: nothing was downloaded" [ "$(curl_calls)" = 0 ]

# ---- an agent is already here -----------------------------------------------------------------------------------------
new_case already-etc
mkdir -p "$agent_dir"
request_code "$CODE"
connect
check "exits non-zero" [ "$rc" -ne 0 ]
check "status is failed" status_is failed
check "the message says an agent is already installed" has "$status_file" "already installed"
check "the request file is gone" [ ! -e "$dir/run/connect-request.json" ]
check "the code was not spent: nothing was downloaded" [ "$(curl_calls)" = 0 ]
check "the installer was not run" not install_ran
check "the existing agent directory is untouched" [ -d "$agent_dir" ]

new_case already-unit
: >"$sysd/keelson-agent.service"
request_code "$CODE"
connect
check "a keelson-agent unit alone counts as installed" status_is failed
check "and says so" has "$status_file" "already installed"
check "nothing was downloaded" [ "$(curl_calls)" = 0 ]

# ---- docker is missing ------------------------------------------------------------------------------------------------
new_case no-docker
path_for=$root/bin-nodocker
request_code "$CODE"
connect
path_for=
check "exits non-zero" [ "$rc" -ne 0 ]
check "status is failed" status_is failed
check "the message says Docker is missing" has "$status_file" "Docker is not installed"
check "the code was not spent: nothing was downloaded" [ "$(curl_calls)" = 0 ]
check "the installer was not run" not install_ran

# ---- the install fails ------------------------------------------------------------------------------------------------
new_case install-fails
echo fail >"$FAKE/scenario"
request_code "$CODE"
connect
check "exits non-zero" [ "$rc" -ne 0 ]
check "status is failed" status_is failed
check "the phase says installing" [ "$(field phase)" = installing ]
check "the message carries the installer's last line" has "$status_file" "the agent did not start: boom"
check "the message says where the log is" has "$status_file" "$dir/connect.log"
check "finished_at is set" [ -n "$(field finished_at)" ]
check "status is valid JSON" json_valid
check "the log holds the installer's output" has "$dir/connect.log" "boom"
check "no temporary files left" no_leftovers
check "the lock is released" sh -c "! [ -e '$dir/.update.lock.d' ]"
request_code "$CODE"
echo ok >"$FAKE/scenario"
connect
check "a new request after a failure goes through" status_is "done"

new_case download-fails
: >"$FAKE/curl-fails"
request_code "$CODE"
connect
check "exits non-zero" [ "$rc" -ne 0 ]
check "status is failed" status_is failed
check "the phase says downloading" [ "$(field phase)" = downloading ]
check "it says nothing was changed" has "$status_file" "Nothing was changed"
check "the installer was not run" not install_ran

new_case not-a-script
printf 'if then fi ((\n' >"$FAKE/install-script"
request_code "$CODE"
connect
check "an answer that is not a script is refused" status_is failed
check "the installer was not run" not install_ran

new_case empty-answer
: >"$FAKE/install-script"
request_code "$CODE"
connect
check "an empty answer is refused" status_is failed

# ---- the name ---------------------------------------------------------------------------------------------------------
named() { # name, hostname, expected name
  new_case "name-$1"
  printf '%s\n' "$2" >"$FAKE/hostname"
  request_code "$CODE"
  connect
  check "($1) status is done" status_is "done"
  check "($1) the name is $3" [ "$(cat "$FAKE/install.args")" = "--code $CODE --name $3" ]
}
named plain "vps.example" "vps.example"
named spaces "My Host" "My-Host"
named leading-dash "-weird" "weird"
# shellcheck disable=SC2016
named shell-characters 'a$(id);b' "a--id--b"
named empty "" "this-machine"
named long "$(printf 'h%.0s' $(seq 1 100))" "$(printf 'h%.0s' $(seq 1 60))"

# ---- the status while it runs, and two at once ------------------------------------------------------------------------
new_case replaces-old-status
printf '%s\n' '{"state":"done","phase":"done","name":"old","message":"old","started_at":"a","finished_at":"b"}' >"$status_file"
request_code "$CODE"
echo block >"$FAKE/scenario"
(connect) &
first=$!
n=0
while [ ! -f "$FAKE/blocked" ] && [ "$n" -lt 100 ]; do command -p sleep 0.1; n=$((n + 1)); done
check "while it runs the status is running" status_is running
check "and the phase is installing" [ "$(field phase)" = installing ]
check "and it names the machine" [ "$(field name)" = server-a ]
check "and it was not finished" [ -z "$(field finished_at)" ]
check "and it is not the old run's" lacks "$status_file" '"message":"old"'
check "and the request is already gone: it cannot loop" [ ! -e "$dir/run/connect-request.json" ]
# A second request arrives during the run.
request_code "BbCdEfGhIjKlMnOpQrStUvWxYz012345"
second_out=$root/replaces-old-status/second-out
PATH=$root/bin KEELSON_AGENT_DIR=$agent_dir KEELSON_SYSTEMD_DIR=$sysd "$sh_bin" "$connect_sh" --dir "$dir" >"$second_out" 2>&1
second_rc=$?
check "the second run is refused" [ "$second_rc" -ne 0 ]
check "it says another update or connection is running" has "$second_out" "another update or connection is running"
check "the second request is left for when the first is over" [ -e "$dir/run/connect-request.json" ]
check "the first run's status was not touched" status_is running
check "the second run did not install anything" [ "$(wc -l <"$FAKE/install.args" | tr -d ' ')" = 1 ]
echo go >"$FAKE/go"
wait "$first"
check "the first run ends done" status_is "done"
check "only the first code was used" [ "$(cat "$FAKE/install.args")" = "--code $CODE --name server-a" ]

# An update that is running holds the same lock: a connection waits for it too.
new_case update-running
request_code "$CODE"
exec 8>"$dir/.update.lock"
if command -v flock >/dev/null 2>&1; then
  flock -n 8
  connect
  check "while update.sh holds the lock the request is refused" [ "$rc" -ne 0 ]
  check "and left in place" [ -e "$dir/run/connect-request.json" ]
  check "and no status is written" [ ! -e "$status_file" ]
  check "and nothing was downloaded" [ "$(curl_calls)" = 0 ]
  flock -u 8
  connect
  check "once the lock is free the request goes through" status_is "done"
fi
exec 8>&-

# A lock left by a run that died does not block the next one (mkdir fallback of a machine without flock).
new_case stale-lock
mkdir "$dir/.update.lock.d"
(exit 0) &
dead=$!
wait "$dead"
printf '%s' "$dead" >"$dir/.update.lock.d/pid"
request_code "$CODE"
connect
check "a stale lock does not block" status_is "done"

# ---- a run that is stopped does not leave a status that says running ---------------------------------------------------
new_case killed
echo block >"$FAKE/scenario"
request_code "$CODE"
PATH=$root/bin KEELSON_AGENT_DIR=$agent_dir KEELSON_SYSTEMD_DIR=$sysd "$sh_bin" "$connect_sh" --dir "$dir" >"$out" 2>&1 &
runner=$!
n=0
while [ ! -f "$FAKE/blocked" ] && [ "$n" -lt 100 ]; do command -p sleep 0.1; n=$((n + 1)); done
kill -TERM "$runner" 2>/dev/null
echo go >"$FAKE/go"
wait "$runner" 2>/dev/null
check "a run that was terminated reports a failure, not running" status_is failed
check "and says it stopped unexpectedly" has "$status_file" "stopped unexpectedly"

echo
if [ "$failures" -ne 0 ]; then
  printf 'connect-test: %s of %s checks failed\n' "$failures" "$checks"
  exit 1
fi
printf 'connect-test: %s checks passed\n' "$checks"
