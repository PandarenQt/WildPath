import {test} from "node:test";
import assert from "node:assert/strict";
import {RESOLUTION_REQUEST_TYPES} from "../module/helpers/resolution-state.mjs";
import {createActionResolutionState, planStagedActionResolution, resumeStagedActionResolution} from "../module/resolvers/action-pipeline-resolver.mjs";
import {resolveAttackAgainstDefense} from "../module/resolvers/attack-resolver.mjs";
import {evaluateRuleElement} from "../module/helpers/rule-elements.mjs";
import {evaluatePredicate} from "../module/helpers/predicates.mjs";
import {createRollResultFromManualInput, rollFormulaForRequest, rollResultToResolverRoll} from "../module/helpers/rolls.mjs";
import {createPromptViewModel} from "../module/helpers/prompt-view-models.mjs";
import "./fixtures/foundry-actor-globals.mjs";

const {default: WildPathActor} = await import("../module/documents/actor.mjs");
const {actionCombatStatistics, attackForcedOutcome, attackProficient} = await import("../module/helpers/combat-statistics.mjs");
const {actionDefinitionToResolverInput, withRuleCriticalDice} = await import("../module/helpers/action-definitions.mjs");
const {ineligibleTarget, targetFacts} = await import("../module/adapters/foundry-v14-senses.mjs");

const dice = (number, faces) => ({type: "dice", number, faces});
const part = (id, expression, damageType, provenance="additional") => ({id, expression, damageType, provenance});
const rule = (type, data, predicate=null) => ({schemaVersion: 1, id: `${type}-${JSON.stringify(data).length}`, type, data, ...(predicate ? {predicate} : {})});
const outcome = (name, domains, more={}, predicate=null) => rule("RollOutcome", {outcome: name, domains, ...more}, predicate);
function creature(rules=[], more={}) {
  const actor = Object.assign(Object.create(WildPathActor.prototype), {id: "ana", uuid: "Actor.ana", effects: [], statuses: new Set(), flags: {},
    items: [{id: "f", uuid: "Actor.ana.Item.f", type: "feature", system: {active: true, modifiers: [], ruleElements: rules}}],
    system: {attributes: {prof: 2}, abilities: {}, training: {weapons: [], tools: []}, ...more}});
  actor.allApplicableEffects = () => [];
  return actor;
}
const maul = {schemaVersion: 1, id: "action:maul", label: "Maul", costs: {allOf: []}, targeting: {type: "multiple", required: true, count: 2},
  attack: {type: "melee", statistic: "weapon", defenseKey: "ac"}, damage: [part("maul", dice(1, 8), "slashing", "weapon-base"), part("ember", dice(1, 6), "fire")]};

/** Resolves the maul with `actor`'s rules on two creatures; returns each attack's outcome and the damage formulas asked for. */
function strike(actor, {rolls, rollMode="normal", outcomesByTarget=null}={}) {
  const statistics = actionCombatStatistics(actor, maul, {turn: "c:1:0"});
  const names = ["orc", "wolf"];
  const input = actionDefinitionToResolverInput(maul, {actorSystem: actor.system, ...(statistics.damage ? {damage: statistics.damage} : {})});
  const state = createActionResolutionState({id: "resolution:maul", actorSystem: {resources: {}, pools: []},
    action: {id: maul.id, type: "action", name: "Maul", system: {definition: maul}}, source: {actorId: "ana", tokenId: "t-ana"},
    targeting: {required: true, candidates: names.map(id => ({id, target: {id, actorId: id, tokenId: `t-${id}`, defenses: {ac: {value: 10}}}, actor: {id}, kind: "creature"}))},
    attack: {modifierTotal: 0, rollMode, policy: statistics.attack.policy, ...(outcomesByTarget ? {outcomesByTarget} : {})},
    damage: statistics.damage ?? input.damage});
  let current = planStagedActionResolution({state}).state;
  const asked = [], requests = [], results = [];
  const queue = [...rolls];
  while ( current.pendingRequests.length ) {
    const [request] = current.pendingRequests, roll = request.payload.rollRequest;
    let value;
    if ( request.id.includes("attack") ) {
      requests.push(roll);
      const next = queue.shift();
      // Digital faces as given; a typed d20 as the physical dice provider reads it.
      value = next.dice ? {total: next.natural, ...next} : createRollResultFromManualInput({request: roll, input: next}).result;
    }
    else { asked.push(rollFormulaForRequest(roll).formula); value = {total: 4}; }
    const resumed = resumeStagedActionResolution({state: current, response: {resolutionId: current.id, requestId: request.id, type: RESOLUTION_REQUEST_TYPES.ROLL,
      value: {requestId: roll.id, resolutionId: current.id, type: roll.type, ...value}}});
    assert.equal(resumed.ok, true, JSON.stringify(resumed.state.errors));
    current = resumed.state;
  }
  results.push(...current.results.attackResolution.results.map(result => result.outcome));
  return {asked, requests, results};
}

test("critical-undoubled: a Critical Hit doubles the extra dice alone; critical-dice still adds; without it all are doubled", () => {
  const twenty = {rolls: [{natural: 20}]};
  const formulas = rules => strike(creature(rules), twenty).asked.sort();
  const plain = formulas([]), undoubled = formulas([outcome("critical-undoubled", ["damage.weapon"])]);
  assert.ok(plain.includes("2d8") && plain.includes("2d6"), plain.join());
  assert.ok(undoubled.includes("1d8") && undoubled.includes("2d6"), undoubled.join());
  const added = formulas([outcome("critical-undoubled", ["damage.weapon"]), outcome("critical-dice", ["damage.weapon"], {dice: 1, damageTypes: ["slashing"]})]);
  assert.ok(added.includes("2d8") && added.includes("2d6"), added.join());
});

test("critical-undoubled with one of two targets critically hit: only the extra dice are rolled again for it", () => {
  const formulas = rules => strike(creature(rules), {rolls: [{natural: 14}], outcomesByTarget: {"t-orc": "critical-on-hit"}}).asked.sort();
  assert.deepEqual(formulas([]), ["1d6", "1d6", "1d8", "1d8"]);
  assert.deepEqual(formulas([outcome("critical-undoubled", ["damage"])]), ["1d6", "1d6", "1d8"]);
  assert.deepEqual(formulas([outcome("critical-undoubled", ["damage"]), outcome("critical-dice", ["damage"], {dice: 2})]), ["1d6", "1d6", "1d8", "2d8"]);
});

test("the roll dialog asks a physical roller of doubles with a checkbox, and its answer makes them", async t => {
  const previous = globalThis.game;
  globalThis.game = {i18n: {localize: key => key, format: key => key}};
  t.after(() => { globalThis.game = previous; });
  const {createFoundryV14PromptAdapter} = await import("../module/adapters/foundry-v14-prompt-adapter.mjs");
  const [rollRequest] = strike(creature([outcome("critical-on-doubles", ["attack"])]), {rollMode: "advantage", rolls: [{natural: 14}]}).requests;
  const typed = async doubles => {
    let content = "";
    const adapter = createFoundryV14PromptAdapter({DialogV2: {input: async options => { content = options.content; return {natural: 14, doubles}; }}});
    const {value} = await adapter.request({id: rollRequest.id, resolutionId: rollRequest.resolutionId, type: "roll", payload: {rollRequest}}, {isGM: true});
    assert.match(content, /name="doubles" type="checkbox"/);
    return rollResultToResolverRoll(createRollResultFromManualInput({request: rollRequest, input: value}).result).doubles;
  };
  assert.deepEqual([await typed(true), await typed(false)], [14, undefined]);
});

test("critical-dice naming several types adds its dice once, to the first part it names that is dealt; an absent type to none", () => {
  const formulas = damageTypes => strike(creature([outcome("critical-dice", ["damage"], {dice: 1, damageTypes})]), {rolls: [{natural: 20}]}).asked;
  for ( const [damageTypes, expected] of [[["fire", "slashing"], ["3d8", "2d6"]], [["fire", "cold"], ["2d8", "3d6"]], [["cold"], ["2d8", "2d6"]]] ) {
    const asked = formulas(damageTypes);
    assert.ok(expected.every(formula => asked.includes(formula)));
  }
});

test("critical-dice worked out again after a draw: the first part left gets them, and a part drawn twice gets them once", () => {
  const entry = [{dice: 1, damageTypes: ["fire", "cold"]}];
  const [fire, cold] = withRuleCriticalDice([part("a", dice(1, 6), "fire"), part("b", dice(1, 6), "cold")], entry);
  const counts = parts => withRuleCriticalDice(parts, entry).map(component => component.metadata?.criticalDice);
  assert.deepEqual([counts([cold]), counts([fire, cold, {...fire, id: "a:2"}])], [[1], [1, undefined, undefined]]);
});

test("reroll-damage-die keeps its types, and counts the extra damage a rule adds", () => {
  const extra = rule("ExtraDamage", {domains: ["damage"], damageType: "cold", expression: dice(1, 4)});
  const reroll = damageTypes => actionCombatStatistics(creature([extra, outcome("reroll-damage-die", ["damage"], {count: 1, damageTypes})]), maul, {turn: null}).damage.rerollDice;
  assert.deepEqual([reroll(["cold"]), reroll(["acid"])], [[{count: 1, damageTypes: ["cold"]}], undefined]);
});

test("critical-on-doubles: a hit whose two d20s match is critical, typed or rolled; never without Advantage or on a miss", () => {
  const twin = creature([outcome("critical-on-doubles", ["attack"])]);
  const typed = strike(twin, {rollMode: "advantage", rolls: [{natural: 14, doubles: true}]});
  assert.deepEqual(typed.results, ["criticalHit", "criticalHit"], "the roll its two targets share");
  assert.equal(typed.requests[0].expected.asksDoubles, true);
  const [control] = createPromptViewModel({id: "p", type: RESOLUTION_REQUEST_TYPES.ROLL, payload: {rollRequest: typed.requests[0]}}).controls;
  assert.ok(control.doubles, "the dialog asks for it");
  const two = (...faces) => ({natural: Math.max(...faces), dice: [{faces: 20, number: 2, results: faces.map((result, index) => ({result, active: index === 0, discarded: index > 0}))}]});
  const face = roll => strike(twin, {rollMode: "advantage", rolls: [roll]}).results[0];
  assert.deepEqual([face(two(12, 12)), face(two(13, 12)), face({natural: 14}), face({natural: 4, doubles: true})], ["criticalHit", "hit", "hit", "miss"]);
  assert.deepEqual(strike(twin, {rolls: [{natural: 14, doubles: true}]}).results, ["hit", "hit"], "one d20");
  const plain = strike(creature(), {rollMode: "advantage", rolls: [{natural: 14, doubles: true}]});
  assert.deepEqual([plain.results, plain.requests[0].expected.asksDoubles], [["hit", "hit"], undefined], "nobody asks without the rule");
  const changed = resolveAttackAgainstDefense({roll: {total: 15, die: 15, doubles: 12}, defense: {value: 10}, policy: {criticalOnDoubles: true}});
  assert.equal(changed.outcome, "hit", "a d20 set to another number is no double");
  assert.equal(rollResultToResolverRoll({natural: 7, total: 7, rollMode: "normal", dice: two(7, 7).dice}).doubles, undefined);
});

test("no-critical: a natural 20 is a plain hit on that target alone, and wins over critical-on-hit", () => {
  assert.deepEqual(strike(creature(), {rolls: [{natural: 20}], outcomesByTarget: {"t-orc": "no-critical"}}).results, ["hit", "criticalHit"]);
  const warded = creature([outcome("no-critical", ["attacked"])]);
  assert.deepEqual([attackForcedOutcome(warded, {type: "melee"}), attackForcedOutcome(creature(), {type: "melee"})], ["no-critical", null]);
  const safe = creature([outcome("critical-on-hit", ["attacked"]), outcome("no-critical", ["attacked"]), outcome("automatic-miss", ["attacked"])]);
  assert.equal(attackForcedOutcome(safe, {type: "ranged"}), "automatic-miss", "a miss wins over both");
  assert.equal(attackForcedOutcome(creature(), {type: "melee", attacker: creature([outcome("no-critical", ["attack.weapon"])]), definition: maul}), "no-critical", "the attacker's own");
  const dazed = creature([outcome("automatic-miss", ["attack"])]);
  assert.equal(attackForcedOutcome(creature(), {type: "melee", attacker: dazed, definition: maul}), "automatic-miss", "its own attacks miss");
});

test("a forced outcome on a check asks no roll; one on Initiative or an unread domain is refused by name", () => {
  const definition = {schemaVersion: 1, id: "action:climb", label: "Climb", costs: {allOf: []}, targeting: {type: "self"}, check: {skill: "athletics", dc: {value: 30}}};
  const climb = forced => planStagedActionResolution({id: "resolution:climb", actorSystem: {resources: {}, pools: []}, source: {actorId: "ana"},
    action: {id: definition.id, type: "action", name: "Climb", system: {definition}}, check: {modifier: 0, ...(forced ? {outcome: forced} : {})}}).state;
  assert.equal(climb(null).pendingRequests.length, 1);
  for ( const [forced, success] of [["automatic-success", true], ["automatic-failure", false]] ) {
    const state = climb(forced);
    assert.deepEqual([state.pendingRequests.length, state.results.checkResolution.success], [0, success], forced);
  }
  const issue = (...args) => { const result = evaluateRuleElement(outcome(...args)); return result.ok ? null : JSON.stringify(result); };
  assert.match(issue("automatic-failure", ["initiative"]), /not read on initiative/);
  assert.match(issue("evasion", ["check"]), /not read on check/);
  assert.match(issue("critical-on-doubles", ["attacked"]), /not read on attacked/);
  assert.equal(issue("automatic-failure", ["check.stealth"]), null);
  assert.equal(issue("minimum-natural", ["check", "initiative"], {threshold: 10}), null, "an older rule keeps working where it is read");
  assert.match(issue("no-critical", ["attacked", "initiative"]), /not read on initiative/);
  assert.match(issue("roll-twice", ["healing.hitDie", "healing"]), /not read on healing/);
  assert.match(issue("minimum-die", ["healing.hitDie"], {threshold: 1}), /threshold from 2 to 12/);
  assert.deepEqual([issue("roll-twice", ["healing.hitDie"]), issue("minimum-die", ["healing.hitDie"], {threshold: 3})], [null, null]);
});

test("a replacing die is compared by its worked-out average: max, min, multiply and divide too", () => {
  const swap = expression => actionCombatStatistics(creature([rule("ExtraDamage", {domains: ["damage"], replacesBase: true, expression})]), maul, {turn: null}).damage?.baseExpression ?? null;
  const twice = {type: "multiply", terms: [{type: "constant", value: 2}, dice(1, 8)]};
  assert.deepEqual([swap(twice), swap({type: "max", terms: [dice(1, 12), dice(1, 4)]})?.type, swap(dice(1, 4))], [twice, "max", null]);
});

test("proficientTool: any case, a rule's grant too, half is none; a weapon by a Proficiency rule", () => {
  const knows = (actor, tool="Glass Lute") => evaluatePredicate({proficientTool: tool}, {actor, actorSystem: actor.system}).ok;
  assert.equal(knows(creature([], {training: {tools: ["glass lute"]}})), true);
  assert.equal(knows(creature([], {training: {tools: ["clay drum"]}})), false);
  assert.equal(knows(creature([rule("Proficiency", {domains: ["tool.Glass Lute"], level: "proficient"})], {training: {tools: []}})), true);
  assert.equal(knows(creature([rule("Proficiency", {domains: ["tool.glass lute"], level: "half"})], {training: {tools: []}})), false);
  assert.deepEqual([knows(creature([], {training: {tools: ["smith"]}}), "smith's tools"), knows(creature([], {training: {tools: ["Smith's Tools"]}}), "smith")], [true, true],
    "a tool of the table by its key or its name");
  // A proficiency that asks for the same tool ends its own question.
  assert.equal(knows(creature([rule("Proficiency", {domains: ["tool.smith"]}, {proficientTool: "smith's tools"})], {training: {tools: []}}), "smith"), false);
  assert.equal(evaluatePredicate({proficientTool: ""}, {actor: creature()}).ok, false, "no tool named");
  // A bonus gated on it, read through the real Actor.
  const bard = creature([rule("Modifier", {domains: ["check"], value: 2}, {proficientTool: "Glass Lute"})], {training: {tools: ["Glass Lute"]}});
  assert.equal(bard.getStatistic("check").totalModifier, 2);
  const swings = rules => attackProficient(creature(rules, {training: {weapons: ["simple"]}}), {proficient: true, weapon: {category: "martial", base: "maul"}});
  assert.deepEqual([swings([]), swings([rule("Proficiency", {domains: ["weapon.martial"], level: "proficient"})]),
    swings([rule("Proficiency", {domains: ["weapon.maul"], level: "proficient"})])], [false, true, true]);
});

test("an attack's facts of its target: side, immunities and place; targeting.eligible reads immunities by name", () => {
  const token = (id, disposition, rules=[]) => ({id, disposition, x: 0, y: 0, actor: creature(rules)});
  const ana = token("a", 1), orc = token("o", -1, [rule("ConditionImmunity", {conditions: ["charmed"]})]), cat = token("c", 0), friend = token("f", 1);
  const facts = other => targetFacts(ana, other, {attacker: ana.actor, target: other.actor, game: {}});
  assert.deepEqual([orc, cat, friend].map(other => { const {targetHostile, targetFriendly, ownTurn} = facts(other); return [targetHostile, targetFriendly, ownTurn]; }),
    [[true, false, false], [false, false, false], [false, true, false]]);
  assert.deepEqual([facts(orc).targetImmune, facts(friend).targetImmune], [{charmed: true}, {}]);
  const charmable = {not: {equals: {path: "immune.charmed", value: true}}};
  assert.deepEqual([ineligibleTarget(charmable, orc, ana), ineligibleTarget(charmable, cat, ana)], [true, false]);
});
