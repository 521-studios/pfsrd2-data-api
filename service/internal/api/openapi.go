package api

import (
	_ "embed"
	"log/slog"
	"net/http"
)

// spec is the API contract. The repo-root openapi.yaml is a symlink to it.
//
//go:embed openapi.yaml
var spec []byte

func serveSpec(w http.ResponseWriter, _ *http.Request) {
	w.Header().Set("Content-Type", "application/yaml")
	if _, err := w.Write(spec); err != nil {
		slog.Error("serveSpec: failed to write response", "err", err)
	}
}
