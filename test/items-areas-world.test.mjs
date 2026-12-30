import {test} from "node:test";
import assert from "node:assert/strict";
import {evaluatePredicate} from "../module/helpers/predicates.mjs";
import {evaluateValueExpression} from "../module/helpers/value-expressions.mjs";
import {evaluateRuleElement} from "../module/helpers/rule-elements.mjs";
import {unmetAttunement} from "../module/helpers/effect-sources.mjs";
import {actionDefinitionFromAction, validateActionDefinition} from "../module/helpers/action-definitions.mjs";
import {ruleGaps, rowsToRules, rulesToRows} from "../module/helpers/rule-builder.mjs";
import {builderGaps, builderToDefinition, definitionToBuilder} from "../module/helpers/action-builder.mjs";
import {endEffectsOnTargets, refreshSummonsOf, refreshTimeOfDay} from "../module/resolvers/foundry-multiplayer-runtime.mjs";
import {createActionResolutionState} from "../module/resolvers/action-pipeline-resolver.mjs";

const need = data => ({schemaVersion: 1, id: "need", type: "AttunementRequirement", data});
const item = (...rules) => ({type: "gear", system: {attunement: "required", ruleElements: rules}});
const piece = (identifier, system={}) => ({type: "gear", system: {active: true, attunement: "none", ...system}, flags: {wildpath: {source: {identifier}}}});
const holds = (predicate, context) => evaluatePredicate(predicate, context).ok;
const invalid = (predicate, context={}) => evaluatePredicate(predicate, context).code === "INVALID_PREDICATE";

test("attuning names each requirement a creature does not meet; every part of one holds, any of a list's", () => {
  const druid = {system: {classes: [{identifier: "druid", id: "druid", name: "Druid", level: 3, spellcasting: {progression: "full"}}], abilities: {might: {value: 13}},
    details: {}}, items: [{type: "species", name: "Tall Elf", system: {identifier: "elf-tall"}}]};
  const guard = {system: {classes: [], abilities: {might: {value: 12}}, details: {ancestry: "Human"}}, items: []};
  const met = (data, actor) => unmetAttunement(item(need({label: "x", ...data})), actor).length === 0;
  for ( const data of [{classes: ["bard", "druid"]}, {species: ["elf"]}, {spellcaster: true}, {ability: "might", score: 13},
    {classes: ["druid"], species: ["elf"], spellcaster: true}] ) {
    assert.deepEqual([met(data, druid), met(data, guard)], [true, false], JSON.stringify(data));
  }
  assert.equal(met({species: ["human"]}, guard), true, "the sheet's own text");
  assert.equal(met({species: ["elf"]}, {...guard, items: [{type: "species", name: "Selfling", system: {identifier: "selfling"}}]}), false);
  const half = {...guard, items: [{type: "species", name: "Half-Elf", system: {identifier: "half-elf"}}]};
  assert.deepEqual([met({species: ["elf"]}, half), met({species: ["Half-Elf"]}, half)], [false, true], "a half-elf is its own species");
  assert.equal(met({}, druid), false, "words alone: only the GM can tell");
  assert.equal(met({requires: {atLeast: {path: "actorSystem.abilities.might.value", value: 13}}}, druid), true);
  assert.deepEqual(unmetAttunement(item(need({label: "a bard", classes: ["bard"]}), need({label: "a kind heart"})), druid), ["a bard", "a kind heart"]);
  assert.deepEqual(unmetAttunement(item(), guard), [], "an item without one is as it was");
  // A spell a magic item brought makes no spellcaster; one of its own does.
  const spell = grantedBy => ({id: "spark", type: "action", system: {definition: {tags: ["spell"]}}, flags: {wildpath: {grantedBy}}});
  const wand = {id: "wand", type: "gear", system: {}};
  assert.equal(met({spellcaster: true}, {...guard, items: [wand, spell("wand")]}), false);
  assert.equal(met({spellcaster: true}, {...guard, items: [spell(undefined)]}), true);
  // An effect on the item with its own attunement asks its own.
  assert.deepEqual(unmetAttunement(item(need({label: "a bard"})), guard, {system: {ruleElements: [need({label: "a monk"})]}}), ["a monk"]);
});

test("a malformed attunement requirement is refused by name, and its row on the sheet writes it back", () => {
  const code = data => evaluateRuleElement(need(data), {}).ok;
  assert.equal(code({label: "a druid", classes: ["druid"]}), true);
  for ( const data of [{}, {label: " "}, {label: "x".repeat(81)}, {label: "x", classes: []}, {label: "x", species: "elf"}, {label: "x", spellcaster: false},
    {label: "x", ability: "might"}, {label: "x", score: 13}, {label: "x", ability: "luck", score: 13}, {label: "x", alignment: "good"},
    {label: "x", requires: {timeOfDay: "noon"}}] ) assert.equal(code(data), false, JSON.stringify(data));
  const druid = {system: {classes: [{identifier: "druid", id: "druid", level: 3}]}, items: []};
  assert.deepEqual(unmetAttunement(item(need({label: "a druid", classes: ["druid"]})), druid), []);
  assert.deepEqual(unmetAttunement(item({...need({label: "a druid", classes: ["druid"]}), predicate: {bloodied: true}}), druid), ["a druid"],
    "a predicate beside its data is no part of it");
  const rules = [need({label: "a druid", classes: ["druid"], ability: "might", score: 13})];
  const rows = rulesToRows(rules);
  assert.equal(rows[0].kind, "attunement");
  assert.deepEqual([ruleGaps(rules), rowsToRules(rows, rules).ruleElements], [[], rules]);
  assert.deepEqual(rowsToRules([{...rows[0], attuneClasses: "druid, bard", attuneAbility: ""}], rules).ruleElements[0].data, {label: "a druid", classes: ["druid", "bard"]});
});

test("the time of day is the world's hour, a span past midnight wraps, and an unknown time is no time", () => {
  const at = (timeOfDay, worldHour) => holds({timeOfDay}, {worldHour});
  assert.deepEqual([5, 6, 17, 18].map(hour => at("day", hour)), [false, true, true, false]);
  assert.deepEqual([5, 6, 17, 18].map(hour => at("night", hour)), [true, false, false, true]);
  assert.deepEqual([[at("dawn", 6), at("dawn", 7)], [at("dusk", 18), at("dusk", 19)]], [[true, false], [true, false]]);
  assert.deepEqual([21, 22, 0, 3, 4].map(hour => at({from: 22, to: 4}, hour)), [false, true, true, true, false]);
  assert.deepEqual([at("day"), holds({not: {timeOfDay: "day"}}, {})], [false, true]);
  for ( const bad of ["noon", 6, {from: 6}, {from: 6, to: 6}, {from: 6, to: 25}, {from: 6.5, to: 9}, {from: 6, to: 9, day: 1}] ) {
    assert.equal(invalid({timeOfDay: bad}, {worldHour: 8}), true, JSON.stringify(bad));
  }
});

test("a new hour prepares again only creatures whose rules read the time, and an hour not yet over nobody", () => {
  const reset = [];
  const actor = (id, ruleElements) => ({id, uuid: `Actor.${id}`, items: [{system: {ruleElements}, effects: []}], effects: [], reset: () => reset.push(id), render() {}});
  const game = {actors: [actor("owl", [{predicate: {timeOfDay: "night"}}]), actor("ox", [])], scenes: [],
    time: {worldTime: 18 * 3600, components: {hour: 18}, calendar: {timeToComponents: time => ({hour: Math.floor(time / 3600)})}}};
  assert.deepEqual(refreshTimeOfDay({dt: 60, game}).map(entry => entry.id), ["owl"]);
  game.time.worldTime += 120;
  assert.deepEqual(refreshTimeOfDay({dt: 60, game}), []);
  assert.deepEqual(reset, ["owl"]);
  refreshTimeOfDay({dt: 86400, game});
  // An Action offered only by day is drawn again too, and so are the vision and light of the creature's Tokens.
  const told = [], ape = {id: "ape", uuid: "Actor.ape", items: [{system: {definition: {requires: {timeOfDay: "day"}}}}], effects: [], reset() {}, render() {}};
  const token = (id, actor) => ({actor, _onRelatedUpdate: () => told.push(id)});
  assert.deepEqual(refreshTimeOfDay({dt: 86400, game: {...game, actors: [], scenes: [{tokens: [token("a", ape), token("b", {uuid: "Actor.other"})]}]}})
    .map(entry => entry.id), ["ape"]);
  assert.deepEqual(told, ["a"]);
  assert.deepEqual(reset, ["owl", "owl"], "a whole day on, the same hour: worked out again to be sure");
});

test("an hour's change leaves alone a Token whose creature V14 has not built yet", () => {
  const lazy = {isLazyDelta: true, flags: {wildpath: {summon: {casterUuid: "Actor.owl"}}}, get actor() { throw new Error("built"); }};
  const owl = {id: "owl", uuid: "Actor.owl", items: [{system: {ruleElements: [{predicate: {timeOfDay: "night"}}]}}], effects: [], reset() {}, render() {}};
  assert.deepEqual(refreshTimeOfDay({dt: 86400, game: {actors: [owl], scenes: [{tokens: [lazy]}], time: {}}}).map(actor => actor.id), ["owl"]);
});

test("a summons whose summoner's SummonRules read the time of day is prepared again after its summoner", () => {
  const order = [], creature = (id, ruleElements=[]) => ({id, uuid: `Actor.${id}`, documentName: "Actor", items: [{system: {ruleElements}}], effects: [], reset: () => order.push(id), render() {}});
  const [witch, bat, rat] = [creature("witch", [{type: "SummonRules", data: {rules: [{predicate: {timeOfDay: "night"}}]}}]), creature("bat"), creature("rat")];
  const token = (actor, casterUuid) => ({actor, flags: {wildpath: casterUuid ? {summon: {casterUuid}} : {}}, _onRelatedUpdate: () => order.push(`token:${actor.id}`)});
  const before = globalThis.fromUuidSync;
  globalThis.fromUuidSync = uuid => (uuid === witch.uuid) ? witch : null;
  try {
    refreshTimeOfDay({dt: 86400, game: {actors: [], scenes: [{tokens: [token(bat, witch.uuid), token(rat), token(witch)]}], time: {}}});
  } finally { globalThis.fromUuidSync = before; }
  assert.deepEqual(order, ["witch", "bat", "token:bat", "token:witch"]);
});

test("a creature's effect prepares its summons again, when it gives them SummonRules", () => {
  const order = [], creature = (id, ruleElements=[]) => ({id, uuid: `Actor.${id}`, documentName: "Actor", items: [{system: {ruleElements}}], effects: [], reset: () => order.push(id), render() {}});
  const rule = {type: "SummonRules", predicate: {hasCondition: "blessed"}, data: {rules: []}};
  const [witch, bat, rat] = [creature("witch", [rule]), creature("bat"), creature("rat")];
  const token = (actor, casterUuid) => ({actor, flags: {wildpath: casterUuid ? {summon: {casterUuid}} : {}}});
  const game = {scenes: [{tokens: [token(bat, witch.uuid), token(rat), token(witch)]}]};
  const before = globalThis.fromUuidSync;
  globalThis.fromUuidSync = uuid => (uuid === witch.uuid) ? witch : null;
  try {
    refreshSummonsOf({parent: rat, system: {}}, {game});
    refreshSummonsOf({parent: witch, system: {}}, {game});
    witch.items = [];
    refreshSummonsOf({parent: witch, system: {}}, {game});
    assert.deepEqual(order, ["bat"], "not for another creature's effect, nor without SummonRules");
    refreshSummonsOf({parent: {documentName: "Item", parent: witch}, system: {ruleElements: [rule]}}, {game});
  } finally { globalThis.fromUuidSync = before; }
  assert.deepEqual(order, ["bat", "bat"], "the effect that gave them is gone");
});

test("a Trigger's own Action, no Item's, counts the pieces of the creature that runs it", () => {
  const definition = {schemaVersion: 1, id: "action:flare", label: "Flare", costs: {allOf: []}, targeting: {type: "self"},
    healing: [{id: "h", expression: {type: "item-count", items: ["ember-ring"]}}]};
  const actor = {id: "a", uuid: "Actor.a", system: {}, items: [piece("ember-ring")]};
  const state = createActionResolutionState({actor, actorSystem: {}, action: {id: "action:flare", type: "action", name: "Flare", system: {definition}}});
  assert.deepEqual(state.actionDefinition.healing[0].expression, {type: "constant", value: 1});
});

test("a set counts its different pieces, worn or only attuned", () => {
  const set = ["ember-ring", "ember-cloak", "ember-mask"];
  const actor = {items: [piece("ember-ring", {attunement: "attuned"}), piece("ember-ring", {attunement: "attuned"}),
    piece("ember-cloak", {attunement: "attuned", active: false}), piece("ember-mask", {attunement: "required"})]};
  const count = extra => evaluateValueExpression({type: "item-count", items: set, ...extra}, {actor}).value;
  assert.deepEqual([count(), count({attuned: true}), count({attuned: "any"})], [1, 2, 2]);
  assert.equal(holds({itemCount: {items: set, attuned: true, atLeast: 2}}, {actor}), true);
  assert.equal(holds({itemCount: {items: set, atLeast: 2}}, {actor}), false);
  assert.equal(holds({itemCount: {items: set, atMost: 0, atLeast: 0}}, {actor: {items: []}}), true);
  for ( const bad of ["ember-ring", {items: []}, {items: set, attuned: "yes"}, {items: set, atLeast: 3, atMost: 1}, {items: set, worn: true}] ) {
    assert.equal(invalid({itemCount: bad}, {actor}), true, JSON.stringify(bad));
  }
  assert.equal(evaluateValueExpression({type: "item-count", items: "ember-ring"}, {actor}).ok, false);
});

test("an Action's own numbers count its creature's pieces, and the rules it gives count their bearer's", () => {
  const count = {type: "item-count", items: ["ember-ring", "ember-cloak"]};
  const rule = {schemaVersion: 1, id: "warm", type: "Modifier", data: {domains: ["defense.ac"], valueExpression: count}};
  const definition = {schemaVersion: 1, id: "action:flare", label: "Flare", costs: {allOf: []}, range: {type: "self"}, targeting: {type: "self"},
    damage: [{id: "d", expression: {type: "add", terms: [{type: "dice", number: count, faces: 6}, count]}, damageType: "fire"}],
    effects: [{type: "effect", name: "Warm", ruleElements: [rule]}]};
  const read = actor => actionDefinitionFromAction({id: "flare", type: "action", name: "Flare", actor, system: {definition}});
  const {ok, definition: worked} = read({system: {}, items: [piece("ember-ring"), piece("ember-cloak")]});
  assert.equal(ok, true);
  const [dice, flat] = worked.damage[0].expression.terms;
  assert.deepEqual([dice.number, flat], [{type: "constant", value: 2}, {type: "constant", value: 2}]);
  assert.deepEqual(worked.effects[0].ruleElements[0].data.valueExpression, count);
  assert.deepEqual(definition.damage[0].expression.terms[1], count, "the stored Action is untouched");
});

test("an amount left in a pool is a predicate; the old form still means any", () => {
  const actorSystem = {pools: [{id: "embers", value: 3, max: 5}]};
  const left = poolLeft => holds({poolLeft}, {actorSystem});
  assert.deepEqual([left("embers"), left({pool: "embers", atLeast: 3}), left({pool: "embers", atLeast: 4}), left({pool: "embers", atMost: 2}), left("ashes")],
    [true, true, false, false, false]);
  for ( const bad of [{}, {pool: ""}, {pool: "embers", atLeast: "3"}, {pool: "embers", least: 3}] ) assert.equal(invalid({poolLeft: bad}, {actorSystem}), true);
});

test("metal armor is known on the creature aimed at: by kind, or as its sheet says", () => {
  const metal = (...items) => holds({related: {creature: "target", predicate: {wearing: {metal: true}}}}, {related: {target: {items}}});
  const says = (word, armor) => ({...piece("shell", {armor}), flags: {wildpath: {metal: word}}});
  assert.equal(metal(piece("plate", {armor: "heavy"})), true);
  assert.equal(metal(piece("chain-shirt", {armor: "medium"})), true);
  assert.equal(metal(piece("hide-armor", {armor: "medium"})), false);
  assert.equal(metal(piece("leather", {armor: "light"}), piece("shield", {armor: "shield"})), false);
  assert.equal(metal(piece("plate", {armor: "heavy", active: false})), false, "not worn");
  assert.deepEqual([metal(says("no", "heavy")), metal(says("yes", "shield"))], [false, true]);
});

test("replacesEarlier and endsBeyond are validated, refused where they mean nothing, and kept by the Action Builder", () => {
  const cast = (persistence, area={}) => ({schemaVersion: 1, id: "action:mist", label: "Mist", costs: {allOf: []}, range: {type: "ranged", normal: {value: 60, unit: "ft"}},
    targeting: {type: "area"}, area: {shape: "radial", size: {value: 10, unit: "ft"}, persistence: {duration: {unit: "round", value: 10}, triggers: [], ...persistence}, ...area}});
  const ok = (...args) => validateActionDefinition(cast(...args)).ok;
  assert.equal(ok({replacesEarlier: true, endsBeyond: 60}), true);
  for ( const bad of [{replacesEarlier: "yes"}, {replacesEarlier: false}, {endsBeyond: 0}, {endsBeyond: "60"}] ) assert.equal(ok(bad), false, JSON.stringify(bad));
  assert.equal(validateActionDefinition({...cast({endsBeyond: 10}, {shape: "emanation"}), range: {type: "self"}}).ok, false, "it goes with its user");
  const definition = cast({replacesEarlier: true, endsBeyond: 60});
  assert.deepEqual(builderGaps(definition), []);
  const row = definitionToBuilder(definition);
  assert.deepEqual([row.area.replaces, row.area.beyond], [true, 60]);
  const written = (...changes) => builderToDefinition({...row, area: Object.assign({...row.area}, ...changes)}, definition).definition.area.persistence;
  assert.deepEqual([written({replaces: false, beyond: ""}).replacesEarlier, written({replaces: false, beyond: ""}).endsBeyond], [undefined, undefined]);
  assert.equal(written({beyond: "30"}).endsBeyond, 30);
});

test("ends.statuses takes everything one use gave; ends.tags leaves the untagged mark beside it", async () => {
  const effect = (id, status, tags) => ({id, name: id, statuses: new Set([status]), flags: {wildpath: {conditionEffect: {
    sourceRef: "Scene.s.Token.a", metadata: {actionDefinitionId: "action:glow", ...(tags ? {tags} : {})}}}}});
  globalThis.ChatMessage = {create: async () => null};
  const run = async ends => {
    const gone = [];
    const actor = {uuid: "Actor.a", effects: [effect("glow", "glowing", ["glow"]), effect("spent", "glow-spent")],
      deleteEmbeddedDocuments: async (_type, ids) => gone.push(...ids)};
    const token = {id: "a", uuid: "Scene.s.Token.a", name: "A", actor, flags: {}};
    token.parent = {tokens: {get: () => token}};
    await endEffectsOnTargets({state: {actionDefinition: {ends}, source: {tokenRef: token.uuid}, targets: [{tokenId: "a"}]}}, {fromUuid: async () => token, game: {scenes: []}});
    return gone;
  };
  try {
    assert.deepEqual(await run({tags: ["glow"]}), ["glow"]);
    assert.deepEqual((await run({statuses: ["glowing"]})).sort(), ["glow", "spent"]);
  } finally { delete globalThis.ChatMessage; }
});
