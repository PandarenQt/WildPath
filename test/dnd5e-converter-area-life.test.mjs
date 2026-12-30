import {test} from "node:test";
import assert from "node:assert/strict";
import {convertItem} from "../scripts/content/dnd5e-to-wildpath.mjs";
import {validateActionDefinition} from "../module/helpers/action-definitions.mjs";
import {resolveActionConfiguration} from "../module/helpers/action-configuration.mjs";
import {evaluatePredicate} from "../module/helpers/predicates.mjs";
import {fillContextPaths} from "../module/helpers/value-expressions.mjs";

// Wave E C3 (area-lifecycle): an area's stages, its end, its drift and shrink, its growth, a glyph that springs once, a
// wall crossed in layers, rings and globes, and a save repeating itself. Synthetic documents in dnd5e 6.x's shape
// (mechanics only).
const SRD = {license: "CC-BY-4.0", rules: "2024", book: ""};
const DC = {calculation: "spellcasting", formula: ""};
const activity = (type, data={}) => ({_id: `act${type}${data.name ?? ""}`.replaceAll(/[^A-Za-z0-9]/gu, "").padEnd(16, "0").slice(0, 16), type,
  sort: 0, activation: {type: "action", override: false}, range: {override: false}, target: {override: false, template: {}, affects: {}},
  duration: {units: "inst", override: false}, effects: [], consumption: {targets: []}, ...data});
/** A passive activity: no activation of its own, `condition` its dnd5e condition. */
const passive = (type, name, condition, data={}) => activity(type, {name, activation: {type: "", condition, override: true}, ...data});
const template = (type, size, extra={}) => ({override: true, template: {type, size: String(size), units: "ft", ...extra}, affects: {}});
const spell = (name, text, activities, {target={template: {}, affects: {}}, range={value: "120", units: "ft"}, duration={value: "1", units: "minute"},
  properties=["vocal", "somatic", "concentration"], level=5, effects=[], rollTables={}}={}) => convertItem({
  _id: `test${name.replaceAll(" ", "")}`.padEnd(16, "0").slice(0, 16), name, type: "spell", img: "systems/dnd5e/icons/spell.webp", effects,
  system: {source: SRD, identifier: name.toLowerCase().replaceAll(" ", "-"), level, school: "evo", preparation: {mode: "prepared"},
    properties, activation: {type: "action"}, range, duration, target, description: {value: text}, activities}}, {rollTables});
const valid = definition => assert.deepEqual(validateActionDefinition(definition).errors, []);
const dice = (number, faces) => ({type: "dice", number, faces});
const TICKS = {type: "context", path: "area.ticks"};
const BY_HAND = "area: what else its description says is by hand";

const STORM = "<p>A storm cloud forms for the duration, spreading to a radius of 300 feet. Each creature under the cloud when it appears must "
  + "succeed on a Constitution saving throw or take 2d6 Thunder damage. At the start of each of your later turns, the storm produces "
  + "different effects, as detailed below. Turn 2. Acidic rain falls. Each creature under the cloud takes 4d6 Acid damage. Turn 3. You call "
  + "six bolts of lightning from the cloud to strike six different creatures beneath it. Each target makes a Dexterity saving throw, taking "
  + "10d6 Lightning damage on a failed save or half as much damage on a successful one. Turns 4-10. Each creature there takes 1d6 Cold damage. "
  + "Until the spell ends, the area is Difficult Terrain.</p>";
const stormActivities = last => ({
  a: activity("save", {name: "Create Storm", save: {ability: ["con"], dc: DC}, damage: {onSave: "none", parts: [{number: 2, denomination: 6, bonus: "", types: ["thunder"]}]}}),
  b: passive("damage", "Turn 2: Acid Rain", "at the start of your turn", {damage: {parts: [{number: 4, denomination: 6, bonus: "", types: ["acid"]}]}}),
  c: passive("save", "Turn 3: Lightning", "at the start of your turn", {save: {ability: ["dex"], dc: DC},
    damage: {onSave: "half", parts: [{number: 10, denomination: 6, bonus: "", types: ["lightning"]}]}}),
  d: passive("damage", last, "at the start of your turn", {damage: {parts: [{number: 1, denomination: 6, bonus: "", types: ["cold"]}]}})});
const storm = (text, last="Turn 4+: Gusts and Rain") => spell("Storm", text, stormActivities(last),
  {target: {template: {type: "circle", size: "300", units: "ft"}, affects: {}}, level: 9});

test("a lasting area's stages are its clock's ticks on its caster's turn starts, its caster picking six (Storm of Vengeance)", () => {
  const converted = storm(STORM);
  const [cast] = converted.items;
  const {definition} = cast.system;
  const {triggers, ...persistence} = definition.area.persistence;
  assert.deepEqual(persistence, {duration: {unit: "round", value: 10}, concentration: true, clock: {},
    stages: [{from: 3, difficultTerrain: {types: []}}], oncePerTurn: false}, "the ground is hard to cross from that stage on");
  const wild = storm(STORM.replace("is Difficult Terrain.", "is Difficult Terrain and Heavily Obscured, and ranged attacks with weapons are impossible there."))
    .items[0].system.definition;
  assert.deepEqual(wild.area.persistence.stages, [{from: 3, difficultTerrain: {types: []}, obscures: "heavily"}]);
  const still = wild.area.persistence.triggers.at(-1);
  assert.deepEqual([still.on, still.ticks, still.action.effects[0].metadata.endsWhen, still.action.effects[0].ruleElements[0].data],
    [["area.entered"], {from: 3}, "leavesArea", {actions: {all: [{tagsAny: ["attack:ranged"]}, {tagsAny: ["attack:weapon"]}]}}]);
  valid(wild);
  assert.deepEqual(triggers.map(trigger => [trigger.on, trigger.turnOf, trigger.ticks, trigger.action.label, trigger.action.damage[0].damageType]), [
    [["turn.started"], "source", {from: 1, to: 1}, "Turn 2: Acid Rain", "acid"],
    [["turn.started"], "source", {from: 2, to: 2}, "Turn 3: Lightning", "lightning"],
    [["turn.started"], "source", {from: 3}, "Turn 4+: Gusts and Rain", "cold"]], "turn N is tick N - 1; \"4+\" never ends");
  assert.deepEqual(triggers[1].action.targeting, {type: "multiple", count: 6, refinementPolicy: {requiresSelection: true, minSelections: 6}});
  assert.equal(triggers[1].action.save.ability, "agility");
  assert.equal(triggers[0].action.targeting, undefined, "a stage without a pick hits everyone under it");
  assert.equal(definition.save.ability, "fortitude", "the cast still saves as it appears");
  assert.deepEqual(converted.items.length, 1, "no stage is an Action of its own");
  assert.deepEqual(converted.notes, [BY_HAND]);
  valid(definition);
  // "Turns 4-10" closes the stage at tick 9.
  assert.deepEqual(storm(STORM, "Turns 4-10: Gusts").items[0].system.definition.area.persistence.triggers[2].ticks, {from: 3, to: 9});
  // Without "at the start of each of your later turns" its turn activities are no stages: as before, its area does nothing more.
  const flat = storm(STORM.replace("At the start of each of your later turns, the storm produces different effects, as detailed below. ", ""));
  assert.deepEqual([flat.items[0].system.definition.area.persistence.triggers, flat.items[0].system.definition.area.persistence.clock], [[], undefined]);
  assert.ok(flat.notes.some(note => note.startsWith("\"Turn 2: Acid Rain\" is passive or triggered")));
});

const BEAD = "<p>A beam of light condenses at a chosen point within range as a glowing bead for the duration. When the spell ends, the bead "
  + "explodes, and each creature in a 20-foot-radius Sphere centered on that point makes a Dexterity saving throw. A creature takes Fire damage "
  + "equal to the total accumulated damage on a failed save or half as much damage on a successful one. The spell's base damage is 12d6, and the "
  + "damage increases by 1d6 whenever your turn ends and the spell hasn't ended. If a creature touches the glowing bead before the spell ends, "
  + "that creature makes a Dexterity saving throw.</p>";
const bead = text => spell("Bead", text, {
  a: activity("utility", {name: "Create Bead", target: template("sphere", 1), consumption: {targets: [{type: "itemUses", value: "@item.uses.value"}]}}),
  b: passive("save", "Touch Bead", "a creature touches the glowing bead before the spell ends", {save: {ability: "dex", dc: DC}}),
  c: passive("utility", "Turn End Damage Increase", "whenever your turn ends", {consumption: {targets: [{type: "itemUses", value: "-1"}]}}),
  d: passive("save", "Trigger Explosion", "when the spell ends", {target: template("sphere", 20), save: {ability: "dex", dc: DC},
    damage: {onSave: "half", parts: [{number: 12, denomination: 6, bonus: "(@item.uses.value)d6", types: ["fire"],
      scaling: {mode: "whole", number: 1}}]}})}, {range: {value: "150", units: "ft"}, level: 7});

test("a lasting area that explodes as it ends grows a die each turn end and takes a higher slot's die (Delayed Blast Fireball)", () => {
  const converted = bead(BEAD);
  const {definition} = converted.items[0].system;
  assert.deepEqual([definition.targeting, definition.range.normal.value, definition.area.shape, definition.area.size.value],
    [{type: "area"}, 150, "radial", 20], "placed at the explosion's own template");
  const {triggers, ...persistence} = definition.area.persistence;
  assert.deepEqual(persistence, {duration: {unit: "round", value: 10}, concentration: true, clock: {at: "turn.ended"}});
  assert.deepEqual(triggers.map(trigger => [trigger.on, trigger.action.label, trigger.action.save.ability]),
    [[["area.ended"], "Trigger Explosion", "agility"]]);
  const [blast] = triggers[0].action.damage;
  assert.deepEqual([blast.id, blast.expression, blast.saveOutcomePolicy], ["ended-damage-1",
    {type: "add", terms: [dice(12, 6), {type: "dice", number: TICKS, faces: 6}]}, {success: "half", failure: "full"}]);
  assert.deepEqual(fillContextPaths(blast.expression, {"area.ticks": 3}).terms[1], dice(3, 6), "after three turn ends: 15d6");
  assert.equal(definition.concentration, undefined, "its area holds the concentration");
  assert.equal(converted.items.length, 1);
  assert.deepEqual(converted.notes, [BY_HAND], "its growth and explosion are the area's; touching the bead is by hand");
  valid(definition);
  const configured = resolveActionConfiguration({definition, actorSystem: {resources: {action: {value: 1, max: 1}},
    pools: [{id: "spell-slot.8", value: 1, max: 1}]}, choices: {"spell-slot": {resourceId: "spell-slot.8"}}});
  assert.equal(configured.ok, true, JSON.stringify(configured.errors));
  assert.deepEqual(configured.configuration.effectiveDefinition.area.persistence.triggers[0].action.damage[0].expression.terms.at(-1), dice(1, 6),
    "a slot above 7 adds its die to the explosion");
  // Without "When the spell ends, the bead explodes" it is the utility it was.
  const fizzles = bead(BEAD.replace("the bead explodes", "the bead fizzles"));
  assert.equal(fizzles.items[0].system.definition.area, undefined);
  assert.ok(fizzles.notes.some(note => note.startsWith("not automated (utility)")));
});

const CLOUD = "<p>You create a 20-foot-radius Sphere of fog. Its area is Heavily Obscured. Each creature in the Sphere makes a Constitution saving "
  + "throw, taking 5d8 Poison damage on a failed save or half as much damage on a successful one. A creature must also make this save when it "
  + "enters the Sphere or ends its turn there. A creature makes this save only once per turn. The Sphere moves 10 feet away from you at the "
  + "start of each of your turns.</p>";
const cloud = text => spell("Cloud", text, {a: activity("save", {save: {ability: "con", dc: DC},
  damage: {onSave: "half", parts: [{number: 5, denomination: 8, bonus: "", types: ["poison"]}]}})},
{target: {template: {type: "sphere", size: "20", units: "ft"}, affects: {}}, duration: {value: "10", units: "minute"}});

test("an area moving away from its caster each turn start drifts on its clock (Cloudkill), a chosen direction by hand (Incendiary Cloud)", () => {
  const converted = cloud(CLOUD);
  const {persistence} = converted.items[0].system.definition.area;
  assert.deepEqual([persistence.clock, persistence.triggers.map(trigger => trigger.on)], [{drift: {distance: 10}}, [["area.entered", "turn.ended"]]]);
  assert.deepEqual(converted.notes, []);
  valid(converted.items[0].system.definition);
  // "in a direction you choose": straight away (Q150 (b) default), any other by hand.
  const chosen = cloud(CLOUD.replace("away from you at", "away from you in a direction you choose at"));
  assert.deepEqual([chosen.items[0].system.definition.area.persistence.clock, chosen.notes], [{drift: {distance: 10}}, [BY_HAND]]);
  // Moving away on anything but each of its caster's turn starts is no drift.
  assert.equal(cloud(CLOUD.replace("at the start of each of your turns", "when you take a Magic action")).items[0].system.definition.area
    .persistence.clock, undefined);
});

const WAVE = "<p>A wall of water springs into existence at a point you choose within range. You can make the wall up to 300 feet long, 300 feet "
  + "high, and 50 feet thick. When the wall appears, each creature in its area makes a Strength saving throw, taking 6d10 Bludgeoning damage on a "
  + "failed save or half as much damage on a successful one. At the start of each of your turns after the wall appears, the wall, along with "
  + "any creatures in it, moves 50 feet away from you. Any Huge or smaller creature inside the wall or whose space the wall enters when it moves "
  + "must succeed on a Strength saving throw or take 5d10 Bludgeoning damage. A creature can take this damage only once per round. At the end of "
  + "the turn, the wall's height is reduced by 50 feet, and the damage the wall deals on later rounds is reduced by 1d10. When the wall reaches 0 "
  + "feet in height, the spell ends. A creature caught in the wall can move by swimming.</p>";

test("a wall that drifts carrying the creatures in it sinks and hits for a die less each turn (Tsunami)", () => {
  const converted = spell("Wave", WAVE, {
    a: activity("save", {name: "Create Wave", save: {ability: ["str"], dc: DC}, consumption: {targets: [{type: "itemUses", value: "-6"}]},
      damage: {onSave: "half", parts: [{number: 6, denomination: 10, bonus: "", types: ["bludgeoning"]}]}}),
    b: passive("save", "Start of Turn Effects", "start of each of your turns", {save: {ability: ["str"], dc: DC},
      consumption: {targets: [{type: "itemUses", value: "1"}]},
      damage: {parts: [{custom: {enabled: true, formula: "(@item.uses.value)d10"}, number: null, denomination: 0, bonus: "", types: ["bludgeoning"]}]}})},
  {target: {template: {type: "wall", size: "300", width: "50", height: "300", units: "ft"}, affects: {}}, duration: {value: "6", units: "round"}, level: 8});
  const {definition} = converted.items[0].system;
  const {triggers, ...persistence} = definition.area.persistence;
  assert.deepEqual([definition.area.shape, definition.area.width, definition.area.height.value], ["wall", {value: 50, unit: "ft"}, 300]);
  assert.deepEqual(persistence, {duration: {unit: "round", value: 6}, concentration: true, elevation: {bottom: 0, top: 300},
    clock: {resize: {top: -50}, drift: {distance: 50, carries: true}}});
  assert.equal(triggers.length, 1);
  const [turn] = triggers;
  assert.deepEqual([turn.on, turn.turnOf, turn.action.save.ability, turn.action.targeting],
    [["turn.started"], "source", "might", {type: "single", eligible: {not: {oneOf: {path: "size", values: ["gargantuan"]}}}}]);
  const [hit] = turn.action.damage;
  assert.deepEqual([hit.damageType, hit.saveOutcomePolicy], ["bludgeoning", {success: "none", failure: "full"}]);
  assert.deepEqual([1, 5].map(ticks => fillContextPaths(hit.expression, {"area.ticks": ticks}).number), [5, 1],
    "its first tick deals the text's 5d10, its fifth 1d10");
  assert.deepEqual([definition.save.ability, definition.damage[0].expression], ["might", dice(6, 10)], "the cast hits as it appears");
  assert.equal(converted.items.length, 1);
  assert.deepEqual(converted.notes, [BY_HAND], "its rounds are the clock's, its turn save the area's, its Athletics check and fall by hand");
  valid(definition);
});

test("an item's drifting cloud keeps the gap of the uses it spends: they are charges, not its clock's rounds", () => {
  const wand = convertItem({_id: "testWand00000000", name: "Wand", type: "equipment", system: {source: SRD, identifier: "wand",
    type: {value: "wand"}, description: {value: CLOUD}, uses: {max: "7", spent: 0}, duration: {value: "10", units: "minute"},
    activities: {a: activity("save", {range: {value: "120", units: "ft"}, target: template("sphere", 20),
      duration: {value: "10", units: "minute"}, consumption: {targets: [{type: "itemUses", value: "@item.uses.value"}]},
      save: {ability: ["con"], dc: {calculation: "", formula: "15"}},
      damage: {onSave: "half", parts: [{number: 5, denomination: 8, bonus: "", types: ["poison"]}]}})}}});
  assert.deepEqual(wand.items[1].system.definition.area.persistence.clock, {drift: {distance: 10}});
  assert.deepEqual(wand.notes, ["consumption: itemUses @item.uses.value not converted"]);
});

test("an emanation growing each minute to a maximum grows by its clock, not a size its user picks (Eversmoking Bottle)", () => {
  const bottle = text => convertItem({_id: "testBottle000000", name: "Bottle", type: "equipment", system: {source: SRD,
    identifier: "bottle", type: {value: "wondrous"}, description: {value: text},
    activities: {a: activity("utility", {name: "Open Bottle", consumption: {targets: [], scaling: {allowed: true, max: "7"}},
      range: {units: "self"}, target: {override: true, template: {type: "radius", size: "50 + @scaling * 10", units: "ft"}, affects: {}}})}}}).items[1];
  const text = "<p>Opening the bottle causes thick smoke to billow out, forming a cloud that fills a 60-foot Emanation originating from the bottle. "
    + "The area within the smoke is Heavily Obscured. Each minute the bottle remains open, the size of the Emanation increases by 10 feet until "
    + "it reaches its maximum size of 120 feet.</p>";
  const {definition} = bottle(text).system;
  assert.deepEqual([definition.area.size.value, definition.area.persistence], [60, {obscures: "heavily",
    clock: {every: {value: 1, units: "minutes"}, resize: {size: 10, max: 120}}}]);
  assert.equal(definition.configuration.some(choice => choice.id === "area-scaling"), false, "dnd5e's size step goes");
  valid(definition);
  // Without that sentence its size is still the step its user picks.
  const stepped = bottle(text.replace(/Each minute[^.]*\./u, "")).system.definition;
  assert.deepEqual([stepped.area.persistence.clock, stepped.configuration.map(choice => choice.id)], [undefined, ["area-scaling"]]);
});

test("a ring is a hollow radial area, and \"ends it turn\" repeats its save on entering or ending a turn there (Blade Barrier)", () => {
  const converted = spell("Blades", "<p>You make a ringed wall up to 60 feet in diameter, 20 feet high, and 5 feet thick. Its space is Difficult "
    + "Terrain. Any creature in the wall's space makes a Dexterity saving throw, taking 6d10 Force damage on a failed save or half as much damage "
    + "on a successful one. A creature also makes that save if it enters the wall's space or ends it turn there. A creature makes that save only "
    + "once per turn.</p>", {a: activity("save", {name: "Blade Ring", target: template("ring", 30, {width: "5", height: "20"}),
    save: {ability: ["dex"], dc: DC}, damage: {onSave: "half", parts: [{number: 6, denomination: 10, bonus: "", types: ["force"]}]}})},
  {duration: {value: "10", units: "minute"}, level: 6});
  const {definition} = converted.items[0].system;
  assert.deepEqual([definition.area.shape, definition.area.size.value, definition.area.width, definition.area.height],
    ["radial", 30, {value: 5, unit: "ft"}, {value: 20, unit: "ft"}], "a ring keeps its height");
  assert.deepEqual(definition.area.persistence.triggers.map(trigger => trigger.on), [["area.entered", "turn.ended"]]);
  assert.deepEqual(converted.notes, [], "its ring is placed, and its concentration is its area's");
  valid(definition);
  // A shell as thick as its radius is the whole sphere, not a shape the user picks targets for.
  const ball = spell("Ball", "<p>Each creature in a 5-foot-radius Sphere makes a Dexterity saving throw, taking 2d6 Fire damage on a "
    + "failed save.</p>", {a: activity("save", {target: template("sphere", 5, {width: "1/12"}), save: {ability: ["dex"], dc: DC},
    damage: {parts: [{number: 2, denomination: 6, bonus: "", types: ["fire"]}]}})}, {properties: ["vocal", "somatic"]});
  assert.deepEqual([ball.items[0].system.definition.area.shape, ball.items[0].system.definition.area.width, ball.notes], ["radial", undefined, []]);
});

const GLYPH = "<p>You inscribe a harmful glyph on a surface. When you inscribe the glyph, you choose which effect the symbol bears: Death or "
  + "Fear. Once triggered, the glyph glows, filling a 60-foot-radius Sphere with Dim Light for 10 minutes, after which time the spell ends. Each "
  + "creature in the Sphere when the glyph activates is targeted by its effect, as is a creature that enters the Sphere for the first time on a "
  + "turn or ends its turn there. A creature is targeted only once per turn.</p>";
const glyph = text => spell("Glyph", text, {
  a: activity("utility", {name: "Inscribe Glyph", target: template("circle", 1)}),
  b: passive("save", "Death", "", {target: template("sphere", 60), save: {ability: "con", dc: DC},
    damage: {onSave: "half", parts: [{number: 10, denomination: 10, bonus: "", types: ["necrotic"]}]}}),
  c: passive("save", "Fear", "", {target: template("sphere", 60), save: {ability: "wis", dc: DC}, damage: {parts: []},
    effects: [{_id: "fearfearfear0000"}]})},
{range: {units: "touch"}, duration: {value: "", units: "dstr"}, properties: ["vocal", "somatic"], level: 7,
  effects: [{_id: "fearfearfear0000", name: "Frightened", statuses: ["frightened"], changes: []}]});

test("a glyph springs once and leaves its Sphere, acting with the one effect its caster chose (Symbol)", () => {
  const converted = glyph(GLYPH);
  const {definition} = converted.items[0].system;
  assert.deepEqual([definition.targeting, definition.range.type, definition.area.shape, definition.area.size.value],
    [{type: "area"}, "touch", "radial", 5], "the glyph itself, at least one field");
  const {budget, ...persistence} = definition.area.persistence;
  assert.deepEqual(persistence, {concentration: false, triggers: [{on: ["area.entered"]}]}, "stepping on it only springs it");
  const {triggers, ...left} = budget.leaves.persistence;
  assert.deepEqual([budget.springs, budget.leaves.shape, budget.leaves.size.value, left], [1, "radial", 60,
    {duration: {unit: "round", value: 100}, light: {dim: 60}}]);
  assert.deepEqual(triggers.map(trigger => [trigger.id, trigger.on, trigger.action.label, trigger.action.save.ability]), [
    ["death", ["area.created", "turn.ended", "area.entered"], "Death", "fortitude"],
    ["fear", ["area.created", "turn.ended", "area.entered"], "Fear", "wits"]], "one record a turn, as its text says");
  assert.deepEqual(triggers[0].action.tags, ["spell", "school:evocation", "spell:glyph"]);
  const choice = definition.configuration.find(entry => entry.id === "glyph");
  assert.deepEqual([choice.type, choice.options.map(option => option.value), choice.effects],
    ["select-one", ["death", "fear"], [{type: "keepEffect", effectIds: ["death", "fear"]}]]);
  assert.equal(converted.items.length, 1);
  assert.deepEqual(converted.notes, [BY_HAND]);
  valid(definition);
  const configured = resolveActionConfiguration({definition, actorSystem: {resources: {action: {value: 1, max: 1}},
    pools: [{id: "spell-slot.7", value: 1, max: 1}]}, choices: {"spell-slot": {resourceId: "spell-slot.7"}, glyph: "fear"}});
  assert.equal(configured.ok, true, JSON.stringify(configured.errors));
  const kept = configured.configuration.effectiveDefinition.area.persistence.budget.leaves.persistence.triggers;
  assert.deepEqual(kept.map(trigger => [trigger.id, trigger.action.effects.map(effect => effect.conditionId)]), [["fear", ["frightened"]]]);
  // Without "Once triggered, ... Sphere" its options stay passive and the glyph a utility.
  const plain = glyph(GLYPH.replace("Once triggered, the glyph glows", "The glyph glows"));
  assert.equal(plain.items[0].system.definition.area, undefined);
});

const PRISM = "<p>You shape a globe up to 30 feet in diameter centered on a point within range. The wall sheds &amp;Reference[BrightLight] within "
  + "100 feet and &amp;Reference[DimLight] for an additional 100 feet. You and creatures you designate when you cast the spell can pass through "
  + "the wall without harm. When a creature reaches into or passes through the wall, it does so one layer at a time through all the layers. "
  + "Each layer forces the creature to make a Dexterity saving throw or be affected by that layer's properties. "
  + "@Embed[Compendium.dnd5e.tables24.RollTable.testLayers000000 rangeLabel=\"Order\"]</p>";
const LAYERS = {testLayers000000: {name: "Layers", results: [
  {name: "Red", range: [1, 1], description: "<p><em>Failed Save:</em> [[/damage 12d6 fire]] damage.</p>"},
  {name: "Orange", range: [2, 2], description: "<p><em>Failed Save:</em> [[/damage 12d6 acid]] damage.</p>"},
  {name: "Indigo", range: [3, 3], description: "<p><em>Failed Save:</em> The target has the &amp;Reference[Restrained] condition.</p>"}]}};
const prism = text => spell("Prism", text, {
  a: activity("utility", {name: "Create Globe", target: template("sphere", 15, {width: "1/12"})}),
  b: passive("save", "Traversal Save", "", {save: {ability: "dex", dc: DC}, effects: [{_id: "indigoindigo0000"}],
    damage: {onSave: "half", parts: [{number: 12, denomination: 6, bonus: "", types: ["fire", "acid"]}]}})},
{range: {value: "60", units: "ft"}, duration: {value: "10", units: "minute"}, properties: ["vocal", "somatic"], level: 9, rollTables: LAYERS,
  effects: [{_id: "indigoindigo0000", name: "Restrained (Indigo)", statuses: ["restrained"], changes: []}]});

test("a globe crossed in layers is a hollow area, each layer a trigger on entering it, its caster's side spared (Prismatic Wall)", () => {
  const converted = prism(PRISM);
  const {definition} = converted.items[0].system;
  assert.deepEqual([definition.area.shape, definition.area.size.value, definition.area.width], ["radial", 15, {value: 5, unit: "ft"}],
    "a 1-inch shell is one ring of fields");
  const {triggers, ...persistence} = definition.area.persistence;
  assert.deepEqual(persistence, {duration: {unit: "round", value: 100}, concentration: false, affects: "enemies",
    light: {bright: 100, dim: 200}, oncePerTurn: false});
  assert.deepEqual(triggers.map(trigger => [trigger.on, trigger.action.label, trigger.action.save.ability,
    (trigger.action.damage ?? []).map(part => [part.damageType, part.expression]), (trigger.action.effects ?? []).map(effect => effect.conditionId)]), [
    [["area.entered"], "Red", "agility", [["fire", dice(12, 6)]], []],
    [["area.entered"], "Orange", "agility", [["acid", dice(12, 6)]], []],
    [["area.entered"], "Indigo", "agility", [], ["restrained"]]]);
  assert.equal(converted.items.length, 1);
  assert.deepEqual(converted.notes, [BY_HAND]);
  valid(definition);
  // Rows that all say what destroys them end layer by layer, and nothing else dispels it.
  assert.equal(persistence.endsWhenReached, undefined, "no row says so here");
  // Without "one layer at a time through all the layers" (any "creatures you designate": Illusory Script) it is the utility it was.
  const plain = prism(PRISM.replace("one layer at a time through all the layers", "all at once"));
  assert.equal(plain.items[0].system.definition.area, undefined);
  assert.ok(plain.notes.includes("\"Traversal Save\" is passive or triggered: not automated"));
});

test("none of these reads fires on other wording (Lightning Bolt, Longstrider, Faithful Hound)", () => {
  // "in a direction you choose" alone is no drift: Lightning Bolt's line is no lasting area.
  const bolt = spell("Bolt", "<p>A stroke of lightning forming a 100-foot-long, 5-foot-wide Line blasts out from you in a direction you choose. "
    + "Each creature in the Line makes a Dexterity saving throw.</p>", {a: activity("save", {save: {ability: "dex", dc: DC},
    damage: {onSave: "half", parts: [{number: 8, denomination: 6, bonus: "", types: ["lightning"]}]}})},
  {target: {template: {type: "line", size: "100", width: "5", units: "ft"}, affects: {}}, duration: {value: "", units: "inst"}, properties: ["vocal"]});
  assert.equal(bolt.items[0].system.definition.area.persistence, undefined);
  // "increases by 10 feet until the spell ends" with no Emanation growing each minute: nothing grows.
  const strider = spell("Strider", "<p>You touch a creature. The target's Speed increases by 10 feet until the spell ends.</p>",
    {a: activity("utility")}, {range: {units: "touch"}, duration: {value: "1", units: "hour"}, properties: ["vocal"]});
  assert.equal(strider.items[0].system.definition.area, undefined);
  // "at the start of each of your turns" without moving away: no drift (a hound's bite).
  const hound = cloud(CLOUD.replace("The Sphere moves 10 feet away from you at the start of each of your turns.",
    "At the start of each of your turns, the hound can bite one creature within 5 feet of it."));
  assert.equal(hound.items[0].system.definition.area.persistence.clock, undefined);
});

const line = (type, size, extra={}) => ({target: {template: {type, size: String(size), units: "ft", ...extra}, affects: {}}, range: {value: "", units: "self"}});
test("a line whose turn ends make \"the same save\" lasts, pushes again, and is aimed anew from its caster (Gust of Wind)", () => {
  const text = "<p>A Line of strong wind 60 feet long and 10 feet wide blasts from you in a direction you choose for the duration. Each creature in the "
    + "Line must succeed on a Strength saving throw or be pushed 15 feet away from you. A creature that ends its turn in the Line must make the same "
    + "save. As a Bonus Action on your later turns, you can change the direction in which the Line blasts from you.</p>";
  const converted = spell("Gale", text, {a: activity("save", {save: {ability: ["str"], dc: DC}})}, line("line", 60, {width: "10"}));
  const {definition} = converted.items.find(item => item.system.definition.area).system;
  const {triggers} = definition.area.persistence;
  assert.deepEqual(triggers.map(trigger => [trigger.on, trigger.action.save.ability, trigger.action.push]), [[["turn.ended"], "might", {distance: 15}]]);
  assert.deepEqual([definition.save.ability, definition.push], ["might", {distance: 15}], "the cast itself saves and pushes too");
  const move = converted.items.find(item => item.system.definition.moveArea).system.definition;
  assert.deepEqual([move.moveArea, move.costs.allOf], [{of: definition.id}, [{capability: "bonus-action", amount: 1}]], "from its caster, at any distance");
  assert.deepEqual(converted.notes, [BY_HAND]);
  valid(definition);
  valid(move);
  const once = spell("Gale", text.replace("must make the same save", "is deafened"), {a: activity("save", {save: {ability: ["str"], dc: DC}})}, line("line", 60));
  assert.equal(once.items[0].system.definition.area.persistence, undefined);
});

test("an aura gives its caster's side Resistance while in it and raises an ally at 0 as its turn starts (Aura of Life)", () => {
  const converted = spell("Living Aura", "<p>An aura radiates from you in a 30-foot Emanation for the duration. While in the aura, you and your allies have "
    + "Resistance to Necrotic damage. If an ally with 0 Hit Points starts its turn in the aura, that ally regains 1 Hit Point.</p>",
  {a: activity("heal", {healing: {number: null, denomination: null, bonus: "1", types: ["healing"], custom: {enabled: false}, scaling: {}}})}, line("radius", 30));
  const {definition} = converted.items[0].system;
  const {affects, includesAnchor, triggers} = definition.area.persistence;
  assert.deepEqual([affects, includesAnchor, definition.healing], ["allies", true, undefined], "casting it heals nobody");
  const [held, raise] = triggers;
  assert.deepEqual([held.on, held.action.effects[0].ruleElements[0].data, held.action.effects[0].metadata], [["area.entered"], {damageTypes: ["necrotic"]},
    {endsWhen: "leavesArea"}]);
  assert.deepEqual([raise.on, raise.action.healing[0].expression], [["turn.started"], {type: "constant", value: 1}]);
  const at = (value, conditions=[]) => evaluatePredicate(raise.action.targeting.eligible, {actor: {system: {resources: {health: {value}}}}, conditions}).ok;
  assert.deepEqual([at(0), at(1)], [true, false]);
  valid(definition);
});

test("a wall that lasts for the duration stands, saving once as it appears (Wind Wall)", () => {
  const convert = text => spell("Gale Wall", text, {a: activity("save", {save: {ability: ["str"], dc: DC},
    damage: {onSave: "half", parts: [{number: 4, denomination: 8, bonus: "", types: ["bludgeoning"]}]}})}, {target: {template: {type: "wall", size: "50", width: "1",
    height: "15", units: "ft"}, affects: {}}}).items[0].system.definition;
  const text = "<p>A wall of strong wind rises. The wall lasts for the duration. When the wall appears, each creature in its area makes a Strength saving throw.</p>";
  const definition = convert(text);
  assert.deepEqual([definition.area.persistence, definition.save.ability], [{duration: {unit: "round", value: 10}, concentration: true, triggers: []}, "might"]);
  valid(definition);
  assert.equal(convert(text.replace("The wall lasts for the duration. ", "")).area.persistence, undefined);
});
