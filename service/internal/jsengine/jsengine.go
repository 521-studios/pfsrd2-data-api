// Package jsengine runs 521-engine's template code (JavaScript) in goja. engine.js is
// vendored: scripts/vendor-engine.sh writes it, never edit it by hand.
package jsengine

import (
	"context"
	_ "embed"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"sync"
	"time"

	"github.com/dop251/goja"
)

//go:embed engine.js
var source string

// Commit is the 521-engine commit engine.js was built from, off its first line.
var Commit = func() string {
	line, _, _ := strings.Cut(source, "\n")
	return strings.TrimPrefix(line, "// 521-engine commit ")
}()

var program = sync.OnceValues(func() (*goja.Program, error) {
	return goja.Compile("engine.js", source, false)
})

// timeout stops a template that never finishes; a normal one takes milliseconds.
// Tests shorten it.
var timeout = 5 * time.Second

// maxCallStack turns runaway recursion into a JS error. goja's default is
// no limit, so the recursion would take all the memory there is.
const maxCallStack = 10_000

// SpellFinder returns a spell document by game_id; nil, nil means there is none.
type SpellFinder func(ctx context.Context, gameID string) (map[string]any, error)

func newRuntime() *goja.Runtime {
	vm := goja.New()
	vm.SetMaxCallStackSize(maxCallStack)
	return vm
}

// ErrBadSelection marks an answer the template can't take: the caller's mistake.
var ErrBadSelection = errors.New("bad selection")

const call = `(creature, template, selections, resolve, warn) =>
	JSON.stringify(Engine.applyTemplateResult(JSON.parse(creature), JSON.parse(template), JSON.parse(selections), {
		resolveSpell: (id) => { const s = resolve(id); return s === '' ? undefined : JSON.parse(s); },
		warn: (m) => warn(String(m)),
	}))`

// Apply returns {"creature": the creature with the template applied, "patch_doc":
// what changed}, and what the engine warned about. The arguments are JSON
// documents. findSpell may be nil when no selection swaps a spell; its context
// ends with the timeout.
//
// Every call gets a fresh runtime (about 1 ms): templates can come from the
// request body, so nothing one leaves behind may reach the next request.
func Apply(ctx context.Context, creature, template, selections []byte, findSpell SpellFinder) (out []byte, warnings []string, err error) {
	// A bug in the JS path must not take down a request Go has already answered.
	defer func() {
		if r := recover(); r != nil {
			out, err = nil, fmt.Errorf("js engine panic: %v", r)
		}
	}()
	prog, err := program()
	if err != nil {
		return nil, nil, fmt.Errorf("compile engine.js: %w", err)
	}

	vm := newRuntime()
	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	defer context.AfterFunc(ctx, func() { vm.Interrupt(ctx.Err()) })()

	if _, err := vm.RunProgram(prog); err != nil {
		return nil, nil, fmt.Errorf("load engine.js: %w", err)
	}
	fn, err := vm.RunString(call)
	if err != nil {
		return nil, nil, fmt.Errorf("js engine: %w", err)
	}
	apply, _ := goja.AssertFunction(fn)

	warn := func(m string) { warnings = append(warnings, m) }

	v, err := apply(goja.Undefined(), vm.ToValue(string(creature)), vm.ToValue(string(template)),
		vm.ToValue(string(selections)), vm.ToValue(spellJSON(ctx, findSpell)), vm.ToValue(warn))
	if err != nil {
		if isBadSelection(err) {
			err = fmt.Errorf("%w: %w", ErrBadSelection, err)
		}
		return nil, warnings, fmt.Errorf("js engine: %w", err)
	}
	return []byte(v.String()), warnings, nil
}

// isBadSelection reports whether the engine threw an error with code "bad_selection".
func isBadSelection(err error) bool {
	var ex *goja.Exception
	if !errors.As(err, &ex) {
		return false
	}
	thrown, ok := ex.Value().(*goja.Object)
	if !ok {
		return false
	}
	code := thrown.Get("code")
	return code != nil && code.String() == "bad_selection"
}

// spellJSON is findSpell for the JS side: the spell as JSON, or "" for none.
// goja turns a returned Go error into a JS exception.
func spellJSON(ctx context.Context, findSpell SpellFinder) func(string) (string, error) {
	return func(id string) (string, error) {
		if findSpell == nil {
			return "", errors.New("no spell resolver")
		}
		doc, err := findSpell(ctx, id)
		if err != nil || doc == nil {
			return "", err
		}
		b, err := json.Marshal(doc)
		return string(b), err
	}
}
