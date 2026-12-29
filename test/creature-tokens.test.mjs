import {test} from "node:test";
import assert from "node:assert/strict";
import {combatantOf, combatOf, creatureToken, creatureTokens, initiativeSwap, planeOf} from "../module/adapters/foundry-v14-creature-tokens.mjs";
import {WILDPATH} from "../module/config.mjs";
import {normalizeActionDefinition, validateActionDefinition} from "../module/helpers/action-definitions.mjs";
import {swapInitiative} from "../module/resolvers/foundry-multiplayer-runtime.mjs";

test("a creature's Tokens are found on every Scene, not only the one the canvas shows", () => {
  const own = {id: "own", parent: {id: "s"}};
  assert.deepEqual(creatureTokens({isToken: true, token: own}), [own], "a synthetic Actor: its own Token");
  const asked = [];
  const linked = {getActiveTokens: () => [], getDependentTokens: options => { asked.push(options); return [own]; }};
  assert.deepEqual(creatureTokens(linked), [own]);
  assert.deepEqual(asked, [{linked: true, concreteOnly: true}], "its linked Tokens that are on their Scenes");
  assert.deepEqual([creatureTokens(null), creatureTokens({isToken: true, token: null})], [[], []]);
});

test("a Token's combat holds its Combatant on its own Scene, a started one first, not the one the tracker shows", () => {
  const token = {id: "t", parent: {id: "dungeon"}};
  const mine = {tokenId: "t", sceneId: "dungeon"};
  const fight = {id: "fight", started: true, combatants: [mine]};
  const shown = {id: "shown", started: true, combatants: [{tokenId: "t", sceneId: "overworld"}]};
  const waiting = {id: "waiting", started: false, combatants: [mine]};
  assert.equal(combatOf(token, {combat: shown, combats: [shown, waiting, fight]}), fight);
  assert.equal(combatOf(token, {combats: [shown, waiting]}), waiting, "one not begun yet: initiative comes first");
  assert.equal(combatOf(token, {combats: [shown]}), null, "a same-id Token elsewhere");
  assert.equal(combatOf(null, {combats: [fight]}), null);
  assert.equal(combatantOf(token, fight), mine);
  assert.equal(combatantOf(token, shown), null);
});

test("a creature's one Token: the fighting one, else on the active Scene, else its first", () => {
  const camp = {id: "camp", parent: {id: "overworld"}};
  const party = {id: "party", parent: {id: "town", active: true}};
  const hero = {id: "hero", parent: {id: "dungeon"}};
  const actor = {getDependentTokens: () => [camp, party, hero]};
  const fight = {started: true, combatants: [{tokenId: "hero", sceneId: "dungeon"}]};
  assert.equal(creatureToken(actor, {combats: [fight]}), hero);
  assert.equal(creatureToken(actor, {combats: [{...fight, started: false}]}), party, "a combat not begun is no fight yet");
  assert.equal(creatureToken(actor, {combats: []}), party);
  assert.equal(creatureToken({getDependentTokens: () => [camp, hero]}, {}), camp);
  assert.equal(creatureToken({getDependentTokens: () => []}, {}), null);
});

test("a creature's plane is the plane its status config names; a homebrew status separates with no code", t => {
  assert.equal(planeOf({statuses: new Set(["prone", "ethereal"])}), "ethereal");
  assert.deepEqual([planeOf({statuses: new Set(["prone"])}), planeOf({}), planeOf(null)], [null, null, null], "the world everyone else is in");
  WILDPATH.CONDITIONS.shadowed = {id: "shadowed", plane: "shadow", ruleElements: []};
  t.after(() => { delete WILDPATH.CONDITIONS.shadowed; });
  assert.equal(planeOf({statuses: ["shadowed"]}), "shadow");
});

test("two creatures trade Initiative only where neither would lose a turn or get two (swapInitiative)", async () => {
  const parent = {id: "s"};
  const [a, b, c] = ["a", "b", "c"].map(id => ({id, parent}));
  const turns = [["a", 20], ["b", 15], ["c", 8]].map(([id, initiative]) => ({id: `${id}-fighter`, tokenId: id, sceneId: "s", initiative}));
  const written = [];
  const fight = {started: false, turn: null, combatants: turns, turns, updateEmbeddedDocuments: async (...args) => { written.push(args); }};
  const game = {combats: [fight]};
  const trades = (one, other) => initiativeSwap(one, other, game)?.updates ?? null;
  const traded = [{_id: "a-fighter", initiative: 8}, {_id: "c-fighter", initiative: 20}];
  assert.deepEqual(trades(a, c), traded, "before the fight begins");
  Object.assign(fight, {started: true, turn: 0});
  assert.equal(trades(a, c), null, "one is on its turn");
  assert.ok(trades(b, c), "both turns still to come");
  fight.turn = 1;
  assert.equal(trades(a, c), null, "one turn over, the other not");
  fight.turn = 2;
  assert.ok(trades(a, b), "both over");
  Object.assign(fight, {started: false, turn: null});
  assert.equal(trades(a, a), null);
  assert.equal(trades(a, {id: "d", parent}), null, "not in the fight");
  turns[1].initiative = null;
  assert.equal(trades(a, b), null, "not rolled yet");

  const gm = {id: "gm"};
  Object.assign(game, {user: gm, users: {activeGM: gm}, scenes: [{tokens: new Map([a, b, c].map(token => [token.id, token]))}]});
  const state = {actionDefinition: {swapInitiative: true}, source: {tokenId: "a"}, targets: [{tokenId: "c"}]};
  await swapInitiative({state: {...state, results: {checkResolution: {success: false}}}}, {game});
  await swapInitiative({state}, {game: {...game, user: {id: "player"}}});
  await swapInitiative({state: {...state, actionDefinition: {}}}, {game});
  assert.deepEqual(written, [], "a failed check, another client, an Action without it");
  await swapInitiative({state}, {game});
  assert.deepEqual(written, [["Combatant", traded]]);
});

test("an Action that trades Initiative has one target, and keeps it stored", () => {
  const definition = {schemaVersion: 1, id: "action:after-you", label: "After You", costs: {allOf: []},
    range: {type: "ranged", normal: {value: 30, unit: "ft"}}, targeting: {type: "single", required: true, count: 1}, swapInitiative: true};
  assert.equal(normalizeActionDefinition(definition).swapInitiative, true);
  assert.equal(validateActionDefinition(definition).ok, true);
  assert.equal(validateActionDefinition({...definition, targeting: {type: "multiple", required: true, count: 2}}).ok, false);
});
