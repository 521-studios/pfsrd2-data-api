package jsengine

import (
	"encoding/json"
	"fmt"
	"testing"
)

// Go and JS agree on a resistance or weakness added over same-name ones (ovqs). The rules' own cases are in
// internal/template/resistance_test.go.
func TestAddedResistancesMatch(t *testing.T) {
	const (
		plain5, plain3      = `{"name":"physical","subtype":"resistance","value":5}`, `{"name":"physical","subtype":"resistance","value":3}`
		silver5, silver3    = `{"name":"physical","subtype":"resistance","value":5,"modifiers":[{"name":"except silver"}]}`, `{"name":"physical","subtype":"resistance","value":3,"modifiers":[{"name":"Except Silver"}]}`
		double5             = `{"name":"physical","subtype":"resistance","value":5,"modifiers":[{"name":"except force; double resistance vs. non-magical"}]}`
		noValue, bareString = `{"name":"physical","subtype":"resistance"}`, `"physical"`
	)
	for _, tc := range []struct{ name, have, item, want string }{
		{"an unconditional one replaces", silver3, plain5, plain5},
		{"different exceptions join", double5, silver5, double5 + "," + silver5},
		{"the same exceptions raise", silver3, silver5, `{"name":"physical","subtype":"resistance","value":5,"modifiers":[{"name":"Except Silver"}]}`},
		{"a lower one joins", silver5, plain3, silver5 + "," + plain3},
		{"a covered one does nothing", plain5, silver5, plain5},
		{"double resistance stays", double5, plain5, double5 + "," + plain5},
		{"no value to raise", noValue, plain5, noValue},
		{"a bare string", bareString, plain5, bareString},
		{"a weakness alike", `{"name":"silver","subtype":"weakness","value":5,"modifiers":[{"name":"except fire"}]}`,
			`{"name":"Silver","subtype":"weakness","value":10}`, `{"name":"Silver","subtype":"weakness","value":10}`},
		{"a skill only raises", `{"name":"Stealth","subtype":"skill","value":5,"modifiers":[{"name":"except silver"}]}`,
			`{"name":"Stealth","subtype":"skill","value":7}`, `{"name":"Stealth","subtype":"skill","value":7,"modifiers":[{"name":"except silver"}]}`},
		{"exceptions in another order", `{"name":"physical","subtype":"resistance","value":3,"modifiers":[{"name":"except b"},{"name":"except a"}]}`,
			`{"name":"physical","subtype":"resistance","value":5,"modifiers":[{"name":"except a"},{"name":"except b"}]}`,
			`{"name":"physical","subtype":"resistance","value":5,"modifiers":[{"name":"except b"},{"name":"except a"}]}`},
		{"a nameless item takes the effect's name", silver3 + "," + plain3, `{"subtype":"resistance","value":5},"name":"physical"`, plain5},
	} {
		t.Run(tc.name, func(t *testing.T) {
			got, _, err := applyBoth(t, `{"stat_block":{"defense":{"hitpoints":[{"resistances":[`+tc.have+`]}]}}}`,
				fmt.Sprintf(`{"monster_template":{"changes":[{"change_category":"resistances","effects":[
					{"operation":"add_item","target":"$.defense.hitpoints[*].resistances","item":%s}]}]}}`, tc.item))
			if err != nil {
				t.Fatal(err)
			}
			hp := got["stat_block"].(map[string]any)["defense"].(map[string]any)["hitpoints"].([]any)[0].(map[string]any)
			var want any
			if err := json.Unmarshal([]byte("["+tc.want+"]"), &want); err != nil {
				t.Fatal(err)
			}
			if g, w := fmt.Sprint(hp["resistances"]), fmt.Sprint(want); g != w {
				t.Errorf("got  %s\nwant %s", g, w)
			}
		})
	}
}
