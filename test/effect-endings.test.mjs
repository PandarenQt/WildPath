import {test} from "node:test";
import assert from "node:assert/strict";
import {effectEndings, endsOn} from "../module/helpers/effect-sources.mjs";
import {actionDefinitionToResolverInput, normalizeActionDefinition, validateActionDefinition} from "../module/helpers/action-definitions.mjs";
import {commonAction} from "../module/helpers/common-actions.mjs";
import {planStagedActionResolution, resumeStagedActionResolution} from "../module/resolvers/action-pipeline-resolver.mjs";
import {endEffectsOnActing, endEffectsWhenAttacked, endEffectsWhenChecked, endEffectsWhenDamaged, endEffectsWhenHealed,
  endEffectsWhenSaved, afterActionCancelled, endEffectsOnStatusChange, endEffectsWhenMoved, endEffects, endEffectsBeyondGiver, endEffectsAtTurnEnd} from "../module/resolvers/foundry-multiplayer-runtime.mjs";
import {srdItem} from "./fixtures/packed.mjs";
import {createFoundryAutomationDispatcher} from "../module/adapters/foundry-v14-automation-dispatcher.mjs";
import {setGlobals, restoreGlobals} from "./fixtures/restore-globals.mjs";
import {withGet} from "./fixtures/collection.mjs";

const applied = (id, {definition, metadata}={}) => ({id, flags: {wildpath: {conditionEffect: {
  ...(definition ? {definition} : {}), ...(metadata ? {metadata} : {})}}}});
const help = commonAction({}, "help").system.definition;
const row = help.effects[0];
const prone = endsWhen => ({id: "p", type: "condition", conditionId: "prone", metadata: {endsWhen}});
const charmedRow = endsWhen => ({id: "c", type: "condition", conditionId: "charmed", metadata: {endsWhen}});
/** What validation says of Help with these effects. */
const validEffects = effects => validateActionDefinition({...help, effects});
const scene = actor => ({tokens: {get: id => (id === "t" ? {actor} : null)}});
const holder = effects => {
  const deleted = [];
  return {deleted, actor: {effects, deleteEmbeddedDocuments: async (_type, ids) => deleted.push(...ids)}};
};

test("effectEndings reads an effect's own endsWhen and its metadata.endsWhen, as a string, a {when} or a list", () => {
  const effect = applied("e", {definition: {endsWhen: ["attacks", {when: "saves"}]}, metadata: {endsWhen: "damaged"}});
  assert.deepEqual(effectEndings(effect), [{when: "attacks"}, {when: "saves"}, {when: "damaged"}]);
  assert.deepEqual(effectEndings({type: "condition", metadata: {endsWhen: {when: "leavesArea"}}}), [{when: "leavesArea"}],
    "an Action definition's row");
  assert.deepEqual(effectEndings({type: "effect", endsWhen: "attacked", metadata: {endsWhen: ["sourceDies"]}}),
    [{when: "attacked"}, {when: "sourceDies"}]);
  assert.deepEqual(effectEndings({definition: {endsWhen: "hits"}, metadata: {}}), [{when: "hits"}], "a resolver entry");
  assert.deepEqual([effectEndings(null), effectEndings(applied("plain")), effectEndings({id: "x", flags: {}})], [[], [], []]);
  assert.deepEqual(endsOn(effect, "saves"), {when: "saves"});
  assert.equal(endsOn(effect, "checks"), null);
});

test("an effect's endings are validated in both places: one list, a {when} object, nothing else", () => {
  const paths = effects => validEffects(effects).errors.map(error => error.path);
  assert.equal(validEffects([{...row, endsWhen: ["attacked", {when: "damaged"}, "sourceDies"]}]).ok, true);
  assert.equal(validEffects([row, prone("damaged"), prone("leavesArea"), prone(["damaged", {when: "sourceDies"}])]).ok, true,
    "every value shipped data writes in metadata.endsWhen");
  // The areas adapter asks endsOn (A16), so leavesArea is honoured in every form and either place.
  assert.deepEqual(paths([prone(["leavesArea", "sourceDies"]), prone({when: "leavesArea"}), {...row, endsWhen: "leavesArea"}]), [],
    "leavesArea in a list, as {when} and as a custom effect's own ending");
  assert.deepEqual(paths([prone({when: "leavesArea", actions: {tagsAll: ["spell"]}})]), ["effects.0.metadata.endsWhen"],
    "leavesArea is not narrowed to some Actions");
  assert.deepEqual(paths([prone("moved")]), ["effects.0.metadata.endsWhen"], "metadata.endsWhen is validated now");
  assert.deepEqual(paths([{...row, endsWhen: ["attacked", "moved", {when: "saves", feet: 5}, {}]}]),
    ["effects.0.endsWhen.1", "effects.0.endsWhen.2", "effects.0.endsWhen.3"], "an unknown ending, a key no ending reads, no when");
  // The list reaches the applied effect's definition, kept whole.
  const definition = normalizeActionDefinition({...help, effects: [{...row, endsWhen: ["attacked", {when: "saves"}]}]});
  assert.deepEqual(definition.effects[0].endsWhen, ["attacked", {when: "saves"}]);
  const [entry] = actionDefinitionToResolverInput(definition).effects.conditions;
  assert.deepEqual(Object.values(entry.conditionDefinitions)[0].endsWhen, ["attacked", {when: "saves"}]);
});

test("each ending reader finds its ending in a list, in either place", async () => {
  const saved = holder([applied("saves", {definition: {endsWhen: ["attacked", {when: "saves"}]}}), applied("attacked", {definition: {endsWhen: "attacked"}})]);
  const saveState = {source: {tokenRef: "Scene.s.Token.c"}, results: {saveResolution: {results: [{ok: true, target: {tokenId: "t"}}]}}};
  assert.deepEqual(await endEffectsWhenSaved({state: saveState}, {fromUuid: async () => ({parent: scene(saved.actor)})}), ["saves"]);

  const damaged = holder([applied("own", {definition: {endsWhen: ["damaged"]}}), applied("meta", {metadata: {endsWhen: ["leavesArea", "damaged"]}}),
    applied("spared", {metadata: {endsWhen: ["damaged"], resolutionIds: ["now"]}})]);
  const damageState = {id: "now", mutationPlans: [{type: "durabilityDamage", target: {uuid: "Scene.s.Token.t"}, plan: {ok: true, amount: 3}}]};
  assert.deepEqual(await endEffectsWhenDamaged({state: damageState}, {fromUuid: async () => ({actor: damaged.actor})}), ["own", "meta"]);

  const checked = holder([{...applied("assist", {definition: {endsWhen: [{when: "checks"}]}}),
    system: {ruleElements: [{type: "RollMode", data: {domains: ["check.stealth"]}}]}}]);
  assert.deepEqual(await endEffectsWhenChecked(checked.actor, {ability: "agility", skill: "stealth"}), ["assist"]);

  const target = holder([applied("distracted", {metadata: {endsWhen: ["attacked"]}})]);
  const attacker = holder([applied("sap", {definition: {endsWhen: ["saves", "attacks"]}}), applied("coat", {definition: {endsWhen: [{when: "hits"}]}})]);
  const attackState = {source: {tokenRef: "Scene.s.Token.a"}, results: {attackResolution: {results: [{ok: true, hit: false, target: {tokenId: "t"}}]}}};
  await endEffectsWhenAttacked({state: attackState}, {fromUuid: async () => ({parent: scene(target.actor), actor: attacker.actor})});
  assert.deepEqual([target.deleted, attacker.deleted], [["distracted"], ["sap"]], "a miss spends attacks, not hits");
});

test("one Action's attacks at two creatures: only the one it hit loses what a hit, or a Critical Hit, ends", async () => {
  const when = tag => applied(tag, {definition: {endsWhen: {when: "attacked", actions: {tagsAll: [tag]}}}});
  const [struck, missed] = [holder([when("hit"), when("critical")]), holder([when("hit"), when("critical")])];
  const attacker = holder([applied("coat", {definition: {endsWhen: {when: "attacks", actions: {tagsAll: ["critical"]}}}})]);
  const actors = {a: struck.actor, b: missed.actor};
  const results = [{ok: true, hit: true, outcome: "criticalHit", target: {tokenId: "a"}}, {ok: true, hit: false, outcome: "miss", target: {tokenId: "b"}}];
  const state = {source: {tokenRef: "Scene.s.Token.c"}, results: {attackResolution: {results, hits: [results[0]], misses: [results[1]]}}};
  await endEffectsWhenAttacked({state}, {fromUuid: async () => ({parent: {tokens: {get: id => ({actor: actors[id]})}}, actor: attacker.actor})});
  assert.deepEqual([struck.deleted, missed.deleted, attacker.deleted], [["hit", "critical"], [], ["coat"]]);
});

test("a condition with any ending in its metadata remembers the resolution that applied it, so that Action never ends it", () => {
  const shove = {schemaVersion: 1, id: "action:shove", label: "Shove", costs: {allOf: []}, targeting: {type: "single", required: true, count: 1},
    save: {ability: "fortitude", dc: {value: 12}}, effects: [
      {id: "effect-1", type: "condition", conditionId: "prone", saveOutcomePolicy: "failure", metadata: {endsWhen: ["attacked"]}},
      {id: "effect-2", type: "condition", conditionId: "poisoned", saveOutcomePolicy: "failure"}]};
  assert.equal(validateActionDefinition(shove).ok, true);
  let state = planStagedActionResolution({id: "resolution:shove", actorSystem: {resources: {}, pools: []},
    action: {id: shove.id, type: "action", name: shove.label, system: {definition: shove}}, source: {actorId: "actor-source"},
    targets: [{id: "fighter", actorId: "actor-fighter", tokenId: "token-fighter", disposition: "enemy"}]}).state;
  const request = state.pendingRequests[0];
  state = resumeStagedActionResolution({state, response: {resolutionId: state.id, requestId: request.id, type: request.type,
    value: {requestId: request.payload.rollRequest.id, resolutionId: state.id, type: request.payload.rollRequest.type, natural: 2, total: 2}}}).state;
  const stamped = Object.fromEntries(state.mutationPlans.filter(entry => entry.conditionId)
    .map(entry => [entry.conditionId, entry.metadata?.resolutionIds ?? null]));
  assert.deepEqual(stamped, {prone: ["resolution:shove"], poisoned: null});
});

// Invisibility's: "ends early immediately after the target makes an attack roll, deals damage, or casts a spell".
const INVISIBILITY = ["attacks", "damages", {when: "acts", actions: {tagsAny: ["cast"]}}];

test("an ending narrowed to some Actions (actions) matches only their tags, and validates as a predicate on an Action's ending", () => {
  const effect = applied("e", {metadata: {endsWhen: [{when: "acts", actions: {tagsAll: ["cast", "component:verbal"]}}]}});
  assert.deepEqual(endsOn(effect, "acts", ["spell", "cast", "component:verbal"]), {when: "acts", actions: {tagsAll: ["cast", "component:verbal"]}});
  assert.equal(endsOn(effect, "acts", ["spell", "cast", "component:somatic"]), null);
  assert.equal(endsOn(effect, "acts"), null, "without the acting Action's tags");
  assert.deepEqual(endsOn(applied("plain", {metadata: {endsWhen: "acts"}}), "acts"), {when: "acts"}, "an unnarrowed one needs none");

  const paths = effects => validEffects(effects).errors.map(error => error.path);
  assert.deepEqual(paths([{...row, endsWhen: [...INVISIBILITY, "forcesSave", {when: "healed", actions: {tagsAny: ["spell"]}},
    {when: "savedBySource", actions: {tagsAny: ["spell"]}}]}, prone(INVISIBILITY)]), [], "the new endings, narrowed or not, in both places");
  assert.equal(validateActionDefinition(commonAction({}, "hide").system.definition).ok, true, "the common Hide's");
  assert.deepEqual(paths([prone([{when: "checks", actions: {tagsAny: ["spell"]}}, {when: "sourceDies", actions: {}}]),
    {...row, endsWhen: [{when: "acts", actions: "cast"}, {when: "acts", actions: {spell: true}}]}]),
  ["effects.0.metadata.endsWhen.0", "effects.0.metadata.endsWhen.1", "effects.1.endsWhen.0.actions", "effects.1.endsWhen.1.actions"],
  "actions only on an ending an Action brings about (a sheet check has none), and only a predicate");
});

test("every Action ending reader honours actions: a save, damage and an attack narrowed to other Actions end nothing", async () => {
  const saveState = tags => ({id: "now", source: {tokenRef: "Scene.s.Token.c"}, actionDefinition: {id: "x", tags},
    results: {saveResolution: {results: [{ok: true, target: {tokenId: "t"}}]}}});
  for ( const [tags, ended] of [[["spell"], ["strike"]], [["mastery"], []]] ) {
    const saved = holder([applied("strike", {definition: {endsWhen: {when: "saves", actions: {tagsAny: ["spell"]}}}})]);
    assert.deepEqual(await endEffectsWhenSaved({state: saveState(tags)}, {fromUuid: async () => ({parent: scene(saved.actor)})}), ended,
      `a save against ${tags} (Eldritch Strike is not spent by Topple)`);
  }
  for ( const [type, ended] of [["ranged", ["marked"]], ["melee", []]] ) {
    const damaged = holder([applied("marked", {metadata: {endsWhen: [{when: "damaged", actions: {tagsAny: ["attack:ranged"]}}]}})]);
    const state = {id: "now", actionDefinition: {id: "x", attack: {type}},
      mutationPlans: [{type: "durabilityDamage", target: {uuid: "Scene.s.Token.t"}, plan: {ok: true, amount: 3}}]};
    assert.deepEqual(await endEffectsWhenDamaged({state}, {fromUuid: async () => ({actor: damaged.actor})}), ended, `${type} damage`);
    const attacker = holder([applied("poised", {definition: {endsWhen: {when: "attacks", actions: {tagsAny: ["attack:melee"]}}}}),
      // The word its damage rule reads ("the next melee attack deals extra").
      applied("charged", {definition: {endsWhen: {when: "attacks", actions: {tagsAll: ["melee"]}}}})]);
    const attackState = {id: "now", source: {tokenRef: "Scene.s.Token.a"}, actionDefinition: {id: "x", attack: {type}},
      results: {attackResolution: {results: [{ok: true, hit: true, target: {tokenId: "t"}}]}}};
    await endEffectsWhenAttacked({state: attackState}, {fromUuid: async () => ({parent: scene(holder([]).actor), actor: attacker.actor})});
    assert.deepEqual(attacker.deleted, (type === "melee") ? ["poised", "charged"] : [], `a ${type} attack`);
  }
});

test("an effect ends once its creature acts: damages another, makes another save, or uses an Action its ending names (acts)", async () => {
  const run = async (state, {used=true, ownUse=false, effects=[applied("invisible", {metadata: {endsWhen: INVISIBILITY}})]}={}) => {
    const caster = holder(effects);
    caster.actor.uuid = "Actor.caster";
    const documents = {"Scene.s.Token.c": {id: "c", actor: caster.actor}, "Scene.s.Token.o": {actor: {uuid: "Actor.other"}},
      "Scene.s.Token.self": {actor: caster.actor}};
    const ended = await endEffectsOnActing({state: {id: "now", source: {tokenRef: "Scene.s.Token.c"}, ...state}, used, ownUse},
      {fromUuid: async uuid => documents[uuid] ?? null});
    assert.deepEqual(ended, caster.deleted);
    return ended;
  };
  const strike = {id: "strike", tags: ["weapon"]};
  const bolt = {id: "bolt", tags: ["spell"]};
  const damage = (uuid, plan={amount: 4}) => [{type: "durabilityDamage", target: {uuid}, plan: {ok: true, ...plan}}];
  assert.deepEqual(await run({actionDefinition: strike, mutationPlans: damage("Scene.s.Token.o")}), ["invisible"], "damage to another");
  assert.deepEqual(await run({actionDefinition: strike, mutationPlans: damage("Scene.s.Token.o", {amount: 0, temporary: {from: 5, to: 1}})}),
    ["invisible"], "Temporary Hit Points lost count (Q23)");
  assert.deepEqual(await run({actionDefinition: strike, mutationPlans: damage("Scene.s.Token.self")}), [], "its own damage is not");
  assert.deepEqual(await run({actionDefinition: strike, mutationPlans: damage("Scene.s.Token.o", {amount: 0})}), [], "no damage dealt");
  assert.deepEqual(await run({actionDefinition: bolt}), ["invisible"], "a spell cast it used");
  assert.deepEqual(await run({actionDefinition: bolt}, {used: false}), [], "an area's or a Trigger's run casts nothing");
  assert.deepEqual(await run({actionDefinition: bolt}, {used: false, ownUse: true}), ["invisible"],
    "a spell its own Action used (uses) is cast by it");
  assert.deepEqual(await run({actionDefinition: bolt, mutationPlans: damage("Scene.s.Token.o")}, {used: false}), ["invisible"],
    "but the damage of its automatic runs counts (Q152 (a) default)");
  assert.deepEqual(await run({actionDefinition: {...bolt, metadata: {followUp: true}}}), [], "a spell's follow-up (moving Moonbeam) is no cast");
  assert.deepEqual(await run({actionDefinition: bolt}, {effects: [applied("invisible", {metadata: {endsWhen: INVISIBILITY, resolutionIds: ["now"]}})]}),
    [], "the cast that made it Invisible");
  const save = tokenId => ({saveResolution: {results: [{ok: false, target: {tokenId}}]}});
  const ward = () => [applied("ward", {definition: {endsWhen: "forcesSave"}})];
  assert.deepEqual(await run({actionDefinition: strike, results: save("o")}, {effects: ward()}), ["ward"], "another creature's save");
  assert.deepEqual(await run({actionDefinition: strike, results: save("c")}, {effects: ward()}), [], "its own save");
  // A move reaches afterCompleted too (used, no ActionDefinition): it is no Action, so "until it acts" stays.
  const stance = () => [applied("stance", {metadata: {endsWhen: ["acts", {when: "acts", actions: {notTagsAny: ["spell"]}}]}})];
  assert.deepEqual(await run({}, {effects: stance()}), [], "a move");
  assert.deepEqual(await run({actionDefinition: strike}, {effects: stance()}), ["stance"], "an Action");
});

test("a held die a cast added (its spent-effect:<id> tag, a cast choice) is spent as it completes, that effect alone", async () => {
  const run = (tags, countered=null) => {
    const caster = holder([applied("inspired"), applied("other")]);
    return endEffectsOnActing({state: {id: "now", source: {tokenRef: "Scene.s.Token.c"}, actionDefinition: {id: "ray", tags}}},
      {fromUuid: async () => ({id: "c", actor: caster.actor}), countered}).then(ended => [ended, caster.deleted]);
  };
  assert.deepEqual(await run(["spell", "spent-effect:inspired"]), [["inspired"], ["inspired"]]);
  assert.deepEqual(await run(["spell"]), [[], []], "not added: kept");
  assert.deepEqual(await run(["spell", "spent-effect:inspired"], {tags: ["spell", "cast", "spent-effect:inspired"]}), [[], []],
    "a countered cast dealt nothing: kept");
});

test("a countered cast is still cast: a Verbal one ends Hide's Invisible (acts, with counteredCastEvent's tags), a Somatic one does not", async () => {
  const [row] = commonAction({}, "hide").system.definition.effects;
  const cancelled = async (tags, used=true) => {
    const rogue = holder([applied("hidden", {metadata: row.metadata})]);
    const system = {resources: {}, pools: []};
    const actor = {...rogue.actor, system, toObject: () => ({system: structuredClone(system)})};
    await afterActionCancelled({resolutionId: "bolt:1", used, options: {actor}, state: {id: "bolt:1", source: {tokenRef: "Scene.s.Token.r"},
      warnings: [{code: "COUNTERED", reason: "Counterspell stopped it."}], actionDefinition: {id: "bolt", tags, costs: {allOf: []}},
      mutationPlans: [{type: "durabilityDamage", target: {uuid: "Scene.s.Token.o"}, plan: {ok: true, amount: 4}}]}},
    {game: {}, fromUuid: async uuid => (uuid === "Scene.s.Token.r" ? {id: "r", actor} : {actor: {uuid: "Actor.other"}})});
    return rogue.deleted;
  };
  assert.deepEqual(await cancelled(["spell", "component:verbal"]), ["hidden"]);
  assert.deepEqual(await cancelled(["spell", "component:somatic"]), [], "a silent cast");
  assert.deepEqual(await cancelled(["spell", "component:verbal"], false), [], "not for a Trigger's run");
});

test("the common Hide's Invisible ends on an attack roll or a spell with a Verbal component, not a silent one", async () => {
  const [row] = commonAction({}, "hide").system.definition.effects;
  const hidden = () => {
    const rogue = holder([applied("hidden", {metadata: row.metadata})]);
    rogue.actor.uuid = "Actor.rogue";
    return rogue;
  };
  for ( const [tags, ended] of [[["spell", "component:verbal"], ["hidden"]], [["spell", "component:somatic"], []], [["component:verbal"], []]] ) {
    const rogue = hidden();
    const state = {id: "later", source: {tokenRef: "Scene.s.Token.r"}, actionDefinition: {id: "x", tags}};
    assert.deepEqual(await endEffectsOnActing({state}, {fromUuid: async () => ({id: "r", actor: rogue.actor})}), ended, String(tags));
  }
  const rogue = hidden();
  const attackState = {id: "later", source: {tokenRef: "Scene.s.Token.r"}, actionDefinition: {id: "shot", attack: {type: "ranged"}},
    results: {attackResolution: {results: [{ok: true, hit: false, target: {tokenId: "t"}}]}}};
  await endEffectsWhenAttacked({state: attackState}, {fromUuid: async () => ({parent: {tokens: {get: () => ({actor: holder([]).actor})}},
    actor: rogue.actor})});
  assert.deepEqual(rogue.deleted, ["hidden"], "a missed attack roll");
});

test("an effect ends once an Action restores Hit Points to its creature, narrowed to spells (healed)", async () => {
  const run = async (tags, plan={}, metadata={}) => {
    const devil = holder([applied("wound", {metadata: {endsWhen: {when: "healed", actions: {tagsAny: ["spell"]}}, ...metadata}})]);
    const state = {id: "now", actionDefinition: {id: "heal", tags},
      mutationPlans: [{type: "durabilityHealing", target: {uuid: "Scene.s.Token.t"}, plan: {ok: true, appliedAmount: 5, ...plan}}]};
    return endEffectsWhenHealed({state}, {fromUuid: async () => ({actor: devil.actor})});
  };
  assert.deepEqual(await run(["spell"]), ["wound"], "a spell's healing");
  assert.deepEqual(await run(["potion"]), [], "a potion is no spell");
  assert.deepEqual(await run(["spell"], {appliedAmount: 0, temporary: {from: 0, to: 8}}), [], "Temporary Hit Points heal nothing");
  assert.deepEqual(await run(["spell"], {appliedAmount: 0}), [], "nothing restored");
  assert.deepEqual(await run(["spell"], {}, {resolutionIds: ["now"]}), [], "the Action that gave it");
});

test("an early statusEnds is true or absent, and no other ending takes it", () => {
  const watch = extra => validEffects([{...row, endsWhen: {when: "statusEnds", status: "raging", ...extra}}]).errors.map(error => error.path);
  assert.deepEqual([watch({}), watch({early: true}), watch({early: "yes"})], [[], [], ["effects.0.endsWhen"]]);
  assert.deepEqual(validEffects([{...row, endsWhen: {when: "moves", early: true}}]).errors.map(error => error.path), ["effects.0.endsWhen"]);
});

test("statusEnds takes a status (or a list) and of; temporaryHealthGone and sourceAway are plain endings", () => {
  const paths = endsWhen => validEffects([{...row, endsWhen}, charmedRow(endsWhen)]).errors.map(error => error.path);
  assert.deepEqual(paths(["temporaryHealthGone", "sourceAway", {when: "statusEnds", status: "raging", of: "source"},
    {when: "statusEnds", status: ["raging", "frenzied"]}, {when: "statusEnds", status: "raging", of: "self"}]), []);
  const refused = ["statusEnds", {when: "statusEnds", status: []}, {when: "statusEnds", status: "raging", of: "giver"},
    {when: "statusEnds", status: [""]}, {when: "sourceAway", status: "raging"}, {when: "attacks", of: "self"}];
  assert.deepEqual(paths(refused), [...refused.keys()].map(index => `effects.0.endsWhen.${index}`)
    .concat([...refused.keys()].map(index => `effects.1.metadata.endsWhen.${index}`)),
  "no status, a bad of or status, status or of on another ending, in either place");
});

// A creature for the status watcher: its statuses, effects (each `{id, sourceRef?, endsWhen?, metadata?, definition?}`),
// Temporary Hit Points, and what was deleted and updated on it.
const creature = (id, {statuses=[], effects=[], temp=0}={}) => ({id, uuid: `Actor.${id}`, documentName: "Actor", statuses: new Set(statuses),
  system: {resources: {health: {temp}}}, deleted: [], updates: [],
  effects: effects.map(({id: effectId, sourceRef, endsWhen, metadata, definition}) => ({id: effectId, statuses: new Set(),
    flags: {wildpath: {conditionEffect: {sourceRef, definition: {...(definition ?? {}), ...(endsWhen ? {endsWhen} : {})}, metadata}}}})),
  async deleteEmbeddedDocuments(_type, ids) { this.deleted.push(...ids); },
  async update(data) { this.updates.push(data); }});
const gmGame = actors => ({users: {activeGM: {id: "gm"}}, user: {id: "gm"}, actors, scenes: []});
const ended = (parent, statuses, definition) => ({id: "gone", parent, statuses: new Set(statuses),
  flags: {wildpath: {conditionEffect: {definition}}}});

test("the status watcher: a lost status ends its creature's own watchers and the ones it gave (statusEnds, of)", async () => {
  const make = (statuses=[]) => {
    const barbarian = creature("barb", {statuses, effects: [
      {id: "own", endsWhen: {when: "statusEnds", status: ["raging", "frenzied"]}},
      {id: "self-given", sourceRef: "actor:barb", endsWhen: {when: "statusEnds", status: "raging", of: "source"}}]});
    const ally = creature("ally", {effects: [
      {id: "vitality", sourceRef: "actor:barb", endsWhen: {when: "statusEnds", status: "raging", of: "source"}},
      {id: "ally-own", sourceRef: "actor:barb", endsWhen: {when: "statusEnds", status: "raging"}},
      {id: "other-giver", sourceRef: "actor:someone", endsWhen: {when: "statusEnds", status: "raging", of: "source"}}]});
    return {barbarian, ally, game: gmGame([barbarian, ally])};
  };
  const rageEnds = make();
  assert.deepEqual(await endEffectsOnStatusChange(ended(rageEnds.barbarian, ["raging"]), {}, {game: rageEnds.game}),
    ["own", "self-given", "vitality"], "its own and what it gave; not the ally's own watcher nor another giver's");
  const frenzied = make(["frenzied"]);
  assert.deepEqual(await endEffectsOnStatusChange(ended(frenzied.barbarian, ["raging"]), {}, {game: frenzied.game}),
    ["self-given", "vitality"], "a watcher of either status lasts while one is left");
  const replaced = make(["raging"]);
  assert.deepEqual(await endEffectsOnStatusChange(ended(replaced.barbarian, ["raging"]), {}, {game: replaced.game}), [],
    "a Rage replaced by a new one keeps raging");
  for ( const [options, extra, why] of [[{wildpath: {ended: false}}, {}, "a rollback's or replacement's deletion"],
    [{}, {created: true}, "a creation loses nothing"]] ) {
    const run = make();
    assert.deepEqual(await endEffectsOnStatusChange(ended(run.barbarian, ["raging"]), options, {...extra, game: run.game}), [], why);
  }
  const player = make();
  assert.deepEqual(await endEffectsOnStatusChange(ended(player.barbarian, ["raging"]), {},
    {game: {...player.game, user: {id: "player"}}}), [], "only the active GM");
  const prone = make();
  assert.deepEqual(await endEffectsOnStatusChange(ended(prone.barbarian, ["prone"]), {}, {game: prone.game}), [],
    "a status no watcher watches ends nothing, though none of the watched is held");
});

test("the status watcher: one batch deleting two statuses ends each watcher once", async () => {
  const barbarian = creature("barb", {effects: [{id: "own", endsWhen: {when: "statusEnds", status: ["raging", "prone"]}}]});
  const ally = creature("ally", {effects: [{id: "vitality", sourceRef: "actor:barb", endsWhen: {when: "statusEnds", status: ["raging", "prone"], of: "source"}}]});
  // Foundry's collection drops a deleted effect once the deletion resolves.
  for ( const actor of [barbarian, ally] ) actor.deleteEmbeddedDocuments = async function(_type, ids) {
    await null;
    this.deleted.push(...ids);
    this.effects = this.effects.filter(entry => !ids.includes(entry.id));
  };
  const game = gmGame([barbarian, ally]);
  // Both hooks run back to back on the batch's final statuses, before either deletion lands.
  await Promise.all([endEffectsOnStatusChange(ended(barbarian, ["raging"]), {}, {game}),
    endEffectsOnStatusChange(ended(barbarian, ["prone"]), {}, {game})]);
  assert.deepEqual([barbarian.deleted, ally.deleted], [["own"], ["vitality"]]);
});

test("an ending that takes back its Temporary Hit Points clears its creature's pool when no larger than it gave", async () => {
  const armor = {temporaryHealthVanishes: true, amount: {temporaryHealth: true, value: 5}};
  const clears = async (temp, definition=armor, options={}) => {
    const ally = creature("ally", {temp});
    await endEffectsOnStatusChange(ended(ally, ["armor"], definition), options, {game: gmGame([ally])});
    return ally.updates;
  };
  assert.deepEqual(await clears(5), [{"system.resources.health.temp": 0}]);
  assert.deepEqual(await clears(2), [{"system.resources.health.temp": 0}], "what is left of it");
  assert.deepEqual(await clears(8), [], "a larger pool from elsewhere stays");
  assert.deepEqual(await clears(0), [], "none left");
  assert.deepEqual(await clears(5, {amount: armor.amount}), [], "without temporaryHealthVanishes");
  assert.deepEqual(await clears(5, armor, {wildpath: {ended: false}}), [], "a replacement or rollback is no ending");
});

test("sourceAway: a plane status coming or going ends the effects whose giver and creature are on different planes", async () => {
  const charm = {id: "charm", sourceRef: "actor:aboleth", metadata: {endsWhen: ["sourceDies", "sourceAway"]}};
  const make = ({aboleth=[], victim=[]}={}) => {
    const giver = creature("aboleth", {statuses: aboleth});
    const held = creature("victim", {statuses: victim, effects: [charm, {...charm, id: "plain", metadata: {endsWhen: "sourceDies"}}]});
    return {giver, held, game: gmGame([giver, held])};
  };
  const ethereal = make({aboleth: ["ethereal"]});
  assert.deepEqual(await endEffectsOnStatusChange(ended(ethereal.giver, ["ethereal"]), {}, {created: true, game: ethereal.game}),
    ["charm"], "its giver turned Ethereal");
  // A creature charmed by an Aboleth and banished by Maze: Banished puts it on a plane of its own (ESC B17).
  const banished = make({victim: ["banished"]});
  assert.deepEqual(await endEffectsOnStatusChange(ended(banished.held, ["banished"]), {}, {created: true, game: banished.game}),
    ["charm"], "its creature banished");
  const both = make({aboleth: ["ethereal"], victim: ["ethereal"]});
  assert.deepEqual(await endEffectsOnStatusChange(ended(both.held, ["ethereal"]), {}, {created: true, game: both.game}), [],
    "both on the Ethereal Plane");
  const back = make({victim: ["ethereal"]});
  assert.deepEqual(await endEffectsOnStatusChange(ended(back.giver, ["ethereal"]), {}, {game: back.game}), ["charm"],
    "its giver back while its creature stays Ethereal");
  const restored = make({aboleth: ["ethereal"]});
  assert.deepEqual(await endEffectsOnStatusChange(ended(restored.giver, ["ethereal"]), {wildpath: {rollback: true}},
    {created: true, game: restored.game}), [], "a rollback's restore");
  const prone = make({aboleth: ["prone"]});
  assert.deepEqual(await endEffectsOnStatusChange(ended(prone.giver, ["prone"]), {}, {created: true, game: prone.game}), [],
    "no plane status");
});

test("temporaryHealthGone: its creature's Temporary Hit Points reaching 0 end it, on the updating client, not on a rollback", async t => {
  restoreGlobals(t, "game");
  setGlobals(t, {Actor: class { _onUpdate() {} }});
  globalThis.foundry ??= {data: {fields: {}, ActiveEffectTypeDataModel: class {}}, documents: {}, utils: {}};
  globalThis.foundry.utils.getProperty ??= (object, path) => path.split(".").reduce((node, key) => node?.[key], object);
  globalThis.game = {user: {id: "me"}};
  const {default: WildPathActor} = await import("../module/documents/actor.mjs");
  const update = (temp, {userId="me", options={}}={}) => {
    const actor = creature("warlock", {effects: [{id: "agathys", endsWhen: ["temporaryHealthGone"]}, {id: "other", endsWhen: "damaged"}]});
    actor.endTemporaryHealthEffects = WildPathActor.prototype.endTemporaryHealthEffects;
    WildPathActor.prototype._onUpdate.call(actor, {system: {resources: {health: {temp}}}}, options, userId);
    return actor.deleted;
  };
  assert.deepEqual(update(0), ["agathys"]);
  assert.deepEqual(update(3), [], "some left");
  assert.deepEqual(update(0, {userId: "other"}), [], "another client's update");
  assert.deepEqual(update(0, {options: {wildpath: {rollback: true}}}), [], "a rollback setting them back");
  assert.deepEqual(update(0, {options: {wildpath: {endsAfterCommit: true}}}), [], "an Action's damage, which ends it after its commit");
});

test("healed: Hit Points regained without an Action (Hit Dice, an edit) end it on the updating client; an Action's, a rollback and a kept 1 do not", async () => {
  const saved = [globalThis.Actor, globalThis.game, globalThis.canvas];
  globalThis.Actor = class { _onUpdate() {} };
  globalThis.foundry ??= {data: {fields: {}, ActiveEffectTypeDataModel: class {}}, documents: {}, utils: {}};
  globalThis.foundry.utils.getProperty ??= (object, path) => path.split(".").reduce((node, key) => node?.[key], object);
  globalThis.game = {user: {id: "me"}};
  try {
    const {default: WildPathActor} = await import("../module/documents/actor.mjs");
    const update = (value, healthChange, options={}, userId="me") => {
      const actor = creature("fighter", {effects: [{id: "out", endsWhen: "healed"}, {id: "other", endsWhen: "damaged"},
        {id: "wound", endsWhen: {when: "healed", actions: {tagsAny: ["spell"]}}}]});
      actor.endHealedEffects = WildPathActor.prototype.endHealedEffects;
      actor.getActiveTokens = () => [];
      WildPathActor.prototype._onUpdate.call(actor, {system: {resources: {health: {value}}}}, {wildpath: {healthChange, ...options}}, userId);
      return actor.deleted;
    };
    assert.deepEqual(update(9, 8, {hitDice: true}), ["out"]);
    assert.deepEqual(update(3, -4), [], "damage");
    assert.deepEqual(update(4, 4), [], "raised from 0 by hand wakes nobody");
    assert.deepEqual(update(9, 8, {}, "other"), [], "another client's update");
    for ( const key of ["notHealing", "rollback", "endsAfterCommit"] ) assert.deepEqual(update(9, 8, {[key]: true}), [], key);
  } finally {
    [globalThis.Actor, globalThis.game, globalThis.canvas] = saved;
  }
});

test("moves takes feet (0 or more) and willing (a boolean), only on moves, in either place", () => {
  const paths = endsWhen => validEffects([{...row, endsWhen}, charmedRow(endsWhen)]).errors.map(error => error.path);
  assert.deepEqual(paths(["moves", {when: "moves"}, {when: "moves", feet: 5, willing: true}, {when: "moves", feet: 0, willing: false}]), []);
  const refused = [{when: "moves", feet: -5}, {when: "moves", feet: "5"}, {when: "moves", feet: null}, {when: "moves", willing: "yes"},
    {when: "attacks", feet: 5}, {when: "statusEnds", status: "raging", willing: true}, {when: "moves", status: "raging"}];
  assert.deepEqual(paths(refused), [...refused.keys()].map(index => `effects.0.endsWhen.${index}`)
    .concat([...refused.keys()].map(index => `effects.1.metadata.endsWhen.${index}`)),
  "a negative or non-number feet, a non-boolean willing, feet or willing on another ending, status on moves");
});

// A creature that records each deletion with its options (endedBy).
const recorded = (id, effects) => {
  const actor = creature(id, {effects});
  actor.deletions = [];
  actor.deleteEmbeddedDocuments = async function(_type, ids, options) { this.deleted.push(...ids); this.deletions.push({ids, options}); };
  return actor;
};
const endedBy = when => ({wildpath: {endedBy: when}});

test("moves: a finished move of at least feet ends its creature's effect, a willing one only its own move (Booming Blade)", async () => {
  // Each step's movement.transition, then the move's end, as the movement authority delivers them.
  let moves = 0;
  const run = async (route, {type="movement.completed", kind="voluntary", user="gm"}={}) => {
    const movementId = `m${moves++}`;
    const rogue = recorded("rogue", [{id: "blade", endsWhen: {when: "moves", feet: 5, willing: true}},
      {id: "footwork", metadata: {endsWhen: "moves"}}, {id: "far", endsWhen: [{when: "moves", feet: 15}]}, {id: "other", endsWhen: "attacks"}]);
    const scene = {grid: {distance: 5}, tokens: {get: id => ((id === "rogue") ? {actor: rogue} : null)}};
    const game = {...gmGame([rogue]), user: {id: user}, scenes: {get: id => ((id === "s") ? scene : null)}};
    const data = {movementId, movementKind: kind, tokenRef: "token:s.rogue"};
    const at = ([x, y, level]) => ({anchor: {x, y}, footprint: {topology: "square", ...((level === undefined) ? {} : {levels: {bottom: level, top: level}})}});
    const ended = [];
    for ( let index = 1; index < route.length; index++ ) {
      ended.push(...await endEffectsWhenMoved({type: "movement.transition", data: {...data, from: at(route[index - 1]), to: at(route[index])}}, {game}));
      rogue.effects = rogue.effects.filter(effect => !rogue.deleted.includes(effect.id));
    }
    ended.push(...await endEffectsWhenMoved({type, data}, {game}));
    return {ended, deletions: rogue.deletions};
  };
  assert.deepEqual(await run([[0, 0], [1, 0], [2, 0]]), {ended: ["blade", "footwork"],
    deletions: [{ids: ["blade"], options: endedBy("moves")}, {ids: ["footwork"], options: endedBy("moves")}]},
  "a willing 10-foot move, its cause passed on: the one with feet at that step, the other as the move stops");
  assert.deepEqual((await run([[0, 0], [1, 1]])).ended, ["blade", "footwork"], "one diagonal step is 5 feet");
  assert.deepEqual((await run([[0, 0, 0], [0, 0, 1], [0, 0, 2], [0, 0, 3]])).ended, ["blade", "far", "footwork"], "15 feet straight up is a move of 15 feet");
  assert.deepEqual((await run([[0, 0], [1, 0], [2, 0], [3, 1]], {type: "movement.interrupted"})).ended, ["blade", "far", "footwork"],
    "an interrupted move counts what it walked");
  assert.deepEqual((await run([[0, 0], [1, 0], [2, 0]], {kind: "forced"})).ended, ["footwork"], "a push is no willing move");
  assert.deepEqual((await run([[0, 0], [1, 0], [2, 0]], {kind: "teleport"})).ended, ["footwork"], "nor a teleport");
  for ( const [route, options, why] of [[[[0, 0], [1, 0]], {user: "player"}, "only the active GM"],
    [[[0, 0]], {type: "movement.started"}, "a move only begun"], [[[0, 0]], {}, "no step walked"]] ) {
    assert.deepEqual(await run(route, options), {ended: [], deletions: []}, why);
  }

  // An effect applied mid-move (a snare's area entered after 20 feet stops the move) counts only the steps after it.
  const snared = recorded("snared", []);
  const scene = {grid: {distance: 5}, tokens: {get: () => ({actor: snared})}};
  const game = {...gmGame([snared]), scenes: {get: () => scene}};
  const data = {movementId: "snare", movementKind: "voluntary", tokenRef: "token:s.snared"};
  const step = x => endEffectsWhenMoved({type: "movement.transition", data: {...data,
    from: {anchor: {x, y: 0}, footprint: {topology: "square"}}, to: {anchor: {x: x + 1, y: 0}}}}, {game});
  for ( const x of [0, 1, 2, 3] ) await step(x);
  snared.effects.push(...recorded("x", [{id: "snare", endsWhen: {when: "moves", feet: 10}}, {id: "stop", endsWhen: "moves"}]).effects);
  assert.deepEqual(await endEffectsWhenMoved({type: "movement.interrupted", data}, {game}), [], "applied as the move stopped: nothing walked since");
  await endEffectsWhenMoved({type: "movement.transition", data: {...data, movementId: "next",
    from: {anchor: {x: 4, y: 0}, footprint: {topology: "square"}}, to: {anchor: {x: 5, y: 0}}}}, {game});
  assert.deepEqual(await endEffectsWhenMoved({type: "movement.completed", data: {...data, movementId: "next"}}, {game}), ["stop"],
    "its next move of 5 feet ends the any-step effect, not the 10-foot snare");
});

test("moves with feet: summed over the turn, ended inside a long move, once; a new turn starts again", async () => {
  const make = () => recorded("runner", [{id: "slick", endsWhen: {when: "moves", feet: 10, willing: true}}]);
  let runner = make();
  const scene = {grid: {distance: 5}, tokens: {get: () => ({actor: runner})}};
  const game = {...gmGame([runner]), scenes: {get: () => scene}, combat: {id: "c", started: true, round: 1, turn: 0}};
  let moves = 0;
  const move = async (steps, {kind="voluntary"}={}) => {
    const data = {movementId: `turn-${moves++}`, movementKind: kind, tokenRef: "token:s.runner"};
    const ended = [];
    for ( let x = 0; x < steps; x++ ) ended.push(await endEffectsWhenMoved({type: "movement.transition", data: {...data,
      from: {anchor: {x, y: 0}, footprint: {topology: "square"}}, to: {anchor: {x: x + 1, y: 0}}}}, {game}));
    return [...ended.map(ids => ids.length), (await endEffectsWhenMoved({type: "movement.completed", data}, {game})).length];
  };
  assert.deepEqual(await move(1), [0, 0]);
  assert.deepEqual(await move(2, {kind: "forced"}), [0, 0, 0], "a push is not its own movement");
  assert.deepEqual(await move(1), [1, 0], "two 5-foot moves are 10 feet");
  runner = make();
  assert.deepEqual((await move(4)).slice(0, 2), [0, 1], "a long move: at its second step");
  runner = make();
  await move(1);
  game.combat.turn = 1;
  assert.deepEqual(await move(1), [0, 0], "last turn's feet are gone");
  runner = make();
  game.combat.turn = 2;
  await move(1);
  const mine = runner;
  const own = {...game.combat, combatants: [{actor: mine}]};
  runner = {...make(), uuid: "Actor.elsewhere"};
  const other = {id: "d", started: true, round: 4, turn: 2, combatants: [{actor: runner}]};
  Object.assign(game, {combat: other, combats: [own, other]});
  await move(1);
  runner = mine;
  assert.deepEqual(await move(1), [1, 0], "a move in another fight, the one now shown, does not forget its feet");
  Object.assign(game, {combat: own, combats: undefined});
  runner = make();
  game.combat.started = false;
  await move(1);
  assert.deepEqual(await move(1), [0, 0], "outside combat each move is its own");
});

test("every ending passes its cause to its deletion, one deletion per ending (endedBy)", async () => {
  const actor = recorded("caster", [{id: "a"}, {id: "b"}, {id: "c"}]);
  const [a, b, c] = actor.effects;
  assert.deepEqual(await endEffects(actor, [{effect: a, when: "acts"}, {effect: b, when: "damages"}, {effect: c, when: "acts"}]), ["a", "b", "c"]);
  assert.deepEqual(actor.deletions, [{ids: ["a", "c"], options: endedBy("acts")}, {ids: ["b"], options: endedBy("damages")}]);
  assert.deepEqual(await endEffects(actor, []), []);
  assert.equal(actor.deletions.length, 2, "nothing ended, nothing deleted");

  // The readers name the ending each effect met: an Invisible caster's damage and its cast in one Action.
  const caster = recorded("caster", [{id: "invisible", metadata: {endsWhen: INVISIBILITY}}, {id: "veil", metadata: {endsWhen: "damages"}},
    {id: "hide", metadata: {endsWhen: {when: "acts", actions: {tagsAny: ["cast"]}}}}]);
  const victim = {id: "v", uuid: "Actor.victim"};
  const state = {id: "now", source: {tokenRef: "Scene.s.Token.c"}, actionDefinition: {id: "bolt", tags: ["spell"]},
    mutationPlans: [{type: "durabilityDamage", target: {uuid: "Scene.s.Token.v"}, plan: {ok: true, amount: 4}}]};
  const fromUuid = async uuid => ((uuid === "Scene.s.Token.c") ? {id: "c", actor: caster} : {actor: victim});
  assert.deepEqual(await endEffectsOnActing({state}, {fromUuid}), ["invisible", "veil", "hide"]);
  assert.deepEqual(caster.deletions, [{ids: ["invisible", "veil"], options: endedBy("damages")}, {ids: ["hide"], options: endedBy("acts")}]);

  const barbarian = recorded("barb", [{id: "own", endsWhen: {when: "statusEnds", status: "raging"}}]);
  await (await import("../module/resolvers/foundry-multiplayer-runtime.mjs")).endEffectsOnStatusChange(ended(barbarian, ["raging"]), {},
    {game: gmGame([barbarian])});
  assert.deepEqual(barbarian.deletions, [{ids: ["own"], options: endedBy("statusEnds")}]);
});

test("an effect.ended Trigger reads its ending's cause (event.data.endedBy), from any client's deletion", async () => {
  const haste = srdItem("haste-cast-phbsplHaste00000");
  // Booming Blade's shape on Haste's Trigger: it answers only an ending by moving.
  const rules = structuredClone(haste.system.definition.effects[0].ruleElements).map(rule => ((rule.type === "Trigger")
    ? {...rule, data: {...rule.data, triggerPredicate: {equals: {path: "event.data.endedBy", value: "moves"}}}} : rule));
  const actor = {id: "pc", uuid: "Actor.pc", documentName: "Actor", items: [], effects: [], statuses: new Set(),
    getActiveTokens: () => [], getDependentTokens: () => [{id: "token-pc", parent: {id: "scene"}}]};
  const sheathed = {id: "sheathed", type: "effect", name: "Sheathed", disabled: false, parent: actor, system: {ruleElements: rules}};
  const runs = async (options, userId=null) => {
    const coordinator = {resolveAuthorityAction: async ({onComplete}) => { onComplete({state: {status: "completed"}}); return {ok: true}; }};
    const users = {activeGM: {id: "gm"}};
    const automation = createFoundryAutomationDispatcher({game: {user: {id: "gm"}, users}, coordinator,
      resolveAction: async () => ({ok: true}), logger: {warn() {}}});
    return (await automation.onEffectDeleted(sheathed, options, userId)).length;
  };
  // An ending a player's client committed (a potion's "healed") keeps its cause: the deleter is not asked.
  assert.equal(await runs(endedBy("moves")), 1, "its creature moved");
  assert.equal(await runs(endedBy("moves"), "player"), 1, "a player's deletion's cause is trusted too");
  assert.equal(await runs(endedBy("damaged")), 0, "another ending");
  assert.equal(await runs({}), 0, "its duration ran out, or someone deleted it by hand");
});

test("sourceFar needs a positive feet and nothing else", () => {
  const paths = endsWhen => validEffects([{...row, endsWhen}]).errors.map(error => error.path);
  assert.deepEqual(paths(["sourceDies", {when: "sourceFar", feet: 60}]), []);
  const refused = ["sourceFar", {when: "sourceFar"}, {when: "sourceFar", feet: 0}, {when: "sourceFar", feet: "60"}, {when: "sourceFar", feet: 5, willing: true}];
  assert.deepEqual(paths(refused), refused.map((_, index) => `effects.0.endsWhen.${index}`));
});

test("sourceFar: a move that leaves an effect's creature and giver farther apart than its feet ends it, whoever moved", async () => {
  const run = async ({moved, type="movement.completed", user="gm", x={}, up=0, settled=null}={}) => {
    const leash = (id, giver, feet) => ({id, flags: {wildpath: {conditionEffect: {sourceRef: `actor:${giver}`, definition: {endsWhen: {when: "sourceFar", feet}}}}}});
    const actor = (id, effects) => {
      const made = recorded(id, []);
      Object.assign(made, {id, uuid: `Actor.${id}`, documentName: "Actor", effects});
      return made;
    };
    const warden = actor("warden", [leash("own", "warden", 5)]);
    const [near, far, other] = [actor("near", [leash("a", "warden", 30), leash("short", "warden", 10)]), actor("far", [leash("b", "warden", 30)]),
      actor("other", [leash("c", "near", 5)])];
    const scene = {id: "s", grid: {type: 1, isSquare: true, isHexagonal: false, isGridless: false, distance: 5, size: 100, sizeX: 100, sizeY: 100, units: "ft",
      getOffset: point => ({i: Math.floor(point.y / 100), j: Math.floor(point.x / 100)})}, dimensions: {distance: 5, size: 100, units: "ft"}};
    const token = (id, field, owner) => ({id, documentName: "Token", parent: scene, actor: owner, width: 1, height: 1, elevation: 0,
      // Mid-animation: only where it was committed to counts.
      x: 0, y: 0, _source: {x: field * 100, y: 0, elevation: (id === "f") ? up : 0},
      getOccupiedGridSpaceOffsets: (at={}) => [{i: 0, j: (at.x ?? 0) / 100}]});
    const tokens = [token("w", x.w ?? 0, warden), token("n", 4, near), token("f", x.f ?? 9, far), token("o", 20, other), token("n2", 3, near)];
    scene.tokens = withGet(tokens);
    const actors = [warden, near, far, other];
    const game = {...gmGame(actors), user: {id: user}, actors, scenes: {get: id => ((id === "s") ? scene : null)}};
    await endEffectsBeyondGiver({type, data: {tokenRef: `token:s.${moved}`}}, {game, settled: settled && (() => settled(tokens))});
    return actors.flatMap(entry => entry.deletions);
  };
  assert.deepEqual(await run({moved: "w"}), [{ids: ["short"], options: endedBy("sourceFar")}, {ids: ["b"], options: endedBy("sourceFar")}],
    "the giver moved: 15 feet from the nearer Token of one, 45 from the other; its own effect on itself stays");
  assert.deepEqual(await run({moved: "f"}), [{ids: ["b"], options: endedBy("sourceFar")}], "the bearer moved: only its own");
  assert.deepEqual(await run({moved: "f", x: {f: 6}}), [], "exactly 30 feet is not more than 30");
  assert.deepEqual(await run({moved: "f", x: {f: 6}, up: 40}), [{ids: ["b"], options: endedBy("sourceFar")}], "35 feet up, from where it was committed to");
  // A teleport taking a companion along sets it down after its user: judged once both have landed.
  const lands = field => async tokens => { await null; tokens.find(token => token.id === "f")._source.x = field * 100; };
  assert.deepEqual(await run({moved: "f", settled: lands(2)}), [], "beside its giver by then");
  assert.deepEqual(await run({moved: "f", settled: async () => { throw new Error("no landing"); }}), [{ids: ["b"], options: endedBy("sourceFar")}]);
  for ( const options of [{moved: "w", user: "player"}, {moved: "w", type: "movement.started"}, {moved: "gone"}] ) assert.deepEqual(await run(options), []);
});

test("damagedByAllyOfSource: a charm ends on damage from its giver or the giver's allies, not from a foe, a trap or itself", async () => {
  const charms = () => [{id: "charm", ...charmed("damagedByAllyOfSource")}, {id: "sleep", ...charmed("damaged")}];
  const charmed = when => ({flags: {wildpath: {conditionEffect: {sourceRef: "actor:bard", metadata: {endsWhen: when, resolutionIds: ["cast"]}}}}});
  const run = async (dealer, {giverHere=true, id="hit", actions=null}={}) => {
    const ogre = {id: "ogre", uuid: "Actor.ogre", effects: charms(), deleteEmbeddedDocuments: async () => {}};
    if ( actions ) ogre.effects[0].flags.wildpath.conditionEffect.metadata.endsWhen = {when: "damagedByAllyOfSource", actions};
    const creature = (name, disposition) => ({id: `${name}-token`, disposition, actor: (name === "ogre") ? ogre : {id: name, uuid: `Actor.${name}`, effects: []}});
    const everyone = [creature("bard", 1), creature("fighter", 1), creature("goblin", -1), creature("ogre", -1)];
    const scene = {id: "s", tokens: everyone.filter(token => giverHere || (token.actor.id !== "bard"))};
    for ( const token of everyone ) token.parent = scene;
    const state = {id, source: {tokenRef: dealer ? `${dealer}-token` : null}, actionDefinition: {tags: ["spell"]},
      mutationPlans: [{type: "durabilityDamage", target: {uuid: "Actor.ogre"}, plan: {ok: true, amount: 3}}]};
    return endEffectsWhenDamaged({state}, {fromUuid: async uuid => ((uuid === "Actor.ogre") ? ogre : everyone.find(token => token.id === uuid) ?? null)});
  };
  assert.deepEqual(await run("bard"), ["charm", "sleep"]);
  assert.deepEqual(await run("fighter"), ["charm", "sleep"]);
  assert.deepEqual(await run("goblin"), ["sleep"], "a foe of the bard's");
  assert.deepEqual(await run(null), ["sleep"], "a trap");
  assert.deepEqual(await run("ogre"), ["sleep"], "its own, or a fall's, whose source it is");
  assert.deepEqual(await run("bard", {id: "cast"}), [], "the damage of the Action that gave it");
  assert.deepEqual(await run("bard", {giverHere: false}), ["charm", "sleep"], "its giver, from another Scene");
  assert.deepEqual(await run("fighter", {giverHere: false}), ["sleep"], "allies are told by the giver's Token on this Scene");
  assert.deepEqual(await run("bard", {actions: {tagsAll: ["attack"]}}), ["sleep"], "narrowed to some Actions");
  const valid = endsWhen => validEffects([charmedRow(endsWhen)]).ok;
  assert.deepEqual([valid("damagedByAllyOfSource"), valid({when: "damagedByAllyOfSource", actions: {tagsAll: ["spell"]}})], [true, true]);
});

test("a mark ends once its giver attacks another creature, or ends its turn without having attacked its own", async () => {
  const mark = (id, endsWhen, extra={}) => ({id, flags: {wildpath: {conditionEffect: {sourceRef: "actor:knight", definition: {endsWhen}, ...extra}}}});
  const run = async (attacked, {turn=0, round=2, late=false}={}) => {
    const actor = (id, effects) => Object.assign(recorded(id, []), {id, uuid: `Actor.${id}`, documentName: "Actor", effects, flags: {wildpath: {}},
      setFlag: async function(_scope, key, value) { this.flags.wildpath[key] = value; }});
    const knight = actor("knight", []);
    const orc = actor("orc", late ? [] : [mark("duel", "sourceAttacksOther"), mark("stay", "sourceTurnWithoutAttack"),
      mark("new", "sourceAttacksOther", {metadata: {resolutionIds: ["now"]}}), mark("spells", {when: "sourceAttacksOther", actions: {tagsAny: ["spell"]}})]);
    const goblin = actor("goblin", []);
    const actors = [knight, orc, goblin];
    const tokens = new Map(actors.map(entry => [entry.id, {id: entry.id, actor: entry}]));
    const scene = {id: "s", tokens};
    for ( const token of tokens.values() ) token.parent = scene;
    const combat = {id: "c", round: 2, turn: 0, started: true, combatants: actors.map(entry => ({actor: entry, tokenId: entry.id}))};
    const game = {...gmGame(actors), scenes: [scene], combats: [combat], combat};
    for ( const target of attacked ) await endEffectsWhenAttacked({state: {id: "now", source: {tokenRef: "knight"},
      results: {attackResolution: {results: target.map(id => ({ok: true, hit: false, target: {tokenId: id}}))}}}}, {fromUuid: async () => tokens.get("knight"), game});
    const during = [...orc.deletions];
    if ( late ) orc.effects = [mark("late", "sourceTurnWithoutAttack")];
    await endEffectsAtTurnEnd({combatant: {actor: knight, token: tokens.get("knight"), combat}, context: {round, turn}}, {game});
    return [during, orc.deletions.slice(during.length)].map(list => list.map(({ids, options}) => [ids, options.wildpath.endedBy]));
  };
  const unattacked = [[["stay"], "sourceTurnWithoutAttack"]];
  assert.deepEqual(await run([]), [[], unattacked]);
  assert.deepEqual(await run([["orc"]]), [[], []], "attacked, even on a miss");
  const unmarked = await run([["goblin"]], {late: true});
  assert.deepEqual([(await run([["orc"]], {late: true}))[1], unmarked[1]], [[], [[["late"], "sourceTurnWithoutAttack"]]], "marked after the attack, the same turn");
  assert.deepEqual(await run([["orc"]], {round: 3}), [[], unattacked], "not in the turn that ended");
  assert.deepEqual(await run([["goblin"]]), [[[["duel"], "sourceAttacksOther"]], unattacked], "the mark this attack gave, and one ended by spell attacks, stay");
  assert.deepEqual(await run([["goblin", "orc"]]), [[[["duel"], "sourceAttacksOther"]], []], "both at once");
});

test("turnEndFar: an effect ends as its creature ends its turn too far from its giver, not before", async () => {
  const paths = endsWhen => validEffects([{...row, endsWhen}]).errors.map(error => error.path);
  assert.deepEqual([paths({when: "turnEndFar", feet: 30}), paths("turnEndFar"), paths(["sourceAttacksOther", "sourceTurnWithoutAttack"])], [[], ["effects.0.endsWhen"], []]);
  const run = async field => {
    const actor = (id, effects) => Object.assign(recorded(id, []), {id, uuid: `Actor.${id}`, documentName: "Actor", effects});
    const [warden, held] = [actor("warden", []), actor("held", [{id: "leash", flags: {wildpath: {conditionEffect: {sourceRef: "actor:warden",
      definition: {endsWhen: {when: "turnEndFar", feet: 30}}}}}}])];
    const scene = {id: "s", grid: {type: 1, isSquare: true, isHexagonal: false, isGridless: false, distance: 5, size: 100, sizeX: 100, sizeY: 100, units: "ft",
      getOffset: point => ({i: Math.floor(point.y / 100), j: Math.floor(point.x / 100)})}, dimensions: {distance: 5, size: 100, units: "ft"}};
    const token = (id, x, owner) => ({id, documentName: "Token", parent: scene, actor: owner, width: 1, height: 1, elevation: 0, x: x * 100, y: 0,
      _source: {x: x * 100, y: 0, elevation: 0}, getOccupiedGridSpaceOffsets: (at={}) => [{i: 0, j: (at.x ?? 0) / 100}]});
    scene.tokens = [token("w", 0, warden), token("h", field, held)];
    await endEffectsAtTurnEnd({combatant: {actor: held, token: scene.tokens[1], combat: {id: "c"}}, context: {round: 1, turn: 0}},
      {game: {...gmGame([warden, held]), scenes: [scene]}});
    return held.deletions;
  };
  assert.deepEqual(await run(6), [], "exactly 30 feet");
  assert.deepEqual(await run(7), [{ids: ["leash"], options: endedBy("turnEndFar")}]);
});
