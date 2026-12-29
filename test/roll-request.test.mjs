import {test} from "node:test";
import assert from "node:assert/strict";
import {applyOutcome, judgeRequest, onRender, outcomeOf, outcomesDue, recordResult, registerRollRequests, requestFromAnswer, requestRolls, resultFrom} from "../module/applications/roll-request.mjs";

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
  const element = tag => ({tag, children: [], listeners: {}, append(node) { this.children.push(node); }, setAttribute() {}, addEventListener(type, fn) { this.listeners[type] = fn; }});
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
  const moved = [];
  globalThis.foundry.applications = {api: {DialogV2: {input: async data => {
    content = data.content;
    // Opening the folded section grows the dialog, which moves up to keep its button on the screen.
    data.render(null, {position: {top: 200}, setPosition: position => moved.push(position), element: {addEventListener: (_type, run) => run()}});
    return null;
  }}}};
  registerRollRequests();
  const controls = {tokens: {tools: {}}};
  hooks.getSceneControlButtons(controls);
  await controls.tokens.tools.rollRequest.onChange();
  assert.ok(content.includes("WILDPATH.ROLLREQUEST.Passive|Ana 12, Orc 9"), content);
  assert.deepEqual(moved, [{top: 200}]);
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

const four = ["a", "b", "c", "d"].map(id => ({id, actorUuid: `Actor.${id}`, name: id.toUpperCase(), player: true}));
const check = (group, totals, more={}) => ({test: {skill: "perception"}, entries: four, dc: 15, group,
  results: Object.fromEntries(Object.entries(totals).map(([id, total]) => [id, (typeof total === "object") ? total : {total}])), ...more});

test("a group check: half of the rolls, the average, or successes before failures", () => {
  const verdict = card => { const {complete, success, value} = judgeRequest(card); return [complete, success, value]; };
  assert.deepEqual(verdict(check({mode: "majority"}, {a: 15, b: 20, c: 3, d: 1})), [true, true, 1]);
  assert.deepEqual(verdict(check({mode: "majority"}, {a: 15, b: 2, c: 3, d: 1})), [true, false, 0]);
  assert.equal(judgeRequest(check({mode: "majority"}, {a: 15, b: 20})).complete, false, "two have not rolled");
  assert.deepEqual(verdict(check({mode: "average"}, {a: 25, b: 20, c: 10, d: 6})), [true, true, 15], "15.25, rounded down");
  assert.deepEqual(verdict(check({mode: "average"}, {a: 25, b: 20, c: 10, d: 4})), [true, false, 14]);
  assert.deepEqual(verdict(check({mode: "average"}, {a: {succeeded: true}, b: {total: 30, failed: true}, c: 15, d: 15})), [true, false, 14],
    "a sure success counts as the DC, a sure failure as 1 below it");
  const running = {mode: "running", successes: 2, failures: 2};
  assert.deepEqual(verdict(check(running, {a: 15, b: 3}, {rounds: 3})), [false, false, 1]);
  assert.deepEqual(verdict(check(running, {a: 15, b: 3, "a-2": 16}, {rounds: 3})), [true, true, 2]);
  assert.deepEqual(verdict(check(running, {a: 15, b: 3, "a-2": 1}, {rounds: 3})), [true, false, 1]);
  // Two of three rounds, by the average.
  const rounds = {}; for ( const id of ["a", "b", "c", "d"] ) Object.assign(rounds, {[id]: 16, [`${id}-2`]: 2, [`${id}-3`]: 15});
  assert.deepEqual(verdict(check({mode: "average"}, rounds, {rounds: 3})), [true, true, 2]);
});

test("a helper rolls nothing and adds its bonus to the others of its round", () => {
  const card = check({mode: "average"}, {a: {helped: true}, b: 13, c: 13, d: 13}, {help: 2});
  assert.deepEqual([judgeRequest(card).value, judgeRequest(card).success], [15, true]);
  assert.equal(judgeRequest({...card, help: 1}).success, false);
});

test("the outcome row reached names who its Action is for", () => {
  const due = card => outcomesDue(card).map(({index, ids}) => [index, ids.join("")]);
  const outcomes = [{min: 0, uuid: "Item.bad", to: "all"}, {min: 14, uuid: "Item.normal", to: "failed"}, {min: 20, to: "all"}];
  const average = totals => check({mode: "average"}, totals, {outcomes});
  assert.deepEqual(due(average({a: 2, b: 2, c: 2, d: 2})), [[0, "abcd"]]);
  assert.deepEqual(due(average({a: 20, b: 20, c: 14, d: 3})), [[1, "cd"]]);
  assert.deepEqual(due(average({a: 20, b: 20, c: 20, d: 20})), [], "its row has no Action");
  assert.deepEqual(due(average({a: 2, b: 2, c: 2})), [], "not until every roll is in");
  // Each alone, by its own successes in two rolls.
  const alone = check(null, {a: 15, "a-2": 15, b: 15, "b-2": 1, c: 1, "c-2": 1, d: 1, "d-2": 1}, {rounds: 2,
    outcomes: [{min: 0, uuid: "Item.worst", to: "all"}, {min: 1, uuid: "Item.some", to: "all"}, {min: 2, to: "all"}]});
  assert.deepEqual(due(alone), [[0, "cd"], [1, "b"]]);
});

test("each creature picks a test for each round, rolls once in it, and a decided running count takes no more", async () => {
  const {messages, creatures, draw, rolls} = table();
  await requestRolls({test: {skill: "perception"}, tests: [{ability: "wits"}, {skill: "perception"}], dc: 10, help: 1,
    group: {mode: "running", successes: 1, failures: 2}, creatures});
  const [card, judged] = messages.map(each => each.flags.wildpath.rollRequest ?? each.flags.wildpath.rollRequestDc);
  assert.deepEqual([card.tests, card.rounds, card.group, judged.group.mode], [[{skill: "perception"}, {ability: "wits"}], 2, undefined, "running"],
    "the public card does not say how it is judged");
  const [select, roll, help] = draw(messages[0])[0].children[0].children;
  select.value = "1";
  await roll.listeners.click();
  assert.deepEqual(rolls, [["Actor.ana", {ability: "wits", request: "m0"}]]);
  await help.listeners.click();
  assert.deepEqual(messages.at(-1).flags.wildpath.rollHelp, {actorUuid: "Actor.ana", request: "m0"});
  const wits = (total, request, more={}) => rolled("Actor.ana", total, {skill: null, ability: "wits", request, ...more});
  const record = message => recordResult(message, globalThis.game);
  assert.equal(await record(wits(4, "m0")), true);
  assert.deepEqual(card.results.r0, {total: 4, hidden: false, test: {ability: "wits"}});
  assert.equal(await record(wits(19, "m0")), false, "that round is rolled");
  assert.equal(await record(wits(19, "m0:3")), false, "no third round");
  assert.equal(await record({author: {id: "gm"}, flags: {wildpath: {rollHelp: {actorUuid: "Actor.orc", request: "m0"}}}}), true);
  assert.deepEqual(card.results.r1, {helped: true});
  assert.equal(await record({author: {id: "ana"}, flags: {wildpath: {rollHelp: {actorUuid: "Actor.orc", request: "m0:2"}}}}), false, "not its creature");
  assert.equal(await record(wits(12, "m0:2")), true);
  assert.equal(card.done, true);
  assert.equal(await record(rolled("Actor.orc", 20, {request: "m0:2"}, {author: {id: "gm"}})), false, "decided");
  assert.equal(await record(wits(3, "m0:2", {rerolled: true})), true);
  assert.equal(card.done, true, "two failures now");
});

test("two rolls at once are judged one after the other: the first to decide a running count ends it", async () => {
  const {messages, creatures} = table();
  await requestRolls({test: {skill: "perception"}, dc: 10, group: {mode: "running", successes: 1, failures: 1}, creatures});
  // The server answers a write only later.
  for ( const message of [...messages] ) {
    const {update} = message;
    message.update = async change => { await new Promise(resolve => setTimeout(resolve, 5)); await update.call(message, change); };
  }
  assert.deepEqual(await Promise.all([recordResult(rolled("Actor.ana", 3), globalThis.game),
    recordResult(rolled("Actor.orc", 18, {}, {author: {id: "gm"}}), globalThis.game)]), [true, false]);
  assert.equal(judgeRequest(messages[1].flags.wildpath.rollRequestDc).success, false);
});

test("a creature only GMs are shown is not named to players when it helps", async () => {
  const {messages, creatures, draw} = table();
  await requestRolls({test: {skill: "perception"}, dc: 10, help: 2, creatures});
  for ( const row of draw(messages[0])[0].children ) await row.children[1].listeners.click();
  assert.deepEqual(messages.slice(2).map(each => [each.flags.wildpath.rollHelp.actorUuid, each.options.messageMode]), [["Actor.ana", "public"], ["Actor.orc", "gm"]]);
});

test("the active GM applies an outcome once, on the Tokens of those it is for", async () => {
  const {messages, actors, creatures, draw} = table();
  const ran = [];
  const warned = [];
  Object.assign(globalThis, {ui: {notifications: {warn: text => warned.push(text)}}});
  globalThis.game.wildpath = {dealDamage: async data => { ran.push(data); return {ok: true}; }};
  actors["Actor.orc"].getDependentTokens = () => [{uuid: "Scene.s.Token.orc"}];
  await requestRolls({test: {skill: "perception"}, dc: 10, creatures, outcomes: [{min: 0, uuid: "Item.sand", name: "Sand", to: "failed"}]});
  assert.ok(!JSON.stringify(messages[0]).includes("Sand"), "players are not told what follows");
  await recordResult(rolled("Actor.ana", 3), globalThis.game);
  assert.equal(draw(messages[1]).length, 2, "no button before every roll is in");
  await recordResult(rolled("Actor.orc", 4, {}, {author: {id: "gm"}}), globalThis.game);
  // The server answers a write only later.
  const {update} = messages[1];
  messages[1].update = async change => { await new Promise(resolve => setTimeout(resolve, 5)); await update.call(messages[1], change); };
  const button = draw(messages[1])[2];
  assert.match(button.textContent, /Apply\|Sand\|Ana, Orc/);
  await Promise.all([button.listeners.click(), button.listeners.click()]);
  assert.deepEqual(ran, [{actionUuid: "Item.sand", tokenUuids: ["Scene.s.Token.orc"]}]);
  assert.match(warned.join(), /NoToken\|Ana/);
  assert.equal(draw(messages[1])[2].disabled, true);
  globalThis.game.user = {id: "gm2", isGM: true};
  assert.equal(draw(messages[1]).length, 2, "another GM has no button");
  assert.equal(await applyOutcome(messages[1], 0, globalThis.game), false);
});

test("the dialog's answer: a plain one asks as before, a group needs a DC, an outcome an Action", async () => {
  const items = {"Item.sand": {name: "Sand", system: {getActionDefinition: () => ({ok: true})}}, "Item.rope": {name: "Rope", system: {}}};
  const read = answer => requestFromAnswer({test: "skill:perception", rounds: 1, help: 0, group: "each", successes: 6, failures: 3, ...answer}, uuid => items[uuid] ?? null);
  assert.deepEqual(await read({dc: null, min0: null, action0: null, to0: "failed"}),
    {test: {skill: "perception"}, tests: [], dc: null, rounds: 1, help: 0, group: null, outcomes: []});
  assert.deepEqual(await read({group: "majority"}), {problem: "NeedsDC"});
  assert.deepEqual(await read({dc: 12, action0: "Item.rope"}), {problem: "NotAnAction"});
  const full = await read({dc: 12, tests: ["save:wits"], group: "running", action1: "Item.sand", to1: "all", min2: 14});
  assert.deepEqual([full.tests, full.group, full.outcomes], [[{save: "wits"}], {mode: "running", successes: 6, failures: 3},
    [{min: 0, to: "all", uuid: "Item.sand", name: "Sand"}, {min: 14, to: "all"}]]);
});
