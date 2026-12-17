package api

import (
	_ "embed"
	"net/http"
)

// spec is the API contract. The repo-root openapi.yaml is a symlink to it.
//
//go:embed openapi.yaml
var spec []byte

func serveSpec(w http.ResponseWriter, _ *http.Request) {
	w.Header().Set("Content-Type", "application/yaml")
	_, _ = w.Write(spec)
}
