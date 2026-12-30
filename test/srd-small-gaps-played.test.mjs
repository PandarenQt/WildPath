import {test} from "node:test";
import assert from "node:assert/strict";
import {afterCastFixture, completed, counterattackFixture, declaredRecord, lastingAreaFixture, setGlobal, syntheticRuntimeFixture, WildPathActor} from "./fixtures/action-runtime.mjs";
import {createTestRollProvider} from "../module/resolvers/roll-provider-resolver.mjs";
import {endEffectsOnTargets} from "../module/resolvers/foundry-multiplayer-runtime.mjs";
import {createFoundryAuras} from "../module/adapters/foundry-v14-auras.mjs";
import {invalidateRules} from "../module/helpers/rules-version.mjs";
import {v14SquareGrid} from "./fixtures/foundry-grids.mjs";
import {packed, srdItem} from "./fixtures/packed.mjs";

// The SRD rules of srd-small-gaps.test.mjs, played through the authority's own runs.
const ruleOf = (rules, id) => rules.find(rule => rule.id === id);
const health = actor => actor.system.resources.health.value;

test("Helm of Brilliance: its d20 is rolled with nobody within 60 feet too, and a 1 destroys it", async t => {
  const {data} = ruleOf(srdItem("helm-of-brilliance-dmg").system.ruleElements, "explosive-emanation");
  const burnt = async (radius, natural) => {
    const {automation, sourceActor, sourceToken, targetActor} = await afterCastFixture(t, {trigger: {...data, around: {...data.around, radius}}, playerTotal: natural,
      pools: ["diamond", "ruby", "fire-opal", "opal"].map((key, index) => ({id: `helm-of-brilliance-${key}`, value: index + 1, max: 40}))});
    const before = health(targetActor);
    const [state] = await automation.dispatch("damage.taken", {actor: sourceActor, token: sourceToken, tags: ["spell", "failed-save"], data: {damageTaken: {fire: true}}});
    return [state.status, state.results.itemOutcomes?.length ?? 0, state.results.damageResolution?.results.length ?? 0, before - health(targetActor)];
  };
  assert.deepEqual([await burnt(60, 1), await burnt(60, 2)], [["completed", 1, 2, 10], ["completed", 0, 0, 0]], "the two within reach");
  assert.deepEqual([await burnt(1, 1), await burnt(1, 2)], [["completed", 1, 0, 0], ["completed", 0, 0, 0]], "nobody near: its wearer is not struck");
});

test("Protection from Evil and Good: a save repeated against a Fiend's charm has Advantage, a Humanoid's or a paralysis not", async t => {
  const {ruleElements} = srdItem("protection-from-evil-and-good").system.definition.effects[0];
  const modes = async (type, status="charmed") => {
    const {sourceActor, targetActor, sourceToken, automation} = await afterCastFixture(t, {trigger: {kind: "automation", event: "turn.started"}});
    Object.assign(targetActor, {documentName: "Actor"}).system.details = {type};
    setGlobal(t, "fromUuidSync", ref => (ref === targetActor.uuid) ? targetActor : null);
    const seen = [];
    Object.assign(sourceActor, {auraOwners: () => [], getRollOutcomes: () => [], getRollModes(domains, options) {
      const found = WildPathActor.prototype.getRollModes.call(this, domains, options);
      if ( domains.includes("save") ) seen.push(...found.map(entry => entry.mode));
      return found;
    }});
    sourceActor.effects = [{id: "charm", name: "Charm", statuses: new Set([status]), flags: {wildpath: {conditionEffect: {sourceRef: `uuid:${targetActor.uuid}`,
      metadata: {repeatSave: {timing: "turnEnd", ability: "wits", dc: 30}}}}}}, {id: "ward", name: "Protected", statuses: new Set(), flags: {}, system: {ruleElements}}];
    const [state] = await automation.dispatch("turn.ended", {actor: sourceActor, token: sourceToken});
    assert.equal(state.status, "completed");
    return seen;
  };
  assert.deepEqual([await modes("fiend"), await modes("humanoid"), await modes("fiend", "paralyzed")], [["advantage"], [], []]);
});

test("Berserker Axe: another creature's damage has its bearer save or go berserk; not while unattuned", async t => {
  const {ruleElements} = srdItem("berserker-axe-dmg").system.definition.enchant.effects[0];
  const hit = async ({isSuppressed=false, total=5}={}) => {
    const axe = {id: "axe", type: "gear", name: "Axe", system: {active: true, ruleElements: []}, flags: {}, documentName: "Item"};
    axe.effects = [{id: "binding", parent: axe, disabled: false, isSuppressed, flags: {wildpath: {enchantment: {key: "berserker-axe"}}}, system: {ruleElements}}];
    const fixture = counterattackFixture(t, {holderItems: [axe], gmQueue: [{natural: total, total}, {natural: total, total}]});
    await completed(fixture, fixture.intent);
    return [fixture.gmRollRequests.length, fixture.offers.length, fixture.targetActor.effects.map(effect => effect.name)];
  };
  assert.deepEqual([await hit(), await hit({total: 20}), await hit({isSuppressed: true})], [[1, 0, ["Berserk"]], [1, 0, []], [0, 0, []]]);
});

/** A lasting area of `definition` over `fields`, set by the source at field (0, 0); the target stands on (1, 0), `far` on (5, 0). */
async function laid(t, {area, ...definition}, fields, total) {
  const fixture = lastingAreaFixture(t, {rollProviders: [createTestRollProvider({result: {natural: total, total}})]});
  fixture.sourceToken.getCenterPoint = () => ({x: 25, y: 25});
  await fixture.areas.create({options: {persistentArea: {footprint: {topology: "square", fields}, sceneId: fixture.scene.id, sourceTokenId: "source-token",
    definition: {...definition, area}}}});
  const {targetActor, far} = fixture;
  return {...fixture, healths: () => [health(targetActor), health(far)]};
}

test("Wall of Fire: a turn's end burns on its chosen side and in the wall, not on the other", async t => {
  const {definition} = srdItem("wall-of-fire-create-wall-").system;
  for ( const [side, column, expected] of [["caster", 3, [20, 30]], ["other", 3, [30, 20]], ["other", 1, [20, 30]], ["other", 0, [20, 30]]] ) {
    const chosen = structuredClone(definition);
    chosen.area.persistence.margin.side = side;
    // Its sight walls are another test's.
    delete chosen.area.persistence.blocks;
    const {scene, areas, game, targetToken, farToken, healths} = await laid(t, chosen, [0, 1, 2, 3].map(y => ({x: column, y})), 10);
    assert.equal(scene.regions.length, 2, "the wall and its hot side");
    for ( const [turn, token] of [targetToken, farToken].entries() ) await areas.onTurn("turn.ended", {combatant: {token, combat: game.combat}, context: {round: 1, turn}});
    assert.deepEqual(healths(), expected, `${side} ${column}`);
  }
});

test("Collapsing Roof: whoever crosses brings it down on everyone beneath, once, and its rubble is Difficult Terrain", async t => {
  const {definition} = srdItem("collapsing-roof-trigger-1-4").system;
  const {scene, areas, targetToken, farToken, healths} = await laid(t, definition, [{x: 4, y: 0}], 4);
  const [trap] = scene.regions;
  assert.equal(trap.visibility, 1, "hidden");
  const {area} = trap.flags.wildpath;
  await areas.apply(trap, area, farToken, "area.entered");
  assert.deepEqual([healths(), scene.regions.length], [[30, 26], 1]);
  const [rubble] = scene.regions;
  assert.ok(rubble !== trap && rubble.flags.wildpath.area.difficultTerrain && rubble.behaviors.length && (rubble.visibility !== 1), "seen, for good");
  assert.deepEqual(await areas.apply(rubble, rubble.flags.wildpath.area, targetToken, "area.entered"), []);
  await areas.apply(trap, area, targetToken, "area.entered");
  assert.deepEqual(healths(), [30, 26], "it falls once");
});

test("Befuddlement: 30 days on its creature repeats that save, and only a spell its text names ends it", async t => {
  const [given] = srdItem("befuddlement").system.definition.effects;
  const {targetActor, targetToken, automation, game} = lastingAreaFixture(t);
  const befuddled = {id: "befuddled", uuid: `${targetActor.uuid}.ActiveEffect.befuddled`, name: "Befuddled", statuses: new Set(), system: {ruleElements: given.ruleElements},
    flags: {wildpath: {conditionEffect: {metadata: {...given.metadata, tags: [...given.metadata.tags, "spell", "spell:befuddlement"]}}}},
    async update(changes) { this.flags.wildpath.elapsed = {"befuddlement-repeats": Object.values(changes)[0]}; }};
  targetActor.effects = [befuddled];
  targetActor.deleteEmbeddedDocuments = async (_type, ids) => { targetActor.effects = targetActor.effects.filter(effect => !ids.includes(effect.id)); };
  const elapse = days => automation.dispatch("time.elapsed", {actor: targetActor, token: targetToken, data: {seconds: days * 86400}});
  assert.deepEqual(await elapse(29), []);
  const [state] = await elapse(1);
  assert.equal(state.status, "completed");
  const repeated = [];
  const ports = {game, fromUuid: async () => targetToken, repeatSaves: (_actor, _token, ids) => { repeated.push(...ids); }};
  await endEffectsOnTargets({state: {...state, source: {tokenRef: targetToken.uuid}}}, ports);
  assert.deepEqual([repeated, targetActor.effects.length], [["befuddled"], 1], "asked for again, not ended");
  const cured = async prefix => {
    const {ends} = srdItem(prefix).system.definition;
    await endEffectsOnTargets({state: {actionDefinition: {targeting: {type: "single"}, ends}, targets: [{tokenId: targetToken.id}], source: {tokenRef: targetToken.uuid}}}, ports);
    return targetActor.effects.length;
  };
  assert.deepEqual([await cured("lesser-restoration"), await cured("heal-phb")], [1, 0]);
});

test("Death Glare: a failed save at 20 Hit Points or fewer takes all of them and its Temporary ones; above, or saved, not", async t => {
  const {definition} = packed("srd-creatures", "sea-hag").items.find(item => item.name === "Death Glare").system;
  const glared = async (value, total, temp=0) => {
    const fixture = syntheticRuntimeFixture(t, {...definition, costs: {allOf: []}, targeting: {type: "single", required: true, count: 1}}, {targetHealth: value});
    fixture.targetActor.system.resources.health.temp = temp;
    const sources = fixture.targetSource.resources.health;
    sources.temp = temp;
    await declaredRecord(fixture.game, fixture.intent, {rolls: [{natural: total, total}, {total: 13}]});
    const {health: left} = fixture.targetActor.system.resources;
    return [left.value, left.temp];
  };
  assert.deepEqual([await glared(20, 1), await glared(20, 1, 7), await glared(21, 1), await glared(20, 20)], [[0, 0], [0, 0], [8, 0], [20, 0]]);
});

test("Conjure Animals: Advantage on Strength saves within 5 feet of the caster's own pack, not farther nor beside another's", t => {
  const [{data: aura}] = srdItem("conjure-animals").system.definition.effects[0].ruleElements;
  const scene = {id: "scene", grid: v14SquareGrid()};
  const token = (id, column, actor={}, summon=null) => ({id, parent: scene, x: column * 100, y: 0, width: 1, height: 1, elevation: 0, disposition: 1, flags: {wildpath: summon ? {summon} : {}},
    getOccupiedGridSpaceOffsets: ({x=column * 100}={}) => [{i: 0, j: x / 100}],
    actor: {uuid: `Actor.${id}`, statuses: new Set(), system: {details: {}}, getAuras: () => [], getDependentTokens() { return [scene.tokens.find(entry => entry.id === id)]; }, ...actor}});
  const druid = token("druid", 0, {getAuras: () => [aura]});
  setGlobal(t, "fromUuidSync", ref => scene.tokens.map(entry => entry.actor).find(actor => actor.uuid === ref) ?? null);
  const near = (column, casterUuid="Actor.druid", type="nature-spirit") => {
    scene.tokens = [druid, token("pack", column, {system: {details: {type}}}, {casterUuid})];
    invalidateRules();
    return createFoundryAuras().ownersFor(druid.actor).flatMap(owner => owner.ruleElements.map(rule => rule.id));
  };
  assert.deepEqual([near(1), near(2), near(1, "Actor.other"), near(1, "Actor.druid", "beast")], [["beside-the-pack-saves"], [], [], []]);
});
