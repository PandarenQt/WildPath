import {test} from "node:test";
import assert from "node:assert/strict";
import {convertActor, convertItem} from "../scripts/content/dnd5e-to-wildpath.mjs";
import {assertReads} from "./fixtures/converter-reads.mjs";

// Gap-analysis G2 read-traits: a 2014 stat block's plain trait sentences (no activity, no effect) read onto existing
// parts. Synthetic documents in dnd5e's shape; all wording is our own.
const LEGACY = {license: "", rules: "2014", book: ""};
const trait = (name, text) => ({_id: `i${name.replace(/\W/g, "")}`.padEnd(16, "0").slice(0, 16), name, type: "feat", effects: [],
  system: {source: LEGACY, description: {value: `<p>${text}</p>`}, activities: {}}});
const creature = (items, senses={}) => convertActor({_id: "tSomeBeast000000", name: "Beast", type: "npc", items, system: {source: LEGACY,
  details: {cr: 1}, abilities: {}, attributes: {hp: {max: 10}, movement: {walk: "30"}, ac: {calc: "natural", flat: 12}, senses},
  traits: {size: "med"}}}, {licensed: () => true});
// The rules a single trait gives its creature, or null for none.
const rulesOf = text => {
  const rules = creature([trait("Trait", text)]).actor.items.find(item => item.name === "Trait")?.system.ruleElements ?? [];
  return rules.length ? rules : null;
};
const rollMode = (id, domains, mode, predicate) => ({schemaVersion: 1, id, type: "RollMode", ...(predicate ? {predicate} : {}), data: {domains, mode}});

test("a creature's own skill-check trait: keen senses as Perception, a camouflage on its place's environment tag", () => {
  assertReads(rulesOf, {
    reads: [
      {name: "relying on two senses", text: "The hound has advantage on Wisdom (Perception) checks that rely on hearing or smell.",
        expected: [rollMode("trait-perception", ["check.perception"], "advantage")]},
      {name: "one sense, a dnd5e name lookup", text: "The [[lookup @name lowercase]] has advantage on Wisdom (Perception) checks that rely on smell.",
        expected: [rollMode("trait-perception", ["check.perception"], "advantage")]},
      {name: "underwater", text: "The squid has advantage on Dexterity (Stealth) checks made while underwater.",
        expected: [rollMode("trait-stealth", ["check.stealth"], "advantage", {equals: {path: "environment.water", value: true}})]}
    ],
    misses: [
      {name: "a condition before it", text: "While in darkness, the cat has advantage on Wisdom (Perception) checks that rely on sight."},
      {name: "a place with no tag", text: "The lizard has advantage on Dexterity (Stealth) checks made to hide in rocky terrain."},
      {name: "someone else's checks", text: "Creatures within 10 feet of the hound have advantage on Wisdom (Perception) checks against it."},
      {name: "allies as the subject", text: "Allies within 30 feet of the scout have advantage on Wisdom (Perception) checks."},
      {name: "its mount as the subject", text: "The knight's mount has advantage on Wisdom (Perception) checks."}
    ]
  });
});

test("saves against a condition in 2014 wording: Sure-Footed, 'against being charmed'", () => {
  assertReads(rulesOf, {
    reads: [
      {name: "two abilities, knocked prone", text: "The [[lookup @name lowercase]] has advantage on Strength and Dexterity saving throws made against effects that would knock it &amp;Reference[prone].",
        expected: [rollMode("trait-against-prone", ["save.might", "save.agility"], "advantage", {tagsAny: ["against:prone"]})]},
      {name: "every save, being charmed", text: "The elf has advantage on saving throws against being charmed.",
        expected: [rollMode("trait-against-charmed", ["save"], "advantage", {tagsAny: ["against:charmed"]})]},
      {name: "two conditions", text: "The zealot has advantage on saving throws against being charmed or frightened.",
        expected: [rollMode("trait-against-charmed", ["save"], "advantage", {tagsAny: ["against:charmed"]}),
          rollMode("trait-against-frightened", ["save"], "advantage", {tagsAny: ["against:frightened"]})]}
    ],
    misses: [
      {name: "a condition the engine lacks", text: "The elf has advantage on saving throws against being bored."},
      {name: "one of two the engine lacks", text: "The elf has advantage on saving throws against being charmed or bored."},
      {name: "only while something holds", text: "If it is mounted, the knight has advantage on saving throws against being knocked prone."},
      {name: "a qualifier after it", text: "The guard has advantage on saving throws against being frightened while its captain is near."},
      {name: "another clause after it", text: "The elf has advantage on saving throws against being charmed, and it can't be put to sleep by magic."},
      {name: "allies as the subject", text: "Each ally within 10 feet of the captain has advantage on saving throws against being frightened."}
    ]
  });
  // An unread clause keeps the trait's by-hand note instead of losing it behind a half read.
  assert.deepEqual(creature([trait("Trait", "The elf has advantage on saving throws against being charmed, and it can't be put to sleep by magic.")])
    .notes, ["Trait: silent: its text names a rule that is not converted (by hand)"]);
});

test("Magic Resistance, an immutable form, turning and antimagic in a creature's own words", () => {
  assertReads(rulesOf, {
    reads: [
      {name: "magic resistance", text: "The golem has advantage on saving throws against spells and other magical effects.",
        expected: [rollMode("magic-resistance", ["save"], "advantage", {tagsAny: ["magical"]})]},
      {name: "magic resistance and spell attacks against it", text: "The servant has advantage on saving throws against spells and "
        + "other magical effects, and spell attack rolls against it have disadvantage.",
      expected: [rollMode("magic-resistance", ["save"], "advantage", {tagsAny: ["magical"]}),
        rollMode("trait-spell-attacked", ["attacked"], "disadvantage", {tagsAny: ["spell"]})]},
      {name: "its form", text: "The golem is immune to any spell or effect that would alter its form.",
        expected: [{schemaVersion: 1, id: "trait-immutable", type: "ConditionImmunity", data: {conditions: ["transformed"]}}]},
      {name: "its form and its plane", text: "The servant is immune to any spell or effect that would alter its form or send it to another plane of existence.",
        expected: [{schemaVersion: 1, id: "trait-immutable", type: "ConditionImmunity", data: {conditions: ["transformed", "banished"]}}]},
      {name: "turn immunity", text: "The avatar is immune to features that turn undead.",
        expected: [{schemaVersion: 1, id: "trait-unturned", type: "Unaffected", data: {actions: {tagsAny: ["turn"]}}}]},
      {name: "turn resistance", text: "The wight has advantage on saving throws against any effect that turns undead.",
        expected: [rollMode("trait-against-turn", ["save"], "advantage", {tagsAny: ["turn"]})]},
      {name: "antimagic", text: "The armor is incapacitated while in the area of an antimagic field.",
        expected: [{schemaVersion: 1, id: "trait-antimagic", type: "Forbid", predicate: {hasCondition: "antimagic"}, data: {actions: {}}}]}
    ],
    misses: [
      {name: "magic resistance against spells only", text: "The golem has advantage on saving throws against spells cast by elves."},
      {name: "magic resistance with another clause", text: "The golem has advantage on saving throws against spells and other "
        + "magical effects, and it ignores difficult terrain."},
      {name: "magic resistance for its allies", text: "Allies within 10 feet of the golem have advantage on saving throws against "
        + "spells and other magical effects."},
      {name: "immune to being turned into stone", text: "The golem is immune to effects that would turn it to stone."},
      {name: "incapacitated elsewhere", text: "The armor is incapacitated while in the area of a silence spell."}
    ]
  });
  // Dispel Magic's save against falling Unconscious is named by hand, only when its text says so.
  const said = creature([trait("Trait", "The armor is incapacitated while in the area of an antimagic field. If targeted by dispel magic, "
    + "the armor must succeed on a Constitution saving throw against the caster's spell save DC or fall unconscious for 1 minute.")]);
  assert.deepEqual(said.notes, ["Trait: Dispel Magic: its save against falling Unconscious when the spell targets it is by hand"]);
  assert.deepEqual(creature([trait("Trait", "The armor is incapacitated while in the area of an antimagic field.")]).notes, []);
});

test("a common trait read already (TRAITS) is not read again from its words", () => {
  const rules = creature([trait("Magic Resistance", "The golem has advantage on saving throws against spells and other magical effects.")])
    .actor.items.find(item => item.name === "Magic Resistance").system.ruleElements;
  assert.deepEqual(rules.map(rule => rule.id), ["magic-resistance"]);
});

test("Turn Undead's save Action is tagged turn, by its feature's or its activity's name", () => {
  const save = name => ({_id: "actsave000000000", type: "save", name, sort: 0, activation: {type: "action", override: false},
    range: {override: false}, target: {override: false, template: {}, affects: {}}, effects: [], consumption: {targets: []},
    save: {ability: ["wis"], dc: {calculation: "", formula: "13"}}});
  const tags = ({name, activity}) => {
    const item = convertItem({_id: "iTurning00000000", name, type: "feat", effects: [], system: {source: LEGACY, identifier: "turning",
      description: {value: "<p>Each undead within 30 feet of you makes a Wisdom saving throw.</p>"}, properties: [],
      activities: {a: save(activity)}}}, {licensed: () => true}).items.find(entry => entry.type === "action");
    return item.system.definition.tags?.includes("turn") ? item.system.definition.tags : null;
  };
  assertReads(tags, {
    reads: [
      {name: "the feature", text: {name: "Channel Divinity: Turn Undead", activity: ""}, expected: ["turn"]},
      {name: "the activity", text: {name: "Channel Divinity", activity: "Turn the Unholy"}, expected: ["turn"]}
    ],
    misses: [
      {name: "another Channel Divinity", text: {name: "Channel Divinity", activity: "Preserve Life"}},
      {name: "turning aside", text: {name: "Turn Aside", activity: ""}}
    ]
  });
});

test("a sense its trait says it can't use while it has a condition is its stat block's sense only without it", () => {
  const sense = ({text, senses}) => creature([trait("Echolocation", text)], senses).actor.items.find(item => item.name === "Traits")
    ?.system.ruleElements.find(rule => rule.predicate && (rule.type === "GrantSense")) ?? null;
  assertReads(sense, {
    reads: [
      {name: "blindsight while deafened", text: {text: "The bat can’t use its blindsight while deafened.", senses: {blindsight: 60}},
        expected: {schemaVersion: 1, id: "sense-blindsight", type: "GrantSense", data: {sense: "blindsight", range: 60},
          predicate: {not: {hasCondition: "deafened"}}}}
    ],
    misses: [
      {name: "a sense it does not have", text: {text: "The bat can't use its blindsight while deafened.", senses: {darkvision: 60}}},
      {name: "a condition the engine lacks", text: {text: "The bat can't use its blindsight while sleepy.", senses: {blindsight: 60}}}
    ]
  });
  const read = creature([trait("Echolocation", "The bat can't use its blindsight while deafened.")], {blindsight: 60});
  assert.deepEqual(read.notes, []);
  assert.ok(creature([trait("Echolocation", "The bat can't use its blindsight while deafened.")], {darkvision: 60}).notes[0].includes("silent"));
});

test("Darkvision 'unimpeded by magical Darkness' is Devil's Sight as far; other special senses stay by hand", () => {
  const sight = senses => {
    const result = creature([], senses);
    return result.actor.items.find(item => item.name === "Traits")?.system.ruleElements.find(rule => rule.id === "sense-devilsSight") ?? null;
  };
  assertReads(sight, {
    reads: [{name: "a devil", text: {darkvision: 120, special: "Unimpeded by magical Darkness"},
      expected: {schemaVersion: 1, id: "sense-devilsSight", type: "GrantSense", data: {sense: "devilsSight", range: 120}}}],
    misses: [
      {name: "no Darkvision", text: {special: "Unimpeded by magical Darkness"}},
      {name: "another special sense", text: {darkvision: 60, special: "Sees through fog"}}
    ]
  });
  assert.deepEqual(creature([], {darkvision: 120, special: "Unimpeded by magical Darkness"}).notes, []);
  assert.deepEqual(creature([], {darkvision: 60, special: "Sees through fog"}).notes, ['senses: "Sees through fog" by hand']);
});

test("a 2014 weakness's written damage where it stands: its own Trigger, as an activity's would be", () => {
  const weakness = text => creature([trait("Vampire Weaknesses", `The vampire has these flaws. ${text} While in sunlight, it has disadvantage on attack rolls.`)]);
  const triggers = text => {
    const rules = weakness(text).actor.items.find(item => item.name === "Vampire Weaknesses").system.ruleElements.filter(rule => rule.type === "Trigger");
    return rules.length ? rules.map(rule => [rule.id, rule.data.event, rule.data.predicate, rule.data.action.damage[0].expression.value,
      rule.data.action.damage[0].damageType, rule.data.action.targeting.type]) : null;
  };
  assertReads(triggers, {
    reads: [{name: "running water and sunlight", text: "It takes 20 acid damage when it ends its turn in running water. It takes 10 radiant "
      + "damage if it starts its turn in sunlight.", expected: [
      ["running-water-damage", "turn.ended", {equals: {path: "environment.runningWater", value: true}}, 20, "acid", "self"],
      ["sunlight-damage", "turn.started", {equals: {path: "inSunlight", value: true}}, 10, "radiant", "self"]]}],
    misses: [
      {name: "rolled damage", text: "It takes 3d6 acid damage when it ends its turn in running water."},
      {name: "not a damage type", text: "It takes 20 holy damage when it starts its turn in sunlight."}
    ]
  });
  assert.deepEqual(weakness("It takes 20 acid damage when it ends its turn in running water.").notes, []);
  assert.deepEqual(weakness("It takes 3d6 acid damage when it ends its turn in running water.").notes,
    ["Vampire Weaknesses: its damage where it stands (its text) is by hand"]);
});

test("Ethereal Sight reads as its sense, at its range", () => {
  const sight = text => creature([trait("Ethereal Sight", text)]).actor.items.find(item => item.name === "Ethereal Sight").system.ruleElements.map(rule => rule.data);
  assert.deepEqual(sight("The wisp can see 90 feet into the Ethereal Plane when it is on the Material Plane, and vice versa."), [{sense: "etherealSight", range: 90}]);
  assert.deepEqual(sight("The wisp senses the Ethereal Plane."), []);
});
