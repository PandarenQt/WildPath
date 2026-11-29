import {test} from "node:test";
import assert from "node:assert/strict";
import {convertItem, ownAreaHitAllRead, ownAreaHitRules, sourceIncapacitatedEnding, spellWardOf} from "../scripts/content/dnd5e-to-wildpath.mjs";
import {assertReads} from "./fixtures/converter-reads.mjs";
import {validateActionDefinition} from "../module/helpers/action-definitions.mjs";
import {discoverActionConfigurationChoices, resolveActionConfiguration} from "../module/helpers/action-configuration.mjs";

// Wave E C2 (area-eligibility-bars): the chosen creature types, edge bars, sides, the widened lasting-area gate, an area
// from text and moving it from a sibling. Synthetic documents in dnd5e 6.x's shape (mechanics only).
const SRD = {license: "CC-BY-4.0", rules: "2024", book: ""};
const activity = (type, data={}) => ({_id: `act${type}${data.name ?? ""}`.replaceAll(" ", "").padEnd(16, "0").slice(0, 16), type, sort: 0,
  activation: {type: "action", override: false}, range: {override: false}, target: {override: false, template: {}, affects: {}},
  duration: {units: "inst", override: false}, effects: [], consumption: {targets: []}, ...data});
const spell = (name, text, activities, {template={}, range={units: "touch"}, duration={value: "1", units: "hour"},
  properties=["vocal", "somatic"], level=5, effects=[]}={}) => convertItem({
  _id: `test${name.replaceAll(" ", "")}`.padEnd(16, "0").slice(0, 16), name, type: "spell", img: "systems/dnd5e/icons/spell.webp", effects,
  system: {source: SRD, identifier: name.toLowerCase().replaceAll(" ", "-"), level, school: "abj", preparation: {mode: "prepared"},
    properties, activation: {type: "action"}, range, duration, target: {template, affects: {}}, description: {value: text}, activities}});
const persistenceOf = converted => converted.items[0].system.definition.area?.persistence;
const valid = definition => assert.deepEqual(validateActionDefinition(definition).errors, []);
const TYPE = "actor.system.details.type";

test("a barrier creatures other than some types can't pass or reach through bars them both ways, its reach and its press (Antilife Shell)", () => {
  const shell = (text, effects=[{_id: "marker0000000000", name: "Shell", changes: [], statuses: []}]) => spell("Shell", text,
    {a: activity("utility", {effects: [{_id: "marker0000000000"}]})}, {template: {type: "radius", size: "10", units: "ft"}, range: {units: "self"},
      properties: ["vocal", "somatic", "concentration"], effects});
  const converted = shell("<p>An aura extends from you in a 10-foot Emanation for the duration. The aura prevents creatures other than "
    + "Constructs and Undead from passing or reaching through it. An affected creature can cast spells or make attacks with Ranged or Reach "
    + "weapons through the barrier. If you move so that an affected creature is forced to pass through the barrier, the spell ends.</p>");
  const {definition} = converted.items[0].system;
  assert.deepEqual(persistenceOf(converted), {duration: {unit: "round", value: 600}, concentration: true, bars: {
    who: {not: {oneOf: {path: TYPE, values: ["construct", "undead"]}}}, moves: ["voluntary", "forced"], way: "both",
    attacks: {all: [{tagsAny: ["range:reach"]}, {notTagsAny: ["range:reach-long", "spell"]}]}, pressed: "ends"}, triggers: []});
  assert.equal(definition.area.shape, "emanation");
  assert.equal(definition.effects, undefined, "its marker is gone: the bars are its rules");
  assert.deepEqual(converted.notes, []);
  valid(definition);
  // "into" bars only the way in, and with no press sentence nothing ends it.
  const into = persistenceOf(shell("<p>The aura prevents creatures other than Undead from passing or reaching into it.</p>")).bars;
  assert.deepEqual([into.way, into.pressed, into.who.not.oneOf.values], ["in", undefined, ["undead"]]);
  // A list with a word that is no creature type is not read.
  assert.equal(persistenceOf(shell("<p>The aura prevents creatures other than Wizards and Undead from passing or reaching through it.</p>")),
    undefined);
});

const HALLOW = "<p>You touch a point and infuse an area around it with holy or unholy power. The area can have a radius up to 60 feet. "
  + "<strong>Hallowed Ward.</strong> Choose any of these creature types: Aberration, Celestial, Elemental, Fey, Fiend, or Undead. Creatures "
  + "of the chosen types can't willingly enter the area.</p>";

test("the creature types chosen when cast bar those types from walking in, kept until dispelled (Hallow)", () => {
  const converted = spell("Ward", HALLOW, {a: activity("utility")}, {template: {type: "radius", size: "60", units: "ft"},
    duration: {value: "", units: "disp"}});
  const {definition} = converted.items[0].system;
  assert.deepEqual([definition.area.shape, definition.area.size.value, definition.range.type], ["radial", 60, "touch"]);
  assert.deepEqual(definition.area.persistence, {concentration: false, bars: {who: {oneOf: {path: TYPE, values: ["{{creature-types}}"]}},
    moves: ["voluntary"], way: "in"}, triggers: []}, "no duration: until dispelled");
  const choice = definition.configuration.find(entry => entry.id === "creature-types");
  assert.deepEqual([choice.type, choice.label, choice.effects], ["select-many", "WILDPATH.PROMPT.CreatureTypes", [{type: "bindChoice"}]]);
  assert.deepEqual(choice.options.map(option => [option.value, option.label]).slice(0, 2),
    [["aberration", "WILDPATH.CREATURE_TYPES.Aberration"], ["celestial", "WILDPATH.CREATURE_TYPES.Celestial"]]);
  assert.equal(choice.options.length, 6);
  assert.deepEqual(converted.notes, ["area: what else its description says is by hand"]);
  valid(definition);
  const configured = resolveActionConfiguration({definition, actorSystem: {resources: {action: {value: 1, max: 1}}, pools: [{id: "spell-slot.5", value: 1, max: 1}]},
    choices: {"spell-slot": {resourceId: "spell-slot.5"}, "creature-types": ["fiend", "undead"]}});
  assert.equal(configured.ok, true, JSON.stringify(configured.errors));
  assert.deepEqual(configured.configuration.effectiveDefinition.area.persistence.bars.who.oneOf.values, ["fiend", "undead"]);
  // A list with a word that is no creature type gives no choice, and its ward against "the chosen types" bars nobody (by
  // hand), not everyone.
  const loose = spell("Ward", HALLOW.replace("Fiend, or Undead", "Fiend, or Wizard"), {a: activity("utility")},
    {template: {type: "radius", size: "60", units: "ft"}, duration: {value: "", units: "disp"}});
  assert.equal((loose.items[0].system.definition.configuration ?? []).some(entry => entry.id === "creature-types"), false);
  assert.equal(persistenceOf(loose), undefined);
  // Plain "Creatures can't willingly enter" bars everyone.
  assert.deepEqual(persistenceOf(spell("Ward", "<p>Creatures can't willingly enter the area.</p>", {a: activity("utility")},
    {template: {type: "radius", size: "60", units: "ft"}, duration: {value: "", units: "disp"}})).bars, {moves: ["voluntary"], way: "in"});
});

test("a ward of floor space bars teleporting in and burns the chosen types entering or ending a turn there, its type chosen (Forbiddance)", () => {
  const damage = activity("damage", {name: "Damage", activation: {type: "", condition: "creature of a chosen type enters the spell's area for "
    + "the first time on a turn or ends its turn there", override: true},
  damage: {parts: [{number: 5, denomination: "10", bonus: "", types: ["radiant", "necrotic"]}]}});
  const converted = spell("Forbid", "<p>You create a ward against magical travel that protects up to 40,000 square feet of floor space to a "
    + "height of 30 feet above the floor. For the duration, creatures can't teleport into the area. Choose one or more of the following: "
    + "Aberrations, Celestials, Elementals, Fey, Fiends, and Undead. When a creature of a chosen type enters the spell's area for the first "
    + "time on a turn or ends its turn there, the creature takes 5d10 Radiant or Necrotic damage (your choice when you cast this spell).</p>",
  {a: activity("utility", {name: "Create Ward"}), b: damage}, {duration: {value: "1", units: "day"}, level: 6});
  const [ward] = converted.items;
  const {definition} = ward.system;
  assert.deepEqual([definition.area.shape, definition.area.size.value], ["cube", 200], "the square of that floor");
  const {triggers, ...persistence} = definition.area.persistence;
  assert.deepEqual(persistence, {duration: {unit: "round", value: 14400}, concentration: false, elevation: {bottom: 0, top: 30},
    bars: {moves: ["teleport"], way: "in"}, oncePerTurn: false});
  const chosen = {type: "single", eligible: {oneOf: {path: TYPE, values: ["{{creature-types}}"]}}};
  const dice = {type: "dice", number: 5, faces: 10};
  assert.deepEqual(triggers.map(trigger => [trigger.on, trigger.once, trigger.action.targeting, trigger.action.damage[0].expression]),
    [[["area.entered"], "turn", chosen, dice], [["turn.ended"], undefined, chosen, dice]]);
  assert.deepEqual(definition.configuration.map(choice => choice.id), ["spell-slot", "damage-type-1", "creature-types"]);
  assert.deepEqual(definition.configuration[1].allowedDamageTypes, ["radiant", "necrotic"]);
  assert.equal(converted.items.length, 1, "its passive damage is the area's, no Action of its own");
  assert.deepEqual(converted.notes, ["area: what else its description says is by hand"]);
  valid(definition);
  const configured = resolveActionConfiguration({definition, actorSystem: {resources: {action: {value: 1, max: 1}}, pools: [{id: "spell-slot.6", value: 1, max: 1}]},
    choices: {"spell-slot": {resourceId: "spell-slot.6"}, "damage-type-1": "necrotic", "creature-types": ["fiend"]}});
  assert.equal(configured.ok, true, JSON.stringify(configured.errors));
  const effective = configured.configuration.effectiveDefinition.area.persistence.triggers;
  assert.deepEqual(effective.map(trigger => [trigger.action.damage[0].damageType, trigger.action.targeting.eligible.oneOf.values]),
    [["necrotic", ["fiend"]], ["necrotic", ["fiend"]]], "the chosen type and damage reach both triggers");
  // A passive save beside such a damage is still the repeat, as before the damage counted.
  const saved = spell("Forbid", "<p>A creature takes 5d10 Radiant damage when it enters the area for the first time on a turn or ends its "
    + "turn there.</p>", {a: activity("save", {name: "Cast", save: {ability: ["dex"], dc: {calculation: "spellcasting", formula: ""}},
    damage: {onSave: "half", parts: [{number: 5, denomination: "10", bonus: "", types: ["radiant"]}]},
    target: {template: {type: "cube", size: "20", units: "ft"}, affects: {}, override: false}}), b: damage, c: activity("save", {name: "Save", activation: {type: "",
    override: true}, save: {ability: ["con"], dc: {calculation: "spellcasting", formula: ""}}, damage: {onSave: "half", parts: []}})},
  {template: {type: "cube", size: "20", units: "ft"}, duration: {value: "1", units: "minute"}, level: 6});
  assert.ok(persistenceOf(saved).triggers.every(trigger => trigger.action.save?.ability === "fortitude"));
});

test("a bar-only area drops a cast save gating nothing, its duration a formula of its cast level (Magic Circle)", () => {
  const converted = spell("Circle", "<p>You create a 10-foot-radius, 20-foot-tall Cylinder. Choose one or more of the following types of "
    + "creatures: Celestials, Elementals, Fey, Fiends, or Undead. The circle affects a creature of the chosen type in the following ways: The "
    + "creature can't willingly enter the Cylinder by nonmagical means. If the creature tries to use teleportation to do so, it must first "
    + "succeed on a Charisma saving throw.</p>",
  {a: activity("save", {save: {ability: ["cha"], dc: {calculation: "spellcasting", formula: ""}}, damage: {onSave: "half", parts: []},
    target: {template: {type: "cylinder", size: "10", height: "20", units: "ft"}, affects: {}, override: false}})},
  {range: {value: "10", units: "ft"}, duration: {value: "@item.level - 2", units: "hour"}, level: 3});
  const {definition} = converted.items[0].system;
  assert.equal(definition.save, undefined, "its teleport save is by hand");
  // "The duration increases by 1 hour for each spell slot level above 3": 600 rounds times (the level cast at - 2).
  assert.deepEqual(definition.area.persistence, {duration: {unit: "round", value: {type: "multiply", terms: [{type: "constant", value: 600},
    {type: "subtract", terms: [{type: "context", path: "castLevel"}, {type: "constant", value: 2}]}]}}, concentration: false,
    bars: {who: {oneOf: {path: TYPE, values: ["{{creature-types}}"]}}, moves: ["voluntary"], way: "in"}, triggers: []});
  assert.deepEqual(converted.notes, ["area: what else its description says is by hand"]);
  valid(definition);
});

test("Difficult Terrain for your enemies is a one-sided lasting terrain at dnd5e's template (Conjure Minor Elementals)", () => {
  const converted = spell("Spirits", "<p>You conjure spirits that flit around you in a 15-foot Emanation for the duration. In addition, the "
    + "ground in the Emanation is &amp;Reference[DifficultTerrain] for your enemies.</p>", {a: activity("utility", {name: "Cast"})},
  {template: {type: "radius", size: "15", units: "ft"}, range: {units: "self"}, duration: {value: "10", units: "minute"},
    properties: ["vocal", "somatic", "concentration"], level: 4});
  const {definition} = converted.items[0].system;
  assert.deepEqual([definition.area.shape, definition.area.size.value], ["emanation", 15]);
  assert.deepEqual(definition.area.persistence, {duration: {unit: "round", value: 100}, concentration: true, affects: "enemies",
    difficultTerrain: {types: []}, triggers: []});
  assert.equal(definition.concentration, undefined, "its area holds the concentration");
  assert.deepEqual(converted.notes, ["area: what else its description says is by hand"]);
  valid(definition);
  // Difficult Terrain for everyone keeps both sides (an ordinary utility area stays by hand, as before).
  const both = spell("Spirits", "<p>The ground in the Emanation is &amp;Reference[DifficultTerrain].</p>", {a: activity("utility", {name: "Cast"})},
    {template: {type: "radius", size: "15", units: "ft"}, range: {units: "self"}, duration: {value: "10", units: "minute"}, level: 4});
  assert.equal(both.items[0].system.definition.area, undefined);
});

const OWN_HIT = "Until the spell ends, any attack you make deals an extra 2d8 damage when you hit a creature in the Emanation. This damage "
  + "is Acid, Cold, Fire, or Lightning (your choice when you make the attack).";
const UPCAST = "Using a Higher-Level Spell Slot. The damage increases by 1d8 for each spell slot level above 4.";
const dice = (number, faces=8) => ({type: "dice", number, faces});
const perSlot = (base, each, above) => ({type: "add", terms: [base, {type: "multiply", terms: [each,
  {type: "add", terms: [{type: "context", path: "castLevel"}, -above]}]}]});
const ownHit = (size, expression, types) => [{schemaVersion: 1, id: "own-area-hit", type: "ExtraDamage",
  predicate: {atMost: {path: "attack.distance", value: size}}, data: {domains: ["damage"], expression, ...types}}];

test("an emanation's caster's extra damage on a hit against a creature in it is read as its sourceRules", () => {
  assertReads(text => ownAreaHitRules(text, 15), {reads: [
    {name: "Conjure Minor Elementals", text: `${OWN_HIT} ${UPCAST}`,
      expected: ownHit(15, dice(perSlot(2, 1, 4)), {damageTypes: ["acid", "cold", "fire", "lightning"]})},
    {name: "two types, no upcast", text: "Any attack you make deals an extra 1d6 damage when you hit a creature in the Emanation. This damage "
      + "is Fire or Cold (your choice when you make the attack).", expected: ownHit(15, dice(1, 6), {damageTypes: ["fire", "cold"]})},
    {name: "one type, other upcast dice ignored", text: "Any attack you make deals an extra 1d6 Radiant damage when you hit a creature in the "
      + "Emanation. The damage increases by 1d8 for each spell slot level above 2.", expected: ownHit(15, dice(1, 6), {damageType: "radiant"})},
    {name: "the attack's own type", text: "any attack you make deals an extra 1d4 damage when you hit a creature in the Emanation.",
      expected: ownHit(15, dice(1, 4), {})}
  ], misses: [
    {name: "Spirit Shroud: within feet of you, not the Emanation", text: "Until the spell ends, any attack you make deals 1d8 extra damage "
      + "when you hit a creature within 10 feet of you."},
    {name: "a type that is none", text: "Any attack you make deals an extra 1d6 damage when you hit a creature in the Emanation. This damage "
      + "is Fire or Sparkles (your choice when you make the attack)."},
    {name: "empty", text: ""}
  ]});
  assert.equal(ownAreaHitRules(OWN_HIT, 0), null, "no size, no distance to read it by");
});

test("Conjure Minor Elementals' caster deals its extra damage in its Emanation, its damage activity folded and no note left", () => {
  const converted = spell("Spirits", `<p>You conjure spirits that flit around you in a 15-foot Emanation for the duration. ${OWN_HIT}</p>`
    + `<p>In addition, the ground in the Emanation is &amp;Reference[DifficultTerrain] for your enemies.</p><p>${UPCAST}</p>`,
  {a: activity("utility", {name: "Cast"}), b: activity("damage", {name: "Bonus Attack Damage", activation: {type: "", override: true},
    damage: {parts: [{number: 2, denomination: 8, types: ["acid", "cold", "fire", "lightning"]}]}})},
  {template: {type: "radius", size: "15", units: "ft"}, range: {units: "self"}, duration: {value: "10", units: "minute"},
    properties: ["vocal", "somatic", "concentration"], level: 4});
  const {definition} = converted.items[0].system;
  assert.equal(converted.items.length, 1, "the passive damage activity is the extra damage");
  assert.deepEqual(definition.area.persistence.sourceRules, ownHit(15, dice(perSlot(2, 1, 4)), {damageTypes: ["acid", "cold", "fire", "lightning"]}));
  assert.equal(definition.area.persistence.affects, "enemies");
  assert.deepEqual([definition.costs, converted.notes], [{allOf: [{capability: "action", amount: 1}]}, []]);
  valid(definition);
});

test("an own-hit emanation's area note goes only when every sentence is read, and only a damage activity of its dice folds", () => {
  const AREA = "You conjure spirits that flit around you in a 15-foot Emanation for the duration.";
  assertReads(text => ownAreaHitAllRead(text) || null, {reads: [
    {name: "Conjure Minor Elementals", text: `${AREA} ${OWN_HIT} In addition, the ground in the Emanation is `
      + `&amp;Reference[DifficultTerrain] for your enemies. ${UPCAST}`, expected: true}
  ], misses: [
    {name: "a sentence nothing reads", text: `${AREA} ${OWN_HIT} A creature that ends its turn there is Deafened.`}
  ]});
  const convert = (extra, faces) => spell("Spirits", `<p>${AREA} ${OWN_HIT}</p><p>In addition, the ground in the Emanation is `
    + `&amp;Reference[DifficultTerrain] for your enemies.${extra}</p><p>${UPCAST}</p>`,
  {a: activity("utility", {name: "Cast"}), b: activity("damage", {name: "Bonus Attack Damage", activation: {type: "", override: true},
    damage: {parts: [{number: 2, denomination: faces, types: ["acid"]}]}})},
  {template: {type: "radius", size: "15", units: "ft"}, range: {units: "self"}, duration: {value: "10", units: "minute"},
    properties: ["vocal", "somatic", "concentration"], level: 4});
  const unread = convert(" A creature that ends its turn there is Deafened.", 8);
  assert.ok(unread.items[0].system.definition.area.persistence.sourceRules, "the hit is still read");
  assert.ok(unread.notes.some(note => note.startsWith("area:")), "the unread sentence keeps the area's by-hand note");
  assert.deepEqual([convert("", 6).notes, convert("", 8).notes], [["\"Bonus Attack Damage\" is passive or triggered: not automated"], []],
    "a passive 2d6 activity is not the 2d8 extra damage: not folded, its 2d8 one is");
});

const feature = (name, text, activities, effects) => convertItem({_id: `test${name.replaceAll(" ", "")}`.padEnd(16, "0").slice(0, 16), name,
  type: "feat", img: "icons/svg/item-bag.svg", effects, system: {source: SRD, identifier: name.toLowerCase().replaceAll(" ", "-"),
    type: {value: "class"}, description: {value: text}, activities}});

test("what an area gives \"you and your allies\" while in it is held on its allies only, and a Move sibling moves it (Nature's Sanctuary)", () => {
  const ward = (id, name, damageType) => ({_id: id, name, statuses: ["coverHalf"], description: "",
    changes: [{key: "system.traits.dr.value", mode: 2, value: damageType}]});
  const converted = feature("Grove", "<p>As a Magic action, you can cause spectral trees and vines to appear in a 15-foot Cube on the ground "
    + "within 120 feet of yourself. They last there for 1 minute or until you have the Incapacitated condition or die. You and your allies have Half Cover while in that area, and your allies gain "
    + "the current Resistance of your Nature's Ward while there. As a Bonus Action, you can move the Cube up to 60 feet to ground within 120 "
    + "feet of yourself.</p>", {
    a: activity("utility", {name: "Trees", range: {value: "120", units: "ft", override: false}, duration: {value: "1", units: "minute", override: false},
      target: {template: {type: "cube", size: "15", units: "ft"}, affects: {type: "ally", choice: true}, prompt: true, override: false},
      effects: [{_id: "wardfire00000000"}, {_id: "wardcold00000000"}]}),
    b: activity("utility", {name: "Move", activation: {type: "bonus", override: false}})},
  [ward("wardfire00000000", "Ward: Arid", "fire"), ward("wardcold00000000", "Ward: Polar", "cold")]);
  const [trees, move] = converted.items;
  const {area} = trees.system.definition;
  assert.deepEqual([area.persistence.affects, area.persistence.duration, area.persistence.endsWhen],
    ["allies", {unit: "round", value: 10}, "sourceIncapacitated"], "it ends when its caster is Incapacitated or dies");
  const [trigger] = area.persistence.triggers;
  assert.deepEqual(trigger.on, ["area.entered"]);
  const cover = trigger.action.effects.filter(effect => effect.conditionId === "coverHalf");
  assert.ok(cover.length && cover.every(effect => effect.metadata?.endsWhen === "leavesArea"), "Half Cover, named in words, ends on leaving");
  assert.equal(trees.system.definition.effects, undefined, "the cast itself gives nothing: the area holds it");
  valid(trees.system.definition);
  assert.deepEqual(move.system.definition.moveArea, {of: trees.system.definition.id, distance: 60});
  assert.deepEqual(move.system.definition.targeting, {type: "none"});
  valid(move.system.definition);
  assert.equal(converted.items.length, 2, "the area's own document gets no second move");
  // Where the Cube may appear and be moved to ("on the ground", "within 120 feet of yourself") is by hand.
  assert.deepEqual(converted.notes, ["area: what else its description says is by hand"]);
  assert.equal(area.persistence.includesAnchor, undefined, "a placed Cube has no anchor");
});

test("a lasting area \"until you have the Incapacitated condition\" ends when its caster is (sourceIncapacitated)", () => {
  assertReads(sourceIncapacitatedEnding, {reads: [
    {name: "Nature's Sanctuary", text: "They last there for 1 minute or until you have the Incapacitated condition or die.",
      expected: "sourceIncapacitated"},
    {name: "without death", text: "It lasts for 1 hour or until you have the Incapacitated condition.", expected: "sourceIncapacitated"}],
  misses: [
    {name: "another creature's", text: "It lasts until the target has the Incapacitated condition."},
    {name: "while, not until", text: "While you have the Incapacitated condition, the area is suppressed."},
    {name: "no ending", text: "They last there for 1 minute."}]});
  // A concentration area already ends on its caster's Incapacitation: the key is left off (validation refuses both).
  const grove = concentration => spell("Spirits", "<p>You conjure spirits that flit around you in a 15-foot Emanation until you have "
    + `the Incapacitated condition. ${OWN_HIT}</p><p>In addition, the ground in the Emanation is &amp;Reference[DifficultTerrain] `
    + "for your enemies.</p>", {a: activity("utility", {name: "Cast"})},
  {template: {type: "radius", size: "15", units: "ft"}, range: {units: "self"}, duration: {value: "10", units: "minute"},
    properties: ["vocal", "somatic", ...(concentration ? ["concentration"] : [])], level: 4});
  const [plain, sustained] = [grove(false), grove(true)];
  assert.deepEqual([persistenceOf(plain)?.endsWhen, persistenceOf(sustained)?.concentration, persistenceOf(sustained)?.endsWhen],
    ["sourceIncapacitated", true, undefined]);
  valid(plain.items[0].system.definition);
  valid(sustained.items[0].system.definition);
});

test("an emanation \"you and your allies\" gain from while in it includes its own creature (Rod of Alertness)", () => {
  const aura = {_id: "aura000000000000", name: "Protective Aura", description: "", statuses: [], changes: [{key: "system.attributes.ac.bonus",
    mode: 2, value: "1"}]};
  const converted = feature("Rod", "<p>You plant the rod. While in that Bright Light, you and your allies gain a +1 bonus to AC.</p>",
    {a: activity("utility", {effects: [{_id: aura._id}], duration: {value: "10", units: "minute", override: false},
      range: {units: "self", override: false}, target: {template: {type: "radius", size: "60", units: "ft"}, affects: {}, override: false}})},
    [aura]);
  const persistence = persistenceOf(converted);
  assert.deepEqual([persistence.affects, persistence.includesAnchor], ["allies", true]);
  assert.deepEqual(converted.notes, ["area: what else its description says is by hand"]);
  valid(converted.items[0].system.definition);
});

test("a held effect with no side read, and a sibling move with no lasting area, stay as they were (Holy Aura, Arcane Eye)", () => {
  const aura = {_id: "aura000000000000", name: "Holy Aura", description: "", statuses: [], changes: [{key: "system.bonuses.abilities.save",
    mode: 2, value: "1"}]};
  const holy = spell("Aura", "<p>For the duration, you emit an aura in a 30-foot Emanation. While in the aura, creatures of your choice have "
    + "Advantage on all saving throws.</p>", {a: activity("utility", {effects: [{_id: aura._id}],
    target: {template: {type: "radius", size: "30", units: "ft"}, affects: {type: "creature"}, override: false}})},
  {range: {units: "self"}, effects: [aura], properties: ["vocal", "somatic", "concentration"]});
  assert.equal(persistenceOf(holy), undefined, "no \"you and your allies\": not a lasting area");
  const eye = feature("Eye", "<p>You create an Invisible eye. As a Bonus Action, you can move the eye up to 30 feet.</p>",
    {a: activity("utility", {name: "Make"}), b: activity("utility", {name: "Move", activation: {type: "bonus", override: false}})}, []);
  assert.equal(eye.items.find(item => item.name.includes("Move"))?.system.definition.moveArea, undefined);
});

const GLOBE = "<p>An immobile, shimmering barrier appears in a 10-foot Emanation around you and remains for the duration.</p><p>Any spell "
  + "of level 5 or lower cast from outside the barrier can't affect anything within it. Such a spell can target creatures and objects within "
  + "the barrier, but the spell has no effect on them.</p><p><strong>Using a Higher-Level Spell Slot.</strong> The barrier blocks spells of "
  + "1 level higher for each spell slot level above 6.</p>";
const BELOW_SLOT = {all: [{tagsAny: ["spell"]}, {not: {atLeast: {path: "castLevel", value: "{{spell-slot}}"}}}]};

test("spellWardOf: a ward against spells from outside, below its slot's level when its upcast says so (Globe of Invulnerability)", () => {
  const plain = "Any spell of level 5 or lower cast from outside the barrier can't affect anything within it.";
  const upcast = `${plain} The barrier blocks spells of 1 level higher for each spell slot level above 6.`;
  assertReads(text => spellWardOf(text, true), {
    reads: [{name: "slotted upcast", text: upcast, expected: {unaffected: BELOW_SLOT, moves: [], way: "in"}},
      {name: "no upcast", text: plain, expected: {unaffected: {all: [{tagsAny: ["spell"]}, {atMost: {path: "castLevel", value: 5}}]},
        moves: [], way: "in"}},
      {name: "an upcast not one level up", text: plain.replace("level 5", "level 4") + upcast.slice(plain.length),
        expected: {unaffected: {all: [{tagsAny: ["spell"]}, {atMost: {path: "castLevel", value: 4}}]}, moves: [], way: "in"}}],
    misses: [{name: "a stored spell", text: "Choose a spell of level 5 or lower that you can cast."},
      {name: "a dome no spell is cast through", text: "Spells of level 3 or lower can't be cast through the dome."}]});
  assert.deepEqual(spellWardOf(upcast, false).unaffected.all[1], {atMost: {path: "castLevel", value: 5}}, "no slot choice: the level named");
});

test("a spell ward lasts as its emanation, its spell-slot choice binding the level it stops below (Globe of Invulnerability)", () => {
  const converted = spell("Globe", GLOBE, {a: activity("utility")}, {template: {type: "radius", size: "10", units: "ft"}, range: {units: "self"},
    duration: {value: "1", units: "minute"}, properties: ["vocal", "somatic", "concentration"], level: 6});
  const {definition} = converted.items[0].system;
  assert.deepEqual([definition.area.shape, definition.area.size.value], ["emanation", 10]);
  assert.deepEqual(definition.area.persistence, {duration: {unit: "round", value: 10}, concentration: true,
    bars: {unaffected: BELOW_SLOT, moves: [], way: "in"}, triggers: []});
  valid(definition);
  const slot = definition.configuration.find(entry => entry.id === "spell-slot");
  assert.deepEqual(slot.effects, [{type: "bindChoice"}]);
  const actorSystem = {resources: {action: {value: 1, max: 1}}, pools: [{id: "spell-slot.7", value: 1, max: 1}]};
  const option = discoverActionConfigurationChoices({definition, actorSystem}).requests.find(request => request.id === "spell-slot").options
    .find(entry => entry.resources[0]?.resourceId === "spell-slot.7");
  const bound = resolveActionConfiguration({definition, actorSystem, choices: {"spell-slot": {paymentOptionId: option.paymentOptionId}}});
  assert.equal(bound.ok, true, JSON.stringify(bound.errors));
  assert.equal(bound.configuration.effectiveDefinition.area.persistence.bars.unaffected.all[1].not.atLeast.value, 7,
    "a 7th-level Globe stops spells below 7th level");
  assert.equal(converted.notes.some(note => note.startsWith("not automated")), false);
});

test("the SRD Globe binds its slot's level, and the Staff of Power's cast, with no slot choice, is at its own level 6", async () => {
  const {readFileSync} = await import("node:fs");
  const read = file => JSON.parse(readFileSync(`packs/_source/srd-items/${file}.json`, "utf8")).system.definition;
  assert.deepEqual(read("globe-of-invulnerability-phbsplGlobeofInv").area.persistence.bars.unaffected, BELOW_SLOT);
  const staff = read("staff-of-power-globe-of-invulnerability-12gzx471hhpyvx00");
  assert.equal(staff.configuration, undefined);
  assert.deepEqual(staff.area.persistence.bars.unaffected.all[1], {not: {atLeast: {path: "castLevel", value: 6}}});
});
