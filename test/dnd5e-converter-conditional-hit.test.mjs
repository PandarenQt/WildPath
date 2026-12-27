import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync, readdirSync} from "node:fs";
import {conditionalHit, convertItem} from "../scripts/content/dnd5e-to-wildpath.mjs";
import {validateActionDefinition} from "../module/helpers/action-definitions.mjs";
import {evaluatePredicate} from "../module/helpers/predicates.mjs";
import {assertReads} from "./fixtures/converter-reads.mjs";

// What a stat block's hit adds under a condition (conditionalHit), in its one attack. The converted SRD creatures are read
// from packs/_source and worked out by the real Actor.
globalThis.Actor = class {};
globalThis.foundry = {data: {fields: {}, ActiveEffectTypeDataModel: class {}}, utils: {isEmpty: value => Object.keys(value).length === 0}};
Math.clamp = (value, min, max) => Math.min(Math.max(value, min), max);
const {default: WildPathActor} = await import("../module/documents/actor.mjs");
const {actionCombatStatistics} = await import("../module/helpers/combat-statistics.mjs");

const folder = new URL("../packs/_source/srd-creatures/", import.meta.url);
const files = readdirSync(folder);
const creature = name => JSON.parse(readFileSync(new URL(files.find(file => file.startsWith(`${name}-mm`)), folder), "utf8"));
const attackOf = (name, item) => creature(name).items.find(entry => entry.name === item);

const roll = expression => ((expression.type === "add") ? expression.terms.map(roll).join("+")
  : ((expression.type === "dice") ? `${expression.number}d${expression.faces}` : String(expression.value)));
/** What one hit of `item` rolls, under `attack` facts and with `health` left of 10: its base, its bonus, and what is added. */
function hit(name, item, attack={}, health=10) {
  const action = {...attackOf(name, item), id: "a", uuid: "Actor.m.Item.a"};
  const actor = Object.assign(Object.create(WildPathActor.prototype), {id: "m", uuid: "Actor.m", effects: [], statuses: new Set(), flags: {},
    items: [action], system: {attributes: {prof: 2}, abilities: {agility: {value: 14}, might: {value: 14}}, training: {weapons: [], tools: []},
      resources: {health: {value: health, max: 10}}}});
  actor.allApplicableEffects = () => [];
  const {definition} = action.system;
  const context = {attack: {rollMode: "normal", movedToward: 0, targetBloodied: false, fromAttacker: {}, ...attack}};
  const {damage} = actionCombatStatistics(actor, definition, {item: action, context});
  const added = (damage?.extraComponents ?? []).filter(part => part.metadata.rollModes?.includes(context.attack.rollMode) ?? true)
    .map(part => `${roll(part.expression)} ${part.damageType}`);
  return [roll(damage?.baseExpression ?? definition.damage[0].expression), damage?.modifierTotal ?? 0, ...added];
}

test("conditionalHit: an added roll, an amount instead, a charge, and Advantage in brackets; not a condition it does not know", () => {
  const advantage = {equals: {path: "attack.rollMode", value: "advantage"}};
  const part = (number, faces, bonus, damageType) => ({number, faces, bonus, damageType});
  assertReads(conditionalHit, {reads: [
    {name: "plus", text: "<em>Hit:</em> 5 (1d6 + 2) Slashing damage, plus 2 (1d4) Slashing damage if the attack roll had Advantage.",
      expected: {plus: {parts: [part(1, 4, 0, "slashing")], when: advantage}}},
    {name: "or", text: "Hit: 5 (1d6 + 2) Piercing damage, or 2 (1d4) Piercing if the swarm is Bloodied",
      expected: {or: {plain: [part(1, 6, 2, "piercing")], other: [part(1, 4, 0, "piercing")], when: {bloodied: true}}}},
    {name: "charge", text: "Hit: 8 (1d8 + 4) Slashing damage. If the target is a Large or smaller creature and the pouncer moved 30+ feet straight toward it "
      + "immediately before the hit, the target has the Prone condition, and the pouncer can make one Bite attack against it.",
    expected: {charge: {size: "large", feet: 30, extra: [], attack: "Bite"}}},
    {name: "advantage", text: "Melee Attack Roll: +5, reach 10 ft (with Advantage if the target is Grappled by the bugbear), reach 10 ft. Hit: 12 (2d8 + 3) Piercing damage",
      expected: {advantage: {equals: {path: "attack.fromAttacker.grappled", value: true}}}}
  ], misses: [
    {name: "plain", text: "Hit: 5 (1d6 + 2) Slashing damage plus 2 (1d4) Fire damage."},
    {name: "an unknown condition", text: "Hit: 5 (1d6 + 2) Slashing damage, plus 2 (1d4) Slashing damage if the moon is full."},
    {name: "a size alone", text: "Hit: 5 (1d6 + 2) Slashing damage. If the target is a Large or smaller creature, it has the Prone condition."},
    {name: "two hits", text: "Hit: 1 Fire damage, or 2 (1d4) Fire damage if the target is Bloodied. Hit: 1 Cold damage."}
  ]});
});

test("Goblin Warrior: the extra 1d4 only with Advantage, on the one attack", () => {
  assert.deepEqual(hit("goblin-warrior", "Shortbow"), ["1d6", 2]);
  assert.deepEqual(hit("goblin-warrior", "Shortbow", {rollMode: "advantage"}), ["1d6", 2, "1d4 piercing"]);
  assert.deepEqual(hit("chimera", "Bite", {rollMode: "advantage"}), ["2d6", 2, "2d6 piercing"], "'or 4d6' is 2d6 more");
});

test("a Bloodied swarm deals its lower amount, a Bloodied target takes the larger die", () => {
  assert.deepEqual([hit("swarm-of-insects", "Bites"), hit("swarm-of-insects", "Bites", {}, 5)], [["1d4", 2, "1d4 piercing"], ["1d4", 2]]);
  assert.deepEqual([hit("swarm-of-ravens", "Beaks"), hit("swarm-of-ravens", "Beaks", {}, 5)], [["1d6", 2], ["1d4", 0]], "2 (1d4) has no modifier");
  assert.deepEqual([hit("blood-hawk", "Beak"), hit("blood-hawk", "Beak", {targetBloodied: true})], [["1d4", 2], ["1d8", 2]]);
  assert.deepEqual(hit("goat", "Ram", {movedToward: 20}), ["1", 0, "1d4+-1 bludgeoning"], "1d4 in place of 1");
  assert.deepEqual(hit("mimic", "Bite", {fromAttacker: {grappled: true}}), ["1d8", 2, "1d8 piercing", "1d4 acid"]);
});

test("Boar: standing it only hits; charging a Medium creature adds the text's 2d8 and Prone", () => {
  const gore = attackOf("boar", "Gore");
  assert.equal(gore.system.definition.effects, undefined, "no Prone on every hit");
  assert.ok(gore.system.definition.tags.includes("hit:gore"));
  const {data} = gore.system.ruleElements.find(rule => rule.id === "charge");
  assert.deepEqual([data.event, data.match.tagsAll, data.policy], ["attack.hit", ["hit:gore"], "always"]);
  const charges = (movedToward, targetSize) => evaluatePredicate(JSON.parse(JSON.stringify(data.triggerPredicate).replaceAll("{self}", "t")),
    {toTarget: {t: {movedToward}}, event: {data: {targetSize}}}).ok;
  assert.deepEqual([charges(20, "medium"), charges(15, "medium"), charges(20, "large")], [true, false, false]);
  assert.deepEqual([data.action.rider.damage.map(part => `${roll(part.expression)} ${part.damageType}`), data.action.effects.map(effect => effect.conditionId)],
    [["2d8 piercing"], ["prone"]]);
  assert.deepEqual(validateActionDefinition(data.action).errors, []);
  assert.deepEqual(attackOf("giant-elk", "Ram").system.ruleElements[0].data.action.rider.damage.map(part => roll(part.expression)), ["2d6+4", "2d4"]);
});

test("Allosaurus: its charge fills a one-attack pool its Bite is paid from", () => {
  const claws = attackOf("allosaurus", "Claws");
  const [charge, pool] = ["charge", "move-attack-bite-uses"].map(id => claws.system.ruleElements.find(rule => rule.id === id).data);
  assert.deepEqual([charge.action.restores, pool.current, pool.emptiesAtTurnStart], [[{resourceId: "move-attack-bite", amount: 1}], 0, true]);
  assert.deepEqual(validateActionDefinition(charge.action).errors, []);
  assert.deepEqual(attackOf("allosaurus", "Bite").system.definition.costs.anyOf[0], [{capability: "move-attack-bite", amount: 1}]);
});

test("no SRD creature keeps a second attack to pick for a condition, and a second attack of another kind stays", () => {
  const kept = files.flatMap(file => JSON.parse(readFileSync(new URL(file, folder), "utf8")).items ?? [])
    .filter(item => item.system.definition?.attack && /\((?:Moving Attack|Bloodied Attack|Attack (?:with|at) Advantage|Attacked if Grappling)\)/u.test(item.name));
  assert.deepEqual(kept.map(item => item.name), []);
  const attack = (_id, name, sort) => ({_id, name, type: "attack", sort, activation: {type: "action"}, range: {}, target: {template: {}, affects: {}}, effects: [],
    consumption: {targets: []}, attack: {ability: "str", type: {value: "melee", classification: "weapon"}}, damage: {includeBase: true, parts: []}});
  const names = text => convertItem({_id: "testGore00000001", name: "Gore", type: "weapon", effects: [], system: {identifier: "gore",
    source: {license: "CC-BY-4.0", rules: "2024"}, description: {value: `<p>${text}</p>`}, properties: [], range: {reach: 5, units: "ft"},
    damage: {base: {number: 1, denomination: 6, types: ["piercing"]}}, activities: {b: attack("b", "Second", 2), a: attack("a", "", 1)}}}).items.map(item => item.name);
  assert.deepEqual(names("Hit: 4 (1d6 + 1) Piercing damage, plus 2 (1d4) Piercing damage if the target is Bloodied."), ["Gore"]);
  assert.deepEqual(names("Hit: 4 (1d6 + 1) Piercing damage."), ["Gore (attack)", "Gore (Second)"]);
});
