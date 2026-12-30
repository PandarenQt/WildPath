import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import test from "node:test";

import {foundryActionOutcomes} from "../module/resolvers/foundry-multiplayer-runtime.mjs";
import {outcomeLines} from "../module/helpers/amount-ranges.mjs";
import {FakeSquareGrid} from "./fixtures/foundry-grids.mjs";
import {actionItem, actorSystem, fakeActor, fakeGame, fakeScene, fakeTokenDocument, fortitudeBlast, meleeStrikeDefinition, runtimeStatistic,
  targetActorSystem, withConditions} from "./fixtures/action-runtime.mjs";

const en = JSON.parse(readFileSync(new URL("../lang/en.json", import.meta.url), "utf8"));
const text = key => key.split(".").reduce((value, part) => value?.[part], en) ?? key;
const i18n = {localize: text, format: (key, data) => text(key).replace(/\{(\w+)\}/gu, (_all, name) => data[name])};
const typeLabel = type => type;
const said = entry => outcomeLines(entry, {i18n, typeLabel}).map(line => (line.warning ? `! ${line.text}` : line.text));

const GM = {id: "gm-a", isGM: true};
const PLAYER = {id: "player-a", isGM: false};
const dice = (number, faces) => ({type: "dice", number, faces});
/** 2d6 slashing on a hit, +3 from its user. */
const strike = (more={}) => ({...meleeStrikeDefinition(), damage: [{id: "weapon", expression: dice(2, 6), damageType: "slashing", provenance: "spell-base"}], ...more});
const blast = (more={}) => ({...fortitudeBlast("might"), damage: [{id: "blast", expression: dice(4, 6), damageType: "fire", provenance: "spell-base"}], ...more});
const mend = {schemaVersion: 1, id: "action:mend", label: "Mend", costs: {allOf: []}, range: {type: "touch", distance: {value: 5, unit: "ft"}},
  targeting: {type: "single", required: true, count: 1}, healing: [{id: "mend", healingType: "healing", expression: dice(2, 8)}]};

/** One attacker and one target side by side, and what `definition` would do, told to `user`. */
function board({health=[20, 20], profile=null, owners=[], conditions=[], type="npc"}={}) {
  const scene = fakeScene(new FakeSquareGrid(), {id: "scene-outcomes"});
  const attacker = withConditions(fakeActor("outcome-source", {system: actorSystem(), statistics: {"attack.weapon": runtimeStatistic("attack.weapon", 4)}}));
  const target = withConditions(fakeActor("outcome-target", {system: targetActorSystem(...health), owners}), ...conditions);
  target.type = type;
  target.getDamageProfile = () => profile;
  const sourceToken = fakeTokenDocument({id: "outcome-source", actor: attacker, scene, offset: {i: 0, j: 0}});
  const targetToken = {...fakeTokenDocument({id: "outcome-target", actor: target, scene, offset: {i: 1, j: 0}}), name: "Goblin"};
  attacker.tokens = [sourceToken];
  target.tokens = [targetToken];
  scene.tokens = [sourceToken, targetToken];
  const game = fakeGame({actors: [attacker, target], scenes: [scene]});
  const tell = (definition, user=GM, more={}) => foundryActionOutcomes({actor: attacker, action: actionItem(definition, attacker), sourceToken,
    targetTokens: [targetToken], user, game, ...more});
  return {attacker, target, targetToken, game, tell, says: (...args) => tell(...args).flatMap(said)};
}

test("the damage range on a target is after its Resistance, Vulnerability, Immunity, reductions and threshold", () => {
  assert.deepEqual(board().says(strike()), ["2~12 slashing on a hit"]);
  for ( const [profile, expected] of [[{resistances: ["slashing"]}, "1~6"], [{vulnerabilities: ["slashing"]}, "4~24"], [{immunities: ["slashing"]}, "0"],
    [{reductions: [{amount: 3, damageTypes: ["slashing"]}]}, "0~9"], [{reductions: [{amount: 8, limit: "threshold"}]}, "0~12"], [{resistances: ["fire"]}, "2~12"]] ) {
    assert.deepEqual(board({profile, health: [90, 90]}).says(strike()), [`${expected} slashing on a hit`], JSON.stringify(profile));
  }
});

test("a save tells what a success leaves, as its Action and the creature's Evasion have it", () => {
  const half = blast({damage: [{...blast().damage[0], saveOutcomePolicy: {success: "half", failure: "full"}}]});
  assert.deepEqual(board({health: [50, 50]}).says(half), ["4~24 fire if it fails", "2~12 fire if it succeeds"]);
  assert.deepEqual(board({health: [50, 50], conditions: ["stunned"]}).says(half), ["4~24 fire"], "one it can't pass has no success");
  const evasive = [{schemaVersion: 1, id: "evasion", type: "RollOutcome", data: {domains: ["save.might"], outcome: "evasion"}}];
  assert.deepEqual(board({health: [50, 50], conditions: [evasive]}).says(half), ["2~12 fire if it fails", "0 fire if it succeeds"]);
});

test("several rays on one target are told in all and each, after its Resistance to each", () => {
  const rays = strike({targeting: {type: "multiple", required: true, repeatable: true, count: 3}});
  assert.deepEqual(board({health: [90, 90], profile: {resistances: ["slashing"]}}).says(rays), ["3~18 slashing if all 3 hit (1~6 each)"]);
  assert.deepEqual(board({health: [90, 90]}).says(rays, GM, {shares: {"outcome-target": 1}}), ["2~12 slashing on a hit"], "its share alone");
  const {attack: _attack, ...darts} = rays;
  assert.deepEqual(board({health: [90, 90]}).says(darts), ["6~36 slashing from 3 hits (2~12 each)"]);
});

test("several rays: each tells any one of them, a bonus only the first has too; only the first ray's dice explode", () => {
  const rays = more => strike({targeting: {type: "multiple", required: true, repeatable: true, count: 3}, ...more});
  const fixture = board({health: [900, 900]});
  fixture.attacker.getExtraDamage = () => [{id: "sneak", expression: dice(1, 6), once: "turn", source: null}];
  fixture.game.combat = {id: "fight", started: true, round: 1, turn: 0, combatants: [{actor: fixture.attacker}], scene: null};
  fixture.game.combats = [fixture.game.combat];
  assert.deepEqual(fixture.says(rays()), ["7~42 slashing if all 3 hit (2~18 each)"]);
  const burst = rays({damage: [{...strike().damage[0], explode: {on: 6, max: 2}}]});
  assert.deepEqual(board({health: [900, 900]}).says(burst), ["6~48 slashing if all 3 hit (2~24 each)"]);
});

test("a kill is a warning when the most does it, surer when the least does; a character falls instead", () => {
  assert.deepEqual(board({health: [12, 20]}).says(strike()).slice(1), ["! Could kill it"]);
  assert.deepEqual(board({health: [13, 20]}).says(strike()).slice(1), []);
  assert.deepEqual(board({health: [2, 20]}).says(strike()).slice(1), ["! A hit kills it"]);
  assert.deepEqual(board({health: [2, 20], type: "character"}).says(strike()).slice(1), ["! A hit drops it to 0 Hit Points"]);
  assert.deepEqual(board({health: [2, 10], type: "character"}).says(strike()).slice(1), ["! A hit drops it to 0 Hit Points", "! Could kill it"], "massive damage");
  assert.deepEqual(board({health: [2, 20]}).says(strike(), GM, {knockOut: true}).slice(1), ["! A hit knocks it out"]);
  // Temporary Hit Points hold it.
  const held = board({health: [2, 20]});
  held.target.system.resources.health.temp = 11;
  assert.deepEqual(held.says(strike()).slice(1), []);
  held.target.system.resources.health.temp = 10;
  assert.deepEqual(held.says(strike()).slice(1), ["! Could kill it"]);
  // A save half of which is enough kills either way.
  const half = blast({damage: [{...blast().damage[0], saveOutcomePolicy: {success: "half", failure: "full"}}]});
  assert.deepEqual(board({health: [2, 20]}).says(half).at(-1), "! Will kill it");
  assert.deepEqual(board({health: [4, 20]}).says(half).at(-1), "! Kills it if it fails");
});

test("what keeps a creature up for sure takes the warning away, and a save it may fail leaves it unsure", () => {
  const rule = zeroHp => ({id: "stay", system: {active: true, ruleElements: [{schemaVersion: 1, id: "stay", type: "Trigger", data: {event: "health.zero", zeroHp}}]}});
  const at = zeroHp => {
    const fixture = board({health: [2, 20]});
    fixture.target.items.set("stay", rule(zeroHp));
    fixture.target.items[Symbol.iterator] = fixture.target.items.values;
    return fixture.says(strike()).slice(1);
  };
  assert.deepEqual(at({hitPoints: 1}), []);
  assert.deepEqual(at({mode: "save", ability: "fortitude", dc: {base: 5}, hitPoints: 1}), ["! Could kill it"]);
});

test("healing is told up to the missing Hit Points, or why there is none", () => {
  assert.deepEqual(board({health: [15, 20]}).says(mend), ["Heals 2~5"]);
  assert.deepEqual(board({health: [20, 20]}).says(mend), ["! Already at full Hit Points"]);
  const dead = board({health: [0, 20]});
  dead.target.statuses = new Set(["dead"]);
  assert.deepEqual(dead.says(mend), ["! Can't be healed: it is dead"]);
  const cursed = board({health: [5, 20]});
  cursed.target.system.resourceCaps = {healing: 0};
  cursed.target.resourceCapSources = id => ((id === "healing") ? [{source: {parent: {name: "Withering Touch"}}}] : []);
  assert.deepEqual(cursed.says(mend), ["! Can't be healed: Withering Touch"]);
  const helped = board({health: [5, 20]});
  helped.target.hasModifiers = () => true;
  assert.deepEqual(helped.says(mend), [], "a rule that changes it as it lands: no number is better than a wrong one");
});

test("Temporary Hit Points: with what the creature's rules add, as rolled where its healing is maximized, and why it gains none", () => {
  const shield = {...mend, healing: [{id: "shield", healingType: "temporary", expression: dice(1, 4)}]};
  const temporary = change => {
    const fixture = board({health: [20, 20]});
    change?.(fixture.target);
    return fixture.says(shield);
  };
  assert.deepEqual(temporary(), ["1~4 Temporary Hit Points"], "at full Hit Points too");
  assert.deepEqual(temporary(target => { target.healingMaximized = () => true; }), ["1~4 Temporary Hit Points"]);
  assert.deepEqual(temporary(target => { target.getStatistic = domain => ((domain === "temporaryHealth.received") ? {totalModifier: 3} : null); }), ["4~7 Temporary Hit Points"]);
  assert.deepEqual(temporary(target => { target.system.resourceCaps = {temporaryHealth: 0}; }), ["! Can't gain Temporary Hit Points"]);
});

test("an attack that always misses its target warns of no kill, and a spell a lasting area keeps out does nothing", () => {
  const missed = board({health: [2, 20], conditions: [[{schemaVersion: 1, id: "untouched", type: "RollOutcome", data: {domains: ["attacked"], outcome: "automatic-miss"}}]]});
  assert.deepEqual(missed.says(strike()).slice(1), []);
  const shielded = board({health: [2, 20]});
  Object.assign(shielded.targetToken, {width: 1, height: 1, depth: 1, elevation: 0});
  shielded.targetToken.parent.regions = [{id: "globe", flags: {wildpath: {area: {schemaVersion: 1, label: "Globe", topology: "square", fields: [{x: 1, y: 0}],
    shape: "radial", size: 5, attached: false, band: {bottom: null, top: null}, persistence: {triggers: [], bars: {moves: [], way: "in", unaffected: {tagsAny: ["spell"]}}}}}}}];
  assert.deepEqual(shielded.says(blast({tags: ["spell"]})), ["! Not affected by this"]);
  assert.deepEqual(shielded.says(blast()).at(-1), "! Will kill it", "no spell");
});

test("a player is told the plain range of a creature that isn't theirs, whatever it is, and nothing of one unseen", () => {
  const plain = board({health: [90, 90]}).tell(strike(), PLAYER);
  assert.deepEqual(plain.flatMap(said), ["2~12 slashing on a hit, before its defenses"]);
  assert.deepEqual(board({health: [90, 90]}).tell(blast({damage: [{...blast().damage[0], saveOutcomePolicy: {success: "half", failure: "full"}}]}), PLAYER).flatMap(said),
    ["4~24 fire if it fails, before its defenses", "2~12 fire if it succeeds, before its defenses"],
    "the half a successful save leaves, too");
  for ( const secret of [{health: [1, 20]}, {health: [90, 90], profile: {immunities: ["slashing"]}}, {health: [90, 90], profile: {resistances: ["slashing"]}},
    {health: [90, 90], conditions: ["paralyzed"]}] ) {
    assert.deepEqual(board(secret).tell(strike(), PLAYER), plain, JSON.stringify(secret));
  }
  assert.deepEqual(board({health: [20, 20]}).tell(mend, PLAYER), board({health: [1, 20]}).tell(mend, PLAYER), "nor its missing Hit Points");
  assert.deepEqual(board({health: [2, 20], owners: ["player-a"]}).says(strike(), PLAYER), ["2~12 slashing on a hit", "! A hit kills it"], "its owner is told all");
  const unseen = board();
  for ( const hidden of [{hidden: true}, {object: {visible: false}}] ) {
    assert.deepEqual(unseen.tell(strike(), PLAYER, {targetTokens: [{...unseen.targetToken, ...hidden}]}), []);
  }
});

test("a creature whose damage defenses are revealed is told after those, but not its reductions or Hit Points", () => {
  const known = board({health: [1, 20], profile: {resistances: ["slashing"], reductions: [{amount: 3, damageTypes: ["slashing"]}]}});
  known.target.effects = [{statuses: new Set(), flags: {wildpath: {conditionEffect: {sourceRef: `actor:${known.attacker.id}`}}},
    system: {ruleElements: [{schemaVersion: 1, id: "read", type: "Reveal", data: {details: ["damage"]}}]}}];
  assert.deepEqual(known.says(strike(), PLAYER), ["1~6 slashing on a hit"]);
});

test("an Action on an area, on its user or without damage or healing tells nothing, and nothing is changed by asking", () => {
  const fixture = board({health: [2, 20]});
  assert.deepEqual(fixture.tell(blast({targeting: {type: "area"}})), []);
  assert.deepEqual(fixture.tell({...strike(), damage: []}), []);
  const before = JSON.stringify([fixture.attacker.system, fixture.target.system]);
  fixture.tell(strike());
  assert.equal(JSON.stringify([fixture.attacker.system, fixture.target.system]), before);
});
