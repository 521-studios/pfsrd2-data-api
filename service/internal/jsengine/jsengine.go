// Package jsengine runs 521-engine's template code (JavaScript) in goja. engine.js is
// vendored: scripts/vendor-engine.sh writes it, never edit it by hand.
package jsengine

import (
	"cmp"
	"context"
	_ "embed"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"runtime/debug"
	"strings"
	"sync"
	"time"

	"github.com/dop251/goja"

	"github.com/521studios/pfsrd2-data-api/internal/template"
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

// ErrRefused marks a template or creature the engine would not apply: it threw a plain Error, saying why. Any other
// failure (a TypeError, a timeout, a panic, a failed spell lookup) is a fault on our side.
var ErrRefused = errors.New("the template can't be applied")

// SpellFinder returns a spell document by game_id; nil, nil means there is none.
type SpellFinder func(ctx context.Context, gameID string) (map[string]any, error)

// RecordRef is what the engine asks a RecordFinder for: a published entry, or what a link names (GameObj and AonID).
type RecordRef struct {
	template.RecordRef
	GameObj string `json:"game-obj"`
	AonID   int64  `json:"aonid"`
}

// RecordFinder returns the document of every entry that matches; none means there is no such entry.
type RecordFinder func(ctx context.Context, ref RecordRef) ([]json.RawMessage, error)

// Finders load what selections name. Each may be nil when no selection needs it.
type Finders struct {
	Spell  SpellFinder
	Record RecordFinder
}

// newRuntime is plain goja: the script gets no require, network, files, environment or timers, only what Apply passes
// it. Keep it so (Devon 2026-12-31: JavaScript may run on a server only inside Go, with no Node or npm): don't add
// goja_nodejs or any other host object. TestScriptHasNoHostAccess checks it.
func newRuntime() *goja.Runtime {
	vm := goja.New()
	vm.SetMaxCallStackSize(maxCallStack)
	return vm
}

const call = `(creature, template, selections, resolve, findRecord, warn) =>
	JSON.stringify(Engine.applyTemplateResult(JSON.parse(creature), JSON.parse(template), JSON.parse(selections), {
		resolveSpell: (id) => { const s = resolve(id); return s === '' ? undefined : JSON.parse(s); },
		resolveRecord: (ref) => JSON.parse(findRecord(JSON.stringify(ref))),
		warn: (m) => warn(String(m)),
	}))`

// Apply returns {"creature": the creature with the template applied, "patch_doc":
// what changed}, and where in engine.js the engine warned: a warning's text can
// quote the creature, so it is dropped. The arguments are JSON documents. The finders' context ends with the timeout.
//
// Every call gets a fresh runtime (about 2 ms): templates can come from the
// request body, so nothing one leaves behind may reach the next request.
func Apply(ctx context.Context, creature, tmpl, selections []byte, find Finders) (out []byte, warnings []string, err error) {
	// A bug in the JS path fails its own request, not the process.
	defer func() {
		if r := recover(); r != nil {
			// The stack has no text of the creature's; the panic's own value can.
			slog.ErrorContext(ctx, "js engine panic", "type", fmt.Sprintf("%T", r), "stack", string(debug.Stack()))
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

	warn := func(string) { warnings = append(warnings, site(vm.CaptureCallStack(0, nil))) }

	v, err := apply(goja.Undefined(), vm.ToValue(string(creature)), vm.ToValue(string(tmpl)),
		vm.ToValue(string(selections)), vm.ToValue(spellJSON(ctx, find.Spell)), vm.ToValue(recordsJSON(ctx, find.Record)), vm.ToValue(warn))
	if err != nil {
		return nil, warnings, engineError(err)
	}
	return []byte(v.String()), warnings, nil
}

// engineError sorts what the engine threw. The caller gets to read a bad selection's message and a refusal's, so
// those carry the message alone, without a stack.
func engineError(err error) error {
	var stopped *goja.InterruptedError
	if errors.As(err, &stopped) {
		return &thrownError{fmt.Errorf("js engine: %w", err), "stopped at " + site(stopped.Stack())}
	}
	var ex *goja.Exception
	if !errors.As(err, &ex) {
		return fmt.Errorf("js engine: %w", err)
	}
	thrown, _ := ex.Value().(*goja.Object)
	return &thrownError{sortThrown(thrown, err), cmp.Or(prop(thrown, "name"), "exception") + " at " + site(ex.Stack())}
}

func sortThrown(thrown *goja.Object, err error) error {
	switch {
	case prop(thrown, "code") == "bad_selection":
		return fmt.Errorf("%w: %s", template.ErrBadSelection, strings.TrimPrefix(prop(thrown, "message"), "bad selection: "))
	case prop(thrown, "name") == "Error":
		return fmt.Errorf("%w: %s", ErrRefused, prop(thrown, "message"))
	}
	return fmt.Errorf("js engine: %w", err)
}

// thrownError is what stopped engine.js, and where.
type thrownError struct {
	error
	where string // such as "TypeError at applyEffect engine.js:9483 < applyChange engine.js:9700"
}

func (e *thrownError) Unwrap() error { return e.error }

// Reason says why Apply failed without the error's own text, which can quote the creature: the kind of failure and
// the place in engine.js, which with Commit leads to the message. "" for no error.
func Reason(err error) string {
	if err == nil {
		return ""
	}
	kind := "failed"
	switch {
	case errors.Is(err, template.ErrBadSelection):
		kind = "bad selection"
	case errors.Is(err, ErrRefused):
		kind = "refused"
	case errors.Is(err, context.DeadlineExceeded):
		kind = "timeout"
	}
	var t *thrownError
	if errors.As(err, &t) {
		kind += ": " + t.where
	}
	return kind
}

// site is the two innermost places in engine.js on a call stack: the first alone can be a shared helper.
func site(stack []goja.StackFrame) string {
	var at []string
	for _, f := range stack {
		if f.SrcName() == "engine.js" && len(at) < 2 {
			at = append(at, fmt.Sprintf("%s engine.js:%d", f.FuncName(), f.Position().Line))
		}
	}
	return cmp.Or(strings.Join(at, " < "), "no line of engine.js")
}

// prop is a thrown object's property as text, "" when it isn't there.
func prop(o *goja.Object, name string) string {
	if o == nil {
		return ""
	}
	v := o.Get(name)
	if v == nil {
		return ""
	}
	return v.String()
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

func recordsJSON(ctx context.Context, findRecord RecordFinder) func(string) (string, error) {
	return func(refJSON string) (string, error) {
		if findRecord == nil {
			return "", errors.New("no record resolver")
		}
		var ref RecordRef
		if err := json.Unmarshal([]byte(refJSON), &ref); err != nil {
			return "", err
		}
		docs, err := findRecord(ctx, ref)
		if err != nil || len(docs) == 0 {
			return "[]", err
		}
		b, err := json.Marshal(docs)
		return string(b), err
	}
}
