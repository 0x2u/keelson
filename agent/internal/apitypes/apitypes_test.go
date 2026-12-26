package apitypes

import (
	"go/ast"
	"go/parser"
	"go/token"
	"net/http"
	"os"
	"reflect"
	"regexp"
	"slices"
	"strings"
	"testing"
)

// roots are the types the API names: what each endpoint takes and gives, the data of the events, and the failure body.
func roots(t *testing.T, side func(Endpoint) []reflect.Type) []reflect.Type {
	t.Helper()
	var out []reflect.Type
	for _, e := range Endpoints {
		out = append(out, side(e)...)
	}
	return out
}

func responses(e Endpoint) []reflect.Type { return nonNil(e.Response) }

func requests(e Endpoint) []reflect.Type { return nonNil(e.Request, e.Query) }

func nonNil(ts ...reflect.Type) []reflect.Type {
	var out []reflect.Type
	for _, t := range ts {
		if t != nil {
			out = append(out, t)
		}
	}
	return out
}

// walk calls visit for every struct type reachable from the roots, once, with the path that led to it.
func walk(roots []reflect.Type, visit func(t reflect.Type)) {
	seen := map[reflect.Type]bool{}
	var rec func(t reflect.Type)
	rec = func(t reflect.Type) {
		switch t.Kind() {
		case reflect.Ptr, reflect.Slice, reflect.Array, reflect.Map:
			rec(t.Elem())
			return
		case reflect.Struct:
		default:
			return
		}
		if seen[t] || t.PkgPath() == "time" || t.Name() == "RawMessage" {
			return
		}
		seen[t] = true
		visit(t)
		for i := range t.NumField() {
			rec(t.Field(i).Type)
		}
	}
	for _, t := range roots {
		rec(t)
	}
}

func jsonName(f reflect.StructField) (name string, tagged bool) {
	tag, ok := f.Tag.Lookup("json")
	name, _, _ = strings.Cut(tag, ",")
	return name, ok
}

// every endpoint of section 7 of the runtime contract, plus the ones the dashboard needs that the table does not name.
var wanted = []string{
	"GET /v2/info", "GET /v2/system", "GET /v2/system/disk", "GET /v2/capabilities", "GET /v2/metrics", "GET /v2/events", "POST /v2/enroll",
	"GET /v2/projects", "GET /v2/projects/{project}", "GET /v2/projects/{project}/review", "GET /v2/projects/{project}/config", "PUT /v2/projects/{project}/config",
	"PATCH /v2/projects/{project}/config", "POST /v2/projects/{project}/config/validate", "DELETE /v2/projects/{project}",
	"GET /v2/projects/{project}/config/versions", "POST /v2/projects/{project}/config/versions/{id}/restore",
	"GET /v2/server/config", "PUT /v2/server/config", "POST /v2/server/config/validate", "GET /v2/server/config/versions",
	"POST /v2/server/config/versions/{id}/restore",
	"GET /v2/projects/{project}/services", "GET /v2/services/{ref}", "GET /v2/services/{ref}/logs", "GET /v2/services/{ref}/stats",
	"GET /v2/services/{ref}/availability", "POST /v2/services/{ref}/actions",
	"GET /v2/deployments", "GET /v2/deployments/{id}", "GET /v2/deployments/{id}/events", "POST /v2/services/{ref}/deployments",
	"POST /v2/deployments/{id}/cancel", "POST /v2/deployments/{id}/approve", "POST /v2/deployments/{id}/reject",
	"POST /v2/deployments/{id}/retry", "POST /v2/services/{ref}/rollback", "POST /v2/services/{ref}/promote",
	"GET /v2/projects/{project}/environments", "PUT /v2/projects/{project}/environments/{pr}", "DELETE /v2/projects/{project}/environments/{pr}",
	"GET /v2/services/{ref}/runs", "POST /v2/services/{ref}/runs",
	"GET /v2/services/{ref}/backups", "GET /v2/services/{ref}/live", "POST /v2/services/{ref}/backups", "POST /v2/services/{ref}/restore",
	"POST /v2/services/{ref}/restore-test", "POST /v2/services/{ref}/verify-key", "POST /v2/services/{ref}/clone",
	"POST /v2/services/{ref}/rotate-password", "GET /v2/server/postgres", "GET /v2/proofs",
	"GET /v2/secrets", "PUT /v2/secrets", "DELETE /v2/secrets",
	"GET /v2/connections", "PUT /v2/connections/{type}/{name}", "DELETE /v2/connections/{type}/{name}",
	"GET /v2/connections/{type}/{name}/fingerprint", "POST /v2/connections/{type}/{name}/test",
	"GET /v2/server/proxy", "GET /v2/server/proxy/status", "POST /v2/server/proxy/enable", "GET /v2/projects/{project}/routes", "GET /v2/server/observed", "POST /v2/server/observed/{container}/adopt",
	"GET /v2/notifications/history", "POST /v2/notifications/test", "POST /v2/notifications/server", "GET /v2/audit", "GET /v2/delivery",
	"POST /v2/artifacts/export", "PUT /v2/artifacts/import", "PUT /v2/server/dashboard-backup",
}

func TestEndpointsCoverTheRuntimeTable(t *testing.T) {
	have := map[string]bool{}
	for _, e := range Endpoints {
		have[e.Key()] = true
	}
	for _, key := range wanted {
		if !have[key] {
			t.Errorf("the endpoint table lacks %s", key)
		}
	}
}

func TestEndpointsAreUniqueAndWellFormed(t *testing.T) {
	seen := map[string]bool{}
	params := regexp.MustCompile(`\{[a-z]+\}`)
	for _, e := range Endpoints {
		key := e.Key()
		if seen[key] {
			t.Errorf("%s is in the table twice", key)
		}
		seen[key] = true
		if !strings.HasPrefix(e.Path, Prefix+"/") {
			t.Errorf("%s: the path does not start with %s/", key, Prefix)
		}
		if strings.Count(e.Path, "{") != len(params.FindAllString(e.Path, -1)) || strings.Count(e.Path, "{") != strings.Count(e.Path, "}") {
			t.Errorf("%s: a path parameter is not written {lowercase}", key)
		}
		if e.Summary == "" {
			t.Errorf("%s has no summary", key)
		}
		switch e.Method {
		case http.MethodGet:
			if e.Request != nil || e.RawRequest != "" {
				t.Errorf("%s: a GET has no body", key)
			}
			if e.Auth == AuthSigned {
				t.Errorf("%s: a read is not signed", key)
			}
		case http.MethodPost, http.MethodPut, http.MethodPatch, http.MethodDelete:
			if e.Auth == AuthRead {
				t.Errorf("%s: a write is signed", key)
			}
			if e.Stream {
				t.Errorf("%s: only a GET streams", key)
			}
		default:
			t.Errorf("%s: unknown method", key)
		}
		if e.Stream && (e.Response == nil || e.RawResponse != "") {
			t.Errorf("%s: a stream says the type of its frames", key)
		}
		if (e.Request != nil && e.RawRequest != "") || (e.Response != nil && e.RawResponse != "") {
			t.Errorf("%s: a side is JSON or raw, not both", key)
		}
		if e.Auth != AuthRead && e.Auth != AuthSigned && e.Auth != AuthPublic {
			t.Errorf("%s: unknown auth %q", key, e.Auth)
		}
	}
}

func TestEveryListAnswersAPage(t *testing.T) {
	for _, e := range Endpoints {
		if e.Response == nil || !strings.HasPrefix(e.Response.Name(), "Page[") {
			continue
		}
		if e.Method != http.MethodGet {
			t.Errorf("%s: a page from a write", e.Key())
		}
		if e.Query == nil || !embedsPageQuery(e.Query) {
			t.Errorf("%s: a list takes a PageQuery", e.Key())
		}
	}
}

func embedsPageQuery(t reflect.Type) bool {
	if t == reflect.TypeFor[PageQuery]() {
		return true
	}
	for i := range t.NumField() {
		if f := t.Field(i); f.Anonymous && embedsPageQuery(f.Type) {
			return true
		}
	}
	return false
}

func TestEveryFieldHasAJSONTag(t *testing.T) {
	all := append(roots(t, responses), roots(t, requests)...)
	all = append(all, Common...)
	for _, p := range EventPayloads {
		if p != nil {
			all = append(all, p)
		}
	}
	walk(all, func(typ reflect.Type) {
		for i := range typ.NumField() {
			f := typ.Field(i)
			if !f.IsExported() {
				continue
			}
			name, tagged := jsonName(f)
			switch {
			case f.Anonymous && name == "" && f.Type.Kind() == reflect.Struct:
			case !tagged || name == "":
				t.Errorf("%s.%s has no json tag", typ, f.Name)
			}
		}
	})
}

// forbidden are the substrings of a json name that say a value is a secret.
var forbidden = []string{"password", "secret_value", "token", "secret_key", "private_key", "identity", "deploy_secret", "client_key"}

// allowed lists the response fields that carry a secret on purpose, by type: enrolment hands credentials, once, to the
// holder of the one-time code.
var allowed = map[string][]string{
	"EnrollResponse": {"token", "client_key_pem", "deploy_secret"},
}

func TestNoSecretInAResponse(t *testing.T) {
	all := append(roots(t, responses), Common...)
	for _, p := range EventPayloads {
		if p != nil {
			all = append(all, p)
		}
	}
	used := map[string]bool{}
	walk(all, func(typ reflect.Type) {
		for i := range typ.NumField() {
			name, _ := jsonName(typ.Field(i))
			if typ.Field(i).Type.Kind() == reflect.Bool {
				continue // a flag says a secret exists; it cannot carry one
			}
			for _, bad := range forbidden {
				if !strings.Contains(name, bad) {
					continue
				}
				if slices.Contains(allowed[typ.Name()], name) {
					used[typ.Name()+"."+name] = true
					continue
				}
				t.Errorf("%s.%s (%q) looks like a secret in a response", typ, typ.Field(i).Name, name)
			}
		}
	})
	for typ, names := range allowed {
		for _, name := range names {
			if !used[typ+"."+name] {
				t.Errorf("the allowlist names %s.%s, which no response has: remove it", typ, name)
			}
		}
	}
}

// the requests that carry a secret value must never be reachable from what the agent answers or streams.
func TestSecretCarriersAreRequestsOnly(t *testing.T) {
	carriers := []reflect.Type{
		reflect.TypeFor[SecretsChange](), reflect.TypeFor[ConnectionPut](), reflect.TypeFor[RestoreRequest](),
		reflect.TypeFor[RestoreTestRequest](), reflect.TypeFor[VerifyKeyRequest](), reflect.TypeFor[CloneRequest](),
	}
	all := append(roots(t, responses), Common...)
	for _, p := range EventPayloads {
		if p != nil {
			all = append(all, p)
		}
	}
	walk(all, func(typ reflect.Type) {
		if slices.Contains(carriers, typ) {
			t.Errorf("%s carries a secret value and is reachable from a response", typ)
		}
	})
	inRequest := map[reflect.Type]bool{}
	walk(roots(t, requests), func(typ reflect.Type) { inRequest[typ] = true })
	for _, c := range carriers {
		if !inRequest[c] {
			t.Errorf("%s is not the request of any endpoint", c)
		}
	}
}

// sources parses the non-test files of the package.
func sources(t *testing.T) []*ast.File {
	t.Helper()
	fset := token.NewFileSet()
	pkgs, err := parser.ParseDir(fset, ".", func(fi os.FileInfo) bool { return !strings.HasSuffix(fi.Name(), "_test.go") }, 0)
	if err != nil {
		t.Fatal(err)
	}
	var files []*ast.File
	for _, p := range pkgs {
		for _, f := range p.Files {
			files = append(files, f)
		}
	}
	return files
}

func TestEveryEventTypeHasAPayload(t *testing.T) {
	var declared []string
	for _, f := range sources(t) {
		for _, d := range f.Decls {
			gd, ok := d.(*ast.GenDecl)
			if !ok || gd.Tok != token.CONST {
				continue
			}
			for _, s := range gd.Specs {
				vs := s.(*ast.ValueSpec)
				if id, ok := vs.Type.(*ast.Ident); ok && id.Name == "EventType" {
					for _, v := range vs.Values {
						declared = append(declared, strings.Trim(v.(*ast.BasicLit).Value, `"`))
					}
				}
			}
		}
	}
	if len(declared) == 0 {
		t.Fatal("no event type constant found")
	}
	for _, d := range declared {
		if _, ok := EventPayloads[EventType(d)]; !ok {
			t.Errorf("the event %s has no entry in EventPayloads", d)
		}
	}
	if len(declared) != len(EventPayloads) {
		t.Errorf("%d event constants, %d payload entries", len(declared), len(EventPayloads))
	}
}

// Every type of the package that describes JSON is reached from the table: a type nobody names is dead.
func TestEveryTypeIsReachable(t *testing.T) {
	transportOnly := map[string]bool{"Endpoint": true, "Auth": true}
	all := append(roots(t, responses), roots(t, requests)...)
	all = append(all, Common...)
	for _, p := range EventPayloads {
		if p != nil {
			all = append(all, p)
		}
	}
	reached := map[string]bool{}
	walk(all, func(typ reflect.Type) {
		if typ.PkgPath() == reflect.TypeFor[Page[int]]().PkgPath() {
			reached[strings.SplitN(typ.Name(), "[", 2)[0]] = true
		}
	})
	// Named string types are reached through the fields that use them.
	walk(all, func(typ reflect.Type) {
		for i := range typ.NumField() {
			ft := typ.Field(i).Type
			for ft.Kind() == reflect.Ptr || ft.Kind() == reflect.Slice || ft.Kind() == reflect.Map {
				ft = ft.Elem()
			}
			if ft.Kind() == reflect.String && ft.PkgPath() == typ.PkgPath() && ft.Name() != "string" {
				reached[ft.Name()] = true
			}
		}
	})
	for _, f := range sources(t) {
		for _, d := range f.Decls {
			gd, ok := d.(*ast.GenDecl)
			if !ok || gd.Tok != token.TYPE {
				continue
			}
			for _, s := range gd.Specs {
				ts := s.(*ast.TypeSpec)
				if !ts.Name.IsExported() || transportOnly[ts.Name.Name] {
					continue
				}
				_, isStruct := ts.Type.(*ast.StructType)
				base, isString := ts.Type.(*ast.Ident)
				if (isStruct || (isString && base.Name == "string")) && !reached[ts.Name.Name] {
					t.Errorf("%s is not reached from any endpoint, event or failure body", ts.Name.Name)
				}
			}
		}
	}
}

func TestErrorCodesHaveStatuses(t *testing.T) {
	want := map[ErrorCode]int{
		CodeInvalid: 400, CodeUnauthorized: 401, CodeForbidden: 403, CodeNotFound: 404, CodeChanged: 409, CodeBusy: 409,
		CodeConflict: 409, CodeUnavailable: 503, CodeInternal: 500,
	}
	for code, status := range want {
		if got := code.Status(); got != status {
			t.Errorf("%s: status %d, want %d", code, got, status)
		}
	}
}
