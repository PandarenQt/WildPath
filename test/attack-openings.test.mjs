import {test} from "node:test";
import assert from "node:assert/strict";
import {actionDefinitionFromItem} from "../module/helpers/action-definitions.mjs";
import {actionCombatStatistics} from "../module/helpers/combat-statistics.mjs";
import {isPlainWeaponAttack} from "../module/helpers/click-attack.mjs";
import {attackOpeningsFromRuleElements, evaluateRuleElement} from "../module/helpers/rule-elements.mjs";
import {buildFoundryActionUseIntent, foundryActionIntentToStagedOptions} from "../module/resolvers/foundry-multiplayer-runtime.mjs";
import {createTestRollProvider} from "../module/resolvers/roll-provider-resolver.mjs";
import {WildPathActor, afterCastFixture, completed, fakeTokenDocument, runtimeClients, setGlobal, syntheticRuntimeFixture} from "./fixtures/action-runtime.mjs";
import {evaluatePredicate} from "../module/helpers/predicates.mjs";
import {ineligibleTarget} from "../module/adapters/foundry-v14-senses.mjs";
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
  assert.deepEqual(fresh.metadata.opensAttack, [{key: "opens:cleave:greataxe", turn: TURN, anyAttack: true, onHit: true, targets: []}]);
  assert.equal(read(hero(t, items(), {spent: false}), "greataxe").metadata.opensAttack, undefined, "without its mastery");
  const after = (used={}) => hero(t, items(), {masteries, used: {"opens:cleave:greataxe": `${TURN} foe`, ...used}});
  const cleaving = after();
  const extra = read(cleaving, "greataxe");
  assert.deepEqual([costs(extra), damageBonus(cleaving, "greataxe"), extra.metadata.openedAttack.key], [[""], 0, "opened:cleave"]);
  assert.deepEqual(costs(read(cleaving, "shortsword")), ["action"], "not another weapon");
  assert.deepEqual(costs(read(after({"opened:cleave": TURN}), "greataxe")), ["action"], "once a turn");
  assert.deepEqual(costs(read(after({"opens:cleave:greataxe": "c:0:1 foe"}), "greataxe")), ["action"], "another turn's hit");
  // Whom it may strike: another creature within 5 feet of the one hit.
  const may = (tokenId, distance) => evaluatePredicate(extra.targeting.eligible, {tokenId, feetTo: {foe: distance}}).ok;
  assert.deepEqual([may("other", 5), may("other", 10), may("foe", 0)], [true, false, false]);
  // Two hit, beside each other: each is a second creature to the other.
  const {eligible} = read(after({"opens:cleave:greataxe": `${TURN} foe other`}), "greataxe").targeting;
  assert.equal(evaluatePredicate(eligible, {tokenId: "other", feetTo: {foe: 5, other: 0}}).ok, true);
});

test("in play: a Cleave hit records whom it hit, and the free attack takes only a creature beside it", async t => {
  setGlobal(t, "game", {combat: {id: "c", round: 1, turn: 0, started: true}});
  const {sourceActor, targetToken, action, game, scene} = syntheticRuntimeFixture(t, {...weapon("greataxe").system.definition, id: "greataxe"}, {targetHealth: 30});
  sourceActor.getAttackOpenings = WildPathActor.prototype.getAttackOpenings;
  sourceActor.system.training = {masteries: ["greataxe"]};
  const clients = runtimeClients({game, player: {rollProviders: [createTestRollProvider({queue: [{natural: 2, total: 8}, {natural: 15, total: 21}, {total: 9}]})]}});
  const use = () => buildFoundryActionUseIntent({actor: sourceActor, action, game: {user: {targets: new Set([{document: targetToken}])}}}).intent;
  await completed(clients, use());
  assert.equal(sourceActor.flags?.wildpath?.onceUsed?.["opens:cleave:greataxe"], undefined, "a miss opens nothing");
  sourceActor.system.resources.action.value = 1;
  await completed(clients, use());
  assert.deepEqual(sourceActor.flags.wildpath.onceUsed, {"opens:cleave:greataxe": `${TURN} ${targetToken.id}`});
  const again = await clients.player.declareActionIntent(use()).then(done => clients.gm.getRecord(done?.resolutionId), error => error);
  assert.notEqual(again?.state?.status, "completed", "the creature hit is not a second one");
  const {eligible} = actionDefinitionFromItem(action).definition.targeting;
  const beside = offset => { const token = fakeTokenDocument({id: "other", actor: targetToken.actor, scene, offset}); scene.tokens = [...scene.tokens.slice(0, 2), token]; return token; };
  assert.equal(ineligibleTarget(eligible, beside({i: 1, j: 1}), sourceActor.token), false);
  assert.equal(ineligibleTarget(eligible, beside({i: 1, j: 3}), sourceActor.token), true, "too far from the first");
});

test("an AttackOpening without its predicates is refused", () => {
  for ( const data of [{}, {opener: {tagsAll: ["light"]}}, {opener: {tagsAll: ["light"]}, attack: {tagsAll: ["light"]}, free: "nick"},
    {opener: {tagsAll: ["light"]}, attack: {tagsAll: ["light"]}, weapon: "third"}, {opener: {tagsAll: ["light"]}, attack: {tagsAll: ["light"]}, near: 0},
    {opener: {tagsAll: ["light"]}, attack: {tagsAll: ["light"]}, near: "5"}, {opener: {tagsAll: ["light"]}, attack: {tagsAll: ["light"]}, unattacked: true}, {opener: {tagsAll: ["light"]}, attack: {tagsAll: ["light"]}, onHit: "yes"}] ) {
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

/** Hunter's Prey as the Ranger chose it: Horde Breaker's rule, on the kept effect. */
const horde = () => ({id: "prey", uuid: "Actor.hero.Item.prey", type: "feature", effects: [],
  system: {active: true, ruleElements: srdItem("hunter-s-prey-choose-").system.definition.effects[1].ruleElements}});

test("Horde Breaker: the same weapon again, free, at another creature within 5 feet of one attacked, ability modifier kept", t => {
  const armed = used => hero(t, [weapon("longsword"), weapon("greataxe"), horde()], {used});
  assert.deepEqual(read(hero(t, [weapon("longsword"), horde()], {spent: false}), "longsword").metadata.opensAttack,
    [{key: "opens:horde-breaker:longsword", turn: TURN, anyAttack: true, targets: []}]);
  const after = armed({"opens:horde-breaker:longsword": `${TURN} orc wolf`});
  const extra = read(after, "longsword");
  assert.deepEqual([costs(extra), damageBonus(after, "longsword"), extra.metadata.openedAttack.key], [[""], 3, "opened:horde-breaker"]);
  const may = (tokenId, orc, wolf) => evaluatePredicate(extra.targeting.eligible, {tokenId, feetTo: {orc, wolf}}).ok;
  assert.deepEqual([may("bat", 30, 5), may("bat", 5, 30), may("bat", 10, 10), may("wolf", 5, 0), may("orc", 0, 5)], [true, true, false, false, false]);
  // A Loading weapon fires once per Action, so the crossbow just fired is not fired again.
  const shot = id => costs(read(hero(t, [weapon(id), horde()], {used: {[`opens:horde-breaker:${id}`]: `${TURN} orc`}}), id));
  assert.deepEqual([shot("longbow"), shot("light-crossbow")], [[""], ["action"]]);
  assert.deepEqual(costs(read(after, "greataxe")), ["action"], "another weapon");
  assert.deepEqual(costs(read(armed({"opens:horde-breaker:longsword": "c:0:0 orc"}), "longsword")), ["action"], "another turn's");
  assert.deepEqual(costs(read(armed({"opens:horde-breaker:longsword": `${TURN} orc`, "opened:horde-breaker": TURN}), "longsword")), ["action"], "once a turn");
});

test("Horde Breaker beside the Light property: the extra attack bound to no creature comes first, and it opens Horde Breaker too", t => {
  // Both weapons attacked (Extra Attack): each may be the Light extra attack or Horde Breaker's.
  const used = {...after("shortsword"), ...after("scimitar"), "opens:horde-breaker:shortsword": `${TURN} orc`, "opens:horde-breaker:scimitar": `${TURN} wolf`};
  const armed = (more={}, bonus=1) => read(hero(t, [weapon("shortsword"), weapon("scimitar"), horde()], {used: {...used, ...more}, bonus}), "scimitar");
  const light = armed();
  assert.deepEqual([costs(light), light.targeting.eligible, light.metadata.openedAttack.key], [["bonus-action"], undefined, "opened:light"]);
  assert.deepEqual(light.metadata.opensAttack, [{key: "opens:horde-breaker:scimitar", turn: TURN, anyAttack: true, targets: ["wolf"]}], "whom it attacks is recorded");
  for ( const breaker of [armed({"opened:light": TURN}), armed({}, 0)] ) {
    assert.deepEqual([costs(breaker), breaker.metadata.openedAttack.key, breaker.metadata.opensAttack], [[""], "opened:horde-breaker", undefined]);
  }
});

test("the facts of a creature near one attacked: its Token, and its distance to the others of its Scene", () => {
  const scene = {id: "s", grid: {type: 1, size: 100, sizeX: 100, sizeY: 100, distance: 5, units: "ft",
    measurePath: ([a, b]) => ({distance: Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y)) / 20})}};
  const token = (id, i) => ({id, parent: scene, x: i * 100, y: 0, width: 1, height: 1, elevation: 0, actor: {items: [], effects: [], system: {}}});
  scene.tokens = [token("orc", 1), token("wolf", 2), token("bat", 6)];
  const near = {all: [{not: {oneOf: {path: "tokenId", values: ["orc"]}}}, {any: [{atMost: {path: "feetTo.orc", value: 5}}]}]};
  assert.deepEqual(scene.tokens.map(entry => ineligibleTarget(near, entry, token("hero", 0))), [true, false, true]);
});

test("in play: Horde Breaker's opening records whom the attack was at", async t => {
  setGlobal(t, "game", {combat: {id: "c", round: 1, turn: 0, started: true}});
  const {sourceActor, targetToken, action, game} = syntheticRuntimeFixture(t, {...weapon("longsword").system.definition, id: "longsword"}, {targetHealth: 30});
  Object.assign(sourceActor, {getAttackOpenings: () => attackOpeningsFromRuleElements([horde().system])});
  const clients = runtimeClients({game, player: {rollProviders: [createTestRollProvider({result: {natural: 2, total: 8}})]}});
  await completed(clients, buildFoundryActionUseIntent({actor: sourceActor, action,
    game: {user: {targets: new Set([{document: targetToken}])}}}).intent);
  assert.deepEqual(sourceActor.flags.wildpath.onceUsed, {"opens:horde-breaker:longsword": `${TURN} ${targetToken.id}`});
});

test("in play: Horde Breaker's second attack, at a creature near the first and not at the first, costs nothing and is spent", async t => {
  setGlobal(t, "game", {combat: {id: "c", round: 1, turn: 0, started: true}});
  const {scene, sourceActor, targetToken, action, game} = syntheticRuntimeFixture(t, {...weapon("longsword").system.definition, id: "longsword"}, {targetHealth: 30});
  Object.assign(sourceActor, {getAttackOpenings: () => attackOpeningsFromRuleElements([horde().system])});
  sourceActor.system.resources.action.value = 0;
  // The first attack's creature stands at the target's side.
  scene.tokens.push({...targetToken, id: "orc", uuid: `${scene.uuid}.Token.orc`, parent: scene, x: targetToken.x + scene.grid.size, y: targetToken.y});
  const attacked = first => {
    sourceActor.flags = {wildpath: {onceUsed: {"opens:horde-breaker:longsword": `${TURN} ${first}`}}};
    return buildFoundryActionUseIntent({actor: sourceActor, action, game: {user: {targets: new Set([{document: targetToken}])}}}).intent;
  };
  const refused = await foundryActionIntentToStagedOptions({senderUserId: "player-a", intent: attacked(targetToken.id), game});
  assert.equal(refused.reason, "WILDPATH.COMMON.NotEligible", "the creature the first attack was at");
  await completed(runtimeClients({game, player: {rollProviders: [createTestRollProvider({result: {natural: 2, total: 8}})]}}), attacked("orc"));
  assert.equal(sourceActor.flags.wildpath.onceUsed["opened:horde-breaker"], TURN);
});

test("Slow's one attack: no Extra Attack, nothing opened, and what Multiattack has left pays for nothing after the first attack", t => {
  const slow = srdItem("slow-phbspl").system.definition.effects[0].ruleElements.find(rule => rule.id === "one-attack");
  assert.deepEqual(slow.data, {resources: ["attacks"], maximum: 1});
  const extra = {id: "extra", uuid: "Actor.hero.Item.extra", ...srdItem("extra-attack"), effects: []};
  const fighter = caps => {
    const actor = hero(t, [weapon("shortsword"), weapon("scimitar"), {...extra, id: "extra"}], {used: after("scimitar"), pools: [{id: "extra-attack", value: 1, max: 1}]});
    actor.system.resourceCaps = caps;
    return read(actor, "shortsword");
  };
  assert.deepEqual(costs(fighter({})), ["extra-attack", "action"]);
  assert.deepEqual([costs(fighter({attacks: 1})), fighter({attacks: 1}).restores], [["action"], undefined]);
  // A stat block's Rend: the Action makes it Multiattack's, then its pool pays the rest.
  const rend = {...weapon("longsword"), id: "rend"};
  rend.system.definition.costs = {anyOf: [[{capability: "multiattack-rend", amount: 1}], [{capability: "action", amount: 1}]]};
  const troll = (caps, attackTurn) => {
    const actor = hero(t, [rend], {pools: [{id: "multiattack-rend", value: 2, max: 3}]});
    actor.system.resourceCaps = caps;
    actor.flags.wildpath.attackTurn = attackTurn;
    return costs(read(actor, "rend"));
  };
  assert.deepEqual([troll({}, TURN), troll({attacks: 1}, "c:0:0"), troll({attacks: 1}, TURN)],
    [["multiattack-rend", "action"], ["multiattack-rend", "action"], ["action"]]);
});
