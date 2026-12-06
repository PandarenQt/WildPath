import {test} from "node:test";
import assert from "node:assert/strict";
import {convertItem, turnAuraSight} from "../scripts/content/dnd5e-to-wildpath.mjs";
import {assertReads} from "./fixtures/converter-reads.mjs";

// Gap-analysis F3 (read-sees-source): a turn aura reaching only a creature that sees its creature, or one its creature
// sees, or of a kind it names. Synthetic documents in dnd5e 6.x's shape; the wording is our own.
const SRD = {license: "CC-BY-4.0", rules: "2024", book: ""};
const SEES = {equals: {path: "seesSource", value: true}};
const SEEN = {equals: {path: "seenBySource", value: true}};
const aura = (text, special) => ({_id: "testTurnSight001", name: "Gaze Aura", type: "feat", effects: [{_id: "afraid", name: "Frightened",
  statuses: ["frightened"], duration: {value: 1, units: "turns", expiry: "turnStart"}}], system: {source: SRD,
  description: {value: `<p>${text}</p>`}, activities: {a: {_id: "actsave", type: "save", sort: 0,
    activation: {type: "", override: false}, range: {value: "20", units: "ft", override: false},
    target: {override: false, template: {type: ""}, affects: {type: "creature", ...(special ? {special} : {})}}, consumption: {targets: []},
    save: {ability: ["wis"], dc: {calculation: "", formula: "12"}}, damage: {parts: []}, effects: [{_id: "afraid", onSave: false}]}}}});
const converted = (text, special) => convertItem(aura(text, special)).items[0];

test("a turn aura's sight is who sees whom: the creature its creature, or its creature the creature", () => {
  assertReads(turnAuraSight, {reads: [
    {text: "any creature that starts its turn within 20 feet of the gorgon and can see the gorgon", expected: SEES},
    {text: "each creature that can see it and starts its turn within 20 feet", expected: SEES},
    {text: "When a creature starts its turn within 20 feet of the totem, the totem can strike it if the totem can see it.", expected: SEEN},
    {name: "a lookup read as it", text: "When a creature the it can see starts its turn within 20 feet of the it", expected: SEEN},
    {name: "the creature's sight, not its creature's", text: "Any creature that starts its turn within 20 feet of the gorgon must "
      + "make a DC 12 Constitution saving throw if the creature can see the gorgon.", expected: SEES},
    {name: "both sights", text: "When a creature that can see the gorgon's eyes starts its turn within 20 feet of the gorgon, the "
      + "gorgon can force it to make a DC 12 Constitution saving throw if the gorgon isn't incapacitated and can see the creature.",
    expected: {all: [SEES, SEEN]}}],
  misses: [{text: "When a creature starts its turn within 20 feet of the totem, the totem can strike it."},
    {text: "any creature you can see that starts its turn within 20 feet"},
    {text: "any creature that starts its turn within 20 feet, if the target can see"},
    {name: "its own sight of anyone (leftover read-around-book)", text: "The blob hums while it can see any creature. Each creature "
      + "that starts its turn within 20 feet of the blob must make a DC 12 Wisdom saving throw."}]});
});

test("a 2014 turn aura's hearing is not Deafened, and its creature's own sight of anyone is left by hand", () => {
  const read = text => {
    const item = converted(text);
    const [rule] = item.system.ruleElements;
    return {eligible: rule.data.action.targeting?.eligible ?? null, predicate: rule.data.predicate ?? null,
      notes: (item.flags?.wildpath?.conversion?.notes ?? []).filter(note => note.startsWith("trigger:"))};
  };
  assertReads(read, {reads: [
    {text: "The blob hums while it can see any creature and isn't incapacitated. Each creature that starts its turn within 20 feet of "
      + "the blob and can hear the humming must make a DC 12 Wisdom saving throw.",
    expected: {eligible: {missingCondition: "deafened"}, predicate: {missingCondition: "incapacitated"}, notes: ['trigger: "can see" is by hand']}},
    {text: "Each creature that starts its turn within 20 feet of the blob and can see the blob and can hear it must make a DC 12 "
      + "Wisdom saving throw.", expected: {eligible: {all: [SEES, {missingCondition: "deafened"}]}, predicate: null, notes: []}}],
  misses: [{text: "Each creature that starts its turn within 20 feet of the blob must make a DC 12 Wisdom saving throw. It can hear "
    + "nothing."}],
  none: {eligible: null, predicate: null, notes: []}});
});

test("a turn aura's sight and named kinds are its Action's targeting.eligible, and no note is left for them", () => {
  const read = text => {
    const item = converted(text);
    const [rule] = item.system.ruleElements;
    return {eligible: rule.data.action.targeting?.eligible ?? null,
      notes: (item.flags?.wildpath?.conversion?.notes ?? []).filter(note => note.startsWith("trigger:"))};
  };
  const kinds = {oneOf: {path: "actor.system.details.type", values: ["beast", "humanoid"]}};
  assertReads(read, {reads: [
    {text: "Wisdom Saving Throw: DC 12, any Beast or Humanoid that starts its turn within 20 feet of the gorgon and can see the gorgon.",
      expected: {eligible: {all: [SEES, kinds]}, notes: []}},
    {text: "When a creature starts its turn within 20 feet of the totem, the totem can strike it if the totem can see it.",
      expected: {eligible: SEEN, notes: []}},
    {name: "both sights, neither left by hand", text: "When a creature that can see the gorgon's eyes starts its turn within 20 feet "
      + "of the gorgon, the gorgon can force it to make a DC 12 Wisdom saving throw if the gorgon can see the creature.",
    expected: {eligible: {all: [SEES, SEEN]}, notes: []}},
    {text: "Wisdom Saving Throw: DC 12, any Fiend that starts its turn within 20 feet of the gorgon.",
      expected: {eligible: {equals: {path: "actor.system.details.type", value: "fiend"}}, notes: []}},
    {name: "a disguise its sight does not see through", text: "Wisdom Saving Throw: DC 12, any creature that starts its turn within 20 "
      + "feet of the gorgon and can see the gorgon's true form.", expected: {eligible: SEES, notes: ['trigger: "true form" is by hand']}}],
  misses: [{text: "Wisdom Saving Throw: DC 12, any creature that starts its turn within 20 feet of the gorgon."}],
  none: {eligible: null, notes: []}});
  // The kinds a 2024 stat block's lookup names, kept on its activity (dnd5e's affects.special); a bare lookup names none.
  const lookup = special => converted("Wisdom Saving Throw: DC 12, any [[lookup @target.affects.special activity=x]] that starts its "
    + "turn within 20 feet of the gorgon and can see the gorgon.", special).system.ruleElements[0].data.action.targeting.eligible;
  assert.deepEqual(lookup("Beast or Humanoid"), {all: [SEES, kinds]});
  assert.deepEqual(lookup(undefined), SEES);
  // A sight it cannot place (its summoner's) stays by hand, reaching every creature there.
  assert.deepEqual(read("Wisdom Saving Throw: DC 12, any creature you can see that starts its turn within 20 feet of the gorgon."),
    {eligible: null, notes: ['trigger: "can see" is by hand']});
});
