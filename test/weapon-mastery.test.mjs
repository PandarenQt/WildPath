import {test} from "node:test";
import assert from "node:assert/strict";
import {weaponMasteryOf, withWeaponMastery} from "../module/helpers/weapon-mastery.mjs";
import {actionDefinitionFromItem, validateActionDefinition} from "../module/helpers/action-definitions.mjs";
import {resolveActionConfiguration} from "../module/helpers/action-configuration.mjs";

const longsword = (mastery, extra={}) => ({schemaVersion: 1, id: "action:longsword", label: "Longsword", costs: {allOf: [{capability: "action", amount: 1}]},
  attack: {type: "melee", statistic: "weapon", defenseKey: "ac", proficient: true, weapon: {category: "martial", base: "longsword", mastery}},
  range: {type: "reach", distance: {value: 5, unit: "ft"}}, targeting: {type: "single", required: true, count: 1},
  damage: [{id: "base", expression: {type: "dice", number: 1, faces: 8}, damageType: "slashing", provenance: "weapon-base"}], ...extra});
const fighter = masteries => ({id: "hero", system: {training: {masteries}}});

test("a weapon's mastery is used only by a creature whose training lists that weapon", () => {
  assert.equal(weaponMasteryOf(longsword("sap").attack, fighter(["longsword"])), "sap");
  assert.equal(weaponMasteryOf(longsword("sap").attack, fighter(["greatsword"])), null);
  assert.equal(weaponMasteryOf(longsword("sap").attack, {system: {}}), null, "a stat block");
  const raw = longsword("sap");
  assert.equal(withWeaponMastery(raw, fighter([])), raw, "untouched without the mastery");
});

test("Push, Slow, Sap and Vex join the attack; Topple and Graze only name it; each stays a valid Action", () => {
  const used = mastery => withWeaponMastery(longsword(mastery), fighter(["longsword"]));
  assert.deepEqual(used("push").push, {distance: 10, maxSize: "large"});
  assert.deepEqual(used("slow").effects[0].ruleElements[0].data.domains, ["resources.movement.max", "speed"]);
  assert.equal(used("sap").effects[0].endsWhen, "attacks");
  const vex = used("vex").effects[0];
  assert.deepEqual([vex.slug, vex.endsWhen, vex.ruleElements[0].predicate],
    ["mastery-vexed-hero", "attackedBySource", {equals: {path: "attack.fromAttacker.mastery-vexed-hero", value: true}}]);
  for ( const mastery of ["topple", "graze", "cleave", "nick"] ) {
    assert.deepEqual([used(mastery).attack.mastery, used(mastery).effects, used(mastery).push], [mastery, undefined, undefined]);
  }
  for ( const mastery of ["push", "slow", "sap", "vex", "topple"] ) assert.equal(validateActionDefinition(used(mastery)).ok, true, mastery);
  const own = withWeaponMastery(longsword("push", {push: {distance: 5}}), fighter(["longsword"]));
  assert.deepEqual(own.push, {distance: 5}, "an Action's own push is kept");
});

test("after an attack: Vex ends when its source attacks again, Sap when its creature attacks, not by the hit that applied them", async () => {
  const {endEffectsWhenAttacked} = await import("../module/resolvers/foundry-multiplayer-runtime.mjs");
  const deleted = [];
  const effect = (id, endsWhen, statuses=[], sourceRef=null) => ({id, statuses: new Set(statuses),
    flags: {wildpath: {conditionEffect: {sourceRef, definition: {endsWhen}}}}});
  const holder = effects => ({uuid: `Actor.${effects[0]?.id}`, effects, deleteEmbeddedDocuments: async (type, ids) => deleted.push(...ids)});
  const hero = holder([effect("sapped", "attacks", ["mastery-sapped"])]);
  hero.uuid = "Actor.hero";
  hero.id = "hero";
  const enemy = holder([effect("vex-hero", "attackedBySource", ["mastery-vexed-hero"], "Actor.hero"),
    effect("vex-other", "attackedBySource", ["mastery-vexed-other"], "Actor.other")]);
  const scene = {tokens: {get: id => (id === "enemy" ? {actor: enemy} : null)}};
  const fromUuid = async () => ({parent: scene, actor: hero});
  const vexing = withWeaponMastery(longsword("vex"), fighter(["longsword"]));
  const state = hit => ({source: {tokenRef: "Scene.s.Token.hero"}, actionDefinition: vexing,
    results: {attackResolution: {results: [{ok: true, hit, target: {tokenId: "enemy"}}]}}});
  await endEffectsWhenAttacked({state: state(true)}, {fromUuid});
  assert.deepEqual(deleted, ["sapped"], "a hit that (re)applies Vex keeps it; the attacker's Sap is spent");
  deleted.length = 0;
  await endEffectsWhenAttacked({state: state(false)}, {fromUuid});
  assert.deepEqual(deleted, ["vex-hero", "sapped"], "a miss spends the hero's Vex, not another creature's");
});

// Tactical Master: a feature's choiceFor offers, on each attack whose mastery its creature uses (the `mastery` fact), the
// weapon's own or another mastery for that attack (the `weapon-mastery` configuration effect).
const TACTICAL = {actions: {not: {equals: {path: "mastery", value: null}}}, choice: {id: "tactical-master", type: "select-one",
  label: "Tactical Master", required: true, defaultValue: "own", options: [{id: "own", label: "WILDPATH.MASTERY.Own", value: "own"},
    ...["push", "sap", "slow", "topple"].map(mastery => ({id: mastery, value: mastery, effects: [{type: "weapon-mastery", mastery}]}))]}};
const tactician = (masteries, active=true) => ({...fighter(masteries), items: [{system: {active}, flags: {wildpath: {choiceFor: TACTICAL}}}]});
const free = (mastery, extra={}) => longsword(mastery, {costs: {allOf: []}, ...extra});
const read = (definition, actor) => actionDefinitionFromItem({type: "action", system: {definition}, actor}).definition;
const configured = (definition, pick, id="tactical-master") => {
  const resolved = resolveActionConfiguration({definition, choices: {[id]: pick}});
  assert.equal(resolved.ok, true, JSON.stringify(resolved.errors));
  return resolved.configuration.effectiveDefinition;
};

test("a choiceFor over the mastery fact offers its choice only on an attack whose mastery its creature uses", () => {
  const offered = actor => (read(free("vex"), actor).configuration ?? []).some(entry => entry.id === "tactical-master");
  const vexing = read(free("vex"), tactician(["longsword"]));
  const choice = vexing.configuration.find(entry => entry.id === "tactical-master");
  assert.deepEqual([choice.required, choice.defaultValue, choice.options.map(option => option.value)],
    [true, "own", ["own", "push", "sap", "slow", "topple"]]);
  assert.deepEqual([vexing.attack.mastery, vexing.attack.masteryBy, vexing.effects[0].slug], ["vex", "hero", "mastery-vexed-hero"]);
  assert.equal(validateActionDefinition(vexing).ok, true);
  assert.equal(offered(tactician(["greatsword"])), false, "not on a weapon whose mastery it cannot use");
  assert.equal(offered(tactician(["longsword"], false)), false, "not from an inactive feature");
  assert.equal(offered(fighter(["longsword"])), false, "not without the feature");
});

test("a chosen mastery replaces the weapon's rider for that attack: the old effects and push leave, the new ones join", () => {
  const actor = tactician(["longsword"]);
  const pushed = configured(read(free("vex"), actor), "push");
  assert.deepEqual([pushed.attack.mastery, pushed.push, pushed.effects], ["push", {distance: 10, maxSize: "large"}, []]);
  const sapped = configured(read(free("push"), actor), "sap");
  assert.deepEqual([sapped.attack.mastery, sapped.push ?? null, sapped.effects.map(effect => effect.id)], ["sap", null, ["mastery-sap"]]);
  const kept = configured(read(free("push", {push: {distance: 5}}), actor), "slow");
  assert.deepEqual([kept.push, kept.effects.map(effect => effect.id)], [{distance: 5}, ["mastery-slow"]], "an Action's own push stays");
  const own = configured(read(free("vex"), actor), "own");
  assert.deepEqual([own.attack.mastery, own.effects.map(effect => effect.slug)], ["vex", ["mastery-vexed-hero"]]);
  const toppling = configured(read(free("vex"), actor), "topple");
  assert.deepEqual([toppling.attack.mastery, toppling.effects], ["topple", []], "a follow-up mastery is named for its follow-up");
});

test("the weapon-mastery effect works from data alone: a Vex chosen is its creature's, and the weapon's own rider leaves", () => {
  const choice = {id: "homebrew", type: "select-one", required: true, defaultValue: "vex",
    options: [{id: "vex", value: "vex", effects: [{type: "weapon-mastery", mastery: "vex"}]}]};
  const vexed = configured(read(free("slow", {configuration: [choice]}), fighter(["longsword"])), "vex", "homebrew");
  assert.deepEqual([vexed.attack.mastery, vexed.effects.map(effect => effect.slug)], ["vex", ["mastery-vexed-hero"]]);
});

test("a mastery joins an Action read twice only once (an Opportunity Attack, a weapon action)", () => {
  const once = withWeaponMastery(longsword("sap"), fighter(["longsword"]));
  assert.deepEqual(withWeaponMastery(once, fighter(["longsword"])), once);
  assert.equal(once.effects.length, 1);
});
