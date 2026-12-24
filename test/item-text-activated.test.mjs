import {test} from "node:test";
import assert from "node:assert/strict";
import {validateActionDefinition} from "../module/helpers/action-definitions.mjs";
import {ruleIssues} from "../module/helpers/rule-builder.mjs";
import {convertItem, nameIndex} from "../scripts/content/dnd5e-to-wildpath.mjs";
import {readItemText} from "../scripts/content/item-text.mjs";
import {ACTIVATED_READERS} from "../scripts/content/item-text/activated.mjs";

// Made-up items and sentences.
const context = {name: "Test Thing", img: null, rules: (rules, suffix) => rules.map((rule, index) => ({schemaVersion: 1, id: `${suffix}-${index}`, ...rule}))};
/** What the first reader that reads a use's words makes of them, checked as an Action; null when none does. */
function read(outcome, clause={}) {
  for ( const reader of ACTIVATED_READERS ) {
    const pieces = reader.read({kind: "activated", outcome, text: outcome, ...clause}, context);
    if ( !pieces ) continue;
    const result = validateActionDefinition({schemaVersion: 1, id: "action:test", label: "Test", costs: {allOf: []}, range: {type: "special"}, ...pieces.outcome});
    assert.equal(result.ok, true, `${outcome} ${JSON.stringify(result.errors)}`);
    for ( const effect of pieces.outcome.effects ?? [] ) assert.deepEqual(ruleIssues(effect.ruleElements ?? []), [], outcome);
    return {id: reader.id, ...pieces.outcome, rest: pieces.rest};
  }
  return null;
}
const refused = (...texts) => { for ( const text of texts ) assert.equal(read(text), null, text); };
const kinds = effects => effects.map(effect => effect.conditionId ?? effect.ruleElements.map(rule => rule.type).join());

test("an area's save halves its damage on a success, whichever way it is said", () => {
  const cone = read("blow the reed. Each creature in a 15-foot cone must make a DC 14 Dexterity saving throw, taking 3d6 cold damage on a failed save, or half as much damage on a successful one.");
  assert.deepEqual([cone.id, cone.area, cone.range, cone.targeting, cone.save], ["saving-throw", {shape: "cone", size: {value: 15, unit: "ft"}}, {type: "self"}, {type: "area"}, {ability: "agility", dc: {value: 14}}]);
  assert.deepEqual(cone.damage.map(part => [part.damageType, part.saveOutcomePolicy.success]), [["cold", "half"]]);
  const line = read("send sparks along a line that is 40 feet long and 5 feet wide. Each creature in the line must make a DC 14 Dexterity saving throw. On a failed save, a creature takes 3d6 fire damage and is knocked prone. On a successful save, a creature takes half as much damage and isn't knocked prone.");
  assert.deepEqual([line.area, line.damage[0].saveOutcomePolicy.success, kinds(line.effects), line.effects[0].saveOutcomePolicy], [{shape: "line", size: {value: 40, unit: "ft"}, width: {value: 5, unit: "ft"}}, "half", ["prone"], "failure"]);
  const placed = read("throw the acorn at a point you can see within 60 feet of you. Each creature within 10 feet of that point must succeed on a DC 14 Dexterity saving throw or take 3d6 fire damage.");
  assert.deepEqual([placed.area.shape, placed.range.normal.value, placed.damage[0].saveOutcomePolicy.success], ["radial", 60, "none"]);
});

test("whom an area reaches is as it says: chosen, seen, of a size", () => {
  const around = read("ring the bell. Each creature of your choice within 20 feet of you that you can see must succeed on a DC 14 Wisdom saving throw or be frightened for 1 minute. A creature can repeat the saving throw at the end of each of its turns, ending the effect on itself on a success.");
  assert.deepEqual([around.area.shape, around.targeting.refinementPolicy, around.targeting.eligible], ["emanation", {requiresSelection: true}, {equals: {path: "seenBySource", value: true}}]);
  assert.deepEqual([around.effects[0].duration, around.effects[0].repeatSave], [{value: 1, units: "minutes"}, "turnEnd"]);
  const gust = read("wave the fan. Each Medium or smaller creature in a 30-foot-long, 10-foot-wide line must succeed on a DC 14 Strength saving throw or be pushed up to 10 feet away from you.");
  assert.deepEqual(read("sound the gong. Each creature within 30 feet of you that can hear it must succeed on a DC 14 Wisdom saving throw or be charmed by you for 1 hour or until it takes any damage.").targeting.eligible, {missingCondition: "deafened"});
  const beam = read("summon a wave of heat. The line is 5 feet wide and 30 feet long. Each creature in the line must make a DC 14 Dexterity saving throw. On a failed save, a creature takes 2d6 fire damage, as the air shimmers around it.");
  assert.deepEqual([beam.area.size.value, beam.area.width.value], [30, 5]);
  assert.deepEqual([gust.push, gust.targeting.eligible], [{distance: 10}, {oneOf: {path: "size", values: ["tiny", "small", "medium"]}}]);
});

test("one creature's save, against the item's DC or its user's", () => {
  const one = read("target a creature you can see within 60 feet of you. That creature must make a Wisdom saving throw against your spell save DC. On a failed save, the creature takes 2d6 psychic damage and its speed is halved until the start of your next turn.");
  assert.deepEqual([one.range.normal.value, one.targeting, one.save.dc.valueExpression.type], [60, {type: "single", required: true, count: 1, eligible: {equals: {path: "seenBySource", value: true}}}, "add"]);
  assert.deepEqual([kinds(one.effects), one.effects[0].duration.expiry], [["Modifier"], "sourceTurnStart"]);
  assert.deepEqual(read("force a creature within 30 feet of you to make a DC 14 Strength saving throw. On a failure, the target is pulled up to 15 feet toward you.").push, {distance: 15, toward: true});
  assert.deepEqual(read("target a creature within 30 feet of you. It must succeed on a DC 14 Wisdom saving throw or be incapacitated for 1 minute or until it takes damage.").effects[0].metadata, {endsWhen: ["damaged"]});
  assert.equal(read("target up to three creatures within 30 feet of you. Each target must succeed on a DC 14 Strength saving throw or be knocked prone.").targeting.count, 3);
});

test("a save with a word its reader can't account for is refused", () => {
  const damage = "must make a DC 14 Dexterity saving throw, taking 3d6 cold damage on a failed save, or half as much damage on a successful one.";
  refused("target a creature within 60 feet of you that's made of tin. The target must succeed on a DC 14 Strength saving throw or be knocked prone.");
  refused(`blow the reed. Each hostile creature in a 15-foot cone ${damage}`, `blow the reed. Each creature within 20 feet of you that speaks Elvish ${damage}`,
    `blow the reed. Each creature within 20 feet of you (including you) ${damage}`, `blow the reed. Each creature in the area ${damage}`,
    `if you are underwater, blow the reed. Each creature in a 15-foot cone ${damage}`, `blow the reed. Each creature in a 15-foot cone ${damage} Undead have disadvantage on the saving throw.`,
    `blow the reed. Each creature in a 15-foot cone ${damage} A creature that succeeds is immune to this effect for 24 hours.`,
    `throw it at a point you can see within 60 feet of you. Each creature other than you within 10 feet of that point ${damage}`,
    "blow the reed. Each creature in a 15-foot cone must succeed on a DC 14 Wisdom saving throw or be frightened.", "blow the reed. Each creature in a 15-foot cone must succeed on a DC 14 Wisdom saving throw or be charmed or frightened for 1 minute.",
    "blow the reed. Each creature in a 15-foot cone must succeed on a DC 14 Wisdom saving throw or be stunned until it takes damage.", "blow the reed. Each creature in a 15-foot cone must succeed on a DC 14 Strength saving throw or be grappled for 1 minute.",
    `split the staff into its second form. Each creature in a 15-foot cone ${damage}`, "touch a creature's shield. That creature must succeed on a DC 14 Strength saving throw or be knocked prone.");
});

test("an attack of the item's own has its own bonus, or its user's", () => {
  const bolt = read("aim at a creature within 60 feet of you. Make a ranged spell attack against the target, using an attack bonus of +7. On a hit, the target takes 2d6 cold damage plus 1d6 force damage.");
  assert.deepEqual([bolt.id, bolt.attack.fixedBonus, bolt.range.normal.value, bolt.damage.map(part => part.damageType)], ["item-attack", 7, 60, ["cold", "force"]]);
  const claw = read("make a melee spell attack against a creature within 5 feet of you. On a hit, the target takes 2d6 cold damage.");
  assert.deepEqual([claw.range.type, "fixedBonus" in claw.attack], ["reach", false]);
  refused("make a ranged spell attack for each spike, using an attack bonus of +7. On a hit, the target takes 2d6 cold damage.",
    "make a ranged spell attack against a creature within 60 feet of you with a +7 bonus to hit. On a hit, the target takes 2d6 cold damage, or 4d6 if it is undead.");
});

test("healing and Temporary Hit Points reach whom the words name", () => {
  const own = read("regain 2d4 + 2 hit points.");
  assert.deepEqual([own.targeting.type, own.healing[0].healingType], ["self", "healing"]);
  const other = read("touch a creature other than yourself with this rod to restore 1d8 + 2 hit points to that creature.");
  assert.deepEqual([other.range.type, other.targeting.notSelf], ["touch", true]);
  const given = read("grant a friendly creature you can see within 30 feet of you 10 temporary hit points.");
  assert.deepEqual([given.healing[0].healingType, given.targeting.notHostile, given.range.normal.value], ["temporary", true, 30]);
  assert.equal(read("touch a creature. It regains 2d8 hit points and is cured of one disease afflicting it.").rest, "The creature is cured of one disease afflicting it.");
  refused("regain 2d4 hit points for each charge spent.", "gain 10 temporary hit points for 1 hour.", "touch a creature. You regain 2d8 hit points.", "touch a creature. It regains 2d8 hit points if it is an elf.", "lose 5 hit points.");
});

test("ending conditions: any of them, or one its user picks", () => {
  assert.deepEqual(read("end any effect on yourself that is causing you to be charmed or frightened.").ends, {statuses: ["charmed", "frightened"]});
  assert.deepEqual(read("end the poisoned condition on a creature you touch.").ends, {statuses: ["poisoned"]});
  const one = read("end one effect on yourself causing you to be charmed or frightened.");
  assert.deepEqual([one.effects.map(effect => effect.levels), one.configuration[0].options.length], [[-1, -1], 2]);
  refused("end one effect on yourself caused by a fey that is causing you to be charmed.", "end one curse on yourself.");
});

test("a benefit for a while, its user's or a creature's it reaches", () => {
  const ward = read("touch a willing creature. For 1 hour, that creature gains a +2 bonus to AC and resistance to cold damage.");
  assert.deepEqual([ward.targeting.notHostile, kinds(ward.effects), ward.effects[0].duration], [true, ["Modifier,GrantResistance"], {value: 1, units: "hours"}]);
  assert.deepEqual(read("gain tremorsense out to a range of 30 feet. This effect lasts as long as you concentrate (as if concentrating on a spell), to a maximum of 1 minute.").effects[0].concentration, true);
  const wings = read("cause bright feathers to unfold from your back. You gain a flying speed of 40 feet and can hover for 10 minutes.");
  assert.deepEqual(wings.effects[0].ruleElements[0].data, {mode: "fly", distance: 40, hover: true});
  assert.deepEqual(read("speak the word. For 1 minute, your melee weapon attacks deal an extra 1d6 fire damage on a hit.").effects[0].ruleElements[0].predicate, {tagsAny: ["melee"]});
  refused("gain a +2 bonus to AC.", "gain a +2 bonus to AC against ranged attacks for 1 minute.", "touch a creature. For 1 hour, you gain a +2 bonus to AC.",
    "gain a +2 bonus to AC. The effect lasts for 1 minute or until you move.", "gain a +2 bonus to AC for 1 minute. This benefit works only at night.");
});

test("light may last until it is put out", () => {
  const lit = read("cause the stone to shed bright light in a 20-foot radius and dim light for an additional 10 feet. The light lasts until you use a bonus action to extinguish it.");
  assert.deepEqual([lit.effects[0].ruleElements[0].data, "duration" in lit.effects[0]], [{bright: 20, dim: 30}, false]);
  assert.match(lit.rest, /until you use a bonus action/);
  refused("cause the stone to shed bright light in a 20-foot radius and dim light for an additional 10 feet. The light is sunlight.",
    "cause the stone to shed bright light in a 20-foot radius and dim light for an additional 10 feet. While it is lit, the stone deals an extra 1d6 fire damage.");
});

test("a lasting area: what it hides, slows and does to who is in it", () => {
  const fog = read("create a 20-foot-radius sphere of fog centered on a point you can see within 60 feet of you. The area is heavily obscured. The fog lasts for 10 minutes or until a strong wind disperses it.");
  assert.deepEqual(fog.area.persistence, {duration: {unit: "round", value: 100}, triggers: [], obscures: "heavily", endsWhenReached: [{actions: {tagsAny: ["wind"]}}]});
  const brambles = read("cause brambles to fill a 10-foot-radius circle centered on a point on the ground within 30 feet of you. The area becomes difficult terrain. The brambles last for 1 minute. A creature that enters the area for the first time on a turn or starts its turn there must succeed on a DC 13 Dexterity saving throw or take 2d4 piercing damage.");
  assert.deepEqual([brambles.area.persistence.difficultTerrain, brambles.area.persistence.triggers[0].on, brambles.area.persistence.triggers[0].action.save.dc], [{types: []}, ["area.entered", "turn.started"], {value: 13}]);
  refused("create a 20-foot-radius sphere of fog centered on a point you can see within 60 feet of you. The area is heavily obscured.",
    "create a 20-foot-radius sphere of fog centered on a point you can see within 60 feet of you. The area is heavily obscured. The fog lasts for 10 minutes. Creatures of your choice can see through it.");
});

test("a teleport with a limit of its own is refused, and more it does is noted", () => {
  assert.deepEqual(read("teleport, along with anything you are wearing or carrying, up to 30 feet to an unoccupied space you can see.").teleport, {distance: 30});
  assert.equal(read("teleport up to 30 feet to an unoccupied space you can see. If it is night, you leave a copy behind.").rest, "If it is night, you leave a copy behind.");
  refused("teleport up to 30 feet to an unoccupied space you can see. You must be standing in water.");
});

test("what limits, ends or spares is refused; what only describes is left by hand, never dropped", () => {
  const stun = "Each creature within 20 feet of you must succeed on a DC 14 Wisdom saving throw or be stunned for 1 minute.";
  assert.equal(read(`blow the horn. ${stun} The horn then goes grey.`).rest, "The horn then goes grey.");
  assert.equal(read("create a 20-foot-radius sphere of fog centered on a point within 60 feet of you. The fog smells of pine. The area is heavily obscured. The fog lasts for 10 minutes.").rest, "The fog smells of pine.");
  refused(...["Constructs are unaffected.", "Oozes automatically succeed.", "The stun ends at sunrise.", "You then fall asleep.", "You are then exhausted."].map(more => `blow the horn. ${stun} ${more}`),
    ...["at night, ", "in moonlight, ", "underwater, ", "at the shore, "].map(when => `${when}blow the horn. ${stun}`),
    ...[", a construct or an ooze", " wielding a sword", " currently in flight", " and a second one beside it", " with the helm on"].map(who => `target a creature within 30 feet of you${who}. The target must succeed on a DC 14 Wisdom saving throw or fall prone.`),
    ...["The fog follows you.", "Fire burns the fog away.", "Plants are unaffected."].map(more => `create a 20-foot-radius sphere of fog centered on a point within 60 feet of you. The area is heavily obscured. The fog lasts for 10 minutes. ${more}`),
    ...["The space has to be in dim light or darkness.", "Both spaces need to be in shadow.", "The space is always a doorway."].map(more => `teleport up to 30 feet to an unoccupied space you can see. ${more}`),
    "become invisible for 1 minute. This works for you while in dim light.");
});

test("a success that still does something is refused; one that spares is read", () => {
  const save = "blow the horn. Each creature within 20 feet of you must make a DC 14 Strength saving throw. On a failed save, a creature takes 2d6 cold damage and is pushed 10 feet away from you. On a success, a creature takes half as much damage and";
  assert.deepEqual([read(`${save} isn't pushed.`).push, read(`${save} its speed is unaffected.`).push], [{distance: 10}, {distance: 10}]);
  refused(`${save} is pushed.`, `${save} is blinded.`, `${save} is knocked prone.`, `${save} is moved.`);
});

test("another's healing or light is never its user's", () => {
  refused("restore 2d4 hit points to that creature.", "restore 10 hit points to it.", "it regains 10 hit points.", "restore 2d4 hit points to your steed.", "touch a creature. Restore 2d4 hit points to your steed.");
  assert.deepEqual([read("restore 2d4 hit points to a creature you touch.").targeting.type, read("grant up to two creatures that you can see within 30 feet of you 5 temporary hit points.").targeting.eligible], ["single", {equals: {path: "seenBySource", value: true}}]);
  const light = "sheds bright light in a 20-foot radius and dim light for an additional 20 feet for 1 hour.";
  refused(`mark a foe. The foe ${light}`, `throw the stone. It ${light}`, `raise the torch and hurl it at the gate. It ${light}`, `plant the staff in the ground. The staff ${light}`, `send the lantern floating ahead. The lantern ${light}`,
    `create a lantern on the wall. The lantern ${light}`, `create a flame above your foe. The flame ${light}`, `speak the word. The ground ${light}`);
  assert.equal(read(`create a small flame just above your head. The flame ${light}`).rest, undefined);
  assert.match(read("speak the lamp's command word to cause it to shed dim light in a 10-foot radius.").rest, /no end stated/);
});

test("a read use fills its by-hand Action, its cost and pool kept", () => {
  const use = {_id: "puff000000000000", name: "Puff", type: "utility", sort: 0, activation: {type: "action", value: 1}, consumption: {targets: [{type: "itemUses", target: "", value: "1"}]}, uses: {spent: 0, max: "", recovery: []},
    duration: {units: "inst"}, target: {template: {}, affects: {type: "self"}}, range: {units: "self"}, roll: {}};
  const document = {_id: "testthing0000000", name: "Test Reed", type: "equipment", img: "icons/svg/item-bag.svg", effects: [], flags: {}, system: {description: {value: ""}, source: {book: "Test Book", rules: "2014"}, quantity: 1,
    weight: {value: 1, units: "lb"}, price: {value: 0, denomination: "gp"}, properties: ["mgc"], attunement: "", uses: {spent: 0, max: "3", recovery: [{period: "dawn", type: "recoverAll"}]}, activities: {[use._id]: use}, type: {value: "trinket"}}};
  const converted = convertItem(document, {names: nameIndex([document]), licensed: () => true, book: "Test Book"});
  for ( const item of converted.items ) item.system.description = "<p>The reed has 3 charges and regains all expended charges daily at dawn. You can use an action to expend 1 charge to blow a gale. Each creature in a 15-foot cone must succeed on a DC 14 Strength saving throw or be pushed 10 feet away from you.</p>";
  const costs = structuredClone(converted.items.find(item => item.type === "action").system.definition.costs);
  const {definition} = readItemText(document, converted).items.find(item => item.type === "action").system;
  assert.deepEqual([definition.area.shape, definition.push, definition.costs], ["cone", {distance: 10}, costs]);
  assert.equal(validateActionDefinition(definition).ok, true);
});
