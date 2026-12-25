package template

// levelDC is GM Core's DCs by Level (Table 10-5), plus 13 at level -1, which
// the table lacks but every common level -1 creature prints.
var levelDC = map[int]float64{
	-1: 13, 0: 14, 1: 15, 2: 16, 3: 18, 4: 19, 5: 20,
	6: 22, 7: 23, 8: 24, 9: 26, 10: 27, 11: 28, 12: 30,
	13: 31, 14: 32, 15: 34, 16: 35, 17: 36, 18: 38,
	19: 39, 20: 40, 21: 42, 22: 44, 23: 46, 24: 48, 25: 50,
}

// shiftKnowledgeDCs moves the Recall Knowledge DCs from the old level's DC to
// the current level's. Adding the difference keeps the rarity adjustment.
// If either level is off the table, they stay.
func shiftKnowledgeDCs(statBlock map[string]any, oldLevel any) {
	ct, _ := statBlock["creature_type"].(map[string]any)
	from, okFrom := toFloat64(oldLevel)
	to, okTo := toFloat64(ct["level"])
	fromDC, onFrom := levelDC[int(from)]
	toDC, onTo := levelDC[int(to)]
	if !okFrom || !okTo || !onFrom || !onTo || fromDC == toDC {
		return
	}
	entries, _ := ct["knowledge"].([]any)
	for _, e := range entries {
		m, _ := e.(map[string]any)
		if dc, ok := toFloat64(m["dc"]); ok {
			m["dc"] = dc + toDC - fromDC
		}
	}
}
