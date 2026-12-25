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

const (
	// timeout stops a template that never finishes; a normal one takes milliseconds.
	timeout = 5 * time.Second
	// maxCallStack turns runaway recursion into a JS error. goja's default is
	// no limit, and a Go stack overflow kills the process.
	maxCallStack = 10_000
)

const call = `(creature, template, selections, resolve, warn) =>
	JSON.stringify(Engine.applyTemplate(JSON.parse(creature), JSON.parse(template), JSON.parse(selections), {
		resolveSpell: (id) => { const s = resolve(id); return s === '' ? undefined : JSON.parse(s); },
		warn: (m) => warn(String(m)),
	}))`

// Apply returns the creature document with the template applied, and what the
// engine warned about. The arguments are JSON documents. resolve finds a
// swapped-in spell by game_id; nil, nil means there is none, and resolve may be
// nil when no selection swaps a spell.
//
// Every call gets a fresh runtime (about 1 ms): templates can come from the
// request body, so nothing one leaves behind may reach the next request.
func Apply(ctx context.Context, creature, template, selections []byte, resolve func(string) (map[string]any, error)) (out []byte, warnings []string, err error) {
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

	vm := goja.New()
	vm.SetMaxCallStackSize(maxCallStack)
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
		vm.ToValue(string(selections)), vm.ToValue(spellJSON(resolve)), vm.ToValue(warn))
	if err != nil {
		return nil, warnings, fmt.Errorf("js engine: %w", err)
	}
	return []byte(v.String()), warnings, nil
}

// spellJSON is resolve for the JS side: the spell as JSON, or "" for none.
// goja turns a returned Go error into a JS exception.
func spellJSON(resolve func(string) (map[string]any, error)) func(string) (string, error) {
	return func(id string) (string, error) {
		if resolve == nil {
			return "", errors.New("no spell resolver")
		}
		doc, err := resolve(id)
		if err != nil || doc == nil {
			return "", err
		}
		b, err := json.Marshal(doc)
		return string(b), err
	}
}
