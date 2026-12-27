import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {convertActor, convertItem, enteredSpaceRead, nameIndex} from "../scripts/content/dnd5e-to-wildpath.mjs";
import {validateActionDefinition, validateCarriedArea} from "../module/helpers/action-definitions.mjs";
import {ineligibleTarget} from "../module/adapters/foundry-v14-senses.mjs";
import {assertReads} from "./fixtures/converter-reads.mjs";

// Wave E C7 (escape-any-effect reads 1-4 and 6-10): a hold on any effect, its body, its lockout, its release and its
// puller, read from wording. Synthetic documents in dnd5e 6.x's shape (mechanics only); the wording is the SRD's.
const SRD = {license: "CC-BY-4.0", rules: "2024", book: ""};
const id = name => `test${name.replace(/\W/g, "")}`.padEnd(16, "0").slice(0, 16);
const activity = (_id, type, data={}) => ({_id, type, sort: 0, activation: {type: "action", override: false, condition: ""},
  range: {units: "self", override: false}, target: {override: false, prompt: true, template: {}, affects: {}}, effects: [],
  consumption: {targets: []}, duration: {units: "inst", override: false}, ...data});
const passive = (_id, type, data={}) => activity(_id, type, {activation: {type: "", override: false, condition: ""}, ...data});
const effect = (_id, name, statuses=[]) => ({_id, name, statuses, changes: [], duration: {}, transfer: false});
const check = (associated, formula, calculation="") => ({associated: [associated], ability: "", dc: {calculation, formula}});
const ATTACK = {ability: "", type: {value: "melee", classification: "weapon"}, flat: false, bonus: ""};
const piece = (type, name, text, activities, effects=[], system={}) => ({_id: id(name), name, type, img: "icons/svg/item-bag.svg", effects,
  system: {source: SRD, identifier: name.toLowerCase().replace(/\W+/g, "-"), description: {value: `<p>${text}</p>`}, activities,
    ...(type === "weapon" ? {type: {value: "natural"}, damage: {base: {number: 1, denomination: 6, types: ["bludgeoning"]}},
      range: {reach: 5}} : {}), ...system}});
// A stat block holding its Items (convertActor gives them its creature: its save DCs).
const creature = (name, items) => convertActor({_id: id(name), name, type: "npc", items, system: {source: SRD, details: {cr: 8},
  abilities: {str: {value: 17}}, attributes: {hp: {max: 10}, movement: {walk: "30"}, ac: {calc: "natural", flat: 12}}, traits: {size: "med"}}});
const named = (result, name) => result.actor.items.find(item => item.name === name);
const valid = item => assert.deepEqual(validateActionDefinition(item.system.definition).errors, [], item.name);

const CLOAKER = "If the target is a Large or smaller creature, the cloaker attaches to it. While the cloaker is attached, the target"
  + " has the Blinded condition.</p><p>The cloaker can detach itself by spending 5 feet of movement. The target or a creature within 5"
  + " feet of it can take an action to try to detach the cloaker, doing so by succeeding on a DC [[lookup @check.dc.value"
  + " activity=actdetach0000000]] Strength (Athletics) check.";

test("reads 1, 2, 4 and 8: a Cloaker's Blinded is a hold freed by others, its DC its Detach Attempt's, with a Detach of its own", () => {
  const attach = text => piece("weapon", "Attach", text, {
    a: activity("actattach0000000", "attack", {attack: ATTACK, damage: {includeBase: true, parts: []}, effects: [{_id: "effattached00000"}]}),
    d: passive("actdetach0000000", "check", {name: "Detach Attempt", check: check("ath", "", "str")})},
  [effect("effattached00000", "Attached: Blinded", ["blinded"])]);
  const cloaker = creature("Cloaker", [attach(CLOAKER)]);
  const attack = named(cloaker, "Attach (attack)");
  // CR 8 (+3) and Strength 17 (+3): the check activity's 8 + 3 + 3, its text leaving the DC out.
  assert.deepEqual(attack.system.definition.effects[0].metadata, {escapeDC: 14, escapeSkills: ["athletics"], escapeEndsAll: true,
    escapeByOthers: true});
  const detach = named(cloaker, "Attach (Detach)");
  assert.deepEqual([detach.system.definition.costs, detach.system.definition.targeting, detach.system.definition.ends],
    [{allOf: [{capability: "movement", amount: 5}]}, {type: "single", required: true, count: 1, sourceCondition: "blinded"},
      {statuses: ["blinded"], fromSource: true}]);
  assert.ok(!cloaker.notes.some(note => note.includes("Detach Attempt")), "its Detach Attempt is the hold's, no note");
  [attack, detach].forEach(valid);

  // Without "can detach itself", no Detach; without its escape sentence, no hold, and the attempt keeps its note.
  const held = creature("Cloaker", [attach(CLOAKER.replace(/The cloaker can detach itself[^.]*\. /u, ""))]);
  assert.equal(named(held, "Attach (Detach)"), undefined);
  const bare = creature("Cloaker", [attach("If the target is a Large or smaller creature, the cloaker attaches to it.")]);
  assert.equal(named(bare, "Attach (attack)").system.definition.effects[0].metadata, undefined);
  assert.ok(bare.notes.some(note => note.includes("Detach Attempt")));
});

const CRUSH = "Hit: the darkmantle attaches to the target, which has the Blinded condition.</p><p>A creature can take an action to"
  + " try to detach the darkmantle from itself, doing so with a successful DC 13 Strength (Athletics) check. On its turn, the"
  + " darkmantle can detach itself by using 5 feet of movement.";

test("reads 1, 4 and 8: a Darkmantle's hold is its creature's own to break, its check Action gone; only \"from itself\"", () => {
  const crush = text => piece("weapon", "Crush", text, {
    a: activity("actcrush00000000", "attack", {attack: ATTACK, damage: {includeBase: true, parts: []}, effects: [{_id: "effcovered000000"}]}),
    c: activity("actcheck00000000", "check", {check: check("ath", "13")})},
  [effect("effcovered000000", "Blinded & Suffocating", ["blinded", "suffocation"])]);
  const darkmantle = creature("Darkmantle", [crush(CRUSH)]);
  const [blinded, suffocating] = named(darkmantle, "Crush (attack)").system.definition.effects;
  assert.deepEqual(blinded.metadata, {escapeDC: 13, escapeSkills: ["athletics"], escapeEndsAll: true}, "ends its Suffocating too");
  assert.equal(suffocating.metadata, undefined);
  assert.equal(named(darkmantle, "Crush (check)"), undefined, "its check is the hold's escape");
  assert.deepEqual(named(darkmantle, "Crush (Detach)").system.definition.ends, {statuses: ["blinded"], fromSource: true});

  // "A creature inside the bag can take an action to try to escape" (Bag of Devouring): not the held creature.
  const bag = creature("Darkmantle", [crush(CRUSH.replace("A creature can take an action to try to detach the darkmantle from itself",
    "A creature inside the bag can take an action to try to escape"))]);
  assert.equal(named(bag, "Crush (attack)").system.definition.effects[0].metadata, undefined);
  assert.ok(named(bag, "Crush (check)"), "its check stays its own");
  // "A creature can take an action to try to detach the darkmantle" without "from itself": none.
  // An effect dnd5e names for its user is not put on the target: its option applies nothing, with a note.
  const covering = crush(CRUSH);
  covering.effects.push({...effect("effself000000000", "Self: 0 Speed"), system: {changes: [{key: "system.attributes.movement.walk", value: "0", type: "override"}]}});
  covering.system.activities.a.effects.push({_id: "effself000000000"});
  const own = named(creature("Darkmantle", [covering]), "Crush (attack)");
  const [choice] = own.system.definition.configuration;
  assert.deepEqual([own.system.definition.effects.map(row => row.conditionId ?? row.name), choice.effects[0].keep, own.flags.wildpath.conversion.notes],
    [["blinded", "Suffocating"], {"effect-option-1": ["effect-1", "effect-2"], "effect-option-2": []}, ['effect: "Self: 0 Speed" is by hand']]);
  valid(own);

  const other = creature("Darkmantle", [crush(CRUSH.replace(" from itself", ""))]);
  assert.equal(named(other, "Crush (attack)").system.definition.effects[0].metadata, undefined);
});

const WOUND = "Constitution Saving Throw: DC 12. Failure: The target receives an infernal wound. While wounded, the target loses 5"
  + " (1d10) Hit Points at the start of each of its turns. The wound closes after 1 minute, after a spell restores Hit Points to"
  + " the target, or after the target or a creature within 5 feet of it takes an action to stanch the wound, doing so by"
  + " succeeding on a DC 12 Wisdom (Medicine) check.";

test("reads 1, 2 and 4: a wound marker is a hold stanched with Medicine by its creature or another; the trap's disarm is none", () => {
  const glaive = (text, verb, formula="12") => piece("feat", "Infernal Glaive", text.replace("to stanch", `to ${verb}`), {
    s: activity("actsave000000000", "save", {save: {ability: ["con"], dc: {calculation: "", formula: "12"}},
      duration: {value: "1", units: "minute", override: true}}),
    w: passive("actwound00000000", "damage", {name: "Damage: Infernal Wound", damage: {parts: [{number: 1, denomination: 10, types: [], bonus: "",
      custom: {enabled: false}}]}}),
    c: activity("actstanch0000000", "check", {name: "Check: Stanch Wound", check: check("med", formula)})}, [], {type: {value: "monster"}});
  const devil = creature("Bearded Devil", [glaive(WOUND, "stanch")]);
  const wound = devil.actor.items.find(item => item.system.definition?.save).system.definition.effects[0];
  assert.equal(wound.type, "effect");
  // Its "after a spell restores Hit Points" is its ending (wave E C8).
  assert.deepEqual(wound.metadata, {escapeDC: 12, escapeSkills: ["medicine"], escapeByOthers: true,
    endsWhen: [{when: "healed", actions: {tagsAny: ["spell"]}}]});
  assert.ok(!devil.actor.items.some(item => item.system.definition?.check), "its Stanch Wound is the wound's escape");
  // A check whose DC is no plain number (a Horned Devil's "8 + @mod + @prof") is the escape too; one of another DC is not.
  assert.ok(!creature("Horned Devil", [glaive(WOUND, "stanch", "8 + @mod + @prof")]).actor.items.some(item => item.system.definition?.check));
  assert.ok(creature("Bearded Devil", [glaive(WOUND, "stanch", "15")]).actor.items.some(item => item.system.definition?.check));
  // A verb that frees nothing (Poisoned Needle's "disarm"): no hold, and the check stays.
  const trap = creature("Bearded Devil", [glaive(WOUND, "disarm")]);
  assert.equal(trap.actor.items.find(item => item.system.definition?.save).system.definition.effects[0].metadata.escapeDC, undefined);
  assert.ok(trap.actor.items.some(item => item.system.definition?.check));
});

const NET = "The target must succeed on a DC 10 Dexterity saving throw or have the Restrained condition until it escapes. A"
  + " creature can take an action to make a DC 10 Strength (Athletics) check, freeing itself or another creature within its reach"
  + " from the Net on a successful check. Reducing the Net to 0 Hit Points frees any creature trapped in it (see"
  + " @UUID[Compendium.dnd5e.content24.JournalEntry.phbEquipment0000]{Adventuring Gear} for the Net's statistics).";
const NET_STATS = "Destroying the Net (AC 10; 5 HP; Immunity to Bludgeoning, Poison, and Psychic damage) also frees the target, ending the effect.";

test("reads 4 and 6: a tiered trap's triggers take their own tier's escape DC and the Net's body by name; its Escape Checks go", () => {
  const tier = (label, dc) => [
    activity(`acttrigger${label.replace(/\W/g, "")}`.padEnd(16, "0").slice(0, 16), "save", {name: `Trigger (${label})`,
      activation: {type: "", override: false}, save: {ability: ["dex"], dc: {calculation: "", formula: String(dc)}},
      effects: [{_id: "effnet0000000000"}], target: {template: {type: "cube", size: "5"}, affects: {}}}),
    activity(`actescape${label.replace(/\W/g, "")}`.padEnd(16, "0").slice(0, 16), "check", {name: `Escape Check (${label})`,
      check: check("ath", String(dc))})];
  const trap = (names) => convertItem(piece("loot", "Falling Net", NET, Object.fromEntries([...tier("1-4", 10), ...tier("5-10", 12)]
    .map(entry => [entry._id, entry])), [effect("effnet0000000000", "Caught", ["restrained"])]), {names});
  const names = nameIndex([piece("equipment", "Net", NET_STATS, {})]);
  assert.equal(names["holder:net"], "AC 10; 5 HP; Immunity to Bludgeoning, Poison, and Psychic damage");
  const result = trap(names);
  const holds = result.items.filter(item => item.system.definition?.area).map(item => item.system.definition.area.persistence.triggers[0]
    .action.effects[0].metadata);
  assert.deepEqual(holds.map(hold => hold.escapeDC), [10, 12], "each tier its own Escape Check's DC");
  assert.deepEqual(holds[1].holder, {name: "Net", ac: 10, hp: 5, ruleElements: [{schemaVersion: 1, id: "holder-immunity",
    type: "GrantImmunity", data: {damageTypes: ["bludgeoning", "poison", "psychic"]}}]});
  assert.ok(!result.items.some(item => /Escape Check/u.test(item.name)), "the Escape Checks are the holds'");
  assert.ok(!result.notes.includes("escape: destroying what holds it is by hand"));
  result.items.filter(item => item.type === "action").forEach(valid);
  // Without the Net's statistics anywhere, its destruction stays a note.
  assert.ok(trap({}).notes.includes("escape: destroying what holds it is by hand"));
  // "Destroy the Stone" with no "frees" (Rolling Stone) is no body.
  assert.equal(nameIndex([piece("equipment", "Stone", "Destroying the Stone (AC 15; 20 HP) stops it.", {})])["holder:stone"], undefined);
});

test("the Net's failure is read whole: Restrained up to Large, its escape and its body, and no by-hand note (FAILURE_TEXT_COMPLETE)", () => {
  const THROW = "Target a creature you can see within 15 feet of yourself. The target must succeed on a Dexterity saving throw (DC 8"
    + " plus your Dexterity modifier and Proficiency Bonus) or have the Restrained condition until it escapes. The target succeeds"
    + " automatically if it is Huge or larger.</p><p>To escape, the target or a creature within 5 feet of it must take an action to make"
    + " a DC 10 Strength (Athletics) check, freeing the Restrained creature on a success. ";
  // The converted Action's hold when its note is gone: what of the failure is automated.
  const read = ({name, text}) => {
    const item = convertItem(piece("equipment", name, text, {a: activity("actthrownet00000", "save", {range: {units: "ft", value: "15",
      override: false}, target: {override: false, template: {}, affects: {type: "creature", count: "1"}},
      save: {ability: ["dex"], dc: {calculation: "", formula: "8 + @abilities.dex.mod + @prof"}}})})).items.find(entry => entry.type === "action");
    if ( item.flags.wildpath.conversion.notes.length ) return null;
    valid(item);
    const [hold] = item.system.definition.effects;
    return [hold.conditionId, hold.saveOutcomePolicy, hold.maxSize, hold.metadata.escapeDC, hold.metadata.escapeByOthers, hold.metadata.holder];
  };
  const body = {name: "Net", ac: 10, hp: 5, ruleElements: [{schemaVersion: 1, id: "holder-immunity", type: "GrantImmunity",
    data: {damageTypes: ["bludgeoning", "poison", "psychic"]}}]};
  assertReads(read, {
    reads: [{name: "the Net", expected: ["restrained", "failure", "large", 10, true, body], text: {name: "Net", text: THROW + NET_STATS}}],
    misses: [
      // Another document's like failure keeps its note: the set names what was checked whole.
      {name: "another name keeps its note", text: {name: "Snare Net", text: THROW + NET_STATS}},
      // Its body's statistics unread: destroying it stays by hand, and so its note.
      {name: "a body with no statistics keeps its note", text: {name: "Net", text: THROW + "Destroying the Net also frees the target."}}]});
});

test("the reconverted SRD Net: its hold carries its size limit, escape and body, and neither copy keeps a by-hand note", () => {
  const read = name => JSON.parse(readFileSync(`packs/_source/srd-items/${name}.json`, "utf8"));
  const net = read("net-phbagNet00000000");
  const [hold] = net.system.definition.effects;
  assert.deepEqual([hold.conditionId, hold.maxSize, hold.metadata.escapeDC, hold.metadata.escapeByOthers, hold.metadata.holder.ac,
    hold.metadata.holder.hp], ["restrained", "large", 10, true, 10, 5]);
  assert.deepEqual([net, read("net-16as9mdk67yfn000")].map(item => item.flags.wildpath.conversion.notes), [[], []]);
});

const BANDS = "On a hit, the target has the Restrained condition until you take a Bonus Action to issue a command that releases it."
  + " A creature that can touch the bands, including the one Restrained, can take an action to make a DC 20 Strength (Athletics)"
  + " check to break the iron bands. On a successful check, the item is destroyed, and the Restrained creature is freed. On a failed"
  + " check, any further attempts made by that creature automatically fail until 24 hours have elapsed.";

test("reads 7 and 8: Iron Bands' failed break locks its attempter out for a day, and its command releases the hold", () => {
  const bands = text => convertItem(piece("equipment", "Iron Bands", text, {
    t: activity("actthrow00000000", "attack", {name: "Throw Bands", attack: {...ATTACK, type: {value: "ranged", classification: "weapon"}},
      range: {value: "60", units: "ft", override: true}, effects: [{_id: "effbands00000000"}]}),
    b: passive("actbreak00000000", "check", {name: "Break Check", check: check("ath", "20")})},
  [effect("effbands00000000", "Restrained by Iron", ["restrained"])]));
  const result = bands(BANDS);
  const thrown = result.items.find(item => item.name === "Iron Bands (Throw Bands)");
  const {escapeAdds, ...hold} = thrown.system.definition.effects[0].metadata;
  // "On a successful check, the item is destroyed": the Item the hold came from goes once its creature escapes (wave E C9).
  assert.deepEqual(hold, {escapeDC: 20, escapeSkills: ["athletics"], escapeByOthers: true, escapeItem: "destroy"});
  const lockout = {id: "lockout", type: "effect", name: "Iron Bands: Locked Out", appliesTo: "source", checkOutcomePolicy: "failure",
    duration: {value: 24, units: "hours"}, ruleElements: [{schemaVersion: 1, id: "lockout", type: "Forbid",
      data: {actions: {tagsAny: [`escape:${thrown.system.definition.id}`]}}}]};
  assert.deepEqual(escapeAdds, {escape: {effects: [lockout]}, free: {effects: [lockout]}});
  assert.deepEqual(result.notes, [], "its lockout and its destruction are both read");
  const release = result.items.find(item => item.name === "Iron Bands (Release)");
  assert.deepEqual([release.system.definition.costs, release.system.definition.ends], [{allOf: [{capability: "bonus-action", amount: 1}]},
    {statuses: ["restrained"], fromSource: true}]);
  // Only a creature the bands hold, at any distance: the throw's range is not the command's.
  assert.deepEqual([release.system.definition.targeting.sourceCondition, release.system.definition.range], ["restrained", undefined]);
  [thrown, release].forEach(valid);
  // Without the lockout sentence no lockout is added, and the destruction alone is still read.
  const plain = bands(BANDS.replace(/ On a failed check[^.]*\./u, ""));
  const plainHold = plain.items.find(item => item.name === "Iron Bands (Throw Bands)").system.definition.effects[0].metadata;
  assert.deepEqual([plainHold.escapeAdds, plainHold.escapeItem, plain.notes], [undefined, "destroy", []]);
  // A success destroying something other than the item itself (no word of its name) is no escapeItem, and stays noted.
  const other = bands(BANDS.replace("the item is destroyed", "the rope is destroyed"));
  assert.equal(other.items.find(item => item.name === "Iron Bands (Throw Bands)").system.definition.effects[0].metadata.escapeItem, undefined);
  assert.deepEqual(other.notes, ["escape: what its check does besides freeing it is by hand"]);
  // A lockout written in a form not read stays noted, its destruction still read.
  const unread = bands(BANDS.replace("until 24 hours have elapsed", "until dawn"));
  const unreadHold = unread.items.find(item => item.name === "Iron Bands (Throw Bands)").system.definition.effects[0].metadata;
  assert.deepEqual([unreadHold.escapeAdds, unreadHold.escapeItem, unread.notes],
    [undefined, "destroy", ["escape: what its check does besides freeing it is by hand"]]);
});

const ENGULF = "Failure: the target is engulfed. An engulfed target has the Restrained condition. An engulfed target can try to escape"
  + " by taking an action to make a DC 12 Strength (Athletics) check. On a successful check, the target escapes and enters the"
  + " nearest unoccupied space.";
const OOZE = "As an action, a creature within 5 ft. of the gelatinous cube can pull a creature or an object out of the gelatinous"
  + " cube by succeeding on a DC 12 Strength (Athletics) check, and the puller takes 10 (3d6) Acid damage.";

test("reads 1, 3 and 9: an engulfed creature escapes with Athletics, ending all, and a puller frees it, taking acid", () => {
  const engulf = piece("feat", "Engulf", ENGULF, {s: activity("actsave000000000", "save", {save: {ability: ["dex"], dc: {calculation: "",
    formula: "12"}}, effects: [{_id: "effengulfed00000"}]})}, [effect("effengulfed00000", "Restrained", ["restrained"])],
  {type: {value: "monster"}});
  const ooze = text => piece("feat", "Ooze Cube", text, {
    p: passive("actpull000000000", "check", {name: "Pull Check", activation: {type: "special", override: false}, check: check("ath", "12")}),
    d: passive("actpuller0000000", "damage", {name: "Puller Damage", damage: {parts: [{number: 3, denomination: 6, types: ["acid"], bonus: "",
      custom: {enabled: false}}]}})}, [], {type: {value: "monster"}});
  const cube = creature("Gelatinous Cube", [engulf, ooze(OOZE)]);
  const {metadata} = named(cube, "Engulf").system.definition.effects[0];
  assert.deepEqual(metadata, {escapeDC: 12, escapeSkills: ["athletics"], escapeEndsAll: true, escapeByOthers: true,
    escapeAdds: {free: {sourceDamage: [{id: "puller", expression: {type: "dice", number: 3, faces: 6}, damageType: "acid"}]}}});
  assert.ok(!cube.notes.some(note => /Pull Check|Puller Damage/u.test(note)), "its pull is the hold's Free");
  valid(named(cube, "Engulf"));
  // A pull with no damage (a Water Elemental's Whelm) changes nothing, and its activities keep their notes.
  const whelm = creature("Gelatinous Cube", [engulf, ooze(OOZE.replace(/, and the puller takes [^.]*/u, ""))]);
  assert.equal(named(whelm, "Engulf").system.definition.effects[0].metadata.escapeAdds, undefined);
  assert.ok(whelm.notes.some(note => note.includes("Pull Check")));
});

const ENTERS = "The gelatinous cube fills its entire space and is transparent. Other creatures can enter that space, but a creature that"
  + " does so is subjected to the gelatinous cube's Engulf and has Disadvantage on the saving throw.";

test("gap F3 read-around: creatures entering an Ooze Cube's space meet its Engulf at Disadvantage, by their own step only", () => {
  assertReads(enteredSpaceRead, {
    reads: [{name: "the SRD wording", text: ENTERS, expected: {action: "Engulf", disadvantage: true}},
      {name: "no Disadvantage said", text: "Other creatures can enter its space, but a creature that does so is subjected to the slime's"
        + " Smother Strike.", expected: {action: "Smother Strike", disadvantage: false}}],
    misses: [{name: "a swarm's shared space", text: "The swarm can occupy another creature's space and vice versa."},
      {name: "entering with nothing done", text: "Other creatures can enter that space."}]});
  const engulf = piece("feat", "Engulf", ENGULF, {s: activity("actsave000000000", "save", {save: {ability: ["dex"], dc: {calculation: "",
    formula: "12"}}, effects: [{_id: "effengulfed00000"}]})}, [effect("effengulfed00000", "Restrained", ["restrained"])],
  {type: {value: "monster"}});
  const ooze = text => piece("feat", "Ooze Cube", text, {}, [], {type: {value: "monster"}});
  const cube = creature("Gelatinous Cube", [engulf, ooze(ENTERS)]);
  const [share, carried] = named(cube, "Ooze Cube").system.ruleElements;
  assert.deepEqual(share.data, {domains: ["occupancy.share"], modifierType: "untyped", value: 1}, "others may enter and stay in its space");
  const engulfed = named(cube, "Engulf").system.definition;
  assert.deepEqual(carried.data.area, {shape: "emanation", size: {value: 0, unit: "ft"}, persistence: {includesSpace: true, triggers: [
    {on: ["area.entered"], mover: "creature", action: {schemaVersion: 1, id: engulfed.id, label: "Engulf", costs: {allOf: []},
      save: {...engulfed.save, rollModes: [{schemaVersion: 1, id: "entered-disadvantage", type: "RollMode",
        data: {domains: ["save"], mode: "disadvantage"}}]}, effects: engulfed.effects,
      targeting: {eligible: {not: {all: [{hasCondition: "restrained"}]}}}}}]}},
  "its own cells, entered by a creature's own step, run Engulf's save at Disadvantage");
  // A creature already engulfed, dragged back into the cube after it, is not engulfed again; a free one is.
  const eligible = carried.data.area.persistence.triggers[0].action.targeting.eligible;
  const token = statuses => ({id: "t", actor: {statuses: new Set(statuses)}});
  assert.deepEqual([ineligibleTarget(eligible, token(["restrained"]), null), ineligibleTarget(eligible, token([]), null)], [true, false]);
  assert.equal(engulfed.save.rollModes, undefined, "the Engulf Action's own save keeps no Disadvantage");
  assert.deepEqual(validateCarriedArea(carried), {ok: true, errors: []});
  assert.deepEqual(named(cube, "Ooze Cube").flags.wildpath.conversion.notes, ["occupancy: how many creatures fit inside it is by hand"]);
  assert.ok(!cube.notes.some(note => note.startsWith("Ooze Cube: silent:")), "its silent note goes");
  // Without an Action of that name its text stays silent.
  const alone = creature("Gelatinous Cube", [ooze(ENTERS)]);
  assert.deepEqual(named(alone, "Ooze Cube").system.ruleElements, []);
  assert.ok(alone.notes.some(note => note.startsWith("Ooze Cube: silent:")));
});

const PHANTASM = "The target can take a Study action to examine the phantasm with an Intelligence (Investigation) check against your"
  + " spell save DC. If the check succeeds, the target realizes that the phantasm is an illusion, and the spell ends.";
const MAZE = "You banish a creature that you can see within range into a labyrinthine demiplane. The target can take a Study action to"
  + " try to escape. When it does so, it makes a DC 20 Intelligence (Investigation) check. If it succeeds, it escapes, and the spell ends.";
const spell = (name, text, activities, effects=[]) => convertItem({_id: id(name), name, type: "spell", img: "icons/svg/fire.svg", effects,
  system: {source: SRD, identifier: name.toLowerCase().replace(/\W+/g, "-"), level: 2, school: "ill", properties: ["vocal", "concentration"],
    preparation: {mode: "prepared"}, activation: {type: "action"}, duration: {value: "1", units: "minute"}, range: {value: "60", units: "ft"},
    target: {affects: {type: "creature", count: "1"}, template: {}}, description: {value: `<p>${text}</p>`}, activities}});

test("reads 1, 3 and 10: a Study check escapes an illusion's marker at the spell's DC, and Maze banishes on concentration", () => {
  const illusion = spell("Phantasmal Force", PHANTASM, {c: activity("actcast000000000", "save", {name: "Cast",
    save: {ability: ["int"], dc: {calculation: "spellcasting", formula: ""}}, effects: [{_id: "effseeing0000000"}]})},
  [effect("effseeing0000000", "Seeing Illusions")]).items[0].system.definition;
  assert.deepEqual(illusion.effects[0].metadata, {escapeDC: "save", escapeSkills: ["investigation"], escapeEndsAll: true});

  const maze = text => spell("Maze", text, {b: activity("actbanish0000000", "check", {name: "Banish to Maze",
    check: {associated: "inv", ability: "", dc: {calculation: "", formula: "20"}}, effects: [{_id: "effbanished00000"}]})},
  [effect("effbanished00000", "Banished")]).items[0];
  const banished = maze(MAZE);
  assert.deepEqual([banished.system.definition.targeting, banished.system.definition.effects], [{type: "single", required: true, count: 1,
    eligible: {equals: {path: "seenBySource", value: true}}},
    [{id: "effect-1", type: "condition", conditionId: "banished", duration: {value: 1, units: "minutes"}, concentration: true,
      metadata: {escapeDC: 20, escapeSkills: ["investigation"], escapeEndsAll: true}}]]);
  assert.equal(banished.system.definition.check, undefined, "the check is its target's escape, not the caster's");
  // It still spends a slot of its level or higher, as any other cast does.
  assert.deepEqual(banished.system.definition.configuration.find(choice => choice.id === "spell-slot")?.cost.anyOf[0],
    [{capability: "spell-slot.2", amount: 1}]);
  valid(banished);
  // A banishment with no Study escape (Banishment, Imprisonment) stays by hand; so does a Study check by "a character"
  // (a Fire-Casting Statue's glyph).
  assert.equal(maze("You banish a creature that you can see within range into a labyrinthine demiplane.").system.definition.effects, undefined);
  assert.equal(maze(MAZE.replace("The target can", "A character can")).system.definition.effects, undefined);
});
