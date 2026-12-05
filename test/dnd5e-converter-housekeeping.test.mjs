import {test} from "node:test";
import assert from "node:assert/strict";
import {convertItem, restatedActivity, stableId} from "../scripts/content/dnd5e-to-wildpath.mjs";
import {assertReads} from "./fixtures/converter-reads.mjs";

// Synthetic documents in dnd5e 6.x's shape (mechanics only, in our own words), not copies of any compendium: activities
// that do nothing of their own, and drain rolls and failures already converted elsewhere.
const SRD = {license: "CC-BY-4.0", rules: "2024", book: ""};
const activity = (type, data={}) => ({_id: `act${type}`, type, sort: 0, activation: {type: "action", override: false},
  range: {override: false}, target: {override: false, template: {}, affects: {}}, effects: [], consumption: {targets: []}, ...data});
const doc = (type, name, identifier, system={}) => ({_id: identifier.replace(/-/g, "").padEnd(16, "0").slice(0, 16), name, type,
  img: "icons/svg/item-bag.svg", effects: [], system: {source: SRD, identifier, description: {value: ""}, properties: [], ...system}});
const blankAttack = (data={}) => activity("attack", {attack: {type: {}}, damage: {parts: []}, description: {}, ...data});
const cast = activity("cast", {_id: "actcast", spell: {uuid: "Compendium.dnd5e.spells24.Item.phbsplFear000000"}});
const save = (data={}) => activity("save", {_id: "actsave", save: {ability: ["wis"], dc: {formula: "15"}}, damage: {parts: []}, ...data});
const noDamage = {damage: {base: {number: null, denomination: 0, custom: {enabled: false}, bonus: ""}}};

test("an activity that does nothing of its own is read as restated: a blank default attack, a cast's wordless save", () => {
  assertReads(({document, activity: entry}) => restatedActivity(document, entry), {none: false, reads: [
    {name: "a focus's blank attack", expected: true, text: {document: doc("weapon", "Tome", "tome", {...noDamage, properties: ["foc"]}),
      activity: blankAttack()}},
    {name: "gear's blank attack beside its casts", expected: true, text: {document: doc("equipment", "Rod", "rod",
      {activities: {a: blankAttack(), b: cast}}), activity: blankAttack()}},
    {name: "a nameless save beside a cast, its text naming no save", expected: true, text: {document: doc("equipment", "Charm", "charm",
      {description: {value: "<p>As an action, you can cast a spell from the charm once a day.</p>"}, activities: {a: cast, b: save()}}),
    activity: save()}},
    {name: "a self-only spell's attack", expected: true, text: {document: doc("spell", "Planar Step (self only)", "planar-step"),
      activity: blankAttack({attack: {type: {value: "melee", classification: "spell"}}})}}],
  misses: [
    {name: "a weapon with damage of its own", text: {document: doc("weapon", "Club", "club", {damage: {base: {number: 1, denomination: 4}}}),
      activity: blankAttack()}},
    {name: "a flat custom damage", text: {document: doc("weapon", "Bite", "bite", {damage: {base: {denomination: 0,
      custom: {enabled: true, formula: "1"}}}}), activity: blankAttack()}},
    {name: "an attack with a type (an unarmed strike)", text: {document: doc("weapon", "Fist", "fist", noDamage),
      activity: blankAttack({attack: {type: {value: "melee", classification: "unarmed"}}})}},
    {name: "an attack with an effect", text: {document: doc("weapon", "Lasso", "lasso", noDamage), activity: blankAttack({effects: [{_id: "e"}]})}},
    {name: "a named attack", text: {document: doc("equipment", "Rod", "rod"), activity: blankAttack({name: "Jab"})}},
    {name: "a spell's attack", text: {document: doc("spell", "Touch", "touch"), activity: blankAttack()}},
    {name: "a save its text names", text: {document: doc("equipment", "Ring", "ring", {description: {value: "<p>Each creature makes a "
      + "Wisdom saving throw.</p>"}, activities: {a: cast, b: save()}}), activity: save()}},
    {name: "a named save beside a cast", text: {document: doc("equipment", "Charm", "charm", {activities: {a: cast, b: save({name: "Backlash"})}}),
      activity: save({name: "Backlash"})}},
    {name: "a save with no cast beside it", text: {document: doc("equipment", "Charm", "charm", {activities: {b: save()}}), activity: save()}}]});
});

test("a restated activity is left out: no rolled attack, no wordless save, its casts and uses kept", () => {
  const tome = convertItem(doc("weapon", "Tome", "tome", {...noDamage, properties: ["foc"], activities: {a: blankAttack()}}));
  assert.deepEqual([tome.items.map(item => item.type), tome.notes], [["feature"], []], "a feature, not a rolled attack");

  const fear = {_id: "phbsplFear000000", name: "Fear", type: "spell", img: "icons/svg/terror.svg", effects: [], system: {source: SRD, level: 3,
    identifier: "fear", description: {value: "<p>Each creature in a cone makes a Wisdom saving throw.</p>"}, properties: [],
    activation: {type: "action", value: 1}, range: {units: "self"}, activities: {s: save({target: {override: false, template: {type: "cone",
      size: "30", units: "ft"}, affects: {type: "creature"}}})}}};
  const rod = convertItem(doc("equipment", "Rod", "rod", {uses: {max: "3", recovery: [{period: "dawn", type: "recoverAll"}]},
    activities: {a: blankAttack(), b: {...cast, consumption: {targets: [{type: "itemUses", value: "1"}]}}}}), {spells: {phbsplFear000000: fear}});
  const actions = rod.items.filter(item => item.type === "action");
  assert.equal(actions.some(item => item.system.definition.attack), false, "no blank attack");
  assert.equal(actions.length, 1);
  assert.equal(rod.notes.some(note => note.startsWith("rolled (attack)")), false);
  assert.equal(actions[0].system.definition.costs.allOf.some(cost => cost.capability === "rod"), true, "its cast still spends a use");
  // The blank attack held the rod's own id, so its gear keeps the id it had: an old grant of that attack never grants the gear.
  const [gear] = rod.items.filter(item => item.type === "gear");
  assert.equal(gear._id, stableId("rod0000000000000:gear"));
  assert.equal(rod.items.some(item => item._id === "rod0000000000000"), false);

  // An Action after a left-out first activity keeps the id it had beside it (its place, not the document's id), and the gear
  // and its other Actions keep theirs: no id moves to another document.
  const use = activity("utility", {_id: "actuse", sort: 1, name: "Glow"});
  const glow = convertItem(doc("equipment", "Rod", "rod", {activities: {a: blankAttack(), b: use}}));
  assert.deepEqual(glow.items.map(item => [item.type, item._id]),
    [["gear", stableId("rod0000000000000:gear")], ["action", stableId("rod0000000000000:1")]]);

  const charm = convertItem(doc("equipment", "Charm", "charm", {description: {value: "<p>You can cast a spell from the charm.</p>"},
    uses: {max: "1", recovery: [{period: "lr", type: "recoverAll"}]},
    activities: {a: {...cast, consumption: {targets: [{type: "itemUses", value: "1"}]}}, b: save({target: {override: false, affects: {type: "self"}}})}}),
  {spells: {phbsplFear000000: fear}});
  assert.equal(charm.notes.some(note => note.startsWith("save: a failure marks its creature")), false, "the spell's save, not its own");
  assert.equal(charm.items.filter(item => item.type === "action").length, 1);

  // A stat block's "(self only)" copy of a spell whose only activity attacks another creature: used, nothing rolled.
  const step = convertItem(doc("spell", "Planar Step (self only)", "planar-step", {level: 7, activation: {type: "action", value: 1},
    range: {units: "self"}, description: {value: "<p>You step to another plane. Or make a melee spell attack to send a creature there.</p>"},
    activities: {a: blankAttack({attack: {type: {value: "melee", classification: "spell"}}})}}));
  const [used] = step.items.filter(item => item.type === "action");
  assert.equal(used.system.definition.attack, undefined);
  assert.deepEqual(step.notes, ["not automated: using it spends its cost; its description says the rest"]);
});

test("a passive roll of the dice its converted drain rolls is that drain's; another passive roll keeps its note", () => {
  const text = {description: {value: "<p><em>Constitution Saving Throw</em>: DC 17. <em>Failure</em>: The target's Hit Point maximum "
    + "decreases by 10 ([[/r 3d6]]).</p>"}};
  const roll = formula => activity("utility", {_id: "actroll", name: "Roll Loss", activation: {type: "", override: false},
    roll: {formula, name: "Roll Loss"}});
  const drain = convertItem(doc("feat", "Withering Gaze", "withering-gaze", {...text, activities: {a: save({save: {ability: ["con"],
    dc: {formula: "17"}}}), b: roll("3d6")}}));
  assert.deepEqual(drain.notes, [], "the roll restates the drain's own dice");
  const other = convertItem(doc("feat", "Withering Gaze", "withering-gaze", {...text, activities: {a: save({save: {ability: ["con"],
    dc: {formula: "17"}}}), b: roll("2d6")}}));
  assert.deepEqual(other.notes, ["\"Roll Loss\" is passive or triggered: not automated"], "dice the drain does not roll");
});

test("a failure whose every clause is converted gives no catch-all note, by its identifier (the DMG's mucus too)", () => {
  const mucus = identifier => convertItem(doc("consumable", "Mucus", identifier, {type: {value: "poison"}, description: {value: "<p>A creature "
    + "must succeed on a DC 13 Constitution saving throw or have the &amp;Reference[Poisoned apply=false] condition for 1 minute.</p>"},
  activities: {a: save({save: {ability: ["con"], dc: {formula: "13"}}})}}));
  assert.deepEqual(mucus("carrion-crawler-mucus").notes, []);
  assert.deepEqual(mucus("other-mucus").notes, ["save: a failure gives poisoned (its text); the rest is by hand"]);
});
