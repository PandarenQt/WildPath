import {test} from "node:test";
import assert from "node:assert/strict";
import {areaCreaturesOf, convertItem, DAMAGE_TYPES, oneCreatureSave, severalAreas, targetLimitsOf, turnedCreatures, typedSaveModes} from "../scripts/content/dnd5e-to-wildpath.mjs";
import {validateActionDefinition, validateCarriedArea} from "../module/helpers/action-definitions.mjs";
import {resolveActionConfiguration} from "../module/helpers/action-configuration.mjs";
import {ineligibleTarget} from "../module/adapters/foundry-v14-senses.mjs";
import {assertReads, SRD} from "./fixtures/converter-reads.mjs";
import {srdItem, packed} from "./fixtures/packed.mjs";
import {saveRollModesFor} from "../module/resolvers/foundry-multiplayer-runtime.mjs";

// Wave E C1 (srd-area-reads): a creature's own areas and occupancy, behaviour rows, a set trap, a held zone and panel walls.
// Synthetic documents in dnd5e 6.x's shape (mechanics only).
const activity = (type, data={}) => ({_id: `act${type}`, type, sort: 0, activation: {type: "", override: false},
  range: {units: "self", override: false}, target: {override: false, template: {}, affects: {}}, effects: [], consumption: {targets: []}, ...data});
const feat = (name, text, activities={}, effects=[]) => convertItem({_id: `test${name.replaceAll(" ", "")}`.padEnd(16, "0").slice(0, 16), name,
  type: "feat", img: "icons/svg/item-bag.svg", effects, system: {source: SRD, identifier: name.toLowerCase().replaceAll(" ", "-"),
    type: {value: "monster"}, description: {value: text}, activities}});
const fire = activity("damage", {damage: {parts: [{number: 1, denomination: 10, bonus: "", types: ["fire"]}]}});

test("a creature's own space and Emanation are CarriedArea rules, and entering a creature's space is occupancy (Fire Form, Aberrant Ground)", () => {
  const [form] = feat("Fire Form", "<p>The elemental can enter a creature's space and stop there. The first time it enters a creature's "
    + "space on a turn, that creature takes 5 (1d10) Fire damage.</p>", {a: fire}).items;
  const [carried, enters] = form.system.ruleElements;
  assert.deepEqual(carried.data.area, {shape: "emanation", size: {value: 0, unit: "ft"}, persistence: {includesSpace: true, triggers: [
    {on: ["area.entered"], once: "turn", mover: "anchor", action: {schemaVersion: 1, id: carried.data.area.persistence.triggers[0].action.id,
      label: "Fire Form", costs: {allOf: []}, damage: carried.data.area.persistence.triggers[0].action.damage}}]}},
  "its own cells, burning a creature it moves onto once a turn, not one walking in");
  assert.deepEqual([carried.type, carried.data.label, carried.data.area.persistence.triggers[0].action.damage[0].damageType], ["CarriedArea", "Fire Form", "fire"]);
  assert.deepEqual(validateCarriedArea(carried), {ok: true, errors: []});
  assert.deepEqual(enters.data.domains, ["occupancy.enter"]);
  assert.deepEqual(form.flags.wildpath.conversion.notes, [], "its passive damage is the area's");
  assert.deepEqual(feat("Water Form", "<p>The elemental can enter an enemy's space and stop there.</p>").items[0].system.ruleElements
    .map(rule => rule.data.domains[0]), ["occupancy.enter.hostile"], "an enemy's space only (Q155 (c) default)");

  const emanation = activity("utility", {name: "Place Emanation", activation: {type: "special", override: false},
    target: {template: {type: "radius", size: "10", units: "ft"}, affects: {type: "space"}, override: false}});
  const [ground] = feat("Aberrant Ground", "<p>The ground in a 10-foot Emanation originating from the mouther is "
    + "&amp;Reference[Difficult Terrain].</p>", {a: emanation}).items;
  assert.deepEqual(ground.system.ruleElements, [{schemaVersion: 1, id: "aberrant-ground", type: "CarriedArea", data: {label: "Aberrant Ground",
    area: {shape: "emanation", size: {value: 10, unit: "ft"}, persistence: {difficultTerrain: {types: []}, triggers: []}}}}]);
  assert.deepEqual(validateCarriedArea(ground.system.ruleElements[0]).ok, true);
  assert.deepEqual(ground.flags.wildpath.conversion.notes, []);
  // Without Difficult Terrain its utility is passive as before; another creature's damage is no carried area.
  assert.deepEqual(feat("Murmur", "<p>A 10-foot Emanation originating from the mouther hums.</p>", {a: emanation}).items[0].system.ruleElements, []);
  const bite = feat("Hot Touch", "<p>A creature that touches the elemental takes 5 (1d10) Fire damage.</p>", {a: fire}).items[0];
  assert.ok(!bite.system.ruleElements.some(rule => rule.type === "CarriedArea"));
});

const gibbering = rows => feat("Gibbering", "<p class=\"feature\">The [[lookup @name lowercase]]{monster} babbles incoherently while it doesn't "
  + "have the Incapacitated condition. <em>Wisdom Saving Throw:</em> DC 10, any [[lookup @target.affects.type activity=a]] that starts "
  + "its turn within 20 feet of the [[lookup @name lowercase]]{monster} while it is babbling. <em>Failure:</em> The target rolls [[/r 1d8]] to "
  + `determine what it does during the current turn:</p>${rows.map(([at, text]) => `<p class="feature-trait"><strong>${at}.</strong> ${text}</p>`).join("")}`,
{a: activity("save", {_id: "actsave", target: {template: {type: "radius", size: "20", units: "ft"}, affects: {type: "creature"}, override: false},
  save: {ability: ["wis"], dc: {calculation: "", formula: "10"}}, damage: {parts: []}}),
b: activity("utility", {_id: "actroll", name: "Roll d8", roll: {prompt: true, visible: false, name: "Roll d8", formula: "1d8"}})});
const ROWS = [["1–4", "The target does nothing."], ["5–6", "The target takes no action or Bonus Action and uses all its movement to move in a "
  + "random direction."], ["7–8", "The target makes a melee attack against a randomly determined creature within its reach."]];

test("a save that rolls what its target does is a draw over its text's rows, each row's effect capping what it may do (Gibbering)", () => {
  const [item] = gibbering(ROWS).items;
  const [trigger] = item.system.ruleElements;
  const {action} = trigger.data;
  assert.deepEqual([trigger.data.event, trigger.data.around, trigger.data.predicate], ["turn.started", {radius: 20, affects: "others", on: "others"},
    {missingCondition: "incapacitated"}]);
  assert.deepEqual(action.draw, {choiceId: "behavior", formula: "1d8", perTarget: true});
  assert.deepEqual(action.configuration[0].options.map(option => [option.id, option.range]), [["r1", [1, 4]], ["r5", [5, 6]], ["r7", [7, 8]]]);
  assert.deepEqual(action.configuration[0].effects, [{type: "keepEffect", effectIds: ["row-1", "row-2", "row-3"],
    keep: {r1: ["row-1"], r5: ["row-2"], r7: ["row-3"]}}]);
  assert.deepEqual(action.effects.map(effect => [effect.name, effect.ruleElements.map(rule => rule.data.resources), effect.saveOutcomePolicy,
    effect.duration]), [
    ["Gibbering (1–4)", [["action", "bonus", "reaction"], ["movement"]], "failure", {value: 0, units: "turns", expiry: "turnEnd"}],
    ["Gibbering (5–6)", [["action", "bonus"]], "failure", {value: 0, units: "turns", expiry: "turnEnd"}],
    ["Gibbering (7–8)", [], "failure", {value: 0, units: "turns", expiry: "turnEnd"}]]);
  assert.equal(validateActionDefinition(action).ok, true);
  assert.deepEqual(item.flags.wildpath.conversion.notes, ["draw: what else its result's text says is by hand"],
    "the save and its Roll d8 are the draw's; a random move and attack are by hand");
  // Rows that overlap (or leave a gap) are not read: the save stays passive, by hand.
  const [overlapping] = gibbering([ROWS[0], ["4–6", ROWS[1][1]], ROWS[2]]).items;
  assert.deepEqual(overlapping.system.ruleElements, []);
  assert.ok(overlapping.flags.wildpath.conversion.notes.some(note => note.startsWith("\"save\" is passive or triggered")));
  // An Action's save rolling the same rows is drawn too, not only an aura's.
  const [babble] = feat("Babble", "<p><em>Wisdom Saving Throw:</em> DC 10, one creature within 30 feet. <em>Failure:</em> The target rolls "
    + `[[/r 1d8]] to determine what it does during the current turn:</p>${ROWS.map(([at, text]) => `<p><strong>${at}.</strong> ${text}</p>`).join("")}`,
  {a: activity("save", {activation: {type: "action", override: false}, target: {template: {}, affects: {type: "creature", count: "1"},
    override: false}, save: {ability: ["wis"], dc: {calculation: "", formula: "10"}}, damage: {parts: []}})}).items;
  const babbled = babble.system.definition;
  assert.deepEqual([babbled.costs, babbled.draw], [{allOf: [{capability: "action", amount: 1}]}, {choiceId: "behavior", formula: "1d8",
    perTarget: true}]);
  assert.deepEqual(babbled.effects.map(effect => effect.name), ["Babble (1–4)", "Babble (5–6)", "Babble (7–8)"]);
  assert.equal(validateActionDefinition(babbled).ok, true);
  assert.deepEqual(babble.flags.wildpath.conversion.notes, ["draw: what else its result's text says is by hand"]);
});

// Leftover read-around-book: 2014 wordings of a creature's own aura, in dnd5e's older data (no activities, upgradeLegacy).
// The wording is our own.
const legacySave = (name, text, {radius, ability="wis"}) => convertItem({_id: `test${name.replaceAll(" ", "")}`.padEnd(16, "0").slice(0, 16),
  name, type: "feat", img: "icons/svg/item-bag.svg", effects: [], system: {source: SRD, description: {value: text}, actionType: "save",
    activation: {type: "special", cost: null, condition: ""}, duration: {value: "1", units: "turn"}, range: {value: null, units: "self"},
    target: {value: String(radius), units: "ft", type: "radius"}, save: {ability, dc: 10, scaling: "flat"}, damage: {parts: []}}});

test("2014 behaviour rows in running prose are the same draw (a 2014 Gibbering)", () => {
  const PROSE = "On a 1 to 3, the creature does nothing. On a 4 or 5, the creature takes no action or bonus action and wanders off in a "
    + "random direction. On a 6, the creature attacks whoever is nearest.";
  const read = text => {
    const item = legacySave("Babbling", `<p>Each creature that starts its turn within 15 feet of the blob must succeed on a DC 10 Wisdom `
      + `saving throw. On a failure, the creature can't take reactions until the start of its next turn and rolls a d6 to determine what `
      + `it does during its turn.</p><p>${text}</p>`, {radius: 15}).items[0];
    const action = item.system.ruleElements[0]?.data.action;
    return action?.draw ? {draw: action.draw, rows: action.configuration.at(-1).options.map(option => [option.label, option.range]),
      caps: action.effects.map(effect => effect.ruleElements.map(rule => rule.data.resources)), notes: item.flags.wildpath.conversion.notes,
      valid: validateActionDefinition(action).ok} : null;
  };
  assertReads(read, {reads: [{text: PROSE, expected: {draw: {choiceId: "behavior", formula: "1d6", perTarget: true},
    rows: [["1–3", [1, 3]], ["4–5", [4, 5]], ["6", [6, 6]]],
    caps: [[["action", "bonus", "reaction"], ["movement"]], [["action", "bonus"]], []],
    notes: ["draw: what else its result's text says is by hand", "draw: what its failure does beside its roll is by hand"], valid: true}}],
  misses: [{name: "a gap in its rows", text: "On a 1 to 3, the creature does nothing. On a 5 or 6, the creature attacks whoever is nearest."},
    {name: "no rows", text: "The creature then babbles back."}]});
});

test("2014 terrain around its creature with a save for each creature starting its turn there is its CarriedArea's turn trigger (a 2014 Aberrant Ground)", () => {
  const read = text => {
    const item = legacySave("Sticky Ground", `<p>${text}</p>`, {radius: 10, ability: "str"}).items[0];
    const [rule] = item.system.ruleElements;
    if ( rule?.type !== "CarriedArea" ) return null;
    assert.deepEqual(validateCarriedArea(rule), {ok: true, errors: []});
    const [trigger] = rule.data.area.persistence.triggers;
    return {size: rule.data.area.size.value, terrain: rule.data.area.persistence.difficultTerrain, on: trigger.on, save: trigger.action.save,
      effects: trigger.action.effects.map(effect => [effect.ruleElements, effect.duration, effect.saveOutcomePolicy]),
      notes: item.flags.wildpath.conversion.notes};
  };
  const zero = [{schemaVersion: 1, id: "speed-zero", type: "ResourceCap", data: {resources: ["movement"], maximum: 0}}];
  assertReads(read, {reads: [
    {text: "The floor in a 10-foot radius around the blob is sticky difficult terrain. Each creature that starts its turn in that area "
      + "must succeed on a DC 10 Strength saving throw or have its speed reduced to 0 until the start of its next turn.",
    expected: {size: 10, terrain: {types: []}, on: ["turn.started"], save: {ability: "might", dc: {value: 10}},
      effects: [[zero, {value: 1, units: "rounds", expiry: "targetTurnStart"}, "failure"]], notes: []}},
    {name: "at its turn's end", text: "The floor around the blob is difficult terrain. Any creature that ends its turn in it must succeed "
      + "on a DC 10 Strength saving throw or have its speed reduced to 0 until the end of its next turn.",
    expected: {size: 10, terrain: {types: []}, on: ["turn.ended"], save: {ability: "might", dc: {value: 10}},
      effects: [[zero, {value: 1, units: "rounds", expiry: "targetTurnEnd"}, "failure"]], notes: []}}],
  misses: [{name: "no terrain", text: "Each creature that starts its turn in that area must succeed on a DC 10 Strength saving throw or "
    + "have its speed reduced to 0 until the start of its next turn."},
  {name: "not difficult terrain", text: "The floor around the blob is not difficult terrain. Each creature that starts its turn in that "
    + "area must succeed on a DC 10 Strength saving throw or have its speed reduced to 0 until the start of its next turn."}]});
  // A failure saying more than Speed 0 keeps its marker by hand.
  const more = legacySave("Sticky Ground", "<p>The floor around the blob is difficult terrain. Each creature that starts its turn in that "
    + "area must succeed on a DC 10 Strength saving throw or have its speed reduced to 0 and its shoes glued.</p>", {radius: 10, ability: "str"})
    .items[0];
  assert.deepEqual(more.system.ruleElements[0].data.area.persistence.triggers[0].action.effects[0].ruleElements, []);
  assert.ok(more.flags.wildpath.conversion.notes.includes("save: a failure marks its creature only; what it does is by hand"));
  // So does one whose next sentence says more of it: every sentence after the save is the failure's, read whole or not at all.
  const after = legacySave("Sticky Ground", "<p>The floor around the blob is difficult terrain. Each creature that starts its turn in that "
    + "area must succeed on a DC 10 Strength saving throw or have its speed reduced to 0 until the start of its next turn. A creature "
    + "stuck this way also can't speak.</p>", {radius: 10, ability: "str"}).items[0];
  assert.deepEqual(after.system.ruleElements[0].data.area.persistence.triggers[0].action.effects[0].ruleElements, []);
  assert.ok(after.flags.wildpath.conversion.notes.includes("save: a failure marks its creature only; what it does is by hand"));
  // The failure's words are effectTextRules' failure words: "can't take reactions" is its no-Reaction cap too.
  const reactions = legacySave("Sticky Ground", "<p>The floor around the blob is difficult terrain. Each creature that starts its turn in "
    + "that area must succeed on a DC 10 Strength saving throw or have its speed reduced to 0 until the start of its next turn. It also "
    + "can't take reactions until the start of its next turn.</p>", {radius: 10, ability: "str"}).items[0];
  assert.deepEqual(reactions.system.ruleElements[0].data.area.persistence.triggers[0].action.effects[0].ruleElements.map(rule => rule.id),
    ["speed-zero", "no-reaction"]);
  assert.deepEqual(reactions.flags.wildpath.conversion.notes, []);
  // Its template on the save activity (dnd5e 6.x), which a turn aura would also read: still the terrain's CarriedArea.
  const [onActivity] = feat("Sticky Ground", "<p>The floor around the blob is difficult terrain. Each creature that starts its turn in that "
    + "area must succeed on a DC 10 Strength saving throw or have its speed reduced to 0 until the start of its next turn.</p>",
  {a: activity("save", {activation: {type: "special", override: false}, duration: {value: "1", units: "turn", override: false},
    target: {template: {type: "radius", size: "10", units: "ft"}, affects: {type: "creature"}, override: false},
    save: {ability: ["str"], dc: {calculation: "", formula: "10"}}, damage: {parts: []}})}).items;
  const [area] = onActivity.system.ruleElements;
  assert.deepEqual([area.type, area.data.area.persistence.difficultTerrain, area.data.area.persistence.triggers[0].on,
    area.data.area.persistence.triggers[0].action.effects[0].ruleElements], ["CarriedArea", {types: []}, ["turn.started"], zero]);
});

const trap = text => convertItem({_id: "testHuntingTrap0", name: "Hunting Trap", type: "consumable", img: "icons/svg/trap.svg",
  effects: [{_id: "trapped000000000", name: "Trapped", description: "", changes: [], statuses: [], duration: {value: null, units: "seconds"}}],
  system: {source: SRD, identifier: "hunting-trap", uses: {max: "1", spent: 0, recovery: []}, description: {value: text}, activities: {a: activity("save", {
    activation: {type: "", override: false, condition: "Steps on the plate"}, range: {units: "spec", override: false},
    target: {template: {}, affects: {type: "creature", count: "1"}, override: false}, save: {ability: "dex", dc: {calculation: "", formula: "13"}},
    damage: {parts: [{number: 1, denomination: 4, bonus: "", types: ["piercing"]}]}, effects: [{_id: "trapped000000000", onSave: false}]})}}});
const PLATE = "A creature that steps on the plate must succeed on a DC 13 Dexterity saving throw or take 1d4 Piercing damage and have its "
  + "Speed reduced to 0 until the start of its next turn.";

test("gear its user sets (\"As a Utilize action, you can set\") is a trap Action springing once, its failure's Speed 0 read (Hunting Trap)", () => {
  const converted = trap(`<p>As a Utilize action, you can set a Hunting Trap, which snaps shut when a creature steps on a pressure plate. ${PLATE}</p>`);
  const definition = converted.items.find(item => item.type === "action").system.definition;
  assert.deepEqual([definition.costs, definition.range, definition.area.shape, definition.area.persistence.duration],
    [{allOf: [{capability: "action", amount: 1}, {capability: "hunting-trap", amount: 1}]}, {type: "ranged", normal: {value: 5, unit: "ft"}},
      "cube", null], "setting it spends the trap's own use: one trap, one set trap");
  assert.equal(definition.area.persistence.hidden, undefined, "the player who set it sees it");
  const [trigger] = definition.area.persistence.triggers;
  assert.deepEqual([trigger.on, trigger.once, trigger.action.save], [["area.entered"], "area", {ability: "agility", dc: {value: 13}}]);
  assert.deepEqual(trigger.action.effects.map(effect => [effect.type, effect.name, effect.conditionId, effect.ruleElements, effect.duration]),
    [["effect", "Trapped", undefined, [{schemaVersion: 1, id: "speed-zero", type: "ResourceCap", data: {resources: ["movement"], maximum: 0}}],
      {value: 1, units: "rounds", expiry: "targetTurnStart"}]], "its own custom effect, never the trapped status");
  assert.equal(validateActionDefinition(definition).ok, true);
  assert.deepEqual(converted.notes, ["trap: what its text says after a failure's first sentence (a chain's tether), and taking the set trap up "
    + "again (giving back its use), are by hand"]);
  // Without "you can set" it is no set trap: its save stays passive.
  const plate = trap(`<p>${PLATE}</p>`);
  assert.ok(!plate.items.some(item => item.system?.definition?.area));
  assert.ok(plate.notes.some(note => note.includes("passive or triggered")));
});

const spell = (name, text, activities, {template={}, properties=["vocal", "somatic", "concentration"]}={}) => convertItem({
  _id: `test${name.replaceAll(" ", "")}`.padEnd(16, "0").slice(0, 16), name, type: "spell", img: "systems/dnd5e/icons/spell.webp", effects: [],
  system: {source: SRD, identifier: name.toLowerCase().replaceAll(" ", "-"), level: 2, school: "ill", preparation: {mode: "prepared"},
    properties, activation: {type: "action"}, range: {value: "120", units: "ft"}, duration: {value: "10", units: "minute"},
    target: {template, affects: {}}, description: {value: text}, activities}});
const cast = (template={}) => activity("utility", {name: "Cast", activation: {type: "action", override: false},
  range: {override: false}, target: {template, affects: {}, override: !!template.type}});

test("a utility spell's area holding conditions and Immunity on those inside is a lasting area, each held only there (Silence)", () => {
  const silence = spell("Hush", "<p>For the duration, no sound can be created within a 20-foot-radius Sphere. Any creature or object entirely "
    + "inside the Sphere has Immunity to Thunder damage, and creatures have the &amp;Reference[deafened apply=false] condition while entirely "
    + "inside it. Casting a spell that includes a Verbal component is impossible there.</p>", {a: cast()},
  {template: {type: "sphere", size: "20", units: "ft"}});
  const [item] = silence.items;
  const {area, targeting} = item.system.definition;
  assert.deepEqual([targeting.type, area.shape, area.size.value, area.persistence.duration, area.persistence.concentration],
    ["area", "radial", 20, {unit: "round", value: 100}, true]);
  const [trigger] = area.persistence.triggers;
  assert.deepEqual([trigger.on, trigger.action.save], [["area.entered"], undefined], "held on entering, no save");
  assert.deepEqual(trigger.action.effects.map(effect => [effect.conditionId ?? effect.name, effect.metadata,
    effect.ruleElements?.[0]?.data]), [["deafened", {endsWhen: "leavesArea"}, undefined], ["silenced", {endsWhen: "leavesArea"}, undefined],
    ["Hush", {endsWhen: "leavesArea"}, {damageTypes: ["thunder"]}]]);
  assert.equal(item.system.definition.effects, undefined, "the cast itself gives nothing: the area holds them");
  assert.equal(validateActionDefinition(item.system.definition).ok, true);
  assert.deepEqual(silence.notes, []);
  assert.equal(area.persistence.dispellable, undefined);
  // "can't be dispelled by Dispel Magic" holds on any lasting area, not only a wall.
  assert.equal(spell("Hush", "<p>For the duration, no sound can be created within a 20-foot-radius Sphere. Creatures have the "
    + "&amp;Reference[deafened apply=false] condition while entirely inside it. It can't be dispelled by "
    + "@UUID[Compendium.dnd5e.spells24.Item.phbsplDispelMagi]{Dispel Magic}.</p>", {a: cast()}, {template: {type: "sphere", size: "20", units: "ft"}})
    .items[0].system.definition.area.persistence.dispellable, false);
  // A utility spell's area that holds nothing stays by hand.
  const quiet = spell("Murmur", "<p>For the duration, a 20-foot-radius Sphere hums softly.</p>", {a: cast()},
    {template: {type: "sphere", size: "20", units: "ft"}});
  assert.equal(quiet.items[0].system.definition.area, undefined);
  assert.ok(quiet.notes.some(note => note.startsWith("not automated (utility")));
});

const PUSH = "If the wall cuts through a creature's space when it appears, the creature is pushed to one side of the wall (you choose which side).";

test("a panel wall pushing aside what it appears in blocks, its panels sections by thickness; an invisible, unbreakable one blocks movement only (Wall of Stone, Wall of Force)", () => {
  const wall = (id, name, width, size) => activity("utility", {_id: id, name, activation: {type: "action", override: false}, range: {override: false},
    target: {template: {type: "wall", size, count: "10", width, height: "10", units: "ft", contiguous: true}, affects: {}, override: true}});
  const stone = spell("Stone Wall", `<p>A wall of stone springs into existence. ${PUSH}</p><p>Each panel has AC 15 and 30 Hit Points per inch of `
    + "thickness, and it has Immunity to Poison and Psychic damage.</p>", {a: wall("actSquare", "Square Panels", "1/2", "10"),
    b: wall("actLong", "Long Panels", "1/4", "20")});
  const panels = name => stone.items.find(item => item.name.includes(name)).system.definition;
  for ( const [name, size, length, hp] of [["Square", 10, 100, 180], ["Long", 20, 200, 90]] ) {
    const {area} = panels(name);
    assert.deepEqual([area.shape, area.size.value, area.persistence.blocks, area.persistence.sections, area.persistence.dispellable],
      ["wall", length, ["move", "sight"], {size, ac: 15, hp, ruleElements: [{schemaVersion: 1, id: "section-immunity", type: "GrantImmunity",
        data: {damageTypes: ["poison", "psychic"]}}]}, undefined], `${name} Panels: 30 Hit Points per inch of its thickness`);
    assert.equal(validateActionDefinition(panels(name)).ok, true);
  }
  assert.deepEqual(stone.notes, ["area: what else its description says is by hand"], "enclosing, permanence and the like stay by hand");

  const kept = srdItem("wall-of-stone-square-panels-phbsplWallofSton");
  assert.equal(kept.system.definition.area.persistence.permanent, true, "kept for its full duration it stays");

  const force = spell("Force Wall", `<p>An Invisible wall of force springs into existence. ${PUSH}</p><p>Nothing can physically pass through `
    + "the wall. It is immune to all damage and can't be dispelled by @UUID[Compendium.dnd5e.spells24.Item.phbsplDispelMagi]{Dispel Magic}.</p>",
  {a: activity("utility", {_id: "actGlobe", name: "Sphere or Globe", activation: {type: "action", override: false}, range: {override: false},
    target: {template: {type: "sphere", size: "10", units: "ft"}, affects: {}, override: true}}), b: wall("actPanels", "Panels", "1/12", "10")});
  const {persistence} = force.items.find(item => item.name.includes("Panels")).system.definition.area;
  assert.deepEqual([persistence.blocks, persistence.sections, persistence.dispellable, persistence.concentration], [["move"], undefined, false, true]);
  // Its globe has no panels (Q143): nothing passes its edge: bodies, attacks, spells or a breath's damage.
  const through = {tagsAny: ["attack", "spell", ...DAMAGE_TYPES.map(type => `damage:${type}`)]};
  const globe = force.items.find(item => item.name.includes("Globe")).system.definition;
  assert.deepEqual([globe.area.shape, globe.area.size.value, globe.area.persistence.sections, globe.area.persistence.dispellable, globe.area.persistence.bars],
    ["radial", 10, undefined, false, {moves: ["voluntary", "forced"], way: "both", attacks: through, unaffected: through}]);
  assert.equal(validateActionDefinition(globe).ok, true);
  // Without its push sentence a utility wall stays by hand.
  const plain = spell("Plain Wall", "<p>Each panel has AC 15 and 30 Hit Points per inch of thickness.</p>", {a: wall("actSquare", "Square Panels", "1/2", "10")});
  assert.equal(plain.items[0].system.definition.area, undefined);
});

test("a stat block's save its one creature makes is that creature, with its size, hold and range, not dnd5e's template", () => {
  assertReads(oneCreatureSave, {reads: [
    {name: "seen in range", text: "Wisdom Saving Throw: DC 16, one creature the test eel can see within 30 feet. Failure: It is held.", expected: {feet: 30}},
    {name: "a size, its DC missing", text: "Dexterity Saving Throw:  DC , one Medium or smaller creature the monster can see within 10 ft. Failure: Held.",
      expected: {maxSize: "medium", feet: 10}},
    {name: "held", text: "Constitution Saving Throw: DC 13, one creature Grappled by the test crab.", expected: {sourceCondition: "grappled"}},
    {name: "charmed by its user", text: "Constitution Saving Throw: DC 13, one creature Charmed by the test eel within 5 feet.",
      expected: {sourceCondition: "charmed", feet: 5}},
    {name: "under a condition from anyone", text: "Wisdom Saving Throw: DC 13, one Frightened creature the test eel can see within 30 feet.",
      expected: {eligible: {hasCondition: "frightened"}, feet: 30}}
  ], misses: [
    {name: "a condition it can't name", text: "Wisdom Saving Throw: DC 13, one Willing creature the test eel can see within 30 feet."},
    {name: "each creature", text: "Dexterity Saving Throw: DC 13, each creature in a 10-foot Emanation originating from the crab."},
    {name: "one of several clauses", text: "Constitution Saving Throw: DC 13, one creature within 5 feet that is willing or that is held."},
    {name: "no save", text: "The crab holds one creature within 10 feet."}
  ]});
  const save = (count, text) => feat("Test Grasp", `<p><em>Wisdom Saving Throw:</em> DC 12, ${text}</p><p><em>Failure:</em> The target has the Prone condition.</p>`,
    {a: activity("save", {activation: {type: "action", override: false}, save: {ability: ["wis"], dc: {calculation: "", formula: "12"}},
      target: {override: false, template: {type: "radius", size: "10", units: "ft"}, affects: {type: "creature", count}}})}).items[0].system.definition;
  const held = save("1", "one creature Grappled by the crab.");
  assert.deepEqual([held.range, held.targeting, held.area], [{type: "ranged", normal: {value: 10, unit: "ft"}},
    {type: "single", required: true, count: 1, sourceCondition: "grappled"}, undefined], "its template's size, when no range is said");
  assert.equal(validateActionDefinition(held).ok, true);
  assert.deepEqual(save("1", "one Frightened creature the [[lookup @name lowercase]]{monster} can see.").targeting, {type: "single", required: true, count: 1,
    eligible: {all: [{hasCondition: "frightened"}, {equals: {path: "seenBySource", value: true}}]}}, "its condition and its sight, both");
  const each = save("", "each creature in a 10-foot Emanation originating from the crab.");
  assert.deepEqual([each.targeting, each.area.shape], [{type: "area"}, "emanation"], "an area save stays one, on allies too (Q74)");
  assert.deepEqual(save("", "each enemy in a 10-foot Emanation originating from the crab.").targeting, {type: "area", eligible: HOSTILE});
});

const HOSTILE = {equals: {path: "hostile", value: true}};
const not = type => ({not: {any: [{equals: {path: "actor.system.details.type", value: type}}, {equals: {path: "actor.system.details.subtype", value: type}}]}});
test("whom a stat block's area takes: its enemies, not a creature type, only those that see it", () => {
  const dc = "Wisdom Saving Throw: DC 14, each";
  assertReads(areaCreaturesOf, {reads: [
    {name: "enemies", text: `${dc} enemy in a 20-foot-radius Sphere centered on a point the test eel can see within 120 feet.`, expected: HOSTILE},
    {name: "enemies in every one of its saves", text: `${dc} enemy in a 60-foot Emanation. Failure: It falls. ${dc} enemy in a 60-foot Emanation.`, expected: HOSTILE},
    {name: "not a type, before its shape", text: `${dc} creature that isn't a Construct in a 20-foot Emanation originating from the eel.`, expected: not("construct")},
    {name: "what it sees and not a type, after its shape", text: `${dc} creature in a 60-foot Cone that can see the eel and isn’t a Construct.`,
      expected: {all: [{equals: {path: "seesSource", value: true}}, not("construct")]}},
    {name: "two types", text: `${dc} Beast and Giant in a 300-foot Emanation originating from the eel.`,
      expected: {oneOf: {path: "actor.system.details.type", values: ["beast", "giant"]}}}
  ], misses: [
    {name: "every creature", text: `${dc} creature in a 60-foot Cone.`},
    {name: "a qualifier not read", text: `${dc} creature in a 60-foot Cone that is holding its breath.`},
    {name: "two saves that differ", text: `${dc} enemy in a 60-foot Emanation. Failure: It falls. ${dc} creature in a 60-foot Emanation.`},
    {name: "one creature", text: "Wisdom Saving Throw: DC 14, one creature the eel can see within 60 feet."},
    {name: "no save", text: "The eel pushes each enemy in a 20-foot Emanation."}
  ]});
  const targetingOf = (file, item) => packed("srd-creatures", file).items.filter(entry => entry.name.startsWith(item)).map(entry => {
    assert.equal(validateActionDefinition(entry.system.definition).ok, true, file);
    return entry.system.definition.targeting;
  });
  const enemies = {type: "area", eligible: HOSTILE};
  assert.deepEqual(targetingOf("planetar-mmPlanetar000000", "Holy Burst"), [enemies]);
  assert.deepEqual(targetingOf("rakshasa-mmRakshasa000000", "Baleful Command"), [enemies]);
  assert.deepEqual(targetingOf("sphinx-of-lore-mmSphinxOfLore00", "Mind-Rending Roar"), [enemies]);
  assert.deepEqual(targetingOf("sphinx-of-valor-mmSphinxOfValor0", "Roar"), [enemies, enemies, enemies]);
  assert.deepEqual(targetingOf("lich-mmLich0000000000", "Disrupt Life"), [{type: "area", eligible: not("undead")}]);
  assert.deepEqual(targetingOf("ghost-mmGhost000000000", "Horrific Visage"),
    [{type: "area", eligible: {all: [{equals: {path: "seesSource", value: true}}, not("undead")]}}]);
  assert.deepEqual(targetingOf("succubus-mmSuccubus000000", "Draining Kiss"), [{type: "single", required: true, count: 1, sourceCondition: "charmed"}]);
  assert.deepEqual(targetingOf("sea-hag-mmSeaHag00000000", "Death Glare"), [{type: "single", required: true, count: 1,
    eligible: {all: [{hasCondition: "frightened"}, {equals: {path: "seenBySource", value: true}}]}}]);
});


test("turning reaches each creature of its type its user chooses around it, and ends on damage or its user's Incapacitated or death", () => {
  assertReads(turnedCreatures, {reads: [
    {name: "of your choice", text: "Each Undead of your choice within 30 feet of you must make a Wisdom saving throw.", expected: {type: "undead", feet: 30}},
    {name: "another feature's turning", text: "Each Undead that fails its saving throw against that use of Turn Undead takes Radiant damage.", expected: {type: "undead"}}
  ], misses: [
    {name: "any creature", text: "Each creature of your choice within 30 feet of you must make a Wisdom saving throw."},
    {name: "no choice", text: "Each Undead within 30 feet of you takes damage."}
  ]});
  for ( const name of ["channel-divinity-turn-undead-1trkuj1s3c7bl000", "sear-undead-phbclcSearUndead"] ) {
    const {definition} = srdItem(name).system;
    assert.deepEqual([definition.range, definition.targeting, definition.area], [{type: "self"}, {type: "area", refinementPolicy: {requiresSelection: true},
      eligible: {equals: {path: "actor.system.details.type", value: "undead"}}}, {shape: "emanation", size: {value: 30, unit: "ft"}}], name);
    const endings = ["damaged", {when: "incapacitated", of: "source"}];
    assert.deepEqual(definition.effects.map(effect => [effect.conditionId, effect.metadata.endsWhen]),
      [["frightened", endings], ["incapacitated", endings]], name);
    assert.equal(validateActionDefinition(definition).ok, true, name);
  }
  assert.equal(srdItem("channel-divinity-divine-spark-save-1sxm1g41rx00ra00").system.definition.targeting.type, "single", "its other uses as before");
});

test("the committed Aboleth, Chuul and Bugbear Stalker each aim at the one creature they name", () => {
  const targetingOf = (file, item) => packed("srd-creatures", file).items.find(entry => entry.name.startsWith(item)).system.definition.targeting;
  const one = {type: "single", required: true, count: 1};
  const seen = {eligible: {equals: {path: "seenBySource", value: true}}};
  assert.deepEqual(targetingOf("aboleth-mmAboleth0000000", "Dominate Mind"), {...one, ...seen});
  assert.deepEqual(targetingOf("chuul-mmChuul000000000", "Paralyzing Tentacles"), {...one, sourceCondition: "grappled"});
  assert.deepEqual(targetingOf("bugbear-stalker-mmBugbearStalker", "Quick Grapple"), {...one, maxSize: "medium", ...seen});
});

test("a save dnd5e aims at one creature takes the size and hold its text asks of it", () => {
  assertReads(targetLimitsOf, {reads: [
    {name: "seen in range", text: "Strength Saving Throw: DC 12, one Medium or smaller creature the snake can see within 5 feet.", expected: {maxSize: "medium"}},
    {name: "held, with a limit of its own", text: "Strength Saving Throw: DC 19, one Large or smaller creature Grappled by the worm (it can have up to three creatures swallowed at a time).",
      expected: {maxSize: "large", sourceCondition: "grappled"}},
    {name: "in its space", text: "Constitution Saving Throw: DC 14, one Large or smaller creature in the stalker's space.", expected: {maxSize: "large"}},
    {name: "each in its space", text: "Strength Saving Throw: DC 13, each Medium or smaller creature in the elemental's space.", expected: {maxSize: "medium"}},
    {name: "run through", text: "The rider can move through the spaces of Medium or smaller creatures. Strength Saving Throw: DC 14.", expected: {maxSize: "medium"}},
    {name: "held, its creature's label missing", text: "Dexterity Saving Throw: DC 15,  Grappled by the eel (it can have up to two creatures swallowed at a time).",
      expected: {sourceCondition: "grappled"}},
    {name: "each it holds", text: "Constitution Saving Throw: DC 14, each creature Grappled by the eel.",
      expected: {type: "multiple", count: 20, refinementPolicy: {minSelections: 1}, sourceCondition: "grappled"}},
    {name: "under a condition", text: "Dexterity Saving Throw: DC 16, within 5 feet that has the Prone condition.", expected: {eligible: {hasCondition: "prone"}}},
    {name: "one of two conditions from its user", text: "Intelligence Saving Throw: DC 16, within 30 feet. that is Charmed or Grappled by the eel.",
      expected: {eligible: {any: [{equals: {path: "fromSource.charmed", value: true}}, {equals: {path: "fromSource.grappled", value: true}}]}}},
    {name: "willing, or under one of several", text: "Constitution Saving Throw: DC 17, one creature within 5 feet that is willing or that has the Grappled, Incapacitated, or Restrained condition.",
      expected: {willingUnless: {any: ["grappled", "incapacitated", "stunned", "paralyzed", "petrified", "unconscious", "dead", "restrained"]
        .map(hasCondition => ({hasCondition}))}}}
  ], misses: [
    {name: "willing, or under one it can't name", text: "Constitution Saving Throw: DC 17, one creature within 5 feet that is willing or that has the Grappled or Sleepy condition."},
    {name: "a condition it gives", text: "Dexterity Saving Throw: DC 16, one creature within 5 feet. Failure: It falls. A creature that has the Prone condition stays down."},
    {name: "any creature", text: "Dexterity Saving Throw: DC 13, one creature the crab can see within 30 feet."},
    {name: "each creature", text: "Dexterity Saving Throw: DC 13, each creature in a 10-foot Emanation originating from the crab."},
    {name: "a hit", text: "If the target is a Medium or smaller creature, it has the Prone condition."}
  ]});
  const pummel = feat("Test Pummel", "<p><em>Dexterity Saving Throw:</em> DC 17, one creature Grappled by the crab.</p><p><em>Failure:</em> 10 (3d6) damage.</p>",
    {a: activity("save", {activation: {type: "action", override: false}, save: {ability: ["dex"], dc: {calculation: "", formula: "17"}},
      target: {override: false, template: {}, affects: {type: "creature", count: "1"}}})}).items[0].system.definition;
  assert.deepEqual(pummel.targeting, {type: "single", required: true, count: 1, sourceCondition: "grappled"});
});

test("a save only a Prone, held or Charmed creature makes refuses any other (Trample, Swallow, Tentacle Slam, Consume Memories)", () => {
  const targetingOf = (file, item) => {
    const {definition} = packed("srd-creatures", file).items.find(entry => entry.name.startsWith(item) && entry.system.definition?.save).system;
    assert.equal(validateActionDefinition(definition).ok, true, file);
    return definition.targeting;
  };
  const token = (statuses, effects=[]) => ({id: "t", actor: {statuses: new Set(statuses), effects}});
  for ( const file of ["elephant-mmElephant000000", "mammoth-mmMammoth0000000", "gorgon-mmGorgon00000000"] ) {
    const {eligible} = targetingOf(file, "Trample");
    assert.deepEqual([ineligibleTarget(eligible, token([]), null), ineligibleTarget(eligible, token(["prone"]), null)], [true, false], file);
  }
  assert.deepEqual(targetingOf("kraken-mmKraken00000000", "Swallow"), {type: "single", required: true, count: 1, sourceCondition: "grappled"});
  assert.deepEqual(targetingOf("otyugh-mmOtyugh00000000", "Tentacle Slam"),
    {type: "multiple", required: true, count: 20, refinementPolicy: {minSelections: 1}, sourceCondition: "grappled"});
  const {eligible} = targetingOf("aboleth-mmAboleth0000000", "Consume Memories");
  const aboleth = {id: "a", actor: {uuid: "Actor.aboleth"}};
  const from = (status, sourceRef) => token([status], [{id: "e", statuses: new Set([status]), flags: {wildpath: {conditionEffect: {sourceRef}}}}]);
  assert.deepEqual([from("charmed", "Actor.aboleth"), from("grappled", "Actor.aboleth"), from("grappled", "Actor.other"), token([])]
    .map(target => ineligibleTarget(eligible, target, aboleth)), [false, false, true, true], "by it, not by another");
});

test("a saver's type or size gives its save Advantage or Disadvantage (Shatter, the Talismans, Ensnaring Strike)", () => {
  const mode = (predicate, way="disadvantage") => [{schemaVersion: 1, id: `saver-${way}`, type: "RollMode", data: {domains: ["save"], mode: way}, predicate}];
  assertReads(typedSaveModes, {none: [], reads: [
    {name: "one type", text: "It makes a save. A Construct has Disadvantage on the save.", expected: mode({equals: {path: "save.saverType", value: "construct"}})},
    {name: "either of two", text: "It makes a save. If the target is a Fiend or an Undead, it has Disadvantage on the save.",
      expected: mode({oneOf: {path: "save.saverType", values: ["fiend", "undead"]}})},
    {name: "a size", text: "It makes a save. A Huge or larger creature has Advantage on this save.",
      expected: mode({oneOf: {path: "save.saverSize", values: ["huge", "gargantuan"]}}, "advantage")}
  ], misses: [
    {name: "other saves", text: "A Construct has Disadvantage on saving throws against spells."},
    {name: "no type", text: "The target has Advantage on the save if you or your allies are fighting it."},
    {name: "a held creature", text: "A creature that does so has Disadvantage on the saving throw."}
  ]});
  const modes = (file, type, width=1) => {
    const {definition} = srdItem(file).system;
    assert.equal(validateActionDefinition(definition).ok, true, file);
    return saveRollModesFor({targetActor: {statuses: new Set(), items: [], effects: [], system: {details: {type}}}, definition,
      ability: definition.save.ability, token: {id: "t", width, height: width}, game: {}}).map(entry => entry.mode);
  };
  assert.deepEqual([modes("shatter-phbsplShatter000", "construct"), modes("shatter-phbsplShatter000", "humanoid")], [["disadvantage"], []]);
  const [good, evil] = ["talisman-of-pure-good-pure-rebuke-dmgTalismanOfPur", "talisman-of-ultimate-evil-ultimate-end-dmgTalismanOfUlt"];
  assert.deepEqual([modes(good, "undead"), modes(good, "celestial"), modes(evil, "celestial"), modes(evil, "fiend")], [["disadvantage"], [], ["disadvantage"], []]);
  const vines = "ensnaring-strike-save-phbsplEnsnaringS";
  assert.deepEqual([modes(vines, "beast", 1), modes(vines, "beast", 2)], [[], ["advantage"]], "Medium, then Large");
  for ( const file of ["adult-blue-dragon-mmAdultBlueDrago", "ancient-blue-dragon-mmAncientBlueDra"] ) for ( const item of packed("srd-creatures", file).items ) {
    if ( item.name === "Shatter" ) assert.equal(item.system.definition.save.rollModes[0].predicate.equals.value, "construct", file);
  }
});

test("a swallow with no save dnd5e leaves at self is on the creature its user grapples", () => {
  const {definition} = feat("Test Swallow", "<p>The frog swallows a Small or smaller target it is grappling. While swallowed, the target has the Blinded and Restrained "
    + "conditions, and it has Total Cover against effects outside the frog.</p>", {a: activity("utility", {activation: {type: "action", override: false},
    effects: [{_id: "swallowed0000000"}]})}, [{_id: "swallowed0000000", name: "Swallowed", statuses: ["coverTotal", "blinded", "restrained"]}]).items[0].system;
  assert.deepEqual([definition.range.type, definition.targeting], ["touch", {type: "single", required: true, count: 1, sourceCondition: "grappled"}]);
});

test("an area dnd5e places several of comes that many times, a number chosen where its text says up to (Meteor Swarm, Fire Storm)", () => {
  const cubes = "The area of the storm consists of up to ten 10-foot Cubes, which you arrange as you like. Each Cube must be contiguous with at least one other Cube.";
  const cubes2014 = "The area of the storm consists of up to ten 10-foot cubes, which you can arrange as you wish. Each cube must have at least one face adjacent to the face of another cube.";
  const expected = {id: "areas", type: "number", label: "Cubes", required: true, min: 1, max: 10, defaultValue: 10, effects: [{type: "bindChoice"}]};
  assert.deepEqual([cubes, cubes2014].map(text => severalAreas(text, 10, "cube").note), Array(2).fill("area: each of its Cubes touching another is by hand"));
  assertReads(text => severalAreas(text, 10, "cube")?.choice, {
    reads: [{text: cubes, expected}, {name: "2014", text: cubes2014, expected}],
    misses: [{name: "another number", text: "The area consists of up to six 10-foot Cubes."}, {name: "no choice", text: "Orbs of fire plummet to the ground at ten different points."}]});
  assert.deepEqual([severalAreas("", 4, "radial"), severalAreas("", null, "radial"), severalAreas("", 1, "cube"), severalAreas("", 10, "wall")],
    [{count: 4}, null, null, null], "a wall's panels are its length");
  const read = name => srdItem(name).system.definition;
  const swarm = read("meteor-swarm-phbsplMeteorSwar");
  assert.deepEqual([swarm.area.count, swarm.range.normal, validateActionDefinition(swarm).ok], [4, {value: 5280, unit: "ft"}, true]);
  for ( const [name, choices] of [["fire-storm-phbsplFireStorm0", {"spell-slot": {resourceId: "spell-slot.7"}}],
    ["fire-ring-of-elemental-command-fire-storm-t1tydqlcenxa0000", {}]] ) {
    const definition = read(name);
    assert.equal(validateActionDefinition(definition).ok, true, name);
    const pools = [{id: "spell-slot.7", value: 1, max: 1}, {id: "fire-ring-of-elemental-command", value: 5, max: 5}];
    const actorSystem = {resources: {action: {value: 1, max: 1}}, pools};
    const chosen = resolveActionConfiguration({definition, actorSystem, choices: {...choices, areas: 6}});
    assert.equal(chosen.ok, true, JSON.stringify(chosen.errors));
    assert.equal(chosen.configuration.effectiveDefinition.area.count, 6, name);
    assert.equal(resolveActionConfiguration({definition, actorSystem, choices: {...choices, areas: 11}}).ok, false, "ten at most");
  }
});
