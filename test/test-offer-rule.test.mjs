import {test} from "node:test";
import assert from "node:assert/strict";
import {planStagedActionResolution, resumeStagedActionResolution} from "../module/resolvers/action-pipeline-resolver.mjs";
import {withTestOffers} from "../module/resolvers/foundry-multiplayer-runtime.mjs";
import {evaluateRuleElement} from "../module/helpers/rule-elements.mjs";

// Only the globals importing the real Actor class needs.
globalThis.Actor = class {};
globalThis.foundry = {data: {fields: {}, ActiveEffectTypeDataModel: class {}}, utils: {isEmpty: value => !Object.keys(value).length}};
const {default: WildPathActor} = await import("../module/documents/actor.mjs");

const game = {i18n: {format: (key, data) => `${key}:${Object.values(data).join(",")}`}};
const system = value => ({resources: {reaction: {value: 1, max: 1}}, pools: [{id: "embers", value, max: 5}]});
const offerRule = (data, extra={}) => ({schemaVersion: 1, id: "nudge", type: "TestOffer", data, ...extra});

/** A real Actor holding `rules` on a carried charm, or on a timed effect (`onEffect`). */
function hero(rules, {onEffect=false, items=[], charm: extra={}}={}) {
  const effects = onEffect ? [{id: "glow", name: "Glow", disabled: false, isSuppressed: false, system: {ruleElements: rules}}] : [];
  const charm = {id: "charm", name: "Charm", type: "feature", system: {active: true, ruleElements: rules}, flags: {}, ...extra};
  const actor = Object.assign(Object.create(WildPathActor.prototype), {id: "hero", uuid: "Actor.hero", name: "Hero", effects, statuses: new Set(),
    flags: {}, system: system(5), items: [...items, ...(onEffect ? [] : [charm])]});
  actor.allApplicableEffects = () => effects;
  return actor;
}
const own = (actor, test, pool=5, context={}) => withTestOffers(null, actor, system(pool), game, test, {chooser: "target-controller", context})?.options ?? [];
const paid = option => option.plan?.updates;

test("a TestOffer rule offers what the same keys in an Item's testOffer flag offer, from gear or a timed effect", () => {
  for ( const spec of [{tests: ["save"], pool: "embers", faces: 6}, {tests: ["save"], pool: "embers", reroll: true, amount: 2},
    {tests: ["save"], pool: "embers", setNatural: 20, anyResult: true}, {tests: ["save"], pool: "embers", succeed: true, reaction: true}] ) {
    const flagged = {id: "charm", name: "Charm", type: "feature", system: {active: true}, flags: {wildpath: {testOffer: spec}}};
    const bare = ({value: _value, ...option}) => option;
    const [converted] = own({uuid: "Actor.hero", name: "Hero", items: [flagged]}, "save");
    const [authored] = own(hero([offerRule(spec)]), "save");
    assert.deepEqual(bare(authored), bare(converted), JSON.stringify(spec));
    const [timed] = own(hero([offerRule(spec)], {onEffect: true}), "save");
    assert.deepEqual([timed.value, paid(timed)], ["test-offer:glow.nudge", paid(converted)], "carried by an effect, named by it");
  }
  assert.deepEqual(own(hero([offerRule({tests: ["save"], pool: "embers", faces: 6})]), "attack"), [], "only the rolls it names");
  assert.deepEqual(own(hero([offerRule({tests: ["save"], pool: "embers", faces: 6})]), "save", 0), [], "an empty pool");
});

test("a TestOffer rule's predicate sees the roll", () => {
  const actor = hero([offerRule({tests: ["save"], pool: "embers", add: 2}, {predicate: {equals: {path: "save.ability", value: "agility"}}})]);
  assert.equal(own(actor, "save", 5, {save: {ability: "agility"}}).length, 1);
  assert.equal(own(actor, "save", 5, {save: {ability: "might"}}).length, 0);
});

test("spend: one option for each number of uses the pool can pay, each adding its share", () => {
  const added = (spec, pool) => own(hero([offerRule({tests: ["save"], pool: "embers", ...spec})]), "save", pool)
    .map(option => [option.value.split(":").at(-1), option.addFlat ?? option.addDice, paid(option)["system.pools.0.value"]]);
  assert.deepEqual(added({add: 2, spend: {max: 3}}, 5), [["1", 2, 4], ["2", 4, 3], ["3", 6, 2]]);
  assert.deepEqual(added({add: 2, spend: {max: 3}}, 2), [["1", 2, 1], ["2", 4, 0]], "only what it has");
  assert.deepEqual(added({spend: {}}, 4).map(([, value]) => value), [1, 2, 3, 4], "1 each when nothing says how much, up to all of them");
  assert.deepEqual(added({add: 1, amount: 2, spend: {max: 3, per: 5}}, 5).map(([uses, value]) => [uses, value]), [["2", 10], ["3", 15]]);
  assert.deepEqual(added({faces: 4, number: 2, spend: {max: 2}}, 5).map(([, value]) => value), [{number: 2, faces: 4}, {number: 4, faces: 4}]);
  const [first] = own(hero([offerRule({tests: ["save"], pool: "embers", add: 2, spend: {max: 1}})]), "save");
  assert.equal(first.label, "WILDPATH.INSPIRATION.Spending:WILDPATH.INSPIRATION.AddFlat:Charm,2,1");
});

test("a chosen amount turns a failed save into a success, and its pool pays that much", () => {
  const trip = {schemaVersion: 1, id: "action:trip", label: "Trip", costs: {allOf: []}, targeting: {type: "single", required: true, count: 1},
    save: {ability: "might", dc: {value: 12}}, effects: [{id: "effect-1", type: "condition", conditionId: "prone", saveOutcomePolicy: "failure"}]};
  const offer = withTestOffers(null, hero([offerRule({tests: ["save"], pool: "embers", add: 1, spend: {max: 3}})]), system(5), game, "save",
    {chooser: "target-controller"});
  let {state} = planStagedActionResolution({id: "resolution:nudge", actorSystem: {resources: {action: {value: 1, max: 1}}, pools: []},
    action: {id: trip.id, type: "action", name: trip.label, system: {definition: trip}}, source: {actorId: "actor-source"},
    targets: [{id: "hero", actorId: "actor-hero", tokenId: "token-hero", disposition: "enemy"}], save: {inspirationByTarget: {"token-hero": offer}}});
  const answer = value => {
    const request = state.pendingRequests[0];
    ({state} = resumeStagedActionResolution({state, response: {resolutionId: state.id, requestId: request.id, type: request.type, value: value(request)}}));
  };
  answer(({payload: {rollRequest}}) => ({requestId: rollRequest.id, resolutionId: state.id, type: rollRequest.type, natural: 9, total: 9}));
  answer(({payload}) => ({choices: {[payload.id]: payload.options[2].value}}));
  const [result] = state.results.saveResolution.results;
  assert.deepEqual([result.success, result.roll?.total ?? 12], [true, 12], "9 and 3 charges");
  assert.equal(state.mutationPlans.find(plan => plan.type === "resourcePayment")?.plan.updates["system.pools.0.value"], 2);
});

test("a TestOffer that could not work is refused", () => {
  const refused = data => evaluateRuleElement(offerRule(data), {}).ok === false;
  for ( const data of [{pool: "embers", add: 1}, {tests: ["damage"], add: 1}, {tests: ["save"]}, {tests: ["save"], add: 1, reroll: true},
    {tests: ["save", "attack"], succeed: true}, {tests: ["check"], setNatural: 21}, {tests: ["save"], add: 1, spend: {max: 3}},
    {tests: ["save"], pool: "embers", reroll: true, spend: {max: 3}}, {tests: ["save"], pool: "embers", add: 1, spend: {max: 0}},
    {tests: ["save"], add: 1, side: "friends"}, {tests: ["save"], succeed: true, side: "foes"}, {tests: ["save"], add: 1, amount: 0}] ) {
    assert.ok(refused(data), JSON.stringify(data));
  }
  assert.equal(refused({tests: ["save"], pool: "embers", spend: {max: 3}}), false);
  // Amounts nobody could work out, or that add nothing.
  const die = {type: "dice", number: 1, faces: 6};
  for ( const change of [{add: die}, {add: {type: "add", terms: [2, die]}}, {add: "two"}, {add: 0}, {add: {type: "nonsense"}}, {addAbility: "nonsense"},
    {addAbility: ""}, {faces: "d6"}, {faces: 0}, {faces: die}, {faces: 6, number: "x"}, {faces: 6, number: -2}, {reroll: true, bonus: "x"}] ) {
    assert.ok(refused({tests: ["save"], pool: "embers", ...change}), JSON.stringify(change));
  }
  const table = {type: "table", key: {type: "class-level", class: "bard"}, rows: {5: 6, 10: 8}};
  for ( const change of [{add: {type: "proficiency-bonus"}}, {add: table}, {addAbility: "wits"}, {faces: table}, {faces: 4, number: 2}, {reroll: true, bonus: table}] ) {
    assert.equal(refused({tests: ["save"], pool: "embers", ...change}), false, JSON.stringify(change));
  }
});

test("an offer whose amount comes to nothing, or can't be worked out for its creature, is not made", () => {
  for ( const spec of [{add: {type: "context", path: "nowhere"}}, {add: {type: "constant", value: 0}}, {faces: {type: "context", path: "nowhere"}}] ) {
    const data = {tests: ["save"], pool: "embers", ...spec};
    const flagged = {id: "charm", name: "Charm", type: "feature", system: {active: true}, flags: {wildpath: {testOffer: data}}};
    assert.deepEqual(own(hero([offerRule(data)]), "save"), [], JSON.stringify(spec));
    assert.deepEqual(own({uuid: "Actor.hero", name: "Hero", items: [flagged]}, "save"), [], JSON.stringify(spec));
  }
});

test("an offer from an unidentified magic item is asked under the name its players see", () => {
  const spec = {tests: ["save"], pool: "embers", add: 2};
  const gear = (name, identified=false) => ({name: "Charm of Secrets", type: "gear", _source: {system: {identified, unidentified: {name}}}});
  const names = charm => own(hero([offerRule(spec)], {charm}), "save").map(option => [option.name, option.label.includes("Secrets")]);
  assert.deepEqual(names(gear("Plain Charm")), [["Plain Charm", false]]);
  assert.deepEqual(names(gear("Plain Charm", true)), [["Charm of Secrets", true]]);
  assert.equal(names(gear(""))[0][1], false, "without a name for it either");
  const flagged = {id: "charm", ...gear("Plain Charm"), system: {active: true}, flags: {wildpath: {testOffer: spec}}};
  assert.deepEqual(own({uuid: "Actor.hero", name: "Hero", items: [flagged]}, "save").map(option => option.name), ["Plain Charm"]);
});
