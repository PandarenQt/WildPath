import {test} from "node:test";
import assert from "node:assert/strict";
import {actionDefinitionFromItem} from "../module/helpers/action-definitions.mjs";
import {createFoundryForcedTurns} from "../module/adapters/foundry-v14-forced-turns.mjs";
import {FakeSquareGrid} from "./fixtures/foundry-grids.mjs";
import {setGlobals} from "./fixtures/restore-globals.mjs";

const RESOURCES = () => ({action: {value: 1, max: 1}, bonus: {value: 1, max: 1}, reaction: {value: 1, max: 1}, movement: {value: 30, max: 30}});
const blade = {id: "blade", uuid: "Actor.brute.Item.blade", type: "action", name: "Blade", system: {definition: {schemaVersion: 1, id: "action:blade",
  label: "Blade", costs: {allOf: [{capability: "action", amount: 1}]}, targeting: {type: "single", required: true, count: 1},
  range: {type: "reach", distance: {value: 5, unit: "ft"}}, attack: {type: "melee", statistic: "weapon", defenseKey: "ac"},
  damage: [{id: "d", expression: {type: "constant", value: 3}, damageType: "slashing", provenance: "weapon-base"}]}}};

/**
 * A brute on its turn at column 0 with `data` as its Compel, given by the witch, and the others at their columns; `answer` is
 * the GM's. What it did, in order: moves as columns walked, attacks as their target, and what was told.
 */
async function turn(t, data, {others={witch: 4}, answer=true, gm=true, lands=false, own=[], statuses=[], hidden=[], wall=null, before, dice=1}={}) {
  const did = [], modes = [], told = [], notices = [], asked = [];
  const scene = {id: "scene", tokenVision: false, grid: new FakeSquareGrid({size: 100}), dimensions: {size: 100, distance: 5}, tokens: [],
    walls: (wall == null) ? [] : [{c: [wall * 100, -5000, wall * 100, 5000], move: 20, sight: 0, light: 0, sound: 0, dir: 0, door: 0, ds: 0, threshold: {}}]};
  const place = (id, column, items=[]) => {
    const actor = {id, uuid: `Actor.${id}`, documentName: "Actor", name: id, type: "npc", items: Object.assign([...items], {get: key => items.find(item => item.id === key)}),
      effects: [], statuses: new Set(), system: {resources: RESOURCES(), speeds: {walk: 30}}};
    const token = {id, uuid: `Scene.scene.Token.${id}`, name: id, actor, parent: scene, x: column * 100, y: 0, width: 1, height: 1, elevation: 0, hidden: hidden.includes(id), movementAction: "walk",
      get _source() { return {x: this.x, y: this.y, elevation: 0}; },
      toObject() { return {...this._source, width: 1, height: 1}; },
      getCenterPoint(at=this) { return {x: at.x + 50, y: at.y + 50}; },
      getSnappedPosition: at => ({x: Math.round(at.x / 100) * 100, y: Math.round(at.y / 100) * 100}),
      getOccupiedGridSpaceOffsets(at=this) { return [{i: at.x / 100, j: at.y / 100}]; },
      async move(path, options) {
        modes.push(...new Set(path.map(({action}) => action)));
        did.push([options.method, ...path.map(({x}) => x / 100)]);
        Object.assign(this, {x: path.at(-1).x, y: path.at(-1).y});
        return true;
      }};
    actor.getDependentTokens = () => [token];
    scene.tokens.push(token);
    return token;
  };
  scene.tokens.get = id => scene.tokens.find(token => token.id === id);
  const brute = place("brute", 0, [blade]);
  brute.actor.statuses = new Set(statuses);
  brute.actor.effects = [{id: "rage", name: "Red Haze", statuses: new Set(), system: {ruleElements: [{schemaVersion: 1, id: "c", type: "Compel", data}]},
    flags: {wildpath: {conditionEffect: {sourceRef: "Actor.witch"}}}, parent: brute.actor}, ...own];
  for ( const [id, column] of Object.entries(others) ) place(id, column);
  const combatants = scene.tokens.map(token => ({id: token.id, tokenId: token.id, sceneId: "scene", actor: token.actor, token}));
  const combat = {id: "c", started: true, round: 2, turn: 0, scene, combatants, combatant: combatants[0]};
  const game = {user: {id: "gm", isGM: true}, users: {activeGM: {id: gm ? "gm" : "another"}}, combats: [combat], combat,
    wildpath: {requestRoll: async () => ({total: dice, raw: {foundryRoll: {}}})}, settings: {get: () => undefined}, i18n: {localize: key => key, format: (key, values) => `${key} ${JSON.stringify(values)}`}};
  setGlobals(t, {game, ui: {notifications: {warn: text => notices.push(text.split(" ")[0])}}, fromUuidSync: uuid => scene.tokens.map(({actor}) => actor).find(actor => actor.uuid === uuid) ?? null,
    foundry: {utils: {escapeHTML: text => text, randomID: () => "roll"}, dice: {Roll: {fromData: data => data}}},
    ChatMessage: {getSpeaker: ({token}) => token.id, create: async (message, options) => told.push([message.content, options.messageMode ?? "public"])}});
  const turns = createFoundryForcedTurns({game, logger: {warn: () => {}}, coordinator: {runActionIntent: async intent => {
    did.push([intent.actionRef, intent.targetRefs[0].tokenId]);
    return {ok: true};
  }}, use: async (token, action) => {
    did.push([action.system.definition.id, ...action.system.definition.costs.allOf.map(cost => cost.capability)]);
    // What Dash, standing up and Ready's move do to its movement.
    const {resources, speeds} = token.actor.system;
    if ( action.system.definition.id === "common:dash" ) {
      resources.movement = {value: 60, max: 60};
      speeds.walk = 60;
    } else if ( action.system.definition.id === "common:stand" ) {
      resources.movement.value -= 15;
      token.actor.statuses.delete("prone");
    }
    else token.actor.getStatistic = domain => (domain === "movement.free") ? {applied: [{domains: ["movement.free"], value: 30}]} : null;
  }, repeatSaves: async (actor, token, ids) => did.push(["saves", ...ids]), ask: async question => { asked.push(question); before?.({combat, brute}); return answer; }});
  if ( lands ) await turns.onEffectCreated(brute.actor.effects[0]);
  else await turns.onTurnStart({combatant: combatants[0]});
  return {did, modes, told, notices, asked, brute};
}

test("a forced turn moves its creature to the best place in reach, then makes one attack paid as its own", async t => {
  const {did, told, asked} = await turn(t, {move: "toward", attack: "nearest", forced: true});
  assert.deepEqual(did, [["dragging", 1, 2, 3], ["Actor.brute.Item.blade", "witch"]]);
  assert.deepEqual(asked, [{effect: "Red Haze", name: "brute", move: "toward", attack: "nearest"}]);
  assert.equal(told.length, 1);
  assert.match(told[0][0], /Told .*Red Haze.*brute/);
  assert.doesNotMatch(told[0][0], /witch/, "never whom it is measured from");
});

test("it flees no farther than its movement left, and an unforced Compel does nothing by itself", async t => {
  const {did} = await turn(t, {move: "away", forced: true});
  assert.deepEqual(did.map(path => [path.length, path.at(-1) < 0]), [[7, true]], "six fields, 30 feet");
  assert.deepEqual((await turn(t, {move: "away"})).asked, []);
});

test("a fast creature uses all its movement, its Token read a few times and not once a place", async t => {
  let reads = 0;
  const {did} = await turn(t, {move: "away", forced: true}, {before: ({brute}) => {
    brute.actor.system.resources.movement = {value: 120, max: 120};
    brute.actor.system.speeds.walk = 120;
    const read = brute.toObject;
    brute.toObject = function(...args) { reads += 1; return read.apply(this, args); };
  }});
  assert.equal(did[0].length, 25, "24 fields, 120 feet");
  assert.ok(reads < 20, `read ${reads} times`);
});

test("a move still being drawn counts as made", async t => {
  const {notices, brute} = await turn(t, {move: "away", forced: true}, {before: ({brute}) => {
    // As in Foundry: the Token's own x follows its animation, what is stored is there at once.
    let stored = {x: brute.x, y: 0, elevation: 0};
    Object.defineProperty(brute, "_source", {get: () => stored});
    brute.move = async path => { stored = {...stored, x: path.at(-1).x}; return true; };
  }});
  assert.deepEqual([notices, brute.x, brute._source.x < 0], [[], 0, true]);
});

test("it never flees off the map", async t => {
  const sceneRect = {contains: x => (x >= -200) && (x < 2000)};
  const {did, brute} = await turn(t, {move: "away", forced: true}, {before: ({brute}) => { brute.parent.dimensions.sceneRect = sceneRect; }});
  assert.deepEqual([did.length, brute.x >= -200], [1, true]);
});

test("without a move of its own it walks until its attack reaches; with nobody in reach the GM is told and nothing is spent", async t => {
  assert.deepEqual((await turn(t, {attack: "nearest", forced: true})).did, [["dragging", 1, 2, 3], ["Actor.brute.Item.blade", "witch"]]);
  const far = await turn(t, {attack: "nearest", forced: true}, {others: {witch: 12}});
  assert.deepEqual([far.did.filter(([what]) => what.startsWith("Actor")), far.notices], [[], ["WILDPATH.NOTICE.ForcedNoAttack"]]);
});

test("an anchored attack is on its anchor though another is nearer; a hidden creature is never picked", async t => {
  assert.deepEqual((await turn(t, {attack: "anchor", forced: true}, {others: {witch: 3, near: -1}})).did.at(-1), ["Actor.brute.Item.blade", "witch"]);
  assert.deepEqual((await turn(t, {attack: "nearest", forced: true}, {others: {witch: 3, near: -1}, hidden: ["near"]})).did.at(-1), ["Actor.brute.Item.blade", "witch"]);
});

test("the GM can stop it: skipped, or asked too late, nothing happens; only the active GM's client asks", async t => {
  const rule = {move: "toward", attack: "nearest", forced: true};
  const skipped = await turn(t, rule, {answer: false});
  assert.deepEqual([skipped.did, skipped.told], [[], []]);
  assert.deepEqual((await turn(t, rule, {before: ({combat}) => { combat.combatant = combat.combatants[1]; }})).did, [], "its turn passed");
  assert.deepEqual((await turn(t, rule, {before: ({brute}) => { brute.actor.effects = []; }})).did, [], "the effect ended");
  assert.deepEqual((await turn(t, rule, {gm: false})).asked, []);
  assert.equal((await turn(t, {move: "within", feet: 5, forced: true}, {statuses: ["charmed", "incapacitated"]})).did.length, 1, "one Incapacitated still moves (a Harpy's song)");
  for ( const status of ["dead", "stunned"] ) assert.deepEqual((await turn(t, rule, {statuses: [status]})).asked, [], status);
});

test("a hidden creature's forced turn is told to the GM alone", async t => {
  assert.deepEqual((await turn(t, {move: "toward", forced: true}, {hidden: ["brute"]})).told.map(([, mode]) => mode), ["gm"]);
});

test("a random direction is a die's, straight until a wall stops it or its movement ends", async t => {
  // 3 is right on a square's eight.
  assert.deepEqual((await turn(t, {move: "random", forced: true}, {others: {witch: -9}, dice: 3})).did, [["dragging", 6]]);
  assert.deepEqual((await turn(t, {move: "random", forced: true}, {others: {witch: -9}, dice: 3, wall: 3})).did, [["dragging", 2]]);
  assert.deepEqual((await turn(t, {attack: "random", forced: true}, {others: {witch: 1, near: -1}, dice: 2})).did, [["Actor.brute.Item.blade", "near"]], "a die among those in reach");
});

test("it Dashes before it flees, unless it has no action or nowhere to go", async t => {
  const rule = {move: "away", forced: true, dash: true};
  const {did, asked} = await turn(t, rule);
  assert.deepEqual([did[0], did[1].length, asked[0].dash], [["common:dash", "action"], 13, true], "twelve fields");
  const spent = await turn(t, rule, {before: ({brute}) => { brute.actor.system.resources.action.value = 0; }});
  assert.deepEqual(spent.did.map(([what, ...path]) => [what, path.length]), [["dragging", 6]]);
});

test("a reaction rule moves its creature at once for its Reaction, never as its turn starts; without one it stays", async t => {
  const rule = {move: "away", forced: true, reaction: true};
  const {did, asked} = await turn(t, rule, {lands: true});
  assert.deepEqual([did[0], did[1].length, asked[0].reaction], [["common:readymove", "reaction"], 7, true], "its Speed, not that and its own movement");
  assert.deepEqual((await turn(t, rule)).asked, []);
  assert.deepEqual((await turn(t, rule, {lands: true, answer: false})).did, []);
  assert.deepEqual((await turn(t, {move: "away", forced: true}, {lands: true})).asked, [], "one for its turns waits for them");
  assert.deepEqual((await turn(t, rule, {lands: true, statuses: ["incapacitated"]})).asked, []);
});

test("a heading sends it as far that way as it can go, then it repeats its giver's save", async t => {
  const charm = (id, sourceRef) => ({id, name: id, statuses: new Set(["charmed"]), system: {ruleElements: []}, flags: {wildpath: {conditionEffect: {sourceRef}}}});
  const rule = {heading: "west", forced: true, saves: "charmed"};
  const {did} = await turn(t, rule, {own: [charm("spell", "Actor.witch"), charm("other", "Actor.near")]});
  assert.deepEqual([did[0].at(-1), did[1]], [-6, ["saves", "spell"]]);
  assert.deepEqual((await turn(t, rule, {wall: 0})).did, [], "nowhere to go: no move, no save");
});

test("a Prone creature stands up before it flees; one that can't crawls, for a Reaction too", async t => {
  const prone = {id: "down", name: "Prone", statuses: new Set(["prone"]), system: {type: "prone", ruleElements: []}, flags: {}};
  const before = ({brute}) => { brute.actor.system.walkingSpeed = 30; };
  const {did} = await turn(t, {move: "away", forced: true, dash: true}, {statuses: ["prone"], own: [prone], before});
  assert.deepEqual(did.map(([what, ...path]) => [what, path.length]), [["common:dash", 1], ["common:stand", 1], ["dragging", 9]], "60 feet less half its Speed");
  const locked = {...prone, flags: {wildpath: {conditionEffect: {metadata: {locked: true}}}}};
  const crawled = await turn(t, {move: "away", forced: true}, {statuses: ["prone"], own: [locked], before});
  assert.deepEqual([crawled.did.map(path => path.length), crawled.modes], [[4], ["crawl"]], "each foot costs two");
  assert.deepEqual((await turn(t, {move: "away", forced: true, reaction: true}, {lands: true, statuses: ["prone"], own: [prone]})).did.map(path => path.length), [2, 4]);
});

test("with a Speed of 0 or no way out it spends nothing, its Reaction neither", async t => {
  const held = ({brute}) => { Object.assign(brute.actor.system, {speeds: {walk: 0}}); brute.actor.system.resources.movement = {value: 0, max: 0}; };
  for ( const [rule, options] of [[{move: "away", forced: true, reaction: true}, {lands: true}], [{move: "away", forced: true, dash: true}, {}]] ) {
    const {did, notices} = await turn(t, rule, {...options, before: held});
    assert.deepEqual([did, notices], [[], ["WILDPATH.NOTICE.ForcedNoMove"]]);
  }
  assert.deepEqual((await turn(t, {move: "toward", forced: true, reaction: true}, {lands: true, others: {witch: 1}})).did, [], "as near as it can be");
});

test("with a Multiattack it uses the first it can and makes all its attacks; out of reach it spends none", async t => {
  // Its Slam is the pool's or an Action's, as a converted stat block's is.
  const slam = structuredClone(blade);
  slam.system.definition.costs = {anyOf: [[{capability: "multiattack-slam", amount: 1}], [{capability: "action", amount: 1}]]};
  const multi = (id, amount, cost="action") => ({id, uuid: `Actor.brute.Item.${id}`, type: "action", name: id, system: {definition: {schemaVersion: 1,
    id: `action:${id}`, label: id, tags: ["multiattack"], costs: {allOf: [{capability: cost, amount: 1}]}, targeting: {type: "self"}, range: {type: "self"},
    restores: [{resourceId: "multiattack-slam", amount}]}}});
  const rule = {attack: "nearest", forced: true, multiattack: true};
  const berserk = async (data, others) => (await turn(t, data, {others, before: ({brute}) => {
    const items = [slam, multi("hasty", 3, "reaction"), multi("flurry", 2)];
    for ( const item of items ) item.system.getActionDefinition = () => actionDefinitionFromItem(item);
    brute.actor.items = Object.assign(items, {get: id => items.find(item => item.id === id)});
    brute.actor.system.resources.reaction.value = 0;
    brute.actor.system.resources.custom = {"multiattack-slam": {value: 0, max: 3}};
  }})).did;
  const hit = ["Actor.brute.Item.blade", "witch"];
  assert.deepEqual(await berserk(rule, {witch: 1}), [["action:flurry", "action"], hit, hit], "not the one it can't pay for");
  assert.deepEqual((await berserk(rule, {witch: 12})).filter(([what]) => what !== "dragging"), []);
  assert.deepEqual(await berserk({attack: "nearest", forced: true}, {witch: 1}), [hit], "one attack without the rule");
});
