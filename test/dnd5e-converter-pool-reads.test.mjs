import {test} from "node:test";
import assert from "node:assert/strict";
import {convertItem} from "../scripts/content/dnd5e-to-wildpath.mjs";
import {assertReads} from "./fixtures/converter-reads.mjs";

const {zeroHpFor} = await import("../module/adapters/foundry-v14-zero-hp.mjs");
const {evaluatePredicate} = await import("../module/helpers/predicates.mjs");

// Gap-analysis G2 read-pools: pools a feature spends, keeps its creature up from, or gives back. Synthetic documents in
// dnd5e's shape; all wording is our own.
const SOURCE = {book: "", license: "", rules: "2024"};
let serial = 0;
const activity = (type, data={}) => ({_id: `act${type}${serial++}`.padEnd(16, "0").slice(0, 16), type, sort: 0, name: "",
  activation: {type: "", override: false, condition: ""}, range: {override: false}, target: {override: false, template: {}, affects: {}},
  effects: [], consumption: {targets: [{type: "itemUses", value: "1"}]}, ...data});
const documentOf = (name, text, activities, {type="feat", uses={max: "1", recovery: [{period: "lr", type: "recoverAll"}]}}={}) => ({
  _id: `i${name.replace(/\W/g, "")}`.padEnd(16, "0").slice(0, 16), name, type, effects: [],
  system: {identifier: "", source: SOURCE, type: {value: type === "feat" ? "feat" : "wondrous", subtype: ""}, uses,
    description: {value: `<p>${text}</p>`}, activities: Object.fromEntries(activities.map(entry => [entry._id, entry]))}});
const NAMES = {iSong00000000000: "Song", iMind00000000000: "Mind Dice", iWellspring00000: "Wellspring"};
const converted = document => convertItem(document, {licensed: () => true, names: NAMES});
const rulesOf = document => converted(document).items.flatMap(item => item.system.ruleElements ?? []);
const notesOf = document => converted(document).notes;
const zeroHeal = (formula, data={}) => activity("heal", {activation: {type: "", condition: "If you are reduced to 0 Hit Points"},
  healing: formula ? {custom: {enabled: true, formula}} : {}, ...data});
const KEEP_UP = "When you would fall to 0 Hit Points, you can drop to 1 Hit Point instead and recover some vigor.";

test("a heal used as its creature would drop to 0, its text dropping it to 1 instead, is a drop-to-0 rule paid from its use", () => {
  const zeroHp = document => rulesOf(document).find(rule => rule.data?.event === "health.zero")?.data.zeroHp ?? null;
  const level = {type: "multiply", terms: [{type: "constant", value: 3}, {type: "class-level", class: "paladin"}]};
  assertReads(zeroHp, {
    reads: [
      {name: "its item's use, healing by class level, not if killed outright", text: documentOf("Last Guard",
        "When you are reduced to 0 Hit Points and not killed outright, you can drop to 1 Hit Point instead, and heal by your level.",
        [zeroHeal("3 * @classes.paladin.levels", {activation: {type: "", condition: "When you are reduced to 0 Hit Points"}})]),
      expected: {mode: "set", hitPoints: {type: "add", terms: [{type: "constant", value: 1}, level]}, pool: "last-guard", notOn: ["killed"]}},
      {name: "its activity's own use, half its Hit Point maximum", text: documentOf("Stout Boon", `${KEEP_UP} You also roll dice to heal.`,
        [zeroHeal("floor(@attributes.hp.max / 2)", {name: "Hold On", uses: {max: "1", recovery: [{period: "lr", type: "recoverAll"}]},
          consumption: {targets: [{type: "activityUses", value: "1"}]}}),
        activity("heal", {name: "Roll Dice", activation: {type: "bonus"}, healing: {number: 1, denomination: "10"}})], {uses: {max: "4"}}),
      expected: {mode: "set", pool: "stout-boon-hold-on", hitPoints: {type: "add", terms: [{type: "constant", value: 1}, {type: "divide",
        numerator: {type: "resource-max", resource: "health"}, denominator: {type: "constant", value: 2}, round: "floor"}]}}},
      {name: "no healing: 1 Hit Point", text: documentOf("Stubborn", KEEP_UP, [zeroHeal("")]),
        expected: {mode: "set", hitPoints: 1, pool: "stubborn"}}
    ],
    misses: [
      {name: "a text keeping it at 0", text: documentOf("Grim Ward", "When you would fall to 0 Hit Points, you heal a little.",
        [zeroHeal("5")])},
      {name: "a heal used another time", text: documentOf("Rally", KEEP_UP, [zeroHeal("5", {activation: {type: "", condition: "When you finish a rest"}})])},
      {name: "no use spent", text: documentOf("Endless", KEEP_UP, [zeroHeal("5", {consumption: {targets: []}})], {uses: {max: ""}})},
      {name: "healing it cannot read", text: documentOf("Odd Ward", KEEP_UP, [zeroHeal("@attributes.hp.temp")])},
      // zeroHpFor rolls nothing, so dice would leave it at 1 Hit Point with the roll lost.
      {name: "healing rolling dice", text: documentOf("Dice Ward", KEEP_UP, [zeroHeal("", {healing: {number: 1, denomination: "10"}})])},
      {name: "a custom formula rolling dice", text: documentOf("Dice Ward", KEEP_UP, [zeroHeal("1d10 + 2")])}
    ]
  });
  // Its own pool rides beside the rule, and neither is noted as passive.
  const boon = documentOf("Stout Boon", KEEP_UP, [zeroHeal("floor(@attributes.hp.max / 2)", {name: "Hold On",
    uses: {max: "1", recovery: [{period: "lr", type: "recoverAll"}]}, consumption: {targets: [{type: "activityUses", value: "1"}]}})]);
  assert.ok(rulesOf(boon).some(rule => (rule.type === "GrantResource") && (rule.data.resourceId === "stout-boon-hold-on")));
  assert.deepEqual(notesOf(boon), []);
});

test("the drop-to-0 rule's healing reads its creature's Hit Point maximum where it is worked out", () => {
  const document = documentOf("Stout Boon", KEEP_UP, [zeroHeal("floor(@attributes.hp.max / 2)", {name: "Hold On",
    uses: {max: "1", recovery: [{period: "lr", type: "recoverAll"}]}, consumption: {targets: [{type: "activityUses", value: "1"}]}})]);
  const actor = {uuid: "Actor.hero", items: [{name: "Stout Boon", system: {ruleElements: rulesOf(document)}}], effects: []};
  const system = (value) => ({resources: {health: {value: 0, max: 31}}, pools: [{id: "stout-boon-hold-on", value, max: 1}]});
  const rule = zeroHpFor(actor, system(1));
  assert.equal(rule.mode, "set");
  assert.equal(rule.hitPoints, 16, "1 and half of 31, rounded down");
  assert.deepEqual(rule.payment.plan.payments.map(entry => [entry.resourceId, entry.from, entry.to]), [["stout-boon-hold-on", 1, 0]]);
  assert.equal(zeroHpFor(actor, system(0)), null, "spent already");
});

test("a heal as its turn starts at 0 Hit Points somewhere is a turn Trigger there, paid from its use", () => {
  const turnHeal = document => rulesOf(document).find(rule => rule.data?.event === "turn.started")?.data ?? null;
  const heal = (condition, data={}) => activity("heal", {name: "Revive", activation: {type: "", condition}, healing: {number: 1, denomination: "4"},
    uses: {max: "1", recovery: [{period: "dawn", type: "recoverAll"}]}, consumption: {targets: [{type: "activityUses", value: "1"}]}, ...data});
  const gear = (condition, data) => documentOf("Diver Mail", "Worn armor that revives a fallen diver.", [heal(condition, data)],
    {type: "equipment", uses: {max: ""}});
  const action = {schemaVersion: 1, id: "action:srd-diver-mail-revive", costs: {allOf: [{capability: "diver-mail-revive", amount: 1}]},
    range: {type: "self"}, targeting: {type: "self"}, healing: [{id: "healing-1", expression: {type: "dice", number: 1, faces: 4}, healingType: "healing"}],
    label: "Revive"};
  // A corpse also sits at 0 Hit Points: the heal is for a dying creature only.
  const atZero = [{equals: {path: "actor.system.resources.health.value", value: 0}}, {not: {hasCondition: "dead"}}];
  const unspent = {not: {poolEmpty: "diver-mail-revive"}};
  assertReads(turnHeal, {
    reads: [
      {name: "underwater", text: gear("you start your turn underwater with 0 Hit Points"), expected: {kind: "automation", event: "turn.started",
        predicate: {all: [{equals: {path: "environment.water", value: true}}, ...atZero, unspent]}, action}},
      {name: "anywhere", text: gear("it starts its turn with 0 Hit Points"), expected: {kind: "automation", event: "turn.started",
        predicate: {all: [...atZero, unspent]}, action}}
    ],
    misses: [
      {name: "a turn start above 0", text: gear("you start your turn underwater")},
      {name: "not a heal", text: gear("you start your turn underwater with 0 Hit Points", {type: "utility"})}
    ]
  });
  assert.ok(rulesOf(gear("you start your turn underwater with 0 Hit Points")).some(rule => rule.data?.resourceId === "diver-mail-revive"),
    "its own pool rides beside it");
  // A dying creature underwater is healed; a dead one is not.
  const predicate = turnHeal(gear("you start your turn underwater with 0 Hit Points")).predicate;
  const at = conditions => evaluatePredicate(predicate, {conditions, environment: {water: true}, actor: {system: {resources: {health: {value: 0}},
    pools: [{id: "diver-mail-revive", value: 1, max: 1}]}}}).ok;
  assert.equal(at(["unconscious"]), true);
  assert.equal(at(["unconscious", "dead"]), false);
  // What its heal leaves by hand is noted, not dropped.
  assert.ok(notesOf(gear("you start your turn underwater with 0 Hit Points", {healing: {number: 1, denomination: "4", bonus: "@unreadable"}}))
    .some(note => note.includes("\"@unreadable\" not converted")));
});

test("dnd5e's passive helper spending its item's own pool by hand is no gap beside the Actions that use that pool", () => {
  const helper = (data={}) => activity("utility", {name: "Spend a Point", ...data});
  const strike = activity("utility", {name: "Burst", activation: {type: "bonus"}, effects: [{_id: "e"}]});
  const restore = activity("utility", {name: "Refill", activation: {type: "bonus"}, consumption: {targets: [{type: "itemUses", value: "-1",
    target: "Compendium.x.Item.iWellspring00000"}]}});
  // Whether the helper is left noted as a passive use (narrative or not).
  const passiveNote = document => (notesOf(document).some(note => note.startsWith("\"Spend a Point\" is passive or triggered")) ? "noted" : null);
  assertReads(passiveNote, {
    reads: [
      {name: "a helper alone is a passive use", text: documentOf("Wellspring", "Points you spend on powers.", [helper()], {uses: {max: "4"}}),
        expected: "noted"},
      {name: "a helper with an effect is not one", text: documentOf("Wellspring", "Points you spend on powers.",
        [helper({effects: [{_id: "e"}]}), strike], {uses: {max: "4"}}),
      expected: "noted"},
      {name: "a helper spending two is not one", text: documentOf("Wellspring", "Points you spend on powers.",
        [helper({consumption: {targets: [{type: "itemUses", value: "1"}, {type: "itemUses", value: "1", target: "Compendium.x.Item.other"}]}}), strike],
        {uses: {max: "4"}}),
      expected: "noted"},
      {name: "a special use its text describes is not one", text: documentOf("Wellspring", "Points you spend on powers or sow.",
        [helper({activation: {type: "special", condition: "Object interaction"}}), strike], {uses: {max: "4"}}),
      expected: "noted"}
    ],
    misses: [
      {name: "beside an Action spending it", text: documentOf("Wellspring", "Points you spend on powers.", [helper(), strike], {uses: {max: "4"}})},
      {name: "beside an Action giving it back", text: documentOf("Wellspring", "Points you spend on powers.", [helper(), restore], {uses: {max: "4"}})}
    ]
  });
});

test("a use whose only rule is giving back another feature's uses is a narrative use, not a gap", () => {
  const manualNote = document => notesOf(document).find(note => note.startsWith("not automated")) ?? null;
  const give = (data={}) => activity("utility", {name: "", activation: {type: "action"}, consumption: {targets: [{type: "itemUses", value: "-1",
    target: "Compendium.x.Item.iSong00000000000"}]}, ...data});
  const NARRATIVE = "not automated (utility, narrative): using it spends its cost; its description says the rest";
  const USED = "not automated (utility): using it spends its cost; its description says the rest";
  const drum = (entry, text="Beat it to regain one use of your song, and gain a +1 bonus to spell attack rolls.") =>
    documentOf("Beat Drum", text, [entry], {type: "equipment", uses: {max: "1", recovery: [{period: "dawn", type: "recoverAll"}]}});
  // A restore into another feature's pool, the item's own use beside it: the restore is all it does.
  assert.deepEqual(converted(drum(give())).items.find(item => item.type === "action").system.definition.restores,
    [{resourceId: "song", amount: 1, refuseWhenFull: true}]);
  assertReads(manualNote, {
    reads: [
      {name: "another feature's use given back", text: drum(give()), expected: NARRATIVE},
      {name: "a die given back, in a feature", text: documentOf("Second Wind of Mind", "Regain one expended mind die, once per rest.",
        [give({activation: {type: "bonus"}, consumption: {targets: [{type: "itemUses", value: "-1", target: "Compendium.x.Item.iMind00000000000"}]}})]),
      expected: NARRATIVE},
      {name: "with an effect, the effect is more than the restore", text: drum(give({effects: [{_id: "e"}]})), expected: USED},
      {name: "a spell slot given back stays used", text: drum(give({consumption: {targets: [{type: "spellSlots", value: "-1", target: "1"}]}})),
        expected: USED}
    ],
    misses: [
      {name: "nothing manual", text: drum(activity("heal", {activation: {type: "action"}, healing: {number: 1, denomination: "4"}}))}
    ]
  });
});

test("a starting count dnd5e rolls with a use of its own is its pool's rolled start (gap read-starting)", () => {
  // The start its pool's GrantResource carries, and whether the count roll stayed a use or a note of its own.
  const startOf = document => {
    const result = converted(document);
    const counted = result.items.some(item => item.name.includes("Count")) || result.notes.some(note => note.includes("Count"));
    return counted ? null : (result.items.flatMap(item => item.system.ruleElements ?? [])
      .find(rule => rule.type === "GrantResource")?.data.current ?? null);
  };
  const count = (value, data={}) => activity("utility", {name: "Count Them", uses: {max: "1", spent: 0, recovery: []},
    consumption: {targets: [{type: "itemUses", value, target: ""}, {type: "activityUses", value: "1"}]}, ...data});
  const use = activity("utility", {name: "Use One", activation: {type: "action"}, effects: [{_id: "e"}]});
  const pouch = (value, uses, data) => documentOf("Seed Pouch", "A pouch of seeds; how many it holds is rolled when found.",
    [count(value, data), use], {type: "equipment", uses});
  const dice = (number, faces) => ({type: "dice", number, faces});
  const less = (max, spent) => ({type: "subtract", terms: [{type: "constant", value: max}, spent]});
  const minusOne = faces => ({type: "subtract", terms: [dice(1, faces), {type: "constant", value: 1}]});
  const emptied = {max: "12", spent: 12, recovery: []};
  const fresh = max => ({max, spent: 0, recovery: []});
  assertReads(startOf, {
    reads: [
      // Bag of Beans' shape: its uses start spent and a one-use passive count gives back 3d4.
      {name: "dice given back into an emptied pool", text: pouch("-3d4", emptied), expected: dice(3, 4)},
      // Dust of Dryness' and Keoghtom's Ointment's shape: fresh uses never regained, a bare count spending dice of them.
      {name: "1d6 - 1 spent of ten fresh uses", text: pouch("1d6 - 1", fresh("10")), expected: less(10, minusOne(6))},
      {name: "1d4 - 1 spent of five fresh uses", text: pouch("1d4 - 1", fresh("5")), expected: less(5, minusOne(4))}
    ],
    misses: [
      {name: "a flat give-back", text: pouch("-3", emptied)},
      {name: "dice spent from an emptied pool", text: pouch("3d4", emptied)},
      {name: "regained uses", text: pouch("1d6 - 1", {max: "10", spent: 0, recovery: [{period: "dawn", type: "recoverAll"}]})},
      {name: "a count doing more", text: pouch("1d6 - 1", fresh("10"), {effects: [{_id: "e"}]})},
      {name: "an activated give-back", text: pouch("-3d4", emptied, {activation: {type: "action"}})}
    ]
  });
});
