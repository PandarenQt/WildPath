import {test} from "node:test";
import assert from "node:assert/strict";
import {convertItem} from "../scripts/content/dnd5e-to-wildpath.mjs";
import {validateActionDefinition} from "../module/helpers/action-definitions.mjs";
import {discoverActionConfigurationChoices, resolveActionConfiguration} from "../module/helpers/action-configuration.mjs";
import {createAutomationEvent, createTriggerDefinition, evaluateTrigger} from "../module/helpers/automation-events.mjs";
import {actionTags} from "../module/helpers/rule-elements.mjs";
import {planStagedActionResolution} from "../module/resolvers/action-pipeline-resolver.mjs";
import {RESOLUTION_STATE_STATUS} from "../module/helpers/resolution-state.mjs";
import {assertReads} from "./fixtures/converter-reads.mjs";

// Leftover cast-trigger-bounds: a cast its rider names by spell (Inspiring Smite), a slot bounded by the cast's level
// (Expert Divination), and the `heals` tag of an Action restoring Hit Points (Starry Form's Chalice). Book rows are read
// from synthetic documents in dnd5e's shape; all wording is our own.
const BOOK = {book: "", license: "", rules: "2024"};
const options = {licensed: () => true};
const activity = (type, data={}) => ({_id: `act${type}`.padEnd(16, "0").slice(0, 16), type, sort: 0,
  activation: {type: "special", override: false}, range: {value: "30", units: "ft", override: false},
  target: {override: false, template: {}, affects: {type: "creature", count: "1"}}, effects: [], consumption: {targets: []}, ...data});
const feat = (text, activities={}, name="Test Rider") => ({_id: "testCastBound001", name, type: "feat", effects: [],
  system: {source: BOOK, identifier: "test-rider", type: {value: "class"}, description: {value: `<p>${text}</p>`}, activities}});
const castRules = document => convertItem(document, options).items.flatMap(item => item.system.ruleElements ?? [])
  .filter(rule => ["action.cast", "action.completed"].includes(rule.data?.event) && rule.id.startsWith("after-cast"));
const share = activity("heal", {healing: {number: 2, denomination: "8", bonus: "", types: ["temphp"], custom: {enabled: false},
  scaling: {mode: ""}}});

const SMITE = "Immediately after you cast Divine Smite, you can spend a use of Channel Divinity to hand out Temporary Hit Points "
  + "equal to 2d8 plus your Paladin level, divided among creatures of your choice within 30 feet of yourself, which can include you.";

test("castTrigger answers a spell its text names, on every creature around it for healing its user divides", () => {
  // Its event, match, Emanation and whether its healing is divided; null with no rider.
  const read = text => {
    const [rule] = castRules(feat(text, {h: share}));
    return rule ? {event: rule.data.event, match: rule.data.match, around: rule.data.around,
      divided: rule.data.action.healing.every(entry => entry.divided)} : null;
  };
  assertReads(read, {
    reads: [
      {name: "named, including its user", text: SMITE, expected: {event: "action.completed", match: {tagsAll: ["cast", "spell:divine-smite"]},
        around: {radius: 30, affects: "others", includeSelf: true}, divided: true}},
      {name: "a dnd5e link, \"when\", not its user", text: "When you cast @UUID[Compendium.dnd5e.spells.Item.abcdefabcdef0000]{Hunter's Mark}, "
        + "you can split 2d8 Temporary Hit Points, divided among creatures of your choice within 20 feet of you.",
      expected: {event: "action.cast", match: {tagsAll: ["cast", "spell:hunters-mark"]}, around: {radius: 20, affects: "others"}, divided: true}}],
    misses: [
      {name: "no spell named", text: SMITE.replace("cast Divine Smite", "cast a spell")},
      {name: "not divided: each creature heals", text: "Immediately after you cast Divine Smite, creatures of your choice within 30 feet "
        + "of yourself each gain 2d8 Temporary Hit Points."}]});
  const [rule] = castRules(feat(SMITE, {h: share}));
  assert.deepEqual(validateActionDefinition(rule.data.action).errors, []);
  assert.equal(rule.data.action.targetChoice, undefined, "no single pick");
  assert.ok(rule.data.action.configuration.some(choice => choice.id === "use"), "asked: \"you can\"");
});

test("a named cast's Trigger matches that spell's completed cast and refuses another spell's", () => {
  const [rule] = castRules(feat(SMITE, {h: share}));
  const trigger = createTriggerDefinition({id: "inspiring", event: rule.data.event, match: rule.data.match});
  const cast = spell => evaluateTrigger(trigger, createAutomationEvent({type: "action.completed", actorId: "paladin",
    tags: ["spell", "cast", `spell:${spell}`]})).ok;
  assert.equal(cast("divine-smite"), true);
  assert.equal(cast("searing-smite"), false);
});

const DIVINATION = "When you cast a Divination spell using a level 2+ spell slot, you can regain one expended spell slot. The slot you "
  + "regain must be of a level lower than the slot you expended and can't be higher than level 5.";

test("a slot regained on a cast is a select-one bounded by the cast's level less 1 (lowerSlotCast)", () => {
  // Its match, floor predicate, most option and whether it is asked; null with no Trigger.
  const read = text => {
    const rule = castRules(feat(text)).find(entry => entry.id.endsWith("-slot"));
    if ( !rule ) return null;
    const choice = rule.data.action.configuration.find(entry => entry.id === "slot-level");
    return {match: rule.data.match, predicate: rule.data.predicate, most: choice.options.at(-1).value, maxValue: choice.maxValue,
      asked: rule.data.action.configuration.some(entry => entry.id === "use")};
  };
  const maxValue = {type: "subtract", terms: [{type: "context", path: "event.data.castLevel"}, {type: "constant", value: 1}]};
  const floor2 = {all: [{atLeast: {path: "event.data.castLevel", value: 2}}]};
  assertReads(read, {
    reads: [
      {name: "2024 wording", text: DIVINATION, expected: {match: {tagsAll: ["cast", "slot"], tagsAny: ["school:divination"], notTagsAny: ["countered"]},
        predicate: floor2, most: 5, maxValue, asked: true}},
      {name: "2014 wording, not asked", text: "When you cast a divination spell of 3rd level or higher using a spell slot, you regain one "
        + "expended spell slot. The slot you regain must be of a level lower than the spell you cast and can't be higher than 4th level.",
      expected: {match: {tagsAll: ["cast", "slot"], tagsAny: ["school:divination"], notTagsAny: ["countered"]},
        predicate: {all: [{atLeast: {path: "event.data.castLevel", value: 3}}]}, most: 4, maxValue, asked: false}}],
    misses: [
      {name: "no bound on the slot", text: "When you cast a Divination spell, you can regain one expended spell slot."},
      {name: "no cast it answers", text: "You can regain one expended spell slot. The slot you regain must be of a level lower than the "
        + "slot you expended and can't be higher than level 5."}]});
  const rule = castRules(feat(DIVINATION, {u: activity("utility", {target: {override: false, template: {}, affects: {}}})})).at(0);
  assert.deepEqual(validateActionDefinition(rule.data.action).errors, []);
  assert.ok(!convertItem(feat(DIVINATION, {u: activity("utility")}), options).notes.some(note => note.includes("passive or triggered")),
    "its passive utility is that rule");
});

test("a slot regained on a cast is not regained when the cast was countered: no slot was expended", () => {
  const rule = castRules(feat(DIVINATION)).at(0);
  const trigger = createTriggerDefinition({id: "expert", event: rule.data.event, match: rule.data.match});
  const cast = tags => evaluateTrigger(trigger, createAutomationEvent({type: "action.cast", actorId: "wizard",
    tags: ["spell", "cast", "slot", "school:divination", ...tags]})).ok;
  assert.equal(cast([]), true);
  assert.equal(cast(["countered"]), false);
});

test("divided healing around its user keeps the Bloodied creatures its text limits it to", () => {
  const [rule] = castRules(feat(SMITE.replace("divided among creatures", "divided among Bloodied creatures"), {h: share}));
  assert.deepEqual(rule.data.action.targeting, {type: "multiple", eligible: {bloodied: true}});
  assert.deepEqual(validateActionDefinition(rule.data.action).errors, []);
  assert.equal(castRules(feat(SMITE, {h: share}))[0].data.action.targeting, undefined, "no limit: every creature around");
});

/** Expert Divination's slot choice as lowerSlotCast writes it, at most level 5. */
const slotDefinition = () => castRules(feat(DIVINATION)).at(0).data.action;

test("a choice's maxValue offers only options at or below it, worked out from the event; none without one", () => {
  const offered = context => discoverActionConfigurationChoices({definition: slotDefinition(), context}).requests
    .find(request => request.id === "slot-level").options.map(option => option.value);
  assert.deepEqual(offered({event: {data: {castLevel: 3}}}), [1, 2], "below a 3rd-level slot");
  assert.deepEqual(offered({event: {data: {castLevel: 9}}}), [1, 2, 3, 4, 5], "its own most still holds");
  assert.deepEqual(offered({}), [], "no event to read: nothing, never everything");
  const pick = (level, castLevel) => resolveActionConfiguration({definition: slotDefinition(), context: {event: {data: {castLevel}}},
    choices: {"slot-level": `level-${level}`, use: "use"}});
  assert.equal(pick(3, 3).ok, false, "the expended slot's own level is refused");
  const kept = pick(2, 3);
  assert.equal(kept.ok, true, JSON.stringify(kept.errors));
  assert.deepEqual(kept.configuration.effectiveDefinition.restores, [{resourceId: "spell-slot.2", amount: 1}]);
  const plain = {...slotDefinition(), configuration: slotDefinition().configuration.map(({maxValue: _bound, ...choice}) => choice)};
  assert.equal(discoverActionConfigurationChoices({definition: plain}).requests[0].options.length, 5, "without the key, every option");
});

test("actionTags gives heals for an Action restoring Hit Points, never for Temporary Hit Points alone", () => {
  const healing = (healingType="healing") => ({schemaVersion: 1, id: "action:mend", label: "Mend", costs: {allOf: []},
    healing: [{id: "h", healingType, expression: {type: "constant", value: 4}}]});
  assert.ok(actionTags(healing()).includes("heals"));
  assert.ok(!actionTags(healing("temporary")).includes("heals"));
  assert.ok(!actionTags({schemaVersion: 1, id: "action:strike", costs: {allOf: []}}).includes("heals"));
});

test("the configuration stage reads its source event for a choice's maxValue: an after-cast slot offers only lower levels", () => {
  const plan = sourceEvent => planStagedActionResolution({id: `resolution:expert-${sourceEvent?.data?.castLevel ?? "none"}`,
    actorSystem: {resources: {action: {value: 1, max: 1}}, pools: []},
    action: {id: "action:expert", type: "action", name: "Expert", system: {definition: slotDefinition()}},
    source: {actorId: "actor-source"}, ...(sourceEvent ? {sourceEvent} : {})});
  const offered = sourceEvent => plan(sourceEvent).state.pendingRequests[0].payload.requests
    .find(request => request.id === "slot-level").options.map(option => option.value);
  assert.equal(plan({type: "action.completed", data: {castLevel: 4}}).state.status, RESOLUTION_STATE_STATUS.AWAITING_CONFIGURATION);
  assert.deepEqual(offered({type: "action.completed", data: {castLevel: 4}}), [1, 2, 3]);
  assert.deepEqual(offered(null), [], "used with no cast to answer: no slot");
});
