import {test} from "node:test";
import assert from "node:assert/strict";
import {convertActor, oncePerRound} from "../scripts/content/dnd5e-to-wildpath.mjs";
import {attackAbility} from "../module/helpers/combat-statistics.mjs";
import {validateActionDefinition} from "../module/helpers/action-definitions.mjs";
import {resolveActorResourcePayment} from "../module/resolvers/resource-resolver.mjs";
import {assertReads} from "./fixtures/converter-reads.mjs";

// Synthetic stat blocks in dnd5e 6.x's shape (mechanics only), not copies of its compendium.
const SRD = {license: "CC-BY-4.0", rules: "2024"};
const id = name => name.replace(/\W/g, "").padEnd(16, "0").slice(0, 16);
const activity = (type, data={}) => ({_id: `act${type}`, type, sort: 0, activation: {type: "action", override: false}, range: {override: false, units: "self"},
  target: {override: false, template: {}, affects: {}}, effects: [], consumption: {targets: []}, uses: {}, ...data});
const item = (type, name, text, system={}) => ({_id: id(name), name, type, img: "icons/svg/item-bag.svg", effects: [],
  system: {source: SRD, description: {value: `<p>${text}</p>`}, properties: [], ...system}});
const strike = (name, {range={reach: 5}, properties=[], attack={}, type={value: "natural"}}={}) => item("weapon", name, "[[/attack extended]].", {type, properties,
  range: {units: "ft", ...range}, damage: {base: {number: 2, denomination: 6, types: ["piercing"]}},
  activities: {a: activity("attack", {attack: {type: {value: "", classification: ""}, ability: "", ...attack}, damage: {includeBase: true, parts: []}})}});
const feature = (name, text, activities) => item("feat", name, text, {type: {value: "monster"}, activities});
const multiattack = (text, name="Multiattack") => feature(name, text, {a: activity("utility")});
const creature = (items, _id="testStatBlock001", options={}) => {
  const result = convertActor({_id, name: "Test Beast", type: "npc", items, system: {source: SRD, details: {cr: 5},
    abilities: {str: {value: 18}, dex: {value: 12}}, attributes: {}, traits: {}}}, {creatures: {mmTestSpawn00000: "Compendium.wildpath.srd-creatures.Actor.mmTestSpawn00000"}, ...options});
  assert.equal(result.ok, true, result.reason);
  const actions = result.actor.items.filter(entry => entry.system.definition);
  for ( const entry of actions ) assert.equal(validateActionDefinition(entry.system.definition).ok, true, entry.name);
  return {...result, action: name => actions.find(entry => entry.name === name)?.system};
};
const ways = system => (system.definition.costs.anyOf ?? [system.definition.costs.allOf]).map(way => way.map(cost => cost.capability).join("+"));

test("a recharge dnd5e gives no number is Recharge 5-6; a number it gives stays", () => {
  const breath = (name, recovery) => item("feat", name, "", {type: {value: "monster"}, uses: {max: "1", recovery: [recovery]}, activities: {a: activity("save", {
    consumption: {targets: [{type: "itemUses", value: "1"}]}, save: {ability: ["dex"], dc: {calculation: "con"}}, damage: {parts: [], onSave: "half"},
    target: {override: false, template: {type: "line", size: "60", width: "5", units: "ft"}, affects: {type: "creature"}}})}});
  const {action} = creature([breath("Test Breath", {period: "recharge", type: "recoverAll"}), breath("Six Breath", {period: "recharge", type: "recoverAll", formula: "6"})]);
  assert.deepEqual(["Test Breath", "Six Breath"].map(name => action(name).ruleElements[0].data.recharge), [5, 6]);
});

test("an area dnd5e left at another creature's template is the SRD's, in its text too; the same item elsewhere is untouched", () => {
  const fire = {...feature("Fire Breath", "Each creature in a [[lookup @target.template.size activity=actsave]]-foot-long, "
    + "[[lookup @target.template.width activity=actsave]]-foot-wide Line.", {actsave: activity("save", {save: {ability: ["dex"], dc: {calculation: "con"}},
    damage: {parts: [], onSave: "half"}, target: {override: false, template: {type: "line", size: "15", width: "5", units: "ft"}, affects: {type: "creature"}}})}), _id: "mmFireBreath0000"};
  const gold = creature([fire], "mmAncientGoldDra").action("Fire Breath");
  assert.deepEqual(gold.definition.area, {shape: "cone", size: {value: 90, unit: "ft"}});
  assert.match(gold.description, /in a 90-foot Cone\./u);
  const other = creature([fire]).action("Fire Breath");
  assert.deepEqual([other.definition.area.shape, other.definition.area.size.value], ["line", 15]);
});

test("a stat block's Melee or Ranged attack is one Action at its reach and one at its range, both paid by its Multiattack", () => {
  const {action} = creature([multiattack("The beast makes three Test Spear attacks."), strike("Test Spear", {range: {reach: 5, value: 30, long: 120}})]);
  // Its own Item stays the ranged attack it was, so a refreshed creature keeps it.
  const [near, far] = [action("Test Spear (Melee)"), action("Test Spear")];
  assert.deepEqual([near.definition.attack.type, near.definition.range], ["melee", {type: "reach", distance: {value: 5, unit: "ft"}}]);
  assert.deepEqual([far.definition.attack.type, far.definition.range],
    ["ranged", {type: "ranged", normal: {value: 30, unit: "ft"}, long: {value: 120, unit: "ft"}}]);
  assert.deepEqual([near, far].map(ways), [["multiattack-test-spear", "action"], ["multiattack-test-spear", "action"]]);
  const actor = {system: {abilities: {might: {value: 18}, agility: {value: 12}}}};
  assert.deepEqual([near, far].map(system => attackAbility(actor, system.definition.attack)), ["might", "might"], "one attack bonus for both");

  const burst = creature([strike("Test Burst", {range: {reach: 5, value: 150, long: null}, attack: {ability: "int"}})]).action("Test Burst (Ranged)");
  assert.deepEqual([burst.definition.attack.ability, burst.definition.range], ["intellect", {type: "ranged", normal: {value: 150, unit: "ft"}}]);
  // Thrown, with no reach of its own (a Salamander's Flame Spear): 5 feet.
  const flame = creature([strike("Test Flame", {range: {reach: null, value: 20, long: 60}, properties: ["thr"]})]);
  assert.deepEqual([flame.action("Test Flame (Melee)").definition.range.distance.value, flame.action("Test Flame").definition.attack.ability,
    flame.action("Test Flame").definition.range.normal.value], [5, "might", 20]);
  const tail = creature([strike("Test Tail"), strike("Test Spike", {range: {reach: null, value: 100, long: 200}, attack: {type: {value: "ranged"}}})]);
  assert.deepEqual(["Test Tail (Ranged)", "Test Spike (Ranged)"].map(tail.action), [undefined, undefined], "only a reach, only a range");
});

test("a Multiattack's weapon may be thrown or held in two hands for it; another weapon is not one of its attacks", () => {
  const spear = strike("Test Pike", {range: {value: 20, long: 60}, properties: ["thr", "ver"], type: {value: "simpleM", baseItem: "spear"}});
  const {action} = creature([multiattack("The beast makes two Test Pike attacks."), spear, strike("Test Tail")]);
  assert.deepEqual(["Test Pike", "Test Pike (Thrown)", "Test Tail"].map(name => ways(action(name))),
    [["multiattack-test-pike", "action"], ["multiattack-test-pike", "action"], ["action"]]);
});

test("a Multiattack for one form is read as any, keeps its name, and does not pay for what its Bite's victim rises as", () => {
  const save = activity("save", {save: {ability: ["con"], dc: {calculation: "cha"}}, damage: {parts: [], onSave: "none"},
    target: {override: false, template: {}, affects: {type: "creature", count: "1"}}});
  const rises = activity("summon", {name: "Test Spawn Rises", profiles: [{_id: "p", uuid: "Compendium.dnd5e.actors24.Actor.mmTestSpawn00000"}], summon: {mode: ""}});
  const {action, notes} = creature([multiattack("The beast makes two Test Claw attacks and uses Test Bite.", "Multiattack (Beast Form Only)"),
    strike("Test Claw (Beast Form Only)"), feature("Test Bite (Beast Form Only)", "", {a: save, b: rises})]);
  const {definition} = action("Multiattack (Beast Form Only)");
  assert.deepEqual([definition.label, definition.restores], ["Multiattack (Beast Form Only)",
    [{resourceId: "multiattack-test-claw", amount: 2}, {resourceId: "multiattack-test-bite", amount: 1}]]);
  assert.deepEqual(ways(action("Test Claw (Beast Form Only)")), ["multiattack-test-claw", "action"]);
  assert.deepEqual(ways(action("Test Bite (Beast Form Only) (save)")), ["multiattack-test-bite", "action"]);
  assert.deepEqual(ways(action("Test Bite (Beast Form Only) (Test Spawn Rises)")), ["action"]);
  assert.deepEqual(notes.filter(note => note.startsWith("Multiattack")), []);
});

test("a Legendary Action's once-a-round limit is read from its own words only", () => {
  assertReads(oncePerRound, {
    reads: [{text: "Failure or Success: The lich can't take this action again until the start of its next turn.", expected: true},
      {text: "The dragon can’t take this action again until the start of its next turn.", expected: true}],
    misses: [{text: "The target can't take Reactions until the start of its next turn."}, {text: "It can't take this action again until it finishes a Long Rest."}]
  });
});

test("a Legendary Action limited to once a round is used once until its creature's turn, a cast one too; the same spell cast otherwise is not", () => {
  const legendary = {activation: {type: "legendary", value: 1}, consumption: {targets: [{type: "attribute", target: "resources.legact.value", value: "1"}]}};
  const save = {save: {ability: ["con"], dc: {calculation: "cha"}}, damage: {parts: [], onSave: "none"},
    target: {override: false, template: {}, affects: {type: "creature", count: "1"}}};
  const fright = {...item("spell", "Test Fright", "Each creature.", {level: 1, activation: {type: "action"}, range: {value: 30, units: "ft"},
    activities: {a: activity("save", save)}}), _id: "testFright000001"};
  const casts = data => ({a: activity("cast", {spell: {uuid: "Compendium.dnd5e.spells24.Item.testFright000001"}, ...data})});
  const once = "The beast can't take this action again until the start of its next turn.";
  const {actor} = creature([feature("Test Burst", once, {a: activity("save", {...save, ...legendary})}),
    feature("Test Gaze", `The beast casts Test Fright. ${once}`, casts(legendary)), feature("Test Roar", "", {a: activity("save", {...save, ...legendary})}),
    feature("Spellcasting", "", casts({}))], undefined, {spells: {testFright000001: fright}});
  const costs = actor.items.filter(entry => entry.system.definition).map(entry => entry.system.definition.costs.allOf);
  const leg = {capability: "legendary-action", amount: 1};
  assert.deepEqual(costs, [[leg, {capability: "once-test-burst", amount: 1}], [leg, {capability: "once-test-gaze", amount: 1}], [leg],
    [{capability: "action", amount: 1}]]);
  const pools = actor.items.flatMap(entry => entry.system.ruleElements).filter(rule => rule.type === "GrantResource").map(rule => rule.data);
  assert.deepEqual(pools.map(({resourceId, maximum, recovery}) => [resourceId, maximum, recovery]), [["once-test-burst", 1, "turn"], ["once-test-gaze", 1, "turn"]]);
  const system = left => ({resources: {}, pools: [{id: "legendary-action", value: 2, max: 3}, {id: "once-test-burst", value: left, max: 1}]});
  assert.deepEqual([1, 0].map(left => resolveActorResourcePayment({actorSystem: system(left), cost: {allOf: costs[0]}}).ok), [true, false]);
});
