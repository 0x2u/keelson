package model

import (
	"strings"
	"testing"
)

// addressDoc is a project whose web uses cache, a Redis, with what differs between two cases.
func addressDoc(network, web, cache, more string) string {
	return "schema: 2\nproject: p\n" + network + "\nservices:\n  web: {kind: container, image: ghcr.io/x/web, uses: [{service: cache, env: REDIS_URL}]" + web + "}\n  cache: {kind: container, image: " + cache + "}\n" + more
}

func TestTheAddressOfAContainer(t *testing.T) {
	for image, want := range map[string]string{
		"redis:8-alpine":                           "redis://h:6379",
		"docker.io/library/redis":                  "redis://h:6379",
		"valkey/valkey:8":                          "redis://h:6379",
		"redis:8, run: {port: 7000}":               "redis://h:7000",
		"registry:5000/x/api:1, run: {port: 3000}": "http://h:3000",
		"ghcr.io/x/redis-commander:1":              "",
		"ghcr.io/x/api":                            "",
	} {
		doc := strings.Replace(addressDoc("network: private", "", image, ""), ", uses: [{service: cache, env: REDIS_URL}]", "", 1)
		ps, is := ParseProjects([]byte(doc), "p.yaml")
		if len(ps) != 1 {
			t.Fatalf("%s: %v", image, is)
		}
		if got := ps[0].Services["cache"].Spec.(*Container).Address("h")["url"]; got != want {
			t.Errorf("%s: %q, want %q", image, got, want)
		}
	}
}

func TestAServiceUsesTheAddressOfAnother(t *testing.T) {
	const private, inPlace = "network: private", "strategy: replace, order: stop_first"
	const redis, api = "redis:8, run: {" + inPlace + "}", "ghcr.io/x/api, run: {port: 3000, " + inPlace + "}"
	for name, tc := range map[string]struct{ doc, want string }{
		"a Redis":                          {addressDoc(private, "", redis, ""), ""},
		"in every environment":             {addressDoc(private, "", redis, "environments:\n  production: {}\n  staging: {from: production}\n  previews: {from: production, per: pull_request, ttl: 72h, max: 5}\n"), ""},
		"its host and its port":            {strings.Replace(addressDoc(private, "", redis, ""), "env: REDIS_URL", "env: {host: REDIS_HOST, port: REDIS_PORT}", 1), ""},
		"a part it does not have":          {strings.Replace(addressDoc(private, "", redis, ""), "env: REDIS_URL", "env: {password: REDIS_PASSWORD}", 1), "url, host, port, address"},
		"a part that is given":             {strings.Replace(addressDoc(private, ", env: {REDIS_HOST: x}", redis, ""), "env: REDIS_URL", "env: {host: REDIS_HOST}", 1), "REDIS_HOST"},
		"an API":                           {addressDoc(private, "", api, ""), ""},
		"an API that says no port":         {addressDoc(private, "", "ghcr.io/x/api, run: {"+inPlace+"}", ""), "`run.port`"},
		"one with blue and green":          {addressDoc(private, "", "redis:8, run: {strategy: switch}", ""), "strategy: replace"},
		"one that starts beside the other": {addressDoc(private, "", "redis:8", ""), "order: stop_first"},
		"one a route sends to":             {addressDoc(private, "", "ghcr.io/x/api, run: {port: 3000}", "routes: [{host: a.example.com, to: cache}]\n"), "host of its route"},
		"two copies":                       {addressDoc(private, "", redis+", replicas: 2", ""), "one replica"},
		"no network of its own":            {addressDoc("", "", redis, ""), "`network: private`"},
		"the network of the server":        {addressDoc(private, "", "redis:8, run: {network: host, "+inPlace+"}", ""), "127.0.0.1"},
		"from the server's network":        {addressDoc(private, ", run: {network: host}", redis, ""), "another network"},
		"on another server":                {addressDoc(private, "", redis+", server: b", ""), "another server"},
		"a database":                       {strings.Replace(addressDoc(private, "", redis, ""), "kind: container, image: "+redis, "kind: database, engine: postgres, managed: true", 1), "`database: cache`"},
		"a job":                            {strings.Replace(addressDoc(private, "", redis, ""), "kind: container, image: "+redis, "kind: job, run: {image: a:1, command: [x]}", 1), "only a container"},
		"nothing of that name":             {strings.Replace(addressDoc(private, "", redis, ""), "service: cache", "service: other", 1), "not a service of this project"},
		"itself":                           {strings.Replace(addressDoc(private, "", redis, ""), "service: cache", "service: web", 1), "itself"},
		"no variable":                      {strings.Replace(addressDoc(private, "", redis, ""), ", env: REDIS_URL", "", 1), "REDIS_URL"},
		"two things at once":               {strings.Replace(addressDoc(private, "", redis, ""), "service: cache", "service: cache, database: cache", 1), "names one thing"},
		"a variable that is given":         {addressDoc(private, ", env: {REDIS_URL: x}", redis, ""), "REDIS_URL"},
	} {
		t.Run(name, func(t *testing.T) {
			_, is := ParseProjects([]byte(tc.doc), "p.yaml")
			var all []string
			for _, i := range is {
				if i.Severity == SeverityError {
					all = append(all, i.Message)
				}
			}
			got := strings.Join(all, "\n")
			if (tc.want == "") != (got == "") || !strings.Contains(got, tc.want) {
				t.Errorf("%q, want %q\n%s", got, tc.want, tc.doc)
			}
		})
	}
}

func TestAPreviewUsesItsOwnCopyOfAService(t *testing.T) {
	doc := addressDoc("network: private", ", before_activate: [{name: warm, run: {command: [warm]}}]", "redis:8, run: {strategy: replace, order: stop_first, volumes: [\"data:/data\"]}", "resources: {volumes: {data: {}}}\nenvironments:\n  production: {}\n  previews: {from: production, per: pull_request, ttl: 72h, max: 5}\n")
	ps, is := ParseProjects([]byte(doc), "p.yaml")
	if len(ps) != 1 {
		t.Fatal(is)
	}
	env, err := ps[0].Instantiate("previews", 7)
	if err != nil {
		t.Fatal(err)
	}
	web, cache := env.Services["web"].Spec.(*Container), env.Services["cache"].Spec.(*Container)
	if len(web.Uses) != 1 || web.Uses[0].Service != "cache" || web.Uses[0].AddressVariables()["url"] != "REDIS_URL" {
		t.Errorf("uses: %+v", web.Uses)
	}
	if len(web.BeforeActivate) != 0 || len(cache.Run.Volumes) != 0 {
		t.Errorf("the preview has something of production: %+v %+v", web.BeforeActivate, cache.Run.Volumes)
	}
}
