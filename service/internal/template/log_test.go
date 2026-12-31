package template

import (
	"go/ast"
	"go/parser"
	"go/token"
	"path/filepath"
	"testing"
)

// This package logs while it works on a caller's creature or item, so its lines are fixed text: any value could be
// something a person typed (wyng6).
func TestLogsAreFixedText(t *testing.T) {
	files, err := filepath.Glob("*.go")
	if err != nil {
		t.Fatal(err)
	}
	logs := 0
	for _, name := range files {
		if ok, _ := filepath.Match("*_test.go", name); ok {
			continue
		}
		fset := token.NewFileSet()
		f, err := parser.ParseFile(fset, name, nil, 0)
		if err != nil {
			t.Fatal(err)
		}
		ast.Inspect(f, func(n ast.Node) bool {
			call, ok := n.(*ast.CallExpr)
			if !ok {
				return true
			}
			sel, ok := call.Fun.(*ast.SelectorExpr)
			if !ok {
				return true
			}
			if pkg, ok := sel.X.(*ast.Ident); ok && (pkg.Name == "slog" || pkg.Name == "log") {
				logs++
				if _, fixed := call.Args[0].(*ast.BasicLit); len(call.Args) != 1 || !fixed {
					t.Errorf("%s logs a value", fset.Position(call.Pos()))
				}
			}
			return true
		})
	}
	if logs == 0 {
		t.Error("found no log lines to check")
	}
}
