package model

import (
	"fmt"
	"slices"
	"strconv"
	"strings"
)

// stores are the programs that do not speak HTTP and whose address a client reads as a URL, by the name of their image. The
// port is the one the image listens on when the service names none.
var stores = map[string]struct {
	scheme string
	port   int
}{
	"redis": {"redis", 6379}, "redis-stack-server": {"redis", 6379}, "valkey": {"redis", 6379}, "keydb": {"redis", 6379}, "dragonfly": {"redis", 6379},
}

// AddressFields are the parts of the address of a service that a use can put in a variable: `env: {host: REDIS_HOST}`.
var AddressFields = []string{"url", "host", "port", "address"}

// Address is how the other services of the project reach a container called host, by the names of AddressFields: nil when
// neither the service nor its image says a port.
func (c *Container) Address(host string) map[string]string {
	scheme, port := "http", 0
	name, _, _ := strings.Cut(c.Image[strings.LastIndex(c.Image, "/")+1:], ":")
	if s, ok := stores[name]; ok {
		scheme, port = s.scheme, s.port
	}
	if c.Run != nil && c.Run.Port.Container > 0 {
		port = c.Run.Port.Container
	}
	if port == 0 {
		return nil
	}
	address := fmt.Sprintf("%s:%d", host, port)
	return map[string]string{"url": scheme + "://" + address, "host": host, "port": strconv.Itoa(port), "address": address}
}

// AddressVariables is the variable that receives each part of the address of the service a use names.
func (u Use) AddressVariables() map[string]string {
	if u.Env.Single != "" {
		return map[string]string{"url": u.Env.Single}
	}
	return u.Env.Map
}

// addressVariables checks the variables that receive the address of a service.
func (v *val) addressVariables(u Use, at []any) {
	at = append(at, "env")
	if u.Env.IsZero() {
		v.fail(CodeRequired, at, "a service use needs `env:` naming the variable that receives its URL, such as REDIS_URL, or one for each part: {host: REDIS_HOST, port: REDIS_PORT}")
	}
	for field, name := range u.AddressVariables() {
		if !slices.Contains(AddressFields, field) {
			v.fail(CodeUnknown, append(slices.Clone(at), field), "the address of a service has no field %q (fields: %s)", field, strings.Join(AddressFields, ", "))
		} else if !envNamePattern.MatchString(name) {
			v.fail(CodeBadValue, at, "%q is not a variable name", name)
		}
	}
}

// serviceUse checks the use of another service: its address has to be the same after each of its deployments, and to mean
// something where the service that uses it runs. self is that one, nil for a use of the whole project.
func (v *val) serviceUse(u Use, sc *scope, self *Service, at []any) {
	at = append(at, "service")
	s, ok := sc.services[u.Service]
	if !ok {
		v.fail(CodeReference, at, "service %q is not a service of this project", u.Service)
		return
	}
	ct, ok := s.Spec.(*Container)
	switch {
	case s.Kind == "database":
		v.fail(CodeReference, at, "%q is a database: write `database: %s`", u.Service, u.Service)
		return
	case !ok:
		v.fail(CodeReference, at, "%q is a %s service: only a container has an address", u.Service, s.Kind)
		return
	case self == s:
		v.fail(CodeReference, at, "%q cannot use itself", u.Service)
		return
	}
	if ct.Address("x") == nil {
		v.fail(CodeRequired, at, "%q does not say where it listens: give it `run.port`", u.Service)
	}
	// Only a container that takes the place of the one before keeps its name.
	if ct.Run.EffectiveStrategy(sc.routed[u.Service]) != StrategyReplace || ct.Run.EffectiveOrder() != OrderStopFirst || ct.Copies() > 1 {
		v.fail(CodeConflict, at, "the address of %q changes at each deployment: use the host of its route, or give it `run: {strategy: replace, order: stop_first}` and one replica", u.Service)
	}
	where := func(s *Service) string {
		if c, _ := s.Spec.(*Container); c != nil && c.Run != nil && c.Run.Network != "" {
			return c.Run.Network
		}
		return sc.p.PrivateNetwork()
	}
	switch on := where(s); {
	case on == "":
		v.fail(CodeRequired, at, "the containers of this project do not know each other by name: add `network: private` at the top of the file")
	case on == "host":
		v.fail(CodeConflict, at, "%q runs on the network of the server, where it has no address of its own: use 127.0.0.1 and its port", u.Service)
	case self != nil && where(self) != on:
		v.fail(CodeConflict, at, "%q is on another network (`run.network`)", u.Service)
	}
	if self != nil && self.Common().Server != s.Common().Server {
		v.fail(CodeConflict, at, "%q runs on another server", u.Service)
	}
}
