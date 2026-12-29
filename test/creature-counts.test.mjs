import {test} from "node:test";
import assert from "node:assert/strict";

globalThis.Actor = class {};
globalThis.foundry = {data: {fields: {}, ActiveEffectTypeDataModel: class {}}, documents: {Combatant: class {}},
  utils: {isEmpty: value => Object.keys(value).length === 0, randomID: () => "id"}};
const {WILDPATH} = await import("../module/config.mjs");
globalThis.CONFIG = {WILDPATH};
globalThis.game = {i18n: {localize: key => key, format: key => key}};
const {default: WildPathActor} = await import("../module/documents/actor.mjs");
const {FOUNDRY_GRID_TYPES} = await import("../module/adapters/foundry-v14-tactical-grid-adapter.mjs");
const {countCreatures} = await import("../module/adapters/foundry-v14-auras.mjs");
const {ineligibleTarget} = await import("../module/adapters/foundry-v14-senses.mjs");
const {bindOwn, bindRelated, evaluatePredicate} = await import("../module/helpers/predicates.mjs");
const {evaluateValueExpression, withCounts} = await import("../module/helpers/value-expressions.mjs");
const {extraDamageFromRuleElements} = await import("../module/helpers/rule-elements.mjs");
const {validateActionDefinition, withItemCounts} = await import("../module/helpers/action-definitions.mjs");
const {formatFormula, parseFormula} = await import("../module/helpers/formula.mjs");
const {ruleIssues} = await import("../module/helpers/rule-builder.mjs");

/** Creatures on a gridless Scene, 5 feet to 100 pixels: `{id: [x, disposition, {type, statuses, hidden, rules}]}`. */
function world(creatures) {
  const scene = {id: "scene", regions: [], walls: [], tokenVision: false, dimensions: {distance: 5, size: 100, units: "ft"},
    grid: {type: FOUNDRY_GRID_TYPES.GRIDLESS, isGridless: true, isSquare: false, isHexagonal: false, distance: 5, size: 100, units: "ft", getVertices: () => []}};
  const actors = {};
  scene.tokens = Object.entries(creatures).map(([id, [x, disposition, {type="humanoid", statuses=[], hidden=false, rules=[], system={}}={}]]) => {
    const actor = Object.assign(Object.create(WildPathActor.prototype), {id, uuid: `Actor.${id}`, name: id, type: "npc", isToken: true, effects: [], flags: {},
      items: [{id: "charm", name: "Charm", type: "feature", system: {active: true, modifiers: [], ruleElements: rules}}],
      statuses: new Set(statuses), system: {details: {type, size: "medium", level: 5}, abilities: {}, resources: {}, pools: [], ...system}});
    actor.allApplicableEffects = () => [];
    actor.token = {id, uuid: `Scene.scene.Token.${id}`, documentName: "Token", parent: scene, disposition, hidden, x, y: 0, width: 1, height: 1, depth: 1,
      elevation: 0, getOccupiedGridSpaceOffsets: () => [], actor};
    actors[id] = actor;
    return actor.token;
  });
  scene.tokens.get = id => scene.tokens.find(token => token.id === id) ?? null;
  return actors;
}
const crowd = () => world({hero: [0, 1], friend: [100, 1], wolf: [-100, -1, {type: "beast", statuses: ["prone"]}], ogre: [300, -1, {type: "giant"}],
  goat: [-200, 0, {type: "beast"}], ghost: [100, -1, {hidden: true}], corpse: [100, -1, {statuses: ["dead"]}], barrel: [100, 0, {type: "object"}]});
const count = (actor, filter, more={}) => evaluateValueExpression({type: "creature-count", ...filter}, {actor, ...more});

test("creatures are counted by side, type, status and distance, never itself, the dead, the hidden or an object", () => {
  const {hero} = crowd();
  const of = filter => count(hero, filter).value;
  assert.deepEqual([of({}), of({within: 5}), of({side: "enemies"}), of({side: "enemies", within: 5}), of({side: "allies"})], [4, 3, 2, 1, 1]);
  assert.deepEqual([of({creatureType: "beast"}), of({status: "prone"}), of({creatureType: "object", within: 5}), of({creatureType: "fiend"})], [2, 1, 1, 0]);
  assert.equal(countCreatures(null), 0);
});

test("around a target neither it nor the attacker counts, and sides stay the attacker's", () => {
  // The friend and the goat stand by the wolf, the ogre by itself.
  const {hero, friend, wolf, ogre} = world({hero: [0, 1], friend: [200, 1], wolf: [100, -1], goat: [100, 0], ogre: [900, -1]});
  const near = (target, filter={}) => count(hero, {within: 5, around: "target", ...filter}, {related: {target}});
  assert.deepEqual([near(ogre).value, near(wolf).value, near(friend).value, near(wolf, {side: "allies"}).value], [0, 2, 2, 1]);
  const alone = {creatureCount: {within: 5, around: "target", atMost: 0}};
  const holds = target => evaluatePredicate(alone, {actor: hero, related: {target}}).ok;
  assert.deepEqual([holds(ogre), holds(wolf), holds(null)], [true, false, false]);
  assert.equal(evaluatePredicate(alone, {actor: hero}).ok, false, "no attack");
  // Sides as the target sees them: `related`.
  assert.equal(evaluateValueExpression({type: "related", creature: "target", value: {type: "creature-count", side: "enemies"}}, {actor: hero, related: {target: ogre}}).value, 2);
});

test("nothing is counted while a creature is prepared", () => {
  const {hero} = crowd();
  let seen;
  const base = Object.getPrototypeOf(WildPathActor.prototype);
  base.prepareData = function() { seen = [this.countCreatures({}), evaluatePredicate({creatureCount: {atMost: 9}}, {actor: this}).ok]; };
  try { hero.prepareData(); } finally { delete base.prepareData; }
  assert.deepEqual(seen, [null, false]);
  assert.equal(hero.countCreatures({}), 4);
});

test("an Action's numbers and extra damage have the count written in, a wrong shape is refused", () => {
  const {hero, ogre} = crowd();
  const each = {type: "creature-count", side: "enemies", within: 5};
  assert.deepEqual(withItemCounts({damage: [{expression: {type: "dice", number: each, faces: 6}}], effects: [{ruleElements: [each]}]}, hero),
    {damage: [{expression: {type: "dice", number: {type: "constant", value: 1}, faces: 6}}], effects: [{ruleElements: [each]}]});
  const dealt = (expression, context) => extraDamageFromRuleElements([{ruleElements: [{schemaVersion: 1, id: "pack", type: "ExtraDamage", data: {domains: ["damage"], expression}}],
    source: null}], {domains: ["damage"], context: {actor: hero, ...context}})[0].expression;
  assert.deepEqual(dealt(each, {}), {type: "constant", value: 1});
  const byTarget = {type: "creature-count", around: "target"};
  assert.deepEqual([dealt(byTarget, {related: {target: ogre}}), dealt(byTarget, {})], [{type: "constant", value: 3}, {type: "constant", value: 0}]);
  // An aura's bearer, who knows no target, leaves it to the creature that attacks.
  assert.deepEqual(withCounts(byTarget, {actor: hero}), byTarget);
  const refused = expression => validateActionDefinition({id: "howl", damage: [{expression, damageType: "cold"}]}).ok === false;
  assert.deepEqual([each, {type: "party-size"}, {...each, side: "foes"}, {...each, within: 0}, {...each, radius: 5}].map(refused), [false, false, true, true, true]);
  const rule = creatureCount => ruleIssues([{schemaVersion: 1, id: "r", type: "RollMode", predicate: {creatureCount}, data: {domains: ["attack"], mode: "advantage"}}]).length;
  assert.deepEqual([{within: 5}, {atMost: 0}, {side: "foes"}, {atLeast: 3, atMost: 1}, "many"].map(rule), [0, 0, 1, 1, 1]);
});

test("a creature's size is a step its values read, its Token's now", () => {
  const {hero, ogre} = crowd();
  const size = {type: "creature-size"};
  assert.equal(evaluateValueExpression(size, {actor: hero}).value, 3);
  hero.items.push({id: "folk", type: "species", system: {size: "small"}});
  assert.equal(evaluateValueExpression(size, {actor: hero}).value, 2, "one square, Small by its species");
  Object.assign(ogre.token, {width: 2, height: 2});
  const attacked = {type: "related", creature: "target", value: size};
  assert.equal(evaluateValueExpression(attacked, {actor: hero, related: {target: ogre}}).value, 4);
  assert.deepEqual(withCounts([size, attacked], {actor: hero, related: {target: ogre}}), [{type: "constant", value: 2}, {type: "constant", value: 4}]);
  assert.deepEqual(withCounts(attacked, {actor: hero}), attacked, "no target known yet");
  assert.equal(validateActionDefinition({id: "howl", damage: [{expression: size, damageType: "cold"}]}).ok, true);
  assert.equal(formatFormula(parseFormula("max(size - 3, 0)").expression), "max(size - 3, 0)");
  assert.equal(evaluateValueExpression(size, {actor: {}}).ok, false);
});

test("the party's size counts the characters players own", () => {
  const was = globalThis.game;
  const character = more => ({type: "character", hasPlayerOwner: true, system: {}, ...more});
  globalThis.game = {...was, actors: [character(), character(), character({hasPlayerOwner: false}), character({system: {companion: {kind: "summon"}}}), {type: "npc", hasPlayerOwner: true}]};
  try { assert.equal(evaluateValueExpression({type: "multiply", terms: [{type: "party-size"}, 10]}).value, 20); } finally { globalThis.game = was; }
  assert.equal(evaluateValueExpression({type: "party-size"}).ok, false);
});

test("the Builder's formulas write and read the counts", () => {
  for ( const text of ["party * 10", "enemies(10)", "min(allies(5), 3)", "creatures(30) + 1"] ) assert.equal(formatFormula(parseFormula(text).expression), text);
  assert.deepEqual(parseFormula("enemies(10)").expression, {type: "creature-count", side: "enemies", within: 10});
  assert.deepEqual(["enemies", "enemies(0)", "allies(near)"].map(text => parseFormula(text).ok), [false, false, false]);
  assert.equal(formatFormula({type: "creature-count", status: "prone", within: 5}), null);
});

test("a limit may be an expression of its creature, and a reaction's is worked out as it is offered", () => {
  const actor = {system: {details: {level: 5}, pools: [{id: "sparks", value: 3, max: 4}], abilities: {}}};
  const holds = (key, path, value, context) => evaluatePredicate({[key]: {path, value}}, {actor, ...context});
  const level = {type: "character-level"}, sparks = {type: "resource-current", resource: "sparks"};
  assert.deepEqual([holds("atMost", "foe", level, {foe: 5}).ok, holds("atMost", "foe", level, {foe: 6}).ok, holds("atLeast", "foe", sparks, {foe: 3}).ok,
    holds("atLeast", "foe", sparks, {foe: 2}).ok], [true, false, true, false]);
  assert.deepEqual([evaluatePredicate({atMost: {path: "foe", value: level}}, {foe: 1}).code, holds("atMost", "foe", {type: "levle"}, {foe: 1}).code], ["PREDICATE_FAILED", "INVALID_PREDICATE"]);
  const sum = {type: "add", terms: [level, {type: "context", path: "event.data.margin"}]};
  const asked = {all: [{atMost: {path: "event.data.damage", value: sum}}, {atLeast: {path: "event.data.damage", value: sparks}}]};
  for ( const bind of [bindRelated, bindOwn] ) {
    const bound = bind(asked, {actor, actorSystem: actor.system});
    const answered = (damage, margin) => evaluatePredicate(bound, {event: {data: {damage, margin}}}).ok;
    assert.deepEqual([answered(7, 2), answered(8, 2), answered(2, 2)], [true, false, false]);
  }
});

test("a rule asks whether its creature is proficient in a skill or knows a language, its rules' too", () => {
  const rule = (type, data) => ({schemaVersion: 1, id: type, type, data});
  const {sage, novice} = world({sage: [0, 1, {rules: [rule("Proficiency", {domains: ["check.stealth"], level: "proficient"}), rule("Proficiency", {domains: ["check.arcana"], level: "half"}),
    rule("GrantLanguage", {language: "giant"}), rule("GrantLanguage", {language: "any"}),
    // One that depends on a language never answers for itself.
    {...rule("GrantLanguage", {language: "infernal"}), id: "infernal", predicate: {knowsLanguage: "infernal"}}],
  system: {skills: {insight: {proficiency: 1}}, training: {languages: ["Draconic", "standard"]}}}], novice: [500, 1]});
  const holds = (predicate, actor=sage) => evaluatePredicate(predicate, {actor}).ok;
  assert.deepEqual(["insight", "stealth", "arcana", "nature"].map(proficientSkill => holds({proficientSkill})), [true, true, false, false]);
  assert.deepEqual(["draconic", "elvish", "giant", "infernal", "abyssal"].map(knowsLanguage => holds({knowsLanguage})), [true, true, true, false, false]);
  assert.deepEqual([holds({knowsLanguage: "draconic"}, novice), evaluatePredicate({knowsLanguage: "draconic"}, {}).ok], [false, false]);
  assert.deepEqual([{knowsLanguage: ""}, {proficientSkill: 3}].map(predicate => evaluatePredicate(predicate, {actor: sage}).code), ["INVALID_PREDICATE", "INVALID_PREDICATE"]);
  // A creature an Action may target is asked the same.
  const targets = predicate => [sage, novice].map(({token}) => !ineligibleTarget(predicate, token, null));
  assert.deepEqual([targets({knowsLanguage: "draconic"}), targets({proficientSkill: "insight"}), targets({creatureCount: {within: 5, atMost: 0}})], [[true, false], [true, false], [true, true]]);
});
