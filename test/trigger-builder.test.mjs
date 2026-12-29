import {test} from "node:test";
import {readFileSync, readdirSync} from "node:fs";
import assert from "node:assert/strict";
import {WILDPATH} from "../module/config.mjs";
import {addRule, defaultRule, removeRule, ruleGaps, ruleIssues, rowsToRules, rulesToRows} from "../module/helpers/rule-builder.mjs";
import {TRIGGER_MOMENTS, ownReactionRule, runsByItself, withoutOwnReaction} from "../module/helpers/trigger-builder.mjs";
import {validateActionDefinition} from "../module/helpers/action-definitions.mjs";
import {createAutomationEvent, evaluateTrigger} from "../module/helpers/automation-events.mjs";
import {reactionTargetTokenId} from "../module/resolvers/reaction-resolver.mjs";
import {createFoundryReactionProvider} from "../module/adapters/foundry-v14-reaction-provider.mjs";
import {automationTriggers, createFoundryAutomationDispatcher} from "../module/adapters/foundry-v14-automation-dispatcher.mjs";
import {withEventNumbers} from "../module/helpers/value-expressions.mjs";
import {attackTags} from "../module/helpers/combat-statistics.mjs";
import {attackEventTags} from "../module/resolvers/action-pipeline-resolver.mjs";
import {readPack} from "../scripts/content/packs.mjs";

const abilities = Object.keys(WILDPATH.ABILITIES);
/** Submit rows by index, each `{field: value}`; a Trigger's Action is `action: {damage: {0: {formula}}}`, as a form posts it. */
const submit = (rules, changes, label="Ember Charm") => rowsToRules(changes, rules, {abilities, label});
const edit = (rules, row) => {
  const result = submit(rules, {0: row});
  assert.deepEqual(result.errors, []);
  assert.deepEqual(ruleIssues(result.ruleElements), []);
  const [rule] = result.ruleElements;
  if ( rule.data.action ) assert.deepEqual(validateActionDefinition(rule.data.action).errors ?? [], [], "the engine accepts its Action");
  assert.deepEqual(ruleGaps(result.ruleElements, {abilities}), [], "the row can show all it wrote");
  return result.ruleElements;
};
const fresh = () => edit([defaultRule("bonus", "rule-1")], {kind: "trigger"});
const when = (moment, row={}) => edit(fresh(), {when: moment, ...row});
/** What a sheet posts for untouched rows: every shown value, the blank rows included. */
const posted = rows => Object.fromEntries(rows.map((row, index) => [index, structuredClone(row)]));

const feature = rules => ({id: "charm", name: "Ember Charm", type: "feature", system: {active: true, ruleElements: rules}});
const token = (id, items=[], statuses=[]) => ({id, uuid: `Scene.s.Token.${id}`, disposition: id === "foe" ? -1 : 1,
  actor: {id: `actor-${id}`, uuid: `Actor.${id}`, items, effects: [], statuses: new Set(statuses), system: {}}});

/** The reaction trigger the provider makes of `rules` on `hero`, while `acting` acts. */
function reaction(rules, acting="hero", statuses=[]) {
  const tokens = [token("hero", [feature(rules)], statuses), token("foe")];
  const services = createFoundryReactionProvider({resolve: () => null})({scene: {grid: {distance: 5}, tokens},
    token: tokens.find(entry => entry.id === acting)});
  return (services.reactions?.triggers ?? []).find(trigger => trigger.id.includes(":charm:")) ?? null;
}
const event = (type, source, target, tags=[]) => createAutomationEvent({type, phase: "interrupt", source: {tokenId: source},
  targets: [{tokenId: target}], tags});

/** Dispatch an event to a creature carrying `rules` through the real dispatcher: the Actions it ran. */
async function dispatched(rules, type, data={}, {statuses=[], owners=null}={}) {
  const runs = [];
  const coordinator = {resolveAuthorityAction: async ({resolved, onComplete}) => {
    runs.push(resolved);
    onComplete({state: {status: "completed"}});
    return {ok: true};
  }};
  const automation = createFoundryAutomationDispatcher({game: {user: {id: "gm"}, users: {activeGM: {id: "gm"}, values: () => []}},
    coordinator, resolveAction: async ({intent, action}) => ({ok: true, intent, action}), logger: {warn() {}}});
  const actor = {...token("hero", [feature(rules)], statuses).actor, getDependentTokens: () => []};
  await automation.dispatch(type, {actor, data, ...(owners ? {owners} : {})});
  return runs;
}

test("a new Trigger row: each hit deals 1d6 more Fire damage, named for its Item, and a condition row's while moves into it", () => {
  const [rule] = fresh();
  assert.deepEqual(rule, {schemaVersion: 1, id: "rule-1", type: "Trigger", data: {kind: "reaction", event: "attack.hit",
    match: {phase: "interrupt", sourceTokenId: "{self}"}, policy: "always", action: {schemaVersion: 1, id: "action:rule-1", label: "Ember Charm",
      costs: {allOf: []}, damage: [{id: "damage-1", expression: {type: "dice", number: 1, faces: 6}, damageType: "fire", provenance: "additional"}],
      range: {type: "special"}, targeting: {type: "single", required: true, count: 1}}}});
  const gated = edit([{...defaultRule("bonus", "a"), predicate: {hasCondition: "prone"}}], {kind: "trigger"});
  assert.equal(gated[0].predicate, undefined, "the engine reads no condition at a Trigger's root");
  assert.equal(gated[0].data.whileStatus, "prone");
});

test("a hit can be asked to be with the Trigger's own Item: a Bite's fires on the Bite, a two-attack dagger's on both its attacks", () => {
  const rules = when("hit", {withThis: true, attack: "melee"});
  assert.deepEqual(rules[0].data.match, {phase: "interrupt", sourceTokenId: "{self}", tagsAll: ["melee", "item:{item}"]});
  const [row] = rulesToRows(rules, {abilities});
  assert.deepEqual([row.withThis, row.attack, row.headReadOnly, row.partial], [true, "melee", false, false], "its timing stays editable");
  assert.deepEqual(edit(rules, {withThis: false})[0].data.match.tagsAll, ["melee"]);
  assert.deepEqual(edit(when("critical", {withThis: true}), {oncePerTurn: true})[0].data.match.tagsAll, ["critical", "item:{item}"]);
  assert.equal(edit(rules, {when: "struck"})[0].data.match.tagsAll.includes("item:{item}"), false, "another's attack is not with it");
  const dealt = {...rules[0], data: {...rules[0].data, event: "damage.applied"}};
  assert.equal(rulesToRows([dealt], {abilities})[0].headReadOnly, true, "a save's damage names no Item, so only a hit is offered it");

  // A stat block's Bite and Claw of no weapon kind, and gear bringing a dagger's stab and throw.
  const any = when("hit");
  const attack = (id, type, own=[], extra={}, weapon=null) => ({id, name: id, type: "action", ...extra,
    system: {active: true, ruleElements: own, definition: {schemaVersion: 1, id: `action:${id}`, costs: {allOf: []}, attack: {type, statistic: "weapon", ...(weapon ? {weapon} : {})}}}});
  const brought = {flags: {wildpath: {grantedBy: "dagger"}}};
  const dagger = {category: "simple", base: "dagger"};
  /** The Items whose Triggers answer a hit with `used`, as attackTags names it. */
  const answers = (items, used) => {
    const hero = token("hero", items);
    const {itemIds} = attackTags(hero.actor, used.system.definition, {item: used});
    const services = createFoundryReactionProvider({resolve: () => null})({scene: {grid: {distance: 5}, tokens: [hero, token("foe")]}, token: hero});
    const hit = event("attack.hit", "hero", "foe", attackEventTags({actionDefinition: used.system.definition}, {attack: {itemIds}}));
    return services.reactions.triggers.filter(trigger => evaluateTrigger(trigger, hit).ok).map(trigger => trigger.id.split(":")[2]);
  };
  const bite = attack("bite", "melee", rules), claw = attack("claw", "melee", any), sting = attack("sting", "melee");
  assert.deepEqual([bite, claw, sting].map(used => answers([bite, claw, sting], used)), [["bite", "claw"], ["claw"], ["claw"]], "one without the tag as before");
  const gear = {id: "dagger", name: "Venom Dagger", type: "gear", system: {active: true, ruleElements: when("hit", {withThis: true})}};
  const stab = attack("stab", "melee", when("hit", {withThis: true}), brought, dagger), thrown = attack("thrown", "ranged", [], brought, dagger), bow = attack("bow", "ranged");
  assert.deepEqual([stab, thrown, bow].map(used => answers([gear, stab, thrown, bow], used)), [["dagger", "stab"], ["dagger", "stab"], []]);
  // A species' Bite and Claw are two attacks, though one Item gave both.
  const given = {flags: {wildpath: {grantedBy: "species"}}};
  const [fang, talon] = [attack("fang", "melee", rules, given), attack("talon", "melee", [], given)];
  assert.deepEqual([fang, talon].map(used => answers([{id: "species", type: "species", system: {}}, fang, talon], used)), [["fang"], []]);
});

test("every moment writes a Trigger its row reads back whole, for each creature it can act on", () => {
  for ( const [moment, {who}] of Object.entries(TRIGGER_MOMENTS) ) for ( const each of who ) {
    const rules = when(moment, {who: each, radius: "20", while: "prone", ask: true, every: "10", everyUnits: "minutes"});
    const [row] = rulesToRows(rules, {abilities});
    assert.deepEqual([row.when, row.who, row.while, row.ask, row.headReadOnly, row.partial], [moment, each, "prone", true, false, false], `${moment} ${each}`);
    if ( ["others", "enemies"].includes(each) ) assert.deepEqual([row.radius, rules[0].data.around], [20, {radius: 20, affects: each}]);
    const same = submit(rules, posted([row]));
    assert.deepEqual([same.changed, same.ruleElements === rules], [false, true], `${moment}: an unchanged form writes nothing`);
  }
});

test("attack moments fire through the reaction provider on the right attack only, at the right creature", () => {
  const fires = (rules, acting, ...facts) => {
    const trigger = reaction(rules, acting);
    return trigger ? evaluateTrigger(trigger, event(...facts), {}).ok : false;
  };
  const melee = when("hit", {attack: "melee"});
  assert.equal(fires(melee, "hero", "attack.hit", "hero", "foe", ["hit", "melee", "weapon"]), true);
  assert.equal(fires(melee, "hero", "attack.hit", "hero", "foe", ["hit", "ranged"]), false);
  assert.equal(fires(melee, "foe", "attack.hit", "foe", "hero", ["hit", "melee"]), false, "not another's hit");
  assert.equal(fires(when("critical"), "hero", "attack.hit", "hero", "foe", ["hit", "melee"]), false);
  assert.equal(fires(when("critical"), "hero", "attack.hit", "hero", "foe", ["hit", "melee", "critical"]), true);
  const struck = when("struck");
  assert.equal(fires(struck, "foe", "attack.hit", "foe", "hero", ["hit"]), true);
  const hurt = when("damagedBy");
  assert.equal(fires(hurt, "foe", "damage.applied", "foe", "hero"), true);
  assert.equal(fires(hurt, "hero", "damage.applied", "hero", "hero"), false, "not what it does to itself");
  const target = (rules, acting, ...facts) => reactionTargetTokenId(reaction(rules, acting).reaction.action, "hero", event(...facts));
  assert.equal(target(melee, "hero", "attack.hit", "hero", "foe"), "foe", "the creature hit");
  assert.equal(target(struck, "foe", "attack.hit", "foe", "hero"), "foe", "the attacker");
  assert.equal(target(edit(struck, {who: "owner"}), "foe", "attack.hit", "foe", "hero"), "hero", "its owner");
});

test("ask, once per turn, a pool cost and a condition reach the reaction's offer", () => {
  const rules = when("hit", {ask: true, oncePerTurn: true, while: "prone", action: {costs: {0: {capability: "embers"}}}});
  assert.equal(reaction(rules), null, "not while its condition is missing");
  const trigger = reaction(rules, "hero", ["prone"]);
  assert.equal(trigger.metadata.reactionPolicy, undefined, "asked");
  assert.equal(trigger.payload.once.key, "charm-rule-1");
  assert.deepEqual(trigger.reaction.cost.allOf.map(({capability, amount}) => [capability, amount]), [["embers", 1]]);
  assert.equal(reaction(fresh()).metadata.reactionPolicy, "always");
  const free = edit(rules, {action: {costs: {0: {capability: ""}}}});
  assert.deepEqual(free[0].data.action.costs, {allOf: []}, "a cleared cost is none, never the Reaction a missing one means");
});

test("a round's and an hour's row write which rounds and which hour, and read them back", () => {
  const rounds = when("roundEnd", {fromRound: "3", everyRounds: "2"});
  assert.deepEqual(rounds[0].data.rounds, {from: 3, every: 2});
  assert.equal("rounds" in when("roundStart")[0].data, false, "each round");
  assert.equal("rounds" in edit(rounds, {when: "turnStart"})[0].data, false);
  const dawn = when("hour", {hour: "6"});
  assert.deepEqual([dawn[0].data.at, dawn[0].data.every], [6, undefined]);
  const [first, second] = [rounds, dawn].map(rules => rulesToRows(rules, {abilities})[0]);
  assert.deepEqual([first.fromRound, first.everyRounds, second.when, second.hour], [3, 2, "hour", 6]);
});

test("the other moments run through the automation dispatcher, only on their own event", async () => {
  const raised = {damaged: ["damage.taken", {damageTaken: {fire: true}}], turnStart: ["turn.started"], turnEnd: ["turn.ended"],
    bloodied: ["damage.subjected", {damage: 6, becameBloodied: true}], initiative: ["initiative.rolled"], shortRest: ["rest.completed", {restType: "shortRest"}], longRest: ["rest.completed", {restType: "longRest"}],
    anyRest: ["rest.completed", {restType: "longRest"}], poolEmpty: ["pool.changed", {resourceId: "embers", from: 1, to: 0}],
    drops: ["creature.dropped", {killed: true}], healed: ["healing.received", {amount: 4, overheal: 0}], reached: ["action.received", {self: false}],
    saveFailed: ["test.resolved", {test: "save", success: false}], saveMade: ["test.resolved", {test: "save", success: true}],
    checkFailed: ["test.resolved", {test: "check", success: false}], checkMade: ["test.resolved", {test: "check", success: true}],
    natural1: ["test.resolved", {test: "attack", natural: 1}], natural20: ["test.resolved", {test: "save", natural: 20}], doubles: ["test.resolved", {test: "attack", doubles: true}],
    deathSaveFailed: ["deathSave.resolved", {success: false}], deathSaveMade: ["deathSave.resolved", {success: true}],
    equipped: ["gear.equipped"], attuned: ["gear.attuned"], ended: ["effect.ended"], every: ["time.elapsed", {seconds: 1200}],
    hour: ["time.elapsed", {seconds: 7200, worldTime: 86400 + 3600}], roundStart: ["round.started", {round: 1}], roundEnd: ["round.ended", {round: 1}], downed: ["creature.downed"], landed: ["fall.landed", {feet: 30, damage: 9, landedOn: 0}]};
  for ( const [moment, [type, data]] of Object.entries(raised) ) {
    const runs = await dispatched(when(moment, {every: "10", pool: "embers"}), type, data);
    assert.equal(runs.length, moment === "every" ? 2 : 1, moment);
    assert.equal(runs[0].intent.targetRefs[0].actorRef, "Actor.hero", moment);
  }
  assert.equal((await dispatched(when("shortRest"), "rest.completed", {restType: "longRest"})).length, 0);
  assert.equal((await dispatched(when("every", {every: "1", everyUnits: "hours"}), "time.elapsed", {seconds: 1200})).length, 0);
  assert.equal((await dispatched(when("poolEmpty", {pool: "embers"}), "pool.changed", {resourceId: "embers", from: 2, to: 1})).length, 0);
  assert.equal((await dispatched(when("saveFailed"), "test.resolved", {test: "check", success: false})).length, 0);
  assert.equal(rulesToRows([{...when("saveFailed")[0], data: {...when("saveFailed")[0].data, predicate: {equals: {path: "event.data.ability", value: "might"}}}}],
    {abilities})[0].when, undefined, "a test no moment names is Advanced's");
  assert.equal((await dispatched(when("bloodied"), "damage.subjected", {damage: 6, becameBloodied: false})).length, 0);
  // An ooze's Split asks for this or that damage: more than the moment says, so Advanced's.
  const split = {...when("bloodied")[0].data, predicate: {any: [{equals: {path: "event.data.becameBloodied", value: true}},
    {atLeast: {path: "event.data.damageByType.lightning", value: 1}}]}};
  assert.equal(rulesToRows([{...when("bloodied")[0], data: split}], {abilities})[0].kind, "other");
  const typed = when("damaged", {damageTypes: "Fire, cold", while: "prone"});
  assert.equal((await dispatched(typed, "damage.taken", {damageTaken: {cold: true}}, {statuses: ["prone"]})).length, 1);
  assert.equal((await dispatched(typed, "damage.taken", {damageTaken: {cold: true}})).length, 0, "its condition too");
  assert.equal((await dispatched(typed, "damage.taken", {damageTaken: {acid: true}}, {statuses: ["prone"]})).length, 0);
  // Around it: the dispatcher's Emanation, dying included.
  const [burst] = automationTriggers(token("hero", [feature(when("dies", {radius: "15"}))]).actor, {type: "creature.died"});
  assert.deepEqual(burst.around, {radius: 15, affects: "others"});
  assert.equal(burst.definition.range, undefined, "a self range would refuse the creatures around it");
  const [asked] = automationTriggers(token("hero", [feature(when("turnStart", {ask: true}))]).actor, {type: "turn.started"});
  assert.deepEqual([asked.policy, asked.definition.configuration.map(choice => choice.id)], ["ask", ["use"]]);
  const plain = edit(when("turnStart", {ask: true}), {ask: false});
  assert.equal("configuration" in plain[0].data.action, false);
});

test("damage of at least N, and \"damage\" in what it does: half the damage of the event it answers", async () => {
  const half = {damage: {0: {id: "damage-1", formula: "damage / 2"}}};
  const taken = when("damaged", {damageAtLeast: "10", action: half});
  assert.deepEqual(taken[0].data.predicate, {atLeast: {path: "event.data.damage", value: 10}});
  assert.equal((await dispatched(taken, "damage.taken", {damageTaken: {fire: true}, damage: 9})).length, 0);
  const [run] = await dispatched(taken, "damage.taken", {damageTaken: {fire: true}, damage: 11});
  assert.deepEqual(run.action.system.definition.damage[0].expression.numerator, {type: "constant", value: 11});
  assert.equal(rulesToRows(taken, {abilities})[0].action.damage[0].formula, "damage / 2");
  for ( const [moment, path] of [["dealt", "event.data.damage"], ["damagedBy", "event.data.relations.{self}.damage"]] ) {
    const rules = when(moment, {damageAtLeast: "10", while: "prone", action: half});
    assert.deepEqual(rules[0].data.triggerPredicate, {atLeast: {path, value: 10}});
    const [row] = rulesToRows(rules, {abilities});
    assert.deepEqual([row.when, row.damageAtLeast, row.headReadOnly], [moment, 10, false]);
    assert.equal("triggerPredicate" in edit(rules, {damageAtLeast: ""})[0].data, false);
  }
  // One of two creatures a blast reaches: its own share, whichever the event names first.
  const definition = withEventNumbers(taken[0].data.action, {data: {damage: 30, relations: {hero: {damage: 4}}}}, "hero");
  assert.equal(definition.damage[0].expression.numerator.value, 4);
  // Its dealer, caught in its own blast: all it dealt.
  assert.equal(withEventNumbers(taken[0].data.action, {source: {tokenId: "hero"}, data: {damage: 30, relations: {hero: {damage: 4}}}}, "hero")
    .damage[0].expression.numerator.value, 30);
  // A rule it puts on a creature answers events of its own.
  const inner = {effects: [{ruleElements: [{type: "Trigger", data: {action: taken[0].data.action}}, {type: "Modifier", data: {value: {type: "context", path: "event.data.damage"}}}]}]};
  const [trigger, modifier] = withEventNumbers(inner, {data: {damage: 7}}).effects[0].ruleElements;
  assert.equal(trigger, inner.effects[0].ruleElements[0]);
  assert.deepEqual(modifier.data.value, {type: "constant", value: 7});
});

test("an Action Item's own reaction: the row edits when it is offered, and the Action stays the Item's", () => {
  const own = {schemaVersion: 1, id: "guard", type: "Trigger", data: {kind: "reaction", event: "attack.hit", match: {phase: "interrupt", targetTokenId: "{self}"}}};
  const [row] = rulesToRows([own], {abilities});
  assert.deepEqual([row.when, row.own, row.action, row.headReadOnly], ["struck", true, null, false]);
  assert.equal(submit([own], posted([row])).changed, false);
  const melee = submit([own], {0: {attack: "melee"}}).ruleElements;
  assert.deepEqual(melee[0].data, {...own.data, match: {...own.data.match, tagsAll: ["melee"]}});
  const item = {id: "charm", type: "action", system: {active: true, ruleElements: melee, definition: {schemaVersion: 1, id: "action:guard", label: "Guard",
    costs: {allOf: [{capability: "reaction", amount: 1}]}, targeting: {type: "self"}, range: {type: "self"}}}};
  const [offer] = createFoundryReactionProvider({resolve: () => null})({scene: {grid: {distance: 5}, tokens: [token("hero", [item]), token("foe")]},
    token: token("foe")}).reactions.triggers;
  assert.equal(offer.reaction.actionId, "action:guard");
  const inline = edit(melee, {own: false});
  assert.equal(inline[0].data.action.label, "Ember Charm");
  assert.equal(edit(inline, {own: true})[0].data.action, undefined);
  assert.ok(edit(melee, {when: "turnEnd"})[0].data.action, "only a reaction can use its Item so");
});

test("then: a save, damage, healing and effects, each blank row adding one and a cleared one removing it", () => {
  let rules = edit(fresh(), {action: {roll: {saveAbility: "fortitude"}}});
  assert.deepEqual(rules[0].data.action.save, {ability: "fortitude", dc: {value: 13}});
  assert.deepEqual(rules[0].data.action.damage[0].saveOutcomePolicy, {success: "half", failure: "full"});
  rules = edit(rules, {action: {roll: {saveAbility: "fortitude", dc: "8 + prof", onSuccess: "none"}, damage: {1: {id: "", formula: "2d4"}},
    healing: {0: {id: "", formula: "5"}}, effects: {0: {id: "", kind: "condition"}}}});
  const {action} = rules[0].data;
  assert.equal(action.save.dc.valueExpression.type, "add");
  assert.deepEqual(action.damage.map(entry => [entry.id, entry.damageType, entry.saveOutcomePolicy.success]),
    [["damage-1", "fire", "none"], ["damage-2", "untyped", "none"]], "a new row beside a save is saved against as the others are");
  assert.equal(action.healing[0].healingType, "healing");
  assert.deepEqual(action.effects, [{id: "effect-1", type: "condition", conditionId: "prone", saveOutcomePolicy: "failure"}]);
  rules = edit(rules, {action: {healing: {0: {formula: "5", temporary: true}},
    effects: {0: {kind: "condition", conditionId: "poisoned", durationValue: "1", durationUnits: "minutes"}}}});
  assert.equal(rules[0].data.action.healing[0].healingType, "temporary");
  assert.deepEqual(rules[0].data.action.effects[0].duration, {value: 1, units: "minutes"});
  rules = edit(rules, {action: {damage: {0: {formula: ""}}}});
  assert.deepEqual(rules[0].data.action.damage.map(entry => entry.id), ["damage-2"]);
  rules = edit(rules, {action: {roll: {saveAbility: ""}}});
  assert.equal("save" in rules[0].data.action, false);
  assert.equal("saveOutcomePolicy" in rules[0].data.action.effects[0], false);
});

test("a named effect's own rules are rows under it, added and removed by path", () => {
  let rules = edit(fresh(), {action: {effects: {0: {id: "", kind: "effect"}}}});
  rules = edit(rules, {action: {effects: {0: {kind: "effect", name: "Kindled", durationValue: "1", durationUnits: "rounds"}}}});
  rules = addRule(rules, "bonus", [0, 0]);
  assert.equal(rules[0].data.action.effects[0].ruleElements[0].type, "Modifier");
  rules = edit(rules, {action: {effects: {0: {rules: {0: {amount: "3"}}}}}});
  assert.equal(rules[0].data.action.effects[0].ruleElements[0].data.value, 3);
  const bad = submit(rules, {0: {action: {damage: {0: {formula: ""}, 1: {formula: "1d6 +"}}, effects: {0: {rules: {0: {amount: "1d4"}}}}}}});
  assert.equal(bad.ruleElements, rules, "nothing is written");
  assert.deepEqual(bad.errors.map(error => error.field), ["rules.0.action.damage.1.formula", "rules.0.action.effects.0.rules.0.amount"]);
  assert.deepEqual(removeRule(rules, 0, [0, 0])[0].data.action.effects[0].ruleElements, []);
});

test("what a Trigger row cannot show stays: its timing is then read-only, its outcome still editable", () => {
  const [rule] = fresh();
  const special = {...rule, data: {...rule.data, match: {...rule.data.match, notTagsAny: ["spell"]}, onceKey: "shared",
    action: {...rule.data.action, push: {distance: 10}}}};
  const [row] = rulesToRows([special], {abilities});
  assert.deepEqual([row.when, row.headReadOnly, row.partial], ["hit", true, true]);
  assert.deepEqual(ruleGaps([special], {abilities}), ["Trigger.action.push", "Trigger.match", "Trigger.onceKey"]);
  const [written] = submit([special], {0: {when: "struck", action: {damage: {0: {formula: "1d8"}}}}}).ruleElements;
  assert.deepEqual(written, {...special, data: {...special.data, action: {...special.data.action,
    damage: [{...special.data.action.damage[0], expression: {type: "dice", number: 1, faces: 8}}]}}});
  // One that runs its Item's own Action, another creature's turn, a drop-to-0 rule: no row.
  for ( const data of [{event: "turn.started"}, {...when("turnStart", {who: "others"})[0].data, around: {radius: 10, on: "others"}},
    {kind: "zero-hp", event: "health.zero", zeroHp: {}}] ) {
    assert.equal(rulesToRows([{id: "x", type: "Trigger", data}], {abilities})[0].kind, "other");
  }
});

test("every SRD rule list survives its rows: an unchanged form writes nothing, one edit changes only that", () => {
  let shown = 0;
  const lists = [];
  const collect = value => {
    if ( Array.isArray(value) ) return value.forEach(collect);
    if ( !value || (typeof value !== "object") ) return;
    if ( Array.isArray(value.ruleElements) && value.ruleElements.length ) lists.push(value.ruleElements);
    Object.values(value).forEach(collect);
  };
  for ( const pack of ["srd-items", "srd-creatures", "srd-classes"] ) collect(readPack("packs/_source", pack));
  for ( const rules of lists ) {
    if ( !rules.some(rule => rule.type === "Trigger") ) continue;
    const before = JSON.stringify(rules);
    const rows = rulesToRows(rules, {abilities});
    assert.equal(submit(rules, posted(rows)).changed, false, before.slice(0, 300));
    rows.forEach((row, index) => {
      if ( row.kind !== "trigger" ) return;
      shown += 1;
      if ( row.own ) return;
      const named = submit(rules, {[index]: {action: {label: "Renamed"}}}).ruleElements;
      assert.deepEqual(named[index], {...rules[index], data: {...rules[index].data, action: {...rules[index].data.action, label: "Renamed"}}});
      const added = submit(rules, {[index]: {action: {damage: {[row.action.damage.length - 1]: {formula: "1d4"}}}}}).ruleElements[index];
      const {damage, ...rest} = added.data.action;
      const {damage: old, ...was} = rules[index].data.action;
      assert.deepEqual([rest, damage?.slice(0, old?.length ?? 0)], [was, row.action.rowsReadOnly ? old : old ?? []]);
    });
    assert.equal(JSON.stringify(rules), before, "the stored list is never changed in place");
  }
  assert.ok(shown > 50, `${shown} Triggers are rows`);
});

test("another template takes the reaction template's rule along, and leaves one the GM changed", () => {
  const other = {id: "rule-1", type: "Trigger", data: {kind: "reaction", event: "attack.hit"}};
  const own = ownReactionRule([other]);
  assert.deepEqual(withoutOwnReaction([other, own]), [other]);
  const changed = {...own, data: {...own.data, priority: 5}};
  assert.deepEqual(withoutOwnReaction([changed]), [changed]);
});

test("shipped reactions that their own rules run are not called unoffered", () => {
  const source = new URL("../packs/_source/", import.meta.url);
  const rulesOf = (folder, start) => {
    const file = readdirSync(new URL(folder, source)).find(name => name.startsWith(start));
    const document = JSON.parse(readFileSync(new URL(`${folder}${file}`, source), "utf8"));
    return (document.items?.find(item => item.name.startsWith("Split")) ?? document).system.ruleElements;
  };
  for ( const [folder, start] of [["srd-items/", "retaliation"], ["srd-items/", "superior-hunter-s-defense"], ["srd-creatures/", "black-pudding"], ["srd-creatures/", "ochre-jelly"]] )
    assert.equal(rulesOf(folder, start).some(runsByItself), true, start);
  assert.equal(runsByItself({type: "Trigger", data: {kind: "automation", event: "pool.changed", action: {}}}), false);
  assert.equal(runsByItself({type: "Trigger", enabled: false, data: {kind: "reaction"}}), false);
});
