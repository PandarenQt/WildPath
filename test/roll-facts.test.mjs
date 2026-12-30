import assert from "node:assert/strict";
import {test} from "node:test";
import {combatTurnContext} from "../module/adapters/foundry-v14-creature-tokens.mjs";
import {requiresContext} from "../module/helpers/combat.mjs";
import {evaluatePredicate} from "../module/helpers/predicates.mjs";
import {attackFacts, saveContext} from "../module/resolvers/foundry-multiplayer-runtime.mjs";
import {LINTS} from "../scripts/content/authored-lints.mjs";
import {FakeSquareGrid} from "./fixtures/foundry-grids.mjs";
import {fakeActor, fakeGame, fakeScene, fakeTokenDocument} from "./fixtures/action-runtime.mjs";

const is = (path, value) => ({equals: {path, value}});
const holds = (predicate, context) => evaluatePredicate(predicate, context).ok;
const given = (id, source, statuses, more={}) => ({id, statuses: new Set(statuses), flags: {wildpath: {conditionEffect: {sourceRef: source, ...more}}}});

/** A knight on its horse beside an ogre, in a fight the ogre leads. */
function scene() {
  const place = fakeScene(new FakeSquareGrid(), {id: "yard"});
  const make = (id, size, i, disposition) => {
    const actor = fakeActor(id, {size, system: {resources: {health: {value: 10, max: 10}}}});
    const token = fakeTokenDocument({id, actor, scene: place, offset: {i, j: 0}, disposition});
    Object.assign(actor, {isToken: true, token});
    return token;
  };
  const [knight, ogre, horse] = [make("knight", "medium", 0, 1), make("ogre", "large", 1, -1), make("horse", "large", 0, 1)];
  knight.flags = {wildpath: {mount: "horse"}};
  place.tokens = Object.assign([knight, ogre, horse], {get: id => place.tokens.find(token => token.id === id)});
  const turns = [ogre, knight].map(token => ({id: token.id, tokenId: token.id, sceneId: place.id, token, actorId: token.actor.id, actor: token.actor}));
  const combat = {id: "fight", started: true, round: 1, turn: 1, combatant: turns[1], turns, combatants: turns};
  const game = {...fakeGame(), scenes: [place], actors: [], combats: [combat], combat};
  const facts = (attackerToken, targetToken) => attackFacts({type: "melee", attacker: attackerToken.actor, target: targetToken.actor, attackerToken, targetToken, distance: 5, game});
  return {knight, ogre, horse, game, facts};
}

test("an attack tells both sizes, the target's concentration, and whether its attacker attacked already this turn", () => {
  const {knight, ogre, game, facts} = scene();
  const {attack} = facts(knight, ogre);
  assert.deepEqual([attack.attackerSize, attack.targetSize, attack.targetLargerBy, attack.targetConcentrating, attack.attackedThisTurn], ["medium", "large", 1, false, false]);
  assert.equal(facts(ogre, knight).attack.targetLargerBy, -1);
  knight.actor.effects = [given("hold", "Actor.ogre", ["restrained"], {concentration: {sourceRef: "Actor.ogre"}})];
  knight.actor.flags = {wildpath: {attackTurn: "fight:1:knight"}};
  const later = facts(knight, ogre).attack;
  assert.deepEqual([later.targetConcentrating, later.attackedThisTurn], [true, true]);
  knight.actor.flags = {wildpath: {attackTurn: "fight:0:knight"}};
  assert.equal(facts(knight, ogre).attack.attackedThisTurn, false, "an earlier turn's");
  assert.deepEqual([[knight, ogre], [ogre, knight]].map(pair => combatTurnContext(...pair, game).firstInOrder), [false, true], "first in the Initiative order");
  assert.deepEqual([knight, ogre].map(token => requiresContext(token.actor, {game}).firstInOrder), [false, true]);
  assert.deepEqual([4, 9].map(value => requiresContext({system: {resources: {health: {value, max: 9}}}}, {game}).damaged), [true, false],
    "`requires` reads whether its creature is hurt");
});

test("a rule on attacks against its creature reads the attacker, and any rule the mount a creature rides", () => {
  const {knight, ogre, facts} = scene();
  const seen = {...facts(ogre, knight), actor: knight.actor};
  const attacker = predicate => ({related: {creature: "attacker", predicate}});
  const mounted = {related: {creature: "mount", predicate: {}}};
  assert.equal(holds(attacker({hasCondition: "prone"}), seen), false);
  ogre.actor.statuses = new Set(["prone"]);
  assert.equal(holds(attacker({hasCondition: "prone"}), seen), true);
  assert.equal(holds(attacker({}), {actor: knight.actor}), false, "no attack: no attacker");
  assert.deepEqual([holds(mounted, seen), holds({related: {creature: "mount", predicate: is("actor.name", "horse")}}, seen), holds(attacker(mounted), seen),
    holds({related: {creature: "target", predicate: mounted}}, seen)], [true, true, false, true]);
});

test("a save tells what the saver resists, what it is immune to, and the conditions its source bears from it", () => {
  const {knight, ogre, game} = scene();
  ogre.actor.getDamageProfile = () => ({resistances: [{damageTypes: ["cold"]}, {damageTypes: ["fire"], from: ["weapon"]}], immunities: [{damageTypes: ["poison"]}]});
  knight.actor.effects = [given("grip", "Actor.ogre", ["grappled"])];
  const {context} = saveContext({tags: [], damage: []}, "might", ogre, {saver: ogre.actor, source: knight.actor, sourceToken: knight, game});
  assert.deepEqual([context.save.resists, context.save.immuneTo, context.save.fromSaver], [{cold: true}, {poison: true}, {grappled: true}]);
  assert.equal(holds(is("save.immuneTo.poison", true), context), true);
  assert.deepEqual(saveContext(null, "might").context.save.resists, {}, "no creature: none");
});

test("the d20 of an Initiative is a fact of initiative.rolled alone among the turn's events", () => {
  const told = LINTS.find(({says}) => says.startsWith("its event does not tell this fact"));
  const trigger = event => told.rule({type: "Trigger", data: {event, predicate: is("event.data.natural", 20)}});
  assert.deepEqual(["initiative.rolled", "test.resolved", "turn.started"].map(trigger), [false, false, true]);
});

test("a save is tagged with each damage type its Action deals, spell or not, one still to be chosen aside", () => {
  const tags = definition => saveContext(definition, "agility").context.tags;
  const deals = (...types) => types.map(damageType => ({expression: 1, damageType}));
  assert.deepEqual([tags({tags: ["breath"], damage: deals("fire", "cold", "fire")}), tags({tags: ["damage:fire"], damage: deals("fire")}), tags({damage: deals("{{type}}")}), tags(null)],
    [["breath", "damage:fire", "damage:cold"], ["damage:fire"], [], []]);
});
