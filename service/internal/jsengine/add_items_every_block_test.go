package jsengine

import (
	"encoding/json"
	"testing"
)

// Both engines make add_items' missing list on every matching block (oi7i). Orochi's body has no list, its head does.
func TestAddItemsEveryBlockParity(t *testing.T) {
	const (
		body  = `{"hp":400,"name":"body"}`
		head  = `{"automatic_abilities":[{"name":"Multiple Heads"}],"hp":60,"name":"head"}`
		both  = `{"automatic_abilities":[{"name":"Void Healing"}],"hp":400,"name":"body"}`
		grown = `{"automatic_abilities":[{"name":"Multiple Heads"},{"name":"Void Healing"}],"hp":60,"name":"head"}`
	)
	for _, tc := range []struct{ name, target, blocks, want string }{
		{"every block", "$.hitpoints[*].automatic_abilities", body + "," + head, both + "," + grown},
		{"every block a filter matches", "$.hitpoints[?(@.hp > 50)].automatic_abilities", body + "," + head, both + "," + grown},
		{"a block the filter leaves out", "$.hitpoints[?(@.name == 'body')].automatic_abilities", body + "," + head, both + "," + head},
		{"a block left out that has no list", "$.hitpoints[?(@.name == 'head')].automatic_abilities", body + "," + head, body + "," + grown},
		{"a block that has it", "$.hitpoints[*].automatic_abilities", body + "," + grown, both + "," + grown},
		{"a target that ends in [*]", "$.hitpoints[*].x[*]", `{"x":["a","b"]},{"x":{"k":1}}`,
			`{"x":[[{"name":"Void Healing"}],[{"name":"Void Healing"}]]},{"x":{"k":1}}`},
		{"a target that ends in a filter", "$.hitpoints[*].x[?(@ == 'a')]", `{"x":["a","b"]},{"x":{"k":1}}`,
			`{"x":[[{"name":"Void Healing"}],"b"]},{"x":{"k":1}}`},
		{"the block an index names", "$.hitpoints[1].automatic_abilities", body + "," + head, body + "," + grown},
		{"no block has a list", "$.hitpoints[*].automatic_abilities", body + `,{"hp":60}`, both + `,{"automatic_abilities":[{"name":"Void Healing"}],"hp":60}`},
	} {
		t.Run(tc.name, func(t *testing.T) {
			got, _, err := applyBoth(t, `{"stat_block":{"hitpoints":[`+tc.blocks+`]}}`,
				`{"monster_template":{"changes":[{"abilities":[{"name":"Void Healing"}],"effects":[{"operation":"add_items","source":"$.changes[*].abilities[*]","target":"`+tc.target+`"}]}]}}`)
			if err != nil {
				t.Fatal(err)
			}
			blocks, err := json.Marshal(got["stat_block"].(map[string]any)["hitpoints"])
			if err != nil || string(blocks) != "["+tc.want+"]" {
				t.Errorf("err = %v\ngot  %s\nwant [%s]", err, blocks, tc.want)
			}
		})
	}
}
