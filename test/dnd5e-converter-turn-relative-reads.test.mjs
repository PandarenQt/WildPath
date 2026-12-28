import {test} from "node:test";
import assert from "node:assert/strict";
import {convertItem, slotDurations, textBoundExpiry} from "../scripts/content/dnd5e-to-wildpath.mjs";
import {assertReads, id} from "./fixtures/converter-reads.mjs";
import {srdItem} from "./fixtures/packed.mjs";
import {resourceCapsFromRuleElements} from "../module/helpers/rule-elements.mjs";

// Gap-analysis G2 read-turnrel: short effects worded to the start or end of its own, or its source's, next turn.
// Synthetic documents in dnd5e's shape; all wording is our own.
const LEGACY = {license: "", rules: "2014", book: ""};
const activity = (type, data={}) => ({_id: `act${type}`.padEnd(16, "0").slice(0, 16), type, sort: 0,
  activation: {type: "action", override: false, condition: ""}, range: {value: "30", units: "ft", override: false},
  target: {override: false, prompt: true, template: {}, affects: {type: "creature", count: "1"}}, effects: [], consumption: {targets: []},
  duration: {units: "inst", override: false}, ...data});
const effect = (description, data={}) => ({_id: "effmarker0000000", name: "Marked Foe", statuses: [], changes: [], transfer: false,
  description, duration: {rounds: 1}, ...data});
const CREATURE = {name: "Monster", itemNames: {}, modifier: () => 3, proficiency: 3, challenge: 5, passive: () => 10};
const feat = (name, text, activities, effects=[]) => convertItem({_id: id(name), name, type: "feat", img: "icons/svg/item-bag.svg", effects,
  system: {source: LEGACY, identifier: name.toLowerCase().replace(/\W+/g, "-"), type: {value: "monster"}, description: {value: text},
    activities}}, {creature: CREATURE, licensed: () => true});
const definitionOf = result => result.items.find(item => item.type === "action")?.system.definition;
const SAVE = {ability: ["wis"], dc: {calculation: "", formula: "13"}};
const d6 = {parts: [{number: 1, denomination: 6, bonus: "", types: ["psychic"], custom: {enabled: false, formula: ""}}], onSave: "half"};

test("a one-turn duration named as its source's turn ends at its source's turn", () => {
  const oneTurn = {value: 1, units: "rounds", expiry: "turnStart"};
  // Its expiry when the text changes it, else null.
  assertReads(text => {
    const duration = textBoundExpiry(oneTurn, text);
    return (duration === oneTurn) ? null : duration.expiry;
  }, {
    reads: [
      {name: "a named creature's start", text: "The target is Poisoned until the start of the river troll's next turn.", expected: "sourceTurnStart"},
      {name: "the user's end", text: "It is Stunned until the end of your next turn.", expected: "sourceTurnEnd"},
      {name: "a name with no possessive", text: "Its Speed drops until the end of the swamp lurker next turn.", expected: "sourceTurnEnd"},
      {name: "its own end", text: "It is Blinded until the end of its next turn.", expected: "targetTurnEnd"},
      {name: "the target's own start", text: "It is Charmed until the start of the target's next turn.", expected: "targetTurnStart"},
      {name: "an affected creature's own end", text: "It is Deafened until the end of the affected creature's next turn.", expected: "targetTurnEnd"},
      {name: "each target's own end", text: "Each is Slowed until the end of each target's next turn.", expected: "targetTurnEnd"},
      {name: "this turn, then a next turn", text: "It is Restrained until the end of this turn and Prone until the start of its next turn.",
        expected: "targetTurnStart"}
    ],
    misses: [
      {name: "no next turn", text: "The target is Poisoned for 1 minute."},
      {name: "two boundaries", text: "It is Prone until the start of its next turn and Dazed until the end of the troll's next turn."}
    ]
  });
});

test("a hindrance on others than its source, then why, is read whole", () => {
  // Whether its effect is read with nothing left by hand.
  const whole = words => {
    const result = feat("Ringing Bracer", "<p>A ringing bracer.</p>", {a: activity("attack", {attack: {type: {value: "melee", classification: "weapon"}},
      damage: {parts: [{number: 1, denomination: 8, bonus: "", types: ["thunder"]}]}, effects: [{_id: "effmarker0000000"}]})}, [effect(`<p>${words}</p>`)]);
    const read = definitionOf(result).effects[0].ruleElements.some(rule => rule.id === "others-disadvantage");
    return (read && !result.notes.some(note => note.includes("anything else they say is by hand"))) || null;
  };
  assertReads(whole, {
    reads: [
      {name: "a reason after it", text: "A creature struck by it has disadvantage on attack rolls against creatures other than you until the start"
        + " of your next turn, as the bracer rings in its ears whenever it turns on someone else.", expected: true},
      {name: "alone", text: "The creature has disadvantage on attack rolls against targets other than you until the end of your next turn.", expected: true}
    ],
    misses: [
      {name: "a condition after it", text: "A creature struck by it has disadvantage on attack rolls against creatures other than you until the start"
        + " of your next turn, as long as it can hear you."},
      {name: "another rule after it", text: "A creature struck by it has disadvantage on attack rolls against creatures other than you, and it"
        + " can't move closer to you."},
      {name: "another rule after its reason", text: "A creature struck by it has disadvantage on attack rolls against creatures other than you"
        + " until the end of your next turn, as the bracer hums, and it takes 1d4 thunder damage whenever it attacks someone else."}
    ]
  });
});

test("a spell's words choosing a move, an action or a bonus action is Daze, and no Reaction alone is read whole", () => {
  const caps = words => {
    const result = feat("Mind Lash", "<p>A lash of thought.</p>", {a: activity("save", {save: SAVE, damage: d6,
      effects: [{_id: "effmarker0000000", onSave: false}]})}, [effect(`<p>${words}</p>`)]);
    const rules = definitionOf(result).effects.flatMap(entry => entry.ruleElements ?? []).map(rule => rule.id);
    return (!rules.length || result.notes.some(note => note.includes("anything else they say is by hand"))) ? null : rules;
  };
  assertReads(caps, {
    reads: [
      {name: "both sentences", text: "The struck creature can't take a reaction until the end of its next turn. Moreover, on its next turn, it"
        + " must choose whether it gets a move, an action, or a bonus action; it gets only one of the three.",
      expected: ["no-reaction", "dazed-moved", "dazed-acted", "dazed-bonus"]},
      {name: "no Reaction alone", text: "The struck creature can't take a reaction until the start of its next turn.", expected: ["no-reaction"]}
    ],
    misses: [
      {name: "a choice of two", text: "On its next turn, it must choose whether it gets a move or an action."},
      {name: "no Reaction with a qualifier", text: "The struck creature can't take a reaction while it can see you."}
    ]
  });
});

test("an action or a Bonus Action, not both: each once used caps the other, and movement stays free (Slow, Fetid Cloud)", () => {
  const read = words => {
    const rules = definitionOf(feat("Drag", "<p>A drag.</p>", {a: activity("save", {save: SAVE, damage: d6,
      effects: [{_id: "effmarker0000000", onSave: false}]})}, [effect(`<p>${words}</p>`)])).effects.flatMap(entry => entry.ruleElements ?? []);
    return rules.some(rule => rule.id === "acted-no-bonus") ? rules : null;
  };
  const capped = (words, system, conditions=[]) => resourceCapsFromRuleElements([{ruleElements: read(words)}], {actorSystem: {resources: system}, conditions});
  const spent = (action, bonus, movement=0) => ({action: {spent: action}, bonus: {spent: bonus}, movement: {spent: movement}});
  const plain = "On its turns, it can take either an action or a Bonus Action, not both, and it can make only one attack.";
  assert.deepEqual([spent(0, 0, 30), spent(1, 0), spent(0, 1)].map(system => capped(plain, system)), [{}, {bonus: 0}, {action: 0}]);
  const poisoned = "While Poisoned, the creature can take either an action or a Bonus Action on its turn, not both, and it can't take Reactions.";
  assert.deepEqual(capped(poisoned, spent(1, 0), ["poisoned"]), {bonus: 0, reaction: 0});
  assert.deepEqual(capped(poisoned, spent(1, 0)), {}, "cured, it is free");
  assertReads(words => read(words)?.map(rule => rule.id) ?? null, {
    reads: [{name: "a link to the rule", text: "It can take either an action or a &amp;Reference[Bonus Action]{Bonus Action} on its turn, not both.",
      expected: ["acted-no-bonus", "bonus-no-action"]}],
    misses: [{name: "both allowed", text: "On its turn it can take either an action or a Bonus Action to end the effect."},
      {name: "a move among them", text: "It can move or take an action on its turn, not both."}]
  });
});

test("a failed save's damage before the next attack's Disadvantage is its Action's, so that sentence is read", () => {
  const next = (failure, damage=d6) => {
    const text = `<p>The target makes a Wisdom saving throw. On a failed save, ${failure} On a successful save, the target takes half as much damage only.</p>`;
    const result = feat("Jinx Token", text, {a: activity("save", {save: SAVE, ...(damage ? {damage} : {}), effects: [{_id: "effmarker0000000", onSave: false}]})},
      [effect("", {name: "Jinxed", duration: {value: 1, units: "turns", expiry: "turnStart"}})]);
    const [jinx] = definitionOf(result).effects;
    return (!jinx.ruleElements.length || result.notes.some(note => note.includes("anything else they say is by hand"))) ? null
      : [jinx.ruleElements.map(rule => rule.id), jinx.duration.expiry, jinx.endsWhen];
  };
  assertReads(next, {
    reads: [{name: "damage first", text: "the target takes 1d6 Psychic damage and has Disadvantage on the next attack roll it makes before the end"
      + " of its next turn.", expected: [["next-attack"], "targetTurnEnd", "attacks"]}],
    misses: [{name: "damage after", text: "the target has Disadvantage on the next attack roll it makes before the end of its next turn and takes"
      + " 1d6 Psychic damage."}]
  });
  // An Action rolling no damage leaves the damage its words name by hand.
  assert.equal(next("the target takes 1d6 Psychic damage and has Disadvantage on the next attack roll it makes before the end of its next"
    + " turn.", null), null, "damage its Action does not roll stays by hand");
});

test("a use whose target gains an AC bonus until a next turn is that Modifier on its target", () => {
  const shield = text => {
    const result = feat("Glowing Ward", `<p>${text}</p>`, {a: activity("utility", {activation: {type: "legendary", value: 2, override: false},
      range: {value: "60", units: "ft", override: false}})});
    const definition = definitionOf(result);
    const [ward] = definition.effects ?? [];
    if ( !ward ) return null;
    return [definition.targeting.type, definition.targeting.eligible?.equals?.path ?? null, definition.range.normal.value, ward.ruleElements[0].data, ward.duration.expiry,
      result.notes.includes("ac bonus: the rest of its text is by hand")];
  };
  const ac = value => ({domains: ["defense.ac"], modifierType: "untyped", value});
  assertReads(shield, {
    reads: [
      {name: "its source's end, whom it reaches", text: "The guardian wraps a glowing ward around itself or another creature it can see within 60"
        + " feet of it. The target gains a +2 bonus to AC until the end of the guardian's next turn.",
      expected: ["single", "seenBySource", 60, ac(2), "sourceTurnEnd", false]},
      {name: "its own start", text: "The target gains a +3 bonus to Armor Class until the start of its next turn.",
        expected: ["single", null, 60, ac(3), "targetTurnStart", false]},
      {name: "another sentence by hand", text: "The target gains a +1 bonus to AC until the end of your next turn. It also glows brightly.",
        expected: ["single", null, 60, ac(1), "sourceTurnEnd", true]},
      {name: "a rule naming a distance by hand", text: "The target gains a +2 bonus to AC until the end of its next turn. Each enemy within 10"
        + " feet of the target has Disadvantage on attack rolls.", expected: ["single", null, 60, ac(2), "targetTurnEnd", true]}
    ],
    misses: [
      {name: "while it stays near", text: "The target gains a +2 bonus to AC while it stays within 30 feet of the guardian."},
      {name: "AC and more", text: "The target gains a +2 bonus to AC and saving throws until the end of the guardian's next turn."}
    ]
  });
});

test("a higher slot's longer duration is read from its text, each row from its level up", () => {
  const upcast = words => `A charm. Using a Higher-Level Spell Slot. ${words}`;
  const lasts = (level, value, units, more={}) => ({level, duration: {value, units}, ...more});
  assertReads(text => slotDurations(text, 1, {value: 1, units: "hours"}), {none: [],
    reads: [
      {name: "a list", text: upcast("Your Concentration can last longer with a spell slot of level 2 (up to 4 hours), 3–4 (up to 8 hours), or 5+ (24 hours)."),
        expected: [lasts(2, 4, "hours"), lasts(3, 8, "hours"), lasts(5, 24, "hours")]},
      {name: "one level", text: upcast("Your Concentration can last longer with a level 9 spell slot (up to 8 hours)."), expected: [lasts(9, 8, "hours")]},
      {name: "days", text: upcast("The duration is longer with a spell slot of level 7 (10 days), 8 (30 days), or 9 (366 days)."),
        expected: [lasts(7, 10, "days"), lasts(8, 30, "days"), lasts(9, 366, "days")]},
      {name: "freed of Concentration", text: upcast("If you cast this spell using a level 4 spell slot, you can maintain Concentration on it for up to 10 minutes."
        + " If you use a level 5+ spell slot, the spell doesn't require Concentration, and the duration becomes 8 hours (level 5–6 slot) or 24 hours"
        + " (level 7–8 slot). If you use a level 9 spell slot, the spell lasts until dispelled."),
      expected: [lasts(4, 10, "minutes"), lasts(5, 8, "hours", {concentration: false}), lasts(7, 24, "hours", {concentration: false}),
        {level: 9, endless: true, concentration: false}]},
      {name: "until dispelled", text: upcast("The spell lasts until dispelled, without requiring Concentration, if cast with a level 4+ spell slot."),
        expected: [{level: 4, endless: true, concentration: false}]},
      {name: "each level above", text: upcast("The duration increases by 1 hour for each spell slot level above 7."),
        expected: [lasts(8, 120, "minutes"), lasts(9, 180, "minutes")]}
    ],
    misses: [
      {name: "more dice", text: upcast("The damage increases by 1d8 for each spell slot level above 1.")},
      {name: "a list outside its higher slots", text: "Its duration is longer with a spell slot of level 7 (10 days)."}
    ]});
});

test("Shocking Grasp and Addle stop Opportunity Attacks until the creature's own next turn", () => {
  for ( const file of ["shocking-grasp", "open-hand-technique-addle"] ) {
    const [effect] = srdItem(file).system.definition.effects;
    assert.deepEqual([effect.slug, effect.duration], ["no-opportunity-attacks", {value: 1, units: "rounds", expiry: "targetTurnStart"}], file);
  }
});
