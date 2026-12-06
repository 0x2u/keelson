#!/bin/sh
# shellcheck disable=SC2016 # the checks look for text that holds ${...}, which must not expand
# Tests the part of deploy/install.sh that decides how the dashboard is served: the public IPv4 address of the machine and the sslip.io
# name made from it, --domain and --private, the files written for HTTPS (one Caddy per machine: host network, admin API on the loopback
# address), what .env holds, the checks that HTTPS answers and what is said when it does not. docker, curl, ss, systemctl, id and
# sleep are stand-ins on a PATH of their own: no network is used, so it runs anywhere, in CI too.
#
#   /usr/bin/sh deploy/tests/install-address-test.sh
set -u

here=$(cd "$(dirname "$0")" && pwd)
deploy=$(cd "$here/.." && pwd)
root=$(mktemp -d "${TMPDIR:-/tmp}/keelson-address-test.XXXXXX") || exit 1
root=$(cd "$root" && pwd) || exit 1
trap 'rm -rf "$root"' EXIT INT TERM
export FAKE="$root/fake"
mkdir -p "$FAKE" "$root/bin"
failures=0
checks=0

cat >"$root/bin/docker" <<'EOF'
#!/bin/sh
printf '%s\n' "$*" >>"$FAKE/docker.log"
case $1 in
  info) exit 0 ;;
  inspect) echo 2026-01-01T00:00:00Z ;;
  compose)
    shift
    case $1 in
      version) echo 2.30.0 ;;
      logs) echo "dashboard-1  | Keelson setup token: tok-123" ;;
    esac
    ;;
esac
exit 0
EOF
# curl answers the "what is my address" probes with $FAKE/probe (one line per probe, in order; the last one repeats) and the check of
# https://NAME/api/health with success unless $FAKE/https-fails exists. Every call is logged.
REAL_CURL=$(command -v curl || true)
export REAL_CURL
cat >"$root/bin/curl" <<'EOF'
#!/bin/sh
printf '%s\n' "$*" >>"$FAKE/curl.log"
for a in "$@"; do url=$a; done
case " $* " in *" file://"*) exec "$REAL_CURL" "$@" ;; esac
case $url in
  https://*/api/health) [ ! -f "$FAKE/https-fails" ] || exit 7; exit 0 ;;
  https://api.ipify.org | https://ifconfig.me/ip | https://icanhazip.com | https://checkip.amazonaws.com)
    n=$(cat "$FAKE/probe.n" 2>/dev/null || echo 0)
    n=$((n + 1))
    printf '%s' "$n" >"$FAKE/probe.n"
    [ -f "$FAKE/probe" ] || exit 6
    line=$(sed -n "${n}p" "$FAKE/probe")
    [ -n "$line" ] || line=$(tail -n 1 "$FAKE/probe")
    [ "$line" != FAIL ] || exit 28
    printf '%s\n' "$line"
    exit 0
    ;;
esac
exit 22
EOF
# ss lists a listener for each port named in $FAKE/busy (80, 443, 2019).
cat >"$root/bin/ss" <<'EOF'
#!/bin/sh
for a in "$@"; do spec=$a; done
port=${spec##*:}
if [ -f "$FAKE/busy" ] && grep -qx "$port" "$FAKE/busy"; then echo "LISTEN 0 4096 0.0.0.0:$port 0.0.0.0:* users:((\"nginx\",pid=1,fd=6))"; fi
exit 0
EOF
cat >"$root/bin/systemctl" <<'EOF'
#!/bin/sh
printf '%s\n' "$*" >>"$FAKE/systemctl.log"
exit 0
EOF
cat >"$root/bin/id" <<'EOF'
#!/bin/sh
if [ "${1:-}" = -u ] && [ -f "$FAKE/root" ]; then echo 0; elif [ "${1:-}" = -u ]; then echo 1000; else /usr/bin/id "$@"; fi
EOF
printf '#!/bin/sh\nexit 0\n' >"$root/bin/sleep"
chmod +x "$root/bin/docker" "$root/bin/curl" "$root/bin/ss" "$root/bin/systemctl" "$root/bin/id" "$root/bin/sleep"

pass() { checks=$((checks + 1)); }
fail() {
  checks=$((checks + 1))
  failures=$((failures + 1))
  printf 'FAIL %s: %s\n' "$case_name" "$*"
  [ ! -f "${out:-}" ] || tail -n 6 "$out" | sed 's/^/    | /'
}
check() { desc=$1; shift; if "$@"; then pass; else fail "$desc"; fi; }
not() { ! "$@"; }
has() { grep -qF -- "$2" "$1"; }

new_case() { # name [root]
  case_name=$1
  dir=$root/$1/keelson
  sysd=$root/$1/systemd
  out=$root/$1/out
  rm -rf "${root:?}/$1" "$FAKE"
  mkdir -p "$root/$1" "$FAKE"
  : >"$FAKE/docker.log"
  : >"$FAKE/curl.log"
  : >"$FAKE/systemctl.log"
  [ "${2:-}" != root ] || : >"$FAKE/root"
}
probe() { printf '%s\n' "$@" >"$FAKE/probe"; }
install() { # args
  PATH=$root/bin:$PATH KEELSON_IMAGE=keelson-test KEELSON_PORT=39999 KEELSON_SYSTEMD_DIR=$sysd KEELSON_TLS_WAIT=2 \
    sh "$deploy/install.sh" --dir "$dir" "$@" >"$out" 2>&1
  rc=$?
}
probes_made() { grep -c -E 'api.ipify.org|ifconfig.me|icanhazip.com|checkip.amazonaws.com' "$FAKE/curl.log" || true; }
domain_of() { sed -n 's/^KEELSON_DOMAIN=//p' "$dir/.env" 2>/dev/null; }

# ---- a machine with a public address ------------------------------------------------------------------------------------
new_case public-ip
probe 198.51.100.7
install
check "installs" [ "$rc" -eq 0 ]
check "the name is the dashed address under sslip.io" [ "$(domain_of)" = 198-51-100-7.sslip.io ]
check ".env turns HTTPS on with the compose files" has "$dir/.env" "COMPOSE_FILE=compose.yaml:compose.tls.yaml"
check "the TLS compose file and the Caddyfile are placed" cmp -s "$deploy/compose.tls.yaml" "$dir/compose.tls.yaml" && cmp -s "$deploy/Caddyfile" "$dir/Caddyfile"
check ".env holds choices only: version, domain, compose files, port, image" [ "$(sed 's/=.*//' "$dir/.env" | sort | tr '\n' ' ')" = "COMPOSE_FILE KEELSON_DOMAIN KEELSON_IMAGE KEELSON_PORT KEELSON_VERSION " ]
check "no test hook leaks into a normal install's .env" not has "$dir/.env" KEELSON_PROXY_TLS
check "it says which name it picked and why" has "$out" "https://198-51-100-7.sslip.io"
check "it says how to opt out" has "$out" "--private"
check "the link carries the token over HTTPS" has "$out" "Open:   https://198-51-100-7.sslip.io/setup#token=tok-123"
check "HTTPS answered: no warning" not has "$out" "HTTPS does not answer yet"
check "the check asks Caddy on this machine under the name" has "$FAKE/curl.log" "--resolve 198-51-100-7.sslip.io:443:127.0.0.1"
check "a real certificate is checked: no -k" not has "$FAKE/curl.log" " -k "
check "the stack is started" has "$FAKE/docker.log" "compose up -d --wait"

# The probes: the first answer that is a public address wins; a service that fails or answers nonsense is skipped.
new_case probes-skip-bad
probe FAIL "<html>nope</html>" 192.168.1.9 203.0.113.9
install
check "the fifth answer is not needed: the fourth probe is the last one" [ "$(domain_of)" = 203-0-113-9.sslip.io ]
check "four probes at most were made" [ "$(probes_made)" -le 4 ]
check "each probe has a short timeout" has "$FAKE/curl.log" "--max-time"

new_case probes-stop-at-first
probe 8.8.8.8 1.1.1.1
install
check "the first public answer is the address" [ "$(domain_of)" = 8-8-8-8.sslip.io ]
check "and only one probe was made" [ "$(probes_made)" = 1 ]

# Which addresses are public.
addr_case() { # address, expected: yes|no
  new_case "addr-$1"
  probe "$1"
  install
  if [ "$2" = yes ]; then
    check "$1 is public: a name is made" [ "$(domain_of)" = "$(printf '%s' "$1" | tr . -).sslip.io" ]
  else
    check "$1 is not public: no name" [ -z "$(domain_of)" ]
    check "$1: the machine stays private, and says so" has "$out" "No public IPv4 address was found"
    check "$1: no TLS files" [ ! -e "$dir/compose.tls.yaml" ]
  fi
}
for a in 8.8.8.8 203.0.113.5 1.1.1.1 172.32.0.1 172.15.255.255 100.63.255.255 100.128.0.1 223.255.255.254 11.0.0.1 192.169.0.1 169.253.1.1; do addr_case "$a" yes; done
for a in 0.1.2.3 10.1.1.1 10.255.255.255 127.0.0.1 169.254.1.1 172.16.0.1 172.31.255.255 192.168.0.1 100.64.0.1 100.127.255.255 224.0.0.1 239.1.1.1 240.0.0.1 255.255.255.255 256.1.1.1 1.2.3 01.2.3.4 1.2.3.4.5 "1.2.3.4 evil" 1.2.3.4. .1.2.3.4 a.b.c.d "<html>"; do addr_case "$a" no; done

new_case no-curl-answer
probe FAIL
install
check "installs on the loopback address" [ "$rc" -eq 0 ]
check "says there is no public address and how to serve over HTTPS" has "$out" "--domain keelson.example.com"
check "the dashboard is on localhost" has "$out" "Open:   http://localhost:39999/setup#token=tok-123"
check "no domain in .env" [ -z "$(domain_of)" ]
check "compose.yaml only" [ ! -e "$dir/Caddyfile" ] && not has "$dir/.env" COMPOSE_FILE

# ---- the hook ---------------------------------------------------------------------------------------------------------
new_case hook-ip
probe 8.8.8.8
PATH=$root/bin:$PATH KEELSON_PUBLIC_IP=203.0.113.5 KEELSON_IMAGE=keelson-test KEELSON_PORT=39999 KEELSON_SYSTEMD_DIR=$sysd KEELSON_TLS_WAIT=2 \
  sh "$deploy/install.sh" --dir "$dir" >"$out" 2>&1
rc=$?
check "KEELSON_PUBLIC_IP is taken as the address" [ "$rc" -eq 0 ] && [ "$(domain_of)" = 203-0-113-5.sslip.io ]
check "and nothing is probed" [ "$(probes_made)" = 0 ]

new_case hook-ip-private
PATH=$root/bin:$PATH KEELSON_PUBLIC_IP=10.0.0.4 KEELSON_IMAGE=keelson-test KEELSON_PORT=39999 KEELSON_SYSTEMD_DIR=$sysd \
  sh "$deploy/install.sh" --dir "$dir" >"$out" 2>&1
rc=$?
check "a private KEELSON_PUBLIC_IP is refused" [ "$rc" -ne 0 ] && has "$out" "not a public IPv4 address"
check "nothing was started" not has "$FAKE/docker.log" "compose up"

new_case hook-tls-internal
PATH=$root/bin:$PATH KEELSON_PUBLIC_IP=203.0.113.5 KEELSON_TLS_INTERNAL=1 KEELSON_IMAGE=keelson-test KEELSON_PORT=39999 KEELSON_SYSTEMD_DIR=$sysd KEELSON_TLS_WAIT=2 \
  sh "$deploy/install.sh" --dir "$dir" >"$out" 2>&1
rc=$?
check "installs" [ "$rc" -eq 0 ]
check ".env makes Caddy use its own authority" has "$dir/.env" "KEELSON_CADDY_OPTIONS=local_certs"
check ".env tells the dashboard to have the agent's Caddy do the same" has "$dir/.env" "KEELSON_PROXY_TLS=internal"
check "the readiness check accepts that authority" has "$FAKE/curl.log" "-k"

# ---- the flags ----------------------------------------------------------------------------------------------------------
new_case private
probe 8.8.8.8
install --private
check "installs" [ "$rc" -eq 0 ]
check "no probe at all" [ "$(probes_made)" = 0 ]
check "no domain, no TLS files" [ -z "$(domain_of)" ] && [ ! -e "$dir/compose.tls.yaml" ]
check "loopback link" has "$out" "Open:   http://localhost:39999/setup#token=tok-123"
check "says it listens on this machine only" has "$out" "It listens on this machine only"

new_case domain-flag
probe 8.8.8.8
install --domain Keelson.Example.com
check "installs" [ "$rc" -eq 0 ]
check "the domain is the one given, in lower case" [ "$(domain_of)" = keelson.example.com ]
check "no probe: a domain was given" [ "$(probes_made)" = 0 ]
check "it says the name must point here" has "$out" "must point at this machine"
check "the HTTPS link carries the token" has "$out" "Open:   https://keelson.example.com/setup#token=tok-123"

new_case private-and-domain
install --private --domain keelson.example.com
check "the two together are refused" [ "$rc" -ne 0 ] && has "$out" "choose one"
check "nothing was written" [ ! -e "$dir/.env" ]

new_case bad-domain
install --domain "a b.example.com"
check "a domain with a space is refused" [ "$rc" -ne 0 ] && has "$out" "is not a domain name"

# ---- an existing install is never switched by a later run -----------------------------------------------------------------
new_case existing-private
probe 8.8.8.8
install --private
: >"$FAKE/curl.log"
install
check "a re-run without flags works" [ "$rc" -eq 0 ]
check "it does not look for an address" [ "$(probes_made)" = 0 ]
check "and the install stays private" [ -z "$(domain_of)" ] && [ ! -e "$dir/compose.tls.yaml" ]

new_case existing-tls
probe 8.8.8.8
install
first=$(domain_of)
probe 1.1.1.1
: >"$FAKE/curl.log"
install --version v0.2.0
check "a re-run keeps the name it had" [ "$(domain_of)" = "$first" ] && [ "$first" = 8-8-8-8.sslip.io ]
check "it does not probe again" [ "$(probes_made)" = 0 ]
check "it asks once whether HTTPS answers, and does not wait for it" [ "$(grep -c 'api/health' "$FAKE/curl.log")" = 1 ]
check "--private on an install served at a name is refused, with the way to change it" install --private && [ "$rc" -ne 0 ] && has "$out" "Settings, Address"

# ---- ports in use ---------------------------------------------------------------------------------------------------------
new_case ports-busy-auto
probe 8.8.8.8
printf '443\n' >"$FAKE/busy"
install
check "the install goes on, on the loopback address" [ "$rc" -eq 0 ] && [ -z "$(domain_of)" ]
check "it names the port and the holder" has "$out" "port 443 is held by" && has "$out" "Port 443 already in use"

new_case ports-busy-admin
probe 8.8.8.8
printf '2019\n' >"$FAKE/busy"
install
check "the admin API port counts: its Caddy could not start" [ "$rc" -eq 0 ] && [ -z "$(domain_of)" ] && has "$out" "Port 2019 already in use"

new_case ports-busy-explicit
printf '80\n' >"$FAKE/busy"
install --domain keelson.example.com
check "with an explicit domain a busy port stops the install" [ "$rc" -ne 0 ] && has "$out" "port 80 already in use"

# ---- HTTPS does not answer --------------------------------------------------------------------------------------------------
new_case https-down
probe 8.8.8.8
: >"$FAKE/https-fails"
install
check "the install itself succeeds" [ "$rc" -eq 0 ]
check "it says HTTPS does not answer yet" has "$out" "HTTPS does not answer yet on https://8-8-8-8.sslip.io"
check "it says what to open: ports 80 and 443, here and at the provider" has "$out" "Open ports 80 and 443" && has "$out" "security group"
check "it says what Caddy says" has "$out" "docker compose logs caddy"
check "the HTTPS link is still printed first" has "$out" "Open:   https://8-8-8-8.sslip.io/setup#token=tok-123"
check "and the loopback address keeps working, with the token" has "$out" "Until HTTPS answers, on this machine:  http://localhost:39999/setup#token=tok-123"
check "and tells how to reach it from a computer" has "$out" "ssh -L 39999:127.0.0.1:39999"
check "it tried more than once" [ "$(grep -c 'api/health' "$FAKE/curl.log")" -ge 2 ]
check "a generated name is not asked to 'point at this machine'" not has "$out" "must also point at this machine"

new_case https-down-domain
: >"$FAKE/https-fails"
install --domain keelson.example.com
check "with your own domain it also says the name must point here" has "$out" "keelson.example.com must also point at this machine"

# ---- the files ---------------------------------------------------------------------------------------------------------------
new_case files
check "the Caddy of the machine runs on the host network" has "$deploy/compose.tls.yaml" "network_mode: host"
check "it publishes no ports itself: host network owns 80 and 443" not has "$deploy/compose.tls.yaml" "ports:"
check "the dashboard stays published on the loopback address (compose.yaml), for Caddy and for the agent" has "$deploy/compose.yaml" '127.0.0.1:${KEELSON_PORT:-3000}:3000'
check "the TLS file does not stop publishing it" not has "$deploy/compose.tls.yaml" "!reset"
check "the Caddyfile fixes the admin API on the loopback address, where the agent looks" has "$deploy/Caddyfile" "admin 127.0.0.1:2019"
check "it proxies to the dashboard on the loopback address" has "$deploy/Caddyfile" 'reverse_proxy 127.0.0.1:{$KEELSON_PORT}'
check "and never buffers the relay stream" has "$deploy/Caddyfile" "flush_interval -1"
check "Caddy gets the port the dashboard is published on" has "$deploy/compose.tls.yaml" 'KEELSON_PORT: ${KEELSON_PORT:-3000}'
check "the dashboard is told it is behind one proxy" has "$deploy/compose.tls.yaml" 'KEELSON_TRUST_PROXY: "true"'

# ---- the host side: address.sh and its units -----------------------------------------------------------------------------------
new_case address-units root
probe 8.8.8.8
install
check "installs" [ "$rc" -eq 0 ]
check "address.sh is placed, as the release has it" cmp -s "$deploy/address.sh" "$dir/address.sh"
check "and is executable" [ -x "$dir/address.sh" ]
check "the service runs it for this directory" has "$sysd/keelson-address.service" "ExecStart=$dir/address.sh --dir $dir"
check "it is a one-shot" has "$sysd/keelson-address.service" "Type=oneshot"
check "the path unit watches its own request file" has "$sysd/keelson-address.path" "PathExists=$dir/run/address-request.json"
check "and starts that service" has "$sysd/keelson-address.path" "Unit=keelson-address.service"
check "the path unit is enabled" has "$FAKE/systemctl.log" "enable --now keelson-address.path"
check "the other units do not watch the address request" not has "$sysd/keelson-update.path" "address-request" && not has "$sysd/keelson-connect.path" "address-request"
check "updater.json says connect and address are there" [ "$(cat "$dir/run/updater.json")" = '{"version":1,"installed":true,"connect":true,"address":true}' ]

new_case address-private root
install --private
check "a private install has no address unit: there is no domain to change" [ ! -e "$sysd/keelson-address.path" ] && [ ! -e "$dir/address.sh" ]
check "updater.json says connect only" [ "$(cat "$dir/run/updater.json")" = '{"version":1,"installed":true,"connect":true}' ]

new_case address-old-release root
mkdir -p "$root/address-old-release/rel"
cp "$deploy/compose.yaml" "$deploy/compose.tls.yaml" "$deploy/Caddyfile" "$deploy/update.sh" "$deploy/connect.sh" "$root/address-old-release/rel/"
PATH=$root/bin:$PATH KEELSON_IMAGE=keelson-test KEELSON_PORT=39999 KEELSON_SYSTEMD_DIR=$sysd KEELSON_TLS_WAIT=1 KEELSON_RELEASE_URL=file://$root/address-old-release/rel \
  sh "$deploy/install.sh" --dir "$dir" --domain keelson.example.com --version v0.2.0 >"$out" 2>&1
rc=$?
check "a release without address.sh installs" [ "$rc" -eq 0 ]
check "and has no address unit" [ ! -e "$sysd/keelson-address.path" ]
check "updater.json says connect only" [ "$(cat "$dir/run/updater.json")" = '{"version":1,"installed":true,"connect":true}' ]

echo
if [ "$failures" -ne 0 ]; then
  printf 'install-address-test: %s of %s checks failed\n' "$failures" "$checks"
  exit 1
fi
printf 'install-address-test: %s checks passed\n' "$checks"
