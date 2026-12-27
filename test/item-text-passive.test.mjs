import {test} from "node:test";
import assert from "node:assert/strict";
import {ruleIssues} from "../module/helpers/rule-builder.mjs";
import {SILENT_NOTE} from "../scripts/content/dnd5e-to-wildpath.mjs";
import {READERS, readItemText} from "../scripts/content/item-text.mjs";

// Made-up sentences and items.
const attack = (damage=[]) => ({type: "action", system: {ruleElements: [], definition: {attack: {type: "melee", statistic: "weapon"},
  damage: [{id: "base", expression: {type: "dice", number: 1, faces: 8}, damageType: "slashing", provenance: "weapon-base"}, ...damage]}}});
function read(text, {held=[], attacks=[], description=text, rarity=null, ...clause}={}) {
  const gear = {type: "gear", system: {description, ruleElements: held}, flags: {wildpath: {rarity}}};
  const context = {items: [gear, ...attacks], gear, attacks, name: "Test Thing"};
  for ( const reader of READERS.passive ) {
    const pieces = reader.read({kind: "passive", property: "", text, ...clause}, context);
    if ( !pieces ) continue;
    const rules = [...(pieces.ruleElements ?? []), ...(pieces.attackRules ?? [])].map((rule, index) => ({schemaVersion: 1, id: `rule-${index}`, ...rule}));
    assert.deepEqual(ruleIssues(rules), [], text);
    return pieces;
  }
  return null;
}
const rules = (text, options) => (read(text, options)?.ruleElements ?? []).map(({type, data, predicate}) => [type, data, ...(predicate ? [predicate] : [])]);
const bonus = (domains, value) => ["Modifier", {domains, modifierType: "untyped", value}];

/** The rules and the by-hand notes a whole text gives its gear. */
function whole(text, {name="Test Cloak", held=[]}={}) {
  const gear = {_id: "gear000000000000", type: "gear", name, system: {description: `<p>${text}</p>`, ruleElements: structuredClone(held)}, flags: {wildpath: {conversion: {notes: []}}}};
  readItemText({_id: "gear000000000000", name, type: "equipment", system: {}}, {ok: true, items: [gear], notes: []});
  return {given: gear.system.ruleElements.slice(held.length).map(({type}) => type), notes: gear.flags.wildpath.conversion.notes};
}

test("a wearing is the item's own, not a state, a part or a second thing", () => {
  for ( const thing of ["it", "this cloak", "the magic cloak", "the black garment", "the Vesper", "this armor"] ) {
    assert.deepEqual(whole(`While wearing ${thing}, you have resistance to cold damage.`, {name: "Vesper"}).given, ["GrantResistance"], thing);
  }
  for ( const text of ["While holding the joined halves, you have resistance to cold damage.", "While wearing the unlit crown, you have resistance to cold damage.",
    "While holding the joined halves, you gain the following benefits:</p><ul><li>You have resistance to cold damage.</li></ul><p>",
    "While wearing this cloak and holding the paired sword, you have resistance to cold damage.", "You have resistance to cold damage while wearing the hood up, and a +1 bonus to AC."] ) assert.deepEqual(whole(text), {given: [], notes: []}, text);
  assert.deepEqual(whole("While wearing this cloak and holding it, you have resistance to cold damage.").given, ["GrantResistance"]);
});

test("a later sentence that takes a benefit back stays with it, whatever its words", () => {
  for ( const text of ["You gain a +1 bonus to AC. However, the cloak doesn't work underwater.", "You have resistance to cold damage. You gain a +1 bonus to AC. The cloak doesn't function underwater.",
    "You have a climbing speed of 30 feet. You can climb ceilings. However, the cloak doesn't let you climb glass.", "You gain a flying speed of 30 feet. You can hover up to 10 feet off the ground in this way.",
    "You have resistance to cold damage. This property has no power in moonlight.", "You have resistance to cold damage. A singer must hum for its magic to work.",
    "You have resistance to cold damage. Only a singer gets the resistance."] ) assert.deepEqual(whole(text), {given: [], notes: []}, text);
  assert.deepEqual(whole("You gain a +1 bonus to AC. This armor doesn't impose disadvantage on Dexterity (Stealth) checks."),
    {given: ["Modifier"], notes: ["text: This armor doesn't impose disadvantage on Dexterity (Stealth) checks (by hand)"]});
});

test("words after a last benefit may be about them all; a part left is noted", () => {
  for ( const end of [", both at night", " at night", " in dim light", " on a ship"] ) assert.equal(read(`you gain a +1 bonus to AC and resistance to cold damage${end}`), null, end);
  assert.deepEqual(whole("You gain a +1 bonus to AC, and advantage on saving throws against disease."), {given: ["Modifier"], notes: ["text: you have advantage on saving throws against disease (by hand)"]});
});

test("a Speed the item's data has otherwise is left by hand", () => {
  const fly = [{schemaVersion: 1, id: "own", type: "GrantMovement", data: {mode: "fly", distance: 30}}];
  assert.deepEqual(whole("You gain a flying speed of 30 feet and can hover.", {held: fly}), {given: [], notes: []});
  assert.equal(read("you gain a flying speed of 30 feet", {held: fly}).ruleElements.length, 1);
});

test("a bonus names the rolls of its list, each with its own noun", () => {
  for ( const [text, ...domains] of [
    ["a +1 bonus to AC and saving throws", ["defense.ac"], ["save"]],
    ["a +1 bonus to Wisdom checks and saving throws", ["check.wits", "save.wits"]],
    ["a +1 bonus to Intelligence, Wisdom, and Charisma checks and saving throws", ["check.intellect", "check.wits", "check.presence", "save.intellect", "save.wits", "save.presence"]],
    ["a +1 bonus to ability checks and saving throws", ["check", "save"]],
    ["a +1 bonus to any Dexterity (Stealth) or Wisdom (Perception) check you make", ["check.stealth", "check.perception"]],
    ["a +1 bonus to initiative rolls and Charisma (Intimidation) checks you make", ["initiative", "check.intimidation"]],
    ["a +1 bonus to spell attack rolls and to the saving throw DCs of your spells", ["attack.spell", "dc.spell"]]
  ] ) assert.deepEqual(rules(`you gain ${text}`), domains.map(list => bonus(list, 1)), text);
  assert.deepEqual(rules("you take a -5 penalty to Dexterity (Stealth) checks"), [bonus(["check.stealth"], -5)]);
});

test("a roll mode's circumstance is one the engine tells, or it is refused", () => {
  assert.deepEqual(rules("you have advantage on saving throws against spells"), [["RollMode", {domains: ["save"], mode: "advantage"}, {tagsAny: ["spell"]}]]);
  assert.deepEqual(rules("you have advantage on Strength and Dexterity saving throws made against effects that would knock you prone"),
    [["RollMode", {domains: ["save.might", "save.agility"], mode: "advantage"}, {tagsAny: ["against:prone"]}]]);
  assert.deepEqual(rules("you have advantage on attack rolls against fiends and undead"), [["RollMode", {domains: ["attack"], mode: "advantage"}, {oneOf: {path: "attack.targetType", values: ["fiend", "undead"]}}]]);
  assert.deepEqual(rules("you have advantage on Constitution saving throws to maintain your concentration"), [["RollMode", {domains: ["concentration"], mode: "advantage"}]]);
  assert.deepEqual(rules("undead creatures have disadvantage on attack rolls against you"), [["RollMode", {domains: ["attacked"], mode: "disadvantage"}, {equals: {path: "attack.attackerType", value: "undead"}}]]);
  assert.deepEqual(rules("ranged attacks against you are made with disadvantage"), [["RollMode", {domains: ["attacked.ranged"], mode: "disadvantage"}]]);
});

test("scores, Speeds, senses, languages, light, terrain and Hit Points", () => {
  assert.deepEqual(rules("your Constitution score increases by 2, to a maximum of 22"), [["AbilityScore", {ability: "fortitude", mode: "add", value: 2, maximum: 22}]]);
  assert.deepEqual(rules("your Strength score is 21. The girdle has no effect on you if your Strength is already 21 or higher"), [["AbilityScore", {ability: "might", mode: "upgrade", value: 21}]]);
  assert.deepEqual(rules("your walking speed increases by 10 feet"), [bonus(["resources.movement.max"], 10)]);
  assert.equal(rules("you gain a flying speed equal to your walking speed and can hover")[0][1].hover, true);
  assert.deepEqual(rules("you have darkvision out to a range of 60 feet"), [["GrantSense", {sense: "darkvision", range: 60}]]);
  assert.deepEqual(rules("you can understand and speak Giant"), [["GrantLanguage", {language: "giant", spokenOnly: true}]]);
  assert.deepEqual(rules("This armor sheds bright light in a 10-foot radius and dim light for an additional 5 feet"), [["GrantLight", {bright: 10, dim: 15}]]);
  assert.deepEqual(rules("you know Abyssal"), [["GrantLanguage", {language: "abyssal"}]]);
  assert.deepEqual(rules("you ignore difficult terrain created by ice or snow"), [bonus(["terrain.ignore.ice", "terrain.ignore.snow"], 1)]);
  assert.deepEqual(rules("your hit point maximum increases by 10"), [bonus(["resources.health.max"], 10)]);
  assert.deepEqual(rules("your spell attacks score a critical hit on a roll of 19 or 20"), [["RollOutcome", {domains: ["attack.spell"], outcome: "critical-range", threshold: 19}]]);
});

test("an aura carries only what the engine reads in one", () => {
  const [[type, data]] = rules("you and friendly creatures within 10 feet of you have advantage on saving throws against being frightened");
  assert.deepEqual([type, data.radius, data.affects, data.ruleElements.map(rule => rule.type)], ["Aura", 10, "allies", ["RollMode"]]);
  assert.equal(read("you and friendly creatures within 10 feet of you have resistance to cold damage"), null);
  assert.equal(read("friendly creatures within 10 feet of you can't be frightened"), null, "its bearer is not among them");
});

test("a sentence of several parts is each part's, what is left named", () => {
  assert.deepEqual(rules("you also can't be surprised, and you have a +5 bonus to initiative rolls, provided you aren't incapacitated"),
    [["ConditionImmunity", {conditions: ["surprised"]}, {missingCondition: "incapacitated"}], [...bonus(["initiative"], 5), {missingCondition: "incapacitated"}]]);
  assert.deepEqual(rules("you gain a +2 bonus to AC if you are wearing no armor and using no shield"), [[...bonus(["defense.ac"], 2), {wearing: {armor: false, shield: false}}]]);
  assert.deepEqual(rules("While the charm is on your person, you have resistance to fire damage and a +1 bonus to AC"), [["GrantResistance", {damageTypes: ["fire"]}], bonus(["defense.ac"], 1)]);
  const left = read("you have resistance to cold damage, and when you fall below half your hit points, you have resistance to fire damage");
  assert.deepEqual([left.ruleElements.length, left.rest], [1, "when you fall below half your hit points, you have resistance to fire damage"], "what follows an event is the event's");
  assert.equal(read("you have resistance to cold damage. The resistance ends if you sing"), null, "what limits it is never a remainder");
});

test("a weapon's own bonus and damage join its attacks, unless its data has them", () => {
  const spark = expression => ({id: "damage-1", expression, damageType: "lightning", provenance: "additional"});
  const d6 = {type: "dice", number: 1, faces: 6}, text = "The sword deals an extra 1d6 lightning damage to any target it hits";
  assert.deepEqual(read(text, {attacks: [attack()]}).attackRules, [{type: "ExtraDamage", data: {domains: ["damage"], expression: d6, damageType: "lightning"}}]);
  assert.deepEqual(read(text, {attacks: [attack([spark(d6)])]}), {});
  assert.equal(read(text, {attacks: [attack([spark({...d6, number: 2})])]}), null);
  assert.equal(read(text, {attacks: [attack([spark(d6)]), attack()]}), null, "one form's alone");
  assert.equal(read(text, {attacks: [attack()], property: "Stormy Form"}), null);
  assert.deepEqual(read("a fiend or undead hit by this weapon takes an extra 2d6 radiant damage", {attacks: [attack()]}).attackRules[0].predicate, {oneOf: {path: "attack.targetType", values: ["fiend", "undead"]}});
  const rare = read("you gain a +1 (rare), +2 (very rare), or +3 (legendary) bonus to attack and damage rolls made with this magic weapon", {attacks: [attack()], rarity: "veryRare"});
  assert.deepEqual(rare.attackRules.map(rule => [rule.data.domains, rule.data.value]), [[["attack"], 2], [["damage"], 2]]);
});

test("a bonus the item's data has otherwise is left as it is, by hand", () => {
  const held = value => [{type: "Modifier", data: {domains: ["defense.ac"], modifierType: "untyped", value}}];
  assert.equal(read("you gain a +1 bonus to AC if you're wearing no armor", {held: held(1)}), null);
  assert.equal(read("you gain a +2 bonus to AC", {held: held(1)}), null);
  const shield = "you have a +1 bonus to AC. This bonus is in addition to the shield's normal bonus to AC";
  assert.ok(read(shield, {held: held(3)}));
  assert.equal(read(shield, {held: held(2)}), null, "its data lacks the bonus");
});

test("a limit no rule can tell refuses the whole", () => {
  for ( const text of ["you have advantage on Wisdom (Perception) checks that rely on smell", "you gain a +1 bonus to saving throws against poison", "you gain a +1 bonus to AC between dusk and dawn",
    "you have advantage on ability checks made to track birds", "you gain a +1 bonus to AC against opportunity attacks", "you have resistance to slashing damage from nonmagical attacks",
    "you ignore nonmagical difficult terrain", "you gain a flying speed of 40 feet, but you fall if you end your turn in the air", "your Strength score is 3", "The lit lantern sheds bright light in a 30-foot radius and dim light for an additional 30 feet",
    "the sword deals an extra 1d6 fire damage to any shapechanger it hits", "The first target hit by this weapon on each of your turns takes an extra 1d4 fire damage", "you have resistance to fire damage and a +1 bonus to AC while you are underwater",
    "while bloodied, you have resistance to fire damage, and you gain a +1 bonus to AC", "you gain a +1 bonus to AC. The bonus becomes +2 while you sing", "you have advantage on Dexterity (Stealth) checks while in dim light or darkness",
    "you have advantage on spell attack rolls", "you gain a +1 bonus to Dexterity (Stealth) checks and saving throws"] ) assert.equal(read(text, {attacks: [attack()]}), null, text);
  assert.equal(read("you gain a +1 bonus to AC", {description: "You gain a +1 bonus to AC. You don't gain this benefit if you're holding a drum."}), null);
});

test("damage from ranged weapons or one spell, spell attacks, and a creature type's attacks both ways", () => {
  assert.deepEqual(rules("you have resistance to damage from attacks made with ranged weapons"), [["GrantResistance", {from: ["ranged-weapon"]}]]);
  assert.deepEqual(rules("you have immunity to damage from the Spark Rain spell"), [["Unaffected", {actions: {tagsAny: ["spell:spark-rain"]}}]]);
  assert.deepEqual(rules("you have advantage on initiative rolls, and spell attack rolls have disadvantage against you"),
    [["RollMode", {domains: ["initiative"], mode: "advantage"}], ["RollMode", {domains: ["attacked"], mode: "disadvantage"}, {tagsAny: ["spell"]}]]);
  assert.deepEqual(rules("you have advantage on attack rolls against oozes and they have disadvantage on attack rolls against you"),
    [["RollMode", {domains: ["attack"], mode: "advantage"}, {equals: {path: "attack.targetType", value: "ooze"}}],
      ["RollMode", {domains: ["attacked"], mode: "disadvantage"}, {equals: {path: "attack.attackerType", value: "ooze"}}]]);
  assert.equal(read("you have advantage on ability checks and they have disadvantage on attack rolls against you").rest,
    "they have disadvantage on attack rolls against you", "they are no one named");
});

test("an SRD item: what its wearer always has, a gap noted only where nothing of it converted, no note to its GM read", () => {
  const read = (text, notes=[]) => {
    const gear = {_id: "gear000000000000", type: "gear", name: "Test Cloak", system: {description: text, ruleElements: []}, flags: {wildpath: {conversion: {notes: [...notes]}}}};
    readItemText({_id: gear._id, name: gear.name, type: "equipment", system: {}}, {ok: true, items: [gear], notes: [...notes]}, {passive: true});
    return [gear.system.ruleElements.map(({type}) => type), gear.flags.wildpath.conversion.notes];
  };
  const text = "<p>While wearing this cloak, you have Resistance to Cold damage.</p><p>When you hit with an attack, you can regain 1 Hit Point.</p>";
  assert.deepEqual(read(text), [["GrantResistance"], []], "its converter may have read the rest");
  const [given, notes] = read(text, [SILENT_NOTE]);
  assert.deepEqual([given, notes.length, notes[0].startsWith("text: also by hand: When you hit")], [["GrantResistance"], 1, true]);
  assert.deepEqual(read("<p>You can't be seen by owls.</p>", [SILENT_NOTE]), [[], [SILENT_NOTE]]);
  assert.deepEqual(read("<p>It is blue.</p><section class=\"secret\" id=\"x\"><p>You have Resistance to Cold damage.</p></section>"), [[], []]);
});
