import {test} from "node:test";
import assert from "node:assert/strict";
import {aimedFiring, convertItem} from "../scripts/content/dnd5e-to-wildpath.mjs";
import {assertReads} from "./fixtures/converter-reads.mjs";

// Gap-analysis G2 read-siege: a weapon loaded and aimed before each shot. Synthetic documents in dnd5e's shape; all
// wording is our own.
const SOURCE = {book: "", license: "", rules: "2024"};
let serial = 0;
const activity = (type, name, data={}) => ({_id: `act${type}${serial++}`.padEnd(16, "0").slice(0, 16), type, sort: serial, name,
  activation: {type: "action", override: false, condition: ""}, range: {override: false},
  target: {override: false, template: {}, affects: {}}, effects: [], consumption: {targets: []}, ...data});
const load = () => activity("utility", "Load", {consumption: {targets: [{type: "itemUses", value: "-1", target: ""}]}});
const aim = () => activity("utility", "Aim");
const shot = (name, spend="1") => activity("attack", name, {attack: {flat: true, bonus: "6"},
  consumption: {targets: spend ? [{type: "itemUses", value: spend, target: ""}] : []}});
const weapon = (name, text, activities, uses={max: "1", spent: 1, recovery: []}) => ({
  _id: `w${name.replace(/\W/g, "")}`.padEnd(16, "0").slice(0, 16), name, type: "weapon", effects: [],
  system: {identifier: "", source: SOURCE, type: {value: "siege", baseItem: ""}, uses, damage: {base: {number: 3, denomination: 10, types: ["piercing"]}},
    description: {value: `<p>${text}</p>`}, activities: Object.fromEntries(activities.map(entry => [entry._id, entry]))}});
const BOLT = "Big Bolt (Requires Load and Aim). A ranged attack. A crew loads it with the Utilize action, and aiming it requires another "
  + "Utilize action. Then the Big Bolt can be fired.";

test("a weapon aimed before each shot is read from its text and activities", () => {
  assertReads(aimedFiring, {
    reads: [
      {name: "one load, one aim", text: weapon("Bolt Thrower", BOLT, [load(), aim(), shot("Big Bolt")]),
        expected: {aims: 1, aim: "Aim", fires: ["Big Bolt"]}},
      {name: "two more aims", text: weapon("Rock Sling", "Heavy Rock (Requires Load and Aim). Loading it takes two Utilize actions, and aiming "
        + "it requires two more Utilize actions.", [aim(), load(), shot("Heavy Rock", "2")], {max: "2", recovery: []}),
        expected: {aims: 2, aim: "Aim", fires: ["Heavy Rock"]}},
      {name: "aim only, no uses", text: weapon("Spark Gun", "Spark Orb (Requires Aim). Aiming a Spark Gun requires the Utilize action.",
        [aim(), shot("Spark Orb", "")], {max: ""}),
        expected: {aims: 1, aim: "Aim", fires: ["Spark Orb"]}}
    ],
    misses: [
      {name: "no aiming sentence", text: weapon("Bolt Thrower", "Big Bolt (Requires Load and Aim). Fire it.", [load(), aim(), shot("Big Bolt")])},
      {name: "no Aim activity", text: weapon("Bolt Thrower", BOLT, [load(), shot("Big Bolt")])},
      {name: "no activity requiring aim", text: weapon("Bolt Thrower", BOLT.replace(" (Requires Load and Aim)", ""), [load(), aim(), shot("Big Bolt")])}
    ]
  });
});

test("Aim fills an aimed pool its firing Action spends whole, beside the loaded pool its Load fills", () => {
  const rock = weapon("Rock Sling", "Heavy Rock (Requires Load and Aim). Loading it takes two Utilize actions, and aiming it requires two more "
    + "Utilize actions.", [aim(), load(), shot("Heavy Rock", "2")], {max: "2", recovery: []});
  const result = convertItem(rock, {licensed: () => true});
  const byName = name => result.items.find(item => item.name === `Rock Sling (${name})`);
  const pool = {schemaVersion: 1, id: "rock-sling-aimed-uses", type: "GrantResource",
    data: {resourceId: "rock-sling-aimed", label: "Rock Sling (Aimed)", maximum: 2, recovery: "none"}};
  assert.deepEqual(byName("Aim").system.definition.restores, [{resourceId: "rock-sling-aimed", amount: 1, refuseWhenFull: true}]);
  assert.deepEqual(byName("Heavy Rock").system.definition.costs.allOf,
    [{capability: "action", amount: 1}, {capability: "rock-sling", amount: 2}, {capability: "rock-sling-aimed", amount: 2}]);
  for ( const name of ["Aim", "Heavy Rock"] ) {
    assert.deepEqual(byName(name).system.ruleElements.find(rule => rule.data?.resourceId === "rock-sling-aimed"), pool);
  }
  // Load still fills only the loaded pool, and carries no aimed pool.
  assert.deepEqual(byName("Load").system.definition.restores, [{resourceId: "rock-sling", amount: 1, refuseWhenFull: true}]);
  assert.ok(!byName("Load").system.ruleElements.some(rule => rule.data?.resourceId === "rock-sling-aimed"));
  // Aim, filling a pool another Action spends, is narrative now, as Load is.
  assert.ok(byName("Aim").flags.wildpath.conversion.notes.every(note => !note.startsWith("not automated (utility):")));
  assert.ok(!result.notes.includes("not automated (utility): using it spends its cost; its description says the rest"));

  // Aim only, with no uses of its own: the aimed pool is its only gate.
  const spark = convertItem(weapon("Spark Gun", "Spark Orb (Requires Aim). Aiming a Spark Gun requires the Utilize action.",
    [aim(), shot("Spark Orb", "")], {max: ""}), {licensed: () => true});
  const orb = spark.items.find(item => item.name === "Spark Gun (Spark Orb)");
  assert.deepEqual(orb.system.definition.costs.allOf, [{capability: "action", amount: 1}, {capability: "spark-gun-aimed", amount: 1}]);

  // A shot spending "activityUses" with no uses of its own spends the item's: its Load, refilling them, is narrative too.
  const lob = activity("attack", "Big Lob", {attack: {flat: true, bonus: "5"}, consumption: {targets: [{type: "activityUses", value: "2", target: ""}]}});
  const hurler = convertItem(weapon("Hurler", "Big Lob (Requires Load and Aim). On a hit it deals 3d10 Bludgeoning damage. Loading it takes two "
    + "Utilize actions, and aiming it requires two more Utilize actions.", [load(), aim(), lob], {max: "2", recovery: []}), {licensed: () => true});
  const hurlerAction = name => hurler.items.find(item => item.name === `Hurler (${name})`);
  assert.deepEqual(hurlerAction("Load").system.definition.restores, [{resourceId: "hurler", amount: 1, refuseWhenFull: true}]);
  assert.ok(hurlerAction("Load").flags.wildpath.conversion.notes.every(note => !note.startsWith("not automated (utility):")));
  assert.ok(!hurler.notes.some(note => note.startsWith("not automated (utility):")));
  assert.deepEqual(hurlerAction("Big Lob").system.definition.costs.allOf,
    [{capability: "action", amount: 1}, {capability: "hurler", amount: 2}, {capability: "hurler-aimed", amount: 2}]);
  // Its shortest range, with no part to keep it, is left by hand; a weapon whose text gives none gets no such note.
  assert.ok(!hurler.notes.some(note => note.startsWith("range: no attack")));
  const lobber = convertItem(weapon("Lobber", "Big Lob (Requires Aim). Aiming it requires the Utilize action. It can't attack a target within "
    + "30 feet of it.", [aim(), activity("attack", "Big Lob", {attack: {flat: true, bonus: "5"}})], {max: ""}), {licensed: () => true});
  const minimum = "range: no attack on a target within 30 feet is by hand";
  assert.ok(lobber.items.find(item => item.name === "Lobber (Big Lob)").flags.wildpath.conversion.notes.includes(minimum));
  assert.ok(lobber.notes.includes(minimum));

  // A weapon its text does not aim is unchanged.
  const plain = convertItem(weapon("Bolt Thrower", "Big Bolt (Requires Load). Load it with the Utilize action.", [load(), aim(), shot("Big Bolt")]),
    {licensed: () => true});
  assert.ok(plain.items.every(item => !(item.system.ruleElements ?? []).some(rule => String(rule.data?.resourceId).endsWith("-aimed"))));
});
