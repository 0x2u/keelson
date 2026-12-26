package model

import (
	"errors"
	"fmt"
	"net/url"
	"regexp"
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

// DatabaseFields are the parts of the address of a database, for a program that does not read a URL. "dsn" is the form that is
// no URL: "user:password@tcp(host:port)/name", which Go reads, for a MySQL; "host=... dbname=..." for a PostgreSQL.
var DatabaseFields = []string{"url", "host", "port", "user", "password", "database", "dsn"}

var databaseScheme = regexp.MustCompile(`^(postgres|postgresql|mysql|mariadb)(\+[a-z0-9_]+)?$`)

// defaultDatabaseVariable is what receives the URL of a database whose use names no variable.
const defaultDatabaseVariable = "DATABASE_URL"

// AddressVariables is the variable that receives each part of the address of the service or the database a use names.
func (u Use) AddressVariables() map[string]string {
	switch {
	case u.Env.Single != "":
		return map[string]string{"url": u.Env.Single}
	case u.Env.Map == nil && u.Database != "":
		return map[string]string{"url": defaultDatabaseVariable}
	}
	return u.Env.Map
}

// Values are the variables a use sets, given the parts of the address it names (Container.Address, DatabaseAddress).
func (u Use) Values(address map[string]string) map[string]string {
	out := map[string]string{}
	for field, name := range u.AddressVariables() {
		v := address[field]
		if _, rest, ok := strings.Cut(v, "://"); ok && field == "url" && u.Scheme != "" {
			v = u.Scheme + "://" + rest
		}
		out[name] = v
	}
	return out
}

// DatabaseAddress is the URL of a database cut into its parts, by the names of DatabaseFields.
func DatabaseAddress(raw string) (map[string]string, error) {
	u, err := url.Parse(raw)
	if err != nil {
		return nil, errors.New("the address of the database could not be read") // the error of Parse quotes the password
	}
	user, name := u.User.Username(), strings.TrimPrefix(u.Path, "/")
	password, _ := u.User.Password()
	dsn := user + ":" + password + "@tcp(" + u.Host + ")/" + name + "?parseTime=true"
	if u.Scheme != "mysql" {
		quote := strings.NewReplacer(`\`, `\\`, `'`, `\'`)
		dsn = fmt.Sprintf("host=%s port=%s user='%s' password='%s' dbname='%s'", u.Hostname(), u.Port(), quote.Replace(user), quote.Replace(password), quote.Replace(name))
	}
	return map[string]string{
		"url": raw, "host": u.Hostname(), "port": u.Port(), "user": user, "password": password, "database": name, "dsn": dsn,
	}, nil
}

// addressVariables checks the variables that receive the address of a service or of a database.
func (v *val) addressVariables(u Use, at []any) {
	at = append(at, "env")
	what, fields := "service", AddressFields
	example := "REDIS_URL, or one for each part: {host: REDIS_HOST, port: REDIS_PORT}"
	if u.Database != "" {
		what, fields = "database", DatabaseFields
		example = "DATABASE_URL, or one for each part: {host: DB_HOST, port: DB_PORT, user: DB_USER, password: DB_PASSWORD, database: DB_NAME}"
	}
	if u.Scheme != "" && (u.Database == "" || !databaseScheme.MatchString(u.Scheme)) {
		v.fail(CodeBadValue, append(slices.Clone(at[:len(at)-1]), "scheme"), "`scheme` is that of the URL of a database, such as postgresql or mysql+pymysql")
	}
	if u.Env.IsZero() {
		v.fail(CodeRequired, at, "a %s use needs `env:` naming the variable that receives its URL, such as %s", what, example)
		return
	}
	for field, name := range u.AddressVariables() {
		if !slices.Contains(fields, field) {
			v.fail(CodeUnknown, append(slices.Clone(at), field), "the address of a %s has no field %q (fields: %s)", what, field, strings.Join(fields, ", "))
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
