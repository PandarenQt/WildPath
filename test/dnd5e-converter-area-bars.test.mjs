import {test} from "node:test";
import assert from "node:assert/strict";
import {PICKS_EACH, areaWardTrigger, convertItem, ownAreaHitAllRead, ownAreaHitRules, sourceIncapacitatedEnding, spellWardOf} from "../scripts/content/dnd5e-to-wildpath.mjs";
import {assertReads, SRD} from "./fixtures/converter-reads.mjs";
import {validateActionDefinition} from "../module/helpers/action-definitions.mjs";
import {discoverActionConfigurationChoices, resolveActionConfiguration} from "../module/helpers/action-configuration.mjs";
import {srdItem} from "./fixtures/packed.mjs";

// Wave E C2 (area-eligibility-bars): the chosen creature types, edge bars, sides, the widened lasting-area gate, an area
// from text and moving it from a sibling. Synthetic documents in dnd5e 6.x's shape (mechanics only).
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
  assert.deepEqual(definition.area.persistence, {duration: {unit: "round", value: 10}, concentration: true, fixed: true,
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
  const read = file => srdItem(file).system.definition;
  assert.deepEqual(read("globe-of-invulnerability-phbsplGlobeofInv").area.persistence.bars.unaffected, BELOW_SLOT);
  const staff = read("staff-of-power-globe-of-invulnerability-12gzx471hhpyvx00");
  assert.equal(staff.configuration, undefined);
  assert.deepEqual(staff.area.persistence.bars.unaffected.all[1], {not: {atLeast: {path: "castLevel", value: 6}}});
});

// Gap-analysis area-pick: a lasting area whose caster picks each creature's outcome (Conjure Celestial's lights).
const PILLAR = "<p>A pillar of light fills a 10-foot-radius, 40-foot-high Cylinder. For each creature you can see in the Cylinder, "
  + "choose which of these lights shines on it:</p><p><strong>Healing Light. </strong>The target regains 4d12 Hit Points.</p>"
  + "<p><strong>Searing Light. </strong>The target makes a Dexterity saving throw, taking 6d12 Radiant damage on a failed save or half "
  + "as much on a successful one.</p><p>Whenever a creature you can see enters the Cylinder or ends its turn there, you can bathe it in "
  + "one of the lights. A creature can be affected by this spell only once per turn.</p>";
const pillar = text => spell("Pillar", text, {
  a: activity("utility", {name: "Conjure Pillar"}),
  b: activity("heal", {name: "Healing Light", activation: {type: "", override: true}, consumption: {targets: [], spellSlot: false},
    healing: {number: 4, denomination: "12", types: ["healing"], scaling: {number: 1, mode: "whole"}, bonus: ""}}),
  c: activity("save", {name: "Searing Light", activation: {type: "", override: true}, consumption: {targets: [], spellSlot: false},
    save: {ability: ["dex"], dc: {calculation: "spellcasting"}},
    damage: {parts: [{number: 6, denomination: "12", bonus: "", types: ["radiant"], scaling: {mode: "whole"}}], onSave: "half"}})},
{template: {type: "cylinder", size: "10", height: "40", units: "ft"}, range: {units: "ft", value: "90"}, duration: {value: "10", units: "minute"},
  properties: ["vocal", "somatic", "concentration"], level: 7});

test("PICKS_EACH: a caster choosing for each creature in the area which of its options acts on it", () => {
  assertReads(text => PICKS_EACH.exec(text)?.[2] ?? null, {
    reads: [{name: "seen", text: "For each creature you can see in the Cylinder, choose which of these lights shines on it:", expected: "light"},
      {name: "any creature", text: "For each creature in the Sphere, choose which of these blessings affects it.", expected: "blessing"}],
    misses: [{name: "a choice made once", text: "Choose which of these lights shines in the Cylinder."},
      {name: "a roll for each creature", text: "For each creature in the Cylinder, roll 1d8 to determine which light shines on it."}]});
});

test("a lasting area whose caster picks each creature's light is one picked Action for the cast and its trigger (Conjure Celestial)", () => {
  const converted = pillar(PILLAR);
  const {definition} = converted.items[0].system;
  valid(definition);
  const keep = {"healing-light": ["healing-light"], "searing-light": ["searing-light"]};
  const choice = {id: "pick", type: "option", label: "Light", required: true,
    options: [{id: "healing-light", label: "Healing Light"}, {id: "searing-light", label: "Searing Light"}],
    effects: [{type: "keepEffect", effectIds: ["healing-light", "searing-light"], keep}]};
  assert.deepEqual([definition.draw, definition.configuration.at(-1)], [{pick: true, choiceId: "pick", perTarget: true}, choice]);
  assert.deepEqual([definition.save.id, definition.damage.map(part => part.id), definition.healing.map(part => part.id)],
    ["searing-light", ["searing-light"], ["healing-light"]], "the save goes with Searing Light's damage");
  assert.deepEqual(definition.targeting.eligible, {equals: {path: "seenBySource", value: true}}, "a creature its caster can see");
  assert.deepEqual([definition.area.shape, definition.area.size.value, definition.area.height.value], ["radial", 10, 40]);
  const {persistence} = definition.area;
  assert.deepEqual([persistence.duration, persistence.concentration, persistence.oncePerTurn], [{unit: "round", value: 100}, true, undefined]);
  assert.equal(persistence.triggers.length, 1, "entering and ending a turn share once a turn");
  const [trigger] = persistence.triggers;
  assert.deepEqual(trigger.on, ["turn.ended", "area.entered"]);
  assert.deepEqual([trigger.action.draw, trigger.action.configuration, trigger.action.save.id, trigger.action.healing[0].id],
    [definition.draw, [choice], "searing-light", "healing-light"]);
  assert.deepEqual(converted.notes, ["area: what else its description says is by hand"], "its lights are no longer passive notes");
  // An 8th-level slot adds a d12 to both lights, the area's too.
  const actorSystem = {resources: {action: {value: 1, max: 1}}, pools: [{id: "spell-slot.8", value: 1, max: 1}]};
  const option = discoverActionConfigurationChoices({definition, actorSystem}).requests.find(request => request.id === "spell-slot").options
    .find(entry => entry.resources[0]?.resourceId === "spell-slot.8");
  const resolved = resolveActionConfiguration({definition, actorSystem, choices: {"spell-slot": {paymentOptionId: option.paymentOptionId}}});
  assert.equal(resolved.ok, true, JSON.stringify(resolved.errors));
  const effective = resolved.configuration.effectiveDefinition;
  const dice = expression => (expression.type === "dice") ? expression.number : expression.terms.find(term => term.type === "dice").number;
  assert.deepEqual([effective.healing[0].expression, effective.damage[0].expression].map(dice), [5, 7]);
  const later = effective.area.persistence.triggers[0].action;
  assert.deepEqual([later.healing[0].expression, later.damage[0].expression].map(dice), [5, 7]);

  const unread = pillar(PILLAR.replace("For each creature you can see in the Cylinder, choose which of these lights shines on it:", "Lights shine."));
  assert.equal(unread.items[0].system.definition.draw, undefined);
  assert.ok(unread.notes.some(note => note.startsWith("not automated (utility)")), "without the wording it stays by hand");
});

test("the SRD Conjure Celestial's cast and its Cylinder pick each creature's light", async () => {
  const {definition} = srdItem("conjure-celestial-conjure-pillar-phbsplConjureCel").system;
  valid(definition);
  assert.deepEqual([definition.draw.pick, definition.area.persistence.triggers[0].action.draw.pick, definition.costs.allOf[0].capability],
    [true, true, "action"]);
});

// Gap-analysis fw-area-wards: what a ward against its chosen types holds on those inside (areaWardTrigger).
const WARD_TYPES = {oneOf: {path: TYPE, values: ["{{creature-types}}"]}};
const wardRules = text => areaWardTrigger(text, true, {id: "action:ward", label: "Ward"})?.action.effects[0].ruleElements;

test("a ward's charm and fear protection is a ConditionImmunity from its chosen types; its Disadvantage a RollMode against them", () => {
  // "can't gain ... from the creature" refuses such a condition; "isn't ... by them while in the area" only holds it off (suppressOnly).
  const immunity = (conditions, extra={}) => [{schemaVersion: 1, id: "ward-conditions", type: "ConditionImmunity", data: {conditions, from: WARD_TYPES, ...extra}},
    {schemaVersion: 1, id: "unpossessed", type: "Unaffected", data: {actions: {tagsAny: ["possession"]}}}];
  const disadvantage = {schemaVersion: 1, id: "ward-attacks", type: "RollMode", data: {domains: ["attacked"], mode: "disadvantage"},
    predicate: {oneOf: {path: "attack.attackerType", values: ["{{creature-types}}"]}}};
  assertReads(wardRules, {reads: [
    {name: "Hallow", text: "Creatures of the chosen types can't willingly enter the area, and any creature that is possessed by or that has the "
      + "&Reference[charmed] or &amp;Reference[frightened apply=false] condition from such creatures isn't possessed, Charmed, or Frightened by them "
      + "while in the area.", expected: immunity(["charmed", "frightened"], {suppressOnly: true})},
    {name: "Magic Circle", text: "The creature has Disadvantage on attack rolls against targets within the Cylinder. Targets within the Cylinder "
      + "can't be possessed by or gain the &amp;Reference[charmed apply=false] or &amp;reference[frightened apply=false] condition from the creature.",
    expected: [...immunity(["charmed", "frightened"]), disadvantage]},
    {name: "curly apostrophe, one condition", text: "Targets within the Cylinder can’t be possessed by or gain the Frightened condition from the creature.",
      expected: immunity(["frightened"])}
  ], misses: [
    {name: "no ward sentence", text: "Creatures of the chosen types can't willingly enter the area."},
    {name: "a word that is no condition", text: "Targets within the Cylinder can't be possessed by or gain the Charmed or Sleepy condition from the creature."},
    {name: "Disadvantage elsewhere", text: "The creature has Disadvantage on attack rolls against you."}
  ]});
  assert.equal(areaWardTrigger("The creature has Disadvantage on attack rolls against targets within the Cylinder.", null, {id: "a"}), null,
    "without a chosen-types list its ward is by hand");
});

test("Hallow's and Magic Circle's wards hold on those inside, leaving with them, bound to the types chosen (SRD)", async () => {
  const read = file => srdItem(file).system.definition;
  for ( const [file, types] of [["hallow-phbsplHallow0000", ["ConditionImmunity", "Unaffected"]],
    ["magic-circle-phbsplMagicCircl", ["ConditionImmunity", "Unaffected", "RollMode"]]] ) {
    const definition = read(file);
    valid(definition);
    const [ward] = definition.area.persistence.triggers;
    assert.deepEqual(ward.on, ["area.entered"], file);
    assert.deepEqual(ward.action.effects.map(effect => [effect.type, effect.metadata.endsWhen]), [["effect", "leavesArea"]]);
    assert.deepEqual(ward.action.effects[0].ruleElements.map(rule => rule.type), types);
    assert.equal(ward.action.effects[0].ruleElements[0].data.suppressOnly, file.startsWith("hallow") ? true : undefined,
      "Hallow holds a chosen type's charm off while inside; Magic Circle refuses it");
    const level = definition.metadata.spellLevel;
    const configured = resolveActionConfiguration({definition, actorSystem: {resources: {action: {value: 1, max: 1}},
      pools: [{id: `spell-slot.${level}`, value: 1, max: 1}]}, choices: {"spell-slot": {resourceId: `spell-slot.${level}`}, "creature-types": ["fiend"],
      ...(definition.configuration.some(choice => choice.id === "direction") ? {direction: "in"} : {})}});
    assert.equal(configured.ok, true, JSON.stringify(configured.errors));
    const rules = configured.configuration.effectiveDefinition.area.persistence.triggers[0].action.effects[0].ruleElements;
    assert.deepEqual(rules[0].data.from.oneOf.values, ["fiend"], "the chosen type reaches the ward");
    const attacks = rules.find(rule => rule.type === "RollMode");
    if ( attacks ) assert.deepEqual(attacks.predicate.oneOf.values, ["fiend"]);
  }
});

test("a circle asks which way it wards: out keeps them in and wards nobody inside (Magic Circle, SRD)", () => {
  const {definition} = srdItem("magic-circle-phbsplMagicCircl").system;
  const cast = choices => {
    const configured = resolveActionConfiguration({definition, actorSystem: {resources: {action: {value: 1, max: 1}}, pools: [{id: "spell-slot.3", value: 1, max: 1}]},
      choices: {"spell-slot": {resourceId: "spell-slot.3"}, "creature-types": ["fiend"], ...choices}});
    assert.equal(configured.ok, true, JSON.stringify(configured.errors));
    const {bars, triggers} = configured.configuration.effectiveDefinition.area.persistence;
    return [bars.way, triggers.length];
  };
  assert.deepEqual([cast({direction: "in"}), cast({direction: "out"})], [["in", 1], ["out", 0]]);
});

test("a prison its creatures can't leave by nonmagical means bars walking or being pushed out, its teleport save by hand (Forcecage)", () => {
  const prison = text => spell("Prison", text, {a: activity("utility", {target: {template: {type: "cube", size: "20", units: "ft"},
    affects: {type: "creature"}, override: true, prompt: true}})}, {range: {value: "100", units: "ft"},
  properties: ["vocal", "somatic", "material", "concentration"], level: 7});
  const converted = prison("<p>A cube of force forms around an area you choose. A creature inside the cube can't leave it by nonmagical "
    + "means. A creature that teleports out first makes a Charisma saving throw.</p>");
  const {definition} = converted.items[0].system;
  assert.deepEqual([definition.targeting.type, definition.area.shape, definition.area.size.value], ["area", "cube", 20]);
  assert.deepEqual(definition.area.persistence, {duration: {unit: "round", value: 600}, concentration: true,
    bars: {moves: ["voluntary", "forced"], way: "both"}, triggers: []}, "its bars keep the others out too");
  assert.deepEqual(converted.notes, ["area: what else its description says is by hand"]);
  valid(definition);
  assertReads(text => persistenceOf(prison(text))?.bars, {
    reads: [{name: "a box, without the means", text: "<p>A creature inside the box can't leave it.</p>", expected: {moves: ["voluntary", "forced"],
      way: "both"}}],
    misses: [{name: "one that can't enter", text: "<p>A creature outside the cube can't enter it by nonmagical means.</p>"},
      {name: "a creature's own choice", text: "<p>A creature inside the cube can leave it at will.</p>"}]});
});
