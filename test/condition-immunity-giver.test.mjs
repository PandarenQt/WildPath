import {test} from "node:test";
import assert from "node:assert/strict";

// Gap-analysis fw-area-wards: a ConditionImmunity limited to some givers (`from`), Hallow's and Magic Circle's ward against
// the chosen types' Charmed and Frightened. Only the globals needed to import the real Actor and ActiveEffect classes.
globalThis.Actor = class {};
globalThis.ActiveEffect = class { get isSuppressed() { return false; } };
globalThis.foundry = {data: {fields: {}, ActiveEffectTypeDataModel: class {}}, utils: {isEmpty: value => Object.keys(value).length === 0}};
const {default: WildPathActor} = await import("../module/documents/actor.mjs");
const {default: WildPathActiveEffect} = await import("../module/documents/active-effect.mjs");
const {collectRuleElementContributions, conditionImmunitiesFromRuleElements} = await import("../module/helpers/rule-elements.mjs");
const {commitConditionEffectMutationPlan} = await import("../module/resolvers/condition-effect-commit-resolver.mjs");
const {immuneOutcomes} = await import("../module/adapters/foundry-v14-chat-card-adapter.mjs");

const FIENDS = {oneOf: {path: "actor.system.details.type", values: ["fiend", "undead"]}};
const WARD = {schemaVersion: 1, id: "ward-conditions", type: "ConditionImmunity", data: {conditions: ["charmed", "frightened"], from: FIENDS}};

const fiend = {documentName: "Actor", id: "fiend", uuid: "Actor.fiend", system: {details: {type: "fiend"}}};
const bard = {documentName: "Actor", id: "bard", uuid: "Actor.bard", system: {details: {type: "humanoid"}}};
globalThis.game = {actors: [fiend, bard], scenes: []};

const effectDoc = data => Object.assign(Object.create(WildPathActiveEffect.prototype),
  {documentName: "ActiveEffect", disabled: false, type: "base", statuses: new Set(), flags: {}, system: {ruleElements: []}, ...data});
const charmedBy = giver => effectDoc({id: `charmed-${giver}`, type: "condition", system: {type: "charmed"},
  flags: {wildpath: {conditionEffect: {conditionId: "charmed", sourceRef: `actor:${giver}`}}}});

/** A creature standing in the ward (its held effect), charmed by `givers`. */
function warded(givers=[]) {
  const effects = [effectDoc({id: "ward", name: "Hallow", system: {ruleElements: [WARD]}}), ...givers.map(charmedBy)];
  const actor = Object.assign(Object.create(WildPathActor.prototype), {id: "ally", uuid: "Actor.ally", name: "Ally", effects, items: [],
    statuses: new Set(), flags: {}, system: {}});
  for ( const effect of effects ) effect.parent = actor;
  actor.allApplicableEffects = () => effects;
  return actor;
}

test("a ConditionImmunity with from is listed apart from the creature's unconditional immunities, and from must be a predicate", () => {
  assert.deepEqual(conditionImmunitiesFromRuleElements([{ruleElements: [WARD]}]), [], "it holds against no giver by itself");
  assert.deepEqual(conditionImmunitiesFromRuleElements([{ruleElements: [WARD]}], {}, {byGiver: true}),
    {conditions: [], giver: [{conditions: ["charmed", "frightened"], from: FIENDS}]});
  for ( const from of [null, "fiend", ["fiend"], {nope: true}] ) {
    assert.equal(collectRuleElementContributions({ruleElements: [{...WARD, data: {...WARD.data, from}}]}).ok, false, JSON.stringify(from));
  }
  assert.equal(collectRuleElementContributions({ruleElements: [{...WARD, data: {...WARD.data, suppressOnly: "yes"}}]}).ok, false);
  assert.equal(collectRuleElementContributions({ruleElements: [{...WARD, data: {conditions: ["charmed"], suppressOnly: true}}]}).ok, false,
    "suppressOnly needs from");
});

test("a suppressOnly immunity lets its giver's condition be given and holds it off (Hallow's 'while in the area')", async () => {
  const actor = warded(["fiend"]);
  actor.effects[0].system.ruleElements = [{...WARD, data: {...WARD.data, suppressOnly: true}}];
  assert.deepEqual(actor.getConditionImmunities(fiend, {giving: true}), [], "not refused as it is given");
  assert.equal(actor.effects[1].isSuppressed, true, "but held off while it holds");
  const result = await commitConditionEffectMutationPlan(actor, {type: "conditionEffect", conditionId: "frightened", levels: 1, sourceRef: "actor:fiend"});
  assert.notEqual(result.action, "immune");
  const view = {targets: [{uuid: "Actor.ally"}]};
  const action = {system: {definition: {effects: [{type: "condition", conditionId: "frightened"}]}}};
  assert.deepEqual(immuneOutcomes(view, action, () => actor, fiend), [], "the card shows it given");
});

test("a giver-limited immunity counts against a giver it holds for: Charmed by a fiend is suppressed, by a bard not", () => {
  const actor = warded(["fiend", "bard"]);
  assert.deepEqual(actor.getConditionImmunities(), [], "with no giver asked about, none");
  assert.deepEqual(actor.getConditionImmunities(fiend), ["charmed", "frightened"]);
  assert.deepEqual(actor.getConditionImmunities(() => bard), []);
  const [, byFiend, byBard] = actor.effects;
  assert.equal(byFiend.isSuppressed, true, "the fiend's charm has no effect while in the ward");
  assert.equal(byBard.isSuppressed, false, "another creature's charm still holds");
});

test("a condition from a giver the ward holds against is not given; the card floats Immune over it", async () => {
  const actor = warded();
  const result = await commitConditionEffectMutationPlan(actor, {type: "conditionEffect", conditionId: "frightened", levels: 1, sourceRef: "actor:fiend"});
  assert.deepEqual([result.ok, result.immune], [true, true]);
  assert.equal(actor.effects.length, 1, "nothing was created");
  const view = {targets: [{uuid: "Actor.ally"}]};
  const action = {system: {definition: {effects: [{type: "condition", conditionId: "frightened"}]}}};
  assert.deepEqual(immuneOutcomes(view, action, () => actor, fiend), [{uuid: "Actor.ally", label: "WILDPATH.CHAT.Outcome.Immune"}]);
  assert.deepEqual(immuneOutcomes(view, action, () => actor, bard), [], "a bard's fear lands");
});
