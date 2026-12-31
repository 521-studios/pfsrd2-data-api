// 521-engine commit ba49b56d28043cf991580baa3959e7f1ae4679f8
// 521-engine for goja: go run . bundle <root> in 521-engine/goja wrote this; don't edit it by hand.
'use strict';
const { refsOf, build } = (() => {
// build() and refsOf() (doc 14 §5): a character's steps, replayed into a DAG over the records they pick and grant.
// Passes are structural (slots, loads, node names) and never resolve; the graph resolves once, at the end, and every
// count, pool, filter and repeat only marks. A failed resolve drops its cause and resolves again, never the build.



const CAP = 2000; // applications; a guess, to be set by measuring (doc 14 §9)
// A user-written record (doc 14 §7): a copy a step carries ({ json, lab }), or one the server named user:<lab id>.
// Any ref that carries its record as json is a user's copy, whatever its id or lab (521-Architect, #128).
// A composed item (fc82.23, content-ref.md) is homemade only if its base is: its own json is a cache the engine never reads.
const isUser = (record, ref) => (composed(ref) ? isUser(record, ref.base) : ref?.json !== undefined || ref?.lab !== undefined || (typeof record?.id === 'string' && record.id.startsWith('user:')));
const NAME = /^[a-z][a-z0-9_]*$/;
const isRef = (pick) => pick !== null && typeof pick === 'object' && !('value' in pick) && !('number' in pick);
// An entry, whatever its version (distinct); and a ref, which pins a version (refsOf fetches each version).
// A composed item (fc82.23): { base, modifications, json } as content-ref.md has it, each modification an item_effect, or
// the older { effect_game_id, … } Encounter Builder still writes. Its key is its base's and, in order, each effect's
// entry, version, grade and price_mode, never its json, ids, names or prices, so two copies of one sword are one fetch.
const isObj = (x) => x !== null && typeof x === 'object' && !Array.isArray(x);
// Only an object base with a list of modifications is composed; any other ref keys as before, so nothing here throws.
const composed = (ref) => isObj(ref) && isObj(ref.base) && Array.isArray(ref.modifications);
const effectKey = (m) => (!isObj(m) ? [JSON.stringify(m)] : m.kind === 'item_effect' && isObj(m.params)
  ? [m.params.entry_id ?? m.params.game_id, m.params.version ?? '', m.params.grade ?? '', m.params.price_mode ?? 'add',
    // What the crafter chose (fc82.28): keys sorted, so a fire suit and a cold suit are two fetches.
    ...(isObj(m.params.choices) ? [JSON.stringify(Object.keys(m.params.choices).sort().map((k) => [k, m.params.choices[k]]))] : [])]
  : [m.effect_entry_id ?? m.effect_game_id, '', m.grade ?? '', m.price_mode ?? 'add']);
// Why a composed ref can't apply, or undefined: malformed, or an element this engine doesn't support yet.
const composedFault = (ref) => {
  if (ref.modifications.length === 0) return 'malformed step';
  if (composed(ref.base) || Object.hasOwn(ref.base, 'modifications')) return 'not supported yet'; // a composed base
  const ok = (m) => isObj(m) && m.json === undefined && m.lab === undefined && (m.kind === 'item_effect'
    ? isObj(m.params) && [m.params.entry_id, m.params.game_id].some((x) => typeof x === 'string' && x !== '')
    : m.kind === undefined && [m.effect_entry_id, m.effect_game_id].some((x) => typeof x === 'string' && x !== ''));
  return ref.modifications.every(ok) ? undefined : 'not supported yet';
};
const entryOf = (ref) => (composed(ref) ? keyOf(ref) : ref.entry_id ?? ref.game_id ?? ref.id ?? JSON.stringify(ref));
// A grade (fc82.34: an equip's variant, "Alchemist's Fire (Moderate)") is its own fetch: the host merges that grade.
const keyOf = (ref) => (composed(ref) ? `${keyOf(ref.base)}+${JSON.stringify(ref.modifications.map(effectKey))}` : `${entryOf(ref)}@${ref.version ?? ''}`)
  + (typeof ref?.variant === 'string' ? `#${JSON.stringify(ref.variant)}` : '');
// An equip's item, with its grade on the ref when the step names one; undefined when the grade isn't a non-empty string.
const equipRef = (p) => (p?.variant === undefined ? p?.item : typeof p.variant === 'string' && p.variant !== '' && isObj(p.item) ? { ...p.item, variant: p.variant } : undefined);
const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const fill = (s, key, value) => (typeof s === 'string' ? s.replaceAll(key, () => value) : s);
// A record's effects with key ({pick} or {new}) filled in target, from, args, where's strings and an entry's id (fc82.2).
const filledEntry = (x, key, value) => (x === null || typeof x !== 'object' ? x : { ...x, id: fill(x.id, key, value) });
const filled = (effects, key, value) => effects.map((e) => ({
  ...e, target: fill(e.target, key, value), ...(e.from !== undefined ? { from: fill(e.from, key, value) } : {}),
  ...(e.where !== undefined ? { where: Object.fromEntries(Object.entries(e.where).map(([k, v]) => [k, fill(v, key, value)])) } : {}),
  ...(e.args !== undefined ? { args: JSON.parse(JSON.stringify(e.args), (k, v) => fill(v, key, value)) } : {}),
  ...(e.entry !== undefined ? { entry: filledEntry(e.entry, key, value) } : {}),
}));
const own = (o, k) => (o !== null && typeof o === 'object' && Object.hasOwn(o, k) ? o[k] : undefined);
// What a choice takes: a number, a value (options, effects or a list), or else a record.
const kindOf = (c) => (c.number ? 'number' : c.options || c.effects || c.from?.list !== undefined ? 'value' : 'record');
// A record's entry on a list a choice's or grant's adds names: its own (pf2e/records.js), or, for a homemade record, one with an
// id from the record's (each character a pick's value can't hold is its code, so no two ids meet), since two people's records can share a name. An entry already on a list is its own.
const entryFor = (r) => r.entry ?? (r.sources ? r : { id: `own_${String(r.id).replace(/[^a-z0-9]/g, (c) => `_${c.charCodeAt(0).toString(16)}_`)}`, name: r.name, level: r.level, traits: r.traits ?? [] });
const SKIP = Symbol('skip'); // a filter value that can't be read: not checked
// A give's record (fc82.19 c): a ref the host fetches, or { json } written in the step itself, which isn't fetched.
const inline = (r) => r !== null && typeof r === 'object' && 'json' in r && r.lab === undefined && !composed(r);
const givenRef = (s) => (isRef(s.params?.record) && !inline(s.params.record) ? s.params.record : undefined);
// Each mark's kind (fc82.19, 521-Architect): rule, a departure from the book a GM may approve (red until then); ask, a
// pick that needs the GM's say on access; fault, something wrong with the records or the build; info, nothing broken.
const KIND = {
  off_list: 'rule', off_book: 'rule', over_count: 'rule', over_pool: 'rule', over_max: 'rule', over_rank: 'rule', not_distinct: 'rule', repeated: 'rule', given: 'rule', homemade: 'rule', crossed_out: 'rule',
  superseded: 'info', already_has: 'info', nothing_new: 'info',
};
const RANK_MAX = 4; // legendary
const ASK = 'needs access, ask your GM';
// A note's subject: exactly one of { app }, { node } or { list, entry }, each a non-empty string, and its text.
const noteOn = (p) => {
  const on = p?.on;
  if (on === null || typeof on !== 'object' || typeof p.text !== 'string' || p.text === '') return undefined;
  const keys = Object.keys(on).sort().join();
  const ok = (k) => typeof on[k] === 'string' && on[k] !== '';
  return (keys === 'app' && ok('app')) || (keys === 'node' && ok('node')) || (keys === 'entry,list' && ok('list') && ok('entry')) ? on : undefined;
};
// A cross step's subject (fc82.20): { app } or { app, line }, line an effect as its record writes it, unfilled.
const crossOn = (p) => {
  const on = p?.on;
  if (on === null || typeof on !== 'object' || typeof on.app !== 'string' || on.app === '') return undefined;
  const keys = Object.keys(on).sort().join();
  return keys === 'app' || (keys === 'app,line' && on.line !== null && typeof on.line === 'object' && !Array.isArray(on.line)) ? on : undefined;
};
// JSON with every object's keys sorted, so two lines match whatever their key order.
const canon = (x) => JSON.stringify(x, (k, v) => (v !== null && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.keys(v).sort().map((n) => [n, v[n]])) : v));
const slotOf = (slot) => [slot.slice(0, slot.lastIndexOf('/')), slot.slice(slot.lastIndexOf('/') + 1)];

// Every record the build can need, for the host to fetch in one batch: the steps' picks and items, and the grants of
// the root and of every record loadRecord already has (a published record's grants ship in its overlay, doc 14 §6).
function refsOf(root, steps, loadRecord = () => undefined) {
  const refs = new Map();
  // A user record that fails checkUserRecord is skipped: build() waits on it with the errors (521-Architect, #130).
  const visit = (record, ref) => {
    if (record === null || typeof record !== 'object') return;
    if (isUser(record, ref) && !checkUserRecord(record).ok) return;
    for (const g of record.grants ?? []) {
      if (refs.has(keyOf(g.ref))) continue;
      refs.set(keyOf(g.ref), g.ref);
      visit(loadRecord(g.ref), g.ref);
    }
  };
  visit(root);
  for (const s of steps) {
    const item = s.params?.item;
    const badItem = isObj(item) && Object.hasOwn(item, 'base') && (!composed(item) || composedFault(item));
    const ref = s.kind === 'equip' ? (badItem ? undefined : equipRef(s.params)) : s.kind === 'give' ? givenRef(s)
      : isRef(s.params?.pick) && !composed(s.params.pick) ? s.params.pick : undefined;
    if (ref && !refs.has(keyOf(ref))) {
      refs.set(keyOf(ref), ref);
      visit(loadRecord(ref), ref);
    }
    // A record written in a give step isn't fetched, but what it grants is.
    if (s.kind === 'give' && inline(s.params?.record)) visit(s.params.record.json, s.params.record);
  }
  return [...refs.values()];
}

// loadRecord(ref): the record, null (no such record) or undefined (not fetched yet). options: registry (compute
// modules), lists ({ skills: [...] }: the lists a filter may name; an entry is an id, or { id, name } where the id
// alone can't give the printed name: 'mi_go' is "Mi-Go" (fc82.1)).
function build(root, steps, loadRecord, { registry, lists = {}, userCap = USER_CAPS.build, userReads = USER_CAPS.reads, userPairs = USER_CAPS.pairs, userAppends = USER_CAPS.appends } = {}) {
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
  const damages = new Set(); // every damage node, for the user appends cap (fc82.26)
  const declare = (record, path) => {
    for (const n of Object.keys(record.nodes ?? {})) nodes.add(fill(n, '{app}', path));
    for (const [n, d] of Object.entries(record.damage ?? {})) {
      damages.add(fill(n, '{app}', path));
      d.components?.forEach((_, i) => ['count', 'die', 'flat'].forEach((k) => nodes.add(`${fill(n, '{app}', path)}.${i}.${k}`)));
    }
  };
  const fetch = (ref) => {
    const record = loadRecord(ref);
    if (record === undefined) missing.set(keyOf(ref), ref);
    return record;
  };
  // from: how it came, for the character document: { how, ref, slot, via, parent, why }: how is root, picked, granted
  // or equipped; then the ref fetched, the slot or grant path, the choice or grant that brought it, the application
  // whose choice or grant it answers, and the why of the step that brought it (a grant has none: a host walks parent).
  const expansions = new Map(); // '<expansion>:<name>' -> its object
  // answers on a grant (doc 14 §2, fc82.39): { <choice id>: a value, { value, name } or { pick: '{app}/<choice id>' } },
  // the granted record's choices the grant answers itself ("Assurance with Athletics"). Each is a pick whose source is
  // the grant: it goes through tryStep as a step would, under the id <grant path>/<choice id>, but is no step.
  const promised = []; // { s, app, from? (the granting application's slot whose pick it takes) }
  const promise = (path, record, g, gpath, granted) => {
    for (const [cid, a] of Object.entries(g.answers ?? {})) {
      const slot = `${gpath}/${cid}`;
      const c = granted.choices?.find((x) => x.id === cid);
      if (!c) { mark('bad_reference', { app: gpath, slot }); continue; }
      if ((c.level ?? 0) > level) continue;
      const s = { id: slot, kind: 'choice', grant: gpath, params: { slot, pick: isObj(a) ? { value: a.value, ...(typeof a.name === 'string' ? { name: a.name } : {}) } : { value: a } } };
      if (!isObj(a) || a.pick === undefined) { promised.push({ s, app: gpath }); continue; }
      const id = /^\{app\}\/([^/]+)$/.exec(a.pick)?.[1];
      if (id === undefined) mark('bad_record', { app: gpath, message: `an answer's pick reads only {app}/<choice id>, not ${a.pick}` });
      else if (!record.choices?.some((x) => x.id === id)) mark('bad_reference', { app: gpath, slot: `${path}/${id}` });
      else promised.push({ s, app: gpath, from: `${path}/${id}` });
    }
  };
  const addApp = (path, record, at, chain = new Set(), from = {}) => {
    if (apps.size >= CAP) {
      if (!marks.some((m) => m.code === 'too_many_applications')) mark('too_many_applications', { cap: CAP, at: path });
      return false;
    }
    apps.set(path, { record, level: at, chain: new Set([...chain, record.id]), from, user: isUser(record, from.ref) });
    declare(record, path);
    // new on a record's own effect (doc 14 §2, fc82.38: a background's fixed Legal Lore): {new} is the target's segment
    // where an expansion node name has it. It runs once, shared with a pick of the same name; a target that matches none
    // of the expansion's nodes is refused (bad_record), and the effect then loads against a node that may not exist.
    for (const e of record.effects ?? []) {
      if (e?.new === undefined || typeof e.target !== 'string' || (e.level ?? 0) > level) continue;
      const x = own(root.expansions, e.new);
      const target = fill(e.target, '{app}', path);
      const name = x && Object.keys(x.nodes ?? {}).map((n) => new RegExp(`^${n.replace(/[.*+?^$()|[\]\\]/g, '\\$&').replace('{new}', '([a-z][a-z0-9_]*)')}$`).exec(target)?.[1]).find(Boolean);
      if (!name) { mark('bad_record', { app: path, message: `${target} is no node of the ${e.new} expansion` }); continue; }
      if (own(root.nodes, target)) continue;
      const key = `${e.new}:${name}`;
      if (!expansions.has(key)) {
        const nodesOf = Object.fromEntries(Object.entries(x.nodes).map(([n, d]) => [fill(n, '{new}', name), { ...d, data: { ...d.data } }]));
        expansions.set(key, { app: `root/new:${key}`, level: 0, obj: { id: root.id, nodes: nodesOf, effects: filled(x.effects ?? [], '{new}', name) }, user: apps.get(path).user });
        for (const n of Object.keys(nodesOf)) nodes.add(n);
      } else if (!apps.get(path).user) expansions.get(key).user = false;
    }
    for (const g of record.grants ?? []) {
      if ((g.level ?? 0) > level) continue;
      const gpath = `${path}/${g.id}`;
      const granted = fetch(g.ref);
      if (granted === null) mark('no_such_record', { app: gpath, ref: g.ref });
      if (!granted) continue;
      // A granted user record is checked as a picked one is; one that fails is marked and not applied.
      if (isUser(granted, g.ref)) {
        const { ok, errors } = checkUserRecord(granted);
        if (!ok) { mark('bad_record', { app: gpath, message: `not a valid user record: ${errors.join('; ')}` }); continue; }
      }
      if (apps.get(path).chain.has(granted.id)) mark('grant_loop', { app: gpath, record: granted.id });
      else if (addApp(gpath, granted, Math.max(g.level ?? 0, at), apps.get(path).chain, { how: 'granted', ref: g.ref, slot: gpath, via: typeof g.shown_while === 'string' ? { ...g, shown_while: fill(g.shown_while, '{app}', path) } : g, parent: path })) promise(path, record, g, gpath, granted);
    }
    return true;
  };
  addApp('root', root, 0, undefined, { how: 'root' });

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
  const wait = (s, reason) => status.set(s.id, { status: 'waiting', reason });
  const whyOf = (s) => (typeof s.params?.why === 'string' ? s.params.why : undefined);
  // A user record that fails checkUserRecord waits with its errors: nothing of it loads.
  const userOk = (s, record, ref) => {
    if (!isUser(record, ref)) return true;
    const { ok, errors } = checkUserRecord(record);
    if (!ok) wait(s, `not a valid user record: ${errors.join('; ')}`);
    return ok;
  };
  const tryStep = (s) => {
    const capped = () => (wait(s, 'too many applications'), false);
    if (s.kind === 'equip') {
      if (s.params?.item === null || typeof s.params?.item !== 'object') return wait(s, 'malformed step'), false;
      if (s.params.replaces !== undefined || s.params.worn !== undefined) return wait(s, 'replaces and worn are not supported yet'), false;
      if (composed(s.params.item) && composedFault(s.params.item)) return wait(s, composedFault(s.params.item)), false;
      if (Object.hasOwn(s.params.item, 'base') && !composed(s.params.item)) return wait(s, 'malformed step'), false;
      const ref = equipRef(s.params);
      if (!ref) return wait(s, 'malformed step'), false;
      const record = fetch(ref);
      if (!record) return wait(s, record === null ? 'no such record' : 'not fetched'), false;
      // A record the host merged for a grade it doesn't print says why (fc82.34).
      if (typeof record.waits === 'string') return wait(s, record.waits), false;
      if (!userOk(s, record, ref)) return false;
      return addApp(s.id, record, 1, undefined, { how: 'equipped', ref, why: whyOf(s) }) || capped();
    }
    if (s.kind === 'give') {
      // { level?, why?, record }: a record put on the character without a slot. Its application is the step id.
      const { record: r, level: at = 1 } = s.params ?? {};
      if (r === null || typeof r !== 'object' || !Number.isInteger(at) || at < 1) return wait(s, 'malformed step'), false;
      if (at > level) return wait(s, `given at level ${at}, above the character's ${level}`), false;
      let record;
      if (inline(r)) {
        const { ok, errors } = checkUserRecord(r.json);
        if (!ok) return wait(s, `not a valid user record: ${errors.join('; ')}`), false;
        record = { ...r.json, id: `user:give:${s.id}`, json: r.json };
      } else {
        record = fetch(r);
        if (!record) return wait(s, record === null ? 'no such record' : 'not fetched'), false;
        if (!userOk(s, record, r)) return false;
      }
      // A weapon, armor or shield is carried: an equip step, so it's gear and its Strikes show (521-engine, fc82.19).
      if (['weapon', 'armor', 'shield'].includes(record.type)) return wait(s, 'use equip'), false;
      return addApp(s.id, record, at, undefined, { how: 'given', ref: inline(r) ? undefined : r, why: whyOf(s) }) || capped();
    }
    // A note (fc82.19, labs.md §3): text about an application, a number or a list entry. It changes nothing; its subject is
    // checked once the build is done, and a note whose subject is gone waits like any step.
    if (s.kind === 'note') return noteOn(s.params) ? true : (wait(s, 'malformed step'), false);
    // A cross (fc82.20) changes nothing in the replay: what it crosses out is settled after the passes, from the steps.
    if (s.kind === 'cross') return crossOn(s.params) ? true : (wait(s, 'malformed step'), false);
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
      if (composed(pick)) return wait(s, 'a composed item goes in an equip step'), false;
      const record = fetch(pick);
      if (!record) return wait(s, record === null ? 'no such record' : 'not fetched'), false;
      if (!userOk(s, record, pick)) return false;
      return addApp(s.id, record, at, undefined, { how: 'picked', ref: pick, slot, via: choice, parent: path, why: whyOf(s) }) || capped();
    }
    if (typeof pick.value !== 'string' || !NAME.test(pick.value)) return wait(s, 'not a valid name'), false;
    // An entry a pick adds takes the list's printed name, or its option's, if it has one (fc82.1).
    // An option may carry its own effects, after the choice's (fc82.39): Canny Acumen's saves and Perception.
    const chosen = choice.options?.find((o) => o?.id === pick.value);
    const named = (choice.from?.list !== undefined ? listed(choice.from.list, pick.value)?.name : undefined) ?? chosen?.name;
    const asWritten = [...(choice.effects ?? []), ...(chosen?.effects ?? [])];
    const effects = filled(asWritten, '{pick}', pick.value).map((e) => (typeof named === 'string' && e.op !== 'remove' && e.entry?.id === pick.value && e.entry.name === undefined
      ? { ...e, entry: { ...e.entry, name: named } } : e));
    // A target, or a from, that doesn't exist waits: a record that adds it may still arrive. Under new, the root's
    // expansion makes the target, once, unless the root itself declares it: so whether it runs depends on the root
    // alone, never on which other record has applied (a record declaring the node shares it, §1). A wildcard the record
    // wrote may reach nothing yet (every weapon's Strike, fc82.39); one in a pick's value is no wildcard.
    const x = choice.new === undefined ? undefined : own(root.expansions, choice.new);
    let expansion;
    for (const [i, e] of effects.entries()) {
      if (e.from !== undefined && !nodes.has(e.from)) return wait(s, `no node ${e.from}`), false;
      const made = x && !own(root.nodes, e.target) && Object.keys(x.nodes ?? {}).some((n) => fill(n, '{new}', pick.value) === e.target);
      if (made) expansion = `${choice.new}:${pick.value}`;
      else if (!nodes.has(e.target) && !(asWritten[i].target?.includes('*') && !pick.value.includes('*'))) return wait(s, `no node ${e.target}`), false;
    }
    if (expansion && !expansions.has(expansion)) {
      const nodesOf = Object.fromEntries(Object.entries(x.nodes).map(([n, d]) => [fill(n, '{new}', pick.value), { ...d, data: { ...d.data } }]));
      expansions.set(expansion, { app: `root/new:${expansion}`, level: 0, obj: { id: root.id, nodes: nodesOf, effects: filled(x.effects ?? [], '{new}', pick.value) }, user: app.user });
      for (const n of Object.keys(nodesOf)) nodes.add(n);
    }
    // An expansion counts toward the user caps only if every pick that makes it is a user record's: a published pick
    // of the same Lore clears the flag, whichever came first (521-Architect, #129).
    if (expansion && !app.user) expansions.get(expansion).user = false;
    // data.label: the name of the pick with the smallest step id, one that carries a name first (an increase on a Lore
    // may give only its id), so stored order doesn't matter.
    const ex = expansion && expansions.get(expansion);
    const by = `${typeof pick.name === 'string' && pick.name !== '' ? 0 : 1}${s.id}`;
    if (ex && !(ex.by < by)) {
      ex.by = by;
      for (const d of Object.values(ex.obj.nodes)) d.data.label = pick.name || pick.value;
    }
    picks.push({ step: s, slot, choice, app: path, value: pick.value, level: at, effects, ...(typeof named === 'string' ? { name: named } : {}) });
    return true;
  };
  const superseded = (s) => s.kind === 'choice' && s.params?.slot === 'root/level' && levelSteps.includes(s) && s !== top;
  let waiting = on.filter((s) => !superseded(s));
  for (const s of on) if (!waiting.includes(s)) status.set(s.id, { status: 'applied' });
  // Once nothing more applies, the grants' answers: one that takes a pick takes the smallest step id's, the one that
  // counts. What an answer makes (a Lore) may let a step apply, so the passes go on until neither moves.
  const pass = () => {
    for (let progress = true, any = false; ; progress = false) {
      waiting = waiting.filter((s) => {
        if (!tryStep(s)) return true;
        status.set(s.id, { status: 'applied' });
        progress = any = true;
        return false;
      });
      if (!progress) return any;
    }
  };
  const kept = []; // the answers applied, as steps
  // A grant's answer has its place before anyone's pick, so it's the person's that is extra.
  const grantFirst = (a, b) => (b.grant !== undefined) - (a.grant !== undefined) || cmp(a.id, b.id);
  // The fixed answers first: what they make may let a smaller step id apply before an answer reads that slot.
  const answer = () => answerAll(promised.filter((p) => p.from === undefined)) || answerAll(promised.filter((p) => p.from !== undefined));
  const answerAll = (some) => some.filter((p) => !kept.includes(p.s)).filter(({ s, from }) => {
    if (from !== undefined) {
      const source = [...on, ...kept].filter((x) => x.kind === 'choice' && x.params?.slot === from && status.get(x.id).status === 'applied').sort(grantFirst)[0];
      if (!source) return false;
      const { value, name } = source.params.pick;
      s.params.pick = { value, ...(name !== undefined ? { name } : {}) };
    }
    if (!tryStep(s)) return false;
    status.set(s.id, { status: 'applied' });
    kept.push(s);
    return true;
  }).length > 0;
  do pass(); while (answer());
  // An answer that could never apply (a value no node takes) is the record's fault; one whose pick isn't made yet waits.
  const pending = new Map(); // slot -> answers still to come from the granting slot
  for (const { s, app, from } of promised) {
    if (kept.includes(s)) continue;
    if (from !== undefined && s.params.pick.value === undefined) pending.set(s.params.slot, 1);
    else mark('bad_reference', { app, slot: s.params.slot, reason: status.get(s.id).reason });
  }

  // repeated: every copy of a record past what its `repeatable` allows, in load order (level, then path): true is
  // any number, a number that many copies (fc82.39: "up to three times"), anything else one.
  // A record a grant gives with shown_while waits for the graph: hidden, the grant is no copy (fc82.54: a Warpriest's Deadly
  // Simplicity, when the favored weapon is martial).
  const shy = new Set([...apps.values()].filter((a) => typeof a.from.via?.shown_while === 'string').map((a) => a.record.id));
  // Equipped items aren't counted: owning two daggers isn't a rules problem.
  // Nor are prepared spells, since one can fill two slots, or spells learned at a rank: Fear at 1st and at 3rd are two, and adds (below) marks the same one twice.
  const equipped = new Set(on.filter((s) => s.kind === 'equip').map((s) => s.id));
  const markCopies = (counts) => {
    const copies = new Map();
    for (const [path, a] of [...apps].filter(([, a]) => counts(a)).sort(([p, a], [q, b]) => a.level - b.level || cmp(p, q))) {
      if (!equipped.has(path) && a.from.via?.adds?.rank === undefined && !a.from.via?.prepares) copies.set(a.record.id, [...(copies.get(a.record.id) ?? []), path]);
    }
    for (const [record, [first, ...rest]] of copies) {
      const r = apps.get(first).record.repeatable;
      for (const path of rest.slice(r === true ? Infinity : Number.isInteger(r) && r > 1 ? r - 1 : 0)) mark('repeated', { app: path, record, first });
    }
  };
  markCopies((a) => !shy.has(a.record.id));

  // Crossed out (fc82.20, labs.md §5): an application that was granted, picked or given, whole or one line of its record.
  // The application stays, with its choices, answers and grants; only its own effects stop counting, before the user
  // caps are counted. Lines on its own {app} nodes stay when it's crossed out whole, so a crossed-out claw's Strike
  // doesn't print +0. Of two steps on one subject the smallest step id counts; the other is superseded.
  const crossed = new Map(); // app -> { whole?, lines: Set of effect indices }
  const crossings = []; // { step, app, line?, effects? }, by step id
  const subjects = new Map();
  const pickSteps = new Set(picks.map((p) => p.step.id));
  for (const s of on.filter((x) => x.kind === 'cross' && status.get(x.id)?.status === 'applied').sort((a, b) => cmp(a.id, b.id))) {
    const { app, line } = s.params.on;
    const a = apps.get(app);
    const why = app === 'root' || app.startsWith('root/new:') ? "the rules' own arithmetic can't be crossed out"
      : kept.some((s) => s.id === app) ? 'an answer a grant gives: cross out the feat' : pickSteps.has(app) ? 'a value pick: change the pick' : a?.from.how === 'equipped' ? 'turn off its equip step'
        : a === undefined || a.from.how === 'root' ? 'nothing to cross out' : undefined;
    if (why) { wait(s, why); continue; }
    const effects = line === undefined ? undefined : (a.record.effects ?? []).flatMap((e, i) => (canon(e) === canon(line) ? [i] : []));
    if (effects?.length === 0) { wait(s, 'nothing to cross out'); continue; }
    const key = `${app}\u0000${line === undefined ? '' : canon(line)}`;
    if (subjects.has(key)) { mark('superseded', { step: s.id, on: { ...s.params.on }, by: subjects.get(key) }); continue; }
    subjects.set(key, s.id);
    const c = crossed.get(app) ?? { lines: new Set() };
    if (effects) effects.forEach((i) => c.lines.add(i));
    else c.whole = true;
    crossed.set(app, c);
    crossings.push({ step: s.id, app, ...(line !== undefined ? { line, effects } : {}) });
    mark('crossed_out', { step: s.id, app, ...(effects ? { effects } : {}) });
  }
  const crossedOut = (app, record) => {
    const c = crossed.get(app);
    if (!c) return undefined;
    return new Set((record.effects ?? []).flatMap((e, i) => (c.lines.has(i) || (c.whole && !(typeof e?.target === 'string' && e.target.includes('{app}'))) ? [i] : [])));
  };

  // An effect with taken_by: N counts only if its application or pick came by level N (fc82.39: training from before the
  // class, on a feat that can also be taken later).
  const inForce = (e, at) => (e.level ?? 0) <= level && (e.taken_by === undefined || at <= e.taken_by);
  // Load in a fixed order: by level, then by application path (doc 14 §5, step 5). A global node a second
  // application declares is shared; a different base or data marks node_conflict.
  // unless: '<choice id>' (fc82.42): the effect stops counting once a pick of that choice of its record's applies, unless that's
  // crossed out whole. A muse's spell, swapped for another.
  const swapped = new Set([...apps].flatMap(([p, { from }]) => (from.parent !== undefined && from.via?.id !== undefined && !crossed.get(p)?.whole ? [`${from.parent}/${from.via.id}`] : [])));
  // if_listed: { list, id, category } (fc82.54): the effect counts only if the host's list has that id with one of those
  // categories (a deity's favored weapon that is simple). A list the host didn't give, or one without the id, is a line.
  const unlisted = new Map(); // app -> its lines
  const listedAs = (app, c) => {
    const entry = listed(c.list, c.id);
    if (typeof entry?.category === 'string') return c.category.includes(entry.category.toLowerCase());
    unlisted.set(app, [...new Set([...(unlisted.get(app) ?? []), `The host's ${c.list} list has no category for ${c.id}, so what depends on it isn't on the sheet`])]);
    return false;
  };
  const outOf = (app, record) => {
    const gone = (record.effects ?? []).flatMap((e, i) => ((e?.unless !== undefined && swapped.has(`${app}/${e.unless}`)) || (e?.if_listed !== undefined && !listedAs(app, e.if_listed)) ? [i] : []));
    return gone.length ? new Set([...gone, ...(crossedOut(app, record) ?? [])]) : crossedOut(app, record);
  };
  // adds (fc82.42): a choice or grant that puts its record on a list, a spell in a spellbook; { list, rank } for one learned at a
  // rank (a repertoire's), or its 'own', which its id then has. A copy of one already there, another printing included (its entry has the
  // same id), or of one a record's own effect gives, is marked repeated and adds nothing: the first one's entry stays.
  const added = new Map(); // app -> its record with that entry
  const has = new Map(); // list and entry id -> the first app that adds it
  const adding = [...apps].filter(([p, a]) => a.from.via?.adds !== undefined && !crossed.get(p)?.whole)
    .sort(([p, a], [q, b]) => (a.from.via.daily === true) - (b.from.via.daily === true) || a.level - b.level || cmp(p, q)); // a day's pick after the lasting ones
  const addsTo = ({ adds }) => (adds === Object(adds) ? adds : { list: adds });
  const onto = new Set(adding.map(([, a]) => addsTo(a.from.via).list));
  if (onto.size) for (const [path, { record, level: at }] of [...apps].sort(([p], [q]) => cmp(p, q))) {
    const out = outOf(path, record);
    (record.effects ?? []).forEach((e, i) => {
      const key = `${e?.target}\u0000${e?.entry?.id}`;
      if (e?.op === 'add' && onto.has(e.target) && e.entry && inForce(e, at) && !out?.has(i) && !has.has(key)) has.set(key, path);
    });
  }
  for (const [path, { record, from }] of adding) {
    const { list, rank: at, unranked } = addsTo(from.via);
    const e = entryFor(record);
    // 'own': the spell's own rank; one with the trait unranked names (a cantrip) keeps its plain id.
    const rank = at !== 'own' ? at : [e.traits].flat().includes(unranked) ? undefined : e.level;
    const entry = { ...e, ...(rank === undefined ? {} : { id: `${e.id}_${rank}`, level: rank, own_level: e.level }), ref: from.ref };
    const key = `${list}\u0000${entry.id}`;
    if (!has.has(key)) {
      has.set(key, path);
      added.set(path, { ...record, effects: [...(record.effects ?? []), { target: list, op: 'add', entry }] });
    } else if (!marks.some((m) => m.code === 'repeated' && m.app === path)) mark('repeated', { app: path, record: record.id, first: has.get(key) });
  }
  const unsorted = [
    ...[...apps].map(([path, { record, level: at, user }]) => ({ app: path, level: at, obj: added.get(path) ?? record, user, crossed: outOf(path, record) })),
    ...expansions.values(),
    ...picks.map((p) => ({ app: p.step.id, level: p.level, obj: { id: apps.get(p.app).record.id, effects: p.effects }, user: apps.get(p.app).user,
      // Nobody can change a grant's answer, so it goes when what it answers is crossed out whole; a person's pick stays (fc82.39).
      ...(p.step.grant !== undefined && crossed.get(p.app)?.whole ? { crossed: new Set(p.effects.map((_, i) => i)) } : {}) })),
  ];
  // User effects across the build (doc 14 §7), under four caps: effects; effects that read (a from), whose chains and
  // cycles cost the most; effect-node pairs once wildcards are matched, counted without building them (521-Architect);
  // and appended damage components, one per damage node an append reaches (fc82.26).
  // Counted in application path order, so by step id whatever the stored order. From the record that would pass a cap
  // on, each loads none of its effects and is marked: the newest go.
  const caps = { effects: userCap, reads: userReads, pairs: userPairs, appends: userAppends };
  const used = { effects: 0, reads: 0, pairs: 0, appends: 0 };
  // The names a wildcard target reaches, worked out once per target; each name is split once, kept by its length.
  const matcher = (names) => {
    let bySize;
    const matched = new Map();
    return (t) => {
      if (!matched.has(t)) {
        if (!bySize) {
          bySize = new Map();
          for (const name of names) {
            const have = name.split('.');
            bySize.has(have.length) ? bySize.get(have.length).push([name, have]) : bySize.set(have.length, [[name, have]]);
          }
        }
        const want = t.split('.');
        matched.set(t, (bySize.get(want.length) ?? []).filter(([, have]) => want.every((w, k) => (w === '*' ? have[k] !== '' : w === have[k]))).map(([name]) => name));
      }
      return matched.get(t);
    };
  };
  const wild = (t) => typeof t === 'string' && t.includes('*');
  const damagesOf = matcher(damages);
  const reachDamage = (t) => (wild(t) ? damagesOf(t).length : 1);
  // Lines can target the count, die and flat an append makes (<damage>.<record id>@<app>.count), so a wildcard that
  // reaches them counts them as pairs, from published appends and user ones alike (521-Architect on #133: 100 user
  // appends and wildcard lines on them stayed under every cap and ran Node out of memory).
  const pairNames = new Set(nodes);
  // The numbers a crossed-out append would have made: a line on one is left without its number on purpose, so it isn't
  // marked bad_reference (521-Architect, fc82.20).
  const orphans = new Set();
  const live = (o) => (o.obj.effects ?? []).filter((_, i) => !o.crossed?.has(i));
  for (const o of unsorted) {
    (o.obj.effects ?? []).forEach((e, i) => {
      if (e?.op !== 'append') return;
      const t = fill(e.target, '{app}', o.app);
      const to = o.crossed?.has(i) ? orphans : pairNames;
      for (const d of wild(t) ? damagesOf(t) : damages.has(t) ? [t] : []) for (const k of ['count', 'die', 'flat']) to.add(`${d}.${appendSegment(`${o.obj.id}@${o.app}`, e.id)}.${k}`);
    });
  }
  const pairsOf = matcher(pairNames);
  const reach = (t) => (wild(t) ? pairsOf(t).length : 1);
  let over = false;
  for (const o of unsorted.filter((x) => x.user).sort((a, b) => cmp(a.app, b.app))) {
    const effects = live(o);
    const cost = { effects: effects.length, reads: effects.filter((e) => e.from !== undefined).length, pairs: effects.reduce((n, e) => n + reach(fill(e.target, '{app}', o.app)), 0),
      appends: effects.reduce((n, e) => n + (e.op === 'append' ? reachDamage(fill(e.target, '{app}', o.app)) : 0), 0) };
    const limit = over ? used.limit : Object.keys(caps).find((k) => used[k] + cost[k] > caps[k]);
    if (limit) {
      over = true;
      used.limit = limit;
      mark('too_many_user_effects', { app: o.app, limit, cap: caps[limit] });
      o.obj = { ...o.obj, effects: [] };
    } else for (const k of Object.keys(caps)) used[k] += cost[k];
  }
  // User records load after every published one, so a node both declare is always the published record's (a user
  // record can't take over a published node's base or data, only add effects to it).
  const objects = unsorted.sort((a, b) => (a.user === true) - (b.user === true) || a.level - b.level || cmp(a.app, b.app))
    .map(({ app, level: at, obj, user, crossed: out }) => {
      // Effects above the character's level don't count yet, nor crossed-out ones, nor one its record came too late for
      // (taken_by); index keeps each one's place in its
      // record (§5).
      const index = (obj.effects ?? []).flatMap((e, i) => (inForce(e, at) && !out?.has(i) ? [i] : []));
      return { app, level: at, obj: { ...obj, effects: index.map((i) => obj.effects[i]) }, index, user };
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
  // A user effect whose target names nothing in the build is marked and does nothing; the rest of its record applies.
  // (A published record's is the overlay's mistake, caught by its own tests.)
  const numbers = new Set(graph.names());
  const unread = [];
  const known = new Set([...numbers, ...graph.lists(), ...graph.damages()]);
  for (const o of objects) {
    if (!o.user || o.bad) continue;
    o.obj.effects.forEach((e, i) => {
      const t = fill(e.target, '{app}', o.app);
      if (typeof t === 'string' && !t.includes('*') && !known.has(t) && !orphans.has(t)) mark('bad_reference', { app: o.app, effect: o.index[i], node: t });
      // A from that names no number node is dropped here, all at once, not one resolve at a time (fc82.19).
      const f = fill(e.from, '{app}', o.app);
      if (typeof f === 'string' && !numbers.has(f)) {
        unread.push([`${o.obj.id}@${o.app}`, i]);
        if (!orphans.has(f)) mark('bad_reference', { app: o.app, effect: o.index[i], node: f });
      }
    });
  }
  graph.removeEffects(unread);
  // Cycles (fc82.19): one mark per application, with the first path found as an example.
  const cycles = new Map(); // app -> { path, effects }
  const cycled = (o, effect, path) => {
    if (!cycles.has(o.app)) cycles.set(o.app, { path, effects: new Set() });
    cycles.get(o.app).effects.add(o.index[effect]);
  };
  const names = [...graph.names(), ...graph.lists()].sort(); // a list's instead reads another list (fc82.2)
  for (let from = 0; from < names.length;) {
    const failures = [];
    const taken = new Set();
    let first = names.length;
    // A node on a cycle found this round finds the same cycle again: skip it. The next round starts at first, before
    // every skipped node, so each is resolved again then (521-Architect: a 50-node loop was found 50 times).
    const looped = new Set();
    for (let i = from; i < names.length; i++) {
      if (looped.has(names[i])) continue;
      try {
        graph.resolve(names[i]);
      } catch (e) {
        if (e.code !== 'cycle' && e.code !== 'missing_node') throw e;
        if (e.code === 'cycle') e.path.forEach((n) => looped.add(n));
        const culprits = e.code === 'cycle' ? e.sources : [e.by];
        const keys = culprits.map((c) => `${c.source}#${c.effect}`);
        if (keys.some((k) => taken.has(k))) continue;
        keys.forEach((k) => taken.add(k));
        failures.push([e, culprits]);
        first = Math.min(first, i);
      }
    }
    const drop = [];
    for (const [e, culprits] of failures) {
      // A cycle with a user effect in it drops the user effects on it, and every other user effect that reads from a
      // node on its path into another: so a homemade "Strength from AC" never takes the real Dexterity out of AC, and
      // 2,000 user cycles through one node go in one round, not one a round (521-Architect). Published records have no
      // cycles among themselves; one that does drops the effects the cycle names.
      let dropped = false;
      if (e.code === 'cycle' && culprits.some((c) => owner.get(c.source)?.user)) {
        const on = new Set(e.path);
        for (const n of on) {
          for (const m of graph.effectsOn(n)) {
            const o = owner.get(m.source);
            if (!o?.user || m.from === undefined || !on.has(m.from)) continue;
            drop.push([m.source, m.effect]);
            cycled(o, m.effect, e.path);
            dropped = true;
          }
        }
        // Each user effect named in the cycle is one of those, so this always drops; the check keeps the loop finite
        // should that ever not hold.
        if (dropped) continue;
      }
      for (const { source, effect } of culprits) {
        const o = owner.get(source);
        drop.push([source, effect]);
        if (e.code === 'cycle') cycled(o, effect, e.path);
        else if (!orphans.has(e.node)) mark('bad_reference', { app: o.app, effect: o.index[effect], node: e.node });
      }
    }
    graph.removeEffects(drop);
    from = first;
  }
  // Every node resolves now, so whether a grant is hidden can be read (a homemade cycle on unarmed.fist would throw before).
  const hidden = ({ from: { via } }) => typeof via?.shown_while === 'string' && !(numbers.has(via.shown_while) && graph.resolve(via.shown_while) > 0);
  markCopies((a) => shy.has(a.record.id) && !hidden(a));
  for (const [app, { path, effects }] of [...cycles].sort(([a], [b]) => cmp(a, b))) mark('cycle', { app, effects: [...effects].sort((a, b) => a - b), path });
  const values = graph.resolveAll();

  // The end check (doc 14 §5, step 6): counts, pools, filters, distinct. A count, pool or filter that reads a node
  // the build doesn't have marks its choice bad_reference and isn't checked.
  const applied = (s) => status.get(s.id).status === 'applied';
  const answers = new Map(); // slot -> applied steps, in stored order
  for (const s of [...on, ...kept]) if (s.kind === 'choice' && applied(s) && s.params.slot !== 'root/level') answers.set(s.params.slot, [...(answers.get(s.params.slot) ?? []), s]);
  const reported = new Set();
  const nodeLists = new Map(); // list node -> its entries by id, read once
  // fixed: '<words>' on a record's rank effect (fc82.42, Bardic Lore): no pick may raise that rank; one that does is marked with them.
  const fixed = new Map([...apps].flatMap(([p, { record }]) => (crossed.get(p)?.whole ? [] : (record.effects ?? []).filter((e) => typeof e?.fixed === 'string').map((e) => [e.target, e.fixed]))));
  // where: { slot } or, for a pool, { slots } (every choice that names it).
  const read = (where, node) => {
    if (Object.hasOwn(values, node)) return values[node];
    const key = `${JSON.stringify(where)}\u0000${node}`;
    if (!reported.has(key)) mark('bad_reference', { ...where, node });
    reported.add(key);
    return undefined;
  };
  // null: no limit (Learn a Spell, fc82.42).
  const countOf = (slot, c) => (c === undefined ? 1 : c === null ? undefined : typeof c === 'number' ? c : (() => {
    const v = read({ slot }, c?.node);
    return v === undefined ? undefined : Math.max(c.min ?? 0, v + (c.plus ?? 0));
  })());
  const slots = [...apps].flatMap(([path, { record }]) => (record.choices ?? []).filter((c) => (c.level ?? 0) <= level).map((c) => [`${path}/${c.id}`, choiceAt(path, c)]));
  const pools = new Map(); // pool node -> applied steps across its choices
  const counts = new Map();
  // distinct: true is one slot's own; a string is a group, every choice with that string across the build (fc82.45:
  // "each time, choose a different skill"). The answer of a feat crossed out whole isn't in it, and no answer is marked.
  const groupOf = (slot, c) => (typeof c.distinct === 'string' ? `group ${c.distinct}` : c.distinct ? slot : undefined);
  const groups = new Map(); // group -> its applied picks
  const repeats = new Set(); // the steps marked not_distinct
  for (const [slot, c] of slots) {
    // Of picks past a count, a pool or a distinct value, the smallest step ids are kept and the rest marked: the most
    // recent picks are the extra ones (Devon, labs.md §5), whatever the stored order (fc82.4).
    const got = [...(answers.get(slot) ?? [])].sort(grantFirst);
    const raw = c.pool !== undefined && c.count === undefined ? Infinity : countOf(slot, c.count);
    const count = raw === undefined || Number.isNaN(raw) ? undefined : Math.max(0, raw);
    counts.set(slot, count);
    if (count !== undefined) for (const s of got.slice(count)) mark('over_count', { step: s.id, slot, count });
    if (c.pool !== undefined) pools.set(c.pool, { slots: [...(pools.get(c.pool)?.slots ?? []), slot], got: [...(pools.get(c.pool)?.got ?? []), ...got] });
    const group = groupOf(slot, c);
    if (group !== undefined) groups.set(group, [...(groups.get(group) ?? []), ...got.filter((s) => !(s.grant !== undefined && crossed.get(s.grant)?.whole))]);
    // Print gives the answer, so it isn't checked against the list (a granted Lore on Assurance).
    for (const s of got) {
      if (s.grant !== undefined) continue;
      const why = offList(c, s.params.pick, slot);
      if (why) mark('off_list', { step: s.id, slot, ...why });
    }
  }
  for (const all of groups.values()) {
    const first = new Map(); // value or entry -> the step that has it
    for (const s of all.sort(grantFirst)) {
      const { pick, slot } = s.params;
      const v = 'value' in pick ? `value:${pick.value}` : entryOf(pick);
      if (!first.has(v)) first.set(v, s.id);
      else if (s.grant === undefined) {
        repeats.add(s.id);
        mark('not_distinct', { step: s.id, slot, by: first.get(v) });
      }
    }
  }
  // A value pick that gives only ranks something else already gives (fc82.44) is marked nothing_new, and stays applied:
  // the character would have the same without it. The newest pick is tried first, against what's left, so of two alike
  // one is marked, whatever the stored order. A rank gives nothing if the rank before its level, increases included, or
  // another grant at its level is as high. A not_distinct pick has its mark already.
  const sourceOf = (p) => `${apps.get(p.app).record.id}@${p.step.id}`;
  const spare = new Set(picks.filter((p) => repeats.has(p.step.id)).map(sourceOf));
  const rankBefore = (lines, base, at) => [...new Set(lines.map((m) => m.level ?? 0))].filter((l) => l < at).sort((a, b) => a - b)
    .reduce((rank, l) => {
      const here = lines.filter((m) => (m.level ?? 0) === l);
      return Math.max(rank, ...here.filter((m) => m.op === 'rank').map((m) => m.value)) + here.filter((m) => m.op === 'increase').length;
    }, base);
  const rankLines = new Map(); // node -> its base and rank lines, read once however many picks share it
  const linesOf = (node) => {
    if (!rankLines.has(node)) {
      const { base, modifiers } = graph.explain(node);
      rankLines.set(node, { base, lines: modifiers.filter((m) => m.op === 'rank' || m.op === 'increase') });
    }
    return rankLines.get(node);
  };
  for (const p of picks.filter((x) => x.step.grant === undefined && !repeats.has(x.step.id)).sort((a, b) => cmp(b.step.id, a.step.id))) {
    const live = p.effects.filter((e) => inForce(e, p.level));
    if (!live.length || !live.every((e) => e.op === 'rank' && Object.hasOwn(values, e.target))) continue;
    const me = sourceOf(p);
    const by = new Set();
    const given = (node) => {
      const { base, lines } = linesOf(node);
      const mine = lines.filter((m) => m.source === me);
      const others = lines.filter((m) => m.source !== me && !spare.has(m.source) && (!m.temporary || mine.every((x) => x.temporary)));
      return mine.length > 0 && mine.every((m) => {
        // A temporary rank gives nothing if the lasting rank, whatever its level, or another temporary one is as high.
        const at = m.temporary ? Infinity : m.level ?? 0;
        // by: the first grant as high on its own, else every line before it, which together are.
        const enough = others.filter((o) => o.op === 'rank' && (o.level ?? 0) <= at && o.value >= m.value).sort((a, b) => (a.level ?? 0) - (b.level ?? 0) || cmp(a.source, b.source))[0];
        if (enough) return by.add(enough.source), true;
        others.filter((o) => (o.level ?? 0) < at).forEach((o) => by.add(o.source));
        return rankBefore(others.filter((o) => !o.temporary), base, at) >= m.value;
      });
    };
    if (![...new Set(live.map((e) => e.target))].every(given)) continue;
    spare.add(me);
    mark('nothing_new', { step: p.step.id, slot: p.slot, by: [...by].sort() });
  }
  // Increases (fc82.48), each at its pick's own level. At one level they count in step id order, after a record's own, so
  // the newest is marked. A temporary rank doesn't count. A pick whose every increase is on a rank already legendary is
  // nothing_new. over_rank: a choice's rank_levels is the lowest level its increases may reach a rank at ({ 3: 7, 4: 15 }).
  const stepOf = new Map(picks.map((p) => [sourceOf(p), p.step.id]));
  for (const p of picks.filter((x) => x.step.grant === undefined).sort((a, b) => cmp(a.step.id, b.step.id))) {
    const live = p.effects.filter((e) => inForce(e, p.level));
    if (!live.some((e) => e.op === 'increase')) continue;
    const me = sourceOf(p);
    const by = new Set();
    let raises = live.some((e) => e.op !== 'increase');
    for (const node of new Set(live.filter((e) => e.op === 'increase').map((e) => e.target))) {
      const { base, lines } = Object.hasOwn(values, node) ? linesOf(node) : { lines: [] };
      if (!lines.some((m) => m.source === me)) { raises = true; continue; }
      const before = lines.filter((m) => m.source !== me && !m.temporary && (m.level ?? 0) <= p.level && (m.op === 'rank' || (m.level ?? 0) < p.level || !(stepOf.get(m.source) > p.step.id)));
      const had = rankBefore(before, base, p.level + 1);
      if (had >= RANK_MAX) { before.forEach((m) => by.add(m.source)); continue; }
      raises = true;
      const rank = had + lines.filter((m) => m.source === me && m.op === 'increase').length;
      const needs = p.choice.rank_levels?.[rank];
      if (p.level < needs) mark('over_rank', { step: p.step.id, slot: p.slot, node, rank, needs });
    }
    if (!raises) mark('nothing_new', { step: p.step.id, slot: p.slot, by: [...by].sort() });
  }
  // Lists (fc82.2): what the character holds, for the Lab to hide; a pick that adds what a grant or an earlier pick
  // (smaller step id) already gave is marked already_has, and stays applied. A second pick of one value in one distinct
  // group is that group's not_distinct, so it isn't marked again (decided by value, never by which pick not_distinct
  // marked). Two sources giving an entry's field differently mark list_conflict,
  // except its aonid: two editions of one spell have one each, and both are print's.
  const held = {};
  const pickOf = new Map(picks.filter((p) => p.step.grant === undefined).map((p) => [`${apps.get(p.app).record.id}@${p.step.id}`, p]));
  const twice = (p, q) => p.value === q.value && groupOf(p.slot, p.choice) !== undefined && groupOf(p.slot, p.choice) === groupOf(q.slot, q.choice);
  for (const list of graph.lists().sort()) {
    const { resolved, conflicts } = graph.explain(list);
    held[list] = resolved;
    for (const c of conflicts ?? []) if (c.field !== 'aonid') mark('list_conflict', { list, id: c.id, field: c.field, app: owner.get(c.source)?.app });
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
    const ordered = [...got].sort(grantFirst);
    for (const s of ordered.slice(Math.max(0, size))) mark('over_pool', { step: s.id, slot: s.params.slot, pool, size });
    left.set(pool, size - ordered.length);
  }

  // The number a when tests: a temporary rank can't be a prerequisite, except for a pick that is daily too.
  function lasting(c, node, slot) {
    const at = read({ slot }, node);
    return at === undefined || c.daily ? at : graph.explain(node).lasting ?? at;
  }
  // A list a filter names: the host's, or a list node's entries (the spells a class has learned), by id.
  function entryOn(l, id) {
    if (own(lists, l) !== undefined) return listed(l, id);
    if (!nodeLists.has(l)) nodeLists.set(l, new Map(graph.lists().includes(l) ? graph.explain(l).resolved.map((e) => [e.id, e]) : []));
    return nodeLists.get(l).get(id);
  }
  function offList(c, pick, slot) {
    if ('value' in pick) {
      // new (beside a list) and made (fc82.45) let a value the build made as that kind stand beside the list or options:
      // a Lore in a choice of skills. new makes one; made only takes one something else made.
      const kind = c.new ?? c.made;
      const x = own(root.expansions, kind);
      for (const e of c.effects ?? []) {
        const why = ['rank', 'increase'].includes(e?.op) && typeof e.target === 'string' ? fixed.get(fill(e.target, '{pick}', pick.value)) : undefined;
        if (why) return { reason: why };
      }
      const listless = c.from?.list === undefined || entryOn(c.from.list, pick.value) === undefined;
      const made = x !== undefined && listless && expansions.has(`${kind}:${pick.value}`);
      const beside = made && (c.made !== undefined || !c.options);
      if (c.from?.list !== undefined && listless && !beside) return { reason: `not on list ${c.from.list}` };
      // A choice that makes a new one (a Lore the player names) doesn't offer what the rules already have: Athletics.
      if (c.new !== undefined && !c.options && !c.from && Object.keys(x?.nodes ?? {}).some((n) => own(root.nodes, fill(n, '{new}', pick.value)))) return { reason: `not a new ${c.new}` };
      // The expansion says how its names end, so a misspelt skill isn't taken for a Lore.
      if (beside && x.names && !pick.value.endsWith(x.names.end)) return { reason: x.names.text };
      // access (fc82.6): print offers these and "any other … to which you have access", which is the GM's call.
      if (c.options && !(beside && c.made !== undefined && !c.options.some((o) => (o?.id ?? o) === pick.value))) {
        const opt = c.options.find((o) => (typeof o === 'string' ? o : o?.id) === pick.value);
        if (opt === undefined) {
          // A value off a list whose options carry the effects has none of them, so the mark says it counts for nothing.
          const nothing = !c.effects?.length && c.options.some((o) => o?.effects);
          return { reason: `${c.access ? ASK : 'not in options'}${nothing ? '; it changes nothing' : ''}` };
        }
        // An option { id, when: { node, min?, max? } } is on the list while the node is within the inclusive range
        // (fc82.6.1); access doesn't reach it. A missing node is bad_reference, and the when isn't checked.
        const w = typeof opt === 'object' ? opt.when : undefined;
        const at = w ? lasting(c, w.node, slot) : undefined;
        if (at !== undefined && ((w.min !== undefined && at < w.min) || (w.max !== undefined && at > w.max))) return { reason: typeof w.off === 'string' ? w.off : 'not in options' }; // off: the mark's words for a person
      }
      // The choice's own when (fc82.45), its node filled with the pick: "a skill you're trained in".
      if (c.when) {
        const { min, max } = c.when;
        const node = fill(c.when.node, '{pick}', pick.value);
        const at = lasting(c, node, slot);
        if (at !== undefined && min !== undefined && at < min) return { reason: `needs ${node} at ${min} or more` };
        if (at !== undefined && max !== undefined && at > max) return { reason: `needs ${node} at ${max} or less` };
      }
      // The filter's other fields read the entry: a prepared spell's level and traits.
      const { list: _, ...rest } = c.from ?? {};
      return !listless && Object.keys(rest).length ? filterFails(rest, entryOn(c.from.list, pick.value), slot) : undefined;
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
    let off;
    let ask;
    // A homemade filter or list entry may hold anything here, and never throws.
    const traits = Array.isArray(record.traits) ? record.traits : [];
    for (const [k, want] of Object.entries(f ?? {})) {
      if (k === 'any') {
        // One branch holding is enough. If none does and one only needs the GM's say, so does this (fc82.54), once the rest holds.
        const fails = Array.isArray(want) ? want.map((g) => filterFails(g, record, slot)) : undefined;
        if (fails?.every(Boolean)) {
          ask = fails.find((x) => x.ask);
          if (!ask) return { reason: 'no filter in any holds' };
        }
      } else if (k === 'type') {
        const t = v(want);
        if (t !== SKIP && record.type !== t) return { reason: `type is not ${t}` };
      } else if (k === 'traits') {
        const need = (Array.isArray(want) ? want : [want]).map((t) => v(t)).filter((t) => t !== SKIP);
        const lacks = need.filter((t) => !traits.includes(t));
        if (lacks.length) return { reason: `lacks traits ${lacks.join(', ')}` };
      } else if (k === 'not_traits') {
        const has = [want].flat().filter((t) => traits.includes(t));
        if (has.length) return { reason: `has traits ${has.join(', ')}` };
      } else if (k === 'on_list') {
        // The record's entry, or this entry, is on that list too (fc82.42: a school's curriculum).
        // One that isn't is the GM's call, once everything else holds: below, with access.
        // only: true, the list is print's whole offer, so one that isn't on it breaks the rule. A renamed spell's other
        // edition is on it too, by the link its record has (fc82.54).
        // { list, off } gives the mark's words for a person ("not in your school's curriculum"); a bare list name is named.
        const l = want?.list ?? want;
        if (!graph.lists().includes(l)) read({ slot }, l);
        else if (!entryOn(l, entryFor(record).id) && !(record.alternate !== undefined && graph.explain(l).resolved.some((e) => e.aonid === record.alternate))) {
          off = typeof want?.off === 'string' ? want.off : `not on list ${l}`;
          if (want?.only === true) return { reason: off };
        }
      } else if (k === 'not_on_list') {
        // { list, off }: that list has no entry for it from another choice, at any rank (Esoteric Polymath's spell of the day).
        const id = entryFor(record).id;
        const there = graph.lists().includes(want?.list) ? graph.explain(want.list).resolved : read({ slot }, want?.list) ?? [];
        const others = there.length ? there.filter((e) => String(e.id).replace(/_\d+$/, '') === id && e.sources.some((s) => apps.get(owner.get(s)?.app)?.from.slot !== slot)) : [];
        if (others.length) return { reason: typeof want.off === 'string' ? want.off : `on list ${want.list}` };
      } else if (k === 'access') {
        continue; // last, below
      } else if (k === 'any_trait') {
        // { list, empty? }: the record has a trait one of the list's entries names (fc82.6, ancestry.feat_traits).
        const ids = graph.lists().includes(want?.list) ? graph.explain(want.list).resolved.map((e) => e.id) : undefined;
        if (ids === undefined) { read({ slot }, want?.list); continue; }
        // empty: what to say while the list is empty, in the system's words.
        if (!ids.length) return { reason: typeof want.empty === 'string' ? want.empty : `${want.list} is empty` };
        if (!ids.some((t) => traits.includes(t))) return { reason: `has no trait of ${want.list}` };
      } else if (k === 'names') {
        // One of these printed names (fc82.38: "Assurance or Quick Repair", a background's feat choice).
        if (!Array.isArray(want) || !want.includes(record.name)) return { reason: `not ${Array.isArray(want) ? want.join(' or ') : 'a listed name'}` };
      } else if (k === 'ancestry') {
        // A heritage of the given ancestry, or a versatile one, which names none (fc82.6).
        const a = v(want);
        if (a !== SKIP && record.ancestry !== undefined && record.ancestry !== a) return { reason: `a heritage of ${record.ancestry}, not ${a}` };
      } else if (k === 'class' || k === 'kind') {
        // A subclass record's own class and kind (fc82.41: the Rogue's rackets).
        if (record[k] !== want) return { reason: `${k} is not ${want}` };
      } else if (k === 'level') {
        const l = record.level ?? 0;
        const [min, max] = [v(want?.min, true), v(want?.max, true)];
        if ((min !== undefined && min !== SKIP && l < min) || (max !== undefined && max !== SKIP && l > max)) return { reason: `level ${l} is outside ${JSON.stringify(want)}` };
      } else return { reason: `unknown filter field ${k}` };
    }
    if (off !== undefined) return { reason: `${off}, ask your GM`, ask: true };
    // access: traits that need the GM's say (uncommon, rare), once everything else holds.
    const rare = [f?.access ?? []].flat().filter((t) => traits.includes(t));
    return rare.length ? { reason: `${ASK}: ${rare.join(', ')}`, ask: true } : ask;
  }

  // A node whose data.max the build exceeds (fc82.15: two suits of armor, armor.worn max 1) is marked, not refused: the
  // GM may allow it, and the numbers stay as the effects give them.
  const maxed = new Set();
  for (const [path, { record }] of apps) {
    for (const [name, decl] of Object.entries(record.nodes ?? {})) {
      const max = decl?.data?.max;
      const node = fill(name, '{app}', path);
      if (Number.isFinite(max) && !maxed.has(node) && Object.hasOwn(values, node) && values[node] > max) {
        maxed.add(node);
        // apps: the applications whose effects reach the node (the two suits of armor), each a part a GM may approve.
        const by = [...new Set(graph.effectsOn(node).map((m) => owner.get(m.source)?.app).filter((a) => a !== undefined))].sort();
        mark('over_max', { node, max, value: values[node], apps: by });
      }
    }
  }

  // Notes: each applied one whose subject is here, by step id; one whose subject is gone waits.
  const listNames = new Set(graph.lists());
  const notes = [];
  for (const s of [...on].filter((x) => x.kind === 'note' && status.get(x.id)?.status === 'applied').sort((a, b) => cmp(a.id, b.id))) {
    const { app, node, list, entry } = s.params.on;
    const gone = app !== undefined ? !apps.has(app) && `no application ${app}`
      : node !== undefined ? !Object.hasOwn(values, node) && !graph.damages().includes(node) && `no number ${node}`
        : (!listNames.has(list) || !graph.resolve(list).some((e) => e.id === entry)) && `no entry ${entry} in ${list}`;
    if (gone) wait(s, gone);
    else notes.push({ step: s.id, on: { ...s.params.on }, text: s.params.text });
  }

  // Not in the book (fc82.19 c, Devon: red until a GM approves it): a give of a published or shipped record is given; a
  // user-written record, however it came, is homemade, one mark for its application (what it grants is under it).
  for (const [path, { from, user }] of [...apps].sort(([p], [q]) => cmp(p, q))) {
    if (user && from.how !== 'granted') mark('homemade', { app: path });
    else if (from.how === 'given') mark('given', { app: path });
  }
  // A printed record's own rule breaks (fc82.28, 521-Architect): { id, node, text } each, an off_book mark that reddens only
  // its node. Its id carries the answer, so an approval lapses when the answer changes. A user record can't declare them
  // (checkUserRecord refuses the field); it's homemade already.
  for (const [path, { record, user }] of [...apps].sort(([p], [q]) => cmp(p, q))) {
    if (user || !Array.isArray(record.breaks)) continue;
    // Equipment can't be crossed out (a cross waits: turn off its equip step), so a break always still counts.
    for (const b of record.breaks) if (isObj(b) && typeof b.id === 'string' && typeof b.node === 'string') mark('off_book', { app: path, id: b.id, node: b.node, ...(typeof b.text === 'string' ? { text: b.text } : {}) });
  }
  // Every mark names its kind; one about a step, or a step's application, carries the step's why.
  const byId = new Map(steps.map((s) => [s.id, s]));
  for (const m of marks) {
    m.kind = m.code === 'off_list' && (m.ask || m.reason.startsWith(ASK)) ? 'ask' : KIND[m.code] ?? 'fault';
    delete m.ask; // its kind says it
    const why = whyOf(byId.get(m.step ?? m.app) ?? {});
    if (why !== undefined) m.why = why;
  }

  // Open: each slot that exists with fewer answers than its count, and with some of its pool left.
  const open = [
    ...(top ? [] : ['root/level']),
    // An optional choice (fc82.6: alternate boosts, voluntary flaws) is never waiting on an answer.
    ...slots.filter(([slot, c]) => slot !== 'root/level' && !c.optional && (answers.get(slot)?.length ?? 0) + (pending.get(slot) ?? 0) < (counts.get(slot) ?? 0)
      && (c.pool === undefined || (left.get(c.pool) ?? 0) > 0)).map(([slot]) => slot),
  ];

  return {
    status: missing.size ? 'unfinished' : 'done',
    missing: [...missing.values()],
    graph,
    level,
    // user: a person's own record (doc 14 §7), whose json is theirs, not print's (fc82.31).
    applications: [...apps].map(([path, { record, level: at, from, user }]) => ({ path, record, level: at,
      ...Object.fromEntries(Object.entries(from).filter(([, v]) => v !== undefined)), ...(user ? { user: true } : {}) })),
    // Each application's printed rules its record leaves out (doc 14 §6), for a host to show beside the character.
    not_encoded: [...apps].map(([path, { record }]) => ({ app: path, record: record.id, rules: [...(Array.isArray(record.not_encoded) ? record.not_encoded : []), ...(unlisted.get(path) ?? [])] })).filter((x) => x.rules.length),
    // One a grant answered (fc82.39) has the grant's path in place of a step.
    picks: picks.map((p) => ({ ...(p.step.grant !== undefined ? { grant: p.step.grant } : { step: p.step.id }), slot: p.slot, value: p.value, ...(p.name ?? p.step.params.pick.name ? { name: p.name ?? p.step.params.pick.name } : {}), level: p.level, choice: p.choice })),
    steps: steps.map((s) => ({ id: s.id, ...status.get(s.id) })),
    marks,
    notes,
    // Each cross step that counts (fc82.20), by step id: { step, app, line?, effects? }.
    crossed: crossings,
    open,
    // The open slots whose pick is meant to change daily (daily: true, fc82.13): listed, but a host doesn't count them as
    // unfinished.
    daily: open.filter((slot) => slots.find(([s]) => s === slot)?.[1].daily === true),
    held,
  };
}

return { refsOf, build };
})();
const { damageFormula, appendSegment, switchKey, DAG } = (() => {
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
// The renderer, for a host writing a formula from count, die and flat (the character document's notes, fc82.21).
const damageFormula = render;
const copy = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const overlaps = (p, q) => p === q || p.startsWith(`${q}/`) || q.startsWith(`${p}/`);

const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const fail = (code, message, fields) => Object.assign(new Error(message), { code, ...fields });
// An appended component's segment in its numbers' names (fc82.25): its source, and #<id> when the append has one, so
// one record can append twice to one damage (<damage>.<source>#cold.count).
const appendSegment = (source, id) => (id === undefined ? source : `${source}#${id}`);
// A switch (fc82.21): a line's against or situation label, trimmed and ignoring case, and which of the two it is, so a
// person's "Undead" and a rune's "undead" share one, while "vs. in forests" and "in forests" stay two.
const keyOf = (m) => (m.against === undefined ? undefined : `${m.situation ? 'situation' : 'against'}:${m.against.trim().toLowerCase()}`);
// A key as a host passes it: { against: label } or { situation: label }.
const switchKey = (k) => {
  const [field, label, ...rest] = isObject(k) ? Object.entries(k).flat() : [];
  if (!['against', 'situation'].includes(field) || typeof label !== 'string' || label.trim() === '' || rest.length) {
    throw new Error(`a switch is { against: label } or { situation: label }, got ${JSON.stringify(k)}`);
  }
  return keyOf({ against: label, situation: field === 'situation' });
};
// A keyed line's or component's switch as parts() and switches() give it: { against } or { situation }, as written.
const keyFields = (m) => (m.against === undefined ? {} : m.situation ? { situation: m.against } : { against: m.against });
// Whether a line or appended component counts: it has no key, or its key is on.
const counts = (m, memo) => m.against === undefined || !!memo.on?.has(keyOf(m));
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
  #view = null; // the latest view's { id, memo } (fc82.21), stale with #resolved: play() toggles one at a time
  #resolved = null; // the explain memo resolve(), resolveAll() and applyTo() share, until the graph changes. Sound because a
  // compute module is a function of the graph alone (doc 06): nothing outside the graph can change a value.

  // Every change to nodes, damage, modifiers or rules goes through here first.
  #changed() {
    this.#byTarget = null;
    this.#resolved = null;
    this.#view = null;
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

  // With nothing on, a view reads the graph's own memo, so it equals today's result exactly.
  #memo(on) {
    if (!on?.size) return (this.#resolved ??= new Map());
    const id = JSON.stringify([...on].sort());
    if (this.#view?.id !== id) this.#view = { id, memo: Object.assign(new Map(), { on }) };
    return this.#view.memo;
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

  // The damage nodes' names (an append's target), for build()'s check of user targets (fc82.19).
  damages() {
    return [...this.#damage.keys()];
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
  // owner: the source that declared it (load()'s), which switches() names for a declared component's switch.
  addDamage(name, { pointer, components }, owner) {
    this.#changed();
    if (this.#damage.has(name) || this.#nodes.has(name) || this.#lists.has(name)) throw new Error(`damage ${name} already exists`);
    // No pointer: a host places it and reads it through explain() (a character's Strikes, doc 14 §1).
    if (pointer !== undefined) this.#checkPointer(`damage ${name}`, pointer);
    const saved = new Map(this.#nodes);
    const nodes = [];
    try {
      const keys = [];
      const parts = components.map((c, i) => {
        if (c.passthrough) return keys.push({}), { passthrough: true };
        // against or situation (fc82.23: a rune's "1d6 persistent vitality to undead"): a declared component may carry
        // a switch as an appended one does; it counts only while the switch is on.
        // needs (fc82.41): a node; at 0 the component isn't there: marked absent, no formula and no switch, whatever adds to it.
        const { count, die, flat, against, situation, needs, ...data } = c;
        if (typeof data.type !== 'string') throw new Error(`damage ${name} component ${i} needs a type`);
        const label = situation ?? against;
        if ((against !== undefined && situation !== undefined) || (label !== undefined && (typeof label !== 'string' || label.trim() === ''))) {
          throw new Error(`damage ${name} component ${i}: against or situation, one non-empty label`);
        }
        // A placed damage is written into the host's list, which can't show a component that's off.
        if (label !== undefined && pointer !== undefined) throw new Error(`damage ${name} component ${i}: a component with a switch needs a damage with no pointer`);
        if (needs !== undefined && (typeof needs !== 'string' || pointer !== undefined)) throw new Error(`damage ${name} component ${i}: needs is a node, on a damage with no pointer`);
        keys.push({ ...(label === undefined ? {} : { against: label, ...(situation !== undefined ? { situation: true } : {}) }), ...(needs !== undefined ? { needs } : {}) });
        Object.entries({ count, die, flat }).forEach(([k, base]) => {
          this.#setNode(`${name}.${i}.${k}`, { base, data });
          nodes.push(`${name}.${i}.${k}`);
        });
        return copy(data);
      });
      this.#damage.set(name, { pointer, components: parts, keys, owner, nodes, appended: [], appendedNodes: [] });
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
      for (const { source, id, value, against, situation } of this.#appends.filter((a) => matches(a.target, name))) {
        const seg = appendSegment(source, id);
        if (appended.some((a) => a.seg === seg)) throw new Error(`damage ${name}: ${seg} appends to it twice`);
        const { count, die, flat = 0, ...data } = value;
        const bases = { count, die, flat };
        for (const k of Object.keys(bases)) {
          const n = `${name}.${seg}.${k}`;
          if (this.#nodes.has(n) && !rec.appendedNodes.includes(n)) throw new Error(`damage ${name}: node ${n} already exists`);
        }
        appended.push({ source, id, seg, data, bases, key: { ...(against !== undefined ? { against } : {}), ...(situation ? { situation } : {}) } });
      }
      return [name, rec, appended];
    });
    for (const [name, rec, appended] of plan) {
      rec.appendedNodes.forEach((n) => this.#nodes.delete(n));
      const appendedNodes = [];
      for (const { seg, data, bases } of appended) {
        for (const [k, base] of Object.entries(bases)) {
          this.#setNode(`${name}.${seg}.${k}`, { base, data });
          appendedNodes.push(`${name}.${seg}.${k}`);
        }
      }
      this.#damage.set(name, { ...rec, appended: appended.map(({ source, id, seg, data, key }) => ({ source, id, seg, data: copy(data), key })), appendedNodes });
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
  // situation: a label like against, for a place or a moment rather than a foe ('in forests'), printed as written with no
  // "vs." (fc82.19). It works as against does, and an effect has one or the other.
  addModifier({ source, target, op = 'add', value, from, compute, module, args, bonus_type, where, against: vs, situation, level, effect, entry, instead, id, temporary }) {
    this.#changed();
    if (situation !== undefined && vs !== undefined) throw new Error(`modifier ${source} on ${target}: against or situation, not both`);
    const against = situation ?? vs;
    const situated = situation === undefined ? undefined : true;
    if (typeof source !== 'string') throw new Error(`modifier source must be a string, got ${source}`);
    if (typeof target !== 'string' || target === '') throw new Error(`modifier ${source} target must be a non-empty string, got ${target}`);
    // temporary (fc82.39): a rank until your next daily preparations. It counts, but as a floor under the finished rank.
    if (temporary !== undefined && (temporary !== true || op !== 'rank')) throw new Error(`modifier ${source} on ${target}: temporary is true, on op rank`);
    if (entry !== undefined || instead !== undefined) return this.#addEntry({ source, target, op, value, from, compute, bonus_type, against, level, effect, entry, instead, where });
    if (this.#lists.has(target) || op === 'remove') throw new Error(`modifier ${source} on ${target}: a list takes only an add with an entry`);
    if (!['add', 'set', 'append', ...RANK_OPS].includes(op)) throw new Error(`modifier ${source} on ${target}: op ${op} is not supported`);
    if (level !== undefined && !(Number.isInteger(level) && level >= 0)) throw new Error(`modifier ${source} on ${target}: level must be a whole number, 0 or more`);
    if (effect !== undefined && !(Number.isInteger(effect) && effect >= 0)) throw new Error(`modifier ${source} on ${target}: effect must be an index, 0 or more`);
    if (args !== undefined && !(isObject(args) && typeof compute === 'function')) throw new Error(`modifier ${source} on ${target}: args must be an object, with a compute`);
    if (op === 'append') {
      if (level !== undefined) throw new Error(`modifier ${source} on ${target}: append takes only a value`);
      return this.#addAppend({ source, target, value, from, compute, bonus_type, where, against, situation: situated, id });
    }
    if (id !== undefined) throw new Error(`modifier ${source} on ${target}: only an append takes an id`);
    const node = this.#nodes.get(target);
    if (RANK_OPS.includes(op)) {
      const ok = op === 'rank' ? Number.isInteger(value) && value >= 0 && value <= LEGENDARY : value === undefined;
      if (!ok || [from, compute, bonus_type, where, against].some((v) => v !== undefined)) {
        throw new Error(`modifier ${source} on ${target}: ${op === 'rank' ? `rank takes only a value from 0 to ${LEGENDARY}` : 'increase takes no value'}, and a level`);
      }
      if (node && !isRank(node)) throw new Error(`modifier ${source} on ${target}: op ${op} needs a rank node (data.fold 'rank')`);
      this.#push({ source, target, op, value, level, temporary });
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
    this.#push({ source, target, op, value, from, compute, module, args: args && frozen(copy(args)), bonus_type, where: copy(where), against, situation: situated, level, effect });
  }

  #addEntry({ source, target, op, value, from, compute, bonus_type, against, level, effect, entry, instead, where }) {
    // where is refused below: a list has no data.
    const bad = (why) => new Error(`modifier ${source} on ${target}: ${why}`);
    // sources is the field resolve() gives each entry, so an entry can't carry its own.
    const ok = (e) => isObject(e) && typeof e.id === 'string' && e.id !== '' && (e.name === undefined || typeof e.name === 'string') && !Object.hasOwn(e, 'sources');
    // remove (fc82.40: Fungus Leshy, "You lose the plant trait"): the entry's id alone; it wins whatever the load order.
    if (op === 'remove' && (instead !== undefined || !isObject(entry) || Object.keys(entry).join() !== 'id')) throw bad('a remove takes only an entry id');
    if (op === 'remove' && target.includes('*')) throw bad('a remove names its list, with no wildcard');
    if (!['add', 'remove'].includes(op) || [value, from, compute, bonus_type, against, level].some((v) => v !== undefined)) throw bad('an entry is an add with only entry, instead and where');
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

  // against or situation (fc82.21): the component counts only while its switch is on; its numbers always exist.
  #addAppend({ source, target, value, from, compute, bonus_type, where, against, situation, id }) {
    const ok = isObject(value) && !value.passthrough && typeof value.type === 'string'
      && Number.isFinite(value.count) && Number.isFinite(value.die) && (value.flat === undefined || Number.isFinite(value.flat));
    if (!ok) throw new Error(`modifier ${source} on ${target}: append needs a value { count, die, flat?, type, ...data }`);
    if ([from, compute, bonus_type, where].some((v) => v !== undefined)) throw new Error(`modifier ${source} on ${target}: append takes only a value, and against or situation`);
    if (against !== undefined && (typeof against !== 'string' || against.trim() === '')) throw new Error(`modifier ${source} on ${target}: against must be a non-empty string`);
    if (source === '' || source.includes('.')) throw new Error(`modifier ${source} on ${target}: an append's source names its numbers, so it must be one name segment, without dots`);
    if (id !== undefined && !(typeof id === 'string' && /^[a-z][a-z0-9_]*$/.test(id))) throw new Error(`modifier ${source} on ${target}: an append's id is a plain name, got ${JSON.stringify(id)}`);
    const a = { source, target, value: copy(value), ...(id !== undefined ? { id } : {}), ...(against !== undefined ? { against } : {}), ...(situation ? { situation } : {}) };
    this.#appendTo(a);
    this.#appends.push(a);
  }

  // One new append, last in order, on the damage nodes it reaches: the same result as #syncAppends, without rebuilding
  // every other append (fc82.26: a full rebuild per append made 100 user appends cost about 250 ms in goja). Checks
  // everything before changing anything; each damage record is replaced, not changed, so load()'s undo copy stands.
  #appendTo({ source, id, target, value, against, situation }) {
    const hits = [...this.#damage].filter(([name]) => matches(target, name));
    const seg = appendSegment(source, id);
    const { count, die, flat = 0, ...data } = value;
    const bases = { count, die, flat };
    for (const [name, rec] of hits) {
      if (rec.appended.some((a) => a.seg === seg)) throw new Error(`damage ${name}: ${seg} appends to it twice`);
      for (const k of Object.keys(bases)) if (this.#nodes.has(`${name}.${seg}.${k}`)) throw new Error(`damage ${name}: node ${name}.${seg}.${k} already exists`);
    }
    const key = { ...(against !== undefined ? { against } : {}), ...(situation ? { situation } : {}) };
    // #setNode can still refuse the data (a fold that isn't a rank's base): undo the nodes set so far, so nothing changes.
    const set = [];
    const records = [];
    try {
      for (const [name, rec] of hits) {
        const added = Object.entries(bases).map(([k, base]) => {
          this.#setNode(`${name}.${seg}.${k}`, { base, data });
          set.push(`${name}.${seg}.${k}`);
          return `${name}.${seg}.${k}`;
        });
        records.push([name, { ...rec, appended: [...rec.appended, { source, id, seg, data: copy(data), key }], appendedNodes: [...rec.appendedNodes, ...added] }]);
      }
    } catch (err) {
      for (const n of set) this.#nodes.delete(n);
      throw err;
    }
    for (const [name, rec] of records) this.#damage.set(name, rec);
  }

  // The live effects on a node, where included: { source, effect, from } (build()'s cycle drop, fc82.19).
  effectsOn(name) {
    const data = this.#nodes.get(name)?.data;
    const matches = (d, v) => d === v || (Array.isArray(d) && d.includes(v));
    return this.#targeting(name).filter((m) => !m.where || Object.entries(m.where).every(([k, v]) => matches(data?.[k], v)))
      .map((m) => ({ source: m.source, effect: m.effect, from: m.from }));
  }

  // One loaded effect: build() drops an effect that fails a resolve (doc 14 §5). It's marked dropped, not removed,
  // so the target index stands: a build dropping many cycles one at a time doesn't rebuild it each time.
  removeEffect(source, effect) {
    this.removeEffects([[source, effect]]);
  }

  // Many at once, in one pass over the modifiers: build() drops up to 2,000 user effects together (fc82.19).
  removeEffects(pairs) {
    if (!pairs.length) return;
    const keys = new Set(pairs.map(([source, effect]) => `${source}#${effect}`));
    for (const m of this.#modifiers) if (m.effect !== undefined && keys.has(`${m.source}#${m.effect}`)) m.dropped = true;
    this.#resolved = null;
    this.#view = null;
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
    return this.#resolve(name);
  }

  #resolve(name, on) {
    if (this.#damage.has(name)) throw new Error(`${name} is damage, not a number`);
    return this.#explain(name, this.#memo(on)).resolved;
  }

  names() {
    return [...this.#nodes.keys()];
  }

  resolveAll() {
    return this.#resolveAll();
  }

  #resolveAll(on) {
    const memo = this.#memo(on);
    return Object.fromEntries([...this.#nodes.keys()].map((n) => [n, this.#explain(n, memo).resolved]));
  }

  applyTo(doc) {
    return this.#applyTo(doc);
  }

  #applyTo(doc, on) {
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
    const memo = this.#memo(on);
    for (const [name, { pointer }] of this.#nodes) if (pointer !== undefined) write(pointer, this.#explain(name, memo).resolved);
    for (const [name, { pointer: placed }] of this.#damage) {
      if (placed === undefined) continue;
      const { pointer, components } = this.#explainDamage(name, memo);
      const hosted = this.#damage.get(name).components.length;
      components.slice(0, hosted).forEach((c, i) => c.passthrough || write(`${pointer}/${i}/formula`, c.formula));
      const added = components.slice(hosted).filter((c) => !c.off);
      if (added.length === 0) continue;
      const [parent, key] = at(pointer);
      if (!Array.isArray(parent[key])) throw new Error(`damage ${name} pointer ${pointer} is not a list`);
      for (const { formula, type, source, id, count, die, flat, against, situation, off, ...rest } of added) parent[key].push({ ...rest, formula, damage_type: type });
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
    for (const [name, damage] of Object.entries(obj.damage ?? {})) {
      const components = damage.components?.map((c) => (c.needs === undefined ? c : { ...c, needs: fill(c.needs) }));
      this.addDamage(name, components ? { ...damage, components } : damage, source);
    }
    for (const [i, e] of (obj.effects ?? []).entries()) {
      if (!['add', 'set', 'append', 'remove', ...RANK_OPS].includes(e.op ?? 'add')) throw new Error(`${obj.id}: op ${e.op} is not supported yet`);
      if (e.condition !== undefined) throw new Error(`${obj.id}: conditions are not supported yet`);
      if (e.level !== undefined && !(Number.isInteger(e.level) && e.level >= 0)) throw new Error(`${obj.id}: effect on ${e.target}: level must be a whole number, 0 or more`);
      // An append has no level: it adds a damage component, which no fold reads.
      const at = e.op === 'append' || (level === undefined && e.level === undefined) ? undefined : Math.max(level ?? 0, e.level ?? 0);
      const args = e.args === undefined ? undefined : JSON.parse(JSON.stringify(e.args), (k, v) => fill(v));
      const m = { source, target: fill(e.target), op: e.op, value: e.value, from: fill(e.from), args, bonus_type: e.bonus_type, where: e.where, against: e.against, situation: e.situation, temporary: e.temporary, level: at, effect: e.op === 'append' ? undefined : i, ...(e.op === 'append' && e.id !== undefined ? { id: e.id } : {}) };
      if (e.entry !== undefined || e.instead !== undefined) Object.assign(m, { entry: e.entry, instead: e.instead && { ...e.instead, in: fill(e.instead.in) }, level: undefined });
      if (e.compute !== undefined) {
        if (!registry) throw new Error(`${obj.id}: compute needs a registry`);
        Object.assign(m, { compute: registry.module(e.compute), module: e.compute });
      }
      this.addModifier(m);
    }
  }

  // A node's pointer, without resolving anything (the character document's paths, fc82.19).
  pointer(name) {
    return this.#nodes.get(name)?.pointer;
  }

  // A number node's situational totals (against), as explain() lists them, from the memo resolve() shares: the
  // character document reads them for every save and skill (fc82.19). Undefined when it has none.
  // The parts that count in a number, a rank or a damage, from the memo resolve() shares (fc82.19: paths.rule): each
  // kept line as { source, value, op?: 'set', from? }, a rank's as { source }. A damage's are by component: an appended
  // component as { source, component } and the lines on each one's count, die and flat with their component. Situational
  // lines aren't parts: they count only in their situation.
  parts(name) {
    return this.#parts(name);
  }

  #parts(name, on) {
    const memo = this.#memo(on);
    if (this.#damage.has(name)) {
      return this.#explainDamage(name, memo).components.flatMap((c, component) => (c.passthrough || c.off ? [] : [...(c.source ? [{ source: c.source, component, ...keyFields(c) }] : []),
        ...['count', 'die', 'flat'].flatMap((k) => c[k].modifiers.filter((m) => m.kept).map((m) => ({ source: m.source, value: m.value, component, ...keyFields(m) })))]));
    }
    const rank = isRank(this.#nodes.get(name));
    return this.#explain(name, memo).modifiers.filter((m) => m.kept && m.source !== 'data.min').map((m) => (rank ? { source: m.source }
      : { source: m.source, value: m.value, ...(m.op === 'set' ? { op: 'set' } : {}), ...(m.from !== undefined ? { from: m.from } : {}), ...keyFields(m) }));
  }
  situational(name) {
    return this.#situational(name);
  }

  #situational(name, on) {
    const r = this.#explain(name, this.#memo(on));
    return r.situational && copy(r.situational);
  }

  explain(name) {
    return this.#explainOn(name);
  }

  #explainOn(name, on) {
    const memo = Object.assign(new Map(), { on });
    return this.#damage.has(name) ? this.#explainDamage(name, memo) : this.#explain(name, memo);
  }

  // The switches that reach these numbers and damage nodes (fc82.21: play()'s list), by the default state: a keyed line
  // on one of them or on a number one reads (from, compute), and a keyed component of a damage. Each once, in key
  // order, spelled as the first source in sorted order writes it: [{ against | situation, sources }]. A line whose
  // where kept it off every node here offers no switch ("+2 vs. undead with hammers" without a hammer).
  switches(names) {
    const memo = this.#memo();
    const seen = new Set();
    const found = new Map(); // key -> [{ source, against, situation }]
    const add = (m) => {
      if (m.against === undefined) return;
      const k = keyOf(m);
      (found.get(k) ?? found.set(k, []).get(k)).push(m);
    };
    const visit = (n) => {
      if (seen.has(n)) return;
      seen.add(n);
      if (this.#damage.has(n)) {
        const { owner } = this.#damage.get(n);
        for (const c of this.#explainDamage(n, memo).components) {
          if (c.passthrough || c.absent) continue;
          add(c.source === undefined && owner !== undefined ? { ...c, source: owner } : c);
          for (const p of ['count', 'die', 'flat']) visit(c[p].node);
        }
        return;
      }
      if (!this.#nodes.has(n)) return;
      const r = this.#explain(n, memo);
      for (const m of [...r.modifiers, ...(r.situational ?? []).flatMap((x) => x.modifiers)]) {
        // Nor does a line that reads a number and gets 0 (the Ruffian's critical specialization on anyone else's Strike).
        if (m.value !== 0 || (m.from === undefined && m.reads === undefined)) add(m);
        if (m.from !== undefined) visit(m.from);
        for (const x of m.reads ?? []) visit(x);
      }
    };
    names.forEach(visit);
    return [...found.keys()].sort().map((k) => {
      const lines = found.get(k).sort((a, b) => cmp(a.source, b.source));
      return { ...keyFields(lines[0]), sources: [...new Set(lines.map((m) => m.source))] };
    });
  }

  // A copy to load more into without touching this graph (fc82.29: play()'s conditions). Nodes and damage records are
  // replaced, never changed in place, so the maps are copied shallow; the modifiers too, so removeEffects() (which marks
  // one dropped) isn't for a copy.
  copy() {
    const c = new DAG();
    c.#nodes = new Map(this.#nodes);
    c.#modifiers = [...this.#modifiers];
    c.#rules = new Map(this.#rules);
    c.#damage = new Map(this.#damage);
    c.#lists = new Set(this.#lists);
    c.#appends = [...this.#appends];
    return c;
  }

  // A read-only view with a set of switches on (fc82.21): the same nodes and modifiers, its own memo. A line or appended
  // component with a key counts only while its key is on, through the one #total, so stacking is right; reads (from,
  // compute) go through the view too. situational() lists only the keys that are off, each with the difference it
  // would make on top of what's on. With nothing on it equals the graph. Stale once the graph changes: make another.
  view(keys = []) {
    if (!Array.isArray(keys)) throw new Error('view takes a list of switches');
    const on = new Set(keys.map(switchKey));
    return Object.freeze({
      on: [...on].sort(),
      names: () => this.names(), damages: () => this.damages(), lists: () => this.lists(),
      hasNode: (n) => this.hasNode(n), hasList: (n) => this.hasList(n), pointer: (n) => this.pointer(n),
      resolve: (n) => this.#resolve(n, on), resolveAll: () => this.#resolveAll(on), applyTo: (doc) => this.#applyTo(doc, on),
      parts: (n) => this.#parts(n, on), situational: (n) => this.#situational(n, on), explain: (n) => this.#explainOn(n, on),
    });
  }

  #explainDamage(name, memo) {
    const { pointer, components, keys, appended } = this.#damage.get(name);
    const part = (c, key) => {
      const [count, die, flat] = ['count', 'die', 'flat'].map((k) => this.#explain(`${name}.${key}.${k}`, memo));
      return { ...copy(c), formula: render(count.resolved, die.resolved, flat.resolved), count, die, flat };
    };
    // A keyed component is listed with its key either way; off, it's marked so and left out of the formula.
    const keyed = ({ needs, ...key }) => ({ ...key, ...(needs !== undefined && this.#explain(needs, memo).resolved <= 0 ? { absent: true, off: true } : counts(key, memo) ? {} : { off: true }) });
    const parts = components.map((c, i) => (c.passthrough ? { passthrough: true } : { ...part(c, i), ...keyed(keys?.[i] ?? {}) }))
      .concat(appended.map(({ source, id, seg, data, key }) => ({ ...part(data, seg), source, ...(id !== undefined ? { id } : {}), ...keyed(key) })));
    const formula = parts.filter((p) => !p.passthrough && !p.off).map((p) => `${p.formula} ${p.type}`).join(' plus ');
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
    // (fc82.2). A where value matches a data value equal to it, or an array that includes it (fc82.19: a Strike's traits).
    const strays = [];
    const here = [];
    const matches = (d, v) => d === v || (Array.isArray(d) && d.includes(v));
    for (const m of this.#targeting(name)) {
      if (m.where && !Object.entries(m.where).every(([k, v]) => matches(node.data?.[k], v))) continue;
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
          // Only a compute may read a list: it gets the entries (fc82.42, Focus Points).
          if (!this.#nodes.has(n) && !(m.compute !== undefined && this.#lists.has(n))) throw fail('missing_node', `unknown node: ${n} (read by ${m.source} on ${name})`, { node: n, by: { ...named, node: name } });
          const edge = { ...named, ...(m.from !== undefined ? { from: m.from } : { module: m.module }) };
          const { resolved } = this.#explain(n, memo, [...path, name], [...via, edge]);
          return Array.isArray(resolved) ? copy(resolved) : resolved; // a list's entries are the module's own to change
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
        if (m.temporary) entry.temporary = true;
        if (m.target !== name) entry.target = m.target;
        if (m.where !== undefined) entry.where = copy(m.where);
        if (m.against !== undefined) entry.against = m.against;
        if (m.situation) entry.situation = true;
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
    const { modifiers, resolved } = this.#total(node, lines.filter((m) => counts(m, memo)), added);
    modifiers.push(...misplaced, ...strays);
    const result = { node: name, base: node.base, modifiers, resolved };
    if (node.pointer !== undefined) result.pointer = node.pointer;
    if (node.data !== undefined) result.data = copy(node.data);
    // Each situation: the node's own modifiers and that situation's, stacked together, so a situational status bonus
    // and a status bonus that always applies count once.
    // Grouped by switch: "+3 vs. in forests" and "+2 in forests" stay two (521-Architect), "Undead" and "undead" are
    // one, spelled as the first source in sorted order writes it. In a view, only the keys that are off, on top of it.
    // Each switch's lines are merged with the counted ones in canonical order, so N switches cost N totals, not N x N.
    const counted = [];
    const groups = new Map(); // key -> the indexes of its lines in lines
    if (lines.some((m) => !counts(m, memo))) lines.forEach((m, i) => {
      if (counts(m, memo)) return counted.push(i);
      const k = keyOf(m);
      groups.has(k) ? groups.get(k).push(i) : groups.set(k, [i]);
    });
    const merged = (own) => {
      const out = [];
      for (let a = 0, b = 0; a < counted.length || b < own.length;) out.push(lines[b >= own.length || (a < counted.length && counted[a] < own[b]) ? counted[a++] : own[b++]]);
      return out;
    };
    const keys = [...groups.keys()].sort();
    if (keys.length) result.situational = keys.map((k) => {
      const { against, situation } = lines[groups.get(k)[0]];
      return { against, ...(situation ? { situation: true } : {}), ...this.#total(node, merged(groups.get(k)), added) };
    });
    memo.set(name, result);
    return result;
  }

  // A list (fc82.2): its entries by id, each once, with every source that adds it, in the order they were added. The
  // name and data come from the first source that gives each field, so a bare pick of 'common' and a grant of
  // "Common" are one entry; two sources giving one field differently are listed in conflicts. An instead reads its
  // list once that list resolves. A number effect that reached it by wildcard is listed, kept: false. An entry with a
  // remove isn't held: removed lists it, with the sources that add it and the ones that remove it (by).
  #explainList(name, memo, path, via) {
    const lines = this.#targeting(name);
    const byId = new Map();
    const conflicts = [];
    const modifiers = [];
    const removes = new Map(); // id -> sources
    for (const m of lines) {
      if (m.op === 'remove') {
        removes.set(m.entry.id, [...(removes.get(m.entry.id) ?? []), m.source]);
        continue;
      }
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
    const all = [...byId.values()].sort((a, b) => cmp(a.id, b.id));
    const result = { node: name, list: true, resolved: all.filter((e) => !removes.has(e.id)), modifiers };
    const removed = all.filter((e) => removes.has(e.id)).map((e) => ({ ...e, by: removes.get(e.id) }));
    if (removed.length) result.removed = removed;
    for (const [id, by] of removes) if (!byId.has(id)) modifiers.push(...by.map((source) => ({ source, op: 'remove', entry: { id }, kept: false, reason: `remove: nothing adds ${id}` })));
    const live = conflicts.filter((c) => !removes.has(c.id)); // a removed entry's fields don't matter
    if (live.length) result.conflicts = live;
    memo.set(name, result);
    return result;
  }

  // A rank (doc 14 §3), level by level from the base: the highest grant at that level, then each increase, never past
  // legendary. Lines that change nothing, or aren't rank ops, are kept: false with a reason. steps: the rank after each
  // level that changed it, and the sources that did. A temporary rank isn't one of them, so no increase builds on it: it's
  // a floor under the finished rank, which is then in lasting ("you can't use it as a prerequisite").
  #fold(node, lines) {
    const modifiers = lines.map((m) => ({ ...m, ...(m.where ? { where: { ...m.where } } : {}), ...(m.reads ? { reads: [...m.reads] } : {}), kept: true }));
    for (const m of modifiers) if (!RANK_OPS.includes(m.op)) Object.assign(m, { kept: false, reason: `${m.op ?? 'add'}: a rank takes only rank and increase` });
    const levels = [...new Set(modifiers.filter((m) => m.kept && !m.temporary).map((m) => m.level ?? 0))].sort((a, b) => a - b);
    let rank = node.base;
    const steps = [];
    for (const level of levels) {
      const here = modifiers.filter((m) => m.kept && !m.temporary && (m.level ?? 0) === level);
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
    const lasting = rank;
    for (const m of modifiers.filter((x) => x.kept && x.temporary).sort((a, b) => b.value - a.value)) {
      if (m.value > rank) rank = m.value;
      else Object.assign(m, { kept: false, reason: `rank: already ${rank}` });
    }
    return { modifiers, resolved: rank, ...(rank !== lasting ? { lasting } : {}), steps };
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

return { damageFormula, appendSegment, switchKey, DAG };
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
const { USER_CAPS, checkUserRecord } = (() => {
// checkUserRecord (doc 14 §7, fc82.19 part b): a record a user wrote is declarative data only. The server runs this on
// every write and import, and build() on every user record it applies, so no compute, condition, expansion or stacking
// rule ever arrives from a user, and no record is big enough to stall a build.

// Starting caps (doc 14 §7), to be revisited with real records. Across one build (521-Architect): build, user effects;
// reads, user effects with a from; pairs, user effect-node pairs once wildcards are matched.
// appends: damage components appended by user records in a build, one per damage node each append reaches (fc82.26).
// Each brings three numbers that lines can target, so it bounds the pairs too.
const USER_CAPS = { build: 1000, reads: 50, pairs: 2500, appends: 100, number: 1000000, effects: 100, choices: 50, grants: 50, nodes: 100, string: 20000, depth: 16, bytes: 256 * 1024 };

const FIELDS = ['id', 'name', 'type', 'text', 'traits', 'level', 'licence', 'license', 'nodes', 'effects', 'choices', 'grants', 'repeatable', 'json', 'not_encoded'];
const EFFECT = ['target', 'where', 'op', 'value', 'from', 'bonus_type', 'against', 'situation', 'level', 'new', 'entry', 'instead', 'id'];
const CHOICE = ['id', 'name', 'text', 'level', 'count', 'pool', 'options', 'from', 'number', 'node', 'distinct', 'new', 'effects', 'optional', 'access', 'at', 'typical', 'daily'];
const GRANT = ['id', 'level', 'ref'];
const NODE = ['base', 'data', 'list'];
// An appended damage component: its dice and type, and what a printed component may carry (pfsrd2 attack_damage).
const APPEND = ['count', 'die', 'flat', 'type', 'persistent', 'splash', 'notes'];

const SIZES = ['tiny', 'small', 'medium', 'large', 'huge', 'gargantuan'];
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
// The shape of each field build() and the character document read, so a bad one is refused here and never throws there
// (521-Architect: traits: { a: 1 } threw in build()).
const str = (v) => typeof v === 'string';
const int = (v) => Number.isInteger(v);
const strings = (v) => Array.isArray(v) && v.every(str);
const SHAPES = {
  id: str, name: str, type: str, text: str, traits: strings, level: int, licence: (v) => isObject(v) || str(v), license: (v) => isObject(v) || str(v),
  nodes: isObject, effects: Array.isArray, choices: Array.isArray, grants: Array.isArray, repeatable: (v) => typeof v === 'boolean' || (Number.isInteger(v) && v >= 2), json: isObject, not_encoded: strings,
};
const EFFECT_SHAPES = { target: str, op: str, from: str, bonus_type: str, against: str, situation: str, level: int, new: str, where: isObject, entry: isObject, instead: isObject };
const CHOICE_SHAPES = {
  id: str, name: str, text: str, level: int, count: (v) => int(v) || isObject(v), pool: str, options: Array.isArray, from: isObject, number: isObject, node: str,
  distinct: (v) => typeof v === 'boolean', daily: (v) => typeof v === 'boolean', new: str, effects: Array.isArray, optional: (v) => typeof v === 'boolean', access: (v) => typeof v === 'boolean', at: str, typical: Array.isArray,
};
const GRANT_SHAPES = { id: str, level: int, ref: isObject };
const shaped = (o, shapes, at, bad) => { for (const k of Object.keys(o)) if (Object.hasOwn(shapes, k) && o[k] !== undefined && !shapes[k](o[k])) bad(`${at}${k} has the wrong shape`); };

// options.typed: target prefixes where an effect without a bonus_type gets a hint, not a refusal (pf2e: a Speed or a
// resistance, whose untyped adds stack where a typed one wouldn't). Returns { ok, errors, hints }.
function checkUserRecord(given, { typed = [] } = {}) {
  const errors = [];
  const hints = [];
  if (!isObject(given)) return { ok: false, errors: ['a record must be an object'], hints };
  const bad = (msg) => errors.push(msg);

  // Plain data: no functions, nothing too deep, no string too long. JSON.stringify gives the size; the checks run on
  // a parsed copy, so a getter can't answer one way here and another way later.
  let size;
  let record;
  try {
    const text = JSON.stringify(given);
    size = text.length;
    record = JSON.parse(text);
  } catch {
    return { ok: false, errors: ['a record must be plain JSON'], hints };
  }
  if (size > USER_CAPS.bytes) bad(`the record is ${size} bytes, over ${USER_CAPS.bytes}`);
  const walk = (v, at, depth) => {
    if (depth > USER_CAPS.depth) return bad(`${at}: nested deeper than ${USER_CAPS.depth}`), false;
    if (typeof v === 'string' && v.length > USER_CAPS.string) bad(`${at}: a string over ${USER_CAPS.string} characters`);
    else if (typeof v === 'number' && !Number.isFinite(v)) bad(`${at}: not a finite number`);
    else if (typeof v === 'number' && Math.abs(v) > USER_CAPS.number) bad(`${at}: a number past ${USER_CAPS.number}`);
    else if (v !== null && typeof v === 'object') {
      // A getter could answer this check one way and build() another: only plain values (a record from JSON has none).
      for (const k of Object.keys(v)) if (Object.getOwnPropertyDescriptor(v, k).get) return bad(`${at}/${k}: a getter, not plain data`), false;
      for (const [k, x] of Object.entries(v)) if (!walk(x, `${at}/${k}`, depth + 1)) return false;
    } else if (!['string', 'number', 'boolean'].includes(typeof v) && v !== null) bad(`${at}: not plain data`);
    return true;
  };
  // The walk reads the original, where a NaN or a function is still itself (JSON would quietly turn it into null).
  if (!walk(given, '', 0)) return { ok: false, errors, hints };

  for (const k of Object.keys(record)) if (!FIELDS.includes(k)) bad(`unknown field ${k}`);
  shaped(record, SHAPES, '', bad);
  // A typed record is listed by name (feats, class features, the saved copy's ref): it needs one (521-Architect, #130).
  if (record.name === '') bad('name is empty');
  else if (record.type !== undefined && typeof record.name !== 'string') bad('needs a name: it has a type');
  if (errors.length) return { ok: false, errors, hints };
  const list = (k, cap) => {
    const v = record[k];
    if (v === undefined) return [];
    if (!Array.isArray(v)) return bad(`${k} must be a list`), [];
    if (v.length > cap) bad(`${v.length} ${k}, over ${cap}`);
    return v;
  };
  const keys = (o, allowed, at) => {
    if (!isObject(o)) return bad(`${at} must be an object`), false;
    for (const k of Object.keys(o)) if (!allowed.includes(k)) bad(`${at}: ${k} isn't allowed${['compute', 'args', 'condition'].includes(k) ? ' in a user record' : ''}`);
    return true;
  };
  const effect = (e, at) => {
    if (!keys(e, EFFECT, at)) return;
    shaped(e, EFFECT_SHAPES, `${at}: `, bad);
    if (e.against !== undefined && e.situation !== undefined) bad(`${at}: against or situation, not both`);
    for (const k of ['against', 'situation']) if (str(e[k]) && e[k].trim() === '') bad(`${at}: ${k} is empty`);
    // An append takes only its component and a key (DAG #addAppend, fc82.21): the rest is refused here, so the step
    // waits rather than applying with a fault.
    if (e.op === 'remove') bad(`${at}: remove isn't allowed in a user record`); // not needed yet (fc82.40)
    if (e.op === 'append') for (const k of ['from', 'bonus_type', 'where', 'level']) if (e[k] !== undefined) bad(`${at}: an append takes no ${k}`);
    if (e.id !== undefined && (e.op !== 'append' || !str(e.id) || !/^[a-z][a-z0-9_]*$/.test(e.id))) bad(`${at}: id is a plain name, on an append only`);
    if (e.op === 'append' && isObject(e.value)) for (const k of Object.keys(e.value)) if (!APPEND.includes(k)) bad(`${at}: ${k} isn't allowed in an appended component`);
    if (typeof e.target !== 'string' || e.target === '') bad(`${at}: needs a target`);
    else if (e.bonus_type === undefined && (e.op ?? 'add') === 'add' && e.entry === undefined && typed.some((p) => e.target.startsWith(p))) {
      hints.push(`${at}: ${e.target} with no bonus_type stacks with everything; give it a type unless it should`);
    }
  };
  list('effects', USER_CAPS.effects).forEach((e, i) => effect(e, `effects/${i}`));
  // Two appends that can reach one damage need distinct ids (fc82.25, 521-Architect): targets meet when they have as many
  // segments and each pair is equal or one is '*'; a missing id counts as one id, so one of the two may go without.
  const appends = (Array.isArray(record.effects) ? record.effects : []).map((e, i) => [e, i]).filter(([e]) => isObject(e) && e.op === 'append' && str(e.target));
  const meet = (a, b) => {
    const [x, y] = [a.split('.'), b.split('.')];
    // {app} isn't filled yet here: it may be any application, so it meets anything, as '*' does.
    const any = (p) => p === '*' || p.includes('{app}');
    return x.length === y.length && x.every((p, k) => p === y[k] || any(p) || any(y[k]));
  };
  appends.forEach(([e, i], n) => {
    if (appends.slice(0, n).some(([f]) => (f.id ?? null) === (e.id ?? null) && meet(f.target, e.target))) bad(`effects/${i}: two appends need distinct ids`);
  });
  let choiceEffects = 0;
  list('choices', USER_CAPS.choices).forEach((c, i) => {
    if (!keys(c, CHOICE, `choices/${i}`)) return;
    shaped(c, CHOICE_SHAPES, `choices/${i}: `, bad);
    if (c.effects !== undefined && !Array.isArray(c.effects)) return bad(`choices/${i}: effects must be a list`);
    if (Array.isArray(c.options) && c.options.some((o) => isObject(o) && 'effects' in o)) return bad(`choices/${i}: an option can't carry effects; use the choice's`);
    (c.effects ?? []).forEach((e, j) => effect(e, `choices/${i}/effects/${j}`));
    choiceEffects += c.effects?.length ?? 0;
  });
  if (choiceEffects > USER_CAPS.effects) bad(`${choiceEffects} choice effects, over ${USER_CAPS.effects}`);
  list('grants', USER_CAPS.grants).forEach((g, i) => {
    if (!keys(g, GRANT, `grants/${i}`)) return;
    if (!isObject(g.ref)) bad(`grants/${i}: needs a ref`);
    shaped(g, GRANT_SHAPES, `grants/${i}: `, bad);
  });
  if (record.nodes !== undefined) {
    if (!isObject(record.nodes)) bad('nodes must be an object');
    else {
      const names = Object.keys(record.nodes);
      if (names.length > USER_CAPS.nodes) bad(`${names.length} nodes, over ${USER_CAPS.nodes}`);
      for (const n of names) keys(record.nodes[n], NODE, `nodes/${n}`);
    }
  }
  // json is plain data the character document reads: its sources must be { name, page? } entries.
  const sources = record.json?.sources;
  if (sources !== undefined && !(Array.isArray(sources) && sources.every((x) => isObject(x) && typeof x.name === 'string'))) bad('json/sources must be a list of { name, page }');
  // An ancestry's sizes, which the document's size choice reads: printed size names.
  const sizes = record.json?.ancestry?.sizes;
  if (sizes !== undefined && !(Array.isArray(sizes) && sizes.every((x) => typeof x === 'string' && SIZES.includes(x.toLowerCase())))) bad(`json/ancestry/sizes must be a list of ${SIZES.join(', ')}`);
  return { ok: errors.length === 0, errors, hints };
}

return { USER_CAPS, checkUserRecord };
})();
const { tagItems, untagItems, RARITIES, raisedNote, shieldStats, itemRunes, propertyRunes, propertyRuneEntries, baseRune, strikeTraits, strikeLabel, modeKind, strikeKind, gearEntry, gearKind, proseSpan, damageWordsSpan, moveItem, applyStep } = (() => {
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
  if (sb.subtype !== 'shield' && sb.offense?.weapon_modes?.length) {
    const mode = sb.offense.weapon_modes.find(isObject) ?? {};
    const dice = mode.damage?.[0]?.dice_count;
    return { potency: itemBonus(mode.modifiers, 'attack'), dice: Number.isInteger(dice) && dice > 0 ? dice : 1, resilient: 0 };
  }
  // Not a weapon: armor or a shield, or a character's plain gear (a backpack), which has no defense.
  return { potency: itemBonus(sb.defense?.modifiers, 'ac'), dice: 1, resilient: itemBonus(sb.defense?.modifiers, 'save') };
}
const GRADES = 'lesser|moderate|greater|major|true';
// A composed item's property runes (data API /items/apply records them in stat_block.runes), lowercased.
// The catalog names a grade after the rune ('Flaming (Greater)'); printed gear puts it first ('greater flaming').
const runeWords = (r) => lower(r.name).trim().replace(new RegExp(`^(.+) \\((${GRADES})\\)$`), '$2 $1');
const propertyRunes = (item) => (Array.isArray(item.stat_block.runes) ? item.stat_block.runes : [])
  .filter((r) => r?.form === 'property' && typeof r.name === 'string').map(runeWords);
// The same runes with what the crafter chose (data API item apply's choices, bd 3lz7g), each { name, choices? } (fc82.28).
const propertyRuneEntries = (item) => (Array.isArray(item.stat_block.runes) ? item.stat_block.runes : [])
  .filter((r) => r?.form === 'property' && typeof r.name === 'string')
  .map((r) => ({ name: lower(r.name).trim().replace(new RegExp(`^(.+) \\((${GRADES})\\)$`), '$2 $1'), ...(isObject(r.choices) ? { choices: r.choices } : {}) }));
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
// Reload (yf4yg, 521-Architect), after Range as print writes it: the number for 'action' or no unit, else the value and
// unit ('1 minute', a Backpack Ballista's). A character's from 1 (#151); a creature's from 0 (zero), as most printed bows have it.
function strikeTraits(item, mode, kind, { zero = false } = {}) {
  // A printed Strike never lists its weapon's rarity (none of the 9,140 in pfsrd2-data does).
  const traits = mode.own_traits ? [] : copy(item.stat_block.traits ?? []).filter((t) => !RARITIES.includes(lower(t?.name)));
  for (const t of Array.isArray(mode.traits) ? mode.traits : []) if (!traits.some((x) => lower(x?.name) === lower(t?.name))) traits.push(copy(t));
  // A weapon with any rune is Magical (h1hn.64, 521-Architect), sorted in as print does, once; a material alone isn't,
  // and a shield's own Strikes (fc82.36) never take its reinforcing rune's.
  const runed = !mode.own_traits && (Array.isArray(item.stat_block.runes) ? item.stat_block.runes : []).some((r) => ['fundamental', 'property'].includes(r?.form) && r.slot !== 'reinforcing');
  if (runed && !traits.some((t) => lower(t?.name) === 'magical')) {
    const at = traits.findIndex((t) => lower(t?.name) > 'magical');
    traits.splice(at < 0 ? traits.length : at, 0, { name: 'Magical' });
  }
  // A weapon entry writes a distance '20 ft.'; a printed Strike writes '20 feet' (760 of the 773 thrown, volley
  // and scatter values in pfsrd2-data).
  for (const t of traits) if (typeof t?.value === 'string') t.value = t.value.replace(/\b(\d+) ft\./g, '$1 feet');
  if (kind === 'ranged' && Number.isFinite(mode.range?.range)) traits.push({ name: 'Range', value: `increment ${mode.range.range} feet` });
  const r = mode.reload;
  if (kind === 'ranged' && Number.isInteger(r?.value) && r.value >= (zero ? 0 : 1)) {
    traits.push({ name: 'Reload', value: r.unit === undefined || r.unit === null || r.unit === 'action' ? String(r.value) : `${r.value} ${r.unit}` });
  }
  return traits;
}
const strikeLabel = (kind) => (kind === 'melee' ? 'Melee' : 'Ranged');
const modeKind = (mode) => (mode?.subtype === 'ranged' ? 'ranged' : 'melee');
// How a character's Strike is used: a ranged mode's is ranged; a melee mode's is the overlay's kind (a thrown weapon's
// ranged Strike), else melee.
const strikeKind = (mode, s) => (modeKind(mode) === 'ranged' ? 'ranged' : s?.kind ?? 'melee');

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
    const traits = strikeTraits(item, mode, kind, { zero: true });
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
  let slot;
  if (swapping) {
    actions.splice(swap, 1, swapping.strike);
    // The old weapon's gear entry goes, the exact name first ('longsword' before 'silver longsword'), unless another
    // Strike has the same weapon (a dagger's thrown Strike).
    const ref = swapping.ref;
    const norm = (n) => lower(n).trim().replace(/s$/, '');
    if (!actions.some((x, i) => i !== swap && norm(x?.attack?.weapon) === norm(ref.weapon))) {
      const held = (sb.gear ?? []).map((g, i) => [g, i]).filter(([g]) => weaponGear(g) && wields(ref.weapon, gearRunes(g.name).base));
      const [, drop] = held.find(([g]) => norm(gearRunes(g.name).base) === norm(ref.weapon)) ?? held[0] ?? [];
      if (drop !== undefined) { sb.gear.splice(drop, 1); slot = drop; }
    }
  }
  for (const b of built) {
    if (b.strike && b !== swapping) actions.splice(strikeSlot(actions, b.kind), 0, b.strike);
  }
  // The new gear line takes the old one's place (h1hn.64), as armor's and a shield's do; with none removed, it's appended.
  return { doc: out, status: 'applied', ...(slot !== undefined ? { slot } : {}) };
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

// A gear line as print writes one (h1hn.64, 521-Architect): potency, striking, resilient, property runes, the material
// (without its grade, once), then the item. Links: each striking, resilient and property rune, then the material, by the
// words in the line and only with their own aonid (the data API's apply route, bd he5ov); potency isn't linked; the item
// last, by its base name, which dropLinkedStrikes and Monster Lab's rune box read.
const linkTo = (x, name) => ({ alt: name, aonid: x.aonid, 'game-obj': x['game-obj'], name, type: 'link' });
const ownLink = (x, name) => (isObject(x) && x.aonid !== undefined && x.aonid !== null && typeof x['game-obj'] === 'string' && name ? [linkTo(x, name)] : []);
const gearEntry = (item) => {
  // A bomb takes no runes (GM Core p. 244): its grade's dice aren't striking.
  const bomb = isBomb(item);
  const { potency, dice, resilient } = bomb ? { potency: 0, dice: 1, resilient: 0 } : itemRunes(item);
  const base = lower(item.name);
  const sb = item.stat_block;
  const material = typeof sb.material?.name === 'string' && sb.material.name.trim() && !` ${base} `.includes(` ${lower(sb.material.name).trim()} `) ? lower(sb.material.name).trim() : '';
  const [striking, resilience] = [tier(dice - 1, 'striking').trim(), tier(resilient, 'resilient').trim()];
  const name = [potency ? `+${potency}` : '', striking, resilience, ...propertyRunes(item), material, base].filter(Boolean).join(' ');
  const runes = bomb || !Array.isArray(sb.runes) ? [] : sb.runes.filter(isObject);
  const links = [
    ...runes.filter((r) => r.slot === 'striking').flatMap((r) => ownLink(r, striking)),
    ...runes.filter((r) => r.slot === 'resilient').flatMap((r) => ownLink(r, resilience)),
    ...runes.filter((r) => r.form === 'property' && typeof r.name === 'string').flatMap((r) => ownLink(r, runeWords(r))),
    ...(material ? ownLink(sb.material, material) : []),
    linkTo(item, base),
  ];
  return { links, name, subtype: 'item', type: 'stat_block_section' };
};

const gearKind = (item) => {
  const { offense, defense, subtype } = item.stat_block;
  // A shield first: one whose traits attack carries weapon modes (fc82.36).
  // One with no AC bonus falls through, so an equip fails cleanly (review of #158).
  if (subtype === 'shield' && isObject(defense?.ac_bonus)) return 'shield';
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
    gear.splice(slot ?? done.slot ?? gear.length, 0, entry);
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
  // Its Strikes go, unless another gear line still holds that weapon (h1hn.64, 521-Architect), as dropLinkedStrikes keeps them.
  // ponytail: a Strike names no gear line, so with two longswords both Strikes stay when one goes; link Strikes to lines to tell them apart.
  const actions = out.stat_block.offense?.offensive_actions;
  // An exact name first: taking 'silver longsword' off leaves 'longsword', which wields the silver Strike by name but isn't it.
  const norm = (n) => lower(n).trim().replace(/s$/, '');
  const bases = out.stat_block.gear.filter((g) => isObject(g) && typeof g.name === 'string' && weaponGear(g)).map((g) => gearRunes(g.name).base);
  const held = (w) => bases.some((b) => norm(b) === norm(w)) || (norm(w) !== norm(runes.base) && bases.some((b) => wields(w, b)));
  if (actions) out.stat_block.offense.offensive_actions = actions.filter(({ attack: a }) => !a || !wields(a.weapon, runes.base) || held(a.weapon));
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

// The numbers a level step moves, each as [pointer, table, value the column is read from]. Not one marked level_value
// (6vuhg): moveLevelValues moves it.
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
  return out.filter(([pointer]) => !isMarked(pointer.split('/').slice(2, -1).reduce((v, k) => v[k], sb)));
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
  moveLevelValues(out.stat_block, from, to);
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
// don't cover. Out of -1..24, only a level_value number moves and every other is left; at the same level, nothing is either.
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
  for (const m of moveLevelValues(doc.stat_block, fromLevel, toLevel)) moved.push({ pointer: `/stat_block/${m.path.join('/')}`, from: m.from, to: m.to });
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

return { tagItems, untagItems, RARITIES, raisedNote, shieldStats, itemRunes, propertyRunes, propertyRuneEntries, baseRune, strikeTraits, strikeLabel, modeKind, strikeKind, gearEntry, gearKind, proseSpan, damageWordsSpan, moveItem, applyStep };
})();
const { armorRules } = (() => {
// Armor from print (fc82.15): a published armor's rules, as pf2e/strikes.js gives a weapon's Strikes. Uses modules.js's exports only inside the function: goja bundles pf2e/*.js in name order.




const CATEGORIES = ['unarmored', 'light', 'medium', 'heavy'];
const SPEED_NODES = () => ['speed', ...SPEEDS.map((t) => `speed.${t}`)];
const RARITIES = ['common', 'uncommon', 'rare', 'unique'];
// Armor traits whose rules aren't built yet (Player Core and Treasure Vault), in a line each. Flexible and noisy are
// numbers on the check penalty (fc82.16).
const TRAIT_TEXT = {
  bulwark: 'Bulwark: +3 in place of your Dex modifier on Reflex saves against damaging effects',
  ponderous: 'Ponderous: -1 to initiative, worse if you lack its Strength value',
  laminar: 'Laminar: broken, its status penalty to AC is -1 for medium armor and -2 for heavy',
  entrench: 'Entrench: if trained in it, one action gives +1 circumstance to AC against a certain type of attack until your next turn',
  comfort: 'Comfort: you can rest normally while wearing it',
  inscribed: 'Inscribed: it can hold one scroll, activated with a free hand',
  adjusted: 'Adjusted: its adjustment is built in, as its entry describes',
  aquadynamic: 'Aquadynamic: its check penalty doesn\'t apply to Acrobatics or Athletics checks in water or similar liquids; those numbers include it',
};
const CHECK_TRAITS = ['flexible', 'noisy'];
// The Strength- and Dexterity-based skills, which take the check penalty.
const CHECK_SKILLS = () => Object.keys(SKILL_ATTRIBUTES).filter((s) => ['str', 'dex'].includes(SKILL_ATTRIBUTES[s]));
// Armor specialization (Player Core p. 272; wood, Treasure Vault p. 9), for medium and heavy armor, plus the armor's potency
// rune: a flat resistance, or (chain, wood) a number for when you're critically hit, on its own node, which character.js
// shows as an ability and a consumer applies at roll time (fc82.18). Light armor has none.
const SPECIALIZATION = {
  plate: { node: 'resistances.slashing', medium: 1, heavy: 2 }, composite: { node: 'resistances.piercing', medium: 1, heavy: 2 },
  leather: { node: 'resistances.bludgeoning', medium: 1, heavy: 2 }, skeletal: { node: 'resistances.precision', medium: 3, heavy: 5 },
  chain: { node: 'armor_specialization.critical_reduction', medium: 4, heavy: 6, type: 'armor_specialization' },
  wood: { node: 'armor_specialization.critical_retaliation', medium: 3, heavy: 5, type: 'armor_specialization' },
};

// Its AC item bonus, Dex cap and proficiency in its category, its Speed penalty on every Speed, and 1 on armor.worn, so
// the root's unarmored numbers stop counting. Explorer's Clothing (category unarmored) uses unarmored defense and still
// has a Dex cap.
function armorRules(published) {
  const sb = published?.stat_block;
  const d = sb?.defense ?? {};
  const category = String(sb?.statistics?.category ?? '').toLowerCase();
  const out = { nodes: {}, effects: [], choices: [], not_encoded: [], breaks: [] };
  // Runes (a composed item, fc82.27, from the data API's item apply): potency raises the armor's own item bonus to AC
  // ("Increase the armor's item bonus to AC by 1", GM Core p. 226, Core Rulebook p. 581), resilient is an item bonus to
  // saves (same pages). Property runes aren't encoded yet (bd fc82.28): each is listed.
  const { potency, resilient } = itemRunes(published);
  // A resistance rune (fc82.28): the type the crafter chose, kept even off the book's list (a rule break, red on its own
  // resistance); the same type twice within one kind is a break too, and the higher counts. Unchosen: nothing added.
  const seen = new Map(); // `${kind}:${type}` -> times
  for (const { name: r, choices } of propertyRuneEntries(published)) {
    const kind = baseRune(r);
    const table = Object.hasOwn(ARMOR_RESISTANCE_RUNES, kind) ? ARMOR_RESISTANCE_RUNES[kind] : undefined;
    if (table) {
      const t = choices?.damage_type;
      const type = typeof t === 'string' && /^[a-z]+$/i.test(t.trim()) ? t.trim().toLowerCase() : undefined;
      if (table.text) out.not_encoded.push(`Property rune ${r}: ${table.text}`);
      if (type === undefined) { out.not_encoded.push(`Property rune ${r}: its damage type isn't chosen, so it adds no resistance`); continue; }
      const node = `resistances.${type}`;
      const value = r === kind ? table.value : table.greater;
      if (RESISTANCES.includes(type)) out.effects.push({ target: node, value, bonus_type: 'resistance' });
      else out.not_encoded.push(`Property rune ${r} (${type}): there's no ${type} resistance on the sheet`);
      if (!table.types.includes(type)) out.breaks.push({ id: `${kind}:${type}`, node, text: `${r}: ${type} isn't one of the types the rune lists (${table.types.join(', ')})` });
      const n = (seen.get(`${kind}:${type}`) ?? 0) + 1;
      seen.set(`${kind}:${type}`, n);
      if (n === 2) out.breaks.push({ id: `${kind}:${type}:twice`, node, text: `Two ${kind} runes give ${type}: each must give a different damage type` });
      continue;
    }
    out.not_encoded.push(kind === 'fortification'
      ? `Property rune ${r}: its flat check on a critical hit isn't encoded, and it raises the Strength the armor needs, so the check and Speed penalties shown may be too small`
      : `Property rune ${r}: not encoded`);
  }
  if (!CATEGORIES.includes(category)) {
    out.not_encoded.push(`Armor category ${sb?.statistics?.category ?? 'not printed'}`);
    if (potency > 0) out.not_encoded.push(`Armor potency +${potency}: not in AC`);
    if (resilient > 0) out.not_encoded.push(`Resilient rune (+${resilient} to saves): not in the saves`);
    return out;
  }
  for (const s of ['fortitude', 'reflex', 'will']) if (resilient > 0) out.effects.push({ target: `saves.${s}`, value: resilient, bonus_type: 'item' });
  out.effects.push({ target: 'armor.worn', value: 1 }, { target: 'armor.rank', from: `rank.armor.${category}`, bonus_type: 'armor_rank' });
  const item = (Number.isFinite(d.ac_bonus?.bonus_value) ? d.ac_bonus.bonus_value : 0) + potency;
  if (item !== 0) out.effects.push({ target: 'ac', value: item, bonus_type: 'item' });
  const cap = d.dex_cap?.bonus_cap;
  out.effects.push(Number.isFinite(cap) ? { target: 'ac', compute: DEX_CAP, args: { cap }, bonus_type: 'ability' } : { target: 'ac', from: 'attributes.dex', bonus_type: 'ability' });
  out.effects.push({ target: 'ac', compute: PROFICIENCY, args: { rank: `rank.armor.${category}` } });
  const penalty = d.speed_penalty?.bonus_value;
  if (Number.isFinite(penalty) && penalty < 0) {
    // No printed Strength value is never met: left out, not Infinity, which JSON would turn into null.
    const strength = sb.statistics?.strength_requirement?.remastered_value;
    const args = Number.isFinite(strength) ? { penalty, strength } : { penalty };
    for (const s of SPEED_NODES()) out.effects.push({ target: s, compute: ARMOR_SPEED, args });
  }
  const traits = (sb.traits ?? []).map((t) => String(t?.name ?? '').toLowerCase()).filter((t) => t && !RARITIES.includes(t));
  // Hindering: "a -5 penalty to all your Speeds (to a minimum of a 5-foot Speed). This is separate from and in addition
  // to the armor's Speed penalty", and Strength doesn't reduce it.
  if (traits.includes('hindering')) for (const s of SPEED_NODES()) out.effects.push({ target: s, value: -5 });
  // Armor specialization, while its category's node (set by a class feature such as Armor Expertise) is above 0.
  const group = String(d.armor_group?.name ?? '').toLowerCase();
  let specText;
  if (category === 'medium' || category === 'heavy') {
    const spec = SPECIALIZATION[group];
    if (spec) {
      // Each group's resistance adds the armor's potency rune: plate's "equal to 1 + the value of the armor's potency rune
      // for medium armor, or 2 + the value of the armor's potency rune for heavy armor" (Player Core p. 272), skeletal's 3
      // and 5 (Treasure Vault p. 8).
      out.effects.push({ target: spec.node, compute: WHEN_NODE, args: { node: `armor_specialization.${category}`, value: spec[category] + potency }, bonus_type: spec.type ?? 'resistance' });
    } else if (group) specText = `Armor specialization (${group}), if you have it: its effect`;
  }
  // Check penalty (Player Core p. 274), untyped, on each Strength- and Dexterity-based skill unless you meet its Strength
  // value. Flexible: "You don't apply its check penalty to Acrobatics or Athletics checks." Noisy: it "applies to Stealth
  // checks even if you have the required Strength modifier."
  const check = d.check_penalty?.bonus_value;
  if (Number.isFinite(check) && check < 0) {
    const strength = sb.statistics?.strength_requirement?.remastered_value;
    const skills = CHECK_SKILLS().filter((s) => !(traits.includes('flexible') && ['acrobatics', 'athletics'].includes(s)));
    for (const s of skills) {
      const args = Number.isFinite(strength) ? { penalty: check, strength } : { penalty: check };
      if (s === 'stealth' && traits.includes('noisy')) args.always = true;
      out.effects.push({ target: `skills.${s}`, compute: ARMOR_CHECK, args });
    }
    if (skills.includes('athletics')) out.not_encoded.push('The check penalty doesn\'t apply to Athletics checks with the attack trait, such as Grapple or Trip; the Athletics number includes it');
  }
  // Every other trait with a rule is listed, a trait this file doesn't know by name, so a new one can't go missing.
  for (const t of traits) if (t !== 'hindering' && !CHECK_TRAITS.includes(t)) out.not_encoded.push(TRAIT_TEXT[t] ?? `The ${t} trait`);
  if (specText) out.not_encoded.push(specText);
  return out;
}

return { armorRules };
})();
const { isBomb, bombVariant, bombDamage, bombMode } = (() => {
// Alchemical bombs (fc82.34, 521-Architect's design on the bead): "Bombs are martial thrown weapons with a range
// increment of 20 feet" (GM Core p. 244; Core Rulebook p. 544). A bomb prints each grade's numbers only in its variant's
// text ("You gain a +1 item bonus to attack rolls. The bomb deals 2d8 fire damage, 2 persistent fire damage, and 2 fire
// splash damage."), so bombMode reads that text into the weapon_modes shape and strikeRules does the rest. If pfsrd2
// prints structured damage on variants one day (bd_521Studios-e2z93), only this file goes.

const TYPES = ['acid', 'bludgeoning', 'cold', 'electricity', 'fire', 'force', 'mental', 'piercing', 'poison', 'slashing', 'sonic', 'spirit', 'vitality',
  'void', 'bleed', 'good', 'evil', 'lawful', 'chaotic', 'positive', 'negative', 'precision'];
// A damage clause: an amount, then any of persistent, nonlethal, additional, a type and splash, then "damage", and a
// target it's limited to ("to nindorus", "to applicable targets"), which is a switch.
const CLAUSE = new RegExp(String.raw`\b(\d+d\d+|\d+)(?: points of)? (persistent )?(nonlethal )?(?:additional )?(${TYPES.join('|')}) (persistent )?(splash )?damage(?: to (nindorus|applicable targets))?`, 'gi');
// Anything that looks like an amount of damage: a number shortly before "damage" in one clause. Each must be a CLAUSE.
const LOOSE = /\b\d+(?:d\d+)?\b[^.,;]{0,40}?\bdamage\b/gi;
// "+2 bonus to attack rolls" (Necrotic Bomb) is read as the item bonus every other grade prints.
const BONUS = /\+(\d+) (?:item )?bonus to attack rolls|item bonus is \+(\d+)/i;

const lower = (x) => String(x ?? '').toLowerCase();
const isBomb = (json) => (json?.stat_block?.traits ?? []).some((t) => lower(t?.name) === 'bomb');

// The grade a bomb is used at: the one named, else the only one. { variant } or { error } (a step waits) or { choose }
// (several and none named: no Strike, a not_encoded line).
function bombVariant(json, name) {
  const vs = (json?.stat_block?.variants ?? []).filter((v) => typeof v?.name === 'string');
  if (name !== undefined) {
    const v = vs.find((x) => x.name === name);
    return v ? { variant: v } : { error: `${json?.name} has no grade ${JSON.stringify(name)}` };
  }
  if (vs.length > 1) return { choose: vs.map((v) => v.name) };
  return { variant: vs[0] ?? { name: json?.name, text: json?.stat_block?.text } };
}

// The text's damage: { damage, unread }, every clause read or none (521-Architect: half a formula looks right and isn't).
function bombDamage(text) {
  const t = String(text ?? '');
  const read = [...t.matchAll(CLAUSE)];
  const covered = (m) => read.some((r) => m.index >= r.index && m.index < r.index + r[0].length);
  // "deals the listed force damage" with no list (Aether Marbles prints no grades) is a clause it can't read.
  const unread = [...t.matchAll(LOOSE)].filter((m) => !covered(m)).map((m) => m[0]).concat(t.match(/\bthe listed [^.,;]{0,40}?\bdamage\b/gi) ?? []);
  if (unread.length) return { damage: [], unread };
  const damage = read.map(([, amount, p1, nonlethal, type, p2, splash, to]) => {
    const dice = /^(\d+)d(\d+)$/.exec(amount);
    return {
      damage_type: type.toLowerCase(), formula: amount, ...(dice ? { dice_count: Number(dice[1]), die_size: Number(dice[2]) } : {}),
      ...(p1 || p2 ? { persistent: true } : {}), ...(splash ? { splash: true } : {}), ...(nonlethal ? { nonlethal: true } : {}),
      ...(to ? { against: to.toLowerCase() } : {}), subtype: 'attack_damage', type: 'stat_block_section',
    };
  });
  return { damage, unread };
}

// The variant as a ranged weapon mode: martial, bomb group, 20 feet, its item bonus and damage. Splash takes Strength
// off the damage (strikeRules reads it); data_traits puts thrown in the Strike's data without printing a Thrown trait.
function bombMode(json, variant) {
  const text = variant?.text ?? '';
  const { damage, unread } = bombDamage(text);
  const bonus = BONUS.exec(text);
  const n = bonus ? Number(bonus[1] ?? bonus[2]) : 0;
  const not_encoded = [
    ...(unread.length ? [`${variant.name}: its damage isn't read ("${text}"), so its Strike has none`] : []),
    // A bonus worded some other way is said, never dropped.
    ...(!bonus && /bonus to attack/i.test(text) ? [`${variant.name}: its attack bonus isn't read ("${text}")`] : []),
  ];
  return {
    not_encoded,
    mode: {
      subtype: 'ranged', type: 'stat_block_section', hands: '1', attack_only: true, data_traits: ['thrown'],
      range: { range: 20, unit: 'feet', text: '20 ft.', subtype: 'range', type: 'stat_block_section' },
      // Bomb critical specialization (Player Core p. 283).
      weapon_group: { name: 'Bomb', text: "Increase the radius of the bomb's splash damage (if any) to 10 feet." },
      // Not modifiers: those read as a potency rune, which would name the gear '+1 …'. A bomb takes no runes.
      ...(n ? { item_bonus: n } : {}),
      damage,
    },
  };
}

return { isBomb, bombVariant, bombDamage, bombMode };
})();
const { SIZE_AT, characterDocument, play, gaining } = (() => {
// The character document (format 0.1, labs.md §7 and §13 step 3; doc 14, step 4 PR 4): build()'s result written as
// a pf2e stat block plus the character section. The wrappers are fixed here; the facts (size, traits, languages,
// sources) come from the published records the applications carry (record.json); the numbers come from the graph.
// Every list is in a fixed order, whatever order the steps were stored in.










// The vetted modules a character's condition lines use (fc82.29 part 2): play() loads conditions without the host's
// registry. Made on first use: in goja's bundle the modules may not be defined yet when this file is.
let conditionModules;
const CONDITION_MODULES = () => {
  if (!conditionModules) {
    conditionModules = new Registry();
    for (const [id, fn] of Object.entries(MODULES)) conditionModules.addModule(id, fn);
  }
  return conditionModules;
};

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
// A line's or situational entry's switch (fc82.21): its label ignoring case, and whether it's a situation.
const keyOf = (x) => switchKey(x.situation ? { situation: x.against } : { against: x.against });
const vs = (x) => `${x.situation ? '' : 'vs. '}${x.against}`;
const sw = (x) => (x.situation ? { situation: x.against } : { against: x.against });
const PARTS = ['count', 'die', 'flat'];
// A damage component's count, die and flat situational entries by switch, each key worked out once: { count: Map(key
// -> entry), die, flat }.
const bySwitch = (c) => Object.fromEntries(PARTS.map((p) => [p, new Map((c[p].situational ?? []).map((y) => [keyOf(y), y]))]));
// The switches on any of them: [key, a situational entry], each once, in key order.
const switchesOn = (s) => {
  const keys = new Map();
  for (const p of PARTS) for (const [k, x] of s[p]) if (!keys.has(k)) keys.set(k, x);
  return [...keys].sort(([a], [b]) => cmp(a, b));
};
const onDice = (s, k) => s.count.has(k) || s.die.has(k);
// A component's formula from its count, die and flat explain()s, each in switch k's situation if it has one there.
// Each .situational entry already holds that switch's total, so one explain serves every switch (521-Architect on #132:
// a view per switch was cubic in the switches).
const formulaFrom = (c, s, k) => damageFormula(...PARTS.map((p) => s[p].get(k)?.resolved ?? c[p].resolved));
const words = (c) => `${c.persistent ? 'persistent ' : ''}${c.splash ? 'splash ' : ''}${c.type}`;
const section = (subtype, rest = {}) => ({ ...rest, subtype, type: 'stat_block_section' });
const title = (id) => id.split('_').map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
const ordinal = (n) => `${n}${[11, 12, 13].includes(n % 100) ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] ?? 'th'}`;
// Names by name, Common first (languages).
const byName = (first) => (a, b) => (b.name === first) - (a.name === first) || cmp(a.name, b.name);

// The ref the character section shows: a published ref as the step had it, or a user-written record's { name, lab }.
// A record written in a give step has no ref: it's named, with the step that holds it (fc82.19 c).
const refOf = (a) => (a.ref?.lab ? { name: a.record.name ?? a.ref.json?.name, lab: a.ref.lab }
  : a.ref ?? (a.how === 'given' ? { ...(typeof a.record.name === 'string' ? { name: a.record.name } : {}), step: a.path } : undefined));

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

// Returns { json, paths }. json is the document. paths (fc82.19) is its companion, never in the exported file: keyed by
// JSON pointer into json, each value { app?, node? }: the application path (or paths) a part came from, and the node a
// number is read from, for a host to show where it came from (explain(node), and the application's record). skipped, only
// when there are any: list entries the document couldn't write, each { list, id, why } (fc82.10).
function characterDocument(result, opts) {
  const { json, paths, skipped } = write(result, opts, result.graph, false);
  return { json, paths, ...(skipped.length ? { skipped } : {}) };
}

// The writer, from the build's graph (the document) or from a view with switches on (play()'s drawn, fc82.21). Which
// Strikes, gear and feats there are always comes from the build's own graph: a switch never adds or removes one. drawn
// lists every damage component, keyed ones too, never as notes; components gives each Strike component's place.
function write(result, { name, license } = {}, graph, drawn) {
  const { applications, picks } = result;
  const has = new Set(graph.names());
  const value = (n) => (has.has(n) ? graph.resolve(n) : 0);
  const paths = {};
  const place = (pointer, fields) => { paths[pointer] = { ...paths[pointer], ...fields }; };
  const component = new Map(); // a damage formula's pointer -> its component in the damage node, for paths.rule
  const components = []; // each Strike component written: { pointer (its formula's), node, i, c (its explain) }
  // A node's situational lines (against, doc 02), as pfsrd2 prints a creature's: "+2 status vs. emotion", the type left
  // out when untyped. One per label, the difference it makes; a label that changes nothing isn't printed.
  const situations = (n) => {
    if (!has.has(n)) return [];
    const resolved = graph.resolve(n);
    return (graph.situational(n) ?? []).flatMap((x) => {
      const lines = x.modifiers.filter((m) => m.against !== undefined && keyOf(m) === keyOf(x) && m.kept);
      const types = [...new Set(lines.map((m) => m.bonus_type))];
      const change = x.resolved - resolved;
      // The type only when the lines count in full: +2 status vs. emotion over an always-on +1 status adds 1, and
      // "+1 status" would read as a second status bonus that doesn't stack (521-Architect, #127).
      const whole = lines.reduce((sum, m) => sum + m.value, 0) === change;
      return change === 0 ? [] : [{ against: x.against, ...(x.situation ? { situation: true } : {}), value: change, type: whole && types.length === 1 && types[0] !== 'untyped' ? types[0] : undefined, sources: lines.map((m) => m.source).sort() }];
    });
  };
  // A situation ('in forests') is printed as written, with no "vs." (fc82.19).
  const note = (x, to = '') => section('modifier', { name: `${x.value < 0 ? x.value : `+${x.value}`}${x.type ? ` ${x.type}` : ''}${to} ${vs(x)}` });
  // The application answering root/<slot>: the smallest step id if a slot was answered twice (marked by build()).
  const top = Object.fromEntries(TOP.map((t) => [t, applications.filter((a) => a.slot === `root/${t}`).sort((a, b) => cmp(a.path, b.path))[0]]));
  const ancestry = top.ancestry?.record.json?.ancestry ?? {};
  const size = sizeOf(top.ancestry, ancestry, picks);

  const sources = [];
  for (const t of TOP) {
    for (const s of top[t]?.record.json?.sources ?? []) if (!sources.some((o) => o.name === s.name && o.page === s.page)) sources.push(s);
  }
  // Traits, languages and senses: the build's lists (fc82.2), each entry by its printed name, else its id in title case.
  // Each is [entry id, what's written], so paths can name the entry's sources (fc82.19).
  const held = (list) => (result.held?.[list] ?? []).map((e) => [e.id, e.name ?? title(e.id)]);
  // A trait entry with its published ids (aonid, game_id, entry_id) carries them, as pfsrd2-data writes a trait (fc82.14).
  const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
  const traitList = (result.held?.traits ?? []).map((e) => [e.id, e.name ?? title(e.id), e]).filter(([, t]) => !RARITY.has(t.toLowerCase()))
    .map(([id, t, e]) => [id, { name: t, type: 'trait', ...(Number.isInteger(e.aonid) && /^[0-9a-f]{32}$/.test(e.game_id ?? '') && UUID.test(e.entry_id ?? '')
      ? { 'game-obj': 'Traits', 'game-id': e.game_id, 'entry-id': e.entry_id, link: { alt: t, aonid: e.aonid, 'game-obj': 'Traits', name: t, type: 'link' } } : {}) }]);
  const languageList = held('languages').map(([id, l]) => [id, section('language', { name: l })]).sort(([, a], [, b]) => byName('Common')(a, b));
  // The strongest of a vision family shows; held keeps every entry.
  const sensed = new Set((result.held?.senses ?? []).map((e) => e.id));
  const weaker = { low_light_vision: ['darkvision', 'greater_darkvision'], darkvision: ['greater_darkvision'] };
  const senseList = (result.held?.senses ?? []).filter((e) => !(weaker[e.id] ?? []).some((w) => sensed.has(w)))
    .map((e) => [e.id, section('ability', {
      name: e.name ?? title(e.id), ability_type: 'special_sense',
      // As monsters in pfsrd2-data write "imprecise scent 30 feet": acuity a modifier, range in feet.
      ...(typeof e.acuity === 'string' ? { modifiers: [section('modifier', { name: e.acuity })] } : {}),
      ...(Number.isFinite(e.range) ? { range: section('range', { range: e.range, text: `${e.range} feet`, unit: 'feet' }) } : {}),
    })]);
  const [traits, languages, senses] = [traitList, languageList, senseList].map((list) => list.map(([, x]) => x));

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
    const k = keys.at(-1);
    const listed = keys.length === 2 && (keys[0] === 'skills' || keys[0] === 'weapon_groups' || keys[0] === 'weapon_groups_advanced');
    // weapon_groups_advanced is optional (fc82.7): the key appears with its first trained group.
    if (keys[0] === 'weapon_groups_advanced' && keys.length === 2 && graph.resolve(n) > 0) proficiencies.weapon_groups_advanced ??= {};
    const parent = keys.slice(0, -1).reduce((o, x) => o?.[x], proficiencies);
    if (!parent || typeof parent !== 'object' || typeof parent[k] === 'object') continue;
    const r = graph.resolve(n);
    if (Object.hasOwn(parent, k) || (listed && r > 0)) parent[k] = r;
  }
  for (const list of ['skills', 'weapon_groups', 'weapon_groups_advanced']) if (proficiencies[list]) proficiencies[list] = Object.fromEntries(Object.entries(proficiencies[list]).sort(([a], [b]) => cmp(a, b)));

  const crossedOut = new Set((result.crossed ?? []).filter((c) => c.line === undefined).map((c) => c.app));
  // The favored weapon (fc82.54): the rank, and the names print gives.
  const favored = [...new Set(applications.filter((a) => a.record.type === 'deity' && !crossedOut.has(a.path)).flatMap((a) => a.record.json?.deity?.devotee_benefits?.favored_weapon ?? []).map((w) => w?.name).filter((n) => typeof n === 'string'))];
  if (favored.length && graph.resolve('rank.weapons.favored') > 0) proficiencies.favored_weapon = { rank: graph.resolve('rank.weapons.favored'), weapons: favored };

  const key = picks.filter((p) => p.slot.endsWith('/key-attribute')).sort((a, b) => cmp(a.step, b.step))[0];
  const givenApps = applications.filter((a) => a.how === 'given').sort((a, b) => a.level - b.level || cmp(a.path, b.path));
  // What a feat's own value choices hold, by choice id, with printed names (fc82.39: "Assurance (Athletics)"): a grant's
  // answer first, then people's picks by step id.
  // A pick of a Lore something else made (Assurance's) takes the Lore's own name.
  const loreName = (c, s) => {
    const label = (c.new ?? c.made) === 'skill' && graph.hasNode(`rank.skills.${s}`) ? graph.explain(`rank.skills.${s}`).data?.label : undefined;
    return label !== s ? label : undefined;
  };
  const picked = (a) => {
    // A prepared spell is in its spells block.
    const of = (a.record.choices ?? []).filter((c) => !c.prepares).map((c) => [c.id, picks.filter((p) => p.slot === `${a.path}/${c.id}` && typeof p.value === 'string')
      .sort((p, q) => (q.grant !== undefined) - (p.grant !== undefined) || cmp(p.step ?? '', q.step ?? '')).map((p) => ({ id: p.value, name: p.name || loreName(c, p.value) || title(p.value), ...(c.daily === true ? { daily: true } : {}) }))]).filter(([, ps]) => ps.length);
    return of.length ? { picks: Object.fromEntries(of) } : {};
  };
  // A grant shown only while a node is above 0 (Warpriest's Deadly Simplicity, fc82.54).
  const hidden = (a) => typeof a.via?.shown_while === 'string' && (has.has(a.via.shown_while) ? graph.resolve(a.via.shown_while) : 0) <= 0;
  const feats = applications.filter((a) => a.record.type === 'feat' && !hidden(a))
    .map((a) => ({ level: a.level, kind: KINDS.includes(a.via?.feat_kind) ? a.via.feat_kind : 'bonus', slot: a.slot, feat: refOf(a), ...picked(a), ...(a.via?.daily === true ? { daily: true } : {}), path: a.path }))
    .sort((a, b) => a.level - b.level || KINDS.indexOf(a.kind) - KINDS.indexOf(b.kind) || cmp(a.slot ?? '', b.slot ?? '') || cmp(a.path, b.path));
  const features = applications.filter((a) => a.record.type === 'class_feature')
    .map((a) => ({ level: a.level, slot: a.slot, name: a.record.name, path: a.path }))
    .sort((a, b) => a.level - b.level || cmp(a.slot ?? '', b.slot ?? '') || cmp(a.path, b.path)); // a given one has no slot: first
  // A class's subclass (fc82.41: the Rogue's racket), with what its own choices hold.
  const subclasses = applications.filter((a) => a.record.type === 'subclass')
    .map((a) => ({ level: a.level, ...(a.slot !== undefined ? { slot: a.slot } : {}), kind: a.record.kind, subclass: refOf(a), ...picked(a), path: a.path }))
    .sort((a, b) => a.level - b.level || cmp(a.slot ?? '', b.slot ?? '') || cmp(a.path, b.path));
  // The deity a class's Deity feature holds (fc82.54), written as a subclass is.
  const deities = applications.filter((a) => a.record.type === 'deity')
    .map((a) => ({ level: a.level, ...(a.slot !== undefined ? { slot: a.slot } : {}), deity: refOf(a), ...picked(a), path: a.path }))
    .sort((a, b) => a.level - b.level || cmp(a.slot ?? '', b.slot ?? '') || cmp(a.path, b.path));
  // A class's learned spells (the Wizard's spellbook), cantrips first, then by rank and name. One a person's own effect adds
  // without a name, or a rank from 1 to 10, is skipped and reported.
  const skipped = [];
  const isCantrip = (e) => Array.isArray(e.traits) && e.traits.includes('cantrip');
  const readable = (e) => typeof e.name === 'string' && e.name.trim() !== '' && Number.isInteger(e.level) && e.level >= 1 && e.level <= 10;
  // Its ref is its pick's, never one a person's own effect wrote.
  const adders = new Map(applications.filter((a) => a.via?.adds !== undefined).map((a) => [`${a.record.id}@${a.path}`, a]));
  // One no pick gave (a muse's spell) has its AoN id instead.
  const learnedRef = (e, list) => { const a = e.sources.map((s) => adders.get(s)).find((x) => (x?.via.adds?.list ?? x?.via.adds) === list); return a ? { ref: refOf(a) } : Number.isInteger(e.aonid) ? { aonid: e.aonid } : {}; };
  // The signature spells: entries the picks of a signature choice name.
  const signed = new Set(picks.filter((p) => p.choice.signature === true).map((p) => `${p.choice.from?.list}\u0000${p.value}`));
  const learnedOf = (node) => (result.held?.[`${node}.learned`] ?? []).filter(readable)
    .sort((a, b) => isCantrip(b) - isCantrip(a) || a.level - b.level || cmp(a.name, b.name) || cmp(a.id, b.id));
  // A divine font (fc82.54): its slots, at the highest rank the class has below 10th, and the spell they hold.
  const fontSpells = () => [...new Map([...(result.held?.['deity.font'] ?? []), ...(result.held?.['deity.font_versatile'] ?? [])]
    .filter((e) => typeof e.name === 'string' && Number.isInteger(e.aonid)).map((e) => [e.id, e])).values()];
  const fontOf = (node, slots) => {
    const spells = fontSpells();
    const n = has.has(`${node}.font_slots`) ? graph.resolve(`${node}.font_slots`) : 0;
    const rank = Math.max(0, ...Object.keys(slots).map(Number).filter((r) => r < 10));
    return n > 0 && rank > 0 && spells.length ? { font: { slots: n, rank, spells: spells.map((e) => e.name) } } : {};
  };
  // Each spellcasting class's numbers (fc82.42), in the classes' order: what print gives, and the slots of each rank it has. Not a
  // class crossed out whole; one picked twice is listed once. A homemade record's own node can have no data.
  const casters = applications.filter((a) => a.record.type === 'class' && typeof a.record.name === 'string' && !crossedOut.has(a.path));
  const spellcasting = casters.filter((a, i) => casters.findIndex((b) => entryId(b.record.name) === entryId(a.record.name)) === i).flatMap((a) => {
    const node = `spellcasting.${entryId(a.record.name)}`;
    if (!has.has(`rank.${node}`) || graph.resolve(`rank.${node}`) === 0) return []; // a Ranger with no warden spells casts none
    const { tradition: printed, type } = graph.explain(`rank.${node}`).data ?? {};
    // A Witch's is its patron's (fc82.58), on a list; two patrons of two traditions name none.
    const given = result.held?.[`${node}.tradition`] ?? [];
    const tradition = printed ?? (given.length === 1 && TRADITIONS.includes(given[0].id) ? given[0].id : undefined);
    const attribute = has.has(`${node}.attack`) ? graph.explain(`${node}.attack`).data?.attribute : undefined;
    const slots = Object.fromEntries([1, 2, 3, 4, 5, 6, 7, 8, 9, 10].filter((r) => has.has(`${node}.slots.${r}`) && graph.resolve(`${node}.slots.${r}`) > 0).map((r) => [r, graph.resolve(`${node}.slots.${r}`)]));
    return [{ node, class: a.record.name, ...(tradition ? { tradition } : {}), ...(type ? { type } : {}), rank: graph.resolve(`rank.${node}`),
      ...(attribute ? { attribute, attack: graph.resolve(`${node}.attack`), dc: graph.resolve(`${node}.dc`) } : {}),
      ...(has.has(`${node}.cantrips`) ? { cantrips: graph.resolve(`${node}.cantrips`), slots } : {}),
      ...fontOf(node, slots),
      ...((l) => (l.length ? { learned: l } : {}))(learnedOf(node).map((e) => ({ name: e.name, rank: e.level, ...(Number.isInteger(e.own_level) && e.own_level > 0 && e.own_level !== e.level ? { own_rank: e.own_level } : {}), ...(isCantrip(e) ? { cantrip: true } : {}), ...(signed.has(`${node}.learned\u0000${e.id}`) ? { signature: true } : {}), ...learnedRef(e, `${node}.learned`) }))) }];
  });
  const character = {
    ...Object.fromEntries(TOP.map((t) => [t, top[t] ? refOf(top[t]) : null])),
    key_attribute: key?.value ?? null,
    class_dc: 0,
    proficiencies,
    attribute_boosts: picks.filter((p) => (p.choice.effects ?? []).some((e) => e.target === 'boosts.{pick}'))
      .map((p) => ({ level: p.level, slot: p.slot, attribute: p.value }))
      .sort((a, b) => a.level - b.level || cmp(a.slot, b.slot) || ATTRIBUTES.indexOf(a.attribute) - ATTRIBUTES.indexOf(b.attribute)),
    feats: feats.map(({ path, ...f }) => f),
    class_features: features.map(({ path, ...f }) => f),
    ...(subclasses.length ? { subclasses: subclasses.map(({ path, ...s }) => s) } : {}),
    ...(deities.length ? { deities: deities.map(({ path, ...x }) => x) } : {}),
    ...(spellcasting.length ? { spellcasting: spellcasting.map(({ node, ...s }) => s) } : {}),
    // Everything put on the character without a slot (fc82.19 c): by level, then step id. A given feat or class feature
    // is in feats or class_features too, with no slot.
    // Notes (fc82.19, labs.md §3): by step id, each naming what it's about, never a place on the sheet.
    notes: (result.notes ?? []).map((n) => ({ step: n.step, on: n.on, text: n.text })),
    given: givenApps.map((a) => {
      const name = a.record.name ?? a.record.json?.name;
      const text = a.record.text ?? a.record.json?.text;
      return { level: a.level, ...(typeof name === 'string' ? { name } : {}), ...(typeof text === 'string' ? { text } : {}),
        ...(a.why !== undefined ? { why: a.why } : {}), ...(a.ref ? { ref: refOf(a) } : {}) };
    }),
    // Crossed out (fc82.20): by step id, so the host draws the struck-through row and an export says so. Only when there are any.
    ...((result.crossed ?? []).length ? { crossed: result.crossed.map((c) => {
      const a = applications.find((x) => x.path === c.app);
      const label = a?.record.name ?? a?.record.json?.name;
      const why = result.marks?.find((m) => m.code === 'crossed_out' && m.step === c.step)?.why;
      return { step: c.step, app: c.app, ...(why !== undefined ? { why } : {}), ...(typeof label === 'string' ? { name: label } : {}), ...(c.line !== undefined ? { line: c.line } : {}) };
    }) } : {}),
  };
  const familiar = familiarSection({ result, graph, value, live: applications.filter((a) => !crossedOut.has(a.path) && !hidden(a)), picked, spellcasting, section, title, place });
  if (familiar) character.familiar = familiar;
  const featApps = feats.map((f) => f.path);
  const featureApps = features.map((f) => f.path);

  const doc = graph.applyTo({ name, type: 'character', ...(license ? { license } : {}), stat_block, character });
  const sb = doc.stat_block;
  for (const m of sb.offense.speed.movement) m.name = `${m.value} feet`;
  // Other Speeds and resistances (fc82.6), as pfsrd2-data writes a monster's: "climb 20 feet"; cold 1 under hitpoints.
  for (const s of SPEEDS) if (value(`speed.${s}`) > 0) sb.offense.speed.movement.push(section('speed', { movement_type: s, name: `${s} ${value(`speed.${s}`)} feet`, value: value(`speed.${s}`) }));
  // No land Speed (an aquatic animal's) is no walk entry, as pfsrd2-data writes a swimming monster's.
  if (sb.offense.speed.movement.length > 1 && sb.offense.speed.movement[0].value <= 0) sb.offense.speed.movement.shift();
  const resistances = RESISTANCES.filter((r) => value(`resistances.${r}`) > 0).map((r) => section('resistance', { name: r, value: value(`resistances.${r}`) }));
  if (resistances.length) sb.defense.hitpoints[0].resistances = resistances;
  // Chain and wood armor specialization (fc82.18, Core Rulebook p. 275, Treasure Vault p. 9): an ability with its number,
  // named for the armor when an armor's line counts in the node, and for the effect when only a given bonus does.
  const armorApps = new Set(applications.filter((a) => a.how === 'equipped' && a.record.json?.stat_block && gearKind(a.record.json) === 'armor').map((a) => a.path));
  // Named for the armor whenever a worn armor's line is above 0 (521-Architect): an untyped or larger given bonus on top doesn't
  // change that the specialization is active; explain() shows which line counts.
  const fromArmor = (n) => graph.explain(n).modifiers.some((m) => m.value > 0 && armorApps.has(String(m.source).slice(String(m.source).lastIndexOf('@') + 1)));
  const critical = [];
  for (const [n, group, other, text, extra] of [
    ['armor_specialization.critical_reduction', 'chain', 'Critical damage reduction',
      (v) => `Reduce the damage from critical hits against you by ${v}. This can't reduce the damage to less than the damage rolled for the hit before doubling for a critical hit.`, () => ({})],
    ['armor_specialization.critical_retaliation', 'wood', 'Critical retaliation',
      // The type goes in damage, as pfsrd2's ability schema has it (additionalProperties false: no damage_type on an ability).
      (v) => `If a foe critically hits you with a melee unarmed attack or critically hits you with any melee attack while adjacent to you, it takes ${v} piercing damage.`,
      (v) => ({ damage: [section('attack_damage', { formula: String(v), damage_type: 'piercing' })] })],
  ]) {
    const v = value(n);
    if (v > 0) critical.push([n, section('ability', { ability_type: 'automatic', name: fromArmor(n) ? `Armor Specialization (${group})` : other, text: text(v), value: v, ...extra(v) })]);
  }
  if (critical.length) (sb.defense.automatic_abilities ??= []).push(...critical.map(([, a]) => a));

  // Gear: everything equipped (an equip step's application) that has a published record, by step id. Strikes: every
  // application whose overlay lists them, equipped or granted (a heritage's claws), by application path (so by the
  // step that brought it, a grant under its record's step), then the overlay's order
  // (strikes: { <id>: { mode, kind } }). The printed parts come from the published record, the numbers from its
  // nodes (doc 14 §1).
  const byPath = (a, b) => cmp(a.path, b.path);
  const equipped = applications.filter((a) => a.how === 'equipped' && a.record.json?.stat_block).sort(byPath);
  for (const a of equipped) {
    const entry = gearEntry(a.record.json);
    if (gearKind(a.record.json) === 'shield' && shieldStats(a.record.json).length) entry.modifiers = shieldStats(a.record.json);
    sb.gear.push(entry);
  }
  for (const a of applications.filter((x) => x.record.strikes).sort(byPath)) {
    // A grant shown only while a node is above 0 and nothing else applies its record (the root's Fist, which an
    // animal attack replaces, or a picked Fist repeats).
    if (typeof a.via?.shown_while === 'string' && (hidden(a) || applications.some((b, i) => b !== a && b.record.id === a.record.id && !hidden(b) && (typeof b.via?.shown_while !== 'string' || i < applications.indexOf(a))))) continue;
    const item = a.record.json;
    for (const [id, s] of Object.entries(a.record.strikes)) {
      const mode = strikeMode(item, s);
      // A mistake in the overlay, not in the build: say so.
      if (!mode) throw new Error(`${a.record.id}: Strike ${id} uses weapon mode ${JSON.stringify(s?.mode)}, which ${item?.name ?? 'its published record'} lacks`);
      const at = strikeKind(mode, s);
      const n = `strikes.${a.path}.${id}`;
      const label = strikeLabel(at);
      // The printed components first, then appended ones; a printed one's situational lines go in its notes. A component
      // with a switch ("+1d6 persistent vitality vs. undead") is a note on the first one, never in the list a reader adds
      // up; the document is always the default state, every switch off (fc82.21).
      const all = has.has(`${n}.damage.0.count`) ? graph.explain(`${n}.damage`).components.map((c, i) => [c, i]).filter(([c]) => !c.passthrough && !c.absent) : [];
      const damage = drawn ? all : all.filter(([c]) => c.against === undefined);
      // Its words keep persistent, splash and its own notes; a line on it with another switch is a note of both.
      // Read in one view with its own switch on, only its three numbers: their situational entries are then "its switch
      // plus that one".
      const keyed = drawn ? [] : all.filter(([c]) => c.against !== undefined).flatMap(([c, i]) => {
        const view = graph.view([sw(c)]);
        const on = Object.fromEntries(PARTS.map((p) => [p, view.explain(`${n}.damage.${c.source !== undefined ? appendSegment(c.source, c.id) : i}.${p}`)]));
        const s = bySwitch(on);
        const tail = c.notes ? ` (${c.notes})` : '';
        const own = formulaFrom(on, s);
        return [`+${own} ${words(c)} ${vs(c)}${tail}`, ...switchesOn(s).flatMap(([k, x]) => {
          const f = formulaFrom(on, s, k);
          return f === own ? [] : [`+${f} ${words(c)} ${vs(c)}, ${vs(x)}${tail}`];
        })];
      });
      const where = `/stat_block/offense/offensive_actions/${sb.offense.offensive_actions.length}`;
      // A lower multiple attack penalty (Flurry) is a note of its own: "+2 to your second attack vs. your hunted prey".
      const attack = [...situations(`${n}.attack`).map((x) => note(x)), ...[['map2', ' to your second attack'], ['map3', ' to your third and later attacks']]
        .flatMap(([m, to]) => situations(`${n}.${m}`).map((x) => note({ ...x, ...(x.type === 'multiple_attack' ? { type: undefined } : {}) }, to)))];
      sb.offense.offensive_actions.push(section('offensive_action', {
        name: label, offensive_action_type: 'attack',
        attack: section('attack', {
          name: label, attack_type: at, weapon: String(mode.name ?? item.name).toLowerCase(),
          // modifiers: our one addition to pfsrd2's attack_bonus (doc 14), shaped as a save's.
          bonus: section('attack_bonus', { bonuses: ['attack', 'map2', 'map3'].map((k) => value(`${n}.${k}`)), ...(attack.length ? { modifiers: attack } : {}) }),
          // A component keeps its other fields (persistent, notes), as applyTo keeps an appended one's.
          // The Strike's data (group, traits…) is for where, not print (fc82.19).
          damage: damage.map(([c, i], j) => {
            const { formula, type, source, id, count, die, flat, against, situation, off, ...rest } = c;
            // A switch on its count or die is its formula in that situation, "2d4 vs. unholy targets"; one on its flat
            // alone is "+2 vs. undead". A switch on both is the one formula.
            const s = bySwitch(c);
            // In drawn, a keyed component that's off keeps the note of what a line under its own switch makes it ("2d6 vs.
            // undead"); on, the view no longer lists that switch (521-Architect on #134).
            const dice = switchesOn(s).filter(([k]) => onDice(s, k)).flatMap(([k, x]) => {
              const f = formulaFrom(c, s, k);
              return f === formula ? [] : [[k, `${f} ${vs(x)}`]];
            });
            const flats = situations(`${n}.damage.${source !== undefined ? appendSegment(source, id) : i}.flat`).filter((x) => !onDice(s, keyOf(x)));
            const notes = [rest.notes, ...dice.map(([, t]) => t), ...flats.map((x) => note(x).name), ...(j === 0 ? keyed : [])].filter(Boolean);
            return section('attack_damage', {
              ...Object.fromEntries(Object.entries(rest).filter(([k]) => !STRIKE_DATA.includes(k) && k !== 'rune')), ...(notes.length ? { notes: notes.join(', ') } : {}), formula, damage_type: type });
          }),
          // Reload from 1 (fc82.32, yf4yg): strikeTraits writes it, with its unit.
          traits: strikeTraits(item, mode, at),
        }),
      }));
      place(where, { app: a.path });
      ['attack', 'map2', 'map3'].forEach((k, i) => place(`${where}/attack/bonus/bonuses/${i}`, { app: a.path, node: `${n}.${k}` }));
      damage.forEach(([c, i], j) => {
        place(`${where}/attack/damage/${j}/formula`, { app: a.path, node: `${n}.damage` });
        component.set(`${where}/attack/damage/${j}/formula`, i);
        components.push({ pointer: `${where}/attack/damage/${j}/formula`, node: `${n}.damage`, i, c });
      });
    }
  }
  // Innate spells (fc82.10, 521-Architect's design on the bead): the spells.innate list, one '<Tradition> Innate Spells'
  // action per tradition, as pfsrd2-data writes a creature's. Only cantrips so far: "A cantrip is heightened to a spell rank
  // equal to half your level rounded up" (Seer Elf, Player Core p. 47), worked out here. An entry without a usable name, tradition or aonid is skipped and reported.
  const innate = {};
  for (const e of result.held?.['spells.innate'] ?? []) {
    const why = typeof e.name !== 'string' || e.name.trim() === '' ? 'no name'
      : !TRADITIONS.includes(e.tradition) ? 'no tradition' : e.cantrip !== true ? 'only cantrips so far' : !Number.isInteger(e.aonid) ? 'no aonid' : undefined;
    if (why) { skipped.push({ list: 'spells.innate', id: e.id, why }); continue; }
    const m = (innate[e.tradition] ??= new Map());
    if (!m.has(e.name.toLowerCase())) m.set(e.name.toLowerCase(), e); // one spell twice in a tradition: listed once, the first
  }
  const rank = Math.ceil(value('level') / 2);
  // Every tradition's block carries the spell attack and DC (fc82.32), as a printed creature's does.
  const dc = value('spells.innate_dc');
  for (const t of TRADITIONS.filter((x) => innate[x])) {
    const name = `${title(t)} Innate Spells`;
    const where = `/stat_block/offense/offensive_actions/${sb.offense.offensive_actions.length}/spells`;
    place(`${where}/saving_throw/dc`, { node: 'spells.innate_dc' });
    place(`${where}/spell_attack`, { node: 'spells.innate_attack' });
    sb.offense.offensive_actions.push(section('offensive_action', { name, offensive_action_type: 'spells', spells: section('spells', {
      name, saving_throw: section('save_dc', { dc, text: `DC ${dc}` }), spell_attack: value('spells.innate_attack'), spell_tradition: title(t), spell_type: 'Innate Spells',
      spell_list: [section('spell_list', { cantrips: true, level: rank, level_text: `(${ordinal(rank)})`, spells: [...innate[t].values()].map((e) => section('spell', {
        name: e.name, count: 1, links: [{ alt: e.name, aonid: e.aonid, 'game-obj': 'Spells', name: e.name, type: 'link' }],
      })) })],
    }) }));
  }

  // Prepared spells (fc82.42): the picks of the choices that prepare one, by the slot's rank, highest first and cantrips last,
  // with a repeat counted, as pfsrd2-data writes a creature's "Arcane Prepared Spells".
  // A spontaneous caster's (the Bard's) has the whole repertoire, with each rank's slots on its last spell, as a creature's has.
  // A Cleric prepares from the whole list, so its picks are the spells themselves; the font's spell is listed with its slots.
  const pickedSpells = applications.filter((a) => a.via?.prepares && a.record.entry && !crossedOut.has(a.path)).sort((a, b) => cmp(a.path, b.path));
  for (const { node, tradition, type, attack, dc, learned, slots, font } of spellcasting) {
    for (const e of (result.held?.[`${node}.learned`] ?? []).filter((x) => !readable(x))) skipped.push({ list: `${node}.learned`, id: e.id, why: 'no name, or no rank from 1 to 10' });
    const book = new Map((learned ? learnedOf(node) : []).map((e) => [e.id, e]));
    const ranks = new Map(); // rank, 0 for cantrips -> entry -> how many
    for (const p of picks.filter((x) => x.choice.prepares && !x.choice.prepares.font && `spellcasting.${x.choice.prepares.class}` === node)) {
      const e = book.get(p.value);
      if (!e) { skipped.push({ list: `${node}.learned`, id: p.value, why: 'prepared, but not learned' }); continue; }
      const r = p.choice.prepares.cantrips ? 0 : p.choice.prepares.rank;
      if (!ranks.has(r)) ranks.set(r, new Map());
      ranks.get(r).set(e, (ranks.get(r).get(e) ?? 0) + 1);
    }
    const prepared = new Map(); // one spell in two slots is one row
    for (const a of pickedSpells.filter((x) => `spellcasting.${x.via.prepares.class}` === node)) {
      const r = a.via.prepares.cantrips ? 0 : a.via.prepares.rank;
      const e = prepared.get(a.record.entry.id) ?? a.record.entry;
      prepared.set(e.id, e);
      if (!ranks.has(r)) ranks.set(r, new Map());
      ranks.get(r).set(e, (ranks.get(r).get(e) ?? 0) + 1);
    }
    // A font of one spell fills its slots with it. With both (Versatile Font), the day's picks say how many of each.
    for (const e of font ? fontSpells() : []) {
      const n = font.spells.length === 1 ? font.slots : picks.filter((p) => p.choice.prepares?.font && p.value === e.id).length;
      if (!n) continue;
      if (!ranks.has(font.rank)) ranks.set(font.rank, new Map());
      ranks.get(font.rank).set({ ...e }, n);
    }
    const kind = type === 'spontaneous' ? 'Spontaneous Spells' : 'Prepared Spells';
    if (type === 'spontaneous') for (const e of book.values()) {
      const r = isCantrip(e) ? 0 : e.level;
      if (!ranks.has(r)) ranks.set(r, new Map());
      ranks.get(r).set(e, 1);
    }
    if (!ranks.size) continue;
    const name = `${tradition ? `${title(tradition)} ` : ''}${kind}`;
    const where = `/stat_block/offense/offensive_actions/${sb.offense.offensive_actions.length}/spells`;
    if (dc !== undefined) {
      place(`${where}/saving_throw/dc`, { node: `${node}.dc` });
      place(`${where}/spell_attack`, { node: `${node}.attack` });
    }
    sb.offense.offensive_actions.push(section('offensive_action', { name, offensive_action_type: 'spells', spells: section('spells', {
      name, ...(dc !== undefined ? { saving_throw: section('save_dc', { dc, text: `DC ${dc}` }), spell_attack: attack } : {}), ...(tradition ? { spell_tradition: title(tradition) } : {}), spell_type: kind,
      spell_list: [...ranks].sort(([a], [b]) => b - a).map(([r, es]) => section('spell_list', { ...(r ? {} : { cantrips: true }), level: r || rank, level_text: r ? ordinal(r) : `(${ordinal(rank)})`,
        spells: [...es].sort(([a], [b]) => cmp(a.name, b.name) || cmp(a.id, b.id)).map(([e, count], i, all) => {
          const n = type === 'spontaneous' && r && i === all.length - 1 ? slots?.[r] : undefined;
          const spell = Number.isInteger(e.aonid) ? e.name.toLowerCase() : e.name; // print's are lower case
          return section('spell', { name: spell, ...(n ? { count_text: `${n} slot${n === 1 ? '' : 's'}` } : { count, ...(count > 1 ? { count_text: `×${count}` } : {}) }), ...(Number.isInteger(e.aonid) ? { links: [{ alt: spell, aonid: e.aonid, 'game-obj': 'Spells', name: spell, type: 'link' }] } : {}) });
        }) })),
    }) }));
  }

  // Focus spells (fc82.42): the spells.focus list, { id, name, aonid, class, block }, one block for each class and name of
  // block ("Wizard School Spells"), as pfsrd2-data writes a creature's, with that class's numbers from character.spellcasting. "Focus spells
  // are automatically heightened to half your level rounded up", as cantrips are (every class with them prints it). One pool,
  // so every block has the same Focus Points.
  const focus = new Map();
  for (const e of result.held?.['spells.focus'] ?? []) {
    const caster = spellcasting.find((c) => c.node === `spellcasting.${e.class}`);
    const why = typeof e.name !== 'string' || e.name.trim() === '' ? 'no name' : !Number.isInteger(e.aonid) ? 'no aonid'
      : typeof e.block !== 'string' || e.block.trim() === '' ? 'no block' : !caster ? 'no class that casts' : undefined;
    if (why) { skipped.push({ list: 'spells.focus', id: e.id, why }); continue; }
    const block = e.block.trim();
    const key = JSON.stringify([e.class, block]);
    if (!focus.has(key)) focus.set(key, { ...caster, name: block, spells: [] });
    focus.get(key).spells.push(e);
  }
  for (const { node, name, spells, tradition, attack, dc } of [...focus.values()].sort((a, b) => cmp(a.name, b.name) || cmp(a.node, b.node))) {
    const where = `/stat_block/offense/offensive_actions/${sb.offense.offensive_actions.length}/spells`;
    if (dc !== undefined) {
      place(`${where}/saving_throw/dc`, { node: `${node}.dc` });
      place(`${where}/spell_attack`, { node: `${node}.attack` });
    }
    place(`${where}/focus_points`, { node: 'focus_points' });
    sb.offense.offensive_actions.push(section('offensive_action', { name, offensive_action_type: 'spells', spells: section('spells', {
      name, focus_points: value('focus_points'), ...(dc !== undefined ? { saving_throw: section('save_dc', { dc, text: `DC ${dc}` }), spell_attack: attack } : {}),
      ...(tradition ? { spell_tradition: title(tradition) } : {}), spell_type: FOCUS_BLOCKS.includes(name) ? name : 'Focus Spells',
      spell_list: [false, true].map((cantrips) => [cantrips, spells.filter((e) => (e.cantrip === true) === cantrips).sort((a, b) => cmp(a.name, b.name))]).filter(([, es]) => es.length)
        .map(([cantrips, es]) => section('spell_list', { ...(cantrips ? { cantrips } : {}), level: rank, level_text: cantrips ? `(${ordinal(rank)})` : ordinal(rank), spells: es.map((e) => section('spell', {
          name: e.name, count: 1, links: [{ alt: e.name, aonid: e.aonid, 'game-obj': 'Spells', name: e.name, type: 'link' }],
        })) })),
    }) }));
  }

  // Reactions (fc82.13): the abilities.reactive list, each { id, name, aonid, game_obj }, written under reactive_abilities as
  // pfsrd2-data writes a creature's: its name, the reaction and its link (the link is the rules, as a printed creature has
  // it). A person's record can add here, so only a link to a known kind of record is written; the rest is skipped, reported.
  const LINKED = ['Actions', 'Feats', 'MonsterAbilities'];
  // pfsrd2's ability name: 2 characters or more, a word character among them (creature.schema 1.4).
  const unnamed = (e) => typeof e.name !== 'string' || e.name.trim().length < 2 || !/\w/.test(e.name);
  // One reaction from two sources is written once, naming every application that gives it (paths, 521-Architect):
  // key -> { row, apps }.
  const reactive = new Map();
  const react = (key, row, apps) => {
    if (!reactive.has(key)) reactive.set(key, { row, apps: new Set() });
    for (const a of apps) reactive.get(key).apps.add(a);
  };
  for (const e of result.held?.['abilities.reactive'] ?? []) {
    const why = unnamed(e) ? 'no name' : !LINKED.includes(e.game_obj) ? 'no known game_obj'
      : !Number.isInteger(e.aonid) ? 'no aonid' : undefined;
    if (why) { skipped.push({ list: 'abilities.reactive', id: e.id, why }); continue; }
    react(`${e.game_obj}:${e.aonid}`, section('ability', { name: e.name.trim(), ability_type: 'reactive', action_type: section('action_type', { name: 'Reaction' }),
      links: [{ alt: e.name.trim(), aonid: e.aonid, 'game-obj': e.game_obj, name: e.name.trim(), type: 'link' }] }), (e.sources ?? []).map((src) => src.slice(src.lastIndexOf('@') + 1)));
  }
  // Reactions from print (fc82.31, 521-Architect): a feat printed as a Reaction, or a Free Action with a trigger, linked
  // as Reactive Strike is (the link is the rules); and the same kinds printed inside a feat, heritage or background
  // (feat.abilities: Draconic Salvation), copied whole, as they have no entry to link to. pfsrd2 lists a triggered free
  // action among a creature's reactions too. Not a person's own record (its json is theirs), and not one crossed out
  // whole (its own row stays, struck through). By level, name and application path; class features add to the list.
  const reacts = (a) => a?.action_type?.name === 'Reaction' || (a?.action_type?.name === 'Free Action' && typeof a.trigger === 'string' && a.trigger.trim() !== '');
  // A class feature's are in its class's record, under the feature's name (fc82.41: Debilitating Strike).
  const bodyOf = (a) => (a.record.type === 'class_feature' ? [applications.find((x) => x.record.type === 'class' && x.record.json?.['entry-id'] === a.record.class?.entry_id)?.record.json.class?.features].flat().find((f) => f?.name === a.record.feature)
    : a.record.json?.[a.record.type]);
  const printed = applications.filter((a) => ['feat', 'heritage', 'background', 'class_feature'].includes(a.record.type) && !a.user && !crossedOut.has(a.path) && bodyOf(a))
    .sort((a, b) => a.level - b.level || cmp(a.record.name ?? '', b.record.name ?? '') || cmp(a.path, b.path));
  for (const a of printed) {
    const { json } = a.record;
    const body = bodyOf(a);
    if (a.record.type === 'feat' && reacts(body) && Number.isInteger(json.aonid) && !unnamed(json)) {
      react(`Feats:${json.aonid}`, section('ability', { name: json.name.trim(), ability_type: 'reactive', action_type: section('action_type', { name: body.action_type.name }),
        links: [{ alt: json.name.trim(), aonid: json.aonid, 'game-obj': 'Feats', name: json.name.trim(), type: 'link' }] }), [a.path]);
    }
    for (const x of (Array.isArray(body.abilities) ? body.abilities : []).filter((x) => reacts(x) && !unnamed(x))) {
      // One that links to its action's own entry is that link, as Reactive Strike's is.
      if (a.record.type === 'class_feature' && LINKED.includes(x.link?.['game-obj']) && Number.isInteger(x.link.aonid)) {
        react(`${x.link['game-obj']}:${x.link.aonid}`, section('ability', { name: x.name.trim(), ability_type: 'reactive', action_type: section('action_type', { name: x.action_type.name }),
          links: [{ alt: x.name.trim(), aonid: x.link.aonid, 'game-obj': x.link['game-obj'], name: x.name.trim(), type: 'link' }] }), [a.path]);
        continue;
      }
      const row = { ...JSON.parse(JSON.stringify(x)), ability_type: 'reactive' };
      react(JSON.stringify(row), row, [a.path]);
    }
  }
  const reactions = [...reactive.values()];
  if (reactions.length) (sb.defense.reactive_abilities ??= []).push(...reactions.map((r) => r.row));

  // Automatic abilities (fc82.14, 521-Architect): rules that change no number, on the sheet where a printed creature has
  // them. Each { id, name } with a link (aonid, game_obj), its text, or printed: true, the text of the printed ability of
  // that name on the record that adds it, or a class feature's own. on: 'hitpoints' puts it on the Hit Points line (void healing). After chain and
  // wood's abilities, whose paths keep their indexes. A bad entry is skipped and reported.
  const autos = { hitpoints: [], defense: [] };
  const seen = new Set();
  for (const e of result.held?.['abilities.automatic'] ?? []) {
    const link = e.aonid !== undefined || e.game_obj !== undefined;
    const from = e.printed === true ? (e.sources ?? []).map((src) => applications.find((a) => a.path === src.slice(src.lastIndexOf('@') + 1)))
      .map((a) => a && [...(bodyOf(a)?.abilities ?? []), ...(a.record.type === 'class_feature' ? [bodyOf(a)] : [])].find((x) => x?.name === e.name && typeof x.text === 'string')).find(Boolean) : undefined;
    const why = unnamed(e) ? 'no name' : ![undefined, 'hitpoints'].includes(e.on) ? 'no known place'
      : link && !LINKED.includes(e.game_obj) ? 'no known game_obj' : link && !Number.isInteger(e.aonid) ? 'no aonid'
        : e.printed === true && !from ? 'no printed ability' : !link && !from && (typeof e.text !== 'string' || !e.text.trim()) ? 'no text' : undefined;
    if (why) { skipped.push({ list: 'abilities.automatic', id: e.id, why }); continue; }
    const name = e.name.trim();
    const text = from?.text ?? (typeof e.text === 'string' && e.text.trim() ? e.text.trim() : undefined);
    // One ability from two sources is written once: the same place and link, or the same place, name and text.
    const key = JSON.stringify([e.on ?? 'defense', link ? [e.game_obj, e.aonid] : [name, text]]);
    if (seen.has(key)) continue;
    seen.add(key);
    const links = [...(link ? [{ alt: name, aonid: e.aonid, 'game-obj': e.game_obj, name, type: 'link' }] : []), ...(from?.links ?? []).map((l) => ({ ...l }))];
    autos[e.on ?? 'defense'].push(section('ability', { name, ability_type: 'automatic', ...(text ? { text } : {}), ...(links.length ? { links } : {}) }));
  }
  if (autos.hitpoints.length) (sb.defense.hitpoints[0].automatic_abilities ??= []).push(...autos.hitpoints);
  if (autos.defense.length) (sb.defense.automatic_abilities ??= []).push(...autos.defense);

  // A shield adds AC only while raised: an AC note, as on a creature (the first shield equipped).
  const shield = equipped.find((a) => gearKind(a.record.json) === 'shield');
  const bonus = shield?.record.json.stat_block.defense?.ac_bonus?.bonus_value;
  const ac = [...situations('ac').map((x) => note(x)), ...(Number.isFinite(bonus) ? [raisedNote(sb.defense.ac.value + bonus)] : [])];
  if (ac.length) sb.defense.ac.modifiers = ac;
  const perception = situations('perception');
  if (perception.length) sb.senses.perception.modifiers = perception.map((x) => note(x));
  // Saves: one source giving all three the same value and label is "to all saves"; anything else is the one save's.
  const SAVES = [['fort', 'saves.fortitude'], ['ref', 'saves.reflex'], ['will', 'saves.will']];
  const bySave = SAVES.map(([, n]) => situations(n));
  const same = (x) => JSON.stringify([keyOf(x), x.value, x.type ?? null, x.sources]);
  const all = bySave[0].filter((x) => x.sources.length === 1 && bySave.every((list) => list.some((y) => same(y) === same(x))));
  if (all.length) sb.defense.saves.modifiers = all.map((x) => note(x, ' to all saves'));
  SAVES.forEach(([k], i) => {
    const own = bySave[i].filter((x) => !all.some((y) => same(y) === same(x)));
    if (own.length) sb.defense.saves[k].modifiers = own.map((x) => note(x));
  });
  // Skills (fc82.30, 521-Architect): every skill, trained or not, as a printed sheet lists them, so a printed bonus on an
  // untrained one shows; a Lore when it's trained (a Lore's node exists only then: a line on another is a bad_reference).
  // By name; a Lore by its label (doc 14 §2), else its id in title case. character.proficiencies.skills stays trained-only.
  const listedSkills = [...new Set([...Object.keys(SKILL_ATTRIBUTES), ...Object.keys(proficiencies.skills)])];
  sb.statistics.skills = listedSkills.map((s) => {
    const label = graph.explain(`rank.skills.${s}`).data?.label;
    const lines = situations(`skills.${s}`);
    return [s, section('skill', { name: label && label !== s ? label : title(s), value: value(`skills.${s}`), ...(lines.length ? { modifiers: lines.map((x) => note(x)) } : {}) })];
  }).sort(([, a], [, b]) => cmp(a.name, b.name)).map(([s, skill], i) => (place(`/stat_block/statistics/skills/${i}/value`, { node: `skills.${s}` }), skill));

  // paths: every number a node writes, by its pointer; the rest by the application it came from.
  for (const n of has) {
    const p = graph.pointer(n);
    if (p !== undefined && !p.startsWith('/stat_block/offense/speed/')) place(p, { node: n });
  }
  sb.offense.speed.movement.forEach((m, i) => place(`/stat_block/offense/speed/movement/${i}/value`, { node: m.movement_type === 'walk' ? 'speed' : `speed.${m.movement_type}` }));
  (sb.defense.hitpoints[0].resistances ?? []).forEach((r, i) => place(`/stat_block/defense/hitpoints/0/resistances/${i}/value`, { node: `resistances.${r.name}` }));
  critical.forEach(([n, a]) => place(`/stat_block/defense/automatic_abilities/${sb.defense.automatic_abilities.indexOf(a)}/value`, { node: n }));
  const ranks = (o, pointer, node) => Object.entries(o).forEach(([k, v]) => (typeof v === 'object' ? ranks(v, `${pointer}/${k}`, `${node}.${k}`) : has.has(`${node}.${k}`) && place(`${pointer}/${k}`, { node: `${node}.${k}` })));
  ranks(doc.character.proficiencies, '/character/proficiencies', 'rank');
  for (const t of TOP) if (top[t]) place(`/character/${t}`, { app: top[t].path });
  if (top.ancestry) place('/stat_block/creature_type/size', { app: top.ancestry.path });
  const listed = (pointer, list) => list.forEach((app, i) => place(`${pointer}/${i}`, { app }));
  listed('/character/feats', featApps);
  listed('/character/given', givenApps.map((a) => a.path));
  listed('/character/class_features', featureApps);
  spellcasting.forEach(({ node, slots }, i) => {
    for (const k of ['attack', 'dc', 'cantrips']) if (has.has(`${node}.${k}`)) place(`/character/spellcasting/${i}/${k}`, { node: `${node}.${k}` });
    place(`/character/spellcasting/${i}/rank`, { node: `rank.${node}` });
    for (const r of Object.keys(slots ?? {})) place(`/character/spellcasting/${i}/slots/${r}`, { node: `${node}.slots.${r}` });
    const from = new Map((result.held?.[`${node}.learned`] ?? []).map((e) => [e.id, [...new Set(e.sources.map((s) => s.slice(s.lastIndexOf('@') + 1)))].sort()]));
    learnedOf(node).forEach((e, j) => { const apps = from.get(e.id); place(`/character/spellcasting/${i}/learned/${j}`, { app: apps.length === 1 ? apps[0] : apps }); });
  });
  listed('/character/subclasses', subclasses.map((s) => s.path));
  listed('/character/deities', deities.map((x) => x.path));
  listed('/stat_block/gear', equipped.map((a) => a.path));
  // A list entry names every application (or pick's step) that adds it: its sources are '<record>@<app>'.
  const appsOf = (list, id) => (result.held?.[list] ?? []).find((e) => e.id === id)?.sources.map((src) => src.slice(src.lastIndexOf('@') + 1));
  reactions.forEach(({ apps }, i) => {
    const list = [...apps].sort();
    if (list.length) place(`/stat_block/defense/reactive_abilities/${i}`, { app: list.length === 1 ? list[0] : list });
  });
  for (const [list, written, pointer] of [['traits', traitList, '/stat_block/creature_type/traits'],
    ['languages', languageList, '/stat_block/statistics/languages/languages'], ['senses', senseList, '/stat_block/senses/special_senses']]) {
    written.forEach(([id], i) => {
      const apps = [...new Set(appsOf(list, id) ?? [])].sort();
      if (apps.length) place(`${pointer}/${i}`, { app: apps.length === 1 ? apps[0] : apps });
    });
  }
  // rule (fc82.19, labs.md §3): on a number, the parts that count in it from an application a rule mark names, or from
  // one under it (what a homemade record grants), each { app, value } with the marked application; a rank's { app }.
  // Direct parts only: a homemade +1 to Dexterity marks Dexterity, not each save that reads it. A Strike's later
  // attacks follow the first. A host colours the number red until every app in rule is approved, then blue.
  // A crossed-out line isn't counted, so its mark reddens nothing else of the record (521-Architect, fc82.20).
  // An off_book mark (fc82.28) reddens only its own node, below.
  const marked = new Set((result.marks ?? []).filter((m) => m.kind === 'rule' && m.code !== 'crossed_out' && m.code !== 'off_book').flatMap((m) => [m.app, m.step, ...(m.apps ?? [])]).filter((x) => x !== undefined));
  const parentOf = new Map(applications.map((a) => [a.path, a.parent]));
  // Every marked application on the way up through parent, nearest first: a number stays red until all are approved
  // (521-Architect: a pick into a homemade record's slot needs the record approved too).
  const ruled = (app) => {
    const found = [];
    for (let at = app, seen = 0; at !== undefined && seen < 64; at = parentOf.get(at), seen++) if (marked.has(at)) found.push(at);
    return found;
  };
  const numbers = new Set([...has, ...graph.damages()]);
  if (marked.size) {
    const damageParts = new Map(); // a damage node's parts, once each
    for (const [pointer, p] of Object.entries(paths)) {
      if (!numbers.has(p.node)) continue;
      let parts;
      if (component.has(pointer)) {
        if (!damageParts.has(p.node)) damageParts.set(p.node, graph.parts(p.node));
        parts = damageParts.get(p.node).filter((x) => x.component === component.get(pointer));
      } else if (/\.map[23]$/.test(p.node)) {
        // A later attack: the first's parts, and its own but for the line that reads the first.
        const first = p.node.replace(/\.map[23]$/, '.attack');
        parts = [...graph.parts(first), ...graph.parts(p.node).filter((x) => x.from !== first)];
      } else parts = graph.parts(p.node);
      const seen = new Set();
      const rule = parts.flatMap(({ source, value, op }) => {
        const apps = ruled(source.slice(source.lastIndexOf('@') + 1));
        if (!apps.length || (value === undefined && seen.has(apps.join()))) return [];
        seen.add(apps.join());
        return [{ apps, ...(value !== undefined ? { value } : {}), ...(op ? { op } : {}) }];
      });
      if (rule.length) p.rule = rule;
    }
  }
  // off_book (fc82.28, 521-Architect): the parts of its own node that come from its application, and nothing else.
  for (const m of (result.marks ?? []).filter((x) => x.code === 'off_book' && numbers.has(x.node))) {
    const parts = graph.parts(m.node).filter(({ source }) => source.slice(source.lastIndexOf('@') + 1) === m.app);
    if (!parts.length) continue;
    for (const p of Object.values(paths).filter((x) => x.node === m.node)) {
      p.rule = [...(p.rule ?? []).filter((x) => !(x.apps.length === 1 && x.apps[0] === m.app)), ...parts.map(({ value }) => ({ apps: [m.app], ...(value !== undefined ? { value } : {}) }))];
    }
  }
  // A part of an application crossed out whole (a feat, a class feature, a Strike and its numbers) says so: crossed, the step.
  const whole = new Map((result.crossed ?? []).filter((c) => c.line === undefined).map((c) => [c.app, c.step]));
  for (const p of Object.values(paths)) if (typeof p.app === 'string' && whole.has(p.app)) p.crossed = whole.get(p.app);
  return { json: doc, paths: Object.fromEntries(Object.entries(paths).sort(([a], [b]) => cmp(a, b))), components, skipped };
}

// The sheet for play (fc82.21, 521-Architect's design on the bead): play(result, { on, off }) -> { drawn, paths, switches }.
// on: switches to count, { against: label } or { situation: label }; off: damage types to switch off on every Strike.
// drawn has the document's shape, written by the same writer from a view, so texts made from numbers follow; it is
// never exported (characterDocument is always the default state). A Strike lists every component, off ones included:
// paths on its formula's pointer says why, off: { type } or { against | situation }, and a host draws it off and doesn't
// roll it. A number that differs from the default has paths[pointer].play = { from, parts }: what it was, and the keyed
// lines that count in it directly (empty when the change came through another number). switches lists the situations
// that reach this sheet, every damage type on its Strikes, and unused: what was passed that isn't on it, which changes
// nothing (a host keeps it, so drawing the sword again restores the switch). A toggle runs no replay: keep build()'s
// result and call play() again.
// conditions (fc82.29, 521-Architect): [{ name, value?, ...options }], as conditions.js's condition() takes them, applied
// as passed (gaining() is for the moment one is gained) to a copy of the graph, never build()'s. A condition's line in
// parts says condition: <key>; it is neither a switch nor a rule break. Off-guard { against } is a switch like any other.
// An unknown name throws.
function play(result, { on: given = [], off = [], conditions = [], name, license } = {}) {
  if (!Array.isArray(given) || !Array.isArray(off) || !off.every((t) => typeof t === 'string')) throw new Error('play takes on: [switches] and off: [damage types]');
  if (!Array.isArray(conditions) || !conditions.every((c) => c !== null && typeof c === 'object' && typeof c.name === 'string')) {
    throw new Error('play takes conditions: [{ name, value?, ...options }]');
  }
  const loaded = [];
  const listed = new Set();
  for (const { name: cname, value, ...options } of conditions) {
    // Once each: a creature has one value of a condition (off-guard to different creatures is one each).
    const { key } = conditionInfo(cname);
    const once = `${key}\u0000${options.against ?? ''}`;
    if (listed.has(once)) throw new Error(`${key} is listed twice${options.against !== undefined ? ` against ${options.against}` : ''}`);
    listed.add(once);
    loaded.push(condition(cname, value, options, { nodes: 'character' }));
  }
  const bySource = new Map(loaded.map((o) => [o.id, o.id.slice(o.id.lastIndexOf(':') + 1)]));
  // Only a switch's key is read, so a host can pass back switches.situations entries ({ against, on, sources }) as they
  // are (review of #134). Anything else still fails view()'s check.
  const on = given.map((k) => (k !== null && typeof k === 'object' && !Array.isArray(k) && ('against' in k) !== ('situation' in k)
    ? ('against' in k ? { against: k.against } : { situation: k.situation }) : k));
  const base = result.graph;
  const now = loaded.length ? base.copy() : base;
  for (const o of loaded) now.load(o, CONDITION_MODULES());
  const view = now.view(on);
  const { json: drawn, paths, components } = write(result, { name, license }, view, true);
  const offTypes = new Set(off);
  // A condition's line worth 0 (a finesse attack's that the other attribute escapes) isn't a reason.
  const keyed = (x) => x.against !== undefined || x.situation !== undefined || (bySource.has(x.source) && x.value !== 0);
  const line = ({ source, value, against, situation }) => ({ source, value, ...(bySource.has(source) ? { condition: bySource.get(source) } : {}),
    ...(against !== undefined ? { against } : situation !== undefined ? { situation } : {}) });
  for (const { pointer, c } of components) {
    if (offTypes.has(c.type)) paths[pointer].off = { type: c.type };
    else if (c.off) paths[pointer].off = sw(c);
  }
  // Numbers by node: a Speed's row can appear only in the view, so its default is the node's.
  const numbers = new Set(base.names());
  for (const p of Object.values(paths)) {
    if (!numbers.has(p.node)) continue;
    const was = base.resolve(p.node);
    if (view.resolve(p.node) !== was) p.play = { from: was, parts: view.parts(p.node).filter(keyed).map(line) };
  }
  const defaults = new Map(); // damage node -> [its default components, its parts in the view]
  for (const { pointer, node, i, c } of components) {
    if (!defaults.has(node)) defaults.set(node, [base.explain(node).components, view.parts(node)]);
    const [was, parts] = defaults.get(node);
    if (c.formula !== was[i].formula) paths[pointer].play = { from: was[i].formula, parts: parts.filter((x) => x.component === i && keyed(x) && x.value !== undefined).map(line) };
  }
  // The situations whose lines reach a number or Strike on this sheet, or a Speed or resistance it could show.
  // A crossed-out Strike offers none (fc82.20).
  const sheet = new Set(Object.values(paths).filter((p) => p.crossed === undefined).map((p) => p.node).filter((n) => n !== undefined));
  // The land Speed too: its row is left out at 0 when another Speed shows (521-Architect on #134).
  for (const n of numbers) if (n === 'speed' || n.startsWith('speed.') || n.startsWith('resistances.')) sheet.add(n);
  const passed = new Set(on.map(switchKey));
  const situations = now.switches([...sheet]).map(({ sources, ...k }) => ({ ...k, on: passed.has(switchKey(k)), sources }));
  const offered = new Set(situations.map(({ sources, on: _, ...k }) => switchKey(k)));
  const types = [...new Set(components.filter(({ pointer }) => paths[pointer].crossed === undefined).map(({ c }) => c.type))].sort();
  // Each once: by switch, then by type.
  const unusedKeys = new Map();
  for (const k of on) if (!offered.has(switchKey(k)) && !unusedKeys.has(switchKey(k))) unusedKeys.set(switchKey(k), k);
  const unused = [...unusedKeys.values(), ...new Set(off.filter((t) => !types.includes(t)))].map((x) => (typeof x === 'string' ? { type: x } : { ...x }))
    .sort((a, b) => cmp(JSON.stringify(a), JSON.stringify(b)));
  return { drawn, paths, switches: { situations, damage_types: types.map((type) => ({ type, on: !offTypes.has(type) })), unused } };
}

// The value a character gains a condition at (fc82.29, 521-Architect): the value printed, plus the condition_gained.<key>
// lines (Bravery's -1 to frightened), never below 0; 0 means it isn't gained. A host calls it when the condition is
// gained and keeps what it returns; play() applies a value as passed. A condition without a value comes back as it was.
function gaining(result, name, value) {
  const { key, valued } = conditionInfo(name);
  if (!valued) return { value, changes: [] };
  if (!Number.isInteger(value) || value < 0) throw new Error(`${key} needs a whole number value of 0 or more, got ${value}`);
  const node = `condition_gained.${key}`;
  if (!result.graph.hasNode(node)) return { value, changes: [] };
  const changes = result.graph.parts(node).filter((p) => p.value).map(({ source, value: v }) => ({ source, value: v }));
  return { value: Math.max(0, value + result.graph.resolve(node)), changes };
}

return { SIZE_AT, characterDocument, play, gaining };
})();
const { CHECKS_AND_DCS, condition, conditionInfo, VALUED_CONDITIONS, removeCondition } = (() => {
// Remastered conditions (Player Core) as game objects. Effects name generic nodes, never document paths,
// so a condition works on anything with these nodes: a converted creature or a character.


// Effects name a role, not a node (fc82.29, 521-Architect): each role is a converted creature's nodes or a character's.
// checks: every check and DC (AC, Perception, saves, skills, each Strike's attack bonus, and a character's class DC).
// A Strike's 2nd and 3rd attacks read its first, so they take the penalty through it: never target them.
const NODES = {
  creature: { checks: ['ac', 'perception', 'saving_throws.*', 'skills.*', 'attacks.*.bonus'], ac: ['ac'], perception: ['perception'], skills: ['skills.*'],
    saves: ['saving_throws.*'], reflex: ['saving_throws.reflex'], attacks: ['attacks.*.bonus'], speeds: ['speed.*'], damage: ['attacks.*.damage.*.flat'] },
  // A character's land Speed is the node speed, its others speed.<type>. Its nodes carry data.attribute (fc82.29 part 2)
  // but for the class DC, whose key attribute is chosen, and a finesse attack, whose is the better: CHARACTER_LINES.
  character: { checks: ['ac', 'perception', 'saves.*', 'skills.*', 'strikes.*.*.attack', 'class_dc', 'spells.innate_attack', 'spells.innate_dc', 'spellcasting.*.attack', 'spellcasting.*.dc'], ac: ['ac'], perception: ['perception'], skills: ['skills.*'],
    saves: ['saves.*'], reflex: ['saves.reflex'], attacks: ['strikes.*.*.attack', 'spells.innate_attack', 'spellcasting.*.attack'], speeds: ['speed', 'speed.*'], damage: ['strikes.*.*.damage.*.flat'] },
};
const CHECKS_AND_DCS = NODES.creature.checks;

// A character's own lines for a condition at value v (fc82.29 part 2, 521-Architect): the value finesse reads
// (condition_value.<key>, the highest counts), the class DC while its key attribute is one the condition is on, and a
// finesse attack's share (modules.js finesseClumsy and finesseEnfeebled; clumsy's own type, so encumbered's 1 and
// clumsy's count once).
const ON = { clumsy: ['dex'], enfeebled: ['str'], stupefied: ['int', 'wis', 'cha'], drained: ['con'], encumbered: ['dex'] };
// A melee finesse attack only: a thrown finesse dagger's attack is Dex, which data.attribute covers (fc82.32).
const FINESSE_ATTACK = { target: 'strikes.*.*.attack', where: { traits: 'finesse', kind: 'melee' } };
// Its main damage, Strength or (Thief) the better of the two.
const FINESSE_DAMAGE = { target: 'strikes.*.*.damage.*.flat', where: { attribute: 'finesse' } };
const STACKING = { condition_value: 'highest', finesse_clumsy: 'highest' };
function characterLines(key, v) {
  const clumsy = key === 'encumbered' ? 'clumsy' : key;
  return [
    ...(['clumsy', 'frightened', 'sickened'].includes(clumsy) ? [{ target: `condition_value.${clumsy}`, value: v, bonus_type: 'condition_value' }] : []),
    ...(ON[key] ?? []).map((a) => ({ target: 'class_dc', compute: WHEN_NODE, args: { node: `key_attribute.${a}`, value: -v }, bonus_type: 'status' })),
    ...(clumsy === 'clumsy' ? [{ ...FINESSE_ATTACK, compute: FINESSE_CLUMSY, args: { value: v }, bonus_type: 'finesse_clumsy' }, { ...FINESSE_DAMAGE, compute: FINESSE_DAMAGE_CLUMSY, args: { value: v }, bonus_type: 'finesse_clumsy' }] : []),
    ...(key === 'enfeebled' ? [{ ...FINESSE_ATTACK, compute: FINESSE_ENFEEBLED, args: { value: v } }, { ...FINESSE_DAMAGE, compute: FINESSE_DAMAGE_ENFEEBLED, args: { value: v } }] : []),
    ...(key === 'drained' ? [{ target: 'hp_max', compute: DRAINED_HP_CHARACTER, args: { value: v } }] : []),
  ];
}

// The checks and DCs built on these attributes, read from each node's data.attribute.
const basedOn = (...attributes) => attributes.map((attribute) => ({ role: 'checks', where: { attribute } }));
// Each effect's role as the set's nodes, in order.
const expand = (effects, nodes) => effects.flatMap(({ role, ...e }) => (role === undefined ? [{ ...e }] : NODES[nodes][role].map((target) => ({ target, ...e }))));

// Player Core pp. 442-446: each puts a status penalty equal to its value on these.
const VALUED = {
  frightened: { name: 'Frightened', targets: [{ role: 'checks' }] },
  sickened: { name: 'Sickened', targets: [{ role: 'checks' }] },
  clumsy: { name: 'Clumsy', targets: basedOn('dex') },
  // Strength-based damage too: a Strike's main damage, the component built on Str.
  enfeebled: { name: 'Enfeebled', targets: [...basedOn('str'), { role: 'damage', where: { attribute: 'str' } }] },
  stupefied: { name: 'Stupefied', targets: basedOn('int', 'wis', 'cha') },
  drained: { name: 'Drained', targets: basedOn('con') },
  // Dying puts no penalty of its own: it is unconscious. Its value is the node conditions.dying.
  dying: { name: 'Dying', targets: [] },
};

// Player Core pp. 442-445: conditions without a value. Each is the node conditions.<key> (base 1) plus its
// penalties. The node's data.note gives the rules that change no number: explain() reports them, nothing applies them.
const OFF_GUARD_AC = { role: 'ac', value: -2, bonus_type: 'circumstance' };
// Unconscious: -4 status to AC, Perception and Reflex, and it is blinded and off-guard. Blinded's -4 status to
// Perception is the same penalty, so it is already here. Dying carries these too.
const UNCONSCIOUS = [
  { role: 'ac', value: -4, bonus_type: 'status' }, { role: 'perception', value: -4, bonus_type: 'status' },
  { role: 'reflex', value: -4, bonus_type: 'status' }, OFF_GUARD_AC,
];
const UNCONSCIOUS_NOTE = 'Blinded and off-guard. Can\'t act. On gaining it, falls prone and drops what it holds unless the GM rules otherwise. '
  + 'Prone\'s penalties are not applied: its attack penalty is moot and its AC penalty is the same as off-guard\'s.';
const BINARY = {
  'off-guard': {
    name: 'Off-Guard', effects: [OFF_GUARD_AC],
    note: 'Applies against everything, unless given { against } for the creatures or attacks it is off-guard to.',
  },
  prone: {
    name: 'Prone', effects: [OFF_GUARD_AC, { role: 'attacks', value: -2, bonus_type: 'circumstance' }],
    note: 'Off-guard. Can move only by Crawl and Stand. Can Take Cover for greater cover against ranged attacks (+4 circumstance to AC against them; { takingCover: true }).',
  },
  fatigued: {
    name: 'Fatigued', effects: [{ role: 'ac', value: -1, bonus_type: 'status' }, { role: 'saves', value: -1, bonus_type: 'status' }],
    note: 'Can\'t use exploration activities performed while traveling.',
  },
  // The -4 assumes vision is the only precise sense. The engine doesn't read a creature's senses: the host (the GM,
  // or a caller that knows them) passes { otherPreciseSense: true } to condition() to drop it.
  blinded: {
    name: 'Blinded', effects: [{ role: 'perception', value: -4, bonus_type: 'status' }],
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
    name: 'Encumbered', effects: [...basedOn('dex').map((t) => ({ ...t, value: -1, bonus_type: 'status' })), { role: 'speeds', value: -10 }],
    note: 'Clumsy 1, and a 10-foot penalty to every Speed. The speed nodes\' data.min keeps a Speed from going below 5 feet.',
  },
  fascinated: {
    name: 'Fascinated', effects: ['perception', 'skills'].map((role) => ({ role, value: -2, bonus_type: 'status' })),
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
// { nodes: 'character' } writes it for a character's nodes, with its own lines (fc82.29). It needs the pf2e registry.
function condition(name, value, options = {}, { nodes = 'creature' } = {}) {
  const key = keyOf(name);
  if (!NODES[nodes]) throw new Error(`nodes is creature or character, got ${JSON.stringify(nodes)}`);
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
    const obj = { id: idOf(key), name: label, type: 'condition', nodes: { [`conditions.${key}`]: { base: 1, data: { note } } }, effects: expand(effects, nodes) };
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
    if (nodes === 'character' && key === 'encumbered') Object.assign(obj, { effects: [...obj.effects, ...characterLines(key, 1)], stacking: STACKING });
    return obj;
  }
  const def = VALUED[key];
  if (!def) throw new Error(`unknown condition: ${key}`);
  if (!Number.isInteger(value) || value < 0) throw new Error(`${def.name} needs a whole number value of 0 or more, got ${value}`);
  const obj = { id: idOf(key), name: `${def.name} ${value}`, type: 'condition', effects: [] };
  if (value === 0) return obj;
  obj.effects = expand(def.targets.map((t) => ({ ...t, value: -value, bonus_type: 'status' })), nodes);
  if (nodes === 'character') {
    const own = characterLines(key, value);
    if (own.length) Object.assign(obj, { effects: [...obj.effects, ...own], stacking: STACKING });
  } else if (key === 'drained') {
    obj.nodes = { 'conditions.drained': { base: value } };
    obj.effects.push({ target: 'hp_max', compute: DRAINED_HP });
  }
  if (key === 'dying') {
    obj.nodes = { 'conditions.dying': { base: value, data: { note: `Unconscious. Dies at dying 4, less its doomed value. ${UNCONSCIOUS_NOTE}` } } };
    obj.effects = expand(UNCONSCIOUS, nodes);
  }
  return obj;
}

// A condition's key (an alias's too) and whether it has a value; an unknown name throws.
function conditionInfo(name) {
  const key = keyOf(name);
  if (!VALUED[key] && !BINARY[key]) throw new Error(`unknown condition: ${key}`);
  return { key, valued: !!VALUED[key] };
}
const VALUED_CONDITIONS = Object.keys(VALUED);

// Takes the condition's effects, and its conditions.<key> node if it has one, out of the DAG. Takes an alias too.
function removeCondition(dag, name) {
  const key = keyOf(name);
  if (!VALUED[key] && !BINARY[key]) throw new Error(`unknown condition: ${key}`);
  dag.removeModifiersBySource(idOf(key));
  if (dag.hasNode(`conditions.${key}`)) dag.removeNode(`conditions.${key}`);
}

return { CHECKS_AND_DCS, condition, conditionInfo, VALUED_CONDITIONS, removeCondition };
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
const { degreeOf } = (() => {
// Degrees of success (Player Core p. 401), the reference for what a save's degree entries mean (fc82.11). Plain JS, for
// a browser or goja; nothing on the graph reads it.
const DEGREES = ['critical_failure', 'failure', 'success', 'critical_success'];

// total vs dc gives the degree; a natural 20 or 1 (die) moves it a step "before anything else", never past either end.
// Then adjustments, a save's held entries { from, to, traits?, against? }, apply once to that degree, never chained: an entry
// matches when the degree is its from and the check has every one of its traits and, if it says against (words for what no trait names, as a
// switch's), the caller passed those words, and the best to wins.
function degreeOf({ total, dc, die, adjustments = [], traits = [], against = [] }) {
  let d = total >= dc + 10 ? 3 : total >= dc ? 2 : total <= dc - 10 ? 0 : 1;
  if (die === 20) d = Math.min(3, d + 1);
  else if (die === 1) d = Math.max(0, d - 1);
  const rolled = DEGREES[d];
  const to = adjustments.filter((a) => a.from === rolled && (a.traits ?? []).every((t) => traits.includes(t)) && (a.against === undefined || against.includes(a.against))).map((a) => DEGREES.indexOf(a.to));
  const known = to.filter((i) => i >= 0);
  return DEGREES[known.length ? Math.max(...known) : d];
}

return { degreeOf };
})();
const { badSelection, replacedSelects, deityPick } = (() => {
// choose_deity (w6dve; 521-architect docs/architecture/monster-lab.md section 1, "A choice can take a deity"): a
// template option that takes any published deity. How to read a deity is here; which parts a page takes and where
// they go is the option's `parts` (docs/design/07-pf2e-integration.md has the shape). It gives ordinary template
// effects, so applySelections applies them like any option's.

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const list = (v) => (Array.isArray(v) ? v : []);
const named = (v) => list(v).filter((x) => typeof x?.name === 'string' && x.name.trim() !== '');
const lower = (link) => link.name.trim().toLowerCase();

// A caller's mistake in the selections (Go's ErrBadSelection): code 'bad_selection', which the rules API sends as a 400.
const badSelection = (msg) => Object.assign(new Error(`bad selection: ${msg}`), { code: 'bad_selection' });

const ORDINALS = ['1st', '2nd', '3rd', '4th', '5th', '6th', '7th', '8th', '9th', '10th'];
const ALIGNMENT_WORDS = { L: 'Lawful', N: 'Neutral', C: 'Chaotic', G: 'Good', E: 'Evil' };
// LG → ["Lawful", "Good"], N → ["Neutral"]; "No Alignment", "Any" and a missing field → none.
const alignmentWords = (d) => (/^([LNC][GNE]|N)$/.test(d.alignment ?? '') ? [...new Set([...d.alignment].map((c) => ALIGNMENT_WORDS[c]))] : []);

const link = (l, gameObj) => ({ name: lower(l), alt: lower(l), aonid: l.aonid ?? null, 'game-obj': gameObj, type: 'link' });
const spell = (l) => ({ name: lower(l), subtype: 'spell', type: 'stat_block_section', count: 1, links: [link(l, 'Spells')] });

// A spell entry at half the creature's level, rounded up, its DC (and attack) read from where the page says.
function spellEntry(part, level, spells, { cantrips, focusPoints, attack }) {
  const rank = Math.min(Math.max(Math.ceil(level / 2), 1), 10);
  const text = ORDINALS[rank - 1];
  const at = `$.offense.offensive_actions[?(@.name=='${part.name}')].spells`;
  const item = {
    name: part.name, type: 'stat_block_section', subtype: 'offensive_action', offensive_action_type: 'spells',
    spells: {
      name: part.name, type: 'stat_block_section', subtype: 'spells', spell_type: part.spell_type, spell_tradition: 'Divine',
      ...(focusPoints === undefined ? {} : { focus_points: focusPoints }),
      saving_throw: { type: 'stat_block_section', subtype: 'save_dc', text: 'DC' },
      spell_list: [{ type: 'stat_block_section', subtype: 'spell_list', ...(cantrips ? { cantrips: true } : {}), level: rank, level_text: cantrips ? `(${text})` : text, spells: spells.map(spell) }],
    },
  };
  return [
    ...list(part.effects),
    { operation: 'add_item', target: '$.offense.offensive_actions', item },
    { operation: 'fill', target: `${at}.saving_throw.dc`, value_from: part.dc },
    ...(attack ? [{ operation: 'fill', target: `${at}.spell_attack`, value_from: attack }] : []),
  ];
}

// "a dagger", "an urumi", "jaws".
function withArticle(name) {
  if (/[^s]s$/.test(name) && name !== 'kris') return name;
  return `${/^[aeiou]/.test(name) ? 'an' : 'a'} ${name}`;
}

const TRAITS = '$.creature_type.traits';
// Each part a page can take, in the order they apply. ctx: { deity, level, ask, domains }; ask settles a question and gives
// what is known.
const PARTS = {
  alignment(part, { deity }) {
    const words = alignmentWords(deity);
    if (words.length === 0) return [];
    return [
      { operation: 'replace', target: '$.creature_type.alignment', value: words.join(' ') },
      ...[...Object.values(ALIGNMENT_WORDS), 'Any'].filter((w) => !words.includes(w))
        .map((w) => ({ operation: 'remove_item', target: TRAITS, name: w, conditional: `${TRAITS}[?(@.name=='${w}')] != null` })),
      ...words.map((w) => {
        const item = list(part.traits).find((t) => t?.name === w);
        if (!item) throw new Error(`choose_deity: parts.alignment.traits has no ${w} trait`);
        return { operation: 'add_item', target: TRAITS, item, conditional: `${TRAITS}[?(@.name=='${w}')] == null` };
      }),
    ];
  },
  sanctification(part, { benefits, ask }) {
    const holy = benefits.divine_sanctification;
    const options = list(holy?.options).filter((o) => o === 'holy' || o === 'unholy').map((o) => ({ id: o, name: o }));
    const note = typeof holy?.note === 'string' ? ` (${holy.note})` : '';
    const must = holy?.choice === 'must';
    const text = must ? `Choose holy or unholy${note}.` : `The deity allows ${options.map((o) => o.id).join(' or ')}${note}. Leave it empty for no sanctification.`;
    return ask('sanctification', text, 1, options, { optional: !must }).flatMap((o) => effectsFor(part, o.id, 'sanctification'));
  },
  font(part, { benefits, ask }) {
    const options = [...new Set(named(benefits.divine_font).map(lower))].filter((f) => f === 'heal' || f === 'harm').map((f) => ({ id: f, name: f }));
    return ask('font', "Choose the deity's divine font: heal or harm.", 1, options).flatMap((o) => effectsFor(part, o.id, 'font'));
  },
  cantrip(part, { deity, level, ask }) {
    // A deity with any alignment component gives the spell; a neutral one, or one of "No Alignment" or "Any", the
    // other. One with no alignment field (every remastered deity) is unknown, not neutral: the GM says.
    const words = alignmentWords(deity);
    const known = words.length > 0 || deity.alignment === 'No Alignment' || deity.alignment === 'Any';
    const both = part.neutral ? [part.spell, part.neutral] : [part.spell];
    const options = part.neutral && known ? [words.some((w) => w !== 'Neutral') ? part.spell : part.neutral] : both;
    const text = `The deity's alignment isn't known. Choose ${both.map(lower).join(' or ')}: ${lower(part.spell)} if it has any lawful, chaotic, good or evil component.`;
    return ask('cantrip', text, 1, options.map((l) => ({ id: lower(l), name: lower(l) }))).flatMap(({ id }) => {
      const picked = options.find((l) => lower(l) === id);
      return spellEntry(part, level, [picked], { cantrips: true, attack: picked === part.spell ? part.attack : undefined });
    });
  },
  domains(part, { benefits, level, ask, domain }) {
    const options = named(benefits.domains).map(domain);
    const picked = ask('domains', `Choose ${part.count} of the deity's domains.`, part.count, options.map((o) => o.ref));
    if (picked.length === 0) return [];
    const docs = options.filter((o) => picked.includes(o.ref)).map((o) => o.doc); // the deity's order, however answered
    const spells = docs.map((d) => d.domain_spell);
    const advanced = part.advanced && level >= part.advanced.level;
    if (advanced) spells.push(...docs.map((d) => d.advanced_domain_spell));
    return spellEntry(part, level, spells, { focusPoints: advanced ? part.advanced.focus_points : part.focus_points });
  },
  weapon(part, { benefits, ask }) {
    const weapons = named(benefits.favored_weapon);
    const picked = ask('weapon', "Choose which of the deity's favored weapons it wields.", 1, weapons.map((w) => ({ id: lower(w), name: lower(w) })));
    return picked.flatMap(({ id }) => [
      { operation: 'replace', target: `${part.target}.text`, value: part.text.replaceAll('{weapon}', () => withArticle(id)) },
      { operation: 'add_item', target: `${part.target}.links`, item: link(weapons.find((w) => lower(w) === id), 'Weapons') },
    ]);
  },
};
function effectsFor(part, value, name) {
  if (!Array.isArray(part.effects?.[value])) throw new Error(`choose_deity: parts.${name}.effects has no ${value}`);
  return part.effects[value];
}

// The ids of the page's own selects the deity's values win over: an answer to one is not applied.
const replacedSelects = (spec) => Object.values(spec.parts ?? {}).flatMap((p) => list(p?.replaces));

// The deity a choice names, as template effects, with the questions print leaves open and the answers it doesn't
// offer. choice: { record: ref, answers? }. resolveRecord: a ref, or a link's { 'game-obj', aonid } → the document, or
// a list of the documents that match.
function deityPick(spec, choice, level, resolveRecord) {
  if (spec.from?.type !== 'deity' || !isObject(spec.parts)) throw new Error('choose_deity needs from.type "deity" and parts');
  const unknown = Object.keys(spec.parts).filter((k) => !Object.hasOwn(PARTS, k));
  if (unknown.length) throw new Error(`choose_deity has no part ${unknown.join(', ')}`);
  if (!choice.record?.entry_id && !choice.record?.game_id) throw badSelection('no deity is named (record needs an entry_id or game_id)');
  if (!resolveRecord) throw badSelection('a deity is not supported here (no record resolver)');
  const id = choice.record.entry_id || choice.record.game_id;
  // One entry printed in two books is one entry.
  const find = (ref, what) => {
    const got = resolveRecord(ref);
    const docs = [...new Map((Array.isArray(got) ? got : [got]).filter(isObject).map((d) => [d['entry-id'] ?? d, d])).values()];
    if (docs.length > 1) throw new Error(`${what} matches ${docs.length} entries`);
    return docs[0];
  };
  const doc = find(choice.record, `deity "${id}"`);
  if (!doc) throw badSelection(`deity "${choice.record.name ?? id}" not found`);
  if (!isObject(doc.deity)) throw badSelection(`entry "${id}" is not a deity`);
  if (list(spec.except).includes(doc['entry-id'])) throw badSelection(`${doc.name} gives nothing to take here`);

  const answers = isObject(choice.answers) ? choice.answers : {};
  const given = (key) => (Array.isArray(answers[key]) ? answers[key] : [answers[key]]).filter((a) => a !== undefined && a !== null && a !== '');
  const questions = [];
  const kept = new Map();
  const has = new Set(); // the parts the deity has something for
  // A ref is the option with its entry id, or its game id where it has none; a word is the option's id.
  const matches = (o, a) => (isObject(a) ? (a.entry_id ? o.entry_id === a.entry_id : Boolean(a.game_id) && o.game_id === a.game_id) : o.id !== undefined && o.id === a);
  const ask = (key, description, count, options, { optional = false } = {}) => {
    const settled = !optional && options.length <= count;
    if (options.length) has.add(key);
    const known = [];
    const good = [];
    for (const a of given(key)) {
      const o = options.find((x) => matches(x, a));
      if (o && known.includes(o)) good.push(a); // the same answer twice counts once
      else if (o && (settled || known.length < count)) { known.push(o); good.push(a); }
    }
    kept.set(key, good);
    if (settled) return options;
    if (options.length) questions.push({ id: key, description, count, ...(optional ? { optional: true } : {}), ...(!optional && known.length < count ? { open: true } : {}), options });
    return known;
  };
  const domain = (l) => {
    const what = `${doc.name}'s domain ${l.name} (Domains ${l.aonid})`;
    const d = find({ 'game-obj': 'Domains', aonid: l.aonid }, what);
    if (!isObject(d?.domain) || !d.domain.domain_spell?.name || !d.domain.advanced_domain_spell?.name) throw new Error(`${what} is not a domain in our data`);
    return { doc: d.domain, ref: { entry_id: d['entry-id'], game_id: d['game-id'], version: version(d.schema_version), name: d.name } };
  };
  const ctx = { deity: doc.deity, benefits: doc.deity.devotee_benefits ?? {}, level, ask, domain };
  const missing = [];
  const effects = Object.entries(PARTS).flatMap(([key, read]) => {
    if (!isObject(spec.parts[key])) return [];
    const own = read(spec.parts[key], ctx);
    if (!own.length && !has.has(key)) missing.push(key); // w6dve.7: the host says what the deity gives none of
    return own;
  });
  const dropped = Object.keys(answers).flatMap((key) => given(key).filter((a) => !(kept.get(key) ?? []).includes(a)).map((answer) => ({ id: key, answer })));
  return { effects, questions, dropped, missing };
}
// The files hold 1.0 as a number, which JSON.parse makes 1.
const version = (v) => (Number.isInteger(v) ? v.toFixed(1) : String(v));

return { badSelection, replacedSelects, deityPick };
})();
const { familiarSection } = (() => {
// The character document's character.familiar (bd_521Studios-jylja; Player Core pp. 212 and 259), its parts in the creature
// shapes. It isn't a stat block: it "doesn't have or use its own attribute modifiers". write() (character.js) hands over what it uses.
const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

function familiarSection({ result, graph, value, live, picked, spellcasting, section, title, place }) {
  // Two sources are one familiar.
  const bases = live.filter((a) => a.record.id === 'pf2e:familiar').sort((a, b) => a.level - b.level || cmp(a.path, b.path));
  const base = bases[0];
  if (!base) return undefined;
  const at = '/character/familiar';
  const held = (list) => (result.held?.[`familiar.${list}`] ?? []).filter((e) => typeof e.id === 'string').map((e) => ({ ...e, name: typeof e.name === 'string' && e.name.trim() ? e.name : title(e.id) }));
  const level = value('level');
  // "Your spellcasting attribute modifier + your level instead of 3 + your level if it's higher": the class's that gives it.
  const byPath = new Map(result.applications.map((a) => [a.path, a]));
  let giver = base;
  while (giver && giver.record.type !== 'class') giver = byPath.get(giver.parent ?? giver.slot?.slice(0, giver.slot.lastIndexOf('/')));
  const { attribute } = spellcasting.find((c) => c.class === giver?.record.name) ?? spellcasting[0] ?? {};
  const casting = attribute ? value(`attributes.${attribute}`) : 0;
  const keen = level + Math.max(3, casting);
  // "Equal to yours before applying circumstance or status bonuses or penalties": by type, a switched-on one's too.
  const yours = (n) => graph.explain(n).modifiers.filter((m) => m.kept !== false && ['circumstance', 'status'].includes(m.bonus_type)).reduce((v, m) => v - m.value, value(n));

  const speeds = Object.fromEntries(['land', 'swim', 'climb', 'fly', 'burrow'].map((s) => [s, value(`familiar.speed.${s}`)]));
  if (value('familiar.amphibious') > 0) speeds.land = speeds.swim = Math.max(speeds.land, speeds.swim);
  const movement = Object.entries(speeds).filter(([, v]) => v > 0).map(([s, v]) => section('speed', { movement_type: s === 'land' ? 'walk' : s, name: `${s === 'land' ? '' : `${s} `}${v} feet`, value: v }));
  const senses = held('senses').filter((e, _, all) => e.id !== 'low_light_vision' || !all.some((x) => x.id === 'darkvision')).map((e) => section('ability', { name: e.name, ability_type: 'special_sense',
    ...(typeof e.acuity === 'string' ? { modifiers: [section('modifier', { name: e.acuity })] } : {}), ...(Number.isFinite(e.range) ? { range: section('range', { range: e.range, text: `${e.range} feet`, unit: 'feet' }) } : {}) }));
  const resists = value('familiar.major_resistance') > 0 ? level : Math.max(1, Math.floor(level / 2));
  const resistances = held('resistances').map((e) => section('resistance', { name: e.name, value: resists }));
  const immunities = held('immunities').map((e) => section('immunity', { name: e.name })).sort((a, b) => cmp(a.name, b.name));
  const languages = held('languages').map((e) => section('language', { name: e.name }));
  const skills = [['Acrobatics', keen], ['Stealth', keen], ...held('skills').map((e) => [e.name, level + casting])].sort(([a], [b]) => cmp(a, b)).map(([name, v]) => section('skill', { name, value: v }));

  // A lasting pick (Leshy Familiar's plant or fungus) is one it always has.
  const abilities = [
    ...held('fixed').filter((e) => typeof e.text === 'string').map((e) => ({ row: { name: e.name, kind: 'fixed', text: e.text }, app: (e.sources ?? []).map((s) => s.slice(s.lastIndexOf('@') + 1)) })),
    ...live.filter((a) => a.record.type === 'familiar_ability').map((a) => ({ row: { name: a.record.name, kind: a.how === 'picked' && a.via?.daily !== true ? 'fixed' : a.record.kind, ...(a.record.text ? { text: a.record.text } : {}),
      ...(Number.isInteger(a.record.aonid) ? { aonid: a.record.aonid } : {}), ...(a.record.source ? { source: a.record.source } : {}), ...picked(a) }, app: [a.path] }))
      .sort((a, b) => cmp(a.row.name, b.row.name) || cmp(a.app[0], b.app[0])),
  ];
  abilities.forEach((x, i) => place(`${at}/abilities/${i}`, { app: x.app }));
  place(at, { app: [base.path] });
  place(`${at}/abilities_per_day`, { node: 'familiar.abilities_per_day' });
  const said = (id) => { const p = bases.map((b) => result.picks.find((x) => x.slot === `${b.path}/${id}`)).find(Boolean); return p ? { [id]: typeof p.name === 'string' && p.name.trim() ? p.name : title(p.value) } : {}; };
  return {
    ...said('name'), ...said('animal'), level, size: 'Tiny', traits: held('traits').map((e) => ({ name: e.name, type: 'trait' })).sort((a, b) => cmp(a.name, b.name)),
    senses: section('senses', { perception: section('perception', { value: keen }), special_senses: senses }),
    skills, other_skills: level,
    ...(languages.length ? { languages: section('languages', { languages }) } : {}),
    defense: section('defense', {
      ac: section('armor_class', { value: yours('ac') }),
      saves: section('saves', Object.fromEntries([['fort', 'Fort', 'fortitude'], ['ref', 'Ref', 'reflex'], ['will', 'Will', 'will']].map(([k, name, n]) => [k, section('save', { name, value: yours(`saves.${n}`) })]))),
      hitpoints: [section('hitpoints', { hp: level * value('familiar.hp_per_level'), ...(immunities.length ? { immunities } : {}), ...(resistances.length ? { resistances } : {}) })],
    }),
    speed: section('speeds', { movement }),
    abilities_per_day: value('familiar.abilities_per_day'),
    abilities: abilities.map((x) => x.row),
  };
}

return { familiarSection };
})();
const { FEAT_REFS } = (() => {
// The feats backgrounds link, by the background's edition and the link's aonid: a ref with ids, the feat's own name and its
// kind (skill, general or bonus). Generated by tools/gen-pf2e-feat-refs.mjs from pfsrd2-data 4550874b32; don't edit by hand.
const FEAT_REFS = {
 "legacy": {
  "69": {
   "name": "Haughty Obstinacy",
   "entry_id": "0f6d8a8e-da63-42a7-b669-bef06adccc42",
   "game_id": "2f92022b1f9d9b419ce07eb065505fbe",
   "version": "1.0",
   "book": "Core Rulebook",
   "page": 57,
   "kind": "bonus"
  },
  "750": {
   "name": "Additional Lore",
   "entry_id": "655cba39-ecaf-42c1-b7b0-28123b1d01d6",
   "game_id": "301a629766f6ddb4fdb4c370cc76d344",
   "version": "1.0",
   "book": "Core Rulebook",
   "page": 258,
   "kind": "skill"
  },
  "752": {
   "name": "Alchemical Crafting",
   "entry_id": "892442d0-6d8f-44bf-9be9-3baa55dabe08",
   "game_id": "862e6c8b02b850a07a5013189ff38364",
   "version": "1.0",
   "book": "Core Rulebook",
   "page": 258,
   "kind": "skill"
  },
  "754": {
   "name": "Arcane Sense",
   "entry_id": "223b1cdc-1bad-466d-84e0-6f316d5d932b",
   "game_id": "b43959ac170669b142da012bd787c805",
   "version": "1.0",
   "book": "Core Rulebook",
   "page": 258,
   "kind": "skill"
  },
  "756": {
   "name": "Assurance",
   "entry_id": "960d3d79-fe50-4a50-95d3-868039463efd",
   "game_id": "7ab4dc7decbded636cd0a3039074400a",
   "version": "1.0",
   "book": "Core Rulebook",
   "page": 258,
   "kind": "skill"
  },
  "758": {
   "name": "Bargain Hunter",
   "entry_id": "cde286c4-6e87-4e64-b1c4-7848a786c307",
   "game_id": "c15f2324d8f3cc543ed66b25c6b50273",
   "version": "1.0",
   "book": "Core Rulebook",
   "page": 258,
   "kind": "skill"
  },
  "760": {
   "name": "Battle Medicine",
   "entry_id": "199912f4-9995-460e-9fe0-ff6e41afb593",
   "game_id": "50f491f64f3af66e79420332c31ae989",
   "version": "1.0",
   "book": "Core Rulebook",
   "page": 258,
   "kind": "skill"
  },
  "764": {
   "name": "Canny Acumen",
   "entry_id": "7ab391a5-40ae-4cec-9552-7976f5c22bf1",
   "game_id": "0c0b0c770e24a1cdf07e418623357fa8",
   "version": "1.0",
   "book": "Core Rulebook",
   "page": 259,
   "kind": "general"
  },
  "765": {
   "name": "Cat Fall",
   "entry_id": "ebfa1483-8579-4194-a54c-eb4c33d22b10",
   "game_id": "15bbde50fac7d9c56bfd212cbbd3249b",
   "version": "1.0",
   "book": "Core Rulebook",
   "page": 259,
   "kind": "skill"
  },
  "766": {
   "name": "Charming Liar",
   "entry_id": "b420bac8-33c6-47d7-9c3e-8fb211628a0c",
   "game_id": "9185984c097b5f82f06b269ae4edddc7",
   "version": "1.0",
   "book": "Core Rulebook",
   "page": 259,
   "kind": "skill"
  },
  "768": {
   "name": "Combat Climber",
   "entry_id": "9315d583-7d6e-4298-8827-4a0db295d301",
   "game_id": "67b4cafeaeb4e404124ae302d61b7389",
   "version": "1.0",
   "book": "Core Rulebook",
   "page": 260,
   "kind": "skill"
  },
  "772": {
   "name": "Courtly Graces",
   "entry_id": "901f96bd-bc2d-482e-9653-6b050d5ee5a8",
   "game_id": "b1be677c8d84e4a840b46d7b2fa22843",
   "version": "1.0",
   "book": "Core Rulebook",
   "page": 260,
   "kind": "skill"
  },
  "774": {
   "name": "Diehard",
   "entry_id": "50c4bbda-223f-496e-a499-26dc935d6f41",
   "game_id": "f14d8df2c3f8a8392027961fed5ccdc2",
   "version": "1.0",
   "book": "Core Rulebook",
   "page": 260,
   "kind": "general"
  },
  "776": {
   "name": "Dubious Knowledge",
   "entry_id": "7555a915-aa92-41a6-8260-c849fb281ddf",
   "game_id": "c0efac36f5aca7df7b6bbfa5924f985b",
   "version": "1.0",
   "book": "Core Rulebook",
   "page": 260,
   "kind": "skill"
  },
  "778": {
   "name": "Experienced Professional",
   "entry_id": "392e5308-7809-45f3-b757-7258cb730f35",
   "game_id": "fb1b53b0bc3d8b9d26f06935bbd967e7",
   "version": "1.0",
   "book": "Core Rulebook",
   "page": 261,
   "kind": "skill"
  },
  "779": {
   "name": "Experienced Smuggler",
   "entry_id": "435d8fb7-792b-4eaf-9525-86902c9f2fc6",
   "game_id": "f3e6e0d7835cc69d148acfb3802bd871",
   "version": "1.0",
   "book": "Core Rulebook",
   "page": 261,
   "kind": "skill"
  },
  "780": {
   "name": "Experienced Tracker",
   "entry_id": "fbba3d10-a7d1-4d47-b1d4-c1368ebcdc83",
   "game_id": "09e29b0e1d06c493201a4c83e9f72e5c",
   "version": "1.0",
   "book": "Core Rulebook",
   "page": 261,
   "kind": "skill"
  },
  "781": {
   "name": "Fascinating Performance",
   "entry_id": "38a882c6-7f44-482f-a2c8-a364a05796ae",
   "game_id": "044a4a7d0b786a9b12e10aa393d762e8",
   "version": "1.0",
   "book": "Core Rulebook",
   "page": 261,
   "kind": "skill"
  },
  "786": {
   "name": "Forager",
   "entry_id": "1c0eb0d8-16f4-4bba-9dd5-a2f92f732792",
   "game_id": "9465a0a97079c289bc78387d091638e0",
   "version": "1.0",
   "book": "Core Rulebook",
   "page": 261,
   "kind": "skill"
  },
  "788": {
   "name": "Group Coercion",
   "entry_id": "ec86fba3-7b38-4abf-a64b-a72e8c9ca7e8",
   "game_id": "6f528e996113720ef80d65f6d6e6e980",
   "version": "1.0",
   "book": "Core Rulebook",
   "page": 262,
   "kind": "skill"
  },
  "789": {
   "name": "Group Impression",
   "entry_id": "be7d00ca-1d95-4340-a59d-ba03db039a2d",
   "game_id": "f9182c0bb48660812d04b4a70cdcd429",
   "version": "1.0",
   "book": "Core Rulebook",
   "page": 262,
   "kind": "skill"
  },
  "790": {
   "name": "Hefty Hauler",
   "entry_id": "5fed782a-e716-4582-91dc-b53a51719dbc",
   "game_id": "9c516c2e57b3ffecd7f22947cde0a8da",
   "version": "1.0",
   "book": "Core Rulebook",
   "page": 262,
   "kind": "skill"
  },
  "791": {
   "name": "Hobnobber",
   "entry_id": "f953943f-0918-4e8d-9c20-552958be2034",
   "game_id": "3ea3af283ffafab81ec95c7178c245e8",
   "version": "1.0",
   "book": "Core Rulebook",
   "page": 262,
   "kind": "skill"
  },
  "793": {
   "name": "Impressive Performance",
   "entry_id": "7d38fa43-5992-4dd7-8a49-4e2c70a43533",
   "game_id": "7e608d90ee92b7762eeb086a64ed3104",
   "version": "1.0",
   "book": "Core Rulebook",
   "page": 262,
   "kind": "skill"
  },
  "796": {
   "name": "Intimidating Glare",
   "entry_id": "aea80dc0-4384-4d53-9770-99b6d59cf424",
   "game_id": "11328ee65b5545fee6142efa2676d394",
   "version": "1.0",
   "book": "Core Rulebook",
   "page": 262,
   "kind": "skill"
  },
  "810": {
   "name": "Lengthy Diversion",
   "entry_id": "0d691c92-def0-4ee5-aba5-3dd332714c68",
   "game_id": "3fea728e21228a967d0aff4c43bfa06e",
   "version": "1.0",
   "book": "Core Rulebook",
   "page": 263,
   "kind": "skill"
  },
  "811": {
   "name": "Lie to Me",
   "entry_id": "c3e42654-dadb-4428-ba43-559cc9f6f310",
   "game_id": "5e3af97d6513ece9931bb36425f57ed4",
   "version": "1.0",
   "book": "Core Rulebook",
   "page": 263,
   "kind": "skill"
  },
  "814": {
   "name": "Multilingual",
   "entry_id": "840f25e1-f503-4594-b331-415e3778cb05",
   "game_id": "6c70865d58144fb0926b9c18befe2cce",
   "version": "1.0",
   "book": "Core Rulebook",
   "page": 264,
   "kind": "skill"
  },
  "815": {
   "name": "Natural Medicine",
   "entry_id": "1bfc0f9c-86c0-4d51-a0d2-0159f30a25ea",
   "game_id": "a80e642fdeef39f37e049a7a9afbfc4e",
   "version": "1.0",
   "book": "Core Rulebook",
   "page": 264,
   "kind": "skill"
  },
  "817": {
   "name": "Oddity Identification",
   "entry_id": "13b8e401-f638-4515-892a-c6f07569c482",
   "game_id": "768313de9a4f19700c301b99be694f50",
   "version": "1.0",
   "book": "Core Rulebook",
   "page": 264,
   "kind": "skill"
  },
  "818": {
   "name": "Pickpocket",
   "entry_id": "3a92ba8c-10aa-4a9f-acac-d18548acf5fd",
   "game_id": "82c15e5758d2ea995ccfb342c5504d47",
   "version": "1.0",
   "book": "Core Rulebook",
   "page": 264,
   "kind": "skill"
  },
  "822": {
   "name": "Quick Coercion",
   "entry_id": "997dd147-7a2a-490b-9a45-a5e01bab714a",
   "game_id": "622cc315f250ce6b50d2b095aaa4ac00",
   "version": "1.0",
   "book": "Core Rulebook",
   "page": 264,
   "kind": "skill"
  },
  "824": {
   "name": "Quick Identification",
   "entry_id": "796b94f0-d96f-4b43-a915-afa600da9b60",
   "game_id": "43487288b764ff2e37b1684063b9393a",
   "version": "1.0",
   "book": "Core Rulebook",
   "page": 264,
   "kind": "skill"
  },
  "825": {
   "name": "Quick Jump",
   "entry_id": "d1f8038b-be57-4790-b9e4-547608cd2650",
   "game_id": "142ffc49cad77770cb3aeedefb6a8c18",
   "version": "1.0",
   "book": "Core Rulebook",
   "page": 264,
   "kind": "skill"
  },
  "827": {
   "name": "Quick Repair",
   "entry_id": "a66b70e5-4a53-4b26-97a9-639d6af32327",
   "game_id": "5dabc7395bc932dd859d9ddac9d5636d",
   "version": "1.0",
   "book": "Core Rulebook",
   "page": 265,
   "kind": "skill"
  },
  "833": {
   "name": "Read Lips",
   "entry_id": "2d0fff54-dddc-42ac-91c8-18a361c2b9ef",
   "game_id": "258bc39c015844c20035e87827045996",
   "version": "1.0",
   "book": "Core Rulebook",
   "page": 265,
   "kind": "skill"
  },
  "834": {
   "name": "Recognize Spell",
   "entry_id": "3cae4fa4-6d11-4262-bfab-2bc7666f97cc",
   "game_id": "720f9ded1395222638f03bcac6d4df4b",
   "version": "1.0",
   "book": "Core Rulebook",
   "page": 265,
   "kind": "skill"
  },
  "840": {
   "name": "Sign Language",
   "entry_id": "740cb99a-1568-40be-a3bd-0615f8d67b51",
   "game_id": "ce876028e1fd4aa96cb02ed87997a8f4",
   "version": "1.0",
   "book": "Core Rulebook",
   "page": 266,
   "kind": "skill"
  },
  "841": {
   "name": "Skill Training",
   "entry_id": "5c11d436-80cd-414b-9fae-695b091d5bf3",
   "game_id": "e0651c3d8c877b6e6f520e5d42d0bdb6",
   "version": "1.0",
   "book": "Core Rulebook",
   "page": 266,
   "kind": "skill"
  },
  "844": {
   "name": "Specialty Crafting",
   "entry_id": "1c60309f-69af-4df3-b679-3b315ef9202e",
   "game_id": "40d186213684ac3096186f8a6a78d17e",
   "version": "1.0",
   "book": "Core Rulebook",
   "page": 266,
   "kind": "skill"
  },
  "845": {
   "name": "Steady Balance",
   "entry_id": "a13466ca-a22c-4e1b-8361-6046250e0713",
   "game_id": "f21017c6400a7add449ce0db658a708d",
   "version": "1.0",
   "book": "Core Rulebook",
   "page": 267,
   "kind": "skill"
  },
  "846": {
   "name": "Streetwise",
   "entry_id": "14b01c96-11c0-4f47-bc5a-3d8ee5ea619d",
   "game_id": "652854b3aa00300e29ea26392467c6bc",
   "version": "1.0",
   "book": "Core Rulebook",
   "page": 267,
   "kind": "skill"
  },
  "847": {
   "name": "Student of the Canon",
   "entry_id": "080a8acc-46f5-472e-b113-8f41c3f53487",
   "game_id": "d2de6fd36570eaeaa297032c331e356c",
   "version": "1.0",
   "book": "Core Rulebook",
   "page": 267,
   "kind": "skill"
  },
  "848": {
   "name": "Subtle Theft",
   "entry_id": "3588e1dd-7ddf-4942-8653-402d8b176ca4",
   "game_id": "4aa64215d5e29774b1ec5eabcab414c2",
   "version": "1.0",
   "book": "Core Rulebook",
   "page": 267,
   "kind": "skill"
  },
  "849": {
   "name": "Survey Wildlife",
   "entry_id": "b3c90e6e-e461-4a28-aec9-61e37a5fa7cf",
   "game_id": "94b64a449970ce039262974288937e31",
   "version": "1.0",
   "book": "Core Rulebook",
   "page": 267,
   "kind": "skill"
  },
  "851": {
   "name": "Terrain Expertise",
   "entry_id": "7d872880-742e-41d8-8b13-afb606380a61",
   "game_id": "aa8c2100ab55051aaa561a175bfb0372",
   "version": "1.0",
   "book": "Core Rulebook",
   "page": 267,
   "kind": "skill"
  },
  "852": {
   "name": "Terrain Stalker",
   "entry_id": "5d2cd11c-bc86-49ad-9d4e-7c773bc9ec51",
   "game_id": "538ee4b66dc339dc83c01ae85981ce4b",
   "version": "1.0",
   "book": "Core Rulebook",
   "page": 267,
   "kind": "skill"
  },
  "854": {
   "name": "Titan Wrestler",
   "entry_id": "2205197b-426d-41ea-9655-7341dc40e5de",
   "game_id": "80db3b21d1db349cfbbb517ec4c939a8",
   "version": "1.0",
   "book": "Core Rulebook",
   "page": 268,
   "kind": "skill"
  },
  "855": {
   "name": "Toughness",
   "entry_id": "dcb57a5e-8d6f-42f7-a988-f6c6d1d6a453",
   "game_id": "d5c5529df424c094470d7ca93f9614d2",
   "version": "1.0",
   "book": "Core Rulebook",
   "page": 268,
   "kind": "general"
  },
  "856": {
   "name": "Train Animal",
   "entry_id": "f0dce9d5-03a5-485a-b7cb-a02ee6cab4d2",
   "game_id": "b19c83220c7652b3dbf8ee0185adfdfd",
   "version": "1.0",
   "book": "Core Rulebook",
   "page": 268,
   "kind": "skill"
  },
  "857": {
   "name": "Trick Magic Item",
   "entry_id": "aaba917f-04e8-41b2-b563-38b6c2d17607",
   "game_id": "2e56e550e39cddbef6062eeffe9301ff",
   "version": "1.0",
   "book": "Core Rulebook",
   "page": 268,
   "kind": "skill"
  },
  "858": {
   "name": "Underwater Marauder",
   "entry_id": "a7a20096-e08a-4e55-a1ad-5c000bef5bc0",
   "game_id": "cae93bf08b3453d1983a87753ad04f38",
   "version": "1.0",
   "book": "Core Rulebook",
   "page": 268,
   "kind": "skill"
  },
  "862": {
   "name": "Virtuosic Performer",
   "entry_id": "422c07e3-f558-4f09-bc6d-cfd8c0f84d8f",
   "game_id": "a97acf6bcaa26f4224fbb111cc1ab6fe",
   "version": "1.0",
   "book": "Core Rulebook",
   "page": 268,
   "kind": "skill"
  },
  "1213": {
   "name": "Ravening's Desperation",
   "entry_id": "56d87cd5-f4db-46e8-a5e3-8e89b420b5b9",
   "game_id": "b6a98e172cf480714e6f5c1897f9cbd4",
   "version": "1.0",
   "book": "Pathfinder #153: Life's Long Shadows",
   "page": 67,
   "kind": "skill"
  },
  "2109": {
   "name": "Armor Assist",
   "entry_id": "8ab46c1a-b43d-4d2c-8378-682912183388",
   "game_id": "6c275391fa4649d95d21bbbdd1205f8a",
   "version": "1.0",
   "book": "Advanced Player's Guide",
   "page": 203,
   "kind": "skill"
  },
  "2116": {
   "name": "Concealing Legerdemain",
   "entry_id": "cd629ac4-cb5d-43fa-886a-be112d710587",
   "game_id": "a331fe0b2327399e9a55f379fe6635d1",
   "version": "1.0",
   "book": "Advanced Player's Guide",
   "page": 204,
   "kind": "skill"
  },
  "2118": {
   "name": "Crafter's Appraisal",
   "entry_id": "ca7cabed-f0fd-4ad6-9ce8-20366c65795b",
   "game_id": "4568ec12da3834fe86b2cf7852fa80e4",
   "version": "1.0",
   "book": "Advanced Player's Guide",
   "page": 204,
   "kind": "skill"
  },
  "2120": {
   "name": "Deceptive Worship",
   "entry_id": "e3cdf1b8-8e60-4b47-a39f-86a9dd50e3dd",
   "game_id": "839081821154447c54e366e4a2af723a",
   "version": "1.0",
   "book": "Advanced Player's Guide",
   "page": 204,
   "kind": "skill"
  },
  "2126": {
   "name": "Express Rider",
   "entry_id": "4cd6bc6f-68a7-4b67-a133-0a006eca8494",
   "game_id": "eb34b6807f0322467ec20a79192da671",
   "version": "1.0",
   "book": "Advanced Player's Guide",
   "page": 206,
   "kind": "skill"
  },
  "2127": {
   "name": "Eye for Numbers",
   "entry_id": "250b63a8-f58b-40e8-b5f6-e281e91b4896",
   "game_id": "3913f41ac2f5897a2efe9f5294a05ea2",
   "version": "1.0",
   "book": "Advanced Player's Guide",
   "page": 206,
   "kind": "skill"
  },
  "2128": {
   "name": "Forensic Acumen",
   "entry_id": "43aacc1e-bce9-4c8b-9ef2-aea456220827",
   "game_id": "8a30f7ac9668ec0cdd02b577427bacbc",
   "version": "1.0",
   "book": "Advanced Player's Guide",
   "page": 206,
   "kind": "skill"
  },
  "2129": {
   "name": "Glean Contents",
   "entry_id": "dc889d09-7afa-4e3b-aa97-eeb2738254fe",
   "game_id": "e1329d84c62e4202b4ea5c79dcba130e",
   "version": "1.0",
   "book": "Advanced Player's Guide",
   "page": 206,
   "kind": "skill"
  },
  "2135": {
   "name": "Inoculation",
   "entry_id": "32df3642-9e48-443d-b2a0-ef19661fa924",
   "game_id": "8c590d95528f138eccaf62f2eb470f3d",
   "version": "1.0",
   "book": "Advanced Player's Guide",
   "page": 207,
   "kind": "skill"
  },
  "2139": {
   "name": "No Cause for Alarm",
   "entry_id": "ce76f810-fb3a-4ac9-8277-9472991e6ce9",
   "game_id": "be88b3632fd2b420b2b8f7fc27a45385",
   "version": "1.0",
   "book": "Advanced Player's Guide",
   "page": 208,
   "kind": "skill"
  },
  "2141": {
   "name": "Pilgrim's Token",
   "entry_id": "ab54df2c-78cb-4b2e-b5f3-5de092dc102d",
   "game_id": "d9c617f0459480caf430c0e81ccb2ae7",
   "version": "1.0",
   "book": "Advanced Player's Guide",
   "page": 208,
   "kind": "skill"
  },
  "2146": {
   "name": "Risky Surgery",
   "entry_id": "4378b845-724a-4897-86b1-c317c2429626",
   "game_id": "1987d93f1229b078a2855b35ca5df1d7",
   "version": "1.0",
   "book": "Advanced Player's Guide",
   "page": 208,
   "kind": "skill"
  },
  "2147": {
   "name": "Root Magic",
   "entry_id": "8080a0e3-24ff-428b-baa5-4bb3012bf8db",
   "game_id": "76f1604414e9f63ad0ee8991d87724cc",
   "version": "1.0",
   "book": "Advanced Player's Guide",
   "page": 208,
   "kind": "skill"
  },
  "2148": {
   "name": "Schooled in Secrets",
   "entry_id": "704f9ed4-64c2-4aec-b297-c0b5414a88ce",
   "game_id": "4a58b16fc9cdebd56d6c16247081a5be",
   "version": "1.0",
   "book": "Advanced Player's Guide",
   "page": 208,
   "kind": "skill"
  },
  "2149": {
   "name": "Seasoned",
   "entry_id": "6b3b026b-20e5-443c-9106-a8412a5f5b2c",
   "game_id": "4c986ccc55b574b3b2158390fd7fc780",
   "version": "1.0",
   "book": "Advanced Player's Guide",
   "page": 209,
   "kind": "skill"
  },
  "3495": {
   "name": "Stitch Flesh",
   "entry_id": "670204aa-f676-47f3-bf20-ff1d6b76270a",
   "game_id": "3fee96e8565efad327a3d86265ea0554",
   "version": "1.0",
   "book": "Book of the Dead",
   "page": 45,
   "kind": "skill"
  },
  "3780": {
   "name": "Blasting Beams",
   "entry_id": "3f59d998-8fb2-4e21-a36c-097432f6fde1",
   "game_id": "02c5567e15494ea31c825a4c79f9a8ec",
   "version": "1.0",
   "book": "Gatewalkers Player's Guide",
   "page": 9,
   "kind": "bonus"
  },
  "3781": {
   "name": "Consume Energy",
   "entry_id": "3042d3bb-6442-4ba8-bbc1-d87fd71b472a",
   "game_id": "cdc80e06cb23b71e3c4122bd3b6faf72",
   "version": "1.0",
   "book": "Gatewalkers Player's Guide",
   "page": 9,
   "kind": "bonus"
  },
  "3784": {
   "name": "Bone Spikes",
   "entry_id": "ed3273a6-5353-46d5-8067-3c12f0ccc81b",
   "game_id": "04eb5424e89783f09563bf1c9c4ca143",
   "version": "1.0",
   "book": "Gatewalkers Player's Guide",
   "page": 10,
   "kind": "bonus"
  },
  "3785": {
   "name": "Titan Swing",
   "entry_id": "07a6675c-7f34-41f7-94e1-187a9b426fc3",
   "game_id": "c499ad1b79bdcb0fc6b7fb9efa0c53c1",
   "version": "1.0",
   "book": "Gatewalkers Player's Guide",
   "page": 10,
   "kind": "bonus"
  },
  "3788": {
   "name": "Eerie Flicker",
   "entry_id": "39307d37-d2e4-414d-9f83-a5b1febd4a5e",
   "game_id": "e7d813592741524e8502c549549d388b",
   "version": "1.0",
   "book": "Gatewalkers Player's Guide",
   "page": 11,
   "kind": "bonus"
  },
  "3789": {
   "name": "Ghostly Grasp (Deviant)",
   "entry_id": "70103886-e44a-49bb-824e-2c50f2eb2f40",
   "game_id": "fcdcb2524ca0cd580fe9bfbf4e37be9d",
   "version": "1.0",
   "book": "Gatewalkers Player's Guide",
   "page": 11,
   "kind": "bonus"
  },
  "4164": {
   "name": "Contract Negotiator",
   "entry_id": "f796b618-e8a2-436e-9996-40e33acc00de",
   "game_id": "26a839e83b601168498b4eae18d0cf67",
   "version": "1.0",
   "book": "Highhelm",
   "page": 72,
   "kind": "skill"
  }
 },
 "remastered": {
  "750": {
   "name": "Additional Lore",
   "entry_id": "63c799b2-0e41-44e5-b6e1-59fcb03c5e6f",
   "game_id": "6af843f7788d851183d91f86ac158532",
   "version": "1.0",
   "book": "Player Core",
   "page": 252,
   "kind": "skill"
  },
  "756": {
   "name": "Assurance",
   "entry_id": "a0d9e06f-9aa6-48e8-8c1e-304503884162",
   "game_id": "ef8c7da1f588b0d76d0816f299434f1a",
   "version": "1.0",
   "book": "Player Core",
   "page": 252,
   "kind": "skill"
  },
  "758": {
   "name": "Bargain Hunter",
   "entry_id": "de0cd3de-464d-4c37-9a7c-f84e7a3cbef8",
   "game_id": "1eb479b0dcc4c2cbb0d1b162a721e4c0",
   "version": "1.0",
   "book": "Player Core",
   "page": 252,
   "kind": "skill"
  },
  "760": {
   "name": "Battle Medicine",
   "entry_id": "8c22c741-a4d8-42f0-93d3-2cc5f179295b",
   "game_id": "d12ec0bbc08f5d2f399bfc49b992c989",
   "version": "1.0",
   "book": "Player Core",
   "page": 253,
   "kind": "skill"
  },
  "763": {
   "name": "Breath Control",
   "entry_id": "ccda23f7-b34f-4cd6-a23e-1ae6f230ab0f",
   "game_id": "eafa1cd3871bb04e69f3cbc121db0972",
   "version": "1.0",
   "book": "Player Core",
   "page": 253,
   "kind": "general"
  },
  "765": {
   "name": "Cat Fall",
   "entry_id": "cc270079-3c07-418d-81ab-733e455cbb2a",
   "game_id": "8a6ab9059f1c9244b777c2984326f67a",
   "version": "1.0",
   "book": "Player Core",
   "page": 253,
   "kind": "skill"
  },
  "766": {
   "name": "Charming Liar",
   "entry_id": "906e0288-b225-47d4-a8d7-f0b23c57d08e",
   "game_id": "dc4949afaa233919c9a73a9e9b9353d4",
   "version": "1.0",
   "book": "Player Core",
   "page": 253,
   "kind": "skill"
  },
  "772": {
   "name": "Courtly Graces",
   "entry_id": "015a57c3-1648-40cf-9386-4c368cd03a5c",
   "game_id": "1dad989f5a8a2ed8af7b3c11fc3a0dd2",
   "version": "1.0",
   "book": "Player Core",
   "page": 254,
   "kind": "skill"
  },
  "776": {
   "name": "Dubious Knowledge",
   "entry_id": "e2e59347-fc1e-4b1e-8f08-9da170012897",
   "game_id": "0539319f9bebe9c2e3a3ecf1e3fb9506",
   "version": "1.0",
   "book": "Player Core",
   "page": 254,
   "kind": "skill"
  },
  "778": {
   "name": "Experienced Professional",
   "entry_id": "32339b3f-ee02-4415-ab33-cd38082751ac",
   "game_id": "92cab1839025140fc859a53dd8261f64",
   "version": "1.0",
   "book": "Player Core",
   "page": 254,
   "kind": "skill"
  },
  "779": {
   "name": "Experienced Smuggler",
   "entry_id": "37499e51-310a-4b33-9839-5acb11e80a4f",
   "game_id": "ee4e90f3e613a3b63ac3d61bdcc15563",
   "version": "1.0",
   "book": "Player Core",
   "page": 255,
   "kind": "skill"
  },
  "780": {
   "name": "Experienced Tracker",
   "entry_id": "c6e34d83-018e-45ad-a1b0-b5cc90065898",
   "game_id": "921b11e399689e90abfbeda962aa4633",
   "version": "1.0",
   "book": "Player Core",
   "page": 255,
   "kind": "skill"
  },
  "781": {
   "name": "Fascinating Performance",
   "entry_id": "292b6256-e021-4266-9c23-ab81b029502f",
   "game_id": "0b8e528f11600135886878fdb3c24e8b",
   "version": "1.0",
   "book": "Player Core",
   "page": 255,
   "kind": "skill"
  },
  "786": {
   "name": "Forager",
   "entry_id": "efcb2e69-690e-49ca-b0aa-69a6894198b4",
   "game_id": "6d087c6b09866cd7b7abfb3b8dc147d6",
   "version": "1.0",
   "book": "Player Core",
   "page": 256,
   "kind": "skill"
  },
  "788": {
   "name": "Group Coercion",
   "entry_id": "1fb06cb4-0abd-4f3b-954f-98212d49969a",
   "game_id": "2476b3636cba0229a9ea1ddbf74baa0d",
   "version": "1.0",
   "book": "Player Core",
   "page": 256,
   "kind": "skill"
  },
  "789": {
   "name": "Group Impression",
   "entry_id": "5a1fff65-063f-43f3-96ef-bbbc7ac91ceb",
   "game_id": "d752493153a0258a48032c5844a326d9",
   "version": "1.0",
   "book": "Player Core",
   "page": 256,
   "kind": "skill"
  },
  "790": {
   "name": "Hefty Hauler",
   "entry_id": "6d57f57a-4747-4149-ae71-234269a75aac",
   "game_id": "c7198c402440116165dd162d9344c6d6",
   "version": "1.0",
   "book": "Player Core",
   "page": 256,
   "kind": "skill"
  },
  "791": {
   "name": "Hobnobber",
   "entry_id": "1463f1a7-56f2-4ff0-bb67-4d16919bd477",
   "game_id": "cf6ef4e11e7cbf966a9a73bc6654ad63",
   "version": "1.0",
   "book": "Player Core",
   "page": 256,
   "kind": "skill"
  },
  "793": {
   "name": "Impressive Performance",
   "entry_id": "d35e8c02-93b8-4803-a3a5-b31531f16557",
   "game_id": "9c05af03bc5749971c8b652c515e1e09",
   "version": "1.0",
   "book": "Player Core",
   "page": 256,
   "kind": "skill"
  },
  "796": {
   "name": "Intimidating Glare",
   "entry_id": "3263e0c1-1e76-4361-8f05-b89483815eec",
   "game_id": "ba2f7b988d36aeb75bd81756c9d66227",
   "version": "1.0",
   "book": "Player Core",
   "page": 257,
   "kind": "skill"
  },
  "811": {
   "name": "Lie to Me",
   "entry_id": "496ae2b7-edac-4ebf-bcad-521c6caee02b",
   "game_id": "ad18639fb92f1975fc700cd9c84b8bbd",
   "version": "1.0",
   "book": "Player Core",
   "page": 258,
   "kind": "skill"
  },
  "814": {
   "name": "Multilingual",
   "entry_id": "c31c2ef7-4ef7-40f5-8683-cf1382457bb6",
   "game_id": "065409066e98dc60242c057bba0cb9e7",
   "version": "1.0",
   "book": "Player Core",
   "page": 258,
   "kind": "skill"
  },
  "815": {
   "name": "Natural Medicine",
   "entry_id": "d2db1e0a-78ed-4bd7-a6fb-2437a0077c84",
   "game_id": "96baca49b306644fb0aadf3777b5d25c",
   "version": "1.0",
   "book": "Player Core",
   "page": 258,
   "kind": "skill"
  },
  "817": {
   "name": "Oddity Identification",
   "entry_id": "64c5a043-0839-4b53-9d32-9af5af07ccc2",
   "game_id": "716b99aecb69307498ed085ffd195bff",
   "version": "1.0",
   "book": "Player Core",
   "page": 259,
   "kind": "skill"
  },
  "818": {
   "name": "Pickpocket",
   "entry_id": "9d6b8421-d047-4828-af7c-5811dbed971a",
   "game_id": "cee9011b894b1e51b5db85517bc41b6e",
   "version": "1.0",
   "book": "Player Core",
   "page": 259,
   "kind": "skill"
  },
  "822": {
   "name": "Quick Coercion",
   "entry_id": "219495b3-d356-4a13-9542-9f4d315bdc0c",
   "game_id": "f79cb490e644e82bb3cad59913a5f795",
   "version": "1.0",
   "book": "Player Core",
   "page": 260,
   "kind": "skill"
  },
  "824": {
   "name": "Quick Identification",
   "entry_id": "52ed4ed3-41ab-46aa-bf5a-9c84e6c472fd",
   "game_id": "b5c2bc0943527eab4efdccc5a10a4e35",
   "version": "1.0",
   "book": "Player Core",
   "page": 260,
   "kind": "skill"
  },
  "825": {
   "name": "Quick Jump",
   "entry_id": "c23d8ad3-7f6f-4eab-8103-d5d19942c801",
   "game_id": "46b41f43f17fa01d8ea03a6aea00141a",
   "version": "1.0",
   "book": "Player Core",
   "page": 260,
   "kind": "skill"
  },
  "827": {
   "name": "Quick Repair",
   "entry_id": "8a2d182a-d055-441c-aa51-a455d8309a19",
   "game_id": "daa8eb242e5190fa90d2797f653ac0f3",
   "version": "1.0",
   "book": "Player Core",
   "page": 260,
   "kind": "skill"
  },
  "844": {
   "name": "Specialty Crafting",
   "entry_id": "2d091102-d073-4ecf-b76a-9f6ea9bb8fa7",
   "game_id": "732dd5f8f793f4882f59f006b04673bd",
   "version": "1.0",
   "book": "Player Core",
   "page": 262,
   "kind": "skill"
  },
  "845": {
   "name": "Steady Balance",
   "entry_id": "74efa557-c617-4b86-b36c-fc2fb1d97122",
   "game_id": "8c89b32e0d30bc63004fb74e2f95d521",
   "version": "1.0",
   "book": "Player Core",
   "page": 263,
   "kind": "skill"
  },
  "846": {
   "name": "Streetwise",
   "entry_id": "f12b7ff0-2b9f-4a0f-af92-a7c9e7b6132c",
   "game_id": "70a500441a5dbf8e9028dba4db17608e",
   "version": "1.0",
   "book": "Player Core",
   "page": 263,
   "kind": "skill"
  },
  "847": {
   "name": "Student of the Canon",
   "entry_id": "124df015-e3d7-482a-9e59-ec17a538ac06",
   "game_id": "db5c22d19602f88533907e8e31e6ed2c",
   "version": "1.0",
   "book": "Player Core",
   "page": 263,
   "kind": "skill"
  },
  "849": {
   "name": "Survey Wildlife",
   "entry_id": "9a5ed3f7-9c46-44d3-a7d3-4ccc2339a91c",
   "game_id": "9d4aae483437e791c08f40e189a2abd3",
   "version": "1.0",
   "book": "Player Core",
   "page": 263,
   "kind": "skill"
  },
  "851": {
   "name": "Terrain Expertise",
   "entry_id": "46960020-566e-4dab-892d-3d1d497442c2",
   "game_id": "b42f57f9ce95d3831291936f35a4dc0e",
   "version": "1.0",
   "book": "Player Core",
   "page": 263,
   "kind": "skill"
  },
  "856": {
   "name": "Train Animal",
   "entry_id": "a9abf66e-c681-4744-b78d-414189e5138c",
   "game_id": "de17d5a3cbe044da6dc1db7e9e6e0c2b",
   "version": "1.0",
   "book": "Player Core",
   "page": 264,
   "kind": "skill"
  },
  "858": {
   "name": "Underwater Marauder",
   "entry_id": "3745b4ca-439d-4c2a-93e8-7f42a0e9e365",
   "game_id": "983e83e0d01377ef68fc53fa8e8307fb",
   "version": "1.0",
   "book": "Player Core",
   "page": 264,
   "kind": "skill"
  },
  "2109": {
   "name": "Armor Assist",
   "entry_id": "0acd4c2e-6a3d-411d-9f59-fa6ecdbe74fb",
   "game_id": "ea4304c514f8b07b923f658daf4030f1",
   "version": "1.0",
   "book": "Player Core 2",
   "page": 227,
   "kind": "skill"
  },
  "2114": {
   "name": "Bon Mot",
   "entry_id": "aff6c800-05c8-422d-b651-8c6d5ef75bdb",
   "game_id": "5a6cffb8d8190a85c620e3858d28a4cf",
   "version": "1.0",
   "book": "Player Core 2",
   "page": 228,
   "kind": "skill"
  },
  "2116": {
   "name": "Concealing Legerdemain",
   "entry_id": "e8d98423-7778-4b87-a8bf-bce9213b830d",
   "game_id": "668718a847007829ea250f89bfdd0494",
   "version": "1.0",
   "book": "Player Core 2",
   "page": 228,
   "kind": "skill"
  },
  "2126": {
   "name": "Express Rider",
   "entry_id": "5a360c6f-0d40-4fde-8d36-6babb2a59a31",
   "game_id": "e4c6a0dc40cf975dc65bf245836bf065",
   "version": "1.0",
   "book": "Player Core 2",
   "page": 230,
   "kind": "skill"
  },
  "2127": {
   "name": "Eye for Numbers",
   "entry_id": "6f77c9ca-060d-450c-9ca4-e1c0ca51a51e",
   "game_id": "61572fe8945607d7c4e4886f875ba747",
   "version": "1.0",
   "book": "Player Core 2",
   "page": 230,
   "kind": "skill"
  },
  "2129": {
   "name": "Glean Contents",
   "entry_id": "ff6ee386-8b0f-4da9-a16c-a1f88facc243",
   "game_id": "65bead2326ec8f7fe536382641f5a912",
   "version": "1.0",
   "book": "Player Core 2",
   "page": 231,
   "kind": "skill"
  },
  "2141": {
   "name": "Pilgrim's Token",
   "entry_id": "1e69787f-4b65-43a1-a4fc-f71ed33c295e",
   "game_id": "7481f9286863e236d5cfa0600580db7d",
   "version": "1.0",
   "book": "Player Core 2",
   "page": 232,
   "kind": "skill"
  },
  "2143": {
   "name": "Prescient Planner",
   "entry_id": "6d12c44c-cec8-4b42-964c-9a9e23422527",
   "game_id": "7addaabc49d0b68b6a4573139f28f3af",
   "version": "1.0",
   "book": "Player Core",
   "page": 260,
   "kind": "general"
  },
  "2146": {
   "name": "Risky Surgery",
   "entry_id": "b4e4896d-f651-46f3-b6c8-2ec166df5ee8",
   "game_id": "8e0a3afad094d561d4cd0be8cb195371",
   "version": "1.0",
   "book": "Player Core 2",
   "page": 233,
   "kind": "skill"
  },
  "2147": {
   "name": "Root Magic",
   "entry_id": "2f64c814-a2be-43d4-9c3a-db472ce514eb",
   "game_id": "664a81a7a0894d3a92206979197c7d82",
   "version": "1.0",
   "book": "Player Core 2",
   "page": 233,
   "kind": "skill"
  },
  "2148": {
   "name": "Schooled in Secrets",
   "entry_id": "438d8c7a-38a6-45eb-9130-888c3e2cfa9d",
   "game_id": "9966e7ebd4e5199afcd1eb565a5196c5",
   "version": "1.0",
   "book": "Player Core",
   "page": 262,
   "kind": "skill"
  },
  "5114": {
   "name": "Additional Lore",
   "entry_id": "63c799b2-0e41-44e5-b6e1-59fcb03c5e6f",
   "game_id": "6af843f7788d851183d91f86ac158532",
   "version": "1.0",
   "book": "Player Core",
   "page": 252,
   "kind": "skill"
  },
  "5119": {
   "name": "Arcane Sense",
   "entry_id": "373aef72-ada1-4d49-9d9f-1f1b2b497e35",
   "game_id": "eec99f2d8b4c118a788b6387061e7144",
   "version": "1.0",
   "book": "Player Core",
   "page": 252,
   "kind": "skill"
  },
  "5121": {
   "name": "Assurance",
   "entry_id": "a0d9e06f-9aa6-48e8-8c1e-304503884162",
   "game_id": "ef8c7da1f588b0d76d0816f299434f1a",
   "version": "1.0",
   "book": "Player Core",
   "page": 252,
   "kind": "skill"
  },
  "5123": {
   "name": "Bargain Hunter",
   "entry_id": "de0cd3de-464d-4c37-9a7c-f84e7a3cbef8",
   "game_id": "1eb479b0dcc4c2cbb0d1b162a721e4c0",
   "version": "1.0",
   "book": "Player Core",
   "page": 252,
   "kind": "skill"
  },
  "5125": {
   "name": "Battle Medicine",
   "entry_id": "8c22c741-a4d8-42f0-93d3-2cc5f179295b",
   "game_id": "d12ec0bbc08f5d2f399bfc49b992c989",
   "version": "1.0",
   "book": "Player Core",
   "page": 253,
   "kind": "skill"
  },
  "5131": {
   "name": "Cat Fall",
   "entry_id": "cc270079-3c07-418d-81ab-733e455cbb2a",
   "game_id": "8a6ab9059f1c9244b777c2984326f67a",
   "version": "1.0",
   "book": "Player Core",
   "page": 253,
   "kind": "skill"
  },
  "5132": {
   "name": "Charming Liar",
   "entry_id": "906e0288-b225-47d4-a8d7-f0b23c57d08e",
   "game_id": "dc4949afaa233919c9a73a9e9b9353d4",
   "version": "1.0",
   "book": "Player Core",
   "page": 253,
   "kind": "skill"
  },
  "5138": {
   "name": "Courtly Graces",
   "entry_id": "015a57c3-1648-40cf-9386-4c368cd03a5c",
   "game_id": "1dad989f5a8a2ed8af7b3c11fc3a0dd2",
   "version": "1.0",
   "book": "Player Core",
   "page": 254,
   "kind": "skill"
  },
  "5140": {
   "name": "Diehard",
   "entry_id": "3885f116-af47-4f6b-b236-50ad6e8860f4",
   "game_id": "7997399761c0c033bf148403c9380631",
   "version": "1.0",
   "book": "Player Core",
   "page": 254,
   "kind": "general"
  },
  "5142": {
   "name": "Dubious Knowledge",
   "entry_id": "e2e59347-fc1e-4b1e-8f08-9da170012897",
   "game_id": "0539319f9bebe9c2e3a3ecf1e3fb9506",
   "version": "1.0",
   "book": "Player Core",
   "page": 254,
   "kind": "skill"
  },
  "5144": {
   "name": "Experienced Professional",
   "entry_id": "32339b3f-ee02-4415-ab33-cd38082751ac",
   "game_id": "92cab1839025140fc859a53dd8261f64",
   "version": "1.0",
   "book": "Player Core",
   "page": 254,
   "kind": "skill"
  },
  "5147": {
   "name": "Fascinating Performance",
   "entry_id": "292b6256-e021-4266-9c23-ab81b029502f",
   "game_id": "0b8e528f11600135886878fdb3c24e8b",
   "version": "1.0",
   "book": "Player Core",
   "page": 255,
   "kind": "skill"
  },
  "5152": {
   "name": "Forager",
   "entry_id": "efcb2e69-690e-49ca-b0aa-69a6894198b4",
   "game_id": "6d087c6b09866cd7b7abfb3b8dc147d6",
   "version": "1.0",
   "book": "Player Core",
   "page": 256,
   "kind": "skill"
  },
  "5155": {
   "name": "Group Impression",
   "entry_id": "5a1fff65-063f-43f3-96ef-bbbc7ac91ceb",
   "game_id": "d752493153a0258a48032c5844a326d9",
   "version": "1.0",
   "book": "Player Core",
   "page": 256,
   "kind": "skill"
  },
  "5156": {
   "name": "Hefty Hauler",
   "entry_id": "6d57f57a-4747-4149-ae71-234269a75aac",
   "game_id": "c7198c402440116165dd162d9344c6d6",
   "version": "1.0",
   "book": "Player Core",
   "page": 256,
   "kind": "skill"
  },
  "5157": {
   "name": "Hobnobber",
   "entry_id": "1463f1a7-56f2-4ff0-bb67-4d16919bd477",
   "game_id": "cf6ef4e11e7cbf966a9a73bc6654ad63",
   "version": "1.0",
   "book": "Player Core",
   "page": 256,
   "kind": "skill"
  },
  "5159": {
   "name": "Impressive Performance",
   "entry_id": "d35e8c02-93b8-4803-a3a5-b31531f16557",
   "game_id": "9c05af03bc5749971c8b652c515e1e09",
   "version": "1.0",
   "book": "Player Core",
   "page": 256,
   "kind": "skill"
  },
  "5162": {
   "name": "Intimidating Glare",
   "entry_id": "3263e0c1-1e76-4361-8f05-b89483815eec",
   "game_id": "ba2f7b988d36aeb75bd81756c9d66227",
   "version": "1.0",
   "book": "Player Core",
   "page": 257,
   "kind": "skill"
  },
  "5176": {
   "name": "Lengthy Diversion",
   "entry_id": "59f922a9-b870-413d-876a-0176fd03de33",
   "game_id": "aeb950863091fe69ae8130312ea1a01a",
   "version": "1.0",
   "book": "Player Core",
   "page": 258,
   "kind": "skill"
  },
  "5177": {
   "name": "Lie to Me",
   "entry_id": "496ae2b7-edac-4ebf-bcad-521c6caee02b",
   "game_id": "ad18639fb92f1975fc700cd9c84b8bbd",
   "version": "1.0",
   "book": "Player Core",
   "page": 258,
   "kind": "skill"
  },
  "5181": {
   "name": "Multilingual",
   "entry_id": "c31c2ef7-4ef7-40f5-8683-cf1382457bb6",
   "game_id": "065409066e98dc60242c057bba0cb9e7",
   "version": "1.0",
   "book": "Player Core",
   "page": 258,
   "kind": "skill"
  },
  "5182": {
   "name": "Natural Medicine",
   "entry_id": "d2db1e0a-78ed-4bd7-a6fb-2437a0077c84",
   "game_id": "96baca49b306644fb0aadf3777b5d25c",
   "version": "1.0",
   "book": "Player Core",
   "page": 258,
   "kind": "skill"
  },
  "5184": {
   "name": "No Cause for Alarm",
   "entry_id": "05ef042b-4d41-4ba4-be88-ff1c882a6eef",
   "game_id": "f38491aa17fdf10023563a448a1eb48a",
   "version": "1.0",
   "book": "Player Core",
   "page": 259,
   "kind": "skill"
  },
  "5185": {
   "name": "Oddity Identification",
   "entry_id": "64c5a043-0839-4b53-9d32-9af5af07ccc2",
   "game_id": "716b99aecb69307498ed085ffd195bff",
   "version": "1.0",
   "book": "Player Core",
   "page": 259,
   "kind": "skill"
  },
  "5186": {
   "name": "Pet",
   "entry_id": "8afff8a9-82f0-4379-87d7-2a23fdaf3f61",
   "game_id": "e11ea5fee04b0feba64105296192cb21",
   "version": "1.0",
   "book": "Player Core",
   "page": 259,
   "kind": "general"
  },
  "5193": {
   "name": "Quick Coercion",
   "entry_id": "219495b3-d356-4a13-9542-9f4d315bdc0c",
   "game_id": "f79cb490e644e82bb3cad59913a5f795",
   "version": "1.0",
   "book": "Player Core",
   "page": 260,
   "kind": "skill"
  },
  "5195": {
   "name": "Quick Identification",
   "entry_id": "52ed4ed3-41ab-46aa-bf5a-9c84e6c472fd",
   "game_id": "b5c2bc0943527eab4efdccc5a10a4e35",
   "version": "1.0",
   "book": "Player Core",
   "page": 260,
   "kind": "skill"
  },
  "5198": {
   "name": "Quick Repair",
   "entry_id": "8a2d182a-d055-441c-aa51-a455d8309a19",
   "game_id": "daa8eb242e5190fa90d2797f653ac0f3",
   "version": "1.0",
   "book": "Player Core",
   "page": 260,
   "kind": "skill"
  },
  "5204": {
   "name": "Read Lips",
   "entry_id": "1de6ce16-7272-4116-9759-fb7206c89736",
   "game_id": "15872062921b1f291946e6fa0b9fe810",
   "version": "1.0",
   "book": "Player Core",
   "page": 261,
   "kind": "skill"
  },
  "5205": {
   "name": "Recognize Spell",
   "entry_id": "30fe5986-49a4-4e88-b764-5556a8449095",
   "game_id": "adf1a3a7ed562f9b14889ee2f7c09e2f",
   "version": "1.0",
   "book": "Player Core",
   "page": 261,
   "kind": "skill"
  },
  "5210": {
   "name": "Seasoned",
   "entry_id": "b61bc4d7-07d3-46ae-be23-ff369f3c8ba9",
   "game_id": "2280447bdf386f025ed9079d2b470e8d",
   "version": "1.0",
   "book": "Player Core",
   "page": 262,
   "kind": "skill"
  },
  "5213": {
   "name": "Sign Language",
   "entry_id": "1b9963fd-7954-4fb2-af58-7cfe217c7983",
   "game_id": "770c0481ef89d03aa5f34df9b482df63",
   "version": "1.0",
   "book": "Player Core",
   "page": 262,
   "kind": "skill"
  },
  "5216": {
   "name": "Specialty Crafting",
   "entry_id": "2d091102-d073-4ecf-b76a-9f6ea9bb8fa7",
   "game_id": "732dd5f8f793f4882f59f006b04673bd",
   "version": "1.0",
   "book": "Player Core",
   "page": 262,
   "kind": "skill"
  },
  "5218": {
   "name": "Streetwise",
   "entry_id": "f12b7ff0-2b9f-4a0f-af92-a7c9e7b6132c",
   "game_id": "70a500441a5dbf8e9028dba4db17608e",
   "version": "1.0",
   "book": "Player Core",
   "page": 263,
   "kind": "skill"
  },
  "5220": {
   "name": "Subtle Theft",
   "entry_id": "ed35bee7-7b6d-497d-91fa-b2a7023d2fd7",
   "game_id": "0f4798a09ed263645681f225c2b8a289",
   "version": "1.0",
   "book": "Player Core",
   "page": 263,
   "kind": "skill"
  },
  "5221": {
   "name": "Survey Wildlife",
   "entry_id": "9a5ed3f7-9c46-44d3-a7d3-4ccc2339a91c",
   "game_id": "9d4aae483437e791c08f40e189a2abd3",
   "version": "1.0",
   "book": "Player Core",
   "page": 263,
   "kind": "skill"
  },
  "5223": {
   "name": "Terrain Expertise",
   "entry_id": "46960020-566e-4dab-892d-3d1d497442c2",
   "game_id": "b42f57f9ce95d3831291936f35a4dc0e",
   "version": "1.0",
   "book": "Player Core",
   "page": 263,
   "kind": "skill"
  },
  "5224": {
   "name": "Terrain Stalker",
   "entry_id": "84c914c1-11c9-448f-b0a2-a49188e14750",
   "game_id": "679d2596d7bd5a7351d162b7fc26a887",
   "version": "1.0",
   "book": "Player Core",
   "page": 263,
   "kind": "skill"
  },
  "5226": {
   "name": "Titan Wrestler",
   "entry_id": "98c3f7e3-51cc-4e1c-aa52-509e55a0bb19",
   "game_id": "02921461d3ed0ba4ad7fd102d54aba4e",
   "version": "1.0",
   "book": "Player Core",
   "page": 263,
   "kind": "skill"
  },
  "5228": {
   "name": "Train Animal",
   "entry_id": "a9abf66e-c681-4744-b78d-414189e5138c",
   "game_id": "de17d5a3cbe044da6dc1db7e9e6e0c2b",
   "version": "1.0",
   "book": "Player Core",
   "page": 264,
   "kind": "skill"
  },
  "5229": {
   "name": "Trick Magic Item",
   "entry_id": "97308bc4-50c4-4066-b524-d2efcdeeffd4",
   "game_id": "7f30e4230f51f1e19729e6da2c6db320",
   "version": "1.0",
   "book": "Player Core",
   "page": 264,
   "kind": "skill"
  },
  "5230": {
   "name": "Underwater Marauder",
   "entry_id": "3745b4ca-439d-4c2a-93e8-7f42a0e9e365",
   "game_id": "983e83e0d01377ef68fc53fa8e8307fb",
   "version": "1.0",
   "book": "Player Core",
   "page": 264,
   "kind": "skill"
  },
  "6458": {
   "name": "Acrobatic Performer",
   "entry_id": "7fc4ddad-6c71-4bcc-9455-3998ae9d6aa0",
   "game_id": "92b642da9ebfd395547e5cb16a71e5a5",
   "version": "1.0",
   "book": "Player Core 2",
   "page": 226,
   "kind": "skill"
  },
  "6460": {
   "name": "Armor Assist",
   "entry_id": "0acd4c2e-6a3d-411d-9f59-fa6ecdbe74fb",
   "game_id": "ea4304c514f8b07b923f658daf4030f1",
   "version": "1.0",
   "book": "Player Core 2",
   "page": 227,
   "kind": "skill"
  },
  "6466": {
   "name": "Bon Mot",
   "entry_id": "aff6c800-05c8-422d-b651-8c6d5ef75bdb",
   "game_id": "5a6cffb8d8190a85c620e3858d28a4cf",
   "version": "1.0",
   "book": "Player Core 2",
   "page": 228,
   "kind": "skill"
  },
  "6470": {
   "name": "Crafter's Appraisal",
   "entry_id": "1058e179-725f-4edb-846b-ffb8104b4699",
   "game_id": "c077e7fbb85ad8e0e7cccb3a6c03fd9c",
   "version": "1.0",
   "book": "Player Core 2",
   "page": 229,
   "kind": "skill"
  },
  "6472": {
   "name": "Dirty Trick",
   "entry_id": "7adccf50-0ecb-4d4e-9d8a-cbd549094bf3",
   "game_id": "77a90f8ec25323034bcaf7b7440ac3db",
   "version": "1.0",
   "book": "Player Core 2",
   "page": 229,
   "kind": "skill"
  },
  "6480": {
   "name": "Express Rider",
   "entry_id": "5a360c6f-0d40-4fde-8d36-6babb2a59a31",
   "game_id": "e4c6a0dc40cf975dc65bf245836bf065",
   "version": "1.0",
   "book": "Player Core 2",
   "page": 230,
   "kind": "skill"
  },
  "6485": {
   "name": "Improvise Tool",
   "entry_id": "9ad01f47-0134-4c2d-b5d4-9dc14021806c",
   "game_id": "daa44b4515bd62e4900ecfeea52d24d4",
   "version": "1.0",
   "book": "Player Core 2",
   "page": 231,
   "kind": "skill"
  },
  "6489": {
   "name": "Inoculation",
   "entry_id": "7b3accce-2bf1-4500-8f6a-5785f0a5f8a8",
   "game_id": "9ad0255b16fe4b3d8c8ba0345f1d7adf",
   "version": "1.0",
   "book": "Player Core 2",
   "page": 232,
   "kind": "skill"
  },
  "8026": {
   "name": "Blasting Beams",
   "entry_id": "6805d850-7c35-4ab7-8bf7-afd0223ce64b",
   "game_id": "a33e3f11af034bdbe2456bfd8b9924c9",
   "version": "1.0",
   "book": "Gatewalkers Player's Guide (Remastered)",
   "page": 9,
   "kind": "bonus"
  },
  "8027": {
   "name": "Consume Energy",
   "entry_id": "1bdc82bd-7725-48d4-88d7-e25af462d377",
   "game_id": "73c95372248301328c811164397a4a4a",
   "version": "1.0",
   "book": "Gatewalkers Player's Guide (Remastered)",
   "page": 9,
   "kind": "bonus"
  },
  "8030": {
   "name": "Sonic Dash",
   "entry_id": "8cf5ab29-7f51-45e3-9cae-364d0772028b",
   "game_id": "87382c03f6421f2f1eb02eb6a90fd1de",
   "version": "1.0",
   "book": "Gatewalkers Player's Guide (Remastered)",
   "page": 10,
   "kind": "bonus"
  },
  "8031": {
   "name": "Overclock Senses",
   "entry_id": "12972ada-abad-4cfd-acba-137c8c2a2f0f",
   "game_id": "e9450d9ca12d519b04a2788594e7de5f",
   "version": "1.0",
   "book": "Gatewalkers Player's Guide (Remastered)",
   "page": 10,
   "kind": "bonus"
  },
  "8034": {
   "name": "Draining Touch",
   "entry_id": "10cc946a-05f0-4219-a11f-488c8da83e53",
   "game_id": "105e2f341910c765a153752c899487ae",
   "version": "1.0",
   "book": "Gatewalkers Player's Guide (Remastered)",
   "page": 11,
   "kind": "bonus"
  },
  "8035": {
   "name": "Borrowed Ability",
   "entry_id": "5c249fe2-2460-4733-bd37-b20329c288fb",
   "game_id": "10532aad41545ee90206f78af8cf6d00",
   "version": "1.0",
   "book": "Gatewalkers Player's Guide (Remastered)",
   "page": 11,
   "kind": "bonus"
  },
  "8038": {
   "name": "Bone Spikes",
   "entry_id": "7b4f35f0-0bad-4b7e-8280-e4cda4f52d30",
   "game_id": "3d1022bcdfee5a8141976363547003e6",
   "version": "1.0",
   "book": "Gatewalkers Player's Guide (Remastered)",
   "page": 12,
   "kind": "bonus"
  },
  "8039": {
   "name": "Titan Swing",
   "entry_id": "302df87c-5926-4ff9-a6ab-dd29f0950da4",
   "game_id": "5a6c6df1cbf28e764753c73dea17040d",
   "version": "1.0",
   "book": "Gatewalkers Player's Guide (Remastered)",
   "page": 13,
   "kind": "bonus"
  },
  "8042": {
   "name": "Eerie Flicker",
   "entry_id": "416b6ebd-2667-4c17-b7a9-527d92c7c62c",
   "game_id": "52a2474bf2821662e2965891b6803372",
   "version": "1.0",
   "book": "Gatewalkers Player's Guide (Remastered)",
   "page": 13,
   "kind": "bonus"
  },
  "8043": {
   "name": "Ghostly Grasp (Deviant)",
   "entry_id": "eb8f2fdb-46ad-48b4-9887-0984315bc8fa",
   "game_id": "c143d7a48d6e1aa50606cdeaeae0fadc",
   "version": "1.0",
   "book": "Gatewalkers Player's Guide (Remastered)",
   "page": 13,
   "kind": "bonus"
  }
 }
};

return { FEAT_REFS };
})();
const { averageDamage, impliedLevel, rate, levelInputs, calculatedLevel, defaultRank, proficiency, moveKnowledgeDcs, isMarked, badMark, levelValueAt, markedItems, DC_LEAD, moveLevelValues } = (() => {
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

// ---- numbers print makes equal to the creature's level (6vuhg) ----
// level_value: { times: 0.5 | 1 | 2, minimum? } beside an item's value: it is times x level rounded down, never below
// minimum (0 when absent), and follows every later level change by the difference, so a GM's own bonus on it stays.
// As Go's level_value.go.
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isMarked = (item) => isObject(item) && Object.hasOwn(item, 'level_value');

// What is wrong with an item's mark, or undefined.
function badMark(item) {
  const m = item.level_value;
  if (!isObject(m) || ![0.5, 1, 2].includes(m.times)) return `level_value on "${item.name ?? ''}": times must be 0.5, 1 or 2`;
  return m.minimum === undefined || Number.isFinite(m.minimum) ? undefined : `level_value on "${item.name ?? ''}": minimum is not a number`;
}
const levelValueAt = (mark, level) => Math.max(mark.minimum ?? 0, Math.floor(mark.times * level));

// Each marked item in v, with its path: [[item, path], …]. The options in an embedded family aren't on the creature, so they are left out.
function markedItems(v, path = []) {
  if (v === null || typeof v !== 'object' || (path.length === 2 && path[0] === 'creature_type' && path[1] === 'family')) return [];
  return [...(isMarked(v) ? [[v, path]] : []), ...Object.entries(v).flatMap(([k, x]) => markedItems(x, [...path, k]))];
}

// What stands before a DC: "DC ", "DC 27/", "the DC to Escape is " (templates.js's DC text rule reads it too).
const DC_LEAD = /\bDC\b[^\d.,;|\n]*(?:\d+\/)?$/;
// Whether an equal number there is another thing's: a distance, a duration, dice, an ordinal, a level, a DC or an AC, or
// part of a longer number ("6.5", "6,000"). The marked one is none of these.
const OTHER_BEFORE = /(?:\d[.,]|\dd|\bd|\b(?:levels?|AC) )$/i;
const OTHER_AFTER = /^(?:[.,]\d|d\d|%|(?:st|nd|rd|th)\b|(?:(?: (?:to|or) |[-–/])\d+)*[ -](?:f(?:oo|ee)?t|miles?|squares?|rounds?|turns?|seconds?|minutes?|hours?|days?|weeks?|months?|years?)\b)/i;
const isOtherAt = (before, after) => OTHER_BEFORE.test(before) || OTHER_AFTER.test(after) || DC_LEAD.test(before);

// Moves every marked item's value, and that number in its own display text, from one level to another. Returns what
// moved as { path, from, to }; a bad mark, or one with no number, goes to warn and stays.
function moveLevelValues(statBlock, from, to, warn = () => {}) {
  if (!Number.isFinite(from) || !Number.isFinite(to) || from === to) return [];
  const moved = [];
  for (const [item, path] of markedItems(statBlock)) {
    const bad = badMark(item) ?? (Number.isFinite(item.value) ? undefined : `level_value on "${item.name ?? ''}": it has no value`);
    if (bad) { warn(`${bad}; left alone`); continue; }
    const was = item.value;
    const now = was + levelValueAt(item.level_value, to) - levelValueAt(item.level_value, from);
    if (now === was) continue;
    item.value = now;
    const whole = new RegExp(`(^|[^\\d])${String(was).replace('.', '\\.')}(?!\\d)`, 'g');
    for (const k of ['name', 'text', 'formula']) if (typeof item[k] === 'string') item[k] = item[k].replace(whole, (m, a, at, all) => (isOtherAt(all.slice(0, at) + a, all.slice(at + m.length)) ? m : `${a}${now}`));
    moved.push({ path: [...path, 'value'], from: was, to: now });
  }
  return moved;
}

return { averageDamage, impliedLevel, rate, levelInputs, calculatedLevel, defaultRank, proficiency, moveKnowledgeDcs, isMarked, badMark, levelValueAt, markedItems, DC_LEAD, moveLevelValues };
})();
const { MODULES, HP_CON_SHARE, DRAINED_HP, PROFICIENCY, BOOSTED, HALF_LEVEL_MIN_1, STRIKE_RANK, STRIKE_PROFICIENCY, FINESSE, CLASS_HP, WHILE_UNARMORED, WEAPON_SPECIALIZATION, DEX_CAP, ARMOR_SPEED, WHEN_NODE, WHEN_RANKED, ARMOR_CHECK, FINESSE_CLUMSY, FINESSE_ENFEEBLED, DRAINED_HP_CHARACTER, PROPULSIVE, FROM_LEVEL, SKILL_SLOTS, BY_RANK, UNTRAINED_IMPROVISATION, ALREADY_TRAINED, SNEAK_ATTACK, SMALL_DIE, FINESSE_DAMAGE, FINESSE_DAMAGE_CLUMSY, FINESSE_DAMAGE_ENFEEBLED, FOCUS_POINTS } = (() => {
// Vetted compute modules, keyed by cmp:<first 12 hex of the sha256 of the function's source>
// (test/pf2e-modules.test.js checks the ids).

// HP follows Con: a creature's HP holds Con x level.
const conTimesLevel = ({ graph }) => graph.resolve('attributes.con') * graph.resolve('rules_level');

// Drained (Player Core p. 443): max HP down by level (minimum 1) times the drained value.
const drainedHp = ({ graph }) => -Math.max(1, graph.resolve('rules_level')) * graph.resolve('conditions.drained');

// A character's proficiency bonus (Player Core p. 13): 2 per rank plus level when trained, else 0. One module serves
// every ranked number: the effect names its rank node in args (doc 14 §2).
const proficiency = ({ graph, args }) => {
  const r = graph.resolve(args.rank);
  return r > 0 ? 2 * r + graph.resolve('level') : 0;
};

// An attribute modifier from its boosts less its flaws (Player Core p. 19): a boost to a modifier already +4 or higher
// is a partial boost, and two of them raise it by 1. Flaws come at 1st level, before any boost can pass +4.
const boosted = ({ graph, args }) => {
  const r = graph.resolve(args.raw);
  return r > 4 ? 4 + Math.floor((r - 4) / 2) : r;
};

// Arctic Elf (Player Core p. 47): cold resistance equal to half your level (minimum 1).
const halfLevelMin1 = ({ graph }) => Math.max(1, Math.floor(graph.resolve('level') / 2));

// A Strike's rank (Player Core p. 13): the better of its weapon category's and its group's. Familiarity (fc82.39: "you
// treat any of these that are martial weapons as simple weapons and any that are advanced weapons as martial weapons")
// adds the simpler category's ranks while the Strike's familiar node is above 0.
const strikeRank = ({ graph, args }) => Math.max(...[...args.ranks, ...(args.familiar && graph.resolve(args.familiar.node) > 0 ? args.familiar.ranks : [])].map((n) => graph.resolve(n)));

// A Strike's proficiency bonus: level + 2 per rank. Untrained it is 0, or the level while the untrained node is above 0
// (Martial Experience, Player Core p. 64).
const strikeProficiency = ({ graph, args }) => {
  const r = graph.resolve(args.rank);
  return r > 0 ? 2 * r + graph.resolve('level') : args.untrained !== undefined && graph.resolve(args.untrained) > 0 ? graph.resolve('level') : 0;
};

// Finesse (Player Core p. 282): the attack uses Strength or Dexterity, whichever is better. Damage stays Strength.
const finesse = ({ graph }) => Math.max(graph.resolve('attributes.str'), graph.resolve('attributes.dex'));

// A class's Hit Points: its printed number plus Con, "at 1st level and every level thereafter" (the Fighter, Player Core p. 137).
const classHp = ({ graph, args }) => (args.hp + graph.resolve('attributes.con')) * graph.resolve('level');

// Unarmored (Armor Class, Player Core p. 271): Dex and unarmored proficiency count only while no armor is worn; armor gives its own.
const whileUnarmored = ({ graph, args }) => (graph.resolve('armor.worn') > 0 ? 0 : graph.resolve(args.node));

// Weapon specialization (the Fighter, Player Core p. 139; 20 classes print it): extra damage by the Strike's rank,
// 2/3/4 at expert/master/legendary, and 4/6/8 with greater weapon specialization; nothing below expert.
const weaponSpecialization = ({ graph, args }) => [[0, 0, 0, 0, 0], [0, 0, 2, 3, 4], [0, 0, 4, 6, 8]][graph.resolve('weapon_specialization')]?.[graph.resolve(args.rank)] ?? 0;

// Armor's Dex cap (Armor Class, Player Core p. 271): Dex counts up to the cap.
const dexCap = ({ graph, args }) => Math.min(graph.resolve('attributes.dex'), args.cap);

// Armor's Speed penalty (Player Core p. 271): meeting its Strength value takes 5 feet off it, so -5 becomes 0 and -10
// becomes -5; with no printed Strength value it is never met. Each Speed node's data.min keeps it from going below 5 feet, and a Speed of 0 stays 0.
const armorSpeed = ({ graph, args }) => (args.strength !== undefined && graph.resolve('attributes.str') >= args.strength ? Math.min(0, args.penalty + 5) : args.penalty);

// A value that counts only while a node is above 0 (fc82.9: armor specialization, by its category's node).
const whenNode = ({ graph, args }) => (graph.resolve(args.node) > 0 ? args.value : 0);

// Armor's check penalty (Player Core p. 274): gone when you meet its Strength value, unless always is set (noisy, on
// Stealth). With no printed Strength value it is never met.
const armorCheck = ({ graph, args }) => (!args.always && args.strength !== undefined && graph.resolve('attributes.str') >= args.strength ? 0 : args.penalty);

// A grant that counts with a rank (fc82.17): value (1) while its node is set and the rank is at least min. Critical specialization
// for the Fighter's Weapon Mastery (critical_specialization.master, min 3), and Flurry's 17th-level penalties (fc82.64).
const whenRanked = ({ graph, args }) => (graph.resolve(args.node) > 0 && graph.resolve(args.rank) >= args.min ? args.value ?? 1 : 0);

// A finesse Strike under conditions (fc82.29 part 2, 521-Architect): the attack uses Strength or Dexterity, whichever is
// better after every penalty, and status penalties don't stack, so which is better depends on frightened and sickened too.
// With S the higher of those two, f(c, e) = max(str - max(S, e), dex - max(S, c)) is the book's attack attribute less its
// penalties. Clumsy's line is f(c, 0) - f(0, 0), enfeebled's f(c, e) - f(c, 0) (c from condition_value.clumsy); with
// FINESSE and frightened's own -S they add up to f(c, e), and each names its condition.
// ponytail: a status penalty a person adds to the attack by hand isn't in S, so the total can be off by it; read the
// node's other status lines if that matters.
const finesseClumsy = ({ graph, args }) => {
  const [str, dex, s] = [graph.resolve('attributes.str'), graph.resolve('attributes.dex'), Math.max(graph.resolve('condition_value.frightened'), graph.resolve('condition_value.sickened'))];
  const f = (c) => Math.max(str - s, dex - Math.max(s, c));
  return f(args.value) - f(0);
};
const finesseEnfeebled = ({ graph, args }) => {
  const [str, dex, s, c] = [graph.resolve('attributes.str'), graph.resolve('attributes.dex'), Math.max(graph.resolve('condition_value.frightened'), graph.resolve('condition_value.sickened')), graph.resolve('condition_value.clumsy')];
  const f = (e) => Math.max(str - Math.max(s, e), dex - Math.max(s, c));
  return f(args.value) - f(0);
};

// Drained on a character (fc82.29): max HP down by its level (minimum 1) times the value. Creatures keep drainedHp.
const drainedHpCharacter = ({ graph, args }) => -Math.max(1, graph.resolve('level')) * args.value;
// Propulsive (Player Core p. 283): half your Strength modifier to damage if it's positive, all of it if it's negative.
const propulsive = ({ graph }) => { const s = graph.resolve('attributes.str'); return s > 0 ? Math.floor(s / 2) : s; };
// A value from a level on (fc82.32: innate spell proficiency is expert from 12th, Player Core p. 298).
const fromLevel = ({ graph, args }) => (graph.resolve('level') >= args.level ? args.value : 0);
// A class's skill picks (fc82.38, 521-Architect): Intelligence plus its number, at least its floor, plus one for each
// time the class trains a skill that is already trained, before it or by the class itself, as a Cleric of a deity of Religion
// is (fc82.54): "you can select another skill" (Player Core p. 92).
const skillSlots = ({ graph, args }) => Math.max(args.min, graph.resolve('attributes.int') + args.plus)
  + args.skills.reduce((n, s) => { const t = graph.resolve(`${args.trains}.${s}`); return t > 0 ? n + t - 1 + (graph.resolve(`skills.before_class.${s}`) > 0 ? 1 : 0) : n; }, 0);
// A value by a rank node, untrained to legendary (fc82.39): Specialty Crafting's +1, +2 at master. With node and min, 0
// until that node reaches min (Intimidating Prowess's Strength +5).
const byRank = ({ graph, args }) => (args.node !== undefined && graph.resolve(args.node) < args.min ? 0 : args.by[graph.resolve(args.rank)]);
// Untrained Improvisation (Player Core p. 264): an untrained skill's proficiency bonus is level - 2, level - 1 from 5th,
// the full level from 7th.
const untrainedImprovisation = ({ graph, args }) => { const l = graph.resolve('level'); return graph.resolve(args.rank) > 0 ? 0 : Math.max(0, l >= 7 ? l : l >= 5 ? l - 1 : l - 2); };
// Elven Lore (Player Core p. 48): how many of its skills the background, heritage or class trains anyway, each giving
// another skill in its place.
const alreadyTrained = ({ graph, args }) => args.skills.filter((s) => graph.resolve(`skills.before_class.${s}`) > 0 || graph.resolve(`skills.class_trains.${s}`) > 0).length;
// Sneak attack's dice on a Strike (Player Core p. 165): all of them if the Strike qualifies as printed, or, while any_weapon
// is above 0 (Ruffian), if its die is within the limit; else none.
const sneakAttack = ({ graph, args }) => (args.qualifies || (args.max !== undefined && graph.resolve('sneak_attack.any_weapon') > 0 && graph.resolve(args.die) <= args.max) ? graph.resolve('sneak_attack.dice') : 0);
// Ruffian's critical specialization: a root node's value while the weapon's die is within the same limit.
const smallDie = ({ graph, args }) => (graph.resolve(args.die) <= args.max ? graph.resolve(args.node) : 0);
// A finesse melee Strike's damage: Strength, or the better of Strength and Dexterity while finesse_damage.dex is above 0
// (Thief, Player Core p. 167: "you can add your Dexterity modifier to the damage roll instead").
const finesseDamage = ({ graph }) => (graph.resolve('finesse_damage.dex') > 0 ? Math.max(graph.resolve('attributes.str'), graph.resolve('attributes.dex')) : graph.resolve('attributes.str'));
// That damage under clumsy and enfeebled, as the finesse attack's lines are: together they give the better attribute after
// both penalties. Frightened and sickened don't reach damage. Without Thief, enfeebled takes its whole value and clumsy nothing.
const finesseDamageClumsy = ({ graph, args }) => {
  if (graph.resolve('finesse_damage.dex') <= 0) return 0;
  const [str, dex] = [graph.resolve('attributes.str'), graph.resolve('attributes.dex')];
  return Math.max(str, dex - args.value) - Math.max(str, dex);
};
const finesseDamageEnfeebled = ({ graph, args }) => {
  if (graph.resolve('finesse_damage.dex') <= 0) return -args.value;
  const [str, dex] = [graph.resolve('attributes.str'), graph.resolve('attributes.dex') - graph.resolve('condition_value.clumsy')];
  return Math.max(str - args.value, dex) - Math.max(str, dex);
};

// Focus Points (Player Core p. 298): one for each focus spell known that costs a point, at most 3. A spell two
// classes give is one spell, by its aonid. One with no
// name or aonid isn't on the sheet, so it counts for nothing.
const focusPoints = ({ graph }) => Math.min(3, new Set(graph.resolve('spells.focus').filter((e) => e.cantrip !== true && Number.isInteger(e.aonid) && typeof e.name === 'string' && e.name.trim() !== '').map((e) => e.aonid)).size);

const MODULES = { 'cmp:082031233884': conTimesLevel, 'cmp:fa8096a61188': drainedHp, 'cmp:19c6dca4defd': proficiency, 'cmp:ace8ac63bcab': boosted,
  'cmp:524521368d66': halfLevelMin1, 'cmp:82c58646b5cb': strikeRank, 'cmp:d83fea3f596e': strikeProficiency, 'cmp:1f4dc005fb0e': finesse,
  'cmp:63eecabb9533': classHp, 'cmp:71c41d23f5fe': whileUnarmored,
  'cmp:86ceefc8fb85': weaponSpecialization,
  'cmp:74d8361084bb': dexCap, 'cmp:171ff5eba391': armorSpeed,
  'cmp:447aa816e94c': whenNode, 'cmp:e59d9f47ca56': whenRanked, 'cmp:98740d49e2f6': armorCheck,
  'cmp:d52e2cb5e2b4': finesseClumsy, 'cmp:2cc420320f42': finesseEnfeebled, 'cmp:4f4994b40d66': drainedHpCharacter, 'cmp:9b916efabf3c': propulsive,
  'cmp:9a9f6d7a2dbd': fromLevel, 'cmp:a83b6db429f6': skillSlots,
  'cmp:00bbace46ba6': byRank, 'cmp:5fcac980cc19': untrainedImprovisation, 'cmp:cd62f6605366': alreadyTrained,
  'cmp:77dad2bcbd40': sneakAttack, 'cmp:fe09cd947d7c': smallDie, 'cmp:4df4d85ea58a': finesseDamage, 'cmp:379d7661e25f': finesseDamageClumsy, 'cmp:a5111249930e': finesseDamageEnfeebled,
  'cmp:3aaf6e0c0773': focusPoints };
const HP_CON_SHARE = 'cmp:082031233884';
const DRAINED_HP = 'cmp:fa8096a61188';
const PROFICIENCY = 'cmp:19c6dca4defd';
const BOOSTED = 'cmp:ace8ac63bcab';
const HALF_LEVEL_MIN_1 = 'cmp:524521368d66';
const STRIKE_RANK = 'cmp:82c58646b5cb';
const STRIKE_PROFICIENCY = 'cmp:d83fea3f596e';
const FINESSE = 'cmp:1f4dc005fb0e';
const CLASS_HP = 'cmp:63eecabb9533';
const WHILE_UNARMORED = 'cmp:71c41d23f5fe';
const WEAPON_SPECIALIZATION = 'cmp:86ceefc8fb85';
const DEX_CAP = 'cmp:74d8361084bb';
const ARMOR_SPEED = 'cmp:171ff5eba391';
const WHEN_NODE = 'cmp:447aa816e94c';
const WHEN_RANKED = 'cmp:e59d9f47ca56';
const ARMOR_CHECK = 'cmp:98740d49e2f6';
const FINESSE_CLUMSY = 'cmp:d52e2cb5e2b4';
const FINESSE_ENFEEBLED = 'cmp:2cc420320f42';
const DRAINED_HP_CHARACTER = 'cmp:4f4994b40d66';
const PROPULSIVE = 'cmp:9b916efabf3c';
const FROM_LEVEL = 'cmp:9a9f6d7a2dbd';
const SKILL_SLOTS = 'cmp:a83b6db429f6';
const BY_RANK = 'cmp:00bbace46ba6';
const UNTRAINED_IMPROVISATION = 'cmp:5fcac980cc19';
const ALREADY_TRAINED = 'cmp:cd62f6605366';
const SNEAK_ATTACK = 'cmp:77dad2bcbd40';
const SMALL_DIE = 'cmp:fe09cd947d7c';
const FINESSE_DAMAGE = 'cmp:4df4d85ea58a';
const FINESSE_DAMAGE_CLUMSY = 'cmp:379d7661e25f';
const FINESSE_DAMAGE_ENFEEBLED = 'cmp:a5111249930e';
const FOCUS_POINTS = 'cmp:3aaf6e0c0773';

return { MODULES, HP_CON_SHARE, DRAINED_HP, PROFICIENCY, BOOSTED, HALF_LEVEL_MIN_1, STRIKE_RANK, STRIKE_PROFICIENCY, FINESSE, CLASS_HP, WHILE_UNARMORED, WEAPON_SPECIALIZATION, DEX_CAP, ARMOR_SPEED, WHEN_NODE, WHEN_RANKED, ARMOR_CHECK, FINESSE_CLUMSY, FINESSE_ENFEEBLED, DRAINED_HP_CHARACTER, PROPULSIVE, FROM_LEVEL, SKILL_SLOTS, BY_RANK, UNTRAINED_IMPROVISATION, ALREADY_TRAINED, SNEAK_ATTACK, SMALL_DIE, FINESSE_DAMAGE, FINESSE_DAMAGE_CLUMSY, FINESSE_DAMAGE_ENFEEBLED, FOCUS_POINTS };
})();
const { readPrerequisite, withPrerequisites } = (() => {
// Whether each feat a person picked has its printed prerequisites (fc82.57, 521-Architect; doc 14 §4). build() stays free of
// it: withPrerequisites(result) returns build()'s result with a rule mark, code prerequisite, for each feat that lacks one,
// so the character document colours what the feat gives, and with prerequisites: [{ app, unread: [words] }], the printed parts
// this can't read ("not checked: ..."). Nothing is ever refused, and a part that isn't sure is never marked.
//
// A part is one of the "; "-separated pieces, all of which must hold. It's read as a list joined by "or", or by "and" and
// commas; one that mixes the two, or an "and" with a piece that isn't read, isn't read. What can be read: a rank ("expert in
// *Stealth*"), an attribute ("Strength +2", legacy "Strength 14"), and a feat, class feature, heritage or subclass by the link print gives its name.
// A familiar's ability says what it needs in its record's needs (records/familiar_ability), read as of now.
// Everything is as it was at the level the feat was taken, with all that was gained at that level. A daily pick is as of now.




const RANKS = { trained: 1, expert: 2, master: 3, legendary: 4 };
const NUMBERS = {
  perception: 'perception', 'fortitude saves': 'saves.fortitude', 'reflex saves': 'saves.reflex', 'will saves': 'saves.will',
  'light armor': 'armor.light', 'medium armor': 'armor.medium', 'heavy armor': 'armor.heavy', 'unarmored defense': 'armor.unarmored',
  'unarmed attacks': 'weapons.unarmed', 'simple weapons': 'weapons.simple', 'martial weapons': 'weapons.martial', 'advanced weapons': 'weapons.advanced',
};
const ATTRIBUTE = /^(Strength|Dexterity|Constitution|Intelligence|Wisdom|Charisma) (?:\+(\d)|(\d\d))$/;
// The published kinds of record the engine applies under their own ids, and the word print puts after a subclass's name.
const KINDS = new Set(['Feats', 'Heritages', 'ArcaneSchools', 'ArcaneThesis', 'Bloodlines', 'Causes', 'ConsciousMinds', 'Doctrines', 'DruidicOrders', 'Eidolons', 'HuntersEdge', 'HybridStudies', 'Innovations',
  'Instincts', 'Methodologies', 'Muses', 'Mysteries', 'Patrons', 'Practices', 'Rackets', 'ResearchFields', 'Styles', 'SubconsciousMinds', 'Ways']);
const NOUN = /^(?: (?:muse|racket|doctrine|order|instinct|innovation|methodology|mystery|cause|practice|subconscious mind|conscious mind|hybrid study|research field))?$/;
// Links that name a class feature: matched by name, since a feature has no id of its own.
const FEATURES = new Set(['Classes', 'Actions', 'MonsterAbilities']);
const SOCIAL = ['deception', 'diplomacy', 'intimidation'];
const VERSATILE_PERFORMANCE = 'versatile performance';
const MULTIFARIOUS_MUSE = 'multifarious muse';

const lower = (s) => String(s ?? '').toLowerCase().replaceAll('’', "'");
const list = (x) => (Array.isArray(x) ? x : []);
const plain = (s) => s.replaceAll('*', '').trim();
const boosted = (n) => (n > 4 ? 4 + Math.floor((n - 4) / 2) : n); // Player Core p. 19, as modules.js's BOOSTED
// What a sentence says of a rank. One about "it" or "them" is read with the sentence before.
const RANKED = /\b(?:trained|expert|master|legendary|proficien\w*|skill increases?)\b/i;
const ranked = (text, level) => String(text ?? '').split(/(?<=[.!?])\s+|\n+/)
  .flatMap((t, i, all) => (RANKED.test(t) ? [{ level, sentence: /\b(?:it|them|both|each)\b/i.test(t) && i ? `${all[i - 1]} ${t}` : t }] : []));
// It gives a rank and doesn't say in what: "a skill of your choice", "the chosen saving throw".
const GIVES = /\b(?:becomes?|gains?|increases?|instead|choice|choose|chosen|determined|awaken)\b/i;
const FAMILIES = {
  skills: [/\bskills?\b(?! (?:feat|check|action))/i], saves: [/\b(?:saves?|saving throws?)\b/i, /\b(?:Fortitude|Reflex|Will)\b/],
  weapons: [/\b(?:weapons?|attacks?)\b/i, /\b(?:simple|martial|advanced|unarmed|spell attacks?)\b/i], armor: [/\b(?:armors?|defenses?)\b/i, /\b(?:light|medium|heavy|unarmored)\b/i],
};
const unnamed = (family, t) => Object.hasOwn(FAMILIES, family) && GIVES.test(t) && FAMILIES[family][0].test(t) && !FAMILIES[family][1]?.test(t);
// Every string of a record's body but its traits' descriptions, its links and its own prerequisite.
const strings = (x) => (typeof x === 'string' ? [x] : x && typeof x === 'object' ? Object.entries(x).flatMap(([k, v]) => (['traits', 'links', 'prerequisite'].includes(k) ? [] : strings(v))) : []);
let named; // the class features we have records of, so one a character lacks is known to be lacking
const features = () => (named ??= new Set(OVERLAYS.filter((o) => o.type === 'class_feature').map((o) => lower(o.name))));

// A prerequisite's parts: { text, any, atoms }, atoms undefined for one that isn't read. An atom is { rank, node, skill? },
// { attribute, min }, { link, name } or undefined.
function readPrerequisite(feat) {
  const links = list(feat?.links);
  return String(typeof feat?.prerequisite === 'string' ? feat.prerequisite : '').split(';').map((s) => s.replace(/\s+/g, ' ').trim()).filter(Boolean).map((text) => {
    const names = [];
    // "[Druid] *animal order*", on a feat two classes have: only that class's, and not checked for another.
    const [, only] = /^\[(\w+)\] /.exec(text) ?? [];
    const bare = (only ? text.slice(only.length + 3) : text).replace(/(?<!\*)\*([^*]+)\*(?!\*)/g, (_, n) => `\u0001${names.push(n.trim()) - 1}\u0001`).replace(/\b(in )?either (?=\u0001)/i, '$1');
    const [or, and] = [/\bor\b/i.test(bare), /\band\b/i.test(bare)];
    // "master in either *Arcana* or *Nature*, expert in the other", "..., depending on bloodline": any one of them isn't enough.
    if ((or && and) || /\b(?:as well as|the other|depending)\b/i.test(bare)) return { text };
    let rank; // "trained in *Arcana* or *Nature*": the rank is both's
    const atoms = bare.split(/\s*,\s*(?:(?:or|and)\s+)*|\s+(?:(?:or|and)\s+)+/i).filter(Boolean).map((piece) => {
      const [, word, rest] = /^(?:(trained|expert|master|legendary) in )?(.*)$/i.exec(piece);
      if (word) rank = RANKS[word.toLowerCase()];
      const starred = /^\u0001(\d+)\u0001(.*)$/.exec(rest);
      if (!starred) {
        const at = ATTRIBUTE.exec(rest);
        if (at && !word) return { attribute: at[1].slice(0, 3).toLowerCase(), min: at[2] !== undefined ? Number(at[2]) : Math.floor((Number(at[3]) - 10) / 2) };
        return rank && Object.hasOwn(NUMBERS, lower(rest)) ? { rank, node: NUMBERS[lower(rest)] } : undefined;
      }
      const name = names[starred[1]];
      const link = links.find((l) => l?.name === name) ?? links.find((l) => lower(l?.name) === lower(name));
      const id = entryId(name);
      // A skill, or a Lore by its own name; a link of a skill's name may be another kind's (Nature is a domain too).
      if (Object.hasOwn(SKILL_ATTRIBUTES, id) || /_lore$/.test(id)) return rank && starred[2] === '' ? { rank, node: `skills.${id}`, skill: id } : undefined;
      if (word || !NOUN.test(starred[2]) || !(KINDS.has(link?.['game-obj']) || FEATURES.has(link?.['game-obj']))) return undefined;
      return { link, name };
    });
    // "trained in *Intimidation* and at least one of *Arcana*, *Nature*...": a list with a piece that isn't read may not be all of them.
    return { text, ...(only ? { only } : {}), ...(or || atoms.every(Boolean) ? { any: or, atoms } : {}) };
  });
}

function withPrerequisites(result) {
  const { graph, applications } = result;
  const gone = new Set(list(result.crossed).filter((c) => c.line === undefined).map((c) => c.app));
  const hidden = (a) => typeof a.via?.shown_while === 'string' && !(graph.hasNode(a.via.shown_while) && graph.resolve(a.via.shown_while) > 0);
  const live = applications.filter((a) => !gone.has(a.path) && !hidden(a));
  const parents = new Map(applications.map((a) => [a.path, a]));
  const under = (a, test) => { for (let x = a; x; x = parents.get(x.parent)) if (test(x)) return true; return false; };
  const daily = new Set(live.filter((a) => under(a, (x) => x.via?.daily === true)));
  const nameOf = (a) => lower(a.record.name ?? a.record.json?.name);
  const lines = new Map(list(result.not_encoded).map((x) => [x.app, x.rules]));

  // Something on the character that isn't read may give what looks missing: a record with no rules yet, or a not_encoded
  // line. Then it isn't known to be missing. said: what each says of a rank, a sentence at a time (521-Architect).
  const vague = new Map(); // application -> { text, said: [{ level, sentence }] }
  for (const a of live) {
    const rules = list(lines.get(a.path));
    if (!rules.length) continue;
    const { json } = a.record;
    const texts = [...rules, ...(rules.some((l) => /its rules aren't read yet$/.test(l)) ? strings(json?.[json?.type]) : [])];
    const said = texts.flatMap((t) => ranked(t, 0));
    // A class with no rules yet has only its features' names: "juggernaut (level 7)".
    for (const l of rules) {
      const [, name, level] = /^(.+) \(level (\d+)\)$/.exec(l) ?? [];
      for (const f of name ? list(json?.class?.features) : []) if (lower(f?.name) === lower(name) && f.level === Number(level)) said.push(...ranked(f.text, f.level));
    }
    vague.set(a, { text: lower(texts.join('\n')), said, unread: rules.some((l) => /its rules aren't read yet$/.test(l)) });
  }
  const maybe = (has, word) => has.some((a) => vague.get(a)?.text.includes(word));
  const maybeRank = (has, at, { node, skill }) => {
    const [family, own] = node.split('.');
    const word = new RegExp(`\\b${(skill ?? own ?? family).replaceAll('_', ' ')}\\b`, 'i');
    return has.some((a) => vague.get(a)?.said.some(({ level, sentence: t }) => level <= at && ((own === 'will' ? /\bWill\b/ : word).test(t) || unnamed(family, t))));
  };

  // A value pick's step -> the application whose choice it answers (Order Explorer's order).
  const pickedOn = new Map(list(result.picks).map((p) => [p.step ?? p.grant, p.slot.slice(0, p.slot.lastIndexOf('/'))]));
  const isClass = (name) => live.some((x) => x.record.type === 'class' && nameOf(x) === lower(name));

  const marks = [];
  const prerequisites = [];
  // A need: { ability: id }, { list, id } (or pick: its choice whose answer is the id), or { node, min, max } (a * in it is any one). One that names nothing here is lacking.
  const has = (need, path) => {
    if (need.ability) return live.some((x) => x.record.id === need.ability);
    if (need.list) {
      const ids = need.pick ? list(result.picks).filter((p) => p.slot === `${path}/${need.pick}`).map((p) => p.value) : [need.id];
      return ids.every((x) => list(result.held?.[need.list]).some((e) => e.id === x));
    }
    const parts = need.node.split('*');
    const names = parts.length === 1 ? [need.node] : graph.names().filter((n) => n.startsWith(parts[0]) && n.endsWith(parts[1]));
    const v = Math.max(0, ...names.filter((n) => graph.hasNode(n)).map((n) => graph.resolve(n)));
    return v >= (need.min ?? -Infinity) && v <= (need.max ?? Infinity);
  };
  for (const a of live) {
    const lacks = a.user || a.record.type !== 'familiar_ability' ? [] : list(a.record.needs).filter((x) => !has(x, a.path)).map((x) => x.text);
    if (lacks.length) marks.push({ code: 'prerequisite', app: a.path, text: lacks.join('; '), kind: 'rule', ...(a.why !== undefined ? { why: a.why } : {}) });
  }
  for (const a of live) {
    const feat = a.record.type === 'feat' ? a.record.json?.feat : undefined;
    if (a.how !== 'picked' || a.user || typeof feat?.prerequisite !== 'string') continue;
    const today = daily.has(a);
    const at = today ? result.level : a.level;
    // Not itself or what it gives; and a feat for the day counts only for another day's one, of its own slot's level or higher.
    const by = live.filter((x) => (daily.has(x) ? today && x.level <= a.level : x.level <= at));
    const has = by.filter((x) => !under(x, (y) => y === a));
    const rankAt = (node) => {
      if (!graph.hasNode(`rank.${node}`)) return 0;
      const { steps, modifiers, resolved } = graph.explain(`rank.${node}`);
      if (!steps) return resolved;
      return Math.max(0, ...steps.filter((s) => s.level <= at).map((s) => s.rank), ...(today ? modifiers.filter((m) => m.temporary && (m.level ?? 0) <= at).map((m) => m.value) : []));
    };
    // What isn't a boost (an item's) counts whenever it came, so it's never marked wrongly.
    const attributeAt = (t) => {
      const boosts = graph.explain(`boosts.${t}`);
      const later = boosts.modifiers.filter((m) => m.kept && (m.level ?? 0) > at).reduce((n, m) => n + m.value, 0);
      return graph.resolve(`attributes.${t}`) - boosted(boosts.resolved) + boosted(boosts.resolved - later);
    };
    const id = (link, x) => Number.isInteger(link.aonid) && (x?.aonid === link.aonid || x?.alternate_link?.aonid === link.aonid);
    // A name is a feat's or a class feature's: Immediate Rebuke links *Reactive Strike* as the feat, which a Fighter has as a feature.
    const same = (link, name, { record }) => (KINDS.has(link['game-obj']) && record.json?.['game-obj'] === link['game-obj'] && id(link, record.json))
      || ((link['game-obj'] === 'Feats' || FEATURES.has(link['game-obj'])) && ['class_feature', 'feat'].includes(record.type) && nameOf({ record }) === lower(name));
    // "your muse is now also a muse of that type": the muse the feat Multifarious Muse gives requires,
    // that feat's own included.
    const muses = by.filter((x) => !gone.has(x.parent) && nameOf(parents.get(x.parent) ?? { record: {} }) === MULTIFARIOUS_MUSE).flatMap((x) => readPrerequisite(x.record.json?.feat)).flatMap((p) => p.atoms ?? []).filter((x) => x?.link?.['game-obj'] === 'Muses');
    const performs = list(a.record.traits).includes('skill') && has.some((x) => nameOf(x) === VERSATILE_PERFORMANCE);
    // true, false, or undefined: not known.
    const holds = (x) => {
      if (!x) return undefined;
      if (x.attribute) return attributeAt(x.attribute) >= x.min;
      if (x.node) {
        const r = Math.max(rankAt(x.node), performs && SOCIAL.includes(x.skill) ? rankAt('skills.performance') : 0);
        return r >= x.rank || (maybeRank(has, at, x) ? undefined : false);
      }
      const { link, name } = x;
      const muse = link['game-obj'] === 'Muses';
      // An order you belong to: your own, one it's a variant of, or Order Explorer's. One that isn't read may give more.
      if (link['game-obj'] === 'DruidicOrders') {
        const paths = new Set(has.map((y) => y.path));
        const entry = list(result.held?.['druid.orders']).find((e) => e.id === orderId(name));
        const from = (s) => { const at = s.slice(s.lastIndexOf('@') + 1); return pickedOn.get(at) ?? at; };
        return list(entry?.sources).some((s) => paths.has(from(s))) || (has.some((y) => vague.get(y)?.unread && /\bdruidic orders?\b/.test(vague.get(y).text)) ? undefined : false);
      }
      if (has.some((y) => same(link, name, y)) || (muse && muses.some((m) => id(link, m.link) || lower(m.name) === lower(name)))) return true;
      if (FEATURES.has(link['game-obj']) && !features().has(lower(name))) return undefined;
      // A subclass can come from a feat that says only "choose a muse".
      return maybe(has, lower(name)) || (!['Feats', 'Heritages'].includes(link['game-obj']) && maybe(has, lower(name).split(' ').at(-1))) ? undefined : false;
    };
    const lacks = [];
    const unread = [];
    const parts = readPrerequisite(feat);
    const ours = parts.some((p) => p.only && isClass(p.only)); // then another class's parts aren't this character's
    for (const { text, any, atoms, only } of parts) {
      if (only && !isClass(only)) { if (!ours) unread.push(plain(text)); continue; }
      const got = atoms?.map(holds) ?? [undefined];
      const met = any ? got.includes(true) || (got.includes(undefined) ? undefined : false) : !got.includes(false) && (got.includes(undefined) ? undefined : true);
      if (met === false) lacks.push(plain(text));
      else if (met === undefined) unread.push(plain(text));
    }
    if (lacks.length) marks.push({ code: 'prerequisite', app: a.path, text: lacks.join('; '), kind: 'rule', ...(a.why !== undefined ? { why: a.why } : {}) });
    if (unread.length) prerequisites.push({ app: a.path, unread });
  }
  return { ...result, marks: [...result.marks, ...marks], prerequisites };
}

return { readPrerequisite, withPrerequisites };
})();
const { overlayFor, entryId, spellId, RARITY, publishedEffects, LAUNCHED, ORDER_FEATS, orderId, printedRules, mergeOverlay, shippedRecords, ownRecord } = (() => {
// Published records and their overlays (doc 14 §6). A host's loadRecord returns mergeOverlay(published, overlay):
// the overlay's rules, the published record as json, and the effects the published record's structured fields give
// (fc82.2), so an overlay never repeats a printed field.








// The overlay for a ref: by its entry_id (a published record's), else its id (a rule's, such as pf2e:rules:character).
// null if there is none: such a record loads with no rules (§6). Indexed on first use, since goja's bundle defines
// OVERLAYS after this file.
let byKey;
function overlayFor(ref) {
  byKey ??= new Map(OVERLAYS.flatMap((o) => [o.entry_id, o.id].filter((k) => typeof k === 'string').map((k) => [k, o])));
  return byKey.get(ref?.entry_id) ?? byKey.get(ref?.id) ?? null;
}

// An entry's id from its printed name: lower case, apostrophes dropped, any other run of punctuation or spaces one
// '_' ("D'ziriak" is dziriak, Mi-Go is mi_go). Saved picks hold these ids, so the rule is fixed: no two of the 132
// published languages or 582 traits share one. The host's lists use it too.
const entryId = (name) => String(name).toLowerCase().replace(/['’]/g, '').replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');

// A spell's id on a list (fc82.42), by name: every published pair of one name is one spell printed twice (521-Architect). The
// prefix keeps "500 Toads" a name a pick can hold.
const spellId = (name) => `spell_${entryId(name)}`;

// Rarity is about access to an ancestry or heritage, not a trait of the character.
const RARITY = new Set(['common', 'uncommon', 'rare', 'unique']);

const add = (target, name) => ({ target, op: 'add', entry: { id: entryId(name), name } });

// The choice a background's note answers, by feat (fc82.39), and the answer it gives: a core skill or a Lore by name,
// or the skill or Lore picked in the background's own one such choice. undefined when the note says anything else.
const ANSWERED = { Assurance: 'skill', 'Additional Lore': 'lore' };
function answersOf(feat, note, choices, edition) {
  const id = ANSWERED[feat?.name];
  const ref = FEAT_REFS[edition][feat?.link?.aonid];
  if (typeof note !== 'string' || !id || !ref || !overlayFor(ref)?.choices?.some((c) => c.id === id)) return undefined;
  const name = /^(?:with|for) ([A-Z].*)$/.exec(note)?.[1];
  if (name) return entryId(name) in SKILL_ATTRIBUTES || (/ Lore$/.test(name) && !/ (?:or|and) |[,(]/.test(name)) ? { [id]: { value: entryId(name), name } } : undefined;
  const lore = /^with the chosen lore$/i.test(note);
  if (!lore && !/^(?:(?:with|in) (?:your|the) chosen skill|with that skill|with the skill you chose to become trained in\b.*)$/i.test(note)) return undefined;
  // A choice of any skill has new too (fc82.45), beside its list; a Lore's has no list.
  const from = choices.filter((c) => /^skill/.test(c.id) && c.count === undefined && lore === (c.new !== undefined && c.from === undefined));
  return from.length === 1 ? { [id]: { pick: `{app}/${from[0].id}` } } : undefined;
}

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

const ATTRIBUTES = ['str', 'dex', 'con', 'int', 'wis', 'cha'];
const SIZE_AT = '/stat_block/creature_type/size'; // pf2e/character.js's
// "Dexterity" is dex: the first three letters.
const attribute = (name) => (typeof name === 'string' && ATTRIBUTES.includes(name.slice(0, 3).toLowerCase()) ? name.slice(0, 3).toLowerCase() : null);
const list = (x) => (Array.isArray(x) ? x : []);
const boost = (target, n) => ({ target: `boosts.${target}`, value: n });

// A shield's Shield Bash (fc82.35, 521-Architect): "a maneuver in which you thrust or swing your shield to hit your foe"
// (Player Core p. 278), its own weapon entry, granted from print by edition, so its Strike comes from print as any weapon's.
// An attached boss or spikes is its own weapon and Strike, the player's choice ("attack with the spikes instead of a
// shield bash"). The grant exists only once the shield is loaded, so a host calls refsOf again after loading (doc 14 §5).
const bashRef = (entry_id, game_id, book, page) => ({ name: 'Shield Bash', entry_id, game_id, version: '1.0', book, page });
const SHIELD_BASH = {
  remastered: bashRef('f3a4b34e-a8ff-4746-8a9d-f3fce388a8ec', '27cd5985211568731adc65e29c49bca2', 'Player Core', 278),
  legacy: bashRef('17dffdd8-c58c-407d-a12b-805675004697', '8ed2be82136bf57d6ebdd4ead97bbbf2', 'Core Rulebook', 281),
};
// A background's rules from print (fc82.38, 521-Architect): its boosts, skills, Lores and feats, read from the fields;
// anything else it prints is not_encoded, quoted. Boosts: the count is the text's ("Choose two", "gain one"): one
// restricted pick if attributes lists any (fixed if one), or, with none and one more than the free count, open to all six
// with the printed text (a deity's attribute); then the free ones, each "to a different attribute" than the restricted
// one (Player Core p. 26). Skills: a skill or Lore is trained, a list a choice, a note alone ("any one skill of your
// choice") a choice from the skills with the note, "Lore" a Lore the player names. Feats: by the generated table
// (pf2e/feat-refs.js), since print links only an aonid, sometimes the other edition's; a choice among them by name.
const COUNT = { one: 1, two: 2, three: 3, four: 4 };
const sentences = (t) => String(t ?? '').split(/(?<=[.!?])\s+/).map((x) => x.trim()).filter(Boolean);
function backgroundRules(published) {
  const b = published.background;
  const edition = published.edition === 'legacy' ? 'legacy' : 'remastered';
  const nodes = {};
  const effects = [];
  const choices = [];
  const grants = [];
  const not_encoded = [];
  const ab = b.attribute_boosts;
  if (ab && typeof ab === 'object') {
    const A = list(ab.attributes).map(attribute).filter(Boolean);
    const F = Number.isInteger(ab.free) ? ab.free : 0;
    const n = COUNT[/\b(?:choose|gain)\s+(one|two|three|four)\b/i.exec(ab.text ?? '')?.[1]?.toLowerCase()];
    const open = !A.length && n === F + 1;
    const restricted = A.length || open ? 1 : 0;
    if (n !== restricted + F) not_encoded.push(`Attribute boosts: "${ab.text ?? ''}"`);
    else {
      // A free boost goes to a different attribute than the restricted one: it sets background.{app}.boost.<attr>.
      for (const t of ATTRIBUTES) nodes[`background.{app}.boost.${t}`] = { base: 0 };
      const mark = (t) => [boost(t, 1), { target: `background.{app}.boost.${t}`, value: 1 }];
      if (A.length === 1) effects.push(...mark(A[0]));
      else if (restricted) choices.push({ id: 'boost', level: 1, options: open ? ATTRIBUTES : A, ...(open ? { text: ab.text } : {}), effects: mark('{pick}') });
      if (F) {
        choices.push({ id: 'boost-free', level: 1, count: F, distinct: true, ...(F > 1 && !restricted ? { text: ab.text } : {}),
          options: ATTRIBUTES.map((t) => (restricted ? { id: t, when: { node: `background.{app}.boost.${t}`, max: 0 } } : t)), effects: [boost('{pick}', 1)] });
      }
    }
  }
  const benefits = b.benefits;
  if (!benefits || typeof benefits !== 'object') not_encoded.push(`${published.name} prints no skill or feat benefits`);
  else {
    const training = benefits.training ?? {};
    let skill = 0;
    const answered = []; // the notes a grant's answer covers, so a sentence isn't quoted for them
    // An entry print gives only on a condition ("If you have the Underdog persona trait") isn't given; it's quoted (review of #162).
    const conditional = (e, what) => (typeof e?.condition === 'string' ? (not_encoded.push(`${published.name}: ${what} "${e.condition}": not on the sheet`), true) : false);
    const before = (s) => ({ target: `skills.before_class.${s}`, op: 'rank', value: 1 });
    const names_ = (e) => list(e?.choices).map((c) => c?.name).filter((x) => typeof x === 'string');
    for (const e of list(training.skills)) {
      const names = names_(e);
      if (conditional(e, names.join(' or ') || 'a skill')) continue;
      // Several of one entry (Concordance Researcher: 4 of 6 Lores) are one choice with its count.
      const many = Number.isInteger(e?.count) && e.count > 1 ? { count: e.count, distinct: true } : {};
      const text = typeof e?.note === 'string' ? e.note : benefits.text;
      // Only choices take an id, so a fixed skill doesn't move them: 'skill', 'skill-2'.
      const next = () => `skill${skill++ ? `-${skill}` : ''}`;
      const lore = (x) => /\blore$/i.test(x);
      if (!names.length) { choices.push({ id: next(), level: 1, ...many, from: { list: 'skills' }, new: 'skill', text, effects: [rankUp('skills.{pick}', 1), before('{pick}')] }); continue; }
      // "Lore" alone is a Lore the player names.
      if (names.some((x) => x.toLowerCase() === 'lore')) { choices.push({ id: next(), level: 1, ...many, new: 'skill', text, effects: [rankUp('skills.{pick}', 1)] }); continue; }
      const ids = names.map(entryId);
      // A core skill trained here is trained before the class (fc82.38); a Lore never is a class's.
      const core = ids.every((s) => s in SKILL_ATTRIBUTES);
      if (ids.length === 1 && !many.count) effects.push({ ...rankUp(`skills.${ids[0]}`, 1), ...(lore(names[0]) ? { new: 'skill' } : {}) }, ...(core ? [before(ids[0])] : []));
      else choices.push({ id: next(), level: 1, ...many, options: ids, ...(names.some(lore) ? { new: 'skill' } : {}), effects: [rankUp('skills.{pick}', 1), ...(core ? [before('{pick}')] : [])] });
    }
    let feat = 0;
    for (const e of list(training.feats)) {
      const cs = list(e?.choices);
      if (conditional(e, names_(e).join(' or ') || 'a feat')) continue;
      // "with Athletics", "for Boneyard Lore", "in your chosen skill": the grant answers the feat's choice (fc82.39). Any
      // other note is quoted.
      const answers = cs.length === 1 ? answersOf(cs[0], typeof e?.note === 'string' ? e.note : cs[0]?.note, choices, edition) : undefined;
      if (answers) answered.push(typeof e?.note === 'string' ? e.note : cs[0].note);
      else for (const n of [e?.note, ...cs.map((c) => c?.note)].filter((x) => typeof x === 'string')) not_encoded.push(`${published.name}: ${names_(e).join(' or ')} "${n}": not on the sheet`);
      const id = `feat${cs.length === 1 ? '' : feat++ ? `-${feat}` : ''}`;
      if (!cs.length) { choices.push({ id, level: 1, feat_kind: 'skill', text: typeof e?.note === 'string' ? e.note : benefits.text, from: { type: 'feat', traits: ['skill'], level: { max: 1 } } }); continue; }
      const refs = cs.map((c) => [c, c?.link?.aonid !== undefined ? FEAT_REFS[edition][c.link.aonid] : undefined]);
      const lost = refs.filter(([, r]) => !r).map(([c]) => c?.name ?? 'a feat');
      if (lost.length) { not_encoded.push(...lost.map((x) => `${x}: not in the feat table (pf2e/feat-refs.js), so not granted`)); continue; }
      const kind = refs[0][1].kind;
      if (refs.length === 1) {
        const { kind: _k, ...ref } = refs[0][1];
        grants.push({ id: entryId(ref.name), level: 1, ref, feat_kind: kind, ...(answers ? { answers } : {}) });
      } else choices.push({ id, level: 1, feat_kind: kind, from: { type: 'feat', names: refs.map(([, r]) => r.name), level: { max: 1 } } });
    }
    // Every other sentence is a rule not on the sheet, quoted. What a grant's answer says isn't.
    for (const t of sentences(benefits.text)) {
      let rest = answered.reduce((x, note) => x.replace(` ${note}`, ''), t);
      if (rest !== t) rest = rest.replace(/, and gain the [^.,]+? feat(?=\.)/i, '');
      // Only a sentence that is training and nothing more: one that also gains something ("and you gain resistance…",
      // "…Assurance with that skill") is quoted (review of #162).
      const training = /^you(?:['’]re| are) trained in\b/i.test(rest) && !/\b(?:gain|resistance|language)\b/i.test(rest);
      if (training || /^you gain the [^.]+? (?:skill |general )?feats?\.$/i.test(rest)) continue;
      not_encoded.push(`${published.name}: "${t}"`);
    }
  }
  return { nodes, effects, choices, grants, not_encoded };
}

function shieldRules(published) {
  return { nodes: {}, effects: [], choices: [], not_encoded: [], grants: [{ id: 'bash', ref: { ...SHIELD_BASH[published.edition === 'legacy' ? 'legacy' : 'remastered'] } }] };
}

// Treasure Vault's shield traits that attack (fc82.36, 521-Architect): weapon modes on the shield's own record, each with
// an id its Strike names, only its own traits (never "Integrated 1d6 S" on the Strike), its own category and its name.
// Shown beside the Shield Bash. Integrated: "a martial weapon in the shield weapon group", its damage and traits in the
// value ("1d6 S (Versatile P)"). Shield Throw: "a martial thrown ranged weapon. Its damage dice and type are the same as
// its shield bash attack… you can choose to attack with [an integrated weapon] instead", Str to damage, a bare Thrown
// and the value's range increment. Launching: the named weapon fired from the shield, no Str and not Thrown (a Wrist
// Launcher's dart isn't either), Reload 1 ("the normal number of Interact actions, to a minimum of 1 action").
const DAMAGE_TYPE = { b: 'bludgeoning', p: 'piercing', s: 'slashing' };
const shieldGroup = () => ({ name: 'Shield', text: 'You knock the target back from you 5 feet. This is forced movement.' });
// Shield Bash's 1d4 B (Player Core p. 278; Core Rulebook p. 281 prints the same).
const bashDamage = () => [{ formula: '1d4', damage_type: 'bludgeoning', dice_count: 1, die_size: 4 }];
// A launched weapon, as its entry prints it.
const LAUNCHED = {
  // Dart, Player Core p. 280.
  dart: () => ({ category: 'simple', traits: [{ name: 'Agile' }], damage: [{ formula: '1d4', damage_type: 'piercing', dice_count: 1, die_size: 4 }], range: { range: 20, unit: 'feet' },
    weapon_group: { name: 'Dart', text: "The target takes 1d6 persistent bleed damage. You gain an item bonus to this bleed damage equal to the weapon's item bonus to attack rolls." } }),
};
function shieldAttacks(published) {
  const sb = published?.stat_block;
  if (sb?.subtype !== 'shield') return undefined;
  const trait = (n) => (sb.traits ?? []).find((t) => typeof t?.name === 'string' && t.name.toLowerCase() === n);
  const [integrated, thrown, launching] = ['integrated', 'shield throw', 'launching'].map(trait);
  if (!integrated && !thrown && !launching) return undefined;
  const modes = [];
  const strikes = {};
  const not_encoded = [];
  const mode = (id, subtype, rest) => { modes.push({ id, subtype, own_traits: true, ...rest }); strikes[id] = { mode: id }; };
  let blade;
  if (integrated) {
    const m = /^(\d+)d(\d+)\s+([bps])\s*(?:\(([^)]*)\))?$/i.exec(String(integrated.value ?? '').trim());
    if (!m) not_encoded.push(`Integrated ${integrated.value ?? ''}: its damage isn't read, so it has no Strike`);
    else {
      blade = () => ({ damage: [{ formula: `${m[1]}d${m[2]}`, damage_type: DAMAGE_TYPE[m[3].toLowerCase()], dice_count: Number(m[1]), die_size: Number(m[2]) }],
        traits: (m[4] ?? '').split(',').map((t) => t.trim()).filter(Boolean).map((t) => { const [name, ...v] = t.split(/\s+/); return { name, ...(v.length ? { value: v.join(' ') } : {}) }; }) });
      mode('integrated', 'melee', { category: 'martial', weapon_group: shieldGroup(), ...blade() });
      // The book lets runes go on it (bd fc82.37); a composed shield with any but its own reinforcing rune says so.
      if (Array.isArray(sb.runes) && sb.runes.some((r) => r?.slot !== 'reinforcing')) not_encoded.push(`Integrated: runes on ${published.name}'s integrated weapon aren't read`);
    }
  }
  if (thrown) {
    const feet = /\d+/.exec(String(thrown.value ?? ''))?.[0];
    if (!feet) not_encoded.push(`Shield Throw ${thrown.value ?? ''}: its range isn't read, so it has no Strike`);
    else {
      const ranged = () => ({ category: 'martial', weapon_group: shieldGroup(), range: { range: Number(feet), unit: 'feet' } });
      // Two thrown Strikes are told apart by name: the bash one is "razor disc (shield bash)".
      mode('thrown', 'ranged', { ...ranged(), ...(blade ? { name: `${published.name} (shield bash)` } : {}), traits: [{ name: 'Thrown' }], damage: bashDamage() });
      if (blade) { const b = blade(); mode('integrated_thrown', 'ranged', { ...ranged(), damage: b.damage, traits: [{ name: 'Thrown' }, ...b.traits] }); }
      // An integrated shield can't take an attachment; any other can, which the build doesn't track.
      else not_encoded.push(`Shield Throw: throwing ${published.name} to attack with an attached weapon instead isn't on the sheet`);
    }
  }
  if (launching) {
    const w = LAUNCHED[String(launching.value ?? '').toLowerCase()];
    if (!w) not_encoded.push(`Launching ${launching.value ?? ''}: that weapon isn't read, so it has no Strike`);
    else mode('launching', 'ranged', { ...w(), name: `launching ${String(launching.value).toLowerCase()}`, reload: { unit: 'action', value: 1 } });
  }
  return { json: { ...published, stat_block: { ...sb, offense: { ...sb.offense, weapon_modes: [...(sb.offense?.weapon_modes ?? []), ...modes] } } }, strikes, not_encoded };
}

// A Wizard's arcane school from print (fc82.42): its initial school spell, a focus spell, matched by name to its link. The
// advanced one is the Advanced School Spell feat's. The curriculum isn't read yet, and a school's other parts (a branch, a
// sin) are named, so nothing goes missing silently. undefined for any other subclass, and a legacy school, which prints no sections.
// A published spell (fc82.42), without the rest of mergeOverlay: a book has up to 150, and none of its text is a rule the
// sheet reads. Its rank is its level, and its traditions are among its traits, so the same filters read a spell and a feat.
function spellRecord(published) {
  const s = published.spell;
  const traits = [...new Set([...list(s.traits).map((t) => t?.name), ...(s.spell_type === 'focus' ? ['focus'] : []),
    ...list(s.spell_access).filter((a) => a?.access_type === 'tradition').map((a) => a.name)].filter((n) => typeof n === 'string' && n !== '').map(entryId))];
  const own = { name: published.name, level: s.rank, traits };
  // alternate: the other edition's AoN id, for a list that names that one.
  const other = published.alternate_link?.aonid;
  return { id: published['entry-id'] ?? published['game-id'], type: 'spell', ...own, ...(Number.isInteger(other) ? { alternate: other } : {}), entry: { id: spellId(published.name), ...own, aonid: published.aonid }, json: published, effects: [] };
}

// The spells a curriculum prints ("1st: *alarm*, *charm*"), each with its link; missing: the ones without one.
const CURRICULUM = /^\s*(?:cantrips|\d+(?:st|nd|rd|th)):(.*)$/gim;
function curriculum(section) {
  const spells = [];
  const missing = [];
  for (const [, line] of String(section?.text ?? '').matchAll(CURRICULUM)) for (const [, name] of line.matchAll(/\*([^*\\]+)\*(?:\\\*)?/g)) {
    const link = list(section.links).find((l) => l?.name === name && l['game-obj'] === 'Spells');
    if (link) spells.push({ id: spellId(name), name, aonid: link.aonid });
    else missing.push(name);
  }
  for (const x of list(section?.sections)) { const more = curriculum(x); spells.push(...more.spells); missing.push(...more.missing); }
  return { spells, missing };
}
// The book spells and prepared spells a school adds (Player Core pp. 194-198): at 1st level a curriculum cantrip and two 1st-rank
// spells, then one spell of each new rank; and one more cantrip and spell of each rank prepared, from any of the
// curriculum's in the book.
const LEARNED = 'spellcasting.wizard.learned';
const TAUGHT = 'spellcasting.wizard.curriculum';
const ON_CURRICULUM = { list: TAUGHT, off: "not in your school's curriculum" };
// The extra slots, a node for each rank, so a slot traded away (Spell Blending) can be one of them.
const EXTRA = (r) => `spellcasting.wizard.curriculum_slots.${r}`;
const CURRICULUM_CHOICES = [
  { id: 'curriculum-cantrip', level: 1, adds: LEARNED, from: { type: 'spell', traits: ['cantrip'], on_list: ON_CURRICULUM } },
  ...[1, 2, 3, 4, 5, 6, 7, 8, 9].map((r) => ({ id: `curriculum-${r}`, level: 2 * r - 1, ...(r === 1 ? { count: 2 } : {}), adds: LEARNED, from: { type: 'spell', level: { min: r, max: r }, not_traits: ['cantrip'], on_list: ON_CURRICULUM } })),
  { id: 'prepare-curriculum-cantrip', level: 1, daily: true, prepares: { class: 'wizard', cantrips: true }, from: { list: LEARNED, traits: ['cantrip'], on_list: ON_CURRICULUM } },
  ...[1, 2, 3, 4, 5, 6, 7, 8, 9].map((r) => ({ id: `prepare-curriculum-${r}`, level: 2 * r - 1, daily: true, count: { node: EXTRA(r) }, prepares: { class: 'wizard', rank: r }, from: { list: LEARNED, level: { max: r }, not_traits: ['cantrip'], on_list: ON_CURRICULUM } })),
];

function schoolRules(published) {
  const s = published?.subclass;
  if (published?.type !== 'subclass' || s?.class !== 'Wizard' || s.kind !== 'Arcane School') return undefined;
  const sections = list(s.sections).filter((x) => typeof x?.name === 'string');
  const spells = sections.find((x) => x.name === 'School Spells');
  if (!spells) return undefined;
  const effects = [];
  const not_encoded = [];
  const taught = new Map();
  const initial = /^\s*initial:\s*\*([^*]+)\*\s*$/im.exec(spells.text ?? '')?.[1].trim();
  const link = initial && list(spells.links).find((l) => l?.name === initial && l['game-obj'] === 'Spells' && Number.isInteger(l.aonid));
  if (link) effects.push({ target: 'spells.focus', op: 'add', entry: { id: `wizard:${entryId(initial)}`, name: initial, aonid: link.aonid, class: 'wizard', block: 'Wizard School Spells' } });
  else not_encoded.push(`${published.name}: ${initial ? `its initial school spell, ${initial}, has no link` : 'it prints no initial school spell of its own'}. Not on the sheet`);
  for (const x of sections) {
    const parts = list(x.sections).map((y) => y?.name).filter((n) => typeof n === 'string');
    // A branch's or a sin's spells are offered with the rest: the list can't tell which one is yours.
    const { spells: some, missing } = curriculum(x);
    for (const s of some) if (!taught.has(s.id)) taught.set(s.id, s);
    if (missing.length) not_encoded.push(`${published.name}: ${missing.join(', ')}: no link, so not in the curriculum`);
    if (parts.length && some.length) not_encoded.push(`${published.name}: ${x.name} (${parts.join(', ')}): the curriculum has the spells of all of them, so take only your own's. Its other rules aren't on the sheet`);
    else if (parts.length) not_encoded.push(`${published.name}: ${x.name} (${parts.join(', ')}): not on the sheet`);
  }
  if (!taught.size) return { nodes: {}, effects, choices: [], not_encoded };
  effects.push(...[...taught.values()].map((entry) => ({ target: TAUGHT, op: 'add', entry })));
  const ranks = [1, 2, 3, 4, 5, 6, 7, 8, 9];
  effects.push(...ranks.map((r) => ({ target: EXTRA(r), value: 1, level: 2 * r - 1 })));
  return { nodes: { [TAUGHT]: { list: true }, ...Object.fromEntries(ranks.map((r) => [EXTRA(r), { base: 0 }])) }, effects, choices: CURRICULUM_CHOICES, not_encoded };
}

// A Witch's patron from print (fc82.58; Player Core pp. 182-184), all 26: its tradition (a list, spellcasting.witch.tradition,
// that the spell choices filter by), its skill, its hex cantrip, the spell the familiar learns and the familiar's ability. A
// remastered one has a "Lesson of ..." and a "Familiar of ..." section; a legacy one "Hex Cantrip" and "Granted Spell", and no
// familiar ability. The skill sets both counts, as a racket's does (subclass/rackets.js).
// Four remastered patrons link to the legacy spell, where a remastered one exists: Fear, Share Lore, Spirit Object, Pact Broker.
const REMASTERED_SPELL = { 110: 1524, 584: 2363, 810: 2437, 1180: 2436 };
// Print's *gust of wind* as the spell's own record names it, so the same spell picked again is one entry.
const spellName = (name) => name.split(' ').map((w, i) => (i && /^(?:a|an|and|for|from|in|of|on|or|the|to|with)$/.test(w) ? w : w.charAt(0).toUpperCase() + w.slice(1))).join(' ');
const LESSON = /\bthe \*([^*]+)\* hex(?: cantrip)?,? and your familiar learns (.+)$/is; // The Inscribed One's leaves "cantrip" out
const TAUGHT_SPELLS = /^(?:your choice of )?\*[^*]+\*(?:,? or \*[^*]+\*)*\.?$/i;
function patronRules(published) {
  const s = published?.subclass;
  if (published?.type !== 'subclass' || s?.class !== 'Witch' || s.kind !== 'Patron') return undefined;
  const sections = list(s.sections).filter((x) => typeof x?.name === 'string');
  if (!sections.length) return undefined;
  const [effects, choices, not_encoded] = [[], [], []];
  const say = (line) => not_encoded.push(`${published.name}: ${line}`);
  const linked = (x, name) => {
    const link = list(x.links).find((l) => l?.name === name && l['game-obj'] === 'Spells' && Number.isInteger(l.aonid));
    if (!link) say(`${name} has no link. Not on the sheet`);
    return link && (published.edition !== 'legacy' && REMASTERED_SPELL[link.aonid] || link.aonid);
  };
  const found = new Set();
  const hex = (x, name) => {
    const aonid = linked(x, name);
    if (aonid) effects.push({ target: 'spells.focus', op: 'add', entry: { id: `witch:${entryId(name)}`, name, aonid, class: 'witch', block: 'Witch Hexes', cantrip: true } });
  };
  // Every published one is 1st rank. "Even if it's not on your tradition's spell list", so it isn't checked against it.
  const learns = (x, text) => {
    if (!TAUGHT_SPELLS.test(text)) return say(`the spell your familiar learns: "${text}" Not on the sheet`);
    const names = [...text.matchAll(/\*([^*]+)\*/g)].map((m) => m[1]);
    const spells = names.map((name) => [name, linked(x, name)]).filter(([, aonid]) => aonid)
      .map(([name, aonid]) => ({ target: 'spellcasting.witch.learned', op: 'add', entry: { id: spellId(name), name: spellName(name), level: 1, aonid } }));
    // One of two is a pick even if the other has no link.
    if (names.length === 1) effects.push(...spells);
    else if (spells.length) choices.push({ id: 'lesson-spell', level: 1, options: spells.map((e) => ({ id: e.entry.id, name: e.entry.name, effects: [e] })) });
  };
  // What a lesson says before its "You gain the ..." is flavor in print; a sentence that gives something is quoted.
  const before = (text) => { for (const t of sentences(text).slice(0, -1)) if (/\bgains?\b|\byou can\b/i.test(t)) say(`"${t}" Not on the sheet`); };
  for (const x of list(s.sections)) if (typeof x?.name !== 'string' && typeof x?.text === 'string') say(`"${x.text.trim()}" Not on the sheet`);
  for (const x of sections) {
    const text = String(x.text ?? '').trim();
    const id = entryId(text);
    const starred = /^\*([^*]+)\*$/.exec(text)?.[1];
    const lesson = /^Lesson of /.test(x.name) ? LESSON.exec(text) : null;
    if (x.name === 'Spell List' && TRADITIONS.includes(id)) { found.add('spell list'); effects.push({ target: 'spellcasting.witch.tradition', op: 'add', entry: { id, name: spellName(id) } }); }
    else if (x.name === 'Patron Skill' && Object.hasOwn(SKILL_ATTRIBUTES, id)) { found.add('skill'); effects.push(rankUp(`skills.${id}`, 1), { target: `skills.class_trains.${id}`, value: 1 }, { target: `class.witch.trains.${id}`, value: 1 }); }
    else if (lesson) { found.add('hex cantrip').add('spell for your familiar'); before(text.slice(0, lesson.index)); hex(x, lesson[1]); learns(x, lesson[2].trim()); }
    else if (x.name === 'Hex Cantrip' && starred) { found.add('hex cantrip'); hex(x, starred); }
    else if (x.name === 'Granted Spell') { found.add('spell for your familiar'); learns(x, text); }
    else if (/^Familiar of /.test(x.name) && text) effects.push({ target: 'familiar.fixed', op: 'add', entry: { id: entryId(x.name), name: x.name, text } });
    else say(`${x.name}: "${text}" Not on the sheet`);
  }
  const none = ['spell list', 'skill', 'hex cantrip', 'spell for your familiar'].filter((k) => !found.has(k));
  if (none.length) say(`its ${none.join(', ')} can't be read. Not on the sheet`);
  // Legacy Baba Yaga's object familiar is in its description.
  for (const t of sentences(s.text)) if (/\bfamiliar\b/i.test(t)) say(`"${t}" Not on the sheet`);
  return { nodes: { 'familiar.fixed': { list: true } }, effects, choices, not_encoded };
}
// A druidic order from print (fc82.61): its skill (both counts, as a patron's), 1st-level feat, order spell and anathema. The
// remastered ones print each as a section, the legacy ones in sentences. druid.orders holds the orders you belong to, which a
// feat's prerequisite reads (pf2e/prerequisites.js). Print gives the feat by its AoN id; a grant needs its ref:
const ORDER_FEATS = {
  311: { name: 'Animal Companion', entry_id: 'eca3dc31-8fac-4460-8abf-dcf28038a9ba', game_id: '87b776fb388839546945e2b365019ce9', version: '1.0', book: 'Core Rulebook', page: 133 },
  312: { name: 'Leshy Familiar', entry_id: '07bd1b6a-0904-4238-8c1f-c6adcea31190', game_id: '09f38760a51469ffdc91d00a6a9b8ee0', version: '1.0', book: 'Core Rulebook', page: 133 },
  314: { name: 'Storm Born', entry_id: 'db0f323b-41e8-4891-a501-721b46afcd99', game_id: '7e5cbfd8b0d77fa7d184b15feae27ba5', version: '1.0', book: 'Core Rulebook', page: 134 },
  316: { name: 'Wild Shape', entry_id: 'c1b004f7-8236-4c4d-9770-6ec1fa3a1b52', game_id: '804aff0581ab27f0ce3d033099a8ae4f', version: '1.0', book: 'Core Rulebook', page: 134 },
  2970: { name: 'Fire Lung', entry_id: 'e9c3fe90-7af3-4ac2-8ebf-c7ad5fea59f8', game_id: '650b1856824f9e26cb36cf2d5c72a73d', version: '1.0', book: 'Secrets of Magic', page: 198 },
  2971: { name: 'Shore Step', entry_id: 'b8d24f77-97ce-46d6-8721-fa725f17ea03', game_id: '2ad85273f648ca2b9221df5c09744cb6', version: '1.0', book: 'Secrets of Magic', page: 198 },
  2972: { name: 'Steadying Stone', entry_id: 'bc29644b-69c9-4866-9bfd-b8493ebbbcb0', game_id: '81b21ffef322de0e12d1517b7fafbe7e', version: '1.0', book: 'Secrets of Magic', page: 198 },
  4708: { name: 'Animal Companion', entry_id: 'e34ad671-9c0d-4164-95ab-e8a428b9eaba', game_id: '98fcff1616afb28df594a5816d095bd9', version: '1.0', book: 'Player Core', page: 127 },
  4710: { name: 'Leshy Familiar', entry_id: '1d726ecc-b3c5-4010-b3fe-9e7f37815638', game_id: '2187a4ce700a613947dfbf01861171cf', version: '1.0', book: 'Player Core', page: 127 },
  4712: { name: 'Storm Born', entry_id: '6e610651-0bda-41ef-ae1c-a950abaf52a5', game_id: 'dc411a64246d1a60042951d1e153cc61', version: '1.0', book: 'Player Core', page: 128 },
  4713: { name: 'Untamed Form', entry_id: '06a340a8-5b01-44c8-aea4-7731089c81d1', game_id: 'c283abff7c1bc52c08b29616c2612d5e', version: '1.0', book: 'Player Core', page: 128 },
};
// The remaster renamed the Wild order Untamed.
const orderId = (name) => ((id) => (id === 'wild' ? 'untamed' : id))(entryId(String(name).replace(/ order$/i, '')));
function orderRules(published) {
  const s = published?.subclass;
  if (published?.type !== 'subclass' || s?.class !== 'Druid' || s.kind !== 'Druidic Order' || typeof published.name !== 'string') return undefined;
  const [effects, grants, not_encoded] = [[], [], []];
  const say = (line) => not_encoded.push(`${published.name}: ${line}`);
  const sections = list(s.sections).filter((x) => typeof x?.name === 'string');
  const part = (name) => sections.find((x) => x.name === name);
  const text = String(s.text ?? '').trim();
  const said = sentences(text);
  const at = said.findIndex((t) => /\b(?:is|are) anathema to your order\b/.test(t));
  // One place for each part: { text, links }.
  const parts = sections.length ? { skill: part('Order Skill'), feat: part('Druid Feat'), spell: part('Order Spell'), anathema: part('Anathema') } : {
    skill: { text: /\btrained in ([A-Z][a-z]+)\./.exec(text)?.[1] }, feat: s, spell: s, ...(at >= 0 ? { anathema: { text: said.slice(at).join(' ') } } : {}),
  };
  const link = (x, kind) => list(x?.links).find((l) => l?.['game-obj'] === kind && Number.isInteger(l.aonid) && typeof l.name === 'string');
  const id = orderId(published.name);
  const member = (o) => effects.push({ target: 'druid.orders', op: 'add', entry: { id: o, name: spellName(o) } });
  member(id);
  for (const x of sections) {
    if (['Order Skill', 'Druid Feat', 'Order Spell', 'Anathema'].includes(x.name)) continue;
    for (const t of sentences(x.text)) {
      const of = /\byou count as a member of the (\w+) order\b/i.exec(t);
      if (of) member(orderId(of[1]));
      // Spore's familiar: the plant ability's needs (records/familiar_ability).
      else if (!/ is a variant of the \w+ order\.$/.test(t) && !(id === 'spore' && t === 'Your familiar must be a fungus leshy.')) say(`"${t}" Not on the sheet`);
    }
  }
  const missing = [];
  const skill = entryId(String(parts.skill?.text ?? '').trim());
  if (Object.hasOwn(SKILL_ATTRIBUTES, skill)) effects.push(rankUp(`skills.${skill}`, 1), { target: `skills.class_trains.${skill}`, value: 1 }, { target: `class.druid.trains.${skill}`, value: 1 });
  else missing.push('skill');
  const feat = link(parts.feat, 'Feats');
  if (feat && Object.hasOwn(ORDER_FEATS, feat.aonid)) grants.push({ id: 'feat', level: 1, ref: ORDER_FEATS[feat.aonid], feat_kind: 'class' });
  else missing.push('druid feat');
  const spell = link(parts.spell, 'Spells');
  if (spell) effects.push({ target: 'spells.focus', op: 'add', entry: { id: `druid:${entryId(spell.name)}`, name: spell.name.toLowerCase(), aonid: spell.aonid, class: 'druid', block: 'Druid Order Spells' } });
  else missing.push('order spell');
  const anathema = String(parts.anathema?.text ?? '').trim();
  if (anathema) effects.push({ target: 'abilities.automatic', op: 'add', entry: { id: `${id}_order_anathema`, name: `Anathema (${published.name} Order)`, text: anathema } });
  else missing.push('anathema');
  if (missing.length) say(`its ${missing.join(', ')} can't be read. Not on the sheet`);
  // Legacy: the pool is one Focus Point for each focus spell now, so this has no number of its own.
  const more = /\byou increase the number of Focus Points in your focus pool by 1\b/.exec(text);
  if (more) say(`"${more[0]}" isn't added: your pool has a point for each focus spell you know`);
  // Your own order, for Order Explorer, which takes another.
  effects.push({ target: `druid.own_order.${id}`, value: 1 });
  return { nodes: { 'druid.orders': { list: true }, [`druid.own_order.${id}`]: { base: 0 } }, effects, choices: [], grants, not_encoded };
}
// A subclass whose rules are read from print.
const subclassRules = (published) => schoolRules(published) ?? patronRules(published) ?? orderRules(published);

// A deity from print (fc82.54), picked on a class's Deity feature: its sanctification, divine skill, favored weapon and
// anathema, on nodes any class with a deity reads (deity.trains.<skill>, rank.weapons.favored), and its granted spells,
// font and domains, on lists (deity.spells, deity.font, deity.domains, deity.alternate_domains). An animal's natural attack ("jaws") links to the Fist, so a weapon goes by its
// printed name, and an unarmed one's Strike may be named either way (jaw, jaws). Printed names a weapon no longer has:
const FAVORED_AS = { light_crossbow: 'crossbow', heavy_mace: 'mace' };
// The font's spell, remastered: every deity links to the legacy one.
const FONTS = Object.fromEntries([['heal', 1554], ['harm', 1552]].map(([id, aonid]) => [id, { target: 'deity.font', op: 'add', entry: { id, name: id, aonid } }]));
const FISTS = [1, 356]; // the Fist's AoN ids, Core Rulebook and Player Core
const ATONE = 'If you gain the opposing trait in some way, you lose the previous trait until you complete an atone ritual.';
const BENEFITS = { cleric_spells: 'granted spells', divine_font: 'divine font', divine_skill: 'divine skill', domains: 'domains', favored_weapon: 'favored weapon', divine_sanctification: 'divine sanctification' };
function deityRules(published) {
  const d = published.deity;
  const b = d.devotee_benefits ?? {};
  const [effects, choices, not_encoded, breaks] = [[], [], [], []];
  const absent = Object.keys(BENEFITS).filter((k) => (k === 'divine_sanctification' ? !b[k] : !list(b[k]).length));
  // No spells, font, domains or weapon: a philosophy or Atheism, which gives a cleric nothing to be one with.
  const none = ['cleric_spells', 'divine_font', 'domains', 'favored_weapon'].every((k) => absent.includes(k));
  if (none) breaks.push({ id: 'no-benefits', node: 'rank.weapons.favored', text: `${published.name} prints no granted spells, divine font, domains or favored weapon` });
  else if (absent.length) not_encoded.push(`${published.name}: it prints no ${absent.map((k) => BENEFITS[k]).join(', ')}`);
  if (typeof b.special === 'string') not_encoded.push(`${published.name}: "${b.special}" Not checked`);

  const holy = b.divine_sanctification;
  const allowed = list(holy?.options).filter((o) => o === 'holy' || o === 'unholy');
  const sanctify = (o) => [add('traits', o === 'holy' ? 'Holy' : 'Unholy'), { target: 'abilities.automatic', op: 'add', entry: { id: 'sanctification', name: 'Sanctification', text: ATONE } }];
  if (holy?.choice === 'must' && allowed.length === 1) effects.push(...sanctify(allowed[0]));
  else if (allowed.length) choices.push({ id: 'sanctification', level: 1, ...(holy.choice === 'must' ? {} : { optional: true }), options: allowed.map((o) => ({ id: o, effects: sanctify(o) })) });
  if (typeof holy?.note === 'string') not_encoded.push(`${published.name}: its divine sanctification: "${holy.note}"`); // a legacy deity prints none

  // One skill; a deity that lists two (Shelyn) gives a pick of one.
  const isSkill = (x) => Object.hasOwn(SKILL_ATTRIBUTES, entryId(x?.name ?? ''));
  const unknown = list(b.divine_skill).filter((x) => !isSkill(x));
  if (unknown.length) not_encoded.push(`${published.name}: divine skill ${unknown.map((x) => x?.name).join(', ')}: ask your GM which. Not on the sheet`);
  const known = list(b.divine_skill).filter(isSkill).map((x) => entryId(x.name));
  const trains = (x) => [rankUp(`skills.${x}`, 1), { target: `deity.trains.${x}`, value: 1 }];
  if (known.length === 1 && !unknown.length) effects.push(...trains(known[0]));
  else if (known.length) choices.push({ id: 'divine-skill', level: 1, options: known, effects: trains('{pick}') });

  // Lists of what it offers, by name; a font of one spell is yours at once, two are the class's choice.
  const named = (key) => list(b[key]).map((x) => x?.spell ?? x).filter((x) => typeof x?.name === 'string' && x.name.trim());
  const onto = (target, x, id) => effects.push({ target, op: 'add', entry: { id, name: x.name, ...(Number.isInteger(x.aonid) ? { aonid: x.aonid } : {}) } });
  for (const x of named('cleric_spells')) onto('deity.spells', x, spellId(x.name));
  for (const x of named('domains')) onto('deity.domains', x, entryId(x.name));
  for (const x of named('alternate_domains')) onto('deity.alternate_domains', x, entryId(x.name));
  const fonts = [...new Set(named('divine_font').map((x) => entryId(x.name)))].filter((x) => Object.hasOwn(FONTS, x));
  if (fonts.length === 1) effects.push(FONTS[fonts[0]]);
  else if (fonts.length) effects.push({ target: 'deity.font_choices', value: 1 });

  const weapons = list(b.favored_weapon).filter((x) => typeof x?.name === 'string');
  if (weapons.length) effects.push(rankUp('weapons.favored', 1));
  for (const w of weapons) {
    const id = entryId(w.name);
    const unarmed = FISTS.includes(w.aonid);
    const ids = unarmed ? [id, id.endsWith('s') ? id.slice(0, -1) : `${id}s`] : [Object.hasOwn(FAVORED_AS, id) ? FAVORED_AS[id] : id];
    effects.push(...ids.flatMap((weapon) => [{ target: 'strikes.*.*.rank', from: 'rank.weapons.favored', bonus_type: 'strike_rank', where: { weapon } },
      { target: 'strikes.*.*.critical_specialization', from: 'favored.critical', bonus_type: 'critical_specialization', where: { weapon } },
      // Deadly Simplicity's bigger die: a simple weapon or an unarmed attack only.
      { target: 'strikes.*.*.damage.0.die', from: 'favored.die_step', where: { weapon, category: unarmed ? 'unarmed' : 'simple' } }]));
    // Whether one is simple or unarmed: the deity prints no category, so the host's weapons list gives it.
    effects.push({ target: 'favored.simple', value: 1, ...(unarmed ? {} : { if_listed: { list: 'weapons', id: ids[0], category: ['simple', 'unarmed'] } }) });
  }
  if (weapons.length > 1) not_encoded.push(`${published.name}: print names two favored weapons (${weapons.map((w) => w.name).join(', ')}); both count here. Ask your GM if both do`);
  if (typeof b.favored_weapon_note === 'string') not_encoded.push(`${published.name}: "${b.favored_weapon_note}". Not checked`);
  if (typeof d.anathema === 'string' && d.anathema.trim() && d.anathema.trim().toLowerCase() !== 'none') effects.push({ target: 'abilities.automatic', op: 'add', entry: { id: 'anathema', name: 'Anathema', text: d.anathema.trim() } });
  return { nodes: {}, effects, choices, not_encoded, breaks };
}

// A domain (fc82.54), picked by Domain Initiate: its initial spell is a focus spell. The advanced one is a feat's.
// ponytail: always the cleric's; give the choice's class once a Champion can pick one.
function domainRules(published) {
  const x = published.domain.domain_spell;
  const ok = typeof x?.name === 'string' && Number.isInteger(x.aonid);
  return { nodes: {}, choices: [], effects: ok ? [{ target: 'spells.focus', op: 'add', entry: { id: `cleric:${entryId(x.name)}`, name: x.name.toLowerCase(), aonid: x.aonid, class: 'cleric', block: 'Cleric Domain Spells' } }] : [],
    not_encoded: ok ? [] : [`${published.name}: it prints no domain spell with a link. Not on the sheet`] };
}

// The rules an ancestry's printed fields give (doc 14 §6, fc82.6), so its overlay never repeats a number: Hit Points
// (or Hit Points by size, through the size choice), Speeds, its boosts and flaws with Player Core's alternate boosts
// and voluntary flaws (p. 24), its additional languages, its size choice, and its name as ancestry.trait.
function printedRules(published) {
  if (published?.stat_block?.subtype === 'armor') return armorRules(published);
  if (published?.stat_block?.subtype === 'shield') return shieldRules(published);
  if (published?.background !== null && typeof published?.background === 'object' && !Array.isArray(published.background)) return backgroundRules(published);
  if (published?.class !== null && typeof published?.class === 'object' && !Array.isArray(published.class)) return classRules(published);
  if (published?.deity !== null && typeof published?.deity === 'object' && !Array.isArray(published.deity)) return deityRules(published);
  if (published?.type === 'domain' && published.domain !== null && typeof published.domain === 'object') return domainRules(published);
  const subclass = subclassRules(published);
  if (subclass) return subclass;
  const a = published?.ancestry;
  if (a === null || typeof a !== 'object') return { nodes: {}, effects: [], choices: [], not_encoded: [] };
  const nodes = {};
  const effects = [];
  const choices = [];
  if (typeof published.name === 'string') {
    nodes['ancestry.trait'] = { base: 0, data: { value: entryId(published.name) } };
    effects.push(add('ancestry.feat_traits', published.name));
  }
  if (Number.isFinite(a.hit_points)) effects.push({ target: 'hp_max', value: a.hit_points });
  for (const m of list(a.speed?.movement)) {
    if (Number.isFinite(m?.value) && typeof m.movement_type === 'string') effects.push({ target: m.movement_type === 'walk' ? 'speed' : `speed.${m.movement_type}`, value: m.value, bonus_type: 'speed' });
  }

  // Boosts (Player Core p. 19, 24): the printed boosts and flaws read nodes that the alternate pick moves, so its two
  // free boosts replace them with no record of their own.
  const fixed = list(a.attribute_boosts?.attributes).map(attribute).filter(Boolean);
  const flaws = list(a.attribute_flaws).map(attribute).filter(Boolean);
  const free = Number.isInteger(a.attribute_boosts?.free) ? a.attribute_boosts.free : 0;
  Object.assign(nodes, { 'ancestry.boosts.fixed': { base: 1 }, 'ancestry.boosts.flaw': { base: -1 }, 'ancestry.boosts.free': { base: free }, 'ancestry.boosts.alternate': { base: 0 } });
  effects.push(...fixed.map((t) => ({ target: `boosts.${t}`, from: 'ancestry.boosts.fixed' })), ...flaws.map((t) => ({ target: `boosts.${t}`, from: 'ancestry.boosts.flaw' })));
  choices.push(
    // A free boost goes to an attribute the ancestry doesn't already boost (one source's boosts differ, p. 19).
    { id: 'boosts', level: 1, count: { node: 'ancestry.boosts.free' }, distinct: true, options: ATTRIBUTES.filter((t) => !fixed.includes(t)), effects: [boost('{pick}', 1)] },
    { id: 'alternate', level: 1, optional: true, options: ['alternate'], effects: [
      { target: 'ancestry.boosts.fixed', value: -1 }, { target: 'ancestry.boosts.flaw', value: 1 },
      { target: 'ancestry.boosts.free', value: -free }, { target: 'ancestry.boosts.alternate', value: 2 }] },
    { id: 'alternate_boosts', level: 1, count: { node: 'ancestry.boosts.alternate' }, distinct: true, options: ATTRIBUTES, effects: [boost('{pick}', 1)] },
    // "You can't apply more than one flaw to any single attribute modifier" (p. 24): a printed flaw's attribute is an
    // option only while the alternate boosts have taken that flaw away (ancestry.boosts.flaw 0).
    { id: 'voluntary_flaws', level: 1, optional: true, count: ATTRIBUTES.length, distinct: true,
      options: ATTRIBUTES.map((t) => (flaws.includes(t) ? { id: t, when: { node: 'ancestry.boosts.flaw', min: 0 } } : t)), effects: [boost('{pick}', -1)] },
  );

  // Additional languages (p. 89): Intelligence plus the printed base, at least the base, from the printed choices and
  // the common languages; any other needs access, so it applies and is marked for the GM.
  const extra = a.languages?.additional;
  if (Number.isInteger(extra?.base)) {
    const printed = list(extra.choices).map((c) => c?.name).filter((n) => typeof n === 'string').map(entryId);
    choices.push({ id: 'languages', level: 1, at: '/stat_block/statistics/languages', count: { node: 'attributes.int', plus: extra.base, min: extra.base },
      distinct: true, from: { list: 'languages' }, options: [...new Set([...printed, ...COMMON_LANGUAGES])], access: true,
      effects: [{ target: 'languages', op: 'add', entry: { id: '{pick}' } }] });
  }

  // Size (Devon, #98): several printed sizes are a choice. Hit Points by size go through it: a node per size, 0 for
  // the sizes print doesn't give (fc82.3).
  const sizes = list(a.sizes).filter((s) => typeof s === 'string').map((s) => s.toLowerCase());
  if (sizes.length > 1) {
    const bySize = list(a.hit_points_by_size);
    if (bySize.length) {
      for (const s of ['tiny', 'small', 'medium', 'large', 'huge', 'gargantuan']) nodes[`ancestry.{app}.hp.${s}`] = { base: 0 };
      for (const r of bySize) for (const s of list(r?.sizes)) if (Number.isFinite(r.hit_points)) nodes[`ancestry.{app}.hp.${String(s).toLowerCase()}`] = { base: r.hit_points };
    }
    choices.push({ id: 'size', level: 1, at: SIZE_AT, options: sizes, ...(bySize.length ? { effects: [{ target: 'hp_max', from: 'ancestry.{app}.hp.{pick}' }] } : {}) });
  }
  return { nodes, effects, choices, not_encoded: [] };
}

const RANK = { trained: 1, expert: 2, master: 3, legendary: 4 };
// A class's printed proficiencies by their words (fc82.7); anything else is not_encoded, never a throw (labs.md §6).
const PROFICIENCY_TARGETS = {
  perception: ['perception'], fortitude: ['saves.fortitude'], reflex: ['saves.reflex'], will: ['saves.will'],
  'all armor': ['armor.light', 'armor.medium', 'armor.heavy'], 'light armor': ['armor.light'], 'medium armor': ['armor.medium'],
  'heavy armor': ['armor.heavy'], 'unarmored defense': ['armor.unarmored'],
  'simple weapons': ['weapons.simple'], 'martial weapons': ['weapons.martial'], 'advanced weapons': ['weapons.advanced'], 'unarmed attacks': ['weapons.unarmed'],
};
// Every class prints it under Skill Increases: a master in a skill from 7th level, legendary from 15th (fc82.48).
const INCREASE_LEVELS = { 3: 7, 4: 15 };
// Features every class lists that the root or the class's slots already give.
const GIVEN = new Set(['ancestry and background', 'attribute boosts', 'initial proficiencies', 'ancestry feat', 'skill feat', 'general feat', 'skill increase']);
const feat = (id, level, traits, kind) => ({ id, level, feat_kind: kind, from: { type: 'feat', traits, level: { max: level } } });
const rankUp = (n, value) => ({ target: `rank.${n}`, op: 'rank', value });

// A class's spellcasting from print (fc82.42): the rank of its spell attack and DC (one node, as every class raises both
// together), the two numbers from its casting attribute, and its cantrips and slots, each row's change from the row above
// (a Magus loses its low slots). By proficiencies.spells, not the table: a Champion casts and has none. The rank node's
// data has the tradition and type (prepared or spontaneous) where print gives one for the whole class.
const SLOT_RANKS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '10'];
function spellRules(c, cls) {
  const [nodes, effects, not_encoded] = [{}, [], []];
  const printed = list(c.proficiencies?.spells);
  const rows = list(c.spell_slots?.rows).filter((r) => r && typeof r === 'object');
  if (!printed.length && !rows.length) return { nodes, effects, not_encoded };
  const n = `spellcasting.${cls}`;
  const ranks = [...new Set(printed.map((e) => String(e?.rank ?? '').toLowerCase()))];
  // "3", "—", or either with footnote marks ("2*", "1* †"). Any other cell ("2+1", the Animist's two kinds of slot) leaves
  // the whole table quoted: some of its slots would read as all of them.
  const cell = (v) => /^(\d+|—|)[*†\s]*$/.exec(String(v ?? '').trim());
  // So does a row with no whole-number level.
  const odd = [...new Set(rows.flatMap((r) => [...[r.cantrips, ...SLOT_RANKS.map((k) => r.slots?.[k])].filter((v) => !cell(v)), ...(Number.isInteger(r.level) && r.level >= 1 ? [] : [`level ${r.level}`])]))];
  // Every text of the class's features, a line each: the printed sentences below are in one of them.
  const texts = [];
  JSON.stringify(list(c.features), (k, v) => { if (k === 'text' && typeof v === 'string') texts.push(v); return v; });
  const text = texts.join('\n');
  if (ranks.length === 1 && RANK[ranks[0]]) {
    const tradition = [...new Set([...printed.map((e) => /^(\w+) spell/i.exec(e.name ?? '')?.[1]), ...[...text.matchAll(/spells of the (\w+) tradition|\bspells are (\w+) spells/gi)].map((m) => m[1] ?? m[2])]
      .map((t) => t?.toLowerCase()).filter((t) => TRADITIONS.includes(t)))];
    const type = !rows.length || odd.length ? undefined : list(c.features).some((f) => f?.name === 'Spell Repertoire') ? 'spontaneous' : 'prepared';
    nodes[`rank.${n}`] = { base: 0, data: { fold: 'rank', ...(tradition.length === 1 ? { tradition: tradition[0] } : {}), ...(type ? { type } : {}) } };
    effects.push(rankUp(n, RANK[ranks[0]]), { target: 'spells.innate_rank', from: `rank.${n}`, bonus_type: 'spell_rank' });
    // "your spell attack modifier and spell DC use your Intelligence modifier", or a Champion's "Your spellcasting attribute is Charisma".
    const said = /spell attack (?:rolls?|modifiers?) and (?:your )?spell DCs? use your (\w+) modifier/i.exec(text) ?? /spellcasting (?:ability|attribute) is (\w+)/i.exec(text);
    const by = attribute(said?.[1]);
    if (by) {
      nodes[`${n}.attack`] = { base: 0, data: { attribute: by, ...(tradition.length === 1 ? { tradition: tradition[0] } : {}) } }; // tradition: for Vindication's where
      nodes[`${n}.dc`] = { base: 10, data: { attribute: by } };
      for (const x of ['attack', 'dc']) effects.push({ target: `${n}.${x}`, from: `attributes.${by}`, bonus_type: 'ability' }, { target: `${n}.${x}`, compute: PROFICIENCY, args: { rank: `rank.${n}` } });
    } else {
      const quote = /[^.\n]*spell attack[^.\n]*spell DCs?[^.\n]*\buse\b[^.\n]*\./i.exec(text)?.[0].trim();
      not_encoded.push(`Spell attack and spell DC: ${quote ? `"${quote}"` : 'their attribute isn\'t printed.'} Not on the sheet`);
    }
  } else not_encoded.push(`Spell attack and spell DC: ${ranks.length ? ranks.join(', ') : 'their proficiency isn\'t printed'}. Not on the sheet`);

  if (!rows.length) return { nodes, effects, not_encoded };
  const footnote = typeof c.spell_slots.footnote === 'string' ? c.spell_slots.footnote.trim() : '';
  if (odd.length) {
    not_encoded.push(`Spell slots: ${odd.map((v) => `"${v}"`).join(', ')} in the class's table can't be read, so its cantrips and slots aren't on the sheet.${footnote ? ` "${footnote}"` : ''}`);
    return { nodes, effects, not_encoded };
  }
  const number = (v) => Number(cell(v)[1]) || 0;
  for (const [node, at] of [[`${n}.cantrips`, (r) => r.cantrips], ...SLOT_RANKS.map((k) => [`${n}.slots.${k}`, (r) => r.slots?.[k]])]) {
    nodes[node] = { base: 0 };
    let had = 0;
    for (const r of [...rows].sort((a, b) => a.level - b.level)) {
      const now = number(at(r));
      if (now !== had) effects.push({ target: node, value: now - had, level: r.level });
      had = now;
    }
  }
  if (footnote) not_encoded.push(`Spell slots: "${footnote}"`);
  return { nodes, effects, not_encoded };
}

// The rules a class's printed fields give (doc 14 §6, fc82.7): its Hit Points, key attribute, initial proficiencies,
// class skills, and its feat and skill-increase slots at every level. Its other named features are the overlay's to
// grant: `features` lists them (with their levels) for a test to check. What it can't read goes to not_encoded.
function classRules(published) {
  const c = published.class;
  if (typeof published.name !== 'string' || !published.name) return { nodes: {}, effects: [], choices: [], not_encoded: ['A class with no name'], features: [] };
  const cls = entryId(published.name);
  const nodes = { 'class.trait': { base: 0, data: { value: cls } } };
  const effects = [];
  const choices = [];
  const not_encoded = [];
  if (Number.isFinite(c.hit_points?.value)) effects.push({ target: 'hp_max', compute: CLASS_HP, args: { hp: c.hit_points.value } });

  // Key attribute: one is fixed, several a choice; or_other (the Rogue's racket) is the overlay's.
  const keys = list(c.key_attribute?.attributes).map(attribute).filter(Boolean);
  const keyEffects = (t) => [boost(t, 1), { target: 'class_dc', from: `attributes.${t}`, bonus_type: 'ability' }, { target: `key_attribute.${t}`, value: 1 }];
  if (c.key_attribute?.or_other || !keys.length) not_encoded.push(`Key attribute: ${c.key_attribute?.text ?? 'not printed'}`);
  else if (keys.length === 1) effects.push(...keyEffects(keys[0]));
  else choices.push({ id: 'key-attribute', level: 1, options: keys, effects: keyEffects('{pick}') });
  // "Dexterity or an option from rogue's racket": the printed ones, and any other while class.<slug>.key.<attribute> is
  // above 0, which the subclass sets (fc82.41). The line above stays until an overlay says it encodes it.
  if (c.key_attribute?.or_other && keys.length) {
    for (const t of ATTRIBUTES.filter((x) => !keys.includes(x))) nodes[`class.${cls}.key.${t}`] = { base: 0 };
    choices.push({ id: 'key-attribute', level: 1, options: ATTRIBUTES.map((t) => (keys.includes(t) ? t : { id: t, when: { node: `class.${cls}.key.${t}`, min: 1 } })), effects: keyEffects('{pick}'),
      ...(typeof c.key_attribute.text === 'string' ? { text: c.key_attribute.text } : {}) });
  }

  const p = c.proficiencies ?? {};
  for (const group of ['perception', 'saving_throws', 'class_dc', 'defenses', 'attacks']) {
    for (const e of list(p[group])) {
      const name = String(e?.name ?? '').toLowerCase();
      const rank = RANK[String(e?.rank ?? '').toLowerCase()];
      const targets = group === 'class_dc' && /class dc$/.test(name) ? ['class_dc'] : PROFICIENCY_TARGETS[name];
      if (String(e?.rank ?? '').toLowerCase() === 'untrained' && targets) continue; // the default
      if (rank && targets) effects.push(...targets.map((t) => rankUp(t, rank)));
      else not_encoded.push(`${e?.rank ?? ''} in ${e?.name ?? ''}`.trim());
    }
  }
  // Skills by their words: "your choice of X or Y" is a choice, a plain skill name a fixed rank. Each sets
  // skills.class_trains.<skill>, shared by every class (Elven Lore reads it), and class.<slug>.trains.<skill>, this class's
  // own, so a skill trained before the class gives another pick (fc82.38). A subclass that trains a skill sets both.
  for (const s of Object.keys(SKILL_ATTRIBUTES)) nodes[`class.${cls}.trains.${s}`] = { base: 0 };
  const trains = (s) => [{ target: `skills.class_trains.${s}`, value: 1 }, { target: `class.${cls}.trains.${s}`, value: 1 }];
  let n = 0;
  for (const e of list(p.skills)) {
    const name = String(e?.name ?? '').toLowerCase();
    const rank = RANK[String(e?.rank ?? '').toLowerCase()];
    const either = name.match(/^your choice of ([a-z]+) or ([a-z]+)$/);
    if (rank && either && either.slice(1).every((s) => s in SKILL_ATTRIBUTES)) {
      choices.push({ id: n++ ? `class-skill-${n}` : 'class-skill', level: 1, options: either.slice(1), effects: [rankUp('skills.{pick}', rank), ...trains('{pick}')] });
    } else if (rank && name in SKILL_ATTRIBUTES) effects.push(rankUp(`skills.${name}`, rank), ...trains(name));
    else if (!(Number.isInteger(p.additional_skills) && /^a number of (additional )?skills equal to/.test(name))) not_encoded.push(`${e?.rank ?? ''} in ${e?.name ?? ''}`.trim());
  }
  if (Number.isInteger(p.additional_skills)) {
    // Intelligence plus the class's number, at least 0, plus one per skill the class trains that was already trained.
    nodes['class.{app}.skill_slots'] = { base: 0 };
    effects.push({ target: 'class.{app}.skill_slots', compute: SKILL_SLOTS, args: { min: 0, plus: p.additional_skills, trains: `class.${cls}.trains`, skills: Object.keys(SKILL_ATTRIBUTES) } });
    choices.push({ id: 'skills', level: 1, count: { node: 'class.{app}.skill_slots' }, distinct: true, from: { list: 'skills' }, new: 'skill',
      text: "If your class would make you trained in a skill you're already trained in (typically due to your background), you can select another skill to become trained in. (Player Core p. 92)",
      effects: [rankUp('skills.{pick}', 1)] });
  }

  const spells = spellRules(c, cls);
  Object.assign(nodes, spells.nodes);
  effects.push(...spells.effects);
  not_encoded.push(...spells.not_encoded);

  // Slots at every level print gives (Player Core p. 37's table, the class's advancement).
  const features = [];
  for (const { level, features: names } of list(c.advancement?.levels).filter((e) => e && typeof e === 'object')) {
    for (const raw of list(names)) {
      const f = String(raw).toLowerCase();
      if (f === `${published.name.toLowerCase()} feat`) choices.push(feat(`${cls}-feat-${level}`, level, [cls], 'class'));
      else if (f === 'skill feat') choices.push(feat(`skill-feat-${level}`, level, ['skill'], 'skill'));
      else if (f === 'general feat') choices.push(feat(`general-feat-${level}`, level, ['general'], 'general'));
      else if (f === 'skill increase') choices.push({ id: `skill-increase-${level}`, level, from: { list: 'skills' }, new: 'skill', rank_levels: INCREASE_LEVELS, effects: [{ target: 'rank.skills.{pick}', op: 'increase' }] });
      // "2nd-rank spells" is the slot table's.
      else if (/^\d+(?:st|nd|rd|th)-(?:rank|level) spells$/.test(f) && list(c.spell_slots?.rows).length) continue;
      else if (!GIVEN.has(f)) features.push({ level, name: String(raw) });
    }
  }
  return { nodes, effects, choices, not_encoded, features };
}

// The overlay's own effects come first, so a mark's effect index into them stays right. An overlay that adds an entry
// the published record already gives that list is a mistake.
// The record's own fields come from print: its id (the entry id, the primary key, which survives a corrected book or page; else the game id), name, type, level and trait ids (as filters
// read them, rarity kept). A feat keeps its level and traits under feat, an ancestry under ancestry, an item under
// stat_block. The overlay's own fields win; null or no overlay is a record with no rules (§6).
// The grade an equip names (fc82.34, 521-Architect): the variant's exact printed name ("Alchemist's Fire (Moderate)"),
// passed on the ref; the gear entry and Strike take its name. An unknown one makes the step wait (waits). A bomb's grade
// is read into a ranged weapon mode (pf2e/bombs.js); several grades and none named: no Strike, and a line to choose.
function graded(published, variant) {
  const names = (published?.stat_block?.variants ?? []).map((v) => v?.name).filter((x) => typeof x === 'string');
  if (variant !== undefined && !names.includes(variant)) return { json: published, waits: `${published?.name} has no grade ${JSON.stringify(variant)}` };
  const named = variant !== undefined ? { ...published, name: variant } : published;
  if (!isBomb(published)) return { json: named };
  const g = bombVariant(published, variant);
  if (g.choose) return { json: named, repeatable: true, not_encoded: [`Choose a grade (${g.choose.join(', ')}): no Strike until one is named`] };
  // A bomb that prints its own use, "can be thrown up to 30 feet" then a save in a burst (Blindpepper Bomb), has no attack
  // roll and no range increment: no Strike, the sentence quoted (521-Architect, fc82.34).
  const own = /[^.]*\bthrown up to \d+ feet[^.]*\./i.exec(`${g.variant.text ?? ''} ${published.stat_block.text ?? ''}`);
  if (own) return { json: named, repeatable: true, not_encoded: [`${g.variant.name ?? published.name}: "${own[0].trim()}" No attack roll, so no Strike`] };
  const { mode, not_encoded } = bombMode(published, g.variant);
  const sb = published.stat_block;
  return {
    json: { ...published, name: g.variant.name ?? published.name, stat_block: { ...sb, statistics: { ...sb.statistics, category: 'Martial' }, offense: { ...sb.offense, weapon_modes: [mode] } } },
    // Bombs are consumables: two grades, or two of one, are both carried.
    repeatable: true, strikes: { ranged: { mode: 'ranged' } }, not_encoded,
  };
}

// A feat printed as one you can take more than once (fc82.39; 185 of 7,838 in pfsrd2-data). The 6 other "this feat
// again" sentences are about using it again, and "You gain the Multilingual skill feat twice" grants another feat.
// A printed limit is a number: "a second time" or "twice" 2, "a third time" 3, "up to five times" 5. A level the
// later copies need ("a second time if you're 14th level or higher") isn't read.
const REPEATABLE = /\byou can (?:select|take|choose) this (?:ancestry )?feat (?:more than once|multiple times|again|a second time|twice|up to (\w+) times)\b|\b(?:if|when) you (?:select|take|choose) this feat (?:again|more than once|multiple times)\b|\beach time you (?:select|take|choose) this feat\b/i;
const TIMES = { two: 2, three: 3, four: 4, five: 5 };
const repeatable = (text) => {
  const m = REPEATABLE.exec(text);
  if (!m) return undefined;
  if (m[1]) return TIMES[m[1].toLowerCase()] ?? true;
  if (/this (?:ancestry )?feat (?:a second time|twice)/i.test(m[0])) return /\ba third time\b/i.test(text) ? 3 : 2;
  return true;
};

function mergeOverlay(published, overlay, { variant } = {}) {
  if (overlay == null && published?.type === 'spell' && published.spell) return spellRecord(published);
  // A published feat or heritage with no overlay and not reviewed as needing nothing says so (fc82.39), so a sheet
  // never looks complete when it isn't.
  const unread = overlay == null && !subclassRules(published) && ['feat', 'heritage', 'subclass'].includes(published?.type) && !NO_RULES.some((r) => r.entry_id === published?.['entry-id']);
  overlay ??= {};
  const grade = graded(published, variant);
  const armed = shieldAttacks(grade.json);
  published = armed?.json ?? grade.json;
  const body = published?.[published?.type] ?? published?.stat_block;
  const traits = (Array.isArray(body?.traits) ? body.traits : []).map((t) => t?.name).filter((n) => typeof n === 'string' && n !== '').map(entryId);
  const own = {
    ...((published?.['entry-id'] ?? published?.['game-id']) !== undefined ? { id: published['entry-id'] ?? published['game-id'] } : {}),
    ...(typeof published?.name === 'string' ? { name: published.name } : {}),
    ...(typeof published?.type === 'string' ? { type: published.type } : {}),
    ...(Number.isInteger(body?.level) ? { level: body.level } : {}),
    ...(traits.length ? { traits } : {}),
    // A heritage's ancestry, by name (fc82.6): the remastered and legacy Elf are different records.
    ...(typeof published?.heritage?.ancestry?.name === 'string' ? { ancestry: entryId(published.heritage.ancestry.name) } : {}),
    // A domain's entry has the id its deity's list gives it, its name (fc82.54).
    ...(published?.type === 'domain' && typeof published.name === 'string' ? { entry: { id: entryId(published.name), name: published.name } } : {}),
    // A subclass's class and kind, for a choice's filter (fc82.41): rogue, racket.
    ...(published?.type === 'subclass' ? Object.fromEntries(['class', 'kind'].filter((k) => typeof body?.[k] === 'string').map((k) => [k, entryId(body[k])])) : {}),
    ...((r) => (r ? { repeatable: r } : {}))(published?.type === 'feat' ? repeatable(JSON.stringify(body ?? null)) : undefined),
  };
  overlay = { ...own, ...overlay };
  const given = publishedEffects(published);
  const keys = new Set(given.map((e) => `${e.target}\u0000${e.entry.id}`));
  const again = (overlay.effects ?? []).find((e) => e?.entry && keys.has(`${e.target}\u0000${e.entry.id}`));
  if (again) throw new Error(`${overlay.id}: the overlay adds ${again.entry.id} to ${again.target}, which the published record gives`);
  const rules = printedRules(published);
  // A DC that's "your class DC or spell DC, whichever is higher", or "the higher of", or "class DC or your spell DC"
  // (about 200 records in pfsrd2-data), has no node yet (fc82.32).
  if (/class DC or (?:your )?spell DC/i.test(JSON.stringify(published ?? null))) rules.not_encoded.push('A DC of your class DC or spell DC, whichever is higher: not on the sheet');
  // A named class feature print lists ("sneak attack 2d6" is sneak attack's) and the overlay doesn't grant is not_encoded, so nothing goes missing silently.
  const granted = new Set((overlay.grants ?? []).map((g) => g?.feature));
  for (const f of rules.features ?? []) if (!granted.has(f.name.toLowerCase().replace(/ \d+d\d+$/, ''))) rules.not_encoded.push(`${f.name} (level ${f.level})`);
  // encodes: lines print leaves unread that the overlay's own rules cover (fc82.41: the Rogue's racket gives its key attribute
  // and skills).
  if (overlay.encodes) rules.not_encoded = rules.not_encoded.filter((line) => !overlay.encodes.includes(line));
  // An overlay that lists Strikes and writes none of their nodes gets them from the printed mode (fc82.6: the Fist).
  // A published weapon whose overlay lists none gets its Strikes from print (fc82.33); an overlay's own win whole.
  const strikes = overlay.strikes ?? grade.strikes ?? armed?.strikes ?? (published?.type === 'weapon' ? defaultStrikes(published) : undefined);
  rules.not_encoded.push(...(grade.not_encoded ?? []), ...(armed?.not_encoded ?? []));
  if (unread) rules.not_encoded.push(`${published.name ?? 'This record'}: its rules aren't read yet`);
  let built;
  if (strikes && !Object.keys(overlay.nodes ?? {}).some((k) => k.startsWith('strikes.'))) {
    const strike = strikeRules(published, strikes);
    built = strike.strikes;
    Object.assign(rules.nodes, strike.nodes);
    rules.effects.push(...strike.effects);
    rules.not_encoded.push(...strike.not_encoded);
    rules.damage = strike.damage;
  }
  for (const [kind, ids] of [['node', Object.keys(rules.nodes)], ['choice', rules.choices.map((c) => c.id)]]) {
    const mine = kind === 'node' ? Object.keys(overlay.nodes ?? {}) : (overlay.choices ?? []).map((c) => c?.id);
    const both = ids.find((id) => mine.includes(id));
    if (both) throw new Error(`${overlay.id}: the overlay declares ${kind} ${both}, which the published record gives`);
  }
  // The Strikes built replace the listed ones: one whose mode prints no damage is never listed (review of #153).
  const { strikes: _listed, encodes: _encodes, ...rest } = overlay;
  return {
    ...rest, json: published,
    ...(grade.waits ? { waits: grade.waits } : {}), ...(grade.repeatable && rest.repeatable === undefined ? { repeatable: true } : {}),
    ...(built ? (Object.keys(built).length ? { strikes: built } : {}) : overlay.strikes ? { strikes: overlay.strikes } : {}),
    ...(Object.keys(rules.nodes).length ? { nodes: { ...rules.nodes, ...overlay.nodes } } : {}),
    ...(rules.damage ? { damage: { ...rules.damage, ...overlay.damage } } : {}),
    effects: [...(overlay.effects ?? []), ...given, ...rules.effects],
    ...(rules.choices.length ? { choices: [...rules.choices, ...(overlay.choices ?? [])] } : {}),
    // Grants from print (a shield's Shield Bash, fc82.35) after the overlay's; one the overlay grants already, by id, isn't added.
    ...(rules.grants?.length ? { grants: [...(overlay.grants ?? []), ...rules.grants.filter((g) => !(overlay.grants ?? []).some((o) => o?.id === g.id))] } : {}),
    ...(rules.not_encoded.length ? { not_encoded: [...(overlay.not_encoded ?? []), ...rules.not_encoded] } : {}),
    // Rule breaks the printed record carries (fc82.28): { id, node, text }, each an off_book mark on its own node.
    ...(rules.breaks?.length ? { breaks: [...(overlay.breaks ?? []), ...rules.breaks] } : {}),
  };
}

// Every record of our own a host can offer a player (doc 14 §6), for it to filter as it filters the data API's records:
// its ref (format 0.1's shipped ref, which a pick saves) and the fields a filter reads. The rules root isn't one.
function shippedRecords() {
  return OVERLAYS.filter((o) => o.id && !o.entry_id && !['rule', 'familiar'].includes(o.type)).map((o) => {
    const src = o.json?.sources?.[0];
    const { book, page } = src ? { book: src.name, page: src.page } : (o.source ?? o.class ?? {});
    const name = o.name ?? o.json?.name;
    return { ref: { id: o.id, name, book, page }, id: o.id, name, type: o.type ?? o.json?.type, traits: ownRecord({ id: o.id }).traits ?? [], book, page };
  });
}

// A record of our own that carries its printed form as json (fc82.6: the animal attacks Howl of the Wild prints only
// as a table) loads as a published one would; any other overlay loads as it is.
function ownRecord(ref) {
  const o = overlayFor(ref);
  if (!o?.json) return o;
  const { json, ...overlay } = o;
  return mergeOverlay(json, overlay);
}

return { overlayFor, entryId, spellId, RARITY, publishedEffects, LAUNCHED, ORDER_FEATS, orderId, printedRules, mergeOverlay, shippedRecords, ownRecord };
})();
const { PF2E_STACKING, SKILL_ATTRIBUTES, SAVE_ATTRIBUTES, PROPERTY_RUNE_DAMAGE, CHARACTER_RUNE_DAMAGE, LEGACY_PROPERTY_RUNE_DAMAGE, ROAD_MAPS, COMMON_LANGUAGES, UNCOMMON_LANGUAGES, TYPED_TARGETS, SPEEDS, ARMOR_RESISTANCE_RUNES, RESISTANCES, WEAPON_GROUPS, RANKS, LEVEL_DCS, DEFAULT_RANKS, TRADITIONS, FOCUS_BLOCKS, FAMILIAR, FAMILIAR_ABILITIES, RECALL_KNOWLEDGE, RECALL_PREY, WARDEN, wardenSpell } = (() => {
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

// A character's property runes (fc82.23): each its extra damage component, by edition, as printed. A rune whose damage
// is only against some targets carries the switch (against), so it counts only while that switch is on; holy's "or an
// extra 2d4 against an unholy target" is a count line (more). A grade that changes the damage says so (grades).
// whole: the damage is all the rune does. Printed creatures keep PROPERTY_RUNE_DAMAGE, shown always.
const rune = (count, die, type, rest = {}) => ({ count, die, type, ...rest });
const CHARACTER_RUNE_DAMAGE = {
  remastered: {
    corrosive: rune(1, 6, 'acid'), // GM Core p. 237
    flaming: rune(1, 6, 'fire'), // GM Core p. 237
    frost: rune(1, 6, 'cold'), // GM Core p. 237
    shock: rune(1, 6, 'electricity'), // GM Core p. 238
    thundering: rune(1, 6, 'sonic'), // GM Core p. 239
    wounding: rune(1, 6, 'bleed', { persistent: true, whole: true }), // GM Core p. 239
    holy: rune(1, 4, 'spirit', { more: { count: 1, against: 'unholy' } }), // GM Core p. 238
    unholy: rune(1, 4, 'spirit', { more: { count: 1, against: 'holy' } }), // GM Core p. 239
    vitalizing: rune(1, 6, 'vitality', { persistent: true, against: 'undead', grades: { greater: { count: 2 } } }), // GM Core p. 239
  },
  legacy: {
    corrosive: rune(1, 6, 'acid'), // Core Rulebook p. 583
    flaming: rune(1, 6, 'fire'), // Core Rulebook p. 584
    frost: rune(1, 6, 'cold'), // Core Rulebook p. 584
    shock: rune(1, 6, 'electricity'), // Core Rulebook p. 585
    thundering: rune(1, 6, 'sonic'), // Core Rulebook p. 585
    wounding: rune(1, 6, 'bleed', { persistent: true, whole: true }), // Core Rulebook p. 585
    holy: rune(1, 6, 'good', { against: 'evil' }), // Core Rulebook p. 584
    unholy: rune(1, 6, 'evil', { against: 'good' }), // Core Rulebook p. 585
    anarchic: rune(1, 6, 'chaotic', { against: 'lawful' }), // Core Rulebook p. 583
    axiomatic: rune(1, 6, 'lawful', { against: 'chaotic' }), // Core Rulebook p. 583
    disrupting: rune(1, 6, 'positive', { against: 'undead', grades: { greater: { count: 2 } } }), // Core Rulebook p. 584
  },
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
// Player Core p. 89, Common Languages. No published language record says whether it is common, so the list is here.
const COMMON_LANGUAGES = ['common', 'draconic', 'dwarven', 'elven', 'fey', 'gnomish', 'goblin', 'halfling', 'jotun', 'orcish', 'sakvroth'];
// Player Core p. 89, Uncommon Languages. Regional languages are uncommon too, but need access (its next table).
const UNCOMMON_LANGUAGES = ['aklo', 'chthonian', 'diabolic', 'empyrean', 'kholo', 'muan', 'necril', 'petran', 'pyric', 'shadowtongue', 'sussuran', 'talican', 'thalassic'];

// A character's Speeds other than walking (fc82.6: a Climbing Animal's climb Speed); 0 is none.
// A user effect on one of these with no bonus_type gets a hint (checkUserRecord's typed): an untyped Speed or
// resistance stacks with everything (fc82.19).
const TYPED_TARGETS = ['speed', 'resistances.'];
const SPEEDS = ['climb', 'swim', 'fly', 'burrow'];
// The damage types a character's resistance may name (Player Core p. 409). Two that apply to one instance of damage
// don't add: "use only the highest applicable resistance value" (p. 408).
// Armor property runes that grant a resistance to a damage type the crafter chooses (fc82.28, 521-Architect): its value by
// grade, and the types the book lists. "You gain resistance 5 to acid, cold, electricity, or fire. The crafter chooses the
// damage type when creating the rune" (GM Core p. 226; Core Rulebook p. 582); greater "resistance 10". Energy-absorbing
// (Kingmaker Companion Guide p. 104): 5, greater 10, and a reaction. Each kind's runes must give different types.
const ARMOR_RESISTANCE_RUNES = {
  'energy-resistant': { value: 5, greater: 10, types: ['acid', 'cold', 'electricity', 'fire'] },
  'energy-absorbing': { value: 5, greater: 10, types: ['acid', 'cold', 'electricity', 'fire'],
    text: 'its reaction, which deals damage of its type when it resists damage from a foe (4d6 at greater), isn\'t encoded' },
};
const RESISTANCES = ['acid', 'bleed', 'bludgeoning', 'cold', 'electricity', 'energy', 'fire', 'force', 'mental', 'physical', 'piercing',
  'poison', 'precision', 'slashing', 'sonic', 'spirit', 'vitality', 'void'];

// Every weapon group a published weapon names.
const WEAPON_GROUPS = ['axe', 'bomb', 'bow', 'brawling', 'club', 'crossbow', 'dart', 'firearm', 'flail', 'hammer', 'knife', 'pick', 'polearm',
  'shield', 'sling', 'spear', 'sword'];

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

// The four magical traditions (Player Core p. 297).
const TRADITIONS = ['arcane', 'divine', 'occult', 'primal'];

// What print calls each class's focus spells: the ones pfsrd2's creature schema has as a spell_type.
const FOCUS_BLOCKS = ['Bard Composition Spells', 'Champion Devotion Spells', 'Cleric Domain Spells', 'Druid Order Spells', 'Magus Conflux Spells', 'Monk Ki Spells',
  'Oracle Revelation Spells', 'Ranger Warden Spells', 'Sorcerer Bloodline Spells', 'Summoner Conduit Spells', 'Witch Hexes', 'Wizard School Spells'];
// The familiar's record (records/rules/familiar.js), and how many abilities it can have each day: two. Each record that
// raises that has the node too, since its own can come first.
const FAMILIAR = { id: 'pf2e:familiar' };
const FAMILIAR_ABILITIES = { 'familiar.abilities': { base: 2 } };

// The skills Recall Knowledge uses, as effects' targets (Player Core p. 231): every Intelligence skill, so every Lore, and three more.
const RECALL_KNOWLEDGE = [{ target: 'skills.*', where: { attribute: 'int' } }, ...['medicine', 'nature', 'religion'].map((s) => ({ target: `skills.${s}` }))];
// The Ranger's Outwit's switch for it (fc82.64).
const RECALL_PREY = 'to Recall Knowledge about your hunted prey';

// What a Ranger's warden spell gives beside its entry on spells.focus (Player Core p. 153): "When you first gain a warden spell,
// you become trained in spell attacks and spell DCs", expert with Ranger Expertise and master with Masterful Hunter, each only
// "If you have warden spells", so whatever gives one has all three.
const WARDEN = [[1, 1], [2, 9], [3, 17]].map(([value, level]) => ({ target: 'rank.spellcasting.ranger', op: 'rank', value, level }));
const wardenSpell = (name, aonid) => ({ target: 'spells.focus', op: 'add', entry: { id: `ranger:${name.replaceAll("'", '').replaceAll(' ', '_')}`, name, aonid, class: 'ranger', block: 'Ranger Warden Spells' } });

return { PF2E_STACKING, SKILL_ATTRIBUTES, SAVE_ATTRIBUTES, PROPERTY_RUNE_DAMAGE, CHARACTER_RUNE_DAMAGE, LEGACY_PROPERTY_RUNE_DAMAGE, ROAD_MAPS, COMMON_LANGUAGES, UNCOMMON_LANGUAGES, TYPED_TARGETS, SPEEDS, ARMOR_RESISTANCE_RUNES, RESISTANCES, WEAPON_GROUPS, RANKS, LEVEL_DCS, DEFAULT_RANKS, TRADITIONS, FOCUS_BLOCKS, FAMILIAR, FAMILIAR_ABILITIES, RECALL_KNOWLEDGE, RECALL_PREY, WARDEN, wardenSpell };
})();
const { OFF_GUARD, HUNTED_PREY, weaponId, STRIKE_DATA, defaultStrikes, strikeMode, strikeRules, animalAttack } = (() => {
// A Strike from a weapon's printed mode (fc82.6, ranged fc82.32): its die and damage type, agile's -4 and -8, its
// attack attribute (Player Core p. 282: Dexterity for a ranged Strike, a thrown one included; finesse's better of
// Strength and Dexterity in melee), Strength to damage in melee, for thrown, and half for propulsive (p. 283), volley's
// -2 as a switch, and proficiency in its category or its group, whichever is better. Each application is its own Strike: {app} in every node (doc 14 §1). The character document places it.




const lower = (x) => String(x ?? '').toLowerCase();
const id = (x) => lower(x).replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
// The switch sneak attack and the critical specializations that need it share.
const OFF_GUARD = 'off-guard creatures';
// The switch for everything the Ranger's Hunt Prey turns on (fc82.64).
const HUNTED_PREY = 'your hunted prey';
// A weapon's id: a Strike's data.weapon, and an id in the host's uncommon_weapons list (fc82.39).
const weaponId = (name) => id(name);
// A trait's id from its name alone: 'Thrown 20 ft.' is thrown, 'Deadly d8' deadly (521-Architect, fc82.19).
const traitId = (name) => id(String(name ?? '').replace(/\s+(\d|d\d).*$/i, ''));

// The keys of a Strike's data (fc82.19), on its attack, map2 and map3 nodes and its damage components, for where:
// { target: 'strikes.*.*.attack', where: { group: 'sword' } }; a trait matches when traits includes it. main: true is on the main damage component only (never persistent or splash). The character
// document leaves them out of attack_damage.
const STRIKE_DATA = ['group', 'weapon', 'category', 'traits', 'kind', 'attribute', 'main'];

// A printed damage entry as a component's dice: '1d6' is { count: 1, die: 6 }; a flat '1' (Blowgun, Dart Umbrella) is
// { count: 0, die: 0, flat: 1 }. One with no formula or type ('varies', the Alchemical Bomb) is none.
const dice = (d) => (typeof d?.damage_type !== 'string' || typeof d?.formula !== 'string' ? undefined
  : Number.isInteger(d.dice_count) && Number.isInteger(d.die_size) ? { count: d.dice_count, die: d.die_size, flat: 0 }
    : /^\d+$/.test(d.formula.trim()) ? { count: 0, die: 0, flat: Number(d.formula) } : undefined);

// A published weapon's Strikes when its overlay lists none (fc82.33, 521-Architect): one per printed mode, by its
// subtype, and a thrown one from a melee mode with Thrown (on the mode or the weapon); a ranged mode with Thrown (a
// Javelin) already is the thrown Strike. The ids are the ones overlays use (melee, ranged, thrown), so a weapon that
// later gains an overlay with the same ids keeps its node names. Ammunition is fired, not Struck with: none.
function defaultStrikes(json) {
  const sb = json?.stat_block;
  if (lower(sb?.statistics?.category) === 'ammunition') return {};
  const out = {};
  for (const m of sb?.offense?.weapon_modes ?? []) {
    if (!['melee', 'ranged'].includes(m?.subtype)) continue;
    out[m.subtype] = { mode: m.subtype };
    if (m.subtype === 'melee' && [...(sb.traits ?? []), ...(m.traits ?? [])].some((t) => traitId(t?.name) === 'thrown')) out.thrown = { mode: 'melee', kind: 'ranged' };
  }
  return out;
}

// A Strike's mode: by its id when the mode has one (a shield's, fc82.36: the Razor Disc has two ranged modes), else by subtype.
const strikeMode = (json, s) => (json?.stat_block?.offense?.weapon_modes ?? []).find((m) => (m?.id ?? m?.subtype) === s?.mode);

// strikes: the Strikes built, those whose mode prints usable damage; a host lists only these.
function strikeRules(json, strikes) {
  const sb = json?.stat_block;
  const out = { nodes: {}, damage: {}, effects: [], not_encoded: [], strikes: {} };
  for (const [name, s] of Object.entries(strikes ?? {})) {
    const mode = strikeMode(json, s);
    if (!mode) throw new Error(`${json?.name}: Strike ${name} needs a printed ${s?.mode} mode`);
    const printedDamage = (mode.damage ?? []).map(dice).filter(Boolean);
    // A bomb's mode (pf2e/bombs.js) is attack_only: thrown with an attack roll whatever its damage (Glue Bomb has none).
    if (!printedDamage.length && !mode.attack_only) { out.not_encoded.push(`${json?.name} (${mode.subtype}): no printed damage, so no Strike`); continue; }
    out.strikes[name] = s;
    // A shield's mode has only its own traits and its own category (fc82.36).
    const printed = [...(mode.own_traits ? [] : sb.traits ?? []), ...(mode.traits ?? [])];
    const traits = printed.map((t) => lower(t?.name));
    const agile = traits.includes('agile');
    const category = lower(mode.category ?? sb.statistics?.category);
    const n = `strikes.{app}.${name}`;
    // A group's rank covers its simple and martial weapons and unarmed attacks; its advanced weapons have their own
    // (fighter weapon mastery: "to expert with the advanced weapons in that group", Player Core p. 139).
    const ranksAs = (c) => [`rank.weapons.${c}`, `rank.${c === 'advanced' ? 'weapon_groups_advanced' : 'weapon_groups'}.${id(mode.weapon_group?.name)}`];
    // .rank is the Strike's rank; .familiar, above 0, makes it count as the next simpler category (fc82.39).
    const simpler = { martial: 'simple', advanced: 'martial' }[category];
    const rank = `${n}.rank`;
    // Critical specialization (fc82.17): above 0 while a grant covers it; data carries the group and its printed effect,
    // which the weapon's mode prints (pfsrd2-data: all 526 modes), for a host to show.
    const group = mode.weapon_group ?? {};
    const text = typeof group.text === 'string' && group.text ? group.text : undefined;
    if (!text) out.not_encoded.push(`Critical specialization (${lower(group.name) || 'no group'}): its effect isn't printed on this weapon`);
    // Rarity is about access, not the weapon (a printed Strike never lists it).
    const data = { group: id(group.name), weapon: id(json.name), category, traits: [...new Set([...traits.filter((t) => !RARITIES.includes(t)).map(traitId), ...(mode.data_traits ?? [])])], kind: strikeKind(mode, s) };
    Object.assign(out.nodes, { [`${n}.familiar`]: { base: 0, data }, [rank]: { base: 0, data }, [`${n}.critical_specialization`]: { base: 0, data: { ...data, ...(text ? { text } : {}) } } });
    // data.attribute (fc82.29): the attack's, Dexterity if ranged (kind before finesse: a thrown finesse dagger is Dex),
    // else Strength, unless finesse picks the better (conditions.js's own lines then); the main damage component's,
    // Strength when Strength goes to damage, or 'finesse' on a finesse melee Strike (Thief). Never map2 or map3, which read the attack.
    const ranged = data.kind === 'ranged';
    const finesse = !ranged && traits.includes('finesse');
    const attackAttr = ranged ? 'dex' : 'str';
    const typed = (mode.damage ?? []).filter(dice);
    // The main damage is the first component unless that's persistent or splash (an Acid Flask's); Strength and weapon
    // specialization go on it. Splash takes Strength off (the Splash trait, GM Core p. 244), trait or printed splash damage.
    const main = typed.length > 0 && !typed[0].persistent && !typed[0].splash;
    if (typed.length && !main) out.not_encoded.push(`Weapon specialization: ${json?.name} prints no main damage, so it isn't on the sheet`);
    const splash = data.traits.includes('splash') || typed.some((d) => d.splash);
    const strDamage = !main || splash ? undefined : !ranged || data.traits.includes('thrown') ? 'full' : data.traits.includes('propulsive') ? 'propulsive' : undefined;
    Object.assign(out.nodes, { [`${n}.attack`]: { base: 0, data: finesse ? data : { ...data, attribute: attackAttr } }, [`${n}.map2`]: { base: agile ? -4 : -5, data }, [`${n}.map3`]: { base: agile ? -8 : -10, data } });
    // A component keeps persistent and splash (its words), a limited target as its switch ("to nindorus"), and nonlethal
    // as a note (pfsrd2's attack_damage has no field for it).
    const components = typed.map((d, i) => ({ ...dice(d), type: d.damage_type, ...(d.persistent ? { persistent: true } : {}), ...(d.splash ? { splash: true } : {}),
      ...(d.against ? { against: d.against } : {}), ...(d.nonlethal ? { notes: 'nonlethal' } : {}), ...data, ...(i === 0 && main ? { main: true } : {}), ...(i === 0 && strDamage ? { attribute: finesse ? 'finesse' : 'str' } : {}) }));
    // The Ruffian's limit on a weapon's die (Player Core p. 166); an unarmed attack isn't a weapon.
    const max = category === 'unarmed' ? undefined : category === 'simple' ? 8 : 6;
    // Volley (Player Core p. 284): -2 to attacks against a target within its distance, a switch read from the trait's value.
    const volley = printed.find((t) => traitId(t?.name) === 'volley');
    const feet = volley && /(\d+)\s*(?:ft\.?|feet)/i.exec(`${volley.name} ${volley.value ?? ''}`)?.[1];
    if (volley && !feet) out.not_encoded.push(`Volley: its distance isn't printed on this weapon, so its -2 isn't on the sheet`);
    // Runes (fc82.23), from a composed item (the data API's item apply): striking is already the mode's dice_count,
    // potency an item bonus to attack, and each property rune its own component, declared here with its switch.
    // The Strike's own mode's potency (a two-mode weapon prints it on each).
    // A bomb's item bonus is its grade's (pf2e/bombs.js item_bonus): it takes no runes.
    const potency = itemRunes({ stat_block: { offense: { weapon_modes: [mode] } } }).potency || (Number.isInteger(mode.item_bonus) ? mode.item_bonus : 0);
    const runeLines = [];
    for (const name of mode.own_traits ? [] : propertyRunes(json)) {
      const base = baseRune(name);
      const grade = name.slice(0, name.length - base.length).trim();
      const editions = json.edition === 'legacy' ? ['legacy', 'remastered'] : ['remastered', 'legacy'];
      // ponytail: a rune's edition isn't on the composed item, so the weapon's is tried first, then the other; holy and
      // unholy, in both, take the weapon's. Read the rune's own edition once the item apply records it.
      const r = editions.map((e) => CHARACTER_RUNE_DAMAGE[e]).find((t) => Object.hasOwn(t, base))?.[base];
      if (!r) { out.not_encoded.push(`Property rune ${name}: not encoded, so it adds nothing to the sheet`); continue; }
      const { count, die, type, more, grades, whole, ...rest } = { ...r, ...(r.grades?.[grade] ?? {}) };
      const i = components.length;
      components.push({ count, die, flat: 0, type, ...rest, ...data, rune: base });
      if (more) runeLines.push({ target: `${n}.damage.${i}.count`, value: more.count, against: more.against });
      if (!whole) out.not_encoded.push(`Property rune ${name}: only its extra damage is on the sheet`);
    }
    // Sneak attack (fc82.41): the Strike's own node has its dice, 0 unless a class gives them and the Strike qualifies, and
    // one more component, the last declared, is there while it's above 0. "an agile or finesse melee weapon, an agile or finesse unarmed attack, a ranged
    // weapon attack ... For a ranged attack with a thrown melee weapon, that weapon must also be agile or finesse."
    if (typed.length) {
      const qualifies = agile || traits.includes('finesse') || (ranged && mode.subtype === 'ranged');
      out.nodes[`${n}.sneak_attack`] = { base: 0, data };
      out.effects.push({ target: `${n}.damage.${components.length}.count`, from: `${n}.sneak_attack` }, { target: `${n}.sneak_attack`, compute: SNEAK_ATTACK, args: { qualifies, die: `${n}.damage.0.die`, ...(max ? { max } : {}) } });
      components.push({ count: 0, die: 6, flat: 0, type: 'precision', against: OFF_GUARD, needs: `${n}.sneak_attack`, ...data });
    }
    out.damage[`${n}.damage`] = { components };
    out.effects.push(
      finesse ? { target: `${n}.attack`, compute: FINESSE, bonus_type: 'ability' } : { target: `${n}.attack`, from: `attributes.${attackAttr}`, bonus_type: 'ability' },
      { target: `${n}.attack`, compute: STRIKE_PROFICIENCY, args: { rank, ...(category === 'unarmed' ? {} : { untrained: 'weapons.untrained_level' }) } },
      { target: rank, compute: STRIKE_RANK, bonus_type: 'strike_rank', args: { ranks: ranksAs(category), ...(simpler ? { familiar: { node: `${n}.familiar`, ranks: ranksAs(simpler) } } : {}) } },
      { target: `${n}.map2`, from: `${n}.attack` },
      { target: `${n}.map3`, from: `${n}.attack` },
      // Flurry at 17th (fc82.64): -2 and -4 (agile -1 and -2) with a weapon you're a master in.
      ...[['map2', 3], ['map3', 6]].map(([m, value]) => ({ target: `${n}.${m}`, compute: WHEN_RANKED, args: { rank, min: 3, node: 'flurry.master', value }, bonus_type: 'multiple_attack', against: HUNTED_PREY })),
      ...(strDamage === 'full' ? [{ target: `${n}.damage.0.flat`, ...(finesse ? { compute: FINESSE_DAMAGE } : { from: 'attributes.str' }), bonus_type: 'ability' }] : []),
      ...(strDamage === 'propulsive' ? [{ target: `${n}.damage.0.flat`, compute: PROPULSIVE, bonus_type: 'ability' }] : []),
      ...(main ? [{ target: `${n}.damage.0.flat`, compute: WEAPON_SPECIALIZATION, args: { rank } }] : []),
      { target: `${n}.critical_specialization`, compute: WHEN_RANKED, args: { rank, min: 3, node: 'critical_specialization.master' } },
      ...(max && typed.length ? [{ target: `${n}.critical_specialization`, compute: SMALL_DIE, args: { node: 'critical_specialization.small_die', die: `${n}.damage.0.die`, max }, bonus_type: 'critical_specialization', against: OFF_GUARD }] : []),
      ...(potency > 0 ? [{ target: `${n}.attack`, value: potency, bonus_type: 'item' }] : []),
      ...(feet ? [{ target: `${n}.attack`, value: -2, situation: `target within ${feet} feet` }] : []),
      ...runeLines,
    );
  }
  // melee and thrown share a mode, so a rune or critical specialization line comes once (fc82.33).
  out.not_encoded = [...new Set(out.not_encoded)];
  return out;
}

// An Awakened Animal heritage's "one animal attack of your choice (typically …; see the sidebar)" (Howl of the Wild):
// any unarmed attack, the typical ones first in the Lab. The pick replaces the Fist the root grants (fc82.6): each
// animal attack record sets unarmed.fist to 0, so the character document leaves that Strike out and explain() names
// what replaced it; a picked Fist is the same record, so the document shows it once.
const animalAttack = (typical) => ({
  id: 'attack', level: 1, from: { type: 'weapon', traits: ['unarmed'] }, typical,
  text: 'Work with your GM to determine which one you have, using the type of animal you are and suggestions in your heritage for guidance.',
});

return { OFF_GUARD, HUNTED_PREY, weaponId, STRIKE_DATA, defaultStrikes, strikeMode, strikeRules, animalAttack };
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
// condition term (mot5); add_strike's copy and extra_damage, increase_reach and "| op * N" (e9zx7).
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
  // [N]: element N, as Go does since pfsrd2-data-api #161 (gycc).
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

// The outcome fields, which only a changed dc is rewritten in.
const DC_TEXT_KEYS = ['effect', 'success', 'failure', 'critical_success', 'critical_failure'];
// Whether the number between before and after is a DC (ggdro, the same rule as pfsrd2-data-api's Go engine): "DC" stands
// before it with no digit or stop between ("DC 30", "DC 27/29", "the DC to Escape is 29", "the DC drops to 25"), and it isn't a flat
// check's, which is fixed (1exr). Any other number is a distance, a duration, a Rupture value or another thing's AC.
const FLAT_BEFORE = /\bflat (?:DC |check[^.;|\n]*)$/i;
const FLAT_AFTER = /^ (?:[\w-]+ )?flat check/i;
// "A DC 15 flat check, or a DC 20 Will save": a flat check that has its DC already doesn't take the next one.
const FLAT_DONE = /\bDC \d+ (?:[\w-]+ )?flat check/gi;
const isDcAt = (before, after) => DC_LEAD.test(before) && !FLAT_BEFORE.test(before.replace(FLAT_DONE, '')) && !FLAT_AFTER.test(after);
// The rewrites waiting for the end of the effect group being applied: map -> key -> { dc, other } -> old -> new. A dc's
// are written only where the text has a DC, any other number's only where it hasn't. Done together, so a number one
// rewrite writes is never rewritten again by the next (two saves 2 apart under +2).
let pendingText = null;
function updateSiblingText(statBlock, target, rv, oldVal, newVal) {
  if (oldVal === newVal) return;
  const kind = segmentsOf(target).at(-1) === 'dc' ? 'dc' : 'other';
  const keys = kind === 'dc' ? [...DISPLAY_TEXT_KEYS, ...DC_TEXT_KEYS] : DISPLAY_TEXT_KEYS;
  for (const m of ancestorsOf(statBlock, target, rv.parent)) {
    if (!pendingText.has(m)) pendingText.set(m, new Map());
    const byKey = pendingText.get(m);
    for (const key of keys) {
      if (typeof m[key] !== 'string') continue;
      if (!byKey.has(key)) byKey.set(key, { dc: new Map(), other: new Map() });
      const olds = byKey.get(key)[kind];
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
      // (?!\d), not a consumed boundary, so "27/29" still finds the 29.
      const pattern = new RegExp(`(^|[^\\d])(${[...olds.dc.keys(), ...olds.other.keys()].map(escapeRegExp).join('|')})(?!\\d)`, 'g');
      m[key] = m[key].replace(pattern, (was, a, n, at, all) => `${a}${olds[isDcAt(all.slice(0, at) + a, all.slice(at + was.length)) ? 'dc' : 'other'].get(n) ?? n}`);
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
    if (same && mergeMarked(same, item)) return;
    if (same && isNumber(same.value) && item.value > same.value) same.value = item.value;
    return;
  }
  if (item) arr.push(clone(item));
  else if (typeof eff.item === 'string' && eff.item !== '') arr.push(eff.item);
  else if (eff.name) arr.push(arr.length > 0 && typeof arr[0] !== 'string' ? { name: eff.name } : eff.name);
  else throw new Error('add_item requires item or name');
  set(rv, arr);
}

// Merges item into a same-name entry when either has a level_value mark (6vuhg), and says whether it did: the higher
// value and the mark, its minimum raised to the unmarked one's value, so a printed 7 that meets a marked 6 stays 7 and
// is 8 at level 8. Of two marks, the higher value's stays. A bad mark on the creature counts as none.
function mergeMarked(entry, item) {
  const [a, b] = [entry, item].map((x) => (isMarked(x) && !badMark(x) ? x.level_value : undefined));
  if (!isNumber(entry.value) || !isNumber(item.value) || (!a && !b)) return false;
  if (a && b) { if (item.value > entry.value) entry.level_value = clone(b); }
  else entry.level_value = { times: (a ?? b).times, minimum: Math.max((a ?? b).minimum ?? 0, a ? item.value : entry.value) };
  entry.value = Math.max(entry.value, item.value);
  return true;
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
  const mods = modsOf(item).join('\n');
  let kept = arr.find((e) => isObject(e) && lowerOf(e.name) === name && modsOf(e).join('\n') === mods);
  if (kept && mergeMarked(kept, item)) return set(rv, arr.filter((e) => e === kept || !covers(kept, e, name)));
  if (arr.some((e) => covers(e, added, name))) return;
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

// add_strike: a natural Strike copied from the melee Strike with the lowest average first damage (item.copy "highest": the
// highest; "agile": the highest agile one, or three-quarters of the highest when none is agile; e9zx7), with the item's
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
// A formula cut to three-quarters of its average (e9zx7, Impossible Lands p. 333: "three-quarters that damage"; print gives no
// rounding, so pm-masterwork-tools ruled it): the dice stay if their own average fits, else the die steps down, then the
// number of dice, to 1d4 at the least; what is left over is the flat bonus, rounded down. A flat number: at least 1. A cut
// that would average more than the source (1d4 from a 1d4-1) leaves it as it is, so a copy never beats its original.
function threeQuarters(formula) {
  const cut = cutFormula(formula);
  return averageDamage(cut) > averageDamage(formula) ? formula : cut;
}
function cutFormula(formula) {
  const m = formula.match(DICE);
  if (!m) return String(Math.max(1, Math.floor((Number(formula) * 3) / 4)));
  let [count, die] = [Number(m[1]), Number(m[2])];
  // In eighths, so nothing is rounded before the end: 3/4 of N(S+1)/2 + M.
  const target = 3 * (count * (die + 1) + 2 * Number(m[3] ?? 0));
  const fits = () => 4 * count * (die + 1) <= target;
  for (const smaller of [12, 10, 8, 6, 4]) if (!fits() && smaller < die) die = smaller;
  while (!fits() && count > 1) count--;
  const flat = Math.max(0, Math.floor((target - 4 * count * (die + 1)) / 8));
  return `${count}d${die}${flat ? `+${flat}` : ''}`;
}
const signed = (n) => (n < 0 ? String(n) : `+${n}`);
const isAgile = (traits) => (Array.isArray(traits) ? traits : []).some((t) => isObject(t) && lowerOf(t.name) === 'agile');
function applyAddStrike(statBlock, rv, eff) {
  const cfg = isObject(eff.item) ? eff.item : undefined;
  if (!cfg) throw new Error('add_strike requires an item config');
  const weapon = typeof cfg.weapon === 'string' ? cfg.weapon : '';
  if (weapon === '') throw new Error('add_strike: item.weapon is required');
  if (cfg.copy !== undefined && cfg.copy !== 'highest' && cfg.copy !== 'agile') throw new Error(`add_strike: item.copy is not highest or agile: ${cfg.copy}`);
  if (cfg.extra_damage !== undefined && !(Array.isArray(cfg.extra_damage) && cfg.extra_damage.every(isObject))) throw new Error('add_strike: item.extra_damage is not a list of damage entries');
  const actions = get(rv);
  if (!Array.isArray(actions)) return;
  const skip = [weapon, ...(Array.isArray(cfg.skip_if_weapons) ? cfg.skip_if_weapons.filter((w) => typeof w === 'string') : [])];
  const weaponOf = (w) => (isObject(w) && isObject(w.attack) && typeof w.attack.weapon === 'string' ? w.attack.weapon : '');
  if (actions.some((w) => isObject(w) && isObject(w.attack) && skip.some((x) => weaponContains(weaponOf(w), x)))) return;
  const pick = (better, only = () => true) => {
    let source;
    let best = 0;
    for (const w of actions) {
      const atk = isObject(w) ? w.attack : undefined;
      if (!isObject(atk) || atk.attack_type !== 'melee' || !Array.isArray(atk.damage) || atk.damage.length === 0 || !only(atk)) continue;
      const avg = averageDamage(isObject(atk.damage[0]) && typeof atk.damage[0].formula === 'string' ? atk.damage[0].formula : '');
      if (avg < 0) continue;
      if (source === undefined || better(avg, best)) [source, best] = [w, avg];
    }
    return source;
  };
  const higher = (a, b) => a > b;
  const agile = cfg.copy === 'agile' ? pick(higher, (atk) => isAgile(atk.traits)) : undefined;
  const source = agile ?? pick(cfg.copy === undefined ? (a, b) => a < b : higher);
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
  if (cfg.copy === 'agile' && !agile) entry.formula = threeQuarters(entry.formula);
  wrapper.attack.damage.push(...clone(cfg.extra_damage ?? []));
  // A copy's multiple attack penalty is its own traits', not the source's.
  const bonus = wrapper.attack.bonus;
  if (cfg.copy !== undefined && isObject(bonus) && Array.isArray(bonus.bonuses) && bonus.bonuses.length === 3 && isNumber(bonus.bonuses[0])) {
    const [b, step] = [bonus.bonuses[0], isAgile(wrapper.attack.traits) ? 4 : 5];
    bonus.bonuses = [b, b - step, b - 2 * step];
    const shown = `${signed(b - step)}/${signed(b - 2 * step)}`;
    if (isObject(bonus.link)) for (const k of ['name', 'alt']) if (typeof bonus.link[k] === 'string') bonus.link[k] = shown;
  }
  for (const e of reachIncreases.get(statBlock) ?? []) increaseReach(wrapper.attack, e);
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

// increase_reach: every melee Strike's reach grows by value feet (e9zx7). No number on the Reach trait is the weapon
// trait's 10 feet (Core Rulebook p. 283); no Reach trait is 5 feet, so the item, the Reach trait, is added. Text after the
// number stays. One on every Strike is kept for the creature, so a Strike added after it gets it too: the order of the
// picks doesn't matter.
const reachIncreases = new WeakMap();
function increaseReach(attack, eff) {
  if (attack.attack_type !== 'melee') return;
  const reaches = (Array.isArray(attack.traits) ? attack.traits : []).filter((t) => isObject(t) && t.name === 'Reach');
  if (!reaches.length) attack.traits = [...(Array.isArray(attack.traits) ? attack.traits : []), { ...clone(eff.item), value: `${5 + eff.value} feet` }];
  for (const t of reaches) {
    const m = /^\s*(\d+)(?:\s*feet)?(.*)$/s.exec(t.value ?? '10');
    if (m) t.value = `${Number(m[1]) + eff.value} feet${m[2]}`;
    else warn(`increase_reach: a Reach of ${JSON.stringify(t.value)} has no number of feet`);
  }
}
function applyIncreaseReach(statBlock, rv, eff) {
  if (!Number.isInteger(eff.value) || eff.value <= 0 || eff.value_from) throw new Error(`increase_reach value is not a whole number of feet: ${eff.value_from ?? eff.value}`);
  if (!isObject(eff.item)) throw new Error('increase_reach requires item to be the Reach trait object');
  if (/\[\*\]\.attack$/.test(eff.target)) {
    if (!reachIncreases.has(statBlock)) reachIncreases.set(statBlock, new Set());
    reachIncreases.get(statBlock).add(eff);
  }
  if (isObject(get(rv))) increaseReach(get(rv), eff);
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
  add_strike: applyAddStrike,
  replace: applyReplace,
  raise_to: applyRaiseTo,
  size_increment: applySizeIncrement,
  set_moral_axis: applySetMoralAxis,
  replace_highest_with: (statBlock, rv, eff) => applyReplaceHighestWith(rv, eff),
  replace_one_die: (statBlock, rv, eff) => applyReplaceOneDie(rv, eff),
  set_reach: (statBlock, rv, eff) => applySetReach(rv, eff),
  increase_reach: applyIncreaseReach,
  no_op: () => {},
  // A key with no value (absent or null) gets one; one that has a value keeps it (mot5).
  fill: (statBlock, rv, eff) => {
    if (eff.value === undefined || eff.value === null) throw new Error('fill needs a value or value_from');
    if (get(rv) === undefined || get(rv) === null) set(rv, clone(eff.value));
  },
};

// ---- value_from: "<path>", "<path> / N", "<path> | max|min|<table>_for_level", "<path> | op / N", "<path> | op ± N", "<path> | op * N" ----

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
    // An exact fraction, "increase their HP by 1/10" (e9zx7): rounded down to a whole number, at least 1. The billionth is for
    // products such as 100 * 0.29, which come out just under the whole number.
    const times = op.indexOf(' * ');
    if (times >= 0) {
      const factor = parseRHS(op.slice(times + 3).trim());
      if (!isNumber(factor) || factor <= 0) throw new Error(`invalid factor in value_from: ${op}`);
      return floor(Math.max(1, Math.floor(aggregate(statBlock, path, op.slice(0, times).trim()) * factor + 1e-9)));
    }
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
  // A level_value item's number comes from its mark (6vuhg); with no level on the creature it is the minimum, if any.
  if (eff.operation === 'add_item' && isMarked(eff.item)) {
    const level = statBlock.creature_type?.level;
    const value = isNumber(level) ? levelValueAt(eff.item.level_value, level) : eff.item.level_value.minimum;
    return value === undefined ? undefined : { ...eff, item: { ...eff.item, value } };
  }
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

// Fails a change on a bad level_value mark in what it adds, before any of it applies. Only an add_item's own item has
// its number worked out; any other marked item needs one.
function checkMarks(effects, pool, sections) {
  for (const eff of effects) {
    if (!isObject(eff)) continue;
    let added = eff.operation === 'add_item' ? [eff.item] : [];
    if (eff.operation === 'add_items') {
      try { added = collectPoolItems({ ...eff, target: String(eff.target ?? '') }, pool, sections).flatMap(([, items]) => items); } catch { /* applying it says why */ }
    }
    for (const [item] of markedItems(added)) {
      const own = eff.operation === 'add_item' && item === eff.item;
      const bad = badMark(item) ?? (own && (Object.hasOwn(item, 'value') || eff.value_from) ? `level_value on "${item.name ?? ''}": not with a value or value_from`
        : !own && !isNumber(item.value) ? `level_value on "${item.name ?? ''}": it has no value` : undefined);
      if (bad) throw new Error(bad);
    }
  }
}

// Go's containsWildcard counts [*] only; a filter target goes through applySingleEffect.
function applyChange(statBlock, change, pool, sections) {
  const level = statBlock.creature_type?.level;
  // A malformed remove_item fails before anything applies, even where its target resolves to nothing (c6b6).
  for (const eff of change.effects ?? []) if (isObject(eff) && eff.operation === 'remove_item') removedNames(eff);
  checkMarks(change.effects ?? [], pool, sections);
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
    const was = statBlock.creature_type?.level;
    applyEffectGroup(statBlock, effects);
    // At once, so an item this change adds later, already at the new level, isn't moved again (6vuhg).
    moveLevelValues(statBlock, was, statBlock.creature_type?.level, warn);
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
// An option with choose_deity (w6dve) takes its effects from the deity the choice names; what it leaves open, and the
// answers it doesn't offer, go on the listed selection, and so does replaced_by on a select whose answer it wins over.
function applySelections(working, rules, chosen, pool, sections, resolvers, patches, offered, missing = []) {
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
  const replacedBy = new Map();
  for (const choice of all) {
    for (const idx of Array.isArray(choice?.option_indices) ? choice.option_indices : []) {
      const spec = byId.get(choice.id)?.selection.options?.[idx]?.choose_deity;
      for (const id of isObject(spec) ? replacedSelects(spec) : []) {
        if (!byId.has(id)) throw new Error(`choose_deity replaces "${id}", which is not a selection on this template`);
        replacedBy.set(id, choice.id);
      }
    }
  }
  const seen = new Set();
  for (const choice of all) {
    if (seen.has(choice.id)) throw badSelection(`selection "${choice.id}" answered twice`);
    seen.add(choice.id);
    const sel = byId.get(choice.id);
    if (!sel) throw badSelection(`selection "${choice.id}" does not exist on this template`);
    const listing = offered.find((x) => x.id === choice.id);
    if (replacedBy.has(choice.id)) {
      if (listing && picksSomething(choice)) listing.replaced_by = replacedBy.get(choice.id);
      continue;
    }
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
        const swaps = spellSwapEffects(statBlock, sel, choice.spell_swaps, resolvers.resolveSpell);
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
        if (!isObject(opts[idx]?.choose_deity)) {
          fromOption(idx, optionEffects(opts[idx], sel.target, `selection "${choice.id}" option ${idx}`));
          continue;
        }
        let pick;
        try {
          pick = deityPick(opts[idx].choose_deity, choice, statBlock.creature_type?.level ?? 0, resolvers.resolveRecord);
        } catch (e) {
          if (e?.code !== 'bad_selection') throw e;
          throw Object.assign(new Error(`selection "${choice.id}": ${e.message}`), { code: 'bad_selection' });
        }
        const { effects: own, questions, dropped, missing: none } = pick;
        fromOption(idx, own);
        if (listing) Object.assign(listing, questions.length ? { questions } : {}, dropped.length ? { dropped_answers: dropped } : {}, none.length ? { missing: none } : {});
      }
    }
    if (effects.length === 0) continue;
    const before = patches?.snapshot(unitsOf(effects, statBlock));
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
// ({ id, option_indices, effects, spell_swaps, skill, record, answers }); resolveSpell finds a swapped-in spell by game
// id, and resolveRecord a deity by its ref and a domain by its link ({ 'game-obj', aonid }). warn
// (message) hears what Go leaves silent: an effect whose target is not on the creature, a pool ability nothing
// adds, a named ability sent somewhere other than its category's list.
function applyTemplate(creature, template, selections = [], options = {}) {
  return withWarn(options.warn, () => applyTemplateNow(creature, template, selections, options).creature);
}

// applyTemplate's creature with the patch document pfsrd2-data-api's Go engine sends beside it (bd 055m):
// applied_patches, a group of RFC 6902 ops per change, then per answered selection, then the undead strip;
// selections, the template's choices by id; applied_selections, the ids that changed something.
// recorder is for tests.
function applyTemplateResult(creature, template, selections = [], options = {}, recorder = unitRecorder) {
  return withWarn(options.warn, () => applyTemplateNow(creature, template, selections, options, recorder));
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
function applyTemplateNow(creature, template, selections, resolvers, recorder) {
  const patches = recorder?.(creature);
  const working = patches?.working ?? clone(creature);
  const statBlock = working.stat_block;
  if (!isObject(statBlock)) throw new Error('creature has no stat_block');
  const rules = rulesOf(template);
  const saved = baseHasNoDc;
  baseHasNoDc = usesBase(rules.changes) ? !hasSaveDc(statBlock) : undefined;
  try {
    return applyRulesNow(creature, template, selections, resolvers, working, patches, rules);
  } finally {
    baseHasNoDc = saved;
  }
}
function applyRulesNow(creature, template, selections, resolvers, working, patches, rules) {
  const statBlock = working.stat_block;
  const pool = abilityPool(rules);
  const changes = (rules.changes ?? []).length === 0 && pool.length > 0 ? [synthesizeAbilitiesChange(rules.abilities ?? [])] : rules.changes ?? [];
  if ((rules.changes ?? []).length > 0) warnUnconsumed(rules.changes, pool);
  for (const change of changes) {
    const before = patches?.snapshot(unitsOf(change.effects ?? [], statBlock));
    applyChange(statBlock, change, pool, template.sections);
    patches?.add(before, change);
  }
  const offered = selectionList(rules, statBlock, selections ?? []);
  const missing = [];
  applySelections(working, rules, selections ?? [], pool, template.sections, resolvers, patches, offered, missing);
  if (becameUndead(creature.stat_block, statBlock)) {
    const before = patches?.snapshot(STRIP_UNITS);
    stripUndead(creature.stat_block, statBlock);
    patches?.add(before, { change_category: 'undead', text: "- Remove the base creature's abilities that need a living body." });
  }
  if (patches && !patches.complete()) {
    warn('patch document: a step changed a part of the stat block it was not expected to; recording it again in full');
    // Quietly: the first pass has already given every other warning.
    return withWarn(undefined, () => applyTemplateNow(creature, template, selections, resolvers, fullRecorder));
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
// section above it, the size trait a size_increment renames, and the Recall Knowledge DCs
// and level_value items a level change moves.
// A target of any other shape (none in pfsrd2-data) reaches the whole stat block.
function unitsOf(effects, statBlock) {
  const units = new Set(['creature_type\0knowledge']);
  for (const eff of effects) {
    if (eff?.operation === 'select') continue;
    const target = eff?.target;
    if (typeof target !== 'string' || !/^\$\.[A-Za-z_]/.test(target) || target.includes('..')) return new Set(['*']);
    const [a, b] = segmentsOf(target);
    if (a === 'creature_type' && (b === undefined || b === 'level')) for (const [, [x, y]] of markedItems(statBlock)) units.add(isObject(statBlock[x]) ? `${x}${UNIT}${y}` : x);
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

// An answer with only an id, or empty lists, picks nothing: a client may clear a choice that way.
const picksSomething = (c) => ['option_indices', 'effects', 'spell_swaps'].some((k) => Array.isArray(c?.[k]) && c[k].length > 0)
  || Boolean(c?.skill);

// The template's choices, as Go lists them for the client to answer: every select effect with a selection whose
// conditional holds on the creature as the changes left it (4dqj: Air's sub-8th fly Speed is not offered at 9th).
// Its default applies only if offered; an answer to one not offered still applies, so a saved answer never becomes a
// bad selection, and it is listed with unmet: true (qrc8p), so the GM can see it and clear it.
function selectionList(rules, statBlock, chosen) {
  const answered = new Set(chosen.filter(picksSomething).map((c) => c.id));
  return (rules.changes ?? []).flatMap((change, ci) => (change.effects ?? []).flatMap((eff, ei) => {
    if (eff.operation !== 'select' || !isObject(eff.selection)) return [];
    const unmet = !evaluateConditional(statBlock, eff.conditional);
    if (unmet && !answered.has(`c${ci}/e${ei}`)) return [];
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
    if (unmet) sel.unmet = true;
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
const { OVERLAYS, NO_RULES } = (() => {
const character = (() => {
// pf2e:rules:character (labs.md §5): the root every character is the answers to. Its numbers, ranks and lists, the
// proficiency each ranked number takes, and the slots every character has (doc 14 §1, §2). Ancestries, heritages,
// backgrounds and classes fill it in through their overlays.




const ATTRIBUTES = ['str', 'dex', 'con', 'int', 'wis', 'cha'];
const SKILLS = Object.keys(SKILL_ATTRIBUTES);
// A rank node folds (doc 14 §3), so every rank the build reads is declared here, at untrained.
const RANK = { base: 0, data: { fold: 'rank' } };
const proficient = (target, rank) => ({ target, compute: PROFICIENCY, args: { rank } });
// A boost or flaw counts on boosts.<attribute>, and the modifier is worked out from it (Player Core p. 19).
const boosts = (id, level, count) => ({ id, level, count, distinct: true, options: ATTRIBUTES, effects: [{ target: 'boosts.{pick}', value: 1 }] });
// feat_kind: the slot's kind, for the character document (an archetype feat in a class slot is a class feat).
// A filter value { node: 'ancestry.trait' } reads the node's data.value (doc 14 §4).
// An ancestry feat has a trait the ancestry.feat_traits list holds (fc82.6): the ancestry's name, and a versatile
// heritage's own (Aiuvarin's aiuvarin and elf).
const ancestryFeat = (level) => ({ id: `ancestry-feat-${level}`, level, feat_kind: 'ancestry', from: { type: 'feat', any_trait: { list: 'ancestry.feat_traits', empty: 'choose an ancestry first' }, level: { max: level } } });


// Every character's Fist (Player Core p. 277), granted, shown while unarmed.fist is above 0: an animal attack replaces it.
const FIST = { name: 'Fist', entry_id: 'c01d2f4d-3983-4fe9-b945-8dd4ebdb6673', game_id: '41420393d7c15ebb1be50bdddce737fc', version: '1.0', book: 'Player Core', page: 277 };

return {
  id: 'pf2e:rules:character', name: 'Character', type: 'rule',
  // A granted resistance is bonus_type resistance: two to one type don't add, the highest counts (Player Core p. 408).
  // multiple_attack is a lower multiple attack penalty (Flurry, fc82.64): two of them don't add, the lowest penalty counts.
  // A granted Speed is bonus_type speed: a second climb Speed is another way to climb, so the faster counts (521-Architect,
  // #115). An increase ("+10 feet") is untyped and adds on top.
  stacking: { status: 'highest', circumstance: 'highest', item: 'highest', resistance: 'highest', speed: 'highest', familiar_abilities: 'highest', armor_specialization: 'highest', critical_specialization: 'highest', spell_rank: 'highest', strike_rank: 'highest', armor_rank: 'highest', multiple_attack: 'highest', die_step: 'highest' },
  nodes: {
    // What the character holds (fc82.2): published fields and overlays add entries; ancestry.senses is only the
    // ancestry's, for a heritage's 'or darkvision if your ancestry already has low-light vision'.
    'unarmed.fist': { base: 1 },
    // Weapon specialization's tier, not a proficiency: 0 none, 1 weapon specialization, 2 greater. It folds as a rank
    // does, so the higher feature wins whatever the order.
    'weapon_specialization': RANK,
    // Above 0, your level is your proficiency bonus with a weapon you're untrained in (Martial Experience, fc82.39).
    'weapons.untrained_level': { base: 0 },
    // The rank in your deity's favored weapon, which the deity's own line gives its Strikes (records.js deityRules, fc82.54), and
    // 1 for the skill your deity trains, which each class with a deity counts as its own.
    'rank.weapons.favored': RANK,
    ...Object.fromEntries(SKILLS.map((s) => [`deity.trains.${s}`, { base: 0 }])),
    // Its granted spells and domains, for a class's choices to read, and the font: the spells you can put in its slots. Two
    // fonts are a choice, so deity.font_choices is 1 (the count of the class's font choice).
    'deity.spells': { list: true }, 'deity.domains': { list: true }, 'deity.alternate_domains': { list: true }, 'deity.font': { list: true }, 'deity.font_choices': { base: 0 },
    // What a doctrine or feat gives Strikes with the favored weapon, and above 0 in simple if one is simple or unarmed.
    'favored.critical': { base: 0 }, 'favored.die_step': { base: 0 }, 'favored.simple': { base: 0 },
    // 1 for each Multilingual feat, which gives a Nomadic Halfling another language (fc82.40).
    'feats.multilingual': { base: 0 },
    // Sneak attack (the Rogue, fc82.41): its dice, and above 0 in any_weapon, any weapon within the Ruffian's die limit takes it.
    'sneak_attack.dice': { base: 0 }, 'sneak_attack.any_weapon': { base: 0 },
    // Above 0, a finesse melee Strike's damage can use Dexterity (Thief).
    'finesse_damage.dex': { base: 0 },
    // Critical specialization for weapons within the Ruffian's die limit; each Strike reads it with its own die.
    'critical_specialization.small_die': { base: 0 },
    // A grant of critical specialization for Strikes at master or better (0 or 1): the Fighter's Weapon Mastery. Each
    // Strike reads it with its own ranks (pf2e/strikes.js, fc82.17).
    'critical_specialization.master': RANK,
    // Whether armor specialization applies to medium and heavy armor (0 or 1): a class feature sets it, and each armor
    // reads its own category's (pf2e/armor.js).
    'armor_specialization.medium': RANK, 'armor_specialization.heavy': RANK,
    // Chain's and wood's numbers for when you're critically hit (fc82.18): bonus_type armor_specialization, the highest
    // counts. character.js shows each as an automatic ability; the consumer applies it.
    'armor_specialization.critical_reduction': { base: 0 }, 'armor_specialization.critical_retaliation': { base: 0 },
    // How many suits of armor are worn: each armor adds 1 (pf2e/armor.js), and the unarmored numbers count only at 0. You
    // wear one suit, so more is marked over_max (fc82.8). Explorer's Clothing counts too, so a "while unarmored" class
    // feature must read something else.
    'armor.worn': { base: 0, data: { max: 1 } },
    'armor.unarmored_bonus': { base: 0 },
    // Your rank in what you wear, or in unarmored defense (Outwit, fc82.64).
    'armor.rank': { base: 0 },
    // Above 0 from 17th level: Flurry's lower penalties with a weapon you're a master in, and Outwit's +4 with a Lore you are.
    'flurry.master': { base: 0 }, 'outwit.master': { base: 0 },
    // Innate spells (fc82.10): plain data, { id: '<tradition>:<spell>', name, tradition, cantrip, aonid, ref }, written by
    // character.js as '<Tradition> Innate Spells'.
    'spells.innate': { list: true },
    // Focus spells (fc82.42): plain data, { id: '<class>:<spell>', name, aonid, class, block, cantrip? }, written by character.js under block's
    // name. The focus pool is one point for each focus spell known that costs one, at most 3 (Player Core p. 298), worked
    // out from the list, so a spell two sources or classes give counts once; a focus cantrip costs none.
    'spells.focus': { list: true },
    focus_points: { base: 0 },
    // Reactions (fc82.13): plain data, { id, name, aonid, game_obj }, written by character.js under reactive_abilities.
    'abilities.reactive': { list: true },
    // Automatic abilities (fc82.14): plain data, { id, name, text?, aonid?, game_obj?, on?, printed? }, written by
    // character.js under automatic_abilities, or the Hit Points line's when on is 'hitpoints'.
    'abilities.automatic': { list: true },
    // What gaining a condition with a value changes it by (fc82.29): Bravery's -1 to frightened. gaining() reads it.
    ...Object.fromEntries(VALUED_CONDITIONS.map((k) => [`condition_gained.${k}`, { base: 0 }])),
    // A condition's value while one is on (fc82.29 part 2): only play() loads them. A finesse Strike's condition lines
    // read these, since its better attribute depends on every status penalty.
    ...Object.fromEntries(['clumsy', 'frightened', 'sickened'].map((k) => [`condition_value.${k}`, { base: 0 }])),
    // 1 for the class's key attribute (records.js keyEffects): a condition on that attribute reaches the class DC.
    ...Object.fromEntries(ATTRIBUTES.map((a) => [`key_attribute.${a}`, { base: 0 }])),
    languages: { list: true }, traits: { list: true }, senses: { list: true }, 'ancestry.senses': { list: true }, 'ancestry.feat_traits': { list: true },
    // A save's degree entries { from, to, traits?, text } (fc82.11, pf2e/degrees.js): Bravery, Battle Hardened.
    'degrees.saves.fortitude': { list: true }, 'degrees.saves.reflex': { list: true }, 'degrees.saves.will': { list: true },
    ...Object.fromEntries(SPEEDS.map((s) => [`speed.${s}`, { base: 0, data: { min: 5 } }])),
    // Every effect on one is a bonus_type resistance, so the highest counts.
    ...Object.fromEntries(RESISTANCES.map((r) => [`resistances.${r}`, { base: 0 }])),
    level: { base: 1, pointer: '/stat_block/creature_type/level' },
    ...Object.fromEntries(ATTRIBUTES.map((a) => [`attributes.${a}`, { base: 0, pointer: `/stat_block/statistics/${a}` }])),
    ...Object.fromEntries(ATTRIBUTES.map((a) => [`boosts.${a}`, { base: 0 }])),
    ...Object.fromEntries(['perception', 'saves.fortitude', 'saves.reflex', 'saves.will', 'class_dc',
      ...['unarmored', 'light', 'medium', 'heavy'].map((a) => `armor.${a}`),
      ...['unarmed', 'simple', 'martial', 'advanced'].map((w) => `weapons.${w}`), ...WEAPON_GROUPS.flatMap((g) => [`weapon_groups.${g}`, `weapon_groups_advanced.${g}`]),
      ...SKILLS.map((s) => `skills.${s}`)].map((n) => [`rank.${n}`, RANK])),
    // data.attribute: the attribute a check or DC is built on, for the conditions on it (conditions.js, fc82.29).
    perception: { base: 0, pointer: '/stat_block/senses/perception/value', data: { attribute: 'wis' } },
    'saves.fortitude': { base: 0, pointer: '/stat_block/defense/saves/fort/value', data: { attribute: 'con' } },
    'saves.reflex': { base: 0, pointer: '/stat_block/defense/saves/ref/value', data: { attribute: 'dex' } },
    'saves.will': { base: 0, pointer: '/stat_block/defense/saves/will/value', data: { attribute: 'wis' } },
    ac: { base: 10, pointer: '/stat_block/defense/ac/value', data: { attribute: 'dex' } },
    hp_max: { base: 0, pointer: '/stat_block/defense/hitpoints/0/hp' },
    // A penalty never takes a Speed below 5 feet, and a Speed of 0 stays 0 (data.min; "Penalties can't reduce your Speeds below 5 feet", Player Core p. 420).
    speed: { base: 0, data: { min: 5 }, pointer: '/stat_block/offense/speed/movement/0/value' },
    class_dc: { base: 10, pointer: '/character/class_dc' },
    // Innate spells (fc82.32, Player Core p. 298): "When you gain an innate spell, you become trained in the spell attack
    // modifier and spell DC statistics. At 12th level, these proficiencies increase to expert. Unless noted otherwise,
    // Charisma is your spellcasting attribute modifier for innate spells." The rank is outside rank.*, so it isn't in
    // proficiencies; character.js writes the numbers only on an innate spells block.
    // A spellcasting class's rank counts too, and the highest is used, never the sum (521-Architect; fc82.42).
    'spells.innate_rank': { base: 0 },
    'spells.innate_attack': { base: 0, data: { attribute: 'cha' } },
    'spells.innate_dc': { base: 10, data: { attribute: 'cha' } },
    // A skill's modifier; the host gives each one it lists a pointer (labs.md §7: the creature's skills list).
    ...Object.fromEntries(SKILLS.map((s) => [`skills.${s}`, { base: 0, data: { attribute: SKILL_ATTRIBUTES[s] } }])),
    // A skill trained before the class (fc82.38, 521-Architect): a background, or Skilled Human's pick, adds 1. Only
    // records that print no "if you're already trained" rule of their own; a give doesn't. The class's skills choice
    // gains a pick for each it also trains (Player Core p. 92). A rank, so a pick that is the only one to train a skill
    // before the class gives something, and one the background already trained doesn't (fc82.44, nothing_new).
    ...Object.fromEntries(SKILLS.map((s) => [`skills.before_class.${s}`, RANK])),
    // A skill the class trains, fixed or picked from its "X or Y" (never its free picks): each adds 1.
    ...Object.fromEntries(SKILLS.map((s) => [`skills.class_trains.${s}`, { base: 0 }])),
  },
  effects: [
    ...ATTRIBUTES.map((a) => ({ target: `attributes.${a}`, compute: BOOSTED, args: { raw: `boosts.${a}` } })),
    { target: 'perception', from: 'attributes.wis', bonus_type: 'ability' },
    proficient('perception', 'rank.perception'),
    // Unarmored AC (Player Core p. 271): Dex and unarmored defense, while no armor is worn; armor gives its own.
    proficient('armor.unarmored_bonus', 'rank.armor.unarmored'),
    { target: 'armor.rank', compute: WHILE_UNARMORED, args: { node: 'rank.armor.unarmored' }, bonus_type: 'armor_rank' },
    { target: 'ac', compute: WHILE_UNARMORED, args: { node: 'attributes.dex' }, bonus_type: 'ability' },
    { target: 'ac', compute: WHILE_UNARMORED, args: { node: 'armor.unarmored_bonus' } },
    ...[['fortitude', 'con'], ['reflex', 'dex'], ['will', 'wis']].flatMap(([s, a]) => [
      { target: `saves.${s}`, from: `attributes.${a}`, bonus_type: 'ability' },
      proficient(`saves.${s}`, `rank.saves.${s}`),
    ]),
    proficient('class_dc', 'rank.class_dc'),
    { target: 'focus_points', compute: FOCUS_POINTS },
    { target: 'spells.innate_rank', value: 1, bonus_type: 'spell_rank' },
    { target: 'spells.innate_rank', compute: FROM_LEVEL, args: { level: 12, value: 2 }, bonus_type: 'spell_rank' },
    ...['spells.innate_attack', 'spells.innate_dc'].flatMap((n) => [{ target: n, from: 'attributes.cha', bonus_type: 'ability' }, proficient(n, 'spells.innate_rank')]),
    ...SKILLS.flatMap((s) => [
      { target: `skills.${s}`, from: `attributes.${SKILL_ATTRIBUTES[s]}`, bonus_type: 'ability' },
      proficient(`skills.${s}`, `rank.skills.${s}`),
    ]),
  ],
  choices: [
    { id: 'level', level: 1, number: { min: 1, max: 20 }, node: 'level' },
    { id: 'ancestry', level: 1, from: { type: 'ancestry' } },
    // The ancestry's heritages and every versatile heritage, which names no ancestry (doc 14 §11).
    { id: 'heritage', level: 1, from: { type: 'heritage', ancestry: { node: 'ancestry.trait' } } },
    { id: 'background', level: 1, from: { type: 'background' } },
    { id: 'class', level: 1, from: { type: 'class' } },
    // Player Core p. 23 (ancestry feats at 1st and every 4 levels from 5th) and p. 19 (four boosts at 5th and every
    // 5 levels after).
    boosts('boosts-1', 1, 4), ...[5, 10, 15, 20].map((l) => boosts(`boosts-${l}`, l, 4)),
    ...[1, 5, 9, 13, 17].map(ancestryFeat),
  ],
  grants: [{ id: 'fist', ref: FIST, shown_while: 'unarmed.fist' }],
  // How a skill no record declared is built, once, when a pick or an effect with new: 'skill' first names it
  // (doc 14 §2). {new} is the skill's name. A new skill is a Lore, so it uses Int, and its name ends in _lore (fc82.45).
  // No class trains a Lore, so its before_class starts at 1: training one before the class gives no other pick.
  expansions: {
    skill: {
      names: { end: '_lore', text: 'not a skill or a Lore' },
      nodes: { 'skills.before_class.{new}': { base: 1, data: { fold: 'rank' } }, 'rank.skills.{new}': RANK, 'skills.{new}': { base: 0, data: { attribute: 'int' } } },
      effects: [
        { target: 'skills.{new}', from: 'attributes.int', bonus_type: 'ability' },
        proficient('skills.{new}', 'rank.skills.{new}'),
        { target: 'skills.{new}', compute: WHEN_RANKED, args: { rank: 'rank.skills.{new}', min: 3, node: 'outwit.master', value: 4 }, bonus_type: 'circumstance', situation: RECALL_PREY },
      ],
    },
  },
};

})();
const skilledHuman = (() => {
// Skilled Human (Player Core p. 63): "You become trained in one skill of your choice. At 5th level, you become an
// expert in the chosen skill."
return {
  entry_id: 'd8eeeb45-5435-4f0d-a2c6-25f836e6448d',
  choices: [{
    id: 'skill', level: 1, from: { list: 'skills' }, new: 'skill',
    effects: [{ target: 'rank.skills.{pick}', op: 'rank', value: 1 }, { target: 'rank.skills.{pick}', op: 'rank', value: 2, level: 5 },
      // Trained before the class (fc82.38): a class that trains it too gives another skill (Player Core p. 92).
      { target: 'skills.before_class.{pick}', op: 'rank', value: 1 }],
  }],
};

})();
const versatileHuman = (() => {
// Versatile Human (Player Core p. 63): a general feat. Prerequisites are checked, never enforced (pf2e/prerequisites.js).
return {
  entry_id: '491237f3-88b1-41dd-a361-0168cec23441',
  choices: [{
    id: 'general-feat', level: 1, feat_kind: 'general', from: { type: 'feat', traits: ['general'], level: { max: 1 } },
    text: 'Select a general feat of your choice for which you meet the prerequisites.',
  }],
};

})();
const ancientElf = (() => {
// Ancient Elf (Player Core p. 47): a multiclass dedication feat at any level. "Other than your own" and its other
// prerequisites are checked, never enforced (pf2e/prerequisites.js).
return {
  entry_id: 'e807decf-e047-424c-92b9-6b5ccb07cc8b',
  choices: [{
    id: 'dedication', level: 1, from: { type: 'feat', traits: ['multiclass', 'dedication'] },
    text: "Choose a class other than your own. You gain the multiclass dedication feat for that class, even though you don't meet its level prerequisite. You must still meet its other prerequisites to gain the feat.",
  }],
};

})();
const arcticElf = (() => {
// Arctic Elf (Player Core p. 47): cold resistance equal to half your level (minimum 1).


return {
  entry_id: 'da76f769-a655-4a4c-8bbd-423d921c2cfc',
  effects: [{ target: 'resistances.cold', compute: HALF_LEVEL_MIN_1, bonus_type: 'resistance' }],
  not_encoded: ['You treat environmental cold effects as if they were one step less extreme (incredible cold becomes extreme, extreme cold becomes severe, and so on).'],
};

})();
const cavernElf = (() => {
// Cavern Elf (Player Core p. 47): "You gain darkvision."
return {
  entry_id: '99ef10b3-b26c-4e15-a7f6-c614dbf5920d',
  effects: [{ target: 'senses', op: 'add', entry: { id: 'darkvision', name: 'Darkvision' } }],
};

})();
const seerElf = (() => {
// Seer Elf (Player Core p. 47).
return {
  entry_id: '505e29f9-9b79-4fa2-b21b-60c7720c3cac',
  effects: [
    // "You can cast the detect magic cantrip as an arcane innate spell at will" (its own text; the spell is Player Core p. 323):
    // fc82.10.
    { target: 'spells.innate', op: 'add', entry: { id: 'arcane:detect_magic', name: 'detect magic', tradition: 'arcane', cantrip: true, aonid: 1485,
      ref: { game_id: 'fffe93b42ee63fd14eb6c0a2741c77b4', entry_id: 'f99ef092-b18b-4ff5-b1d4-81971060e436', version: '1.0' } } },
    // "a +1 circumstance bonus to checks to Identify Magic and to Decipher Writing of a magical nature. These skill actions
    // typically use the Arcana, Nature, Occultism, or Religion skill" (its own text): a switch on those four (fc82.12).
    ...['arcana', 'nature', 'occultism', 'religion'].map((s) => ({ target: `skills.${s}`, value: 1, bonus_type: 'circumstance', situation: 'to Identify Magic or Decipher Writing of a magical nature' })),
  ],
};

})();
const whisperElf = (() => {
// Whisper Elf (Player Core p. 47): the Seek bonus is a switch (fc82.12); its closing limit covers it and the flat checks.
return {
  entry_id: 'e4b25327-329d-4d2e-b62d-19e862bdffa7',
  effects: [{ target: 'perception', value: 2, bonus_type: 'circumstance', situation: 'to Seek hidden or undetected creatures within 30 feet' }],
  not_encoded: [
    'When you target an opponent that is concealed from you or hidden from you, the flat check DC is 3 for a concealed target or 9 for a hidden one.',
    'Neither the Seek bonus nor the flat checks apply if you can\'t hear or if the creature is incapable of making sound.',
  ],
};

})();
const woodlandElf = (() => {
// Woodland Elf (Player Core p. 47): situational.
return {
  entry_id: '3d12852b-23d9-48fd-b61a-88a90e3ae47e',
  not_encoded: [
    'When Climbing trees, vines and other foliage, you move at half your Speed on a success and full Speed on a critical success (full Speed on a success with Quick Climb), unless using a climb Speed.',
    'You can always Take Cover within forest terrain, even if you\'re not next to an obstacle.',
  ],
};

})();
const aiuvarin = (() => {
// Aiuvarin (Player Core p. 82), a versatile heritage: "You gain the elf trait, the aiuvarin trait, and low-light
// vision. In addition, when you gain an ancestry feat, you can choose from aiuvarin and elf feats in addition to those
// from your ancestry."
const add = (target, id, name) => ({ target, op: 'add', entry: { id, name } });

return {
  entry_id: 'f809e629-fa42-4fe3-b0d0-3eec54536c0d',
  effects: [
    add('traits', 'elf', 'Elf'), add('traits', 'aiuvarin', 'Aiuvarin'),
    add('senses', 'low_light_vision', 'Low-Light Vision'),
    add('ancestry.feat_traits', 'aiuvarin', 'Aiuvarin'), add('ancestry.feat_traits', 'elf', 'Elf'),
  ],
};

})();
const dhampir = (() => {
// Dhampir (Player Core 2 p. 42), a versatile heritage: the dhampir trait; "low-light vision, or you gain darkvision if
// your ancestry already has low-light vision" (doc 14 §11's instead); dhampir feats as ancestry feats.
const add = (target, id, name, extra = {}) => ({ target, op: 'add', entry: { id, name }, ...extra });

return {
  entry_id: 'ce272ec7-4dfe-484e-a132-c07aad052346',
  effects: [
    add('traits', 'dhampir', 'Dhampir'),
    add('senses', 'low_light_vision', 'Low-Light Vision', { instead: { has: 'low_light_vision', in: 'ancestry.senses', entry: { id: 'darkvision', name: 'Darkvision' } } }),
    add('ancestry.feat_traits', 'dhampir', 'Dhampir'),
    // "You have the void healing ability": on the Hit Points line, linked, as Monster Core's undead have it (fc82.14).
    { target: 'abilities.automatic', op: 'add', entry: { id: 'void_healing', name: 'void healing', aonid: 83, game_obj: 'MonsterAbilities', on: 'hitpoints' } },
  ],
};

})();
const playerCoreHeritages = (() => {
// The heritages of the Dwarf, Gnome, Goblin, Halfling, Leshy and Orc, and the versatile Changeling, Nephilim and Dromaar
// (Player Core pp. 43-83, fc82.40). Each was read in full. The six ancestries' own numbers come from print. A rule that
// changes no number is an automatic ability named for its heritage, as print gives it no name (doc 14 §11, fc82.14).



const SAVES = ['fortitude', 'reflex', 'will'];
const add = (target, id, name, extra = {}) => ({ target, op: 'add', entry: { id, name }, ...extra });
const ability = (id, name, text) => ({ target: 'abilities.automatic', op: 'add', entry: { id, name, text } });
const DARKVISION = add('senses', 'darkvision', 'Darkvision');
const LOW_LIGHT = add('senses', 'low_light_vision', 'Low-Light Vision');
// "low-light vision, or you gain darkvision if your ancestry already has low-light vision"
const LOW_LIGHT_OR_DARK = { ...LOW_LIGHT, instead: { has: 'low_light_vision', in: 'ancestry.senses', entry: { id: 'darkvision', name: 'Darkvision' } } };
const versatile = (traits) => traits.flatMap(([id, name]) => [add('traits', id, name), add('ancestry.feat_traits', id, name)]);
const resistance = (type) => ({ target: `resistances.${type}`, compute: HALF_LEVEL_MIN_1, bonus_type: 'resistance' });
const circumstance = (target, value, when) => ({ target, value, bonus_type: 'circumstance', ...when });
const saves = (value, when) => SAVES.map((s) => circumstance(`saves.${s}`, value, when));
const better = (save, id, text, more) => ({ target: `degrees.saves.${save}`, op: 'add', entry: { id, from: 'success', to: 'critical_success', ...more, text } });
// Trained before the class, with no "already trained" rule of its own (fc82.38).
const trained = (skill) => [{ target: `rank.skills.${skill}`, op: 'rank', value: 1 }, { target: `skills.before_class.${skill}`, op: 'rank', value: 1 }];
const feat = (id, name, entry_id, game_id, page, kind, more = {}) => ({ id, level: 1, feat_kind: kind, ref: { name, entry_id, game_id, version: '1.0', book: 'Player Core', page }, ...more });
const attack = (id) => ({ id, ref: { id: `pf2e:heritage-attack:${id}` } });
const HEAT = 'You treat environmental heat effects as if they were one step less extreme (incredible heat becomes extreme, extreme heat becomes severe, and so on).';
const COLD = 'You treat environmental cold effects as if they were one step less extreme (incredible cold becomes extreme, extreme cold becomes severe, and so on).';
// Rock Dwarf and Root Leshy print the same +2 on two DCs and on saves; each DC is 10 + its save.
const FIRM = [...['fortitude', 'reflex'].map((s) => circumstance(`saves.${s}`, 2, { situation: 'for your DC against Reposition, Shove, or Trip' })),
  ...saves(2, { against: 'effects that would move you or knock you prone' })];

return [
  // Dwarf, p. 43.
  // Ancient-Blooded: Call on Ancient Blood itself is read from print, with the reactions.
  { entry_id: 'a1fa9a7f-8955-4959-9fc6-9caa69d19396', effects: saves(1, { situation: 'after Call on Ancient Blood, until the end of the turn' }) },
  // Death Warden: "the void trait or was created by an undead creature", so two entries.
  { entry_id: 'b1842701-71f1-4c97-b51a-31aa31095bd6',
    effects: SAVES.flatMap((s) => [['void', { traits: ['void'] }], ['undead', { against: 'effects created by undead creatures' }]].map(([id, more]) => better(s, `death-warden-dwarf-${id}`,
      'If you roll a success on a saving throw against an effect that has the void trait or was created by an undead creature, you get a critical success instead.', more))) },
  // Forge.
  { entry_id: 'f06307a7-3ac5-4ba7-a307-05b93a6af7d6', effects: [resistance('fire')], not_encoded: [HEAT] },
  // Rock.
  { entry_id: 'dac5b08d-e28b-4da6-ba9a-f6d9f69a1daa',
    nodes: { 'heritage.rock_dwarf': { base: 0 } }, // Steadying Stone reads it (feat/druid.js)
    effects: [{ target: 'heritage.rock_dwarf', value: 1 }, ...FIRM, ability('rock_dwarf', 'Rock Dwarf', 'If any effect would force you to move 10 feet or more, you are moved only half the distance.')] },
  // Strong-Blooded.
  { entry_id: 'a11faa43-68bd-4665-8811-c92464e206ea',
    effects: [resistance('poison'), ability('strong_blooded_dwarf', 'Strong-Blooded Dwarf', 'Each of your successful saving throws against a poison affliction reduces its stage by 2, or by 1 for a virulent poison. Each critical success against an ongoing poison reduces its stage by 3, or by 2 for a virulent poison.')] },

  // Gnome, p. 51.
  // Chameleon.
  { entry_id: '80e8ab13-3762-4c31-9133-2630a7154adf', effects: [circumstance('skills.stealth', 2, { situation: 'after shifting your coloration to match your surroundings' })] },
  // Fey-touched. It keeps the gnome and humanoid traits.
  { entry_id: '17eca4ab-5c39-48d7-af15-2bfc3c79edc7', effects: [add('traits', 'fey', 'Fey')],
    not_encoded: ["Fey-touched Gnome: a primal cantrip of your choice as an innate spell, which you can change once per day, waits for class spellcasting, so it isn't on the sheet"] },
  // Sensate.
  { entry_id: '02cef1f5-0ee6-4ea1-83cd-95b7f1818ef3',
    effects: [{ target: 'senses', op: 'add', entry: { id: 'scent', name: 'Scent', acuity: 'imprecise', range: 30 } },
      circumstance('perception', 2, { situation: 'to locate an undetected creature within the range of your scent' })],
    not_encoded: ["Sensate Gnome: \"The GM will usually double the range if you're downwind from the creature or halve the range if you're upwind.\" The sheet shows 30 feet"] },
  // Umbral.
  { entry_id: '03ad7986-64c3-40ba-9067-ba7f456700f3', effects: [DARKVISION] },
  // Wellspring.
  { entry_id: '978d0095-81ab-4641-bec1-ea6ccbf470f8',
    not_encoded: ["Wellspring Gnome: an arcane, divine or occult cantrip of your choice as an innate spell waits for class spellcasting, so it isn't on the sheet",
      'Wellspring Gnome: "Whenever you gain a primal innate spell from a gnome ancestry feat, change its tradition from primal to your chosen tradition." Not on the sheet'] },

  // Goblin, p. 55.
  // Charhide.
  { entry_id: '5ba57f0c-9dad-42be-a9ae-2f3c7fc1d951', effects: [resistance('fire'), ability('charhide_goblin', 'Charhide Goblin', 'Your flat check to remove persistent fire damage is DC 10 instead of DC 15, which is reduced to DC 5 if another creature uses a particularly appropriate action to help.')] },
  // Irongut. "When you roll a success on a Fortitude save affected by this bonus": the same limit, ingested.
  { entry_id: '7a03354e-0396-4df6-9c95-30b222cd0dbb',
    effects: [...saves(2, { against: 'afflictions and the sickened condition, from something you ingested' }),
      better('fortitude', 'irongut-goblin', 'When you roll a success on a Fortitude save affected by this bonus, you get a critical success instead.', { against: 'afflictions and the sickened condition, from something you ingested' }),
      ability('irongut_goblin', 'Irongut Goblin', 'You can keep yourself fed with poor meals in a settlement as long as garbage is readily available, without using the Subsist downtime activity. You can eat and drink things when you are sickened.')] },
  // Razortooth.
  { entry_id: 'ccfb5608-a5db-4057-a122-0b227cb3fae2', grants: [attack('jaws')] },
  // Snow.
  { entry_id: '9d58452e-4a36-4a07-b5dd-c0826682e697', effects: [resistance('cold')], not_encoded: [COLD] },
  // Unbreakable: "10 Hit Points from your ancestry instead of 6".
  { entry_id: '2f0cbd8f-a0bb-439f-a2db-dfbad427da5f',
    effects: [{ target: 'hp_max', value: 4 }, ability('unbreakable_goblin', 'Unbreakable Goblin', 'When you fall, reduce the falling damage you take as though you had fallen half the distance.')] },

  // Halfling, p. 59.
  // Gutsy.
  { entry_id: '23ee24be-b683-4c07-bdfb-d8088f867ac3',
    effects: SAVES.map((s) => better(s, 'gutsy-halfling', 'When you roll a success on a saving throw against an emotion effect, you get a critical success instead.', { traits: ['emotion'] })) },
  // Hillock.
  { entry_id: '58140768-aec4-4ae9-bece-873b313a90a4',
    effects: [ability('hillock_halfling', 'Hillock Halfling', 'When you regain Hit Points overnight, add your level to the Hit Points regained. When anyone uses the Medicine skill to Treat your Wounds, you can eat a snack to add your level to the Hit Points you regain from their treatment.')] },
  // Jinxed. Jinx's DC gets its own line from print (class DC or spell DC).
  { entry_id: '25cbb727-0d52-40b1-9a63-8adcc2cfe302',
    not_encoded: ['Jinxed Halfling: the Jinx action isn\'t on the sheet', 'Jinxed Halfling: "You can never take the Halfling Luck feat" isn\'t checked'] },
  // Nomadic. feats.multilingual is 1 for each Multilingual feat.
  { entry_id: '3098e09d-2a99-425a-9a3d-35b69ccc9dda',
    choices: [{ id: 'languages', level: 1, count: { node: 'feats.multilingual', plus: 2, min: 2 }, distinct: true, from: { list: 'languages' }, options: [...COMMON_LANGUAGES, ...UNCOMMON_LANGUAGES], access: true,
      text: 'You gain two additional languages of your choice, chosen from among the common and uncommon languages available to you, and every time you take the Multilingual feat, you gain another new language.',
      effects: [{ target: 'languages', op: 'add', entry: { id: '{pick}' } }] }] },
  // Twilight.
  { entry_id: '55f9760d-528d-4e50-b63a-a3a02c33448a', effects: [LOW_LIGHT] },
  // Wildwood.
  { entry_id: '19656359-a482-44ef-99b0-1df7e4ea7a8b',
    effects: [ability('wildwood_halfling', 'Wildwood Halfling', 'You ignore any difficult terrain caused by plants and fungi, such as bushes, vines, and undergrowth.')] },

  // Leshy, pp. 67-68.
  // Cactus.
  { entry_id: 'f78fa3a3-f794-464b-90d2-90f569447153', grants: [attack('spine')] },
  // Fruit.
  { entry_id: '14ae90d6-2dd5-44a6-aa1c-00e554e9a633',
    effects: [ability('fruit_leshy', 'Fruit Leshy', 'At dawn each day, a new fruit ripens. You or an ally can remove this fruit as an Interact action. If a living creature that can derive sustenance from fruit consumes it as an Interact action within the next hour, they regain 1d8 Hit Points, plus an additional 1d8 Hit Points for every 2 of your levels beyond 1st. This effect has the healing and vitality traits.')] },
  // Fungus: "You lose the plant trait and gain the fungus trait."
  { entry_id: 'c033ac0d-3ca1-4497-b6d8-323a759283b2', effects: [DARKVISION, { target: 'traits', op: 'remove', entry: { id: 'plant' } }, add('traits', 'fungus', 'Fungus')] },
  // Gourd.
  { entry_id: 'dc27f22b-b4b9-4a3e-bcab-c18298e1bf2e',
    effects: [ability('gourd_leshy', 'Gourd Leshy', 'You can store a collection of up to 1 Bulk of objects within your head. If you store only one object within your head, you can draw it effortlessly into your hand as part of another action to use the object. Drawing the item grants this other action the manipulate trait.')],
    not_encoded: ['Gourd Leshy: "The DC of checks to Steal objects from inside your head increases by 4." Not on the sheet'] },
  // Leaf.
  { entry_id: 'f23ed33e-b922-4874-a2f9-b0a4bb4df2c1', effects: [ability('leaf_leshy', 'Leaf Leshy', 'You take no damage from falling, regardless of the distance you fall.')] },
  // Lotus.
  { entry_id: 'fb072273-5fd5-4065-acd2-cbe967db5939',
    effects: [ability('lotus_leshy', 'Lotus Leshy', "You can walk on the surface of still water and other non-damaging liquids, moving at half your normal Speed. You can also attempt to Balance to move across the surface of flowing water, using the DC of a Swim check to move through the water. When you do this, you can't move faster than half your Speed, and if you fail or critically fail, you fall into the water rather than the normal effects.")] },
  // Root: "10 Hit Points from your ancestry instead of 8".
  { entry_id: '75485a69-139c-4a8c-912f-867170f8acd9',
    effects: [{ target: 'hp_max', value: 2 }, ...FIRM, ability('root_leshy', 'Root Leshy', 'You can go without sunlight for 2 weeks before you begin to starve.')] },
  // Seaweed.
  { entry_id: '04e8fef4-c41e-4125-9450-db077cdb78e4',
    effects: [{ target: 'speed.swim', value: 20, bonus_type: 'speed' }, { target: 'speed', value: -5 }, ability('seaweed_leshy', 'Seaweed Leshy', 'You can always breathe underwater.')] },
  // Vine.
  { entry_id: '7a497702-262c-4743-9fa7-0ecb4706f49c',
    effects: [ability('vine_leshy', 'Vine Leshy', 'You do not need to have any hands free to Climb. Additionally, if you roll a success on an Athletics check to Climb, you get a critical success instead.')] },

  // Orc, p. 71.
  // Badlands.
  { entry_id: 'af9811b1-8cb7-48e3-bf5f-13558766f014', effects: [ability('badlands_orc', 'Badlands Orc', 'You can Hustle twice as long while exploring before you have to stop.')], not_encoded: [HEAT] },
  // Battle-Ready.
  { entry_id: '5ad28649-88aa-44ae-9596-a664a7089324', effects: trained('intimidation'),
    grants: [feat('intimidating-glare', 'Intimidating Glare', '3263e0c1-1e76-4361-8f05-b89483815eec', 'ba2f7b988d36aeb75bd81756c9d66227', 257, 'skill')] },
  // Deep.
  { entry_id: 'c67a81d4-6e65-4898-a6a4-d0fa5a377216',
    grants: [feat('terrain-expertise', 'Terrain Expertise', '46960020-566e-4dab-892d-3d1d497442c2', 'b42f57f9ce95d3831291936f35a4dc0e', 263, 'skill', { answers: { terrain: { value: 'underground', name: 'Underground' } } }),
      feat('combat-climber', 'Combat Climber', '688af897-6419-462a-9f05-5ea5f5d7ca93', '4edd4477c372dc0091e2a47b7a62489d', 253, 'skill')] },
  // Grave.
  { entry_id: '98e89e2d-ae27-46e6-aa70-647bcff57098', effects: [resistance('void'), ...saves(1, { against: 'death or void effects' })] },
  // Hold-Scarred: "12 Hit Points from your ancestry instead of 10".
  { entry_id: 'ecc0828c-62fd-443f-bc2c-7a008e360406', effects: [{ target: 'hp_max', value: 2 }],
    grants: [feat('diehard', 'Diehard', '3885f116-af47-4f6b-b236-50ad6e8860f4', '7997399761c0c033bf148403c9380631', 254, 'general')] },
  // Rainfall.
  { entry_id: 'c5b2932e-e478-4e56-88cb-a063cdcab27c', effects: [circumstance('skills.athletics', 2, { situation: 'to Climb or Swim' }), ...saves(1, { against: 'diseases' })] },
  // Winter.
  { entry_id: 'e842f763-d1f8-4d70-9ca7-cef6b2631721', effects: trained('survival'), not_encoded: [COLD] },

  // Versatile: Changeling, p. 76; Nephilim, p. 79; Dromaar, p. 83.
  { entry_id: '314f0728-4d10-4cd8-83fe-30a67623e76c', effects: [...versatile([['changeling', 'Changeling']]), LOW_LIGHT_OR_DARK] },
  { entry_id: '375fca86-764c-4e1d-9e51-884bb4529bdf', effects: [...versatile([['nephilim', 'Nephilim']]), LOW_LIGHT_OR_DARK] },
  { entry_id: 'f86e9dd6-c37d-4f98-9d0f-b56ccc891a32', effects: [...versatile([['orc', 'Orc'], ['dromaar', 'Dromaar']]), LOW_LIGHT] },
];

})();
const climbingAnimal = (() => {
// Climbing Animal (Howl of the Wild p. 24): "You have a land Speed of 20 feet, a climb Speed of 20 feet" and "one animal attack of your choice (typically claw, fist, or jaws;
// see the sidebar)". Any of the 11 may be picked, the typical ones listed first; the pick replaces the root's Fist.


return {
  entry_id: 'f6f2c69a-394f-4846-a2d1-fac38b0a4c36',
  effects: [
    { target: 'speed', value: 20, bonus_type: 'speed' },
    { target: 'speed.climb', value: 20, bonus_type: 'speed' },
  ],
  choices: [
    animalAttack(['claw', 'fist', 'jaws']),
  ],
};

})();
const flyingAnimal = (() => {
// Flying Animal (Howl of the Wild p. 24): "You have a land Speed of 20 feet" and "one animal attack of your choice (typically beak, claw, jaws, talon, or wing;
// see the sidebar)". Any of the 11 may be picked, the typical ones listed first; the pick replaces the root's Fist.


return {
  entry_id: 'd93ea507-e165-4afc-b0d3-143d8d5826cd',
  effects: [
    { target: 'speed', value: 20, bonus_type: 'speed' },
    // Print gives the rule no name, so it takes the heritage's (521-Architect, fc82.14).
    { target: 'abilities.automatic', op: 'add', entry: { id: 'flying_animal', name: 'Flying Animal', text: 'You can still slow your descent, so you take no damage from falling, regardless of the distance you fall.' } },
  ],
  choices: [
    animalAttack(['beak', 'claw', 'jaws', 'talon', 'wing']),
  ],
};

})();
const runningAnimal = (() => {
// Running Animal (Howl of the Wild p. 24): "You have a land Speed of 30 feet" and "one animal attack of your choice (typically claw, jaws, or tail;
// see the sidebar)". Any of the 11 may be picked, the typical ones listed first; the pick replaces the root's Fist.


return {
  entry_id: 'd2484cce-1320-41c7-b2aa-4ca8523a12ef',
  effects: [
    { target: 'speed', value: 30, bonus_type: 'speed' },
  ],
  choices: [
    animalAttack(['claw', 'jaws', 'tail']),
  ],
};

})();
const swimmingAnimal = (() => {
// Swimming Animal (Howl of the Wild p. 24): "Choose if you are aquatic or water-dwelling" and "one animal attack of your choice (typically claw, jaws, or tail;
// see the sidebar)". Any of the 11 may be picked, the typical ones listed first; the pick replaces the root's Fist.


return {
  entry_id: 'c565ca75-fc27-43c5-86e1-07c70463efc5',
  choices: [
    animalAttack(['claw', 'jaws', 'tail']),
    { id: 'form', level: 1, from: { type: 'option', traits: ['swimming_animal'] } },
  ],
};

})();
const awakenedAnimal = (() => {
// Awakened Animal (Howl of the Wild p. 23): its Hit Points by size, boosts, flaw, languages and size come from print
// (mergeOverlay). Its abilities change no numbers: on the sheet, their text read from the printed record (fc82.14).
const printed = (id, name) => ({ target: 'abilities.automatic', op: 'add', entry: { id, name, printed: true } });

return {
  entry_id: '54557095-0c79-4259-a509-b091c6104178',
  effects: [printed('awakened_form', 'Awakened Form'), printed('awakened_mind', 'Awakened Mind')],
};

})();
const playerCoreAncestries = (() => {
// The named features of the Dwarf, Halfling and Leshy (Player Core pp. 43, 59, 67, fc82.40); everything else about the
// eight Player Core ancestries comes from print. Each is on the sheet with its printed text. The free clan dagger is the
// player's to equip, so it takes runes and can be lost as any weapon can.
const printed = (id, name) => ({ target: 'abilities.automatic', op: 'add', entry: { id, name, printed: true } });

return [
  { entry_id: '6055c3be-dfba-4c48-89eb-bb164c819ff1', effects: [printed('clan_dagger', 'Clan Dagger')] },
  // Whisper Elf's switch, by the same label.
  { entry_id: 'eba37b80-2328-4b99-b3c2-c2baf19e2c8e',
    effects: [printed('keen_eyes', 'Keen Eyes'), { target: 'perception', value: 2, bonus_type: 'circumstance', situation: 'to Seek hidden or undetected creatures within 30 feet' }] },
  { entry_id: '13f4435f-3aa6-4bab-af49-bf14ba286da8', effects: [printed('plant_nourishment', 'Plant Nourishment')] },
];

})();
const fist = (() => {
// Fist (Player Core p. 277): its Strike from its printed mode (pf2e/strikes.js). The root grants it to every character.
// It's repeatable: an Awakened Animal that picks Fist as its animal attack has the root's too, which the pick hides.
return {
  entry_id: 'c01d2f4d-3983-4fe9-b945-8dd4ebdb6673',
  repeatable: true,
  strikes: { melee: { mode: 'melee' } },
};

})();
const fistLegacy = (() => {
// The Core Rulebook's Fist (p. 280), legacy. It has the Unarmed trait, so an Awakened Animal's attack choice can pick it;
// picked there, it is the attack "instead of the fist" (Howl of the Wild), so it hides the root's Player Core Fist as an
// animal attack does (521-Architect, fc82.33). Repeatable, as the Player Core Fist is.
return {
  entry_id: 'fb61fdf4-9df7-494c-820c-81b5004f211d',
  repeatable: true,
  strikes: { melee: { mode: 'melee' } },
  effects: [{ target: 'unarmed.fist', value: -1 }],
};

})();
const shieldBash = (() => {
// Shield Bash (Player Core p. 278; Core Rulebook p. 281): every published shield grants it (records.js shieldRules,
// fc82.35). Repeatable, so a second shield's bash isn't marked repeated; its Strike comes from print (pf2e/strikes.js).
return [
  { entry_id: 'f3a4b34e-a8ff-4746-8a9d-f3fce388a8ec', repeatable: true },
  { entry_id: '17dffdd8-c58c-407d-a12b-805675004697', repeatable: true },
];

})();
const animalAttacks = (() => {
// The Animal Attacks sidebar of Awakened Animal (Howl of the Wild, the entry from p. 23; pfsrd2-data's
// awakened_animal.json), the attacks it lists besides the published Fist: "a special unarmed
// attack instead of the fist unarmed attack humanoids typically gain. This attack is in the brawling weapon group."
// Each is a record of our own, written in the published weapon shape so its Strike comes from print as a weapon's
// does (pf2e/strikes.js); test/printed-rules.test.js compares them with the published table.
const TYPES = { B: 'bludgeoning', P: 'piercing', S: 'slashing' };
const attack = (name, die, type, traits) => ({
  id: `pf2e:animal-attack:${name.toLowerCase()}`,
  repeatable: true,
  strikes: { melee: { mode: 'melee' } },
  // It replaces the root's Fist.
  effects: [{ target: 'unarmed.fist', value: -1 }],
  json: {
    name, type: 'weapon', sources: [{ name: 'Howl of the Wild', page: 23, type: 'source' }],
    stat_block: {
      traits: traits.map((t) => ({ name: t, type: 'trait' })),
      statistics: { category: 'Unarmed', subtype: 'statistics', type: 'stat_block_section' },
      offense: { weapon_modes: [{
        subtype: 'melee', type: 'stat_block_section', weapon_type: 'Melee', weapon_group: { name: 'Brawling', type: 'weapon_group' },
        damage: [{ damage_type: TYPES[type], dice_count: 1, die_size: die, formula: `1d${die}`, subtype: 'attack_damage', type: 'stat_block_section' }],
      }] },
    },
  },
});

return [
  attack('Antler', 6, 'P', ['Finesse', 'Unarmed']),
  attack('Beak', 6, 'P', ['Finesse', 'Unarmed']),
  attack('Claw', 4, 'S', ['Agile', 'Finesse', 'Unarmed']),
  attack('Fangs', 6, 'P', ['Finesse', 'Unarmed']),
  attack('Horn', 6, 'P', ['Finesse', 'Unarmed']),
  attack('Jaws', 6, 'P', ['Finesse', 'Unarmed']),
  attack('Tail', 6, 'B', ['Finesse', 'Trip', 'Unarmed']),
  attack('Talon', 4, 'P', ['Agile', 'Finesse', 'Unarmed']),
  attack('Tongue', 6, 'B', ['Finesse', 'Unarmed']),
  attack('Wing', 4, 'B', ['Agile', 'Finesse', 'Unarmed']),
];

})();
const heritageAttacks = (() => {
// Unarmed attacks a heritage gives as text (Player Core, fc82.40): Razortooth Goblin's jaws (p. 55) and Cactus Leshy's
// spine (p. 67), each "1d6 piercing damage ... in the brawling group and ... the finesse and unarmed traits". Records of
// our own in the published weapon shape, as the animal attacks are, but beside the Fist: they don't replace it.
const attack = (name, page) => ({
  id: `pf2e:heritage-attack:${name.toLowerCase()}`,
  repeatable: true,
  strikes: { melee: { mode: 'melee' } },
  json: {
    name, type: 'weapon', sources: [{ name: 'Player Core', page, type: 'source' }],
    stat_block: {
      traits: ['Finesse', 'Unarmed'].map((t) => ({ name: t, type: 'trait' })),
      statistics: { category: 'Unarmed', subtype: 'statistics', type: 'stat_block_section' },
      offense: { weapon_modes: [{
        subtype: 'melee', type: 'stat_block_section', weapon_type: 'Melee', weapon_group: { name: 'Brawling', type: 'weapon_group' },
        damage: [{ damage_type: 'piercing', dice_count: 1, die_size: 6, formula: '1d6', subtype: 'attack_damage', type: 'stat_block_section' }],
      }] },
    },
  },
});

return [attack('Jaws', 55), attack('Spine', 67)];

})();
const witchsArmaments = (() => {
// The unarmed attacks of Witch's Armaments (Player Core p. 186, fc82.58), records of our own beside the Fist, as a
// heritage's are (heritage_attacks.js). Print gives Iron Teeth no traits.
const attack = (id, name, die, type, traits) => ({
  id: `pf2e:witchs-armament:${id}`,
  repeatable: true,
  strikes: { melee: { mode: 'melee' } },
  json: {
    name, type: 'weapon', sources: [{ name: 'Player Core', page: 186, type: 'source' }],
    stat_block: {
      traits: traits.map((t) => ({ name: t, type: 'trait' })),
      statistics: { category: 'Unarmed', subtype: 'statistics', type: 'stat_block_section' },
      offense: { weapon_modes: [{
        subtype: 'melee', type: 'stat_block_section', weapon_type: 'Melee', weapon_group: { name: 'Brawling', type: 'weapon_group' },
        damage: [{ damage_type: type, dice_count: 1, die_size: die, formula: `1d${die}`, subtype: 'attack_damage', type: 'stat_block_section' }],
      }] },
    },
  },
});

return [
  attack('eldritch_nails', 'Nails', 6, 'slashing', ['Agile', 'Unarmed']),
  attack('iron_teeth', 'Jaws', 8, 'piercing', []),
  attack('living_hair', 'Hair', 4, 'bludgeoning', ['Agile', 'Disarm', 'Finesse', 'Trip', 'Unarmed']),
];

})();
const swimmingAnimalForms = (() => {
// Swimming Animal (Howl of the Wild p. 24): "Choose if you are aquatic or water-dwelling." Each is a record of our own,
// since print gives each option its own trait, Speeds and choice.
const add = (target, id, name) => ({ target, op: 'add', entry: { id, name } });
const source = { book: 'Howl of the Wild', page: 24 };

return [
  {
    id: 'pf2e:option:swimming-animal:aquatic', name: 'Aquatic', type: 'option', traits: ['swimming_animal'], source,
    // The trait is the rule, so it carries its link (Player Core's aquatic trait, fc82.14).
    effects: [{ target: 'traits', op: 'add', entry: { id: 'aquatic', name: 'Aquatic', aonid: 533, game_id: '978beb291b7b1c2b3bd65e46fa769e12', entry_id: '39079c38-3252-4884-b6fd-ca734419be16' } },
      { target: 'speed.swim', value: 30, bonus_type: 'speed' }],
  },
  {
    id: 'pf2e:option:swimming-animal:water-dwelling', name: 'Water-dwelling', type: 'option', traits: ['swimming_animal'], source,
    // "if you can move on land, you have base Speed of 20 feet": the player says whether it can.
    nodes: { 'option.{app}.land.yes': { base: 20 }, 'option.{app}.land.no': { base: 0 } },
    effects: [{ target: 'speed.swim', value: 20, bonus_type: 'speed' },
      { target: 'abilities.automatic', op: 'add', entry: { id: 'water_dwelling', name: 'Water-dwelling', text: 'You can hold your breath underwater for 10 minutes before needing air.' } }],
    choices: [{ id: 'land', level: 1, options: ['yes', 'no'], text: 'Can you move on land?', effects: [{ target: 'speed', from: 'option.{app}.land.{pick}', bonus_type: 'speed' }] }],
  },
];

})();
const fighter = (() => {
// Fighter (Player Core p. 136). Its Hit Points, key attribute, initial proficiencies, class skills and feat and
// skill-increase slots come from print (mergeOverlay); this grants its named features, each naming the feature print
// lists (a test checks every one up to 20th level is granted).
const SHIELD_BLOCK = { name: 'Shield Block', entry_id: 'cbf01e14-deb2-4c12-8dd6-ed89c10e6f5c', game_id: '57a196f439c8ddbc5b0f51cca763b3c5', version: '1.0', book: 'Player Core', page: 262 };
const own = (id, level, feature) => ({ id, level, feature, ref: { id: `pf2e:class-feature:fighter:${id}` } });

return {
  entry_id: '7ecfd54a-8eda-4731-83a6-9a3917d45316',
  grants: [
    own('reactive-strike', 1, 'reactive strike'),
    { id: 'shield-block', level: 1, feature: 'shield block', ref: SHIELD_BLOCK, feat_kind: 'general' },
    own('bravery', 3, 'bravery'),
    own('weapon-mastery', 5, 'fighter weapon mastery'),
    own('battlefield-surveyor', 7, 'battlefield surveyor'),
    own('weapon-specialization', 7, 'weapon specialization'),
    own('battle-hardened', 9, 'battle hardened'),
    own('combat-flexibility', 9, 'combat flexibility'),
    own('armor-expertise', 11, 'armor expertise'),
    own('fighter-expertise', 11, 'fighter expertise'),
    own('weapon-legend', 13, 'weapon legend'),
    own('greater-weapon-specialization', 15, 'greater weapon specialization'),
    own('improved-flexibility', 15, 'improved flexibility'),
    own('tempered-reflexes', 15, 'tempered reflexes'),
    own('armor-mastery', 17, 'armor mastery'),
    own('versatile-legend', 19, 'versatile legend'),
  ],
};

})();
const fighterFeatures = (() => {
// The Fighter's class features (Player Core pp. 138–140). A class feature has no pfsrd2 record of its own: it names its
// class's record and the feature there, which holds its text. Rank increases are rules; the rest is not_encoded.


const FIGHTER = { name: 'Fighter', entry_id: '7ecfd54a-8eda-4731-83a6-9a3917d45316', game_id: 'c6ee5aaa5b9003079e9408e18e639f2b', version: '1.0', book: 'Player Core', page: 136 };
const feature = (id, name, rest = {}) => ({ id: `pf2e:class-feature:fighter:${id}`, name, type: 'class_feature', class: FIGHTER, feature: name, ...rest });
const rank = (n, value) => ({ target: `rank.${n}`, op: 'rank', value });
const each = (names, value) => names.map((n) => rank(n, value));
// A save's success that becomes a critical success, with the printed sentence a host shows beside the save (fc82.11).
const better = (save, id, text, traits) => ({ target: `degrees.saves.${save}`, op: 'add', entry: { id, from: 'success', to: 'critical_success', ...(traits ? { traits } : {}), text } });
const ARMOR = ['armor.light', 'armor.medium', 'armor.heavy', 'armor.unarmored'];
const WEAPONS = ['weapons.simple', 'weapons.martial', 'weapons.unarmed'];
// One weapon group: its simple and martial weapons and unarmed attacks to one rank, its advanced weapons to another.
const group = (level, value, advanced, rest = {}) => ({ id: 'group', level, options: WEAPON_GROUPS, ...rest,
  effects: [rank('weapon_groups.{pick}', value), rank('weapon_groups_advanced.{pick}', advanced)] });

return [
  // "You gain the Reactive Strike reaction": the action, Player Core p. 138 (fc82.13).
  feature('reactive-strike', 'Reactive Strike', { effects: [{ target: 'abilities.reactive', op: 'add', entry: { id: 'reactive_strike', name: 'Reactive Strike', aonid: 2256, game_obj: 'Actions' } }] }),
  feature('bravery', 'Bravery', {
    // "Anytime you gain the frightened condition, reduce its value by 1": gaining() reads it (fc82.29).
    effects: [rank('saves.will', 2), better('will', 'bravery', 'When you roll a success at a Will save against a fear effect, you get a critical success instead.', ['fear']),
      { target: 'condition_gained.frightened', value: -1 }],
  }),
  feature('weapon-mastery', 'Fighter Weapon Mastery', {
    choices: [group(5, 3, 2)],
    effects: [{ target: 'critical_specialization.master', op: 'rank', value: 1 }],
  }),
  // "+2 circumstance bonus to Perception checks for initiative": a switch. Every record meaning initiative keeps the label
  // 'for initiative', since switches are shared by label (521-Architect, fc82.12).
  feature('battlefield-surveyor', 'Battlefield Surveyor', { effects: [rank('perception', 3), { target: 'perception', value: 2, bonus_type: 'circumstance', situation: 'for initiative' }] }),
  feature('weapon-specialization', 'Weapon Specialization', { effects: [{ target: 'weapon_specialization', op: 'rank', value: 1 }] }),
  feature('battle-hardened', 'Battle Hardened', { effects: [rank('saves.fortitude', 3), better('fortitude', 'battle-hardened', 'When you roll a success on a Fortitude save, you get a critical success instead.')] }),
  // "During daily preparations, gain one fighter feat of 8th level or lower ... until your next daily preparations": a
  // fighter feat slot whose pick is meant to change daily (daily: true, fc82.13; 521-Architect). Its
  // prerequisites are checked as every pick's are (pf2e/prerequisites.js), and one you already have is repeated.
  feature('combat-flexibility', 'Combat Flexibility', {
    choices: [{ id: 'feat', level: 9, feat_kind: 'class', daily: true, from: { type: 'feat', traits: ['fighter'], level: { max: 8 } } }],
  }),
  feature('armor-expertise', 'Armor Expertise', { effects: [...each(ARMOR, 2), ...['medium', 'heavy'].map((c) => ({ target: `armor_specialization.${c}`, op: 'rank', value: 1 }))] }),
  feature('fighter-expertise', 'Fighter Expertise', { effects: [rank('class_dc', 2)] }),
  feature('weapon-legend', 'Weapon Legend', { effects: [...each(WEAPONS, 3), rank('weapons.advanced', 2)], choices: [group(13, 4, 3, { optional: true, text: 'You can select one weapon group.' })] }),
  feature('greater-weapon-specialization', 'Greater Weapon Specialization', { effects: [{ target: 'weapon_specialization', op: 'rank', value: 2 }] }),
  // "you can gain two fighter feats instead of one. While the first feat must still be 8th level or lower, the second feat
  // can be up to 14th level": one more daily slot, this feature's.
  feature('improved-flexibility', 'Improved Flexibility', {
    choices: [{ id: 'feat', level: 15, feat_kind: 'class', daily: true, from: { type: 'feat', traits: ['fighter'], level: { max: 14 } } }],
  }),
  feature('tempered-reflexes', 'Tempered Reflexes', { effects: [rank('saves.reflex', 3), better('reflex', 'tempered-reflexes', 'When you roll a success on a Reflex save, you get a critical success instead.')] }),
  feature('armor-mastery', 'Armor Mastery', { effects: each(ARMOR, 3) }),
  feature('versatile-legend', 'Versatile Legend', { effects: [...each(WEAPONS, 4), rank('weapons.advanced', 3), rank('class_dc', 3)] }),
];

})();
const rogue = (() => {
// Rogue (Player Core p. 164). Its printed fields give its numbers and slots, as the Fighter's do; this grants its named
// features. "Sneak attack 2d6" and so on are the one sneak attack, whose dice grow with level.
const own = (id, level, feature) => ({ id, level, feature, ref: { id: `pf2e:class-feature:rogue:${id}` } });

return {
  entry_id: '0935cedd-f240-49ab-adf9-c0b7ecd29142',
  // The racket gives these two: it opens its key attribute's option and trains its skills.
  encodes: ["Key attribute: At 1st level, your class gives you an attribute boost to Dexterity or an option from rogue's racket.",
    "trained in one or more skills determined by your rogue's racket"],
  grants: [
    own('rogues-racket', 1, 'rogue’s racket'),
    own('sneak-attack', 1, 'sneak attack'),
    own('surprise-attack', 1, 'surprise attack'),
    own('deny-advantage', 3, 'deny advantage'),
    own('weapon-tricks', 5, 'weapon tricks'),
    own('evasive-reflexes', 7, 'evasive reflexes'),
    own('perception-mastery', 7, 'perception mastery'),
    own('weapon-specialization', 7, 'weapon specialization'),
    own('debilitating-strike', 9, 'debilitating strike'),
    own('rogue-resilience', 9, 'rogue resilience'),
    own('rogue-expertise', 11, 'rogue expertise'),
    own('greater-rogue-reflexes', 13, 'greater rogue reflexes'),
    own('light-armor-expertise', 13, 'light armor expertise'),
    own('master-tricks', 13, 'master tricks'),
    own('perception-legend', 13, 'perception legend'),
    own('double-debilitation', 15, 'double debilitation'),
    own('greater-weapon-specialization', 15, 'greater weapon specialization'),
    own('agile-mind', 17, 'agile mind'),
    own('light-armor-mastery', 19, 'light armor mastery'),
    own('master-strike', 19, 'master strike'),
  ],
};

})();
const rogueFeatures = (() => {
// The Rogue's class features (Player Core pp. 166–169), as the Fighter's (class_feature/fighter.js). Debilitating Strike and
// Master Strike are triggered free actions: the sheet lists them from the class's record (pf2e/character.js).


const ROGUE = { name: 'Rogue', entry_id: '0935cedd-f240-49ab-adf9-c0b7ecd29142', game_id: 'dc82a534472888429a887479af51920e', version: '1.0', book: 'Player Core', page: 164 };
const feature = (id, name, rest = {}) => ({ id: `pf2e:class-feature:rogue:${id}`, name, type: 'class_feature', class: ROGUE, feature: name, ...rest });
const rank = (n, value) => ({ target: `rank.${n}`, op: 'rank', value });
const each = (names, value) => names.map((n) => rank(n, value));
const degree = (save, id, from, to, text) => ({ target: `degrees.saves.${save}`, op: 'add', entry: { id, from, to, text } });
const better = (save, id, text) => degree(save, id, 'success', 'critical_success', text);
// Rules that change no number: the feature's printed text.
const printed = (id, name) => ({ target: 'abilities.automatic', op: 'add', entry: { id, name, printed: true } });
const LIGHT = ['armor.light', 'armor.unarmored'];
const WEAPONS = ['weapons.simple', 'weapons.martial', 'weapons.unarmed'];

return [
  feature('rogues-racket', "Rogue's Racket", {
    choices: [{ id: 'racket', level: 1, from: { type: 'subclass', class: 'rogue', kind: 'racket' } }],
  }),
  // Each Strike it reaches reads the dice (pf2e/strikes.js).
  feature('sneak-attack', 'Sneak Attack', { effects: [1, 5, 11, 17].map((level) => ({ target: 'sneak_attack.dice', value: 1, level })) }),
  feature('surprise-attack', 'Surprise Attack', { effects: [printed('surprise_attack', 'Surprise Attack')] }),
  feature('deny-advantage', 'Deny Advantage', { effects: [printed('deny_advantage', 'Deny Advantage')] }),
  // "against an off-guard creature while using an agile or finesse weapon or an agile or finesse unarmed attack": a Strike
  // that's both counts once, by its type.
  feature('weapon-tricks', 'Weapon Tricks', {
    effects: [...each(WEAPONS, 2), ...['agile', 'finesse'].map((t) => ({ target: 'strikes.*.*.critical_specialization', value: 1, bonus_type: 'critical_specialization', where: { traits: t }, against: OFF_GUARD }))],
  }),
  feature('evasive-reflexes', 'Evasive Reflexes', { effects: [rank('saves.reflex', 3), better('reflex', 'evasive-reflexes', 'When you roll a success on a Reflex save, you get a critical success instead.')] }),
  feature('perception-mastery', 'Perception Mastery', { effects: [rank('perception', 3)] }),
  feature('weapon-specialization', 'Weapon Specialization', { effects: [{ target: 'weapon_specialization', op: 'rank', value: 1 }] }),
  feature('debilitating-strike', 'Debilitating Strike'),
  feature('rogue-resilience', 'Rogue Resilience', { effects: [rank('saves.fortitude', 2), better('fortitude', 'rogue-resilience', 'When you roll a success on a Fortitude save, you get a critical success instead.')] }),
  feature('rogue-expertise', 'Rogue Expertise', { effects: [rank('class_dc', 2)] }),
  // The half damage on a failure is text: it changes no roll.
  feature('greater-rogue-reflexes', 'Greater Rogue Reflexes', {
    effects: [rank('saves.reflex', 4), degree('reflex', 'greater-rogue-reflexes', 'critical_failure', 'failure', 'When you roll a critical failure on a Reflex save, you get a failure instead.'),
      { target: 'abilities.automatic', op: 'add', entry: { id: 'greater_rogue_reflexes', name: 'Greater Rogue Reflexes', text: 'When you roll a failure on a Reflex save against a damaging effect, you take half damage.' } }],
  }),
  feature('light-armor-expertise', 'Light Armor Expertise', { effects: each(LIGHT, 2) }),
  feature('master-tricks', 'Master Tricks', { effects: each(WEAPONS, 3) }),
  feature('perception-legend', 'Perception Legend', { effects: [rank('perception', 4)] }),
  feature('double-debilitation', 'Double Debilitation', { effects: [printed('double_debilitation', 'Double Debilitation')] }),
  feature('greater-weapon-specialization', 'Greater Weapon Specialization', { effects: [{ target: 'weapon_specialization', op: 'rank', value: 2 }] }),
  feature('agile-mind', 'Agile Mind', { effects: [rank('saves.will', 3), better('will', 'agile-mind', 'When you roll a success at a Will save, you get a critical success instead.')] }),
  feature('light-armor-mastery', 'Light Armor Mastery', { effects: each(LIGHT, 3) }),
  feature('master-strike', 'Master Strike', { effects: [rank('class_dc', 3)] }),
];

})();
const rackets = (() => {
// The Rogue's rackets (Player Core pp. 166–167). A skill a racket trains is one the class trains: it sets both counts, the
// shared one (Elven Lore) and the Rogue's own (its free picks), as the class's printed skills do (pf2e/records.js).
const trains = (s) => [{ target: `rank.skills.${s}`, op: 'rank', value: 1 }, { target: `skills.class_trains.${s}`, value: 1 }, { target: `class.rogue.trains.${s}`, value: 1 }];
// "You can choose <attribute> as your key attribute": opens that option of the class's choice.
const key = (attribute) => ({ target: `class.rogue.key.${attribute}`, value: 1 });
const rule = (id, name, text) => ({ target: 'abilities.automatic', op: 'add', entry: { id, name, text } });
const medium = (value, level) => ({ target: 'rank.armor.medium', op: 'rank', value, level });

return [
  // Mastermind
  { entry_id: '6bdd685c-eeb2-45e7-a5f9-9ac14c5c3c47',
    choices: [{ id: 'skill', level: 1, options: ['arcana', 'nature', 'occultism', 'religion'], effects: trains('{pick}') }],
    effects: [key('int'), ...trains('society'), rule('mastermind', 'Mastermind', "If you successfully identify a creature using Recall Knowledge, that creature is off-guard against your attacks until the start of your next turn; if you critically succeed, it's off-guard against your attacks for 1 minute.")] },
  // Ruffian: each Strike checks its own die against the limit (pf2e/strikes.js). Medium armor follows light armor
  // expertise (13th) and mastery (19th).
  { entry_id: '2de628d9-6429-40b3-8e99-4b03442afccc',
    effects: [key('str'), ...trains('intimidation'), { target: 'sneak_attack.any_weapon', value: 1 }, { target: 'critical_specialization.small_die', value: 1 },
      medium(1, 1), medium(2, 13), medium(3, 19)] },
  // Scoundrel
  { entry_id: '17fad04b-065d-4589-b7f2-f583c4852a02',
    effects: [key('cha'), ...trains('deception'), ...trains('diplomacy'), rule('scoundrel', 'Scoundrel', "When you successfully Feint, the target is off-guard against your melee attacks until the end of your next turn. On a critical success, the target is off-guard against all melee attacks until the end of your next turn, not just yours. If you Feint while wielding an agile or finesse melee weapon, you can Step immediately after the Feint as a free action.")] },
  // Thief
  { entry_id: 'e6ff37eb-e1d0-493d-8aac-1384d3ab23b3', effects: [...trains('thievery'), { target: 'finesse_damage.dex', value: 1 }] },
];

})();
const wizard = (() => {
// Wizard (Player Core p. 192). Its printed fields give its numbers, feat slots and spell slots; this grants its named
// features. "2nd-rank spells" and so on are the slot table's.
const own = (id, level, feature) => ({ id, level, feature, ref: { id: `pf2e:class-feature:wizard:${id}` } });

return {
  entry_id: '94e5a738-8fdf-490d-9fa2-b5b381132730',
  // Archwizard's Spellcraft says how its slot differs (class_feature/wizard.js).
  encodes: ['Spell slots: "* The archwizard’s spellcraft class feature gives you a 10th-rank spell slot that works a bit differently from other spell slots."'],
  grants: [
    own('wizard-spellcasting', 1, 'wizard spellcasting'),
    own('arcane-thesis', 1, 'arcane thesis'),
    own('arcane-school', 1, 'arcane school'),
    own('arcane-bond', 1, 'arcane bond'),
    own('reflex-expertise', 5, 'reflex expertise'),
    own('expert-spellcaster', 7, 'expert spellcaster'),
    own('magical-fortitude', 9, 'magical fortitude'),
    own('perception-expertise', 11, 'perception expertise'),
    own('weapon-expertise', 11, 'wizard weapon expertise'),
    own('defensive-robes', 13, 'defensive robes'),
    own('weapon-specialization', 13, 'weapon specialization'),
    own('master-spellcaster', 15, 'master spellcaster'),
    own('prodigious-will', 17, 'prodigious will'),
    own('archwizards-spellcraft', 19, 'archwizard’s spellcraft'),
    own('legendary-spellcaster', 19, 'legendary spellcaster'),
  ],
};

})();
const wizardFeatures = (() => {
// The Wizard's class features (in its class record, Player Core p. 192), as the Fighter's (class_feature/fighter.js).
const WIZARD = { name: 'Wizard', entry_id: '94e5a738-8fdf-490d-9fa2-b5b381132730', game_id: '3751b83a465a39c13fc790ab2063a8b3', version: '1.0', book: 'Player Core', page: 192 };
const feature = (id, name, rest = {}) => ({ id: `pf2e:class-feature:wizard:${id}`, name, type: 'class_feature', class: WIZARD, feature: name, ...rest });
const rank = (n, value) => ({ target: `rank.${n}`, op: 'rank', value });
const ability = (id, name, text) => ({ target: 'abilities.automatic', op: 'add', entry: { id, name, text } });
const subclass = (id, kind) => ({ choices: [{ id, level: 1, from: { type: 'subclass', class: 'wizard', kind } }] });

const LEARNED = 'spellcasting.wizard.learned';
const SPELL = { traits: ['arcane'], not_traits: ['cantrip', 'focus'] };
const book = (id, level, rest, from) => ({ id, level, ...rest, adds: LEARNED, from: { type: 'spell', not_traits: ['focus'], ...from, access: ['uncommon', 'rare', 'unique'] } });

return [
  // The numbers and slots are print's (pf2e/records.js, spellRules).
  // The spellbook (p. 194) is a list, so a spell from anywhere can be prepared; the school adds its curriculum's (records.js).
  feature('wizard-spellcasting', 'Wizard Spellcasting', {
    nodes: { [LEARNED]: { list: true } },
    choices: [
      book('book-cantrips', 1, { count: 10 }, { traits: ['arcane', 'cantrip'] }),
      book('book-1', 1, { count: 5 }, { ...SPELL, level: { min: 1, max: 1 } }),
      ...Array.from({ length: 19 }, (_, i) => i + 2).map((l) => book(`book-level-${l}`, l, { count: 2 }, { ...SPELL, level: { min: 1, max: Math.ceil(l / 2) } })),
      // Learn a Spell: as many as you like, of any rank; "You can gain access to a new spell of your tradition" by it, so an
      // uncommon one doesn't ask.
      { id: 'learned', level: 1, count: null, optional: true, adds: LEARNED, from: { type: 'spell', traits: ['arcane'], not_traits: ['focus'] } },
      { id: 'prepare-cantrips', level: 1, daily: true, count: { node: 'spellcasting.wizard.cantrips' }, prepares: { class: 'wizard', cantrips: true }, from: { list: LEARNED, traits: ['cantrip'] } },
      ...[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((r) => ({ id: `prepare-${r}`, level: 2 * r - 1, daily: true, count: { node: `spellcasting.wizard.slots.${r}` }, prepares: { class: 'wizard', rank: r }, from: { list: LEARNED, level: { max: r }, not_traits: ['cantrip'] } })),
    ],
  }),
  feature('arcane-thesis', 'Arcane Thesis', subclass('thesis', 'arcane_thesis')),
  feature('arcane-school', 'Arcane School', subclass('school', 'arcane_school')),
  feature('arcane-bond', 'Arcane Bond', {
    effects: [ability('drain_bonded_item', 'Drain Bonded Item', "Free action, once per day. Requirements: Your bonded item is on your person. You expend the magical power stored in your bonded item. During the current turn, you can cast one spell you prepared today and already cast, without spending a spell slot. You must still Cast the Spell and meet the spell's other requirements.")],
  }),
  feature('reflex-expertise', 'Reflex Expertise', { effects: [rank('saves.reflex', 2)] }),
  feature('expert-spellcaster', 'Expert Spellcaster', { effects: [rank('spellcasting.wizard', 2)] }),
  feature('magical-fortitude', 'Magical Fortitude', { effects: [rank('saves.fortitude', 2)] }),
  feature('perception-expertise', 'Perception Expertise', { effects: [rank('perception', 2)] }),
  feature('weapon-expertise', 'Weapon Expertise', { effects: [rank('weapons.simple', 2), rank('weapons.unarmed', 2)] }),
  feature('defensive-robes', 'Defensive Robes', { effects: [rank('armor.unarmored', 2)] }),
  feature('weapon-specialization', 'Weapon Specialization', { effects: [{ target: 'weapon_specialization', op: 'rank', value: 1 }] }),
  feature('master-spellcaster', 'Master Spellcaster', { effects: [rank('spellcasting.wizard', 3)] }),
  feature('prodigious-will', 'Prodigious Will', {
    effects: [rank('saves.will', 3), { target: 'degrees.saves.will', op: 'add', entry: { id: 'prodigious-will', from: 'success', to: 'critical_success', text: 'When you roll a success at a Will save, you get a critical success instead.' } }],
  }),
  // The slot is the table's; the text has its limits.
  feature('archwizards-spellcraft', "Archwizard's Spellcraft", { effects: [{ target: 'abilities.automatic', op: 'add', entry: { id: 'archwizards_spellcraft', name: "Archwizard's Spellcraft", printed: true } }] }),
  feature('legendary-spellcaster', 'Legendary Spellcaster', { effects: [rank('spellcasting.wizard', 4)] }),
];

})();
const wizardSubclasses = (() => {
// The Wizard's arcane theses (Player Core p. 195) and the one school whose rules are its own text. Every other school's are
// read from print (schoolRules in pf2e/records.js).



const ability = (id, name, text) => ({ target: 'abilities.automatic', op: 'add', entry: { id, name, text } });
const FAMILIAR = { name: 'Familiar', entry_id: '15a1fa59-5c91-4e36-965d-db8c05a2c37d', game_id: '372ea947cdb0a74b282230be2ee5b91d', version: '1.0', book: 'Player Core', page: 201 };

const SLOT = (r) => `spellcasting.wizard.slots.${r}`;
const EXTRA = (r) => `spellcasting.wizard.curriculum_slots.${r}`;
// One of Spell Blending's trades: slots of your own and of the school's extra ones, of a rank, for more of a node.
const trade = (from, own, extra, to, gain) => ({ id: `rank_${from}${extra ? '_curriculum' : ''}`, name: `Rank ${from}${extra ? (own ? ', one from the curriculum' : ', from the curriculum') : ''}`,
  when: { node: extra ? EXTRA(from) : SLOT(from), min: 0, off: `you don't have ${extra ? `an extra rank ${from} slot from your school` : `enough rank ${from} slots`} to trade` },
  effects: [...(own ? [{ target: SLOT(from), value: -own }] : []), ...(extra ? [{ target: EXTRA(from), value: -1 }] : []), { target: to, value: gain }] });

return [
  // Experimental Spellshaping: a daily feat "that has a level requirement of no more than half your level".
  { entry_id: '6f27b755-55d8-430e-a1d8-f2519d8f9252',
    nodes: { 'wizard.spellshape_level': { base: 0 } },
    effects: [{ target: 'wizard.spellshape_level', compute: HALF_LEVEL_MIN_1 }],
    choices: [
      { id: 'feat', level: 1, feat_kind: 'class', from: { type: 'feat', traits: ['spellshape', 'wizard'], level: { max: 1 } } },
      { id: 'daily-feat', level: 4, feat_kind: 'class', daily: true, from: { type: 'feat', traits: ['spellshape', 'wizard'], level: { max: { node: 'wizard.spellshape_level' } } } },
    ] },
  // Improved Familiar Attunement
  { entry_id: '19f0a504-4eea-479b-b49e-50b3d267abf0',
    grants: [{ id: 'familiar', level: 1, ref: FAMILIAR, feat_kind: 'class' }],
    effects: [...[1, 6, 12, 18].map((level) => ({ target: 'familiar.abilities', value: 1, level })), { target: 'abilities.automatic', op: 'remove', entry: { id: 'drain_bonded_item' } }, ability('drain_familiar', 'Drain Familiar', 'You store your magical energy in your familiar, rather than an item you own; you gain the Drain Familiar free action instead of Drain Bonded Item. Drain Familiar can be used any time an ability would allow you to use Drain Bonded Item and functions identically, except that you draw magic from your familiar instead of an item.')],
    nodes: FAMILIAR_ABILITIES },
  // Spell Blending: for each rank you can cast, up to one bonus slot, for two slots of a rank one or two lower; and one slot
  // for two cantrips. An option names the rank traded, _curriculum when one of its slots is the school's extra one. A trade of
  // slots you don't have leaves a rank below 0, and the option's when marks it. None uses or makes a 10th-rank
  // slot: "you can't use 10th-rank slots with abilities that give you more spell slots" (Archwizard's Spellcraft).
  { entry_id: '9bbeaae4-5a05-4f2d-a7e2-ef2a9f0a80e0',
    // The school's, declared here too: one without a curriculum has none, so its trades are marked, not left waiting.
    nodes: Object.fromEntries([1, 2, 3, 4, 5, 6, 7, 8, 9].map((r) => [EXTRA(r), { base: 0 }])),
    choices: [
      ...[2, 3, 4, 5, 6, 7, 8, 9].map((r) => ({ id: `blend-${r}`, level: 2 * r - 1, daily: true, optional: true,
        options: [r - 2, r - 1].filter((from) => from > 0).flatMap((from) => [trade(from, 2, 0, SLOT(r), 1), trade(from, 1, 1, SLOT(r), 1)]) })),
      { id: 'blend-cantrips', level: 1, daily: true, optional: true,
        options: [1, 2, 3, 4, 5, 6, 7, 8, 9].flatMap((from) => [trade(from, 1, 0, 'spellcasting.wizard.cantrips', 2), trade(from, 0, 1, 'spellcasting.wizard.cantrips', 2)]) },
    ] },
  // Spell Substitution: changes no number.
  { entry_id: '5e794e73-5c31-44bc-91bc-16d21c39a506',
    effects: [ability('spell_substitution', 'Spell Substitution', 'You can spend 10 minutes to empty one of your prepared spell slots and prepare a different spell from your spellbook in its place. If you are interrupted during such a swap, the original spell remains prepared and can still be cast. You can try again to swap out the spell later, but you must start the process over again.')] },
  // Staff Nexus
  { entry_id: '6cd1d1cc-c7f8-45c1-aabb-3e83b59e6ac5',
    not_encoded: ['Staff Nexus: "You begin play with a makeshift staff of your own invention. It has the magical trait and contains one cantrip and one 1st-rank spell, both from your spellbook. During your daily preparations, you can expend one spell to grant the staff a number of charges equal to that spell\'s rank, which dissipate after 24 hours. While you are holding the staff, you can Cast the Spells it contains. The 1st-rank spell consumes 1 charge but the cantrip doesn\'t require charges." Not on the sheet',
      'Staff Nexus: "You can Craft your makeshift staff into any other type of magical staff for the new staff\'s usual cost, adding the two spells you originally chose to the staff you Craft. This staff gains charges from preparing it along with expended spells." Not on the sheet',
      'Staff Nexus: "At 8th level, you can expend two spells instead of one when preparing any staff, adding additional charges equal to the combined ranks of the expended spells. At 16th level, you can expend up to a total of three spells to add charges to the staff, adding additional charges equal to the combined ranks of all three spells." Not on the sheet'] },
  // School of Unified Magical Theory
  { entry_id: '89146c15-bdc0-47f3-beb6-42c0e8e4b75c',
    choices: [{ id: 'feat', level: 1, feat_kind: 'class', from: { type: 'feat', traits: ['wizard'], level: { max: 1 } } },
      { id: 'book-1', level: 1, adds: 'spellcasting.wizard.learned', from: { type: 'spell', traits: ['arcane'], not_traits: ['cantrip', 'focus'], level: { min: 1, max: 1 }, access: ['uncommon', 'rare', 'unique'] } }],
    effects: [ability('unified_magical_theory', 'School of Unified Magical Theory', 'Instead of using Drain Bonded Item only once per day, you can use it once per day for each rank of spell you can cast, recalling a spell of that rank each time.')],
    not_encoded: ['School of Unified Magical Theory: "you don\'t have curriculum spells and can\'t benefit from abilities that specifically affect them." Not checked'] },
];

})();
const bard = (() => {
// Bard (Player Core p. 94). Its printed fields give its numbers, feat slots and spell slots; this grants its named features.
const own = (id, level, feature) => ({ id, level, feature, ref: { id: `pf2e:class-feature:bard:${id}` } });

return {
  entry_id: 'a31a72bd-2bec-4dde-bfff-349c08543f3e',
  // Magnum Opus says how its slot differs (class_feature/bard.js).
  encodes: ['Spell slots: "* The magnum opus class feature gives you a 10th-rank spell slot that works a bit differently from other spell slots."'],
  grants: [
    own('bard-spellcasting', 1, 'bard spellcasting'),
    own('spell-repertoire', 1, 'spell repertoire'),
    own('composition-spells', 1, 'composition spells'),
    own('muse', 1, 'muse'),
    own('reflex-expertise', 3, 'reflex expertise'),
    own('signature-spells', 3, 'signature spells'),
    own('expert-spellcaster', 7, 'expert spellcaster'),
    own('fortitude-expertise', 9, 'fortitude expertise'),
    own('performers-heart', 9, 'performer’s heart'),
    own('bard-weapon-expertise', 11, 'bard weapon expertise'),
    own('perception-mastery', 11, 'perception mastery'),
    own('light-armor-expertise', 13, 'light armor expertise'),
    own('weapon-specialization', 13, 'weapon specialization'),
    own('master-spellcaster', 15, 'master spellcaster'),
    own('greater-performers-heart', 17, 'greater performer’s heart'),
    own('legendary-spellcaster', 19, 'legendary spellcaster'),
    own('magnum-opus', 19, 'magnum opus'),
  ],
};

})();
const bardFeatures = (() => {
// The Bard's class features (in its class record, Player Core p. 94), as the Wizard's (class_feature/wizard.js).
const BARD = { name: 'Bard', entry_id: 'a31a72bd-2bec-4dde-bfff-349c08543f3e', game_id: '1b3e5c1aadd6a7d85a6b46e61de71ab7', version: '1.0', book: 'Player Core', page: 94 };
const feature = (id, name, rest = {}) => ({ id: `pf2e:class-feature:bard:${id}`, name, type: 'class_feature', class: BARD, feature: name, ...rest });
const rank = (n, value) => ({ target: `rank.${n}`, op: 'rank', value });
const each = (names, value) => names.map((n) => rank(n, value));
const degree = (id, from, to, text) => ({ target: 'degrees.saves.will', op: 'add', entry: { id, from, to, text } });
const composition = (id, name, aonid, rest) => ({ target: 'spells.focus', op: 'add', entry: { id: `bard:${id}`, name, aonid, class: 'bard', block: 'Bard Composition Spells', ...rest } });
const LEARNED = 'spellcasting.bard.learned';
const WEAPONS = ['simple', 'martial', 'unarmed'];
const ASK = ['uncommon', 'rare', 'unique'];
// Spells learned at a rank: any spell of that rank or lower, heightened to it.
const learn = (id, level, count, r) => ({ id, level, count, adds: { list: LEARNED, rank: r }, from: { type: 'spell', traits: ['occult'], not_traits: ['cantrip', 'focus'], level: { min: 1, max: r }, access: ASK } });

return [
  // The numbers and slots are print's (pf2e/records.js, spellRules).
  feature('bard-spellcasting', 'Bard Spellcasting'),
  // "Each time you get a spell slot (see the Bard Spells per Day table), you add a spell to your spell repertoire of the same
  // rank": the table's, which a test checks, never the slot nodes, since a feat's slot adds no spell. Cantrip Expansion adds
  // cantrips to both, so those are the node's. Swapping one is changing its pick.
  feature('spell-repertoire', 'Spell Repertoire', {
    nodes: { [LEARNED]: { list: true } },
    choices: [
      { id: 'repertoire-cantrips', level: 1, count: { node: 'spellcasting.bard.cantrips' }, adds: LEARNED, from: { type: 'spell', traits: ['occult', 'cantrip'], not_traits: ['focus'], access: ASK } },
      ...Array.from({ length: 18 }, (_, i) => i + 1).map((l) => learn(`repertoire-level-${l}`, l, l % 2 ? 2 : 1, Math.ceil(l / 2))),
    ],
  }),
  // The remastered spells: the class record's own links are to the legacy ones.
  feature('composition-spells', 'Composition Spells', { effects: [composition('counter_performance', 'counter performance', 1762), composition('courageous_anthem', 'courageous anthem', 1763, { cantrip: true })] }),
  feature('muse', 'Muses', { choices: [{ id: 'muse', level: 1, from: { type: 'subclass', class: 'bard', kind: 'muse' } }] }),
  feature('reflex-expertise', 'Reflex Expertise', { effects: [rank('saves.reflex', 2)] }),
  // One for each rank you have; a 10th-rank one can only go lower.
  feature('signature-spells', 'Signature Spells', {
    choices: Array.from({ length: 10 }, (_, i) => i + 1).map((r) => ({ id: `signature-${r}`, level: Math.max(3, 2 * r - 1), signature: true, from: { list: LEARNED, level: { min: r, max: r }, not_traits: ['cantrip'] } })),
  }),
  feature('expert-spellcaster', 'Expert Spellcaster', { effects: [rank('spellcasting.bard', 2)] }),
  feature('fortitude-expertise', 'Fortitude Expertise', { effects: [rank('saves.fortitude', 2)] }),
  feature('performers-heart', "Performer's Heart", { effects: [rank('saves.will', 3), degree('performers-heart', 'success', 'critical_success', 'When you roll a success on a Will save, you get a critical success instead.')] }),
  feature('bard-weapon-expertise', 'Bard Weapon Expertise', {
    effects: [...each(WEAPONS.map((w) => `weapons.${w}`), 2),
      ...WEAPONS.map((category) => ({ target: 'strikes.*.*.critical_specialization', value: 1, bonus_type: 'critical_specialization', where: { category }, situation: 'while one of your compositions is active' }))],
  }),
  feature('perception-mastery', 'Perception Mastery', { effects: [rank('perception', 3)] }),
  feature('light-armor-expertise', 'Light Armor Expertise', { effects: each(['armor.light', 'armor.unarmored'], 2) }),
  feature('weapon-specialization', 'Weapon Specialization', { effects: [{ target: 'weapon_specialization', op: 'rank', value: 1 }] }),
  feature('master-spellcaster', 'Master Spellcaster', { effects: [rank('spellcasting.bard', 3)] }),
  feature('greater-performers-heart', "Greater Performer's Heart", {
    effects: [rank('saves.will', 4), degree('greater-performers-heart', 'critical_failure', 'failure', 'When you roll a critical failure on a Will save, you get a failure instead.'),
      { target: 'abilities.automatic', op: 'add', entry: { id: 'greater_performers_heart', name: "Greater Performer's Heart", text: 'When you fail a Will save against an effect that deals damage, you take half damage.' } }],
  }),
  feature('legendary-spellcaster', 'Legendary Spellcaster', { effects: [rank('spellcasting.bard', 4)] }),
  // Two spells for its one slot, which is the table's; the text has the slot's limits.
  feature('magnum-opus', 'Magnum Opus', {
    choices: [learn('repertoire-level-19', 19, 2, 10)],
    effects: [{ target: 'abilities.automatic', op: 'add', entry: { id: 'magnum_opus', name: 'Magnum Opus', printed: true } }],
  }),
];

})();
const muses = (() => {
// The Bard's muses (Player Core p. 98; Zoophonia, Howl of the Wild): each gives a 1st-level bard feat and adds a spell to the
// repertoire. The spell is one of "your old spells" from 2nd level, so it can be swapped for another of its rank; a picked spell
// is swapped by changing its pick.
const LEARNED = 'spellcasting.bard.learned';
const muse = (entry_id, spell, aonid, [name, feat_id, game_id, book, page]) => ({ entry_id,
  grants: [{ id: 'muse-feat', level: 1, feat_kind: 'class', ref: { name, entry_id: feat_id, game_id, version: '1.0', book, page } }],
  effects: [{ target: LEARNED, op: 'add', unless: 'swap-spell', entry: { id: `spell_${spell.toLowerCase().replaceAll(' ', '_')}_1`, name: spell, level: 1, aonid } }],
  choices: [{ id: 'swap-spell', level: 2, optional: true, adds: { list: LEARNED, rank: 1 }, from: { type: 'spell', traits: ['occult'], not_traits: ['cantrip', 'focus'], level: { min: 1, max: 1 }, access: ['uncommon', 'rare', 'unique'] } }] });

return [
  muse('8502963a-7f75-4238-b07f-7e6b61767ed8', 'Sure Strike', 1709, ['Bardic Lore', '0870295e-c5d7-4a46-ad2e-9cbe5bbe05fe', '28fcba6749efd2c18accb28e62ba67b1', 'Player Core', 100]),
  muse('ec52597b-c317-41c8-93b4-d2c293bf2e19', 'Soothe', 1678, ['Lingering Composition', 'f1f2cf2e-7d71-4af1-99a8-83f203cdd030', 'e7ff43088d91f007b29dd82d1103ce61', 'Player Core', 101]),
  muse('387588cc-4338-4a45-babe-291fd3ceb44d', 'Phantasmal Minion', 1631, ['Versatile Performance', 'cf703e0d-8bef-43b4-98dd-6ebddf475a0c', '4c3fddb21562affe0fd0105ee0995844', 'Player Core', 101]),
  muse('4487a899-bb77-472d-a284-43366018ad33', 'Fear', 1524, ['Martial Performance', 'c1e3deee-9583-4ac8-9258-68f7c3765899', 'c7d5ae52032bd4af5cf94f495f25bce8', 'Player Core', 101]),
  muse('a72d89b5-6eb5-40b8-8a45-a36736c6d879', 'Summon Animal', 1694, ['Zoophonic Communication', 'ea77df61-a512-4a7e-82fc-b6194ef5f8dd', '3b4dee9bc0b780e64626db68125c5e5b', 'Howl of the Wild', 65]),
];

})();
const cleric = (() => {
// Cleric (Player Core p. 108). Its printed fields give its numbers, feat slots and spell slots; this grants its named
// features. A doctrine's later parts
// are the doctrine's own (subclass/cleric.js).
const own = (id, level, feature) => ({ id, level, feature, ref: { id: `pf2e:class-feature:cleric:${id}` } });

return {
  entry_id: '4edaa52d-92a0-45d9-8ad2-095324a2b43f',
  // The deity gives the first two (pf2e/records.js, deityRules), the doctrine the armor and its later features, and the
  // font and Miraculous Spell say how their slots differ (class_feature/cleric.js).
  encodes: ["trained in the favored weapon of your deity. If your deity's favored weapon is uncommon, you also gain access to that weapon.", 'trained in one skill determined by your choice of deity',
    'untrained in all armor, though your doctrine might alter this',
    'Spell slots: "* Your divine font gives you additional heal or harm spells of this rank. The number is 4 at 1st level, 5 at 5th level, and 6 at 15th level. † The miraculous spell class feature gives you a 10th-rank spell slot that works a bit differently from other spell slots."',
    'second doctrine (level 3)', 'third doctrine (level 7)', 'fourth doctrine (level 11)', 'fifth doctrine (level 15)', 'Final doctrine (level 19)'],
  grants: [
    own('deity', 1, 'deity'),
    own('cleric-spellcasting', 1, 'cleric spellcasting'),
    own('divine-font', 1, 'divine font'),
    own('doctrine', 1, 'doctrine'),
    own('perception-expertise', 5, 'perception expertise'),
    own('resolute-faith', 9, 'resolute faith'),
    own('reflex-expertise', 11, 'reflex expertise'),
    own('divine-defense', 13, 'divine defense'),
    own('weapon-specialization', 13, 'weapon specialization'),
    own('miraculous-spell', 19, 'miraculous spell'),
  ],
};

})();
const clericFeatures = (() => {
// The Cleric's class features (in its class record, Player Core p. 108), as the Wizard's (class_feature/wizard.js).


const CLERIC = { name: 'Cleric', entry_id: '4edaa52d-92a0-45d9-8ad2-095324a2b43f', game_id: '9862df49d0a33cb2148cf72a9ef8a25f', version: '1.0', book: 'Player Core', page: 108 };
const feature = (id, name, rest = {}) => ({ id: `pf2e:class-feature:cleric:${id}`, name, type: 'class_feature', class: CLERIC, feature: name, ...rest });
const rank = (n, value) => ({ target: `rank.${n}`, op: 'rank', value });
const LEARNED = 'spellcasting.cleric.learned';
const ASK = ['uncommon', 'rare', 'unique'];
// "from the common spells on the divine spell list or from other divine spells to which you gain access and learn via
// Learn a Spell", and the deity's, "just like you can any spell on the divine spell list", each once you can prepare its rank.
const prepare = (r) => ({ id: `prepare-${r}`, level: 2 * r - 1, daily: true, count: { node: `spellcasting.cleric.slots.${r}` }, prepares: { class: 'cleric', rank: r },
  from: { type: 'spell', not_traits: ['cantrip', 'focus'], level: { max: r }, any: [{ traits: ['divine'], access: ASK }, { on_list: { list: 'deity.spells', only: true } }, { on_list: { list: LEARNED, only: true } }] } });
const font = (id, aonid) => ({ id, effects: [{ target: 'deity.font', op: 'add', entry: { id, name: id, aonid } }] });

return [
  // The deity's own record gives the skill and the weapon; the skill is one this class trains, so one you had already
  // gives another pick (Player Core p. 92).
  feature('deity', 'Deity', {
    choices: [{ id: 'deity', level: 1, from: { type: 'deity' } }],
    effects: Object.keys(SKILL_ATTRIBUTES).flatMap((s) => ['skills.class_trains', 'class.cleric.trains'].map((n) => ({ target: `${n}.${s}`, from: `deity.trains.${s}` }))),
    not_encoded: ['Deity: "If the favored weapon is uncommon, you also get access to that weapon." Not checked'],
  }),
  // No spellbook: the whole divine list. The numbers and slots are print's (pf2e/records.js, spellRules).
  feature('cleric-spellcasting', 'Cleric Spellcasting', {
    nodes: { [LEARNED]: { list: true } },
    choices: [
      { id: 'learned', level: 1, count: null, optional: true, adds: LEARNED, from: { type: 'spell', traits: ['divine'], not_traits: ['focus'] } },
      { id: 'prepare-cantrips', level: 1, daily: true, count: { node: 'spellcasting.cleric.cantrips' }, prepares: { class: 'cleric', cantrips: true },
        from: { type: 'spell', traits: ['cantrip'], not_traits: ['focus'], any: [{ traits: ['divine'], access: ASK }, { on_list: { list: LEARNED, only: true } }] } },
      ...[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map(prepare),
    ],
  }),
  // Its slots are at your highest rank, never 10th (Miraculous Spell), and hold only the font's spell, so nothing is picked
  // for them: character.js writes the spell with their number.
  feature('divine-font', 'Divine Font', {
    nodes: { 'spellcasting.cleric.font_slots': { base: 0 } },
    choices: [{ id: 'font', level: 1, count: { node: 'deity.font_choices' }, options: [font('heal', 1554), font('harm', 1552)] }],
    effects: [{ target: 'spellcasting.cleric.font_slots', value: 4 }, ...[5, 15].map((level) => ({ target: 'spellcasting.cleric.font_slots', value: 1, level }))],
  }),
  feature('doctrine', 'Doctrine', { choices: [{ id: 'doctrine', level: 1, from: { type: 'subclass', class: 'cleric', kind: 'doctrine' } }] }),
  feature('perception-expertise', 'Perception Expertise', { effects: [rank('perception', 2)] }),
  feature('resolute-faith', 'Resolute Faith', {
    effects: [rank('saves.will', 3), { target: 'degrees.saves.will', op: 'add', entry: { id: 'resolute-faith', from: 'success', to: 'critical_success', text: 'When you roll a success at a Will save, you get a critical success instead.' } }],
  }),
  feature('reflex-expertise', 'Reflex Expertise', { effects: [rank('saves.reflex', 2)] }),
  feature('divine-defense', 'Divine Defense', { effects: [rank('armor.unarmored', 2)] }),
  feature('weapon-specialization', 'Weapon Specialization', { effects: [{ target: 'weapon_specialization', op: 'rank', value: 1 }] }),
  // The slot is the table's; the text has its limits.
  feature('miraculous-spell', 'Miraculous Spell', { effects: [{ target: 'abilities.automatic', op: 'add', entry: { id: 'miraculous_spell', name: 'Miraculous Spell', printed: true } }] }),
];

})();
const doctrines = (() => {
// The Cleric's doctrines (Player Core p. 112), each with all six of its parts.
const rank = (n, value, level) => ({ target: `rank.${n}`, op: 'rank', value, ...(level > 1 ? { level } : {}) });
const spells = (value, level) => rank('spellcasting.cleric', value, level);
const each = (names, value, level) => names.map((n) => rank(n, value, level));
const ref = (name, entry_id, game_id, page) => ({ name, entry_id, game_id, version: '1.0', book: 'Player Core', page });
// "When you critically succeed at an attack roll using your deity's favored weapon, you apply the weapon's critical
// specialization effect"; the deity's own lines take it to its Strikes (pf2e/records.js, deityRules).
const critical = (level, text) => [{ target: 'favored.critical', value: 1, level },
  { target: 'abilities.automatic', op: 'add', level, entry: { id: 'favored_weapon_critical', name: 'Favored Weapon Critical Specialization', text } }];

return [
  // Cloistered Cleric
  { entry_id: 'de422437-9b37-4e9d-8bde-29293dbdff15',
    grants: [{ id: 'domain-initiate', level: 1, feat_kind: 'class', ref: ref('Domain Initiate', '9f7661f3-d2ef-4c98-acf6-b3060a6f6476', '1e04e444cf3b470843deebc62be406be', 113) }],
    effects: [rank('saves.fortitude', 2, 3), spells(2, 7), ...each(['weapons.favored', 'weapons.simple', 'weapons.unarmed'], 2, 11),
      ...critical(11, "When you critically succeed at an attack roll using your deity's favored weapon, you apply the weapon's critical specialization effect; use your spell DC in place of your class DC."),
      spells(3, 15), spells(4, 19)] },
  // Warpriest. Deadly Simplicity is granted only with a simple or unarmed favored weapon, so the sheet shows it only then; its own
  // rule reaches no other weapon.
  { entry_id: '2bdab655-dd14-44b0-a7dd-3c464e9b4086',
    grants: [
      { id: 'shield-block', level: 1, feat_kind: 'general', ref: ref('Shield Block', 'cbf01e14-deb2-4c12-8dd6-ed89c10e6f5c', '57a196f439c8ddbc5b0f51cca763b3c5', 262) },
      { id: 'deadly-simplicity', level: 1, feat_kind: 'class', shown_while: 'favored.simple', ref: ref('Deadly Simplicity', '12ca419e-c57c-407a-865a-5de375d1bdb3', 'd1c4c7a82771fff9f2e1f7097bcf6998', 113) },
    ],
    effects: [...each(['armor.light', 'armor.medium'], 1), rank('saves.fortitude', 2), rank('weapons.martial', 1, 3), ...each(['weapons.favored', 'weapons.martial', 'weapons.simple', 'weapons.unarmed'], 2, 7),
      ...critical(7, "When you critically succeed at an attack roll using your deity's favored weapon, you apply the weapon's critical specialization effect; You can use your spell DC in place of your class DC."),
      spells(2, 11), ...each(['armor.light', 'armor.medium'], 2, 13), rank('saves.fortitude', 3, 15),
      { target: 'degrees.saves.fortitude', op: 'add', level: 15, entry: { id: 'warpriest', from: 'success', to: 'critical_success', text: 'When you roll a success at a Fortitude save, you get a critical success instead.' } },
      rank('weapons.favored', 3, 19), spells(3, 19)] },
];

})();
const clericFeats = (() => {
// Cleric feats, levels 1 to 4 (Player Core pp. 113-116, fc82.54). Each was read in full; those that need nothing on the sheet are in
// review/no_rules.js, and Cantrip Expansion is in feat/wizard.js. Prerequisites are checked, never enforced (pf2e/prerequisites.js).
const SAVES = ['fortitude', 'reflex', 'will'];
const saves = (situation) => SAVES.map((s) => ({ target: `saves.${s}`, value: 2, bonus_type: 'circumstance', situation }));
const FONT = [['heal', 1554], ['harm', 1552]];

return [
  // Domain Initiate. "You can select this feat multiple times, selecting a different domain each time".
  { entry_id: '9f7661f3-d2ef-4c98-acf6-b3060a6f6476',
    choices: [{ id: 'domain', level: 1, distinct: 'domain-initiate', from: { type: 'domain', on_list: { list: 'deity.domains', only: true, off: "not one of your deity's domains" } } }] },
  // Deadly Simplicity: one die step, or a d4 unarmed attack to d6, which is the same step.
  { entry_id: '12ca419e-c57c-407a-865a-5de375d1bdb3', effects: [{ target: 'favored.die_step', value: 2, bonus_type: 'die_step' }] },
  // Premonition of Avoidance, p. 114.
  { entry_id: 'd1456213-7e42-4fbb-b244-050605c8ca27', effects: saves('against a hazard, with Premonition of Avoidance') },
  // Emblazon Armament, p. 115: a weapon's Strikes, thrown and ranged too, never an unarmed attack's.
  { entry_id: 'a98aedcb-176e-474e-8502-7de98379f5eb',
    effects: ['simple', 'martial', 'advanced'].map((category) => ({ target: 'strikes.*.*.damage.0.flat', value: 1, bonus_type: 'status', where: { category, main: true }, situation: 'with the weapon you emblazoned' })),
    not_encoded: ['Emblazon Armament: "The shield gains a +1 status bonus to its Hardness." Not on the sheet'] },
  // Versatile Font, p. 115: both spells are the font's, and each day's preparations say how many of each. They go on a list of
  // the feat's own, so the font you had to pick first isn't marked already_has.
  { entry_id: 'f3daf906-4ec2-48be-8ea8-e98a2291644f',
    nodes: { 'deity.font_versatile': { list: true } },
    effects: FONT.map(([id, aonid]) => ({ target: 'deity.font_versatile', op: 'add', entry: { id, name: id, aonid } })),
    choices: [{ id: 'prepare-font', level: 1, daily: true, count: { node: 'spellcasting.cleric.font_slots' }, prepares: { class: 'cleric', font: true }, options: FONT.map(([id]) => id) }] },
  // Warpriest's Armor, p. 116. The Warpriest's 13th-level feature is the only one that makes a Cleric an expert in medium armor.
  // ponytail: so expert is by level, a Cloistered Cleric's too, who shouldn't have the feat; read the rank once an effect can follow one.
  { entry_id: 'b55d3499-e687-4d00-997c-d7e2c380341b',
    effects: [{ target: 'rank.armor.heavy', op: 'rank', value: 1 }, { target: 'rank.armor.heavy', op: 'rank', value: 2, level: 13 }],
    not_encoded: ['Warpriest’s Armor: "You treat armor you wear of 2 Bulk or higher as though it were 1 Bulk lighter (to a minimum of 1 Bulk)." No Bulk on the sheet'] },
  // Divine Infusion, p. 116: "the target" can be you.
  { entry_id: '72e86793-f806-4a8b-aad9-acbd90e2a97a',
    not_encoded: ['Divine Infusion: "the target then deals an additional 1d6 damage with its melee weapons and unarmed attacks until the end of its next turn." Not on the sheet when you target yourself'] },
  // Raise Symbol, p. 116.
  { entry_id: '6663d2a8-c2ce-474f-930a-b113693a8767',
    effects: [...saves('with your religious symbol raised'), ...SAVES.map((s) => ({ target: `degrees.saves.${s}`, op: 'add', entry: { id: 'raise-symbol', from: 'success', to: 'critical_success', traits: ['vitality', 'void'],
      text: 'While your religious symbol is raised, if you roll a success at a saving throw against a vitality or void effect, you get a critical success instead.' } }))],
    not_encoded: ['Raise Symbol: "If the religious symbol you’re raising is a shield, such as with Emblazon Armaments, you gain the effects of Raise a Shield when you use this action and the effects of this action when you Raise a Shield." Its bonus to saves is a switch of its own: turn it on when you raise the shield'] },
  // Restorative Strike, p. 116.
  { entry_id: 'fc165e67-2187-4d98-a8df-74943e9d429c',
    effects: [{ target: 'strikes.*.melee.attack', value: 1, bonus_type: 'status', situation: "with Restorative Strike and your deity's favored weapon" }] },
];

})();
const witch = (() => {
// Witch (Player Core p. 178). Its printed fields give its numbers, feat slots and spell slots; this grants its named
// features. The patron is a subclass read from print (patronRules in pf2e/records.js).
const own = (id, level, feature) => ({ id, level, feature, ref: { id: `pf2e:class-feature:witch:${id}` } });

return {
  entry_id: '83e0336b-a7d3-4454-849c-053f085db34e',
  // The patron trains the skill, Patron's Gift says how its slot differs, and the Familiar feature's line covers its later
  // abilities (class_feature/witch.js).
  encodes: ['trained in one skill determined by your patron',
    'Spell slots: "* The patron conduit class feature gives you a 10th-rank spell slot that works a bit differently from other spell slots."',
    'Familiar ability (level 6)', 'Familiar ability (level 12)', 'Familiar ability (level 18)'],
  grants: [
    own('patron', 1, 'patron'),
    own('familiar', 1, 'familiar'),
    own('witch-spellcasting', 1, 'witch spellcasting'),
    own('hexes', 1, 'hexes'),
    own('magical-fortitude', 5, 'magical fortitude'),
    own('expert-spellcaster', 7, 'expert spellcaster'),
    own('reflex-expertise', 9, 'reflex expertise'),
    own('perception-expertise', 11, 'perception expertise'),
    own('weapon-expertise', 11, 'weapon expertise'),
    own('defensive-robes', 13, 'defensive robes'),
    own('weapon-specialization', 13, 'weapon specialization'),
    own('master-spellcaster', 15, 'master spellcaster'),
    own('will-of-the-pupil', 17, 'will of the pupil'),
    own('legendary-spellcaster', 19, 'legendary spellcaster'),
    own('patrons-gift', 19, 'patron’s gift'),
  ],
};

})();
const witchFeatures = (() => {
// The Witch's class features (in its class record, Player Core p. 178), as the Wizard's (class_feature/wizard.js).


const WITCH = { name: 'Witch', entry_id: '83e0336b-a7d3-4454-849c-053f085db34e', game_id: '88b7cecfd6d7e43e6b4f78e7fb08f364', version: '1.0', book: 'Player Core', page: 178 };
const feature = (id, name, rest = {}) => ({ id: `pf2e:class-feature:witch:${id}`, name, type: 'class_feature', class: WITCH, feature: name, ...rest });
const rank = (n, value) => ({ target: `rank.${n}`, op: 'rank', value });
const LEARNED = 'spellcasting.witch.learned';
const TRADITION = 'spellcasting.witch.tradition';
const ASK = ['uncommon', 'rare', 'unique'];
// A spell of the patron's tradition, which the patron puts on that list.
const OURS = { type: 'spell', any_trait: { list: TRADITION, empty: 'choose a patron first' } };
const teach = (id, level, count, from) => ({ id, level, count, adds: LEARNED, from: { ...OURS, ...from, access: ASK } });
const SPELL = ['cantrip', 'focus'];
const hex = (id, name, aonid) => ({ id, name, effects: [{ target: 'spells.focus', op: 'add', entry: { id: `witch:${id}`, name: name.toLowerCase(), aonid, class: 'witch', block: 'Witch Hexes' } }] });

return [
  // A rare patron (Baba Yaga) is the GM's to allow.
  feature('patron', 'Patron', {
    nodes: { [TRADITION]: { list: true } },
    choices: [{ id: 'patron', level: 1, from: { type: 'subclass', class: 'witch', kind: 'patron', access: ASK } }],
  }),
  // The spells it knows, as the Wizard's book; the patron's lesson adds its own (records.js).
  feature('familiar', 'Familiar', {
    nodes: { [LEARNED]: { list: true }, ...FAMILIAR_ABILITIES },
    choices: [
      teach('familiar-cantrips', 1, 10, { traits: ['cantrip'], not_traits: ['focus'] }),
      teach('familiar-1', 1, 5, { not_traits: SPELL, level: { min: 1, max: 1 } }),
      ...Array.from({ length: 19 }, (_, i) => i + 2).map((l) => teach(`familiar-level-${l}`, l, 2, { not_traits: SPELL, level: { min: 1, max: Math.ceil(l / 2) } })),
      // "It can learn any spell on your tradition's spell list": as many as you like, so an uncommon one doesn't ask.
      { id: 'learned', level: 1, count: null, optional: true, adds: LEARNED, from: { ...OURS, not_traits: ['focus'] } },
    ],
    // One more to pick, beside the patron's; "another extra ability at 6th, 12th, and 18th levels".
    effects: [1, 6, 12, 18].map((level) => ({ target: 'familiar.abilities', value: 1, level })),
    grants: [{ id: 'familiar', level: 1, ref: FAMILIAR }],
    not_encoded: ['Familiar: "If your familiar dies, your patron replaces it during your next daily preparations." Not on the sheet'],
  }),
  // The numbers and slots are print's (pf2e/records.js, spellRules).
  feature('witch-spellcasting', 'Witch Spellcasting', {
    choices: [
      { id: 'prepare-cantrips', level: 1, daily: true, count: { node: 'spellcasting.witch.cantrips' }, prepares: { class: 'witch', cantrips: true }, from: { list: LEARNED, traits: ['cantrip'] } },
      ...[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((r) => ({ id: `prepare-${r}`, level: 2 * r - 1, daily: true, count: { node: `spellcasting.witch.slots.${r}` }, prepares: { class: 'witch', rank: r }, from: { list: LEARNED, level: { max: r }, not_traits: ['cantrip'] } })),
    ],
  }),
  feature('hexes', 'Hex Spells', {
    choices: [{ id: 'hex', level: 1, options: [hex('patrons_puppet', "Patron's Puppet", 1882), hex('phase_familiar', 'Phase Familiar', 1884)] }],
    effects: [{ target: 'abilities.automatic', op: 'add', entry: { id: 'hexes', name: 'Hexes', text: 'You can use only one hex each turn, and any attempts to use a second hex on that turn fail and the actions are lost.' } }],
  }),
  feature('magical-fortitude', 'Magical Fortitude', { effects: [rank('saves.fortitude', 2)] }),
  feature('expert-spellcaster', 'Expert Spellcaster', { effects: [rank('spellcasting.witch', 2)] }),
  feature('reflex-expertise', 'Reflex Expertise', { effects: [rank('saves.reflex', 2)] }),
  feature('perception-expertise', 'Perception Expertise', { effects: [rank('perception', 2)] }),
  feature('weapon-expertise', 'Weapon Expertise', { effects: [rank('weapons.simple', 2), rank('weapons.unarmed', 2)] }),
  feature('defensive-robes', 'Defensive Robes', { effects: [rank('armor.unarmored', 2)] }),
  feature('weapon-specialization', 'Weapon Specialization', { effects: [{ target: 'weapon_specialization', op: 'rank', value: 1 }] }),
  feature('master-spellcaster', 'Master Spellcaster', { effects: [rank('spellcasting.witch', 3)] }),
  feature('will-of-the-pupil', 'Will of the Pupil', {
    effects: [rank('saves.will', 3), { target: 'degrees.saves.will', op: 'add', entry: { id: 'will-of-the-pupil', from: 'success', to: 'critical_success', text: 'When you roll a success on a Will save, you get a critical success instead.' } }],
  }),
  feature('legendary-spellcaster', 'Legendary Spellcaster', { effects: [rank('spellcasting.witch', 4)] }),
  // The slot is the table's; the text has its limits.
  feature('patrons-gift', "Patron's Gift", { effects: [{ target: 'abilities.automatic', op: 'add', entry: { id: 'patrons_gift', name: "Patron's Gift", printed: true } }] }),
];

})();
const witchFeats = (() => {
// Witch feats, levels 1 to 4 (Player Core pp. 186-187, Howl of the Wild p. 63, fc82.58). Each was read in full; those that need
// nothing on the sheet are in review/no_rules.js, and Cantrip Expansion and Enhanced Familiar are in feat/wizard.js.

// spellId's (pf2e/records.js), which can't be imported here: it imports this file.
const spellId = (name) => `spell_${name.toLowerCase().replaceAll(' ', '_')}`;
// As class_feature/witch.js's hexes.
const hex = (id, name, aonid) => ({ target: 'spells.focus', op: 'add', entry: { id: `witch:${id}`, name, aonid, class: 'witch', block: 'Witch Hexes' } });
// "Your familiar learns the associated spell", whatever its tradition, as the patron's (pf2e/records.js, patronRules).
const spell = (name, aonid) => ({ target: 'spellcasting.witch.learned', op: 'add', entry: { id: spellId(name), name, level: 1, aonid } });
const lesson = (id, name, ...effects) => ({ id, name: `Lesson of ${name}`, effects });
const ELEMENTS = [['Breathe Fire', 1457], ['Gust of Wind', 1550], ['Hydraulic Push', 1561], ['Pummeling Rubble', 1642]];
const ELEMENT = 'feat.{app}.element';
const ARMAMENTS = [['eldritch_nails', 'Eldritch Nails'], ['iron_teeth', 'Iron Teeth'], ['living_hair', 'Living Hair']];

return [
  // Cackle, p. 186.
  { entry_id: 'f92da7d3-10e0-4098-9db3-0eb8c4764605', effects: [hex('cackle', 'cackle', 1875)] },
  // Basic Lesson, p. 186, with the basic lessons of p. 185, which no published record has.
  { entry_id: '54df3297-baec-487b-81ad-4635c681f184',
    nodes: { [ELEMENT]: { base: 0 } },
    choices: [
      { id: 'lesson', level: 1, options: [
        lesson('dreams', 'Dreams', hex('veil_of_dreams', 'veil of dreams', 1886), spell('Sleep', 1675)),
        lesson('elements', 'the Elements', hex('elemental_betrayal', 'elemental betrayal', 1878), { target: ELEMENT, value: 1 }),
        lesson('life', 'Life', hex('life_boost', 'life boost', 1879), spell('Spirit Link', 1686)),
        lesson('protection', 'Protection', hex('blood_ward', 'blood ward', 1874), spell('Mystic Armor', 1611)),
        lesson('vengeance', 'Vengeance', hex('needle_of_vengeance', 'needle of vengeance', 1881), spell('Phantom Pain', 1632)),
      ] },
      // The Lesson of the Elements' "your choice of": none for another lesson.
      { id: 'element-spell', level: 1, count: { node: ELEMENT }, options: ELEMENTS.map(([name, aonid]) => ({ id: spellId(name), name, effects: [spell(name, aonid)] })) },
    ],
    // The one basic lesson in no core book. An option can't ask for access, so it's a line.
    not_encoded: ['Basic Lesson: the uncommon Lesson of Calamity (Pathfinder #169: Kindled Magic p. 75), "You gain the stumbling curse hex, and your familiar learns ill omen", isn\'t one of the options'] },
  // Cauldron, p. 186.
  { entry_id: '1b1ed7ca-59eb-4ee0-9660-86588a1083d7', not_encoded: [
    'Cauldron: "You can use the Craft activity to create oils and potions. You immediately gain the formulas for four common 1st-level oils or potions. At 4th level and every 2 levels beyond that, you gain the formula for a common oil or potion of that level or lower". Formulas aren\'t on the sheet',
    'Cauldron: "During your daily preparations, you can create one temporary oil or potion using a formula you know." Two with master proficiency in spell DC, three with legendary. Not on the sheet'] },
  // Witch's Armaments, p. 186: "more than once, gaining a different unarmed attack each time".
  { entry_id: '463925ed-a4be-42c0-a50b-893e8768d01b',
    nodes: Object.fromEntries(ARMAMENTS.map(([id]) => [`feat.{app}.${id}`, { base: 0 }])),
    choices: [{ id: 'armament', level: 1, distinct: 'witchs-armaments', options: ARMAMENTS.map(([id, name]) => ({ id, name, effects: [{ target: `feat.{app}.${id}`, value: 1 }] })) }],
    grants: ARMAMENTS.map(([id]) => ({ id: id.replace('_', '-'), level: 1, shown_while: `feat.{app}.${id}`, ref: { id: `pf2e:witchs-armament:${id}` } })) },
  // Familiar's Language, p. 187.
  { entry_id: '487ac094-6809-4609-8bb5-6ce3861c95d0', not_encoded: ['Familiar\'s Language: "You can ask questions of, receive answers from, and use the Diplomacy skill with creatures of the same family of animals as your familiar." Not on the sheet'] },
  // Rites of Convocation, p. 187.
  { entry_id: '36457633-b75d-4c63-a88e-39801e1eaf2e', not_encoded: ['Rites of Convocation: "Choose one summon spell (such as summon animal, summon construct, and so forth) that appears on the spell list of your spellcasting tradition." The spell, and the prepared spell you replace with it, aren\'t on the sheet'] },
];

})();
const druid = (() => {
// Druid (Player Core p. 122). Its printed fields give its numbers, feat slots and spell slots; this grants its named
// features. An order is a subclass read from print (orderRules in pf2e/records.js).
const own = (id, level, feature) => ({ id, level, feature, ref: { id: `pf2e:class-feature:druid:${id}` } });
const SHIELD_BLOCK = { name: 'Shield Block', entry_id: 'cbf01e14-deb2-4c12-8dd6-ed89c10e6f5c', game_id: '57a196f439c8ddbc5b0f51cca763b3c5', version: '1.0', book: 'Player Core', page: 262 };

return {
  entry_id: '823fe315-d9ee-4184-9705-e940a65cbe7c',
  // The order trains the skill, and Primal Hierophant says how its slot differs (class_feature/druid.js).
  encodes: ['trained in one skill determined by your druidic order',
    'Spell slots: "* The primal hierophant class feature gives you a 10th-rank spell slot that works a bit differently from other spell slots."'],
  grants: [
    { id: 'shield-block', level: 1, feature: 'shield block', ref: SHIELD_BLOCK, feat_kind: 'general' },
    own('druid-spellcasting', 1, 'druid spellcasting'),
    own('anathema', 1, 'anathema'),
    own('druidic-order', 1, 'druidic order'),
    own('voice-of-nature', 1, 'voice of nature'),
    own('wildsong', 1, 'wildsong'),
    own('fortitude-expertise', 3, 'fortitude expertise'),
    own('perception-expertise', 3, 'perception expertise'),
    own('reflex-expertise', 5, 'reflex expertise'),
    own('expert-spellcaster', 7, 'expert spellcaster'),
    own('weapon-expertise', 11, 'weapon expertise'),
    own('wild-willpower', 11, 'wild willpower'),
    own('medium-armor-expertise', 13, 'medium armor expertise'),
    own('weapon-specialization', 13, 'weapon specialization'),
    own('master-spellcaster', 15, 'master spellcaster'),
    own('legendary-spellcaster', 19, 'legendary spellcaster'),
    own('primal-hierophant', 19, 'primal hierophant'),
  ],
};

})();
const druidFeatures = (() => {
// The Druid's class features (in its class record, Player Core p. 122), as the Cleric's (class_feature/cleric.js).
const DRUID = { name: 'Druid', entry_id: '823fe315-d9ee-4184-9705-e940a65cbe7c', game_id: 'c5bd4346c8ae2315aabf04d81719cba6', version: '1.0', book: 'Player Core', page: 122 };
const feature = (id, name, rest = {}) => ({ id: `pf2e:class-feature:druid:${id}`, name, type: 'class_feature', class: DRUID, feature: name, ...rest });
const rank = (n, value) => ({ target: `rank.${n}`, op: 'rank', value });
const LEARNED = 'spellcasting.druid.learned';
const ASK = ['uncommon', 'rare', 'unique'];
// "from the common spells on the primal spell list, or from other primal spells to which you gain access and learn via Learn a Spell".
const PRIMAL = [{ traits: ['primal'], access: ASK }, { on_list: { list: LEARNED, only: true } }];
const prepare = (r) => ({ id: `prepare-${r}`, level: 2 * r - 1, daily: true, count: { node: `spellcasting.druid.slots.${r}` }, prepares: { class: 'druid', rank: r },
  from: { type: 'spell', not_traits: ['cantrip', 'focus'], level: { max: r }, any: PRIMAL } });
const text = (id, name) => ({ target: 'abilities.automatic', op: 'add', entry: { id, name, printed: true } });

return [
  // No spellbook: the whole primal list. The numbers and slots are print's (pf2e/records.js, spellRules).
  feature('druid-spellcasting', 'Druid Spellcasting', {
    nodes: { [LEARNED]: { list: true } },
    choices: [
      { id: 'learned', level: 1, count: null, optional: true, adds: LEARNED, from: { type: 'spell', traits: ['primal'], not_traits: ['focus'] } },
      { id: 'prepare-cantrips', level: 1, daily: true, count: { node: 'spellcasting.druid.cantrips' }, prepares: { class: 'druid', cantrips: true },
        from: { type: 'spell', traits: ['cantrip'], not_traits: ['focus'], any: PRIMAL } },
      ...[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map(prepare),
    ],
  }),
  feature('anathema', 'Anathema', {
    // Its list is a section of its own in print.
    effects: [{ target: 'abilities.automatic', op: 'add', entry: { id: 'druid_anathema', name: 'Anathema', text: 'The following acts are anathema to all druids: despoil natural places, consume more natural resources than you require to live comfortably, teach the Wildsong to non-druids. If you repeatedly perform these acts, you lose your magical abilities from the druid class, including your druid spellcasting and the benefits of your order. These abilities can be regained only if you demonstrate your repentance with an atone ritual.' } }],
  }),
  feature('druidic-order', 'Druidic Order', { nodes: { 'druid.orders': { list: true } }, choices: [{ id: 'order', level: 1, from: { type: 'subclass', class: 'druid', kind: 'druidic_order' } }] }),
  // "You gain your choice of the Animal Empathy or Plant Empathy druid feat."
  feature('voice-of-nature', 'Voice of Nature', { choices: [{ id: 'feat', level: 1, feat_kind: 'class', from: { type: 'feat', traits: ['druid'], level: { max: 1 }, names: ['Animal Empathy (Druid)', 'Plant Empathy'] } }] }),
  feature('wildsong', 'Wildsong', { effects: [{ target: 'languages', op: 'add', entry: { id: 'wildsong', name: 'Wildsong' } }] }),
  feature('fortitude-expertise', 'Fortitude Expertise', { effects: [rank('saves.fortitude', 2)] }),
  feature('perception-expertise', 'Perception Expertise', { effects: [rank('perception', 2)] }),
  feature('reflex-expertise', 'Reflex Expertise', { effects: [rank('saves.reflex', 2)] }),
  feature('expert-spellcaster', 'Expert Spellcaster', { effects: [rank('spellcasting.druid', 2)] }),
  feature('weapon-expertise', 'Weapon Expertise', { effects: [rank('weapons.simple', 2), rank('weapons.unarmed', 2)] }),
  feature('wild-willpower', 'Wild Willpower', {
    effects: [rank('saves.will', 3), { target: 'degrees.saves.will', op: 'add', entry: { id: 'wild-willpower', from: 'success', to: 'critical_success', text: 'When you roll a success at a Will save, you get a critical success instead.' } }],
  }),
  feature('medium-armor-expertise', 'Medium Armor Expertise', { effects: [rank('armor.light', 2), rank('armor.medium', 2), rank('armor.unarmored', 2)] }),
  feature('weapon-specialization', 'Weapon Specialization', { effects: [{ target: 'weapon_specialization', op: 'rank', value: 1 }] }),
  feature('master-spellcaster', 'Master Spellcaster', { effects: [rank('spellcasting.druid', 3)] }),
  feature('legendary-spellcaster', 'Legendary Spellcaster', { effects: [rank('spellcasting.druid', 4)] }),
  // The slot is the table's; the text has its limits.
  feature('primal-hierophant', 'Primal Hierophant', { effects: [text('primal_hierophant', 'Primal Hierophant')] }),
];

})();
const druidFeats = (() => {
// Druid feats, levels 1 to 4 (Player Core pp. 127-131, fc82.61), and the legacy ones with no remastered version or that a legacy
// order gives. Each was read in full; those that need nothing on the sheet are in review/no_rules.js, and Enhanced Familiar is in
// feat/wizard.js.



const SAVES = ['fortitude', 'reflex', 'will'];
const focus = (name, aonid) => ({ target: 'spells.focus', op: 'add', entry: { id: `druid:${name.replaceAll(' ', '_')}`, name, aonid, class: 'druid', block: 'Druid Order Spells' } });
const form = (entry_id, feat, name, aonid) => ({ entry_id, effects: [focus(name, aonid)], not_encoded: [`${feat}: the forms' own numbers aren't on the sheet`] });
const line = (entry_id, ...not_encoded) => ({ entry_id, not_encoded });
const resists = (entry_id, type, bonus_type, against) => ({ entry_id,
  effects: [{ target: `resistances.${type}`, compute: HALF_LEVEL_MIN_1, bonus_type: 'resistance' }, ...SAVES.map((s) => ({ target: `saves.${s}`, value: 1, bonus_type, against }))] });

// [id, name, its initial order spell, the spell's AoN id, remastered where there is one]
const ORDERS = [['animal', 'Animal', 'heal animal', 1855], ['cultivation', 'Cultivation', 'cornucopia', 1856], ['flame', 'Flame', 'wildfire', 1308], ['leaf', 'Leaf', 'cornucopia', 1856],
  ['spore', 'Spore', 'mushroom patch', 2442], ['stone', 'Stone', 'crushing ground', 1306], ['storm', 'Storm', 'tempest surge', 1860], ['untamed', 'Untamed', 'untamed shift', 1862], ['wave', 'Wave', 'rising surf', 1310]];
const each = (node) => Object.fromEntries(ORDERS.map(([id]) => [`druid.${node}.${id}`, { base: 0 }]));
const member = (id, name) => ({ target: 'druid.orders', op: 'add', entry: { id, name } });

// Leshy Familiar, p. 127, and Core Rulebook p. 133 ("a Tiny plant (or fungus for a fungus leshy)"): the ability it always has.
const leshy = (entry_id, text) => ({ entry_id, grants: [{ id: 'familiar', level: 1, ref: FAMILIAR }],
  choices: [{ id: 'body', level: 1, from: { type: 'familiar_ability', names: ['Plant', 'Fungus'] }, text }] });

return [
  // Untamed Form, p. 128, and the Core Rulebook's Wild Shape, p. 134: a second order spell, so a second Focus Point.
  form('06a340a8-5b01-44c8-aea4-7731089c81d1', 'Untamed Form', 'untamed form', 1861),
  form('c1b004f7-8236-4c4d-9770-6ec1fa3a1b52', 'Wild Shape', 'wild shape', 481),
  leshy('1d726ecc-b3c5-4010-b3fe-9e7f37815638', "Your choice of either the plant or fungus familiar ability; this doesn't count against your usual limit of familiar abilities."),
  leshy('07bd1b6a-0904-4238-8c1f-c6adcea31190', 'A Tiny plant (or fungus for a fungus leshy).'),
  // Animal Companion, p. 127 and Core Rulebook p. 133, and Mature Animal Companion, p. 130 (bd_521Studios-fc82.56).
  ...['e34ad671-9c0d-4164-95ab-e8a428b9eaba', 'eca3dc31-8fac-4460-8abf-dcf28038a9ba'].map((id) => line(id, "Animal Companion: the companion isn't on the sheet")),
  line('3a5849e0-e8eb-4110-9e6a-f03b20beb907', "Mature Animal Companion: the companion isn't on the sheet"),
  // Animal Empathy and Plant Empathy, p. 127.
  line('8fcbc7fc-971c-440d-a919-77e804f6730c', 'Animal Empathy: "You can ask questions of, receive answers from, and use the Diplomacy skill with animals." Not on the sheet'),
  line('9dc18eaf-7da1-4417-8676-f210c3ad8dab', 'Plant Empathy: "You can ask questions of, receive answers from, and use the Diplomacy skill with plants and fungus." Not on the sheet'),
  // Verdant Weapon, p. 128.
  line('417945f3-4103-4f6c-a0ec-cb7af25ef24d', 'Verdant Weapon: "imprinting it with the potential of a single level 0 weapon you are trained with and that has no mechanical parts or metal components". Add that weapon as gear; the sheet doesn\'t check it'),
  // Order Explorer, p. 129. The feat's own prerequisite says whether it's of the order picked (pf2e/prerequisites.js).
  { entry_id: 'f67f4843-843b-4201-882f-74e00b4fefd1', repeatable: true,
    nodes: { 'druid.orders': { list: true }, ...each('own_order'), ...each('explored') },
    choices: [
      { id: 'order', level: 1, distinct: 'order-explorer', text: 'Choose an order other than your own.', options: ORDERS.map(([id, name]) => ({ id, name, when: { node: `druid.own_order.${id}`, max: 0, off: 'your own order' },
        effects: [member(id, name), ...(['cultivation', 'spore'].includes(id) ? [member('leaf', 'Leaf')] : []), { target: `druid.explored.${id}`, value: 1 }] })) },
      { id: 'feat', level: 1, feat_kind: 'class', text: 'You gain a 1st-level feat that lists that order as a prerequisite.',
        from: { type: 'feat', names: ['Animal Companion', 'Leshy Familiar', 'Storm Born', 'Untamed Form', 'Wild Shape', 'Fire Lung', 'Steadying Stone', 'Shore Step'] } },
    ],
    not_encoded: ['Order Explorer: "If you commit acts anathema to your new order, you lose all feats and abilities requiring that order but retain your other druid feats and abilities." Not on the sheet'] },
  // Order Magic, p. 131.
  { entry_id: '923b82fb-89fe-424f-859d-ad427afe3950', repeatable: true, nodes: each('explored'),
    choices: [{ id: 'order', level: 1, distinct: 'order-magic', text: 'Choose an order you have selected with Order Explorer.',
      options: ORDERS.map(([id, name, spell, aonid]) => ({ id, name, when: { node: `druid.explored.${id}`, min: 1, off: 'not an order you selected with Order Explorer' }, effects: [focus(spell, aonid)] })) }] },
  // Poison Resistance, p. 129, and Fire Resistance, Secrets of Magic p. 199.
  resists('e5aef90d-715d-430b-bfa2-3b96337fe890', 'poison', 'status', 'poisons'),
  resists('c92f2706-5fd9-4b31-8f91-a1ba4f83c72e', 'fire', 'circumstance', 'fire effects'),
  // Leshy Familiar Secrets, p. 130: one more a day, from its own three.
  { entry_id: '66cc9635-53ce-4e28-bd45-d2963a2f8a6c', nodes: { 'familiar.abilities_per_day': { base: 0 } }, effects: [{ target: 'familiar.abilities_per_day', value: 1 }],
    choices: [{ id: 'ability', level: 1, daily: true, from: { type: 'familiar_ability', traits: ['leshy_familiar'] }, text: 'You can select one additional familiar ability each day, which must be one of the leshy familiar abilities.' }] },
  // Anthropomorphic Shape, p. 129.
  line('4f6fe91e-aa62-477f-b463-f3bb8d7d4707', 'Anthropomorphic Shape: "You add the shapes listed in *humanoid form* to your untamed form list." The forms aren\'t on the sheet'),
  // Fire Lung, Shore Step and Steadying Stone, Secrets of Magic p. 198.
  line('e9c3fe90-7af3-4ac2-8ebf-c7ad5fea59f8', 'Fire Lung: "You can breathe normally in areas of ash and smoke without risk of suffocation, and you ignore the concealed condition from smoke." Not on the sheet',
    'Fire Lung: "You need only a successful DC 10 flat check to recover from persistent fire damage, rather than DC 15 (and the DC when receiving particularly effective assistance is 5 instead of 10)." Not on the sheet'),
  line('b8d24f77-97ce-46d6-8721-fa725f17ea03', 'Shore Step: "You ignore difficult terrain resulting from shallow water. In addition, if you roll a success on an Acrobatics check to Balance on a slippery or wet surface, or on an Athletics check to Swim, you get a critical success instead." Not on the sheet'),
  // "If you're a rock dwarf, this bonus increases to +3."
  { entry_id: 'bc29644b-69c9-4866-9bfd-b8493ebbbcb0', nodes: { 'heritage.rock_dwarf': { base: 0 } },
    effects: [...['fortitude', 'reflex'].map((s) => [s, { situation: 'for your DC against Shove or Trip, on the ground' }]), ...SAVES.map((s) => [s, { against: 'effects that would knock you prone, on the ground' }])]
      .map(([s, when]) => ({ target: `saves.${s}`, compute: BY_RANK, args: { rank: 'heritage.rock_dwarf', by: [2, 3] }, bonus_type: 'circumstance', ...when })),
    not_encoded: ['Steadying Stone: "If you roll a success on an Acrobatics check made to Balance on uneven ground composed of earth or rock, you get a critical success instead." Not on the sheet'] },
  // Natural Swimmer, Secrets of Magic p. 199.
  { entry_id: '05335f06-17bc-46cb-a8e9-44f3680f1488', effects: [{ target: 'speed.swim', value: 15, bonus_type: 'speed' }],
    not_encoded: ['Natural Swimmer: "If you already have a permanent swim Speed, swimming up or down isn\'t difficult terrain." Not on the sheet'] },
];

})();
const ranger = (() => {
// Ranger (Player Core p. 152). Its printed fields give its numbers and feat slots; this grants its named features. It has no
// spell slots: a warden spell (WARDEN, pf2e/rules.js) gives the rank in the spell attack and DC declared here.


const own = (id, level, feature) => ({ id, level, feature, ref: { id: `pf2e:class-feature:ranger:${id}` } });

return {
  entry_id: '6adeef88-33ae-44f3-aa02-f7228fccd372',
  // "Your warden spells are primal spells ... Your spellcasting attribute is Wisdom" (p. 153). The tradition is a list, as the
  // Witch's, since a Vindicator's are divine.
  nodes: {
    'rank.spellcasting.ranger': { base: 0, data: { fold: 'rank' } },
    'spellcasting.ranger.attack': { base: 0, data: { attribute: 'wis' } },
    'spellcasting.ranger.dc': { base: 10, data: { attribute: 'wis' } },
    'spellcasting.ranger.tradition': { list: true },
  },
  effects: [
    ...['attack', 'dc'].flatMap((x) => [{ target: `spellcasting.ranger.${x}`, from: 'attributes.wis', bonus_type: 'ability' },
      { target: `spellcasting.ranger.${x}`, compute: PROFICIENCY, args: { rank: 'rank.spellcasting.ranger' } }]),
    { target: 'spells.innate_rank', from: 'rank.spellcasting.ranger', bonus_type: 'spell_rank' },
    { target: 'spellcasting.ranger.tradition', op: 'add', entry: { id: 'primal', name: 'Primal' } },
  ],
  grants: [
    own('hunt-prey', 1, 'hunt prey'),
    own('hunters-edge', 1, 'hunter’s edge'),
    own('will-expertise', 3, 'will expertise'),
    own('ranger-weapon-expertise', 5, 'ranger weapon expertise'),
    own('trackless-journey', 5, 'trackless journey'),
    own('natural-reflexes', 7, 'natural reflexes'),
    own('perception-mastery', 7, 'perception mastery'),
    own('weapon-specialization', 7, 'weapon specialization'),
    own('natures-edge', 9, 'nature’s edge'),
    own('ranger-expertise', 9, 'ranger expertise'),
    own('wardens-endurance', 11, 'warden’s endurance'),
    own('medium-armor-expertise', 11, 'medium armor expertise'),
    own('unimpeded-journey', 11, 'unimpeded journey'),
    own('martial-weapon-mastery', 13, 'martial weapon mastery'),
    own('greater-natural-reflexes', 15, 'greater natural reflexes'),
    own('greater-weapon-specialization', 15, 'greater weapon specialization'),
    own('perception-legend', 15, 'perception legend'),
    own('masterful-hunter', 17, 'masterful hunter'),
    own('medium-armor-mastery', 19, 'medium armor mastery'),
    own('swift-prey', 19, 'swift prey'),
  ],
};

})();
const rangerFeatures = (() => {
// The Ranger's class features (Player Core pp. 154-156), as the Rogue's (class_feature/rogue.js). What depends on Hunt Prey is
// under one switch, HUNTED_PREY; a bonus to one action has a situation of its own.



const RANGER = { name: 'Ranger', entry_id: '6adeef88-33ae-44f3-aa02-f7228fccd372', game_id: '638739d6ceb8195e61454a34ee0f0bbb', version: '1.0', book: 'Player Core', page: 152 };
const feature = (id, name, rest = {}) => ({ id: `pf2e:class-feature:ranger:${id}`, name, type: 'class_feature', class: RANGER, feature: name, ...rest });
const rank = (n, value) => ({ target: `rank.${n}`, op: 'rank', value });
const each = (names, value) => names.map((n) => rank(n, value));
const degree = (save, id, from, to, text) => ({ target: `degrees.saves.${save}`, op: 'add', entry: { id, from, to, text } });
const text = (id, name, words) => ({ target: 'abilities.automatic', op: 'add', entry: { id, name, ...(words ? { text: words } : { printed: true }) } });
const ARMOR = ['armor.light', 'armor.medium', 'armor.unarmored'];
const WEAPONS = ['simple', 'martial', 'unarmed'];
const PREY_CHECKS = [['perception', 'to Seek your hunted prey'], ['skills.survival', 'to Track your hunted prey']];

return [
  feature('hunt-prey', 'Hunt Prey', {
    effects: [...PREY_CHECKS.map(([target, situation]) => ({ target, value: 2, bonus_type: 'circumstance', situation })),
      text('hunt_prey', 'Hunt Prey', "You ignore the penalty for making ranged attacks within your second range increment against the prey you're hunting.")],
  }),
  // The Vindication edge is for Vindicators: until the Dedication feat puts it on the list, the GM's call (521-Architect).
  feature('hunters-edge', "Hunter's Edge", {
    nodes: { 'ranger.vindicator': { list: true } },
    choices: [{ id: 'edge', level: 1, from: { type: 'subclass', class: 'ranger', kind: 'hunters_edge', any: [{ not_traits: ['vindicator'] }, { on_list: { list: 'ranger.vindicator', off: 'for Vindicators' } }] } }],
  }),
  feature('will-expertise', 'Will Expertise', { effects: [rank('saves.will', 2)] }),
  // "all such weapons and unarmed attacks when attacking your hunted prey": not advanced weapons.
  feature('ranger-weapon-expertise', 'Ranger Weapon Expertise', {
    effects: [...each(WEAPONS.map((w) => `weapons.${w}`), 2), ...WEAPONS.map((category) => ({ target: 'strikes.*.*.critical_specialization', value: 1, bonus_type: 'critical_specialization', where: { category }, against: HUNTED_PREY }))],
  }),
  feature('trackless-journey', 'Trackless Journey', { effects: [text('trackless_journey', 'Trackless Journey')] }),
  feature('natural-reflexes', 'Natural Reflexes', { effects: [rank('saves.reflex', 3), degree('reflex', 'natural-reflexes', 'success', 'critical_success', 'When you roll a success on a Reflex save, you get a critical success instead.')] }),
  feature('perception-mastery', 'Perception Mastery', { effects: [rank('perception', 3)] }),
  feature('weapon-specialization', 'Weapon Specialization', { effects: [{ target: 'weapon_specialization', op: 'rank', value: 1 }] }),
  feature('natures-edge', "Nature's Edge", { effects: [text('natures_edge', "Nature's Edge")] }),
  feature('ranger-expertise', 'Ranger Expertise', { effects: [rank('class_dc', 2)] }), // and WARDEN's (pf2e/rules.js)
  feature('wardens-endurance', "Warden's Endurance", { effects: [rank('saves.fortitude', 3), degree('fortitude', 'wardens-endurance', 'success', 'critical_success', 'When you roll a success on a Fortitude save, you get a critical success instead.')] }),
  feature('medium-armor-expertise', 'Medium Armor Expertise', { effects: each(ARMOR, 2) }),
  feature('unimpeded-journey', 'Unimpeded Journey', { effects: [text('unimpeded_journey', 'Unimpeded Journey')] }),
  feature('martial-weapon-mastery', 'Martial Weapon Mastery', { effects: each(WEAPONS.map((w) => `weapons.${w}`), 3) }),
  feature('greater-natural-reflexes', 'Greater Natural Reflexes', {
    effects: [rank('saves.reflex', 4), degree('reflex', 'greater-natural-reflexes', 'critical_failure', 'failure', 'When you roll a critical failure on a Reflex save, you get a failure instead.'),
      text('greater_natural_reflexes', 'Greater Natural Reflexes', 'When you fail a Reflex save against an effect that deals damage, you halve the damage you take.')],
  }),
  feature('greater-weapon-specialization', 'Greater Weapon Specialization', { effects: [{ target: 'weapon_specialization', op: 'rank', value: 2 }] }),
  feature('perception-legend', 'Perception Legend', { effects: [rank('perception', 4)] }),
  // "If you have master proficiency in Perception, you gain a +4 circumstance bonus ... when you Seek your prey", and so Survival.
  // Its warden spells are WARDEN's, and each edge has its own 17th-level part (subclass/ranger.js).
  feature('masterful-hunter', 'Masterful Hunter', {
    effects: [rank('class_dc', 3), ...PREY_CHECKS.map(([target, situation]) => ({ target, compute: BY_RANK, args: { rank: `rank.${target}`, by: [0, 0, 0, 4, 4] }, bonus_type: 'circumstance', situation })),
      text('masterful_hunter', 'Masterful Hunter', "When using a ranged weapon that you have master proficiency in, you can ignore the penalty if attacking your hunted prey within the weapon's second and third range increments.")],
  }),
  feature('medium-armor-mastery', 'Medium Armor Mastery', { effects: each(ARMOR, 3) }),
  feature('swift-prey', 'Swift Prey', { effects: [text('swift_prey', 'Swift Prey')] }),
];

})();
const edges = (() => {
// The Ranger's hunter's edges (Player Core p. 154, Core Rulebook p. 168, War of Immortals p. 64). Both editions of an edge say
// the same. Each has a part at 17th level, Masterful Hunter's.




const both = (ids, rules) => ids.map((entry_id) => ({ entry_id, ...rules(entry_id) }));
const prey = (target, value, more) => ({ target, value, bonus_type: 'circumstance', against: HUNTED_PREY, ...more });
const ranked = (target, rank, by, more) => ({ target, compute: BY_RANK, args: { rank, by }, bonus_type: 'circumstance', level: 17, ...more });
const FOILS = ['deception', 'intimidation', 'stealth'];
const RECALLS = ['arcana', 'crafting', 'occultism', 'society', 'medicine', 'nature', 'religion'];
const spellAttack = (target, value, more) => ({ target, value, bonus_type: 'status', against: HUNTED_PREY, ...more });

return [
  // Flurry: -3 (-2 agile) and -6 (-4 agile) in place of -5 (-4) and -10 (-8). The change is multiple_attack, whose highest counts,
  // so it never adds to another feat's lower penalty (Agile Grace). At 17th, with a weapon you're a master in, each Strike reads
  // flurry.master with its own rank (pf2e/strikes.js).
  ...both(['2945a00b-9310-42fa-abae-d9a7636c724f', '939bb623-b314-423d-931a-9089414dd14c'], () => ({
    effects: [['map2', 2], ['map3', 4]].map(([n, value]) => ({ target: `strikes.*.*.${n}`, value, bonus_type: 'multiple_attack', against: HUNTED_PREY }))
      .concat([{ target: 'flurry.master', value: 1, level: 17 }]),
  })),
  // Precision: on the first hit in a round only, so a switch of its own; the second (17th) and third (19th) are others.
  ...both(['9bbc3e30-b6f9-47de-950f-52447f757557', 'b7c61f4d-51bd-48bb-acff-c0e8426a8065'], (entry_id) => {
    const hit = (id, level, ...more) => [
      { target: 'strikes.*.*.damage', op: 'append', id, level, value: { count: 1, die: 8, type: 'precision' }, against: `${HUNTED_PREY}, ${id} hit in a round` },
      ...more.map((at) => ({ target: `strikes.*.*.damage.${entry_id}@{app}#${id}.count`, value: 1, level: at }))];
    return { effects: [...hit('first', 1, 11, 19), ...hit('second', 17, 19), ...hit('third', 19)] };
  }),
  // Outwit. At 17th, +4 with a skill you're a master in, and +2 AC if you're a master in what you wear. A Lore's +4 is on the
  // root's own expansion, which knows its rank (rules/character.js).
  ...both(['7a387c5e-486b-46fa-a6c0-959b881a1410', 'd4b0934e-6bf5-4906-9962-a95f71446bc3'], () => ({
    effects: [prey('ac', 1), ranked('ac', 'armor.rank', [0, 0, 0, 2, 2], { against: HUNTED_PREY }),
      ...FOILS.flatMap((s) => [prey(`skills.${s}`, 2), ranked(`skills.${s}`, `rank.skills.${s}`, [0, 0, 0, 4, 4], { against: HUNTED_PREY })]),
      ...RECALL_KNOWLEDGE.map((x) => ({ ...x, value: 2, bonus_type: 'circumstance', situation: RECALL_PREY })),
      ...RECALLS.map((s) => ranked(`skills.${s}`, `rank.skills.${s}`, [0, 0, 0, 4, 4], { situation: RECALL_PREY })),
      { target: 'outwit.master', value: 1, level: 17 }],
  })),
  // Vindication, for Vindicators, who "learn warden spells as divine spells instead of primal spells". The trait is ours, for the
  // choice's filter. At 17th only "divine spell attack rolls" go to +2.
  { entry_id: '6fe8a375-5e72-4104-bd38-8cfc5b855416', traits: ['vindicator'], entry: { id: 'vindication', name: 'Vindication' },
    effects: [...WARDEN, wardenSpell("vindicator's mark", 2148),
      { target: 'spellcasting.ranger.tradition', op: 'remove', entry: { id: 'primal' } }, { target: 'spellcasting.ranger.tradition', op: 'add', entry: { id: 'divine', name: 'Divine' } },
      spellAttack('spellcasting.*.attack', 1), spellAttack('spells.innate_attack', 1),
      spellAttack('spellcasting.ranger.attack', 2, { level: 17 }), spellAttack('spellcasting.*.attack', 2, { level: 17, where: { tradition: 'divine' } }),
      { target: 'abilities.automatic', op: 'add', entry: { id: 'vindication', name: 'Vindication', text: 'Your hunted prey takes a –1 status penalty to its saving throws against divine spells you cast, or –2 from 17th level.' } }],
    not_encoded: ["Vindication: the Vindicator archetype's own adjustments (a deity and its sanctification, Religion instead of Nature, your deity's favored weapon) aren't on the sheet",
      'Vindication: at 17th level its bonus to "divine spell attack rolls" is +2, but divine innate spells, and those of a class whose tradition is a choice, show +1'] },
];

})();
const rangerFeats = (() => {
// Ranger feats (fc82.64). Vindicator Dedication, War of Immortals p. 64: with it, the Vindication edge needs no GM's say.
return [
  { entry_id: '6ad801c4-a1d4-4e48-883b-6725b4708f3f', nodes: { 'ranger.vindicator': { list: true } },
    effects: [{ target: 'ranger.vindicator', op: 'add', entry: { id: 'vindication', name: 'Vindication' } }],
    not_encoded: ['Vindicator Dedication: "You can use Religion to Coerce, Gather Information, Make an Impression, or make a Request as long as you are in a town or city with a church dedicated to your deity." Not on the sheet, nor its +2 circumstance bonus'] },
];

})();
const familiar = (() => {
// A familiar (Player Core p. 212): "You gain the Pet general feat, except that your pet has special abilities." What gives one
// grants this record; pf2e/familiar.js writes character.familiar from it. Its base is Pet's (p. 259), for Pet to use later.


const add = (list, id, name) => ({ target: `familiar.${list}`, op: 'add', entry: { id, name } });
return {
  id: FAMILIAR.id, name: 'Familiar', type: 'familiar', source: { book: 'Player Core', page: 212 },
  nodes: {
    ...FAMILIAR_ABILITIES,
    // Those (once, however many sources: root stacking) and any a feat adds beside the pool (Leshy Familiar Secrets).
    'familiar.abilities_per_day': { base: 0 },
    // Abilities it always has, beside the picks (a patron's).
    'familiar.fixed': { list: true },
    ...Object.fromEntries(['traits', 'senses', 'languages', 'skills', 'resistances', 'immunities'].map((l) => [`familiar.${l}`, { list: true }])),
    'familiar.hp_per_level': { base: 5 }, 'familiar.major_resistance': { base: 0 }, 'familiar.trait_changes': { base: 0 }, 'familiar.amphibious': { base: 0 }, 'familiar.aquatic': { base: 0 },
    'familiar.speed.land': { base: 25 }, ...Object.fromEntries(['swim', 'climb', 'fly', 'burrow'].map((s) => [`familiar.speed.${s}`, { base: 0 }])),
  },
  effects: [{ target: 'familiar.abilities_per_day', from: 'familiar.abilities', bonus_type: 'familiar_abilities' }, add('traits', 'minion', 'Minion'), add('traits', 'animal', 'Animal'), add('senses', 'low_light_vision', 'Low-Light Vision'),
    { target: 'familiar.fixed', op: 'add', entry: { id: 'pet', name: 'Pet', text: "It has the minion trait, meaning it gains 2 actions during your turn if you use the Command an Animal action to command it; this replaces the usual effects of Command an Animal, and you don't need to attempt a Nature check. A pet can't make Strikes. It doesn't have or use its own attribute modifiers and can never benefit from item bonuses." } },
    { target: 'familiar.fixed', op: 'add', entry: { id: 'communication', name: 'Communication', text: "Your familiar can communicate empathically with you as long as it's within 1 mile of you, sharing emotions. It doesn't understand or speak languages normally, but it can gain speech from a familiar ability." } }],
  choices: [
    // What you call it and what it is, in your words: a pick's name.
    { id: 'name', level: 1, optional: true, effects: [] },
    { id: 'animal', level: 1, optional: true, effects: [] },
    { id: 'form', level: 1, optional: true, text: 'You can choose to instead have an aquatic pet, which breathes in water instead of air and has the aquatic trait, no land Speed, and a swim Speed of 25 feet.',
      options: [{ id: 'land', name: 'Land' }, { id: 'aquatic', name: 'Aquatic', effects: [add('traits', 'aquatic', 'Aquatic'), { target: 'familiar.speed.land', value: -25 }, { target: 'familiar.speed.swim', value: 25, bonus_type: 'speed' }, { target: 'familiar.aquatic', value: 1 }] }] },
    { id: 'abilities', level: 1, daily: true, pool: 'familiar.abilities', from: { type: 'familiar_ability', not_traits: ['leshy_familiar'] },
      text: "If your pet is an animal that naturally has one of these abilities (for instance, an owl has a fly Speed), you must select that ability. Your pet can't be an animal that naturally has more pet abilities than the maximum. You can't swap out abilities that are innate to your familiar. For example, you couldn't choose not to give a raven familiar flying." },
  ],
};

})();
const familiarAbilities = (() => {
// Player Core's familiar and master abilities (pp. 212-214) and the Pet feat's (p. 259), which a familiar can have too: 41
// records of our own until pfsrd2-data has them (PFSRD2-Parser-4yyx; bd_521Studios-jylja). Each has its AoN Familiars id,
// so a published one can take its place. needs: what print says you or the familiar must have, checked beside the feats'
// prerequisites (pf2e/prerequisites.js). Other books' abilities are on bd_521Studios-fc82.60.



const has = (ability) => ({ ability: `pf2e:familiar-ability:${ability}`, text: ability.replaceAll('_', ' ') });
const level = (min) => ({ node: 'level', min, text: `${min}th level` });
const slots = (rank) => ({ node: `spellcasting.*.slots.${rank}`, min: 1, text: `${rank}th-rank spell slots` });
const add = (list, id, name) => ({ target: `familiar.${list}`, op: 'add', entry: { id, name } });
const speed = (kind, value) => ({ effects: [{ target: `familiar.speed.${kind}`, value }] });
const sense = (id, name, rest) => ({ effects: [{ target: 'familiar.senses', op: 'add', entry: { id, name, ...rest } }] });
// "A familiar can have no more than one ability that changes its creature trait", p. 212.
const swap = (id, name, { effects = [], needs = [], ...rest } = {}) => ({
  effects: [{ target: 'familiar.traits', op: 'remove', entry: { id: 'animal' } }, add('traits', id, name), { target: 'familiar.trait_changes', value: 1 }, ...effects],
  needs: [...needs, { node: 'familiar.trait_changes', max: 1, text: 'no other ability that changes its creature trait' }], ...rest,
});
const immune = (names) => names.map((n) => add('immunities', n.replaceAll(' ', '_'), n));
const title = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const SKILLS = Object.keys(SKILL_ATTRIBUTES).filter((s) => !['acrobatics', 'stealth'].includes(s));

const RULES = {
  accompanist: { effects: [{ target: 'skills.performance', compute: BY_RANK, args: { rank: 'rank.skills.performance', by: [1, 1, 1, 2, 2] }, bonus_type: 'circumstance', situation: 'with your familiar nearby to accompany you' }] },
  construct: swap('construct', 'Construct', { needs: [has('tough')],
    effects: immune(['death effects', 'disease', 'doomed', 'drained', 'fatigued', 'healing', 'nonlethal attacks', 'paralyzed', 'poison', 'sickened', 'spirit', 'unconscious', 'vitality', 'void']) }),
  damage_avoidance: { choices: [{ id: 'save', level: 1, options: ['fortitude', 'reflex', 'will'] }] },
  dragon: swap('dragon', 'Dragon'),
  elemental: swap('elemental', 'Elemental', { needs: [has('resistance')], effects: immune(['bleed', 'paralyzed', 'poison', 'sleep']),
    choices: [{ id: 'element', level: 1, options: ['air', 'earth', 'fire', 'metal', 'water', 'wood'].map((e) => ({ id: e, name: title(e), effects: [add('traits', e, title(e)), ...immune([e])] })) }] }),
  fungus: swap('fungus', 'Fungus'),
  kinspeech: { needs: [level(6), has('speech'), { node: 'familiar.trait_changes', max: 0, text: 'an animal' }] },
  major_resistance: { needs: [level(8), has('resistance')], effects: [{ target: 'familiar.major_resistance', value: 1 }] },
  masters_form: { needs: [has('manual_dexterity'), has('speech')] },
  // The Spore order: "Your familiar must be a fungus leshy."
  plant: swap('plant', 'Plant', { needs: [{ node: 'druid.own_order.spore', max: 0, text: 'a fungus leshy, for the Spore order' }] }),
  plant_form: { needs: [{ list: 'familiar.traits', id: 'plant', text: 'the plant trait' }] },
  resistance: { choices: [{ id: 'types', level: 1, count: 2, distinct: true, options: ['acid', 'cold', 'electricity', 'fire', 'poison', 'sonic'].map((r) => ({ id: r, name: r, effects: [add('resistances', r, r)] })) }] },
  // A Lore too, if you have it.
  skilled: { repeatable: true, choices: [{ id: 'skill', level: 1, distinct: 'familiar-skilled', made: 'skill', options: SKILLS, effects: [{ target: 'familiar.skills', op: 'add', entry: { id: '{pick}' } }] }] },
  speech: { needs: [{ list: 'languages', pick: 'language', text: 'a language you know' }], choices: [{ id: 'language', level: 1, from: { list: 'languages' }, effects: [{ target: 'familiar.languages', op: 'add', entry: { id: '{pick}' } }] }] },
  spellcasting: { needs: [slots(6)], not_encoded: ['Spellcasting: "Choose a spell in your repertoire or that you prepared today at least 5 ranks lower than your highest-rank spell slot." The spell isn\'t on the sheet'] },
  toolbearer: { needs: [has('manual_dexterity')] },
  // One more to prepare, or one more in the repertoire, whose own choice then has room for it: not a pick of each day.
  // ponytail: with two casting classes it's on both, as Cantrip Expansion's (feat/wizard.js); Spell Battery's too.
  cantrip_connection: { needs: [{ node: 'spellcasting.*.cantrips', min: 1, text: 'cantrips you prepare or have in a repertoire' }], effects: [{ target: 'spellcasting.*.cantrips', value: 1 }] },
  familiar_focus: { needs: [{ node: 'focus_points', min: 1, text: 'a focus pool' }] },
  // "At least 3 ranks lower than your highest-rank spell slot": a full caster has rank r + 3 from level 2r + 5.
  // ponytail: by level, so right for the classes with all ten ranks; read the slots once one with fewer has rules.
  spell_battery: { needs: [slots(4)], choices: [{ id: 'rank', level: 1, options: [1, 2, 3, 4, 5, 6, 7].map((r) => ({ id: `rank_${r}`, name: `Rank ${r}`, when: { node: 'level', min: 2 * r + 5 }, effects: [{ target: `spellcasting.*.slots.${r}`, value: 1 }] })) }] },
  // Both Speeds are there, so Fast Movement can raise either; the other is then the same as the highest (pf2e/familiar.js).
  amphibious: { effects: [add('traits', 'amphibious', 'Amphibious'), { target: 'familiar.amphibious', value: 1 },
    { target: 'familiar.speed.swim', value: 25, bonus_type: 'speed' }, { target: 'familiar.speed.land', compute: WHEN_NODE, args: { node: 'familiar.aquatic', value: 25 } }] },
  burrower: speed('burrow', 5),
  climber: speed('climb', 25),
  darkvision: sense('darkvision', 'Darkvision'),
  echolocation: sense('echolocation', 'Echolocation', { acuity: 'precise', range: 20 }),
  // "From 25 feet to 40 feet", so only one that is 25.
  fast_movement: { choices: [{ id: 'speed', level: 1, options: ['land', 'swim', 'climb', 'fly'].map((k) => ({ id: k, name: title(k), when: { node: `familiar.speed.${k}`, min: 25 }, effects: [{ target: `familiar.speed.${k}`, value: 15 }] })) }] },
  flier: speed('fly', 25),
  scent: sense('scent', 'Scent', { acuity: 'imprecise', range: 30 }),
  tough: { effects: [{ target: 'familiar.hp_per_level', value: 2 }] },
  verdant_burst: { needs: [{ ...slots(2), text: '2nd-rank spell slots' }] },
};

// [id, name, AoN Familiars id, page, kind, printed text]
const ABILITIES = [
  ["accompanist", "Accompanist", 108, 212, "familiar", "Your familiar helps you perform. Whenever you attempt a Performance check, if your familiar is nearby and can act, it accompanies you with chirps, claps, or its own miniature instrument. This grants you a +1 circumstance bonus, or +2 if you're a master in Performance."],
  ["construct", "Construct", 109, 212, "familiar", "Your familiar has the construct trait instead of the animal trait. The familiar is immune to death effects, disease, doomed, drained, fatigued, healing, nonlethal attacks, paralyzed, poison, sickened, spirit, unconscious, vitality, and void. Your familiar must have the tough pet ability to select this."],
  ["damage_avoidance", "Damage Avoidance", 110, 212, "familiar", "Choose one type of save. Your familiar takes no damage when it rolls a success on that type of save; this doesn't prevent effects other than damage."],
  ["dragon", "Dragon", 111, 212, "familiar", "Your familiar has the dragon trait instead of the animal trait."],
  ["elemental", "Elemental", 112, 212, "familiar", "Your familiar has the elemental trait instead of the animal trait. Choose air, earth, fire, metal, water, or wood. Your familiar gains that trait. The familiar is immune to bleed, paralyzed, poison, sleep, and the element matching its trait. Your familiar must have the resistance familiar ability to select this."],
  ["focused_rejuvenation", "Focused Rejuvenation", 113, 212, "familiar", "When you Refocus, you generate magical energy that heals your familiar. Your familiar regains 1 Hit Point per level whenever you Refocus."],
  ["fungus", "Fungus", 114, 212, "familiar", "Your familiar has the fungus trait instead of the animal trait."],
  ["independent", "Independent", 115, 212, "familiar", "In an encounter, if you don't Command your familiar, it still gains 1 action each round. Typically, you still decide how it spends that action, but, the GM might determine that your familiar chooses its own tactics rather than performing your preferred action. This doesn't work with valet or similar abilities that require a command, if you're capable of riding your familiar, or similar situations."],
  ["kinspeech", "Kinspeech", 116, 212, "familiar", "Your familiar can understand and speak with animals of the same species. To select this, your familiar must be an animal, it must have the speech ability, and you must be at least 6th level."],
  ["major_resistance", "Major Resistance", 117, 213, "familiar", "Your familiar increases the resistance it gains from its resistance familiar ability to a value equal to your level. To select this you must be at least 8th level."],
  ["masters_form", "Master's Form", 118, 213, "familiar", "Your familiar can change shape as a single action, transforming into a humanoid of your ancestry with the same age, gender, and build of its true form, though it always maintains a clearly unnatural remnant of its nature, such as a cat's eyes or a serpent's tongue. This form is always the same each time it uses this ability. This otherwise uses the effects of humanoid form, except the change is purely cosmetic. It only appears humanoid and gains no new capabilities. Your familiar must have the manual dexterity and speech abilities to select this."],
  ["partner_in_crime", "Partner in Crime", 119, 213, "familiar", "Your familiar is your criminal associate. Despite being a minion, your familiar gains 1 reaction at the start of its turns, which it can use only to Aid you on a Deception or Thievery skill check (it still has to prepare to help you as normal for the Aid reaction). It automatically succeeds at its check to Aid you with those skills or automatically critically succeeds if you're a master of the skill in question."],
  ["plant", "Plant", 120, 213, "familiar", "Your familiar has the plant trait instead of the animal trait."],
  ["plant_form", "Plant Form", 121, 213, "familiar", "Your plant familiar can change shape as a single action, transforming into a Tiny plant of a type roughly similar to the familiar's nature. This otherwise uses the effects of one with plants. You must have a familiar with the plant trait to select this ability."],
  ["resistance", "Resistance", 122, 213, "familiar", "Choose two of the following: acid, cold, electricity, fire, poison, or sonic. Your familiar gains resistance equal to half your level (minimum resistance 1) against the chosen damage types."],
  ["skilled", "Skilled", 123, 213, "familiar", "Choose a skill other than Acrobatics or Stealth. Your familiar's modifier for that skill is equal to your level plus your spellcasting attribute modifier, rather than just your level. You can select this ability repeatedly, choosing a different skill each time."],
  ["speech", "Speech", 124, 213, "familiar", "Your familiar understands and speaks a language you know."],
  ["spellcasting", "Spellcasting", 125, 213, "familiar", "Choose a spell in your repertoire or that you prepared today at least 5 ranks lower than your highest-rank spell slot. Your familiar can Cast that Spell once per day using your magical tradition, spell attack modifier, and spell DC. If the spell has a drawback that affects the caster, both you and your familiar are affected. You must be able to cast 6th-rank spells using spell slots to select this."],
  ["toolbearer", "Toolbearer", 126, 213, "familiar", "Your familiar can carry a toolkit of up to light Bulk. So long as your familiar is adjacent to you, you can draw and replace the tools as part of the action that uses them as if you were wearing them. Your familiar must have the manual dexterity ability to select this."],
  ["touch_telepathy", "Touch Telepathy", 127, 213, "familiar", "Your familiar can telepathically communicate with you via touch. If it also has the speech ability, it can telepathically communicate via touch with any creature if they share a language."],
  ["valet", "Valet", 128, 213, "familiar", "You can command your familiar to deliver you items more efficiently. Your familiar doesn't use its 2 actions immediately upon your command. Instead, up to twice before the end of your turn, you can have your familiar Interact to retrieve an item of light or negligible Bulk you are wearing and place it into one of your free hands. The familiar can't use this ability to retrieve stowed items. If the familiar has a different number of actions, it can retrieve one item for each action it has when commanded this way."],
  ["absorb_familiar", "Absorb Familiar", 129, 214, "master", "Your familiar can transform into a mark you carry on your flesh, typically seeming like a birthmark, tattoo, or gem that vaguely resembles its normal form. When transformed, the familiar can't act except to turn back into a familiar. It isn't affected by area effects and must be targeted separately to affect it, which requires knowledge that it's a creature. This means you and your allies can heal or assist the familiar while most enemies stay unaware of its true nature. Creatures must attempt a DC 20 Perception check to Seek to realize a it is actually a familiar. Your familiar can still communicate its feelings empathically. Transforming the familiar between forms is a 1-minute activity that has the concentrate trait."],
  ["cantrip_connection", "Cantrip Connection", 130, 214, "master", "You can prepare an additional cantrip or, if you have a repertoire, designate a cantrip to add to your repertoire every time you select this ability; you can retrain it but can't otherwise change it. You must be able to prepare cantrips or add them to your repertoire to select this."],
  ["familiar_focus", "Familiar Focus", 131, 214, "master", "Once per day, your familiar can use 2 actions with the concentrate trait to restore 1 Focus Point to your focus pool, up to your usual maximum. You must have a focus pool to select this."],
  ["innate_surge", "Innate Surge", 132, 214, "master", "Once per day, you can draw upon your familiar's innate magic to replenish your own. You can cast one innate spell gained from an ancestry feat that you have already cast today. You must still Cast the Spell and meet the spell's other requirements."],
  ["lifelink", "Lifelink", 133, 214, "master", "If your familiar would be reduced to 0 HP by damage, as a reaction with the concentrate trait, you can take all the damage, and your familiar takes none. However, special effects that would occur due to that damage (such as snake venom) still apply."],
  ["recall_familiar", "Recall Familiar", 134, 214, "master", "Once per day, you can use a 3-action activity, which has the concentrate trait, to teleport your familiar to your space. Your familiar must be within 1 mile or the attempt to summon it fails. This is a teleportation effect."],
  ["restorative_familiar", "Restorative Familiar", 135, 214, "master", "Once per day, your familiar can use 2 actions with the concentrate trait to give up some of its energy and heal you. It must be in your space to do so. You restore a number of Hit Points equal to 1d8 times half your level (minimum 1d8)."],
  ["share_senses", "Share Senses", 136, 214, "master", "Once every 10 minutes, you can use a single action with the concentrate trait to project your senses into your familiar. When you do, you lose all sensory information from your own body, but can sense through your familiar's body for up to 1 minute. You can Dismiss this effect."],
  ["spell_battery", "Spell Battery", 137, 214, "master", "You gain one additional spell slot at least 3 ranks lower than your highest-rank spell slot; you must be able to cast 4th-rank spells using spell slots to select this master ability."],
  ["spell_delivery", "Spell Delivery", 138, 214, "master", "If your familiar is in your space, you can cast a spell with a range of touch, transfer its power to your familiar, and command the familiar to deliver the spell. If you do, the familiar uses its 2 actions for the round to move to a target of your choice and touch that target. If it doesn't reach the target to touch it this turn, the spell has no effect."],
  ["amphibious", "Amphibious", 139, 259, "familiar", "Your familiar gains the amphibious trait, allowing it to breathe in both air and water, and has both a land Speed and a swim Speed, each equal to its highest land Speed or swim Speed."],
  ["burrower", "Burrower", 140, 259, "familiar", "Your familiar gains a burrow Speed of 5 feet, allowing it to dig Tiny holes."],
  ["climber", "Climber", 141, 259, "familiar", "Your familiar gains a climb Speed of 25 feet."],
  ["darkvision", "Darkvision", 142, 259, "familiar", "Your familiar gains darkvision."],
  ["echolocation", "Echolocation", 143, 259, "familiar", "Your familiar can use hearing as a precise sense within 20 feet."],
  ["fast_movement", "Fast Movement", 144, 259, "familiar", "Increase one of your familiar's Speeds from 25 feet to 40 feet."],
  ["flier", "Flier", 145, 259, "familiar", "Your familiar gains a fly Speed of 25 feet."],
  ["manual_dexterity", "Manual Dexterity", 146, 259, "familiar", "Your familiar can use up to two of its limbs as if they were hands to perform manipulate actions."],
  ["scent", "Scent", 147, 259, "familiar", "Your familiar can use scent as an imprecise sense within 30 feet"],
  ["tough", "Tough", 148, 259, "familiar", "Your familiar's max HP increase by 2 per level."],
];

// The leshy familiar abilities of the druid feat Leshy Familiar Secrets (p. 130), which only its own choice offers: the trait, ours,
// keeps them out of the day's others. Their AoN ids aren't known.
const LESHY = [
  ["grasping_tendrils", "Grasping Tendrils", "Your familiar can extend vines or similar tendrils, increasing its reach to 15 feet."],
  ["purify_air", "Purify Air", "Your familiar recycles air, providing enough oxygen for a Medium creature in areas with stale air, such as a sealed chamber or extradimensional space. Creatures within a 15-foot emanation of the leshy gain a +2 circumstance bonus to their saving throws against inhaled poison effects, olfactory effects, or other effects that rely on breathing (such as toxic cloud), at the GM’s discretion."],
  ["verdant_burst", "Verdant Burst", "When your familiar dies, it releases its primal energy to cast the 3-action version of heal, heightened to a rank 1 lower than your highest-rank spell slot. The heal spell gains a status bonus equal to twice the spell’s rank to the Hit Points it restores to plants. You must be able to cast 2nd-rank spells using spell slots to select this familiar ability."],
];

const record = (id, name, page, kind, text, rest) => ({ id: `pf2e:familiar-ability:${id}`, name, type: 'familiar_ability', kind, text, source: { book: 'Player Core', page }, ...rest, ...RULES[id] });
return [
  ...ABILITIES.map(([id, name, aonid, page, kind, text]) => record(id, name, page, kind, text, { aonid })),
  ...LESHY.map(([id, name, text]) => record(id, name, 130, 'familiar', text, { traits: ['leshy_familiar'] })),
];

})();
const toughness = (() => {
// Toughness (Player Core p. 263): "Increase your maximum Hit Points by your level. You reduce the DC of recovery
// checks by 1."
return {
  entry_id: 'abb4f413-cb7f-44e6-ad11-5bff25f2354b',
  effects: [{ target: 'hp_max', from: 'level' }],
  not_encoded: ['Toughness: "You reduce the DC of recovery checks by 1." No recovery check DC on the sheet'],
};

})();
const naturalAmbition = (() => {
// Natural Ambition (Player Core p. 64): "You gain a 1st-level class feat for your class."
return {
  entry_id: '4420f3da-a1ef-4f77-bb4c-025bcae8047d',
  choices: [{ id: 'class-feat', level: 1, feat_kind: 'class', from: { type: 'feat', traits: [{ node: 'class.trait' }], level: { max: 1 } } }],
};

})();
const generalAndSkill = (() => {
// General and skill feats, levels 1 to 5 (Player Core pp. 252-265, fc82.39), and the legacy Assurance that legacy
// backgrounds give. Each was read in full; those that need nothing on the sheet are in review/no_rules.js.
// A passive bonus in some situation is a switch, off until play() turns it on. Rules that grow go to 20th level.



const rank = (n, value, level) => ({ target: `rank.${n}`, op: 'rank', value, ...(level ? { level } : {}) });
const circumstance = (target, value, situation) => ({ target, value, bonus_type: 'circumstance', situation });
// "+1 circumstance ... If you are a master in <skill>, this bonus increases to +2."
const byRank = (skill, by, situation, more = {}) => ({ target: `skills.${skill}`, compute: BY_RANK, args: { rank: `rank.skills.${skill}`, by, ...more }, bonus_type: 'circumstance', situation });
const ONE_TWO = [1, 1, 1, 2, 2];
const SAVES = ['fortitude', 'reflex', 'will'];
// "Choose a skill you're trained in": the pick has no number of its own on the sheet. "Each time, choose a different
// skill": one distinct group for both editions.
const assurance = (entry_id) => ({ entry_id, choices: [{ id: 'skill', level: 1, from: { list: 'skills' }, made: 'skill', when: { node: 'rank.skills.{pick}', min: 1 }, distinct: 'assurance', text: "Choose a skill you're trained in." }] });

return [
  // Additional Lore, p. 252. "At 3rd, 7th, and 15th levels, you gain an additional skill increase you can apply only to the chosen Lore subcategory."
  // Taken later, it has the increases of the levels already passed at once (at 8th, rank 3). Print doesn't settle that; it's our reading.
  // Core Rulebook p. 258 (legacy) says the same.
  ...['63c799b2-0e41-44e5-b6e1-59fcb03c5e6f', '655cba39-ecaf-42c1-b7b0-28123b1d01d6'].map((entry_id) => ({ entry_id,
    choices: [{ id: 'lore', level: 1, new: 'skill', distinct: 'additional_lore', text: 'Choose a Lore skill subcategory.', effects: [rank('skills.{pick}', 1),
      ...[3, 7, 15].map((level) => ({ target: 'rank.skills.{pick}', op: 'increase', level }))] }] })),
  // Adopted Ancestry, p. 252.
  { entry_id: '8c341888-6206-455c-bd9e-bc1249e2388d',
    choices: [{ id: 'ancestry', level: 1, access: true,
      options: ['Dwarf', 'Elf', 'Gnome', 'Goblin', 'Halfling', 'Human', 'Leshy', 'Orc'].map((name) => ({ id: name.toLowerCase(), name })),
      text: "Choose a common ancestry or another ancestry to which you have access. You can select its ancestry feats, as long as they don't require any physiological feature that you lack, as determined by the GM.",
      effects: [{ target: 'ancestry.feat_traits', op: 'add', entry: { id: '{pick}' } }] }],
    not_encoded: ["Adopted Ancestry: a feat that needs a physical feature you lack isn't checked; the GM decides"] },
  // Alchemical Crafting, p. 252.
  { entry_id: '29922731-ff7e-4c83-9d7d-b728b0930133',
    not_encoded: ['Alchemical Crafting: "you immediately add the formulas for four common 1st-level alchemical items to your formula book." No formula book on the sheet'] },
  // Ancestral Paragon, p. 252.
  { entry_id: '95d2b332-98a0-4c52-a2fb-1aca0cfbf2ba',
    choices: [{ id: 'ancestry-feat', level: 1, feat_kind: 'ancestry', text: 'You gain a 1st-level ancestry feat.',
      from: { type: 'feat', any_trait: { list: 'ancestry.feat_traits', empty: 'choose an ancestry first' }, level: { max: 1 } } }] },
  // Arcane Sense, p. 252. The innate block writes a cantrip at its automatic rank, which isn't this feat's.
  { entry_id: '373aef72-ada1-4d49-9d9f-1f1b2b497e35',
    not_encoded: ['Arcane Sense: "You can cast 1st-rank detect magic at will as an arcane innate spell. If you’re a master in Arcana, the spell is heightened to 3rd rank; if you’re legendary, it is heightened to 4th rank." Not among the innate spells on the sheet'] },
  // Armor Proficiency, p. 252. Print gives the next type you lack; the player names it, and a type out of turn is marked.
  { entry_id: '6897ee66-cc90-44b2-8c76-d52f971a898b',
    choices: [{ id: 'armor', level: 1, options: ['light', { id: 'medium', when: { node: 'rank.armor.light', min: 1 } }, { id: 'heavy', when: { node: 'rank.armor.medium', min: 1 } }],
      text: 'You become trained in light armor. If you already were trained in light armor, you gain training in medium armor. If you were trained in both, you become trained in heavy armor.',
      effects: [rank('armor.{pick}', 1), rank('armor.{pick}', 2, 13)] }] },
  // Assurance, p. 252, and Core Rulebook p. 258 (legacy, the same words).
  assurance('a0d9e06f-9aa6-48e8-8c1e-304503884162'), assurance('960d3d79-fe50-4a50-95d3-868039463efd'),
  // Automatic Knowledge, p. 252.
  { entry_id: 'a2f2226b-0d56-4959-94ec-8ed18fd7f15e',
    choices: [{ id: 'skill', level: 1, options: ['arcana', 'crafting', 'medicine', 'nature', 'occultism', 'religion', 'society'], made: 'skill', when: { node: 'rank.skills.{pick}', min: 2 }, distinct: 'automatic_knowledge',
      text: "Choose a skill you're an expert in that has the Recall Knowledge action and for which you have the Assurance feat." }],
    not_encoded: ["Automatic Knowledge: whether you have Assurance with the skill isn't checked"] },
  // Bargain Hunter, p. 252.
  { entry_id: 'de0cd3de-464d-4c37-9a7c-f84e7a3cbef8',
    not_encoded: ['Bargain Hunter: "if you select Bargain Hunter during character creation at 1st level, you start play with an additional 2 gp." No money on the sheet'] },
  // Breath Control, p. 253.
  { entry_id: 'ccda23f7-b34f-4cd6-a23e-1ae6f230ab0f',
    effects: SAVES.flatMap((s) => [{ target: `saves.${s}`, value: 1, bonus_type: 'circumstance', against: 'inhaled threats' },
      { target: `degrees.saves.${s}`, op: 'add', entry: { id: 'breath-control', from: 'success', to: 'critical_success', traits: ['inhaled'],
        text: 'If you roll a success on a saving throw against an inhaled threat, such as an inhaled poison, you get a critical success instead.' } }]),
    not_encoded: ['Breath Control: "You can hold your breath for 25 times as long as usual before suffocating." Not on the sheet'] },
  // Canny Acumen, p. 253.
  { entry_id: '10da3f21-13ff-4bb0-8342-e50a3711e5aa',
    choices: [{ id: 'proficiency', level: 1, text: 'Choose Fortitude saves, Reflex saves, Will saves, or Perception.',
      options: [...SAVES.map((s) => [s, `saves.${s}`]), ['perception', 'perception']].map(([id, n]) => ({ id, effects: [rank(n, 2), rank(n, 3, 17)] })) }] },
  // Courtly Graces, p. 254. "If you use the normal skills in those situations, you receive a +1 circumstance bonus to the check instead."
  { entry_id: '015a57c3-1648-40cf-9386-4c368cd03a5c',
    effects: [circumstance('skills.diplomacy', 1, 'to Make an Impression on a noble'), circumstance('skills.deception', 1, 'to Impersonate a noble')],
    not_encoded: ['Courtly Graces: "You can use Society to Make an Impression on a noble, as well as with Impersonate to pretend to be a type of noble or a specific individual noble." Not on the sheet'] },
  // Diehard, p. 254.
  { entry_id: '3885f116-af47-4f6b-b236-50ad6e8860f4',
    not_encoded: ['Diehard: "You die from the dying condition at dying 5, rather than dying 4." Not on the sheet'] },
  // Fleet, p. 256.
  { entry_id: '594b65bb-8031-4046-9e03-6a1fde6f7a57',
    effects: [{ target: 'speed', value: 5 }] },
  // Hefty Hauler, p. 256.
  { entry_id: '6d57f57a-4747-4149-ae71-234269a75aac',
    not_encoded: ['Hefty Hauler: "Increase your maximum and encumbered Bulk limits by 2." No Bulk limits on the sheet'] },
  // Incredible Initiative, p. 256.
  { entry_id: '033dfe57-3fb1-4523-bc84-506968a21521',
    effects: [circumstance('perception', 2, 'for initiative')],
    not_encoded: ["Incredible Initiative: its +2 also counts when you roll a skill for initiative, such as Stealth; it's shown on Perception only"] },
  // Intimidating Prowess, p. 257. "If your Strength modifier is +5 or higher and you are a master in Intimidation, this bonus increases to +2."
  { entry_id: 'a54116fc-768a-4722-a910-b47cf3d6f1c4',
    effects: [circumstance('skills.intimidation', 1, 'to Coerce or Demoralize a target you can physically menace'),
      byRank('intimidation', [0, 0, 0, 2, 2], 'to Coerce or Demoralize a target you can physically menace', { node: 'attributes.str', min: 5 })] },
  // Lie to Me.
  { entry_id: '496ae2b7-edac-4ebf-bcad-521c6caee02b',
    not_encoded: ['Lie to Me: "If you can engage in conversation with someone trying to Lie to you, use your Deception DC if it is higher than your Perception DC to determine whether they succeed." Not on the sheet'] },
  // Magical Crafting, p. 258.
  { entry_id: '24efa599-dd8e-4c8b-8fa4-abc6f5c4cc2c',
    not_encoded: ['Magical Crafting: "you gain formulas for four common magic items of 2nd level or lower." No formula book on the sheet'] },
  // Multilingual, p. 258.
  { entry_id: 'c31c2ef7-4ef7-40f5-8683-cf1382457bb6',
    nodes: { 'feat.{app}.languages': { base: 0 } },
    effects: [{ target: 'feats.multilingual', value: 1 }, { target: 'feat.{app}.languages', compute: BY_RANK, args: { rank: 'rank.skills.society', by: [2, 2, 2, 3, 4] } }],
    choices: [{ id: 'languages', level: 1, count: { node: 'feat.{app}.languages' }, distinct: true, from: { list: 'languages' }, options: [...COMMON_LANGUAGES, ...UNCOMMON_LANGUAGES], access: true,
      text: 'You learn two new languages, chosen from common languages, uncommon languages, and any others you have access to. You learn an additional language if you are or become a master in Society and again if you are or become legendary.',
      effects: [{ target: 'languages', op: 'add', entry: { id: '{pick}' } }] }] },
  // Natural Medicine, p. 258.
  { entry_id: 'd2db1e0a-78ed-4bd7-a6fb-2437a0077c84',
    effects: [circumstance('skills.nature', 2, "to Treat Wounds in the wilderness, at the GM's determination")] },
  // Nimble Crawl, p. 259. Its Speeds are inside the Crawl action.
  { entry_id: 'bd570e45-6758-4bab-85a1-85551f95f7a3',
    not_encoded: ["Nimble Crawl: if you're legendary in Acrobatics, you aren't off-guard while prone; the prone condition still lowers your AC"] },
  // Oddity Identification, p. 259.
  { entry_id: '64c5a043-0839-4b53-9d32-9af5af07ccc2',
    effects: [circumstance('skills.occultism', 2, 'to Identify Magic or Recall Knowledge about magic that twists minds, fights against fortune, or reveals secrets')] },
  // Pet, p. 259.
  { entry_id: '8afff8a9-82f0-4379-87d7-2a23fdaf3f61',
    choices: [{ id: 'pet-abilities', level: 1, count: 2, distinct: true, access: true, text: 'When you gain your pet, choose two of the following abilities. If your pet is an animal that naturally has one of these abilities, you must select that ability. The GM might add some familiar abilities.',
      options: ['amphibious', 'burrower', 'climber', 'darkvision', 'echolocation', 'fast_movement', 'flier', 'manual_dexterity', 'scent', 'tough'] }],
    not_encoded: ["Pet: the pet's own numbers aren't on the sheet"] },
  // Recognize Spell, p. 261. "**Critical Success** You ... gain a +1 circumstance bonus to your saving throw or your AC against it."
  { entry_id: '30fe5986-49a4-4e88-b764-5556a8449095',
    effects: ['ac', ...SAVES.map((s) => `saves.${s}`)].map((n) => circumstance(n, 1, 'against a spell you critically succeeded at recognizing')) },
  // Robust Recovery. "When you Treat a Disease or a Poison, or someone else uses one of these actions on you, increase the circumstance bonus granted on a success to +4": your own next save, when you're the patient.
  { entry_id: 'b866cefd-fa0c-40aa-93be-c7fa6b2ec680',
    effects: [circumstance('saves.fortitude', 4, 'against a disease or poison successfully treated on you')],
    not_encoded: ['Robust Recovery: "if the result of the patient’s saving throw is a success, the patient gets a critical success." Not on the sheet'] },
  // Seasoned, p. 262.
  { entry_id: 'b61bc4d7-07d3-46ae-be23-ff369f3c8ba9',
    effects: [byRank('crafting', ONE_TWO, 'to Craft food and drink')],
    not_encoded: ["Seasoned: the bonus is also +2 if you're a master in Cooking Lore or Alcohol Lore, and covers elixirs if you have Alchemical Crafting and potions if you have Magical Crafting"] },
  // Sign Language, p. 262.
  { entry_id: '1b9963fd-7954-4fb2-af58-7cfe217c7983',
    not_encoded: ["Sign Language: the sign languages of the languages you know aren't in the languages line"] },
  // Skill Training, p. 262. It can be taken after the class, so it isn't training from before it (skills.before_class).
  { entry_id: '52e2d466-eb46-4244-b763-bf1d6f3b2679',
    choices: [{ id: 'skill', level: 1, from: { list: 'skills' }, new: 'skill', distinct: 'skill_training', text: 'You become trained in the skill of your choice.', effects: [rank('skills.{pick}', 1)] }] },
  // Specialty Crafting, p. 262.
  { entry_id: '2d091102-d073-4ecf-b76a-9f6ea9bb8fa7',
    choices: [{ id: 'specialty', level: 1, text: "Select one of the specialties. If it's unclear whether the specialty applies, the GM decides.", options: [
      ['alchemy', 'alchemical items such as elixirs'],
      ['artistry', 'fine art, including jewelry'],
      ['blacksmithing', 'durable metal goods, including metal armor'],
      ['bookmaking', 'books and paper'],
      ['glassmaking', 'glass, including glassware and windows'],
      ['leatherworking', 'leather goods, including leather armor'],
      ['pottery', 'ceramic goods'],
      ['shipbuilding', 'ships and boats'],
      ['stonemasonry', 'stone goods and structures'],
      ['tailoring', 'clothing'],
      ['weaving', 'textiles, baskets, and rugs'],
      ['woodworking', 'wooden goods and structures'],
    ].map(([id, items]) => ({ id, effects: [byRank('crafting', ONE_TWO, `to Craft ${items}`)] })) }] },
  // Terrain Expertise, p. 263.
  { entry_id: '46960020-566e-4dab-892d-3d1d497442c2',
    choices: [{ id: 'terrain', level: 1, distinct: 'terrain_expertise', options: ['aquatic', 'arctic', 'desert', 'forest', 'mountain', 'plains', 'sky', 'swamp', 'underground']
      .map((id) => ({ id, effects: [circumstance('skills.survival', 1, `in ${id} terrain`)] })), text: 'Choose one type of terrain.' }] },
  // Terrain Stalker, p. 263.
  { entry_id: '84c914c1-11c9-448f-b0a2-a49188e14750',
    choices: [{ id: 'terrain', level: 1, distinct: 'terrain_stalker', options: ['rubble', 'snow', 'underbrush'], text: 'Select one type of difficult terrain.' }] },
  // Untrained Improvisation, p. 264. "This doesn't allow you to use the skill's trained actions."
  { entry_id: '396a828d-5038-41d9-80d6-a74f68aa9428',
    effects: Object.keys(SKILL_ATTRIBUTES).map((s) => ({ target: `skills.${s}`, compute: UNTRAINED_IMPROVISATION, args: { rank: `rank.skills.${s}` } })) },
  // Virtuosic Performer, p. 264.
  { entry_id: '7aa057cf-d698-42a4-9c89-bfba9f0dcc85',
    choices: [{ id: 'specialty', level: 1, text: "Select one specialty. If it's unclear whether the specialty applies, the GM decides.",
      options: ['acting', 'comedy', 'dance', 'keyboards', 'oratory', 'percussion', 'singing', 'strings', 'winds'].map((id) => ({ id, effects: [byRank('performance', ONE_TWO, `for ${id}`)] })) }] },
  // Wary Disarmament, p. 265.
  { entry_id: 'ece54eda-2193-4244-8376-c1f7b5408b42',
    effects: ['ac', ...SAVES.map((s) => `saves.${s}`)].map((n) => circumstance(n, 2, 'against a device or trap you trigger while disarming it')) },
  // Weapon Proficiency, p. 265.
  { entry_id: '9aefc55a-0765-4999-9822-c418ddaaa50b',
    choices: [{ id: 'weapons', level: 1, options: [{ id: 'martial', effects: [rank('weapons.martial', 1), rank('weapons.martial', 2, 11)] }, { id: 'advanced_weapon', when: { node: 'rank.weapons.martial', min: 1 } }],
      text: 'You become trained in all martial weapons. If you were already trained in all martial weapons, you become trained in one advanced weapon of your choice.' }],
    not_encoded: ["Weapon Proficiency: one advanced weapon of your choice, trained and expert from 11th level, isn't read: its Strike still shows as untrained in advanced weapons"] },
];

})();
const fighterHumanElf = (() => {
// Fighter, human and elf feats, levels 1 to 5 (Player Core pp. 48, 63-64, 140-144, fc82.39 PR 3). Each was read in
// full; those that need nothing on the sheet are in review/no_rules.js.



const INNATE_WAIT = 'waits for class spellcasting, so the spell you choose isn\'t on the sheet';
const SAVES = ['fortitude', 'reflex', 'will'];
const circumstance = (target, value, situation, more = {}) => ({ target, value, bonus_type: 'circumstance', situation, ...more });
const better = (id, from, to, more) => SAVES.map((s) => ({ target: `degrees.saves.${s}`, op: 'add', entry: { id, from, to, ...more } }));
// Every weapon's Strike of a kind, so no unarmed attack's. A thrown weapon "is a ranged weapon when thrown" (Player Core,
// the thrown trait). A damage line reaches only the main damage: a bomb's may be persistent.
const weapons = (part, kind, line) => ['simple', 'martial', 'advanced'].map((category) => ({ target: `strikes.*.*.${part}`, where: { kind, category, ...(part.startsWith('damage.') ? { main: true } : {}) }, ...line }));
// An effect that takes control of you: Ancestral Suspicion and Haughty Obstinacy share the words.
const CONTROL = 'effects that would control you';

return [
  // Ageless Patience, p. 48.
  { entry_id: 'fdf9d128-b493-4f13-9a8d-34fd805ceb00',
    effects: ['perception', 'skills.*'].map((n) => circumstance(n, 2, 'when you spend twice as much time as normal')),
    not_encoded: ['Ageless Patience: "don\'t automatically reduce your degree of success on a natural 1", while you take twice as long. Not on the sheet'] },
  // Ancestral Suspicion, p. 48.
  { entry_id: 'a77bdc44-436e-4121-9c6d-23400deb06f9',
    effects: [...SAVES.map((s) => ({ target: `saves.${s}`, value: 2, bonus_type: 'circumstance', against: CONTROL })),
      circumstance('perception', 2, 'to Sense Motive whether a creature is being controlled'),
      ...better('ancestral-suspicion', 'success', 'critical_success', { against: CONTROL, text: 'When you roll a success on a saving throw against an effect that would make you controlled, you get a critical success instead.' })] },
  // Clever Improviser, p. 64. Its other sentence lets you attempt trained actions: no number.
  { entry_id: '7330a4e7-6020-4b26-8711-e3f05034c7bb',
    grants: [{ id: 'untrained-improvisation', level: 1, feat_kind: 'bonus', ref: { name: 'Untrained Improvisation', entry_id: '396a828d-5038-41d9-80d6-a74f68aa9428', game_id: '6376b2fc701390c7047759cf3ffcea75', version: '1.0', book: 'Player Core', page: 264 } }] },
  // Combat Assessment, p. 140.
  { entry_id: '69809d94-69db-4a39-91ba-f1f0d16a81e7',
    effects: RECALL_KNOWLEDGE.map(({ target, ...more }) => circumstance(target, 2, 'to Recall Knowledge after Combat Assessment critically hits', more)) },
  // Cooperative Nature, p. 64. An Aid check is a skill or Perception check, or an attack roll.
  { entry_id: '29c23219-8d47-473b-96dc-c499a03f097f',
    effects: ['perception', 'skills.*', 'strikes.*.*.attack'].map((n) => circumstance(n, 4, 'to Aid')) },
  // Double Shot, p. 143.
  { entry_id: '98ca60cb-5302-46f9-a62e-d906bb994399',
    effects: weapons('attack', 'ranged', { value: -2, situation: 'with Double Shot, a weapon with reload 0' }) },
  // Double Slice, p. 140.
  { entry_id: '1d8a0de6-51d3-4893-8060-78dd6b535f0f',
    effects: weapons('attack', 'melee', { value: -2, situation: 'for the second Strike of Double Slice, if its weapon isn\'t agile' }) },
  // Dual-Handed Assault, p. 143. Die sizes go up by 2 a step, and no one-handed weapon starts above d8.
  { entry_id: 'b73d76b8-3bd0-4082-a846-7c143445cc1a',
    effects: weapons('damage.0.die', 'melee', { value: 2, situation: 'with Dual-Handed Assault, a one-handed weapon without two-hand' }),
    not_encoded: ['Dual-Handed Assault: with a two-hand weapon, "you gain the benefit of that trait and a circumstance bonus to damage equal to the weapon\'s number of damage dice". Not on the sheet'] },
  // Dueling Parry, p. 141, and Twin Parry, p. 144.
  { entry_id: '91d28693-85e5-49a0-9b20-5bf6c26c62dd', effects: [circumstance('ac', 2, 'with Dueling Parry')] },
  { entry_id: 'c79c54dd-66eb-4dab-914b-131e467e57f1',
    effects: [circumstance('ac', 1, 'with Twin Parry'), circumstance('ac', 2, 'with Twin Parry, a weapon with parry')] },
  // Elven Lore, p. 48. Its own rule for a skill you'd be trained in anyway takes the place of the class's (Player Core
  // p. 92), so it writes no skills.before_class.
  { entry_id: '1c1bb049-858c-4161-be8e-603474a7074b',
    nodes: { 'feat.{app}.replaced': { base: 0 } },
    effects: [...['arcana', 'nature'].map((s) => ({ target: `rank.skills.${s}`, op: 'rank', value: 1 })),
      { target: 'feat.{app}.replaced', compute: ALREADY_TRAINED, args: { skills: ['arcana', 'nature'] } }],
    choices: [{ id: 'skill', level: 1, count: { node: 'feat.{app}.replaced' }, distinct: true, from: { list: 'skills' }, new: 'skill',
      text: 'If you would automatically become trained in one of those skills (from your background or class, for example), you instead become trained in a skill of your choice.',
      effects: [{ target: 'rank.skills.{pick}', op: 'rank', value: 1 }] }],
    grants: [{ id: 'additional-lore', level: 1, feat_kind: 'bonus', answers: { lore: { value: 'elf_lore', name: 'Elf Lore' } }, ref: { name: 'Additional Lore', entry_id: '63c799b2-0e41-44e5-b6e1-59fcb03c5e6f', game_id: '6af843f7788d851183d91f86ac158532', version: '1.0', book: 'Player Core', page: 252 } }] },
  // Forlorn, p. 48.
  { entry_id: '8f0d0f4f-8572-4144-b1b3-0cc0512c9ecc',
    effects: [...SAVES.map((s) => ({ target: `saves.${s}`, value: 1, bonus_type: 'circumstance', against: 'emotion effects' })),
      ...better('forlorn', 'success', 'critical_success', { traits: ['emotion'], text: 'If you roll a success on a saving throw against an emotion effect, you get a critical success instead.' })] },
  // General Training, p. 64. "You can select this feat multiple times, choosing a different feat each time."
  { entry_id: '96a502cd-93c0-4fd8-b092-3b41e1d151ee',
    choices: [{ id: 'general-feat', level: 1, feat_kind: 'general', distinct: 'general_training', from: { type: 'feat', traits: ['general'], level: { max: 1 } }, text: "You gain a 1st-level general feat. You must meet the feat's prerequisites." }] },
  // Haughty Obstinacy, p. 64, and Core Rulebook p. 57 (legacy).
  ...['5c6a4fa3-4088-44ae-8e6d-077a27c5d733', '0f6d8a8e-da63-42a7-b669-bef06adccc42'].map((entry_id) => ({ entry_id,
    effects: better('haughty-obstinacy', 'success', 'critical_success', { traits: ['mental'], against: CONTROL, text: 'If you roll a success on a saving throw against a mental effect that attempts to directly control your actions, you critically succeed instead.' }),
    not_encoded: ['Haughty Obstinacy: a creature that fails to Coerce you critically fails instead. Not on the sheet'] })),
  // Natural Skill, p. 64: trained before the class, as Skilled Human's is, if it's the 1st-level feat.
  { entry_id: '2dbd708b-72e7-44d7-9b3b-42761fde7a77',
    choices: [{ id: 'skills', level: 1, count: 2, distinct: true, from: { list: 'skills' }, new: 'skill', text: 'You gain the trained proficiency rank in two skills of your choice.',
      effects: [{ target: 'rank.skills.{pick}', op: 'rank', value: 1 }, { target: 'skills.before_class.{pick}', op: 'rank', value: 1, taken_by: 1 }] }] },
  // Nimble Elf, p. 48.
  { entry_id: 'b0466059-56f3-4448-9179-c495c729585b', effects: [{ target: 'speed', value: 5 }] },
  // Otherworldly Magic, p. 48, Adapted Cantrip, p. 63, and Adaptive Adept, p. 64.
  { entry_id: '6b462f1f-b874-49f2-bfa3-c66fc95356bb', not_encoded: [`Otherworldly Magic: an arcane cantrip of your choice as an innate spell ${INNATE_WAIT}`] },
  { entry_id: '53c928c0-045d-443d-968e-a68d6c63aa10', not_encoded: [`Adapted Cantrip: a cantrip from another tradition ${INNATE_WAIT}`] },
  { entry_id: 'f7c7acc5-c141-4cf5-a979-d310a2634fa8', not_encoded: [`Adaptive Adept: a cantrip or 1st-rank spell from another tradition ${INNATE_WAIT}`] },
  // Point Blank Stance, p. 140.
  { entry_id: '82b886b1-9232-48e8-bf5e-84b7ff8b553d',
    effects: weapons('damage.0.flat', 'ranged', { value: 2, bonus_type: 'circumstance', situation: 'in Point Blank Stance, within the first range increment, a weapon without volley' }),
    not_encoded: ['Point Blank Stance: with a volley weapon, "you don\'t take the penalty to your attack rolls from the volley trait". Leave the volley switch off'] },
  // Unwavering Mien, p. 48. "Treat your saving throws ... as one degree of success better": one entry for each degree.
  { entry_id: '4c683876-4b35-44a0-b28d-b33b0da785aa',
    effects: [['critical_failure', 'failure'], ['failure', 'success'], ['success', 'critical_success']].flatMap(([from, to]) => better(`unwavering-mien-${from.replace('_', '-')}`, from, to,
      { traits: ['sleep'], text: 'You treat your saving throws against effects that would cause you to fall asleep as one degree of success better.' })),
    not_encoded: ['Unwavering Mien: "Whenever you are affected by a mental effect that lasts at least 2 rounds, you can reduce the duration by 1 round." Not on the sheet'] },
  // Vicious Swing, p. 141, any melee Strike: one more weapon die, two from 10th, three from 18th.
  { entry_id: 'bb79c6e3-1387-43b3-9014-f6893b299b34',
    effects: [1, 10, 18].map((level) => ({ target: 'strikes.*.*.damage.0.count', where: { kind: 'melee', main: true }, value: 1, level, situation: 'with Vicious Swing' })) },
  // Ancestral Longevity, p. 48. Its age prerequisite is the player's to meet.
  { entry_id: 'b4fd3376-c223-41ba-9921-e3dbf34e5aec',
    choices: [{ id: 'skill', level: 1, daily: true, from: { list: 'skills' }, new: 'skill', effects: [{ target: 'rank.skills.{pick}', op: 'rank', value: 1, temporary: true }] }] },
  // Elven Weapon Familiarity, p. 48. Access is the GM's and the shop's, not a number.
  { entry_id: '05205d84-1e86-434e-b203-87e29bdedb8b',
    effects: [{ traits: 'elf' }, ...['longbow', 'composite_longbow', 'rapier', 'shortbow', 'composite_shortbow'].map((weapon) => ({ weapon }))]
      .flatMap((where) => [{ target: 'strikes.*.*.familiar', value: 1, where }, { target: 'strikes.*.*.critical_specialization', value: 1, level: 5, where }]) },
  // Martial Experience, p. 64.
  { entry_id: 'bc7bb768-d3b0-447f-ac33-395a73fb3fce',
    effects: [{ target: 'weapons.untrained_level', value: 1 }, ...['simple', 'martial', 'advanced'].map((c) => ({ target: `rank.weapons.${c}`, op: 'rank', value: 1, level: 11 }))] },
  // Unconventional Weaponry, p. 64. The host's uncommon_weapons list: { id: weaponId(name), name } of each uncommon weapon.
  { entry_id: '693e4020-b37b-4d94-a5cc-027ccd8cd3a4',
    choices: [{ id: 'weapon', level: 1, from: { list: 'uncommon_weapons' }, effects: [{ target: 'strikes.*.*.familiar', value: 1, where: { weapon: '{pick}' } }] }],
    not_encoded: ['Unconventional Weaponry: the weapon must have a trait corresponding to an ancestry or be common in another culture, and an advanced one needs you to be trained in all martial weapons. The list offers every uncommon weapon'] },
];

})();
const rogueFeats = (() => {
// Rogue feats, levels 1 to 5 (Player Core pp. 159, 169-172, fc82.41). Each was read in full; those that need nothing on
// the sheet are in review/no_rules.js.


const SAVES = ['saves.fortitude', 'saves.reflex', 'saves.will'];
const circumstance = (target, value, situation) => ({ target, value, bonus_type: 'circumstance', situation });
// "your circumstance bonuses against traps increase to +2" with master proficiency in Thievery.
const trap = (target, label) => ({ target, compute: BY_RANK, args: { rank: 'rank.skills.thievery', by: [1, 1, 1, 2, 2] }, bonus_type: 'circumstance', ...label });

return [
  // Nimble Dodge, p. 169.
  { entry_id: '16f6e088-1794-4500-a7ba-4bd14ad20ff4', effects: [circumstance('ac', 2, 'with Nimble Dodge')] },
  // Trap Finder, p. 169. What it lets you find and disable changes no number.
  { entry_id: 'de3e978a-ac0f-428b-9e9f-63eec154b986',
    effects: [trap('perception', { situation: 'to find traps' }), ...['ac', ...SAVES].map((n) => trap(n, { against: 'traps' }))] },
  // You're Next, p. 171.
  { entry_id: 'e4edaa8a-722e-486c-8fd7-e040f6258553', effects: [circumstance('skills.intimidation', 2, "to Demoralize with You're Next")] },
  // Underhanded Assault, p. 171: "a –2 penalty", untyped.
  { entry_id: 'fbd648f9-b4b7-421f-9420-15338cb39daf', effects: [{ target: 'skills.stealth', value: -2, situation: 'to Sneak with Underhanded Assault' }] },
  // Predictable!, p. 171: AC and your next save against the creature you read.
  { entry_id: '6d89fde9-2c42-467e-8fdf-9877687d4582',
    effects: [['critical success', 2], ['success', 1], ['critical failure', -1]].flatMap(([degree, value]) => ['ac', ...SAVES].map((n) => circumstance(n, value, `against the target of Predictable!, after a ${degree}`))) },
  // Strong Arm, p. 171.
  { entry_id: 'e8299e5f-ed9d-45fd-a0b1-d11ce72b70b4',
    not_encoded: ['Strong Arm: "When you Strike with a thrown weapon, the weapon’s range increment increases by 10 feet." The range on the sheet is the printed one'] },
  // Poison Weapon, p. 171.
  { entry_id: '9480d366-4029-41c9-a04b-e2a8c2554eca',
    not_encoded: ['Poison Weapon: "During your daily preparations, you can prepare a number of simple injury poisons equal to your rogue level", and each deals "1d4 poison damage with no saving throw". Not on the sheet'] },
];

})();
const wizardFeats = (() => {
// Wizard feats, levels 1 to 5 (Player Core pp. 101, 128-129, 186-187, 201-202, fc82.42). Each was read in full; those that need
// nothing on the sheet are in review/no_rules.js.


const SHORTHAND = { name: 'Magical Shorthand', entry_id: '7aec0f58-57d9-45f1-9859-eb1a678f1bb6', game_id: '899e9c0be8fccde0b2f8d9926d50715b', version: '1.0', book: 'Player Core', page: 258 };

return [
  // Cantrip Expansion, p. 101: two more to prepare, or two more in a repertoire, which is the same number. Any class's: a
  // character has one that casts.
  // ponytail: one with two casting classes gets it on both; give it a choice of class when a build can have two.
  { entry_id: '7366f2e8-f2a5-4b53-bb8e-9d0b426a0004', effects: [{ target: 'spellcasting.*.cantrips', value: 2 }] },
  // Bespell Strikes, p. 202.
  { entry_id: '2c15ba47-cca3-4200-9a99-60a0adbdf9af',
    effects: [{ target: 'strikes.*.*.damage', op: 'append', value: { count: 1, die: 6, type: 'force' }, situation: 'with Bespell Strikes' }],
    not_encoded: ['Bespell Strikes: it "gains the associated trait (see below) if it didn’t have it already", and "If the spell dealt a different type of damage, the Strike deals this type of damage instead". The sheet shows force damage, and not the trait. It goes on "one weapon you’re wielding" or "one of your unarmed attacks", so turn the switch on only for that one'] },
  // Energy Ablation, p. 201.
  { entry_id: '4db0ddbf-1102-4a18-ae81-47cc4cf685b7', not_encoded: ['Energy Ablation: "you gain resistance to an energy damage type of your choice equal to the spell’s rank. The resistance lasts until the end of your next turn." Not on the sheet'] },
  // Familiar, p. 201, and Enhanced Familiar, p. 129.
  { entry_id: '15a1fa59-5c91-4e36-965d-db8c05a2c37d', grants: [{ id: 'familiar', level: 1, ref: FAMILIAR }] },
  { entry_id: 'f5b0961b-ed52-4759-b0ec-b9c4ce587557', nodes: FAMILIAR_ABILITIES, effects: [{ target: 'familiar.abilities', value: 2 }] },
  // Spell Protection Array, p. 202.
  { entry_id: 'a195bf9c-57eb-4641-92c7-cdf7a18e2e6e', effects: ['fortitude', 'reflex', 'will'].map((s) => ({ target: `saves.${s}`, value: 1, bonus_type: 'status', situation: 'against magic, in a Spell Protection Array' })) },
  // Spellbook Prodigy, p. 201.
  { entry_id: '24b107bf-1a01-40ad-ab1a-712032d71e27', grants: [{ id: 'magical-shorthand', level: 1, ref: SHORTHAND, feat_kind: 'skill' }],
    not_encoded: ['Spellbook Prodigy: "when you roll a critical failure on your check to Learn a Spell, you get a failure instead." Not on the sheet'] },
];

})();
const bardFeats = (() => {
// Bard feats, levels 1 to 5 (Player Core pp. 100-103; Howl of the Wild p. 65, fc82.42). Each was read in full; those that need
// nothing on the sheet are in review/no_rules.js, and Cantrip Expansion is in feat/wizard.js.


const LEARNED = 'spellcasting.bard.learned';
const BOOK = 'spellcasting.bard.book';
// As class_feature/bard.js's compositions.
const gives = (entry_id, id, name, aonid, rest) => ({ entry_id, effects: [{ target: 'spells.focus', op: 'add', entry: { id: `bard:${id}`, name, aonid, class: 'bard', block: 'Bard Composition Spells', ...rest } }] });
const cantrip = { cantrip: true };

return [
  gives('34d7ed68-10f8-4540-97e5-56fc8e07c4f4', 'hymn_of_healing', 'hymn of healing', 1768),
  gives('f1f2cf2e-7d71-4af1-99a8-83f203cdd030', 'lingering_composition', 'lingering composition', 1769),
  gives('a1778390-3bc9-4cab-b67b-9159c091c87f', 'loremasters_etude', "loremaster's etude", 1770),
  gives('57bfacd1-9609-4001-a420-23330b60cb94', 'rallying_anthem', 'rallying anthem', 1773, cantrip),
  gives('2cc6a2ba-f77a-4bd4-8d8d-7eeff5c6d989', 'song_of_strength', 'song of strength', 1775, cantrip),
  gives('61def10f-b5ec-480e-9728-22bc61724199', 'triple_time', 'triple time', 1778, cantrip),
  gives('27c6f0f7-7f96-4dab-a039-0c4993673789', 'uplifting_overture', 'uplifting overture', 1779, cantrip),
  // Bardic Lore, p. 100. A rank can't follow another rank, so with legendary Occultism the number has expert's 2 more.
  { entry_id: '0870295e-c5d7-4a46-ad2e-9cbe5bbe05fe',
    effects: [{ target: 'rank.skills.bardic_lore', op: 'rank', value: 1, new: 'skill', fixed: "Bardic Lore's rank can't be increased by any other means" },
      { target: 'skills.bardic_lore', compute: BY_RANK, args: { rank: 'rank.skills.occultism', by: [0, 0, 0, 0, 2] } },
      { target: 'abilities.automatic', op: 'add', entry: { id: 'bardic_lore', name: 'Bardic Lore', text: 'Bardic Lore can be used only to Recall Knowledge, but on any topic.' } }],
    not_encoded: ['Bardic Lore: "If you have legendary proficiency in Occultism, you gain expert proficiency in Bardic Lore". The sheet adds the 2 to its modifier, and still shows its rank as trained'] },
  // Multifarious Muse, p. 101: each muse has one 1st-level feat that requires it, so the feat says which muse. Your own muse's is
  // one you have, so it's repeated.
  { entry_id: '3eb28e24-dd4d-4c5e-8f2f-5fdd32af6bca', repeatable: true,
    choices: [{ id: 'feat', level: 1, feat_kind: 'class', from: { type: 'feat', names: ['Bardic Lore', 'Lingering Composition', 'Versatile Performance', 'Martial Performance', 'Zoophonic Communication'] } }] },
  // Esoteric Polymath, p. 101. The repertoire's spells are in the book by rule, so they aren't copied to it. "any one spell" is
  // one pick over two choices.
  { entry_id: '425dea19-5dd4-450f-add5-863a771b6b26',
    nodes: { [BOOK]: { list: true }, 'feat.{app}.daily': { base: 1 }, 'feat.{app}.top_rank': { base: 1 } },
    effects: [3, 5, 7, 9, 11, 13, 15, 17, 19].map((level) => ({ target: 'feat.{app}.top_rank', value: 1, level })),
    choices: [
      { id: 'book', level: 1, optional: true, count: null, adds: BOOK, from: { type: 'spell', traits: ['occult'], not_traits: ['focus'] } },
      { id: 'polymath-signature', level: 1, optional: true, daily: true, pool: 'feat.{app}.daily', signature: true, from: { list: LEARNED, not_traits: ['cantrip'] } },
      { id: 'polymath-spell', level: 1, optional: true, daily: true, pool: 'feat.{app}.daily', adds: { list: LEARNED, rank: 'own', unranked: 'cantrip' },
        from: { type: 'spell', not_traits: ['focus'], level: { max: { node: 'feat.{app}.top_rank' } }, not_on_list: { list: LEARNED, off: "already in your repertoire: choose it as the day's signature spell" }, on_list: { list: BOOK, off: 'not in your book of occult spells' } } },
    ],
    not_encoded: ['Esoteric Polymath: "If it isn’t in your repertoire, treat it as though it were until your next daily preparations." Print gives no rank for that spell. The sheet uses its own rank; ask your GM'] },
  // Ritual Researcher, p. 103.
  { entry_id: '4d6d3b97-6c3b-479a-b37a-423ab7e7ec7d', not_encoded: ['Ritual Researcher: "You gain a +2 circumstance bonus to all primary and secondary checks you attempt as part of casting a ritual." Not on the sheet'] },
  // Well-Versed, p. 101.
  { entry_id: '536fdad1-bd59-4c2c-b052-13b3e5101947',
    effects: ['fortitude', 'reflex', 'will'].map((s) => ({ target: `saves.${s}`, value: 1, bonus_type: 'circumstance', against: 'auditory, illusion, linguistic, sonic, or visual effects' })) },
];

})();
const noRules = (() => {
// Published feats and heritages reviewed by hand that need nothing on the sheet (fc82.39, doc 14 §6): what they do
// stays inside an action, or a number the sheet already shows. Any other published feat or heritage with no overlay
// says its rules aren't read yet. Each entry's printed reason is in the comment.
return [
  // "Stride twice … you can make a melee Strike": all inside the action.
  { entry_id: '60805fce-38a8-4df4-aec6-d1b289a6e18d', name: 'Sudden Charge' },
  // "You immediately use the Raise a Shield action": the shield-raised AC is already on the sheet.
  { entry_id: '720d754f-a20d-4e9b-9503-00bf372e6c6a', name: 'Reactive Shield' },
  // General and skill feats, levels 1 to 5 (Player Core pp. 252-265).
  // What it changes is inside an activity or action you choose to use: its time, targets, skill, result or limits.
  { entry_id: '8c22c741-a4d8-42f0-93d3-2cc5f179295b', name: 'Battle Medicine' },
  { entry_id: '20bf7ef4-118b-49b4-bd04-8ff1fec0f032', name: 'Bonded Animal' },
  { entry_id: '906e0288-b225-47d4-a8d7-f0b23c57d08e', name: 'Charming Liar' },
  { entry_id: '688af897-6419-462a-9f05-5ea5f5d7ca93', name: 'Combat Climber' },
  { entry_id: 'd21653ef-2113-4d74-a77e-b25662e97eec', name: 'Communal Crafting' },
  { entry_id: 'f8990512-f8a3-4807-8843-f3233eed612f', name: 'Confabulator' },
  { entry_id: 'f2493607-7985-4e57-b0b6-f7550d65c2cd', name: 'Continual Recovery' },
  { entry_id: 'e2e59347-fc1e-4b1e-8f08-9da170012897', name: 'Dubious Knowledge' },
  { entry_id: '32339b3f-ee02-4415-ab33-cd38082751ac', name: 'Experienced Professional' },
  { entry_id: '37499e51-310a-4b33-9839-5acb11e80a4f', name: 'Experienced Smuggler' },
  { entry_id: 'c6e34d83-018e-45ad-a1b0-b5cc90065898', name: 'Experienced Tracker' },
  { entry_id: '292b6256-e021-4266-9c23-ab81b029502f', name: 'Fascinating Performance' },
  { entry_id: 'f9afd920-6e85-439e-be52-4fafa4512d31', name: 'Feather Step' },
  { entry_id: 'efcb2e69-690e-49ca-b0aa-69a6894198b4', name: 'Forager' },
  { entry_id: '5c0511c3-b039-41b1-9055-499c0a56a078', name: 'Glad-Hand' },
  { entry_id: '1fb06cb4-0abd-4f3b-954f-98212d49969a', name: 'Group Coercion' },
  { entry_id: '5a1fff65-063f-43f3-96ef-bbbc7ac91ceb', name: 'Group Impression' },
  { entry_id: '1463f1a7-56f2-4ff0-bb67-4d16919bd477', name: 'Hobnobber' },
  { entry_id: 'd35e8c02-93b8-4803-a3a5-b31531f16557', name: 'Impressive Performance' },
  { entry_id: '3263e0c1-1e76-4361-8f05-b89483815eec', name: 'Intimidating Glare' },
  { entry_id: 'a4f2c4ae-9e8f-4040-a7e4-49bd2f93cb22', name: 'Inventor' },
  { entry_id: 'b3b66752-9864-4d94-ad93-046ccdfceb0c', name: 'Lasting Coercion' },
  { entry_id: '59f922a9-b870-413d-876a-0176fd03de33', name: 'Lengthy Diversion' },
  { entry_id: '7aec0f58-57d9-45f1-9859-eb1a678f1bb6', name: 'Magical Shorthand' },
  { entry_id: '05ef042b-4d41-4ba4-be88-ff1c882a6eef', name: 'No Cause for Alarm' },
  { entry_id: '9d6b8421-d047-4828-af7c-5811dbed971a', name: 'Pickpocket' },
  { entry_id: '80bc4d74-e928-4ac8-afef-be04d4b1b078', name: 'Powerful Leap' },
  { entry_id: '6d12c44c-cec8-4b42-964c-9a9e23422527', name: 'Prescient Planner' },
  { entry_id: '219495b3-d356-4a13-9542-9f4d315bdc0c', name: 'Quick Coercion' },
  { entry_id: '3eef5f84-795e-47ec-9af3-66438ad04bc2', name: 'Quick Disguise' },
  { entry_id: '52ed4ed3-41ab-46aa-bf5a-9c84e6c472fd', name: 'Quick Identification' },
  { entry_id: 'c23d8ad3-7f6f-4eab-8103-d5d19942c801', name: 'Quick Jump' },
  { entry_id: '8a2d182a-d055-441c-aa51-a455d8309a19', name: 'Quick Repair' },
  { entry_id: '2764ef2d-5f14-4191-a2f1-633a977b581e', name: 'Quick Squeeze' },
  { entry_id: '4c9aa067-d7c2-4b08-a7c9-e5edf223a679', name: 'Quiet Allies' },
  { entry_id: 'a5a816da-4e73-44e7-a979-00e11a7b69ac', name: 'Rapid Mantel' },
  { entry_id: '1de6ce16-7272-4116-9759-fb7206c89736', name: 'Read Lips' },
  { entry_id: '86462661-9423-4541-aeda-34e37b8ce5b7', name: 'Ride' },
  { entry_id: '438d8c7a-38a6-45eb-9130-888c3e2cfa9d', name: 'Schooled in Secrets' },
  { entry_id: 'cbf01e14-deb2-4c12-8dd6-ed89c10e6f5c', name: 'Shield Block' },
  { entry_id: '74efa557-c617-4b86-b36c-fc2fb1d97122', name: 'Steady Balance' },
  { entry_id: 'f12b7ff0-2b9f-4a0f-af92-a7c9e7b6132c', name: 'Streetwise' },
  { entry_id: '124df015-e3d7-482a-9e59-ec17a538ac06', name: 'Student of the Canon' },
  { entry_id: 'ed35bee7-7b6d-497d-91fa-b2a7023d2fd7', name: 'Subtle Theft' },
  { entry_id: '9a5ed3f7-9c46-44d3-a7d3-4ccc2339a91c', name: 'Survey Wildlife' },
  { entry_id: '98c3f7e3-51cc-4e1c-aa52-509e55a0bb19', name: 'Titan Wrestler' },
  { entry_id: 'a9abf66e-c681-4744-b78d-414189e5138c', name: 'Train Animal' },
  { entry_id: '97308bc4-50c4-4066-b524-d2efcdeeffd4', name: 'Trick Magic Item' },
  { entry_id: '5d2ae428-9224-4ea9-a8a6-94ab3d061aaa', name: 'Unmistakable Lore' },
  { entry_id: 'ad7347de-fc1a-4fb0-a785-9059c1905a5d', name: 'Unusual Treatment' },
  { entry_id: '80bf7335-bf4a-4d1b-87df-2a3b304aa06b', name: 'Ward Medic' },
  // Not a number or option the sheet holds: how far a fall counts, healing overnight, and penalties for fighting in water.
  { entry_id: 'cc270079-3c07-418d-81ab-733e455cbb2a', name: 'Cat Fall' },
  { entry_id: 'ea1c3a49-88a3-4ed0-9833-55b3493e5cd7', name: 'Fast Recovery' },
  { entry_id: '3745b4ca-439d-4c2a-93e8-7f42a0e9e365', name: 'Underwater Marauder' },
  // Fighter and human feats, levels 1 to 5 (Player Core pp. 64, 140-144). What each does is inside its own action: extra
  // movement or Strikes, how its attacks count for the multiple attack penalty, its reach, or what happens to a target or ally.
  { entry_id: 'c432f4e8-91df-4567-95ab-ab4c6a5a5755', name: 'Aggressive Block' },
  { entry_id: 'ff814c1c-7eb7-425c-b404-3f4181dc71f8', name: 'Assisting Shot' },
  { entry_id: 'b1c8c6be-5ed4-489e-a39d-1f22543df297', name: 'Barreling Charge' },
  { entry_id: 'a41de54c-edee-4c19-846b-ff4ebf3ba674', name: 'Blade Brake' },
  { entry_id: 'b6b73b2b-a631-4328-b11f-ce6cee2c3a88', name: 'Brutish Shove' },
  { entry_id: 'd25b2139-e21e-48fe-8b47-5f42975b0462', name: 'Combat Grab' },
  { entry_id: '5ae2c411-f93c-4ec4-b1f0-854a1d211526', name: 'Exacting Strike' },
  { entry_id: '073d5f51-53f9-4ba2-b47b-13f80b7ef432', name: 'Intimidating Strike' },
  { entry_id: '608456d2-d678-4ed3-8de0-fcb3674dae07', name: 'Lightning Swap' },
  { entry_id: 'e7e03c49-686b-4678-b1e4-1b4dc3d7dfa5', name: 'Lunge' },
  { entry_id: '6eda30af-540d-4be2-8224-86eca56e5496', name: 'Parting Shot' },
  { entry_id: 'c2c4be3d-c6a4-464c-8efc-83debdd26192', name: 'Powerful Shove' },
  { entry_id: '1a732519-264d-40ee-bba7-290fd7b1214c', name: 'Quick Reversal' },
  { entry_id: 'd09d6949-69de-4625-86be-92769111408f', name: 'Rebounding Toss' },
  { entry_id: '539279f6-00e6-4af2-ad87-4f067333e1d7', name: 'Shielded Stride' },
  { entry_id: 'f27fd335-70aa-4d16-8fc6-2ccac096640c', name: 'Slam Down' },
  { entry_id: 'b91fd3df-edaf-4653-a667-2e3a107f1477', name: 'Sleek Reposition' },
  { entry_id: '9c2914c7-b982-4b77-943b-b42a5382f831', name: 'Snagging Strike' },
  { entry_id: '083dbcd0-8231-4586-bfe4-6926cba05188', name: 'Swipe' },
  // Undetected allies are hidden instead, with an easier flat check: no number a sheet has a place for.
  { entry_id: '3f34c78c-f655-43eb-a0b1-b4c263f35f95', name: 'Sense Allies' },
  // Rogue feats, levels 1 to 5 (Player Core pp. 159, 169-172, fc82.41): inside an action, or a foe made off-guard,
  // frightened or stupefied. Off-guard is sneak attack's switch, and Twin Distraction's class DC is on the sheet.
  { entry_id: '7ae20419-6275-48f4-90b8-55bcd7be89b6', name: 'Brutal Beating' },
  { entry_id: '1ad67ba3-8878-4264-a990-3dbbedc9441d', name: 'Clever Gambit' },
  { entry_id: '48f6cc2e-78b0-4207-9318-d1858e122c77', name: 'Dread Striker' },
  { entry_id: 'd2267026-9178-466e-830f-bbfcd5246e05', name: 'Head Stomp' },
  { entry_id: '661b04ef-ce99-4f0d-adb1-f7efcc275237', name: 'Mobility' },
  { entry_id: '67eda3db-63cc-470a-a8d9-ec76a5c1a62b', name: 'Mug' },
  { entry_id: '748c0d23-2307-4d53-93a5-65ba73faa89e', name: 'Plant Evidence' },
  { entry_id: '179a064c-82f0-49da-a886-4baec271af5c', name: 'Quick Draw' },
  { entry_id: 'c0731cf2-660b-493d-8064-cb0bd25ffcc9', name: 'Reactive Pursuit' },
  { entry_id: 'cb40886f-6a5d-40bb-92c9-ee5a3f206172', name: 'Sabotage' },
  { entry_id: '64a9cfed-d2be-4ac7-b30c-9a0aefa2f68d', name: "Scoundrel's Surprise" },
  { entry_id: '65e91e4d-c54a-4039-baff-f88e6c50d4ee', name: 'The Harder They Fall (Rogue)' },
  { entry_id: '81991142-5a86-4554-8832-4aff79a0560b', name: 'Tumble Behind (Rogue)' },
  { entry_id: 'dba19d5c-2c74-4622-a092-834731a8ff22', name: 'Twin Distraction' },
  { entry_id: '4b9945e0-b5df-4491-a836-b80805676e68', name: 'Twin Feint' },
  { entry_id: 'be0104a0-cfaf-4a70-9ebb-06124bf123e9', name: 'Unbalancing Blow' },
  // The penalty or bonus is another creature's: a foe's Perception, saves and attacks, or your allies' initiative.
  { entry_id: '3b055080-8ab2-4927-975a-2ca97aaa51a4', name: 'Distracting Feint' },
  { entry_id: '00f678f9-fd6e-4ae1-a7f2-be409555b72b', name: 'Overextending Feint' },
  { entry_id: '1b59c206-8e14-49e3-85b9-addb43cade96', name: "Scout's Warning" },
  // Wizard feats, levels 1 to 5 (Player Core pp. 101-202, fc82.42).
  // What it changes is the spell you cast next, or happens inside the action or reaction.
  { entry_id: '6dbf1e2d-fa53-4163-bdd1-b457095e7af4', name: 'Call Wizardly Tools' },
  { entry_id: '47e63117-f06a-4882-9e95-5c90d4c632fd', name: 'Conceal Spell' },
  { entry_id: '7a5983f4-9339-41db-bc22-883d3458d8be', name: 'Counterspell' },
  { entry_id: 'ee96804a-5787-4007-be88-b43a01425631', name: 'Nonlethal Spell' },
  { entry_id: '55ddb0af-5c0b-4076-b235-36460a2d13ca', name: 'Reach Spell' },
  { entry_id: '282f896e-6da9-481f-9aa3-575c11643aa3', name: 'Widen Spell' },
  // "you also regain 1 Focus Point": spent and regained points aren't on the sheet, only how many you have.
  { entry_id: '435f85d8-6d74-4969-bf8d-e3bc8c7228ac', name: 'Linked Focus' },
  // Bard feats, levels 1 to 5 (Player Core pp. 101-103, Howl of the Wild p. 65, fc82.42).
  // What it changes is inside an action, a reaction or the spell you cast, or which skill you roll for one.
  { entry_id: '4bbec884-badd-4a72-9a1e-fb0acbf30442', name: 'Combat Reading' },
  { entry_id: '6ae4ad4c-0d60-4e9b-a829-03ed38a4a223', name: 'Courageous Advance' },
  { entry_id: '110c78ad-cef2-4fbd-80cb-49ec36d0af28', name: 'Directed Audience' },
  { entry_id: 'f729dac0-bf83-4ac3-be14-8ddc1dfc8942', name: 'Emotional Push' },
  { entry_id: 'b7a51708-5af7-48e2-8644-f695d8e7e912', name: 'In Tune' },
  { entry_id: 'c1e3deee-9583-4ac8-9258-68f7c3765899', name: 'Martial Performance' },
  { entry_id: '873134a1-d774-4aa4-82eb-3abcb95b1edf', name: 'Melodious Spell' },
  { entry_id: 'cf703e0d-8bef-43b4-98dd-6ebddf475a0c', name: 'Versatile Performance' },
  { entry_id: '274d24eb-337f-4d4c-898b-c3d78ce96f86', name: 'Bestial Snarling' },
  { entry_id: 'ea77df61-a512-4a7e-82fc-b6194ef5f8dd', name: 'Zoophonic Communication' },
  { entry_id: '7756e5ae-db1d-4db1-b772-4fbfa37ca916', name: 'Zoophonic Composition' },
  // "you can change one of your signature spells to a different spell of that rank": that's changing its pick.
  { entry_id: '1416525a-cd87-4288-99d6-ab414e6676e2', name: 'Versatile Signature' },
  // Cleric feats, levels 1 to 4 (Player Core pp. 113-116, fc82.54).
  // What it changes is a heal or harm spell you cast, whose dice, area and targets aren't on the sheet, or it's inside an action.
  { entry_id: 'ca365370-84e3-4cc0-ac0a-5090380e239a', name: 'Divine Castigation' },
  { entry_id: '560d116b-f75d-408e-aa4c-f45c8963a0dd', name: 'Harming Hands' },
  { entry_id: 'eff28000-79b9-4ada-9070-6489e5cfb36a', name: 'Healing Hands' },
  { entry_id: 'acf490e2-c4ec-4a34-8adf-b12f908d4035', name: 'Communal Healing' },
  { entry_id: '65982c4b-db2f-467a-a6cf-4c1d05987f8c', name: 'Panic the Dead' },
  { entry_id: '1ca922ea-6cd5-4dbb-96c5-182d4f571a2e', name: 'Rapid Response' },
  { entry_id: '4e24cb16-a1d1-4685-8c9c-3c9152dea4e1', name: 'Sap Life' },
  { entry_id: '73bb1a2e-6db7-4bee-b035-4eaecbfeecb9', name: 'Channel Smite' },
  { entry_id: 'c06c3be6-ec4c-4fb0-bbe0-580936f1f4c8', name: 'Directed Channel' },
  { entry_id: '67ae5185-f195-4ddb-8d9a-ca3f8b5ed735', name: 'Sacred Ground' },
  // Witch feats, levels 1 to 4 (Player Core p. 187, Howl of the Wild p. 63, fc82.58): what each does is to its target.
  { entry_id: 'eae7ed54-f5df-4ddb-8c97-0787615913bc', name: 'Sympathetic Strike' },
  { entry_id: '593dc829-f253-4b1e-a040-f49e41e9a831', name: 'Portents of the Haruspex' },
  { entry_id: 'c2a9adf5-7331-4a91-bbe9-b8f69a381008', name: 'Scatter Swarm' },
  // Druid feats, levels 1 to 4 (Player Core pp. 128-131, Howl of the Wild p. 56, fc82.61), and the legacy ones with no remastered
  // version (Secrets of Magic pp. 198-199, Dark Archive p. 64, Absalom p. 185) or that the legacy Storm order gives.
  // Weather's penalties, or difficult terrain, that you ignore: neither is on the sheet.
  { entry_id: '6e610651-0bda-41ef-ae1c-a950abaf52a5', name: 'Storm Born' },
  { entry_id: 'db0f323b-41e8-4891-a501-721b46afcd99', name: 'Storm Born' },
  { entry_id: '897fb172-a336-4771-ae0e-5b05ea445b48', name: 'Forest Passage' },
  // "replace a spell you’ve prepared ... with a summon animal or summon plant or fungus spell": that's changing its pick.
  { entry_id: 'ceb967c9-4633-46ad-9cfa-623ad75fd624', name: 'Call of the Wild' },
  { entry_id: '5c4c9745-5280-4a81-b71d-544668adac7c', name: 'Elemental Summons' },
  // What it changes is the spell you cast next, or happens inside its action, reaction or activity.
  { entry_id: 'a7164a4f-28ba-47f7-8a56-af518b79a3f7', name: 'Form Control' },
  { entry_id: 'e1ff7df8-da49-44ad-aae4-c95e6014e482', name: 'Snowdrift Spell' },
  { entry_id: 'f33342bb-838d-431f-ab6a-7a10bcc42a48', name: 'Brutal Crush' },
  { entry_id: 'e1da6769-01ae-4b3c-9fc5-fe009c786311', name: 'Creature Comforts' },
  { entry_id: '91854ad5-635f-4707-af9d-eb770fea52c9', name: 'Rip and Tear' },
  { entry_id: '7317bf1e-7bda-49eb-be98-009de642e40b', name: 'Cryptic Spell' },
  { entry_id: 'b718dd53-0b4f-481a-85f3-0aa7190d4ef1', name: 'Sheltering Cave' },
  // "recover 1 Focus Point": spent and regained points aren't on the sheet.
  { entry_id: '653746fd-06c9-4a7f-b372-437a12a19e56', name: 'Irezoko Tattoo' },
];

})();
// Every overlay in pf2e/records (doc 14 §6), one default export per file. A record is added here by hand, since
// nothing loads code at runtime (test/no-eval.test.js), and goja's bundle reads this list to find the files.

const OVERLAYS = [character, skilledHuman, versatileHuman, ancientElf, arcticElf, cavernElf, seerElf, whisperElf, woodlandElf, aiuvarin, dhampir, ...playerCoreHeritages, ...playerCoreAncestries, ...heritageAttacks, ...witchsArmaments,
  climbingAnimal, flyingAnimal, runningAnimal, swimmingAnimal, awakenedAnimal, fist, fistLegacy, ...shieldBash, ...animalAttacks, ...swimmingAnimalForms,
  fighter, ...fighterFeatures, rogue, ...rogueFeatures, ...rackets, wizard, ...wizardFeatures, ...wizardSubclasses, bard, ...bardFeatures, ...muses, cleric, ...clericFeatures, ...doctrines, ...clericFeats, witch, ...witchFeatures, ...witchFeats, druid, ...druidFeatures, ...druidFeats, ranger, ...rangerFeatures, ...edges, ...rangerFeats, familiar, ...familiarAbilities, toughness, naturalAmbition, ...generalAndSkill, ...fighterHumanElf, ...rogueFeats, ...bardFeats, ...wizardFeats];
// Published feats, heritages and subclasses reviewed as needing nothing on the sheet (fc82.39).
const NO_RULES = noRules;

return { OVERLAYS, NO_RULES };
})();
var Engine = { applyTemplate, applyTemplateResult, templateObject, applyOps, diff };
