import {test} from "node:test";
import assert from "node:assert/strict";
import {createHandOver, objectsOf} from "../module/applications/give-take.mjs";
import {registerClickAttack} from "../module/applications/click-attack.mjs";
import {FakeSquareGrid} from "./fixtures/foundry-grids.mjs";
import {restoreGlobals} from "./fixtures/restore-globals.mjs";

/* Giving and taking on the active GM's client: who may, how far apart, the receiver's answer, and nothing twice. */
const potion = {id: "potion", name: "Potion", type: "action", system: {definition: {}}, flags: {wildpath: {price: 50}}};
const arrows = quantity => ({id: "arrows", name: "Arrows", type: "gear", system: {quantity}});

function table(t, {columns=[0, 1, 2]}={}) {
  restoreGlobals(t, ["game", "CONFIG"]);
  globalThis.CONFIG = {specialStatusEffects: {DEFEATED: "dead"}};
  const scene = {id: "scene", grid: new FakeSquareGrid({size: 100}), tokens: []};
  scene.grid.distance = 5;
  const actors = new Map();
  let made = 0;
  const creature = (name, owner, {type="character", items=[], currency={}, statuses=[], hidden=false}={}) => {
    const actor = {id: name, uuid: `Actor.${name}`, name, documentName: "Actor", type, isOwner: true, hasPlayerOwner: !!owner, statuses: new Set(statuses),
      flags: {}, effects: [], system: {currency: {pp: 0, gp: 0, ep: 0, sp: 0, cp: 0, ...currency}, pools: []}, items: [],
      testUserPermission: user => user.isGM || (user.id === owner), toObject: () => ({system: {pools: []}}),
      update: async data => { for ( const [path, value] of Object.entries(data) ) actor.system[path.split(".")[1]] = value; },
      createEmbeddedDocuments: async (_type, data) => data.map(each => add(actor, each)),
      deleteEmbeddedDocuments: async (_type, ids) => { for ( const id of ids ) await actor.items.get(id).delete(); }};
    actor.items.get = id => actor.items.find(item => item.id === id);
    for ( const item of items ) add(actor, item);
    actors.set(actor.uuid, actor);
    scene.tokens.push({id: `${name}-token`, documentName: "Token", name, actor, parent: scene, hidden, x: (columns[scene.tokens.length] ?? 0) * 100, y: 0, elevation: 0,
      width: 1, height: 1, shape: 4, getOccupiedGridSpaceOffsets() { return [{i: this.y / 100, j: this.x / 100}]; }});
    return actor;
  };
  const add = (actor, data) => {
    const item = {effects: [], ...structuredClone(data), id: actor.items.some(each => each.id === data.id) || !data.id ? `made-${made++}` : data.id, parent: actor};
    item.toObject = () => { const {parent, toObject, delete: _delete, update, ...rest} = item; return structuredClone(rest); };
    item.delete = async () => { actor.items.splice(actor.items.indexOf(item), 1); };
    item.update = async changes => { for ( const [path, value] of Object.entries(changes) ) item.system[path.split(".")[1]] = value; };
    actor.items.push(item);
    return item;
  };
  const asked = [];
  const posts = [];
  let answer = async () => ({ok: true});
  const player = id => ({id, active: true, viewedScene: "scene", query: async (_name, data) => { asked.push([id, data]); return answer(); }});
  const gm = {id: "gm", isGM: true, active: true, viewedScene: "scene"};
  const users = Object.assign([gm, player("ana"), player("bo")], {activeGM: gm});
  const game = {user: gm, users, actors: actors.values(), scenes: new Map([["scene", scene]]), i18n: {localize: key => key, format: (_key, data) => Object.values(data).join("|")}};
  globalThis.game = game;
  const hand = createHandOver({game, fromUuid: uuid => actors.get(uuid) ?? null, askConsent: async data => { asked.push(["gm", data]); return true; },
    createItem: async (item, actor) => add(actor, item.toObject()), post: text => posts.push(text), logger: {error: (...error) => assert.fail(String(error.at(-1)?.stack))}});
  return {scene, creature, users, asked, posts, answers: next => { answer = next; }, send: (user, data) => hand.handleQuery(data, {user: users.find(each => each.id === user)}), hand};
}
const names = actor => actor.items.map(item => `${item.name}${item.system.quantity ? ` ${item.system.quantity}` : ""}`);

test("a player gives part of a stack and coins to another's character, who agrees; the same offer twice asks once", async t => {
  const {creature, asked, posts, send} = table(t);
  const [ana, bo] = [creature("Ana", "ana", {items: [arrows(20)], currency: {gp: 5}}), creature("Bo", "bo", {currency: {gp: 1, sp: 2}})];
  const data = {op: "give", from: ana.uuid, to: bo.uuid, itemId: "arrows", quantity: 5, coins: {gp: 3}};
  assert.deepEqual(await Promise.all([send("ana", data), send("ana", data)]), [{ok: true}, {ok: false, reason: "Waiting"}]);
  assert.deepEqual([names(ana), names(bo)], [["Arrows 15"], ["Arrows 5"]]);
  assert.deepEqual([ana.system.currency.gp, bo.system.currency.gp, bo.system.currency.sp], [2, 4, 2]);
  assert.deepEqual([asked.length, asked[0][0], posts.length], [1, "bo", 1]);
});

test("part of a stack goes with a copy of its other forms, and the giver keeps theirs", async t => {
  const {creature, send} = table(t);
  const made = {wildpath: {price: 5, source: {id: "raven", type: "equipment"}}};
  const [ana, bo] = [creature("Ana", "ana", {items: [{id: "raven", name: "Raven", type: "gear", system: {quantity: 3}, flags: made},
    {id: "call", name: "Raven (Call)", type: "action", system: {definition: {}}, flags: made}]}), creature("Bo", "bo")];
  assert.deepEqual(await send("ana", {op: "give", from: ana.uuid, to: bo.uuid, itemId: "raven", quantity: 1}), {ok: true});
  assert.deepEqual([names(ana), names(bo)], [["Raven 2", "Raven (Call)"], ["Raven (Call)", "Raven 1"]]);
  assert.deepEqual(await send("ana", {op: "give", from: ana.uuid, to: bo.uuid, itemId: "raven", quantity: 1}), {ok: true});
  assert.deepEqual([names(ana), names(bo)], [["Raven 1", "Raven (Call)"], ["Raven (Call)", "Raven 2"]], "a second gift joins the first");
  assert.deepEqual(await send("ana", {op: "give", from: ana.uuid, to: bo.uuid, itemId: "raven", quantity: 1}), {ok: true});
  assert.deepEqual([names(ana), names(bo)], [[], ["Raven (Call)", "Raven 3"]], "and so does the last, which leaves its giver no form");
});

test("the last of a stack that can't leave its giver changes nothing; one with a form its receiver lacks moves with it", async t => {
  const {creature, send} = table(t);
  const made = {wildpath: {price: 5, source: {id: "gem", type: "equipment"}}};
  const gem = (id, quantity) => ({id, name: id, type: "gear", system: {quantity}, flags: made});
  const call = {id: "call", name: "Call", type: "action", system: {definition: {}}, flags: made};
  const [ana, bo] = [creature("Ana", "ana", {items: [arrows(2), gem("Blue", 1), call], currency: {gp: 5}}), creature("Bo", "bo", {items: [arrows(3), gem("Blue", 2)]})];
  const give = (itemId, more={}) => ({op: "give", from: ana.uuid, to: bo.uuid, itemId, ...more});
  const remove = ana.deleteEmbeddedDocuments;
  ana.deleteEmbeddedDocuments = async () => { throw new Error("refused"); };
  await assert.rejects(send("gm", give("arrows", {coins: {gp: 1}})), /refused/u);
  assert.deepEqual([names(ana), names(bo), ana.system.currency.gp, bo.system.currency.gp], [["Arrows 2", "Blue 1", "Call"], ["Arrows 3", "Blue 2"], 5, 0]);
  ana.deleteEmbeddedDocuments = remove;
  assert.deepEqual(await send("ana", give("Blue")), {ok: true});
  assert.deepEqual([names(ana), names(bo)], [["Arrows 2"], ["Arrows 3", "Blue 2", "Blue 1", "Call"]]);
  assert.deepEqual(await send("ana", give("arrows")), {ok: true});
  assert.deepEqual([names(ana), names(bo)], [[], ["Arrows 5", "Blue 2", "Blue 1", "Call"]]);
});

test("the last of a stack keeps what only it has: other effects, or a form's uses", async t => {
  const {creature, send} = table(t);
  const made = {flags: {wildpath: {price: 5, source: {id: "whistle", type: "equipment"}}}};
  const whistle = {...arrows(1), id: "whistle", name: "Whistle", ...made};
  const blow = {id: "blow", name: "Blow", type: "action", ...made,
    system: {definition: {}, ruleElements: [{id: "uses", type: "GrantResource", data: {resourceId: "{item}-uses", max: 3}}]}};
  const cloak = value => ({...arrows(1), id: "cloak", name: "Cloak", effects: [{name: "Warded", system: {modifiers: [{value}]}}]});
  const [ana, bo] = [creature("Ana", "ana", {items: [whistle, blow, cloak(2)]}), creature("Bo", "bo", {items: [whistle, blow, cloak(1)]})];
  assert.deepEqual(await send("ana", {op: "give", from: ana.uuid, to: bo.uuid, itemId: "cloak"}), {ok: true});
  assert.deepEqual([names(ana), names(bo)], [["Whistle 1", "Blow"], ["Whistle 1", "Blow", "Cloak 1", "Cloak 1"]]);
  assert.deepEqual(await send("ana", {op: "give", from: ana.uuid, to: bo.uuid, itemId: "whistle"}), {ok: true});
  assert.deepEqual([names(ana), names(bo)], [[], ["Whistle 1", "Blow", "Cloak 1", "Cloak 1", "Whistle 1", "Blow"]]);
});

test("part of a stack joins no attuned, enchanted or other stack of its name, and an attuned stack is not split", async t => {
  const {creature, send} = table(t);
  const stone = (id, more={}) => ({...arrows(2), id, name: "Stone", ...more});
  const [ana, bo] = [creature("Ana", "ana", {items: [stone("mine"), stone("bound", {system: {quantity: 2, attunement: "attuned"}})]}), creature("Bo", "bo", {items: [
    stone("a", {system: {quantity: 1, attunement: "attuned"}}), stone("b", {effects: [{flags: {wildpath: {enchantment: {}}}}]}), stone("c", {flags: {wildpath: {source: {id: "other"}}}}),
    stone("d", {system: {quantity: 2, identified: false}}), stone("e", {flags: {wildpath: {restsLeft: 1}}})]})];
  const give = itemId => send("ana", {op: "give", from: ana.uuid, to: bo.uuid, itemId, quantity: 1});
  assert.equal((await give("bound")).reason, "WholeStack");
  assert.deepEqual(await give("mine"), {ok: true});
  assert.deepEqual(names(bo), ["Stone 1", "Stone 2", "Stone 2", "Stone 2", "Stone 2", "Stone 1"], "nor one not identified, nor one that will vanish");
});

test("a whole Item moves; declined, unanswered, too far, another's or not enough changes nothing", async t => {
  const {creature, scene, answers, send, asked} = table(t);
  const [ana, bo] = [creature("Ana", "ana", {items: [potion, {id: "bite", name: "Bite", type: "action", system: {definition: {}}}], currency: {gp: 5}}), creature("Bo", "bo")];
  const give = {op: "give", from: ana.uuid, to: bo.uuid, itemId: "potion"};
  const reason = async (user, data) => (await send(user, {...give, ...data})).reason;
  answers(async () => ({ok: false}));
  assert.equal(await reason("ana"), "Declined");
  answers(async () => { throw new Error("timed out"); });
  assert.equal(await reason("ana"), "Declined");
  asked.length = 0;
  assert.equal(await reason("bo"), "NotYours", "nobody gives what is another's");
  assert.equal(await reason("ana", {itemId: "bite"}), "Gone", "a bite is no object");
  for ( const coins of [{gp: 6}, {gp: -1}, {gp: 0.5}] ) assert.ok(await reason("ana", {itemId: null, coins}), JSON.stringify(coins));
  scene.tokens[1].x = 200;
  assert.equal(await reason("ana"), "TooFar");
  scene.tokens[1].x = 100;
  ana.statuses.add("unconscious");
  assert.equal(await reason("ana"), "CannotAct");
  ana.statuses.clear();
  assert.equal(asked.length, 0, "refused before anyone is asked");
  assert.deepEqual([names(ana), names(bo), ana.system.currency.gp], [["Potion", "Bite"], [], 5]);
  // Gone while its receiver thought about it.
  answers(async () => { await ana.items.get("potion").delete(); return {ok: true}; });
  assert.equal(await reason("ana"), "Gone");
  assert.deepEqual(names(bo), []);
});

test("worn armor given in a fight arrives stowed, outside one as it was", async t => {
  const {creature, send} = table(t);
  const armor = id => ({id, name: id, type: "gear", system: {quantity: 1, armor: "heavy", active: true}});
  const [ana, bo] = [creature("Ana", "ana", {items: [armor("plate"), armor("chain")]}), creature("Bo", "bo")];
  const give = itemId => send("ana", {op: "give", from: ana.uuid, to: bo.uuid, itemId});
  await give("plate");
  globalThis.game.combats = [{started: true, combatants: [{actor: bo}], combatant: {actor: bo}}];
  await give("chain");
  assert.deepEqual(bo.items.map(item => item.system.active), [true, false]);
});

test("in a fight a worn Shield costs its giver's Action on their own turn, and worn body armor stays; stowed, they go free", async t => {
  const {creature, asked, send} = table(t);
  const piece = (id, armor, active=true) => ({id, name: id, type: "gear", system: {quantity: 1, armor, active}});
  const [ana, bo] = [creature("Ana", "ana", {items: [piece("shield", "shield"), piece("plate", "heavy"), piece("spare", "shield", false)]}), creature("Bo", "bo")];
  let action = 1;
  Object.assign(ana, {canAfford: costs => action >= costs.action, spendResource: async (_id, amount) => (action >= amount) && ((action -= amount), true)});
  const give = async (itemId, user="ana") => (await send(user, {op: "give", from: ana.uuid, to: bo.uuid, itemId})).reason;
  const turn = actor => { globalThis.game.combats = [{started: true, combatants: [{actor: ana}, {actor: bo}], combatant: {actor}}]; };
  turn(bo);
  assert.deepEqual([await give("shield"), await give("plate"), asked.length], ["ShieldAction", "ArmorInCombat", 0]);
  turn(ana);
  assert.equal(await give("spare"), undefined);
  assert.equal(action, 1);
  assert.equal(await give("shield"), undefined);
  assert.deepEqual([action, names(ana)], [0, ["plate 1"]]);
  assert.equal(await give("plate", "gm"), undefined, "a GM hands anything over");
});

test("with the receiver's player away the GM is asked; reach holds for one's own creature too", async t => {
  const {creature, users, asked, send} = table(t);
  const [ana, bo, pet] = [creature("Ana", "ana", {items: [potion]}), creature("Bo", "bo"), creature("Pet", "ana")];
  users[2].active = false;
  assert.deepEqual(await send("ana", {op: "give", from: ana.uuid, to: bo.uuid, itemId: "potion"}), {ok: true});
  assert.deepEqual([asked.map(([who]) => who), names(bo)], [["gm"], ["Potion"]]);
  ana.system.currency.gp = 1;
  assert.equal((await send("ana", {op: "give", from: ana.uuid, to: pet.uuid, coins: {gp: 1}})).reason, "TooFar");
});

test("a dead or opened creature near by is searched and its gear taken once; a living, hidden, far or a player's one is not", async t => {
  const {creature, scene, send, hand} = table(t, {columns: [0, 1, 1]});
  const ana = creature("Ana", "ana");
  const goblin = creature("Goblin", null, {type: "npc", statuses: ["dead"], items: [potion, arrows(3), {id: "bite", name: "Bite", type: "action", system: {definition: {}}}]});
  const bo = creature("Bo", "bo", {items: [potion], statuses: ["dead"]});
  const take = {op: "take", from: goblin.uuid, to: ana.uuid, itemIds: ["potion"]};
  assert.deepEqual((await send("ana", {...take, op: "search"})).items.map(item => [item.name, item.quantity]), [["Potion", 1], ["Arrows", 3]]);
  assert.equal((await send("ana", {...take, from: bo.uuid})).reason, "NotOpen", "a player's character is not looted");
  assert.equal((await send("bo", take)).reason, "NotYours");
  goblin.statuses.clear();
  assert.equal((await send("ana", take)).reason, "NotOpen");
  goblin.flags.wildpath = {openToTake: true};
  scene.tokens[1].hidden = true;
  assert.equal((await send("ana", take)).reason, "TooFar", "nothing tells a player of a hidden one");
  scene.tokens[1].hidden = false;
  assert.deepEqual(await Promise.all([send("ana", take), send("ana", take)]), [{ok: true}, {ok: false, reason: "Gone"}]);
  assert.deepEqual([names(ana), names(goblin)], [["Potion"], ["Arrows 3", "Bite"]]);
  assert.deepEqual(objectsOf(goblin).map(item => item.name), ["Arrows"]);
  goblin.flags.wildpath.lock = {pickDC: 15};
  const arrow = {...take, itemIds: ["arrows"]};
  assert.equal((await send("ana", arrow)).reason, "NotOpen", "its lock keeps what the GM lets them take");
  goblin.flags.wildpath.lock.open = true;
  assert.deepEqual(await send("ana", {...arrow, op: "search"}).then(({ok}) => ok), true);
  assert.deepEqual(await hand.handleConsent({}, {user: {id: "bo"}}), {ok: false}, "only the GM's client may ask");
});

test("what is harvested is listed once its creature is dead, and taken by a check rolled once for all it takes", async t => {
  const {creature, send, posts} = table(t);
  const piece = (id, harvest) => ({id, name: id, type: "gear", system: {quantity: 1, harvest}});
  const check = {skill: "nature", dc: 12};
  const [ana, beast] = [creature("Ana", "ana"), creature("Beast", null, {type: "npc", items: [piece("Gland", check), piece("Heart", {...check, dc: 18}), piece("Horn", {ability: "might", dc: 5}), arrows(3)]})];
  const rolls = [], totals = [14, 9];
  ana.rollTest = async options => { rolls.push(options.skill ?? options.ability); const total = totals.shift(); return (total == null) ? null : {total}; };
  const take = itemIds => send("ana", {op: "take", from: beast.uuid, to: ana.uuid, itemIds});
  beast.flags.wildpath = {openToTake: true};
  assert.deepEqual(objectsOf(beast).map(item => item.name), ["Arrows"], "part of it while it lives");
  assert.equal((await take(["Gland"])).reason, "Gone");
  beast.statuses.add("dead");
  const {items} = await send("ana", {op: "search", from: beast.uuid, to: ana.uuid});
  assert.deepEqual(items.map(item => item.check ?? null), [{skill: "nature"}, {skill: "nature"}, {ability: "might"}, null], "its DC is not told");
  assert.deepEqual(await Promise.all([take(["Gland", "Heart", "Horn"]), take(["Gland"])]), [{ok: true}, {ok: false, reason: "Harvesting"}]);
  assert.deepEqual([rolls, names(ana), names(beast)], [["nature", "might"], ["Gland 1", "Horn 1"], ["Arrows 3"]], "the Heart is ruined");
  assert.deepEqual(posts, ["Ana|Beast|Gland, Horn", "Ana|Beast|Heart"]);
  const chest = creature("Chest", null, {type: "npc", items: ana.items.map(item => item.toObject())});
  assert.deepEqual(objectsOf(chest).map(item => item.name), ["Gland", "Horn"], "harvested, it is an object like any other");
  beast.createEmbeddedDocuments("Item", [piece("Tail", check)]);
  assert.equal((await take(["Tail"])).reason, "NotRolled");
  assert.deepEqual(names(beast), ["Arrows 3", "Tail 1"]);
});

test("a dead creature's special weapon, an Action without a price, is not looted unless the GM opened it", async t => {
  const {creature, send} = table(t);
  const weapon = {type: "action", system: {definition: {attack: {weapon: {category: "martial"}}}}};
  const ana = creature("Ana", "ana");
  const giant = creature("Giant", null, {type: "npc", statuses: ["dead"], items: [{...weapon, id: "axe", name: "Frost Axe"},
    {...weapon, id: "sword", name: "Longsword", flags: {wildpath: {price: 15}}}, arrows(3)]});
  const take = {op: "take", from: giant.uuid, to: ana.uuid, itemIds: ["axe"]};
  const listed = async () => (await send("ana", {...take, op: "search"})).items.map(item => item.name);
  assert.deepEqual(await listed(), ["Longsword", "Arrows"]);
  assert.equal((await send("ana", take)).reason, "Gone");
  giant.flags.wildpath = {openToTake: true};
  assert.deepEqual(await listed(), ["Frost Axe", "Longsword", "Arrows"]);
  assert.deepEqual(await send("ana", take), {ok: true});
  assert.deepEqual(names(ana), ["Frost Axe"]);
});

test("a weapon without a price, made by hand, is found in a broken chest", async t => {
  const {creature, send} = table(t);
  const ana = creature("Ana", "ana");
  const chest = creature("Chest", null, {type: "npc", statuses: ["dead"], items: [{id: "sword", name: "Heirloom", type: "action",
    system: {definition: {attack: {weapon: {category: "martial"}}}}}]});
  chest.system.details = {type: "object"};
  const take = {op: "take", from: chest.uuid, to: ana.uuid, itemIds: ["sword"]};
  assert.deepEqual((await send("ana", {...take, op: "search"})).items.map(item => item.name), ["Heirloom"]);
  assert.deepEqual(await send("ana", take), {ok: true});
  assert.deepEqual(names(ana), ["Heirloom"]);
});

test("a double click searches a dead creature whose sheet its player may not open", t => {
  restoreGlobals(t, ["game", "CONFIG", "Hooks"]);
  globalThis.CONFIG = {specialStatusEffects: {DEFEATED: "dead"}};
  globalThis.Hooks = {on() {}};
  globalThis.game = {user: {id: "ana"}, activeTool: "select"};
  const config = {Token: {objectClass: class { _canView() { return false; } }}};
  registerClickAttack(config);
  const token = new config.Token.objectClass();
  token.document = {hidden: false, actor: {hasPlayerOwner: false, statuses: new Set(["dead"]), testUserPermission: () => false}};
  const press = {type: "pointerdown", button: 0};
  assert.equal(token._canView({}, press), true);
  token.document.hidden = true;
  assert.equal(token._canView({}, press), false);
  token.document = {...token.document, hidden: false, actor: {...token.document.actor, statuses: new Set()}};
  assert.equal(token._canView({}, press), false, "nor a living one");
});

test("what holds itself to its giver is not given away by a player, whose receiver is not asked; the GM hands it over", async t => {
  const {creature, asked, send} = table(t);
  const helm = {id: "helm", name: "Helm", type: "gear", system: {quantity: 1, active: true, attunement: "attuned",
    ruleElements: [{schemaVersion: 1, id: "hold", type: "Unremovable", data: {tags: ["curse"]}}]}};
  const [ana, bo] = [creature("Ana", "ana", {items: [helm]}), creature("Bo", "bo")];
  const data = {op: "give", from: ana.uuid, to: bo.uuid, itemId: "helm"};
  assert.deepEqual([await send("ana", data), asked.length, names(ana)], [{ok: false, reason: "Unremovable"}, 0, ["Helm 1"]]);
  assert.deepEqual([await send("gm", data), names(bo)], [{ok: true}, ["Helm 1"]]);
});
