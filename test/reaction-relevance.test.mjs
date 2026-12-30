import assert from "node:assert/strict";
import test from "node:test";

import {damageProfileFromRuleElements} from "../module/helpers/rule-elements.mjs";
import {planStagedActionResolution} from "../module/resolvers/action-pipeline-resolver.mjs";
import {reactionMatters, reactionsMatterTogether} from "../module/resolvers/reaction-relevance.mjs";
import {counterattackFixture, packCreatureItem} from "./fixtures/action-runtime.mjs";
import {srdItem} from "./fixtures/packed.mjs";
import {rollReply} from "./fixtures/roll-reply.mjs";

/** The Action a pack Item's `index`th reaction makes, its Trigger's rider on it, as the provider builds it. */
const reactionOf = (item, index=0) => {
  const {data} = item.system.ruleElements.filter(rule => rule.type === "Trigger")[index];
  const definition = data.action ?? item.system.definition;
  return {...definition, rider: {...definition.rider, ...data.rider}};
};
const shield = reactionOf(srdItem("shield-phbspl"));
const constant = value => ({type: "constant", value});

/** A hit of `total` on `tokenId`'s AC 15; `instance`: which of an Action's rolls it is. */
const hit = (total, {tokenId="me", natural=10, instance=0, ac=15}={}) => ({target: {tokenId}, roll: {total, die: natural, natural},
  defense: {key: "ac", value: ac}, targetContext: {instance}});
const attackHit = (...attackResults) => ({type: "attack.hit", tags: ["weapon"], data: {attackResults}});
const me = {reactorId: "me", helpedId: "me"};
const asked = (definition, event, options=me) => reactionMatters(definition, event, options);

test("a defense bonus matters only while a hit's margin is under it", () => {
  const margins = [4, 5, 6].map(over => asked(shield, attackHit(hit(15 + over))));
  assert.deepEqual(margins, [true, false, false], "19 against AC 20 misses; 20 ties it and still hits");
  assert.equal(asked(shield, attackHit(hit(15))), true, "a hit exactly on the AC");
  assert.equal(asked(shield, attackHit(hit(16, {natural: 20}))), false, "a natural 20 hits whatever the AC");
  const parry = reactionOf(packCreatureItem("knight-mmKnight00000000", "Parry"));
  assert.deepEqual([1, 2, 3].map(over => asked(parry, attackHit(hit(15 + over)))), [true, false, false], "a Knight's +2");
});

test("several hits: one that could change is enough, and only those on the creature it helps get the defense", () => {
  assert.equal(asked(shield, attackHit(hit(30), hit(17, {instance: 1}))), true, "the second ray");
  assert.equal(asked(shield, attackHit(hit(30), hit(31, {instance: 1}))), false);
  assert.equal(asked(shield, attackHit(hit(30), hit(17, {tokenId: "other"}))), false, "another creature's hit");
});

test("a die off an attack roll matters while its highest face could make the first hit a miss", () => {
  const words = {costs: {}, rider: {attackPenalty: {dice: {type: "dice", number: 1, faces: 6}}}};
  const bard = {reactorId: "bard", helpedId: "attacker"};
  assert.deepEqual([5, 6, 7].map(over => asked(words, attackHit(hit(15 + over)), bard)), [true, false, false], "6 less than 20 misses, than 21 hits");
  assert.equal(asked(words, attackHit(hit(16, {natural: 20})), bard), false, "critical");
  assert.equal(asked(words, attackHit(hit(30), hit(16, {instance: 1})), bard), false, "the roll it lowers is the first hit's");
  assert.equal(asked(words, attackHit(hit(30), hit(30, {ac: 29})), bard), true, "one roll shared by two targets");
});

test("Cutting Words' die is the largest its bard's level gives, and any payable cast level counts", () => {
  const words = reactionOf(srdItem("cutting-words-phb"));
  const bard = level => ({reactorId: "bard", helpedId: "attacker", actorSystem: {classes: [{id: "bard", name: "Bard", level}]}});
  // d6 to level 4, d8 from 5.
  assert.deepEqual([[4, 20], [4, 21], [5, 22], [5, 23]].map(([level, total]) => asked(words, attackHit(hit(total)), bard(level))), [true, false, true, false]);
  assert.equal(asked(words, attackHit(hit(30)), {...bard(5), actorSystem: null}), true, "a level it can't read");
  const grown = {rider: {attackPenalty: {dice: {type: "multiply", terms: [constant(2), {type: "context", path: "castLevel"}]}}}};
  const at = castLevels => asked(grown, attackHit(hit(20)), {...me, castLevels});
  assert.equal(at([1, 2]), false, "4 off 20 is 16");
  assert.equal(at([1, 3]), true, "6 off 20 is 14");
});

test("reactions that only together turn a hit or a check: the die is asked about first, each creature counts once", () => {
  const words = {rider: {attackPenalty: {dice: {type: "dice", number: 1, faces: 6}}}};
  const bard = {definition: words, reactorId: "bard", helpedId: "attacker"};
  const warded = {definition: shield, reactorId: "me", helpedId: "me"};
  const guard = {definition: shield, reactorId: "guard", helpedId: "me"};
  const third = {definition: shield, reactorId: "third", helpedId: "me"};
  const over = (margin, ...entries) => reactionsMatterTogether(entries, attackHit(hit(15 + margin)));
  assert.deepEqual([10, 11].map(margin => over(margin, warded, bard)), [[bard], []], "6 and 5 more than make up for 10");
  assert.deepEqual(over(7, warded, guard), [warded, guard], "no die to tell first");
  assert.equal(over(7, warded, guard, third).length, 2, "one more than is needed keeps nobody from being asked");
  assert.deepEqual(over(7, warded, {...guard, reactorId: "me"}), [], "one creature has one Reaction");
  const both = attackHit(hit(22), hit(22, {tokenId: "other"}));
  assert.deepEqual(reactionsMatterTogether([warded, {...guard, helpedId: "other"}], both), [], "each helps another creature");
  const check = total => reactionsMatterTogether([bard, {...bard, reactorId: "bard-2"}], {type: "check.succeeded", data: {total, dc: 13}}).length;
  assert.deepEqual([24, 25].map(check), [2, 0], "two bards' dice on one check");
});

test("what it can't work out, or anything else the reaction does, is asked about", () => {
  const sure = attackHit(hit(30));
  const able = {...me, actorSystem: {abilities: {agility: {value: 12}}}};
  for ( const [what, definition] of Object.entries({
    "an unknown rider": {rider: {attackPenalty: {dice: constant(1)}, homebrew: true}},
    "an unknown number": {rider: {attackPenalty: {dice: {type: "nonsense"}}}},
    "damage of its own": {...shield, damage: [{id: "burn"}]},
    "a push": {...shield, push: {distance: 5}},
    "a condition": {...shield, effects: [{type: "condition", conditionId: "prone"}]},
    "another rule in its effect": {...shield, effects: [{type: "effect", ruleElements: [{type: "Speed", data: {value: 10}}]}]},
    "nothing at all told": {},
    // Numbers that would read as less than they are here.
    "a summoner's bonus": {rider: {attackPenalty: {dice: {type: "controller-proficiency-bonus"}}}},
    "an Item count": {rider: {attackPenalty: {dice: {type: "item-count", items: ["rod"]}}}},
    "a table it can't read": {rider: {attackPenalty: {dice: {type: "table", key: {type: "class-level", class: "bard"}, rows: {1: 20}, default: 1}}}},
    "dice times a number below 0": {rider: {attackPenalty: {dice: {type: "add", terms: [constant(20),
      {type: "multiply", terms: [constant(-1), {type: "dice", number: 1, faces: 20}]}]}}}},
    "an ability that gear may raise": {...shield, effects: [{type: "effect", ruleElements: [{type: "Modifier",
      data: {domain: "defense.ac", value: {type: "ability-modifier", ability: "agility"}}}]}]},
    "a bar on spells of some levels": {...shield, effects: [...shield.effects, {type: "effect", ruleElements: [{type: "Unaffected",
      data: {actions: {atMost: {path: "castLevel", value: 5}}}}]}]},
    "a slot that does more by its level": {...shield, configuration: [{id: "slot", type: "resource", options: [{id: "a", effects: [{type: "add-effects"}]}]}]}
  }) ) assert.equal(asked(definition, sure, able), true, what);
  assert.equal(asked(shield, attackHit()), true, "no hits told");
  assert.equal(asked(shield, {type: "movement.transition-proposed"}), true, "another event");
  const riposte = {...shield, uses: [{when: "missed"}]};
  assert.deepEqual([asked(riposte, sure), asked(riposte, attackHit(hit(16)))], [false, true], "an attack only a miss brings needs the miss");
});

test("a die off a check: by its DC, a contest's tie, and a total that is kept", () => {
  const words = {rider: {attackPenalty: {dice: {type: "dice", number: 1, faces: 6}}}};
  const check = (total, data={}) => asked(words, {type: "check.succeeded", data: {total, dc: 13, ...data}}, {reactorId: "bard"});
  assert.deepEqual([18, 19, 20].map(total => check(total)), [true, false, false]);
  assert.deepEqual([check(19, {contest: true}), check(20, {contest: true})], [true, false], "19 less 6 ties the contest");
  assert.equal(check(30, {keepsTotal: true}), true);
  assert.equal(check(13, {settled: true}), false, "it succeeded whatever its roll");
  assert.equal(check(13, {settled: true, keepsTotal: true}), true, "its total is still kept");
  assert.equal(check(null), true, "no total told");
});

test("a reduction or a resistance matters only when damage it lowers is coming to the creature", () => {
  const coming = (relation, tags=[]) => ({type: "damage.applied", phase: "before", tags, targets: [{tokenId: "me"}], data: {relations: {me: relation}}});
  const less = {rider: {reduceDamage: {dice: constant(5), types: ["fire"]}}};
  assert.equal(asked(less, coming({damageByType: {fire: 3}})), true);
  assert.equal(asked(less, coming({damageByType: {cold: 3}})), false, "another type");
  assert.equal(asked(less, coming({damageByType: {fire: 3}, takes: {fire: 0}})), false, "immune");
  assert.equal(asked(less, coming({})), true, "not told");
  const ward = {effects: [{type: "effect", ruleElements: [{type: "GrantResistance", data: {damageTypes: ["fire"]}}]}]};
  assert.deepEqual([asked(ward, coming({takes: {fire: 1}})), asked(ward, coming({takes: {cold: 9}}))], [true, false]);
  const other = {rider: {reduceDamage: {dice: constant(5)}, protects: "target"}};
  assert.equal(asked(other, coming({takes: {fire: 1}}), {reactorId: "guard"}), true, "the damage to whom it protects");
  // Shield against darts, which roll no attack: its second Trigger takes all of them away.
  const darts = reactionOf(srdItem("shield-phbspl"), 1);
  assert.equal(asked(darts, coming({takes: {force: 4}}, ["spell:magic-missile"])), true);
});

/** The fixture's hit, `over` its target's AC, on a creature with the pack's Shield, set to `policy`, and a slot. */
async function shielded(t, over, {policy=null, natural=12, prepare=() => {}, ...options}={}) {
  const item = {...srdItem("shield-phbspl"), id: "shield", ...(policy ? {flags: {wildpath: {reactionPolicy: policy}}} : {})};
  item.system = {...item.system, active: true, prepared: true};
  // Its attack's modifier is +4.
  const fixture = counterattackFixture(t, {holderItems: [item], queue: [{natural, total: natural + 4}],
    choose: {resourceId: "spell-slot.1"}, ...options});
  for ( const system of [fixture.targetSource, fixture.targetActor.system] ) {
    system.pools = ["spell-slot.1", "stone-s-endurance"].map(id => ({id, label: id, value: 2, max: 2}));
    system.defenses = {ac: {value: natural + 4 - over}};
  }
  prepare(fixture, item);
  const {resolutionId} = await fixture.player.declareActionIntent(fixture.intent);
  const {state} = fixture.gm.getRecord(resolutionId);
  assert.equal(state.status, "completed", JSON.stringify(state.errors).slice(0, 900));
  assert.equal(state.input.attack.roll.die, natural);
  return {...fixture, state, count: fixture.offers.length, used: fixture.targetActor.system.resources.reaction.value === 0};
}

test("in play, the pack's Shield is asked about only when it could turn the hit; Ask, Always and Never are as they were", async t => {
  const counts = [];
  for ( const over of [4, 5, 6] ) counts.push((await shielded(t, over, {decision: "decline"})).count);
  assert.deepEqual(counts, [1, 0, 0]);
  const held = await shielded(t, 5);
  assert.deepEqual([held.count, held.used], [0, false], "held back: nothing is spent");
  assert.equal((await shielded(t, 1, {natural: 20})).count, 0, "a natural 20");
  assert.equal((await shielded(t, 5, {policy: "ask"})).count, 1, "a stored Ask asks every time");
  const always = await shielded(t, 5, {policy: "always"});
  assert.deepEqual([always.count, always.used], [0, true], "Always uses it, useful or not");
  assert.equal((await shielded(t, 0, {policy: "never"})).count, 0);
});

test("in play, a pack Item's reduction is asked about only when its creature takes some of the damage", async t => {
  const stone = srdItem("stone-s-endurance");
  const asks = async rule => (await shielded(t, 0, {decision: "decline", prepare: ({targetActor, targetSource}) => {
    for ( const system of [targetSource, targetActor.system] ) system.pools = [...system.pools, {id: "ward", label: "Ward", value: 50, max: 50}];
    targetActor.items = [{...stone, id: "stone", system: {...stone.system, active: true}}];
    targetActor.getDamageProfile = () => damageProfileFromRuleElements([{ruleElements: rule ? [{schemaVersion: 1, id: "rule", ...rule}] : []}],
    {actorSystem: targetActor.system});
  }})).count;
  assert.deepEqual([await asks(), await asks({type: "GrantImmunity", data: {damageTypes: ["slashing"]}})], [1, 0]);
  assert.equal(await asks({type: "DamageAbsorption", data: {pool: "ward"}}), 1, "a ward takes all of it, and would keep what is reduced");
});

test("in play, a die off a damage roll is asked about only for damage it lowers, not for a drop to 0 Hit Points", async t => {
  const words = srdItem("cutting-words-damage");
  const asks = async damage => (await shielded(t, 0, {reactor: "bystander", decision: "decline",
    holderItems: [{...words, id: "words", system: {...words.system, active: true}}],
    prepare: ({targetActor, holder, sourceActor}) => {
      targetActor.items = [];
      if ( damage ) [...sourceActor.items.values()][0].system.definition.damage = [damage];
      Object.assign(holder.system, {classes: [{id: "bard", name: "Bard", level: 5}], pools: [{id: "bardic-inspiration", label: "Dice", value: 3, max: 3}]});
    }})).count;
  assert.deepEqual([await asks(), await asks({id: "all", expression: {type: "constant", value: 10}, damageType: "necrotic", unreducible: true})], [1, 0]);
});

test("a reaction held back is offered once another creature's reaction brings the roll within its reach", async t => {
  const words = {id: "words", type: "action", name: "Words", system: {active: true, definition: {schemaVersion: 1, id: "action:words", label: "Words",
    costs: {allOf: [{capability: "reaction", amount: 1}]}, range: {type: "self"}, targeting: {type: "self"}, rider: {attackPenalty: {dice: constant(3)}}},
  ruleElements: [{schemaVersion: 1, id: "words", type: "Trigger", data: {kind: "reaction", event: "attack.hit", match: {phase: "interrupt"}}}]},
  flags: {wildpath: {reactionPolicy: "ask"}}};
  const run = (over, decision) => shielded(t, over, {reactor: "bystander", decision, holderItems: [words],
    prepare: ({targetActor}, item) => { targetActor.items = [item]; }});
  const lowered = await run(7, "use");
  assert.deepEqual([lowered.count, lowered.used], [2, true], "7 over, then 4 over: Shield is worth asking");
  assert.equal((await run(7, "decline")).count, 1, "not lowered: still held back");
  assert.equal((await run(8, "use")).count, 1, "5 over: still out of its reach");
});

test("in play, two reactions that only together turn the hit: the second is asked about once the first is used", async t => {
  const words = {id: "words", type: "action", name: "Words", system: {active: true, definition: {schemaVersion: 1, id: "action:words", label: "Words",
    costs: {allOf: [{capability: "reaction", amount: 1}]}, range: {type: "self"}, targeting: {type: "self"}, rider: {attackPenalty: {dice: constant(3)}}},
  ruleElements: [{schemaVersion: 1, id: "words", type: "Trigger", data: {kind: "reaction", event: "attack.hit", match: {phase: "interrupt"}}}]}};
  const run = async (over, decision) => {
    const {count, used} = await shielded(t, over, {reactor: "bystander", decision, holderItems: [words],
      prepare: ({targetActor}, item) => { targetActor.items = [item]; }});
    return [count, used];
  };
  assert.deepEqual(await run(7, "use"), [2, true], "3 less, then 5 more AC");
  assert.deepEqual(await run(7, "decline"), [1, false], "alone, Shield can't");
  assert.deepEqual(await run(8, "use"), [0, false], "not even both");
});

test("in play, the pack's Cutting Words is asked about while its die could turn the hit", async t => {
  const words = srdItem("cutting-words-phb");
  const run = async over => (await shielded(t, over, {reactor: "bystander", decision: "decline",
    holderItems: [{...words, id: "words", system: {...words.system, active: true}}],
    prepare: ({targetActor, holder}) => {
      targetActor.items = [];
      Object.assign(holder.system, {classes: [{id: "bard", name: "Bard", level: 5}], pools: [{id: "bardic-inspiration", label: "Dice", value: 3, max: 3}]});
    }})).count;
  assert.deepEqual([await run(7), await run(8)], [1, 0], "a d8 off a roll 7, then 8, over the AC");
});

/** What is asked after a roll of `total` on a DC (or AC) 15 `kind` of test, offered `options`. */
function offered(kind, total, options, {natural=10, own=true, more={}}={}) {
  const roll = {total, die: natural, natural};
  const inspiration = {own, chooser: "target-controller", options};
  const target = {id: "foe", actorId: "foe", tokenId: "foe", disposition: "enemy", defenses: {ac: {value: 15}}};
  const single = {type: "single", required: true, count: 1};
  const [part, input] = {
    save: [{targeting: single, save: {ability: "agility", dc: {value: 15}}}, {save: {inspirationByTarget: {foe: inspiration}}}],
    attack: [{targeting: single, attack: {type: "melee", statistic: "weapon", defenseKey: "ac"}},
      {attack: {roll, defenseKey: "ac", inspiration, targetContexts: [{target, selected: true, defenses: {ac: {value: 15}}}]}}],
    check: [{targeting: {type: "self"}, check: {ability: "agility", dc: {value: 15}}}, {check: {ability: "agility", dc: 15, roll, inspiration}}]
  }[kind];
  const definition = {schemaVersion: 1, id: "action:test", label: "Test", costs: {allOf: []}, ...part, ...more};
  let {state} = planStagedActionResolution({id: `resolution:offer-${kind}-${total}`, actorSystem: {}, source: {actorId: "source"},
    action: {id: definition.id, type: "action", name: "Test", system: {definition}}, targets: (kind === "check") ? [] : [target], ...input});
  // A save's roll is asked for on its own.
  if ( state.pendingRequests[0]?.type === "roll" ) state = rollReply(state, natural, total).state;
  assert.deepEqual(state.errors ?? [], []);
  return state.pendingRequests[0]?.payload?.options?.map(option => option.value) ?? [];
}

test("a die or a number for one's own failed roll is offered only while its highest can reach what it needs; a reroll always", () => {
  const die = {value: "die", payerRef: "Actor.a", plan: {updates: {}}, addDice: {number: 1, faces: 6}, label: "x"};
  const reroll = {value: "reroll", payerRef: "Actor.a", plan: {updates: {}}, label: "x"};
  for ( const kind of ["save", "attack", "check"] ) {
    assert.deepEqual([9, 8].map(total => offered(kind, total, [die])), [["die", "keep"], []], `${kind}: 6 short, then 7 short`);
    assert.deepEqual(offered(kind, 15, [die]), [], `${kind}: a tie succeeds`);
    assert.deepEqual(offered(kind, 2, [die, reroll]), ["reroll", "keep"], `${kind}: a reroll may do it`);
  }
  assert.deepEqual(offered("attack", 14, [die], {natural: 1}), [], "a natural 1 misses whatever is added");
  // How many charges of one offer: all of them, or none.
  const charges = [1, 2, 3].map(count => ({...die, value: `spend-${count}`, group: "spend", addDice: null, addFlat: count}));
  assert.deepEqual([12, 11].map(total => offered("save", total, charges)), [["spend-1", "spend-2", "spend-3", "keep"], []]);
});

test("a save failed by 5 or more does more, so a die that only brings it nearer is offered", () => {
  const die = {value: "die", payerRef: "Actor.a", plan: {updates: {}}, addDice: {number: 1, faces: 6}, label: "x"};
  const asleep = {effects: [{id: "asleep", type: "condition", conditionId: "unconscious", saveOutcomePolicy: {failedBy: 5}}]};
  assert.deepEqual([5, 4, 1].map(total => offered("save", total, [die], {more: asleep})), [["die", "keep"], [], []], "10 short may be 4 short; 11 short is 5 at best");
  assert.deepEqual(offered("save", 5, [die]), [], "with nothing more for failing by so much");
});

test("each of several creatures' saves is judged by its own roll", () => {
  const die = {value: "die", payerRef: "Actor.a", plan: {updates: {}}, addDice: {number: 1, faces: 6}, label: "x"};
  const targets = ["a", "b"].map(id => ({id, actorId: id, tokenId: id, disposition: "enemy"}));
  const asks = totals => {
    const definition = {schemaVersion: 1, id: "action:test", label: "Test", costs: {allOf: []}, targeting: {type: "single", required: true, count: 2},
      save: {ability: "agility", dc: {value: 15}}};
    const {state} = planStagedActionResolution({id: "resolution:saves", actorSystem: {}, source: {actorId: "source"},
      action: {id: definition.id, type: "action", name: "Test", system: {definition}}, targets, save: {
        rollsByTarget: Object.fromEntries(targets.map(({id}, index) => [id, {total: totals[index], die: 5, natural: 5}])),
        inspirationByTarget: Object.fromEntries(targets.map(({id}) => [id, {own: true, chooser: "target-controller", options: [die]}]))}});
    assert.deepEqual(state.errors ?? [], []);
    return state.pendingRequests.map(request => request.id.at(-1));
  };
  assert.deepEqual([asks([8, 9]), asks([9, 8]), asks([8, 8])], [["b"], ["a"], []]);
});
