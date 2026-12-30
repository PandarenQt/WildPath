import {test} from "node:test";
import assert from "node:assert/strict";
import {announceRest, canCastBeforeRecovery, partyMembers, registerPartyRest, REST_CASTING_QUERY, restActor, restParty, restedLately, TIME_WORK_QUERY}
  from "../module/applications/party-rest.mjs";
import {campMeal} from "../module/helpers/supplies.mjs";
import {srdItem} from "./fixtures/packed.mjs";
import {restoreGlobals, setGlobals} from "./fixtures/restore-globals.mjs";

test("a party rest rests each player character, then moves the world's time on by its hours", async () => {
  const rested = [];
  const actor = (name, type, owned) => ({name, type, hasPlayerOwner: owned, rest: async kind => rested.push(`${name}:${kind}`)});
  const party = partyMembers([actor("Ana", "character", true), actor("Goblin", "npc", false), actor("Hireling", "character", false)]);
  assert.deepEqual(party.map(entry => entry.name), ["Ana"]);
  // A summoned creature is never in the party, a copy of a player character included (Q137 (f)); a companion is.
  const copy = {...actor("Ana (Simulacrum)", "character", true), system: {companion: {kind: "summon", controllers: ["Actor.ana"]}}};
  const sidekick = {...actor("Kit", "character", true), system: {companion: {kind: "sidekick", controllers: []}}};
  assert.deepEqual(partyMembers([copy, sidekick]).map(entry => entry.name), ["Kit"]);
  const advanced = [];
  await restParty("longRest", {actors: party, time: {advance: async seconds => advanced.push(seconds)}});
  assert.deepEqual([rested, advanced], [["Ana:longRest"], [8 * 3600]]);
  assert.deepEqual(await restParty("nap", {actors: party, time: {advance: async () => advanced.push(0)}}), [], "no such rest");
});

test("a party rest names only the creatures that rested: not one a Forbid barred (rest returned false)", async () => {
  const actor = (name, barred) => ({name, type: "character", hasPlayerOwner: true, rest: async () => !barred});
  const advanced = [];
  const rested = await restParty("longRest", {actors: [actor("Ana", false), actor("Copy", true), actor("Bo", false)],
    time: {advance: async seconds => advanced.push(seconds)}});
  assert.deepEqual(rested.map(entry => entry.name), ["Ana", "Bo"]);
  assert.deepEqual(advanced, [8 * 3600], "the world's time still moves on");
});

/** A clock, and hooks a test can raise. */
function world(t, {users=[], me}) {
  const handlers = new Map();
  const windows = [];
  const warned = [];
  const time = {worldTime: 1000, advance: async seconds => { time.worldTime += seconds; time.moved?.(); }};
  setGlobals(t, {
    game: {user: me, users: Object.assign(new Map(users.map(user => [user.id, user])), {activeGM: users.find(user => user.isGM)}), time, combats: [],
      i18n: {localize: key => key, format: (key, data) => `${key}:${data.names ?? data.name}${data.user ? `:${data.user}` : ""}`}},
    ui: {notifications: {warn: text => void warned.push(text)}},
    CONFIG: {queries: {}},
    Hooks: {on: (hook, fn) => { handlers.set(hook, [...(handlers.get(hook) ?? []), fn]); return fn; }, off: (hook, fn) => { handlers.set(hook, handlers.get(hook).filter(each => each !== fn)); }},
    foundry: {utils: {escapeHTML: String}, applications: {api: {DialogV2: {wait: config => new Promise(resolve => {
      const list = {innerHTML: ""};
      const shown = {title: config.window.title, position: config.position, list, element: {querySelector: () => list}, close: async () => resolve(null), press: () => resolve(config.buttons[0].action)};
      windows.push(shown);
      config.render(null, shown);
    })}}}}
  });
  registerPartyRest();
  return {time, windows, warned, raise: (hook, ...args) => { for ( const fn of [...(handlers.get(hook) ?? [])] ) fn(...args); }};
}
const settle = () => new Promise(resolve => setTimeout(resolve, 5));
const player = (id, extra={}) => ({id, name: id, active: true, isGM: false, asked: [], async query(name, data) { this.asked.push(data.done ? "close" : data.actorUuid); return {ok: true}; }, ...extra});
const master = (extra={}) => ({id: "gm", name: "gm", active: true, isGM: true, isSelf: true, flags: {wildpath: {}}, query: async () => ({ok: true}),
  async setFlag(_scope, key, value) { this.flags.wildpath[key] = value; }, ...extra});
/** A caster with Fireball: `slots` 3rd-level slots left of 2; what it does is written to `log`. */
function caster(name, {slots=1, log=[], owner=name.toLowerCase(), health=10, ...extra}={}) {
  const fireball = {...srdItem("fireball-phb"), id: "fireball"};
  fireball.system.getActivationCost = () => fireball.system.definition.costs;
  const one = {value: 1, max: 1};
  const actor = {id: name, uuid: `Actor.${name}`, name, type: "character", hasPlayerOwner: true, isOwner: true, items: [fireball], effects: [], statuses: new Set(), flags: {wildpath: {}},
    testUserPermission: user => user.id === owner, forbidsActivity: () => false, restBenefits: () => actor.system.resources.health.value > 0,
    system: {resources: {action: one, bonus: one, reaction: one, movement: {value: 30, max: 30}, health: {value: health, max: 10, temp: 0}},
      pools: [{id: "spell-slot.3", label: "Level 3 spell slots", value: slots, max: 2, recovery: "longRest"}]},
    rest: async (kind, options) => { log.push(`${name}:${kind}`); actor.restedWith = options; return true; },
    setFlag: async (_scope, key, value) => { actor.flags.wildpath[key] = value; }, ...extra};
  return actor;
}

test("only a creature with a slot left and a leveled spell to spend it on is asked to cast before it recovers", () => {
  assert.equal(canCastBeforeRecovery(caster("Ana")), true);
  assert.equal(canCastBeforeRecovery(caster("Ana", {slots: 0})), false, "no slot");
  assert.equal(canCastBeforeRecovery(caster("Ana", {items: []})), false, "nothing to cast");
  const low = caster("Ana");
  low.system.pools[0].id = "spell-slot.1";
  assert.equal(canCastBeforeRecovery(low), false, "a 1st-level slot casts no Fireball");
  const warlock = caster("Ana");
  Object.assign(warlock.system, {classes: [{level: 5, spellcasting: {progression: "pact"}}], pools: [{id: "spell-slot.pact", label: "Pact", value: 1, max: 2, recovery: "shortRest"}]});
  assert.equal(canCastBeforeRecovery(warlock), true, "a Pact Magic slot");
});

test("a Party Long Rest: the hours pass, every player with slots is asked at once, then all recover", async t => {
  const log = [];
  const [ana, bo] = [player("ana"), player("bo")];
  const gm = master({query: async name => { assert.equal(name, TIME_WORK_QUERY); log.push("time work done"); return {ok: true}; }});
  const {time, windows, warned, raise} = world(t, {users: [gm, ana, bo], me: gm});
  time.moved = () => log.push("hours");
  const [first, second, fighter, away, down] = [caster("Ana", {log}), caster("Bo", {log}), caster("Cy", {log, slots: 0}), caster("Di", {log, owner: "nobody"}),
    caster("Ed", {log, health: 0})];
  first.effects = [{id: "old", _stats: {modifiedTime: 7}}];
  first.system.resources.health.temp = 12;
  first.update = async changes => { log.push(...Object.keys(changes)); first.system.resources.health.temp = 0; };
  const party = [first, second, fighter, away, down];
  const resting = restParty("longRest", {actors: party});
  await settle();
  assert.deepEqual(log, ["Ed:longRest", "hours", "time work done", "system.resources.health.temp"], "one at 0 Hit Points was judged first; no one else recovers yet");
  assert.deepEqual([ana.asked, bo.asked], [["Actor.Ana"], ["Actor.Bo"]]);
  assert.match(windows[0].list.innerHTML, /Ana:ana.*Bo:bo/u, "the GM sees who is waited for");
  assert.deepEqual(gm.flags.wildpath.resting, party.map(actor => actor.uuid));
  // A second rest meanwhile, and one of Ana's from her sheet.
  assert.deepEqual(await restParty("longRest", {actors: [first, second]}), []);
  assert.deepEqual([time.worldTime, warned], [1000 + (8 * 3600), ["WILDPATH.REST.Held:Ana, Bo"]], "no second rest, and no more hours");
  const answer = (user, actorUuid) => globalThis.CONFIG.queries[REST_CASTING_QUERY]({actorUuid, done: true}, {user});
  globalThis.fromUuidSync = uuid => party.find(actor => actor.uuid === uuid);
  t.after(() => { delete globalThis.fromUuidSync; });
  assert.deepEqual(answer(bo, "Actor.Ana"), {ok: false}, "only the player who was asked");
  first.effects.push({id: "mage-armor"});
  assert.deepEqual(answer(ana, "Actor.Ana"), {ok: true});
  assert.doesNotMatch(windows[0].list.innerHTML, /Ana/u);
  raise("userConnected", bo, false);
  assert.deepEqual((await resting).map(actor => actor.name), ["Ana", "Bo", "Cy", "Di", "Ed"], "one who leaves is not waited for");
  assert.deepEqual(log.slice(4), ["Ana:longRest", "Bo:longRest", "Cy:longRest", "Di:longRest"]);
  assert.deepEqual([[...first.restedWith.before.effects], first.restedWith.hours, first.flags.wildpath.longRestAt], [[["old", 7]], 0, 1000 + (8 * 3600)]);
  assert.deepEqual([down.restedWith, down.flags.wildpath.longRestAt, gm.flags.wildpath.resting], [{hours: 0}, undefined, []]);
});

test("the GM finishes a Party Rest without a player, whose window closes; one whose client can't be asked is not waited for", async t => {
  const [ana, bo] = [player("ana"), player("bo", {query: async () => { throw new Error("gone"); }})];
  const gm = master();
  const {windows} = world(t, {users: [gm, ana, bo], me: gm});
  const resting = restParty("longRest", {actors: [caster("Ana"), caster("Bo")]});
  await settle();
  assert.doesNotMatch(windows[0].list.innerHTML, /Bo/u);
  windows[0].press();
  assert.equal((await resting).length, 2);
  assert.deepEqual(ana.asked, ["Actor.Ana", "close"]);
  // A creature that died in those hours does not recover.
  const dead = caster("Cy", {statuses: new Set(["dead"])});
  assert.deepEqual(await restParty("longRest", {actors: [dead]}), []);
  // Nor one that died while the others cast.
  const [caught, last] = [caster("Di", {owner: "nobody"}), caster("Ana")];
  const again = restParty("longRest", {actors: [caught, last]});
  await settle();
  caught.statuses.add("dead");
  windows.at(-1).press();
  assert.deepEqual((await again).map(actor => actor.name), ["Ana"]);
});

test("a Party Rest waits for the effects whose time ran out to go before anyone recovers", async t => {
  const log = [];
  const gm = master();
  const {raise} = world(t, {users: [gm], me: gm});
  const bless = {id: "bless", isExpiryTrackable: true, duration: {remaining: 0}, isExpiryEvent: () => true};
  const ana = caster("Ana", {log, effects: [bless]});
  const resting = restParty("longRest", {actors: [ana]});
  await settle();
  assert.deepEqual(log, []);
  ana.effects = [];
  raise("deleteActiveEffect", bless);
  await resting;
  assert.deepEqual([log, [...ana.restedWith.before.effects]], [["Ana:longRest"], []]);
});

test("on a player's client: only a GM opens the window, it follows the slots left, and finishing tells that GM", async t => {
  const told = [];
  const [ana, gm] = [player("ana"), master({isSelf: false, query: async (_name, data) => { told.push(data); return {ok: told.length < 2}; }})];
  const {windows, warned, raise} = world(t, {users: [ana, gm], me: ana});
  const actor = caster("Ana");
  setGlobals(t, {fromUuidSync: () => actor});
  const ask = (data, user=gm) => globalThis.CONFIG.queries[REST_CASTING_QUERY]({actorUuid: actor.uuid, ...data}, {user});
  assert.deepEqual([ask({}, player("bo")), windows.length], [{ok: false}, 0]);
  assert.deepEqual([ask({}), ask({}), windows.length], [{ok: true}, {ok: true}, 1], "one window, answered at once");
  assert.match(windows[0].list.innerHTML, /Level 3 spell slots: 1 \/ 2/u);
  actor.system.pools[0].value = 0;
  raise("updateActor", actor);
  assert.match(windows[0].list.innerHTML, /CastNone/u);
  // Its spell still runs: the window comes back once.
  let acting = true;
  globalThis.game.wildpath = {multiplayer: {coordinator: {isActing: () => acting}}};
  windows[0].press();
  await settle();
  assert.deepEqual([told, warned, windows.length], [[], ["WILDPATH.REST.CastRunning:Ana"], 2]);
  acting = false;
  windows[1].press();
  await settle();
  assert.deepEqual(told, [{actorUuid: "Actor.Ana", done: true}]);
  // The GM who opened it left, and another waits for it: that one is told.
  const other = master({id: "other", isSelf: false, query: async () => ({ok: true})});
  globalThis.game.users.set("other", other);
  ask({});
  windows[2].press();
  await settle();
  assert.equal(warned.length, 1);
  other.active = false;
  ask({});
  windows[3].press();
  await settle();
  assert.deepEqual(warned.slice(1), ["WILDPATH.REST.CastUntold:Ana"], "a GM who no longer waits");
  ask({});
  ask({done: true});
  await settle();
  assert.equal(told.length, 3, "closed by the GM: nothing to tell");
});

test("a spell still being aimed or configured keeps the rest open, as one being resolved does", async t => {
  const ana = player("ana", {isSelf: true, setFlag: async () => {}});
  const {windows, warned} = world(t, {users: [ana], me: ana});
  setGlobals(t, {Item: class { constructor(data) { Object.assign(this, data); } }});
  const {default: WildPathItem} = await import("../module/documents/item.mjs");
  const log = [];
  const actor = caster("Ana", {log});
  Object.assign(actor, {getActiveTokens: () => [], toObject: () => ({system: structuredClone(actor.system)})});
  Object.assign(globalThis.game, {wildpath: {executeActionIntent: async () => ({ok: true})}, actors: new Map()});
  // The spell's own window: it stays open until its user cancels it.
  let cancel = null;
  globalThis.foundry.applications.api.DialogV2.input = () => new Promise(resolve => { cancel = () => resolve(null); });
  const spell = Object.assign(actor.items[0], {actor});
  const use = () => WildPathItem.prototype.use.call(spell);
  const resting = restActor("longRest", actor);
  await settle();
  const casting = use();
  await settle();
  assert.ok(cancel, "it asks for its slot");
  windows[0].press();
  await settle();
  assert.deepEqual([log, warned, windows.length], [[], ["WILDPATH.REST.CastRunning:Ana"], 2], "warned, and the window is back");
  cancel();
  assert.equal(await casting, false);
  windows[1].press();
  assert.equal(await resting, true);
  // Cancelled, it holds the next rest no longer.
  const again = restActor("longRest", actor);
  await settle();
  windows[2].press();
  assert.equal(await again, true);
  assert.equal(warned.length, 1);
});

test("the casting windows of one player's two characters don't hide each other", async t => {
  const [ana, gm] = [player("ana"), master({isSelf: false})];
  const {windows} = world(t, {users: [ana, gm], me: ana});
  const actors = [caster("Ana"), caster("Bo", {owner: "ana"})];
  setGlobals(t, {fromUuidSync: uuid => actors.find(actor => actor.uuid === uuid)});
  for ( const {uuid} of actors ) globalThis.CONFIG.queries[REST_CASTING_QUERY]({actorUuid: uuid}, {user: gm});
  assert.ok(windows[1].position.top >= windows[0].position.top + 40, "the first one's title bar shows");
  for ( const shown of windows ) shown.press();
  await settle();
});

test("a Long Rest from the sheet asks its own user first, moves no clock, and is not taken twice", async t => {
  const log = [];
  const ana = player("ana", {isSelf: true, setFlag: async () => {}});
  const {time, windows, warned} = world(t, {users: [ana], me: ana});
  const actor = caster("Ana", {log});
  const resting = restActor("longRest", actor);
  await settle();
  assert.deepEqual([log, windows.length], [[], 1]);
  assert.deepEqual(await restParty("shortRest", {actors: [actor]}), [], "nor a Short Rest meanwhile");
  assert.deepEqual(warned, ["WILDPATH.REST.Held:Ana"]);
  await windows[0].close();
  assert.equal(await resting, true, "closing the window finishes the rest");
  assert.deepEqual([log, time.worldTime, actor.flags.wildpath.longRestAt], [["Ana:longRest"], 1000, 1000]);
  const fought = restActor("longRest", actor, {refused: () => true});
  await settle();
  windows[1].press();
  assert.equal(await fought, false, "a fight began meanwhile");
  assert.equal(await restActor("longRest", caster("Bo", {log, slots: 0})), true);
  assert.equal(await restActor("longRest", caster("Cy", {log, forbidsActivity: () => true})), false);
  assert.equal(await restActor("shortRest", caster("Di", {log})), true);
  assert.deepEqual([windows.length, log.slice(1)], [2, ["Bo:longRest", "Di:shortRest"]], "no window without slots, for a barred rest or a Short Rest");
});

test("a Long Rest cut off by a reload is told once, and holds no one", async t => {
  const gm = master({flags: {wildpath: {resting: ["Actor.Ana"]}}});
  const {warned, raise} = world(t, {users: [gm], me: gm});
  setGlobals(t, {fromUuidSync: () => ({name: "Ana"})});
  raise("ready");
  raise("ready");
  assert.deepEqual([warned, gm.flags.wildpath.resting], [["WILDPATH.REST.Cut:Ana"], []]);
});

test("the GM's party rest posts no chat line when a Forbid barred every party member", async t => {
  restoreGlobals(t, "Hooks", "game", "foundry", "ChatMessage");
  const posted = [];
  const controls = {tokens: {tools: {}}};
  const member = barred => ({name: "Ana", type: "character", hasPlayerOwner: true, rest: async () => !barred});
  globalThis.Hooks = {on: (hook, fn) => fn(controls)};
  globalThis.foundry = {utils: {escapeHTML: String}, applications: {api: {DialogV2: {wait: async () => "longRest"}}}};
  globalThis.ChatMessage = {getSpeaker: () => ({}), create: async message => posted.push(message.content)};
  for ( const barred of [true, false] ) {
    globalThis.game = {user: {isGM: true}, actors: [member(barred)], time: {advance: async () => {}},
      i18n: {localize: key => key, format: (key, data) => `${data.rest}: ${data.names}.`}};
    registerPartyRest();
    controls.tokens.tools.partyRest.onChange();
    await new Promise(resolve => setTimeout(resolve, 0));
  }
  assert.deepEqual(posted, ["WILDPATH.REST.Long: Ana."], "only the rest that named someone");
});

test("the card of a rest keeps a name with a <", async t => {
  restoreGlobals(t, "game", "foundry", "ChatMessage");
  const posted = [];
  globalThis.foundry = {utils: {escapeHTML: text => text.replaceAll("<", "&lt;").replaceAll(">", "&gt;")}};
  globalThis.game = {i18n: {localize: key => key, format: (_key, {names}) => names}};
  globalThis.ChatMessage = {getSpeaker: () => ({}), create: async ({content}) => posted.push(content)};
  await announceRest("shortRest", [{name: "Bob <the Bold>", hasPlayerOwner: true}]);
  assert.deepEqual(posted, ["Bob &lt;the Bold&gt;"]);
});

test("a Long Rest keeps the time it ended, and one less than 16 hours later is named, not refused", async t => {
  restoreGlobals(t, "game");
  const time = {worldTime: 1000, advance: async seconds => { time.worldTime += seconds; }};
  globalThis.game = {time};
  const actor = (name, benefits=true) => ({name, flags: {wildpath: {}}, items: [], restBenefits: () => benefits, rest: async () => true,
    async setFlag(_scope, key, value) { this.flags.wildpath[key] = value; }});
  const [ana, bo] = [actor("Ana"), actor("Bo", false)];
  assert.deepEqual(restedLately([ana]), [], "no Long Rest yet");
  await restParty("longRest", {actors: [ana, bo]});
  assert.deepEqual([ana.flags.wildpath.longRestAt, bo.flags.wildpath.longRestAt], [1000 + (8 * 3600), undefined], "it ends 8 hours on; none without a benefit");
  const at = hours => restedLately([ana, bo], 1000 + (hours * 3600)).map(entry => entry.name);
  assert.deepEqual([at(8), at(23), at(24)], [["Ana"], ["Ana"], []]);
  await restActor("shortRest", ana);
  assert.equal(ana.flags.wildpath.longRestAt, 1000 + (8 * 3600));
});

test("with camp supplies a Long Rest uses each character's share of the party's, or is partial for want of them", async t => {
  const table = world(t, {me: master(), users: [master()]});
  const chat = [];
  setGlobals(t, {ChatMessage: {create: async data => chat.push(data.content), getSpeaker: () => ({}), getWhisperRecipients: () => []}});
  Object.assign(globalThis.game, {settings: {get: (_scope, key) => (key === "campSupplies") ? 10 : undefined},
    i18n: {localize: key => key, format: (key, data) => `${key.split(".").at(-1)}:${data.need}:${data.have}`}});
  const gear = (quantity, system) => ({type: "gear", system: {quantity, ...system}, async update(changes) { this.system.quantity = changes["system.quantity"]; }});
  const [pack, rations, water] = [gear(1, {campSupplies: 40}), gear(3, {supply: "food", supplyPerDay: 1}), gear(5, {supply: "water", supplyPerDay: 8})];
  const [ana, bo] = [caster("Ana", {slots: 0, items: [rations]}), caster("Bo", {slots: 0, items: [pack, water]})];
  await restParty("longRest", {actors: [ana, bo], time: table.time});
  assert.deepEqual([pack.system.quantity, rations.system.quantity, water.system.quantity], [1, 1, 5], "two rations, not the pack of 40");
  assert.deepEqual([ana.restedWith.partial, bo.restedWith.partial, chat], [false, false, ["SuppliesUsed:20:70"]]);
  pack.system.quantity = 0;
  await restParty("longRest", {actors: [ana, bo], time: table.time});
  assert.deepEqual([ana.restedWith.partial, bo.restedWith.partial, rations.system.quantity, chat.at(-1)], [true, true, 1, "SuppliesShort:20:10"], "too few: none are used");
  assert.equal(await restActor("longRest", ana), true);
  assert.deepEqual([ana.restedWith.partial, rations.system.quantity], [false, 0], "from its sheet, its own");
  await restParty("shortRest", {actors: [ana, bo], time: table.time});
  assert.equal(chat.length, 3, "a Short Rest needs none");
});

test("camp supplies: whole Items, the largest that fit first, then the smallest that covers the rest", () => {
  const gear = (quantity, campSupplies) => ({type: "gear", system: {quantity, campSupplies}});
  const used = (items, each) => { const meal = campMeal([{type: "character", items}], each); return meal?.left && items.map(item => item.system.quantity - (meal.left.get(item) ?? item.system.quantity)); };
  assert.deepEqual(used([gear(1, 40), gear(4, 3), gear(1, 20)], 25), [0, 2, 1]);
  assert.deepEqual(used([gear(1, 40), gear(1, 3)], 10), [1, 1], "the 3 first, then the rest from the pack");
  assert.equal(used([gear(1, 5)], 10), null);
  assert.equal(campMeal([{type: "npc", items: []}], 10), null, "only characters eat");
  assert.equal(campMeal([{type: "character", items: []}], 0), null, "off");
});
