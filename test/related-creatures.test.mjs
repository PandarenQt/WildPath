import {test} from "node:test";
import assert from "node:assert/strict";
import {PREDICATE_CODES, bindRelated, evaluatePredicate} from "../module/helpers/predicates.mjs";
import {evaluateValueExpression} from "../module/helpers/value-expressions.mjs";
import {WildPathModifier, WildPathStatistic} from "../module/helpers/modifiers.mjs";
import {collectRuleElementContributions, modifiersFromRuleElements} from "../module/helpers/rule-elements.mjs";
import {relatedCreature, summonerOf} from "../module/helpers/related-creatures.mjs";
import {effectReactionItems} from "../module/adapters/foundry-v14-reaction-provider.mjs";
import {convertItem} from "../scripts/content/dnd5e-to-wildpath.mjs";

// Gap framework 10: a rule's related creatures (its effect's giver, its creature's summoner) in predicates and values.
const feature = identifier => ({system: {active: true}, flags: {wildpath: {source: {identifier}}}});
const cleric = {uuid: "Actor.cleric", documentName: "Actor", statuses: new Set(["blessed"]), items: [feature("expansive-bond")],
  system: {abilities: {intellect: {value: 16}}, resources: {health: {value: 10, max: 30}}}};
const bonded = {uuid: "Actor.bonded.ActiveEffect.bond", flags: {wildpath: {conditionEffect: {sourceRef: "Actor.cleric"}}}};
const lookup = {"Actor.cleric": cleric, "Actor.bonded.ActiveEffect.bond": bonded};

function withUuids(t, table=lookup) {
  const previous = globalThis.fromUuidSync;
  globalThis.fromUuidSync = uuid => table[uuid] ?? null;
  t.after(() => { if ( previous === undefined ) delete globalThis.fromUuidSync; else globalThis.fromUuidSync = previous; });
}

const giverHas = identifier => ({related: {creature: "giver", predicate: {hasFeature: identifier}}});

test("related giver: the effect's giver judged as actor, from a Trigger's owner or a rule's source", t => {
  withUuids(t);
  assert.equal(evaluatePredicate(giverHas("expansive-bond"), {owner: bonded}).ok, true, "its owner effect");
  assert.equal(evaluatePredicate(giverHas("expansive-bond"), {source: {type: "effect", uuid: bonded.uuid}}).ok, true, "its source");
  assert.equal(evaluatePredicate(giverHas("unfailing-inspiration"), {owner: bonded}).ok, false, "a feature it lacks");
  assert.equal(evaluatePredicate({related: {creature: "giver", predicate: {hasCondition: "blessed"}}}, {owner: bonded}).ok, true,
    "its statuses as conditions");
  assert.equal(evaluatePredicate({related: {creature: "giver", predicate: {bloodied: true}}}, {owner: bonded}).ok, true, "its health");
  const item = {uuid: "Actor.bonded.Item.ring", flags: {}};
  const none = evaluatePredicate(giverHas("expansive-bond"), {owner: item, source: item.uuid});
  assert.deepEqual([none.ok, none.code], [false, PREDICATE_CODES.FAILED], "an Item's rule has no giver");
});

test("related giver of an Item binding's rules: its creator (an infusion scaled by its artificer), as its Actions' DC reads", t => {
  const binding = {uuid: "Actor.bonded.Item.boots.ActiveEffect.infusion", flags: {wildpath: {enchantment: {key: "infuse", creatorRef: "Actor.cleric"}}}};
  withUuids(t, {...lookup, [binding.uuid]: binding});
  assert.equal(evaluatePredicate(giverHas("expansive-bond"), {source: {type: "effect", uuid: binding.uuid}}).ok, true, "a binding's creator");
  assert.equal(evaluateValueExpression({type: "related", creature: "giver", value: {type: "ability-modifier", ability: "intellect"}},
    {source: binding.uuid}).value, 3);
});

test("related summoner: the creature its Token's summon link names; none placed by hand", t => {
  const defender = {id: "defender", token: {flags: {wildpath: {summon: {casterUuid: "Actor.cleric"}}}}};
  withUuids(t);
  assert.equal(summonerOf(defender), cleric);
  assert.equal(evaluatePredicate({related: {creature: "summoner", predicate: {hasFeature: "expansive-bond"}}}, {actor: defender}).ok, true);
  assert.equal(evaluatePredicate({related: {creature: "summoner", predicate: {hasFeature: "x"}}}, {actor: {id: "wolf", token: {flags: {}}}}).ok,
    false, "a creature placed by hand");
  // A linked Actor reads its Tokens on the Scenes.
  const linked = {id: "steed", token: null};
  const game = {scenes: [{tokens: [{actorLink: true, actorId: "steed", flags: {wildpath: {summon: {casterUuid: "Actor.cleric"}}}}]}]};
  assert.equal(summonerOf(linked, {game, fromUuidSync: uuid => lookup[uuid]}), cleric);
});

test("related: a caller's own related creature wins, read only when needed; malformed parts are invalid", () => {
  let reads = 0;
  const context = {related: {giver: () => { reads += 1; return cleric; }}};
  assert.equal(evaluatePredicate({tagsAny: ["x"]}, context).ok, false);
  assert.equal(reads, 0, "not read without a related part");
  assert.equal(evaluatePredicate(giverHas("expansive-bond"), context).ok, true);
  assert.equal(relatedCreature("giver", {related: {giver: null}, owner: bonded}), null, "null given: none");
  for ( const related of [{creature: "cousin", predicate: {}}, {creature: "giver"}, {creature: "giver", predicate: {nonsense: 1}}] ) {
    assert.equal(evaluatePredicate({related}, {}).code, PREDICATE_CODES.INVALID, JSON.stringify(related));
  }
});

test("related ValueExpression: a summon's bonus of its summoner's Intelligence modifier; none without one", t => {
  withUuids(t);
  const expression = {type: "related", creature: "summoner", value: {type: "ability-modifier", ability: "intellect"}};
  const defender = {id: "defender", token: {flags: {wildpath: {summon: {casterUuid: "Actor.cleric"}}}}};
  assert.deepEqual(evaluateValueExpression(expression, {actor: defender}).value, 3);
  assert.equal(evaluateValueExpression(expression, {actor: {id: "wolf"}}).ok, false);
  // A Modifier on an effect sees its giver, through its source uuid (an Actor's effect rules carry it).
  const modifier = new WildPathModifier({label: "Bond", selector: "ac", source: bonded.uuid,
    valueExpression: {type: "related", creature: "giver", value: 2}, predicate: giverHas("expansive-bond")}, {});
  assert.deepEqual([modifier.value, modifier.predicateResult.ok], [2, true]);
});

test("related giver in an effect's rule elements: an emitted Modifier and a handler's own value both read it", t => {
  withUuids(t);
  const source = {type: "effect", uuid: bonded.uuid};
  // The Modifier a rule element emits names its rule as source, the effect as its parent.
  const {modifiers} = modifiersFromRuleElements({domain: "ac", source, ruleElements: [{type: "Modifier", id: "bond",
    predicate: giverHas("expansive-bond"), data: {selector: "ac", valueExpression: {type: "related", creature: "giver", value: 2}}}]});
  assert.equal(modifiers.length, 1);
  const statistic = new WildPathStatistic("ac", modifiers);
  const modifier = statistic.candidates[0];
  assert.deepEqual([modifier.value, modifier.predicateResult.ok], [2, true], "the emitted Modifier finds its giver");
  // A handler's value (ArmorClass) is worked out with the rule's source too.
  const result = collectRuleElementContributions({source, ruleElements: [{type: "ArmorClass", id: "bond-ac",
    data: {value: {type: "related", creature: "giver", value: 13}}}]});
  assert.deepEqual([result.failures.length, result.contributions.armorClasses[0]?.value], [0, 13]);
});

test("bindRelated judges related parts now, inside all, any and not; others are kept", () => {
  const predicate = {all: [{equals: {path: "a", value: 1}}, {any: [{atMost: {path: "d", value: 30}}, {all: [{atMost: {path: "d", value: 60}},
    giverHas("expansive-bond")]}]}, {not: giverHas("nothing")}]};
  const bound = bindRelated(predicate, {related: {giver: cleric}});
  assert.deepEqual(bound, {all: [{equals: {path: "a", value: 1}}, {any: [{atMost: {path: "d", value: 30}}, {all: [{atMost: {path: "d", value: 60}},
    {all: []}]}]}, {not: {any: []}}]});
  assert.equal(evaluatePredicate(bound, {a: 1, d: 50}).ok, true);
  assert.equal(evaluatePredicate(bindRelated(predicate, {related: {giver: null}}), {a: 1, d: 50}).ok, false, "no giver: 30 feet only");
  assert.equal(bindRelated(null, {}), null);
  const invalid = {related: {creature: "cousin", predicate: {}}};
  assert.deepEqual(bindRelated(invalid, {}), invalid, "kept, so it is still reported invalid");
});

test("Protective Bond's reaction: giverItem read through the giver, and Expansive Bond's 60 feet judged on its giver", () => {
  const converted = convertItem({_id: "testBond00000001", name: "Emboldening Bond", type: "feat",
    effects: [{_id: "bonded000000001", name: "Bonded", statuses: []}],
    system: {identifier: "emboldening-bond", source: {license: "", rules: "2014", book: "Test"}, description: {value: "<p>Test.</p>"},
      activities: {a: {_id: "actutility", type: "utility", sort: 0, activation: {type: "action", override: false}, range: {override: false},
        target: {override: false, template: {}, affects: {}}, effects: [{_id: "bonded000000001"}], consumption: {targets: []}}}}},
  {licensed: () => true});
  const find = value => ((value && (typeof value === "object"))
    ? ((value.id === "protective-bond") && (value.type === "Trigger") ? value : Object.values(value).map(find).find(Boolean)) : null);
  const rule = find(converted);
  assert.ok(rule, "the converted Bonded effect carries Protective Bond");
  const triggerPredicate = rule.data.triggerPredicate;
  assert.deepEqual(triggerPredicate.all[1].any[1].all[1], giverHas("expansive-bond"));
  const trigger = {type: "Trigger", id: "protective-bond", data: {kind: "reaction", event: "damage.applied", giverItem: "protective-bond",
    triggerPredicate, action: {schemaVersion: 1, id: "action:protective-bond", label: "Protective Bond", costs: {allOf: []}}}};
  const holder = {effects: [{id: "bond", disabled: false, flags: {wildpath: {conditionEffect: {sourceRef: "Actor.giver"}}},
    system: {ruleElements: [trigger]}}]};
  const offered = items => effectReactionItems(holder, {fromUuidSync: uuid => (uuid === "Actor.giver" ? {uuid, documentName: "Actor", items} : null)});
  const facts = feet => ({targetEffects: {bonded: true}, toTarget: {"{self}": {distance: feet, self: false}}});
  assert.deepEqual(offered([]), [], "a giver without Protective Bond");
  assert.deepEqual(offered([{...feature("protective-bond"), system: {active: false}}]), [], "nor with it inactive");
  const [plain] = offered([feature("protective-bond")]);
  const plainPredicate = plain.system.ruleElements[0].data.triggerPredicate;
  assert.deepEqual([30, 50].map(feet => evaluatePredicate(plainPredicate, facts(feet)).ok), [true, false], "30 feet");
  const [wide] = offered([feature("protective-bond"), feature("expansive-bond")]);
  const widePredicate = wide.system.ruleElements[0].data.triggerPredicate;
  assert.deepEqual([50, 70].map(feet => evaluatePredicate(widePredicate, facts(feet)).ok), [true, false], "60 feet with Expansive Bond");
  assert.deepEqual(trigger.data.triggerPredicate, triggerPredicate, "the effect's own rule is left as it was");
  // Its giver's Token gone: read through the effect's originRef (the giving Item), as its other rules read it.
  const giver = {uuid: "Actor.giver", documentName: "Actor", items: [feature("protective-bond")]};
  const orphan = {effects: [{id: "bond", disabled: false, system: {ruleElements: [trigger]},
    flags: {wildpath: {conditionEffect: {sourceRef: "token:gone", originRef: "Actor.giver.Item.bond"}}}}]};
  const viaOrigin = effectReactionItems(orphan, {fromUuidSync: uuid => (uuid === "Actor.giver.Item.bond" ? {uuid, parent: giver} : null)});
  assert.equal(viaOrigin.length, 1, "offered through its originRef");
});
