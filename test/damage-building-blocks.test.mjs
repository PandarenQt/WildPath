import {test} from "node:test";
import assert from "node:assert/strict";
import {RESOLUTION_REQUEST_TYPES, RESOLUTION_STATE_STATUS} from "../module/helpers/resolution-state.mjs";
import {createActionResolutionState, planStagedActionResolution, resumeStagedActionResolution} from "../module/resolvers/action-pipeline-resolver.mjs";
import {adjustDamageResult} from "../module/resolvers/damage-adjustment-resolver.mjs";
import {planDamageDurabilityMutations} from "../module/resolvers/damage-durability-resolver.mjs";
import {actionDefinitionToResolverInput, validateActionDefinition} from "../module/helpers/action-definitions.mjs";
import {damageProfileFromRuleElements} from "../module/helpers/rule-elements.mjs";
import {ruleIssues} from "../module/helpers/rule-builder.mjs";
import {evaluatePredicate} from "../module/helpers/predicates.mjs";
import {withEventNumbers} from "../module/helpers/value-expressions.mjs";
import {compoundFormula, createDamageRollRequest, normalizeRollResponseValue, rollBounds, rollFormulaForRequest} from "../module/helpers/rolls.mjs";
import {createPromptViewModel} from "../module/helpers/prompt-view-models.mjs";
import {damageFacts} from "../module/helpers/damage-facts.mjs";
import {ignoredDefenses} from "../module/helpers/combat-statistics.mjs";

// Only the globals needed to import the real Actor class.
globalThis.Actor = class {};
globalThis.foundry = {data: {fields: {}, ActiveEffectTypeDataModel: class {}}, utils: {isEmpty: value => Object.keys(value).length === 0}};
Math.clamp = (value, min, max) => Math.min(Math.max(value, min), max);
const {default: WildPathActor} = await import("../module/documents/actor.mjs");

const dice = (number, faces) => ({type: "dice", number, faces});
const constant = value => ({type: "constant", value});
const part = (id, expression, damageType="slashing", more={}) => ({id, expression, damageType, provenance: "additional", ...more});
const blade = (id, damage) => ({schemaVersion: 1, id: `action:${id}`, label: id, costs: {allOf: []},
  attack: {type: "melee", statistic: "weapon", defenseKey: "ac"}, damage});
const health = value => ({resources: {health: {value, max: value}}, pools: []});

/** Resolves an attack on each named creature: attack rolls take `d20s`, each damage roll the next of `rolls` (faces, or a total typed in). */
function strike(attack, {names=["orc"], d20s=[15, 15, 15], rolls=[], profiles={}}={}) {
  const definition = {...attack, targeting: {type: "multiple", required: true, count: names.length}};
  const events = [], asked = [], naturals = [...d20s], damage = [...rolls];
  const services = {reactions: {discover: ({event}) => { events.push(event); return {}; }}};
  const base = createActionResolutionState({id: "resolution:strike", actorSystem: health(20),
    action: {id: definition.id, type: "action", name: definition.label, system: {definition}}, source: {actorId: "actor-user", tokenId: "token-user"},
    targeting: {required: true, candidates: names.map(id => ({id, target: {id, actorId: `actor-${id}`, tokenId: `token-${id}`, disposition: "enemy",
      defenses: {ac: {value: 10}}}, actor: {id: `actor-${id}`}, disposition: "enemy", kind: "creature"}))}, attack: {modifierTotal: 0},
    durability: {targetSystems: Object.fromEntries(names.map(name => [`token-${name}`, health(100)])),
      adjustmentProfiles: Object.fromEntries(Object.entries(profiles).map(([name, profile]) => [`token-${name}`, profile]))}});
  let {state} = planStagedActionResolution({state: base, services});
  while ( state.pendingRequests.length ) {
    const request = state.pendingRequests[0], roll = request.payload.rollRequest;
    let value;
    if ( request.id.includes("attack") ) { const natural = naturals.shift(); value = {natural, die: natural, total: natural}; }
    else {
      asked.push(rollFormulaForRequest(roll).formula);
      const next = damage.shift();
      value = (typeof next === "number") ? {total: next} : {total: next.total, dice: next.dice};
    }
    const resumed = resumeStagedActionResolution({state, services, response: {resolutionId: state.id, requestId: request.id,
      type: RESOLUTION_REQUEST_TYPES.ROLL, value: {requestId: roll.id, resolutionId: state.id, type: roll.type, ...value}}});
    assert.equal(resumed.ok, true, JSON.stringify(resumed.state.errors));
    state = resumed.state;
  }
  assert.equal(state.status, RESOLUTION_STATE_STATUS.READY_TO_COMMIT, JSON.stringify(state.errors));
  const of = phase => events.find(event => (event?.type === "damage.applied") && (event.phase === phase));
  return {state, asked, coming: of("before"), taken: of("interrupt")};
}
const shown = (faces, ...results) => ({faces, number: results.length, results: results.map(result => (typeof result === "object") ? result : {result, active: true})});
const rolled = (total, ...terms) => ({total, dice: terms});
const asks = (event, predicate) => evaluatePredicate(predicate, {event}).ok;
const atLeast = (path, value) => ({atLeast: {path: `event.data.${path}`, value}});

test("a hit's event tells what its damage dice show: maximums, doubles, the weapon's own die and each part", () => {
  const ember = blade("ember-axe", [part("axe", dice(2, 6), "slashing", {provenance: "weapon-base"}), part("ember", dice(1, 4), "fire")]);
  const {coming, taken} = strike(ember, {rolls: [rolled(12, shown(6, 6, 6)), rolled(4, shown(4, 4))]});
  for ( const event of [coming, taken] ) {
    assert.deepEqual(event.data.dice, {count: 3, total: 16, first: 6, highest: 6, lowest: 4, maximum: 3, same: 2, shows: {4: 1, 6: 2},
      weapon: {count: 2, total: 12, first: 6, highest: 6, lowest: 6, maximum: 2, same: 2, shows: {6: 2}},
      parts: {axe: {count: 2, total: 12, first: 6, highest: 6, lowest: 6, maximum: 2, same: 2, shows: {6: 2}},
        ember: {count: 1, total: 4, first: 4, highest: 4, lowest: 4, maximum: 1, same: 1, shows: {4: 1}}}});
  }
  assert.equal(asks(taken, atLeast("dice.weapon.maximum", 1)), true, "the weapon's die shows its maximum");
  assert.equal(asks(taken, {oneOf: {path: "event.data.dice.parts.ember.first", values: [2, 4]}}), true, "an even number on the extra die");
  const mixed = strike(ember, {rolls: [rolled(7, shown(6, 5, 2)), rolled(1, shown(4, 1))]}).taken;
  assert.equal(asks(mixed, atLeast("dice.weapon.maximum", 1)), false);
  assert.equal(asks(mixed, atLeast("dice.same", 2)), false, "no doubles");
});

test("a typed total several faces could make tells only their number and sum: every face's predicate is false and an amount reading a face stays unfilled", () => {
  const {taken} = strike(blade("ember-axe", [part("axe", dice(2, 8))]), {rolls: [8]});
  assert.equal(taken.data.damage, 8);
  assert.deepEqual([taken.data.dice.count, taken.data.dice.total, "highest" in taken.data.dice], [2, 8, false]);
  assert.equal(asks(taken, atLeast("dice.maximum", 1)), false);
  assert.equal(asks(taken, {atMost: {path: "event.data.dice.lowest", value: 8}}), false);
  const reads = {damage: [part("again", {type: "context", path: "event.data.dice.highest"})]};
  assert.deepEqual(withEventNumbers(reads, taken), reads);
});

test("a typed total only one answer fits tells its faces, as a digital roll does; a maximized one shows none", () => {
  const typed = (expression, total, options) => strike(blade("ember-axe", [part("axe", expression, "slashing", {provenance: "weapon-base"})]),
    {rolls: [total], ...options}).taken.data.dice?.weapon;
  const plus = {type: "add", terms: [dice(1, 8), constant(3)]};
  assert.deepEqual([typed(plus, 11).maximum, typed(plus, 11).first, typed(plus, 5).first], [1, 8, 2]);
  assert.deepEqual([typed(dice(2, 6), 12).same, typed(dice(2, 6), 2).shows, typed(dice(2, 6), 7)], [2, {1: 2}, {count: 2, total: 7}]);
  assert.equal(typed({type: "multiply", terms: [constant(2), dice(1, 6)]}, 6), undefined, "a compound roll's total");
  const definition = {...blade("ember-axe", [part("axe", dice(1, 8))]), metadata: {maximized: true}};
  const {taken} = strike(definition, {});
  assert.deepEqual([taken.data.damage, "dice" in taken.data], [8, false], "not rolled");
});

test("damage is whole and never below 0, whatever its dice come to; the Action still resolves", () => {
  const minus = (first, second) => ({type: "subtract", terms: [first, second]});
  const dealt = (parts, rolls) => strike(blade("odd-maul", parts), {rolls}).taken?.data.damageByType ?? null;
  assert.equal(dealt([part("maul", minus(dice(1, 8), dice(1, 4)))], [-2]), null);
  assert.deepEqual(dealt([part("maul", minus(dice(1, 4), constant(2))), part("ember", dice(1, 6), "fire")], [-1, 3]), {fire: 3});
  assert.deepEqual(dealt([part("maul", {type: "multiply", terms: [dice(1, 8), constant(0.5)]})], [3.5]), {slashing: 3});
});

test("a compound roll's total its dice cannot make is refused, whoever tells it, with its bounds in the dialog", () => {
  const request = expression => createDamageRollRequest({id: "r", resolutionId: "x", formula: compoundFormula(expression), components: [{id: "maul", expression}],
    definition: {modifierTotal: 3}});
  const bounds = expression => { const {min, max} = rollBounds(request(expression)); return [min, max]; };
  assert.deepEqual(bounds({type: "multiply", terms: [constant(2), dice(1, 4)]}), [5, 11]);
  assert.deepEqual(bounds({type: "subtract", terms: [dice(1, 8), dice(1, 4)]}), [0, 10]);
  assert.deepEqual(bounds({type: "max", terms: [constant(1), {type: "divide", numerator: dice(2, 6), denominator: constant(4)}]}), [4, 6]);
  const doubled = request({type: "multiply", terms: [constant(2), dice(1, 4)]});
  assert.equal(normalizeRollResponseValue({total: 11}, {request: doubled}).ok, true);
  assert.equal(normalizeRollResponseValue({total: 900}, {request: doubled}).ok, false);
  const [control] = createPromptViewModel({id: "p", type: RESOLUTION_REQUEST_TYPES.ROLL, payload: {rollRequest: doubled}}).controls;
  assert.deepEqual([control.min, control.max], [5, 11]);
});

test("dice counts and tables are worked out on either side of a subtraction or division", () => {
  const counted = {type: "dice", number: {type: "add", terms: [constant(1), constant(1)]}, faces: 4};
  const table = {type: "table", key: constant(3), rows: {1: dice(2, 6)}};
  assert.deepEqual(strike(blade("maul", [part("maul", {type: "subtract", left: dice(2, 6), right: counted})]), {rolls: [3]}).asked, ["2d6 - 2d4"]);
  assert.deepEqual(strike(blade("maul", [part("maul", {type: "divide", left: table, right: constant(2)})]), {rolls: [3]}).asked, ["floor(2d6 / 2)"]);
});

test("a die rolled again or dropped does not count; a creature's own extra damage has its own part", () => {
  const component = (id, dice, more={}) => ({id, metadata: {rollRequestId: id, rollResult: {dice}, ...more}});
  const facts = damageFacts([{byDamageType: {fire: 9, cold: 0}, components: [
    component("a", [shown(8, {result: 1, active: false, rerolled: true}, 7)], {ruleId: "frost.brand"}),
    component("b", [shown(6, 3)], {subtract: true}),
    component("c", [shown(4, 1, 2)], {rerolledFaces: [4, 2]}), component("d", [shown(4, 3)], {rerolledFaces: null})]}]);
  assert.deepEqual([facts.damage, facts.damageByType, facts.dice.count, facts.dice.total, facts.dice.maximum], [9, {fire: 9}, 3, 13, 1]);
  assert.deepEqual(Object.keys(facts.dice.parts), ["frost-brand", "c"]);
});

test("damage by type is a number before and after defenses, each creature's own, and a shared roll's dice count once", () => {
  const ember = blade("ember-axe", [part("axe", dice(1, 8)), part("ember", dice(1, 6), "fire")]);
  const {coming, taken} = strike(ember, {names: ["orc", "goblin"], rolls: [rolled(8, shown(8, 8)), rolled(6, shown(6, 6))],
    profiles: {goblin: {resistances: ["fire"]}}});
  assert.deepEqual([coming.data.damage, coming.data.damageByType], [28, {slashing: 16, fire: 12}], "as rolled");
  assert.deepEqual([taken.data.damage, taken.data.damageByType], [25, {slashing: 16, fire: 9}], "after the goblin's Resistance");
  assert.deepEqual(taken.data.relations["token-goblin"].damageByType, {slashing: 8, fire: 3});
  assert.equal(taken.data.dice.count, 2, "one roll for both creatures");
  const reads = {damage: ["fire", "cold"].map(type => part(type, {type: "context", path: `event.data.damageByType.${type}`}))};
  const values = token => withEventNumbers(reads, taken, token).damage.map(entry => entry.expression.value);
  assert.deepEqual([values("token-user"), values("token-orc"), values("token-goblin")], [[9, 0], [6, 0], [3, 0]], "a type not dealt is 0");
});

test("dice multiplied, divided, bounded or taken away roll as written, not as their plain dice", () => {
  const cases = [
    [{type: "multiply", terms: [constant(2), dice(1, 4)]}, "2 * 1d4"],
    [{type: "max", terms: [constant(1), {type: "subtract", terms: [dice(1, 6), constant(2)]}]}, "max(1, 1d6 - 2)"],
    [{type: "min", terms: [dice(2, 6), constant(8)]}, "min(2d6, 8)"],
    [{type: "divide", numerator: dice(2, 6), denominator: constant(2)}, "floor(2d6 / 2)"],
    [{type: "subtract", terms: [dice(1, 8), dice(1, 4)]}, "1d8 - 1d4"],
    [{type: "multiply", terms: [dice(1, 3), dice(2, 6)]}, "1d3 * 2d6"]
  ];
  for ( const [expression, formula] of cases ) {
    const definition = blade("odd-maul", [part("maul", expression)]);
    assert.equal(validateActionDefinition(definition).ok, true, formula);
    const {asked, taken} = strike(definition, {rolls: [4]});
    assert.deepEqual([asked, taken.data.damage], [[formula], 4]);
  }
  // A sum of dice and flat parts is asked as it always was.
  assert.deepEqual(strike(blade("maul", [part("maul", {type: "add", terms: [dice(1, 8), constant(3)]})]), {rolls: [9]}).asked, ["1d8 + 3"]);
});

test("a Critical Hit doubles a multiplied roll's dice once, never its flat numbers", () => {
  const crit = expression => strike(blade("odd-maul", [part("maul", expression)]), {d20s: [20], rolls: [5]}).asked;
  assert.deepEqual(crit({type: "multiply", terms: [constant(2), dice(1, 4)]}), ["2 * 2d4"]);
  assert.deepEqual(crit({type: "multiply", terms: [dice(1, 3), dice(2, 6)]}), ["1d3 * 4d6"]);
});

test("reduceDamage names the types it takes from, or takes all; a bad shape is refused by name", () => {
  const issues = reduceDamage => validateActionDefinition({schemaVersion: 1, id: "action:ward", label: "Ward", costs: {allOf: []}, range: {type: "self"},
    targeting: {type: "self"}, rider: {reduceDamage}}).errors.map(error => error.path);
  for ( const good of [{dice: constant(4)}, {dice: dice(1, 8), types: ["fire"]}, {all: true}, {all: true, types: ["fire", "cold"]}] ) assert.deepEqual(issues(good), [], JSON.stringify(good));
  assert.deepEqual(issues({dice: constant(4), types: []}), ["rider.reduceDamage.types"]);
  assert.deepEqual(issues({dice: constant(4), types: "fire"}), ["rider.reduceDamage.types"]);
  assert.deepEqual(issues({all: "yes"}), ["rider.reduceDamage.all"]);
  assert.deepEqual(issues({all: true, dice: constant(4)}), ["rider.reduceDamage.all"]);
  for ( const none of [{types: ["fire"]}, {all: false}, {bonus: constant(2)}, {}] ) assert.deepEqual(issues(none), ["rider.reduceDamage.dice"], JSON.stringify(none));
});

test("a part with missOutcomePolicy deals half on a miss, counts as no hit, and leaves the other parts out", () => {
  const definition = blade("splashing-flail", [part("flail", constant(9), "acid", {missOutcomePolicy: "half"}), part("spikes", constant(5))]);
  const {state} = strike(definition, {d20s: [2]});
  assert.deepEqual(state.mutationPlans.filter(entry => entry.type === "durabilityDamage").map(entry => entry.plan.to), [96], "4 of 9, none of the 5");
  assert.equal(state.results.attackResolution.results[0].outcome, "miss");
});

const profileOf = (type, data) => damageProfileFromRuleElements([{ruleElements: [{schemaVersion: 1, id: "r", type, data}]}]);
const takes = (profile, causes, more={}) => adjustDamageResult({ok: true, target: {id: "t"}, components: [{id: "p", amount: 10, damageType: "piercing"}],
  total: 10, ...(causes ? {context: {causes}} : {})}, {...profile, ...more}).damageResult.total;

test("an Immunity that heals gives back what it stopped, from a creature's own Immunity too; one that is ignored heals nothing", () => {
  const golem = {...profileOf("GrantImmunity", {damageTypes: ["piercing"], heals: true})};
  const both = {...golem, immunities: [{damageTypes: ["piercing"]}, ...golem.immunities]};
  const hurt = {ok: true, target: {id: "t"}, components: [{id: "p", amount: 10, damageType: "piercing"}, {id: "f", amount: 4, damageType: "fire"}], total: 14};
  for ( const profile of [golem, both] ) {
    const {mutationPlans} = planDamageDurabilityMutations({damageResolution: {ok: true, results: [hurt]}, adjustments: profile,
      targetSystems: {t: {resources: {health: {value: 20, max: 40}}}}});
    assert.deepEqual(mutationPlans.map(({type, plan}) => [type, plan.to]), [["durabilityDamage", 16], ["durabilityAbsorption", 26]]);
  }
  assert.deepEqual(adjustDamageResult({...hurt, components: hurt.components.map(part => ({...part, ignoreImmunity: true}))}, golem).absorptionResults, []);
});

test("notFrom leaves some causes out: a Resistance to nonmagical attacks only", () => {
  const hide = profileOf("GrantResistance", {damageTypes: ["piercing"], from: ["attack"], notFrom: ["magical"]});
  assert.deepEqual([takes(hide, ["attack", "weapon"]), takes(hide, ["attack", "magical"]), takes(hide, ["save"])], [5, 10, 10]);
  assert.deepEqual([takes(profileOf("GrantImmunity", {damageTypes: ["piercing"], notFrom: ["magical"]}), null),
    takes(profileOf("GrantVulnerability", {damageTypes: ["piercing"], notFrom: ["spell"]}), ["spell"]),
    takes(profileOf("DamageReduction", {amount: 3, notFrom: ["magical"]}), ["attack"])], [0, 10, 7]);
  const valid = (type, data) => (ruleIssues([{schemaVersion: 1, id: "r", type, data}]).length === 0);
  assert.equal(valid("GrantResistance", {damageTypes: ["piercing"], notFrom: ["magical"]}), true);
  for ( const notFrom of ["magical", [], [3]] ) assert.equal(valid("GrantResistance", {damageTypes: ["piercing"], notFrom}), false, JSON.stringify(notFrom));
  // A weapon made magical by what is on it says so, though its Action has no such tag.
  const causes = magical => actionDefinitionToResolverInput(blade("spear", [part("spear", constant(4))]), {attack: {magical}}).damage.context.causes;
  assert.deepEqual([causes(true).includes("magical"), causes(false).includes("magical")], [true, false]);
});

test("an Action's own rules ignore Resistance or Immunity for it alone", () => {
  const actor = Object.assign(Object.create(WildPathActor.prototype), {id: "a", uuid: "Actor.a", effects: [], statuses: new Set(), flags: {}, system: {},
    allApplicableEffects: () => [], items: []});
  const rule = (outcome, damageTypes) => ({schemaVersion: 1, id: outcome, type: "RollOutcome", data: {outcome, domains: ["damage"], damageTypes}});
  const item = {id: "lance", type: "action", system: {active: true, ruleElements: [rule("ignore-resistance", ["piercing"]), rule("ignore-immunity", ["piercing"])]}};
  actor.items.push(item);
  const ignored = ignoredDefenses(actor, {attack: {type: "melee", statistic: "weapon"}, item});
  assert.deepEqual(ignored, {ignoresResistance: ["piercing"], ignoresImmunity: ["piercing"]});
  assert.equal(ignoredDefenses(actor, {attack: {type: "melee", statistic: "weapon"}}), null, "another Action's damage: no");
  assert.equal(takes(profileOf("GrantResistance", {damageTypes: ["piercing"]}), ["attack"], ignored), 10);
  assert.equal(takes(profileOf("GrantImmunity", {damageTypes: ["piercing"]}), ["attack"], ignored), 10);
  assert.equal(takes(profileOf("GrantImmunity", {damageTypes: ["piercing"]}), ["attack"], {ignoresResistance: ["piercing"]}), 0, "Immunity holds against ignored Resistance");
  assert.equal(ruleIssues([rule("ignore-immunity", ["piercing"])]).length, 0);
  assert.equal(ruleIssues([rule("ignore-immunity")]).length, 1, "its types are asked for");
});
