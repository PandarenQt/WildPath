import {test} from "node:test";
import assert from "node:assert/strict";
import {RESOLUTION_REQUEST_TYPES} from "../module/helpers/resolution-state.mjs";
import {planStagedActionResolution} from "../module/resolvers/action-pipeline-resolver.mjs";
import {concentrationOffer, foundryConcentrationContext} from "../module/resolvers/foundry-multiplayer-runtime.mjs";
import {withFoundryActorSystem} from "./fixtures/foundry-actor-system.mjs";
import {rollReply, answerRoll} from "./fixtures/roll-reply.mjs";

// A Concentration save is a save: its own Modifiers and bonus dice (Bladesong, Synaptic Static, Bless) and the test offers
// any save gets (Mind Sharpener's succeed instead, a reroll, an added die).

const system = {resources: {action: {value: 1, max: 1}, bonus: {value: 1, max: 1}, reaction: {value: 1, max: 1},
  movement: {value: 30, max: 30}}, pools: []};
const action = {id: "strike", type: "action", name: "Strike", system: {tags: [], getActivationCost: () => ({allOf: []})}};
const SHARPENER = {value: "test-offer:sharpener", succeed: true, name: "Mind Sharpener", payerRef: "Actor.caster",
  plan: {updates: {"system.pools.0.value": 1, "system.resources.reaction.value": 0}}, label: "WILDPATH.INSPIRATION.SucceedInstead"};

/** 22 damage to a concentrating caster (a DC 11 check), with its state's `extra` and the runtime's `offer` for it. */
function plan(id, {extra={}, offer=null, amount=22}={}) {
  return planStagedActionResolution({id, actorSystem: system, action, source: {actorId: "actor-source"},
    targets: [{id: "caster", actorId: "actor-caster", tokenId: "token-caster", disposition: "enemy"}],
    damage: {components: [{id: "bolt", amount, damageType: "fire"}]},
    concentration: {states: {caster: {concentrating: true, actorId: "actor-caster", sourceRef: "token:token-caster", ...extra}},
      dependents: [], ...(offer ? {offersBySource: {"token:token-caster": offer}} : {})}}).state;
}

const roll = (state, natural, total) => rollReply(state, natural, total).state;
const choose = (state, value) => answerRoll(state, {choices: {[state.pendingRequests[0].payload.id]: value}}).state;
const outcome = state => state.results.concentrationResolution.checks.decisions.map(decision => decision.outcome);

test("a Concentration save rolls its bonus dice with the d20: Synaptic Static's 1d4 off a +3", () => {
  const waiting = plan("resolution:concentration-dice", {extra: {saveBonus: 3, saveDice: [{number: 1, faces: 4, sign: -1}]}});
  const request = waiting.pendingRequests[0].payload.rollRequest;
  assert.deepEqual(request.definition.dice.map(die => [die.faces, die.purpose, die.sign ?? 1]), [[20, "d20", 1], [4, "bonus", -1]]);
  assert.equal(request.expected.modifierTotal, null, "its total is no longer the d20 plus 3");
  // A 9 + 3 - 2 is 10: the check fails where 9 + 3 alone would have kept it.
  assert.deepEqual(outcome(roll(waiting, 9, 10)), ["broken"]);
  const plain = plan("resolution:concentration-plain", {extra: {saveBonus: 3}}).pendingRequests[0].payload.rollRequest;
  assert.deepEqual([plain.definition.dice.length, plain.expected.modifierTotal], [1, 3], "without dice, as before");
});

test("a failed Concentration save may succeed instead (Mind Sharpener), paid once; a kept failure and a success pay nothing", () => {
  const waiting = plan("resolution:sharpener", {offer: {own: true, chooser: "target-controller", rollerName: "Caster", options: [SHARPENER]}});
  const failed = roll(waiting, 4);
  const [asked] = failed.pendingRequests;
  assert.deepEqual([asked.type, asked.stageId, asked.payload.options.map(option => option.value)],
    [RESOLUTION_REQUEST_TYPES.CHOICE, "action.concentration", ["test-offer:sharpener", "keep"]]);
  const kept = choose(failed, "test-offer:sharpener");
  assert.deepEqual([kept.status, outcome(kept), kept.mutationPlans.filter(entry => entry.payerRef === "Actor.caster").map(entry => entry.plan.updates)],
    ["ready-to-commit", ["maintained"], [SHARPENER.plan.updates]]);
  assert.equal(kept.rollResults.filter(entry => entry.type === "concentration-roll").length, 1, "its roll recorded once across the wait");
  const lost = choose(failed, "keep");
  assert.deepEqual([outcome(lost), lost.mutationPlans.some(entry => entry.payerRef)], [["broken"], false]);
  const passed = roll(plan("resolution:sharpener-pass", {offer: {own: true, chooser: "target-controller", options: [SHARPENER]}}), 15);
  assert.deepEqual([passed.pendingRequests.length, outcome(passed)], [0, ["maintained"]], "not asked on a success");
});

test("a creature the damage drops to 0 Hit Points loses its concentration without a save; one kept at 1 still rolls", () => {
  const hit = (id, health, extra={}) => planStagedActionResolution({id, actorSystem: system, action, source: {actorId: "actor-source"},
    targets: [{id: "caster", actorId: "actor-caster", tokenId: "token-caster", disposition: "enemy"}],
    damage: {components: [{id: "bolt", amount: 22, damageType: "fire"}]},
    durability: {targetSystems: {"token-caster": {resources: {health}, pools: []}}, ...extra},
    concentration: {states: {caster: {concentrating: true, actorId: "actor-caster", sourceRef: "token:token-caster"}}, dependents: []}}).state;
  const down = hit("resolution:dropped", {value: 22, max: 30, temp: 0});
  assert.deepEqual([down.status, down.pendingRequests.length, outcome(down)], ["ready-to-commit", 0, ["broken"]]);
  assert.equal(down.results.concentrationResolution.checks.breakEvents.length, 1);
  const asked = state => state.pendingRequests.map(request => request.payload.rollKind);
  assert.deepEqual(asked(hit("resolution:hurt", {value: 23, max: 30, temp: 0})), ["concentration"]);
  assert.deepEqual(asked(hit("resolution:shielded", {value: 22, max: 30, temp: 5})), ["concentration"], "its Temporary Hit Points count");
  assert.deepEqual(asked(hit("resolution:kept-up", {value: 22, max: 30, temp: 0},
    {zeroHpByTarget: {"token-caster": {name: "Endurance", mode: "set", hitPoints: 1}}})), ["concentration"]);
});

test("a Concentration save's offer names the save and its total, the DC only to the GM", () => {
  const asked = (id, offer) => {
    const {label, labelData} = roll(plan(id, {offer: {rollerName: "Troll", label: "x", options: [SHARPENER], ...offer}}), 4).pendingRequests[0].payload;
    return [label, labelData];
  };
  assert.deepEqual(asked("resolution:concentration-asked-gm", {own: false, chooser: "gm"}),
    ["WILDPATH.INSPIRATION.Outcome.concentration.FailedAgainst", {name: "Troll", total: 4, against: 11}]);
  assert.deepEqual(asked("resolution:concentration-asked-own", {own: true, chooser: "target-controller"}),
    ["WILDPATH.INSPIRATION.Outcome.concentration.Failed", {name: "Troll", total: 4}]);
});

test("a failed Concentration save may be rerolled with a bonus, judged on the new roll", () => {
  const reroll = {value: "test-offer:indomitable", name: "Indomitable", payerRef: "Actor.caster", bonus: 2,
    plan: {updates: {"system.pools.0.value": 0}}, label: "WILDPATH.INSPIRATION.RerollWithBonus"};
  const failed = roll(plan("resolution:concentration-reroll", {extra: {saveBonus: 1},
    offer: {own: true, chooser: "target-controller", options: [reroll]}}), 3, 4);
  const asked = choose(failed, reroll.value);
  const request = asked.pendingRequests[0];
  assert.deepEqual([request.payload.rollKind, request.payload.rollRequest.expected.modifierTotal], ["concentration", 3], "its +1 and the +2");
  const done = roll(asked, 8, 11);
  assert.deepEqual([outcome(done), done.mutationPlans.filter(entry => entry.payerRef === "Actor.caster").length], [["maintained"], 1]);
  assert.deepEqual(done.rollResults.map(entry => [entry.type, entry.reroll ?? false, entry.targetKey]),
    [["concentration-roll", false, "token:token-caster"], ["concentration-roll", true, "token:token-caster"]], "the reroll is on its card");
});

test("the runtime's Concentration save reads Modifiers on concentration, its dice, and the creature's own test offers", () => {
  const RING = {tests: ["save"], succeed: true, reaction: true, pool: "charges", unlessStatus: "unconscious",
    predicate: {equals: {path: "save.concentration", value: true}}};
  const caster = withFoundryActorSystem({id: "caster", uuid: "Actor.caster", name: "Caster", statuses: new Set(),
    system: {...system, pools: [{id: "charges", label: "Charges", value: 2, max: 4}], abilities: {fortitude: {value: 10}}},
    items: [{id: "sharpener", name: "Mind Sharpener", type: "feature", system: {active: true}, flags: {wildpath: {testOffer: RING}}}],
    effects: [{id: "held", statuses: new Set(), toObject() { return {id: "held", flags: this.flags}; }, flags: {wildpath: {conditionEffect: {concentration: {sourceRef: "Actor.caster"}}}}}],
    getStatistic: domains => (domains.includes("concentration") ? {totalModifier: 3, dice: [{number: 1, faces: 4, sign: -1}]} : {totalModifier: 0}),
    getRollModes: () => [], getRollOutcomes: () => []});
  const registered = [];
  const context = offers => foundryConcentrationContext({targetEntries: [{actor: caster, hint: {}}], game: {actors: [caster]}, offers});
  const built = context((saver, token) => concentrationOffer(saver, token, {actors: [caster]}, {register: payer => registered.push(payer.uuid)}));
  const state = built.input.states["Actor.caster"];
  assert.deepEqual([state.saveBonus, state.saveDice], [3, [{number: 1, faces: 4, sign: -1}]], "its Modifiers on concentration");
  assert.deepEqual(built.input.offersBySource["Actor.caster"].options.map(option => [option.value, option.succeed]),
    [["test-offer:sharpener", true]]);
  assert.deepEqual(registered, ["Actor.caster"], "its payment is committed on it");
  // Not on another save: its predicate needs save.concentration.
  caster.items[0].flags.wildpath.testOffer = {...RING, predicate: {equals: {path: "save.ability", value: "agility"}}};
  assert.equal(context((saver, token) => concentrationOffer(saver, token, {actors: [caster]})).input.offersBySource, undefined);
  // Without the runtime's offers (a reaction's child), none.
  assert.equal(context(null).input.offersBySource, undefined);
});

test("what a creature spent on its save in this Action is not offered again on its Concentration save", () => {
  const blast = {schemaVersion: 1, id: "action:blast", label: "Blast", costs: {allOf: []}, targeting: {type: "single", required: true, count: 1},
    save: {ability: "agility", dc: {value: 15}}};
  const reroll = {value: "spend:inspiration", payerRef: "Actor.caster", plan: {updates: {"system.inspiration": false}},
    label: "WILDPATH.INSPIRATION.Reroll"};
  const bardic = {value: "add:bardic", addDice: {number: 1, faces: 6}, label: "WILDPATH.INSPIRATION.AddDie",
    payment: {type: "conditionEffect", conditionId: "bardic", levels: -1, action: "delete", existingEffectId: "bardic", metadata: {}}};
  const run = (id, spent) => {
    const offer = {own: true, chooser: "target-controller", options: [reroll, bardic, SHARPENER]};
    let state = planStagedActionResolution({id, actorSystem: system, source: {actorId: "actor-source"},
      action: {id: blast.id, type: "action", name: blast.label, system: {definition: blast}},
      targets: [{id: "caster", actorId: "actor-caster", tokenId: "token-caster", disposition: "enemy"}],
      damage: {components: [{id: "bolt", amount: 22, damageType: "fire"}]},
      save: {inspirationByTarget: {"token-caster": {own: true, chooser: "target-controller", options: [spent]}}},
      concentration: {states: {caster: {concentrating: true, actorId: "actor-caster", sourceRef: "token:token-caster"}},
        dependents: [], offersBySource: {"token:token-caster": offer}}}).state;
    state = roll(state, 9);
    state = choose(state, spent.value);
    // Its reroll, or its added die, still fails the save.
    state = roll(state, 3, spent.addDice ? 4 : 3);
    assert.equal(state.pendingRequests[0]?.stageId, "action.concentration", JSON.stringify(state.errors ?? []).slice(0, 300));
    return roll(state, 6).pendingRequests[0].payload.options.map(option => option.value);
  };
  assert.deepEqual(run("resolution:spent-reroll", reroll), ["add:bardic", "test-offer:sharpener", "keep"], "its Heroic Inspiration");
  assert.deepEqual(run("resolution:spent-die", bardic), ["spend:inspiration", "test-offer:sharpener", "keep"], "its Bardic Inspiration die");
});

test("a Concentration save's d20 floor (Starry Form's Dragon) is on its roll: min10, counted as 10", () => {
  const waiting = plan("resolution:concentration-floor", {extra: {saveBonus: 0, naturalMinimum: 10}, amount: 10});
  const request = waiting.pendingRequests[0].payload.rollRequest;
  assert.deepEqual([request.definition.dice[0].modifiers, request.expected.naturalMinimum], [["min10"], 10]);
  // A typed natural 3 counts as 10: DC 10 kept.
  assert.deepEqual(outcome(roll(waiting, 3, 10)), ["maintained"]);
  const dice = plan("resolution:concentration-floor-dice", {extra: {saveBonus: 3, saveDice: [{number: 1, faces: 4, sign: -1}], naturalMinimum: 10}})
    .pendingRequests[0].payload.rollRequest;
  assert.deepEqual(dice.definition.dice.map(die => [die.faces, die.modifiers ?? []]), [[20, ["min10"]], [4, []]], "its bonus dice kept");
  const plain = plan("resolution:concentration-no-floor", {extra: {saveBonus: 0}}).pendingRequests[0].payload.rollRequest;
  assert.equal(plain.expected.naturalMinimum, undefined, "none without a floor");
});

test("the runtime's Concentration save carries a floor on concentration or save, not one on another roll", () => {
  const caster = (floors) => withFoundryActorSystem({id: "caster", uuid: "Actor.caster", name: "Caster", statuses: new Set(),
    system: {...system, abilities: {fortitude: {value: 10}}}, items: [],
    effects: [{id: "held", statuses: new Set(), toObject() { return {id: "held", flags: this.flags}; }, flags: {wildpath: {conditionEffect: {concentration: {sourceRef: "Actor.caster"}}}}}],
    getStatistic: () => ({totalModifier: 0}), getRollModes: () => [],
    getRollOutcomes: domains => floors.filter(([domain]) => domains.includes(domain)).map(([, threshold]) => ({outcome: "minimum-natural", threshold}))});
  const floorOf = floors => {
    const actor = caster(floors);
    return foundryConcentrationContext({targetEntries: [{actor, hint: {}}], game: {actors: [actor]}}).input.states["Actor.caster"].naturalMinimum;
  };
  assert.deepEqual([floorOf([["concentration", 10]]), floorOf([["save", 8]]), floorOf([["check.wits", 10]]), floorOf([])], [10, 8, undefined, undefined]);
});
