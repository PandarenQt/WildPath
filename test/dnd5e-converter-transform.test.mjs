import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {convertItem, creatureFormsOf, speedForm, teleportBurst, unwillingSaveOutcomes} from "../scripts/content/dnd5e-to-wildpath.mjs";
import {validateActionDefinition} from "../module/helpers/action-definitions.mjs";
import {evaluatePredicate} from "../module/helpers/predicates.mjs";
import {grantedMovementFromRuleElements} from "../module/helpers/rule-elements.mjs";
import {assertReads} from "./fixtures/converter-reads.mjs";

// Gap-analysis fw-transform: True Polymorph's creature into creature and Animal Shapes' willing targets.
const SRD = {license: "CC-BY-4.0", rules: "2024", book: ""};
const activity = (type, data={}) => ({_id: `act${type}`, type, sort: 0, activation: {type: "action", override: false},
  range: {override: false}, target: {override: false, template: {}, affects: {}}, effects: [], consumption: {targets: []}, ...data});
const form = (id, name, cr, type, size) => ({uuid: `Compendium.wildpath.srd-creatures.Actor.${id}`, name, cr, type, size});
const FORMS = [form("wolf", "Wolf", 0.25, "beast", "medium"), form("guard", "Guard", 0.125, "humanoid", "medium"),
  form("elephant", "Elephant", 4, "beast", "huge"), form("tiger", "Tiger", 1, "beast", "large"),
  form("mammoth", "Mammoth", 6, "beast", "huge"), form("dragon", "Young Red Dragon", 10, "dragon", "large")];
const ALLIED_FAILS = [{type: "RollOutcome", data: {domains: ["save"], outcome: "automatic-failure"},
  predicate: {equals: {path: "save.allied", value: true}}}];

test("unwillingSaveOutcomes: a save only an unwilling creature makes fails for its user and its allies", () => {
  assertReads(unwillingSaveOutcomes, {
    reads: [{name: "True Polymorph", text: "A creature that is not willing can resist. An unwilling creature can make a Wisdom saving throw to resist.",
      expected: ALLIED_FAILS},
    {name: "homebrew, another save", text: "An unwilling creature can make a Charisma saving throw, ending the shift on a success.",
      expected: ALLIED_FAILS},
    {name: "Enlarge/Reduce's wording", text: "If the target is an unwilling creature, it can make a Strength saving throw to resist.",
      expected: ALLIED_FAILS},
    {name: "an unwilling target (Plane Shift)", text: "An unwilling target can make an Agility saving throw; on a success it stays.",
      expected: ALLIED_FAILS},
    {name: "must succeed (Resilient Sphere)", text: "An unwilling creature must succeed on a Dexterity saving throw or be trapped.",
      expected: ALLIED_FAILS},
    {name: "a success shields an unwilling creature (Levitate)", text: "An unwilling creature that succeeds on a Constitution saving throw is unaffected.",
      expected: ALLIED_FAILS}],
    misses: [{name: "every target saves (Polymorph)", text: "The target must succeed on a Wisdom saving throw or change shape."},
      {name: "binding an unwilling creature (a rope)", text: "You can tie up an unwilling creature only while it is Grappled."},
      {name: "willing only", text: "Choose a willing creature; it can make a Wisdom saving throw at the end of each turn."}]});
});

test("True Polymorph: any converted creature its caster chooses, Temporary Hit Points that vanish rather than end it, a willing creature's save failed", () => {
  const spell = {_id: "testTruePolymo01", name: "True Polymorph", type: "spell", img: "systems/dnd5e/icons/spell.webp", effects: [],
    system: {source: SRD, identifier: "true-polymorph", level: 9, preparation: {mode: "prepared"}, properties: ["vocal", "concentration"],
      activation: {type: "action"}, range: {value: "30", units: "ft"}, target: {affects: {type: "creatureOrObject", count: "1"}, template: {}},
      duration: {value: "1", units: "hour"},
      description: {value: "<p>You reshape a creature you see into another creature. An unwilling creature can make a Wisdom saving throw, and"
        + " on a success it keeps its shape.</p>"},
      activities: {a: activity("save", {save: {ability: ["wis"], dc: {calculation: "spellcasting", formula: ""}}})}}};
  const [item] = convertItem(spell, {forms: FORMS}).items;
  const {transform, configuration, save} = item.system.definition;
  assert.equal(validateActionDefinition(item.system.definition).ok, true);
  assert.deepEqual([transform.targets, transform.temporaryHealth, transform.untilTemporaryHealthLost, transform.concentration,
    transform.keepItemTypes, transform.limits], [true, "form", false, true, [], undefined], "the target's own rank caps it, not a number");
  const choice = configuration.find(entry => entry.id === "form");
  assert.equal(choice.label, "Creature");
  assert.equal(choice.options.length, FORMS.length, "every type, a Dragon and a Humanoid too");
  assert.deepEqual(save.rollOutcomes, ALLIED_FAILS);
  assert.ok(item.flags.wildpath.conversion.notes.some(note => /object form/u.test(note)), "its object forms stay by hand");
  assert.equal(convertItem(spell).items[0].system.definition.transform, undefined, "no forms to choose: a marker instead");
  // Polymorph keeps its Beasts and its plain save.
  const polymorph = {...spell, _id: "testPolymorph002", name: "Polymorph", system: {...spell.system, identifier: "polymorph",
    description: {value: "<p>The target must succeed on a Wisdom saving throw or change shape.</p>"}}};
  const [beast] = convertItem(polymorph, {forms: FORMS, beasts: FORMS.filter(entry => entry.type === "beast")}).items;
  assert.deepEqual(beast.system.definition.configuration.find(entry => entry.id === "form").options.length, 4);
  assert.equal(beast.system.definition.save.rollOutcomes, undefined);
  assert.equal(beast.system.definition.transform.untilTemporaryHealthLost, undefined, "its Temporary Hit Points running out end it");
  // The read is any save's, not only a transform's (Enlarge/Reduce's wording).
  const shrink = {...spell, _id: "testShrinking01", name: "Shrinking", system: {...spell.system, identifier: "shrinking",
    description: {value: "<p>A creature shrinks. If the target is an unwilling creature, it can make a Constitution saving throw.</p>"}}};
  const shrunk = convertItem(shrink, {forms: FORMS}).items[0].system.definition;
  assert.deepEqual([shrunk.transform, shrunk.save.rollOutcomes], [undefined, ALLIED_FAILS]);
});

test("Animal Shapes: willing targets, each into the one Large or smaller Beast of CR 4 or lower chosen, for 24 hours", () => {
  const spell = {_id: "testAnimalShap01", name: "Animal Shapes", type: "spell", img: "systems/dnd5e/icons/spell.webp", effects: [],
    system: {source: SRD, identifier: "animal-shapes", level: 8, preparation: {mode: "prepared"}, properties: ["vocal", "somatic"],
      activation: {type: "action"}, range: {value: "30", units: "ft"}, target: {affects: {type: "willing", count: ""}, template: {}},
      duration: {value: "24", units: "hour"},
      description: {value: "<p>Pick any number of willing creatures in range; each becomes a Beast you choose.</p>"},
      activities: {a: activity("utility")}}};
  const [item] = convertItem(spell, {forms: FORMS}).items;
  const definition = item.system.definition;
  assert.equal(validateActionDefinition(definition).ok, true);
  assert.deepEqual(definition.transform, {choiceId: "form", targets: true, keepItemTypes: ["feature"], temporaryHealth: "form",
    untilTemporaryHealthLost: false, limits: {challenge: 4}, duration: {value: 24, units: "hours"}});
  assert.deepEqual(definition.configuration.find(entry => entry.id === "form").options.map(option => option.label),
    ["Wolf (CR 0.25)", "Tiger (CR 1)"], "no Humanoid, nothing Huge, nothing above CR 4");
  assert.deepEqual([definition.targeting.type, definition.targeting.notHostile, definition.range.normal.value], ["multiple", true, 30]);
  assert.equal(definition.save, undefined);
  assert.ok(item.flags.wildpath.conversion.notes.some(note => /one form for every target/u.test(note)));
  assert.equal(item.flags.wildpath.conversion.notes.some(note => note.startsWith("not automated")), false);
  assert.equal(convertItem(spell).items[0].system.definition.transform, undefined, "no forms: its cost only");
});

test("creatureFormsOf keeps a creature's size, when it has one", () => {
  const npc = (_id, size) => ({_id, name: _id, type: "npc", system: {details: {cr: 1, type: {value: "beast"}}, traits: {size}}});
  assert.deepEqual(creatureFormsOf([npc("tiger", "lg"), npc("odd", "")], document => document._id).map(entry => entry.size),
    [undefined, "large"]);
});

test("teleportBurst reads a burst where its creature was or lands, and neither a plain teleport nor a burst elsewhere", () => {
  assertReads(teleportBurst, {reads: [
    {name: "Deathly Teleport", text: "The lich teleports up to 60 ft. to an unoccupied space it can see, and each creature within 10 ft. of the space it left takes 11 (2d10) Necrotic damage.",
      expected: {distance: 60, around: 10, at: "start"}},
    {name: "Radiant Teleport", text: "The solar teleports up to 60 feet to an unoccupied space it can see. Dexterity Saving Throw: DC 25, each creature in a 10-foot Emanation originating from the solar at its destination space.",
      expected: {distance: 60, around: 10, at: "landing"}}],
  misses: [{name: "a teleport alone", text: "The mage teleports up to 30 feet to an unoccupied space it can see."},
    {name: "an Emanation where it stands", text: "The azer teleports up to 30 feet to an unoccupied space it can see. Each creature in a 5-foot Emanation originating from the azer burns."}]});
});

test("speedForm reads a form that changes only size and Speed, and no other shape-shift", () => {
  const bat = "it shape-shifts into a Tiny bat (Speed 5 ft., Fly Speed 30 ft.) or a Medium cloud of mist (Speed 5 ft., Fly Speed 20 ft. [hover]), or it returns to its vampire form.";
  assertReads(speedForm, {reads: [{text: `${bat} Its game statistics, other than its size and Speed, are unchanged.`, expected: {form: "bat", fly: 30, other: "cloud of mist"}}],
    misses: [{name: "nothing said of its statistics", text: bat},
      {name: "a Werewolf's", text: "The werewolf shape-shifts into a Large wolf-humanoid hybrid form or a Medium wolf. Its game statistics, other than its size, are the same in each form."}]});
});

test("the Vampire's Shape-Shift is its own transformation: the bat's Speeds, its statistics kept, its vampire-form attacks barred", () => {
  const vampire = JSON.parse(readFileSync("packs/_source/srd-creatures/vampire-mmVampire0000000.json", "utf8"));
  const named = name => vampire.items.find(item => item.name.startsWith(name));
  const {definition, ruleElements} = named("Shape-Shift").system;
  assert.deepEqual(validateActionDefinition(definition).errors, []);
  const {formRef, ...policy} = definition.transform;
  assert.deepEqual([definition.summon, formRef.endsWith("mmBat00000000000"), policy], [undefined, true, {takes: ["resources.movement.base"],
    keepItemTypes: ["feature", "gear", "action"], copies: [], keepsSpellcasting: true, status: "shape-shift"}]);
  const revert = vampire.items.find(item => item.name === "Shape-Shift (Revert)").system.definition;
  assert.deepEqual([revert.transform, revert.costs], [{revert: true}, {allOf: [{capability: "bonus-action", amount: 1}]}]);
  const flies = conditions => grantedMovementFromRuleElements([{ruleElements}], {conditions});
  assert.deepEqual([flies([]), flies(["shape-shift"]).map(({mode, distance}) => [mode, distance])], [[], [["fly", 30]]], "only in the form");
  const usable = (name, conditions) => {
    const {requires} = named(name).system.definition;
    return !requires || evaluatePredicate(requires, {conditions}).ok;
  };
  assert.deepEqual(["Multiattack", "Grave Strike", "Bite"].map(name => [usable(name, []), usable(name, ["shape-shift"])]),
    [[true, false], [true, false], [true, true]], "\"Bat or Vampire Form Only\" stays usable");
});
