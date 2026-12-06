package hostcheck

import (
	"encoding/binary"
	"encoding/hex"
	"fmt"
	"net/netip"
	"slices"
	"sort"
	"strconv"
	"strings"

	"github.com/0x2u/keelson/agent/internal/apitypes"
)

// Container is what the checks need to know of a running container.
type Container struct {
	Name string
	// Published are the ports it publishes on the machine: host address (empty or 0.0.0.0 / :: means every address).
	Published []Published
	// Privileged, HostPID, Caps and DockerSocket are what lets a container reach past itself.
	Privileged   bool
	HostPID      bool
	Caps         []string
	DockerSocket bool
}

// Published is one port a container publishes on the machine.
type Published struct {
	IP    string
	Port  uint16
	Proto string
}

// Listener is a socket waiting for connections (TCP) or datagrams (UDP) on an address of the machine.
type Listener struct {
	Addr  netip.Addr
	Port  uint16
	Proto string
}

// service is what a well-known port usually is, and how bad it is to have it on the internet.
type service struct {
	name string
	// control: whoever reaches it controls the machine or its proxy, whatever the firewall is believed to do.
	control bool
}

// sensitiveTCP are the ports of data stores and control planes: none of them is meant to face the internet, and bots scan
// for each of them all day (an open Redis or Docker API is taken over within hours).
var sensitiveTCP = map[uint16]service{
	2375: {"Docker API without TLS", true}, 2376: {"Docker API", true}, 2019: {"Caddy admin API", true},
	10250: {"kubelet", true}, 6443: {"Kubernetes API", true}, 2379: {"etcd", true},
	5432: {"PostgreSQL", false}, 3306: {"MySQL/MariaDB", false}, 6379: {"Redis", false}, 27017: {"MongoDB", false},
	9200: {"Elasticsearch", false}, 9300: {"Elasticsearch", false}, 11211: {"Memcached", false}, 5984: {"CouchDB", false},
	8086: {"InfluxDB", false}, 9092: {"Kafka", false}, 5672: {"RabbitMQ", false}, 15672: {"RabbitMQ management", false},
	8123: {"ClickHouse", false}, 7474: {"Neo4j", false}, 9090: {"Prometheus", false}, 9100: {"Prometheus node exporter", false},
}

// amplifiersUDP answer a small request with a large one to a forged address: an open one makes the machine a weapon in
// other people's attacks, and providers suspend machines for it.
var amplifiersUDP = map[uint16]string{
	53: "DNS", 111: "rpcbind", 123: "NTP", 1900: "SSDP", 5353: "mDNS", 5355: "LLMNR", 11211: "Memcached", 19: "chargen", 161: "SNMP",
}

// listeners reads the sockets of the machine's network from /proc/net: the agent shares it, and an unprivileged account may read them.
func (c *Checker) listeners() ([]Listener, error) {
	var out []Listener
	read := 0
	for _, f := range []struct {
		file, proto, state string
	}{{"proc/net/tcp", "tcp", "0A"}, {"proc/net/tcp6", "tcp", "0A"}, {"proc/net/udp", "udp", "07"}, {"proc/net/udp6", "udp", "07"}} {
		text, ok, err := c.read(f.file)
		if err != nil || !ok {
			continue
		}
		read++
		for _, line := range strings.Split(text, "\n")[1:] {
			fields := strings.Fields(line)
			if len(fields) < 4 || fields[3] != f.state {
				continue
			}
			if l, ok := parseSocket(fields[1], f.proto); ok {
				out = append(out, l)
			}
		}
	}
	if read == 0 {
		return nil, errNoProc
	}
	return out, nil
}

var errNoProc = fmt.Errorf("the machine's sockets cannot be read")

// parseSocket reads "0100007F:0035" (IPv4) or 32 hex digits and a port (IPv6). The kernel writes each 32-bit word of the
// address in the machine's byte order: little-endian on every platform Keelson is built for.
func parseSocket(s, proto string) (Listener, bool) {
	addrHex, portHex, ok := strings.Cut(s, ":")
	if !ok {
		return Listener{}, false
	}
	port, err := strconv.ParseUint(portHex, 16, 16)
	if err != nil {
		return Listener{}, false
	}
	raw, err := hex.DecodeString(addrHex)
	if err != nil || (len(raw) != 4 && len(raw) != 16) {
		return Listener{}, false
	}
	b := make([]byte, len(raw))
	for i := 0; i < len(raw); i += 4 {
		binary.BigEndian.PutUint32(b[i:], binary.LittleEndian.Uint32(raw[i:]))
	}
	addr, _ := netip.AddrFromSlice(b)
	return Listener{Addr: addr.Unmap(), Port: uint16(port), Proto: proto}, true
}

// cgnat is where Tailscale and carrier NAT put their addresses: reachable only from inside, like a private network.
var cgnat = netip.MustParsePrefix("100.64.0.0/10")

// public says whether a socket on addr can be reached from outside the machine and its private networks.
func public(addr netip.Addr) bool {
	if addr.IsUnspecified() {
		return true
	}
	return !(addr.IsLoopback() || addr.IsPrivate() || addr.IsLinkLocalUnicast() || cgnat.Contains(addr))
}

func publishedPublic(ip string) bool {
	if ip == "" {
		return true
	}
	a, err := netip.ParseAddr(ip)
	return err != nil || public(a)
}

type exposure struct {
	listeners    []Listener
	listenErr    error
	containers   []Container
	containerErr error
	ufw          ufwStatus
	sshPorts     []uint16
}

// dockerPublished is every port a container publishes on a public address, by protocol and port, with the containers.
func (e exposure) dockerPublished() map[string][]string {
	out := map[string][]string{}
	for _, ct := range e.containers {
		for _, p := range ct.Published {
			if !publishedPublic(p.IP) {
				continue
			}
			key := fmt.Sprintf("%s/%d", p.Proto, p.Port)
			if !slices.Contains(out[key], ct.Name) {
				out[key] = append(out[key], ct.Name)
			}
		}
	}
	return out
}

// web is what a proxy is meant to answer on.
func web(port uint16) bool { return port == 80 || port == 443 }

// dockerPorts: Docker writes its own firewall rules for a published port, ahead of ufw's. A port ufw denies is open anyway.
func (e exposure) dockerPorts() apitypes.HostCheck {
	const title = "Ports Docker opens past the firewall"
	if e.containerErr != nil {
		return check("docker-ports", title, apitypes.HostCheckUnknown, "The agent could not list the containers.", "")
	}
	var sensitive, other []string
	for key, names := range e.dockerPublished() {
		proto, portText, _ := strings.Cut(key, "/")
		port, _ := strconv.ParseUint(portText, 10, 16)
		if proto == "tcp" && web(uint16(port)) {
			continue
		}
		what := fmt.Sprintf("%s %s (%s)", proto, portText, strings.Join(names, ", "))
		if svc, ok := sensitiveTCP[uint16(port)]; ok && proto == "tcp" {
			sensitive = append(sensitive, svc.name+" on "+what)
		} else {
			other = append(other, what)
		}
	}
	sort.Strings(sensitive)
	sort.Strings(other)
	const fix = "Publish it on 127.0.0.1 only (`127.0.0.1:5432:5432`) and reach it through a route, a private network or an SSH tunnel; or filter it in the DOCKER-USER chain."
	switch {
	case len(sensitive) > 0:
		return check("docker-ports", title, apitypes.HostCheckCritical,
			"Open to the internet whatever ufw says, because Docker's rules come first: "+strings.Join(append(sensitive, other...), "; ")+".", fix)
	case len(other) > 0:
		return check("docker-ports", title, apitypes.HostCheckWarn,
			"Containers publish ports on every address, and Docker's rules come before ufw's, so they are open unless your provider's firewall closes them: "+strings.Join(other, "; ")+".", fix)
	}
	return check("docker-ports", title, apitypes.HostCheckOK, "No container publishes a port to the internet apart from 80 and 443.", "")
}

// hostSockets are the public sockets of the machine that are not a container's published port.
func (e exposure) hostSockets(proto string) []Listener {
	published := e.dockerPublished()
	seen := map[uint16]bool{}
	var out []Listener
	for _, l := range e.listeners {
		if l.Proto != proto || !public(l.Addr) || seen[l.Port] || len(published[fmt.Sprintf("%s/%d", proto, l.Port)]) > 0 {
			continue
		}
		seen[l.Port] = true
		out = append(out, l)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Port < out[j].Port })
	return out
}

// openServices: data stores and control planes listening on a public address, outside Docker (so behind ufw when it is on).
func (e exposure) openServices() apitypes.HostCheck {
	const title = "Databases and control ports on public addresses"
	if e.listenErr != nil {
		return check("open-services", title, apitypes.HostCheckUnknown, "The agent cannot read the machine's sockets.", "")
	}
	var control, data []string
	for _, l := range e.hostSockets("tcp") {
		if svc, ok := sensitiveTCP[l.Port]; ok {
			what := fmt.Sprintf("%s (%d)", svc.name, l.Port)
			if svc.control {
				control = append(control, what)
			} else {
				data = append(data, what)
			}
		}
	}
	const fix = "Make it listen on 127.0.0.1 or a private address (`listen_addresses`, `bind`), and reach it through an SSH tunnel or a private network."
	switch {
	case len(control) > 0:
		return check("open-services", title, apitypes.HostCheckCritical, "Whoever reaches these controls the machine: "+strings.Join(append(control, data...), ", ")+".", fix)
	case len(data) > 0 && e.ufw == ufwOn:
		return check("open-services", title, apitypes.HostCheckWarn,
			"Listening on every address: "+strings.Join(data, ", ")+". ufw is on, so only the addresses its rules allow get through; one rule too wide and the data is on the internet.", fix)
	case len(data) > 0:
		return check("open-services", title, apitypes.HostCheckCritical,
			"Listening on every address with no firewall the agent can see: "+strings.Join(data, ", ")+". Bots try these ports with default and leaked passwords all day.", fix)
	}
	return check("open-services", title, apitypes.HostCheckOK, "No database or control port listens on a public address.", "")
}

// amplification: UDP services that answer a forged request with a larger reply.
func (e exposure) amplification() apitypes.HostCheck {
	const title = "Services that can amplify an attack"
	if e.listenErr != nil {
		return check("amplification", title, apitypes.HostCheckUnknown, "The agent cannot read the machine's sockets.", "")
	}
	var found []string
	for _, l := range e.hostSockets("udp") {
		if name, ok := amplifiersUDP[l.Port]; ok {
			found = append(found, fmt.Sprintf("%s (udp %d)", name, l.Port))
		}
	}
	if len(found) == 0 {
		return check("amplification", title, apitypes.HostCheckOK, "No DNS, NTP, rpcbind, SSDP or similar service answers on a public address.", "")
	}
	detail := "Answering on a public address: " + strings.Join(found, ", ") + ". Spoofed requests turn them into a flood aimed at someone else, and providers suspend machines for it."
	const fix = "Turn them off or bind them to 127.0.0.1 (systemd-resolved: `LLMNR=no` and `MulticastDNS=no`; `systemctl disable --now rpcbind`)."
	if e.ufw == ufwOn {
		return check("amplification", title, apitypes.HostCheckInfo, detail+" ufw is on, so they are probably filtered.", fix)
	}
	return check("amplification", title, apitypes.HostCheckWarn, detail, fix)
}

// openPorts: whatever else listens on a public address, apart from SSH and the web.
func (e exposure) openPorts() apitypes.HostCheck {
	const title = "Other open ports"
	if e.listenErr != nil {
		return check("open-ports", title, apitypes.HostCheckUnknown, "The agent cannot read the machine's sockets.", "")
	}
	other := e.publicBeyondWeb()
	if len(other) == 0 {
		return check("open-ports", title, apitypes.HostCheckOK, "Only SSH and the web listen on public addresses.", "")
	}
	detail := "Listening on public addresses: " + strings.Join(other, ", ") + "."
	const fix = "Bind what does not need the internet to 127.0.0.1, and serve web apps through a route instead of their own port."
	if e.ufw == ufwOn {
		return check("open-ports", title, apitypes.HostCheckInfo, detail+" ufw decides who reaches them.", fix)
	}
	return check("open-ports", title, apitypes.HostCheckWarn, detail+" No firewall the agent can see stands in front of them.", fix)
}

// publicBeyondWeb are the public TCP ports outside Docker that are neither SSH, the web, nor already named as a database.
func (e exposure) publicBeyondWeb() []string {
	var out []string
	for _, l := range e.hostSockets("tcp") {
		if web(l.Port) || slices.Contains(e.sshPorts, l.Port) {
			continue
		}
		if _, ok := sensitiveTCP[l.Port]; ok {
			continue
		}
		if _, ok := amplifiersUDP[l.Port]; ok {
			continue // the TCP side of DNS, LLMNR, rpcbind: said with its UDP side
		}
		out = append(out, strconv.Itoa(int(l.Port)))
	}
	return out
}

// dangerousCaps are the capabilities that let a process leave its container or read what it should not.
var dangerousCaps = []string{"ALL", "SYS_ADMIN", "SYS_MODULE", "SYS_PTRACE", "DAC_READ_SEARCH", "SYS_RAWIO"}

// containerEscape: a container that holds the Docker socket, runs privileged or shares the machine's processes is root on
// the machine for whoever gets into it (a vulnerable web app, a compromised image).
func containerEscape(cts []Container, err error) apitypes.HostCheck {
	const title = "Containers that can take over the machine"
	if err != nil {
		return check("container-escape", title, apitypes.HostCheckUnknown, "The agent could not list the containers.", "")
	}
	var found []string
	for _, ct := range cts {
		var why []string
		if ct.DockerSocket {
			why = append(why, "holds the Docker socket")
		}
		if ct.Privileged {
			why = append(why, "privileged")
		}
		if ct.HostPID {
			why = append(why, "sees the machine's processes")
		}
		for _, c := range ct.Caps {
			if slices.Contains(dangerousCaps, strings.TrimPrefix(strings.ToUpper(c), "CAP_")) {
				why = append(why, "capability "+strings.ToUpper(c))
			}
		}
		if len(why) > 0 {
			found = append(found, ct.Name+": "+strings.Join(why, ", "))
		}
	}
	sort.Strings(found)
	if len(found) == 0 {
		return check("container-escape", title, apitypes.HostCheckOK, "No running container holds the Docker socket, runs privileged or shares the machine's processes.", "")
	}
	return check("container-escape", title, apitypes.HostCheckWarn,
		"Whoever gets into one of these is root on the machine: "+strings.Join(found, "; ")+".",
		"Keep them only where the tool needs it (a proxy that reads the socket can use a read-only socket proxy), and never on a container that faces the internet.")
}
