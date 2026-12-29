import {test} from "node:test";
import assert from "node:assert/strict";
import {sanitizeResolutionResultForTransport, projectPendingRequestPayloadForChooser, projectResolutionResultForDisclosure} from "../module/helpers/multiplayer-authority.mjs";
import {DISCLOSURE_CLASSIFICATIONS} from "../module/helpers/multiplayer-disclosure.mjs";
import {actionDefinitionToResolverInput, damageCauses, validateActionDefinition} from "../module/helpers/action-definitions.mjs";
import {builderGaps, builderToDefinition, definitionToBuilder} from "../module/helpers/action-builder.mjs";
import {createPromptViewModel} from "../module/helpers/prompt-view-models.mjs";
import {createResolutionCardViewModel, CHAT_OUTCOME_KEYS} from "../module/helpers/chat-card-view-model.mjs";
import {oddsView} from "../module/helpers/action-bar-context.mjs";
import {rollModesFromRuleElements, rollOutcomesFromRuleElements} from "../module/helpers/rule-elements.mjs";
import {bestSaveAbility, endEffectsWhenSaved, resolvedTests} from "../module/resolvers/foundry-multiplayer-runtime.mjs";
import {fortitudeBlast, plannedWithConditions, runtimeStatistic} from "./fixtures/action-runtime.mjs";
import {rollReply} from "./fixtures/roll-reply.mjs";

/** A wave each creature stands against with a check in a save's place (`save.check`). */
const wave = (check=["athletics", "acrobatics"], extra={}) => {
  const blast = fortitudeBlast("might");
  return {...blast, id: "action:made-up-wave", label: "Wave", save: {check, dc: {value: 13}},
    damage: [{...blast.damage[0], saveOutcomePolicy: {success: "none", failure: "full"}}], ...extra};
};
const rule = (type, domains, data) => ({schemaVersion: 1, id: `${type}-${domains}`, type, data: {domains: [domains], ...data}});
/** A target whose own rules are `rules`, with Legendary Resistance used without asking. */
const withRules = rules => actor => {
  actor.getRollModes = (domains, options) => rollModesFromRuleElements([{ruleElements: rules}], {domains, ...options});
  actor.getRollOutcomes = (domains, options) => rollOutcomesFromRuleElements([{ruleElements: rules}], {domains, ...options});
  actor.system.pools = [{id: "legendary-resistance", label: "Legendary Resistance", value: 3, max: 3}];
  actor.flags = {wildpath: {commonPolicies: {"legendary-resistance": "always"}}};
};
const statistics = {"check.acrobatics": runtimeStatistic("check.acrobatics", 5), "save.might": runtimeStatistic("save.might", 9), save: runtimeStatistic("save", 9)};

test("each target rolls an ability check in a save's place: the likelier of its skills, asked of its own controller, failing the DC as a save does", async () => {
  const {state} = await plannedWithConditions(wave(), {targetStatistics: statistics});
  const [request] = state.pendingRequests;
  const roll = request.payload.rollRequest;
  assert.deepEqual([request.payload.rollKind, roll.type, roll.metadata.skill, roll.metadata.rollKind, roll.expected.modifierTotal, request.authority.kind],
    ["save", "skill-check", "acrobatics", "check", 5, "target-controller"]);
  const sent = projectPendingRequestPayloadForChooser(request.type, request.payload);
  const {title, titleData} = createPromptViewModel({...request, payload: sent});
  assert.deepEqual([title, titleData.ability, titleData.cause], ["WILDPATH.PROMPT.Title.CheckAgainst", "WILDPATH.SKILLS.Acrobatics", "Wave"]);

  const failed = rollReply(state, 7, 12).state;
  assert.equal(failed.results.damageResolution.results[0].total, 4);
  const [told] = resolvedTests(failed);
  assert.deepEqual([told.test, told.data.ability, told.data.skill, told.data.success], ["check", "agility", "acrobatics", false]);
  assert.equal(failed.mutationPlans.some(plan => plan.payerRef), false, "no Legendary Resistance");
  const raised = failed.results.actionResult.steps.flatMap(step => step.events ?? []).map(event => event.type);
  assert.deepEqual(raised.filter(type => /save/i.test(type)), [], "no save was made");

  const result = sanitizeResolutionResultForTransport({state: failed});
  const shown = projectResolutionResultForDisclosure(result, DISCLOSURE_CLASSIFICATIONS.BROADCAST_SAFE);
  assert.equal(createResolutionCardViewModel(shown).targets[0].save.label, CHAT_OUTCOME_KEYS.checkFailure);
  assert.equal(rollReply(state, 8, 13).state.results.damageResolution?.results?.[0]?.total ?? 0, 0, "it meets the DC");
});

test("what is meant for saves stays out of a target's check, and what is meant for checks counts", async () => {
  const saves = [rule("RollMode", "save", {mode: "advantage"}), rule("RollOutcome", "save", {outcome: "automatic-success"}), rule("RollOutcome", "save", {outcome: "evasion"})];
  const roll = async (rules, definition=wave(["might"])) => (await plannedWithConditions(definition, {prepareTarget: withRules(rules), targetStatistics: statistics})).state;
  const plain = await roll(saves);
  assert.deepEqual([plain.pendingRequests[0].payload.rollRequest.rollMode, plain.pendingRequests[0].payload.rollRequest.expected.modifierTotal, plain.pendingRequests[0].payload.rollRequest.type],
    ["normal", 0, "ability-check"], "neither its save bonus, Advantage nor success");
  assert.equal(rollReply(plain, 5).state.results.damageResolution.results[0].total, 4, "nor its Evasion or Legendary Resistance");
  const checks = await roll([rule("RollMode", "check.might", {mode: "disadvantage"})]);
  assert.equal(checks.pendingRequests[0].payload.rollRequest.rollMode, "disadvantage");
  const lost = await roll([rule("RollOutcome", "check", {outcome: "automatic-failure"})]);
  assert.deepEqual([lost.pendingRequests.length, lost.results.saveResolution.failures.length], [0, 1]);
  // Cover adds to an Agility save, never to an Agility check; Heightened and Careful are for saves.
  assert.equal((await roll([], wave(["agility"], {save: {check: ["agility"], dc: {value: 13}, heightened: true, careful: 1}})))
    .pendingRequests[0].payload.rollRequest.rollMode, "normal");
  assert.deepEqual([damageCauses(wave()).includes("save"), damageCauses(fortitudeBlast("might")).includes("save")], [false, true]);
  assert.equal(bestSaveAbility({definition: wave(["might", "acrobatics"]), targetActor: {system: {}, getStatistic: domains =>
    ([domains].flat().includes("check.acrobatics") ? runtimeStatistic("check", 6) : null)}, saverToken: null}), "acrobatics");
});

test("a target's check ends what ends on its checks, not on its saves", async () => {
  const effect = (id, endsWhen) => ({id, uuid: id, system: {ruleElements: [rule("RollMode", "check.athletics", {mode: "advantage"})]},
    flags: {wildpath: {conditionEffect: {definition: {endsWhen}}}}});
  const actor = {uuid: "Actor.a", effects: [effect("s", "saves"), effect("c", "checks")]};
  actor.effects.get = id => actor.effects.find(entry => entry.id === id);
  actor.deleteEmbeddedDocuments = async (type, ids) => ids;
  for ( const entry of actor.effects ) entry.parent = actor;
  const tokens = {get: () => ({actor})};
  const state = save => ({id: "r", source: {tokenRef: "t"}, input: {save}, results: {saveResolution: {results: [{ok: true, target: {tokenId: "x"}}]}}});
  const ended = save => endEffectsWhenSaved({state: state(save)}, {fromUuid: async () => ({parent: {tokens}})});
  assert.deepEqual(await ended({check: ["athletics"], abilityByTarget: {x: "athletics"}}), ["c"]);
  assert.deepEqual(await ended({}), ["s"]);
});

test("a target's check is refused where it is no check: unknown skills, a save's parts, an effect repeating it", () => {
  const paths = definition => validateActionDefinition(definition).errors.map(entry => entry.path);
  assert.deepEqual(paths(wave()), []);
  for ( const check of [[], "athletics", ["swimming"], [null]] ) assert.deepEqual(paths(wave(check)), ["save.check"], JSON.stringify(check));
  assert.deepEqual(paths(wave(["athletics"], {save: {check: ["athletics"], ability: "might", dc: {value: 10}}})), ["save.ability"]);
  assert.deepEqual(paths(wave(["athletics"], {save: {check: ["athletics"]}})), ["save.dc"]);
  const held = extra => ({effects: [{id: "held", type: "condition", conditionId: "restrained", repeatSave: "turnEnd", ...extra}]});
  assert.deepEqual(paths(wave(["athletics"], held())), ["effects.0.metadata.repeatSave.ability"]);
  assert.deepEqual(paths(wave(["athletics"], held({metadata: {repeatSave: {ability: "might"}}}))), []);
  assert.deepEqual(actionDefinitionToResolverInput(wave()).save.check, ["athletics", "acrobatics"]);
});

test("the Builder writes a target's check and turns it back into a save", () => {
  const save = fortitudeBlast("might");
  save.save.rollModes = [];
  const pick = (definition, saveAbility) => builderToDefinition({roll: {saveAbility}}, definition).definition;
  const check = pick(save, "check:athletics");
  assert.deepEqual(check.save, {check: ["athletics"], dc: {value: 13}});
  assert.equal(definitionToBuilder(check).roll.saveAbility, "check:athletics");
  assert.deepEqual(builderGaps(check).filter(gap => gap.startsWith("save")), []);
  assert.deepEqual(pick(check, "agility").save, {ability: "agility", dc: {value: 13}});
  assert.deepEqual(builderGaps(wave()).filter(gap => gap.startsWith("save")), ["save.check"], "two skills are Advanced only");
});

test("the odds of a target's check name the check", () => {
  const entry = {name: "Orc", kind: "check", ability: "athletics", chance: 0.5, modifier: 2, rollMode: "normal", dc: 13};
  const [line] = oddsView([entry]).lines;
  assert.deepEqual([line.key, line.ability], ["WILDPATH.ODDS.FailsCheck", "WILDPATH.SKILLS.Athletics"]);
  assert.equal(oddsView([{...entry, automatic: true, chance: 1}]).lines[0].key, "WILDPATH.ODDS.AlwaysFailsCheck");
});
