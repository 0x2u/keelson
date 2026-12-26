package proxy

// A page and the scripts and styles it names are fetched one after the other: a visitor who got the page of a version
// just before the switch asks for its files just after, and a tab left open asks for more of them hours later. The new
// version does not have them, and the page breaks. What a build names after the content of the file can be answered from
// the version before without risk: under such a name there is never anything else.

// versionedAsset matches the path of a file that a build names after its content: what is under the directory a framework
// keeps for them (Next.js, Astro, Nuxt, SvelteKit), or a name that ends with a hash of eight characters or more, as
// Vite, webpack, Parcel, esbuild and Angular write them ("app-DkL3x9aB.js", "main.8f14e45f.css").
const versionedAsset = `/(?:_next/static|_astro|_nuxt|_app/immutable)/|[.-][0-9A-Za-z_-]{8,}\.(?:(?:m?js|css)(?:\.map)?|wasm|woff2?|ttf|otf|eot|svg|png|jpe?g|gif|webp|avif|ico)$`

// DefaultImmutable are the paths answered with ImmutableCacheControl when a file source names none: directories whose
// every file is named after its content.
var DefaultImmutable = []string{"/_next/static/*", "/_astro/*", "/_app/immutable/*"}

// RevalidateCacheControl is what the other files are answered with. Without a word a browser makes up how long it keeps a
// page (a tenth of its age), and shows the previous version of the site for that long after a deployment. A file that did
// not change costs an empty 304.
const RevalidateCacheControl = "public, max-age=0, must-revalidate"

// olderRoutes answer, for a versioned file that no source has any more, with the copy of an earlier version. They come
// before the sources: a site that answers every unknown path with its index (a single-page application) would otherwise
// answer a script with a page.
func olderRoutes(sources []FileSource) []any {
	missing := make([]any, len(sources))
	for i, s := range sources {
		missing[i] = map[string]any{"file": literalFile(s.Root)}
	}
	out := []any{}
	for _, s := range sources {
		for _, root := range s.Older {
			match := func(key string, value any) map[string]any {
				return map[string]any{key: value, "file": literalFile(root), "not": missing}
			}
			sets := []any{match("path_regexp", map[string]any{"pattern": versionedAsset})}
			if len(s.Immutable) > 0 {
				sets = append(sets, match("path", s.Immutable))
			}
			out = append(out, map[string]any{
				"match":    sets,
				"handle":   []any{map[string]any{"handler": "file_server", "root": root}},
				"terminal": true,
			})
		}
	}
	return out
}

// literalFile is the file matcher of the request path itself under root.
func literalFile(root string) map[string]any {
	return map[string]any{"root": root, "try_files": []any{"{http.request.uri.path}"}}
}

// withPrevious is the reverse proxy of a version that has just taken over, while the one it replaced still runs: a
// versioned file the new one does not know is asked to the previous one. Everything else goes to the new one alone.
func withPrevious(p Platform, t Tuning, u Upstream) []any {
	previous := reverseProxy(p, u.Previous)
	t.apply(previous)
	asset := upstreamProxy(p, u)
	asset["handle_response"] = []any{map[string]any{
		"match":  map[string]any{"status_code": []any{404}},
		"routes": []any{map[string]any{"handle": []any{previous}}},
	}}
	return []any{subroute(
		map[string]any{
			"match": []any{map[string]any{
				"method":      []any{"GET", "HEAD"},
				"path_regexp": map[string]any{"pattern": versionedAsset},
			}},
			"handle":   t.chain(asset),
			"terminal": true,
		},
		map[string]any{"handle": t.chain(upstreamProxy(p, u))},
	)}
}

// compress is the encode handler of the files: Caddy compresses the types that gain from it (text, scripts, styles, SVG,
// JSON, WebAssembly) and leaves the others.
func compress() map[string]any {
	return map[string]any{
		"handler":   "encode",
		"encodings": map[string]any{"zstd": map[string]any{}, "gzip": map[string]any{}},
		"prefer":    []any{"zstd", "gzip"},
	}
}
