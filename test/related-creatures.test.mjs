import {test} from "node:test";
import assert from "node:assert/strict";
import {PREDICATE_CODES, bindRelated, evaluatePredicate} from "../module/helpers/predicates.mjs";
import {evaluateValueExpression} from "../module/helpers/value-expressions.mjs";
import {WildPathModifier, WildPathStatistic} from "../module/helpers/modifiers.mjs";
import {collectRuleElementContributions, modifiersFromRuleElements} from "../module/helpers/rule-elements.mjs";
import {relatedCreature, relatedCreatures, summonerOf, summonerUuid} from "../module/helpers/related-creatures.mjs";
import {validateActionDefinition} from "../module/helpers/action-definitions.mjs";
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

test("related the other way round: riders, summons, companions, controllers and bonded creatures; any one of several is enough", t => {
  const bond = (sourceRef, metadata={bond: true}) => ({flags: {wildpath: {conditionEffect: {sourceRef, metadata}}}});
  const hero = {id: "hero", uuid: "Actor.hero", documentName: "Actor", name: "hero", statuses: new Set(), effects: [], system: {companion: {controllers: []}}};
  const scene = {id: "s", tokens: []};
  scene.tokens.get = id => scene.tokens.find(token => token.id === id);
  const place = (id, {flags={}, statuses=[], companion={kind: "companion", controllers: []}, effects=[], ...more}={}) => {
    const token = {id, uuid: `Scene.s.Token.${id}`, parent: scene, actorId: `base-${id}`, flags: {wildpath: flags}, ...more};
    token.actor = {id, uuid: `${token.uuid}.Actor.${id}`, documentName: "Actor", name: id, token, statuses: new Set(statuses), effects, system: {companion}};
    scene.tokens.push(token);
    return token.actor;
  };
  scene.tokens.push({id: "heroToken", uuid: "Scene.s.Token.heroToken", parent: scene, actorLink: true, actorId: "hero", actor: hero, flags: {}});
  const rider = place("rider", {flags: {mount: "heroToken"}});
  place("imp", {flags: {summon: {casterUuid: "Actor.hero"}}});
  const owl = place("owl", {flags: {summon: {casterUuid: "Actor.hero"}}, statuses: ["prone"], companion: {kind: "summon", controllers: ["Actor.hero"]}});
  const wolf = place("wolf", {companion: {kind: "companion", controllers: ["Actor.hero"]}});
  const ward = place("ward", {effects: [bond("Actor.hero")]});
  place("marked", {effects: [bond("Actor.hero", {})]});
  // The world's Actor its Token was made from is the same creature; another with no Token is one of its own.
  const base = {id: "base-wolf", uuid: "Actor.base-wolf", name: "base", effects: [], system: {companion: {kind: "companion", controllers: ["Actor.hero"]}}};
  const squire = {id: "squire", uuid: "Actor.squire", name: "squire", effects: [], system: {companion: {kind: "sidekick", controllers: ["Actor.hero"]}}};
  const game = {scenes: [scene], actors: [hero, base, squire]};
  const fromUuidSync = uuid => ({"Actor.hero": hero}[uuid] ?? null);
  const names = (creature, actor) => relatedCreatures(creature, {actor}, {game, fromUuidSync}).map(entry => entry.name);
  assert.deepEqual([names("rider", hero), names("summon", hero), names("companion", hero), names("bonded", hero)],
    [["rider"], ["imp", "owl"], ["wolf", "squire"], ["ward"]]);
  assert.deepEqual([names("controller", wolf), names("bonded", ward), names("bonded", rider), names("rider", wolf)], [["hero"], ["hero"], [], []]);
  const previous = globalThis.game;
  globalThis.game = game;
  t.after(() => { globalThis.game = previous; });
  const summon = predicate => evaluatePredicate({related: {creature: "summon", predicate}}, {actor: hero}).ok;
  assert.deepEqual([summon({hasCondition: "prone"}), summon({hasCondition: "stunned"}), summon({})], [true, false, true], "the second of two is prone");
  assert.equal(evaluatePredicate({not: {related: {creature: "summon", predicate: {}}}}, {actor: owl}).ok, true, "it summoned nobody");
});

test("a bond is true or false on an effect row", () => {
  const errors = bond => validateActionDefinition({schemaVersion: 1, id: "action:tie", label: "Tie", costs: {allOf: []},
    effects: [{type: "effect", id: "tie", name: "Tied", slug: "tied", ruleElements: [], metadata: {bond}}]}).errors.map(error => error.path);
  assert.deepEqual([errors(true), errors("yes")], [[], ["effects.0.metadata.bond"]]);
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

test("related distance: the feet its caller measures to the related creature (a Trigger's distanceTo); absent without a measure", t => {
  withUuids(t);
  const within = feet => ({related: {creature: "giver", predicate: {atMost: {path: "distance", value: feet}}}});
  const measured = {owner: bonded, distanceTo: actor => ((actor === cleric) ? 25 : undefined)};
  assert.equal(evaluatePredicate(within(30), measured).ok, true, "25 feet is within 30");
  assert.equal(evaluatePredicate(within(20), measured).ok, false);
  assert.equal(evaluatePredicate({not: within(30)}, {owner: bonded}).ok, true, "no measure: \"more than 30 feet away\" holds");
  assert.equal(evaluatePredicate({not: within(30)}, {owner: bonded, distanceTo: () => undefined}).ok, true, "no Token on the Scene");
  assert.equal(evaluateValueExpression({type: "related", creature: "giver", value: {type: "context", path: "distance"}}, measured).value, 25);
});

test("the summon link is read in one place (summonerUuid): a Token's, null without one", () => {
  assert.equal(summonerUuid({flags: {wildpath: {summon: {casterUuid: "Actor.cleric"}}}}), "Actor.cleric");
  assert.equal(summonerUuid({flags: {}}), null);
  assert.equal(summonerUuid(null), null);
});

test("an added die kept on a test that still fails while its giver has a feature (addDie.refundOnFail: Unfailing Inspiration)", async t => {
  const {effectAddedDice} = await import("../module/helpers/effect-sources.mjs");
  const {withAddedDice} = await import("../module/resolvers/foundry-multiplayer-runtime.mjs");
  const bard = {uuid: "Actor.bard", documentName: "Actor", items: [], system: {}};
  withUuids(t, {"Actor.bard": bard});
  const inspired = refundOnFail => ({id: "inspired", name: "Inspired", flags: {wildpath: {conditionEffect: {conditionId: "custom:inspired",
    sourceRef: "Actor.bard", metadata: {addDie: {faces: 6, refundOnFail}}}}}});
  const unfailing = giverHas("unfailing-inspiration");
  assert.deepEqual(effectAddedDice(inspired(unfailing), {}), {number: 1, faces: 6}, "its bard lacks the feature: used up");
  bard.items = [feature("unfailing-inspiration")];
  assert.deepEqual(effectAddedDice(inspired(unfailing), {}), {number: 1, faces: 6, refundOnFail: true}, "its bard has it: kept");
  assert.deepEqual(effectAddedDice(inspired(true), {}), {number: 1, faces: 6, refundOnFail: true}, "always kept");
  assert.deepEqual(effectAddedDice(inspired(undefined), {}), {number: 1, faces: 6});
  const game = {i18n: {format: key => key}};
  const [option] = withAddedDice(null, {name: "Fighter", effects: [inspired(unfailing)]}, game, {chooser: "target-controller",
    target: {id: "fighter"}}).options;
  assert.deepEqual([option.refundOnFail, option.label, option.payment.existingEffectId], [true, "WILDPATH.INSPIRATION.AddDieKept", "inspired"]);
});

test("the converter: Bardic Inspiration's die is kept while its bard has Unfailing Inspiration, which is then no silent feature", async () => {
  const {readFileSync} = await import("node:fs");
  const packed = JSON.parse(readFileSync("packs/_source/srd-items/bardic-inspiration-phbbrdBardicInsp.json", "utf8"));
  assert.deepEqual(packed.system.definition.effects[0].metadata.addDie.refundOnFail, giverHas("unfailing-inspiration"));
  // Synthetic text in its own words: the feature is read by the dice its bard gives, so it is not noted by hand.
  const feat = identifier => convertItem({_id: "testUnfailing001", name: "Unfailing Inspiration", type: "feat", effects: [],
    system: {identifier, source: {license: "", rules: "2014", book: "Test"}, activities: {},
      description: {value: "<p>A creature that adds your inspiration die to a saving throw and still fails keeps the die.</p>"}}},
  {licensed: () => true});
  assert.deepEqual(feat("unfailing-inspiration").notes, []);
  assert.deepEqual(feat("another-feature").notes, ["silent: its text names a rule that is not converted (by hand)"], "another identifier still is");
});
