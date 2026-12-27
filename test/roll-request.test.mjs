import {test} from "node:test";
import assert from "node:assert/strict";
import {onRender, outcomeOf, recordResult, registerRollRequests, requestRolls, resultFrom} from "../module/applications/roll-request.mjs";

const ENTRIES = [{id: "r0", actorUuid: "Actor.ana", name: "Ana", player: true}, {id: "r1", actorUuid: "Actor.orc", name: "Orc", player: false}];
const perception = {test: {skill: "perception"}, entries: ENTRIES};
const rolled = (actorUuid, total, more={}, message={}) => ({author: {id: "ana"}, whisper: [],
  flags: {wildpath: {rollTest: {actorUuid, skill: "perception", ability: null, save: null, rerolled: false, request: "m0", total, ...more}}}, ...message});

/** A table: `user` presses, its messages hold what is created, Ana's player owns Ana. */
function table(user={id: "gm", isGM: true}) {
  const messages = [];
  const set = (target, change) => { for ( const [path, value] of Object.entries(change) ) {
    const keys = path.split("."); const last = keys.pop();
    keys.reduce((at, key) => (at[key] ??= {}), target)[last] = value;
  } };
  const actors = {"Actor.ana": {uuid: "Actor.ana", hasPlayerOwner: true, owners: ["ana", "gm"]}, "Actor.orc": {uuid: "Actor.orc", hasPlayerOwner: false, owners: ["gm"]}};
  const rolls = [];
  for ( const actor of Object.values(actors) ) Object.assign(actor, {isOwner: actor.owners.includes(user.id),
    testUserPermission: who => actor.owners.includes(who.id), rollTest: async options => { rolls.push([actor.uuid, options]); return {total: 12}; }});
  messages.contents = messages;
  messages.get = id => messages.find(each => each.id === id);
  const element = tag => ({tag, children: [], listeners: {}, append(node) { this.children.push(node); }, addEventListener(type, fn) { this.listeners[type] = fn; }});
  Object.assign(globalThis, {game: {user, users: {activeGM: {id: "gm"}}, messages, i18n: {localize: key => key, format: (key, data) => `${key}|${Object.values(data).join("|")}`}},
    CONFIG: {WILDPATH: {SKILLS: {perception: {label: "Perception", ability: "wits"}}, ABILITIES: {wits: {label: "Wits"}}}},
    foundry: {utils: {escapeHTML: text => text}}, document: {createElement: element}, fromUuidSync: uuid => actors[uuid] ?? null,
    ChatMessage: {create: async (data, options) => { const message = {id: `m${messages.length}`, author: {isGM: true}, options, ...structuredClone(data),
      async update(change) { set(this, change); }}; messages.push(message); return message; }}});
  const draw = message => { const box = element("div"); onRender(message, box); return box.children; };
  return {messages, actors, rolls, draw, creatures: Object.values(actors).map((actor, index) => ({actor, name: ENTRIES[index].name}))};
}

test("the public card never holds the DC; the GMs' own card does, and there is none without a DC", async () => {
  const {messages, creatures} = table();
  await requestRolls({test: {skill: "perception"}, dc: 17, creatures: [...creatures, creatures[0]]});
  assert.equal(messages.length, 2);
  assert.ok(!JSON.stringify([messages[0].content, messages[0].flags]).includes("17"));
  assert.deepEqual([messages[0].options.messageMode, messages[1].options.messageMode, messages[1].flags.wildpath.rollRequestDc.dc], ["public", "gm", 17]);
  assert.deepEqual(messages[0].flags.wildpath.rollRequest.entries, ENTRIES, "each creature once");
  await requestRolls({test: {skill: "perception"}, creatures});
  assert.equal(messages.length, 3);
});

test("the GM sees each creature's Passive Perception while asking, not a vehicle's", async () => {
  table();
  const actor = (type, wits) => ({type, system: {abilities: {wits: {value: wits}}}});
  const tokens = [["Ana", actor("character", 14)], ["Cart", actor("vehicle", 10)], ["Orc", actor("npc", 8)]].map(([name, of]) => ({document: {name, actor: of}}));
  const hooks = {};
  let content = "";
  globalThis.Hooks = {on: (name, run) => { hooks[name] = run; }};
  globalThis.game.user.targets = new Set(tokens);
  globalThis.foundry.applications = {api: {DialogV2: {input: async data => { content = data.content; return null; }}}};
  registerRollRequests();
  const controls = {tokens: {tools: {}}};
  hooks.getSceneControlButtons(controls);
  await controls.tokens.tools.rollRequest.onChange();
  assert.ok(content.includes("WILDPATH.ROLLREQUEST.Passive|Ana 12, Orc 9"), content);
  delete globalThis.Hooks;
});

test("a creature's first roll counts, then only what changed it; another test or creature does not", () => {
  assert.deepEqual(resultFrom(rolled("Actor.ana", 14), perception), {id: "r0", result: {total: 14, hidden: false}});
  const done = {...perception, results: {r0: {total: 14}}};
  assert.equal(resultFrom(rolled("Actor.ana", 20), done), null, "a second roll");
  assert.equal(resultFrom(rolled("Actor.ana", 20, {rerolled: true}), done).result.total, 20, "a reroll");
  assert.deepEqual(resultFrom(rolled("Actor.ana", null, {rerolled: true, succeeded: true}), done).result, {succeeded: true, hidden: false});
  assert.equal(resultFrom(rolled("Actor.bo", 14), perception), null);
  assert.equal(resultFrom(rolled("Actor.ana", 14, {skill: "stealth"}), perception), null);
  assert.equal(resultFrom({flags: {}}, perception), null);
  assert.deepEqual([outcomeOf({total: 15}, 15), outcomeOf({total: 14}, 15), outcomeOf({succeeded: true}, 15), outcomeOf({hidden: true}, 15), outcomeOf(undefined, 15)],
    [true, false, true, null, null]);
});

test("the active GM records it on both cards, a private roll's total only on the GMs'; nobody else records", async () => {
  const {messages, creatures} = table();
  await requestRolls({test: {skill: "perception"}, dc: 10, creatures});
  assert.equal(await recordResult(rolled("Actor.ana", 14, {}, {whisper: ["gm"]}), globalThis.game), true);
  assert.deepEqual(messages[0].flags.wildpath.rollRequest.results.r0, {hidden: true});
  assert.equal(messages[1].flags.wildpath.rollRequestDc.results.r0.total, 14);
  assert.equal(await recordResult(rolled("Actor.orc", 14), globalThis.game), false, "its author owns no Orc");
  globalThis.game.user = {id: "ana", isGM: false};
  assert.equal(await recordResult(rolled("Actor.ana", 14, {rerolled: true}), globalThis.game), false);
});

test("a test its rules decide is judged so, whatever it rolled; an ally's later success still wins", () => {
  const judged = more => resultFrom(rolled("Actor.ana", 18, more), perception).result;
  assert.equal(outcomeOf(judged({forced: "automatic-failure"}), 12), false, "a Paralyzed creature's 18");
  assert.equal(outcomeOf(judged({forced: "automatic-success"}), 30), true);
  assert.equal(outcomeOf(judged({forced: "automatic-failure", succeeded: true}), 12), true);
});

test("an ally's reroll is recorded when the GM let that ally use it on the roll, and no one else's", async () => {
  const {messages, creatures} = table();
  await requestRolls({test: {skill: "perception"}, dc: 10, creatures});
  messages.push(rolled("Actor.ana", 1, {rerolled: true, rerolledBy: "bo"}));
  const again = author => recordResult(rolled("Actor.ana", 15, {rerolled: true}, {author: {id: author}}), globalThis.game);
  assert.equal(await again("eve"), false);
  assert.equal(await again("bo"), true);
  assert.equal(messages[0].flags.wildpath.rollRequest.results.r0.total, 15);
});

test("a player gets a button for its own creature and never sees one no player owns", async () => {
  const {messages, creatures, draw, rolls} = table({id: "ana", isGM: false});
  await requestRolls({test: {skill: "perception"}, dc: 10, creatures});
  const [list] = draw(messages[0]);
  assert.equal(list.children.length, 1);
  const button = list.children[0].children[0];
  await Promise.all([button.listeners.click(), button.listeners.click()]);
  assert.deepEqual(rolls, [["Actor.ana", {skill: "perception", request: "m0"}]], "pressed twice, rolled once");
  assert.deepEqual(draw(messages[1]), [], "the GMs' card");
  const foreign = table({id: "bo", isGM: false});
  await requestRolls({test: {skill: "perception"}, creatures: foreign.creatures});
  assert.match(foreign.draw(foreign.messages[0])[0].children[0].textContent, /Waiting/);
});

test("the GMs' card says who succeeds and how many", async () => {
  const {messages, creatures, draw} = table();
  await requestRolls({test: {skill: "perception"}, dc: 10, creatures});
  await recordResult(rolled("Actor.ana", 14), globalThis.game);
  await recordResult(rolled("Actor.orc", 9, {}, {author: {id: "gm"}}), globalThis.game);
  const [list, tally] = draw(messages[1]);
  assert.deepEqual(list.children.map(row => row.textContent.split("|")[0].split(".").at(-1)), ["RowSuccess", "RowFailure"]);
  assert.match(tally.textContent, /Tally\|1\|2/);
});
