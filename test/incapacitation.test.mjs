import {test} from "node:test";
import assert from "node:assert/strict";
import {WILDPATH} from "../module/config.mjs";
import {d20FormulaWith} from "../module/helpers/rolls.mjs";
import {rollModesFromRuleElements} from "../module/helpers/rule-elements.mjs";
import {startsConcentration, validateActionDefinition} from "../module/helpers/action-definitions.mjs";
import {planStagedActionResolution, resumeStagedActionResolution} from "../module/resolvers/action-pipeline-resolver.mjs";
import {commitConditionEffectMutationPlan} from "../module/resolvers/condition-effect-commit-resolver.mjs";
import {creatureRefs} from "../module/helpers/effect-sources.mjs";
import {controllersOfToken} from "../module/helpers/related-creatures.mjs";
import {answerRoll} from "./fixtures/roll-reply.mjs";
import {srdItem} from "./fixtures/packed.mjs";
import {restoreGlobals} from "./fixtures/restore-globals.mjs";
import {endBrokenConcentration, endConcentrationOnIncapacitation, endEarlierConcentration, endEffectsWhenSaved, endFailedConcentration, endLostConcentration, endReplacedEffects, foundryConcentrationContext, markCasterConcentration,
  sustainedEffects}
  from "../module/resolvers/foundry-multiplayer-runtime.mjs";
import {withGet} from "./fixtures/collection.mjs";

test("initiative rolls 2d20 with advantage or disadvantage and adds its Modifiers", () => {
  assert.equal(d20FormulaWith("1d20", {rollMode: "disadvantage", modifier: -4}), "2d20kl - 4");
  assert.equal(d20FormulaWith("1d20 + @abilities.agility.mod", {rollMode: "advantage"}), "2d20kh + @abilities.agility.mod");
  assert.equal(d20FormulaWith("1d20"), "1d20");
});

test("2024 Incapacitated: disadvantage on initiative, concentration ends, and Unconscious is also Prone", () => {
  for ( const id of ["stunned", "unconscious"] ) {
    assert.deepEqual(rollModesFromRuleElements([{ruleElements: WILDPATH.CONDITIONS[id].ruleElements}], {domains: ["initiative"]})
      .map(entry => entry.mode), ["disadvantage"], id);
    assert.equal(WILDPATH.CONDITIONS[id].endsConcentration, true, id);
  }
  assert.equal(WILDPATH.CONDITIONS.dead.endsConcentration, true);
  assert.deepEqual(WILDPATH.CONDITIONS.unconscious.implies, ["prone"]);
  assert.equal(WILDPATH.CONDITIONS.prone.endsConcentration, undefined, "Prone alone does not");
});

/** A creature holding `effects`; it records what it deletes. */
function holder(id, effects=[]) {
  return {id, uuid: `Actor.${id}`, effects, deleted: [],
    async deleteEmbeddedDocuments(type, ids) { this.deleted.push(...ids); }};
}
const sustained = (id, sourceRef) => ({id, uuid: `Effect.${id}`, flags: {wildpath: {conditionEffect: {concentration: {sourceRef}}}}});

test("a caster who becomes Incapacitated ends every effect it sustains, wherever it is, and nothing else", async () => {
  const caster = holder("caster", [sustained("marker", "token:caster-token")]);
  const ally = holder("ally", [sustained("blessed", "token:scene-a.caster-token"), sustained("hasted", "Actor.someone-else")]);
  const enemy = holder("enemy", [sustained("held", "Actor.caster")]);
  const scene = {id: "scene-a", tokens: [{id: "caster-token", uuid: "Scene.scene-a.Token.caster-token", actorLink: true,
    actorId: "caster", actor: caster, parent: null}]};
  scene.tokens[0].parent = scene;
  const game = {user: {id: "gm"}, users: {activeGM: {id: "gm"}}, actors: [caster, ally, enemy], scenes: [scene]};
  const ended = await endConcentrationOnIncapacitation({system: {type: "stunned"}, parent: caster}, game);
  assert.deepEqual(ended.sort(), ["Effect.blessed", "Effect.held", "Effect.marker"]);
  assert.deepEqual([caster.deleted, ally.deleted, enemy.deleted], [["marker"], ["blessed"], ["held"]]);
  assert.deepEqual(await endConcentrationOnIncapacitation({system: {type: "prone"}, parent: caster}, game), [],
    "a condition that does not incapacitate ends nothing");
});

test("an Incapacitated creature's lasting areas that end so end with it, on the active GM only (persistence.endsWhen)", async () => {
  const caster = holder("caster");
  const calls = [];
  const areas = {endWithSource: async (actor, ...endings) => { calls.push([actor.uuid, ...endings]); }};
  const game = {user: {id: "gm"}, users: {activeGM: {id: "gm"}}, actors: [caster], scenes: []};
  await endConcentrationOnIncapacitation({system: {type: "unconscious"}, parent: caster}, game, areas);
  await endConcentrationOnIncapacitation({system: {type: "prone"}, parent: caster}, game, areas);
  await endConcentrationOnIncapacitation({system: {type: "stunned"}, parent: caster}, {...game, user: {id: "player"}}, areas);
  await endConcentrationOnIncapacitation({system: {type: "stunned"}, parent: caster}, game, areas);
  assert.deepEqual(calls, [["Actor.caster", "sourceIncapacitated", "sourceUnconscious"], ["Actor.caster", "sourceIncapacitated"]], "Unconscious ends them; Prone, or another client, does not");
});

test("an effect ends once its creature, or its giver, is Incapacitated or dies (endsWhen: incapacitated)", async () => {
  const ends = (id, sourceRef, endsWhen, own=false) => ({id, uuid: `Effect.${id}`, flags: {wildpath: {conditionEffect: {sourceRef,
    ...(own ? {definition: {endsWhen}} : {metadata: {endsWhen}})}}}});
  const creatures = () => {
    const made = ["cleric", "zombie"].map(name => holder(name));
    made[0].effects = [ends("rage", "Actor.cleric", "incapacitated", true), ends("bless", "Actor.cleric", "damaged")];
    made[1].effects = [ends("turned", "Actor.cleric", ["damaged", {when: "incapacitated", of: "source"}]),
      ends("other-turned", "Actor.priest", {when: "incapacitated", of: "source"}), ends("own", "Actor.cleric", {when: "incapacitated", of: "self"})];
    // Foundry removes the effect only once the server answers.
    for ( const actor of made ) actor.deleteEmbeddedDocuments = async function(_type, ids, options) {
      this.deleted.push(...ids, options.wildpath.endedBy);
      await null;
      this.effects = this.effects.filter(effect => !ids.includes(effect.id));
    };
    return {made, game: {user: {id: "gm"}, users: {activeGM: {id: "gm"}}, actors: made, scenes: []}};
  };
  for ( const type of ["unconscious", "stunned", "dead"] ) {
    const {made: [cleric, zombie], game} = creatures();
    assert.deepEqual(await endConcentrationOnIncapacitation({system: {type}, parent: cleric}, game), ["Effect.rage", "Effect.turned"], type);
    assert.deepEqual([cleric.deleted, zombie.deleted], [["rage", "incapacitated"], ["turned", "incapacitated"]], type);
  }
  const {made: [cleric, zombie], game} = creatures();
  await endConcentrationOnIncapacitation({system: {type: "prone"}, parent: cleric}, game);
  await endConcentrationOnIncapacitation({system: {type: "stunned"}, parent: cleric}, {...game, user: {id: "player"}});
  assert.deepEqual([cleric.deleted, zombie.deleted], [[], []], "Prone, or another client");
  // A reaction killed it within its own Action, before that Action's effects landed (a Grapple by a dead creature).
  const {made: [killer, held], game: later} = creatures();
  killer.effects.push({id: "dead", uuid: "Effect.dead", system: {type: "dead"}, parent: killer});
  assert.deepEqual(await endLostConcentration({options: {actor: killer}, state: {}}, {game: later}), ["Effect.rage", "Effect.turned"]);
  assert.deepEqual(held.deleted, ["turned", "incapacitated"]);
  await Promise.all(["unconscious", "dead"].map(type => endConcentrationOnIncapacitation({system: {type}, parent: cleric}, game)));
  assert.deepEqual([cleric.deleted, zombie.deleted], [["rage", "incapacitated"], ["turned", "incapacitated"]], "two at once end each once");
});

test("a Rage ends once its barbarian is Incapacitated, with Persistent Rage only once Unconscious or dead (incapacitated's where)", async () => {
  const {endsWhen} = srdItem("rage-phbbrbRage000000").system.definition.effects[0].metadata;
  const ends = async (type, items) => {
    const barbarian = {...holder("barbarian"), items};
    barbarian.effects = [{id: "rage", uuid: "Effect.rage", parent: barbarian, flags: {wildpath: {conditionEffect: {metadata: {endsWhen}}}}}];
    return (await endConcentrationOnIncapacitation({system: {type}, parent: barbarian}, {user: {id: "gm"}, users: {activeGM: {id: "gm"}}, actors: [barbarian], scenes: []})).length;
  };
  const persistent = [srdItem("persistent-rage-phbbrbPersistent")];
  assert.deepEqual([await ends("stunned", []), await ends("unconscious", []), await ends("stunned", persistent), await ends("unconscious", persistent),
    await ends("dead", persistent)], [1, 1, 0, 1, 1]);
});

test("the incapacitated ending is its creature's or its giver's, nothing else", () => {
  const errors = endsWhen => validateActionDefinition({schemaVersion: 1, id: "action:x", label: "X", costs: {allOf: []}, range: {type: "self"},
    targeting: {type: "self"}, effects: [{id: "e", type: "effect", name: "E", ruleElements: [], endsWhen}]}).errors.map(entry => entry.path);
  assert.deepEqual(errors(["incapacitated", {when: "incapacitated"}, {when: "incapacitated", of: "self"}, {when: "incapacitated", of: "source"},
    {when: "incapacitated", status: "dead"}]), []);
  assert.deepEqual(errors([{when: "incapacitated", of: "ally"}, {when: "incapacitated", status: []}, {when: "sourceDies", of: "source"}]),
    ["effects.0.endsWhen.0", "effects.0.endsWhen.1", "effects.0.endsWhen.2"]);
});

test("an area that fails to end still lets an Incapacitated creature's sustained effects end, then reports the failure", async () => {
  const caster = holder("caster", [sustained("marker", "Actor.caster")]);
  const game = {user: {id: "gm"}, users: {activeGM: {id: "gm"}}, actors: [caster], scenes: []};
  const areas = {endWithSource: async () => { throw new Error("region gone"); }};
  await assert.rejects(endConcentrationOnIncapacitation({system: {type: "stunned"}, parent: caster}, game, areas), /region gone/u);
  assert.deepEqual(caster.deleted, ["marker"], "its concentration ended despite the area's failure");
});

test("a caster that failed the check to keep the concentration its Action started ends what it sustains once it completes", async () => {
  const caster = holder("caster", [sustained("wall-marker", "token:caster-token")]);
  const enemy = holder("enemy", [sustained("burning", "uuid:Actor.caster.Item.wall")]);
  const scene = {id: "scene-a", tokens: [{id: "caster-token", uuid: "Scene.scene-a.Token.caster-token", actorLink: true,
    actorId: "caster", actor: caster, parent: null}]};
  scene.tokens[0].parent = scene;
  const game = {actors: [caster, enemy], scenes: [scene]};
  const event = startedLost => ({options: {actor: caster},
    state: {results: {concentrationResolution: {checks: {}, endedEffects: 0, ...(startedLost ? {startedLost} : {})}}}});
  assert.deepEqual(await endLostConcentration(event(false), {game}), [], "kept");
  assert.deepEqual([caster.deleted, enemy.deleted], [[], []]);
  assert.deepEqual((await endLostConcentration(event(true), {game})).sort(), ["Effect.burning", "Effect.wall-marker"]);
  assert.deepEqual([caster.deleted, enemy.deleted], [["wall-marker"], ["burning"]]);
});

test("a caster whose old Token is gone still sustains its markers and its spells' effects on others, and nothing of anyone else's", async () => {
  const marked = (id, sourceRef) => { const effect = sustained(id, sourceRef); effect.flags.wildpath.areaRegion = {sceneId: "old", regionId: "web"}; return effect; };
  const from = (id, sourceRef, originRef) => { const effect = sustained(id, sourceRef);
    effect.flags.wildpath.conditionEffect.concentration.originRef = originRef; return effect; };
  // An ally's Bless on the caster, cast from a Token since deleted too.
  const caster = holder("caster", [marked("web", "token:old-token"), from("ally-bless", "token:gone", "uuid:Actor.ally.Item.bless")]);
  const ally = holder("ally", [from("bless", "token:old-token", "uuid:Actor.caster.Item.bless"), from("other", "token:gone", "uuid:Actor.casterly.Item.bless")]);
  // A copy of the caster made while its Token stands carries its marker too.
  const [original, copy] = [holder("original"), holder("copy", [marked("copied-web", "token:original-token")])];
  const token = (id, actor) => ({id, uuid: `Scene.new.Token.${id}`, actorLink: true, actorId: actor.id, actor, parent: {id: "new"}});
  const scene = {id: "new", tokens: [token("new-token", caster), token("ally-token", ally), token("copy-token", copy), token("original-token", original)]};
  const game = {actors: [caster, ally, original, copy], scenes: [scene]};
  const ids = actor => sustainedEffects(actor, game).map(({effect}) => effect.id).sort();
  assert.deepEqual([ids(caster), ids(ally), ids(copy)], [["bless", "web"], ["ally-bless"], []]);

  const {input} = foundryConcentrationContext({targetEntries: [{actor: caster, hint: {sceneId: "new", tokenId: "new-token"}}], game: {...game,
    scenes: Object.assign([scene], {get: () => scene})}});
  assert.equal(input.states["Actor.caster"]?.sourceRef, "token:old-token", "damage calls for its check, by the ref its effects hold");
  assert.deepEqual(input.dependents.flatMap(entry => entry.effects.map(effect => effect.id)).sort(), ["bless", "web"]);

  const state = {results: {concentrationResolution: {checks: {breakEvents: [{sourceRef: "token:old-token", actorRef: "Actor.caster"}]}}}};
  const fromUuid = async uuid => game.actors.find(actor => actor.uuid === uuid) ?? null;
  // Knocked out by the same blow: what one ending is deleting, the other leaves.
  await Promise.all([endFailedConcentration({state}, {fromUuid, game}),
    endConcentrationOnIncapacitation({system: {type: "unconscious"}, parent: caster}, {...game, user: {id: "gm"}, users: {activeGM: {id: "gm"}}})]);
  assert.deepEqual([caster.deleted, ally.deleted, copy.deleted], [["web"], ["bless"], []], "a failed check ends both, once");
  assert.deepEqual(await endFailedConcentration({state: {results: {}}}, {fromUuid, game}), []);
});

test("ends.concentration breaks its targets' concentration (with on, only failed saves), after the caster's own marker is made", async () => {
  const caster = holder("caster", []);
  caster.createEmbeddedDocuments = async (type, data) => {
    const made = data.map((source, index) => ({...source, id: `made-${index}`, uuid: `Effect.made-${index}`}));
    caster.effects.push(...made);
    return made;
  };
  const ally = holder("ally", [sustained("ally-bless", "token:ally-token")]);
  const enemy = holder("enemy", [sustained("caster-hold", "uuid:Actor.caster.Item.hold")]);
  for ( const actor of [caster, ally, enemy] ) actor.deleteEmbeddedDocuments = async function(type, ids) {
    this.deleted.push(...ids);
    this.effects = this.effects.filter(effect => !ids.includes(effect.id));
  };
  const token = (id, actor) => ({id, uuid: `Scene.scene-a.Token.${id}`, actorLink: true, actorId: actor.id, actor, parent: null});
  const tokens = [token("caster-token", caster), token("ally-token", ally), token("enemy-token", enemy)];
  const scene = {id: "scene-a", tokens: withGet(tokens)};
  for ( const entry of tokens ) entry.parent = scene;
  const game = {actors: [caster, ally, enemy], scenes: [scene], i18n: {format: (key, data) => `${key}:${data.area}`}};
  const fromUuid = async () => tokens[0];
  // Earthquake's save: the caster (its own ground) and the enemy fail, the ally makes it.
  const failed = id => ({ok: true, success: !["caster-token", "enemy-token"].includes(id), target: {tokenId: id}});
  const state = ends => ({source: {tokenRef: "Scene.scene-a.Token.caster-token", tokenId: "caster-token"},
    targets: tokens.map(entry => ({tokenId: entry.id})), results: {saveResolution: {results: tokens.map(entry => failed(entry.id))}},
    actionDefinition: {label: "Earthquake", save: {ability: "dexterity"}, concentration: {}, ends}});
  assert.deepEqual(await endBrokenConcentration({state: state({tags: ["curse"]})}, {fromUuid, game}), [], "no concentration key");
  // The runtime's own order: the marker the Action starts, then the break.
  await markCasterConcentration({options: {actor: caster}, state: state({concentration: true, on: "failure"})}, {game});
  assert.equal(caster.effects.length, 1, "its caster's marker");
  const ended = await endBrokenConcentration({state: state({concentration: true, on: "failure"})}, {fromUuid, game});
  assert.deepEqual(ended.sort(), ["Effect.caster-hold", "Effect.made-0"], "the caster loses the concentration it just started");
  assert.deepEqual([caster.deleted, ally.deleted, enemy.deleted], [["made-0"], [], ["caster-hold"]], "the ally saved: it keeps its own");
  assert.deepEqual(await endBrokenConcentration({state: state({concentration: true})}, {fromUuid, game}), ["Effect.ally-bless"],
    "without on, every target (the Tarrasque's)");
});

test("a new concentration ends the caster's earlier one, as it stood when declared; a follow-up of the same spell does not", async () => {
  const mark = {effects: [{id: "mark", type: "effect", concentration: true}]};
  assert.equal(startsConcentration(mark), true, "a concentration effect");
  assert.equal(startsConcentration({area: {persistence: {concentration: true}}}), true, "a lasting concentration area");
  assert.equal(startsConcentration({summon: {actorRef: "x", concentration: true}}), true, "a concentration summon");
  assert.equal(startsConcentration({...mark, metadata: {followUp: true}}), false, "Move Mark continues the spell");
  assert.equal(startsConcentration({concentration: {}}), true, "a spell its caster concentrates on, sustaining nothing automated");
  assert.equal(startsConcentration({effects: [{id: "prone", type: "condition"}]}), false);

  const caster = holder("caster", [sustained("moonbeam-marker", "token:caster-token")]);
  // A spell's effect names its casting Item.
  const enemy = holder("enemy", [sustained("bane", "uuid:Actor.caster.Item.bane"), sustained("other", "Actor.someone-else")]);
  const scene = {id: "scene-a", tokens: [{id: "caster-token", uuid: "Scene.scene-a.Token.caster-token", actorLink: true,
    actorId: "caster", actor: caster, parent: null}]};
  scene.tokens[0].parent = scene;
  const game = {actors: [caster, enemy], scenes: [scene]};
  const snapshot = sustainedEffects(caster, game).map(({effect}) => effect.uuid);
  assert.deepEqual(snapshot.sort(), ["Effect.bane", "Effect.moonbeam-marker"]);
  const documents = Object.fromEntries([caster, enemy].flatMap(parent => parent.effects.map(effect => [effect.uuid, Object.assign(effect, {parent})])));
  const ended = await endEarlierConcentration({options: {endsConcentration: [...snapshot, "Effect.gone"]}},
    {fromUuid: async uuid => documents[uuid] ?? null});
  assert.deepEqual(ended.sort(), ["Effect.bane", "Effect.moonbeam-marker"], "what it sustained, not what this Action made");
  assert.deepEqual([caster.deleted, enemy.deleted], [["moonbeam-marker"], ["bane"]]);
});

test("a new concentration ends all the old one left on every creature, though losing one status ends another beside it (Fear)", async () => {
  // As Foundry: deleting an effect that is gone throws, and the status watcher deletes Fleeing once Frightened is gone.
  const creature = id => {
    const actor = holder(id, ["frightened", "fleeing"].map(name => ({...sustained(`${id}-${name}`, "Actor.caster"), name})));
    actor.deleteEmbeddedDocuments = async (_type, ids) => {
      for ( const gone of ids ) assert.ok(actor.effects.some(effect => effect.id === gone), `${gone} does not exist`);
      actor.effects = actor.effects.filter(effect => !ids.includes(effect.id));
      if ( !actor.effects.some(effect => effect.name === "frightened") ) actor.effects = [];
    };
    for ( const effect of actor.effects ) Object.assign(effect, {parent: actor, delete: () => actor.deleteEmbeddedDocuments("ActiveEffect", [effect.id])});
    return actor;
  };
  const foes = [creature("a"), creature("b")];
  const all = foes.flatMap(foe => foe.effects);
  await endEarlierConcentration({options: {endsConcentration: all.map(effect => effect.uuid)}},
    {fromUuid: async uuid => all.find(effect => effect.uuid === uuid) ?? null});
  assert.deepEqual(foes.map(foe => foe.effects), [[], []]);
});

test("looking for what a creature sustains leaves the unlinked creatures V14 has not built, but finds an effect stored on one", async () => {
  const built = [];
  // A Token as V14 loads it: its Actor is made the first time it is asked for.
  const lazy = (id, {own=[], base=[]}={}) => {
    const token = {id, uuid: `Scene.s.Token.${id}`, actorLink: false, actorId: "goblin", isLazyDelta: true,
      _source: {delta: own.length ? {effects: own} : null}, baseActor: {effects: {size: base.length}}};
    Object.defineProperty(token, "actor", {get() {
      built.push(id);
      return {id: "goblin", uuid: `${token.uuid}.Actor.goblin`, token, effects: [...own, ...base]};
    }});
    return token;
  };
  const caster = holder("caster", []);
  const bane = sustained("bane", "token:hero");
  const tokens = [{id: "hero", uuid: "Scene.s.Token.hero", actorLink: true, actorId: "caster", actor: caster},
    lazy("plain"), lazy("cursed", {own: [bane]}), lazy("born", {base: [sustained("curse", "uuid:Actor.caster.Item.curse")]})];
  const game = {actors: [caster], scenes: [{id: "s", tokens}]};
  assert.deepEqual(sustainedEffects(caster, game).map(({effect}) => effect.uuid).sort(), ["Effect.bane", "Effect.curse"]);
  assert.deepEqual([...new Set(built)].sort(), ["born", "cursed"], "the plain one is still not built");

  // An unlinked creature is known by its own Token.
  const own = tokens[2].actor;
  built.length = 0;
  assert.deepEqual([...creatureRefs(own, game)], [own.uuid, "actor:goblin", "Scene.s.Token.cursed", "token:cursed", "token:undefined.cursed"]);
  assert.deepEqual(built, []);
});

test("a creature's controllers are read from what an unbuilt Token stores, without building it", () => {
  const lazy = (own, base) => ({isLazyDelta: true, _source: {delta: own && {system: {companion: {controllers: own}}}},
    baseActor: {system: {companion: {controllers: base}}}, get actor() { throw new Error("built"); }});
  assert.deepEqual([lazy(["Actor.a"], []), lazy(null, ["Actor.b"]), {actor: {system: {companion: {controllers: ["Actor.c"]}}}}, {actor: null}]
    .map(controllersOfToken), [["Actor.a"], ["Actor.b"], ["Actor.c"], []]);
});

/** Persistence that gives each effect made on a creature its id, its uuid and its own delete. */
function effectPort() {
  let made = 0;
  return {
    async createEmbeddedDocuments({actor, documents}) {
      const created = documents.map(data => {
        const effect = {...structuredClone(data), id: `effect-${++made}`};
        return Object.assign(effect, {uuid: `${actor.uuid}.ActiveEffect.${effect.id}`, parent: actor});
      });
      actor.effects.push(...created);
      return {ok: true, result: created};
    },
    async updateDocument({document, updates}) {
      for ( const [path, value] of Object.entries(updates) ) {
        const keys = path.split(".");
        const last = keys.pop();
        keys.reduce((node, key) => (node[key] ??= {}), document)[last] = structuredClone(value);
      }
      return {ok: true};
    }
  };
}

test("a concentration spell recast on the creature holding its effect keeps what it refreshed; an old target's effect still ends", async () => {
  // Telekinesis's shape: Restrained on a failed save and a marker on its caster, both sustained by concentration.
  const hold = {schemaVersion: 1, id: "action:hold", label: "Hold", costs: {allOf: []}, targeting: {type: "single", required: true, count: 1},
    save: {ability: "fortitude", dc: {value: 15}}, effects: [
      {id: "effect-1", type: "condition", conditionId: "restrained", saveOutcomePolicy: "failure", concentration: true},
      {id: "effect-2", type: "effect", name: "Holding", appliesTo: "source", concentration: true, ruleElements: []}]};
  assert.equal(validateActionDefinition(hold).ok, true);
  const run = async recastOn => {
    const creature = id => ({id, uuid: `Actor.${id}`, effects: [],
      async deleteEmbeddedDocuments(_type, ids) { this.effects = this.effects.filter(effect => !ids.includes(effect.id)); }});
    const [caster, a, b] = ["caster", "a", "b"].map(creature);
    const actors = {caster, a, b};
    const game = {actors: [caster, a, b], scenes: []};
    const persistencePort = effectPort();
    const cast = async (id, targetId) => {
      let state = planStagedActionResolution({id, actorSystem: {resources: {}, pools: []},
        action: {id: hold.id, uuid: "Actor.caster.Item.hold", type: "action", name: hold.label, system: {definition: hold}},
        source: {actorId: "caster"}, targets: [{id: targetId, actorId: targetId, tokenId: `token-${targetId}`, disposition: "enemy"}]}).state;
      state = answerRoll(state, {natural: 3, total: 3}).state;
      for ( const plan of state.mutationPlans.filter(entry => entry.type === "conditionEffect") ) {
        const result = await commitConditionEffectMutationPlan((plan.conditionId === "restrained") ? actors[targetId] : caster, plan, {persistencePort});
        assert.equal(result.ok, true, result.reason);
      }
    };
    await cast("resolution:first", "a");
    const held = a.effects[0];
    // What the new cast's declaration records as the caster's earlier concentration.
    const endsConcentration = sustainedEffects(caster, game).map(({effect}) => effect.uuid);
    assert.equal(endsConcentration.length, 2);
    await cast("resolution:recast", recastOn);
    const all = Object.values(actors).flatMap(actor => actor.effects);
    const ended = await endEarlierConcentration({options: {endsConcentration}, state: {id: "resolution:recast"}},
      {fromUuid: async uuid => all.find(effect => effect.uuid === uuid) ?? null});
    return {ended, held, caster, a, b, sustained: sustainedEffects(caster, game).map(({holder, effect}) => `${holder.id}:${effect.flags.wildpath.conditionEffect.conditionId}`).sort()};
  };

  const same = await run("a");
  assert.deepEqual(same.ended, [], "the Restrained and the marker it refreshed in place are its own now");
  assert.equal(same.a.effects[0], same.held, "the same Restrained, refreshed");
  assert.deepEqual(same.sustained, ["a:restrained", "caster:action:hold:effect-2"], "and its new concentration still ends them");

  const other = await run("b");
  assert.deepEqual(other.ended, [other.held.uuid], "the old target's Restrained ends");
  assert.deepEqual([other.a.effects.length, other.b.effects.length, other.caster.effects.length], [0, 1, 1]);
  assert.deepEqual(other.sustained, ["b:restrained", "caster:action:hold:effect-2"]);
});

test("an effect that replaces its giver's earlier copies (Q64): a new use ends them anywhere, not another giver's nor one refreshed", async () => {
  // Blessing of the Trickster's shape: one creature, until its Long Rest, one at a time per cleric.
  const bless = {schemaVersion: 1, id: "action:blessing", label: "Blessing", costs: {allOf: []}, targeting: {type: "single", required: true, count: 1},
    effects: [{id: "effect-1", type: "effect", name: "Blessed", restsLeft: 1, replacesEarlier: true, ruleElements: []}]};
  assert.equal(validateActionDefinition(bless).ok, true);
  const creature = id => ({id, uuid: `Actor.${id}`, documentName: "Actor", effects: [], async deleteEmbeddedDocuments(type, ids) {
    this.effects = this.effects.filter(effect => !ids.includes(effect.id));
  }});
  const actors = Object.fromEntries(["a", "b", "x", "y", "z"].map(id => [id, creature(id)]));
  const game = {actors: Object.values(actors), scenes: []};
  const persistencePort = effectPort();
  let uses = 0;
  // `cleric` blesses `target`; its afterCompleted ends what the blessing replaces (`definition`: another Action's shape).
  const give = async (cleric, target, definition=bless) => {
    const state = planStagedActionResolution({id: `resolution:${++uses}`, actorSystem: {resources: {}, pools: []},
      action: {id: definition.id, uuid: `Actor.${cleric}.Item.blessing`, type: "action", name: definition.label, system: {definition}},
      source: {actorId: cleric}, targets: [{id: target, actorId: target, tokenId: `token-${target}`, disposition: "ally"}]}).state;
    for ( const plan of state.mutationPlans.filter(entry => entry.type === "conditionEffect") ) {
      assert.equal((await commitConditionEffectMutationPlan(actors[target], plan, {persistencePort})).ok, true);
    }
    return endReplacedEffects({options: {actor: actors[cleric]}, state}, {game});
  };
  const held = () => Object.values(actors).flatMap(actor => actor.effects.map(effect => `${actor.id}:${effect.flags.wildpath.conditionEffect.sourceRef}`));

  assert.deepEqual(await give("a", "x"), [], "nothing earlier");
  assert.deepEqual(await give("b", "z"), [], "another cleric's first");
  const first = actors.x.effects[0];
  assert.deepEqual(await give("a", "y"), [first.uuid], "A's blessing on X ends once A blesses Y");
  assert.deepEqual(held().sort(), ["y:actor:a", "z:actor:b"], "B's on Z is its own");
  const onY = actors.y.effects[0];
  assert.deepEqual(await give("a", "y"), [], "blessing Y again refreshes it in place");
  assert.equal(actors.y.effects[0], onY);
  // Given where another cleric's is, it goes beside it, and that one stays once A's moves on (per caster).
  assert.deepEqual(await give("a", "z"), [onY.uuid]);
  assert.deepEqual(held().sort(), ["z:actor:a", "z:actor:b"], "beside B's, not B's taken over");
  const onZ = actors.z.effects.find(effect => effect.flags.wildpath.conditionEffect.sourceRef === "actor:a");
  assert.deepEqual(await give("a", "x"), [onZ.uuid]);
  assert.deepEqual(held().sort(), ["x:actor:a", "z:actor:b"], "Z keeps B's");
  // A use that gives none (its target saved) leaves the earlier one.
  const saved = {...bless, id: "action:blessing", save: {ability: "wits", dc: {value: 1}},
    effects: [{...bless.effects[0], saveOutcomePolicy: "failure"}]};
  const state = planStagedActionResolution({id: "resolution:saved", actorSystem: {resources: {}, pools: []},
    action: {id: saved.id, type: "action", name: saved.label, system: {definition: saved}}, source: {actorId: "a"},
    targets: [{id: "x", actorId: "x", tokenId: "token-x", disposition: "enemy"}]}).state;
  const done = answerRoll(state, {natural: 20, total: 20}).state;
  assert.equal(done.mutationPlans.some(plan => plan.type === "conditionEffect"), false, "X saved");
  assert.deepEqual(await endReplacedEffects({options: {actor: actors.a}, state: done}, {game}), []);
  assert.equal(actors.x.effects.length, 1, "X keeps A's blessing");
  // An effect without the key replaces nothing.
  const plain = {...bless, id: "action:plain", effects: [{...bless.effects[0], replacesEarlier: undefined}]};
  await give("a", "y", plain);
  await give("a", "z", plain);
  assert.equal(actors.y.effects.length, 1, "a plain effect stays on Y");
});

test("a stored cast (storedCast) is bound to the chosen spell and slot level, reaches its effect, and a new one ends the old", async () => {
  // Contingency's shape: a self effect for 10 days holding the chosen spell, a new copy on each cast that ends the old one.
  const slot = {id: "contingent-slot", type: "resource", label: "Slot", required: true, effects: [{type: "bindChoice"}],
    cost: {anyOf: [[{capability: "spell-slot.1", amount: 1}], [{capability: "spell-slot.2", amount: 1}]]},
    levelByResourceId: {"spell-slot.1": 1, "spell-slot.2": 2}};
  const contingency = {schemaVersion: 1, id: "action:contingency", label: "Contingency", costs: {allOf: []}, targeting: {type: "self"},
    configuration: [{id: "contingent", type: "select-one", label: "Spell", required: true, effects: [{type: "bindChoice"}],
      options: [{value: "cure-item", label: "Cure Wounds"}, {value: "shield-item", label: "Shield of Faith"}]}, slot],
    effects: [{id: "contingency", type: "effect", name: "Contingency", slug: "contingency", ruleElements: [],
      duration: {value: 10, units: "days"}, stack: "separate", replacesEarlier: true,
      storedCast: {action: "{{contingent}}", level: "{{contingent-slot}}"}}]};
  assert.equal(validateActionDefinition(contingency).ok, true);
  const refused = storedCast => validateActionDefinition({...contingency, effects: [{...contingency.effects[0], storedCast}]})
    .errors.some(entry => entry.path === "effects.0.storedCast");
  for ( const bad of ["cure-item", {level: 2}, {action: "", level: 2}, {action: "cure-item", level: 10}, {action: "cure-item", level: 1.5},
    {action: "cure-item", level: "2"}, {action: "cure-item"}] ) assert.equal(refused(bad), true, JSON.stringify(bad));
  assert.equal(refused({action: "cure-item", level: 0}), false, "a cantrip's level 0");

  const deletions = [];
  const caster = {id: "wizard", uuid: "Actor.wizard", documentName: "Actor", effects: [], async deleteEmbeddedDocuments(type, ids, options) {
    deletions.push(options);
    this.effects = this.effects.filter(effect => !ids.includes(effect.id));
  }};
  const game = {actors: [caster], scenes: []};
  const persistencePort = effectPort();
  let uses = 0;
  const cast = async (spell, resourceId, {commit=true}={}) => {
    const id = `resolution:${++uses}`;
    const waiting = planStagedActionResolution({id, actorSystem: {resources: {action: {value: 1, max: 1}},
      pools: [{id: "spell-slot.1", value: 1, max: 1}, {id: "spell-slot.2", value: 1, max: 1}]},
    action: {id: contingency.id, uuid: "Actor.wizard.Item.contingency", type: "action", name: "Contingency", system: {definition: contingency}},
    source: {actorId: "wizard"}, targets: [{id: "wizard", actorId: "wizard", tokenId: "token-wizard", disposition: "ally"}]});
    const {state} = resumeStagedActionResolution({state: waiting.state, response: {resolutionId: id, requestId: `request:${id}:configuration`,
      type: waiting.state.pendingRequests[0].type, value: {choices: {contingent: spell, "contingent-slot": {resourceId}}}}});
    const plans = state.mutationPlans.filter(entry => entry.type === "conditionEffect");
    assert.equal(plans.length, 1, JSON.stringify(state.errors ?? state));
    if ( !commit ) return [];
    assert.equal((await commitConditionEffectMutationPlan(caster, plans[0], {persistencePort})).ok, true);
    return endReplacedEffects({options: {actor: caster}, state}, {game});
  };
  const stored = () => caster.effects.map(effect => [effect.id, effect.flags.wildpath.conditionEffect.definition.storedCast]);

  assert.deepEqual(await cast("cure-item", "spell-slot.2"), []);
  assert.deepEqual(stored(), [["effect-1", {action: "cure-item", level: 2}]], "the Item id and the slot's level, a number");
  assert.deepEqual(caster.effects[0].duration, {value: 10, units: "days"});
  assert.equal(caster.effects[0].flags.wildpath.conditionEffect.sourceRef, "actor:wizard", "its giver, whose Item the id is");
  const first = caster.effects[0];
  assert.deepEqual(await cast("shield-item", "spell-slot.1"), [first.uuid], "the earlier one ends");
  assert.deepEqual(stored(), [["effect-2", {action: "shield-item", level: 1}]], "the new copy, with its own record and its own clock");
  assert.deepEqual(deletions, [undefined], "ended as an ending, not NOT_ENDED");
  // A cast that never committed (cancelled) gave no new copy, so it ends nothing.
  assert.deepEqual(await cast("cure-item", "spell-slot.2", {commit: false}), []);
  assert.deepEqual(await endReplacedEffects({options: {actor: caster}, state: {id: `resolution:${uses}`, actionDefinition: contingency}}, {game}), []);
  assert.deepEqual(stored(), [["effect-2", {action: "shield-item", level: 1}]]);
});

test("a concentration spell sustaining nothing automated (Fog Cloud) marks its caster for its duration", async () => {
  const created = [];
  const actor = {async createEmbeddedDocuments(type, data) { created.push({type, data}); return data; }};
  const state = {actionDefinition: {label: "Fog Cloud", concentration: {duration: {value: 1, units: "hours"}}}, source: {tokenId: "caster-token"}};
  const game = {i18n: {format: (key, data) => `${key}:${data.area}`}};
  await markCasterConcentration({options: {actor}, state}, {game});
  assert.deepEqual(created, [{type: "ActiveEffect", data: [{name: "WILDPATH.AREA.Concentrating:Fog Cloud", type: "effect", system: {},
    duration: {value: 1, units: "hours", expiry: "turnStart"}, flags: {wildpath: {concentrationMarker: true,
      conditionEffect: {concentration: {sourceRef: "token:caster-token"}}}}}]}]);
  assert.equal(await markCasterConcentration({options: {actor}, state: {actionDefinition: {label: "Bless"}, source: {tokenId: "t"}}}, {game}), null,
    "nothing for an Action without it");
  assert.equal(created.length, 1);
});

test("an effect that ends when its creature saves (Staggering Blow) ends after an Action's save on it", async () => {
  const deleted = [];
  const staggered = {id: "staggered", flags: {wildpath: {conditionEffect: {definition: {endsWhen: "saves"}}}}};
  const other = {id: "other", flags: {wildpath: {conditionEffect: {definition: {}}}}};
  const actor = {effects: [staggered, other], async deleteEmbeddedDocuments(type, ids) { deleted.push(...ids); }};
  const scene = {tokens: {get: id => (id === "orc-token" ? {actor} : null)}};
  const state = {source: {tokenRef: "Scene.s.Token.caster"}, results: {saveResolution: {results: [{ok: true, success: true, target: {tokenId: "orc-token"}}]}}};
  assert.deepEqual(await endEffectsWhenSaved({state}, {fromUuid: async () => ({parent: scene})}), ["staggered"]);
  assert.deepEqual(deleted, ["staggered"]);
});

test("an effect that ends on a save against its source (Eldritch Strike) ends only on that creature's Action, not on one it just applied", async t => {
  const deleted = [];
  const knight = {uuid: "Actor.knight", id: "knight"};
  const marked = (id, sourceRef, resolutionIds=[]) => ({id, flags: {wildpath: {conditionEffect: {sourceRef, definition: {endsWhen: "savedBySource"},
    metadata: {resolutionIds}}}}});
  const actor = {effects: [marked("mine", "Actor.knight"), marked("theirs", "Actor.other"), marked("new", "Actor.knight", ["resolution:now"])],
    async deleteEmbeddedDocuments(type, ids) { deleted.push(...ids); }};
  const scene = {tokens: {get: id => (id === "orc-token" ? {actor} : null)}};
  const state = {id: "resolution:now", source: {tokenRef: "Scene.s.Token.knight"},
    results: {saveResolution: {results: [{ok: true, success: false, target: {tokenId: "orc-token"}}]}}};
  restoreGlobals(t, "game");
  globalThis.game = {scenes: []};
  assert.deepEqual(await endEffectsWhenSaved({state}, {fromUuid: async () => ({parent: scene, actor: knight})}), ["mine"]);
  assert.deepEqual(deleted, ["mine"]);
});

test("an incapacitated ending that names conditions counts only those (Warding Bond: its caster at 0 Hit Points)", async () => {
  const caster = holder("caster");
  const ally = holder("ally", [{id: "bond", uuid: "Effect.bond", flags: {wildpath: {conditionEffect: {sourceRef: "Actor.caster",
    metadata: {endsWhen: [{when: "incapacitated", of: "source", status: ["unconscious", "dead"]}]}}}}}]);
  const game = {user: {id: "gm"}, users: {activeGM: {id: "gm"}}, actors: [caster, ally], scenes: []};
  assert.deepEqual(await endConcentrationOnIncapacitation({system: {type: "stunned"}, parent: caster}, game), []);
  assert.deepEqual(await endConcentrationOnIncapacitation({system: {type: "unconscious"}, parent: caster}, game), ["Effect.bond"]);
});
