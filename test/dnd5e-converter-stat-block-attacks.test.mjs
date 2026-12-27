import {test} from "node:test";
import assert from "node:assert/strict";
import {readdirSync, readFileSync} from "node:fs";
import {convertActor, multiattackPlans, oncePerRound} from "../scripts/content/dnd5e-to-wildpath.mjs";
import {attackAbility, damageMultiplier} from "../module/helpers/combat-statistics.mjs";
import {rollOutcomesFromRuleElements} from "../module/helpers/rule-elements.mjs";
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

const burst = name => feature(name, "Each creature.", {a: activity("save", {save: {ability: ["con"], dc: {calculation: "con"}}, damage: {parts: [], onSave: "half"},
  target: {override: false, template: {}, affects: {type: "creature", count: "1"}}})});
const restored = system => system.definition.restores.map(({resourceId, amount}) => [resourceId, amount]);

test("a Multiattack's \"X or Y attacks\" is one count both may be paid from", () => {
  const names = ["Claw", "Test Ray", "Tail"];
  assertReads(text => multiattackPlans(text, names), {reads: [
    {text: "The beast makes two Claw or Test Ray attacks.", expected: [[{names: ["Claw", "Test Ray"], amount: 2}]]},
    {text: "The beast makes one Tail attack and one Claw or Test Ray attack.",
      expected: [[{names: ["Tail"], amount: 1}, {names: ["Claw", "Test Ray"], amount: 1}]]}],
  misses: [{text: "The beast makes two Claw or Fire Spit attacks."}]});
  const {action} = creature([multiattack("The beast makes two Claw or Test Ray attacks. It can replace one attack with a use of Test Howl."),
    strike("Claw"), strike("Test Ray"), strike("Tail"), burst("Test Howl")]);
  assert.deepEqual(restored(action("Multiattack")), [["multiattack", 2], ["multiattack-replace", 1]]);
  assert.deepEqual(["Claw", "Test Ray", "Tail", "Test Howl"].map(name => ways(action(name))),
    [["multiattack", "action"], ["multiattack", "action"], ["action"], ["multiattack-replace+multiattack", "action"]]);
  // Two such counts of different attacks do not share a pool.
  const pairs = creature([multiattack("The beast makes one Claw or Tail attack and two Bite or Horn attacks."), ...["Claw", "Tail", "Bite", "Horn"].map(name => strike(name))]);
  assert.deepEqual(restored(pairs.action("Multiattack")), [["multiattack-claw-or-tail", 1], ["multiattack-bite-or-horn", 2]]);
  assert.deepEqual(ways(pairs.action("Horn")), ["multiattack-bite-or-horn", "action"]);
});

test("a Multiattack that makes attacks \"or uses\" something is one Action for each, never both", () => {
  const {action} = creature([multiattack("The beast makes three Claw attacks or uses Test Howl twice."), strike("Claw"), burst("Test Howl")]);
  assert.deepEqual([restored(action("Multiattack (3 Claw)")), restored(action("Multiattack (2 Test Howl)"))], [[["multiattack-claw", 3]], [["multiattack-test-howl", 2]]]);
  const both = creature([multiattack("The beast makes three Claw attacks and uses Test Howl twice."), strike("Claw"), burst("Test Howl")]);
  assert.deepEqual(restored(both.action("Multiattack")), [["multiattack-claw", 3], ["multiattack-test-howl", 2]]);
});

test("a use that replaces two attacks costs two of them", () => {
  const {action} = creature([multiattack("The beast makes three Claw attacks. It can replace two attacks with a use of Test Howl."), strike("Claw"), burst("Test Howl")]);
  assert.deepEqual(restored(action("Multiattack")), [["multiattack-claw", 3], ["multiattack-replace", 1]]);
  const [way] = action("Test Howl").definition.costs.anyOf;
  const pay = (claws, replaces) => resolveActorResourcePayment({actorSystem: {resources: {}, pools: [{id: "multiattack-claw", value: claws, max: 3},
    {id: "multiattack-replace", value: replaces, max: 1}]}, cost: {allOf: way}}).ok;
  assert.deepEqual([pay(3, 1), pay(1, 1), pay(3, 0)], [true, false, false], "one attack is left after it, and it is used once");
  const two = creature([multiattack("The beast makes one Claw attack and one Tail attack. It can replace two attacks with a use of Test Howl."),
    strike("Claw"), strike("Tail"), burst("Test Howl")]);
  assert.deepEqual(ways(two.action("Test Howl")), ["multiattack-replace+multiattack-claw+multiattack-tail", "action"]);
});

test("a Multiattack's use is the Action it names, not an attack whose name is part of it", () => {
  const {action} = creature([multiattack("The beast makes two Chain attacks and uses Test Summon Chain."), strike("Chain"), burst("Test Summon Chain")]);
  assert.deepEqual(ways(action("Chain")), ["multiattack-chain", "action"]);
  assert.deepEqual(ways(action("Test Summon Chain")), ["multiattack-test-summon-chain", "action"]);
});

const FOLDER = new URL("../packs/_source/srd-creatures/", import.meta.url);
const srdCreatures = () => readdirSync(FOLDER).filter(name => name.endsWith(".json")).map(file => JSON.parse(readFileSync(new URL(file, FOLDER), "utf8")));

test("every attack an SRD creature's Multiattack names can be paid from it", () => {
  const bare = name => name.replace(/\s*\(.*\)\s*$/u, "");
  const unpaid = [];
  for ( const {name, items=[]} of srdCreatures() ) {
    const text = items.find(entry => entry.name.startsWith("Multiattack"))?.system.description ?? "";
    for ( const entry of items ) if ( entry.system.definition?.attack && !entry.flags.wildpath.source.castBy && text.includes(bare(entry.name))
      && !JSON.stringify(entry.system.definition.costs).includes('"multiattack') ) unpaid.push(`${name}: ${entry.name}`);
  }
  assert.deepEqual(unpaid, []);
});

test("damage dnd5e left without a type has the SRD's, in its text too; the same item elsewhere is untouched", () => {
  const axe = {...strike("Frost Axe"), _id: "mmFrostAxe000000"};
  axe.system.damage.base.types = [];
  axe.system.activities.a.damage.parts = [{number: 2, denomination: 8, types: ["cold"]}];
  axe.system.description.value = "[[/attack extended]]. [[/damage average extended]].";
  const types = system => system.definition.damage.map(part => part.damageType);
  const giant = creature([axe], "mmFrostGiant0000").action("Frost Axe");
  assert.deepEqual(types(giant), ["slashing", "cold"]);
  assert.match(giant.description, /Slashing/u);
  assert.deepEqual(types(creature([axe]).action("Frost Axe")), ["untyped", "cold"]);
});

test("a Recharge its only activity spends nothing of is spent by it; one of several activities, or other uses, are left", () => {
  const rock = (uses, activities) => {
    const thrown = strike("Rock", {range: {value: 25, long: 50, reach: null}});
    return creature([{...thrown, system: {...thrown.system, uses, activities: activities ?? thrown.system.activities}}]).actor.items
      .find(entry => entry.system.definition?.attack).system.definition.costs;
  };
  const recharge = {max: "1", recovery: [{period: "recharge", type: "recoverAll", formula: "6"}]};
  const action = {capability: "action", amount: 1};
  assert.deepEqual(rock(recharge), {allOf: [action, {capability: "rock", amount: 1}]});
  assert.deepEqual(rock({max: "1", recovery: [{period: "lr", type: "recoverAll"}]}), {allOf: [action]});
  const [throwIt] = Object.values(strike("Rock").system.activities);
  assert.deepEqual(rock(recharge, {a: throwIt, b: activity("utility", {name: "Gather"})}), {allOf: [action]});
});

test("Siege Monster doubles its creature's damage to an object, not to a creature", () => {
  const trait = item("feat", "Siege Monster", "The beast deals double damage to objects and structures.", {identifier: "siege-monster", activities: {}});
  const {actor} = creature([trait, strike("Slam")]);
  const beast = {items: actor.items, effects: [], getRollOutcomes: (domains, {context}) => rollOutcomesFromRuleElements(
    actor.items.map(entry => ({ruleElements: entry.system.ruleElements ?? []})), {domains, context})};
  const slam = actor.items.find(entry => entry.name === "Slam").system.definition;
  const times = targetType => damageMultiplier(beast, slam, {contextOf: () => ({attack: {targetType}})});
  assert.deepEqual([times("object"), times("humanoid")], [2, 1]);
});

test("an SRD creature's damage has a type, but for a wound's lost Hit Points, and some Action spends each Recharge", () => {
  const untyped = [], unspent = [];
  for ( const {name, items=[]} of srdCreatures() ) {
    const costs = JSON.stringify(items.map(entry => entry.system.definition?.costs ?? null));
    for ( const entry of items ) {
      if ( JSON.stringify(entry.system).includes('"damageType":"untyped"') ) untyped.push(`${name}: ${entry.name}`);
      for ( const {data} of entry.system.ruleElements ?? [] ) if ( data?.recharge && !costs.includes(`"${data.resourceId}"`) ) unspent.push(`${name}: ${data.label}`);
    }
  }
  assert.deepEqual(untyped, ["Bearded Devil: Infernal Glaive (save)", "Horned Devil: Infernal Tail (Save)"]);
  assert.deepEqual(unspent, []);
});
