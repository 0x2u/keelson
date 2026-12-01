package main

import (
	"go/ast"
	"go/parser"
	"go/token"
	"os"
	"sort"
	"strconv"
	"strings"
)

// pkgDocs is what the source of one package says about its types: their comments, the comments of their fields, and the
// string constants of each named type, which become the literal union of that type.
type pkgDocs struct {
	types  map[string]string
	fields map[string]map[string]string
	consts map[string][]constant
}

// constant is one string constant of a named type, with its comment.
type constant struct {
	value string
	doc   string
}

// readPackage parses the non-test files of dir, in file name order, so that the result does not depend on the order the
// file system lists them in.
func readPackage(dir string) (*pkgDocs, error) {
	fset := token.NewFileSet()
	pkgs, err := parser.ParseDir(fset, dir, func(fi os.FileInfo) bool { return !strings.HasSuffix(fi.Name(), "_test.go") }, parser.ParseComments)
	if err != nil {
		return nil, err
	}
	d := &pkgDocs{types: map[string]string{}, fields: map[string]map[string]string{}, consts: map[string][]constant{}}
	for _, pkg := range pkgs {
		names := make([]string, 0, len(pkg.Files))
		for name := range pkg.Files {
			names = append(names, name)
		}
		sort.Strings(names)
		for _, name := range names {
			for _, decl := range pkg.Files[name].Decls {
				gd, ok := decl.(*ast.GenDecl)
				if !ok {
					continue
				}
				switch gd.Tok {
				case token.TYPE:
					d.readTypes(gd)
				case token.CONST:
					d.readConsts(gd)
				}
			}
		}
	}
	return d, nil
}

func (d *pkgDocs) readTypes(gd *ast.GenDecl) {
	for _, spec := range gd.Specs {
		ts := spec.(*ast.TypeSpec)
		doc := ts.Doc
		if doc == nil && len(gd.Specs) == 1 {
			doc = gd.Doc
		}
		d.types[ts.Name.Name] = text(doc)
		st, ok := ts.Type.(*ast.StructType)
		if !ok {
			continue
		}
		fields := map[string]string{}
		for _, field := range st.Fields.List {
			c := field.Doc
			if c == nil {
				c = field.Comment
			}
			for _, name := range field.Names {
				fields[name.Name] = text(c)
			}
		}
		d.fields[ts.Name.Name] = fields
	}
}

// readConsts collects the constants that have an explicit named type and a string literal value.
func (d *pkgDocs) readConsts(gd *ast.GenDecl) {
	for _, spec := range gd.Specs {
		vs := spec.(*ast.ValueSpec)
		typ, ok := vs.Type.(*ast.Ident)
		if !ok || len(vs.Values) != len(vs.Names) {
			continue
		}
		c := vs.Doc
		if c == nil {
			c = vs.Comment
		}
		for _, v := range vs.Values {
			lit, ok := v.(*ast.BasicLit)
			if !ok || lit.Kind != token.STRING {
				continue
			}
			value, err := strconv.Unquote(lit.Value)
			if err != nil {
				continue
			}
			d.consts[typ.Name] = append(d.consts[typ.Name], constant{value: value, doc: text(c)})
		}
	}
}

// text turns a Go comment into paragraphs separated by a blank line, each on one line.
func text(g *ast.CommentGroup) string {
	if g == nil {
		return ""
	}
	var paras []string
	for _, p := range strings.Split(strings.TrimSpace(g.Text()), "\n\n") {
		if p = strings.Join(strings.Fields(p), " "); p != "" {
			paras = append(paras, p)
		}
	}
	return strings.Join(paras, "\n\n")
}
