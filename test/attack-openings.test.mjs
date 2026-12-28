import {test} from "node:test";
import assert from "node:assert/strict";
import {actionDefinitionFromItem} from "../module/helpers/action-definitions.mjs";
import {actionCombatStatistics} from "../module/helpers/combat-statistics.mjs";
import {isPlainWeaponAttack} from "../module/helpers/click-attack.mjs";
import {ineligibleTarget} from "../module/adapters/foundry-v14-senses.mjs";
import {evaluatePredicate} from "../module/helpers/predicates.mjs";
import {evaluateRuleElement} from "../module/helpers/rule-elements.mjs";
import {buildFoundryActionUseIntent} from "../module/resolvers/foundry-multiplayer-runtime.mjs";
import {createTestRollProvider} from "../module/resolvers/roll-provider-resolver.mjs";
import {WildPathActor, afterCastFixture, completed, fakeTokenDocument, runtimeClients, setGlobal, syntheticRuntimeFixture} from "./fixtures/action-runtime.mjs";
import {srdItem} from "./fixtures/packed.mjs";

// The Light property's extra attack and Nick (`AttackOpening`): what a weapon attack opens for another weapon that turn.

const TURN = "c:1:0";
const weapon = (identifier, id=identifier) => {
  const item = srdItem(`${identifier}-phbwep`);
  return {...item, id, uuid: `Actor.hero.Item.${id}`, effects: []};
};
/** The real Actor with these Items in a running combat; `spent` its Action, `used` what it did this turn. */
function hero(t, items, {spent=true, bonus=1, used={}, might=16, masteries=[], pools=[], rules="2024"}={}) {
  setGlobal(t, "game", {combat: {id: "c", round: 1, turn: 0, started: true}, settings: {get: (scope, key) => ((key === "rulesVersion") ? rules : false)}});
  const actor = Object.assign(Object.create(WildPathActor.prototype), {id: "hero", uuid: "Actor.hero", type: "character", effects: [], items,
    allApplicableEffects: () => [], statuses: new Set(), flags: {wildpath: {onceUsed: used}},
    system: {abilities: {might: {value: might}, agility: {value: 8}}, training: {masteries}, details: {level: 1}, pools,
      resources: {action: {value: spent ? 0 : 1, max: 1}, bonus: {value: bonus, max: 1}, reaction: {value: 1, max: 1}, movement: {value: 30, max: 30}}}});
  for ( const item of items ) item.actor = actor;
  return actor;
}
const read = (actor, id) => actionDefinitionFromItem(actor.items.find(item => item.id === id)).definition;
const costs = definition => (definition.costs.anyOf ?? [definition.costs.allOf]).map(way => way.map(cost => cost.capability).join("+"));
const damageBonus = (actor, id) => actionCombatStatistics(actor, read(actor, id), {item: actor.items.find(item => item.id === id)}).damage?.modifierTotal ?? 0;
const after = id => ({[`opens:light:${id}`]: TURN});

test("an attack with a Light weapon opens one with another Light weapon, as a Bonus Action without its ability modifier", t => {
  const items = () => [weapon("shortsword"), weapon("scimitar"), weapon("longsword"), weapon("shortsword", "second")];
  const fresh = hero(t, items(), {spent: false});
  assert.deepEqual(read(fresh, "shortsword").metadata.opensAttack, [{key: "opens:light:shortsword", turn: TURN}]);
  assert.equal(read(fresh, "longsword").metadata.opensAttack, undefined, "not Light");
  assert.deepEqual([costs(read(fresh, "scimitar")), damageBonus(fresh, "scimitar")], [["action"], 3]);

  const opened = hero(t, items(), {used: after("shortsword")});
  const extra = read(opened, "scimitar");
  assert.deepEqual([costs(extra), damageBonus(opened, "scimitar"), extra.metadata.openedAttack.key], [["bonus-action"], 0, "opened:light"]);
  assert.deepEqual(costs(read(opened, "second")), ["bonus-action"], "a second Shortsword is another weapon");
  for ( const id of ["shortsword", "longsword"] ) assert.deepEqual([costs(read(opened, id)), damageBonus(opened, id)], [["action"], 3], id);

  assert.deepEqual(costs(read(hero(t, items(), {used: after("shortsword"), spent: false}), "scimitar")), ["action"], "with an Action left, an attack of its own");
  assert.deepEqual(costs(read(hero(t, items(), {used: {...after("shortsword"), "opened:light": TURN}}), "scimitar")), ["action"], "once a turn");
  assert.deepEqual(costs(read(hero(t, items(), {used: {"opens:light:shortsword": "c:1:1"}}), "scimitar")), ["action"], "another turn's");
  assert.equal(damageBonus(hero(t, items(), {used: after("shortsword"), might: 6}), "scimitar"), -1, "a negative modifier (Agility 8) counts");
  const reacting = hero(t, items(), {used: after("shortsword")});
  assert.deepEqual(costs(actionDefinitionFromItem(reacting.items[1], {readied: false}).definition), ["action"], "a reaction's attack is none");
});

test("a weapon's own attacks are one weapon: a Dagger thrown does not open the same Dagger", t => {
  const daggers = [weapon("dagger", "stab"), {...srdItem("dagger-thrown-"), id: "throw", uuid: "Actor.hero.Item.throw", effects: []}];
  assert.deepEqual(costs(read(hero(t, daggers, {used: after("throw")}), "stab")), ["action"]);
  // Two of them, as starting equipment gives them.
  const pair = () => [...daggers, ...daggers.map(item => ({...item, id: `${item.id}2`, uuid: `Actor.hero.Item.${item.id}2`}))];
  for ( const first of ["stab", "throw"] ) {
    const armed = hero(t, pair(), {used: after(first)});
    assert.deepEqual(["stab", "throw", "stab2", "throw2"].flatMap(id => costs(read(armed, id))), ["action", "action", "bonus-action", "bonus-action"], first);
  }
});

test("Nick makes the extra attack part of the Attack action, for a creature that masters the weapon; a click makes it", t => {
  const items = () => [weapon("shortsword"), weapon("scimitar")];
  const nimble = hero(t, items(), {used: after("shortsword"), masteries: ["scimitar"]});
  assert.deepEqual([costs(read(nimble, "scimitar")), damageBonus(nimble, "scimitar")], [[""], 0]);
  assert.equal(isPlainWeaponAttack(read(nimble, "scimitar")), true);
  assert.equal(isPlainWeaponAttack(read(hero(t, items(), {used: after("shortsword")}), "scimitar")), false, "a Bonus Action is asked for");
  assert.deepEqual(costs(read(hero(t, items(), {used: after("scimitar"), masteries: ["scimitar"]}), "shortsword")), ["bonus-action"],
    "the extra attack is the Nick weapon's");
});

test("Two-Weapon Fighting adds the ability modifier; with Extra Attack its own attacks come first", t => {
  const style = {id: "style", uuid: "Actor.hero.Item.style", type: "feature", effects: [], ...srdItem("two-weapon-fighting")};
  const styled = hero(t, [weapon("shortsword"), weapon("scimitar"), {...style, id: "style"}], {used: after("shortsword")});
  assert.deepEqual([costs(read(styled, "scimitar")), damageBonus(styled, "scimitar")], [["bonus-action"], 3]);

  const extra = {id: "extra", uuid: "Actor.hero.Item.extra", ...srdItem("extra-attack"), effects: []};
  const fighter = value => hero(t, [weapon("shortsword"), weapon("scimitar"), {...extra, id: "extra"}],
    {used: after("shortsword"), pools: [{id: "extra-attack", value, max: 1}]});
  assert.deepEqual(costs(read(fighter(1), "scimitar")), ["extra-attack", "action"]);
  const last = read(fighter(0), "scimitar");
  assert.deepEqual([costs(last), last.restores], [["bonus-action"], undefined], "and it fills no pool again");
});

test("2014: only Light melee weapons open it", t => {
  const items = () => [weapon("shortsword"), weapon("hand-crossbow")];
  assert.deepEqual(costs(read(hero(t, items(), {used: after("shortsword")}), "hand-crossbow")), ["bonus-action"], "2024: any Light weapon");
  assert.deepEqual(costs(read(hero(t, items(), {used: after("shortsword"), rules: "2014"}), "hand-crossbow")), ["action"]);
  assert.equal(read(hero(t, items(), {spent: false, rules: "2014"}), "hand-crossbow").metadata.opensAttack, undefined);
});

test("Cleave: a hit opens a free attack with the same weapon at a second creature within 5 feet of the first, once a turn", t => {
  const items = () => [weapon("greataxe"), weapon("shortsword")];
  const masteries = ["greataxe"];
  const fresh = read(hero(t, items(), {spent: false, masteries}), "greataxe");
  assert.deepEqual(fresh.metadata.opensNear, [{key: "cleave", turn: TURN, weapon: "greataxe", targets: [], onHit: true, anyPayment: true}]);
  assert.equal(read(hero(t, items(), {spent: false}), "greataxe").metadata.opensNear, undefined, "without its mastery");
  const after = (record, options={}) => {
    const actor = hero(t, items(), {masteries, ...options});
    actor.flags.wildpath.openedNear = {cleave: {turn: TURN, weapon: "greataxe", targets: ["foe"], ...record}};
    return actor;
  };
  const cleaving = after();
  const extra = read(cleaving, "greataxe");
  assert.deepEqual([costs(extra), damageBonus(cleaving, "greataxe"), extra.metadata.openedAttack.key], [[""], 0, "opened:cleave"]);
  assert.deepEqual(costs(read(cleaving, "shortsword")), ["action"], "not another weapon");
  assert.deepEqual(costs(read(after({}, {used: {"opened:cleave": TURN}}), "greataxe")), ["action"], "once a turn");
  assert.deepEqual(costs(read(after({turn: "c:0:1"}), "greataxe")), ["action"], "another turn's hit");
  // Whom it may strike: another creature within 5 feet of the one hit.
  const may = (tokenId, distance) => evaluatePredicate(extra.targeting.eligible, {tokenId, distanceTo: {foe: distance}}).ok;
  assert.deepEqual([may("other", 5), may("other", 10), may("foe", 0)], [true, false, false]);
});

test("Horde Breaker's shape: any attack opens it, at a creature not attacked, with the ability modifier", t => {
  const weaponAttack = {tagsAny: ["melee", "ranged"]};
  const breaker = {id: "breaker", type: "feature", flags: {}, effects: [], system: {active: true, ruleElements: [{schemaVersion: 1, id: "horde", type: "AttackOpening",
    data: {opener: weaponAttack, attack: weaponAttack, free: weaponAttack, sameWeapon: true, near: 5, unattacked: true, abilityDamage: true}}]}};
  const ranger = hero(t, [weapon("longbow"), breaker], {might: 8});
  ranger.system.abilities.agility.value = 16;
  ranger.flags.wildpath.openedNear = {horde: {turn: TURN, weapon: "longbow", targets: ["a", "b"]}};
  const extra = read(ranger, "longbow");
  assert.deepEqual([costs(extra), damageBonus(ranger, "longbow")], [[""], 3]);
  const may = (tokenId, a, b) => evaluatePredicate(extra.targeting.eligible, {tokenId, distanceTo: {a, b}}).ok;
  assert.deepEqual([may("c", 30, 5), may("b", 5, 0), may("c", 30, 30)], [true, false, false]);
});

test("in play: a Cleave hit records whom it hit, and the free attack takes only a creature beside it", async t => {
  setGlobal(t, "game", {combat: {id: "c", round: 1, turn: 0, started: true}});
  const {sourceActor, targetToken, action, game, scene} = syntheticRuntimeFixture(t, {...weapon("greataxe").system.definition, id: "greataxe"}, {targetHealth: 30});
  sourceActor.getAttackOpenings = WildPathActor.prototype.getAttackOpenings;
  sourceActor.system.training = {masteries: ["greataxe"]};
  const clients = runtimeClients({game, player: {rollProviders: [createTestRollProvider({queue: [{natural: 15, total: 21}, {total: 9}]})]}});
  const use = () => buildFoundryActionUseIntent({actor: sourceActor, action, game: {user: {targets: new Set([{document: targetToken}])}}}).intent;
  await completed(clients, use());
  assert.deepEqual(sourceActor.flags.wildpath.openedNear, {cleave: {turn: TURN, weapon: action.id, targets: [targetToken.id]}});
  const again = await clients.player.declareActionIntent(use()).then(done => clients.gm.getRecord(done?.resolutionId), error => error);
  assert.notEqual(again?.state?.status, "completed", "the creature hit is not a second one");
  const {eligible} = actionDefinitionFromItem(action).definition.targeting;
  const beside = offset => { const token = fakeTokenDocument({id: "other", actor: targetToken.actor, scene, offset}); scene.tokens = [...scene.tokens.slice(0, 2), token]; return token; };
  assert.equal(ineligibleTarget(eligible, beside({i: 1, j: 1}), sourceActor.token), false);
  assert.equal(ineligibleTarget(eligible, beside({i: 1, j: 3}), sourceActor.token), true, "too far from the first");
});

test("an AttackOpening without its predicates is refused", () => {
  for ( const data of [{}, {opener: {tagsAll: ["light"]}}, {opener: {tagsAll: ["light"]}, attack: {tagsAll: ["light"]}, free: "nick"},
    {opener: {tagsAll: ["light"]}, attack: {tagsAll: ["light"]}, near: "5"}, {opener: {tagsAll: ["light"]}, attack: {tagsAll: ["light"]}, unattacked: true}] ) {
    assert.equal(evaluateRuleElement({schemaVersion: 1, id: "o", type: "AttackOpening", data}, {}).ok, false, JSON.stringify(data));
  }
});

test("in play: the Attack action, then the other weapon for the Bonus Action, then nothing more", async t => {
  setGlobal(t, "game", {combat: {id: "c", round: 1, turn: 0, started: true}});
  const first = {...weapon("shortsword").system.definition, id: "shortsword"};
  const {sourceActor, targetToken, action, game} = syntheticRuntimeFixture(t, first, {targetHealth: 30});
  const scimitar = {...weapon("scimitar"), actor: sourceActor, uuid: `${sourceActor.uuid}.Item.scimitar`};
  Object.assign(sourceActor, {getAttackOpenings: WildPathActor.prototype.getAttackOpenings,
    items: new (class extends Map { [Symbol.iterator]() { return this.values(); } })([[action.id, action], ["scimitar", scimitar]])});
  sourceActor.system.resources.bonus = {value: 1, max: 1};
  const resolve = globalThis.fromUuid;
  globalThis.fromUuid = async ref => ((ref === scimitar.uuid) ? scimitar : resolve(ref));
  const clients = runtimeClients({game, player: {rollProviders: [createTestRollProvider({result: {natural: 2, total: 8}})]}});
  const use = item => buildFoundryActionUseIntent({actor: sourceActor, action: item, game: {user: {targets: new Set([{document: targetToken}])}}}).intent;
  const left = () => ["action", "bonus"].map(id => sourceActor.system.resources[id].value);

  await completed(clients, use(action));
  assert.deepEqual([left(), sourceActor.flags.wildpath.onceUsed], [[0, 1], {"opens:light:shortsword": TURN}], "a miss opens it too");
  await completed(clients, use(scimitar));
  assert.deepEqual([left(), sourceActor.flags.wildpath.onceUsed["opened:light"]], [[0, 0], TURN]);
  const third = await clients.player.declareActionIntent(use(scimitar));
  assert.notEqual(clients.gm.getRecord(third.resolutionId)?.state.status, "completed", "nothing left to pay it");
});

test("a weapon another Action uses (True Strike) is not the extra attack: full ability modifier, no use of it recorded", async t => {
  setGlobal(t, "game", {combat: {id: "c", round: 1, turn: 0, started: true}});
  const scimitar = weapon("scimitar");
  const strike = {schemaVersion: 1, id: "action:strike", label: "Strike", tags: ["spell"], costs: {allOf: [{capability: "bonus-action", amount: 1}]},
    targeting: {type: "single", required: true, count: 1}, uses: [{action: "scimitar", target: "same", with: {attack: {ability: "presence"}}}]};
  const {completed: done, sourceActor, record} = await afterCastFixture(t, {definition: strike, actions: [scimitar], playerNatural: 2, playerTotal: 8,
    prepare: ({sourceActor}) => {
      scimitar.actor = sourceActor;
      sourceActor.getAttackOpenings = WildPathActor.prototype.getAttackOpenings;
      sourceActor.flags = {wildpath: {onceUsed: after("shortsword")}};
      Object.assign(sourceActor.system.resources, {action: {value: 0, max: 1}, bonus: {value: 1, max: 1}});
      assert.equal(read({items: [scimitar]}, "scimitar").metadata.openedAttack.key, "opened:light", "on its own it is the extra attack");
    }});
  assert.equal(done.length, 2, JSON.stringify(record.state.errors));
  const used = done[1].state.actionDefinition;
  // Scored only now: until then the fixture's own attack statistic stands.
  sourceActor.system.abilities = {presence: {value: 18}};
  assert.equal(actionCombatStatistics(sourceActor, used, {item: scimitar}).damage.modifierTotal, 4);
  assert.deepEqual(sourceActor.flags.wildpath.onceUsed, after("shortsword"));
});
