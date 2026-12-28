import {test} from "node:test";
import assert from "node:assert/strict";
import {actionUnavailableReason} from "../module/helpers/action-bar-context.mjs";
import {actionDefinitionFromItem} from "../module/helpers/action-definitions.mjs";
import {commonAction} from "../module/helpers/common-actions.mjs";
import {attackRollModeSources, attackTags} from "../module/helpers/combat-statistics.mjs";
import {buildFoundryActionUseIntent} from "../module/resolvers/foundry-multiplayer-runtime.mjs";
import {createTestRollProvider} from "../module/resolvers/roll-provider-resolver.mjs";
import {WildPathActor, completed, runtimeClients, setGlobal, syntheticRuntimeFixture} from "./fixtures/action-runtime.mjs";

// The Heavy, Loading and Two-Handed weapon properties, as every creature's own rules.

const TURN = "c:1:0";
const weapon = (id, {type="melee", properties=[], base=id, melee=(type === "melee")}={}) => ({id, uuid: `Actor.hero.Item.${id}`, name: id,
  type: "action", effects: [], flags: {}, system: {active: true, definition: {schemaVersion: 1, id: `action:${id}`, label: id,
    costs: {allOf: [{capability: "action", amount: 1}]}, targeting: {type: "single", required: true, count: 1},
    attack: {type, statistic: "weapon", defenseKey: "ac", properties, weapon: {category: "martial", base, ...(melee ? {melee: true} : {})}},
    damage: [{id: "base", expression: {type: "dice", number: 1, faces: 8}, damageType: "slashing", provenance: "weapon-base"}]}}});
const shield = {id: "shield", type: "gear", name: "Shield", effects: [], flags: {}, system: {active: true, armor: "shield", ruleElements: []}};
const feature = (rule, id="feature") => ({id, type: "feature", name: id, effects: [], flags: {}, system: {active: true, ruleElements: [rule]}});

/** The real Actor with these Items in a running combat. */
function hero(t, items, {might=10, agility=10, rules="2024", action=0, pool=null, used={}}={}) {
  setGlobal(t, "game", {combat: {id: "c", round: 1, turn: 0, started: true}, settings: {get: (scope, key) => ((key === "rulesVersion") ? rules : false)}});
  const actor = Object.assign(Object.create(WildPathActor.prototype), {id: "hero", uuid: "Actor.hero", name: "Hero", type: "character", effects: [], items,
    allApplicableEffects: () => [], statuses: new Set(), flags: {wildpath: {onceUsed: used}},
    system: {abilities: {might: {value: might}, agility: {value: agility}}, training: {}, details: {level: 5},
      pools: pool === null ? [] : [{id: "extra-attack", value: pool, max: 1}],
      resources: {action: {value: action, max: 1}, bonus: {value: 1, max: 1}, reaction: {value: 1, max: 1}, movement: {value: 30, max: 30}}}});
  for ( const item of items ) item.actor = actor;
  return actor;
}
const read = (actor, id) => actionDefinitionFromItem(actor.items.find(item => item.id === id)).definition;
const costs = definition => (definition.costs.anyOf ?? [definition.costs.allOf]).map(way => way.map(cost => cost.capability).join("+"));
const EXTRA_ATTACK = feature({schemaVersion: 1, id: "extra", type: "ExtraAttack", data: {resourceId: "extra-attack"}}, "extra");

test("Heavy: Disadvantage below 13 Might with a melee weapon and Agility with a ranged one; by size in 2014", t => {
  const sword = weapon("greatsword", {properties: ["heavy", "two-handed"]});
  const bow = weapon("longbow", {type: "ranged", properties: ["heavy", "two-handed"]});
  const club = weapon("club");
  const hindered = (actor, item) => {
    const {attack} = item.system.definition;
    return attackRollModeSources(actor, null, {...attack, item, context: {attack: {}, tags: attackTags(actor, item.system.definition, {item}).tags}}).length;
  };
  const items = () => [sword, bow, club];
  const each = options => { const actor = hero(t, items(), options); return items().map(item => hindered(actor, item)); };
  assert.deepEqual(each({might: 12, agility: 13}), [1, 0, 0]);
  assert.deepEqual(each({might: 13, agility: 12}), [0, 1, 0]);
  assert.deepEqual(each({might: 8, agility: 8, rules: "2014"}), [0, 0, 0], "2014: not by score");
  const halfling = hero(t, [...items(), {id: "s", type: "species", effects: [], flags: {}, system: {active: true, size: "small"}}], {might: 18, agility: 18, rules: "2014"});
  assert.deepEqual(items().map(item => hindered(halfling, item)), [1, 1, 0]);
  // Its size now is its Token's (Enlarge and Reduce write it there), whatever its prototype and species say.
  const placed = (actor, size) => Object.assign(actor, {getDependentTokens: () => [{id: "t", width: 1, flags: size ? {wildpath: {size}} : {}}]});
  assert.equal(hindered(placed(halfling, "medium"), sword), 0, "an enlarged halfling");
  assert.equal(hindered(placed(halfling), sword), 1, "a halfling whose Token tells no size");
  assert.equal(hindered(placed(hero(t, items(), {rules: "2014"}), "small"), sword), 1, "a reduced human");
  const giant = placed(halfling);
  giant.getDependentTokens = () => [{id: "t", width: 3, flags: {}}];
  assert.equal(hindered(giant, sword), 0, "a halfling whose Token is Huge");
  halfling.effects = [{id: "form", flags: {wildpath: {transformation: {formRef: "Actor.veteran", takes: [], keepItemTypes: ["species"]}}}}];
  assert.equal(hindered(placed(halfling), sword), 0, "a halfling in a Medium form");
});

test("a two-handed weapon attack is refused while wielding a Shield, unless a rule leaves the hands free", t => {
  const items = () => [weapon("longsword"), weapon("greatsword", {properties: ["two-handed"]}), {...shield, system: {...shield.system}}];
  const refused = (actor, id) => actor.forbiddingRule(read(actor, id))?.reason ?? null;
  const armed = hero(t, items());
  assert.deepEqual(["longsword", "greatsword"].map(id => refused(armed, id)), [null, "WILDPATH.REFUSAL.ShieldHand"]);
  // Its Opportunity Attack passes over the weapon it can't use, wherever that stands among its Items.
  assert.equal(commonAction(hero(t, items().reverse()), "opportunity").system.definition.id, "action:longsword");
  assert.equal(commonAction(hero(t, items().slice(1)), "opportunity").system.definition.id, "common:unarmed");
  const lowered = items();
  lowered[2].system.active = false;
  assert.equal(refused(hero(t, lowered), "greatsword"), null, "not equipped");
  const hovering = hero(t, [...items(), feature({schemaVersion: 1, id: "hands", type: "Allow", data: {lifts: "shield-hand", actions: {tagsAny: ["attack"]}}})]);
  assert.equal(refused(hovering, "greatsword"), null, "an Animated Shield hovers");
});

test("Loading: one shot with that weapon per Action, whatever Extra Attack gives; a rule lifts it", t => {
  const items = () => [weapon("crossbow", {type: "ranged", properties: ["loading"], base: "light-crossbow"}), weapon("sword"), EXTRA_ATTACK];
  const fresh = hero(t, items(), {action: 1, pool: 0});
  assert.deepEqual([costs(read(fresh, "crossbow")), read(fresh, "crossbow").metadata.loadingShot], [["extra-attack", "action"], {key: "loading:crossbow", turn: TURN}]);
  const fired = hero(t, items(), {pool: 1, used: {"loading:crossbow": TURN}});
  assert.deepEqual([costs(read(fired, "crossbow")), read(fired, "crossbow").restores.length], [["action"], 1], "a new Action still fires it, and fills the pool");
  const why = pool => {
    const actor = hero(t, items(), {action: 0, pool, used: {"loading:crossbow": TURN}});
    const [crossbow] = actor.items;
    crossbow.system.getActionDefinition = () => actionDefinitionFromItem(crossbow);
    return actionUnavailableReason({actor, action: {id: "crossbow"}});
  };
  assert.deepEqual([why(1), why(0).key], [{key: "WILDPATH.ACTIONBAR.Reason.LoadingShot", name: ""}, "WILDPATH.ACTIONBAR.Reason.Spent"],
    "an attack is left, but not for this weapon");
  assert.deepEqual([costs(read(fired, "sword")), read(fired, "sword").metadata.reloads], [["extra-attack", "action"], [{key: "loading:crossbow", turn: TURN}]]);
  assert.deepEqual(costs(read(hero(t, items(), {pool: 1, used: {"loading:crossbow": "c:1:1"}}), "crossbow")), ["extra-attack", "action"], "another turn's shot");
  const expert = feature({schemaVersion: 1, id: "expert", type: "Modifier", predicate: {tagsAny: ["base:light-crossbow"]},
    data: {domains: ["loading.ignored"], modifierType: "untyped", value: 1}});
  assert.deepEqual(costs(read(hero(t, [...items(), expert], {pool: 1, used: {"loading:crossbow": TURN}}), "crossbow")), ["extra-attack", "action"]);
});

test("Loading in play: the shot is recorded with its payment, so the second is refused until a new Action", async t => {
  setGlobal(t, "game", {combat: {id: "c", round: 1, turn: 0, started: true}});
  // Melee, so no enemy beside it gives Disadvantage.
  const {definition} = weapon("crossbow", {properties: ["loading"]}).system;
  const {sourceActor, targetToken, action, game} = syntheticRuntimeFixture(t, definition, {targetHealth: 30});
  Object.assign(sourceActor, {getExtraAttacks: () => ["extra-attack"]});
  sourceActor.system.pools = [{id: "extra-attack", label: "Extra Attack", value: 0, max: 1}];
  const clients = runtimeClients({game, player: {rollProviders: [createTestRollProvider({result: {natural: 2, total: 6}})]}});
  const use = () => buildFoundryActionUseIntent({actor: sourceActor, action, game: {user: {targets: new Set([{document: targetToken}])}}}).intent;
  await completed(clients, use());
  assert.deepEqual([sourceActor.system.resources.action.value, sourceActor.system.pools[0].value, sourceActor.flags.wildpath.onceUsed],
    [0, 1, {"loading:action:crossbow": TURN}]);
  const second = await clients.player.declareActionIntent(use());
  assert.notEqual(clients.gm.getRecord(second.resolutionId)?.state.status, "completed");
  assert.equal(sourceActor.system.pools[0].value, 1, "the other attack is still there for another weapon");
});
