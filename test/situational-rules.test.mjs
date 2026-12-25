import {test} from "node:test";
import assert from "node:assert/strict";
import {diceTerms, rollFromTerms} from "./fixtures/foundry-dice-terms.mjs";

// Rules that count only when the roller says so (`onlyWhen`): asked by name before a check, a save or Initiative.
globalThis.Actor = class {};
let dialog = null;
globalThis.foundry = {
  data: {fields: {}, ActiveEffectTypeDataModel: class {}},
  documents: {Combatant: class { _getInitiativeFormula() { return "1d20"; } }},
  dice: {terms: diceTerms},
  applications: {api: {DialogV2: {input: async config => dialog(config)}}},
  utils: {isEmpty: value => Object.keys(value).length === 0, randomID: () => "id", escapeHTML: text => String(text).replaceAll("<", "&lt;")}
};
Math.clamp = (value, min, max) => Math.min(Math.max(value, min), max);
const {WILDPATH} = await import("../module/config.mjs");
globalThis.CONFIG = {WILDPATH};
globalThis.ChatMessage = {getSpeaker: () => ({})};
const {default: WildPathActor} = await import("../module/documents/actor.mjs");
const {default: WildPathCombatant} = await import("../module/documents/combatant.mjs");
const {evaluateRuleElement} = await import("../module/helpers/rule-elements.mjs");
const {ruleGaps, ruleIssues, rowsToRules, rulesToRows} = await import("../module/helpers/rule-builder.mjs");
const {resolveActorSaveStatistic} = await import("../module/helpers/combat-statistics.mjs");
const {projectPendingRequestPayloadForChooser} = await import("../module/helpers/multiplayer-authority.mjs");
const {createPromptViewModel} = await import("../module/helpers/prompt-view-models.mjs");
const {planStagedActionResolution, resumeStagedActionResolution} = await import("../module/resolvers/action-pipeline-resolver.mjs");

const rule = (type, data, predicate) => ({schemaVersion: 1, id: `${type}-${data.onlyWhen ?? "plain"}`, type, data, ...(predicate ? {predicate} : {})});
const GLOVES = [rule("Modifier", {domains: ["check"], value: 5, onlyWhen: "opening a lock"}),
  rule("RollMode", {domains: ["check"], mode: "advantage", onlyWhen: "opening a lock"}),
  rule("Modifier", {domains: ["check"], valueExpression: {type: "dice", number: 1, faces: 4}, onlyWhen: "about moss"})];

function creature(ruleElements) {
  const actor = Object.assign(Object.create(WildPathActor.prototype), {id: "wanderer", uuid: "Actor.wanderer", name: "Wanderer", effects: [], flags: {},
    items: [{id: "charm", uuid: "Actor.wanderer.Item.charm", name: "Charm", type: "feature", system: {active: true, modifiers: [], ruleElements}}],
    statuses: new Set(), system: {details: {level: 1}, abilities: Object.fromEntries(Object.keys(WILDPATH.ABILITIES).map(key => [key, {value: 10}])),
      skills: {}, defenses: {}, pools: [], resources: {}}});
  actor.allApplicableEffects = () => [];
  actor.auraOwners = () => [];
  return actor;
}

/** The sheet's roll prompt: each request asked for, answered with a 10, and the cards posted. */
function table() {
  const asked = [], posted = [];
  globalThis.Roll = class { static fromData(data) { return Object.assign(new this(), data); }
    static fromTerms(terms) { return rollFromTerms(this, terms); }
    async toMessage(data) { posted.push(data); return {id: "card"}; } };
  globalThis.game = {i18n: {localize: key => key, format: (key, data) => `${key}:${data?.name ?? ""}`}, wildpath: {requestRoll: async request => {
    asked.push(request);
    return {requestId: request.id, natural: 10, total: 10 + (request.expected?.modifierTotal ?? 0), rollMode: request.rollMode, roll: {}, metadata: {roll: {formula: "1d20", total: 10}}};
  }}};
  return {asked, posted};
}

test("a rule with onlyWhen counts only among the context's situations, and only where a roller can be asked", () => {
  const lock = GLOVES[0];
  assert.equal(evaluateRuleElement(lock).contributions.modifiers.length, 0);
  assert.equal(evaluateRuleElement(lock, {situations: ["about moss"]}).contributions.modifiers.length, 0);
  assert.equal(evaluateRuleElement(lock, {situations: ["opening a lock"]}).contributions.modifiers.length, 1);
  const refused = entry => evaluateRuleElement(entry, {situations: ["x"]}).ok === false;
  assert.ok(refused(rule("Modifier", {domains: ["attack"], value: 1, onlyWhen: "x"})), "an attack");
  assert.ok(refused(rule("Modifier", {domains: ["check", "damage"], value: 1, onlyWhen: "x"})), "one domain that asks nobody");
  assert.ok(refused(rule("RollMode", {domains: ["save"], mode: "advantage", onlyWhen: "  "})), "an empty text");
  assert.ok(refused(rule("RollMode", {domains: ["save"], mode: "advantage", onlyWhen: true})), "no text");
  assert.ok(refused(rule("GrantResistance", {damageTypes: ["fire"], onlyWhen: "x"})), "another kind of rule");
  assert.equal(ruleIssues([rule("Modifier", {domains: ["attack"], value: 1, onlyWhen: "x"})])[0].key, "WILDPATH.RULES.Unread.OnlyWhen");
  assert.equal(ruleIssues([rule("RollMode", {domains: ["save"], mode: "advantage", onlyWhen: ""})]).length, 1);
  assert.deepEqual(ruleIssues(GLOVES), []);
});

test("a creature lists each situation once, only on the domains rolled and while the rule's predicate holds", () => {
  const actor = creature([...GLOVES, rule("RollMode", {domains: ["save.wits"], mode: "advantage", onlyWhen: "against cold"}),
    rule("Modifier", {domains: ["check"], value: 1, onlyWhen: "while bloodied"}, {hasCondition: "bloodied"})]);
  assert.deepEqual(actor.getSituations(["check", "check.wits"]), ["opening a lock", "about moss"]);
  assert.deepEqual(actor.getSituations(["save", "save.wits"]), ["against cold"]);
  assert.deepEqual(actor.getSituations(["save", "save.might"]), []);
  assert.equal(actor.getStatistic("check").totalModifier, 0, "unasked, nothing counts");
  assert.equal(actor.getStatistic("check", {context: {situations: ["opening a lock"]}}).totalModifier, 5);
  const save = creature([rule("Modifier", {domains: ["save"], value: 2, onlyWhen: "against cold"})]);
  assert.deepEqual([[], ["against cold"]].map(situations => resolveActorSaveStatistic(save, "wits", [], {situations}).totalModifier), [0, 2]);
});

test("a sheet roll asks which hold; a closed question or a judged roll counts none, a reroll keeps the answer", async () => {
  const actor = creature(GLOVES);
  const {asked, posted} = table();
  const shown = [];
  dialog = config => { shown.push(config.content); return {situation0: true, situation1: false}; };
  await actor.rollTest({ability: "agility"});
  assert.equal(shown.length, 1);
  assert.match(shown[0], /opening a lock[\s\S]*about moss/);
  assert.deepEqual([asked[0].rollMode, asked[0].expected.modifierTotal, asked[0].formula.includes("1d4")], ["advantage", 5, false]);
  assert.deepEqual(posted[0].flags.wildpath.rollTest.situations, ["opening a lock"]);
  await actor.rollTest({ability: "agility", rerolled: true, situations: ["opening a lock"]});
  assert.deepEqual([shown.length, asked[1].rollMode], [1, "advantage"], "not asked again");
  dialog = () => null;
  await actor.rollTest({ability: "agility"});
  assert.deepEqual([asked[2].rollMode, asked[2].expected.modifierTotal, "situations" in posted[2].flags.wildpath.rollTest], ["normal", 0, false]);
  dialog = () => assert.fail("asked nobody");
  await actor.rollTest({ability: "agility", judged: true});
  await creature([]).rollTest({ability: "agility"});
  assert.deepEqual(asked.slice(3).map(request => request.expected.modifierTotal), [0, 0]);
});

test("an initiative asks only for the rules on initiative", async () => {
  const {asked} = table();
  const roll = actor => Object.assign(Object.create(WildPathCombatant.prototype), {actor, token: null, name: "Wanderer"}).rollInitiativeDice();
  dialog = () => assert.fail("a check's situations are not asked");
  await roll(creature(GLOVES));
  dialog = () => ({situation0: true});
  const alert = creature([rule("Modifier", {domains: ["initiative"], value: 3, onlyWhen: "ambushed"})]);
  await roll(alert);
  assert.deepEqual(asked.map(request => request.expected.modifierTotal), [0, 3]);
});

test("a rule row shows, writes and drops \"Only when\"", () => {
  const [stored] = GLOVES;
  const [row] = rulesToRows([stored]);
  assert.deepEqual([row.onlyWhen, row.asksWhen], ["opening a lock", true]);
  assert.deepEqual(ruleGaps([stored]), []);
  const write = changes => rowsToRules({0: {...row, ...changes}}, [stored]).ruleElements[0].data;
  assert.equal(write({onlyWhen: " in the dark "}).onlyWhen, "in the dark");
  assert.equal("onlyWhen" in write({onlyWhen: ""}), false);
  assert.equal("onlyWhen" in write({appliesTo: "attack"}), false, "an attack asks nobody");
  assert.equal(write({appliesTo: "save"}).onlyWhen, "opening a lock");
  assert.equal(rulesToRows([rule("Modifier", {domains: ["defense.ac"], value: 1})])[0].asksWhen, false);
});

const actorSystem = {resources: {action: {value: 1, max: 1}, health: {value: 20, max: 20}}, pools: [], defenses: {}};
const plan = (definition, options) => planStagedActionResolution({actorSystem, source: {actorId: "a", name: "Wanderer"},
  action: {id: definition.id, type: "action", name: definition.label, system: {definition}}, ...options}).state;
const reply = (state, request, value, services) => resumeStagedActionResolution({state, services,
  response: {resolutionId: state.id, requestId: request.id, type: request.type, value}}).state;
const d20 = (state, request, natural) => ({requestId: request.payload.rollRequest.id, resolutionId: state.id, type: request.payload.rollRequest.type,
  natural, total: natural + (request.payload.rollRequest.expected.modifierTotal ?? 0)});
const CHANGE = {modifier: 2, dice: [], rollModeSources: ["advantage"]};

test("an Action's check asks its roller before the d20, once, and a reroll keeps what it said", () => {
  const definition = {schemaVersion: 1, id: "action:pick", label: "Pick", costs: {allOf: []}, targeting: {type: "self"},
    check: {ability: "agility", dc: {value: 15}}};
  const said = [];
  const services = {situationChange: (key, held) => { said.push([key, held]); return CHANGE; }};
  const check = {modifier: 3, rollMode: "disadvantage", rollModeSources: ["disadvantage"], situations: ["opening a lock", "about moss"],
    inspiration: {own: true, chooser: "source-controller", label: "x", options: [{value: "heroic", label: "Heroic", payerRef: "Actor.a", plan: null}]}};
  let state = plan(definition, {id: "resolution:lock", check, services});
  const [asked] = state.pendingRequests;
  assert.deepEqual([asked.type, asked.authority, asked.payload.type, asked.payload.defaultValue, asked.payload.labelData], ["choice",
    {kind: "source-controller"}, "select-many", [], {name: "Wanderer"}]);
  const seen = projectPendingRequestPayloadForChooser(asked.type, asked.payload);
  const [control] = createPromptViewModel({...asked, payload: seen}).controls;
  assert.deepEqual([control.type, control.options.map(option => option.label)], ["select-many", ["opening a lock", "about moss"]],
    "what its chooser's client shows");
  state = reply(state, asked, {choices: {situations: ["opening a lock", "never offered"]}}, services);
  assert.deepEqual(said, [["check", ["opening a lock"]]]);
  const first = state.pendingRequests[0].payload.rollRequest;
  assert.deepEqual([first.rollMode, first.expected.modifierTotal], ["normal", 5], "its Advantage cancels the Disadvantage it had");
  state = reply(state, state.pendingRequests[0], d20(state, state.pendingRequests[0], 4), services);
  state = reply(state, state.pendingRequests[0], "heroic", services);
  const again = state.pendingRequests[0].payload.rollRequest;
  assert.deepEqual([again.rollMode, again.expected.modifierTotal], ["normal", 5]);
  state = reply(state, state.pendingRequests[0], d20(state, state.pendingRequests[0], 10), services);
  assert.deepEqual([state.results.checkResolution.success, state.results.checkResolution.margin, said.length], [true, 0, 1]);

  // None ticked, or nobody able to answer: the roll as it was.
  state = plan(definition, {id: "resolution:none", check, services});
  state = reply(state, state.pendingRequests[0], {choices: {situations: []}}, services);
  assert.deepEqual([state.pendingRequests[0].payload.rollRequest.rollMode, state.pendingRequests[0].payload.rollRequest.expected.modifierTotal, said.length],
    ["disadvantage", 3, 1]);
  state = plan(definition, {id: "resolution:unserved", check});
  assert.equal(state.pendingRequests[0].type, "roll");
});

test("several savers are asked at once, each for its own save alone", () => {
  const definition = {schemaVersion: 1, id: "action:frost", label: "Frost", costs: {allOf: []}, targeting: {type: "multiple", required: true, count: 3},
    save: {ability: "fortitude", dc: {value: 13}}};
  const services = {situationChange: key => (key === "t2" ? {...CHANGE, outcome: "automatic-success"} : CHANGE)};
  const targets = ["t1", "t2", "t3"].map(id => ({id, name: id, actorId: `actor-${id}`, tokenId: id, type: "creature", kind: "creature"}));
  let state = plan(definition, {id: "resolution:frost", services, targets,
    save: {modifiersByTarget: {t1: 1, t2: 1, t3: 1}, situationsByTarget: {t1: ["against cold"], t2: ["against cold"]}}});
  const asked = state.pendingRequests;
  assert.deepEqual(asked.map(request => [request.type, request.payload.labelData.name, request.authority.kind]),
    [["choice", "t1", "target-controller"], ["choice", "t2", "target-controller"]], "t3 has no such rule");
  state = reply(state, asked[0], {choices: {situations: ["against cold"]}}, services);
  assert.deepEqual(state.pendingRequests.map(request => request.id), [asked[1].id], "the other is still asked");
  state = reply(state, asked[1], {choices: {situations: ["against cold"]}}, services);
  assert.deepEqual(state.pendingRequests.map(({payload: {rollRequest}}) => [rollRequest.rollMode, rollRequest.expected.modifierTotal]),
    [["advantage", 3], ["normal", 1]], "t2 cannot fail it now, so it rolls nothing");
  for ( const request of state.pendingRequests ) state = reply(state, request, d20(state, request, 10), services);
  assert.deepEqual([state.results.saveResolution.successes.length, state.results.saveResolution.failures.length], [2, 1]);
});

test("an offer makes a failed check succeed instead, and is paid", () => {
  const definition = {schemaVersion: 1, id: "action:climb", label: "Climb", costs: {allOf: []}, targeting: {type: "self"},
    check: {ability: "might", dc: {value: 15}}};
  const plan1 = {ok: true, updates: {"system.pools.0.value": 0}, payments: []};
  const check = {modifier: 0, inspiration: {own: true, chooser: "source-controller", label: "x",
    options: [{value: "charm", label: "Charm", name: "Charm", succeed: true, payerRef: "Actor.a", plan: plan1}]}};
  const run = (natural, choice) => {
    let state = plan(definition, {id: `resolution:climb-${natural}-${choice}`, check});
    state = reply(state, state.pendingRequests[0], d20(state, state.pendingRequests[0], natural));
    if ( state.pendingRequests.length ) state = reply(state, state.pendingRequests[0], choice);
    return [state.results.checkResolution.success, state.results.checkResolution.succeededBy ?? null,
      state.mutationPlans.filter(entry => entry.payerRef === "Actor.a").length];
  };
  assert.deepEqual(run(3, "charm"), [true, "Charm", 1]);
  assert.deepEqual(run(3, "keep"), [false, null, 0]);
  assert.deepEqual(run(18, null), [true, null, 0], "a success is offered nothing");
});
