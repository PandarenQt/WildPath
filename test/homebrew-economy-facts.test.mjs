import assert from "node:assert/strict";
import {test} from "node:test";
import {actionDefinitionActivationCost, actionDefinitionFromItem, validateActionDefinition} from "../module/helpers/action-definitions.mjs";
import {resolveActionConfiguration, withReplacedCosts} from "../module/helpers/action-configuration.mjs";
import {resolveActorResourcePayment, withResourceRestores} from "../module/resolvers/resource-resolver.mjs";
import {EFFECT_ENDINGS, builderToDefinition, definitionToBuilder} from "../module/helpers/action-builder.mjs";
import {ruleIssues} from "../module/helpers/rule-builder.mjs";
import {bindOwn, evaluatePredicate} from "../module/helpers/predicates.mjs";
import {requiresContext} from "../module/helpers/combat.mjs";
import {movedToward} from "../module/adapters/foundry-v14-forced-movement.mjs";
import {combatTurnContext} from "../module/adapters/foundry-v14-creature-tokens.mjs";
import {relationsToSource} from "../module/adapters/foundry-v14-reaction-provider.mjs";
import {ineligibleTarget} from "../module/adapters/foundry-v14-senses.mjs";
import {createFoundrySummons} from "../module/adapters/foundry-v14-summons.mjs";
import {createFoundryDying} from "../module/adapters/foundry-v14-dying.mjs";
import {automationTriggers} from "../module/adapters/foundry-v14-automation-dispatcher.mjs";
import {endEffectsWithItem} from "../module/resolvers/foundry-multiplayer-runtime.mjs";
import {problemsOf} from "../scripts/content/authored.mjs";

const ACTION = {allOf: [{capability: "action", amount: 1}]};

test("a splash: an action.completed Trigger deals what the completed Action's fire damage was", () => {
  const rule = {schemaVersion: 1, id: "splash", type: "Trigger", data: {event: "action.completed", match: {tagsAny: ["id:action:flask"]},
    predicate: {atLeast: {path: "event.data.damageByType.fire", value: 1}}, around: {radius: 5, anchor: "trigger-target", includeAnchor: false},
    action: {schemaVersion: 1, id: "action:splash", label: "Splash", costs: {allOf: []}, damage: [{id: "fire", damageType: "fire",
      expression: {type: "context", path: "event.data.damageByType.fire"}}]}}};
  assert.deepEqual(ruleIssues([rule]), []);
  const flask = {id: "flask", type: "gear", name: "Flask", system: {active: true, ruleElements: [rule]}};
  const actor = {id: "a", uuid: "Actor.a", items: [flask], effects: [], system: {}};
  const splash = damageByType => automationTriggers(actor, {type: "action.completed", phase: "information", tags: ["id:action:flask"], targets: [],
    source: {actorId: "a"}, data: {damage: 9, damageByType}}, {});
  assert.deepEqual(splash({fire: 6, slashing: 3}).map(entry => entry.definition.damage[0].expression.value), [6], "the fire of it, not the rest");
  assert.deepEqual(splash({slashing: 3}), [], "no fire dealt (or a miss): no splash");
});

test("targeting.eligible reads how much larger than its user a creature is, and its ability scores", () => {
  const token = (size, wits) => ({actor: {statuses: new Set(), system: {traits: {size}, abilities: {wits: {value: wits}}}}, width: 1, height: 1});
  const user = token("medium", 10);
  const refused = (predicate, target) => ineligibleTarget(predicate, target, user);
  const larger = {atLeast: {path: "largerBy", value: 1}};
  assert.deepEqual(["small", "medium", "large", "huge"].map(size => refused(larger, token(size, 10))), [true, true, false, false]);
  const dull = {atMost: {path: "actor.system.abilities.wits.value", value: 4}};
  assert.deepEqual([refused(dull, token("medium", 3)), refused(dull, token("medium", 5))], [false, true]);
});

/* An Action taken in place of one attack (`replacesAttack`) */

const horn = {schemaVersion: 1, id: "action:horn", label: "Horn", costs: ACTION, targeting: {type: "none"}, replacesAttack: true};
const fighter = {getExtraAttacks: () => ["extra-attack"], system: {pools: [{id: "extra-attack", label: "Extra", value: 0, max: 1}]}};
const read = (definition, actor) => actionDefinitionFromItem({id: "horn", type: "action", name: "Horn", actor, system: {definition}}).definition;
const system = (action, extra) => ({resources: {action: {value: action, max: 1}}, pools: [{id: "extra-attack", label: "Extra", value: extra, max: 1}]});

test("an Action that replaces an attack takes the Action first, leaving the attacks, or one attack left", () => {
  const definition = read(horn, fighter);
  const pay = actorSystem => resolveActorResourcePayment({actorSystem, cost: actionDefinitionActivationCost(definition)});
  const first = pay(system(1, 0));
  assert.deepEqual(first.paymentPlan.resources.map(entry => entry.capability), ["action"]);
  assert.equal(withResourceRestores(system(1, 0), first.mutationPlan, definition.restores).updates["system.pools.0.value"], 1);
  const later = pay(system(0, 1));
  assert.equal(later.ok, true);
  assert.equal(withResourceRestores(system(0, 1), later.mutationPlan, definition.restores).updates["system.pools.0.value"], 0);
  assert.equal(pay(system(0, 0)).ok, false, "nothing left to replace");
});

test("without Extra Attack it costs its Action, and without the flag nothing changes", () => {
  assert.equal(read(horn, null).restores, undefined);
  assert.deepEqual(read(horn, null).costs.allOf.map(cost => cost.capability), ["action"]);
  const {replacesAttack: _flag, ...plain} = horn;
  assert.equal(read(plain, fighter).restores, undefined);
  assert.equal("replacesAttack" in read(plain, fighter), false);
});

test("replacesAttack is refused by name when it isn't true on an Action costing one Action", () => {
  assert.equal(validateActionDefinition(horn).ok, true);
  for ( const bad of [{replacesAttack: "yes"}, {costs: {allOf: [{capability: "bonusAction", amount: 1}]}}, {costs: {allOf: []}}] ) {
    assert.deepEqual(validateActionDefinition({...horn, ...bad}).errors.map(entry => entry.path), ["replacesAttack"]);
  }
});

test("its Action paid as something else, it replaces no attack: the pool is neither drawn on nor filled", () => {
  const asReaction = withReplacedCosts(read({...horn, restores: [{resourceId: "horn", amount: 1}]}, fighter), {from: "action", to: "reaction"});
  assert.deepEqual(asReaction.costs.allOf.map(cost => cost.capability), ["reaction"]);
  assert.deepEqual(asReaction.restores.map(entry => entry.resourceId), ["horn"]);
  const swing = {...horn, replacesAttack: undefined, attack: {type: "melee", statistic: "weapon", ability: "might"}};
  assert.equal(withReplacedCosts(read(swing, fighter), {from: "action", to: "reaction"}).costs.anyOf.length, 2, "a weapon attack as before");
});

test("the Builder shows and writes replacesAttack", () => {
  assert.equal(definitionToBuilder(horn).sequence.replacesAttack, true);
  const {replacesAttack: _flag, ...plain} = horn;
  const on = builderToDefinition({sequence: {...definitionToBuilder(plain).sequence, replacesAttack: true}}, plain);
  assert.equal(on.definition.replacesAttack, true);
  const off = builderToDefinition({sequence: {...definitionToBuilder(horn).sequence, replacesAttack: false}}, horn);
  assert.equal(Boolean(off.definition.replacesAttack), false);
});

/* A chosen type reaches a rider's damage */

test("replaceDamageType reaches the damage a reaction's rider adds, by its id or all of it", () => {
  const rider = type => ({schemaVersion: 1, id: "action:brand", label: "Brand", costs: {allOf: []}, targeting: {type: "none"},
    rider: {damage: [{id: "brand", damageType: "fire", expression: {type: "dice", number: 1, faces: 6}},
      {id: "other", damageType: "fire", expression: {type: "dice", number: 1, faces: 4}}]},
    configuration: [{id: "kind", type: "damage-type", required: true, allowedDamageTypes: ["cold", "acid"],
      effects: [{type: "replaceDamageType", damageTypeChoiceId: "kind", ...type}]}]});
  const types = definition => {
    const result = resolveActionConfiguration({definition, actorSystem: {resources: {}, pools: []}, choices: {kind: "cold"}});
    assert.equal(result.ok, true, JSON.stringify(result.errors));
    return result.configuration.effectiveDefinition.rider.damage.map(component => component.damageType);
  };
  assert.deepEqual(types(rider({componentIds: ["brand"]})), ["cold", "fire"]);
  assert.deepEqual(types(rider({})), ["cold", "cold"]);
});

/* A chosen number in an effect's rules */

const glow = (options, ruleElements) => ({schemaVersion: 1, id: "action:glow", label: "Glow", costs: {allOf: []}, targeting: {type: "self"},
  configuration: [{id: "n", type: "select-one", required: true, options: options.map(value => ({id: `o${value}`, label: `${value}`, value})),
    effects: [{type: "bindChoice"}]}],
  effects: [{id: "glow", type: "effect", name: "Glow", duration: {value: 1, units: "minutes"}, ruleElements}]});
const N = "{{n}}";
const RULES = [
  {id: "light", type: "GrantLight", data: {bright: N, dim: {type: "constant", value: N}}},
  {id: "sense", type: "GrantSense", data: {sense: "darkvision", range: N}},
  {id: "bonus", type: "Modifier", data: {domains: ["check"], value: N}, predicate: {atLeast: {path: "actor.system.level", value: N}}},
  {id: "dice", type: "ExtraDamage", data: {domains: ["damage"], damageType: "fire", expression: {type: "dice", number: N, faces: 6}}},
  {id: "nested", type: "Trigger", data: {kind: "automation", event: "turn.started", match: {}, action: {schemaVersion: 1, id: "action:mend",
    label: "Mend", costs: {allOf: []}, targeting: {type: "self"}, healing: [{id: "h", expression: {type: "constant", value: N}}]}}}
];
const choose = (definition, choice) => resolveActionConfiguration({definition, actorSystem: {resources: {}, pools: []}, choices: {n: choice}});
const authored = definition => problemsOf([{name: "Glow", system: {definition}}]);

test("a choice of numbers binds a number anywhere in an effect's rules, nested Triggers included", () => {
  const definition = glow(["2", "4"], RULES);
  assert.equal(validateActionDefinition(definition).ok, true, JSON.stringify(validateActionDefinition(definition).errors));
  assert.deepEqual(authored(definition), []);
  const result = choose(definition, "o4");
  assert.equal(result.ok, true, JSON.stringify(result.errors));
  const [light, sense, bonus, dice, nested] = result.configuration.effectiveDefinition.effects[0].ruleElements;
  assert.deepEqual([light.data.bright, light.data.dim.value, sense.data.range, bonus.data.value, bonus.predicate.atLeast.value,
    dice.data.expression.number, nested.data.action.healing[0].expression.value], [4, 4, 4, 4, 4, 4, 4]);
});

test("a choice of words is still refused where a number stands", () => {
  const words = glow(["red", "4"], RULES);
  assert.equal(validateActionDefinition(words).ok, false, "its predicate's number");
  assert.ok(authored(glow(["red", "4"], [RULES[0]])).length > 0);
  assert.ok(authored(glow(["2"], [{...RULES[0], data: {bright: "{{other}}"}}])).length > 0, "a token nothing binds");
  for ( const unsure of [{required: false}, {dependsOn: ["more"]}, {predicate: {bloodied: true}}] ) {
    const definition = glow(["2", "4"], [RULES[0]]);
    Object.assign(definition.configuration[0], unsure);
    assert.ok(authored(definition).length > 0, "a choice that may go unanswered leaves its token");
  }
});

test("a bound number its rule can't use refuses the use by its choice's name", () => {
  const definition = glow(["2", "0"], [{id: "nested", type: "Trigger", data: {kind: "automation", event: "turn.started", match: {},
    action: {schemaVersion: 1, id: "action:mend", label: "Mend", costs: {allOf: []}, targeting: {type: "none"}, rider: {rerollDamage: {count: N}}}}}]);
  const good = choose(definition, "o2");
  assert.equal(good.ok, true, JSON.stringify(good.errors));
  const bad = choose(definition, "o0");
  assert.equal(bad.ok, false);
  assert.equal(bad.errors[0].choiceId, "n");
  assert.match(bad.errors[0].reason, /Glow/);
});

test("a number compared as text stays text", () => {
  const definition = glow(["2", "4"], [{id: "bonus", type: "Modifier", data: {domains: ["check"], value: N}, predicate: {equals: {path: "x", value: N}, notTagsAny: [N]}}]);
  const [rule] = choose(definition, "o4").configuration.effectiveDefinition.effects[0].ruleElements;
  assert.deepEqual([rule.data.value, rule.predicate.equals.value, rule.predicate.notTagsAny], [4, "4", ["4"]]);
});

/* Facts */

test("classLevel compares its creature's level in a class; a bad shape is invalid", () => {
  const actor = {system: {classes: [{id: "druid", name: "Druid", level: 3}]}};
  const ok = classLevel => evaluatePredicate({classLevel}, {actor}).ok;
  assert.deepEqual([ok({class: "druid"}), ok({class: "druid", atLeast: 3}), ok({class: "druid", atLeast: 4}), ok({class: "druid", atMost: 2}),
    ok({class: "bard"})], [true, true, false, false, false]);
  assert.equal(evaluatePredicate({classLevel: {class: "druid"}}, {}).ok, false, "no creature to read");
  for ( const bad of ["druid", {}, {class: "druid", atLeast: "3"}, {class: "druid", level: 3}, {class: "druid", atLeast: 5, atMost: 2}] ) {
    assert.equal(evaluatePredicate({classLevel: bad}, {actor}).code, "INVALID_PREDICATE", JSON.stringify(bad));
  }
  const reaction = {all: [{classLevel: {class: "druid", atLeast: 2}}, {equals: {path: "event.type", value: "attack.hit"}}]};
  assert.equal(evaluatePredicate(bindOwn(reaction, {actor}), {event: {type: "attack.hit"}}).ok, true, "a reaction's, judged as it is gathered");
});

/** A square Scene of 100-px, 5-foot fields, its Tokens fighting in a started combat on `turnOf`'s turn. */
function fight(tokens, {turnOf=null, round=1}={}) {
  const scene = {id: "s", tokenVision: false, grid: {type: 1, isSquare: true, size: 100, sizeX: 100, sizeY: 100, distance: 5}, dimensions: {size: 100, distance: 5}, tokens: []};
  scene.tokens = tokens.map(({id, x=0, y=0, size=1, disposition=1, path=[], ...details}) => {
    const token = {id, uuid: `Scene.s.Token.${id}`, x, y, width: size, height: size, elevation: 0, disposition, parent: scene,
      getCenterPoint: (p=token) => ({x: p.x + (size * 50), y: p.y + (size * 50)}), movementHistory: path.map(([px, py, action="displace"]) => ({x: px * 100, y: py * 100, action})),
      actor: {id, uuid: `Actor.${id}`, type: "npc", items: [], effects: [], statuses: new Set(), system: {senses: {}, details, resources: {health: {value: 5, max: 5}}}}};
    return token;
  });
  const combatants = scene.tokens.map(token => ({id: `c-${token.id}`, tokenId: token.id, sceneId: "s", actor: token.actor, update: async () => {}}));
  const combat = {id: "fight", started: true, round, turn: 0, turns: combatants, combatants, combatant: combatants.find(entry => entry.tokenId === turnOf) ?? null};
  return {scene, at: id => scene.tokens.find(token => token.id === id), game: {combat, combats: [combat], scenes: [scene]}};
}
/** Runs `body` with `game` as Foundry's global. */
const during = (game, body) => {
  const before = globalThis.game;
  globalThis.game = game;
  try { return body(); } finally { globalThis.game = before; }
};

test("movedToward: the straight last part of this turn's path that nears the target, on its own turn only", () => {
  const moved = (path, {turnOf="boar", target=[9, 0]}={}) => {
    const [x, y] = path.at(-1);
    const {at, game} = fight([{id: "boar", x: x * 100, y: y * 100, path}, {id: "prey", x: target[0] * 100, y: target[1] * 100}], {turnOf});
    return during(game, () => movedToward(at("boar"), at("prey")));
  };
  assert.equal(moved([[0, 0], [1, 0], [2, 0], [3, 0], [4, 0]]), 20);
  assert.equal(moved([[0, 5], [0, 4], [0, 3], [0, 3], [1, 3], [2, 3], [3, 3]], {target: [9, 3]}), 15, "only since it turned");
  assert.equal(moved([[0, 0], [1, 1], [2, 2]], {target: [6, 6]}), 10, "a diagonal");
  assert.equal(moved([[0, 0], [4, 0, "blink"], [5, 0]]), 5, "not the teleport");
  assert.equal(moved([[4, 0], [3, 0], [2, 0]]), 0, "away from it");
  assert.equal(moved([[0, 0], [4, 0]], {turnOf: "prey"}), 0, "another creature's turn");
  assert.equal(moved([[0, 0]]), 0);
});

test("an attack sees its attacker's first turn; a joiner's or another's turn is none", () => {
  const first = options => { const {at, game} = fight([{id: "a"}, {id: "b"}], options); return combatTurnContext(at("a"), at("b"), game).firstTurn; };
  assert.deepEqual([first({turnOf: "a"}), first({turnOf: "b"}), first({turnOf: "a", round: 2})], [true, false, false]);
  const {at, game} = fight([{id: "a"}, {id: "b"}], {turnOf: "a"});
  assert.deepEqual([requiresContext(at("a").actor, {game}).firstTurn, requiresContext(at("b").actor, {game}).firstTurn,
    requiresContext(at("a").actor, {game: {}}).firstTurn], [true, false, false]);
  // `acted`: whether it has had a turn yet, the running one included.
  assert.deepEqual([requiresContext(at("a").actor, {game}).acted, requiresContext(at("b").actor, {game}).acted,
    requiresContext(at("a").actor, {game: {}}).acted], [true, false, false]);
  // In round 3: b joined ahead of the running turn, so it has not acted; its first turn comes in round 4, a's was in round 1.
  const late = (round, turnOf, flags) => {
    const {at, game} = fight([{id: "b"}, {id: "a"}], {turnOf, round});
    for ( const entry of game.combats[0].combatants ) entry.flags = {wildpath: flags[entry.tokenId]};
    return ["a", "b"].map(id => { const {acted, firstTurn} = requiresContext(at(id).actor, {game}); return [acted, firstTurn, combatTurnContext(at(id), null, game).firstTurn]; });
  };
  const veteran = {turnStarted: 3, firstTurn: 1};
  assert.deepEqual(late(3, "a", {a: veteran, b: {}}), [[true, false, false], [false, false, false]]);
  assert.deepEqual(late(4, "b", {a: veteran, b: {turnStarted: 4, firstTurn: 4}}), [[true, false, false], [true, true, true]]);
  assert.deepEqual(late(5, "b", {a: veteran, b: {turnStarted: 5, firstTurn: 4}})[1], [true, false, false]);
});

test("a reaction sees each creature's size against the source's and the subtypes of source and target", () => {
  const {scene, game} = fight([{id: "ogre", size: 2, x: 0, subtype: "giantkin", disposition: -1}, {id: "imp", x: 300, subtype: "devil"}, {id: "twin", size: 2, x: 600}], {turnOf: "ogre"});
  during(game, () => {
    const relations = relationsToSource(scene, {source: {tokenId: "ogre"}});
    assert.deepEqual([relations.imp.largerBy, relations.twin.largerBy], [1, 0]);
    assert.equal(relationsToSource(scene, {source: {tokenId: "imp"}}).ogre.largerBy, -1);
  });
});

test("damaged is a fact of an eligible target; a full creature is not", () => {
  const {scene, at} = fight([{id: "hurt"}, {id: "whole"}, {id: "healer"}]);
  at("hurt").actor.system.resources.health.value = 4;
  const damaged = {equals: {path: "damaged", value: true}};
  assert.deepEqual(scene.tokens.map(token => ineligibleTarget(damaged, token, at("healer"))), [false, true, true]);
});

test("a creature dropped tells whether it was the user's enemy, and its subtype", async () => {
  const {at, game} = fight([{id: "hero"}, {id: "fiend", disposition: -1, type: "fiend", subtype: "demon"}, {id: "friend", type: "humanoid"}]);
  const documents = {};
  for ( const id of ["hero", "fiend", "friend"] ) {
    const token = at(id);
    token.actor.getDependentTokens = () => [token];
    Object.assign(documents, {[token.uuid]: token, [token.actor.uuid]: token.actor});
    if ( id !== "hero" ) token.actor.system.resources.health.value = 0;
  }
  const dying = createFoundryDying({game: {...game, user: {id: "gm"}, users: {activeGM: {id: "gm"}}}, coordinator: {}, resolveAction: async () => ({ok: false}),
    fromUuid: async uuid => documents[uuid] ?? null});
  const hit = id => ({type: "durabilityDamage", target: {actorRef: `Actor.${id}`, actorId: id, tokenId: id}, plan: {type: "damage", from: 5, to: 0, amount: 5, max: 5}});
  const dropped = await dying.droppedBy({state: {source: {tokenRef: at("hero").uuid}, mutationPlans: [hit("fiend"), hit("friend")]}});
  assert.deepEqual(dropped.map(({data}) => [data.hostile, data.targetSubtype]), [[true, "demon"], [false, null]]);
});

/* A summoner told of its summons' ends */

/** Two hounds a hero called, and a stray nobody did; what `summon.ended` told, on client `user`. */
function called(user="gm") {
  const world = fight([{id: "hero"}, {id: "one", type: "beast"}, {id: "two", type: "beast"}, {id: "stray", type: "beast"}]);
  const told = [];
  const game = {...world.game, user: {id: user}, users: {activeGM: {id: "gm"}},
    wildpath: {automation: {dispatch: async (type, event) => { if ( type === "summon.ended" ) told.push([event.actor.id, event.targets.map(target => target.tokenId), event.data.reason, event.tags]); }}}};
  for ( const token of world.scene.tokens ) {
    token.actor.token = token;
    token.actor.isToken = true;
    token.actor.update = async data => { if ( "system.resources.health.value" in data ) token.actor.system.resources.health.value = data["system.resources.health.value"]; };
    token.actor.toggleStatusEffect = async status => { token.actor.statuses.add(status); };
    if ( ["one", "two"].includes(token.id) ) token.flags = {wildpath: {summon: {casterUuid: "Actor.hero", kind: "summon", tags: ["id:action:call"]}}};
  }
  const before = {game: globalThis.game, fromUuidSync: globalThis.fromUuidSync};
  Object.assign(globalThis, {game, fromUuidSync: uuid => world.scene.tokens.find(token => token.actor.uuid === uuid)?.actor ?? null});
  const dying = createFoundryDying({game, coordinator: {}, resolveAction: async () => ({ok: false}), fromUuid: async () => null});
  const summons = createFoundrySummons({game, companions: {}, logger: console, fromUuid: async () => null});
  const damage = async (id, from, to) => {
    world.at(id).actor.system.resources.health.value = to;
    await dying.afterPlans(world.at(id).actor, [{type: "durabilityDamage", plan: {type: "damage", from, to, amount: from - to, max: 5}}]);
  };
  return {...world, told, dying, summons, damage, done: () => Object.assign(globalThis, before)};
}

test("a summoner is told once of each summon that drops or leaves, with why, never both", async t => {
  const {at, told, summons, damage, done} = called();
  t.after(done);
  await damage("one", 5, 2);
  assert.deepEqual(told, [], "hurt only");
  await damage("one", 2, 0);
  await damage("stray", 5, 0);
  assert.deepEqual(told, [["hero", ["one"], "dropped", ["id:action:call"]]]);
  await summons.onTokenDeleted(at("one"));
  assert.equal(told.length, 1, "its Token going after it dropped tells nothing more");
  await summons.onTokenDeleted(at("two"));
  await summons.onTokenDeleted(at("stray"));
  assert.deepEqual(told.slice(1), [["hero", [], "left", ["id:action:call"]]]);
});

test("a death without damage is told too; a dead summoner and another client tell nothing", async t => {
  const {at, told, dying, damage, done} = called();
  t.after(done);
  await dying.die(at("one").actor);
  assert.deepEqual(told.map(([, , reason]) => reason), ["dropped"]);
  at("hero").actor.statuses.add("dead");
  await damage("two", 5, 0);
  assert.equal(told.length, 1);
  done();
  const player = called("player");
  t.after(player.done);
  await player.damage("one", 5, 0);
  await player.summons.onTokenDeleted(player.at("two"));
  assert.deepEqual(player.told, []);
});

test("a summon a reaction's own damage dropped is told of by the runtime, and not again when it is found dead or leaves", async t => {
  const {at, told, dying, summons, done} = called();
  t.after(done);
  const one = at("one");
  one.actor.system.resources.health.value = 0;
  const reading = createFoundryDying({game: globalThis.game, coordinator: {}, resolveAction: async () => ({ok: false}), fromUuid: async uuid => (uuid === one.actor.uuid) ? one.actor : null});
  await reading.afterResolution({state: {mutationPlans: [{type: "durabilityDamage", target: {actorRef: one.actor.uuid, tokenId: "one"}, plan: {type: "damage", from: 5, to: 0, amount: 5}}]}});
  await dying.die(one.actor);
  await summons.onTokenDeleted(one);
  assert.deepEqual(told.map(([, targets, reason]) => [targets, reason]), [[["one"], "dropped"]]);
});

/* An effect that ends with the item it came from */

const warding = {schemaVersion: 1, id: "action:ward", label: "Ward", costs: {allOf: []}, targeting: {type: "self"},
  effects: [{id: "ward", type: "effect", name: "Ward", duration: {value: 8, units: "hours"}, endsWhen: ["itemGone"], ruleElements: []},
    {id: "slow", type: "condition", conditionId: "prone", metadata: {endsWhen: "itemGone"}}, {id: "plain", type: "condition", conditionId: "prone"}]};

test("itemGone names the gear an Action came from on its rows alone, a Trigger's inline Action too", () => {
  const cloak = {id: "cloak", uuid: "Actor.a.Item.cloak", type: "gear", documentName: "Item", system: {active: true,
    ruleElements: [{id: "dawn", type: "Trigger", data: {event: "turn.started", action: warding}}]}};
  const action = {id: "act", uuid: "Actor.a.Item.act", type: "action", documentName: "Item", name: "Ward", flags: {wildpath: {grantedBy: "cloak"}}, system: {definition: warding}};
  const actor = {id: "a", uuid: "Actor.a", items: Object.assign([cloak, action], {get: id => [cloak, action].find(item => item.id === id)}), effects: []};
  cloak.actor = action.actor = actor;
  const from = definition => definition.effects.map(effect => effect.metadata?.fromItem ?? null);
  const read = actionDefinitionFromItem(action);
  assert.equal(read.ok, true, JSON.stringify(read.errors));
  assert.deepEqual(from(read.definition), ["Actor.a.Item.cloak", "Actor.a.Item.cloak", null]);
  const [trigger] = automationTriggers(actor, {id: "e", type: "turn.started", actorId: "a", data: {}});
  assert.deepEqual(from(trigger.definition), ["Actor.a.Item.cloak", "Actor.a.Item.cloak", null]);
  assert.equal(JSON.stringify(warding).includes("fromItem"), false, "the stored data is untouched");
  // What an enchantment hands out comes from the Item it is put on, not from the Action that puts it there (Flame Tongue).
  const forge = {...action, flags: {}, system: {definition: {...warding, configuration: [{id: "item", type: "select-one", label: "Item", required: true, options: [], optionsFrom: {type: "gear"}}],
    enchant: {choiceId: "item", effects: [{name: "Bound", ruleElements: [], grantedActions: [{name: "Ward", type: "action", system: {definition: warding}}]}]}}}};
  const forged = actionDefinitionFromItem(forge);
  assert.equal(forged.ok, true, JSON.stringify(forged.errors));
  assert.deepEqual(from(forged.definition), ["Actor.a.Item.act", "Actor.a.Item.act", null]);
  assert.equal(JSON.stringify(forged.definition.enchant).includes("fromItem"), false);
  assert.equal(validateActionDefinition({...warding, effects: [{...warding.effects[0], endsWhen: {when: "itemGone", feet: 5}}]}).ok, false);
});

test("putting the item away, losing its attunement or losing it ends its effects on every creature, once", async () => {
  const effect = (id, fromItem, endsWhen=["itemGone"]) => ({id, flags: {wildpath: {conditionEffect: {definition: {endsWhen}, metadata: {fromItem}}}}});
  const creature = (id, effects) => ({id, uuid: `Actor.${id}`, effects, ended: [], async deleteEmbeddedDocuments(_type, ids, options) {
    this.ended.push([...ids, options.wildpath.endedBy]);
    this.effects = this.effects.filter(entry => !ids.includes(entry.id));
  }});
  const setup = user => {
    const wearer = creature("wearer", [effect("mine", "I"), effect("other", "J"), effect("lasting", "I", ["sourceDies"])]);
    const ally = creature("ally", [effect("theirs", "I")]);
    return {wearer, ally, item: system => ({uuid: "I", actor: wearer, system}), game: {user: {id: user}, users: {activeGM: {id: "gm"}}, actors: [wearer, ally], scenes: []}};
  };
  const {wearer, ally, item, game} = setup("gm");
  assert.deepEqual(await endEffectsWithItem(item({active: true, attunement: "attuned"}), {game}), [], "still worn");
  await Promise.all([endEffectsWithItem(item({active: false}), {game}), endEffectsWithItem(item({active: false}), {gone: true, game})]);
  assert.deepEqual([wearer.ended, ally.ended], [[["mine", "itemGone"]], [["theirs", "itemGone"]]]);
  assert.deepEqual(wearer.effects.map(entry => entry.id), ["other", "lasting"]);
  for ( const [system, options] of [[{active: true, attunement: "required"}, {}], [{active: true}, {gone: true}]] ) {
    const each = setup("gm");
    assert.deepEqual((await endEffectsWithItem(each.item(system), {game: each.game, ...options})).sort(), ["mine", "theirs"]);
  }
  const player = setup("player");
  assert.deepEqual(await endEffectsWithItem(player.item({active: false}), {game: player.game}), [], "the active GM only");
});

test("the Builder keeps a chosen number's token in an effect's rules as another field changes, and shows itemGone", () => {
  const definition = glow(["2", "4"], RULES);
  const model = definitionToBuilder(definition);
  const written = builderToDefinition({effects: model.effects.map(effect => ({...effect, name: "Shine"}))}, definition);
  assert.deepEqual(written.errors, []);
  assert.equal(written.definition.effects[0].name, "Shine");
  assert.deepEqual(written.definition.effects[0].ruleElements, RULES);
  assert.ok(EFFECT_ENDINGS.includes("itemGone"));
});
