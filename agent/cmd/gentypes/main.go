// gentypes writes the TypeScript of the agent API v2 from the Go types of internal/apitypes (and the model and store types
// they reach), with the comments on them: contract/types.ts holds the interfaces, contract/endpoints.ts the table of
// endpoints with the type of each query, request and response.
//
//	cd agent && go run ./cmd/gentypes                # write ../contract/{types,endpoints}.ts
//	cd agent && go run ./cmd/gentypes -check         # fail when the files on disk are not what it would write
package main

import (
	"bytes"
	"flag"
	"fmt"
	"os"
	"path/filepath"
	"sort"
)

func main() {
	out := flag.String("out", "../contract", "directory of the generated files")
	check := flag.Bool("check", false, "do not write: fail when a file differs")
	flag.Parse()
	if err := run(".", *out, *check); err != nil {
		fmt.Fprintln(os.Stderr, "gentypes:", err)
		os.Exit(1)
	}
}

func run(root, out string, check bool) error {
	files, err := generate(root)
	if err != nil {
		return err
	}
	names := make([]string, 0, len(files))
	for name := range files {
		names = append(names, name)
	}
	sort.Strings(names)
	stale := false
	for _, name := range names {
		path := filepath.Join(out, name)
		content := []byte(files[name])
		if check {
			if have, err := os.ReadFile(path); err != nil || !bytes.Equal(have, content) {
				fmt.Fprintf(os.Stderr, "gentypes: %s is not up to date: run `cd agent && go run ./cmd/gentypes`\n", path)
				stale = true
			}
			continue
		}
		if err := os.MkdirAll(out, 0o755); err != nil {
			return err
		}
		if err := os.WriteFile(path, content, 0o644); err != nil {
			return err
		}
	}
	if stale {
		return fmt.Errorf("the generated files are stale")
	}
	return nil
}
