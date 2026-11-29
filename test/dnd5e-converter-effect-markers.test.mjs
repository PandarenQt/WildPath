import {test} from "node:test";
import assert from "node:assert/strict";
import {convertItem} from "../scripts/content/dnd5e-to-wildpath.mjs";
import {assertReads} from "./fixtures/converter-reads.mjs";
import {validateActionDefinition} from "../module/helpers/action-definitions.mjs";

// Gap read-marker: effects the converter left as bare markers (their rules by hand), now read from their words or their
// item's. Synthetic documents in dnd5e 6.x's shape; all wording is our own.
const SOURCE = {license: "CC-BY-4.0", rules: "2024", book: ""};
const id = name => `test${name.replace(/\W/g, "")}`.padEnd(16, "0").slice(0, 16);
const activity = (_id, type, data={}) => ({_id, type, sort: 0, activation: {type: "bonus", override: false, condition: ""},
  range: {units: "self", override: false}, target: {override: false, prompt: true, template: {}, affects: {type: "self"}}, effects: [],
  consumption: {targets: []}, duration: {units: "inst", override: false}, ...data});
const effect = (_id, name, description="", duration={}) => ({_id, name, description, statuses: [], changes: [], duration, transfer: false});
const feat = (name, text, activities, effects=[]) => convertItem({_id: id(name), name, type: "feat", img: "icons/svg/item-bag.svg", effects,
  system: {source: SOURCE, identifier: name.toLowerCase().replace(/\W+/g, "-"), type: {value: "class"}, description: {value: text}, activities}});
const valid = definition => assert.deepEqual(validateActionDefinition(definition).errors, [], definition.label);

// A self Bonus Action whose one effect says `text`: what its effects read (rules, ending, slug), or null for a bare marker.
const onSelf = text => {
  const result = feat("Gift", "<p>As a Bonus Action, you gain a gift.</p>", {u: activity("actgift000000000", "utility",
    {effects: [{_id: "effgift000000000"}]})}, [effect("effgift000000000", "Gift", `<p>${text}</p>`, {value: 1, units: "rounds"})]);
  const effects = result.items[0].system.definition.effects ?? [];
  return effects.some(entry => entry.ruleElements?.length) ? effects.map(({ruleElements, endsWhen, slug}) => ({
    rules: ruleElements.map(({type, data, predicate}) => ({type, data, ...(predicate ? {predicate} : {})})),
    ...(endsWhen ? {endsWhen} : {}), ...(slug ? {slug} : {})})) : null;
};
const toSpeed = mode => ({type: "GrantMovement", data: {mode, distance: {type: "context", path: "actorSystem.resources.movement.max"}}});

test("an effect's words: a Speed equal to its Speed, reading any language, shed light, attacks on its source, the next attack", () => {
  assertReads(onSelf, {reads: [
    {name: "a swimming speed", text: "You gain a swimming speed equal to your walking speed, and you can hold your breath.",
      expected: [{rules: [toSpeed("swim")]}]},
    {name: "a 2024 Climb Speed", text: "You gain a Climb Speed equal to your Speed.", expected: [{rules: [toSpeed("climb")]}]},
    {name: "reading any language", text: "The gift lets you read any language.",
      expected: [{rules: [{type: "GrantLanguage", data: {language: "any", writtenOnly: true}}]}]},
    {name: "light and attacks on its source, then the next attack as its own effect",
      text: "The creature sheds dim light in a 10-foot radius, and it has disadvantage on attack rolls against you. The next attack"
        + " roll against it has advantage, and if that attack hits, the target takes an extra [[/damage 2d4 type=fire]] damage.",
      expected: [{slug: "gift", rules: [{type: "RollMode", data: {domains: ["attack"], mode: "disadvantage"},
        predicate: {equals: {path: "attack.fromTarget.gift", value: true}}}, {type: "GrantLight", data: {bright: 0, dim: 10}}]},
      {endsWhen: "attacked", rules: [{type: "RollMode", data: {domains: ["attacked"], mode: "advantage"}},
        {type: "ExtraDamage", data: {domains: ["attacked"], expression: {type: "dice", number: 2, faces: 4}, damageType: "fire"}}]}]},
    {name: "bright light and more dim", text: "It sheds bright light in a 15-foot radius and dim light for an additional 15 feet.",
      expected: [{rules: [{type: "GrantLight", data: {bright: 15, dim: 30}}]}]},
    {name: "the next attack alone ends its effect", text: "The next attack roll against it has disadvantage.",
      expected: [{endsWhen: "attacked", rules: [{type: "RollMode", data: {domains: ["attacked"], mode: "disadvantage"}}]}]}
  ], misses: [
    {name: "a Speed of its own", text: "You gain a swimming speed of 40 feet."},
    {name: "can't read", text: "You can't read any language."},
    {name: "light of no size", text: "The creature sheds a faint glow."},
    {name: "attacks on its source and others", text: "It has disadvantage on attack rolls against you or your allies."},
    {name: "other creatures' attacks on its bearer (a ward)", text: "Fiends and Undead have disadvantage on attack rolls against you."},
    {name: "the next attack timed otherwise", text: "The next attack roll against it before the end of your turn has advantage."}
  ]});
});

test("an effect's words: a sentence read whole leaves no by-hand note; a Speed beside more keeps one", () => {
  const notes = text => feat("Gift", "<p>Gift.</p>", {u: activity("actgift000000000", "utility", {effects: [{_id: "effgift000000000"}]})},
    [effect("effgift000000000", "Gift", `<p>${text}</p>`)]).notes;
  assert.deepEqual(notes("The gift lets you read any language."), []);
  assert.deepEqual(notes("You gain a swimming speed equal to your walking speed, and you can hold your breath."),
    ["effect: \"Gift\" takes swim-speed from its words; anything else they say is by hand"]);
  assert.deepEqual(notes("Nothing happens."), ["effect: \"Gift\" marks its creature only; its rules are by hand"]);
  // A Speed its changes already give is not given again by its words.
  const changed = feat("Gift", "<p>Gift.</p>", {u: activity("actgift000000000", "utility", {effects: [{_id: "effgift000000000"}]})},
    [{...effect("effgift000000000", "Gift", "<p>You gain a swimming speed equal to your walking speed.</p>"),
      changes: [{key: "system.attributes.movement.swim", value: "@attributes.movement.walk", type: "upgrade"}]}]);
  assert.deepEqual(changed.items[0].system.definition.effects[0].ruleElements.filter(rule => rule.type === "GrantMovement").length, 1);
});

test("its item's words: an effect with none on its own user reads them, as its teleport lands it there", () => {
  const STEP = "<p>As a Bonus Action, you teleport up to 20 feet to an unoccupied space you can see, and you have Advantage on the next"
    + " attack roll you make before the end of this turn.</p>";
  const step = affects => feat("Shadow Hop", STEP, {t: activity("acthop0000000000", "utility", {range: {units: "ft", value: "20", override: false},
    target: {override: false, prompt: true, template: {}, affects: {type: affects, count: "1"}}, effects: [{_id: "effhop0000000000"}]})},
  [effect("effhop0000000000", "Shadow Hop")]);
  const hop = step("space");
  const {definition} = hop.items[0].system;
  assert.deepEqual([definition.targeting, definition.teleport], [{type: "self"}, {distance: 20}], "the next attack roll is no attack");
  const [hopped] = definition.effects;
  assert.deepEqual([hopped.ruleElements.map(rule => [rule.type, rule.data]), hopped.endsWhen, hopped.duration],
    [[["RollMode", {domains: ["attack"], mode: "advantage"}]], "attacks", {value: 0, units: "turns", expiry: "turnEnd"}]);
  assert.deepEqual(hop.notes, []);
  valid(definition);
  // On someone else, "you" is not the creature it lands on: a marker, as before.
  const other = step("creature");
  assert.ok(other.items[0].system.definition.effects.every(entry => !entry.ruleElements.length));
  assert.ok(other.notes.includes("effect: \"Shadow Hop\" marks its creature only; its rules are by hand"));
  // An effect with words of its own is not given its item's.
  const worded = feat("Shadow Hop", STEP, {t: activity("acthop0000000000", "utility", {effects: [{_id: "effhop0000000000"}]})},
    [effect("effhop0000000000", "Shadow Hop", "<p>You are wrapped in shadow.</p>")]);
  assert.ok(worded.notes.includes("effect: \"Shadow Hop\" marks its creature only; its rules are by hand"));
  // Only that sentence: another of its item's (an option's Swim Speed) is not this effect's.
  const options = feat("Many Forms", "<p>Choose one. Gills: you gain a Swim Speed equal to your Speed. Mask: you look like another.</p>",
    {m: activity("actmask000000000", "utility", {effects: [{_id: "effmask000000000"}]})}, [effect("effmask000000000", "Mask")]);
  assert.deepEqual(options.items[0].system.definition.effects[0].ruleElements, []);
});

test("a marker whose words are its follow-up's: the follow-up reaches only its creature, at its own Bonus Action", () => {
  const ARC = "On each of your later turns, you can take a Bonus Action to deal 1d10 Cold damage to the target. The spell ends if"
    + " the target is ever more than 60 feet from you.";
  const tether = arc => convertItem({_id: id("Frost Tether"), name: "Frost Tether", type: "spell", img: "icons/svg/ice.svg",
    effects: [effect("efftether0000000", "Tethered", `<p>${arc}</p>`, {value: 60, units: "seconds"})],
    system: {source: SOURCE, identifier: "frost-tether", level: 1, school: "evo", properties: ["vocal", "concentration"],
      preparation: {mode: "prepared"}, activation: {type: "action", condition: ""}, duration: {value: "1", units: "minute"},
      range: {units: "ft", value: 60}, target: {affects: {type: "creature", count: "1"}, template: {}},
      description: {value: `<p>A cold line binds you to a creature. Make a ranged spell attack against it.</p><p>${arc}</p>`},
      activities: {
        a: activity("actattack0000000", "attack", {activation: {type: "action", override: false}, range: {override: false},
          target: {override: false}, attack: {type: {value: "ranged", classification: "spell"}},
          damage: {parts: [{number: 2, denomination: 10, bonus: "", types: ["cold"]}]}, effects: [{_id: "efftether0000000"}],
          consumption: {targets: [], spellSlot: true}}),
        d: activity("actfollow0000000", "damage", {name: "Bonus Action Damage", sort: 1, activation: {type: "bonus", override: true},
          range: {override: false}, target: {override: false}, damage: {parts: [{number: 1, denomination: 10, bonus: "", types: ["cold"]}]},
          consumption: {targets: [], spellSlot: false}})}}});
  const result = tether(ARC.replace("later", "subsequent"));
  const [cast, follow] = result.items.map(item => item.system.definition);
  assert.equal(cast.effects[0].slug, "tethered");
  assert.deepEqual([follow.costs, follow.targeting, follow.requires], [{allOf: [{capability: "bonus-action", amount: 1},
    {capability: "frost-tether-follow-up", amount: 1}]}, {type: "single", required: true, count: 1, sourceCondition: "tethered"},
  {equals: {path: "ownTurn", value: true}}]);
  assert.deepEqual(result.notes, ["follow-up: where its target must be (\"The spell ends if the target is ever more than 60 feet from you\") is by hand"]);
  for ( const definition of [cast, follow] ) valid(definition);
  // "even if the first attack missed": a missed attack marks no one, so that use of the follow-up is noted by hand.
  assert.ok(tether(ARC.replace("later", "subsequent").replace("to the target.", "to the target, even if the binding attack missed."))
    .notes.includes("follow-up: its use after a miss (\"even if the binding attack missed\") is by hand"));
});

test("review fixes: a rest-chosen grant stays by hand, a sentence read whole, the next attack's effect on its target", () => {
  const gift = (text, data={}) => feat("Gift", "<p>Gift.</p>", {u: activity("actgift000000000", "utility", {effects: [{_id: "effgift000000000"}],
    ...data})}, [effect("effgift000000000", "Gift", `<p>${text}</p>`)]);
  // Chosen as a rest ends (no cost, nothing ending it): no lasting Speed, its marker note as before.
  const rested = gift("You gain a swimming speed equal to your walking speed.", {activation: {type: "shortRest", override: false}});
  assert.deepEqual(rested.items[0].system.definition.effects[0].ruleElements, []);
  assert.ok(rested.notes.includes("effect: \"Gift\" marks its creature only; its rules are by hand"));
  // A sentence saying only what is read leaves no note; one saying more keeps it.
  for ( const text of ["You gain a Climb Speed equal to your Speed.", "The creature sheds dim light in a 5-foot radius.",
    "It has disadvantage on attack rolls against you until the start of your next turn."] ) assert.deepEqual(gift(text).notes, [], text);
  assert.deepEqual(gift("The creature sheds dim light in a 5-foot radius and hums.").notes,
    ["effect: \"Gift\" takes sheds-light from its words; anything else they say is by hand"]);
  // "You and the chosen creatures" copies the effect onto its user; the next attack's own effect is still the target's.
  const shared = gift("You and the chosen creatures have Advantage on Wisdom saving throws. The next attack roll against it has advantage.",
    {target: {override: false, prompt: true, template: {}, affects: {type: "creature", count: "2"}}, range: {units: "ft", value: "30", override: false}});
  const effects = shared.items[0].system.definition.effects;
  assert.ok(effects.some(entry => entry.appliesTo === "source"), "its user's copy");
  assert.deepEqual(effects.filter(entry => entry.endsWhen === "attacked").map(entry => entry.appliesTo ?? "target"), ["target"]);
});

test("review fixes: an ending on its own damage, and a dnd5e activity linking another option's effect", () => {
  // "ends early immediately after it deals damage" (an own teleport's Invisible): its damage ends it.
  const hidden = text => feat("Fade", `<p>It has the Invisible condition for 1 minute and teleports up to 30 feet.${text}</p>`,
    {t: activity("actfade000000000", "utility", {range: {units: "ft", value: "30", override: false}, effects: [{_id: "efffade000000000"}],
      duration: {value: "1", units: "minute", override: false}})},
    [{...effect("efffade000000000", "Invisible", "", {seconds: 60}), statuses: ["invisible"]}]).items[0].system.definition.effects[0];
  assertReads(text => hidden(text).metadata?.endsWhen, {reads: [
    {name: "its damage", text: " The condition ends early immediately after it deals damage.", expected: ["damages"]}],
  misses: [{name: "no ending", text: ""}, {name: "another's damage", text: " The condition ends early after the fade takes damage."}]});
  // Curse Actions linking Curse Attacks' effect (the PHB data's slip) carries the effect its name means.
  const curse = convertItem({_id: id("Bestow Curse"), name: "Bestow Curse", type: "spell", img: "icons/svg/skull.svg", system: {source: SOURCE,
    identifier: "bestow-curse", level: 3, school: "nec", properties: ["vocal"], preparation: {mode: "prepared"}, activation: {type: "action"},
    duration: {value: "1", units: "minute"}, range: {units: "touch"}, target: {affects: {type: "creature", count: "1"}, template: {}},
    description: {value: "<p>The target makes a Wisdom saving throw. On a failed save, it is cursed.</p>"},
    activities: Object.fromEntries(["Curse Attacks", "Curse Actions"].map((name, index) => [name, activity(`actcurse${index}0000000`, "save",
      {name, sort: index, activation: {type: "action", override: false}, range: {override: false}, save: {ability: ["wis"], dc: {calculation: "spellcasting"}},
        target: {override: false, affects: {type: "creature", count: "1"}, template: {}}, effects: [{_id: "effattacks000000"}]})]))},
  effects: [{...effect("effattacks000000", "Cursed Attacks", "<p>The target has Disadvantage on attack rolls against you.</p>"), statuses: ["cursed"]},
    {...effect("effactions000000", "Cursed Actions", "<p>The target must take the Dodge action on its turns.</p>"), statuses: ["cursed"]}]});
  const rules = name => curse.items.find(item => item.name.includes(name)).system.definition.effects.flatMap(entry => entry.ruleElements ?? []);
  assert.deepEqual(rules("Curse Attacks").map(rule => rule.type), ["RollMode"]);
  assert.deepEqual(rules("Curse Actions"), []);
});
