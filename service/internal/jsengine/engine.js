// 521-engine commit 8786b14289b16794edc90245fd1b183411e9ddd8
// 521-engine for goja: go run . bundle <root> in 521-engine/goja wrote this; don't edit it by hand.
'use strict';
const { refsOf, build } = (() => {
// build() and refsOf() (doc 14 §5): a character's steps, replayed into a DAG over the records they pick and grant.
// Passes are structural (slots, loads, node names) and never resolve; the graph resolves once, at the end, and every
// count, pool, filter and repeat only marks. A failed resolve drops its cause and resolves again, never the build.


const CAP = 2000; // applications; a guess, to be set by measuring (doc 14 §9)
const NAME = /^[a-z][a-z0-9_]*$/;
const isRef = (pick) => pick !== null && typeof pick === 'object' && !('value' in pick) && !('number' in pick);
// An entry, whatever its version (distinct); and a ref, which pins a version (refsOf fetches each version).
const entryOf = (ref) => ref.entry_id ?? ref.game_id ?? ref.id ?? JSON.stringify(ref);
const keyOf = (ref) => `${entryOf(ref)}@${ref.version ?? ''}`;
const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const fill = (s, key, value) => (typeof s === 'string' ? s.replaceAll(key, () => value) : s);
// A record's effects with key ({pick} or {new}) filled in target, from, args and an entry's id (fc82.2).
const filledEntry = (x, key, value) => (x === null || typeof x !== 'object' ? x : { ...x, id: fill(x.id, key, value) });
const filled = (effects, key, value) => effects.map((e) => ({
  ...e, target: fill(e.target, key, value), ...(e.from !== undefined ? { from: fill(e.from, key, value) } : {}),
  ...(e.args !== undefined ? { args: JSON.parse(JSON.stringify(e.args), (k, v) => fill(v, key, value)) } : {}),
  ...(e.entry !== undefined ? { entry: filledEntry(e.entry, key, value) } : {}),
}));
const own = (o, k) => (o !== null && typeof o === 'object' && Object.hasOwn(o, k) ? o[k] : undefined);
// What a choice takes: a number, a value (options, effects or a list), or else a record.
const kindOf = (c) => (c.number ? 'number' : c.options || c.effects || c.from?.list !== undefined ? 'value' : 'record');
const SKIP = Symbol('skip'); // a filter value that can't be read: not checked
const slotOf = (slot) => [slot.slice(0, slot.lastIndexOf('/')), slot.slice(slot.lastIndexOf('/') + 1)];

// Every record the build can need, for the host to fetch in one batch: the steps' picks and items, and the grants of
// the root and of every record loadRecord already has (a published record's grants ship in its overlay, doc 14 §6).
function refsOf(root, steps, loadRecord = () => undefined) {
  const refs = new Map();
  const visit = (record) => {
    for (const g of record?.grants ?? []) {
      if (refs.has(keyOf(g.ref))) continue;
      refs.set(keyOf(g.ref), g.ref);
      visit(loadRecord(g.ref));
    }
  };
  visit(root);
  for (const s of steps) {
    const ref = s.kind === 'equip' ? s.params?.item : isRef(s.params?.pick) ? s.params.pick : undefined;
    if (ref && !refs.has(keyOf(ref))) {
      refs.set(keyOf(ref), ref);
      visit(loadRecord(ref));
    }
  }
  return [...refs.values()];
}

// loadRecord(ref): the record, null (no such record) or undefined (not fetched yet). options: registry (compute
// modules), lists ({ skills: [...] }: the lists a filter may name; an entry is an id, or { id, name } where the id
// alone can't give the printed name: 'mi_go' is "Mi-Go" (fc82.1)).
function build(root, steps, loadRecord, { registry, lists = {} } = {}) {
  const listed = (list, id) => (typeof id !== 'string' ? undefined
    : (own(lists, list) ?? []).find((e) => (typeof e === 'string' ? e : typeof e?.id === 'string' ? e.id : undefined) === id));
  const marks = [];
  const mark = (code, fields) => marks.push({ code, ...fields });
  const missing = new Map();
  const status = new Map(steps.map((s) => [s.id, s.on === false ? { status: 'off' } : { status: 'waiting', reason: 'no slot yet' }]));
  const on = steps.filter((s) => s.on !== false);

  // Level: the highest answer to root/level; the rest are superseded. Slots open on the answer alone.
  // An answer outside the level choice's min..max waits, as a value that isn't a name does. Equal answers: the
  // smallest step id counts, so stored order doesn't matter.
  const inRange = (c, n) => Number.isInteger(n) && !(c?.number?.min > n) && !(c?.number?.max < n);
  const levelChoice = root.choices?.find((c) => c.id === 'level');
  const levelSteps = on.filter((s) => s.kind === 'choice' && s.params?.slot === 'root/level' && inRange(levelChoice, s.params.pick?.number));
  const top = levelSteps.reduce((a, s) => (a && (a.params.pick.number > s.params.pick.number || (a.params.pick.number === s.params.pick.number && a.id < s.id)) ? a : s), undefined);
  const level = top?.params.pick.number ?? 1;
  for (const s of levelSteps) if (s !== top) mark('superseded', { step: s.id, slot: 'root/level', by: top.id });

  // Applications: path -> { record, level, chain (record ids up to the root, for grant loops) }.
  const apps = new Map();
  const nodes = new Set(); // every node name the build has so far, for value picks' targets
  const declare = (record, path) => {
    for (const n of Object.keys(record.nodes ?? {})) nodes.add(fill(n, '{app}', path));
    for (const [n, d] of Object.entries(record.damage ?? {})) {
      d.components?.forEach((_, i) => ['count', 'die', 'flat'].forEach((k) => nodes.add(`${fill(n, '{app}', path)}.${i}.${k}`)));
    }
  };
  const fetch = (ref) => {
    const record = loadRecord(ref);
    if (record === undefined) missing.set(keyOf(ref), ref);
    return record;
  };
  // from: how it came, for the character document: { ref, slot, via } (the ref fetched, the slot or grant path, and the
  // choice or grant that brought it).
  const addApp = (path, record, at, chain = new Set(), from = {}) => {
    if (apps.size >= CAP) {
      if (!marks.some((m) => m.code === 'too_many_applications')) mark('too_many_applications', { cap: CAP, at: path });
      return false;
    }
    apps.set(path, { record, level: at, chain: new Set([...chain, record.id]), from });
    declare(record, path);
    for (const g of record.grants ?? []) {
      if ((g.level ?? 0) > level) continue;
      const gpath = `${path}/${g.id}`;
      const granted = fetch(g.ref);
      if (granted === null) mark('no_such_record', { app: gpath, ref: g.ref });
      if (!granted) continue;
      if (apps.get(path).chain.has(granted.id)) mark('grant_loop', { app: gpath, record: granted.id });
      else addApp(gpath, granted, Math.max(g.level ?? 0, at), apps.get(path).chain, { ref: g.ref, slot: gpath, via: g });
    }
    return true;
  };
  addApp('root', root, 0);

  // A choice as its application offers it: {app} filled with that application's path, in its effects, count, pool
  // and filter (doc 14 §2).
  const offered = new Map();
  const choiceAt = (path, c) => {
    const key = `${path}/${c.id}`;
    if (!offered.has(key)) offered.set(key, JSON.stringify(c).includes('{app}') ? JSON.parse(JSON.stringify(c), (k, v) => fill(v, '{app}', path)) : c);
    return offered.get(key);
  };

  // Passes over the waiting steps, in stored order, until one applies nothing (doc 14 §5, steps 3 and 4).
  const picks = []; // applied value and number picks: { step, slot, choice, app, value, level, effects, expansion? }
  const expansions = new Map(); // '<expansion>:<name>' -> its object
  const wait = (s, reason) => status.set(s.id, { status: 'waiting', reason });
  const tryStep = (s) => {
    const capped = () => (wait(s, 'too many applications'), false);
    if (s.kind === 'equip') {
      if (s.params?.item === null || typeof s.params?.item !== 'object') return wait(s, 'malformed step'), false;
      if (s.params.replaces !== undefined || s.params.worn !== undefined) return wait(s, 'replaces and worn are not supported yet'), false;
      const record = fetch(s.params.item);
      if (!record) return wait(s, record === null ? 'no such record' : 'not fetched'), false;
      return addApp(s.id, record, 1, undefined, { ref: s.params.item }) || capped();
    }
    if (s.kind !== 'choice') return wait(s, `${s.kind} steps are not supported yet`), false;
    const { slot, pick } = s.params ?? {};
    if (typeof slot !== 'string' || !slot.includes('/') || pick === null || typeof pick !== 'object') return wait(s, 'malformed step'), false;
    const [path, id] = slotOf(slot);
    const app = apps.get(path);
    const found = app?.record.choices?.find((c) => c.id === id);
    if (!found || (found.level ?? 0) > level) return wait(s, 'no slot yet'), false;
    const choice = choiceAt(path, found);
    const kind = 'number' in pick ? 'number' : 'value' in pick ? 'value' : 'record';
    if (kind !== kindOf(choice)) return wait(s, `this slot takes a ${kindOf(choice)} pick`), false;
    const at = Math.max(choice.level ?? 0, app.level);
    if ('number' in pick) {
      if (typeof choice.node !== 'string') return wait(s, 'no node to set'), false;
      if (!inRange(choice, pick.number)) return wait(s, `not a whole number from ${choice.number.min} to ${choice.number.max}`), false;
      if (!nodes.has(choice.node)) return wait(s, `no node ${choice.node}`), false;
      picks.push({ step: s, slot, choice, app: path, value: pick.number, level: at, effects: [{ target: choice.node, op: 'set', value: pick.number }] });
      return true;
    }
    if (!('value' in pick)) {
      const record = fetch(pick);
      if (!record) return wait(s, record === null ? 'no such record' : 'not fetched'), false;
      return addApp(s.id, record, at, undefined, { ref: pick, slot, via: choice }) || capped();
    }
    if (typeof pick.value !== 'string' || !NAME.test(pick.value)) return wait(s, 'not a valid name'), false;
    // An entry a list pick adds takes the list's printed name, if it has one (fc82.1).
    const named = choice.from?.list !== undefined ? listed(choice.from.list, pick.value)?.name : undefined;
    const effects = filled(choice.effects ?? [], '{pick}', pick.value).map((e) => (typeof named === 'string' && e.entry?.id === pick.value && e.entry.name === undefined
      ? { ...e, entry: { ...e.entry, name: named } } : e));
    // A target, or a from, that doesn't exist waits: a record that adds it may still arrive. Under new, the root's
    // expansion makes the target, once, unless the root itself declares it: so whether it runs depends on the root
    // alone, never on which other record has applied (a record declaring the node shares it, §1).
    const x = choice.new === undefined ? undefined : own(root.expansions, choice.new);
    let expansion;
    for (const e of effects) {
      if (e.from !== undefined && !nodes.has(e.from)) return wait(s, `no node ${e.from}`), false;
      const made = x && !own(root.nodes, e.target) && Object.keys(x.nodes ?? {}).some((n) => fill(n, '{new}', pick.value) === e.target);
      if (made) expansion = `${choice.new}:${pick.value}`;
      else if (!nodes.has(e.target)) return wait(s, `no node ${e.target}`), false;
    }
    if (expansion && !expansions.has(expansion)) {
      const nodesOf = Object.fromEntries(Object.entries(x.nodes).map(([n, d]) => [fill(n, '{new}', pick.value), { ...d, data: { ...d.data } }]));
      expansions.set(expansion, { app: `root/new:${expansion}`, level: 0, obj: { id: root.id, nodes: nodesOf, effects: filled(x.effects ?? [], '{new}', pick.value) } });
      for (const n of Object.keys(nodesOf)) nodes.add(n);
    }
    // data.label: the name of the pick with the smallest step id, so stored order doesn't matter.
    const ex = expansion && expansions.get(expansion);
    if (ex && !(ex.by < s.id)) {
      ex.by = s.id;
      for (const d of Object.values(ex.obj.nodes)) d.data.label = pick.name ?? pick.value;
    }
    picks.push({ step: s, slot, choice, app: path, value: pick.value, level: at, effects, ...(typeof named === 'string' ? { name: named } : {}) });
    return true;
  };
  const superseded = (s) => s.kind === 'choice' && s.params?.slot === 'root/level' && levelSteps.includes(s) && s !== top;
  let waiting = on.filter((s) => !superseded(s));
  for (const s of on) if (!waiting.includes(s)) status.set(s.id, { status: 'applied' });
  for (let progress = true; progress;) {
    progress = false;
    waiting = waiting.filter((s) => {
      if (!tryStep(s)) return true;
      status.set(s.id, { status: 'applied' });
      progress = true;
      return false;
    });
  }

  // repeated: every copy of a record that isn't repeatable after the first in load order (level, then path).
  const copies = new Map();
  // Equipped items aren't counted: owning two daggers isn't a rules problem.
  const equipped = new Set(on.filter((s) => s.kind === 'equip').map((s) => s.id));
  for (const [path, a] of [...apps].sort(([p, a], [q, b]) => a.level - b.level || cmp(p, q))) {
    if (!equipped.has(path)) copies.set(a.record.id, [...(copies.get(a.record.id) ?? []), path]);
  }
  for (const [record, [first, ...rest]] of copies) if (!apps.get(first).record.repeatable) for (const path of rest) mark('repeated', { app: path, record, first });

  // Load in a fixed order: by level, then by application path (doc 14 §5, step 5). A global node a second
  // application declares is shared; a different base or data marks node_conflict.
  const objects = [
    ...[...apps].map(([path, { record, level: at }]) => ({ app: path, level: at, obj: record })),
    ...expansions.values(),
    ...picks.map((p) => ({ app: p.step.id, level: p.level, obj: { id: apps.get(p.app).record.id, effects: p.effects } })),
  ].sort((a, b) => a.level - b.level || cmp(a.app, b.app))
    .map(({ app, level: at, obj }) => {
      // Effects above the character's level don't count yet; index keeps each one's place in its record (§5).
      const index = (obj.effects ?? []).flatMap((e, i) => ((e.level ?? 0) <= level ? [i] : []));
      return { app, level: at, obj: { ...obj, effects: index.map((i) => obj.effects[i]) }, index };
    });
  const owner = new Map(objects.map((o) => [`${o.obj.id}@${o.app}`, o]));

  const load = () => {
    const graph = new DAG();
    const declared = new Map(); // node -> { app, json }
    for (const o of objects) {
      const claims = []; // nodes this object declares first: claimed only if it loads, so a bad record takes none
      // A number node, or a damage node, without {app}: shared with the first to declare it; marked if it differs.
      const share = (list, kind, sameness) => Object.fromEntries(Object.entries(list ?? {}).filter(([n, d]) => {
        if (n.includes('{app}')) return true;
        const json = JSON.stringify(sameness(d));
        const first = declared.get(`${kind}:${n}`);
        if (!first) return claims.push([`${kind}:${n}`, { app: o.app, json }]), true;
        if (first.json !== json && !o.conflicts) mark('node_conflict', { app: o.app, node: n, with: first.app });
        return false;
      }));
      const nodesOf = share(o.obj.nodes, 'node', (d) => [d.base ?? 0, d.data ?? null, d.list ?? false]);
      const damageOf = share(o.obj.damage, 'damage', (d) => d.components ?? null);
      o.conflicts = true; // marked once, on the first load
      try {
        // damage stays undefined when the record has none: load() then skips its copy-everything rollback.
        graph.load({ ...o.obj, nodes: nodesOf, damage: o.obj.damage && damageOf }, registry, { app: o.app, level: o.level });
        for (const [n, c] of claims) declared.set(n, c);
      } catch (err) {
        if (!o.bad) mark('bad_record', { app: o.app, message: err.message });
        o.bad = true;
      }
    }
    return graph;
  };

  // Resolve every node in name order. A cycle or a missing read drops the effects that caused it, and the scan goes
  // on from that node. One round collects every failure whose effects no earlier failure in the round named; those
  // are dropped together. Dropping an effect never makes a new failure, so the nodes already passed stay good, and
  // each round drops at least one effect, so this ends. The graph is built once: a dropped effect is removed in place.
  const graph = load();
  const names = [...graph.names(), ...graph.lists()].sort(); // a list's instead reads another list (fc82.2)
  for (let from = 0; from < names.length;) {
    const failures = [];
    const taken = new Set();
    let first = names.length;
    for (let i = from; i < names.length; i++) {
      try {
        graph.resolve(names[i]);
      } catch (e) {
        if (e.code !== 'cycle' && e.code !== 'missing_node') throw e;
        const culprits = e.code === 'cycle' ? e.sources : [e.by];
        const keys = culprits.map((c) => `${c.source}#${c.effect}`);
        if (keys.some((k) => taken.has(k))) continue;
        keys.forEach((k) => taken.add(k));
        failures.push([e, culprits]);
        first = Math.min(first, i);
      }
    }
    for (const [e, culprits] of failures) {
      for (const { source, effect } of culprits) {
        const o = owner.get(source);
        graph.removeEffect(source, effect);
        mark(e.code === 'cycle' ? 'cycle' : 'bad_reference', { app: o.app, effect: o.index[effect], ...(e.code === 'cycle' ? { path: e.path } : { node: e.node }) });
      }
    }
    from = first;
  }
  const values = graph.resolveAll();

  // The end check (doc 14 §5, step 6): counts, pools, filters, distinct. A count, pool or filter that reads a node
  // the build doesn't have marks its choice bad_reference and isn't checked.
  const applied = (s) => status.get(s.id).status === 'applied';
  const answers = new Map(); // slot -> applied steps, in stored order
  for (const s of on) if (s.kind === 'choice' && applied(s) && s.params.slot !== 'root/level') answers.set(s.params.slot, [...(answers.get(s.params.slot) ?? []), s]);
  const reported = new Set();
  // where: { slot } or, for a pool, { slots } (every choice that names it).
  const read = (where, node) => {
    if (Object.hasOwn(values, node)) return values[node];
    const key = `${JSON.stringify(where)}\u0000${node}`;
    if (!reported.has(key)) mark('bad_reference', { ...where, node });
    reported.add(key);
    return undefined;
  };
  const countOf = (slot, c) => (c === undefined ? 1 : typeof c === 'number' ? c : (() => {
    const v = read({ slot }, c?.node);
    return v === undefined ? undefined : Math.max(c.min ?? 0, v + (c.plus ?? 0));
  })());
  const slots = [...apps].flatMap(([path, { record }]) => (record.choices ?? []).filter((c) => (c.level ?? 0) <= level).map((c) => [`${path}/${c.id}`, choiceAt(path, c)]));
  const pools = new Map(); // pool node -> applied steps across its choices
  const counts = new Map();
  for (const [slot, c] of slots) {
    // Of picks past a count, a pool or a distinct value, the smallest step ids are kept and the rest marked: the most
    // recent picks are the extra ones (Devon, labs.md §5), whatever the stored order (fc82.4).
    const got = [...(answers.get(slot) ?? [])].sort((a, b) => cmp(a.id, b.id));
    const raw = c.pool !== undefined && c.count === undefined ? Infinity : countOf(slot, c.count);
    const count = raw === undefined || Number.isNaN(raw) ? undefined : Math.max(0, raw);
    counts.set(slot, count);
    if (count !== undefined) for (const s of got.slice(count)) mark('over_count', { step: s.id, slot, count });
    if (c.pool !== undefined) pools.set(c.pool, { slots: [...(pools.get(c.pool)?.slots ?? []), slot], got: [...(pools.get(c.pool)?.got ?? []), ...got] });
    const values = got.map((s) => ('value' in s.params.pick ? `value:${s.params.pick.value}` : entryOf(s.params.pick)));
    if (c.distinct) got.forEach((s, i) => values.indexOf(values[i]) < i && mark('not_distinct', { step: s.id, slot }));
    for (const s of got) {
      const why = offList(c, s.params.pick, slot);
      if (why) mark('off_list', { step: s.id, slot, ...why });
    }
  }
  // Lists (fc82.2): what the character holds, for the Lab to hide; a pick that adds what a grant or an earlier pick
  // (smaller step id) already gave is marked already_has, and stays applied. A second pick of one value in one distinct
  // slot is that slot's not_distinct, so it isn't marked again (decided by value, never by which pick not_distinct
  // marked). Two sources giving an entry's field differently mark list_conflict.
  const held = {};
  const pickOf = new Map(picks.map((p) => [`${apps.get(p.app).record.id}@${p.step.id}`, p]));
  const twice = (p, q) => p.slot === q.slot && p.value === q.value && p.choice.distinct;
  for (const list of graph.lists().sort()) {
    const { resolved, conflicts } = graph.explain(list);
    held[list] = resolved;
    for (const c of conflicts ?? []) mark('list_conflict', { list, id: c.id, field: c.field, app: owner.get(c.source)?.app });
    for (const entry of resolved) {
      const by = entry.sources.map((s) => pickOf.get(s));
      const grant = by.some((p) => p === undefined);
      const ps = by.filter(Boolean);
      const before = (p) => ps.filter((q) => cmp(q.step.id, p.step.id) < 0);
      for (const p of new Set(ps)) {
        if (!grant && before(p).length === 0) continue;
        if (before(p).some((q) => twice(p, q))) continue;
        mark('already_has', { step: p.step.id, slot: p.slot, list, entry: entry.id, by: entry.sources.filter((s) => pickOf.get(s) !== p) });
      }
    }
  }

  const left = new Map();
  for (const [pool, { slots: named, got }] of pools) {
    const size = read({ slots: named }, pool);
    if (size === undefined) continue;
    const ordered = [...got].sort((a, b) => cmp(a.id, b.id));
    for (const s of ordered.slice(Math.max(0, size))) mark('over_pool', { step: s.id, slot: s.params.slot, pool, size });
    left.set(pool, size - ordered.length);
  }

  function offList(c, pick, slot) {
    if ('value' in pick) {
      if (c.options && !c.options.includes(pick.value)) return { reason: 'not in options' };
      if (c.from?.list !== undefined) return listed(c.from.list, pick.value) !== undefined ? undefined : { reason: `not on list ${c.from.list}` };
      return undefined;
    }
    const record = loadRecord(pick);
    return c.from && record ? filterFails(c.from, record, slot) : undefined;
  }
  // A filter value { node } reads the node: its data.value for type and traits, its number for a level bound. A node
  // the build doesn't have marks the choice bad_reference (once), and that part of the filter isn't checked.
  function filterFails(f, record, slot) {
    const v = (x, number) => {
      if (x === null || typeof x !== 'object' || !('node' in x)) return x;
      if (read({ slot }, x.node) === undefined) return SKIP;
      return number ? values[x.node] : graph.explain(x.node).data?.value;
    };
    for (const [k, want] of Object.entries(f ?? {})) {
      if (k === 'any') {
        if (Array.isArray(want) && want.every((g) => filterFails(g, record, slot))) return { reason: 'no filter in any holds' };
      } else if (k === 'type') {
        const t = v(want);
        if (t !== SKIP && record.type !== t) return { reason: `type is not ${t}` };
      } else if (k === 'traits') {
        const need = (Array.isArray(want) ? want : [want]).map((t) => v(t)).filter((t) => t !== SKIP);
        const lacks = need.filter((t) => !(record.traits ?? []).includes(t));
        if (lacks.length) return { reason: `lacks traits ${lacks.join(', ')}` };
      } else if (k === 'level') {
        const l = record.level ?? 0;
        const [min, max] = [v(want?.min, true), v(want?.max, true)];
        if ((min !== undefined && min !== SKIP && l < min) || (max !== undefined && max !== SKIP && l > max)) return { reason: `level ${l} is outside ${JSON.stringify(want)}` };
      } else return { reason: `unknown filter field ${k}` };
    }
    return undefined;
  }

  // Open: each slot that exists with fewer answers than its count, and with some of its pool left.
  const open = [
    ...(top ? [] : ['root/level']),
    ...slots.filter(([slot, c]) => slot !== 'root/level' && (answers.get(slot)?.length ?? 0) < (counts.get(slot) ?? 0)
      && (c.pool === undefined || (left.get(c.pool) ?? 0) > 0)).map(([slot]) => slot),
  ];

  return {
    status: missing.size ? 'unfinished' : 'done',
    missing: [...missing.values()],
    graph,
    level,
    applications: [...apps].map(([path, { record, level: at, from }]) => ({ path, record, level: at, ...from })),
    picks: picks.map((p) => ({ step: p.step.id, slot: p.slot, value: p.value, ...(p.name ? { name: p.name } : {}), level: p.level, choice: p.choice })),
    steps: steps.map((s) => ({ id: s.id, ...status.get(s.id) })),
    marks,
    open,
    held,
  };
}

return { refsOf, build };
})();
const { DAG } = (() => {
// Number nodes, damage nodes, typed modifiers, data-driven stacking, explain().
// Modifier values are static (`value`), read another node (`from`), or come from a vetted
// compute module (`compute`: a function of { graph, args }, where graph.resolve(name) reads a node and args are the
// effect's own). A node with data.fold 'rank' is a proficiency rank (doc 14 §3): it takes only ops rank and increase,
// folded level by level. A failed resolve throws an Error with a code: 'cycle' (path, and the source that reads each
// next node), 'missing_node' (a node a modifier reads; by names that modifier) or 'unknown_node'. A loaded effect is
// named by source, target and effect, its index in its record's effects.

const STRATEGIES = {
  highest: { bonus: 'highest', penalty: 'lowest' },
  sum: { bonus: 'sum', penalty: 'sum' },
};

// count d die, then the signed flat; a zero flat is omitted, a count of 0 leaves the flat alone.
const render = (count, die, flat) => (count === 0 ? String(flat) : `${count}d${die}${flat === 0 ? '' : flat > 0 ? `+${flat}` : flat}`);
const copy = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const overlaps = (p, q) => p === q || p.startsWith(`${q}/`) || q.startsWith(`${p}/`);

const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const fail = (code, message, fields) => Object.assign(new Error(message), { code, ...fields });
const RANK_OPS = ['rank', 'increase'];
const LEGENDARY = 4;
const isRank = (node) => node?.data?.fold === 'rank';
// A modifier's args are copied and frozen once, when added: every resolve hands the same object to its module.
const frozen = (v) => {
  if (v !== null && typeof v === 'object') Object.values(v).forEach(frozen);
  return Object.freeze(v);
};

// `*` matches exactly one non-empty dot-separated segment: a.*.c matches a.b.c, not a.c or a.b.x.c.
const matches = (target, name) => {
  const t = target.split('.');
  const n = name.split('.');
  return t.length === n.length && t.every((seg, i) => (seg === '*' ? n[i] !== '' : seg === n[i]));
};

class DAG {
  #nodes = new Map();
  #modifiers = [];
  #rules = new Map();
  #damage = new Map();
  #lists = new Set(); // list nodes (fc82.2): named entries, such as a character's languages, traits and senses
  #appends = [];
  #exact = null; // #modifiers by exact target, for the kind checks when a node is added; null after a removal
  #byTarget = null; // #modifiers indexed for #explain: { exact: Map(target -> [i]), wild: Map(bucket -> [[i, segments]]) }; null when stale
  #resolved = null; // the explain memo resolve(), resolveAll() and applyTo() share, until the graph changes. Sound because a
  // compute module is a function of the graph alone (doc 06): nothing outside the graph can change a value.

  // Every change to nodes, damage, modifiers or rules goes through here first.
  #changed() {
    this.#byTarget = null;
    this.#resolved = null;
  }

  #push(m) {
    this.#modifiers.push(m);
    if (this.#exact) this.#exact.has(m.target) ? this.#exact.get(m.target).push(m) : this.#exact.set(m.target, [m]);
  }

  // The modifiers aimed at exactly name (a full scan per added node was an eighth of a goja replay).
  #aimedAt(name) {
    if (!this.#exact) {
      this.#exact = new Map();
      for (const m of this.#modifiers) this.#exact.has(m.target) ? this.#exact.get(m.target).push(m) : this.#exact.set(m.target, [m]);
    }
    return this.#exact.get(name) ?? [];
  }

  #memo() {
    return (this.#resolved ??= new Map());
  }

  // pointer: optional RFC 6901 path of this value in the host document (e.g. the stat block)
  // { list: true } declares a list node (fc82.2): no number, no pointer; effects add entries to it.
  addNode(name, opts) {
    this.#changed();
    const owner = this.#owner(name);
    if (owner) throw new Error(`node ${name} belongs to damage ${owner}`);
    if (this.#damage.has(name)) throw new Error(`node ${name} already exists as damage`);
    if (this.#lists.has(name)) throw new Error(`node ${name} already exists as a list`);
    if (opts?.list === undefined) {
      const wrong = this.#aimedAt(name).find((m) => m.entry !== undefined);
      if (wrong) throw new Error(`node ${name}: ${wrong.source} already adds an entry to it; only a list takes entries`);
      return this.#setNode(name, opts);
    }
    const { list, ...rest } = opts;
    if (list !== true || Object.keys(rest).length) throw new Error(`list ${name} takes only list: true`);
    if (this.#nodes.has(name)) throw new Error(`list ${name} already exists as a node`);
    const wrong = this.#aimedAt(name).find((m) => m.entry === undefined);
    if (wrong) throw new Error(`list ${name}: ${wrong.source} already has a ${wrong.op} on it; a list takes only entries`);
    this.#lists.add(name);
  }

  hasList(name) {
    return this.#lists.has(name);
  }

  lists() {
    return [...this.#lists];
  }

  #setNode(name, { base = 0, pointer, data } = {}) {
    if (!Number.isFinite(base)) throw new Error(`node ${name} needs a finite number base`);
    if (pointer !== undefined) this.#checkPointer(`node ${name}`, pointer);
    if (data !== undefined && !isObject(data)) throw new Error(`node ${name} data must be an object, got ${JSON.stringify(data)}`);
    if (data?.min !== undefined && !Number.isFinite(data.min)) throw new Error(`node ${name} data.min must be a finite number, got ${JSON.stringify(data.min)}`);
    if (data?.fold !== undefined && data.fold !== 'rank') throw new Error(`node ${name} data.fold must be 'rank', got ${JSON.stringify(data.fold)}`);
    if (data?.fold === 'rank') {
      if (!(Number.isInteger(base) && base >= 0 && base <= LEGENDARY)) throw new Error(`rank node ${name} needs a base from 0 to ${LEGENDARY}`);
      if (data.min !== undefined) throw new Error(`rank node ${name} takes no data.min: a rank folds, it doesn't stack`);
      const wrong = this.#aimedAt(name).find((m) => !m.dropped && !RANK_OPS.includes(m.op));
      if (wrong) throw new Error(`rank node ${name}: ${wrong.source} already has op ${wrong.op} on it; a rank takes only rank and increase`);
    }
    this.#nodes.set(name, { base, pointer, data: copy(data) });
  }

  // A list of damage components at pointer (the host's list). A component is
  // { count, die, flat, type, ...data }: count, die and flat become the number nodes
  // <name>.<i>.count, .die and .flat; data is kept as is. { passthrough: true } is a host entry left alone.
  addDamage(name, { pointer, components }) {
    this.#changed();
    if (this.#damage.has(name) || this.#nodes.has(name) || this.#lists.has(name)) throw new Error(`damage ${name} already exists`);
    // No pointer: a host places it and reads it through explain() (a character's Strikes, doc 14 §1).
    if (pointer !== undefined) this.#checkPointer(`damage ${name}`, pointer);
    const saved = new Map(this.#nodes);
    const nodes = [];
    try {
      const parts = components.map((c, i) => {
        if (c.passthrough) return { passthrough: true };
        const { count, die, flat, ...data } = c;
        if (typeof data.type !== 'string') throw new Error(`damage ${name} component ${i} needs a type`);
        Object.entries({ count, die, flat }).forEach(([k, base]) => {
          this.#setNode(`${name}.${i}.${k}`, { base, data });
          nodes.push(`${name}.${i}.${k}`);
        });
        return copy(data);
      });
      this.#damage.set(name, { pointer, components: parts, nodes, appended: [], appendedNodes: [] });
      this.#syncAppends();
    } catch (err) {
      this.#nodes = saved;
      this.#damage.delete(name);
      throw err;
    }
  }

  // Rebuilds every damage node's appended components from the append effects, after the host
  // components, in the order the effects were added (doc 02: list ops apply in order). An appended
  // component's numbers are named after its source (<name>.<source>.flat), so a modifier aimed at
  // one stays with it whatever else is appended or removed. Checks everything before changing anything.
  // ponytail: rebuilds all damage on every change; index the appends by target if this shows in a profile
  #syncAppends() {
    const plan = [...this.#damage].map(([name, rec]) => {
      const appended = [];
      for (const { source, value } of this.#appends.filter((a) => matches(a.target, name))) {
        if (appended.some((a) => a.source === source)) throw new Error(`damage ${name}: ${source} appends to it twice`);
        const { count, die, flat = 0, ...data } = value;
        const bases = { count, die, flat };
        for (const k of Object.keys(bases)) {
          const n = `${name}.${source}.${k}`;
          if (this.#nodes.has(n) && !rec.appendedNodes.includes(n)) throw new Error(`damage ${name}: node ${n} already exists`);
        }
        appended.push({ source, data, bases });
      }
      return [name, rec, appended];
    });
    for (const [name, rec, appended] of plan) {
      rec.appendedNodes.forEach((n) => this.#nodes.delete(n));
      const appendedNodes = [];
      for (const { source, data, bases } of appended) {
        for (const [k, base] of Object.entries(bases)) {
          this.#setNode(`${name}.${source}.${k}`, { base, data });
          appendedNodes.push(`${name}.${source}.${k}`);
        }
      }
      this.#damage.set(name, { ...rec, appended: appended.map(({ source, data }) => ({ source, data: copy(data) })), appendedNodes });
    }
  }

  #checkPointer(label, pointer) {
    if (typeof pointer !== 'string' || !pointer.startsWith('/')) throw new Error(`${label} pointer must start with /, got ${pointer}`);
    const taken = [...this.#nodes].map(([n, v]) => [`node ${n}`, v.pointer]).concat([...this.#damage].map(([n, v]) => [`damage ${n}`, v.pointer]));
    for (const [other, q] of taken) {
      if (other !== label && q !== undefined && overlaps(pointer, q)) throw new Error(`${label} pointer ${pointer} overlaps ${other} pointer ${q}`);
    }
  }

  #owner(name) {
    // A damage's nodes are named under it (<damage>.<i>.count), so only the name's own prefixes can own it.
    for (let at = name.indexOf('.', 1); at !== -1; at = name.indexOf('.', at + 1)) {
      const d = name.slice(0, at);
      const rec = this.#damage.get(d);
      if (rec && (rec.nodes.includes(name) || rec.appendedNodes.includes(name))) return d;
    }
  }

  removeNode(name) {
    this.#changed();
    const damage = this.#damage.get(name);
    if (damage) {
      this.#damage.delete(name);
      this.#appends = this.#appends.filter((a) => a.target !== name);
      return [...damage.nodes, ...damage.appendedNodes].forEach((n) => this.removeNode(n));
    }
    const owner = this.#owner(name);
    if (owner) throw new Error(`node ${name} belongs to damage ${owner}; remove the damage`);
    this.#nodes.delete(name);
    this.#lists.delete(name);
    this.#modifiers = this.#modifiers.filter((m) => m.target !== name);
    this.#exact = null;
  }

  hasNode(name) {
    return this.#nodes.has(name);
  }

  // against: a label (string) for the situation it applies in ('ranged attacks', 'the flanker'). Such a modifier never
  // counts in resolve(); explain() lists the node's value in each situation (situational effects, sfc6.3).
  // level: the level the effect counts from (doc 14 §3); only a rank's fold reads it. args go to the compute module.
  // entry: an add to a list node, { id, name?, ...data } (fc82.2). instead: { has, in, entry }, the entry added in its
  // place when list `in` has an entry with id `has` ('or darkvision if your ancestry already has low-light vision').
  addModifier({ source, target, op = 'add', value, from, compute, module, args, bonus_type, where, against, level, effect, entry, instead }) {
    this.#changed();
    if (typeof source !== 'string') throw new Error(`modifier source must be a string, got ${source}`);
    if (typeof target !== 'string' || target === '') throw new Error(`modifier ${source} target must be a non-empty string, got ${target}`);
    if (entry !== undefined || instead !== undefined) return this.#addEntry({ source, target, op, value, from, compute, bonus_type, against, level, effect, entry, instead, where });
    if (this.#lists.has(target)) throw new Error(`modifier ${source} on ${target}: a list takes only an add with an entry`);
    if (!['add', 'set', 'append', ...RANK_OPS].includes(op)) throw new Error(`modifier ${source} on ${target}: op ${op} is not supported`);
    if (level !== undefined && !(Number.isInteger(level) && level >= 0)) throw new Error(`modifier ${source} on ${target}: level must be a whole number, 0 or more`);
    if (effect !== undefined && !(Number.isInteger(effect) && effect >= 0)) throw new Error(`modifier ${source} on ${target}: effect must be an index, 0 or more`);
    if (args !== undefined && !(isObject(args) && typeof compute === 'function')) throw new Error(`modifier ${source} on ${target}: args must be an object, with a compute`);
    if (op === 'append') {
      if (level !== undefined) throw new Error(`modifier ${source} on ${target}: append takes only a value`);
      return this.#addAppend({ source, target, value, from, compute, bonus_type, where, against });
    }
    const node = this.#nodes.get(target);
    if (RANK_OPS.includes(op)) {
      const ok = op === 'rank' ? Number.isInteger(value) && value >= 0 && value <= LEGENDARY : value === undefined;
      if (!ok || [from, compute, bonus_type, where, against].some((v) => v !== undefined)) {
        throw new Error(`modifier ${source} on ${target}: ${op === 'rank' ? `rank takes only a value from 0 to ${LEGENDARY}` : 'increase takes no value'}, and a level`);
      }
      if (node && !isRank(node)) throw new Error(`modifier ${source} on ${target}: op ${op} needs a rank node (data.fold 'rank')`);
      this.#push({ source, target, op, value, level });
      return;
    }
    if (isRank(node)) throw new Error(`modifier ${source} on ${target}: a rank node takes only ops rank and increase, not ${op}`);
    if (against !== undefined && (typeof against !== 'string' || against.trim() === '' || op !== 'add')) {
      throw new Error(`modifier ${source} on ${target}: against must be a non-empty string, on an add`);
    }
    const kinds = [Number.isFinite(value), typeof from === 'string', typeof compute === 'function'];
    const given = [value, from, compute].filter((v) => v !== undefined).length;
    if (given !== 1 || !kinds.some(Boolean)) {
      throw new Error(`modifier ${source} on ${target} needs a finite number value, a from node or a compute function (exactly one)`);
    }
    if (where !== undefined && !(isObject(where) && Object.values(where).every((v) => ['string', 'number', 'boolean'].includes(typeof v)))) {
      throw new Error(`modifier ${source} on ${target}: where must be an object of strings, numbers or booleans`);
    }
    this.#push({ source, target, op, value, from, compute, module, args: args && frozen(copy(args)), bonus_type, where: copy(where), against, level, effect });
  }

  #addEntry({ source, target, op, value, from, compute, bonus_type, against, level, effect, entry, instead, where }) {
    // where is refused below: a list has no data.
    const bad = (why) => new Error(`modifier ${source} on ${target}: ${why}`);
    // sources is the field resolve() gives each entry, so an entry can't carry its own.
    const ok = (e) => isObject(e) && typeof e.id === 'string' && e.id !== '' && (e.name === undefined || typeof e.name === 'string') && !Object.hasOwn(e, 'sources');
    if (op !== 'add' || [value, from, compute, bonus_type, against, level].some((v) => v !== undefined)) throw bad('an entry is an add with only entry, instead and where');
    if (!ok(entry)) throw bad('entry needs a non-empty string id, a string name if any, and no sources');
    if (instead !== undefined) {
      const { has, in: list, entry: other, ...rest } = isObject(instead) ? instead : {};
      if (typeof has !== 'string' || has === '' || typeof list !== 'string' || list === '' || !ok(other) || Object.keys(rest).length) throw bad('instead needs has, in and entry');
      // No cycles: a list that instead reads never itself takes an instead.
      if (matches(target, list) || matches(list, target)) throw bad(`instead reads ${list}, the list it adds to`);
      const reader = this.#modifiers.find((m) => m.instead !== undefined && (matches(m.target, list) || matches(list, m.target)));
      if (reader) throw bad(`instead reads ${list}, which ${reader.source} adds to with an instead`);
      const read = this.#modifiers.find((m) => m.instead !== undefined && (matches(target, m.instead.in) || matches(m.instead.in, target)));
      if (read) throw bad(`${target} is read by ${read.source}'s instead, so it can't take one`);
    }
    if (this.#nodes.has(target) || this.#damage.has(target)) throw bad(`only a list takes an entry, and ${target} is not one`);
    if (where !== undefined) throw bad('a list has no data for where to read');
    this.#push({ source, target, op, entry: frozen(copy(entry)), ...(instead ? { instead: frozen(copy(instead)) } : {}), effect });
  }

  #addAppend({ source, target, value, from, compute, bonus_type, where, against }) {
    const ok = isObject(value) && !value.passthrough && typeof value.type === 'string'
      && Number.isFinite(value.count) && Number.isFinite(value.die) && (value.flat === undefined || Number.isFinite(value.flat));
    if (!ok) throw new Error(`modifier ${source} on ${target}: append needs a value { count, die, flat?, type, ...data }`);
    if ([from, compute, bonus_type, where, against].some((v) => v !== undefined)) throw new Error(`modifier ${source} on ${target}: append takes only a value`);
    if (source === '' || source.includes('.')) throw new Error(`modifier ${source} on ${target}: an append's source names its numbers, so it must be one name segment, without dots`);
    this.#appends.push({ source, target, value: copy(value) });
    try {
      this.#syncAppends();
    } catch (err) {
      this.#appends.pop();
      throw err;
    }
  }

  // One loaded effect: build() drops an effect that fails a resolve (doc 14 §5). It's marked dropped, not removed,
  // so the target index stands: a build dropping many cycles one at a time doesn't rebuild it each time.
  removeEffect(source, effect) {
    for (const m of this.#modifiers) if (m.source === source && m.effect === effect) m.dropped = true;
    this.#resolved = null;
  }

  removeModifiersBySource(source) {
    this.#changed();
    this.#modifiers = this.#modifiers.filter((m) => m.source !== source);
    this.#exact = null;
    this.#appends = this.#appends.filter((a) => a.source !== source);
    this.#syncAppends();
  }

  // strategy: 'highest' | 'sum' | { bonus: 'highest'|'sum', penalty: 'lowest'|'sum' }
  registerStackingRule(bonusType, strategy) {
    this.#changed();
    const rule = typeof strategy === 'string' ? STRATEGIES[strategy] : strategy;
    const ok = rule && ['highest', 'sum'].includes(rule.bonus) && ['lowest', 'sum'].includes(rule.penalty);
    if (!ok) throw new Error(`unknown stacking strategy: ${typeof strategy === 'string' ? strategy : JSON.stringify(strategy)}`);
    this.#rules.set(bonusType, { bonus: rule.bonus, penalty: rule.penalty });
  }

  // A list resolves to its entries (fc82.2); resolveAll() and names() are the number nodes only.
  resolve(name) {
    if (this.#damage.has(name)) throw new Error(`${name} is damage, not a number`);
    return this.#explain(name, this.#memo()).resolved;
  }

  names() {
    return [...this.#nodes.keys()];
  }

  resolveAll() {
    const memo = this.#memo();
    return Object.fromEntries([...this.#nodes.keys()].map((n) => [n, this.#explain(n, memo).resolved]));
  }

  applyTo(doc) {
    const out = JSON.parse(JSON.stringify(doc));
    const at = (pointer) => {
      const keys = pointer.split('/').slice(1).map((k) => k.replaceAll('~1', '/').replaceAll('~0', '~'));
      let parent = out;
      keys.forEach((k, i) => {
        if (parent === null || typeof parent !== 'object' || !Object.hasOwn(parent, k)) throw new Error(`pointer not found: ${pointer}`);
        if (i < keys.length - 1) parent = parent[k];
      });
      return [parent, keys.at(-1)];
    };
    const write = (pointer, value) => {
      const [parent, key] = at(pointer);
      parent[key] = value;
    };
    const memo = this.#memo();
    for (const [name, { pointer }] of this.#nodes) if (pointer !== undefined) write(pointer, this.#explain(name, memo).resolved);
    for (const [name, { pointer: placed }] of this.#damage) {
      if (placed === undefined) continue;
      const { pointer, components } = this.#explainDamage(name, memo);
      const hosted = this.#damage.get(name).components.length;
      components.slice(0, hosted).forEach((c, i) => c.passthrough || write(`${pointer}/${i}/formula`, c.formula));
      const added = components.slice(hosted);
      if (added.length === 0) continue;
      const [parent, key] = at(pointer);
      if (!Array.isArray(parent[key])) throw new Error(`damage ${name} pointer ${pointer} is not a list`);
      for (const { formula, type, source, count, die, flat, ...rest } of added) parent[key].push({ ...rest, formula, damage_type: type });
    }
    return out;
  }

  // A game object: its stacking rules, nodes, damage nodes and effects (ops add, set, append, rank and increase).
  // Effects take the object's id as source; a compute names a module in the registry.
  // app: the application id (doc 14 §1). Effects' source becomes <id>@<app>, and {app} in a node's or damage's name or
  // pointer, a target, a from or args is filled with it. level: the application's level; an effect counts from the
  // higher of it and its own level (§3).
  // All or nothing: if any part throws, the DAG is left as it was.
  load(obj, registry, { app, level } = {}) {
    if (app !== undefined && (typeof app !== 'string' || app === '')) throw new Error(`${obj.id}: app must be a non-empty string`);
    if (level !== undefined && !(Number.isInteger(level) && level >= 0)) throw new Error(`${obj.id}: level must be a whole number, 0 or more`);
    const fill = (s) => (app === undefined || typeof s !== 'string' || !s.includes('{app}') ? s : s.replaceAll('{app}', () => app));
    // {app} in a node's or damage's name and pointer: each copy of a record gets its own, in the graph and the document.
    // In a pointer the path is one segment, so its / and ~ are escaped (RFC 6901): a granted item's is root/x/fist.
    const segment = app?.replaceAll('~', '~0').replaceAll('/', '~1');
    const own = (list) => Object.fromEntries(Object.entries(list).map(([n, v]) => [fill(n), v?.pointer?.includes?.('{app}') ? { ...v, pointer: v.pointer.replaceAll('{app}', () => segment) } : v]));
    const mine = (list) => app !== undefined && Object.entries(list ?? {}).some(([n, v]) => n.includes('{app}') || v?.pointer?.includes?.('{app}'));
    if (mine(obj.nodes)) obj = { ...obj, nodes: own(obj.nodes) };
    if (mine(obj.damage)) obj = { ...obj, damage: own(obj.damage) };
    this.#changed();
    // Damage and appends rewrite other damage's nodes, so those objects save everything. The rest only add nodes and
    // push modifiers, which undo by name and by length (a character loads ~120 objects; copying every map each time
    // was most of a replay).
    const whole = obj.damage !== undefined || (obj.effects ?? []).some((e) => e?.op === 'append');
    const saved = whole
      ? [new Map(this.#nodes), [...this.#modifiers], new Map(this.#rules), new Map(this.#damage), [...this.#appends], new Set(this.#lists)]
      : [this.#modifiers.length, new Map(this.#rules), new Set(Object.keys(obj.nodes ?? {}).filter((n) => this.#nodes.has(n) || this.#lists.has(n)))];
    try {
      this.#load(obj, registry, app === undefined ? obj.id : `${obj.id}@${app}`, level, fill);
    } catch (err) {
      if (whole) [this.#nodes, this.#modifiers, this.#rules, this.#damage, this.#appends, this.#lists] = saved;
      else {
        for (const name of Object.keys(obj.nodes ?? {})) if (!saved[2].has(name)) this.#nodes.delete(name) || this.#lists.delete(name);
        this.#modifiers.length = saved[0];
        this.#rules = saved[1];
      }
      this.#exact = null;
      this.#changed();
      throw err;
    }
  }

  #load(obj, registry, source, level, fill) {
    for (const [type, strategy] of Object.entries(obj.stacking ?? {})) {
      const had = this.#rules.get(type);
      this.registerStackingRule(type, strategy);
      // A second, different rule for a type would make the result depend on load order.
      if (had && (had.bonus !== this.#rules.get(type).bonus || had.penalty !== this.#rules.get(type).penalty)) {
        throw new Error(`${obj.id}: stacking rule for ${type} conflicts with one already registered`);
      }
    }
    for (const [name, node] of Object.entries(obj.nodes ?? {})) {
      if (this.#nodes.has(name) || this.#lists.has(name)) throw new Error(`${obj.id}: node ${name} already exists`);
      this.addNode(name, node);
    }
    for (const [name, damage] of Object.entries(obj.damage ?? {})) this.addDamage(name, damage);
    for (const [i, e] of (obj.effects ?? []).entries()) {
      if (!['add', 'set', 'append', ...RANK_OPS].includes(e.op ?? 'add')) throw new Error(`${obj.id}: op ${e.op} is not supported yet`);
      if (e.condition !== undefined) throw new Error(`${obj.id}: conditions are not supported yet`);
      if (e.level !== undefined && !(Number.isInteger(e.level) && e.level >= 0)) throw new Error(`${obj.id}: effect on ${e.target}: level must be a whole number, 0 or more`);
      // An append has no level: it adds a damage component, which no fold reads.
      const at = e.op === 'append' || (level === undefined && e.level === undefined) ? undefined : Math.max(level ?? 0, e.level ?? 0);
      const args = e.args === undefined ? undefined : JSON.parse(JSON.stringify(e.args), (k, v) => fill(v));
      const m = { source, target: fill(e.target), op: e.op, value: e.value, from: fill(e.from), args, bonus_type: e.bonus_type, where: e.where, against: e.against, level: at, effect: e.op === 'append' ? undefined : i };
      if (e.entry !== undefined || e.instead !== undefined) Object.assign(m, { entry: e.entry, instead: e.instead && { ...e.instead, in: fill(e.instead.in) }, level: undefined });
      if (e.compute !== undefined) {
        if (!registry) throw new Error(`${obj.id}: compute needs a registry`);
        Object.assign(m, { compute: registry.module(e.compute), module: e.compute });
      }
      this.addModifier(m);
    }
  }

  explain(name) {
    return this.#damage.has(name) ? this.#explainDamage(name, new Map()) : this.#explain(name, new Map());
  }

  #explainDamage(name, memo) {
    const { pointer, components, appended } = this.#damage.get(name);
    const part = (c, key) => {
      const [count, die, flat] = ['count', 'die', 'flat'].map((k) => this.#explain(`${name}.${key}.${k}`, memo));
      return { ...copy(c), formula: render(count.resolved, die.resolved, flat.resolved), count, die, flat };
    };
    const parts = components.map((c, i) => (c.passthrough ? { passthrough: true } : part(c, i)))
      .concat(appended.map(({ source, data }) => ({ ...part(data, source), source })));
    const formula = parts.filter((p) => !p.passthrough).map((p) => `${p.formula} ${p.type}`).join(' plus ');
    return { node: name, pointer, formula, components: parts };
  }

  // path: the nodes being resolved that led here; via[i]: the modifier on path[i] that reads the next one. A cycle is
  // reported from its smallest node name, so it reads the same whichever node the resolve started at.
  #explain(name, memo, path = [], via = []) {
    if (memo.has(name)) return memo.get(name);
    const start = path.indexOf(name);
    if (start !== -1) {
      const nodes = path.slice(start);
      const edges = via.slice(start);
      const k = nodes.indexOf([...nodes].sort()[0]);
      const turn = (list) => [...list.slice(k), ...list.slice(0, k)];
      const cycle = turn(nodes);
      throw fail('cycle', `cycle: ${[...path, name].join(' -> ')}`, { path: [...cycle, cycle[0]], sources: turn(edges) });
    }
    if (this.#lists.has(name)) return this.#explainList(name, memo, path, via);
    const node = this.#nodes.get(name);
    if (!node) throw fail('unknown_node', `unknown node: ${name}`, { node: name });

    const rank = isRank(node);
    const added = new Map(); // entry -> its place in the order the modifiers were added: the last set added wins
    // One pass, skipping an absent where (fc82.5). An entry that reached a number by wildcard is listed, kept: false
    // (fc82.2).
    const strays = [];
    const here = [];
    for (const m of this.#targeting(name)) {
      if (m.where && !Object.entries(m.where).every(([k, v]) => node.data?.[k] === v)) continue;
      if (m.entry === undefined) here.push(m);
      else strays.push({ source: m.source, entry: copy(m.entry), ...(m.target !== name ? { target: m.target } : {}), kept: false, reason: `entry: ${name} is not a list` });
    }
    const all = here
      .map((m, i) => {
        const entry = { source: m.source, bonus_type: m.bonus_type ?? 'untyped' };
        added.set(entry, i);
        if (m.op !== 'add') entry.op = m.op;
        // An effect is named by its source and target, and by effect, its index in its record's effects, when loaded.
        const named = { source: m.source, target: m.target, ...(m.effect !== undefined ? { effect: m.effect } : {}) };
        const read = (n) => {
          if (!this.#nodes.has(n)) throw fail('missing_node', `unknown node: ${n} (read by ${m.source} on ${name})`, { node: n, by: { ...named, node: name } });
          const edge = { ...named, ...(m.from !== undefined ? { from: m.from } : { module: m.module }) };
          return this.#explain(n, memo, [...path, name], [...via, edge]).resolved;
        };
        // On a rank node, a line that isn't a rank op is only listed (kept: false): what it would read isn't evaluated.
        if (rank && !RANK_OPS.includes(m.op)) Object.assign(entry, m.from !== undefined ? { from: m.from } : m.compute !== undefined ? { module: m.module } : { value: m.value });
        else if (m.from !== undefined) Object.assign(entry, { value: read(m.from), from: m.from });
        else if (m.op === 'increase') entry.value = 1;
        else if (m.compute === undefined) entry.value = m.value;
        else {
          const reads = [];
          const value = m.compute({ graph: { resolve: (n) => (reads.push(n), read(n)) }, ...(m.args ? { args: m.args } : {}) });
          if (!Number.isFinite(value)) throw new Error(`compute for ${name} from ${m.source} returned ${value}, not a finite number`);
          Object.assign(entry, { value }, m.module === undefined ? {} : { module: m.module }, m.args ? { args: { ...m.args } } : {}, { reads });
        }
        if (m.level !== undefined) entry.level = m.level;
        if (m.target !== name) entry.target = m.target;
        if (m.where !== undefined) entry.where = copy(m.where);
        if (m.against !== undefined) entry.against = m.against;
        return entry;
      })
      // Canonical order: explain() output, stacking ties and fractional sums don't depend on insertion order.
      .sort((a, b) => cmp(a.source, b.source) || cmp(a.op ?? '', b.op ?? '') || cmp(a.from ?? '', b.from ?? '') || cmp(a.module ?? '', b.module ?? '') || cmp(a.bonus_type, b.bonus_type) || (a.value ?? 0) - (b.value ?? 0) || cmp(a.target ?? '', b.target ?? '') || cmp(JSON.stringify(a.where ?? {}), JSON.stringify(b.where ?? {})) || cmp(a.against ?? '', b.against ?? '') || (a.level ?? 0) - (b.level ?? 0) || cmp(JSON.stringify(a.args ?? {}), JSON.stringify(b.args ?? {})));
    if (rank) {
      const result = { node: name, base: node.base, ...this.#fold(node, all) };
      result.modifiers.push(...strays);
      if (node.pointer !== undefined) result.pointer = node.pointer;
      result.data = copy(node.data);
      memo.set(name, result);
      return result;
    }
    // A rank op that reached a plain node (by wildcard, or added before the node) is listed, kept: false.
    const misplaced = all.filter((m) => RANK_OPS.includes(m.op)).map((m) => ({ ...m, kept: false, reason: `${m.op}: ${name} is not a rank node` }));
    const lines = all.filter((m) => !RANK_OPS.includes(m.op));
    const { modifiers, resolved } = this.#total(node, lines.filter((m) => m.against === undefined), added);
    modifiers.push(...misplaced, ...strays);
    const result = { node: name, base: node.base, modifiers, resolved };
    if (node.pointer !== undefined) result.pointer = node.pointer;
    if (node.data !== undefined) result.data = copy(node.data);
    // Each situation: the node's own modifiers and that situation's, stacked together, so a situational status bonus
    // and a status bonus that always applies count once.
    const labels = [...new Set(lines.map((m) => m.against).filter((a) => a !== undefined))].sort();
    if (labels.length) result.situational = labels.map((against) => ({ against, ...this.#total(node, lines.filter((m) => m.against === undefined || m.against === against), added) }));
    memo.set(name, result);
    return result;
  }

  // A list (fc82.2): its entries by id, each once, with every source that adds it, in the order they were added. The
  // name and data come from the first source that gives each field, so a bare pick of 'common' and a grant of
  // "Common" are one entry; two sources giving one field differently are listed in conflicts. An instead reads its
  // list once that list resolves. A number effect that reached it by wildcard is listed, kept: false.
  #explainList(name, memo, path, via) {
    const lines = this.#targeting(name);
    const byId = new Map();
    const conflicts = [];
    const modifiers = [];
    for (const m of lines) {
      if (m.entry === undefined) {
        modifiers.push({ source: m.source, op: m.op, ...(m.target !== name ? { target: m.target } : {}), kept: false, reason: `${m.op}: ${name} is a list` });
        continue;
      }
      let add = m.entry;
      if (m.instead) {
        const named = { source: m.source, target: m.target, ...(m.effect !== undefined ? { effect: m.effect } : {}) };
        if (!this.#lists.has(m.instead.in)) throw fail('missing_node', `unknown list: ${m.instead.in} (read by ${m.source} on ${name})`, { node: m.instead.in, by: { ...named, node: name } });
        const held = this.#explain(m.instead.in, memo, [...path, name], [...via, { ...named, instead: m.instead.in }]).resolved;
        if (held.some((e) => e.id === m.instead.has)) add = m.instead.entry;
      }
      const { id, ...fields } = add;
      const at = byId.get(id) ?? byId.set(id, { id, sources: [] }).get(id);
      for (const [k, v] of Object.entries(fields)) {
        if (!Object.hasOwn(at, k)) at[k] = copy(v);
        else if (JSON.stringify(at[k]) !== JSON.stringify(v)) conflicts.push({ id, field: k, source: m.source });
      }
      at.sources.push(m.source);
    }
    const resolved = [...byId.values()].sort((a, b) => cmp(a.id, b.id));
    const result = { node: name, list: true, resolved, modifiers };
    if (conflicts.length) result.conflicts = conflicts;
    memo.set(name, result);
    return result;
  }

  // A rank (doc 14 §3), level by level from the base: the highest grant at that level, then each increase, never past
  // legendary. Lines that change nothing, or aren't rank ops, are kept: false with a reason. steps: the rank after each
  // level that changed it, and the sources that did.
  #fold(node, lines) {
    const modifiers = lines.map((m) => ({ ...m, ...(m.where ? { where: { ...m.where } } : {}), ...(m.reads ? { reads: [...m.reads] } : {}), kept: true }));
    for (const m of modifiers) if (!RANK_OPS.includes(m.op)) Object.assign(m, { kept: false, reason: `${m.op ?? 'add'}: a rank takes only rank and increase` });
    const levels = [...new Set(modifiers.filter((m) => m.kept).map((m) => m.level ?? 0))].sort((a, b) => a - b);
    let rank = node.base;
    const steps = [];
    for (const level of levels) {
      const here = modifiers.filter((m) => m.kept && (m.level ?? 0) === level);
      const sources = [];
      // The highest grant first, so a lower one at the same level is the one listed as changing nothing.
      for (const m of here.filter((x) => x.op === 'rank').sort((a, b) => b.value - a.value)) {
        if (m.value > rank) {
          rank = m.value;
          sources.push(m.source);
        } else Object.assign(m, { kept: false, reason: `rank: already ${rank} at level ${level}` });
      }
      for (const m of here.filter((x) => x.op === 'increase')) {
        if (rank < LEGENDARY) {
          rank += 1;
          sources.push(m.source);
        } else Object.assign(m, { kept: false, reason: `increase: already legendary (${LEGENDARY}) at level ${level}` });
      }
      if (sources.length) steps.push({ level, rank, sources });
    }
    return { modifiers, resolved: rank, steps };
  }

  // The modifiers aimed at name, exactly or by wildcard, in the order they were added.
  #targeting(name) {
    if (!this.#byTarget) {
      const exact = new Map();
      const wild = new Map(); // '<segments>:<first segment or *>' -> [[i, segments]]
      const push = (map, key, v) => (map.has(key) ? map.get(key).push(v) : map.set(key, [v]));
      this.#modifiers.forEach((m, i) => {
        if (!m.target.includes('*')) return push(exact, m.target, i);
        const t = m.target.split('.');
        push(wild, `${t.length}:${t[0]}`, [i, t]);
      });
      this.#byTarget = { exact, wild };
    }
    const { exact, wild } = this.#byTarget;
    const n = name.split('.');
    const fits = ([, t]) => t.every((seg, k) => (seg === '*' ? n[k] !== '' : seg === n[k]));
    const hits = [...(wild.get(`${n.length}:${n[0]}`) ?? []), ...(n[0] === '' || n[0] === '*' ? [] : wild.get(`${n.length}:*`) ?? [])].filter(fits).map(([i]) => i);
    const at = exact.get(name) ?? [];
    return (hits.length ? [...at, ...hits].sort((a, b) => a - b) : at).map((i) => this.#modifiers[i]).filter((m) => !m.dropped);
  }

  // The node's value from these modifier lines: the last set, stacking, then data.min's floor. Marks each line kept or
  // not, on a copy.
  #total(node, lines, added) {
    const modifiers = lines.map((m) => ({ ...m, ...(m.where ? { where: { ...m.where } } : {}), ...(m.reads ? { reads: [...m.reads] } : {}), kept: true }));
    const sets = lines.filter((m) => m.op === 'set');
    const lastSet = sets.length ? modifiers[lines.indexOf(sets.reduce((a, b) => (added.get(b) > added.get(a) ? b : a)))] : undefined;
    for (const m of modifiers) {
      if (m.op === 'set' && m !== lastSet) Object.assign(m, { kept: false, reason: `set: ${lastSet.source} was set later` });
    }
    this.#stack(modifiers.filter((m) => m.op !== 'set'));

    const start = lastSet ? lastSet.value : node.base;
    const counted = (m) => m.kept && m.op !== 'set';
    let resolved = modifiers.reduce((sum, m) => (counted(m) ? sum + m.value : sum), start);
    // data.min: penalties can't take the value below min, nor below its value before penalties (start plus
    // bonuses), when that is lower. The clamp is a kept line of its own, so resolved stays base plus kept lines.
    if (node.data?.min !== undefined) {
      const floor = Math.min(node.data.min, modifiers.reduce((sum, m) => (counted(m) && m.value > 0 ? sum + m.value : sum), start));
      if (resolved < floor) {
        modifiers.push({ source: 'data.min', op: 'floor', value: floor - resolved, kept: true, reason: `penalties can't take it below ${floor}` });
        resolved = floor;
      }
    }
    return { modifiers, resolved };
  }

  // Marks suppressed modifiers kept:false with a reason. Unknown types sum.
  #stack(modifiers) {
    if (modifiers.length < 2) return;
    for (const [type, rule] of this.#rules) {
      const ofType = modifiers.filter((m) => m.bonus_type === type);
      if (ofType.length < 2) continue;
      for (const sign of ['bonus', 'penalty']) {
        const group = ofType.filter((m) => (m.value < 0) === (sign === 'penalty'));
        if (rule[sign] === 'sum' || group.length < 2) continue;
        const better = sign === 'bonus' ? (a, b) => a.value > b.value : (a, b) => a.value < b.value;
        const winner = group.reduce((w, m) => (better(m, w) ? m : w)); // ties: first in canonical order
        for (const m of group) {
          if (m === winner) continue;
          const how = m.value === winner.value ? 'is equal' : sign === 'bonus' ? 'is higher' : 'is worse';
          const by = winner.target === undefined ? winner.source : `${winner.source} (${winner.target})`;
          Object.assign(m, { kept: false, reason: `${type} ${sign}: ${by} ${how}` });
        }
      }
    }
  }
}

return { DAG };
})();
const { diff, applyOps } = (() => {
// RFC 6902 diff between two JSON documents: [{ op, path, value }], valid applied in order.
// Arrays compare by index (same as wI2L/jsondiff's default in pfsrd2-data-api), so the patches match what
// consumers already highlight. An item list tagged by tagItems (every item in `before` an object with its own
// lab_id) pairs items by lab_id instead, so one Strike put in mid-list is one add, not a change to every later one.

const copyJSON = (v) => JSON.parse(JSON.stringify(v));
const escape = (key) => String(key).replaceAll('~', '~0').replaceAll('/', '~1');
const kind = (v) => (Array.isArray(v) ? 'array' : v !== null && typeof v === 'object' ? 'object' : 'scalar');

// Pair by lab_id: every item of a has a unique lab_id, and the items b keeps are in the same order (a reorder
// would need moves; it goes by index).
function byLabId(a, b) {
  if (a.length === 0 || !a.every((x) => kind(x) === 'object' && x.lab_id !== undefined)) return false;
  const at = new Map(a.map((x, i) => [x.lab_id, i]));
  if (at.size !== a.length) return false;
  const order = b.filter((x) => kind(x) === 'object' && at.has(x.lab_id)).map((x) => at.get(x.lab_id));
  return new Set(order).size === order.length && order.every((v, i) => i === 0 || v > order[i - 1]);
}

function diff(before, after) {
  const ops = [];
  const walk = (a, b, path) => {
    const k = kind(a);
    if (k !== kind(b) || (k === 'scalar' && a !== b)) {
      ops.push({ op: 'replace', path, value: b });
    } else if (k === 'array' && byLabId(a, b)) {
      const ids = new Set(b.map((x) => x?.lab_id));
      for (let i = a.length - 1; i >= 0; i--) if (!ids.has(a[i].lab_id)) ops.push({ op: 'remove', path: `${path}/${i}` });
      const kept = new Map(a.filter((x) => ids.has(x.lab_id)).map((x) => [x.lab_id, x]));
      // After the removals the kept items are in b's order, so each b item lands at its own index.
      b.forEach((x, i) => (kept.has(x?.lab_id) ? walk(kept.get(x.lab_id), x, `${path}/${i}`) : ops.push({ op: 'add', path: `${path}/${i}`, value: x })));
    } else if (k === 'array') {
      const common = Math.min(a.length, b.length);
      for (let i = 0; i < common; i++) walk(a[i], b[i], `${path}/${i}`);
      for (let i = a.length - 1; i >= common; i--) ops.push({ op: 'remove', path: `${path}/${i}` });
      for (let i = common; i < b.length; i++) ops.push({ op: 'add', path: `${path}/${i}`, value: b[i] });
    } else if (k === 'object') {
      for (const key of Object.keys(a)) {
        const p = `${path}/${escape(key)}`;
        if (!Object.hasOwn(b, key)) ops.push({ op: 'remove', path: p });
        else walk(a[key], b[key], p);
      }
      for (const key of Object.keys(b)) {
        if (!Object.hasOwn(a, key)) ops.push({ op: 'add', path: `${path}/${escape(key)}`, value: b[key] });
      }
    }
  };
  walk(before, after, '');
  return ops;
}

// Applies RFC 6902 add/remove/replace ops (all diff() makes) to doc, and returns it (a new one for path '').
function applyOps(doc, ops) {
  const unescape = (k) => k.replaceAll('~1', '/').replaceAll('~0', '~');
  for (const { op, path, value } of ops) {
    if (path === '') { doc = copyJSON(value); continue; }
    const keys = path.slice(1).split('/').map(unescape);
    const last = keys.pop();
    const parent = keys.reduce((node, k) => node[Array.isArray(node) ? Number(k) : k], doc);
    if (Array.isArray(parent)) {
      const i = last === '-' ? parent.length : Number(last);
      if (op === 'add') parent.splice(i, 0, copyJSON(value));
      else if (op === 'remove') parent.splice(i, 1);
      else parent[i] = copyJSON(value);
    } else if (op === 'remove') delete parent[last];
    else parent[last] = copyJSON(value);
  }
  return doc;
}

return { diff, applyOps };
})();
const { Registry } = (() => {
// Catalog of game objects by id, plus the vetted compute modules they may name by cmp:<hash> id.
// Never compiles code: modules arrive as functions built at build time (doc 06).

const copy = (o) => JSON.parse(JSON.stringify(o));

class Registry {
  #objects = new Map();
  #modules = new Map();

  addModule(id, fn) {
    if (typeof id !== 'string' || !/^cmp:[0-9a-f]+$/.test(id)) throw new Error(`module id must be cmp:<hex>, got ${id}`);
    if (typeof fn !== 'function') throw new Error(`module ${id} must be a function`);
    if (this.#modules.has(id)) throw new Error(`duplicate module: ${id}`);
    this.#modules.set(id, fn);
  }

  module(id) {
    if (!this.#modules.has(id)) throw new Error(`unknown module: ${id}`);
    return this.#modules.get(id);
  }

  register(obj) {
    const o = copy(obj ?? {});
    const { id, name, type } = o;
    if (![id, name, type].every((v) => typeof v === 'string' && v !== '')) throw new Error('game object needs non-empty string id, name and type');
    for (const key of ['tags', 'requires']) {
      if (o[key] !== undefined && !(Array.isArray(o[key]) && o[key].every((v) => typeof v === 'string'))) {
        throw new Error(`${id}: ${key} must be an array of strings`);
      }
    }
    const effects = o.effects ?? [];
    if (!Array.isArray(effects) || !effects.every((e) => e !== null && typeof e === 'object' && !Array.isArray(e))) {
      throw new Error(`${id}: effects must be an array of objects`);
    }
    if (this.#objects.has(id)) throw new Error(`duplicate game object: ${id}`);
    for (const effect of effects) {
      for (const key of ['compute', 'condition']) {
        const ref = effect[key];
        if (ref !== undefined && !this.#modules.has(ref)) throw new Error(`unknown module: ${ref} in ${id}`);
      }
    }
    this.#objects.set(id, o);
  }

  has(id) {
    return this.#objects.has(id);
  }

  get(id) {
    if (!this.#objects.has(id)) throw new Error(`unknown game object: ${id}`);
    return copy(this.#objects.get(id));
  }

  find({ type, name, tags = [] } = {}) {
    if (!Array.isArray(tags)) throw new Error('find: tags must be an array');
    return [...this.#objects.values()]
      .filter((o) => (type === undefined || o.type === type) && (name === undefined || o.name === name))
      .filter((o) => tags.every((t) => (o.tags ?? []).includes(t)))
      .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
      .map(copy);
  }

  // The object and its transitive requires, dependencies first, each once.
  withRequires(id) {
    const out = [];
    const done = new Set();
    const visit = (oid, path, requiredBy) => {
      if (path.includes(oid)) throw new Error(`circular requires: ${[...path, oid].join(' -> ')}`);
      if (done.has(oid)) return;
      if (!this.#objects.has(oid)) {
        throw new Error(requiredBy === undefined ? `unknown game object: ${oid}` : `missing dependency: ${oid} (required by ${requiredBy})`);
      }
      const obj = this.#objects.get(oid);
      for (const dep of obj.requires ?? []) visit(dep, [...path, oid], oid);
      done.add(oid);
      out.push(copy(obj));
    };
    visit(id, [], undefined);
    return out;
  }
}

return { Registry };
})();
const { tagItems, untagItems, raisedNote, shieldStats, strikeTraits, strikeLabel, modeKind, gearEntry, gearKind, proseSpan, damageWordsSpan, moveItem, applyStep } = (() => {
// Monster Lab steps on a pfsrd2 creature document (521-architect monster-lab.md §1-2).
// Targets are JSON Pointers in which a list item is written @<lab_id>, never by index.
// applyStep never changes its input and never throws for a step it can't apply.








const copy = (v) => JSON.parse(JSON.stringify(v));
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const slugOf = (item) => {
  const s = [item.name, item.damage_type, item.effect, item.type].find((v) => typeof v === 'string' && v !== '') ?? '';
  return s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'item';
};

// Every array of objects is an item list; each item without a lab_id gets <origin>.<slug>.<nth>.
function tagItems(doc, origin) {
  const out = copy(doc);
  const walk = (v) => {
    if (Array.isArray(v)) {
      const taken = new Set(v.filter(isObject).map((i) => i.lab_id));
      const nth = {};
      for (const item of v) {
        if (!isObject(item) || item.lab_id !== undefined) continue;
        const slug = slugOf(item);
        let id;
        do id = `${origin}.${slug}.${(nth[slug] = (nth[slug] ?? -1) + 1)}`; while (taken.has(id));
        item.lab_id = id;
      }
    }
    if (v !== null && typeof v === 'object') Object.values(v).forEach(walk);
  };
  walk(out);
  return out;
}

function untagItems(doc) {
  return JSON.parse(JSON.stringify(doc), (k, v) => (isObject(v) ? (({ lab_id, ...rest }) => rest)(v) : v));
}

const nameOf = (id) => {
  const slug = id.split('.').at(-2) ?? id;
  return slug.charAt(0).toUpperCase() + slug.slice(1).replaceAll('-', ' ');
};

function locate(doc, target) {
  if (typeof target !== 'string' || !target.startsWith('/')) return { status: 'failed', reason: `target must be a JSON Pointer, got ${target}` };
  const keys = target.split('/').slice(1).map((k) => k.replaceAll('~1', '/').replaceAll('~0', '~'));
  let parent = doc;
  const real = [];
  for (const [i, k] of keys.entries()) {
    const last = i === keys.length - 1;
    let key = k;
    if (k === '__proto__') return { status: 'failed', reason: `${target}: __proto__ is not a field` };
    if (Array.isArray(parent)) {
      const items = parent.some(isObject);
      if (k.startsWith('@')) {
        if (parent.length > 0 && !items) return { status: 'failed', reason: `${target}: ${k} names an item, but this list holds plain values` };
        key = parent.findIndex((x) => isObject(x) && x.lab_id === k.slice(1));
        if (key < 0) return { status: 'waiting', reason: `${nameOf(k.slice(1))}: no longer on the creature` };
      } else if (items) {
        return { status: 'failed', reason: `${target}: use the item's lab id (@<id>), not a position` };
      } else if (/^(0|[1-9]\d*)$/.test(k)) {
        key = Number(k);
        if (key >= parent.length) return { status: 'waiting', reason: `${target} is not on the creature` };
      } else {
        return { status: 'failed', reason: `${target}: ${k} is not a position` };
      }
    } else if (!isObject(parent)) {
      return { status: 'failed', reason: `${target}: /${real.join('/')} holds no fields` };
    } else if (!Object.hasOwn(parent, k) && !last) {
      const item = keys.slice(i + 1).find((x) => x.startsWith('@'));
      return { status: 'waiting', reason: item ? `${nameOf(item.slice(1))}: no longer on the creature` : `${target} is not on the creature` };
    }
    real.push(String(key).replaceAll('~', '~0').replaceAll('/', '~1'));
    if (last) return { parent, key, pointer: `/${real.join('/')}`, holder: holderOf(doc, real) };
    parent = parent[key];
  }
  return { status: 'failed', reason: 'target must name a value inside the creature' };
}

// The nearest object holding the target, for a roll note.
function holderOf(doc, real) {
  let holder = doc;
  let v = doc;
  for (const k of real.slice(0, -1)) {
    v = v[k.replaceAll('~1', '/').replaceAll('~0', '~')];
    if (isObject(v)) holder = v;
  }
  return holder;
}

// A number the engine models moves what is built on it; any other number is written as is.
function addToNumber(doc, pointer, value, source) {
  const obj = convertCreature(doc);
  const node = Object.entries(obj.nodes).find(([, n]) => n.pointer === pointer)?.[0];
  if (node === undefined) return undefined;
  // An edit sets the printed number itself, so a floor for penalties (a Speed's 5 feet) doesn't hold it up.
  delete obj.nodes[node].data?.min;
  const registry = new Registry();
  for (const [id, fn] of Object.entries(MODULES)) registry.addModule(id, fn);
  const dag = new DAG();
  dag.load(PF2E_STACKING);
  dag.load(obj, registry);
  dag.addModifier({ source, target: node, value });
  return dag.applyTo(doc);
}

const lower = (s) => String(s ?? '').toLowerCase();
const DICE = /^(\d+)d(\d+)([+-]\d+)?$/;
const RARITIES = ['uncommon', 'rare', 'unique'];
const hasTrait = (traits, word) => (traits ?? []).some((t) => lower(t?.name).startsWith(word));
const strDamage = (kind, traits, str) => {
  if (kind === 'melee' || hasTrait(traits, 'thrown')) return str;
  if (hasTrait(traits, 'propulsive')) return str > 0 ? Math.floor(str / 2) : str;
  return 0;
};
// What armor adds to AC: its item bonus, less any Dex over its cap.
const armorAc = (item, dex) => {
  const { ac_bonus: bonus, dex_cap: cap } = item.stat_block.defense;
  return (bonus.bonus_value ?? 0) + (Number.isInteger(cap?.bonus_cap) && dex > cap.bonus_cap ? cap.bonus_cap - dex : 0);
};

function changeAc(out, delta, source) {
  const ac = out.stat_block?.defense?.ac;
  if (!Number.isFinite(ac?.value)) return { status: 'failed', reason: 'the creature has no AC to change' };
  const doc = addToNumber(out, '/stat_block/defense/ac/value', delta, source);
  follow(doc, '/stat_block/defense/ac/value', ac.value);
  return { doc, status: 'applied' };
}

// A shield adds AC only while raised, which a stat block prints as an AC note ('21 with shield raised'), and its
// Hardness, HP and BT go on its gear entry. A creature with a shield has Shield Block (Devon, 2026-12-23), as printed in
// pfsrd2-data (Bestiary pg. 344).
const REACTION = { name: 'Reaction', subtype: 'action_type', type: 'stat_block_section' };
const SHIELD_BLOCK = {
  ability_type: 'reactive', action_type: REACTION,
  links: [{ alt: 'Shield Block', aonid: 32, 'game-obj': 'MonsterAbilities', name: 'Shield Block', type: 'link' }],
  name: 'Shield Block', subtype: 'ability', type: 'stat_block_section',
  universal_monster_ability: {
    ability_type: 'universal_monster_ability', action_type: REACTION, aonid: 32, 'game-id': '853806d8ad49666fabbc332466cd96a2',
    'game-obj': 'MonsterAbilities', name: 'Shield Block', type: 'ability',
    trigger: 'The monster has its shield raised and takes damage from a physical attack.',
    effect: 'The monster snaps its shield into place to deflect a blow. The shield prevents the monster from taking an amount of damage up to the shield\u2019s Hardness. The monster and the shield each take any remaining damage, possibly breaking or destroying the shield.',
  },
};
const isShieldBlock = (a) => lower(a?.name) === 'shield block';
const RAISED = /^(-?\d+) with shield raised$/;
const raisedNote = (n) => ({ name: `${n} with shield raised`, subtype: 'modifier', type: 'stat_block_section' });
function equipShield(out, item) {
  const ac = out.stat_block.defense?.ac;
  if (!Number.isFinite(ac?.value)) return { status: 'failed', reason: 'the creature has no AC to change' };
  const bonus = item.stat_block.defense.ac_bonus.bonus_value;
  if (!Number.isFinite(bonus)) return { status: 'failed', reason: `${item.name} has no shield bonus` };
  ac.modifiers = [...(ac.modifiers ?? []).filter((m) => !RAISED.test(m?.name)), raisedNote(ac.value + bonus)];
  const reactions = (out.stat_block.defense.reactive_abilities ??= []);
  if (!reactions.some(isShieldBlock)) reactions.push(copy(SHIELD_BLOCK));
  return { doc: out, status: 'applied' };
}
const shieldStats = (item) => {
  const hp = item.stat_block.defense.hitpoints ?? {};
  return [['Hardness', hp.hardness], ['HP', hp.hp], ['BT', hp.break_threshold]].filter(([, v]) => Number.isFinite(v))
    .map(([k, v]) => ({ name: `${k} ${v}`, subtype: 'modifier', type: 'stat_block_section' }));
};
const isShieldGear = (g) => (g.links ?? []).some((l) => l?.['game-obj'] === 'Shields');
// ponytail: data bug 2cez links religious symbols and some poisons to Armor 22 (Gi); skip that link unless the
// entry is a gi. Remove once 2cez is fixed in pfsrd2-data.
const isArmorGear = (g) => (g.links ?? []).some((l) => l?.['game-obj'] === 'Armor'
  && !(String(l.aonid) === '22' && !/\bgi\b/i.test(g.name ?? '')));

// Runes. A printed gear entry names them ('+2 greater striking warhammer'); its Strike names only the base
// weapon, maybe after a property rune's word ('holy warhammer'). A composed item (data API /items/apply) carries
// potency and resilient as item bonuses, striking as dice_count, and property runes in stat_block.runes.
const TIER = { '': 1, greater: 2, major: 3 };
function gearRunes(name) {
  let rest = lower(name).trim();
  const take = (re) => { const m = rest.match(re); if (m) rest = rest.slice(m[0].length); return m; };
  const potency = take(/^\+(\d+)\s+/);
  const striking = take(/^(?:(greater|major)\s+)?striking\s+/);
  const resilient = take(/^(?:(greater|major)\s+)?resilient\s+/);
  return { base: rest.replace(/\s+with\s+\d+\s+\S+$/, ''), potency: potency ? Number(potency[1]) : 0, dice: striking ? 1 + TIER[striking[1] ?? ''] : 1, resilient: resilient ? TIER[resilient[1] ?? ''] : 0 };
}
// A Strike wields a gear weapon when one name ends with the other ('holy warhammer', 'composite shortbow'),
// ignoring a plural ('+1 daggers').
const wields = (weapon, base) => {
  const [w, b] = [lower(weapon), base].map((n) => n.trim().replace(/s$/, ''));
  return w !== '' && b !== '' && (w === b || w.endsWith(` ${b}`) || b.endsWith(` ${w}`));
};
const itemBonus = (mods, subtype) =>
  Math.max(0, ...(Array.isArray(mods) ? mods : []).filter((m) => m?.bonus_type === 'item' && m.subtype === subtype && Number.isFinite(m.bonus_value)).map((m) => m.bonus_value));
function itemRunes(item) {
  const sb = item.stat_block;
  if (sb.offense?.weapon_modes?.length) {
    const mode = sb.offense.weapon_modes.find(isObject) ?? {};
    const dice = mode.damage?.[0]?.dice_count;
    return { potency: itemBonus(mode.modifiers, 'attack'), dice: Number.isInteger(dice) && dice > 0 ? dice : 1, resilient: 0 };
  }
  // Not a weapon: armor or a shield, or a character's plain gear (a backpack), which has no defense.
  return { potency: itemBonus(sb.defense?.modifiers, 'ac'), dice: 1, resilient: itemBonus(sb.defense?.modifiers, 'save') };
}
const GRADES = 'lesser|moderate|greater|major|true';
// A composed item's property runes (data API /items/apply records them in stat_block.runes), lowercased.
const propertyRunes = (item) => (Array.isArray(item.stat_block.runes) ? item.stat_block.runes : [])
  .filter((r) => r?.form === 'property' && typeof r.name === 'string')
  // The catalog names a grade after the rune ('Flaming (Greater)'); printed gear puts it first ('greater flaming').
  .map((r) => lower(r.name).trim().replace(new RegExp(`^(.+) \\((${GRADES})\\)$`), '$2 $1'));
const baseRune = (name) => name.replace(new RegExp(`^(?:${GRADES}) `), '');
// Own keys only, so a rune named 'constructor' adds nothing. A rune and its greater form count once.
const runeDamage = (runes, edition) => {
  const table = edition === 'legacy' ? LEGACY_PROPERTY_RUNE_DAMAGE : PROPERTY_RUNE_DAMAGE;
  return [...new Set(runes.map(baseRune))].filter((r) => Object.prototype.hasOwnProperty.call(table, r)).map((r) => table[r]);
};
const tier = (n, word) => (n > 0 ? `${['', '', 'greater ', 'major '][n] ?? ''}${word} ` : '');

// Armor's check penalty (on Str and Dex skills) and Speed penalty. Meeting its Strength value drops the check penalty
// and takes 5 feet off the Speed penalty.
function armorPenalties(item, str) {
  const d = item.stat_block.defense;
  const need = item.stat_block.statistics?.strength_requirement?.remastered_value;
  const strong = Number.isInteger(need) && str >= need;
  const check = Number.isFinite(d.check_penalty?.bonus_value) && !strong ? d.check_penalty.bonus_value : 0;
  const speed = Number.isFinite(d.speed_penalty?.bonus_value) ? Math.min(0, d.speed_penalty.bonus_value + (strong ? 5 : 0)) : 0;
  return { check, speed };
}

// A creature printed with two suits (Commander Arsiella Dei: +1 leather armor and a breastplate) has an AC that counts
// one. The counted suit is the one adding the most AC (its bonus and potency, less Dex over its cap), the first on a
// tie; clothing (category Unarmored) only when no armor is worn (Devon, 19rs). suits: [{ item, runes, at }], at its
// place in the gear before the step.
const isClothing = (item) => lower(item.stat_block.statistics?.category) === 'unarmored';
function countedSuit(suits, dex) {
  const armored = suits.filter((s) => !isClothing(s.item));
  const pool = armored.length ? armored : suits;
  const adds = (s) => armorAc(s.item, dex) + s.runes.potency;
  return pool.reduce((best, s) => (!best || adds(s) > adds(best) || (adds(s) === adds(best) && s.at < best.at) ? s : best), undefined);
}
// The armor still in the gear, each with its catalog entry from worn (by lab id), which the caller resolves. The step
// took the entry at slot out of the gear.
function otherSuits(out, worn, kind, slot) {
  const suits = [];
  for (const [i, entry] of (out.stat_block.gear ?? []).entries()) {
    if (!isObject(entry) || !isArmorGear(entry)) continue;
    const item = isObject(worn) ? worn[entry.lab_id] : undefined;
    if (!isObject(item) || !isObject(item.stat_block?.defense?.ac_bonus)) {
      return { status: 'failed', reason: `the creature also wears ${entry.name}, and its AC counts one suit: ${kind} needs its catalog entry, in worn under ${entry.lab_id}` };
    }
    suits.push({ item, runes: gearRunes(entry.name), at: i >= slot ? i + 1 : i });
  }
  return suits;
}
// Takes the counted suit's numbers off and the new one's on, when they differ.
function changeSuit(out, was, now, source) {
  if (was === now) return { doc: out, status: 'applied' };
  const off = was ? wear(out, was.item, was.runes, -1, source) : { doc: out, status: 'applied' };
  return off.status === 'applied' && now ? wear(off.doc, now.item, now.runes, 1, source) : off;
}

// sign 1 puts armor on, -1 takes it off.
function wear(out, item, runes, sign, source) {
  const sb = out.stat_block;
  const dex = Number.isInteger(sb.statistics?.dex) ? sb.statistics.dex : 0;
  const str = Number.isInteger(sb.statistics?.str) ? sb.statistics.str : 0;
  const done = changeAc(out, sign * (armorAc(item, dex) + runes.potency), source);
  if (done.status !== 'applied') return done;
  let doc = done.doc;
  const move = (pointer, by) => {
    const was = pointer.split('/').slice(1).reduce((v, k) => v?.[k], doc);
    if (!Number.isFinite(was) || !by) return;
    doc = addToNumber(doc, pointer, by, source) ?? doc;
    follow(doc, pointer, was);
  };
  for (const k of ['fort', 'ref', 'will']) move(`/stat_block/defense/saves/${k}/value`, sign * runes.resilient);
  const { check, speed } = armorPenalties(item, str);
  (doc.stat_block.statistics?.skills ?? []).forEach((skill, i) => {
    if (['str', 'dex'].includes(SKILL_ATTRIBUTES[lower(skill?.name)])) move(`/stat_block/statistics/skills/${i}/value`, sign * check);
  });
  // A penalty can't take a Speed below 5 feet. Unequip gives the whole penalty back: printed Speeds already have the floor.
  (doc.stat_block.offense?.speed?.movement ?? []).forEach((m, i) =>
    move(`/stat_block/offense/speed/movement/${i}/value`, sign > 0 ? Math.max(speed, Math.min(0, 5 - m?.value)) : -speed));
  return { doc, status: 'applied' };
}

// A template's damage on a Strike: a bare signed number with no damage type ('+2' notes 'Elite'). No printed Strike
// has one (pfsrd2-data, 13,778 damage entries), so the shape alone marks it.
const templateDamage = (d) => isObject(d) && !d.damage_type && /^[+\-−–]\d+$/.test(d.formula ?? '');

// A runed weapon's gear entry links its runes too ('striking', then 'warhammer'), so any Weapons link counts.
const weaponGear = (g) => !g.links?.length || g.links.some((l) => l?.['game-obj'] === 'Weapons');

// A Strike's traits, for one of a catalog weapon's modes, and its label. Shared with the character document
// (pf2e/character.js), so a character's Strike and a Monster Lab creature's read the same.
function strikeTraits(item, mode, kind) {
  // A printed Strike never lists its weapon's rarity (none of the 9,140 in pfsrd2-data does).
  const traits = copy(item.stat_block.traits ?? []).filter((t) => !RARITIES.includes(lower(t?.name)));
  for (const t of Array.isArray(mode.traits) ? mode.traits : []) if (!traits.some((x) => lower(x?.name) === lower(t?.name))) traits.push(copy(t));
  // A weapon entry writes a distance '20 ft.'; a printed Strike writes '20 feet' (760 of the 773 thrown, volley
  // and scatter values in pfsrd2-data).
  for (const t of traits) if (typeof t?.value === 'string') t.value = t.value.replace(/\b(\d+) ft\./g, '$1 feet');
  if (kind === 'ranged' && Number.isFinite(mode.range?.range)) traits.push({ name: 'Range', value: `increment ${mode.range.range} feet` });
  return traits;
}
const strikeLabel = (kind) => (kind === 'melee' ? 'Melee' : 'Ranged');
const modeKind = (mode) => (mode?.subtype === 'ranged' ? 'ranged' : 'melee');

// A new Strike, based on the Strike it replaces, else the creature's best printed Strike of the same kind (a weapon's if it has one):
// the die, damage type and traits are the item's (less its rarity), and its attack attribute, Strength damage and runes are re-based.
function equipWeapon(out, item, replaces) {
  const sb = out.stat_block;
  const actions = ((sb.offense ??= {}).offensive_actions ??= []);
  const gear = (sb.gear ?? []).filter(weaponGear).map((g) => gearRunes(g.name));
  // Of two gear weapons a Strike could be ('+1 dagger', 'dagger'), the printed bonus is the better one's.
  const gearOf = (a) => gear.filter((g) => wields(a.weapon, g.base))
    .reduce((x, g) => (!x || g.potency > x.potency || (g.potency === x.potency && g.dice > x.dice) ? g : x), undefined);
  const usableOf = (kind) => actions.filter(({ attack: a }) => a?.attack_type === kind && Number.isInteger(a.bonus?.bonuses?.[0]) && DICE.test(a.damage?.[0]?.formula ?? ''));
  // A combination weapon has a mode per kind (melee and ranged), each with its own damage, traits and range; each
  // becomes its own Strike, as printed creatures carry them (Ambrost Mugland's cane pistol).
  const modes = item.stat_block.offense.weapon_modes.filter(isObject).map((mode) => ({ mode, kind: modeKind(mode) }));
  if (modes.length === 0) return { status: 'failed', reason: `${item.name} has no weapon modes` };
  const swap = replaces === undefined ? -1 : actions.findIndex((x) => x.lab_id === replaces);
  if (replaces !== undefined && swap < 0) return { status: 'waiting', reason: `${nameOf(replaces)}: no longer on the creature` };
  const swapped = swap >= 0 ? modes.find(({ kind }) => usableOf(kind).includes(actions[swap])) : undefined;
  if (swap >= 0 && !swapped) {
    const kinds = [...new Set(modes.map((m) => m.kind))].join(' or ');
    return { status: 'failed', reason: `${actions[swap].attack?.weapon ?? nameOf(replaces)} is not a ${kinds} Strike with a bonus and damage dice to base ${item.name} on` };
  }
  const runes = itemRunes(item);
  const strikeFor = ({ mode, kind }) => {
    const usable = usableOf(kind);
    const weapons = usable.filter(({ attack: a }) => gearOf(a));
    const pool = mode === swapped?.mode ? [actions[swap]] : weapons.length ? weapons : usable;
    if (pool.length === 0) return { reason: `no printed ${kind} Strike to base ${item.name} on` };
    // Highest bonus, then most dice, then highest flat, then the Strike itself, so the stat block's order never decides.
    const rank = ({ attack: a }) => {
      const [, count, , flat = 0] = a.damage[0].formula.match(DICE);
      return [a.bonus.bonuses[0], Number(count), Number(flat)];
    };
    const better = (x, y) => { const [a, b] = [rank(x), rank(y)]; const i = a.findIndex((v, k) => v !== b[k]); return i >= 0 ? a[i] > b[i] : JSON.stringify(x.attack) < JSON.stringify(y.attack); };
    const ref = pool.reduce((a, b) => (better(b, a) ? b : a)).attack;
    const [, count, , refFlat = 0] = ref.damage[0].formula.match(DICE);
    const die = Number.isInteger(mode.damage?.[0]?.die_size) ? mode.damage[0].die_size : (mode.damage?.[0]?.formula ?? '').match(DICE)?.[2];
    if (!die) return { reason: `${item.name} has no damage dice`, broken: true };
    const traits = strikeTraits(item, mode, kind);
    const str = Number.isInteger(sb.statistics?.str) ? sb.statistics.str : 0;
    const flat = Number(refFlat) - strDamage(kind, ref.traits, str) + strDamage(kind, traits, str);
    const was = gearOf(ref) ?? { potency: 0, dice: 1 };
    const attackAttr = (t) => {
      const dex = Number.isInteger(sb.statistics?.dex) ? sb.statistics.dex : 0;
      return kind === 'ranged' || (hasTrait(t, 'finesse') && dex > str) ? dex : str;
    };
    const first = ref.bonus.bonuses[0] - attackAttr(ref.traits) + attackAttr(traits) - was.potency + runes.potency;
    const dice = Math.max(1, Number(count) - was.dice + runes.dice);
    const step = hasTrait(traits, 'agile') ? 4 : 5;
    const label = strikeLabel(kind);
    return {
      ref,
      strike: {
        attack: {
          ...(ref.action_type ? { action_type: copy(ref.action_type) } : {}),
          attack_type: kind,
          bonus: { bonuses: [first, first - step, first - 2 * step], subtype: 'attack_bonus', type: 'stat_block_section' },
          damage: [
            { damage_type: mode.damage[0].damage_type, formula: `${dice}d${die}${flat ? (flat > 0 ? '+' : '') + flat : ''}`, subtype: 'attack_damage', type: 'stat_block_section' },
            ...runeDamage(propertyRunes(item), out.edition).map((d) => ({ ...d, subtype: 'attack_damage', type: 'stat_block_section' })),
            // Templates applied before the equip (Elite's +2): the new Strike inherits them from its base, as it does the attack bonus.
            ...ref.damage.slice(1).filter(templateDamage).map(copy),
          ],
          name: label, subtype: 'attack', traits, type: 'stat_block_section', weapon: lower(item.name),
        },
        name: label, offensive_action_type: 'attack', subtype: 'offensive_action', type: 'stat_block_section',
      },
    };
  };
  const built = modes.map((m) => ({ ...m, ...strikeFor(m) }));
  // Only a mode with no printed Strike of its kind is left out; a mode the catalog gives no dice fails the weapon.
  const fault = built.find((b) => b.broken) ?? (built.some((b) => b.strike) ? undefined : built[0]);
  if (fault) return { status: 'failed', reason: fault.reason };
  const swapping = built.find((b) => b.mode === swapped?.mode);
  if (swapping) {
    actions.splice(swap, 1, swapping.strike);
    // The old weapon's gear entry goes, the exact name first ('longsword' before 'silver longsword'), unless another
    // Strike has the same weapon (a dagger's thrown Strike).
    const ref = swapping.ref;
    const norm = (n) => lower(n).trim().replace(/s$/, '');
    if (!actions.some((x, i) => i !== swap && norm(x?.attack?.weapon) === norm(ref.weapon))) {
      const held = (sb.gear ?? []).map((g, i) => [g, i]).filter(([g]) => weaponGear(g) && wields(ref.weapon, gearRunes(g.name).base));
      const [, drop] = held.find(([g]) => norm(gearRunes(g.name).base) === norm(ref.weapon)) ?? held[0] ?? [];
      if (drop !== undefined) sb.gear.splice(drop, 1);
    }
  }
  for (const b of built) {
    if (b.strike && b !== swapping) actions.splice(strikeSlot(actions, b.kind), 0, b.strike);
  }
  return { doc: out, status: 'applied' };
}

// A gear entry taken out of out, by unequip (xymg) or a swap (k4c8), takes the Strikes of each weapon it links to (a
// musket with a bayonet, a shield with a shield boss, a staff with a talisman affixed). A link names only the base weapon
// ('dagger'), so a Strike another gear entry still holds by name ('+1 disrupting cold iron dagger') stays.
function dropLinkedStrikes(out, entry) {
  const linked = (entry.links ?? []).filter((l) => l?.['game-obj'] === 'Weapons' && typeof l.name === 'string').map((l) => lower(l.name));
  const offense = out.stat_block.offense;
  if (!linked.length || !Array.isArray(offense?.offensive_actions)) return;
  const held = (w) => (out.stat_block.gear ?? []).some((g) => isObject(g) && typeof g.name === 'string' && weaponGear(g) && wields(w, gearRunes(g.name).base));
  offense.offensive_actions = offense.offensive_actions.filter(({ attack: a }) => !a || !linked.some((w) => wields(a.weapon, w)) || held(a.weapon));
}

const gearEntry = (item) => {
  const { potency, dice, resilient } = itemRunes(item);
  const name = [potency ? `+${potency}` : '', tier(dice - 1, 'striking').trim(), tier(resilient, 'resilient').trim(), ...propertyRunes(item), lower(item.name)]
    .filter(Boolean).join(' ');
  return { links: [{ alt: name, aonid: item.aonid, 'game-obj': item['game-obj'], name, type: 'link' }], name, subtype: 'item', type: 'stat_block_section' };
};

const gearKind = (item) => {
  const { offense, defense, subtype } = item.stat_block;
  if (Array.isArray(offense?.weapon_modes) && offense.weapon_modes.length) return 'weapon';
  const bonus = defense?.ac_bonus;
  if (!isObject(bonus)) return undefined;
  return bonus.bonus_type === 'shield' || subtype === 'shield' ? 'shield' : 'armor';
};

// equip adds a catalog weapon, armor or shield; unequip takes a gear entry off. Both work as changes to the printed block,
// which can't be split into armor, proficiency and Dex (docs/design/08-creature-schema-migration.md).
function gearStep(doc, step, source) {
  const fail = (reason) => ({ status: 'failed', reason });
  const { item, target, replaces, replaced, worn: wornItems } = step.params ?? {};
  if (!isObject(item) || !isObject(item.stat_block)) return fail(`${step.kind} needs the item's catalog entry`);
  const kind = gearKind(item);
  if (!kind) return fail(`${item.name} is not a weapon, armor or a shield`);
  if (replaces !== undefined) {
    if (step.kind !== 'equip' || typeof replaces !== 'string' || replaces === '') return fail('replaces names the lab id of what an equip takes the place of');
    if (kind !== 'weapon') {
      if (!isObject(replaced) || !isObject(replaced.stat_block)) return fail(`replacing ${kind} needs its catalog entry, in replaced`);
      if (gearKind(replaced) !== kind) return fail(`${item.name} can't take the place of ${replaced.name}: one is ${kind === 'armor' ? 'armor' : 'a shield'} and the other isn't`);
    }
  }
  const out = copy(doc);
  if (!isObject(out.stat_block)) return fail('the creature has no stat block');

  if (step.kind === 'equip') {
    // Armor and shields are swapped in one step. The old armor's numbers come off first. An old shield leaves nothing to
    // take off: equipShield writes the new one's AC note over its own, and Shield Block stays as it was.
    // A creature wears one armor and holds one shield: a second waits until the first is gone, or swaps it in with
    // replaces. Explorer's clothing is armor too. (Otherwise an undone removal would put the old suit back on top.)
    // Armor is known by its gear entry's link to Armor (or Shields), so an entry with no link doesn't count. A swap
    // takes the suit it replaces as the worn one.
    const worn = kind === 'armor' ? isArmorGear : kind === 'shield' ? isShieldGear : undefined;
    const already = worn && replaces === undefined && (out.stat_block.gear ?? []).find((g) => isObject(g) && worn(g));
    if (already) return { status: 'waiting', reason: `the creature already has ${already.name}; take it off first, or swap it with replaces` };
    let start = out;
    let slot;
    if (replaces !== undefined && kind !== 'weapon') {
      const at = locate(out, `/stat_block/gear/@${replaces}`);
      if (at.status) return at;
      const [old] = at.parent.splice(at.key, 1);
      slot = at.key;
      dropLinkedStrikes(out, old);
      if (kind === 'armor') {
        const others = otherSuits(out, wornItems, 'equip', slot);
        if (!Array.isArray(others)) return others;
        const dex = Number.isInteger(out.stat_block.statistics?.dex) ? out.stat_block.statistics.dex : 0;
        const was = countedSuit([{ item: replaced, runes: gearRunes(old.name), at: slot }, ...others], dex);
        const now = countedSuit([{ item, runes: itemRunes(item), at: slot }, ...others], dex);
        const swapped = changeSuit(out, was, now, source);
        if (swapped.status !== 'applied') return swapped;
        start = swapped.doc;
      }
    }
    const done = kind === 'weapon' ? equipWeapon(start, item, replaces) : kind === 'shield' ? equipShield(start, item)
      : slot !== undefined ? { doc: start, status: 'applied' } : wear(start, item, itemRunes(item), 1, source);
    if (done.status !== 'applied') return done;
    const entry = gearEntry(item);
    if (kind === 'shield' && shieldStats(item).length) entry.modifiers = shieldStats(item);
    const gear = (done.doc.stat_block.gear ??= []);
    gear.splice(slot ?? gear.length, 0, entry);
    return done;
  }

  if (typeof target !== 'string' || !/^\/stat_block\/gear\/@[^/]+$/.test(target)) return fail('unequip targets a gear entry (/stat_block/gear/@<lab id>)');
  const at = locate(out, target);
  if (at.status) return at;
  const [entry] = at.parent.splice(at.key, 1);
  dropLinkedStrikes(out, entry);
  const runes = gearRunes(entry.name);
  if (kind === 'armor') {
    const others = otherSuits(out, wornItems, 'unequip', at.key);
    if (!Array.isArray(others)) return others;
    const dex = Number.isInteger(out.stat_block.statistics?.dex) ? out.stat_block.statistics.dex : 0;
    const off = { item, runes, at: at.key };
    const was = countedSuit([off, ...others], dex);
    return changeSuit(out, was, was === off ? countedSuit(others, dex) : was, source);
  }
  if (kind === 'shield') {
    if (out.stat_block.gear.some(isShieldGear)) return { doc: out, status: 'applied' };
    const defense = out.stat_block.defense ?? {};
    if (Array.isArray(defense.ac?.modifiers)) {
      defense.ac.modifiers = defense.ac.modifiers.filter((m) => !RAISED.test(m?.name));
      if (defense.ac.modifiers.length === 0) delete defense.ac.modifiers;
    }
    // No shield left, so no Shield Block.
    if (Array.isArray(defense.reactive_abilities)) {
      defense.reactive_abilities = defense.reactive_abilities.filter((a) => !isShieldBlock(a));
      if (defense.reactive_abilities.length === 0) delete defense.reactive_abilities;
    }
    return { doc: out, status: 'applied' };
  }
  const actions = out.stat_block.offense?.offensive_actions;
  if (actions) out.stat_block.offense.offensive_actions = actions.filter(({ attack: a }) => !a || !wields(a.weapon, runes.base));
  return { doc: out, status: 'applied' };
}

// Where needle stands as a whole in s: '2d6' is not in '12d6', '2d6+1' or '2d6-1', nor 'DC 41' in 'DC 410'.
function wholeAt(s, needle) {
  const at = [];
  if (typeof s !== 'string' || needle === '') return at;
  for (let i = s.indexOf(needle); i >= 0; i = s.indexOf(needle, i + 1)) {
    if (!/[A-Za-z0-9]/.test(s[i - 1] ?? '') && !/[A-Za-z0-9+-]/.test(s[i + needle.length] ?? '')) at.push(i);
  }
  return at;
}
const needleOf = (entry) => (Number.isFinite(entry?.dc) ? `DC ${entry.dc}` : typeof entry?.formula === 'string' ? entry.formula : undefined);
// An ability's prose: its sentence, its degrees of success and its affliction stages. proseSpan reads only the sentence.
const SENTENCE = ['text', 'effect'];
const prose = (ability) => [
  ...[...SENTENCE, 'critical_success', 'success', 'failure', 'critical_failure'],
  ...(Array.isArray(ability.stages) ? ability.stages.map((_, i) => `stages/${i}/text`) : []),
];
const valueAt = (obj, field) => field.split('/').reduce((v, k) => v?.[k], obj);
const hitsIn = (ability, needle, fields = prose(ability)) =>
  fields.flatMap((field) => wholeAt(valueAt(ability, field), needle).map((start) => ({ field, start, end: start + needle.length })));
const swapAt = (s, hits, to) => hits.reduceRight((acc, h) => acc.slice(0, h.start) + to + acc.slice(h.end), s);

// Where an ability's sentence states one of its saves' DC ('DC 41') or damage entries' formula ('13d10'), for the Lab
// to make clickable. null unless that is said exactly once in text and effect together, and no other entry of the
// same list shares it. A save's DC skips an 'Escape DC n' (Engulf: 'DC 33, … Escape DC 33').
function proseSpan(ability, entry) {
  const needle = needleOf(entry);
  const list = Number.isFinite(entry?.dc) ? ability?.saving_throw : ability?.damage;
  if (!isObject(ability) || needle === undefined || !Array.isArray(list)) return null;
  if (list.filter((e) => needleOf(e) === needle).length > 1) return null;
  const hits = hitsIn(ability, needle, SENTENCE)
    .filter((h) => !/Escape $/i.test(valueAt(ability, h.field).slice(0, h.start)));
  return hits.length === 1 ? hits[0] : null;
}

// h1hn.65: the words a damage entry is printed as, '2d6+2 force' or '1d6 persistent fire', as 3,389 of 3,621 plain
// entries and 391 of 401 persistent ones in pfsrd2-data say them exactly once. The span where its ability's prose
// says them (any degree or stage), or null if not exactly once, or another entry of the ability shares them: then a
// change to its type or persistence leaves the text alone, which the Lab shows.
const damageWords = (e) => (isObject(e) && typeof e.formula === 'string' && typeof e.damage_type === 'string' && e.formula !== '' && e.damage_type !== ''
  ? `${e.formula} ${e.persistent ? 'persistent ' : ''}${e.damage_type}` : undefined);
function damageWordsSpan(ability, entry, list = ability?.damage) {
  const words = damageWords(entry);
  if (!isObject(ability) || words === undefined || !Array.isArray(list)) return null;
  if (list.filter((e) => damageWords(e) === words).length > 1) return null;
  // Not the tail of a longer formula: '4 fire' is not in '1d6+4 fire', nor '2d6 fire' in '1d6+2d6 fire'.
  const hits = hitsIn(ability, words).filter((h) => !/[+-]/.test(valueAt(ability, h.field)[h.start - 1] ?? ''));
  return hits.length === 1 ? hits[0] : null;
}

// Printed text that repeats a changed number follows it: a speed's name, a save's text, and its ability's prose
// unless another entry has the old or the new number, or the prose no longer states another entry's (it is stale,
// and whose number a match is can't be told). A DC said twice changes both; damage only where it is said once, since a
// second '1d4' is often something else ('for 1d4 rounds').
function follow(doc, pointer, was) {
  const keys = pointer.split('/').slice(1).map((k) => k.replaceAll('~1', '/').replaceAll('~0', '~'));
  const up = (n) => keys.slice(0, -n).reduce((v, k) => v?.[k], doc);
  const [entry, field, list, ability] = [up(1), keys.at(-1), keys.at(-3), up(3)];
  const now = entry?.[field];
  const reword = (obj, hits, to) => {
    for (const f of new Set(hits.map((h) => h.field))) {
      const path = f.split('/');
      const holder = path.length > 1 ? valueAt(obj, path.slice(0, -1).join('/')) : obj;
      holder[path.at(-1)] = swapAt(holder[path.at(-1)], hits.filter((h) => h.field === f), to);
    }
  };
  // A damage type or persistence: the words that say the entry before the change become the words after (h1hn.65).
  if (list === 'damage' && (field === 'damage_type' || field === 'persistent') && isObject(ability) && ability.subtype === 'ability' && Array.isArray(ability.damage)) {
    const old = { ...entry, [field]: was };
    const [from, to] = [damageWords(old), damageWords(entry)];
    // Not onto another entry's words either: the text would then say them twice, and neither could follow again.
    const hit = from !== to && to !== undefined && !ability.damage.some((e) => e !== entry && damageWords(e) === to)
      && damageWordsSpan(ability, old, ability.damage.map((e) => (e === entry ? old : e)));
    if (hit) reword(ability, [hit], to);
    return;
  }
  if (!isObject(entry) || now === was || typeof now !== typeof was) return;
  const own = (f, from) => wholeAt(entry[f], from).map((start) => ({ field: f, start, end: start + from.length }));
  if (field === 'value' && entry.subtype === 'speed') reword(entry, own('name', `${was} feet`), `${now} feet`);
  if (pointer === '/stat_block/defense/ac/value' && Array.isArray(entry.modifiers)) {
    entry.modifiers = entry.modifiers.map((m) => { const r = typeof m?.name === 'string' && m.name.match(RAISED); return r ? { ...m, name: `${Number(r[1]) + now - was} with shield raised` } : m; });
  }
  if (field === 'dc' && (list === 'saving_throw' || keys.at(-2) === 'saving_throw')) reword(entry, own('text', `DC ${was}`), `DC ${now}`);
  if (!isObject(ability) || ability.subtype !== 'ability' || !Array.isArray(ability[list])) return;
  const [from, to] = [needleOf({ [field]: was }), needleOf({ [field]: now })];
  if (from === undefined || to === undefined) return;
  const others = ability[list].filter((e) => e !== entry && needleOf(e) !== undefined);
  if (others.some((e) => needleOf(e) === from || needleOf(e) === to || hitsIn(ability, needleOf(e)).length === 0)) return;
  const hits = hitsIn(ability, from);
  if (field === 'dc' && list === 'saving_throw') reword(ability, hits, `DC ${now}`);
  if (field === 'formula' && list === 'damage' && hits.length === 1) reword(ability, hits, now);
}

// A formula's flat part: '1d6+2' and 2 give '1d6+4', '1d4' and 1 give '1d4+1', '3' and 1 give '4'.
function addFlat(formula, amount) {
  const m = formula.match(/^(?:(\d+d\d+)([+-]\d+)?|(-?\d+))$/);
  if (!m) return undefined;
  const flat = Number(m[2] ?? m[3] ?? 0) + amount;
  return m[1] ? `${m[1]}${flat ? (flat > 0 ? '+' : '') + flat : ''}` : String(flat);
}

const objectOr = (v) => (isObject(v) ? v : {});
const listOr = (v) => (Array.isArray(v) ? v : []);

// The numbers a level step moves, each as [pointer, table, value the column is read from].
function levelNumbers(sb) {
  const out = [];
  const add = (pointer, table, value, by = value) => { if (Number.isFinite(value) && Number.isFinite(by)) out.push([pointer, table, by]); };
  const d = sb.defense ?? {};
  add('/stat_block/defense/ac/value', 'ac', d.ac?.value);
  for (const k of ['fort', 'ref', 'will']) add(`/stat_block/defense/saves/${k}/value`, 'save', d.saves?.[k]?.value);
  add('/stat_block/defense/hitpoints/0/hp', 'hp', d.hitpoints?.[0]?.hp);
  listOr(d.hitpoints).forEach((h, i) => {
    for (const k of ['resistances', 'weaknesses']) listOr(h?.[k]).forEach((r, j) => add(`/stat_block/defense/hitpoints/${i}/${k}/${j}/value`, 'resistance', r?.value));
  });
  add('/stat_block/senses/perception/value', 'perception', sb.senses?.perception?.value);
  listOr(sb.statistics?.skills).forEach((s, i) => add(`/stat_block/statistics/skills/${i}/value`, 'skill', s?.value));
  const abilityDcs = (ability, at) => (Array.isArray(ability?.saving_throw) ? ability.saving_throw : [])
    // A flat check's DC doesn't scale with level (h1hn.27); a GM can still change it by hand.
    .forEach((st, j) => st?.save_type !== 'Flat Check' && add(`${at}/saving_throw/${j}/dc`, 'spell_dc', st?.dc));
  for (const k of ['automatic_abilities', 'reactive_abilities']) listOr(d[k]).forEach((a, i) => abilityDcs(a, `/stat_block/defense/${k}/${i}`));
  listOr(sb.interaction_abilities).forEach((a, i) => abilityDcs(a, `/stat_block/interaction_abilities/${i}`));
  listOr(sb.offense?.offensive_actions).forEach((action, i) => {
    const at = `/stat_block/offense/offensive_actions/${i}`;
    abilityDcs(action?.ability, `${at}/ability`);
    add(`${at}/spells/saving_throw/dc`, 'spell_dc', action?.spells?.saving_throw?.dc);
    add(`${at}/spells/spell_attack`, 'spell_attack', action?.spells?.spell_attack);
    const strike = action?.attack;
    const bonuses = listOr(strike?.bonus?.bonuses);
    // Later attacks move with the first, so the multiple attack penalty stays as printed.
    bonuses.forEach((b, j) => add(`${at}/attack/bonus/bonuses/${j}`, 'strike_attack', b, bonuses[0]));
    const damage = Array.isArray(strike?.damage) ? strike.damage : [];
    const main = damage.findIndex((c) => typeof c?.formula === 'string');
    const average = damage.filter((c) => typeof c?.formula === 'string' && !c.persistent).reduce((t, c) => t + averageDamage(c.formula), 0);
    if (main >= 0) add(`${at}/attack/damage/${main}/formula`, 'strike_damage', average);
  });
  return out;
}

function levelStep(doc, { by, mode }) {
  const fail = (reason) => ({ status: 'failed', reason });
  if (!Number.isSafeInteger(by) || by === 0) return fail(`level by must be a whole number other than 0, got ${by}`);
  if (mode !== 'keep' && mode !== 'move') return fail(`level mode must be keep or move, got ${mode}`);
  const out = copy(doc);
  const type = out.stat_block?.creature_type;
  if (!Number.isSafeInteger(type?.level)) return fail('the creature has no level to change');
  const [from, to] = [type.level, type.level + by];
  type.level = to;
  if (mode === 'keep') return { doc: out, status: 'applied' };
  for (const l of [from, to]) if (l < -1 || l > 24) return fail(`the GM Core tables run from level -1 to 24, so level ${l} can't move its numbers; keep them instead`);
  moveNumbers(out, from, to);
  moveKnowledgeDcs(out.stat_block, from, to);
  return { doc: out, status: 'applied' };
}

// A Strike's damage moved between levels where the Strike damage table prints different dice counts (or where
// moveNumbers finds only adding would print a flat part out of the table's range), as a book would print it (bd rkdr): the table's dice count at the new level and the flat part that keeps the average. A natural
// attack's die then steps up while the flat part is over the table's, so Xulgath Warrior's claw (1d4+4) moved from level 1 to 10
// reads 2d12+14, not 1d4+24; a manufactured weapon keeps its die, as striking runes add dice but never change them.
// A flat part below 0 takes a smaller die (natural attacks), then fewer dice, then is 0. Half a point left over rounds the way
// the move went. Undefined for a formula it can't read, which then just adds the flat part.
const DIE_SIZES = [4, 6, 8, 10, 12];
function reshapeDamage(formula, delta, entry, weapon) {
  const m = formula.match(/^(\d+)d(\d+)([+-]\d+)?$/);
  const t = entry.match(/^(\d+)d\d+(?:\+(\d+))?$/);
  if (!m || !t) return undefined;
  const [tableFlat, average] = [Number(t[2] ?? 0), averageDamage(formula) + delta];
  let [n, s] = [Number(t[1]), Number(m[2])];
  const flat = () => { const f = average - (n * (s + 1)) / 2; return Number.isInteger(f) ? f : f + Math.sign(delta) / 2; };
  if (!weapon && DIE_SIZES.includes(s)) {
    while (s < 12 && flat() > tableFlat) s += 2;
    while (s > 4 && flat() < 0) s -= 2;
  }
  while (n > 1 && flat() < 0) n -= 1;
  // ponytail: a Strike too weak for even one die at +0 prints that, a little over the average; no book prints 1d4-6.
  const f = Math.max(flat(), 0);
  return `${n}d${s}${f ? (f > 0 ? '+' : '') + f : ''}`;
}

// A Strike names a manufactured weapon, runes and all ('+1 striking longsword', 'keen scythe'), or a natural attack.
const isWeapon = (name) => {
  const words = typeof name === 'string' ? name.toLowerCase().split(' ') : [];
  return words.some((_, i) => WEAPONS.has(words.slice(i).join(' ')));
};

// Moves each number levelNumbers finds in doc from one level to another by the GM Core table difference, its
// column read at from, and returns each one it handled as { pointer, from, to }, from equal to to where the rule gave
// the same number. A Strike's damage also takes the dice
// the table prints at the new level (reshapeDamage).
function moveNumbers(doc, from, to) {
  const moved = [];
  for (const [pointer, table, value] of levelNumbers(doc.stat_block)) {
    const t = TABLES[table];
    const col = t.columns.indexOf(rate(table, from, value));
    const diff = t.rows[to + 1][col] - t.rows[from + 1][col];
    // Half away from zero (tables hold .5 midpoints), so a move up then back down returns the number.
    const delta = Math.sign(diff) * Math.round(Math.abs(diff));
    const keys = pointer.split('/').slice(1);
    const parent = keys.slice(0, -1).reduce((v, k) => v[k], doc);
    const key = keys.at(-1);
    const was = parent[key];
    // ponytail: a formula addFlat can't read ('2d6 plus 1d4') keeps its number; moveItem lists it as left.
    const [a, b] = [from, to].map((l) => TABLES[table].formulas?.[l + 1][col]);
    const count = (f) => f?.split('d')[0];
    // Reshaped where the table's dice count changes, where only adding would print a flat part below 0, or where a
    // Strike with fewer dice than the table would print a flat part over the table's (v7f8: Storm Hag's claw 1d6+7 moved 5 to 10 reads 2d6+10, not 1d6+13).
    const added = typeof was === 'string' ? addFlat(was, delta) ?? '' : '';
    const flatOf = (f) => Number(/d\d+([+-]\d+)$/.exec(f ?? '')?.[1] ?? 0);
    const reshape = typeof was === 'string' && (count(a) !== count(b) || flatOf(added) < 0 || (Number(count(was)) < Number(count(b)) && flatOf(added) > flatOf(b)));
    const weapon = isWeapon(keys.slice(0, -3).reduce((v, k) => v?.[k], doc)?.weapon);
    const reshaped = reshape ? reshapeDamage(was, delta, b, weapon) : undefined;
    let now = typeof was === 'string' ? reshaped ?? addFlat(was, delta) : was + delta;
    if (table === 'resistance') now = moveResistance(was, from, to);
    if (now === undefined) continue;
    if (delta === 0 && table !== 'resistance') now = was;
    // A number the rule moved to the same value is still handled: moveItem doesn't list it as left (monster-lab).
    if (now !== was) {
      parent[key] = now;
      follow(doc, pointer, was);
    }
    moved.push({ pointer, from: was, to: now });
  }
  return moved;
}

// A resistance or weakness keeps its place between the level's minimum and maximum (GM Core p. 119), so a smaller
// value never overtakes a larger one. One printed above the maximum stays as printed going up, or rises to the new
// maximum, and shrinks in proportion going down; one under the minimum moves in proportion to it, never below 1
// (monster-lab and 521-Design, a9t6). Where the old level's minimum and maximum are the same (level -1), a value counts
// as the maximum. Halves round up, so a move up and back needn't return the printed value. Under 1 stays as it is.
function moveResistance(v, from, to) {
  if (!(v >= 1)) return v;
  const [[max, min], [max2, min2]] = [from, to].map((l) => TABLES.resistance.rows[l + 1]);
  if (v > max) return to > from ? Math.max(v, max2) : Math.round((v * max2) / max);
  if (v < min) return Math.max(1, Math.round((v * min2) / min));
  return Math.round(min2 + (max > min ? (v - min) / (max - min) : 1) * (max2 - min2));
}

// One item taken from a creature of one level to one of another (Monster Lab's borrowed item, h1hn.11): its
// numbers move as a level step moves them, the item alone in a stat block at section. Returns a new item; moved
// lists each changed number ({ path in the item, from, to }) and left each number that stays as printed, with its
// words ({ path, text }): a DC or dice in prose that didn't follow, a Strike's other damage, a number the tables
// don't cover. Out of -1..24, nothing moves and every number is left; at the same level, nothing is either.
const PROSE_NUMBERS = /\bDC \d+\b|\b\d+d\d+(?:\s*[+-]\s*\d+)?\b(?: [a-z]+)?/g;
// Fields that hold ids or another entry, not words the stat block prints: an md5 game-id reads as dice ('41d69'), and so
// can a UUID entry-id ('-41d6-'). Gear entries spell theirs game_id and entry_id.
const NOT_WORDS = new Set(['game-id', 'entry-id', 'game_id', 'entry_id', 'aonid', 'links', 'universal_monster_ability', 'lab_id', 'sources', 'image']);
function moveItem(section, item, fromLevel, toLevel) {
  if (!isObject(item)) return { item, moved: [], left: [] };
  const out = { item: untagItems(item), moved: [], left: [] };
  if (fromLevel === toLevel) return out;
  const keys = String(section).split('/').slice(1);
  if (keys[0] !== 'stat_block' || keys.some((k) => k.startsWith('@'))) return out;
  const doc = {};
  let v = doc;
  // A numeric key is a list's place, as in /stat_block/defense/hitpoints/0/resistances.
  keys.slice(0, -1).forEach((k, i) => { v = (v[k] = /^\d+$/.test(keys[i + 1]) ? [] : {}); });
  v[keys.at(-1)] = [out.item];
  const at = `${section}/0`;
  const inRange = [fromLevel, toLevel].every((l) => Number.isSafeInteger(l) && l >= -1 && l <= 24);
  const moved = inRange ? moveNumbers(doc, fromLevel, toLevel).filter((m) => m.pointer.startsWith(`${at}/`)) : [];
  const movedAt = new Set(moved.map((m) => m.pointer.slice(at.length)));
  out.moved = moved.filter((m) => m.from !== m.to).map(({ pointer, from, to }) => ({ path: pointer.slice(at.length), from, to }));
  if (!inRange) {
    for (const [pointer, , value] of levelNumbers(doc.stat_block)) {
      if (pointer.startsWith(`${at}/`)) out.left.push({ path: pointer.slice(at.length), text: String(valueAt(doc, pointer.slice(1))) });
    }
  }
  // Every other number the item states, other damage formulas and DCs and dice in its words: a span that reads the
  // same after the move as before it stayed as printed.
  const before = untagItems(item);
  const walk = (node, was, path) => {
    if (Array.isArray(node)) node.forEach((x, i) => walk(x, was?.[i], `${path}/${i}`));
    else if (isObject(node)) for (const [k, x] of Object.entries(node)) { if (!NOT_WORDS.has(k)) walk(x, was?.[k], `${path}/${k}`); }
    else if (typeof node === 'string' && !movedAt.has(path) && !out.left.some((l) => l.path === path)) {
      const [now, then] = [node, typeof was === 'string' ? was : ''].map((t) => [...t.matchAll(PROSE_NUMBERS)].map((m) => m[0]));
      const kept = now.filter((t, i) => t === then[i]);
      if (path.endsWith('/formula') && kept.length) out.left.push({ path, text: node });
      else for (const text of kept) out.left.push({ path, text });
    }
  };
  walk(out.item, before, '');
  return out;
}

const ATTRIBUTES = ['str', 'dex', 'con', 'int', 'wis', 'cha'];
const section = (subtype, rest) => ({ ...rest, subtype, type: 'stat_block_section' });

// A creature from scratch: the road map's columns read at the level (GM Core pp. 112-116).
function roadmapStep(doc, { road_map, toughness, level }) {
  const fail = (reason) => ({ status: 'failed', reason });
  if (!Object.prototype.hasOwnProperty.call(ROAD_MAPS, road_map)) return fail(`unknown road map ${road_map}; one of ${Object.keys(ROAD_MAPS).join(', ')}`);
  if (!Number.isSafeInteger(level) || level < -1 || level > 24) return fail(`roadmap level must be a whole number from -1 to 24, got ${level}`);
  if (toughness !== undefined && !TABLES.hp.columns.includes(toughness)) return fail(`toughness must be one of ${TABLES.hp.columns.join(', ')}, got ${toughness}`);
  const sb = objectOr(doc?.stat_block);
  // A resistance or weakness is the GM's own pick; a road map writes neither.
  if (levelNumbers(sb).some(([, table]) => table !== 'resistance') || ATTRIBUTES.some((a) => sb.statistics?.[a] !== undefined)) return fail('the creature already has numbers; a road map starts one from scratch');
  const map = { ...ROAD_MAPS[road_map], ...(toughness && { hp: toughness }) };
  // A book range ("20-17" HP) is stored as its midpoint; round it half away from zero, as the level move does.
  const read = (table, stat) => {
    const v = TABLES[table].rows[level + 1][TABLES[table].columns.indexOf(map[stat] ?? 'moderate')];
    return Math.sign(v) * Math.round(Math.abs(v));
  };
  const out = copy(objectOr(doc));
  const s = (out.stat_block = objectOr(out.stat_block));
  s.creature_type = { ...objectOr(s.creature_type), level: level + 0 }; // -0 is a whole number too
  s.statistics = { ...objectOr(s.statistics) };
  for (const a of ATTRIBUTES) s.statistics[a] = read('attribute', a);
  s.senses = { ...objectOr(s.senses), perception: section('perception', { value: read('perception', 'perception') }) };
  const save = (k, name) => section('save', { name, value: read('save', k) });
  // Anything already there (an ability, an immunity on the pool) stays; the numbers go in beside it.
  const pools = listOr(s.defense?.hitpoints);
  s.defense = {
    ...objectOr(s.defense),
    ac: section('armor_class', { value: read('ac', 'ac') }),
    saves: section('saves', { fort: save('fort', 'Fort'), ref: save('ref', 'Ref'), will: save('will', 'Will') }),
    hitpoints: [section('hitpoints', { ...objectOr(pools[0]), hp: read('hp', 'hp') }), ...pools.slice(1)],
  };
  const hit = read('strike_attack', 'strike_attack');
  const kind = map.ranged ? 'ranged' : 'melee';
  const name = map.ranged ? 'Ranged' : 'Melee';
  const dice = TABLES.strike_damage.formulas[level + 1][TABLES.strike_damage.columns.indexOf(map.strike_damage ?? 'moderate')];
  const actions = [section('offensive_action', {
    name, offensive_action_type: 'attack',
    attack: section('attack', {
      name, weapon: 'strike', attack_type: kind,
      action_type: section('action_type', { name: 'One Action' }),
      bonus: section('attack_bonus', { bonuses: [hit, hit - 5, hit - 10] }),
      // ponytail: bludgeoning until the GM names the weapon; the road maps don't say.
      damage: [section('attack_damage', { formula: dice, damage_type: 'bludgeoning' })],
    }),
  })];
  if (map.spell_dc) {
    const dc = read('spell_dc', 'spell_dc');
    actions.push(section('offensive_action', {
      name: 'Spells', offensive_action_type: 'spells',
      spells: section('spells', { name: 'Spells', saving_throw: section('save_dc', { dc, text: `DC ${dc}` }), spell_attack: read('spell_attack', 'spell_attack'), spell_list: [] }),
    }));
  }
  s.offense = { ...objectOr(s.offense), offensive_actions: [...actions, ...listOr(s.offense?.offensive_actions)] };
  return { doc: out, status: 'applied' };
}

function trainingStep(doc, { skill, rank }) {
  const fail = (reason) => ({ status: 'failed', reason });
  if (typeof skill !== 'string' || skill.trim() === '') return fail('training needs a skill (or perception)');
  if (!RANKS.includes(rank)) return fail(`training rank must be one of ${RANKS.join(', ')}, got ${rank}`);
  const level = doc?.stat_block?.creature_type?.level;
  if (!Number.isSafeInteger(level)) return { status: 'waiting', reason: 'the creature has no level yet' };
  const name = skill.trim();
  const out = copy(doc);
  const sb = out.stat_block;
  let pointer, kind;
  if (lower(name) === 'perception') {
    if (!Number.isFinite(sb.senses?.perception?.value)) return { status: 'waiting', reason: 'the creature has no Perception yet' };
    [pointer, kind] = ['/stat_block/senses/perception', 'perception'];
  } else {
    const i = listOr(sb.statistics?.skills).findIndex((s) => lower(s?.name) === lower(name));
    if (i < 0) {
      const attribute = Object.prototype.hasOwnProperty.call(SKILL_ATTRIBUTES, lower(name)) ? SKILL_ATTRIBUTES[lower(name)] : / lore$/i.test(name) ? 'int' : undefined;
      if (!attribute) return fail(`${name} is not a skill; a Lore is named like Sailing Lore`);
      const mod = sb.statistics?.[attribute];
      if (!Number.isFinite(mod)) return { status: 'waiting', reason: `${name} needs the creature's ${attribute[0].toUpperCase()}${attribute.slice(1)} modifier` };
      // As the books list them: before the first skill that sorts after it, leaving the others where they are.
      const added = section('skill', { name: name.replace(/(^|[\s-])\w/g, (c) => c.toUpperCase()), value: mod + proficiency(rank, level), rank });
      const skills = [...listOr(sb.statistics?.skills)];
      const at = skills.findIndex((s) => lower(s?.name) > lower(added.name));
      skills.splice(at < 0 ? skills.length : at, 0, added);
      sb.statistics = { ...objectOr(sb.statistics), skills };
      return { doc: out, status: 'applied' };
    }
    if (!Number.isFinite(sb.statistics.skills[i]?.value)) return fail(`${name} has no number to train`);
    [pointer, kind] = [`/stat_block/statistics/skills/${i}`, 'skill'];
  }
  // Written in place: nothing is built on a skill or Perception, and no prose follows them.
  const entry = pointer.split('/').slice(1).reduce((v, k) => v[k], out);
  entry.value += proficiency(rank, level) - proficiency(RANKS.includes(entry.rank) ? entry.rank : defaultRank(kind, level), level);
  entry.rank = rank;
  return { doc: out, status: 'applied' };
}

// creature_type repeats its traits as fields; in all 4,563 published creatures (pfsrd2-data) size is the size trait,
// rarity the uncommon, rare or unique trait (else Common) and alignment the alignment traits joined by spaces.
// After a step changes the traits, the fields follow. With no size trait left, size stays as it was.
const TRAITS = /^\/stat_block\/creature_type\/traits(\/|$)/;
function syncCreatureType(doc) {
  const ct = doc.stat_block.creature_type;
  const named = (...classes) => listOr(ct.traits).filter((t) => isObject(t) && typeof t.name === 'string' && (t.classes ?? []).some((c) => classes.includes(c))).map((t) => t.name);
  const [size] = named('size');
  if (size !== undefined) ct.size = size;
  ct.rarity = named('uncommon', 'rare', 'unique')[0] ?? 'Common';
  const alignment = named('alignment').join(' ');
  if (alignment) ct.alignment = alignment;
  else delete ct.alignment;
}

// set on creature_type's alignment drives its traits, the reverse of syncCreatureType: the alignment traits go and one
// per word comes in where they were (at the front if there were none), tagged with the step's id. '' is no alignment.
const ALIGNMENTS = ['Lawful', 'Neutral', 'Chaotic'].flatMap((a) => ['Good', 'Neutral', 'Evil'].map((b) => (a === b ? a : `${a} ${b}`)));
function alignmentStep(doc, { value }, id) {
  if (value !== '' && !ALIGNMENTS.includes(value)) return { status: 'failed', reason: `alignment must be one of ${ALIGNMENTS.join(', ')}, or '' for none; got ${value}` };
  if (!isObject(doc?.stat_block?.creature_type)) return { status: 'waiting', reason: 'the creature has no creature_type yet' };
  const out = copy(doc);
  const ct = out.stat_block.creature_type;
  const isAlignment = (t) => isObject(t) && (t.classes ?? []).includes('alignment');
  const traits = listOr(ct.traits);
  const first = traits.findIndex(isAlignment);
  const kept = traits.filter((t) => !isAlignment(t));
  const added = tagItems(value.split(' ').filter(Boolean).map((name) => ({ name, type: 'trait', 'game-obj': 'Traits', classes: ['alignment'] })), id);
  kept.splice(Math.max(first, 0), 0, ...added); // nothing before `first` is an alignment trait, so it's the same index in kept
  ct.traits = kept;
  syncCreatureType(out);
  return { doc: out, status: 'applied' };
}

// A trait taken off creature_type also leaves creature_types, the plain list of names pfsrd2-display draws badges from.
function dropCreatureType(doc, pointer, gone) {
  const ct = doc.stat_block?.creature_type;
  if (/^\/stat_block\/creature_type\/traits\/\d+$/.test(pointer) && Array.isArray(ct?.creature_types)) {
    ct.creature_types = ct.creature_types.filter((n) => lower(n) !== lower(gone?.name));
  }
}

// Where a new trait goes, as the books print them (4,784 of 4,789 published creatures and NPCs): rarity, alignment
// and size in front, in that order, then the rest by name. The printed ones stay where they are.
const TRAIT_LIST = '/stat_block/creature_type/traits';
const FRONT = [['uncommon', 'rare', 'unique'], ['alignment'], ['size']];
const traitRank = (t) => {
  const r = FRONT.findIndex((cs) => (t?.classes ?? []).some((c) => cs.includes(c)));
  return r < 0 ? FRONT.length : r;
};
function traitSlot(traits, item) {
  const r = traitRank(item);
  if (r < FRONT.length) return traits.findLastIndex((t) => traitRank(t) <= r) + 1;
  const at = traits.findIndex((t) => traitRank(t) === FRONT.length && lower(t?.name ?? '') > lower(item.name ?? ''));
  return at < 0 ? traits.length : at;
}

// Languages in book order, alphabetical: 2,489 of the 2,490 published creatures and NPCs with two or more print them
// so, Common in its place ('Aklo, Common') (ly7c). A new one goes before the first that sorts after it.
const LANGUAGE_LIST = '/stat_block/statistics/languages/languages';
function languageSlot(languages, item) {
  const at = languages.findIndex((x) => lower(x?.name ?? '') > lower(item.name ?? ''));
  return at < 0 ? languages.length : at;
}

// A Strike's traits and damage (tvdz, for Monster Lab's Strike editing).
const STRIKE_LIST = /^(\/stat_block\/offense\/offensive_actions\/\d+\/attack)\/(traits|damage)$/;
const signed = (n) => (n >= 0 ? `+${n}` : String(n));
// A trait added to a Strike goes in name order, as 4,568 of 4,693 published Strikes with two or more print them.
const strikeTraitSlot = (traits, item) => {
  const i = traits.findIndex((t) => lower(t?.name) > lower(item.name));
  return i < 0 ? traits.length : i;
};
// Damage with a formula goes before the first entry that is only an effect ('plus 1d6 bleed plus Grab'), as 2,591 of
// 2,598 published Strikes with an effect print it.
const strikeDamageSlot = (damage, item) => {
  const i = item.formula === undefined ? -1 : damage.findIndex((d) => d?.formula === undefined && d?.effect !== undefined);
  return i < 0 ? damage.length : i;
};
// Agile added or taken away: the second and third attacks follow the first at the new penalty (4 apart with agile,
// 5 without), but only if they were printed at the standard spacing for the old state; 7 of 7,526 published Strikes
// aren't, and those are left as printed. The bonus link's printed text ('+22/+17') follows when it matched.
function reworkAgile(attack, had) {
  const now = hasTrait(attack?.traits, 'agile');
  const b = attack?.bonus?.bonuses;
  if (now === had || !Array.isArray(b) || !b.every(Number.isInteger) || b.length < 2) return;
  const [was, step] = had ? [4, 5] : [5, 4];
  if (b.some((x, i) => x !== b[0] - i * was)) return;
  const text = b.slice(1).map(signed).join('/');
  attack.bonus.bonuses = b.map((x, i) => b[0] - i * step);
  const link = attack.bonus.link;
  const next = attack.bonus.bonuses.slice(1).map(signed).join('/');
  if (link?.alt === text) link.alt = next;
  if (link?.name === text) link.name = next;
}

// remove: takes out the list item at target (@<lab_id>), and a trait's name from creature_types.
function removeStep(doc, { target }) {
  const out = copy(doc);
  const at = locate(out, target);
  if (at.status) return at;
  const { parent, key, pointer } = at;
  if (!Array.isArray(parent) || !String(target).split('/').at(-1).startsWith('@')) {
    return { status: 'failed', reason: `${target}: remove takes a list item, written @<lab_id>` };
  }
  const rank = SPELL.exec(pointer);
  if (rank) {
    removeSpell(rank[1].split('/').slice(1).reduce((v, k) => v[k], out), Number(rank[2]), key);
    return { doc: out, status: 'applied' };
  }
  const strike = STRIKE_LIST.exec(pointer.slice(0, pointer.lastIndexOf('/')));
  const had = strike && hasTrait(parent, 'agile');
  const [gone] = parent.splice(key, 1);
  if (strike?.[2] === 'traits') reworkAgile(valueAt(out, strike[1].slice(1)), had);
  dropCreatureType(out, pointer, gone);
  if (TRAITS.test(pointer)) syncCreatureType(out);
  return { doc: out, status: 'applied' };
}

// Where a new Strike goes, in book order (melee Strikes, then ranged): after the last Strike of its kind; a ranged
// Strike with none before it goes after the last melee one; otherwise first.
const STRIKE_ORDER = ['melee', 'ranged'];
function strikeSlot(actions, kind) {
  const upTo = STRIKE_ORDER.slice(0, STRIKE_ORDER.indexOf(kind) + 1);
  for (const k of upTo.reverse()) {
    const last = actions.findLastIndex((x) => x?.attack?.attack_type === k);
    if (last >= 0) return last + 1;
  }
  return 0;
}

// Spells. A spell entry's spell_list holds ranks in book order: ranks high to low, then cantrips, then constant
// lists high to low. 'N slots' belongs to the rank and is printed on its last spell (758 of 790 lists).
const SPELL = /^(\/stat_block\/offense\/offensive_actions\/\d+\/spells\/spell_list)\/(\d+)\/spells\/\d+$/;
const SPELL_LIST = /^\/stat_block\/offense\/offensive_actions\/\d+\/spells\/spell_list$/;
// 'N slots' may share count_text with a note ('self only; 4 slots', '*, 4 slots'): only that part moves.
const SLOTS = /\d+ slots?\b/;
const rankKey = (r) => [r.constant ? 2 : r.cantrips ? 1 : 0, -(r.level ?? 0)];
const sameRank = (a, b) => a.level === b.level && !a.cantrips === !b.cantrips && !a.constant === !b.constant;
// Takes the slots off a spell, leaving any note; a spell left with none is cast once, as printed (count: 1).
function takeSlots(spell) {
  const slots = SLOTS.exec(spell?.count_text ?? '')?.[0];
  if (slots === undefined) return undefined;
  const rest = spell.count_text.replace(slots, '').replace(/^[\s;,]+|[\s;,]+$/g, '');
  if (rest) spell.count_text = rest;
  else {
    delete spell.count_text;
    spell.count = 1;
  }
  return slots;
}
// Puts slots on a spell after its note; a printed slots holder has no count.
function giveSlots(spell, slots) {
  spell.count_text = spell.count_text ? `${spell.count_text}; ${slots}` : slots;
  delete spell.count;
}
// Takes a spell out of its rank, the slots going to the new last spell; an empty rank goes too.
function removeSpell(ranks, ri, si) {
  const spells = ranks[ri].spells;
  const [gone] = spells.splice(si, 1);
  if (spells.length === 0) ranks.splice(ri, 1);
  else {
    const slots = takeSlots({ ...gone });
    if (slots !== undefined) giveSlots(spells.at(-1), slots);
  }
}
// Merges a one-spell rank into its match, alphabetically, a spell added last taking the slots; or inserts the rank
// before the first that sorts after it (58 entries print a second run of ranks; this lands in the first).
function addSpell(ranks, rank, id) {
  if (!Array.isArray(rank.spells) || rank.spells.length !== 1 || !isObject(rank.spells[0])) return 'a spell rank to add holds one spell';
  const into = ranks.find((r) => isObject(r) && sameRank(r, rank));
  if (!into) {
    const k = rankKey(rank);
    const at = ranks.findIndex((r) => { const [g, l] = rankKey(r); return g > k[0] || (g === k[0] && l > k[1]); });
    ranks.splice(at < 0 ? ranks.length : at, 0, tagItems([untagItems(rank)], id)[0]);
    return undefined;
  }
  const spells = (into.spells ??= []);
  const spell = tagItems([untagItems(rank.spells[0])], id)[0];
  const at = spells.findIndex((x) => lower(x?.name ?? '') > lower(spell.name ?? ''));
  if (at < 0 && !SLOTS.test(spell.count_text ?? '')) {
    const holder = spells.find((x) => SLOTS.test(x?.count_text ?? ''));
    if (holder) giveSlots(spell, takeSlots(holder));
  }
  spells.splice(at < 0 ? spells.length : at, 0, spell);
  return undefined;
}
// A new spell entry goes after the last spell entry, or else after the last Strike (1,941 of 1,971 casters), or first.
const spellEntrySlot = (actions) => {
  const last = [actions.findLastIndex((x) => x?.offensive_action_type === 'spells'), actions.findLastIndex((x) => x?.attack)].find((i) => i >= 0);
  return last === undefined ? 0 : last + 1;
};

const ABILITY_LISTS = ['/stat_block/offense/offensive_actions', '/stat_block/defense/automatic_abilities',
  '/stat_block/defense/reactive_abilities', '/stat_block/interaction_abilities'];

// add: appends a hand-written item to the list at section, creating the list on an existing parent. The item and
// anything nested in it get lab_ids with the step's id as origin, so every replay gives the same ids.
function addStep(doc, { section, item, replaces }, id) {
  const fail = (reason) => ({ status: 'failed', reason });
  if (!isObject(item)) return fail('add needs an item, an object');
  const out = copy(doc);
  // Many creatures have no languages at all, not an empty list of them.
  if (/^\/stat_block\/statistics\/languages\//.test(section) && isObject(out.stat_block?.statistics)) out.stat_block.statistics.languages ??= { type: 'stat_block_section', subtype: 'languages' };
  const at = locate(out, section);
  if (at.status) return at;
  const { parent, key } = at;
  if (Array.isArray(parent) || !isObject(parent)) return fail(`${section}: add takes a list, not a list item`);
  parent[key] ??= [];
  const list = parent[key];
  if (!Array.isArray(list)) return fail(`${section} is not a list`);
  if (list.some((x) => !isObject(x))) return fail(`${section} holds plain values, not items`);
  const strike = STRIKE_LIST.exec(at.pointer);
  const had = strike && hasTrait(list, 'agile');
  // replaces, outside a spell_list: the lab id of an item taken out in the same step (a borrowed claw for the
  // creature's own). For offensive_actions and the three ability lists it may be in any of the four, since one
  // creature's automatic ability is another's reactive one; for any other list, in this one. An ability put into
  // the list it came out of takes its place; anything else goes where add puts it.
  let slot;
  if (replaces !== undefined && !SPELL_LIST.test(at.pointer)) {
    if (typeof replaces !== 'string' || replaces === '') return fail('replaces names an item by its lab id');
    const lists = ABILITY_LISTS.includes(at.pointer)
      ? [list, ...ABILITY_LISTS.map((p) => locate(out, p)).filter((l) => !l.status && Array.isArray(l.parent[l.key])).map((l) => l.parent[l.key])]
      : [list];
    const from = lists.find((l) => l.some((x) => x?.lab_id === replaces));
    if (!from) return { status: 'waiting', reason: `${nameOf(replaces)}: no longer on the creature` };
    const i = from.findIndex((x) => x?.lab_id === replaces);
    const [gone] = from.splice(i, 1);
    dropCreatureType(out, `${at.pointer}/${i}`, gone);
    const placed = (at.pointer === '/stat_block/offense/offensive_actions'
      && (item.offensive_action_type === 'spells' || (item.offensive_action_type === 'attack' && STRIKE_ORDER.includes(item.attack?.attack_type))))
      || at.pointer === TRAIT_LIST || at.pointer === LANGUAGE_LIST || strike?.[2] === 'traits';
    if (from === list && !placed) slot = i;
  }
  if (SPELL_LIST.test(at.pointer)) {
    // replaces: a spell of this entry taken out first, as remove would, so a spell moves rank in one step.
    if (replaces !== undefined) {
      if (typeof replaces !== 'string' || replaces === '') return fail('replaces names a spell by its lab id');
      const ri = list.findIndex((r) => (r.spells ?? []).some((x) => x?.lab_id === replaces));
      if (ri < 0) return { status: 'waiting', reason: `${nameOf(replaces)}: no longer on the creature` };
      removeSpell(list, ri, list[ri].spells.findIndex((x) => x?.lab_id === replaces));
    }
    const reason = addSpell(list, item, id);
    return reason ? fail(reason) : { doc: out, status: 'applied' };
  }
  const added = tagItems([untagItems(item)], id)[0];
  // A Strike or spell entry added to offensive_actions goes where the book puts it, as equip's do; anything else
  // goes at the end.
  const kind = item.offensive_action_type === 'attack' ? item.attack?.attack_type : undefined;
  const actions = at.pointer === '/stat_block/offense/offensive_actions';
  if (slot !== undefined) list.splice(slot, 0, added);
  else if (actions && STRIKE_ORDER.includes(kind)) list.splice(strikeSlot(list, kind), 0, added);
  else if (actions && item.offensive_action_type === 'spells') list.splice(spellEntrySlot(list), 0, added);
  else if (at.pointer === TRAIT_LIST) list.splice(traitSlot(list, item), 0, added);
  else if (at.pointer === LANGUAGE_LIST) list.splice(languageSlot(list, item), 0, added);
  else if (strike?.[2] === 'traits') list.splice(strikeTraitSlot(list, item), 0, added);
  else if (strike?.[2] === 'damage') list.splice(strikeDamageSlot(list, item), 0, added);
  else list.push(added);
  if (strike?.[2] === 'traits') reworkAgile(valueAt(out, strike[1].slice(1)), had);
  if (TRAITS.test(at.pointer)) syncCreatureType(out);
  return { doc: out, status: 'applied' };
}

function applyStep(doc, step) {
  const fail = (reason) => ({ status: 'failed', reason });
  if (!isObject(step)) return fail('a step must be an object');
  if (step.v !== 1) return fail(`step version ${step.v} is not supported`);
  if (step.kind === 'equip' || step.kind === 'unequip') return gearStep(doc, step, `lab:${step.id}`);
  if (step.kind === 'level') return levelStep(doc, isObject(step.params) ? step.params : {});
  if (step.kind === 'roadmap') return roadmapStep(doc, isObject(step.params) ? step.params : {});
  if (step.kind === 'training') return trainingStep(doc, isObject(step.params) ? step.params : {});
  if (step.kind === 'set' && step.params?.target === '/stat_block/creature_type/alignment') return alignmentStep(doc, step.params, step.id);
  if (step.kind === 'remove') return removeStep(doc, isObject(step.params) ? step.params : {});
  if (step.kind === 'add') return addStep(doc, isObject(step.params) ? step.params : {}, step.id);
  if (step.kind !== 'bonus' && step.kind !== 'set') return fail(`unknown step kind ${step.kind}`);
  const params = step.params ?? {};
  const out = copy(doc);
  const at = locate(out, params.target);
  if (at.status) return at;
  const { parent, key, pointer, holder } = at;
  const current = parent[key];
  const source = `lab:${step.id}`;
  const done = (result) => {
    follow(result, pointer, current);
    if (TRAITS.test(pointer)) syncCreatureType(result);
    return { doc: result, status: 'applied' };
  };

  if (step.kind === 'bonus') {
    const { amount, on, note } = params;
    if (!Number.isFinite(amount)) return fail(`bonus amount must be a number, got ${amount}`);
    if (on !== 'value' && on !== 'roll') return fail(`bonus on must be value or roll, got ${on}`);
    if (current === undefined) return { status: 'waiting', reason: `${params.target} is not on the creature` };
    if (key === 'formula' && typeof current === 'string' && on === 'value') {
      if (!Number.isSafeInteger(amount)) return fail(`a bonus on a formula must be a whole number, got ${amount}`);
      const formula = addFlat(current, amount);
      if (formula === undefined) return fail(`${params.target}: ${current} is not dice and/or a number`);
      parent[key] = formula;
      return done(out);
    }
    if (typeof current !== 'number') return fail(`${params.target} is not a number`);
    if (on === 'roll') {
      const name = typeof note === 'string' && note !== '' ? note : `${amount < 0 ? '' : '+'}${amount}`;
      (holder.modifiers ??= []).push({ name, type: 'stat_block_section', subtype: 'modifier' });
      return { doc: out, status: 'applied' };
    }
    const moved = addToNumber(out, pointer, amount, source);
    if (moved) return done(moved);
    parent[key] = current + amount;
    return done(out);
  }

  const { value } = params;
  if (value === undefined) return fail('set needs a value');
  if (typeof current === 'number') {
    if (!Number.isFinite(value)) return fail(`${params.target} is a number; set it to a number`);
    // As a delta, so the value lands as typed and what it is built on (an attribute) still moves it later.
    const moved = addToNumber(out, pointer, value - current, source);
    if (moved) return done(moved);
  }
  if (isObject(current) && current.lab_id !== undefined) {
    if (!isObject(value)) return fail(`${params.target} is an item; set it to an object`);
    parent[key] = { ...copy(value), lab_id: current.lab_id };
  } else {
    parent[key] = copy(value);
  }
  return done(out);
}

return { tagItems, untagItems, raisedNote, shieldStats, strikeTraits, strikeLabel, modeKind, gearEntry, gearKind, proseSpan, damageWordsSpan, moveItem, applyStep };
})();
const { SIZE_AT, characterDocument } = (() => {
// The character document (format 0.1, labs.md §7 and §13 step 3; doc 14, step 4 PR 4): build()'s result written as
// a pf2e stat block plus the character section. The wrappers are fixed here; the facts (size, traits, languages,
// sources) come from the published records the applications carry (record.json); the numbers come from the graph.
// Every list is in a fixed order, whatever order the steps were stored in.



const ATTRIBUTES = ['str', 'dex', 'con', 'int', 'wis', 'cha'];
const KINDS = ['ancestry', 'class', 'skill', 'general', 'archetype', 'bonus'];
const TOP = ['ancestry', 'heritage', 'background', 'class'];
// Ranks the character section always lists; skills and weapon groups list only trained or better (the schema).
const RANKS = {
  perception: 0, saves: { fortitude: 0, reflex: 0, will: 0 }, class_dc: 0,
  armor: { unarmored: 0, light: 0, medium: 0, heavy: 0 }, weapons: { unarmed: 0, simple: 0, martial: 0, advanced: 0 },
  weapon_groups: {}, skills: {},
};
// An ancestry's or heritage's rarity is about access to it, not a trait of the character (521-architect, PR 4).

const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const section = (subtype, rest = {}) => ({ ...rest, subtype, type: 'stat_block_section' });
const title = (id) => id.split('_').map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
// Names by name, Common first (languages).
const byName = (first) => (a, b) => (b.name === first) - (a.name === first) || cmp(a.name, b.name);

// The ref the character section shows: a published ref as the step had it, or a user-written record's { name, lab }.
const refOf = (a) => (a.ref?.lab ? { name: a.record.name ?? a.ref.json?.name, lab: a.ref.lab } : a.ref);

// Size (Devon, #98): one printed size is the character's. An ancestry that prints several (Automaton, Fleshwarp: Medium
// or Small; Awakened Animal: Tiny to Large) gives no default, so its overlay must offer them as a choice at
// SIZE_AT; until it's answered the block shows them as printed ('Medium or Small'), and build() lists the slot open.
const SIZE_AT = '/stat_block/creature_type/size';
const SIZES = ['tiny', 'small', 'medium', 'large', 'huge', 'gargantuan'];
function sizeOf(app, ancestry, picks) {
  const sizes = Array.isArray(ancestry.sizes) ? ancestry.sizes : [];
  if (sizes.length <= 1) return sizes[0] ?? 'Medium';
  const choice = (app.record.choices ?? []).find((c) => c.at === SIZE_AT);
  if (!choice) throw new Error(`${app.record.id}: ${app.record.json?.name ?? app.record.name ?? 'the ancestry'} prints ${sizes.length} sizes, so its overlay needs a choice at ${SIZE_AT}`);
  const pick = picks.filter((p) => p.slot === `${app.path}/${choice.id}`).sort((a, b) => cmp(a.step, b.step))[0];
  // A pick that no longer fits stays applied (Devon, doc 14 §5): any of the six sizes shows, though build() marks one
  // the ancestry doesn't print off_list; anything else keeps the printed alternatives.
  const picked = pick && (sizes.find((s) => s.toLowerCase() === pick.value) ?? (SIZES.includes(pick.value) ? title(pick.value) : undefined));
  return picked ?? `${sizes.slice(0, -1).join(', ')}${sizes.length > 2 ? ',' : ''} or ${sizes.at(-1)}`;
}

function characterDocument(result, { name, license } = {}) {
  const { graph, applications, picks } = result;
  const has = new Set(graph.names());
  const value = (n) => (has.has(n) ? graph.resolve(n) : 0);
  // The application answering root/<slot>: the smallest step id if a slot was answered twice (marked by build()).
  const top = Object.fromEntries(TOP.map((t) => [t, applications.filter((a) => a.slot === `root/${t}`).sort((a, b) => cmp(a.path, b.path))[0]]));
  const ancestry = top.ancestry?.record.json?.ancestry ?? {};
  const size = sizeOf(top.ancestry, ancestry, picks);

  const sources = [];
  for (const t of TOP) {
    for (const s of top[t]?.record.json?.sources ?? []) if (!sources.some((o) => o.name === s.name && o.page === s.page)) sources.push(s);
  }
  // Traits, languages and senses: the build's lists (fc82.2), each entry by its printed name, else its id in title case.
  const held = (list) => (result.held?.[list] ?? []).map((e) => e.name ?? title(e.id));
  const traits = held('traits').filter((t) => !RARITY.has(t.toLowerCase())).map((t) => ({ name: t, type: 'trait' }));
  const languages = held('languages').map((l) => section('language', { name: l })).sort(byName('Common'));
  // The strongest of a vision family shows; held keeps every entry.
  const ids = new Set((result.held?.senses ?? []).map((e) => e.id));
  const weaker = { low_light_vision: ['darkvision', 'greater_darkvision'], darkvision: ['greater_darkvision'] };
  const senses = (result.held?.senses ?? []).filter((e) => !(weaker[e.id] ?? []).some((w) => ids.has(w)))
    .map((e) => section('ability', {
      name: e.name ?? title(e.id), ability_type: 'special_sense',
      // As monsters in pfsrd2-data write "imprecise scent 30 feet": acuity a modifier, range in feet.
      ...(typeof e.acuity === 'string' ? { modifiers: [section('modifier', { name: e.acuity })] } : {}),
      ...(Number.isFinite(e.range) ? { range: section('range', { range: e.range, text: `${e.range} feet`, unit: 'feet' }) } : {}),
    }));

  const stat_block = {
    name, type: 'stat_block', sources,
    creature_type: section('creature_type', {
      name: 'creature_type', level: 0, size, rarity: 'Common',
      // As on every monster in pfsrd2-data: each trait name but size, rarity and alignment, which a character's traits lack.
      creature_types: traits.map((t) => t.name), traits,
    }),
    senses: section('senses', { perception: section('perception', { value: 0 }), ...(senses.length ? { special_senses: senses } : {}) }),
    statistics: section('statistics', {
      ...Object.fromEntries(ATTRIBUTES.map((a) => [a, 0])), skills: [],
      ...(languages.length ? { languages: section('languages', { languages }) } : {}),
    }),
    defense: section('defense', {
      ac: section('armor_class', { value: 0 }),
      saves: section('saves', Object.fromEntries([['fort', 'Fort'], ['ref', 'Ref'], ['will', 'Will']].map(([k, n]) => [k, section('save', { name: n, value: 0 })]))),
      hitpoints: [section('hitpoints', { hp: 0 })],
    }),
    offense: section('offense', {
      speed: section('speeds', { movement: [section('speed', { movement_type: 'walk', name: '', value: 0 })] }),
      offensive_actions: [],
    }),
    gear: [],
  };

  const proficiencies = JSON.parse(JSON.stringify(RANKS)); // goja has no structuredClone
  for (const n of has) {
    if (!n.startsWith('rank.')) continue;
    // Only the schema's places: a rank RANKS lists, or a trained skill or weapon group. Any other rank node stays out.
    const keys = n.slice(5).split('.');
    const parent = keys.slice(0, -1).reduce((o, k) => o?.[k], proficiencies);
    const k = keys.at(-1);
    const listed = keys.length === 2 && (keys[0] === 'skills' || keys[0] === 'weapon_groups');
    if (!parent || typeof parent !== 'object' || typeof parent[k] === 'object') continue;
    const r = graph.resolve(n);
    if (Object.hasOwn(parent, k) || (listed && r > 0)) parent[k] = r;
  }
  for (const list of ['skills', 'weapon_groups']) proficiencies[list] = Object.fromEntries(Object.entries(proficiencies[list]).sort(([a], [b]) => cmp(a, b)));

  const key = picks.filter((p) => p.slot.endsWith('/key-attribute')).sort((a, b) => cmp(a.step, b.step))[0];
  const character = {
    ...Object.fromEntries(TOP.map((t) => [t, top[t] ? refOf(top[t]) : null])),
    key_attribute: key?.value ?? null,
    class_dc: 0,
    proficiencies,
    attribute_boosts: picks.filter((p) => (p.choice.effects ?? []).some((e) => e.target === 'attributes.{pick}'))
      .map((p) => ({ level: p.level, slot: p.slot, attribute: p.value }))
      .sort((a, b) => a.level - b.level || cmp(a.slot, b.slot) || ATTRIBUTES.indexOf(a.attribute) - ATTRIBUTES.indexOf(b.attribute)),
    feats: applications.filter((a) => a.record.type === 'feat')
      .map((a) => ({ level: a.level, kind: KINDS.includes(a.via?.feat_kind) ? a.via.feat_kind : 'bonus', slot: a.slot, feat: refOf(a), path: a.path }))
      .sort((a, b) => a.level - b.level || KINDS.indexOf(a.kind) - KINDS.indexOf(b.kind) || cmp(a.slot, b.slot) || cmp(a.path, b.path)).map(({ path, ...f }) => f),
    class_features: applications.filter((a) => a.record.type === 'class_feature')
      .map((a) => ({ level: a.level, slot: a.slot, name: a.record.name, path: a.path }))
      .sort((a, b) => a.level - b.level || cmp(a.slot, b.slot) || cmp(a.path, b.path)).map(({ path, ...f }) => f),
  };

  const doc = graph.applyTo({ name, type: 'character', ...(license ? { license } : {}), stat_block, character });
  const sb = doc.stat_block;
  for (const m of sb.offense.speed.movement) m.name = `${m.value} feet`;

  // Gear: everything equipped (an equip step's application) that has a published record, by step id. Strikes: every
  // application whose overlay lists them, equipped or granted (a heritage's claws), by application path (so by the
  // step that brought it, a grant under its record's step), then the overlay's order
  // (strikes: { <id>: { mode, kind } }). The printed parts come from the published record, the numbers from its
  // nodes (doc 14 §1).
  const byPath = (a, b) => cmp(a.path, b.path);
  const equipped = applications.filter((a) => a.slot === undefined && a.path !== 'root' && a.record.json?.stat_block).sort(byPath);
  for (const a of equipped) {
    const entry = gearEntry(a.record.json);
    if (gearKind(a.record.json) === 'shield' && shieldStats(a.record.json).length) entry.modifiers = shieldStats(a.record.json);
    sb.gear.push(entry);
  }
  for (const a of applications.filter((x) => x.record.strikes).sort(byPath)) {
    const item = a.record.json;
    for (const [id, s] of Object.entries(a.record.strikes)) {
      const mode = (item?.stat_block?.offense?.weapon_modes ?? []).find((m) => m?.subtype === s?.mode);
      // A mistake in the overlay, not in the build: say so.
      if (!mode) throw new Error(`${a.record.id}: Strike ${id} uses weapon mode ${JSON.stringify(s?.mode)}, which ${item?.name ?? 'its published record'} lacks`);
      const at = modeKind(mode) === 'ranged' ? 'ranged' : s.kind ?? 'melee';
      const n = `strikes.${a.path}.${id}`;
      const label = strikeLabel(at);
      const damage = has.has(`${n}.damage.0.count`) ? graph.explain(`${n}.damage`).components.filter((c) => !c.passthrough) : [];
      sb.offense.offensive_actions.push(section('offensive_action', {
        name: label, offensive_action_type: 'attack',
        attack: section('attack', {
          name: label, attack_type: at, weapon: String(item.name).toLowerCase(),
          bonus: section('attack_bonus', { bonuses: ['attack', 'map2', 'map3'].map((k) => value(`${n}.${k}`)) }),
          // A component keeps its other fields (persistent, notes), as applyTo keeps an appended one's.
          damage: damage.map(({ formula, type, source, count, die, flat, ...rest }) => section('attack_damage', { ...rest, formula, damage_type: type })),
          traits: strikeTraits(item, mode, at),
        }),
      }));
    }
  }
  // A shield adds AC only while raised: an AC note, as on a creature (the first shield equipped).
  const shield = equipped.find((a) => gearKind(a.record.json) === 'shield');
  const bonus = shield?.record.json.stat_block.defense?.ac_bonus?.bonus_value;
  if (Number.isFinite(bonus)) sb.defense.ac.modifiers = [raisedNote(sb.defense.ac.value + bonus)];
  // Skills: trained or better, by name; a Lore by its label (doc 14 §2), else its id in title case.
  sb.statistics.skills = Object.keys(proficiencies.skills).map((s) => {
    const label = graph.explain(`rank.skills.${s}`).data?.label;
    return section('skill', { name: label && label !== s ? label : title(s), value: value(`skills.${s}`) });
  }).sort((a, b) => cmp(a.name, b.name));
  return doc;
}

return { SIZE_AT, characterDocument };
})();
const { CHECKS_AND_DCS, condition, removeCondition } = (() => {
// Remastered conditions (Player Core) as game objects. Effects name generic nodes, never document paths,
// so a condition works on anything with these nodes: a converted creature or a character.


// Every check and DC: AC, Perception, saves, skills and each Strike's attack bonus. A Strike's 2nd and 3rd
// attacks read its first, so they take the penalty through it.
const CHECKS_AND_DCS = ['ac', 'perception', 'saving_throws.*', 'skills.*', 'attacks.*.bonus'];

// The checks and DCs built on these attributes, read from each node's data.attribute.
const basedOn = (...attributes) => attributes.flatMap((attribute) => CHECKS_AND_DCS.map((target) => ({ target, where: { attribute } })));

// Player Core pp. 442-446: each puts a status penalty equal to its value on these.
const VALUED = {
  frightened: { name: 'Frightened', targets: CHECKS_AND_DCS.map((target) => ({ target })) },
  sickened: { name: 'Sickened', targets: CHECKS_AND_DCS.map((target) => ({ target })) },
  clumsy: { name: 'Clumsy', targets: basedOn('dex') },
  // Strength-based damage too: a Strike's main damage, the component built on Str.
  enfeebled: { name: 'Enfeebled', targets: [...basedOn('str'), { target: 'attacks.*.damage.*.flat', where: { attribute: 'str' } }] },
  stupefied: { name: 'Stupefied', targets: basedOn('int', 'wis', 'cha') },
  drained: { name: 'Drained', targets: basedOn('con') },
  // Dying puts no penalty of its own: it is unconscious. Its value is the node conditions.dying.
  dying: { name: 'Dying', targets: [] },
};

// Player Core pp. 442-445: conditions without a value. Each is the node conditions.<key> (base 1) plus its
// penalties. The node's data.note gives the rules that change no number: explain() reports them, nothing applies them.
const OFF_GUARD_AC = { target: 'ac', value: -2, bonus_type: 'circumstance' };
// Unconscious: -4 status to AC, Perception and Reflex, and it is blinded and off-guard. Blinded's -4 status to
// Perception is the same penalty, so it is already here. Dying carries these too.
const UNCONSCIOUS = [
  { target: 'ac', value: -4, bonus_type: 'status' }, { target: 'perception', value: -4, bonus_type: 'status' },
  { target: 'saving_throws.reflex', value: -4, bonus_type: 'status' }, OFF_GUARD_AC,
];
const UNCONSCIOUS_NOTE = 'Blinded and off-guard. Can\'t act. On gaining it, falls prone and drops what it holds unless the GM rules otherwise. '
  + 'Prone\'s penalties are not applied: its attack penalty is moot and its AC penalty is the same as off-guard\'s.';
const BINARY = {
  'off-guard': {
    name: 'Off-Guard', effects: [OFF_GUARD_AC],
    note: 'Applies against everything, unless given { against } for the creatures or attacks it is off-guard to.',
  },
  prone: {
    name: 'Prone', effects: [OFF_GUARD_AC, { target: 'attacks.*.bonus', value: -2, bonus_type: 'circumstance' }],
    note: 'Off-guard. Can move only by Crawl and Stand. Can Take Cover for greater cover against ranged attacks (+4 circumstance to AC against them; { takingCover: true }).',
  },
  fatigued: {
    name: 'Fatigued', effects: [{ target: 'ac', value: -1, bonus_type: 'status' }, { target: 'saving_throws.*', value: -1, bonus_type: 'status' }],
    note: 'Can\'t use exploration activities performed while traveling.',
  },
  // The -4 assumes vision is the only precise sense. The engine doesn't read a creature's senses: the host (the GM,
  // or a caller that knows them) passes { otherPreciseSense: true } to condition() to drop it.
  blinded: {
    name: 'Blinded', effects: [{ target: 'perception', value: -4, bonus_type: 'status' }],
    note: 'The -4 to Perception applies only if vision is the only precise sense. Critically fails Perception checks that need sight. '
      + 'All normal terrain is difficult terrain. Immune to visual effects. Overrides dazzled.',
  },
  dazzled: {
    name: 'Dazzled', effects: [],
    note: 'If vision is the only precise sense, everything is concealed from it: a DC 5 flat check to target a creature with an attack, spell or other effect (not an area).',
  },
  // Conditions that imply others carry the implied effects under their own source: a shared penalty still counts
  // once (stacking), and taking either one off leaves the other's.
  unconscious: { name: 'Unconscious', effects: UNCONSCIOUS, note: UNCONSCIOUS_NOTE },
  encumbered: {
    name: 'Encumbered', effects: [...basedOn('dex').map((t) => ({ ...t, value: -1, bonus_type: 'status' })), { target: 'speed.*', value: -10 }],
    note: 'Clumsy 1, and a 10-foot penalty to every Speed. The speed nodes\' data.min keeps a Speed from going below 5 feet.',
  },
  fascinated: {
    name: 'Fascinated', effects: ['perception', 'skills.*'].map((target) => ({ target, value: -2, bonus_type: 'status' })),
    note: 'No concentrate actions unless they relate to the subject of the fascination (the GM decides). Ends if a creature uses hostile actions against it or its allies.',
  },
  // Its -2 is only to initiative and sound-based Perception checks, which the engine has no node for.
  deafened: {
    name: 'Deafened', effects: [],
    note: '-2 status to Perception for initiative and to checks that involve sound but also rely on other senses. Critically fails Perception checks that need hearing. '
      + 'An auditory action needs a DC 5 flat check or it is lost. Immune to auditory effects.',
  },
  immobilized: {
    name: 'Immobilized', effects: [],
    note: 'Can\'t use actions with the move trait. A force moving it out of its space must beat the DC of what holds it.',
  },
  grabbed: {
    name: 'Grabbed', effects: [OFF_GUARD_AC],
    note: 'Off-guard and immobilized. A manipulate action needs a DC 5 flat check or it is lost.',
  },
  restrained: {
    name: 'Restrained', effects: [OFF_GUARD_AC],
    note: 'Off-guard and immobilized. No attack or manipulate actions except to Escape or Force Open. Overrides grabbed.',
  },
  paralyzed: {
    name: 'Paralyzed', effects: [OFF_GUARD_AC],
    note: 'Off-guard. Can\'t act except to Recall Knowledge and actions that use only the mind. Can\'t Seek.',
  },
  confused: {
    name: 'Confused', effects: [OFF_GUARD_AC],
    note: 'Off-guard. Treats no one as an ally; can\'t Delay, Ready or use reactions. Strikes or casts offensive cantrips at random targets; '
      + 'with no other target, it hits itself (no critical). Each time an attack or spell damages it, a DC 11 flat check ends the condition.',
  },
};
const ALIASES = { 'flat-footed': 'off-guard' };

const idOf = (key) => `pf2e:condition:${key}`;
const keyOf = (key) => ALIASES[key] ?? key;

// The condition as a game object, for DAG.load() with the pf2e registry. `name` may be an alias (flat-footed).
// Binary: no value. Valued: value 0 is no condition (no effects); to change a value, removeCondition() and load
// the new one. Drained carries its value as the node conditions.drained, for its max HP loss.
// Blinded takes { otherPreciseSense: true } for a creature with a precise sense other than vision: no -4 to Perception.
// Situational (sfc6.3): Off-Guard takes { against: 'the flanker' }, off-guard only to them, so its -2 shows in
// explain()'s situational values, not in AC. It adds no conditions.off-guard node, as it isn't off-guard to all, so
// several load together, and with plain Off-Guard; removeCondition takes off every one. Prone takes { takingCover: true }: +4 circumstance to AC against
// ranged attacks (Take Cover, as Prone's text gives it).
const OPTIONS = { blinded: ['otherPreciseSense'], 'off-guard': ['against'], prone: ['takingCover'] };
function condition(name, value, options = {}) {
  const key = keyOf(name);
  const unknown = Object.keys(options).filter((o) => !(OPTIONS[key] ?? []).includes(o));
  if (unknown.length) throw new Error(`${key} takes no option ${unknown.join(', ')}`);
  if (options.against !== undefined && (typeof options.against !== 'string' || options.against.trim() === '')) {
    throw new Error(`${key}'s against names who or what it applies against, got ${JSON.stringify(options.against)}`);
  }
  if (options.takingCover !== undefined && typeof options.takingCover !== 'boolean') throw new Error(`${key}'s takingCover is true or false, got ${JSON.stringify(options.takingCover)}`);
  if (key === 'blinded' && options.otherPreciseSense) {
    const { name: label, note } = BINARY.blinded;
    if (value !== undefined) throw new Error(`${label} takes no value, got ${value}`);
    return { id: idOf(key), name: label, type: 'condition', effects: [],
      nodes: { 'conditions.blinded': { base: 1, data: { note: `Has another precise sense, so no -4 to Perception. ${note.replace(/^The -4[^.]*\. /, '')}` } } } };
  }
  if (BINARY[key]) {
    const { name: label, effects, note } = BINARY[key];
    if (value !== undefined) throw new Error(`${label} takes no value, got ${value}`);
    const obj = { id: idOf(key), name: label, type: 'condition', nodes: { [`conditions.${key}`]: { base: 1, data: { note } } }, effects: effects.map((e) => ({ ...e })) };
    if (options.against !== undefined) {
      const against = options.against.trim();
      obj.name = `${label} to ${against}`;
      obj.effects = obj.effects.map((e) => ({ ...e, against }));
      delete obj.nodes;
    }
    if (options.takingCover) {
      obj.name = `${label}, taking cover`;
      obj.effects.push({ target: 'ac', value: 4, bonus_type: 'circumstance', against: 'ranged attacks' });
    }
    return obj;
  }
  const def = VALUED[key];
  if (!def) throw new Error(`unknown condition: ${key}`);
  if (!Number.isInteger(value) || value < 0) throw new Error(`${def.name} needs a whole number value of 0 or more, got ${value}`);
  const obj = { id: idOf(key), name: `${def.name} ${value}`, type: 'condition', effects: [] };
  if (value === 0) return obj;
  obj.effects = def.targets.map((t) => ({ ...t, value: -value, bonus_type: 'status' }));
  if (key === 'drained') {
    obj.nodes = { 'conditions.drained': { base: value } };
    obj.effects.push({ target: 'hp_max', compute: DRAINED_HP });
  }
  if (key === 'dying') {
    obj.nodes = { 'conditions.dying': { base: value, data: { note: `Unconscious. Dies at dying 4, less its doomed value. ${UNCONSCIOUS_NOTE}` } } };
    obj.effects = UNCONSCIOUS.map((e) => ({ ...e }));
  }
  return obj;
}

// Takes the condition's effects, and its conditions.<key> node if it has one, out of the DAG. Takes an alias too.
function removeCondition(dag, name) {
  const key = keyOf(name);
  if (!VALUED[key] && !BINARY[key]) throw new Error(`unknown condition: ${key}`);
  dag.removeModifiersBySource(idOf(key));
  if (dag.hasNode(`conditions.${key}`)) dag.removeNode(`conditions.${key}`);
}

return { CHECKS_AND_DCS, condition, removeCondition };
})();
const { convertCreature } = (() => {
// pfsrd2-data creature (schema 1.4) -> engine game object.
// Each stat becomes a node whose base is the stored remainder and whose live attribute modifier
// is an effect that reads attributes.<attr>, so a change to an attribute reaches every stat built on it.
// Loaded into a DAG, applyTo() of the original document gives the document back unchanged.



const ATTRIBUTES = ['str', 'dex', 'con', 'int', 'wis', 'cha'];
const isInt = Number.isInteger;
// A printed situational line relative to the value it follows: '+1 status to all saves vs. magic', '–2 circumstance
// penalty on Will saves against mental effects', '+4 status vs. mental'. Absolute ones ('22 against prey') and lines
// naming more than one defense ('+1 status to AC and all saves vs. ...') stay printed text only (sfc6.3). A signed
// number with no bonus type and no scope is absolute when it is more than the value it follows ('Will +17, +21 vs.
// fear'; 'Survival +40, +44 vs. plants'): every such line printed is, but for Unicorn's 'Will +11, +2 vs. mental'.
const SITUATIONAL = /^([+\-–]\d+) (?:(circumstance|item|status) )?(?:bonus |penalty )?(?:(?:to|on) (all saves|all saving throws|saves|saving throws|fortitude saves|reflex saves|will saves|ac|perception) )?(?:vs\.?|versus|against) (\S.*)$/i;
// What follows the label: a parenthesis ('magic (+2 vs. divine magic)') or, after a comma, another ability or rule
// ('magic, iron mind'), unless the comma joins a list ('Shove, Trip, or being knocked prone'). It stays printed text.
const labelOf = (s) => {
  const [head] = s.split('(');
  const comma = head.indexOf(', ');
  return (comma < 0 || /\b(or|and)\b/.test(head.slice(comma)) ? head : head.slice(0, comma)).trim();
};
const SCOPES = { fortitude: 'saving_throws.fortitude', reflex: 'saving_throws.reflex', will: 'saving_throws.will', ac: 'ac', perception: 'perception' };
const slug = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '') || 'unnamed';

function convertCreature(doc) {
  const sb = doc.stat_block ?? {};
  const nodes = {};
  const damage = {};
  const effects = [];
  const attrs = sb.statistics ?? {};

  const node = (name, base, pointer, data) => { nodes[name] = data ? { base, pointer, data } : { base, pointer }; };
  const unique = (prefix, s) => {
    let name = `${prefix}.${slug(s)}`;
    for (let i = 2; Object.keys(nodes).some((n) => n === name || n.startsWith(`${name}.`)); i++) name = `${prefix}.${slug(s)}_${i}`;
    return name;
  };
  // A published value split into its attribute modifier (live) and a remainder (stored).
  // data.attribute names the attribute even without a score, so a selector such as enfeebled's still finds it.
  const split = (name, value, attr, pointer) => {
    if (!isInt(value)) return;
    const data = attr ? { attribute: attr } : undefined;
    if (!isInt(attrs[attr])) return node(name, value, pointer, data);
    node(name, value - attrs[attr], pointer, data);
    effects.push({ target: name, from: `attributes.${attr}`, bonus_type: 'ability' });
  };

  const level = sb.creature_type?.level;
  if (isInt(level)) node('rules_level', level, '/stat_block/creature_type/level');
  for (const a of ATTRIBUTES) if (isInt(attrs[a])) node(`attributes.${a}`, attrs[a], `/stat_block/statistics/${a}`);

  const d = sb.defense ?? {};
  // Each relative situational line under a printed value becomes an effect with against: it never changes the value,
  // and explain() lists the value in that situation. Only on a node that exists.
  const situational = (target, modifiers, printed) => {
    for (const m of Array.isArray(modifiers) ? modifiers : []) {
      const [, n, type, scope, against] = (typeof m?.name === 'string' && m.name.match(SITUATIONAL)) || [];
      if (!n) continue;
      const value = Number(n.replace('–', '-'));
      if (!type && !scope && isInt(printed) && value > printed) continue;
      const general = !scope || /^(all )?sav/i.test(scope);
      const t = general ? (scope && !target.startsWith('saving_throws') ? 'saving_throws.*' : target) : SCOPES[scope.toLowerCase().split(' ')[0]];
      const names = t.endsWith('.*') ? Object.keys(nodes).filter((k) => k.startsWith(t.slice(0, -1))) : [t].filter((k) => nodes[k]);
      if (!names.length) continue;
      effects.push({ target: t, value, ...(type ? { bonus_type: type.toLowerCase() } : {}), against: labelOf(against) });
    }
  };

  split('ac', d.ac?.value, 'dex', '/stat_block/defense/ac/value');
  for (const [key, [name, attr]] of Object.entries(SAVE_ATTRIBUTES)) {
    split(`saving_throws.${name}`, d.saves?.[key]?.value, attr, `/stat_block/defense/saves/${key}/value`);
  }
  situational('ac', d.ac?.modifiers, d.ac?.value);
  situational('saving_throws.*', d.saves?.modifiers);
  for (const [key, [name]] of Object.entries(SAVE_ATTRIBUTES)) situational(`saving_throws.${name}`, d.saves?.[key]?.modifiers, d.saves?.[key]?.value);
  (d.hitpoints ?? []).forEach((pool, i) => {
    const name = i === 0 ? 'hp_max' : `hp_max.${i}`;
    if (!isInt(pool.hp)) return;
    const pointer = `/stat_block/defense/hitpoints/${i}/hp`;
    // Only the main pool holds Con x level; extra pools (a hydra's heads) are stored whole.
    if (i > 0 || !isInt(level) || !isInt(attrs.con)) return node(name, pool.hp, pointer);
    node(name, pool.hp - attrs.con * level, pointer);
    effects.push({ target: name, compute: HP_CON_SHARE });
  });

  split('perception', sb.senses?.perception?.value, 'wis', '/stat_block/senses/perception/value');
  situational('perception', sb.senses?.perception?.modifiers, sb.senses?.perception?.value);
  (attrs.skills ?? []).forEach((skill, i) => {
    const key = slug(skill.name);
    const name = unique('skills', skill.name);
    split(name, skill.value, SKILL_ATTRIBUTES[key] ?? (key.endsWith('_lore') ? 'int' : undefined), `/stat_block/statistics/skills/${i}/value`);
    situational(name, skill?.modifiers, skill.value);
  });

  // Player Core: no penalty takes a Speed below 5 feet. A character's speed nodes will need the same data.min.
  (sb.offense?.speed?.movement ?? []).forEach((m, i) => {
    if (isInt(m.value)) node(unique('speed', m.movement_type ?? 'other'), m.value, `/stat_block/offense/speed/movement/${i}/value`, { min: 5 });
  });

  (sb.offense?.offensive_actions ?? []).forEach((action, i) => {
    const at = action.attack;
    const [first, ...rest] = at?.bonus?.bonuses ?? [];
    if (!isInt(first)) return;
    const name = unique('attacks', at.weapon ?? at.name ?? 'attack');
    const finesse = (at.traits ?? []).some((t) => slug(t?.name) === 'finesse');
    const attr = at.attack_type === 'ranged' || (finesse && (attrs.dex ?? -Infinity) > (attrs.str ?? -Infinity)) ? 'dex' : 'str';
    const pointer = `/stat_block/offense/offensive_actions/${i}/attack/bonus/bonuses`;
    split(`${name}.bonus`, first, attr, `${pointer}/0`);
    // Later attacks follow the first: base is the printed multiple attack penalty.
    rest.slice(0, 2).forEach((b, j) => {
      if (!isInt(b)) return;
      const n = `${name}.${['bonus_2nd', 'bonus_3rd'][j]}`;
      node(n, b - first, `${pointer}/${j + 1}`);
      effects.push({ target: n, from: `${name}.bonus` });
    });
    if (Array.isArray(at.damage)) {
      const thrown = (at.traits ?? []).some((t) => slug(t?.name).startsWith('thrown'));
      strikeDamage(`${name}.damage`, at.damage, at.attack_type === 'melee' || thrown,
        `/stat_block/offense/offensive_actions/${i}/attack/damage`);
    }
  });

  // NdN, NdN+N, NdN-N or N; any other formula, or one with no damage type, stays a passthrough.
  function strikeDamage(name, list, readsStr, pointer) {
    const main = list.findIndex((c) => typeof c.formula === 'string');
    const components = list.map((c, j) => {
      if (typeof c.formula !== 'string' || typeof c.damage_type !== 'string') return { passthrough: true };
      const dice = c.formula.match(/^(\d+)d(\d+)([+-]\d+)?$/);
      if (!dice && !/^\d+$/.test(c.formula)) return { passthrough: true };
      const out = dice ? { count: +dice[1], die: +dice[2], flat: +(dice[3] ?? 0) } : { count: 0, die: 0, flat: +c.formula };
      out.type = c.damage_type;
      // Str goes to the Strike's main damage, its first formula; added damage gets none.
      if (j === main && readsStr) {
        out.attribute = 'str';
        if (isInt(attrs.str)) {
          out.flat -= attrs.str;
          effects.push({ target: `${name}.${j}.flat`, from: 'attributes.str', bonus_type: 'ability' });
        }
      }
      for (const k of ['persistent', 'splash']) if (c[k] === true) out[k] = true;
      return out;
    });
    damage[name] = { pointer, components };
  }

  return {
    id: `pf2e:creature:${doc['game-id']}`,
    name: doc.name,
    type: 'creature',
    source: { game_id: doc['game-id'], ...(doc['entry-id'] ? { entry_id: doc['entry-id'] } : {}), aonid: doc.aonid },
    nodes,
    damage,
    effects,
  };
}

return { convertCreature };
})();
const { averageDamage, impliedLevel, rate, levelInputs, calculatedLevel, defaultRank, proficiency, moveKnowledgeDcs } = (() => {
// calculated_level: the level a stat block plays at, read off the GM Core tables.
// Run it on a published creature or on dag.applyTo() output. Nothing in the DAG reads it.



// Average of a damage formula such as "2d8+9" or "1d6+1d4-1".
function averageDamage(formula) {
  let total = 0;
  for (const [, sign, n, die] of String(formula).replace(/[–−]/g, '-').matchAll(/([+-]?)\s*(\d+)(?:d(\d+))?/g)) {
    total += (sign === '-' ? -1 : 1) * (die === undefined ? Number(n) : (Number(n) * (Number(die) + 1)) / 2);
  }
  return total;
}

// The level at which value sits in the stat's reference column: linear between levels,
// extrapolated past -1 and 24. Equal rows are split by a tiny slope so the result is defined.
function impliedLevel(stat, value) {
  const t = TABLES[stat];
  const c = t.columns.indexOf(t.reference);
  const y = t.rows.map((r, i) => r[c] + (i - 1) * 1e-6);
  const n = y.length - 1;
  if (value < y[0]) return -1 + (value - y[0]) / Math.max(y[1] - y[0], 1);
  if (value > y[n]) return n - 1 + (value - y[n]) / (y[n] - y[n - 1]);
  const i = y.findIndex((v, k) => value <= y[k + 1]);
  return i - 1 + (value - y[i]) / (y[i + 1] - y[i]);
}

// The table column nearest to value at a level (ties go to the first column listed).
function rate(stat, level, value) {
  const t = TABLES[stat];
  const row = t.rows[Math.min(Math.max(Math.round(level), -1), 24) + 1];
  let best;
  row.forEach((v, i) => {
    if (v !== null && (best === undefined || Math.abs(v - value) < Math.abs(row[best] - value))) best = i;
  });
  return t.columns[best];
}

const isInt = Number.isInteger;
const max = (xs) => (xs.length ? Math.max(...xs) : undefined);

// The values calculated_level reads. Strike damage is the best Strike's average, counting every
// component except persistent damage (bd 3ws6.1; its weight is small, so the choice barely matters).
function levelInputs(doc) {
  const sb = doc.stat_block ?? {};
  const d = sb.defense ?? {};
  const saves = ['fort', 'ref', 'will'].map((k) => d.saves?.[k]?.value).filter(isInt);
  const actions = sb.offense?.offensive_actions ?? [];
  const strikes = actions.map((a) => a.attack).filter(Boolean);
  const damage = strikes
    .map((s) => (s.damage ?? []).filter((c) => typeof c.formula === 'string' && !c.persistent).reduce((t, c) => t + averageDamage(c.formula), 0))
    .filter((v) => v !== 0);
  return {
    ac: isInt(d.ac?.value) ? d.ac.value : undefined,
    hp: isInt(d.hitpoints?.[0]?.hp) ? d.hitpoints[0].hp : undefined,
    save: saves.length ? saves.reduce((a, b) => a + b, 0) / saves.length : undefined,
    perception: isInt(sb.senses?.perception?.value) ? sb.senses.perception.value : undefined,
    strike_attack: max(strikes.map((s) => s.bonus?.bonuses?.[0]).filter(isInt)),
    strike_damage: max(damage),
    spell_dc: max(actions.map((a) => a.spells?.saving_throw?.dc).filter((v) => isInt(v) && v !== 0)),
  };
}

// const + sum(weight x implied level). A missing stat counts as the mean of the present ones.
function calculatedLevel(doc, weights = LEVEL_WEIGHTS) {
  const inputs = {};
  for (const [stat, value] of Object.entries(levelInputs(doc))) {
    if (value !== undefined) inputs[stat] = { value, implied_level: impliedLevel(stat, value), weight: weights[stat] };
  }
  const present = Object.values(inputs).map((i) => i.implied_level);
  if (present.length === 0) throw new Error(`${doc.name}: no stats to calculate a level from`);
  const mean = present.reduce((a, b) => a + b, 0) / present.length;
  let exact = weights.const;
  for (const stat of Object.keys(levelInputs(doc))) exact += weights[stat] * (inputs[stat]?.implied_level ?? mean);
  return { level: Math.round(exact), exact, inputs };
}

// The rank Monster Core p. 7 calls usual for a listed skill or Perception at a level. Computed, never stored.
function defaultRank(kind, level) {
  const steps = DEFAULT_RANKS[kind];
  return steps.filter(([from]) => level >= from).at(-1)?.[1] ?? steps[0][1];
}

// What a rank adds to a skill or Perception at a level: level + 2 per step above untrained, or nothing untrained.
const proficiency = (rank, level) => (rank === 'untrained' ? 0 : level + 2 * RANKS.indexOf(rank));

// Moves each Recall Knowledge DC in a stat block from one level to another by the level-DC difference, so a
// rarity adjustment stays (bd rmj3). Outside -1 to 25, or a DC that isn't a number, nothing moves.
function moveKnowledgeDcs(statBlock, from, to) {
  const [a, b] = [from, to].map((l) => LEVEL_DCS[l + 1]);
  if (!Number.isInteger(a) || !Number.isInteger(b) || a === b) return;
  const knowledge = statBlock?.creature_type?.knowledge;
  for (const k of Array.isArray(knowledge) ? knowledge : []) if (Number.isFinite(k?.dc)) k.dc += b - a;
}

return { averageDamage, impliedLevel, rate, levelInputs, calculatedLevel, defaultRank, proficiency, moveKnowledgeDcs };
})();
const { MODULES, HP_CON_SHARE, DRAINED_HP } = (() => {
// Vetted compute modules, keyed by cmp:<first 12 hex of the sha256 of the function's source>
// (test/pf2e-modules.test.js checks the ids).

// HP follows Con: a creature's HP holds Con x level.
const conTimesLevel = ({ graph }) => graph.resolve('attributes.con') * graph.resolve('rules_level');

// Drained (Player Core p. 443): max HP down by level (minimum 1) times the drained value.
const drainedHp = ({ graph }) => -Math.max(1, graph.resolve('rules_level')) * graph.resolve('conditions.drained');

const MODULES = { 'cmp:082031233884': conTimesLevel, 'cmp:fa8096a61188': drainedHp };
const HP_CON_SHARE = 'cmp:082031233884';
const DRAINED_HP = 'cmp:fa8096a61188';

return { MODULES, HP_CON_SHARE, DRAINED_HP };
})();
const { entryId, RARITY, publishedEffects, mergeOverlay } = (() => {
// Published records and their overlays (doc 14 §6). A host's loadRecord returns mergeOverlay(published, overlay):
// the overlay's rules, the published record as json, and the effects the published record's structured fields give
// (fc82.2), so an overlay never repeats a printed field.

// An entry's id from its printed name: lower case, apostrophes dropped, any other run of punctuation or spaces one
// '_' ("D'ziriak" is dziriak, Mi-Go is mi_go). Saved picks hold these ids, so the rule is fixed: no two of the 132
// published languages or 582 traits share one. The host's lists use it too.
const entryId = (name) => String(name).toLowerCase().replace(/['’]/g, '').replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');

// Rarity is about access to an ancestry or heritage, not a trait of the character.
const RARITY = new Set(['common', 'uncommon', 'rare', 'unique']);

const add = (target, name) => ({ target, op: 'add', entry: { id: entryId(name), name } });

// The list effects a published record's structured fields give: an ancestry's granted languages, its traits (rarity
// left out) and its senses, which go to ancestry.senses too, for a heritage's "or darkvision if your ancestry already
// has low-light vision". A heritage's printed traits are only ever a rarity, so they give nothing.
function publishedEffects(published) {
  const a = published?.ancestry;
  if (a === null || typeof a !== 'object') return [];
  const names = (list) => (Array.isArray(list) ? list : []).map((x) => x?.name).filter((n) => typeof n === 'string' && n !== '');
  return [
    ...names(a.languages?.granted).map((n) => add('languages', n)),
    ...names(a.traits).filter((n) => !RARITY.has(n.toLowerCase())).map((n) => add('traits', n)),
    ...names(a.senses).flatMap((n) => [add('senses', n), add('ancestry.senses', n)]),
  ];
}

// The overlay's own effects come first, so a mark's effect index into them stays right. An overlay that adds an entry
// the published record already gives that list is a mistake.
// The record's own fields come from print: its id (the entry id, the primary key, which survives a corrected book or page; else the game id), name, type, level and trait ids (as filters
// read them, rarity kept). A feat keeps its level and traits under feat, an ancestry under ancestry, an item under
// stat_block. The overlay's own fields win; null or no overlay is a record with no rules (§6).
function mergeOverlay(published, overlay) {
  overlay ??= {};
  const body = published?.[published?.type] ?? published?.stat_block;
  const traits = (Array.isArray(body?.traits) ? body.traits : []).map((t) => t?.name).filter((n) => typeof n === 'string' && n !== '').map(entryId);
  const own = {
    ...((published?.['entry-id'] ?? published?.['game-id']) !== undefined ? { id: published['entry-id'] ?? published['game-id'] } : {}),
    ...(typeof published?.name === 'string' ? { name: published.name } : {}),
    ...(typeof published?.type === 'string' ? { type: published.type } : {}),
    ...(Number.isInteger(body?.level) ? { level: body.level } : {}),
    ...(traits.length ? { traits } : {}),
  };
  overlay = { ...own, ...overlay };
  const given = publishedEffects(published);
  const keys = new Set(given.map((e) => `${e.target}\u0000${e.entry.id}`));
  const again = (overlay.effects ?? []).find((e) => e?.entry && keys.has(`${e.target}\u0000${e.entry.id}`));
  if (again) throw new Error(`${overlay.id}: the overlay adds ${again.entry.id} to ${again.target}, which the published record gives`);
  return { ...overlay, json: published, effects: [...(overlay.effects ?? []), ...given] };
}

return { entryId, RARITY, publishedEffects, mergeOverlay };
})();
const { PF2E_STACKING, SKILL_ATTRIBUTES, SAVE_ATTRIBUTES, PROPERTY_RUNE_DAMAGE, LEGACY_PROPERTY_RUNE_DAMAGE, ROAD_MAPS, RANKS, LEVEL_DCS, DEFAULT_RANKS } = (() => {
// PF2e rules as data. The engine core knows none of these words.

// Status, circumstance and item bonuses don't stack with their own type; neither do their penalties.
// Every other type (untyped, ability) sums.
const PF2E_STACKING = {
  id: 'pf2e:rules:stacking',
  name: 'PF2e bonus stacking',
  type: 'rule',
  stacking: { status: 'highest', circumstance: 'highest', item: 'highest' },
};

// Lore skills use Int.
const SKILL_ATTRIBUTES = {
  acrobatics: 'dex', arcana: 'int', athletics: 'str', crafting: 'int', deception: 'cha',
  diplomacy: 'cha', intimidation: 'cha', medicine: 'wis', nature: 'wis', occultism: 'int',
  performance: 'cha', religion: 'wis', society: 'int', stealth: 'dex', survival: 'wis', thievery: 'dex',
};

const SAVE_ATTRIBUTES = { fort: ['fortitude', 'con'], ref: ['reflex', 'dex'], will: ['will', 'wis'] };

// The extra damage a weapon property rune adds to each Strike, as printed creatures carry it (pfsrd2-data, remastered).
// A greater or major rune deals the same; its upgrade is a critical effect. Runes not here add no damage.
const PROPERTY_RUNE_DAMAGE = {
  corrosive: { formula: '1d6', damage_type: 'acid' },
  flaming: { formula: '1d6', damage_type: 'fire' },
  frost: { formula: '1d6', damage_type: 'cold' },
  holy: { formula: '1d4', damage_type: 'spirit' },
  shock: { formula: '1d6', damage_type: 'electricity' },
  thundering: { formula: '1d6', damage_type: 'sonic' },
  unholy: { formula: '1d4', damage_type: 'spirit' },
  wounding: { formula: '1d6', damage_type: 'bleed', persistent: true },
};

// A legacy creature's runes (edition 'legacy'), from the Core Rulebook: alignment damage where the
// remaster deals spirit, and the two runes the remaster dropped. As printed legacy creatures carry it
// ("holy warhammer ... plus 1d6 good").
const LEGACY_PROPERTY_RUNE_DAMAGE = {
  ...PROPERTY_RUNE_DAMAGE,
  anarchic: { formula: '1d6', damage_type: 'chaotic' },
  axiomatic: { formula: '1d6', damage_type: 'lawful' },
  holy: { formula: '1d6', damage_type: 'good' },
  unholy: { formula: '1d6', damage_type: 'evil' },
};

// GM Core p. 116, Base Road Maps: the column each core statistic takes. Anything not listed is moderate,
// as the book says. Where the book offers a choice ("high or extreme", "low Reflex or Will"), this is
// the first one it names; the GM moves numbers from there. Speed, skills and special abilities are left to the GM.
const ROAD_MAPS = {
  brute: { perception: 'low', str: 'high', con: 'high', dex: 'low', int: 'low', wis: 'low', cha: 'low', ac: 'moderate', fort: 'high', ref: 'low', hp: 'high', strike_attack: 'high', strike_damage: 'high' },
  magical_striker: { strike_attack: 'high', strike_damage: 'high', spell_dc: 'moderate', spell_attack: 'moderate' },
  skill_paragon: { fort: 'low', ref: 'high' },
  skirmisher: { dex: 'high', fort: 'low', ref: 'high' },
  sniper: { perception: 'high', dex: 'high', fort: 'low', ref: 'high', hp: 'moderate', strike_attack: 'high', strike_damage: 'high', ranged: true },
  soldier: { str: 'high', ac: 'high', fort: 'high', strike_attack: 'high', strike_damage: 'high' },
  spellcaster: { fort: 'low', will: 'high', hp: 'low', strike_attack: 'low', strike_damage: 'moderate', spell_dc: 'high', spell_attack: 'high' },
};

// Proficiency ranks, in order.
const RANKS = ['untrained', 'trained', 'expert', 'master', 'legendary'];

// DCs by level, -1 to 25: LEVEL_DCS[level + 1]. GM Core p. 53's table starts at 0; the books print 13 for -1.
// A creature's Recall Knowledge DC is its level's, adjusted for rarity.
const LEVEL_DCS = [13, 14, 15, 16, 18, 19, 20, 22, 23, 24, 26, 27, 28, 30, 31, 32, 34, 35, 36, 38, 39, 40, 42, 44, 46, 48, 50];

// Monster Core p. 7: the usual rank for a listed skill or Perception, from the level it is reached
// ("around 5th level"). An unlisted skill is untrained.
const DEFAULT_RANKS = {
  skill: [[-1, 'trained'], [5, 'expert'], [9, 'master'], [17, 'legendary']],
  perception: [[-1, 'expert'], [7, 'master'], [13, 'legendary']],
};

return { PF2E_STACKING, SKILL_ATTRIBUTES, SAVE_ATTRIBUTES, PROPERTY_RUNE_DAMAGE, LEGACY_PROPERTY_RUNE_DAMAGE, ROAD_MAPS, RANKS, LEVEL_DCS, DEFAULT_RANKS };
})();
const { TABLES, LEVEL_WEIGHTS } = (() => {
// GM Core creature-building tables (pp. 112-130), levels -1 to 24: rows[level + 1].
// A range in the book ("20-17", "+2 to +1") is stored as its midpoint; Strike damage as the book's
// average (and its dice in formulas). null: the book has no value. Generated by tools/gen-pf2e-tables.mjs; don't edit by hand.
const TABLES = {"attribute":{"columns":["extreme","high","moderate","low"],"rows":[[null,3,2,0],[null,3,2,0],[5,4,3,1],[5,4,3,1],[5,4,3,1],[6,5,3,2],[6,5,4,2],[7,5,4,2],[7,6,4,2],[7,6,4,3],[7,6,4,3],[8,7,5,3],[8,7,5,3],[8,7,5,4],[9,8,5,4],[9,8,5,4],[9,8,6,4],[10,9,6,5],[10,9,6,5],[10,9,6,5],[11,10,6,5],[11,10,7,6],[11,10,7,6],[12,10,8,6],[12,10,8,6],[13,12,9,7]]},"perception":{"columns":["extreme","high","moderate","low","terrible"],"rows":[[9,8,5,2,0],[10,9,6,3,1],[11,10,7,4,2],[12,11,8,5,3],[14,12,9,6,4],[15,14,11,8,6],[17,15,12,9,7],[18,17,14,11,8],[20,18,15,12,10],[21,19,16,13,11],[23,21,18,15,12],[24,22,19,16,14],[26,24,21,18,15],[27,25,22,19,16],[29,26,23,20,18],[30,28,25,22,19],[32,29,26,23,20],[33,30,28,25,22],[35,32,29,26,23],[36,33,30,27,24],[38,35,32,29,26],[39,36,33,30,27],[41,38,35,32,28],[43,39,36,33,30],[44,40,37,34,31],[46,42,38,36,32]],"reference":"moderate"},"skill":{"columns":["extreme","high","moderate","low"],"rows":[[8,5,4,1.5],[9,6,5,2.5],[10,7,6,3.5],[11,8,7,4.5],[13,10,9,6],[15,12,10,7.5],[16,13,12,9],[18,15,13,10],[20,17,15,12],[21,18,16,13],[23,20,18,14.5],[25,22,19,16],[26,23,21,17.5],[28,25,22,18.5],[30,27,24,20.5],[31,28,25,21.5],[33,30,27,23],[35,32,28,24.5],[36,33,30,26],[38,35,31,27],[40,37,33,29],[41,38,34,30],[43,40,36,31.5],[45,42,37,33],[46,43,38,34],[48,45,40,35.5]]},"ac":{"columns":["extreme","high","moderate","low"],"rows":[[18,15,14,12],[19,16,15,13],[19,16,15,13],[21,18,17,15],[22,19,18,16],[24,21,20,18],[25,22,21,19],[27,24,23,21],[28,25,24,22],[30,27,26,24],[31,28,27,25],[33,30,29,27],[34,31,30,28],[36,33,32,30],[37,34,33,31],[39,36,35,33],[40,37,36,34],[42,39,38,36],[43,40,39,37],[45,42,41,39],[46,43,42,40],[48,45,44,42],[49,46,45,43],[51,48,47,45],[52,49,48,46],[54,51,50,48]],"reference":"high"},"save":{"columns":["extreme","high","moderate","low","terrible"],"rows":[[9,8,5,2,0],[10,9,6,3,1],[11,10,7,4,2],[12,11,8,5,3],[14,12,9,6,4],[15,14,11,8,6],[17,15,12,9,7],[18,17,14,11,8],[20,18,15,12,10],[21,19,16,13,11],[23,21,18,15,12],[24,22,19,16,14],[26,24,21,18,15],[27,25,22,19,16],[29,26,23,20,18],[30,28,25,22,19],[32,29,26,23,20],[33,30,28,25,22],[35,32,29,26,23],[36,33,30,27,24],[38,35,32,29,26],[39,36,33,30,27],[41,38,35,32,28],[43,39,36,33,30],[44,40,37,34,31],[46,42,38,36,32]],"reference":"moderate"},"hp":{"columns":["high","moderate","low"],"rows":[[9,7.5,5.5],[18.5,15,12],[25,20,15],[38,30,23],[56,45,34],[75,60,45],[94,75,56],[119,95,71],[144,115,86],[169,135,101],[194,155,116],[219,175,131],[244,195,146],[269,215,161],[294,235,176],[319,255,191],[344,275,206],[369,295,221],[394,315,236],[419,335,251],[444,355,266],[469,375,281],[500,400,300],[538,430,323],[575,460,345],[625,500,375]],"reference":"moderate"},"strike_attack":{"columns":["extreme","high","moderate","low"],"rows":[[10,8,6,4],[10,8,6,4],[11,9,7,5],[13,11,9,7],[14,12,10,8],[16,14,12,9],[17,15,13,11],[19,17,15,12],[20,18,16,13],[22,20,18,15],[23,21,19,16],[25,23,21,17],[27,24,22,19],[28,26,24,20],[29,27,25,21],[31,29,27,23],[32,30,28,24],[34,32,30,25],[35,33,31,27],[37,35,33,28],[38,36,34,29],[40,38,36,31],[41,39,37,32],[43,41,39,33],[44,42,40,35],[46,44,42,36]],"reference":"high"},"strike_damage":{"columns":["extreme","high","moderate","low"],"rows":[[4,3,3,2],[6,5,4,3],[8,6,5,4],[11,9,8,6],[15,12,10,8],[18,14,12,9],[20,16,13,11],[23,18,15,12],[25,20,17,13],[28,22,18,15],[30,24,20,16],[33,26,22,17],[35,28,23,19],[38,30,25,20],[40,32,27,21],[43,34,28,23],[45,36,30,24],[48,37,31,25],[50,38,32,26],[53,40,33,27],[55,42,35,28],[58,44,37,29],[60,46,38,31],[63,48,40,32],[65,50,42,33],[68,52,44,35]],"reference":"high","formulas":[["1d6+1","1d4+1","1d4","1d4"],["1d6+3","1d6+2","1d4+2","1d4+1"],["1d8+4","1d6+3","1d6+2","1d4+2"],["1d12+4","1d10+4","1d8+4","1d6+3"],["1d12+8","1d10+6","1d8+6","1d6+5"],["2d10+7","2d8+5","2d6+5","2d4+4"],["2d12+7","2d8+7","2d6+6","2d4+6"],["2d12+10","2d8+9","2d6+8","2d4+7"],["2d12+12","2d10+9","2d8+8","2d6+6"],["2d12+15","2d10+11","2d8+9","2d6+8"],["2d12+17","2d10+13","2d8+11","2d6+9"],["2d12+20","2d12+13","2d10+11","2d6+10"],["2d12+22","2d12+15","2d10+12","2d8+10"],["3d12+19","3d10+14","3d8+12","3d6+10"],["3d12+21","3d10+16","3d8+14","3d6+11"],["3d12+24","3d10+18","3d8+15","3d6+13"],["3d12+26","3d12+17","3d10+14","3d6+14"],["3d12+29","3d12+18","3d10+15","3d6+15"],["3d12+31","3d12+19","3d10+16","3d6+16"],["3d12+34","3d12+20","3d10+17","3d6+17"],["4d12+29","4d10+20","4d8+17","4d6+14"],["4d12+32","4d10+22","4d8+19","4d6+15"],["4d12+34","4d10+24","4d8+20","4d6+17"],["4d12+37","4d10+26","4d8+22","4d6+18"],["4d12+39","4d12+24","4d10+20","4d6+19"],["4d12+42","4d12+26","4d10+22","4d6+21"]]},"spell_dc":{"columns":["extreme","high","moderate"],"rows":[[19,16,13],[19,16,13],[20,17,14],[22,18,15],[23,20,17],[25,21,18],[26,22,19],[27,24,21],[29,25,22],[30,26,23],[32,28,25],[33,29,26],[34,30,27],[36,32,29],[37,33,30],[39,34,31],[40,36,33],[41,37,34],[43,38,35],[44,40,37],[46,41,38],[47,42,39],[48,44,41],[50,45,42],[51,46,43],[52,48,45]],"reference":"high"},"spell_attack":{"columns":["extreme","high","moderate"],"rows":[[11,8,5],[11,8,5],[12,9,6],[14,10,7],[15,12,9],[17,13,10],[18,14,11],[19,16,13],[21,17,14],[22,18,15],[24,20,17],[25,21,18],[26,22,19],[28,24,21],[29,25,22],[31,26,23],[32,28,25],[33,29,26],[35,30,27],[36,32,29],[38,33,30],[39,34,31],[40,36,33],[42,37,34],[43,38,35],[44,40,37]]},"resistance":{"columns":["maximum","minimum"],"rows":[[1,1],[3,1],[3,2],[5,2],[6,3],[7,4],[8,4],[9,5],[10,5],[11,6],[12,6],[13,7],[14,7],[15,8],[16,8],[17,9],[18,9],[19,9],[19,10],[20,10],[21,11],[22,11],[23,12],[24,12],[25,13],[26,13]]}};

// calculated_level = const + sum(weight x implied level). Least-squares fit on the 3140 unique
// published creatures in pfsrd2-data (monster-lab prototype/lvl.py definitions, 2026-12-22).
const LEVEL_WEIGHTS = {"ac":0.0778766110173281,"hp":0.1382509431537542,"save":0.3182398011104778,"perception":0.015238138804606153,"strike_attack":0.21080617227692572,"strike_damage":0.01747052426429447,"spell_dc":0.18230106509015867,"const":0.5489596145333633};

return { TABLES, LEVEL_WEIGHTS };
})();
const { applyTemplate, applyTemplateResult, unitRecorder, goDiff, templateObject } = (() => {
// Creature templates (Phase 5): applies a pfsrd2-data monster template or family to a creature, reading the
// template's own changes and effects, as pfsrd2-data-api's Go template engine does (service/internal/template,
// the oracle; tools/template-parity.mjs checks the two agree). Each function here follows the Go function of
// the same name, quirks included, so the output matches what the Lab and Encounter Builder read today.
//
// Operations so far: adjustment and add_item (hgv6.2, Elite and Weak); replace, raise_to, size_increment,
// replace_highest_with, replace_one_die, set_reach, value_from and no_op (hgv6.3); set_moral_axis (3shq); add_item in full, add_modifier,
// remove_item, remove_all_except, add_strike, value_from into an item, the undead strip, and add_items from the
// template's ability pool or sections, set_tradition_skill, and selections with spell swaps and choose_skill
// (hgv6.4); fill, the dc_for_level and moderate_spell_dc_for_level tables, "| op ± N", and the base_has_no_dc
// condition term (mot5).
// templateObject() gives the same numeric changes as a game object, so explain() names the template on each.
// Effects are data only: targets are JSONPath-like strings, conditionals a small comparison language, and
// nothing in a template is evaluated as code.








const REGISTRY = new Registry();
for (const [id, fn] of Object.entries(MODULES)) REGISTRY.addModule(id, fn);

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const clone = (v) => JSON.parse(JSON.stringify(v));
const isNumber = (v) => typeof v === 'number' && Number.isFinite(v);

// Where applyTemplate's checks go: its warn option, set for the length of one call (the engine is synchronous).
let warn = () => {};
const CREATES = new Set(['add_item', 'add_items', 'set_tradition_skill']);

// The template's rules: monster_family for a family, else monster_template.
const rulesOf = (t) => t.monster_family ?? t.monster_template ?? {};

// ---- paths ($.a.b[*].c, and [?(@.field == value)] filters) ----

// splitPath: "a.b[*].c" → ["a", "b", "[*]", "c"].
function splitPath(path) {
  const segments = [];
  let i = 0;
  while (i < path.length) {
    if (path[i] === '[') {
      const end = path.indexOf(']', i);
      if (end < 0) { segments.push(path.slice(i)); break; }
      segments.push(path.slice(i, end + 1));
      i = end + 1;
      if (path[i] === '.') i++;
    } else {
      let end = i;
      while (end < path.length && path[end] !== '.' && path[end] !== '[') end++;
      if (end > i) segments.push(path.slice(i, end));
      i = end;
      if (path[i] === '.') i++;
    }
  }
  return segments;
}
const segmentsOf = (path) => splitPath(path.replace(/^\$\./, ''));
const isFilter = (seg) => seg.startsWith('[?(') && seg.endsWith(')]');
// Whether an add target makes the list it lacks on every block an earlier segment matches (761r, oi7i): its last
// segment is a key, and some earlier one passes test. A last [*], filter or [N] names elements, not a list to make (2g2h).
const makesLists = (target, test) => {
  const segs = segmentsOf(target);
  return segs.length > 0 && !segs.at(-1).startsWith('[') && segs.slice(0, -1).some(test);
};

// A resolved location: parent (object or array), key, and index, the innermost wildcard's position (-1 if none).
const get = (rv) => rv.parent[rv.key];
const set = (rv, v) => { rv.parent[rv.key] = v; };

function resolveSegments(current, segments, index) {
  const [seg, ...rest] = segments;
  if (isFilter(seg) || seg === '[*]') {
    if (!Array.isArray(current)) return [];
    return current.flatMap((elem, i) => {
      if (isFilter(seg) && !matchesFilter(elem, seg)) return [];
      return rest.length === 0 ? [{ parent: current, key: i, index: i }] : resolveSegments(elem, rest, i);
    });
  }
  // [N]: element N (Go resolves it to nothing; brnt).
  const n = /^\[(\d+)\]$/.exec(seg);
  if (n) {
    const i = Number(n[1]);
    if (!Array.isArray(current) || i >= current.length) return [];
    return rest.length === 0 ? [{ parent: current, key: i, index }] : resolveSegments(current[i], rest, index);
  }
  if (!isObject(current) || !Object.hasOwn(current, seg)) return [];
  return rest.length === 0 ? [{ parent: current, key: seg, index }] : resolveSegments(current[seg], rest, index);
}
function resolvePath(statBlock, path) {
  if (path === '$' || path.replace(/^\$\./, '') === '') throw new Error('empty path');
  return resolveSegments(statBlock, segmentsOf(path), -1);
}
const resolveScalar = (statBlock, path) => {
  const [first] = resolvePath(statBlock, path);
  return first === undefined ? undefined : get(first);
};

// createAtLeaf: as resolveSegments, but a missing last field becomes an empty list.
function createAtLeaf(current, segments, index) {
  const [seg, ...rest] = segments;
  if (rest.length === 0) {
    if (!isObject(current)) return [];
    if (!Object.hasOwn(current, seg)) current[seg] = [];
    return [{ parent: current, key: seg, index }];
  }
  if (isFilter(seg) || seg === '[*]') {
    if (!Array.isArray(current)) return [];
    return current.flatMap((elem, i) => (isFilter(seg) && !matchesFilter(elem, seg) ? [] : createAtLeaf(elem, rest, i)));
  }
  if (!isObject(current) || !Object.hasOwn(current, seg)) return [];
  return createAtLeaf(current[seg], rest, index);
}
const resolveOrCreate = (statBlock, path) => {
  const segments = segmentsOf(path);
  return segments.length ? createAtLeaf(statBlock, segments, -1) : [];
};
// Creates only under the wildcard elements some effect's conditional holds for.
function resolveOrCreateConditional(statBlock, path, effects) {
  const segments = segmentsOf(path);
  const w = segments.indexOf('[*]');
  if (w < 0) return createAtLeaf(statBlock, segments, -1);
  let parent = statBlock;
  for (const seg of segments.slice(0, w)) {
    if (!isObject(parent)) return [];
    parent = parent[seg];
  }
  if (!Array.isArray(parent)) return [];
  const rest = segments.slice(w + 1);
  return parent.flatMap((elem, i) => {
    if (!effects.some((e) => evaluateConditional(statBlock, e.conditional, i))) return [];
    return rest.length === 0 ? [{ parent, key: i, index: i }] : createAtLeaf(elem, rest, i);
  });
}

// [?(@ == "x")] on strings, [?(@.field op value)] on objects.
function matchesFilter(elem, filter) {
  if (filter.length < 6) return false;
  const inner = filter.slice(3, -2).trim();
  if (inner.startsWith('@ ==') || inner.startsWith('@==')) {
    return typeof elem === 'string' && elem === filterValue(inner.slice(inner.indexOf('==') + 2));
  }
  if (!inner.startsWith('@.')) return false;
  // As Go: the first operator of this list found anywhere in the filter, not the leftmost.
  for (const op of ['==', '!=', '>=', '<=', '>', '<']) {
    const at = inner.indexOf(op);
    if (at < 0) continue;
    const actual = inner.slice(2, at).trim().split('.').reduce((v, k) => (isObject(v) ? v[k] : undefined), elem);
    const expected = filterValue(inner.slice(at + op.length));
    if (op === '==') return filterEquals(actual, expected);
    if (op === '!=') return !filterEquals(actual, expected);
    const c = filterCompare(actual, expected);
    return { '>': c > 0, '<': c < 0, '>=': c >= 0, '<=': c <= 0 }[op];
  }
  return false;
}
// A quoted value loses its quotes and backslash escapes; anything else is taken as written.
function filterValue(s) {
  s = s.trim();
  const quoted = s.length >= 2 && ((s.startsWith("'") && s.endsWith("'")) || (s.startsWith('"') && s.endsWith('"')));
  return quoted ? s.slice(1, -1).replace(/\\(.)/g, '$1') : s;
}
function filterEquals(actual, expected) {
  if (typeof actual === 'string') return actual === expected;
  if (isNumber(actual)) {
    const n = parseRHS(expected);
    return isNumber(n) && actual === n;
  }
  return false;
}
function filterCompare(actual, expected) {
  const b = parseRHS(expected);
  if (!isNumber(actual) || !isNumber(b)) return 0;
  return actual < b ? -1 : actual > b ? 1 : 0;
}

// ---- conditionals: "default", "$.a.b <= 1", "x != null && y == null", "base_has_no_dc && ..." ----

// base_has_no_dc is a whole condition term: the creature, as the template received it, has no DC in any save of its
// abilities or spells (mot5; Divine Warden). Every other term reads the stat block as the changes so far left it.
// Its answer is set for the length of one applyTemplate call, worked out before the first change and only when
// some conditional uses it; outside a call it is false (Go settles it the same way, settleBaseTerms).
const BASE_HAS_NO_DC = 'base_has_no_dc';
let baseHasNoDc;
const SAVE_PATHS = ['$.offense.offensive_actions[*].ability.saving_throw', '$.offense.offensive_actions[*].spells.saving_throw',
  '$.defense.automatic_abilities[*].saving_throw', '$.defense.reactive_abilities[*].saving_throw', '$.interaction_abilities[*].saving_throw'];
// A save list or one save (a spell list has one); a Flat Check's DC is fixed, not the creature's. Knowledge DCs and the
// family's own text are not saves, so they never count.
const anySaveDc = (saves) => (Array.isArray(saves) ? saves.some(anySaveDc) : isObject(saves) && isNumber(saves.dc) && saves.save_type !== 'Flat Check');
const hasSaveDc = (statBlock) => SAVE_PATHS.some((path) => resolvePath(statBlock, path).some((rv) => anySaveDc(get(rv))));
// Whether any conditional in v, a select's options included, has the term.
const usesBase = (v) => (Array.isArray(v) ? v.some(usesBase) : isObject(v) && Object.entries(v).some(([k, x]) => (k === 'conditional' && typeof x === 'string'
  ? x.split('&&').some((t) => t.trim() === BASE_HAS_NO_DC) : usesBase(x))));

function evaluateConditional(statBlock, cond, index = -1) {
  cond = (cond ?? '').trim();
  if (cond === '' || cond === 'default') return true;
  return cond.split('&&').every((part) => evaluateSingle(statBlock, part.trim(), index));
}
function evaluateSingle(statBlock, cond, index) {
  if (cond === BASE_HAS_NO_DC) return baseHasNoDc === true;
  for (const op of ['!=', '>=', '<=', '==', '>', '<']) {
    const at = cond.indexOf(` ${op} `);
    if (at < 0) continue;
    return compareValues(statBlock, cond.slice(0, at).trim(), op, cond.slice(at + op.length + 2).trim(), index);
  }
  return false;
}
function compareValues(statBlock, lhsExpr, op, rhsExpr, index) {
  const lhs = valueExpr(statBlock, lhsExpr, index);
  if (rhsExpr === 'null') {
    const isNil = lhs === undefined || lhs === null;
    return op === '==' ? isNil : op === '!=' ? !isNil : false;
  }
  const rhs = parseRHS(rhsExpr);
  if (!isNumber(lhs) || !isNumber(rhs)) return false;
  return { '==': lhs === rhs, '!=': lhs !== rhs, '>=': lhs >= rhs, '<=': lhs <= rhs, '>': lhs > rhs, '<': lhs < rhs }[op];
}
function valueExpr(statBlock, expr, index) {
  expr = expr.trim();
  if (!expr.startsWith('$.')) return parseRHS(expr);
  if (expr.includes('[*]') && index >= 0) return resolveAtIndex(statBlock, expr, index);
  return resolveScalar(statBlock, expr);
}
// Every [*] in the path takes the same index.
function resolveAtIndex(statBlock, path, index) {
  let current = statBlock;
  for (const seg of segmentsOf(path)) {
    if (seg === '[*]') {
      if (!Array.isArray(current) || index >= current.length) return undefined;
      current = current[index];
    } else {
      if (!isObject(current) || !Object.hasOwn(current, seg)) return undefined;
      current = current[seg];
    }
  }
  return current;
}
// Go's strconv.ParseFloat: a whole-string number, else the string itself.
function parseRHS(s) {
  s = s.trim();
  if (s === 'null') return null;
  return /^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i.test(s) ? Number(s) : s;
}

// ---- operations ----

// The fields where a changed number also shows as text: a speed's "25 feet", "Hardness 6", a strike's "1d6".
const DISPLAY_TEXT_KEYS = ['name', 'text', 'formula'];
const formatNum = (v) => String(v);
const escapeRegExp = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// The objects on the way to the changed number (the one holding it included, the stat block not), taking at each
// wildcard the element that holds it.
function ancestorsOf(statBlock, path, parent) {
  const segments = segmentsOf(path);
  if (segments.length <= 1) return [];
  const found = [];
  const walk = (current, segs) => {
    if (segs.length === 0) return current === parent;
    const [seg, ...rest] = segs;
    if (seg === '[*]' || seg.startsWith('[?(')) {
      if (!Array.isArray(current)) return false;
      for (const elem of current) {
        if (seg !== '[*]' && !matchesFilter(elem, seg)) continue;
        if (!isObject(elem)) continue;
        found.push(elem);
        if (walk(elem, rest)) return true;
        found.pop();
      }
      return false;
    }
    if (!isObject(current)) return false;
    const next = current[seg];
    if (!isObject(next)) return walk(next, rest);
    found.push(next);
    if (walk(next, rest)) return true;
    found.pop();
    return false;
  };
  walk(statBlock, segments.slice(0, -1));
  return found;
}

// The outcome fields, where a changed dc is rewritten only where it follows "DC ".
const DC_TEXT_KEYS = ['effect', 'success', 'failure', 'critical_success', 'critical_failure'];
// The rewrites waiting for the end of the effect group being applied: map -> key -> old -> new. Done together, so a
// number one rewrite writes is never rewritten again by the next (two saves 2 apart under +2).
let pendingText = null;
function updateSiblingText(statBlock, target, rv, oldVal, newVal) {
  if (oldVal === newVal) return;
  const keys = segmentsOf(target).at(-1) === 'dc' ? [...DISPLAY_TEXT_KEYS, ...DC_TEXT_KEYS] : DISPLAY_TEXT_KEYS;
  for (const m of ancestorsOf(statBlock, target, rv.parent)) {
    if (!pendingText.has(m)) pendingText.set(m, new Map());
    const byKey = pendingText.get(m);
    for (const key of keys) {
      if (typeof m[key] !== 'string') continue;
      if (!byKey.has(key)) byKey.set(key, new Map());
      const olds = byKey.get(key);
      if (!olds.has(formatNum(oldVal))) olds.set(formatNum(oldVal), formatNum(newVal));
    }
  }
}
function withTextBatch(fn) {
  pendingText = new Map();
  try {
    fn();
  } finally {
    flushText();
  }
}
function flushText() {
  const batch = pendingText;
  pendingText = null;
  for (const [m, byKey] of batch) {
    for (const [key, olds] of byKey) {
      if (typeof m[key] !== 'string') continue;
      const lead = DC_TEXT_KEYS.includes(key) ? '(DC )' : '(^|[^\\d])';
      // (?!\d), not a consumed boundary, so "27/29" still finds the 29.
      const pattern = new RegExp(`${lead}(${[...olds.keys()].map(escapeRegExp).join('|')})(?!\\d)`, 'g');
      m[key] = m[key].replace(pattern, (_, a, n) => `${a}${olds.get(n)}`);
    }
  }
}

// minimum on a plain adjustment (9ll5): "increase by 10 feet or to 40 feet, whichever is higher" floors an increase at
// the minimum; "reduce by 10 feet, to a minimum of 15 feet" floors a reduction there, but never raises a value already
// under it. With value_from, minimum belongs to the computed value (withComputedValue), not the result.
function applyAdjustment(statBlock, rv, eff) {
  const adj = eff.value;
  if (!isNumber(adj)) throw new Error(`adjustment value is not numeric: ${adj}`);
  const minimum = eff.value_from === undefined && isNumber(eff.minimum) ? eff.minimum : undefined;
  const floor = (was, v) => (minimum === undefined ? v : Math.max(v, adj < 0 ? Math.min(was, minimum) : minimum));
  const cap = (v) => (isNumber(eff.maximum) && v > eff.maximum ? eff.maximum : v);
  const current = get(rv);
  if (isNumber(current)) {
    const next = cap(floor(current, current + adj));
    set(rv, next);
    updateSiblingText(statBlock, eff.target, rv, current, next);
  } else if (Array.isArray(current)) {
    current.forEach((v, i) => { if (isNumber(v)) current[i] = cap(floor(v, v + adj)); });
  } else {
    throw new Error(`cannot adjust a non-number at ${eff.target}`);
  }
}

const lowerOf = (v) => (typeof v === 'string' ? v.toLowerCase() : undefined);
// The entry an added item matches, if any: by name, any case; an item with an attack also by attack.weapon, any case, a
// missing weapon "", and only an entry with an attack, since every Strike is named Melee or Ranged (ph0y, as Go).
const weaponOf = (e) => (typeof e.attack.weapon === 'string' ? e.attack.weapon.toLowerCase() : '');
const sameItem = (arr, name, item) => arr.find((e) => lowerOf(typeof e === 'string' ? e : isObject(e) ? e.name : undefined) === name.toLowerCase()
  && (!isObject(item?.attack) || (isObject(e) && isObject(e.attack) && weaponOf(e) === weaponOf(item))));
// A speed's name around its value: 'swim 15 feet', or bare '25 feet' for walk.
function setMovementName(item, value) {
  if (typeof item.movement_type !== 'string' || !isNumber(value)) return;
  const feet = `${Math.trunc(value)} feet`;
  item.name = item.movement_type === 'walk' ? feet : `${item.movement_type} ${feet}`;
}

// add_item: appends a copy of the item (or a string, or eff.name) to the list, made if missing. A movement of a
// type already there raises it if faster, else nothing; a name already there (any case; a Strike by its weapon too,
// sameItem) raises a lower value, else nothing.
function applyAddItem(rv, eff) {
  const arr = Array.isArray(get(rv)) ? get(rv) : [];
  const item = isObject(eff.item) ? eff.item : undefined;
  const addName = (typeof item?.name === 'string' && item.name) || eff.name || '';
  if (typeof item?.movement_type === 'string' && item.movement_type !== '') {
    const same = arr.find((e) => isObject(e) && lowerOf(e.movement_type ?? '') === item.movement_type.toLowerCase());
    if (same) {
      if (isNumber(item.value) && (!isNumber(same.value) || item.value > same.value)) {
        same.value = item.value;
        if (typeof item.name === 'string') same.name = item.name;
        else setMovementName(same, item.value);
      }
      return;
    }
  }
  if (addName !== '' && sameItem(arr, addName, item) !== undefined) {
    if (!isNumber(item?.value)) return;
    if (item.subtype === 'resistance' || item.subtype === 'weakness') return addResistance(rv, arr, item, addName);
    const same = sameItem(arr.filter(isObject), addName, item);
    if (same && isNumber(same.value) && item.value > same.value) same.value = item.value;
    return;
  }
  if (item) arr.push(clone(item));
  else if (typeof eff.item === 'string' && eff.item !== '') arr.push(eff.item);
  else if (eff.name) arr.push(arr.length > 0 && typeof arr[0] !== 'string' ? { name: eff.name } : eff.name);
  else throw new Error('add_item requires item or name');
  set(rv, arr);
}

// A resistance or weakness over same-name ones (ovqs). Only the highest applies (Player Core), and each entry keeps
// its own modifiers. X covers Y when they share a name, X >= Y, and either their modifier sets are equal or X has
// none and all of Y's are plain exceptions ('except silver'; not 'double resistance vs. non-magical' or 'see
// Energy Ward'). An item something covers does nothing; else it raises the first entry with its modifiers, or
// joins the end; then every other entry it covers goes. As Go's applyAddItem.
const modsOf = (e) => (Array.isArray(e.modifiers) ? e.modifiers : []).map((m) => lowerOf(m?.name) ?? '').sort();
const plainException = (m) => /^except\b[^;]*$/.test(m);
function covers(x, y, name) {
  if (!isObject(x) || !isObject(y) || lowerOf(x.name) !== name || lowerOf(y.name) !== name || !isNumber(x.value) || !isNumber(y.value) || x.value < y.value) return false;
  const mx = modsOf(x), my = modsOf(y);
  return mx.join('\n') === my.join('\n') || (mx.length === 0 && my.every(plainException));
}
function addResistance(rv, arr, item, addName) {
  const name = addName.toLowerCase();
  const added = { ...item, name: addName }; // compared under its add name (eff.name for a nameless item), as Go
  if (!arr.some((e) => isObject(e) && lowerOf(e.name) === name)) return; // only a string of that name: as before
  if (arr.some((e) => covers(e, added, name))) return;
  const mods = modsOf(item).join('\n');
  let kept = arr.find((e) => isObject(e) && lowerOf(e.name) === name && modsOf(e).join('\n') === mods);
  if (kept) {
    if (!isNumber(kept.value)) return;
    kept.value = item.value;
  } else {
    kept = clone(item);
    arr = [...arr, kept];
  }
  set(rv, arr.filter((e) => e === kept || !covers(added, e, name)));
}

// add_modifier: appends a copy of the modifier (no template uses it today).
function applyAddModifier(rv, eff) {
  set(rv, [...(Array.isArray(get(rv)) ? get(rv) : []), { ...(isObject(eff.modifier) ? eff.modifier : {}) }]);
}

// remove_item: drops the strings and items named exactly eff.name, or any of eff.names (c6b6: one effect for a
// family's ~170 living traits, the same as one remove_item per name). Never both, and names is a non-empty list of
// strings, so a mistake fails instead of removing nothing.
function removedNames(eff) {
  if (eff.names === undefined) return [eff.name ?? ''];
  if (eff.name !== undefined) throw new Error('remove_item: name and names together');
  if (!Array.isArray(eff.names) || eff.names.length === 0 || !eff.names.every((n) => typeof n === 'string')) {
    throw new Error('remove_item: names must be a non-empty list of strings');
  }
  return eff.names;
}
const named = (e, names) => (typeof e === 'string' ? names.has(e) : isObject(e) && typeof e.name === 'string' && names.has(e.name));
function applyRemoveItem(rv, eff) {
  const names = new Set(removedNames(eff));
  const arr = get(rv);
  if (!Array.isArray(arr)) return;
  set(rv, arr.filter((e) => !named(e, names)));
}

// a2cw: the names a remove_item would find nothing to remove for, in its order (each of names, c6b6). A false
// conditional misses none; a target that resolves to nothing, or to no list, misses all; with several lists (a
// wildcard), a name is missing only if no list has it. Names match exactly, as remove_item's do.
// A removal whose target or names can't be read isn't reported: this only reports, and applying it fails as it
// always has.
function removalMissing(statBlock, eff) {
  try {
    return removalMissingNow(statBlock, eff);
  } catch {
    return [];
  }
}
function removalMissingNow(statBlock, eff) {
  const names = removedNames(eff);
  const wild = typeof eff.target === 'string' && eff.target.includes('[*]');
  if (!wild && !evaluateConditional(statBlock, eff.conditional)) return [];
  const resolved = resolvePath(statBlock, eff.target);
  const lists = wild ? resolved.filter((rv) => evaluateConditional(statBlock, eff.conditional, rv.index)) : resolved;
  if (resolved.length > 0 && lists.length === 0) return [];
  const have = new Set(lists.flatMap((rv) => (Array.isArray(get(rv)) ? get(rv) : [])
    .map((e) => (typeof e === 'string' ? e : isObject(e) && typeof e.name === 'string' ? e.name : undefined))));
  return names.filter((n) => !have.has(n));
}
// The names an option's removals would miss, in effect order, once each.
function missingNames(statBlock, effects) {
  const names = [];
  for (const eff of effects) {
    if (isObject(eff) && eff.operation === 'remove_item') for (const n of removalMissing(statBlock, eff)) if (!names.includes(n)) names.push(n);
  }
  return names;
}

// remove_all_except: keeps only the movements of eff.movement_type (Ghost keeps fly).
function applyRemoveAllExcept(rv, eff) {
  const arr = get(rv);
  if (!Array.isArray(arr)) return;
  if (typeof eff.movement_type !== 'string' || eff.movement_type === '') throw new Error('remove_all_except: movement_type required');
  set(rv, arr.filter((e) => isObject(e) && lowerOf(e.movement_type) === eff.movement_type.toLowerCase()));
}

// add_strike: a natural Strike copied from the melee Strike with the lowest average first damage, with the item's
// weapon, traits and damage type and only that first damage; skipped if a Strike's weapon already holds the weapon
// or one of skip_if_weapons as whole words, or there is no melee Strike.
function averageDamage(formula) {
  const g = typeof formula === 'string' ? formula.match(DICE) : null;
  if (g) return (Number(g[1]) * (Number(g[2]) + 1)) / 2 + Number(g[3] ?? 0);
  return /^[+-]?\d+$/.test(formula ?? '') ? Number(formula) : -1;
}
const words = (s) => String(s).toLowerCase().split(/\s+/).filter(Boolean);
function weaponContains(wp, want) {
  const [a, b] = [words(wp), words(want)];
  if (b.length === 0 || a.length < b.length) return false;
  for (let i = 0; i + b.length <= a.length; i++) if (b.every((w, j) => a[i + j] === w)) return true;
  return false;
}
function applyAddStrike(rv, eff) {
  const cfg = isObject(eff.item) ? eff.item : undefined;
  if (!cfg) throw new Error('add_strike requires an item config');
  const weapon = typeof cfg.weapon === 'string' ? cfg.weapon : '';
  if (weapon === '') throw new Error('add_strike: item.weapon is required');
  const actions = get(rv);
  if (!Array.isArray(actions)) return;
  const skip = [weapon, ...(Array.isArray(cfg.skip_if_weapons) ? cfg.skip_if_weapons.filter((w) => typeof w === 'string') : [])];
  const weaponOf = (w) => (isObject(w) && isObject(w.attack) && typeof w.attack.weapon === 'string' ? w.attack.weapon : '');
  if (actions.some((w) => isObject(w) && isObject(w.attack) && skip.some((x) => weaponContains(weaponOf(w), x)))) return;
  let source;
  let best = 0;
  for (const w of actions) {
    const atk = isObject(w) ? w.attack : undefined;
    if (!isObject(atk) || atk.attack_type !== 'melee' || !Array.isArray(atk.damage) || atk.damage.length === 0) continue;
    const avg = averageDamage(isObject(atk.damage[0]) && typeof atk.damage[0].formula === 'string' ? atk.damage[0].formula : '');
    if (avg < 0) continue;
    if (source === undefined || avg < best) [source, best] = [w, avg];
  }
  if (!source) return;
  const wrapper = clone(source);
  const first = source.attack.damage[0];
  const entry = { damage_type: first.damage_type ?? null, formula: first.formula ?? null, subtype: 'attack_damage', type: 'stat_block_section' };
  if (first.persistent === true) entry.persistent = true;
  if (typeof cfg.damage_type === 'string' && cfg.damage_type !== '') entry.damage_type = cfg.damage_type;
  Object.assign(wrapper.attack, {
    weapon,
    traits: (Array.isArray(cfg.traits) ? cfg.traits : []).flatMap((t) => (typeof t === 'string' ? [{ name: t, type: 'stat_block_section' }]
      : isObject(t) ? [{ ...clone(t), type: 'stat_block_section' }] : [])),
    damage: [entry],
  });
  set(rv, [...actions, wrapper]);
}

// replace: sets the value; a number is also changed in its ancestors' text. keep (a spell swap's own effect, never
// data's) names keys the replaced object keeps: each slot its own count (wsn5).
function applyReplace(statBlock, rv, eff) {
  const old = get(rv);
  const value = clone(eff.value); // the template's own object stays its own
  if (Array.isArray(eff.keep) && isObject(old) && isObject(value)) for (const k of eff.keep) if (Object.hasOwn(old, k)) value[k] = old[k];
  set(rv, value);
  if (isNumber(old) && isNumber(eff.value)) updateSiblingText(statBlock, eff.target, rv, old, eff.value);
}

// raise_to: replace, but only upwards.
function applyRaiseTo(statBlock, rv, eff) {
  if (!isNumber(eff.value)) throw new Error(`raise_to needs a numeric value, got ${eff.value}`);
  if (isNumber(get(rv)) && get(rv) >= eff.value) return;
  applyReplace(statBlock, rv, eff);
}

// size_increment: steps the size along the ladder (clamped), and renames the size trait to match.
const SIZES = ['Tiny', 'Small', 'Medium', 'Large', 'Huge', 'Gargantuan'];
function applySizeIncrement(statBlock, rv, eff) {
  if (!isNumber(eff.value)) throw new Error(`size_increment value is not numeric: ${eff.value}`);
  if (!Number.isInteger(eff.value)) throw new Error(`size_increment value is not a whole number: ${eff.value}`);
  const cur = get(rv);
  if (typeof cur !== 'string') throw new Error('size_increment target is not a string');
  const at = SIZES.findIndex((x) => x.toLowerCase() === cur.toLowerCase());
  if (at < 0) throw new Error(`size_increment: unknown size ${cur}`);
  const next = SIZES[Math.min(SIZES.length - 1, Math.max(0, at + eff.value))];
  if (next === cur) return;
  set(rv, next);
  const traits = statBlock.creature_type?.traits;
  if (!isObject(statBlock.creature_type) || !Array.isArray(traits)) return;
  for (const t of traits) if (isObject(t) && typeof t.name === 'string' && t.name.toLowerCase() === cur.toLowerCase()) t.name = next;
}

// set_moral_axis: "it becomes evil" (3shq). The alignment's moral word becomes the value (NG→NE, N→NE), the alignment
// traits follow one per word (a word already there keeps its trait, a new one is a copy of the item) where they were,
// and creature_types swaps the old word for the new. Only "Neutral" or "<Lawful|Neutral|Chaotic> <Good|Neutral|Evil>"
// changes: "Any", no alignment (remastered creatures) or anything else stays as it is.
const MORALS = ['Good', 'Neutral', 'Evil'];
const ETHICS = ['Lawful', 'Neutral', 'Chaotic'];
function applySetMoralAxis(statBlock, rv, eff) {
  if (!MORALS.includes(eff.value)) throw new Error(`set_moral_axis value is not Good, Neutral or Evil: ${eff.value}`);
  if (!isObject(eff.item) || eff.item.name !== eff.value) throw new Error(`set_moral_axis item is not the ${eff.value} trait`);
  const cur = get(rv);
  if (typeof cur !== 'string') return;
  const words = cur.split(' ');
  const [ethic, moral] = cur === 'Neutral' ? ['Neutral', 'Neutral'] : words;
  if (words.length !== 2 && cur !== 'Neutral') return;
  if (!ETHICS.includes(ethic) || !MORALS.includes(moral) || moral === eff.value) return;
  const next = ethic === 'Neutral' && eff.value === 'Neutral' ? ['Neutral'] : [ethic, eff.value];
  set(rv, next.join(' '));
  const ct = statBlock.creature_type;
  if (!isObject(ct)) return;
  if (Array.isArray(ct.traits)) {
    const isAlignment = (t) => isObject(t) && Array.isArray(t.classes) && t.classes.includes('alignment');
    const old = ct.traits.filter(isAlignment);
    // Only the value's word is new: an ethic word with no trait of its own (an edited creature) gets none.
    const traits = next.flatMap((w) => {
      const at = old.findIndex((t) => t.name === w);
      if (at >= 0) return old.splice(at, 1);
      return w === eff.value ? [clone(eff.item)] : [];
    });
    const first = ct.traits.findIndex(isAlignment);
    const kept = ct.traits.filter((t) => !isAlignment(t));
    kept.splice(Math.max(first, 0), 0, ...traits);
    ct.traits = kept;
  }
  if (Array.isArray(ct.creature_types)) ct.creature_types = ct.creature_types.map((n) => (n === moral ? eff.value : n));
}

// replace_highest_with: the fastest entry (by value) becomes the item, at that speed; nothing if it is already of
// the item's movement type.
function applyReplaceHighestWith(rv, eff) {
  const arr = get(rv);
  if (!Array.isArray(arr)) return;
  let maxAt = -1;
  let max = -Infinity;
  arr.forEach((e, i) => { if (isObject(e) && isNumber(e.value) && e.value > max) { max = e.value; maxAt = i; } });
  const item = isObject(eff.item) ? eff.item : undefined;
  const sameType = (a, b) => typeof a.movement_type === 'string' && a.movement_type !== ''
    && typeof b.movement_type === 'string' && a.movement_type.toLowerCase() === b.movement_type.toLowerCase();
  if (maxAt < 0 || !item || sameType(arr[maxAt], item)) return;
  const next = { ...clone(item), value: max };
  if (typeof next.movement_type === 'string') next.name = `${next.movement_type} ${Math.trunc(max)} feet`;
  arr[maxAt] = next;
}

// replace_one_die: one die of a Strike's damage becomes the given type: with one die in all, a flat 1 of it is
// added; else one die comes off the first entry of 2+ dice (not already that type) as its own entry; else the last
// other-type entry changes type. Persistent and splash riders don't count.
const DICE = /^(\d+)d(\d+)([+-]\d+)?$/;
function applyReplaceOneDie(rv, eff) {
  const type = eff.value;
  if (typeof type !== 'string') throw new Error('replace_one_die: value must be a string');
  const arr = get(rv);
  if (!Array.isArray(arr) || arr.length === 0) return;
  let total = 0;
  const cands = [];
  arr.forEach((m, i) => {
    if (!isObject(m) || m.persistent === true || m.splash === true) return;
    const g = typeof m.formula === 'string' ? m.formula.match(DICE) : null;
    if (!g) return;
    total += Number(g[1]);
    if (m.damage_type === type) return;
    cands.push({ i, m, count: Number(g[1]), die: Number(g[2]), mod: g[3] ?? '' });
  });
  if (total === 0) return;
  const entry = (formula) => ({ damage_type: type, formula, subtype: 'attack_damage', type: 'stat_block_section' });
  if (total === 1) { set(rv, [...arr, entry('1')]); return; }
  const split = cands.find((c) => c.count >= 2);
  if (split) {
    split.m.formula = `${split.count - 1}d${split.die}${split.mod}`;
    set(rv, [...arr.slice(0, split.i + 1), entry(`1d${split.die}`), ...arr.slice(split.i + 1)]);
    return;
  }
  if (cands.length) cands.at(-1).m.damage_type = type;
}

// set_reach: a number lowers every Reach trait above it to it; { baseline, notable } with the Reach trait as item
// does that for melee Strikes and gives one with no Reach trait the baseline.
function applySetReach(rv, eff) {
  let baseline = 0;
  let notable;
  let reach;
  if (isNumber(eff.value)) notable = Math.trunc(eff.value);
  else if (isObject(eff.value) && isNumber(eff.value.baseline) && isNumber(eff.value.notable)) {
    if (!isObject(eff.item)) throw new Error('set_reach: baseline form requires item to be the Reach trait object');
    [baseline, notable, reach] = [Math.trunc(eff.value.baseline), Math.trunc(eff.value.notable), eff.item];
  } else throw new Error('set_reach: value must be numeric or a {baseline, notable} object');
  const attack = get(rv);
  if (!isObject(attack)) return;
  if (reach && attack.attack_type !== 'melee') return;
  const traits = Array.isArray(attack.traits) ? attack.traits : undefined;
  let found = false;
  for (const t of traits ?? []) {
    if (!isObject(t) || t.name !== 'Reach') continue;
    found = true;
    const feet = typeof t.value === 'string' ? t.value.match(/^\s*([+-]?\d+)/) : null;
    if (feet && Number(feet[1]) <= notable) continue;
    t.value = `${notable} feet`;
  }
  if (reach && !found) attack.traits = [...(traits ?? []), { ...clone(reach), value: `${baseline} feet` }];
}

// set_tradition_skill: the skill of each of the creature's spell traditions (Arcana, Nature, Occultism, Religion)
// takes the value, added if missing; a creature with no tradition is left alone, and the list made for it goes.
const TRADITION_SKILLS = { arcane: 'Arcana', primal: 'Nature', occult: 'Occultism', divine: 'Religion' };
function applySetTraditionSkill(statBlock, rv, eff) {
  const names = resolvePath(statBlock, '$.offense.offensive_actions[*].spells.spell_tradition')
    .map((t) => TRADITION_SKILLS[lowerOf(get(t)) ?? '']).filter(Boolean);
  const skills = Array.isArray(get(rv)) ? get(rv) : [];
  if (names.length === 0) {
    if (isObject(rv.parent) && skills.length === 0) delete rv.parent[rv.key];
    return;
  }
  for (const name of names) {
    const same = skills.find((x) => isObject(x) && abilityNameOf(x).toLowerCase() === name.toLowerCase());
    if (same) same.value = eff.value;
    else skills.push({ name, value: eff.value, subtype: 'skill', type: 'stat_block_section' });
  }
  set(rv, skills);
}

const OPERATIONS = {
  set_tradition_skill: applySetTraditionSkill,
  select: () => {},
  adjustment: applyAdjustment,
  add_item: (statBlock, rv, eff) => applyAddItem(rv, eff),
  add_modifier: (statBlock, rv, eff) => applyAddModifier(rv, eff),
  remove_item: (statBlock, rv, eff) => applyRemoveItem(rv, eff),
  remove_all_except: (statBlock, rv, eff) => applyRemoveAllExcept(rv, eff),
  add_strike: (statBlock, rv, eff) => applyAddStrike(rv, eff),
  replace: applyReplace,
  raise_to: applyRaiseTo,
  size_increment: applySizeIncrement,
  set_moral_axis: applySetMoralAxis,
  replace_highest_with: (statBlock, rv, eff) => applyReplaceHighestWith(rv, eff),
  replace_one_die: (statBlock, rv, eff) => applyReplaceOneDie(rv, eff),
  set_reach: (statBlock, rv, eff) => applySetReach(rv, eff),
  no_op: () => {},
  // A key with no value (absent or null) gets one; one that has a value keeps it (mot5).
  fill: (statBlock, rv, eff) => {
    if (eff.value === undefined || eff.value === null) throw new Error('fill needs a value or value_from');
    if (get(rv) === undefined || get(rv) === null) set(rv, clone(eff.value));
  },
};

// ---- value_from: "<path>", "<path> / N", "<path> | max|min|<table>_for_level", "<path> | op / N", "<path> | op ± N" ----

class ValueFromMissing extends Error {}
class ValueFromShape extends Error {}
// Go's tables for the *_for_level operators are pf2e/tables.js's (level -1 to 24); a spell attack is the DC - 8.
// dc_for_level is the DCs by Level (rules.js), clamped to -1..25. GM Core's table (p. 53) starts at 0; level -1 takes 13,
// as the printed creatures do: all 109 level -1 Recall Knowledge DCs without a rarity adjustment are 13 (the others are
// 15, 18 and 23: +2, +5, +10) (mot5; pm-521-studios, 2026-12-27).
// The level is read when the effect runs, so a template's level change comes first.
const byLevel = (row, low = -1, high = 24) => (statBlock) => {
  const level = resolveScalar(statBlock, '$.creature_type.level');
  if (level === undefined) throw new ValueFromMissing('no creature level');
  if (!isNumber(level)) throw new ValueFromShape('creature level is not numeric');
  return row(Math.max(low, Math.min(high, Math.trunc(level))));
};
const forLevel = (table, column, offset = 0) => byLevel((l) => TABLES[table].rows[l + 1][TABLES[table].columns.indexOf(column)] + offset);
const LEVEL_OPS = {
  high_for_level: forLevel('skill', 'high'),
  extreme_for_level: forLevel('skill', 'extreme'),
  high_spell_dc_for_level: forLevel('spell_dc', 'high'),
  extreme_spell_dc_for_level: forLevel('spell_dc', 'extreme'),
  moderate_spell_dc_for_level: forLevel('spell_dc', 'moderate'),
  high_spell_attack_for_level: forLevel('spell_dc', 'high', -8),
  extreme_spell_attack_for_level: forLevel('spell_dc', 'extreme', -8),
  dc_for_level: byLevel((l) => LEVEL_DCS[l + 1], -1, 25),
};
// "op + N" / "op - N" -> [op, ±N]; anything else -> [op, 0]. N is a non-negative number, and not with "/ N" (Go's splitPlus).
function splitPlus(op) {
  const space = op.indexOf(' ');
  const rest = space < 0 ? '' : op.slice(space + 1).trim();
  if (space < 0 || !/[+-]/.test(rest)) return [op, 0];
  const n = parseRHS(rest.slice(1).trim());
  if (!isNumber(n) || n < 0 || rest.includes('/') || (rest[0] !== '+' && rest[0] !== '-')) throw new Error(`invalid offset in value_from: ${op}`);
  return [op.slice(0, space), rest[0] === '-' ? -n : n];
}
function aggregate(statBlock, path, op) {
  if (LEVEL_OPS[op]) return LEVEL_OPS[op](statBlock);
  if (op !== 'max' && op !== 'min') throw new Error(`unknown value_from operator: ${op}`);
  const resolved = resolvePath(statBlock, path);
  if (resolved.length === 0) throw new ValueFromMissing(`no values at ${path}`);
  const nums = resolved.map(get).filter(isNumber);
  if (nums.length === 0) throw new ValueFromShape(`no numeric values at ${path}`);
  return (op === 'max' ? Math.max : Math.min)(...nums);
}
const toFive = (n, divisor) => Math.floor(n / divisor / 5) * 5;
function evaluateValueFrom(statBlock, expr, minimum) {
  expr = expr.trim();
  const floor = (v) => (isNumber(minimum) && v < minimum ? minimum : v);
  const divisorOf = (d) => {
    const n = parseRHS(d);
    if (!isNumber(n) || n === 0) throw new Error(`invalid divisor in value_from: ${d}`);
    return n;
  };
  const pipe = expr.lastIndexOf(' | ');
  if (pipe >= 0) {
    const path = expr.slice(0, pipe).trim();
    const [op, plus] = splitPlus(expr.slice(pipe + 3).trim());
    const slash = op.indexOf(' / ');
    if (slash >= 0) {
      const divisor = divisorOf(op.slice(slash + 3)); // as Go: a bad divisor fails before the path is looked at
      return floor(toFive(aggregate(statBlock, path, op.slice(0, slash).trim()), divisor));
    }
    return floor(aggregate(statBlock, path, op) + plus);
  }
  const slash = expr.lastIndexOf(' / ');
  if (slash >= 0) {
    const divisor = divisorOf(expr.slice(slash + 3).trim());
    const [first] = resolvePath(statBlock, expr.slice(0, slash).trim());
    if (first === undefined) throw new ValueFromMissing(`no value at ${expr}`);
    if (!isNumber(get(first))) throw new ValueFromShape(`non-numeric value at ${expr}`);
    return floor(toFive(get(first), divisor));
  }
  const [first] = resolvePath(statBlock, expr);
  if (first === undefined) throw new ValueFromMissing(expr);
  return isNumber(get(first)) ? floor(get(first)) : get(first);
}

// The effect with value_from worked out into its value, or undefined when it has nothing to apply here: the source
// is missing (with no minimum to fall back on) or the wrong shape.
function withComputedValue(statBlock, eff) {
  if (!eff.value_from) return eff;
  let computed;
  try {
    computed = evaluateValueFrom(statBlock, eff.value_from, eff.minimum);
  } catch (e) {
    if (e instanceof ValueFromMissing && isNumber(eff.minimum)) computed = eff.minimum;
    else if (e instanceof ValueFromMissing || e instanceof ValueFromShape) return undefined;
    else throw new Error(`value_from ${eff.value_from}: ${e.message}`);
  }
  if (!isObject(eff.item)) return { ...eff, value: computed };
  const item = { ...eff.item, value: computed };
  setMovementName(item, computed);
  return { ...eff, item };
}
function applyOperation(statBlock, rv, eff) {
  const op = OPERATIONS[eff.operation];
  if (!op) throw new Error(`template operation ${eff.operation} is not supported yet`);
  // A flat check's DC is fixed, not one of the creature's (1exr); its text stays with it.
  if (rv.key === 'dc' && rv.parent?.save_type === 'Flat Check') return;
  op(statBlock, rv, eff);
}
const ACCUMULATING = new Set(['add_item', 'remove_item', 'add_modifier', 'fill']);

// Where fill may write: the target's last key, there or not, on every object its parent path matches. Nothing on the
// way is made (Go's resolveFill).
function resolveFill(statBlock, target) {
  const segments = segmentsOf(target);
  const last = segments.at(-1);
  if (last === undefined || last === '$' || last.startsWith('[')) throw new Error(`fill needs a target that ends in a key, got "${target}"`);
  if (segments.length === 1) return [{ parent: statBlock, key: last, index: -1 }];
  return resolveSegments(statBlock, segments.slice(0, -1), -1).filter((p) => isObject(get(p))).map((p) => ({ parent: get(p), key: last, index: p.index }));
}
const resolveFor = (operation) => (operation === 'fill' ? resolveFill : resolvePath);

// ---- changes ----

// Effects grouped by target and operation, in first-seen order.
function groupEffects(effects) {
  const groups = new Map();
  for (const e of effects) {
    const key = `${e.target}\u0000${e.operation}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(e);
  }
  return [...groups.values()];
}

function applySingleEffect(statBlock, effect) {
  const eff = withComputedValue(statBlock, effect);
  if (eff === undefined) return;
  // add_item on a filtered target makes the missing list on every matching element, as [*] does, not only when no
  // element has one yet (761r: King Merlokrep's first spell block missed its note).
  // A [*] target goes through applyWildcardEffects instead.
  const filtered = eff.operation === 'add_item' && typeof eff.target === 'string' && makesLists(eff.target, isFilter);
  let resolved = filtered ? resolveOrCreate(statBlock, eff.target) : resolveFor(eff.operation)(statBlock, eff.target);
  if (resolved.length === 0 && (eff.operation === 'add_item' || eff.operation === 'set_tradition_skill')) resolved = resolveOrCreate(statBlock, eff.target);
  if (resolved.length === 0 && !CREATES.has(eff.operation)) warn(`${eff.operation}: ${eff.target} resolves to nothing on this creature`);
  withTextBatch(() => { for (const rv of resolved) applyOperation(statBlock, rv, eff); });
}

// A wildcard target: each element takes every effect whose conditional holds there (adding), or the first.
function applyWildcardEffects(statBlock, effects) {
  const { target, operation } = effects[0];
  let resolved = resolveFor(operation)(statBlock, target);
  if (operation === 'add_item') {
    const conditional = effects.some((e) => e.conditional && e.conditional !== 'default');
    resolved = conditional ? resolveOrCreateConditional(statBlock, target, effects) : resolveOrCreate(statBlock, target);
  }
  if (resolved.length === 0 && !CREATES.has(operation)) warn(`${operation}: ${target} resolves to nothing on this creature`);
  const accumulating = ACCUMULATING.has(operation);
  withTextBatch(() => {
    for (const rv of resolved) {
      for (const eff of effects) {
        if (!evaluateConditional(statBlock, eff.conditional, rv.index)) continue;
        const computed = withComputedValue(statBlock, eff);
        if (computed !== undefined) applyOperation(statBlock, rv, computed);
        if (!accumulating) break;
      }
    }
  });
  // A list made for the effects but left empty goes again.
  for (const rv of resolved) {
    const v = get(rv);
    if (Array.isArray(v) && v.length === 0 && isObject(rv.parent)) delete rv.parent[rv.key];
  }
}

function applyEffectGroup(statBlock, effects) {
  const { target, operation } = effects[0];
  if (target.includes('[*]')) return applyWildcardEffects(statBlock, effects);
  if (ACCUMULATING.has(operation)) {
    for (const eff of effects) if (evaluateConditional(statBlock, eff.conditional)) applySingleEffect(statBlock, eff);
    return undefined;
  }
  const first = effects.find((eff) => evaluateConditional(statBlock, eff.conditional));
  if (first) applySingleEffect(statBlock, first);
  return undefined;
}

// Go's containsWildcard counts [*] only; a filter target goes through applySingleEffect.
function applyChange(statBlock, change, pool, sections) {
  const level = statBlock.creature_type?.level;
  // A malformed remove_item fails before anything applies, even where its target resolves to nothing (c6b6).
  for (const eff of change.effects ?? []) if (isObject(eff) && eff.operation === 'remove_item') removedNames(eff);
  for (const effects of groupEffects(change.effects ?? [])) {
    if (effects[0].operation === 'add_items') {
      for (const eff of effects) {
        try {
          applyAddItems(statBlock, eff, pool, sections);
        } catch (e) {
          throw new Error(`add_items (${eff.item !== undefined ? `ability ${abilityNameOf(eff.item)}` : eff.source ?? ''}, target "${eff.target}"): ${e.message}`);
        }
      }
      continue;
    }
    if (effects[0].operation === 'select') continue;
    applyEffectGroup(statBlock, effects);
  }
  moveKnowledgeDcs(statBlock, level, statBlock.creature_type?.level);
}

// ---- add_items: a template's abilities, from its pool or its sections ----

// The pool: every change's abilities, then the template's.
const abilityPool = (rules) => [...(rules.changes ?? []).flatMap((c) => c.abilities ?? []), ...(rules.abilities ?? [])];
const CATEGORY_TARGETS = {
  special_sense: '$.senses.special_senses',
  hp_automatic: '$.defense.hitpoints[*].automatic_abilities',
  automatic: '$.defense.automatic_abilities',
  reactive: '$.defense.reactive_abilities',
  interaction: '$.interaction_abilities',
  offensive: '$.offense.offensive_actions',
};
// An ability-only template becomes one change adding each ability where its category puts it.
function targetForAbility(a) {
  const category = isObject(a) && typeof a.ability_category === 'string' ? a.ability_category : '';
  if (Object.hasOwn(CATEGORY_TARGETS, category)) return CATEGORY_TARGETS[category];
  return CATEGORY_TARGETS.automatic;
}
const synthesizeAbilitiesChange = (abilities) => ({
  change_category: 'abilities', text: '- Add the following abilities.', abilities,
  effects: abilities.map((a) => ({ operation: 'add_items', item: a, target: targetForAbility(a) })),
});

const SOURCE_NAME = /\[\?\(@\.name=='((?:[^'\\]|\\.)*)'\)\]/;
const unescapeFilter = (v) => v.replace(/\\(.)/gs, '$1');
const isSenseTarget = (target) => target.endsWith('special_senses');
// Every ability pfsrd2-data grants carries its category (in13), so a sense is one by category, never by name (u07x).
const isSenseAbility = (a) => isObject(a) && a.ability_category === 'special_sense';
function toSpecialSense(a) {
  if (!isObject(a)) return a;
  const ss = { ...clone(a), subtype: 'special_sense', type: 'stat_block_section' };
  delete ss.ability_type;
  return ss;
}
// An offensive ability goes in the wrapper real creatures use; one that is already a wrapper goes as it is.
function wrapOffensive(a) {
  if (!isObject(a) || ['ability', 'attack', 'spells', 'mythic_ability'].some((k) => Object.hasOwn(a, k))) return clone(a);
  return { name: abilityNameOf(a), ability: clone(a), offensive_action_type: 'ability', subtype: 'offensive_action', type: 'stat_block_section' };
}
const itemForTarget = (a, target) => (isSenseTarget(target) ? toSpecialSense(a) : target.endsWith('offensive_actions') ? wrapOffensive(a) : clone(a));

// The abilities an add_items effect adds, by target: its own item; the pool's by name filter; the abilities of a
// section ($.sections..., the last name filter naming it); or the whole pool, senses going to special_senses.
function collectPoolItems(eff, pool, sections) {
  if (eff.item !== undefined && eff.item !== null) return [[eff.target, [itemForTarget(eff.item, eff.target)]]];
  const source = eff.source ?? '';
  if (source === '') throw new Error('add_items effect has neither item nor source');
  if (source.startsWith('$.sections')) return [[eff.target, sectionAbilities(sections, source, eff.target)]];
  if (source.includes('[?(')) {
    const m = source.match(SOURCE_NAME);
    if (!m) throw new Error(`unparseable filter in add_items source "${source}"`);
    const want = unescapeFilter(m[1]).toLowerCase();
    const items = pool.filter((a) => abilityNameOf(a).toLowerCase() === want).map((a) => itemForTarget(a, eff.target));
    if (items.length === 0) throw new Error(`no template ability matches filter "${unescapeFilter(m[1])}"`);
    return [[eff.target, items]];
  }
  const senses = pool.filter(isSenseAbility).map(toSpecialSense);
  const rest = isSenseTarget(eff.target) ? [] : pool.filter((a) => !isSenseAbility(a)).map((a) => itemForTarget(a, eff.target));
  return [[CATEGORY_TARGETS.special_sense, senses], [eff.target, rest]].filter(([, items]) => items.length > 0);
}
function sectionAbilities(sections, source, target) {
  const filters = [...source.matchAll(new RegExp(SOURCE_NAME, 'g'))];
  if (filters.length === 0) throw new Error(`no name filter in sections source "${source}"`);
  const want = filters.at(-1)[1].toLowerCase(); // as Go: not unescaped
  const found = [];
  const walk = (nodes) => {
    for (const sec of Array.isArray(nodes) ? nodes : []) {
      if (!isObject(sec)) continue;
      if (String(sec.name ?? '<nil>').toLowerCase() === want && Array.isArray(sec.abilities)) found.push(...sec.abilities);
      walk(sec.sections);
    }
  };
  walk(sections);
  if (found.length === 0) throw new Error(`sections source "${source}" matched no abilities`);
  return found.map((a) => itemForTarget(a, target));
}
// Appends each item whose name isn't there yet to every list at target, made if missing; each list gets its own copy.
function applyAddItems(statBlock, effect, pool, sections) {
  const eff = { ...effect, target: typeof effect.target === 'string' ? effect.target : '' };
  for (const [target, items] of collectPoolItems(eff, pool, sections)) {
    // On a [*] or filter target every matching block gets the list it lacks, not only when none has one (oi7i, as 761r
    // for add_item: Orochi's body had no list, its head had one, so the body got nothing). A filter as the last segment
    // names elements, not a list to make. collectPoolItems never gives an empty list of items, so no list made here stays empty.
    const many = makesLists(target, (seg) => seg === '[*]' || isFilter(seg));
    let resolved = many ? resolveOrCreate(statBlock, target) : resolvePath(statBlock, target);
    if (resolved.length === 0) resolved = resolveOrCreate(statBlock, target);
    if (resolved.length === 0) throw new Error(`add_items target "${target}" does not resolve and cannot be created`);
    resolved.forEach((rv, i) => {
      const arr = Array.isArray(get(rv)) ? get(rv) : [];
      for (const item of i > 0 ? items.map(clone) : items) {
        const name = abilityNameOf(item);
        if (name === '' || sameItem(arr, name, item) === undefined) arr.push(item);
      }
      set(rv, arr);
    });
  }
}

// ---- the undead strip (Go's undead_strip.go) ----

// When a template makes a living creature undead, its abilities that need a living body go: a disease, an olfactory aura,
// Deep Breath and Hold Breath, and on a skeleton Swallow Whole. Abilities the template granted are kept by name
// only in that a base ability of the same name goes too, as in Go.
const traitNameOf = (t) => (typeof t === 'string' ? t : isObject(t) && typeof t.name === 'string' ? t.name : '');
const hasTrait = (traits, name) => (Array.isArray(traits) ? traits : []).some((t) => traitNameOf(t).toLowerCase() === name);
const creatureTraits = (sb) => (isObject(sb.creature_type) && Array.isArray(sb.creature_type.traits) ? sb.creature_type.traits : []);
const abilityCore = (a) => (isObject(a) ? (isObject(a.ability) ? a.ability : a) : undefined);
const abilityNameOf = (a) => (isObject(a) && typeof a.name === 'string' ? a.name : '');
const BREATH = new Set(['deep breath', 'hold breath']);
function livingBiology(a, skeleton) {
  const m = abilityCore(a);
  if (!m) return false;
  const name = abilityNameOf(m).trim().toLowerCase();
  return hasTrait(m.traits, 'disease') || (hasTrait(m.traits, 'aura') && hasTrait(m.traits, 'olfactory'))
    || BREATH.has(name) || (skeleton && name === 'swallow whole');
}
// Calls fn on every ability list, writing back its result.
function eachAbilityList(sb, fn) {
  const rewrite = (parent, key) => { if (isObject(parent) && Array.isArray(parent[key])) parent[key] = fn(parent[key]); };
  rewrite(sb.senses, 'special_senses');
  rewrite(sb.defense, 'automatic_abilities');
  rewrite(sb.defense, 'reactive_abilities');
  rewrite(sb, 'interaction_abilities');
  rewrite(sb.offense, 'offensive_actions');
  for (const hp of (isObject(sb.defense) && Array.isArray(sb.defense.hitpoints) ? sb.defense.hitpoints : [])) rewrite(hp, 'automatic_abilities');
}
const becameUndead = (base, result) => !hasTrait(creatureTraits(base), 'undead') && hasTrait(creatureTraits(result), 'undead');
function stripUndead(base, result) {
  if (!becameUndead(base, result)) return;
  // Its creature types stay (Devon, kgnp, 2026-12-27): the template adds undead, as its text says, and drops none.
  const skeleton = hasTrait(creatureTraits(result), 'skeleton');
  const gone = new Set();
  eachAbilityList(base, (arr) => {
    for (const a of arr) if (livingBiology(a, skeleton)) gone.add(abilityNameOf(abilityCore(a)).toLowerCase());
    return arr;
  });
  if (gone.size > 0) eachAbilityList(result, (arr) => arr.filter((a) => !gone.has(isObject(a) ? abilityNameOf(abilityCore(a)).toLowerCase() : '')));
}

// From schema 1.4, a special sense is an ability with ability_type special_sense.
function normalizeSenseShapes(creature, groups = []) {
  const [major, minor] = String(creature.schema_version ?? '').split('.').map(Number);
  if (!(major > 1 || (major === 1 && minor >= 4))) return;
  const values = groups.flatMap((g) => g.operations.filter((o) => o.path.includes('/special_senses')).map((o) => o.value));
  for (const senses of [creature.stat_block?.senses?.special_senses, ...values]) sensesAsAbilities(senses);
}
function sensesAsAbilities(senses) {
  for (const s of [senses, ...(Array.isArray(senses) ? senses : [])]) {
    if (isObject(s) && s.subtype === 'special_sense') {
      s.subtype = 'ability';
      s.ability_type = 'special_sense';
      delete s.ability_category;
    }
  }
}

// ---- selections: a template's choices, answered ----

// A caller's mistake in the selections (Go's ErrBadSelection): code 'bad_selection', which the rules API sends as a 400.
const badSelection = (msg) => Object.assign(new Error(`bad selection: ${msg}`), { code: 'bad_selection' });
// effectsFromOption's error, as a bad selection.
const optionEffects = (opt, target, where) => {
  try {
    return effectsFromOption(opt, target);
  } catch (e) {
    throw badSelection(`${where}: ${e.message}`);
  }
};
// An option is a bundle { effects: [...] }, one effect, or a named object with no operation, added at the target.
function effectsFromOption(opt, target) {
  if (isObject(opt) && Array.isArray(opt.effects) && opt.effects.length > 0) return opt.effects;
  if (!isObject(opt)) throw new Error('option has no operation and no name/target to add');
  if (!opt.operation) {
    if (typeof opt.name === 'string' && opt.name !== '' && target) return [{ operation: 'add_item', target, item: opt }];
    throw new Error('option has no operation and no name/target to add');
  }
  return [opt];
}
const SLOT_KEYS = ['count', 'count_text'];
const escapeFilterName = (name) => name.replaceAll('\\', '\\\\').replaceAll("'", "\\'");
const SKILL_NAME = /^[A-Za-z][A-Za-z' -]{0,60}$/;
// choose_skill: each pool ability whose text says 'the chosen skill' names the skill, in its text and its name.
function poolWithSkill(pool, skill) {
  const renames = new Map();
  const out = pool.map((a) => {
    if (!isObject(a) || typeof a.text !== 'string' || !a.text.toLowerCase().includes('the chosen skill')) return a;
    const cp = { ...clone(a), text: a.text.replace(/the chosen skill/gi, () => skill) };
    if (typeof cp.name === 'string' && cp.name !== '') {
      cp.name = `${a.name} (${skill})`;
      renames.set(a.name, cp.name);
    }
    return cp;
  });
  return [out, renames];
}
// Spell swaps: each { from, replacement_entry_id, replacement_game_id } becomes a replace of that spell, the
// replacement found with resolveSpell (an entry id or a game id → spell document) and checked against the selection's
// trait constraint and the slot. Either id is enough; the entry id is read first, then the game id (quck).
// Two or more swaps replace the original spells all at once (dlgs): each from becomes a placeholder, then each
// placeholder its spell, so A→B with B→C gives B and C, not C and C. A spell swapped twice is a bad selection.
function spellSwapEffects(statBlock, sel, swaps, resolveSpell) {
  if (sel.selection.action !== 'replace') throw badSelection(`selection does not accept spell swaps (action "${sel.selection.action ?? ''}")`);
  const constraint = typeof sel.selection.constraint === 'string' ? sel.selection.constraint : '';
  if (constraint === '') throw badSelection('selection has no trait constraint');
  if (!resolveSpell) throw badSelection('spell swaps are not supported here (no spell resolver)');
  const byName = (name) => `${sel.target}[?(@.name=='${escapeFilterName(name)}')]`;
  const seen = new Set();
  const effects = swaps.map((sw) => {
    if (!sw?.from || !(sw.replacement_entry_id || sw.replacement_game_id)) throw badSelection('spell swap requires from and replacement_entry_id or replacement_game_id');
    if (seen.has(sw.from.toLowerCase())) throw badSelection(`"${sw.from}" is swapped twice`);
    seen.add(sw.from.toLowerCase());
    const id = sw.replacement_entry_id || sw.replacement_game_id;
    const slots = [];
    for (const oa of (isObject(statBlock.offense) && Array.isArray(statBlock.offense.offensive_actions) ? statBlock.offense.offensive_actions : [])) {
      for (const l of (isObject(oa?.spells) && Array.isArray(oa.spells.spell_list) ? oa.spells.spell_list : [])) {
        for (const sp of (isObject(l) && Array.isArray(l.spells) ? l.spells : [])) {
          if (isObject(sp) && typeof sp.name === 'string' && sp.name.toLowerCase() === sw.from.toLowerCase()) {
            slots.push({ rank: isNumber(l.level) ? Math.trunc(l.level) : 0, cantrip: l.cantrips === true, entry: sp });
          }
        }
      }
    }
    if (slots.length === 0) throw badSelection(`creature has no spell "${sw.from}"`);
    if (slots.some((x) => x.rank !== slots[0].rank || x.cantrip !== slots[0].cantrip)) throw badSelection(`"${sw.from}" appears at multiple ranks on this creature; swap is ambiguous`);
    const doc = resolveSpell(id) ?? (sw.replacement_entry_id && sw.replacement_game_id ? resolveSpell(sw.replacement_game_id) : undefined);
    if (!doc) throw badSelection(`replacement spell "${id}" not found`);
    const spell = isObject(doc.spell) ? doc.spell : undefined;
    if (typeof doc.name !== 'string' || doc.name === '' || !spell) throw badSelection(`entry "${id}" is not a spell`);
    const traits = (Array.isArray(spell.traits) ? spell.traits : []).map((t) => (isObject(t) && typeof t.name === 'string' ? t.name.toLowerCase() : ''));
    if (!traits.includes(constraint.toLowerCase())) throw badSelection(`${doc.name} lacks the ${constraint} trait`);
    const cantrip = traits.includes('cantrip');
    const [slot] = slots;
    if (slot.cantrip && !cantrip) throw badSelection(`${doc.name} is not a cantrip (cantrips replace cantrips)`);
    if (!slot.cantrip && cantrip) throw badSelection(`${doc.name} is a cantrip; the replaced spell is rank ${slot.rank}`);
    if (!slot.cantrip && (!isNumber(spell.rank) || Math.trunc(spell.rank) !== slot.rank)) throw badSelection(`${doc.name} is rank ${spell.rank}, the replaced spell is rank ${slot.rank} (same rank required)`);
    const lower = doc.name.toLowerCase();
    const value = { name: lower, subtype: 'spell', type: 'stat_block_section', links: [{ name: lower, alt: lower, aonid: doc.aonid ?? null, 'game-obj': 'Spells', type: 'link' }] };
    // The filter matches a name exactly, so one replace per spelling the creature has (pwzz).
    const names = [...new Set(slots.map((x) => x.entry.name))];
    return names.map((name) => ({ operation: 'replace', target: byName(name), value, keep: SLOT_KEYS }));
  });
  if (effects.length < 2) return effects.flat();
  const held = (i) => `\u0000swap${i}`;
  return [
    ...effects.flatMap((es, i) => es.map((e) => ({ ...e, value: { name: held(i) } }))),
    ...effects.map(([e], i) => ({ ...e, target: byName(held(i)) })),
  ];
}
// Applies each answered selection (by id, c<change>/e<effect>), each effect as its own change; an unanswered one
// offered (4dqj: listed in offered) takes its default option. One not offered applies only if answered.
function applySelections(working, rules, chosen, pool, sections, resolveSpell, patches, offered, missing = []) {
  const statBlock = working.stat_block;
  const byId = new Map();
  (rules.changes ?? []).forEach((change, ci) => (change.effects ?? []).forEach((eff, ei) => {
    if (eff.operation === 'select' && isObject(eff.selection)) byId.set(`c${ci}/e${ei}`, { change, target: eff.target, selection: eff.selection });
  }));
  const answered = new Set(chosen.map((c) => c?.id));
  const all = [...chosen];
  const listed = new Set(offered.map((x) => x.id));
  for (const [id, sel] of byId) {
    const at = answered.has(id) || !listed.has(id) ? -1 : (Array.isArray(sel.selection.options) ? sel.selection.options : []).findIndex((o) => isObject(o) && o.default === true);
    if (at >= 0) all.push({ id, option_indices: [at] });
  }
  const seen = new Set();
  for (const choice of all) {
    if (seen.has(choice.id)) throw badSelection(`selection "${choice.id}" answered twice`);
    seen.add(choice.id);
    const sel = byId.get(choice.id);
    if (!sel) throw badSelection(`selection "${choice.id}" does not exist on this template`);
    const opts = Array.isArray(sel.selection.options) ? sel.selection.options : [];
    const effects = [...(Array.isArray(choice.effects) ? choice.effects : [])];
    // The option each effect came from (a2cw): only an option's removals are reported, not the client's own effects.
    const from = effects.map(() => undefined);
    const fromOption = (idx, list) => (effects.push(...list), from.push(...list.map(() => idx)));
    const indices = Array.isArray(choice.option_indices) ? choice.option_indices : [];
    let choicePool = pool;
    let renames = new Map();
    if (choice.skill) {
      const skill = String(choice.skill).trim();
      if (sel.selection.action !== 'choose_skill') throw badSelection(`selection "${choice.id}" does not take a skill`);
      if (!SKILL_NAME.test(skill)) throw badSelection(`invalid skill name "${skill}"`);
      [choicePool, renames] = poolWithSkill(pool, skill);
      if (indices.length === 0 && effects.length === 0) {
        if (opts.length === 0) throw badSelection(`selection "${choice.id}" has no options to apply`);
        if (opts.length > 1) throw badSelection(`selection "${choice.id}" has ${opts.length} options; send option_indices with the skill`);
        fromOption(0, optionEffects(opts[0], sel.target, `selection "${choice.id}"`));
      }
    }
    if (Array.isArray(choice.spell_swaps) && choice.spell_swaps.length > 0) {
      try {
        const swaps = spellSwapEffects(statBlock, sel, choice.spell_swaps, resolveSpell);
        effects.push(...swaps);
        from.push(...swaps.map(() => undefined));
      } catch (e) {
        // resolveSpell's own failure (a store down) is not the caller's: it goes on as it is.
        if (e?.code !== 'bad_selection') throw e;
        throw Object.assign(new Error(`selection "${choice.id}": ${e.message}`), { code: 'bad_selection' });
      }
    }
    if (indices.length > 0) {
      const max = isNumber(sel.selection.max) && sel.selection.max > 0 ? Math.trunc(sel.selection.max) : undefined;
      if (max !== undefined && indices.length > max) throw badSelection(`selection "${choice.id}" allows at most ${max} option(s), got ${indices.length}`);
      const picked = new Set();
      for (const idx of indices) {
        if (picked.has(idx)) throw badSelection(`selection "${choice.id}": option ${idx} chosen twice`);
        picked.add(idx);
        if (!Number.isInteger(idx) || idx < 0 || idx >= opts.length) throw badSelection(`selection "${choice.id}": option index ${idx} out of range (${opts.length} options)`);
        fromOption(idx, optionEffects(opts[idx], sel.target, `selection "${choice.id}" option ${idx}`));
      }
    }
    if (effects.length === 0) continue;
    const before = patches?.snapshot(unitsOf(effects));
    for (const [i, eff] of effects.entries()) {
      let e = eff;
      if (from[i] !== undefined && isObject(e) && e.operation === 'remove_item') {
        for (const name of removalMissing(statBlock, e)) missing.push({ selection_id: choice.id, option_index: from[i], name, target: e.target ?? '' });
      }
      if (renames.size > 0 && typeof e.source === 'string' && e.source !== '') {
        let source = e.source;
        for (const [from, to] of renames) source = source.replaceAll(`=='${from}'`, () => `=='${escapeFilterName(to)}'`);
        e = { ...e, source };
      }
      try {
        applyChange(statBlock, { change_category: sel.change.change_category, text: sel.change.text, effects: [e] }, choicePool, sections);
      } catch (err) {
        throw new Error(`apply selection "${choice.id}": ${err.message}`);
      }
    }
    if (patches?.add(before, sel.change, choice.id)) patches.applied.push(choice.id);
  }
}

// Checks every add_items, select options' included (one effect or a bundle), before anything applies: a named
// ability sent to a list other than its category's (mutant cryptids' Marrowlance); and pool abilities none names,
// counting the options, which Go's warning misses (brnt). An unfiltered source takes them all; one into
// special_senses, all senses.
function warnUnconsumed(changes, pool) {
  const names = new Set();
  let all = false;
  let senses = false;
  const note = (eff) => {
    if (!isObject(eff) || eff.operation !== 'add_items') return;
    if (eff.item !== undefined && eff.item !== null) names.add(abilityNameOf(eff.item).toLowerCase());
    else if (typeof eff.source === 'string' && eff.source !== '') {
      const m = eff.source.match(SOURCE_NAME);
      if (m) {
        const name = unescapeFilter(m[1]).toLowerCase();
        names.add(name);
        for (const a of pool.filter((x) => isObject(x) && abilityNameOf(x).toLowerCase() === name && Object.hasOwn(CATEGORY_TARGETS, x.ability_category))) {
          const home = CATEGORY_TARGETS[a.ability_category];
          if (home !== eff.target) warn(`add_items: ${abilityNameOf(a)} is ${a.ability_category} but goes to ${eff.target}, not ${home}`);
        }
      }
      else if (eff.source.includes('[?(')) return;
      else if (isSenseTarget(eff.target ?? '')) senses = true;
      else all = true;
    }
  };
  for (const c of changes) {
    for (const eff of c.effects ?? []) {
      note(eff);
      if (eff.operation === 'select' && isObject(eff.selection)) {
        for (const opt of Array.isArray(eff.selection.options) ? eff.selection.options : []) {
          (isObject(opt) && Array.isArray(opt.effects) ? opt.effects : [opt]).forEach(note);
        }
      }
    }
  }
  for (const a of all ? [] : pool) {
    const name = abilityNameOf(a);
    if (name !== '' && !names.has(name.toLowerCase()) && !(senses && isSenseAbility(a))) warn(`template ability ${name} is not added by any add_items`);
  }
}

// The creature with the template applied, as a new document. selections answer the template's choices
// ({ id, option_indices, effects, spell_swaps, skill }); resolveSpell finds a swapped-in spell by game id. warn
// (message) hears what Go leaves silent: an effect whose target is not on the creature, a pool ability nothing
// adds, a named ability sent somewhere other than its category's list.
function applyTemplate(creature, template, selections = [], options = {}) {
  return withWarn(options.warn, () => applyTemplateNow(creature, template, selections, options.resolveSpell).creature);
}

// applyTemplate's creature with the patch document pfsrd2-data-api's Go engine sends beside it (bd 055m):
// applied_patches, a group of RFC 6902 ops per change, then per answered selection, then the undead strip;
// selections, the template's choices by id; applied_selections, the ids that changed something.
// recorder is for tests.
function applyTemplateResult(creature, template, selections = [], options = {}, recorder = unitRecorder) {
  return withWarn(options.warn, () => applyTemplateNow(creature, template, selections, options.resolveSpell, recorder));
}
function withWarn(onWarn, fn) {
  const saved = warn;
  warn = onWarn ?? (() => {});
  try {
    return fn();
  } finally {
    warn = saved;
  }
}
function applyTemplateNow(creature, template, selections, resolveSpell, recorder) {
  const patches = recorder?.(creature);
  const working = patches?.working ?? clone(creature);
  const statBlock = working.stat_block;
  if (!isObject(statBlock)) throw new Error('creature has no stat_block');
  const rules = rulesOf(template);
  const saved = baseHasNoDc;
  baseHasNoDc = usesBase(rules.changes) ? !hasSaveDc(statBlock) : undefined;
  try {
    return applyRulesNow(creature, template, selections, resolveSpell, working, patches, rules);
  } finally {
    baseHasNoDc = saved;
  }
}
function applyRulesNow(creature, template, selections, resolveSpell, working, patches, rules) {
  const statBlock = working.stat_block;
  const pool = abilityPool(rules);
  const changes = (rules.changes ?? []).length === 0 && pool.length > 0 ? [synthesizeAbilitiesChange(rules.abilities ?? [])] : rules.changes ?? [];
  if ((rules.changes ?? []).length > 0) warnUnconsumed(rules.changes, pool);
  for (const change of changes) {
    const before = patches?.snapshot(unitsOf(change.effects ?? []));
    applyChange(statBlock, change, pool, template.sections);
    patches?.add(before, change);
  }
  const offered = selectionList(rules, statBlock);
  const missing = [];
  applySelections(working, rules, selections ?? [], pool, template.sections, resolveSpell, patches, offered, missing);
  if (becameUndead(creature.stat_block, statBlock)) {
    const before = patches?.snapshot(STRIP_UNITS);
    stripUndead(creature.stat_block, statBlock);
    patches?.add(before, { change_category: 'undead', text: "- Remove the base creature's abilities that need a living body." });
  }
  if (patches && !patches.complete()) {
    warn('patch document: a step changed a part of the stat block it was not expected to; recording it again in full');
    // Quietly: the first pass has already given every other warning.
    return withWarn(undefined, () => applyTemplateNow(creature, template, selections, resolveSpell, fullRecorder));
  }
  normalizeSenseShapes(working, patches?.groups);
  if (!patches) return { creature: working };
  return {
    creature: working,
    patch_doc: { applied_patches: patches.groups.length ? patches.groups : null, selections: offered, applied_selections: patches.applied, missing_removals: missing.length ? missing : null },
  };
}

// Go diffs a JSON copy of the whole creature before and after each step. In goja that is too slow (bd 055m:
// ~45 ms an apply against ~6 for applyTemplate), so unitRecorder copies and diffs only the parts of the stat
// block a step's targets reach: a unit is a section ("offense") or, in a section that is an object, one of its
// keys ("offense\0offensive_actions"). The ops come out the same, since a diff of the units with the rest left out
// is the whole diff when the rest hasn't changed. Whether it hasn't is checked: every unit's JSON is compared with
// what the recorder last saw of it (or the base creature's), at each snapshot and once at the end; if any
// differ, complete() is false and the apply is recorded again with fullRecorder. No step is given anything but
// the stat block, so the rest of the document is not checked.
const UNIT = '\u0000';
const SECTION_FORM = '\u0000object';
const STRIP_UNITS = new Set(['creature_type\0traits', 'creature_type\0creature_types', 'senses\0special_senses', 'defense\0automatic_abilities',
  'defense\0reactive_abilities', 'defense\0hitpoints', 'interaction_abilities', 'offense\0offensive_actions']);
// The units effects can change: each target's section and key, the display text an adjustment rewrites in the
// section above it, the size trait a size_increment renames, and the Recall Knowledge DCs a level change moves.
// A target of any other shape (none in pfsrd2-data) reaches the whole stat block.
function unitsOf(effects) {
  const units = new Set(['creature_type\0knowledge']);
  for (const eff of effects) {
    if (eff?.operation === 'select') continue;
    const target = eff?.target;
    if (typeof target !== 'string' || !/^\$\.[A-Za-z_]/.test(target) || target.includes('..')) return new Set(['*']);
    const [a, b] = segmentsOf(target);
    if (b === undefined || b.startsWith('[') || b === '*') units.add(a);
    else units.add(`${a}${UNIT}${b}`);
    for (const k of DISPLAY_TEXT_KEYS) units.add(`${a}${UNIT}${k}`);
    if (eff.operation === 'size_increment') units.add('creature_type\0traits');
    if (eff.operation === 'set_moral_axis') units.add('creature_type\0traits').add('creature_type\0creature_types');
  }
  return units;
}
const json = (v) => (v === undefined ? undefined : JSON.stringify(v));
const statBlockOf = (doc) => (isObject(doc.stat_block) ? doc.stat_block : {});
// A unit's JSON in a stat block; a section that is an object reads as SECTION_FORM.
function unitJSON(sb, unit) {
  const at = unit.indexOf(UNIT);
  if (at < 0) return isObject(sb[unit]) ? SECTION_FORM : json(sb[unit]);
  const section = sb[unit.slice(0, at)];
  return isObject(section) ? json(section[unit.slice(at + 1)]) : undefined;
}

// The copy of the creature to work on, made a unit at a time, and each unit's JSON as it was.
function cloneByUnits(creature) {
  const base = new Map();
  const copy = (v, unit) => {
    const s = json(v);
    if (unit !== undefined) base.set(unit, s);
    return s === undefined ? undefined : JSON.parse(s);
  };
  const working = {};
  for (const [k, v] of Object.entries(creature)) {
    if (k !== 'stat_block' || !isObject(v)) {
      if (v !== undefined) working[k] = copy(v);
      continue;
    }
    working[k] = {};
    for (const [a, section] of Object.entries(v)) {
      if (!isObject(section)) {
        if (section !== undefined) working[k][a] = copy(section, a);
        continue;
      }
      base.set(a, SECTION_FORM);
      working[k][a] = {};
      for (const [b, x] of Object.entries(section)) if (x !== undefined) working[k][a][b] = copy(x, `${a}${UNIT}${b}`);
    }
  }
  return [working, base];
}

function unitRecorder(creature) {
  const [working, base] = cloneByUnits(creature);
  const groups = [];
  const seen = new Map(); // unit -> its JSON when a step last saw it
  // The units the last add read. Nothing runs between one step's add and the next snapshot (or complete), so
  // their JSON is still seen's: they are neither read again nor checked.
  let fresh = new Set();
  let drift = false;
  const check = (unit, now) => {
    if ((seen.has(unit) ? seen.get(unit) : base.get(unit)) !== now) drift = true;
  };
  return {
    working,
    groups,
    applied: [],
    // Each section the units are in: its keys' JSON (all of them for a whole section), or its own if it is no object.
    snapshot(units) {
      const sb = statBlockOf(working);
      const sections = new Map(); // section -> null (whole) | Set of keys
      for (const unit of units.has('*') ? Object.keys(sb) : units) {
        const at = unit.indexOf(UNIT);
        const a = at < 0 ? unit : unit.slice(0, at);
        if (at < 0) sections.set(a, null);
        else if (sections.get(a) !== null) (sections.get(a) ?? sections.set(a, new Set()).get(a)).add(unit.slice(at + 1));
      }
      const snap = new Map();
      const read = (unit, v) => (fresh.has(unit) ? seen.get(unit) : json(v));
      for (const [a, keys] of sections) {
        const section = sb[a];
        check(a, isObject(section) ? SECTION_FORM : read(a, section));
        if (!isObject(section)) {
          snap.set(a, { value: read(a, section) });
          continue;
        }
        const before = new Map();
        for (const b of keys ?? Object.keys(section)) {
          before.set(b, read(`${a}${UNIT}${b}`, section[b]));
          check(`${a}${UNIT}${b}`, before.get(b));
        }
        snap.set(a, { keys: before, whole: keys === null });
      }
      return snap;
    },
    add(snap, change, selectionId) {
      const sb = statBlockOf(working);
      fresh = new Set();
      const saw = (unit, s) => {
        seen.set(unit, s);
        fresh.add(unit);
      };
      const [was, now] = [{}, {}];
      const parse = (s) => (s === undefined ? undefined : JSON.parse(s));
      for (const [a, rec] of snap) {
        const section = sb[a];
        if (rec.keys && isObject(section)) {
          [was[a], now[a]] = [{}, {}];
          for (const b of rec.whole ? new Set([...rec.keys.keys(), ...Object.keys(section)]) : rec.keys.keys()) {
            const after = json(section[b]);
            saw(`${a}${UNIT}${b}`, after);
            if (after === rec.keys.get(b)) continue; // the same JSON: no ops
            if (rec.keys.get(b) !== undefined) was[a][b] = parse(rec.keys.get(b));
            if (after !== undefined) now[a][b] = section[b];
          }
          saw(a, SECTION_FORM);
          continue;
        }
        // No object before or after: the section whole. Any object stands in for one that was (a replace or
        // remove of the section carries only the new value).
        if (rec.keys) was[a] = {};
        else if (rec.value !== undefined) was[a] = parse(rec.value);
        const after = json(section);
        if (after !== undefined) now[a] = parse(after);
        saw(a, isObject(section) ? SECTION_FORM : after);
        for (const b of rec.keys?.keys() ?? []) saw(`${a}${UNIT}${b}`, undefined);
        if (isObject(section)) for (const b of Object.keys(section)) saw(`${a}${UNIT}${b}`, json(section[b]));
      }
      return record(groups, goDiff({ stat_block: was }, { stat_block: now }, 0), change, selectionId);
    },
    complete() {
      const units = new Set([...seen.keys(), ...base.keys()]);
      const sb = statBlockOf(working);
      for (const a of Object.keys(sb)) {
        units.add(a);
        if (isObject(sb[a])) for (const b of Object.keys(sb[a])) units.add(`${a}${UNIT}${b}`);
      }
      for (const unit of units) if (!fresh.has(unit)) check(unit, unitJSON(sb, unit));
      return !drift;
    },
  };
}

// Go's way: the whole creature before and after each step. Nothing changes it between one step's add and the
// next one's snapshot, so a step's after copy is the next one's before.
function fullRecorder(creature) {
  const working = clone(creature);
  const groups = [];
  let last;
  return {
    working,
    groups,
    applied: [],
    snapshot: () => last ?? clone(working),
    add(before, change, selectionId) {
      last = clone(working);
      return record(groups, goDiff(before, last), change, selectionId);
    },
    complete: () => true,
  };
}

function record(groups, operations, change, selectionId) {
  if (operations.length === 0) return false;
  const group = { change_category: change.change_category ?? '', description: change.text ?? '' };
  if (selectionId) group.selection_id = selectionId;
  groups.push({ ...group, operations });
  return true;
}

// The template's choices, as Go lists them for the client to answer: every select effect with a selection whose
// conditional holds on the creature as the changes left it (4dqj: Air's sub-8th fly Speed is not offered at 9th).
// Its default applies only if offered; an answer to one not offered still applies, so a saved answer never becomes a
// bad selection.
function selectionList(rules, statBlock) {
  return (rules.changes ?? []).flatMap((change, ci) => (change.effects ?? []).flatMap((eff, ei) => {
    if (eff.operation !== 'select' || !isObject(eff.selection) || !evaluateConditional(statBlock, eff.conditional)) return [];
    // a2cw: an option whose removals would find nothing carries missing: [names], on a copy, so the picker can warn.
    const options = Array.isArray(eff.selection.options) ? eff.selection.options : [];
    const marked = options.map((opt) => {
      if (!isObject(opt)) return opt;
      let list;
      try {
        list = effectsFromOption(opt, eff.target);
      } catch {
        return opt;
      }
      const names = missingNames(statBlock, list);
      return names.length ? { ...opt, missing: names } : opt;
    });
    const selection = marked.some((o, i) => o !== options[i]) ? { ...eff.selection, options: marked } : eff.selection;
    const sel = { id: `c${ci}/e${ei}`, change_category: change.change_category ?? '', target: eff.target ?? '', selection };
    if (typeof eff.conditional === 'string' && eff.conditional !== '') sel.conditional = eff.conditional;
    return [sel];
  }));
}

// RFC 6902 ops the way wI2L/jsondiff v0.7.0's CompareJSON makes them with no options, which is what Go's
// patches are: object keys in byte (code point) order; arrays by index, a shorter one removed at its first gone
// index over and over before the common items are compared, a longer one appended at /-; a type change is a
// replace; and an op whose value is null has no value key (Go's omitempty).
// jsonDepth: how deep a value's JSON is compared before walking it (unitRecorder passes 0: its units differ).
function goDiff(before, after, jsonDepth = 3) {
  const ops = [];
  // A value is copied: after may be the working creature, which later steps change.
  const push = (op, path, value) => ops.push(value === null || value === undefined ? { op, path } : { op, path, value: copyOf(value) });
  const copyOf = (v) => (typeof v === 'object' ? JSON.parse(JSON.stringify(v)) : v);
  const kind = (v) => (v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v);
  // jsondiff skips an equal value. Near the top, where values are big, JSON.stringify (native in goja) finds them
  // equal faster than walking them; below, walking an equal value makes no ops either.
  const walk = (a, b, path, depth = 0) => {
    if (kind(a) !== kind(b)) return push('replace', path, b);
    if (depth < jsonDepth && typeof a === 'object' && a !== null && JSON.stringify(a) === JSON.stringify(b)) return;
    if (Array.isArray(a)) {
      const common = Math.min(a.length, b.length);
      for (let i = common; i < a.length; i++) push('remove', `${path}/${common}`);
      for (let i = 0; i < common; i++) if (a[i] !== b[i]) walk(a[i], b[i], `${path}/${i}`, depth + 1);
      for (let i = common; i < b.length; i++) push('add', `${path}/-`, b[i]);
    } else if (kind(a) === 'object') {
      // Each key's ops in any order, then the keys that made ops put in jsondiff's order: most objects have none.
      const start = ops.length;
      const made = [];
      const visit = (key) => {
        if (a[key] === b[key] && Object.hasOwn(a, key) === Object.hasOwn(b, key)) return;
        const from = ops.length;
        const p = `${path}/${key.replaceAll('~', '~0').replaceAll('/', '~1')}`;
        if (!Object.hasOwn(b, key)) push('remove', p);
        else if (!Object.hasOwn(a, key)) push('add', p, b[key]);
        else walk(a[key], b[key], p, depth + 1);
        if (ops.length > from) made.push([key, from, ops.length]);
      };
      for (const key of Object.keys(a)) visit(key);
      for (const key of Object.keys(b)) if (!Object.hasOwn(a, key)) visit(key);
      if (made.length > 1) {
        const mine = ops.slice(start);
        ops.length = start;
        for (const [, from, to] of made.sort((x, y) => byCodePoint(x[0], y[0]))) ops.push(...mine.slice(from - start, to - start));
      }
    } else if (a !== b) push('replace', path, b);
  };
  walk(before, after, '');
  return ops;
}
function byCodePoint(a, b) {
  for (let i = 0; i < a.length && i < b.length;) {
    const x = a.codePointAt(i);
    const y = b.codePointAt(i);
    if (x !== y) return x - y;
    i += x > 0xffff ? 2 : 1;
  }
  return a.length - b.length;
}

const valueAt = (doc, pointer) => pointer.split('/').slice(1)
  .map((k) => k.replaceAll('~1', '/').replaceAll('~0', '~'))
  .reduce((v, k) => (v !== null && typeof v === 'object' ? v[k] : undefined), doc);

// The template as a game object for the creature it is applied to: untyped modifiers that make every converted
// number it changes (AC, saves, Perception, skills, Strike bonuses, HP, level and the rest) resolve to what
// applyTemplate writes, so explain() names the template. A node computed from another gets only its own share:
// a Strike's 2nd and 3rd attack follow its 1st, and HP's Con x level part follows the level change, so the
// template's HP line is what is left of the change after that. What has no node (a damage entry it adds, a DC
// in an ability's text) is only in applyTemplate's document; the object's elsewhere lists those paths.
function templateObject(creature, template, selections = []) {
  const after = applyTemplate(creature, template, selections);
  const name = rulesOf(template).name ?? template.name ?? 'Template';
  const obj = { id: `pf2e:template:${template['game-id'] ?? name}`, name, type: 'template', effects: [] };
  const base = convertCreature(creature);
  const targets = Object.entries(base.nodes)
    .filter(([, n]) => n.pointer !== undefined && isNumber(valueAt(creature, n.pointer)) && isNumber(valueAt(after, n.pointer)))
    .map(([node, n]) => [node, valueAt(after, n.pointer)]);
  // A template writes the printed number, as a Lab edit does, so a floor for penalties (a Speed's 5 feet) doesn't
  // hold it up: a number it takes below its floor is set, not added to.
  const sets = targets.filter(([node, want]) => {
    const min = base.nodes[node].data?.min;
    return min !== undefined && want < Math.min(min, valueAt(creature, base.nodes[node].pointer));
  });
  const setEffects = sets.map(([target, value]) => ({ target, op: 'set', value }));
  // Each pass adds what is still missing on every node; a node fixed only through another nets to nothing.
  const share = new Map();
  for (let pass = 0; ; pass++) {
    const dag = new DAG();
    dag.load(PF2E_STACKING);
    dag.load(base, REGISTRY);
    dag.load({ ...obj, effects: [...setEffects, ...[...share].map(([target, value]) => ({ target, value }))] }, REGISTRY);
    const missing = targets.map(([node, want]) => [node, want - dag.resolve(node)]).filter(([, gap]) => gap !== 0);
    if (missing.length === 0) break;
    if (pass === 10) throw new Error(`templateObject: ${missing.map(([n]) => n).join(', ')} won't settle`);
    for (const [node, gap] of missing) share.set(node, (share.get(node) ?? 0) + gap);
  }
  obj.effects = [...setEffects, ...[...share].filter(([, value]) => value !== 0).map(([target, value]) => ({ target, value }))];
  // Where the template changed the document beyond those numbers (a damage entry it added, a DC in text).
  const modeled = new Set(targets.map(([node]) => base.nodes[node].pointer));
  obj.elsewhere = [...new Set(diff(creature, after).map((op) => op.path).filter((p) => !modeled.has(p)))];
  return obj;
}

return { applyTemplate, applyTemplateResult, unitRecorder, goDiff, templateObject };
})();
const { WEAPONS } = (() => {
// Manufactured weapons' names, lower case (pfsrd2-data weapons, unarmed attacks left out).
// Generated by tools/gen-pf2e-weapons.mjs; don't edit by hand.
const WEAPONS = new Set(["8-round magazine","adze","air repeater","aklys","alchemical bomb","alchemical crossbow","aldori dueling sword","arbalest","arquebus","arrows","asp coil","atlatl","axe musket","backpack ballista","backpack ballista bolts","backpack catapult","backpack catapult stones","barricade buster","bastard sword","battle axe","battle lute","battle saddle","bayonet","bec de corbin","big boom gun","black powder knuckle dusters","bladed diabolo","bladed gauntlet","bladed hoop","bladed scarf","bladesweeper","blowgun","blowgun darts","blunderbuss","bo staff","boarding axe","boarding pike","bola","bolts","bolts (phalanx piercer)","boomerang","bow staff","breaching pike","broadspear","butchering axe","butterfly sword","buugeng","cane pistol","capturing spetum","chain sword","chakram","chakri","clan dagger","clan pistol","claw blade","clockwork macuahuitl","club","coat pistol","combat fishing pole","combat grapnel","combat lure","composite longbow","composite shortbow","corset knife","crescent cross","crossbow","cruuk","dagger","dagger pistol","daikyu","dancer's spear","dandpatta","dart","dart umbrella","dawnsilver tree","dogslicer","donchak","double-barreled musket","double-barreled pistol","dragon mouth pistol","dragon-mouth pistol","dueling pistol","dueling spear","dwarven dorn-dergar","dwarven scattergun","dwarven war axe","dwarven waraxe","earthbreaker","elven branched spear","elven curve blade","explosive dogslicer","exquisite sword cane","exquisite sword cane sheath","falcata","falchion","fangwire","fauchard","feng huo lun","fighting fan","fighting oar","fighting stick","filcher's fork","fire lance","fire poi","firearm ammunition (10 rounds)","firearm ammunition (5 rounds)","fishing lure","flail","flingflenser","flintlock musket","flintlock pistol","flying talon","flyssa","forked bipod","frying pan","gada","gaff","gakgung","gauntlet","gauntlet bow","gill hook","gladius","glaive","gnome amalgam musket","gnome flickmace","gnome hooked hammer","greataxe","greatclub","greatpick","greatsword","griffon cane","guisarme","gun sword","halberd","halfling sling staff","hammer gun","hand adze","hand cannon","hand crossbow","harmona gun","harpoon","hatchet","heavy crossbow","hongali hornbow","hook sword","horsechopper","injection spear","javelin","jezail","jiu huan dao","juggling club","kalis","kama","karambit","katana","katar","kestros","khakkara","khakkhara","khopesh","knuckle duster","kris","kukri","kusarigama","lance","lancer","leiomano","light hammer","light mace","light pick","lion scythe","liuyedao","long air repeater","long hammer","longbow","longspear","longsword","mace","mace multipistol","machete","macuahuitl","magazine (air repeater)","magazine (long air repeater)","main-gauche","mambele","maul","maul-spade","meteor hammer","mikazuki","monkey's fist","morningstar","naginata","nightstick","nodachi","nunchaku","ogre hook","orc knuckle dagger","orc necksplitter","orc skewermaul","palstave","panabas","pantograph gauntlet","pepperbox","phalanx piercer","pick","piercing wind","piranha kiss","poi","polytool","probing cane","ranseur","rapier","rapier pistol","reinforced frame","reinforced stock","repeating crossbow","repeating crossbow magazine","repeating hand crossbow","repeating hand crossbow magazine","repeating heavy crossbow","repeating heavy crossbow magazine","rhoka sword","rope dart","rotary bow","rungu","sai","sansetsukon","sap","sawtooth saber","scimitar","scizore","scorpion whip","scourge","scythe","shauth blade","shauth lash","shears","shield bash","shield boss","shield bow","shield pistol","shield spikes","shobhad longrifle","shortbow","shortsword","shuan ji","shuriken","sickle","sickle-saber","slide pistol","sling","sling bullets","spear","spiked chain","spiked gauntlet","spiral rapier","spirit thresher","spoon gun","spray pellet","spraysling","staff","starknife","stiletto pen","sukgung","sun shot","sun sling","switchscythe","sword cane","talwar","tamchal chakram","taw launcher","tekko-kagi","temple sword","tengu gale blade","tetsubo","thorn whip","three peaked tree","three-section naginata","throwing knife","thunder sling","thundermace","tonfa","tri-bladed katar","tricky pick","trident","triggerbrand","umbrella injector","urumi","visap","wakizashi","war flail","war gavel","war javelin","war lance","war razor","warhammer","wheel blades","wheel spikes","whip","whip claw","whipstaff","wish blade","wish knife","wooden taws","wrecker","wrist launcher","zhuazhi bang","zulfikar"]);

return { WEAPONS };
})();
var Engine = { applyTemplate, applyTemplateResult, templateObject, applyOps, diff };
