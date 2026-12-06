#!/bin/sh
# Tests deploy/address.sh, the host side of Settings, Address: it runs as root on a file the dashboard container wrote and moves the
# dashboard to another domain. docker and curl are stand-ins (stubs on a PATH of their own, so a real docker on the machine never
# counts); the agent's configuration and the install directory are folders of the test. Runs anywhere with a POSIX shell, in CI too.
#
#   /usr/bin/sh deploy/tests/address-test.sh
#   ADDRESS_SH=/tmp/changed-address.sh /usr/bin/sh deploy/tests/address-test.sh    # a changed copy: the checks must fail
set -u

here=$(cd "$(dirname "$0")" && pwd)
address_sh=${ADDRESS_SH:-$here/../address.sh}
root=$(mktemp -d "${TMPDIR:-/tmp}/keelson-address-sh-test.XXXXXX") || exit 1
root=$(cd "$root" && pwd) || exit 1
trap 'rm -rf "$root"' EXIT INT TERM
export FAKE="$root/fake"
mkdir -p "$FAKE" "$root/bin" "$root/bin-nodocker"
failures=0
checks=0

for tool in sh date sed tr cut grep dd cat rm mv cp mkdir mktemp chmod uname flock kill head tail cmp ls; do
  p=$(command -v "$tool" 2>/dev/null || true)
  case $p in /*) ;; *) p=; for d in /usr/bin /bin; do [ -x "$d/$tool" ] && { p=$d/$tool; break; }; done ;; esac
  [ -z "$p" ] || { ln -s "$p" "$root/bin/$tool"; ln -s "$p" "$root/bin-nodocker/$tool"; }
done
sh_bin=$root/bin/sh

# docker records its calls and what .env and the route held when `compose up` ran; `up` fails while $FAKE/up-fails exists.
cat >"$root/bin/docker" <<'EOF'
#!/bin/sh
printf '%s\n' "$*" >>"$FAKE/docker.log"
if [ "$1 $2" = "compose up" ]; then
  printf 'domain=%s\n' "$(sed -n 's/^KEELSON_DOMAIN=//p' .env)" >>"$FAKE/up.log"
  [ ! -f "$FAKE/up-fails" ] || exit 1
fi
exit 0
EOF
# curl answers the health check only for the names listed in $FAKE/answers, and records how it was asked.
cat >"$root/bin/curl" <<'EOF'
#!/bin/sh
printf '%s\n' "$*" >>"$FAKE/curl.log"
for a in "$@"; do url=$a; done
name=${url#https://}
name=${name%%/*}
grep -qx "$name" "$FAKE/answers" 2>/dev/null
EOF
printf '#!/bin/sh\nexit 0\n' >"$root/bin/sleep"
chmod +x "$root/bin/docker" "$root/bin/curl" "$root/bin/sleep"
cp "$root/bin/sleep" "$root/bin-nodocker/sleep"

pass() { checks=$((checks + 1)); }
fail() { checks=$((checks + 1)); failures=$((failures + 1)); printf 'FAIL %s: %s\n' "$case_name" "$*"; }
check() { desc=$1; shift; if "$@"; then pass; else fail "$desc"; fi; }
not() { ! "$@"; }
has() { grep -qF -- "$2" "$1"; }

OLD=keelson.example.com
NEW=keelson.example.org

new_case() { # name
  case_name=$1
  dir=$root/$1/keelson
  agent=$root/$1/etc-keelson
  out=$root/$1/out
  rm -rf "${root:?}/$1" "$FAKE"
  mkdir -p "$FAKE" "$dir/run" "$agent/config/projects.d"
  chmod 755 "$dir/run"
  printf 'KEELSON_VERSION=v0.1.0\nKEELSON_PORT=3999\nKEELSON_DOMAIN=%s\nCOMPOSE_FILE=compose.yaml:compose.tls.yaml\n' "$OLD" >"$dir/.env"
  chmod 600 "$dir/.env"
  : >"$FAKE/docker.log"
  : >"$FAKE/curl.log"
  : >"$FAKE/up.log"
  printf '%s\n' "$NEW" "$OLD" >"$FAKE/answers"
  route=$agent/config/projects.d/keelson.yaml
  write_route
  status_file=$dir/run/address-status.json
}
write_route() {
  cat >"$route" <<EOF
schema: 2
kind: project
project: keelson
labels:
  keelson.dashboard: "true"
routes:
  - {host: $OLD, upstream: "http://127.0.0.1:3999"}
EOF
  chmod 640 "$route"
  cp "$route" "$route.orig"
}
request() { printf '%s' "$1" >"$dir/run/address-request.json"; }
request_domain() { request "{\"domain\":\"$1\",\"requested_at\":\"2026-01-01T00:00:00Z\"}"; }
run_address() {
  PATH=${path_for:-$root/bin} KEELSON_AGENT_DIR=$agent KEELSON_ADDRESS_WAIT=${wait:-3} "$sh_bin" "$address_sh" --dir "$dir" >"$out" 2>&1
  rc=$?
}
field() { sed -n "s/.*\"$1\":\"\([^\"]*\)\".*/\1/p" "$status_file"; }
status_is() { [ -f "$status_file" ] && [ "$(field state)" = "$1" ]; }
env_domain() { sed -n 's/^KEELSON_DOMAIN=//p' "$dir/.env"; }
route_host() { sed -n 's/.*host: *\([^,} ]*\).*/\1/p' "$route"; }
no_leftovers() { [ -z "$(find "$dir" "$agent" -name '.address.??????' -o -name '.address-status.*' -o -name '.address-probe*' -o -name '*.keelson-address' | head -n 1)" ]; }
json_valid() { command -v python3 >/dev/null 2>&1 || return 0; python3 -m json.tool "$status_file" >/dev/null 2>&1; }
path_for=
wait=

# ---- a request that goes through ---------------------------------------------------------------------------------------
new_case valid
request_domain "$NEW"
run_address
check "exits zero" [ "$rc" -eq 0 ]
check "status is done" status_is "done"
check "the phase is done" [ "$(field phase)" = "done" ]
check "from and to are in the status" [ "$(field from)" = "$OLD" ] && [ "$(field to)" = "$NEW" ]
check "the message says where the dashboard is" has "$status_file" "https://$NEW"
check "finished_at is set" [ -n "$(field finished_at)" ]
check "the status is valid JSON" json_valid
check "the request file is gone" [ ! -e "$dir/run/address-request.json" ]
check ".env names the new domain" [ "$(env_domain)" = "$NEW" ]
check ".env keeps its other lines" has "$dir/.env" "KEELSON_PORT=3999" && has "$dir/.env" "COMPOSE_FILE=compose.yaml:compose.tls.yaml"
check ".env stays private to root (0600)" [ "$(find "$dir/.env" -perm 600 | wc -l | tr -d ' ')" = 1 ]
check "the route of the dashboard names the new domain" [ "$(route_host)" = "$NEW" ]
check "the rest of the route file is as it was" [ "$(sed "s/$NEW/$OLD/" "$route")" = "$(cat "$route.orig")" ]
check "the route file keeps its mode" [ "$(find "$route" -perm 640 | wc -l | tr -d ' ')" = 1 ]
check "the stack was started once, with the new .env" [ "$(grep -c '^compose up -d --wait' "$FAKE/docker.log")" = 1 ] && has "$FAKE/up.log" "domain=$NEW"
check "it asked Caddy of this machine for the new name" has "$FAKE/curl.log" "--resolve $NEW:443:127.0.0.1" && has "$FAKE/curl.log" "https://$NEW/api/health"
check "the certificate is checked (no -k) outside of tests" not has "$FAKE/curl.log" " -k "
check "the log has the output of the run" [ -s "$dir/address.log" ]
check "no temporary file is left" no_leftovers

# ---- no agent here, or an agent whose route is not the one we know ---------------------------------------------------------
new_case no-route
rm -f "$route"
request_domain "$NEW"
run_address
check "an install with no agent file just changes .env" [ "$rc" -eq 0 ] && status_is "done" && [ "$(env_domain)" = "$NEW" ]
check "and creates no route file" [ ! -e "$route" ]

new_case route-other
cat >"$route" <<EOF
schema: 2
kind: project
project: keelson
routes:
  - {host: other.example.com, upstream: "http://127.0.0.1:3999"}
EOF
cp "$route" "$route.orig"
request_domain "$NEW"
run_address
check "a route that does not name the old domain is left as it is" [ "$rc" -eq 0 ] && cmp -s "$route" "$route.orig"

new_case route-longer-name
cat >"$route" <<EOF
routes:
  - {host: sub.$OLD, upstream: "http://127.0.0.1:3999"}
  - {host: $OLD.evil.example, upstream: "http://127.0.0.1:3999"}
EOF
cp "$route" "$route.orig"
request_domain "$NEW"
run_address
check "a host that only contains the old name is not touched" cmp -s "$route" "$route.orig"

new_case route-block-style
cat >"$route" <<EOF
routes:
  - host: "$OLD"
    upstream: "http://127.0.0.1:3999"
  - host: $OLD
    upstream: "http://127.0.0.1:3999"
EOF
request_domain "$NEW"
run_address
check "block style, quoted or not, is changed too" [ "$(grep -c "host: \"$NEW\"\|host: $NEW\$" "$route")" = 2 ] && not has "$route" "$OLD"

# ---- the new address does not answer: the way back -----------------------------------------------------------------------------
new_case no-answer
printf '%s\n' "$OLD" >"$FAKE/answers"
request_domain "$NEW"
run_address
check "exits non-zero" [ "$rc" -ne 0 ]
check "status is rolled_back" status_is rolled_back
check "the message names the cause and says the old address is back" has "$status_file" "did not answer" && has "$status_file" "back at $OLD"
check ".env is as it was" [ "$(env_domain)" = "$OLD" ] && [ "$(cat "$dir/.env" | wc -l | tr -d ' ')" = 4 ]
check "and private to root" [ "$(find "$dir/.env" -perm 600 | wc -l | tr -d ' ')" = 1 ]
check "the route file is as it was" cmp -s "$route" "$route.orig"
check "its mode is kept" [ "$(find "$route" -perm 640 | wc -l | tr -d ' ')" = 1 ]
check "the stack was started again, with the old name" [ "$(grep -c '^compose up -d --wait' "$FAKE/docker.log")" = 2 ] && [ "$(sed -n 2p "$FAKE/up.log")" = "domain=$OLD" ]
check "it waited for the old address" has "$FAKE/curl.log" "https://$OLD/api/health"
check "the status is valid JSON" json_valid
check "no temporary file is left" no_leftovers

new_case start-fails
: >"$FAKE/up-fails"
request_domain "$NEW"
run_address
check "a stack that does not start is rolled back too, and says it could not be started again" status_is failed && has "$status_file" "could not be started again"
check "the files are put back" [ "$(env_domain)" = "$OLD" ] && cmp -s "$route" "$route.orig"

new_case back-fails
printf '%s\n' "nothing.example.com" >"$FAKE/answers"
request_domain "$NEW"
run_address
check "when even the old address does not answer the status is failed, not rolled_back" status_is failed && has "$status_file" "could not be started again"
check "the files are still put back" [ "$(env_domain)" = "$OLD" ] && cmp -s "$route" "$route.orig"

# ---- requests that must be refused: nothing is changed, nothing is run --------------------------------------------------------------
refused() { # name, request body, expected text in the message
  new_case "refused-$1"
  request "$2"
  run_address
  check "($1) exits non-zero" [ "$rc" -ne 0 ]
  check "($1) status is failed" status_is failed
  check "($1) the message says why" has "$status_file" "$3"
  check "($1) .env and the route are as they were" [ "$(env_domain)" = "$OLD" ] && cmp -s "$route" "$route.orig"
  check "($1) docker was not called" [ ! -s "$FAKE/docker.log" ]
  check "($1) nothing was executed" [ ! -e "$root/pwned" ]
  check "($1) the request file is gone" [ ! -e "$dir/run/address-request.json" ]
  check "($1) the status is valid JSON" json_valid
}
bad_domain() { # label, domain
  refused "$1" "{\"domain\":\"$2\"}" "not a domain name"
}
bad_domain upper "Keelson.Example.org"
bad_domain ip "203.0.113.5"
bad_domain ip-like "1.2.3.4"
bad_domain digits-tld "keelson.123"
bad_domain one-label "keelson"
bad_domain leading-dot ".example.org"
bad_domain trailing-dot "keelson.example.org."
bad_domain double-dot "a..example.org"
bad_domain leading-hyphen "-a.example.org"
bad_domain trailing-hyphen "a-.example.org"
bad_domain hyphen-label "a.-b.example.org"
bad_domain scheme "https://keelson.example.org"
bad_domain port "keelson.example.org:8443"
bad_domain path "keelson.example.org/x"
bad_domain space "keelson example.org"
bad_domain semicolon "keelson.example.org;touch $root/pwned"
bad_domain command-substitution "\$(touch $root/pwned).example.org"
bad_domain backtick "\`touch $root/pwned\`.example.org"
bad_domain newline "a.example.org\\nb.example.org"
bad_domain wildcard "*.example.org"
bad_domain underscore "a_b.example.org"
bad_domain unicode "kéelson.example.org"
bad_domain slash-in-env "a/b.example.org"
bad_domain long-label "$(printf 'a%.0s' $(seq 1 64)).example.org"
bad_domain long-name "$(printf 'a%.0s' $(seq 1 60)).$(printf 'b%.0s' $(seq 1 60)).$(printf 'c%.0s' $(seq 1 60)).$(printf 'd%.0s' $(seq 1 60)).$(printf 'e%.0s' $(seq 1 20)).org"
bad_domain empty ""
refused missing-member '{"other":"x.example.org"}' "must carry one domain"
refused empty-file "" "must carry one domain"
refused two-members '{"domain":"a.example.org","domain":"b.example.org"}' "must carry one domain"
refused garbage 'not json at all' "must carry one domain"
refused number '{"domain":42}' "must carry one domain"

new_case same-domain
request_domain "$OLD"
run_address
check "the current domain is refused" [ "$rc" -ne 0 ] && status_is failed && has "$status_file" "already served at $OLD"
check "and nothing is called" [ ! -s "$FAKE/docker.log" ]

new_case no-domain-in-env
printf 'KEELSON_VERSION=v0.1.0\n' >"$dir/.env"
request_domain "$NEW"
run_address
check "an install not served at a domain is refused, with what to run" status_is failed && has "$status_file" "install.sh again with --domain $NEW"
check "and nothing is called" [ ! -s "$FAKE/docker.log" ]

new_case no-docker
request_domain "$NEW"
path_for=$root/bin-nodocker
run_address
path_for=
check "without docker it fails before changing anything" status_is failed && has "$status_file" "docker is not installed" && [ "$(env_domain)" = "$OLD" ]

new_case injected-fields
request "{\"domain\":\"$NEW\",\"from\":\"x\",\"dir\":\"/etc\",\"cmd\":\"touch $root/pwned\",\"requested_at\":\"2026-01-01T00:00:00Z\"}"
run_address
check "only the domain of a request is used" status_is "done" && [ ! -e "$root/pwned" ] && [ "$(env_domain)" = "$NEW" ]

new_case no-request
run_address
check "without a request there is nothing to do" [ "$rc" -eq 0 ] && has "$out" "nothing to do" && [ ! -e "$status_file" ]

new_case symlink-request
printf '%s' "{\"domain\":\"$NEW\"}" >"$root/elsewhere"
ln -s "$root/elsewhere" "$dir/run/address-request.json"
run_address
check "a symlink is not a request: refused, and the link is removed" status_is failed && [ ! -e "$dir/run/address-request.json" ] && [ -e "$root/elsewhere" ]

new_case lock-held
request_domain "$NEW"
(
  exec 9>"$dir/.update.lock"
  command -v flock >/dev/null 2>&1 && flock -n 9 && run_address && echo "$rc" >"$root/lock-rc"
)
waited() { [ -e "$root/lock-rc" ] && [ "$(cat "$root/lock-rc")" -ne 0 ] && [ -e "$dir/run/address-request.json" ] && [ "$(env_domain)" = "$OLD" ]; }
check "while another run holds the lock the request waits (file kept, nothing changed)" waited

echo
if [ "$failures" -ne 0 ]; then
  printf 'address-test: %s of %s checks failed\n' "$failures" "$checks"
  exit 1
fi
printf 'address-test: %s checks passed\n' "$checks"
