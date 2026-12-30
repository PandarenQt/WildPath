import {test} from "node:test";
import assert from "node:assert/strict";
import {ECONOMY_CAPABILITIES} from "../module/helpers/action-economy.mjs";
import {RESOLUTION_STATE_STATUS, validateResolutionStateSerializable} from "../module/helpers/resolution-state.mjs";
import {createActionResolutionState, planStagedActionResolution} from "../module/resolvers/action-pipeline-resolver.mjs";
import {withFoundryActorSystem} from "./fixtures/foundry-actor-system.mjs";
import {packed, srdItem} from "./fixtures/packed.mjs";
import {hookGame, runtimeHooks} from "./fixtures/runtime-hooks.mjs";
import {isPlainSerializableData, sanitizeActionIntentPayload} from "../module/helpers/multiplayer-authority.mjs";
import {createTestDocumentPersistenceAdapter} from "./fixtures/test-persistence-adapter.mjs";
import {createPhysicalDiceProvider, createTestRollProvider} from "../module/resolvers/roll-provider-resolver.mjs";
import {
  areaCovers, areaExpired, areaFields, areaTicks, createFoundryPersistentAreas, DERIVED_AREA_COLORS, isLaid, OBJECT_IMG, objectActorData,
  sectionTokenPlacement, spellAreasWithin
} from "../module/adapters/foundry-v14-persistent-areas.mjs";
import {automationTriggers} from "../module/adapters/foundry-v14-automation-dispatcher.mjs";
import {createFoundryDying} from "../module/adapters/foundry-v14-dying.mjs";
import {createFoundryRemoved} from "../module/adapters/foundry-v14-removed.mjs";
import {ACTION_DEFINITION_CODES, validateActionDefinition, validateCarriedArea} from "../module/helpers/action-definitions.mjs";
import {damageProfileFromRuleElements, OBJECT_RULE, unaffectingRule} from "../module/helpers/rule-elements.mjs";
import {rollFormulaForRequest} from "../module/helpers/rolls.mjs";
import {
  actionCompletedEvent, actionCover, buildFoundryActionUseIntent, conditionsFrom, foundryActionIntentToStagedOptions, endConcentrationOnIncapacitation
} from "../module/resolvers/foundry-multiplayer-runtime.mjs";
import {withCarrier} from "../module/helpers/effect-sources.mjs";
import {createFoundryV14TacticalGridAdapter} from "../module/adapters/foundry-v14-tactical-grid-adapter.mjs";
import {
  fakeTokenDocument, runtimeStatistic, fakeActor, actorSystem, targetActorSystem, setGlobal, runtimeClients, actionItem, meleeStrikeDefinition,
  syntheticRuntimeFixture, fortitudeBlast, settled, counterattackFixture, packCreatureItem, areaFixture, SPELL_A_IMMUNITY, declaredRecord,
  BURNING, lastingAreaFixture, walled, triggerFeature
} from "./fixtures/action-runtime.mjs";
import {coverBetween, foundrySightCollision} from "../module/adapters/foundry-v14-cover.mjs";
import {wallsBlock} from "../module/adapters/foundry-v14-walls.mjs";
import {withFloors} from "./fixtures/foundry-grids.mjs";

test("an area Action hits the creatures in its fields, recomputed by the authority from the placement clicks", async t => {
  const {sourceActor, targetActor, far, farToken, game, intent} = areaFixture(t);
  // The click lands in field (2,0): the burst covers (1..3, -1..1) - the target at (1,0), not the caster at
  // (0,0) or the bystander at (5,0). The forged client target list is ignored.
  const placed = {...intent, area: {points: [{x: 125, y: 25}]},
    targetRefs: [{actorRef: far.uuid, tokenId: farToken.id, sceneId: "scene-models"}]};
  const persistencePort = createTestDocumentPersistenceAdapter();
  const {gm, player} = runtimeClients({game, persistencePort});
  const declared = await player.declareActionIntent(placed);
  assert.equal(declared.ok, true, JSON.stringify(declared));
  const record = gm.getRecord(declared.resolutionId);
  assert.ok(record, JSON.stringify(gm.errors).slice(0, 1500));
  assert.equal(record.state.status, RESOLUTION_STATE_STATUS.COMPLETED, JSON.stringify(record.state.errors));
  assert.deepEqual(record.options.targets.map(target => target.tokenId), ["target-token"]);
  assert.equal(targetActor.system.resources.health.value, 24);
  assert.equal(far.system.resources.health.value, 30, "the bystander outside the burst is untouched");
  assert.equal(sourceActor.system.resources.action.value, 0);
});

test("a floor between Scene Levels keeps a Fireball on its own side: from below, from above, and aimed where one stands above another", async t => {
  // Fields are 50 px: the caster on (0,0), the target on (1,0) at ground level, the other on (5,0) or `farAt` 10 ft up.
  const caught = async (floors, {casterAt=0, targetAt=0, farAt=5, x=125, height=null}={}) => {
    const {game, intent, scene, sourceToken, targetToken, farToken} = areaFixture(t, {size: 20, height});
    if ( floors ) withFloors(scene, floors);
    Object.assign(sourceToken, {elevation: casterAt, level: casterAt ? "upper" : "ground"});
    Object.assign(targetToken, {elevation: targetAt, level: "ground"});
    Object.assign(farToken, {elevation: 10, level: "upper", x: farAt * 50, getOccupiedGridSpaceOffsets: () => [{i: farAt, j: 0}]});
    const resolved = await foundryActionIntentToStagedOptions({intent: {...intent, area: {points: [{x, y: 25}]}}, senderUserId: "player-a", game});
    assert.equal(resolved.ok, true, resolved.reason);
    return resolved.options.targets.map(target => target.tokenId.split("-")[0]).sort();
  };
  const floor = [{elevation: 10, levels: ["upper"]}];
  assert.deepEqual(await caught(null), ["far", "source", "target"], "no floor: as before");
  assert.deepEqual(await caught(floor), ["source", "target"], "cast below it");
  assert.deepEqual(await caught(floor, {casterAt: 10}), ["far", "source"], "cast above it, on an empty square");
  assert.deepEqual(await caught([{...floor[0], hole: px => (px > 150) && (px < 300)}]), ["far", "source", "target"], "through a hole");
  assert.deepEqual(await caught(floor, {farAt: 1, x: 75}), ["source", "target"], "aimed below at a square someone stands above");
  assert.deepEqual(await caught(floor, {casterAt: 10, farAt: 1, x: 75}), ["far", "source"], "and from above");
  assert.deepEqual(await caught([{elevation: 0}, ...floor], {casterAt: -10}), ["source"], "cast in a cellar, its ceiling the ground floor");
  assert.deepEqual(await caught(floor, {casterAt: 10, height: {value: 0, unit: "ft"}}), ["far", "source"], "a circle lies on the caster's floor");
  assert.deepEqual(await caught([{elevation: 10, levels: ["ground"]}], {casterAt: 10}), ["far", "source"], "a floor drawn on the lower Level");
  // A gallery round an open hall: its gap is over the caster's side, the target one square in under it.
  const gallery = [{elevation: 10, hole: px => px < 50}];
  assert.deepEqual(await caught(gallery, {casterAt: 10, x: 75}), ["source", "target"], "aimed at one seen under a gallery");
  assert.deepEqual(await caught(gallery, {casterAt: 10, x: 75, height: {value: 0, unit: "ft"}}), ["target"], "a circle on its ground");
  assert.deepEqual(await caught([{elevation: 0, hole: px => px < 50}], {targetAt: -10, x: 75}), ["source", "target"], "and beside a trapdoor");
});

test("a cone aimed down at a creature seen under a gallery tilts to it", async t => {
  const {game, intent, scene, sourceToken, farToken} = areaFixture(t, {shape: "cone", size: 20, self: true});
  withFloors(scene, [{elevation: 20, hole: px => px < 150}]);
  Object.assign(sourceToken, {elevation: 20, level: "upper"});
  Object.assign(farToken, {elevation: 0, level: "ground", x: 150, getOccupiedGridSpaceOffsets: () => [{i: 3, j: 0}]});
  const resolved = await foundryActionIntentToStagedOptions({intent: {...intent, area: {points: [{x: 50, y: 0}, {x: 175, y: 25}]}},
    senderUserId: "player-a", game});
  assert.equal(resolved.ok, true, resolved.reason);
  assert.deepEqual(resolved.options.targets.map(target => target.tokenId), ["far-token"]);
});

test("an attack through a floor is refused as Total Cover; with a hole over its target it is not", async t => {
  const attack = async floors => {
    const {game, intent, scene, sourceToken, targetToken} = syntheticRuntimeFixture(t, {...meleeStrikeDefinition(),
      range: {type: "ranged", normal: {value: 60, unit: "ft"}}});
    withFloors(scene, floors);
    Object.assign(sourceToken, {elevation: 0, level: "ground"});
    Object.assign(targetToken, {elevation: 10, level: "upper"});
    return foundryActionIntentToStagedOptions({intent, senderUserId: "player-a", game});
  };
  const refused = await attack([{elevation: 10}]);
  assert.deepEqual([refused.ok, /TotalRefused/.test(refused.reason)], [false, true], refused.reason);
  assert.equal((await attack([{elevation: 10, hole: () => true}])).ok, true);
});

test("a circle on the ground (a radial area of height 0) leaves out a creature flying above it, as a Sphere would not", async t => {
  // A 30-ft radius at field (2,0) covers the caster, the target and the bystander across; the target flies 30 ft up.
  const caught = async (height, point = {x: 125, y: 25}) => {
    const {game, intent, targetToken} = areaFixture(t, {size: 30, height});
    targetToken.elevation = 30;
    const resolved = await foundryActionIntentToStagedOptions({intent: {...intent, area: {points: [point]}},
      senderUserId: "player-a", game});
    assert.equal(resolved.ok, true, resolved.reason);
    return resolved.options.targets.map(target => target.tokenId);
  };
  const circle = await caught({value: 0, unit: "ft"});
  assert.equal(circle.includes("target-token"), false, "Earthquake: only creatures on the ground");
  assert.ok(circle.includes("far-token"), "the creature on the ground is in it");
  assert.ok((await caught(null)).includes("target-token"), "a Sphere of 30 ft reaches it");
  // Aimed at the flyer's own field it still lies on the ground: it does not rise to the flyer and miss the ground.
  const aimed = await caught({value: 0, unit: "ft"}, {x: 75, y: 25});
  assert.deepEqual([aimed.includes("target-token"), aimed.includes("far-token")], [false, true], "aimed at the flyer");
});

test("a Cube (2024) is a block of fields: centered where it is cast, or against its caster's edge toward the click", async t => {
  // The caster stands on field (0,0), the target on (1,0) and a bystander on (5,0); fields are 50 px.
  const caught = async (options, point) => {
    const {game, intent} = areaFixture(t, {shape: "cube", ...options});
    const resolved = await foundryActionIntentToStagedOptions({intent: {...intent, area: {points: [point]}}, senderUserId: "player-a", game});
    assert.equal(resolved.ok, true, resolved.reason);
    return resolved.options.targets.map(target => target.tokenId);
  };
  // An even Cube has no center field: it is centered on the grid corner clicked (live QA round 1).
  assert.deepEqual(await caught({size: 10}, {x: 100, y: 0}), ["target-token"], "a 10-ft Cube on the corner past the target: two fields across");
  assert.deepEqual(await caught({size: 10}, {x: 300, y: 0}), ["far-token"], "and on the bystander's far corner");
  assert.deepEqual(await caught({size: 15, self: true}, {x: 175, y: 25}), ["target-token"],
    "a 15-ft Cube originating from the caster lies against its edge, toward the click, and leaves the caster out");
  // A "self" range limits where the area goes, not whom it covers: the target 5 ft away is hit.
  const fixture = areaFixture(t, {shape: "cube", size: 15, self: true});
  const resolved = await foundryActionIntentToStagedOptions({intent: {...fixture.intent, area: {points: [{x: 175, y: 25}]}},
    senderUserId: "player-a", game: fixture.game});
  const planned = planStagedActionResolution(resolved.options);
  assert.equal(planned.state.status, "ready-to-commit", JSON.stringify(planned.state.errors ?? planned.state.trace?.at(-1)));
  assert.deepEqual(planned.state.input.context.areaPoints, [{x: 175, y: 25}], "its placement, which action.declared reports (toArea)");
  const {game, intent} = areaFixture(t, {shape: "cube", size: 10, range: 5});
  const far = await foundryActionIntentToStagedOptions({intent: {...intent, area: {points: [{x: 300, y: 0}]}}, senderUserId: "player-a", game});
  assert.deepEqual([far.ok, far.reason], [false, "That point is out of range."]);
});

test("a wall starts within range and runs toward the second click for its length, catching whoever is in it", async t => {
  const {game, intent} = areaFixture(t, {shape: "wall", size: 25});
  const wall = await foundryActionIntentToStagedOptions({intent: {...intent, area: {points: [{x: 75, y: 25}, {x: 125, y: 25}]}},
    senderUserId: "player-a", game});
  assert.equal(wall.ok, true, wall.reason);
  assert.deepEqual(wall.options.targets.map(target => target.tokenId), ["target-token", "far-token"], "25 ft: five fields from the target on");
  const half = await foundryActionIntentToStagedOptions({intent: {...intent, area: {points: [{x: 75, y: 25}]}}, senderUserId: "player-a", game});
  assert.deepEqual([half.ok, half.reason], [false, "Choose the area's direction."]);
});

test("an area placed out of range, or not placed at all, is refused by the authority", async t => {
  const {game, intent} = areaFixture(t, {range: 5});
  const far = await foundryActionIntentToStagedOptions({intent: {...intent, area: {points: [{x: 125, y: 25}]}},
    senderUserId: "player-a", game});
  assert.deepEqual([far.ok, far.reason], [false, "That point is out of range."]);
  const unplaced = await foundryActionIntentToStagedOptions({intent, senderUserId: "player-a", game});
  assert.deepEqual([unplaced.ok, unplaced.reason], [false, "Choose where the area starts."]);
  assert.deepEqual(sanitizeActionIntentPayload({area: {points: [{x: 1, y: 2}, {x: "3", y: 4}, {x: 5, y: 6}],
    footprint: "forged"}}).area, {points: [{x: 1, y: 2}, {x: 3, y: 4}]}, "at most two finite points travel");
  assert.deepEqual(sanitizeActionIntentPayload({area: {points: [{x: "SECRET", y: 1}]}}).area, {points: []});
});

test("Unaffected: an area passing over a creature immune to its spell leaves it out; the others take its damage", async t => {
  const {sourceActor, targetActor, far, game, intent} = areaFixture(t, {shape: "wall", size: 25, tags: ["spell", "spell:spell-a"]});
  targetActor.effects = [SPELL_A_IMMUNITY];
  const record = await declaredRecord(game, {...intent, area: {points: [{x: 75, y: 25}, {x: 125, y: 25}]}});
  assert.deepEqual(record.options.targets.map(target => target.tokenId), ["far-token"], "left out of the area's targets");
  assert.equal(targetActor.system.resources.health.value, 30, "untouched");
  assert.equal(far.system.resources.health.value, 24);
  assert.equal(sourceActor.system.resources.action.value, 0);
});

test("a wand cast with more of its charges commits them all: 3 for a level 5 Lightning Bolt's dice", async t => {
  const {costs, configuration, damage} = srdItem("wand-of-lightning-bolts-lightning-bolt-174ppau1y1x0li00.json").system.definition;
  const {sourceActor, targetActor, game, intent} = syntheticRuntimeFixture(t, {schemaVersion: 1, id: "action:wand", label: "Wand", tags: ["spell"], costs, configuration, damage,
    range: {type: "ranged", normal: {value: 60, unit: "ft"}}, targeting: {type: "single", required: true, count: 1}, save: {ability: "agility", dc: {value: 30}}});
  sourceActor.system.pools = [{id: "wand-of-lightning-bolts", value: 5, max: 7}];
  const record = await declaredRecord(game, {...intent, configuration: {choices: {"spell-slot": "level-5"}}}, {rolls: [{natural: 1, total: 1}, {total: 12}]});
  assert.equal(record.state.status, RESOLUTION_STATE_STATUS.COMPLETED, JSON.stringify(record.state.errors).slice(0, 800));
  assert.deepEqual([sourceActor.system.pools[0].value, sourceActor.system.resources.action.value, record.state.configuration.castingLevel,
    record.state.configuration.effectiveDefinition.damage[0].expression.number], [2, 0, 5, 10]);
  assert.ok(targetActor.system.resources.health.value < 20);
});

test("Unaffected: a spell aimed at a creature immune to it is cast, its slot spent, and does nothing to it", async t => {
  const spell = tag => ({schemaVersion: 1, id: "action:spell-a", label: "Spell A", tags: ["spell", tag],
    costs: {allOf: [{capability: ECONOMY_CAPABILITIES.ACTION, amount: 1}, {capability: "spell-slot.1", amount: 1}]},
    range: {type: "ranged", normal: {value: 120, unit: "ft"}}, targeting: {type: "single", required: true, count: 1},
    save: {ability: "agility", dc: {value: 30}},
    damage: [{id: "bolt", expression: {type: "constant", value: 6}, damageType: "force", provenance: "spell-base"}]});
  const cast = async tag => {
    const fixture = syntheticRuntimeFixture(t, spell(tag));
    fixture.sourceActor.system.pools = [{id: "spell-slot.1", value: 1, max: 1}];
    fixture.targetActor.effects = [SPELL_A_IMMUNITY];
    return {...fixture, record: await declaredRecord(fixture.game, fixture.intent)};
  };
  const immune = await cast("spell:spell-a");
  assert.equal(immune.targetActor.system.resources.health.value, 20, "no damage");
  assert.equal(immune.sourceActor.system.pools[0].value, 0, "its slot is spent");
  assert.equal(immune.sourceActor.system.resources.action.value, 0, "and its Action");
  assert.equal(immune.record.state.results.saveResolution ?? null, null, "no save is asked of it");
  assert.deepEqual(immune.record.posts.map(post => post.result.outcomes.unaffected?.map(target => target.tokenId)), [["target-token"]],
    "its card names it");
  assert.deepEqual(immune.record.state.results.targetResolution.targetContexts.map(context => [context.excluded, context.unaffected]),
    [[true, true]]);
  const other = await cast("spell:spell-b");
  assert.equal(other.targetActor.system.resources.health.value, 14, "a spell it is not immune to affects it");
  assert.equal(other.record.state.results.saveResolution.results.length, 1, "and asks its save");
  assert.equal(other.record.options.context.unaffected, undefined);
});

test("Unaffected's reflect: a spell aimed at a reflecting creature is turned on its caster when the creature's d6 shows a 6 (Reflective Carapace)", async t => {
  const reflecting = reflect => ({name: "Reflective Carapace", disabled: false, isSuppressed: false, system: {ruleElements: [{schemaVersion: 1,
    id: "reflective-carapace", type: "Unaffected", data: {actions: {tagsAny: ["spell:spell-a"]}, ...(reflect ? {reflect} : {})}}]}});
  const cast = async ({reflect, rolls=[], definition}) => {
    const fixture = syntheticRuntimeFixture(t, definition);
    Object.assign(fixture.sourceActor.system, {resources: {...fixture.sourceActor.system.resources, health: {value: 20, max: 20}},
      defenses: {ac: {value: 12}}});
    fixture.targetActor.effects = [reflecting(reflect)];
    return {...fixture, record: await declaredRecord(fixture.game, fixture.intent, {rolls})};
  };
  const saveSpell = {schemaVersion: 1, id: "action:spell-a", label: "Spell A", tags: ["spell", "spell:spell-a"],
    costs: {allOf: [{capability: ECONOMY_CAPABILITIES.ACTION, amount: 1}]},
    range: {type: "ranged", normal: {value: 120, unit: "ft"}}, targeting: {type: "single", required: true, count: 1},
    save: {ability: "agility", dc: {value: 30}},
    damage: [{id: "bolt", expression: {type: "constant", value: 6}, damageType: "force", provenance: "spell-base"}]};
  const D6 = {formula: "1d6", atLeast: 6};
  const six = await cast({reflect: D6, rolls: [{total: 6}], definition: structuredClone(saveSpell)});
  assert.equal(six.targetActor.system.resources.health.value, 20, "the creature is untouched");
  assert.equal(six.sourceActor.system.resources.health.value, 14, "its caster fails its own save and takes the damage");
  assert.deepEqual(six.record.state.results.saveResolution.results
    .filter(result => result.code !== "TARGET_SKIPPED").map(result => result.target.tokenId), ["source-token"],
    "only the caster saves, against its own DC");
  assert.deepEqual(six.record.state.rollResults.filter(entry => entry.requestId.endsWith(":reflect:target-token"))
    .map(entry => [entry.rollRequest.chooser, entry.rollResult.total]), [["target-controller", 6]], "the creature's controller rolls the d6");
  assert.deepEqual(six.record.posts.map(post => post.result.outcomes.unaffected?.map(target => target.tokenId)), [["target-token"]],
    "its card names the creature Unaffected");
  const five = await cast({reflect: D6, rolls: [{total: 5}], definition: structuredClone(saveSpell)});
  assert.equal(five.sourceActor.system.resources.health.value, 20, "on a 5 the caster is untouched");
  assert.equal(five.targetActor.system.resources.health.value, 20, "and so is the creature");
  assert.deepEqual(five.record.state.results.targetResolution.targetContexts.map(context => context.target.target.tokenId), ["target-token"],
    "the caster was never its target");
  const always = await cast({reflect: {}, definition: structuredClone(saveSpell)});
  assert.equal(always.sourceActor.system.resources.health.value, 14, "reflect {} always turns it");
  const plain = await cast({definition: structuredClone(saveSpell)});
  assert.equal(plain.sourceActor.system.resources.health.value, 20, "without reflect nothing turns");
  assert.deepEqual(plain.record.options.context.reflected, undefined);
  // A spell attack: one roll, judged against the caster's own AC.
  const attack = {...structuredClone(saveSpell), save: undefined, attack: {type: "ranged", statistic: "attack.weapon"}};
  delete attack.save;
  const hit = await cast({reflect: D6, rolls: [{total: 6}, {natural: 9, total: 13}], definition: structuredClone(attack)});
  assert.equal(hit.sourceActor.system.resources.health.value, 14, "13 hits its caster's AC 12, not the creature's 14");
  assert.equal(hit.targetActor.system.resources.health.value, 20);
  const miss = await cast({reflect: D6, rolls: [{total: 6}, {natural: 7, total: 11}], definition: structuredClone(attack)});
  assert.equal(miss.sourceActor.system.resources.health.value, 20, "11 misses it");
  // Three darts at it, all turned: no prompt to share them with the caster, who takes all three.
  const darts = {...structuredClone(saveSpell), targeting: {type: "single", required: true, count: 3, repeatable: true},
    damage: [{id: "dart", expression: {type: "constant", value: 2}, damageType: "force", provenance: "spell-base"}]};
  delete darts.save;
  const missiles = await cast({reflect: D6, rolls: [{total: 6}], definition: structuredClone(darts)});
  assert.equal(missiles.sourceActor.system.resources.health.value, 14, "every dart turns on its caster");
  assert.equal(missiles.targetActor.system.resources.health.value, 20);
  assert.deepEqual(missiles.record.state.results.targetResolution.targetContexts.filter(context => !context.excluded)
    .map(context => [context.target.target.tokenId, context.instances]), [["source-token", 3]]);
});

test("the SRD Wand of Magic Missiles at one creature sends it all three darts, and its card says so (live QA round 1)", async t => {
  const wand = srdItem("wand-of-magic-missiles-magic-missile-62jm8s17zi2s6000.json").system.definition;
  // Its charge cost and the choice of more left out (no wand pool on this fixture), and each dart a fixed 2, so three are 6.
  const definition = {...wand, configuration: [], costs: {allOf: [{capability: ECONOMY_CAPABILITIES.ACTION, amount: 1}]},
    damage: [{...wand.damage[0], expression: {type: "constant", value: 2}}]};
  const fixture = syntheticRuntimeFixture(t, definition);
  const record = await declaredRecord(fixture.game, fixture.intent, {rolls: []});
  assert.equal(record.state.status, RESOLUTION_STATE_STATUS.COMPLETED, JSON.stringify(record.state.errors));
  assert.equal(fixture.targetActor.system.resources.health.value, 14, "three darts of 2, not one");
  assert.deepEqual(record.posts.map(post => post.result.outcomes.shares?.map(entry => [entry.target.tokenId, entry.count])),
    [[["target-token", 3]]], "its card shows the creature's three darts");
  // Shared as they were aimed: the shares cross to the authority with its targets.
  assert.deepEqual(sanitizeActionIntentPayload({targetRefs: [{tokenId: "a", count: 2, shares: "x"}]}).targetRefs, [{tokenId: "a", count: 2}]);
  assert.deepEqual(record.options.targeting.shares, undefined);
  const aimed = syntheticRuntimeFixture(t, structuredClone(definition));
  aimed.intent.targetRefs = aimed.intent.targetRefs.map(ref => ({...ref, count: 3}));
  const shared = await declaredRecord(aimed.game, aimed.intent, {rolls: []});
  assert.deepEqual(shared.options.targeting.shares, {"target-token": 3});
  assert.equal(shared.state.input.targeting.decisions?.length ?? 0, 1, "used as its user's own decision");
});

test("Unaffected's reflect: a caster Unaffected by its own reflected spell is untouched by it", async t => {
  const rule = (id, data) => ({name: id, disabled: false, isSuppressed: false, system: {ruleElements: [{schemaVersion: 1, id,
    type: "Unaffected", data: {actions: {tagsAny: ["spell:spell-a"]}, ...data}}]}});
  const fixture = syntheticRuntimeFixture(t, {schemaVersion: 1, id: "action:spell-a", label: "Spell A", tags: ["spell", "spell:spell-a"],
    costs: {allOf: [{capability: ECONOMY_CAPABILITIES.ACTION, amount: 1}]},
    range: {type: "ranged", normal: {value: 120, unit: "ft"}}, targeting: {type: "single", required: true, count: 1},
    damage: [{id: "bolt", expression: {type: "constant", value: 6}, damageType: "force", provenance: "spell-base"}]});
  Object.assign(fixture.sourceActor.system, {resources: {...fixture.sourceActor.system.resources, health: {value: 20, max: 20}}});
  fixture.targetActor.effects = [rule("reflective-carapace", {reflect: {}})];
  // Its own rule reflects too, but a reflected spell is not sent back again.
  fixture.sourceActor.effects = [rule("immune", {reflect: {}})];
  const record = await declaredRecord(fixture.game, fixture.intent);
  assert.equal(fixture.sourceActor.system.resources.health.value, 20, "its own Unaffected keeps it out");
  assert.equal(fixture.targetActor.system.resources.health.value, 20);
  assert.equal(record.options.context.reflected.length, 1, "reflected once, not back again");
  assert.deepEqual(record.options.context.unaffected.map(target => target.tokenId), ["target-token", "source-token"]);
});

test("an area's bars.unaffected leave a creature inside untouched by a spell from outside below the ward's level, at its cast level (Globe of Invulnerability)", async t => {
  const {discoverActionConfigurationChoices} = await import("../module/helpers/action-configuration.mjs");
  const spell = {schemaVersion: 1, id: "action:spell-a", label: "Spell A", tags: ["spell"], metadata: {spellLevel: 1},
    costs: {allOf: [{capability: ECONOMY_CAPABILITIES.ACTION, amount: 1}]},
    range: {type: "ranged", normal: {value: 120, unit: "ft"}}, targeting: {type: "single", required: true, count: 1},
    save: {ability: "agility", dc: {value: 30}},
    damage: [{id: "bolt", expression: {type: "constant", value: 6}, damageType: "force", provenance: "spell-base"}],
    configuration: [{id: "spell-slot", type: "resource", label: "Spell slot", required: true,
      cost: {anyOf: [[{capability: "spell-slot.1", amount: 1}], [{capability: "spell-slot.7", amount: 1}]]},
      levelByResourceId: {"spell-slot.1": 1, "spell-slot.7": 7}, effects: []}]};
  // A 7th-level Globe over the target's square, its caster the target: spells below level 7 from outside leave it untouched.
  const globe = unaffected => [{id: "globe", flags: {wildpath: {area: {schemaVersion: 1, label: "Globe", topology: "square",
    fields: [{x: 1, y: 0}], shape: "radial", size: 5, attached: false, band: {bottom: null, top: null}, tags: ["spell"],
    sourceTokenId: "target-token", sourceActorRef: "Scene.scene-models.Token.target-token.Actor.target-model",
    persistence: {oncePerTurn: true, concentration: false, duration: null, triggers: [], bars: {moves: [], way: "in", unaffected}}}}}}];
  const BELOW_7 = {all: [{tagsAny: ["spell"]}, {not: {atLeast: {path: "castLevel", value: 7}}}]};
  const cast = async (slot, unaffected=BELOW_7) => {
    const fixture = syntheticRuntimeFixture(t, structuredClone(spell));
    fixture.scene.tokens.get = id => fixture.scene.tokens.find(token => token.id === id);
    fixture.scene.regions = globe(unaffected);
    fixture.sourceActor.system.pools = [{id: "spell-slot.1", value: 1, max: 1}, {id: "spell-slot.7", value: 1, max: 1}];
    const option = discoverActionConfigurationChoices({definition: spell, actorSystem: fixture.sourceActor.system}).requests[0].options
      .find(entry => entry.resources[0]?.resourceId === slot);
    const intent = {...fixture.intent, configuration: {choices: {"spell-slot": {paymentOptionId: option.paymentOptionId}}}};
    return {...fixture, record: await declaredRecord(fixture.game, intent)};
  };
  const low = await cast("spell-slot.1");
  assert.equal(low.targetActor.system.resources.health.value, 20, "no damage");
  assert.equal(low.sourceActor.system.pools[0].value, 0, "its slot is spent");
  assert.equal(low.record.state.results.saveResolution ?? null, null, "no save is asked of it");
  assert.deepEqual(low.record.posts.map(post => post.result.outcomes.unaffected?.map(target => target.tokenId)), [["target-token"]],
    "its card names it");
  const high = await cast("spell-slot.7");
  assert.equal(high.targetActor.system.resources.health.value, 14, "cast with a 7th-level slot, it lands");
  const open = await cast("spell-slot.1", {tagsAny: ["school:abjuration"]});
  assert.equal(open.targetActor.system.resources.health.value, 14, "a ward its predicate does not name");
});

test("an Action's healing paid with Hit Point Dice reads its creature's Hit Die outcomes (context.hitDie, set on the authority)", async t => {
  const heal = async outcomes => {
    const fixture = syntheticRuntimeFixture(t, {schemaVersion: 1, id: "action:vigor", label: "Vigor",
      costs: {allOf: [{capability: ECONOMY_CAPABILITIES.ACTION, amount: 1}]}, range: {type: "reach", distance: {value: 5, unit: "ft"}},
      targeting: {type: "single", required: true, count: 1},
      healing: [{id: "dice", healingType: "healing", metadata: {hitDie: {count: 1}}, expression: {type: "dice", number: 1, faces: 8}}]},
    {targetHealth: 10});
    if (outcomes) fixture.sourceActor.hitDieOutcomes = () => outcomes;
    const record = await declaredRecord(fixture.game, fixture.intent);
    return [record.options.context.hitDie, fixture.targetActor.system.resources.health.value];
  };
  assert.deepEqual(await heal(null), [undefined, 11], "no outcomes: rolled 1, nothing in its context");
  assert.deepEqual(await heal({maximum: false, factor: 1}), [undefined, 11], "outcomes that change nothing are left out");
  assert.deepEqual(await heal({maximum: true, factor: 1}), [{maximum: true, factor: 1}, 18], "1d8 unrolled: 8");
  assert.deepEqual(await heal({maximum: false, factor: 2}), [{maximum: false, factor: 2}, 12], "rolled 1, doubled");
});

test("Unaffected after saving: a success's immunity leaves its creature out of the same Action, not an attack of its id", async t => {
  // A converted "Success: The target is immune to this ghost's Horrifying Visage for 24 hours" (saveImmunity).
  const immunity = {id: "effect-2", type: "effect", name: "Visage: immune", saveOutcomePolicy: "success", duration: {value: 24, units: "hours"},
    ruleElements: [{schemaVersion: 1, id: "immune", type: "Unaffected", data: {actions: {tagsAny: ["id:action:visage"], notTagsAny: ["attack"]}}}]};
  const visage = {schemaVersion: 1, id: "action:visage", label: "Visage", costs: {allOf: [{capability: ECONOMY_CAPABILITIES.ACTION, amount: 1}]},
    range: {type: "ranged", normal: {value: 60, unit: "ft"}}, targeting: {type: "single", required: true, count: 1},
    save: {ability: "agility", dc: {value: 1}}, damage: [{id: "fright", expression: {type: "constant", value: 6}, damageType: "psychic",
      provenance: "feature-base"}], effects: [immunity]};
  const fixture = syntheticRuntimeFixture(t, visage);
  await declaredRecord(fixture.game, fixture.intent);
  assert.deepEqual([...fixture.targetActor.effects].map(effect => effect.name), ["Visage: immune"], "its save succeeded");
  assert.equal(fixture.targetActor.system.resources.health.value, 14, "it still took the damage");
  fixture.sourceActor.system.resources.action.value = 1;
  const again = await declaredRecord(fixture.game, fixture.intent);
  assert.equal(fixture.targetActor.system.resources.health.value, 14, "untouched the second time");
  assert.deepEqual(again.posts.map(post => post.result.outcomes.unaffected?.map(target => target.tokenId)), [["target-token"]],
    "its card names it Unaffected");
  assert.equal(fixture.targetActor.unaffectingRule({...meleeStrikeDefinition(), id: "action:visage"}), null,
    "an attack of the same id still reaches it (a lycanthrope's Bite)");
});

test("the resolution card shows the effect and condition an Action gave its target as chips (live round 10)", async t => {
  // Live: a custom effect landed on a failed save, but its card had no "+ name" chip: the published effect named the
  // plan's target context, which the card could not match to its target.
  const sway = {schemaVersion: 1, id: "action:sway", label: "Sway", costs: {allOf: [{capability: ECONOMY_CAPABILITIES.ACTION, amount: 1}]},
    range: {type: "ranged", normal: {value: 60, unit: "ft"}}, targeting: {type: "single", required: true, count: 1},
    save: {ability: "agility", dc: {value: 30}}, effects: [{id: "effect-1", type: "effect", name: "Swayed", ruleElements: []},
      {id: "effect-2", type: "condition", conditionId: "prone"}]};
  const fixture = syntheticRuntimeFixture(t, sway);
  const record = await declaredRecord(fixture.game, fixture.intent);
  const {createResolutionCardViewModel} = await import("../module/helpers/chat-card-view-model.mjs");
  assert.deepEqual(createResolutionCardViewModel(record.posts[0].result).targets.map(target => target.effects),
    [[{label: "Swayed", conditionId: null, removed: false}, {label: "prone", conditionId: "prone", removed: false}]]);
});

test("a lasting area's persistence is validated: rounds, an elevation band, and triggers carrying ActionDefinitions", () => {
  const area = persistence => ({schemaVersion: 1, id: "action:a", label: "A", costs: {allOf: []}, targeting: {type: "area"},
    area: {shape: "radial", size: {value: 5, unit: "ft"}, persistence}});
  assert.equal(validateActionDefinition(area({duration: {unit: "round", value: 10}, elevation: {bottom: 0, top: 0},
    triggers: [{on: ["area.entered", "turn.started"], action: BURNING}]})).ok, true);
  const reasons = persistence => validateActionDefinition(area(persistence)).errors.map(error => error.path);
  assert.deepEqual(reasons({duration: {unit: "minute", value: 1}}), ["area.persistence.duration"]);
  assert.deepEqual(reasons({elevation: {bottom: 10, top: 0}}), ["area.persistence.elevation"]);
  assert.deepEqual(reasons({triggers: [{on: ["attack.hit"], action: BURNING}]}), ["area.persistence.triggers.0.on"]);
  assert.deepEqual(reasons({triggers: [{on: ["area.moved"], per: 5, action: BURNING}]}), [], "damage for every 5 feet moved in it");
  assert.deepEqual(reasons({triggers: [{on: ["area.moved"], per: 0, action: BURNING}]}), ["area.persistence.triggers.0.per"]);
  assert.deepEqual(reasons({triggers: [{on: ["turn.started"], action: {label: "no id"}}]}), ["area.persistence.triggers.0.action"]);
  assert.deepEqual(reasons({triggers: [{on: ["turn.started"], once: "turn", action: BURNING}]}), []);
  assert.deepEqual(reasons({triggers: [{on: ["turn.started"], once: "round", action: BURNING}]}), ["area.persistence.triggers.0.once"]);
  assert.deepEqual([reasons({obscures: "heavily"}), reasons({obscures: "lightly"}), reasons({obscures: "thickly"})],
    [[], [], ["area.persistence.obscures"]], "Fog Cloud's and Web's degrees");
  assert.deepEqual([reasons({dispellable: false}), reasons({dispellable: true}), reasons({dispellable: "no"})],
    [[], [], ["area.persistence.dispellable"]], "dispellable is a boolean");
  const surrounding = persistence => validateActionDefinition({...area(persistence), area: {shape: "emanation", size: {value: 10, unit: "ft"},
    persistence}}).errors.map(error => error.path);
  assert.deepEqual([surrounding({includesAnchor: true}), surrounding({includesAnchor: false}), surrounding({includesAnchor: "yes"}),
    reasons({includesAnchor: true}), reasons({includesAnchor: true, onObject: "object"}), reasons({includesAnchor: false})],
  [[], [], ["area.persistence.includesAnchor"], ["area.persistence.includesAnchor"], [], []],
  "includesAnchor is a boolean, true only on an area that surrounds a Token (an emanation, or one cast on an object)");
  assert.deepEqual([reasons({endsWhen: "sourceDies"}), reasons({endsWhen: "sourceIncapacitated"}), reasons({endsWhen: "leavesArea"}),
    reasons({endsWhen: "sourceIncapacitated", concentration: true})],
  [[], [], ["area.persistence.endsWhen"], ["area.persistence.endsWhen"]],
  "a lasting area ends early only as listed, its caster's Incapacitation not on a concentration area");
  assert.deepEqual([reasons({endsWhen: ["sourceUnconscious", "itemGone"]}), reasons({endsWhen: []}), reasons({endsWhen: ["sourceDies", "sourceUnconscious"]}),
    reasons({endsWhen: "sourceUnconscious", concentration: true})],
  [[], ["area.persistence.endsWhen"], ["area.persistence.endsWhen"], ["area.persistence.endsWhen"]],
  "several endings, one of its caster's at most");
  assert.deepEqual([reasons({affects: "enemies"}), reasons({affects: "allies"}), reasons({affects: "friends"})],
    [[], [], ["area.persistence.affects"]], "a lasting area affects everyone, its caster's enemies or its caster's allies");
});

test("a lasting area placed again ends the one its Action left before, once the new one stands (replacesEarlier)", async t => {
  const {scene, sourceActor, player, areas, intent} = lastingAreaFixture(t, {persistence: {replacesEarlier: true}});
  const place = async x => {
    sourceActor.system.resources.action.value = 1;
    return player.declareActionIntent({...intent, area: {points: [{x, y: 25}]}});
  };
  assert.equal((await place(125)).ok, true);
  const [first] = scene.regions;
  const copy = (id, changes) => {
    const region = {id, parent: scene, flags: {wildpath: {area: {...structuredClone(first.flags.wildpath.area), ...changes}}},
      async delete() { scene.regions.splice(scene.regions.indexOf(this), 1); }};
    scene.regions.push(region);
  };
  // A second area of that same use (`count`), another Action's, and another creature's by the same Action.
  copy("same", {});
  copy("other-action", {actionDefinitionId: "action:elsewhere"});
  copy("other-creature", {sourceActorRef: "Actor.somebody"});
  assert.equal(await areas.create({options: {}, state: null}), null);
  assert.equal(scene.regions.length, 4, "a use that placed nothing ends nothing");
  assert.equal((await place(225)).ok, true);
  assert.deepEqual([scene.regions.some(region => region === first), scene.regions.some(region => region.id === "same")], [false, false]);
  assert.deepEqual(scene.regions.slice(0, 2).map(region => region.id), ["other-action", "other-creature"]);
  assert.equal(scene.regions.length, 3, "and the new one stands");
});

test("a lasting area ends once its user stands farther from it than endsBeyond, on the active GM alone", async t => {
  const {scene, player, areas, game, intent, sourceToken} = lastingAreaFixture(t, {persistence: {endsBeyond: 10}});
  assert.equal((await player.declareActionIntent({...intent, area: {points: [{x: 125, y: 25}]}})).ok, true);
  assert.equal(scene.regions.length, 1);
  // Its fields run from column 1 to 3. The animated x stays where it was: only the written position counts.
  sourceToken.getOccupiedGridSpaceOffsets = ({x}={}) => [{i: (x ?? 0) / 50, j: 0}];
  const at = async column => { sourceToken._source = {x: column * 50, y: 0, elevation: 0}; return areas.endBeyond(scene); };
  assert.deepEqual(await at(0), []);
  assert.deepEqual(await at(5), [], "10 feet off is not farther than 10");
  game.users.activeGM = {id: "someone-else"};
  assert.deepEqual(await at(6), [], "another client ends nothing");
  game.users.activeGM = game.user;
  // Two moves ending together (a rider's and its mount's) end it once.
  const [region] = scene.regions, remove = region.delete.bind(region);
  let deletes = 0;
  region.delete = async () => { deletes++; await new Promise(resolve => setImmediate(resolve)); return remove(); };
  assert.deepEqual((await Promise.all([at(6), at(6)])).map(ended => ended.length), [1, 0]);
  assert.deepEqual([deletes, scene.regions.length], [1, 0]);
});

test("a lasting area becomes a Region and burns a creature that starts its turn in it, once per turn", async t => {
  const {scene, targetActor, targetToken, far, farToken, game, player, areas, intent} = lastingAreaFixture(t);
  const declared = await player.declareActionIntent({...intent, area: {points: [{x: 125, y: 25}]}});
  assert.equal(declared.ok, true, JSON.stringify(declared));
  assert.equal(targetActor.system.resources.health.value, 24, "the burst itself hits once when cast");
  assert.equal(scene.regions.length, 1, "the completed Action leaves its lasting area behind");
  const [region] = scene.regions;
  const flag = region.flags.wildpath.area;
  assert.deepEqual(region.shapes[0].offsets.length, 9, "Foundry draws exactly the covered fields");
  assert.deepEqual([region.elevation, region.attachment.token], [{bottom: 0, top: 0}, null]);
  assert.deepEqual([flag.sourceTokenId, flag.persistence.oncePerTurn, flag.createdAt], ["source-token", true,
    {combatId: "combat-1", round: 1, turn: 0}]);

  await areas.onTurn("turn.started", {combatant: {token: targetToken}});
  assert.equal(targetActor.system.resources.health.value, 20, "starting its turn in the fire costs 4");
  await areas.onTurn("turn.started", {combatant: {token: targetToken}});
  assert.equal(targetActor.system.resources.health.value, 20, "at most once per turn");
  game.combat.turn = 1;
  await areas.onTurn("turn.started", {combatant: {token: targetToken}});
  assert.equal(targetActor.system.resources.health.value, 16, "a new turn burns again");
  await areas.onTurn("turn.started", {combatant: {token: farToken}});
  assert.equal(far.system.resources.health.value, 30, "a creature outside is untouched");
  // A jump goes over what lies on the ground, but not over a cloud.
  assert.deepEqual([true, false].map(airborne => areaCovers(flag, targetToken, {position: {x: targetToken.x, y: targetToken.y, airborne}})), [false, true]);
  const cloud = {...flag, band: {bottom: null, top: null}};
  const pit = {...cloud, persistence: {triggers: [{on: ["area.entered"], action: {fall: {feet: 10}}}]}};
  assert.deepEqual([cloud, pit].map(each => areaCovers(each, targetToken, {position: {x: targetToken.x, y: targetToken.y, airborne: true}})), [true, false]);
  // A creature flying above the burning ground is out of its band.
  targetToken.elevation = 30;
  assert.equal(areaCovers(flag, targetToken), false);
});

test("a lasting Cylinder without its own band keeps its height: Sleet Storm misses a creature 60 feet down a fissure", async t => {
  const {scene, targetToken, player, intent} = lastingAreaFixture(t, {height: {value: 40, unit: "ft"}, persistence: {elevation: undefined}});
  const declared = await player.declareActionIntent({...intent, area: {points: [{x: 125, y: 25}]}});
  assert.equal(declared.ok, true, JSON.stringify(declared));
  const [region] = scene.regions;
  assert.deepEqual(region.elevation, {bottom: 0, top: 40});
  assert.equal(areaCovers(region.flags.wildpath.area, targetToken), true, "on the ground");
  targetToken.elevation = -60;
  assert.equal(areaCovers(region.flags.wildpath.area, targetToken), false, "60 feet down");
});

test("an area's start- and end-of-turn triggers share once per turn, unless oncePerTurn is false (Hunger of Hadar)", async t => {
  for ( const [oncePerTurn, health] of [[true, 20], [false, 16]] ) {
    const {scene, targetActor, targetToken, player, areas, intent} = lastingAreaFixture(t);
    await player.declareActionIntent({...intent, area: {points: [{x: 125, y: 25}]}});
    const {persistence} = scene.regions[0].flags.wildpath.area;
    persistence.oncePerTurn = oncePerTurn;
    persistence.triggers = [{on: ["turn.started"], action: BURNING}, {on: ["turn.ended"], action: {...BURNING, id: "action:burning-end"}}];
    await areas.onTurn("turn.started", {combatant: {token: targetToken}});
    await areas.onTurn("turn.ended", {combatant: {token: targetToken}});
    assert.equal(targetActor.system.resources.health.value, health, `oncePerTurn ${oncePerTurn}`);
  }
});

// Foundry runs `_onEndTurn` after the Combat has advanced: the ended turn is its context's, not the tracker's.
const endTurn = (areas, game, token, turn) => areas.onTurn("turn.ended",
  {combatant: {token, combat: game.combat}, context: {round: game.combat.round, turn}});

test("a turn end counts in the turn that ended, not the one Foundry has already advanced to (Spirit Guardians, Moonbeam)", async t => {
  const {scene, targetActor, targetToken, player, areas, intent, game} = lastingAreaFixture(t, {on: ["area.entered", "turn.ended"]});
  await player.declareActionIntent({...intent, area: {points: [{x: 125, y: 25}]}});
  const [region] = scene.regions;
  const flag = region.flags.wildpath.area;
  await areas.apply(region, flag, targetToken, "area.entered");
  assert.equal(targetActor.system.resources.health.value, 20, "entering on its own turn");
  game.combat.turn = 1;
  await endTurn(areas, game, targetToken, 0);
  assert.equal(targetActor.system.resources.health.value, 20, "its turn end is the same turn: once per turn");
  await areas.apply(region, flag, targetToken, "area.entered");
  assert.equal(targetActor.system.resources.health.value, 16, "moved back in on the next creature's turn, a new turn");
});

test("an area's once a turn goes by whose turn it is, not its place in the order", async t => {
  const {scene, targetActor, targetToken, player, areas, intent, game} = lastingAreaFixture(t, {on: ["area.entered", "turn.ended"]});
  await player.declareActionIntent({...intent, area: {points: [{x: 125, y: 25}]}});
  const [region] = scene.regions;
  const enter = () => areas.apply(region, region.flags.wildpath.area, targetToken, "area.entered");
  game.combat.combatant = {id: "target"};
  await enter();
  game.combat.turn = 1;
  await enter();
  assert.equal(targetActor.system.resources.health.value, 20, "a mount joined ahead: the same turn");
  Object.assign(game.combat, {turn: 2, combatant: {id: "next"}});
  await areas.onTurn("turn.ended", {combatant: {id: "target", token: targetToken, combat: game.combat}, context: {round: 1, turn: 1}});
  assert.equal(targetActor.system.resources.health.value, 20, "as that turn ends");
  await enter();
  assert.equal(targetActor.system.resources.health.value, 16, "the next creature's turn");
  game.combat.combatant = {id: "other"};
  await enter();
  assert.equal(targetActor.system.resources.health.value, 12, "another creature in the same place");
});

test("a hidden area (a set trap) is seen by GMs only until it springs, then by everyone", async t => {
  const {scene, targetActor, targetToken, player, areas, intent} = lastingAreaFixture(t, {on: ["area.entered"], persistence: {hidden: true}});
  await player.declareActionIntent({...intent, area: {points: [{x: 125, y: 25}]}});
  const [region] = scene.regions;
  assert.equal(region.visibility, 1, "the GM's only");
  await areas.apply(region, region.flags.wildpath.area, targetToken, "area.exited");
  assert.equal(region.visibility, 1, "nothing sprang");
  const [state] = await areas.apply(region, region.flags.wildpath.area, targetToken, "area.entered");
  assert.deepEqual([region.visibility, targetActor.system.resources.health.value], [2, 20], "sprung: seen by everyone");
  assert.equal(state.actionDefinition.metadata.laid, true, "nobody's hostile act (foundry-v14-fights)");
});

test("an area lies in wait, or for good, unless something of its own ends it or it goes with a creature", () => {
  const laid = (persistence, attached=false) => isLaid({attached, persistence});
  assert.deepEqual([{}, {hidden: true, duration: {unit: "hour", value: 1}}, {clock: {}}].map(each => laid(each)), [true, true, true]);
  assert.deepEqual([{duration: {unit: "minute", value: 1}}, {concentration: true}, {clock: {ends: 2}}].map(each => laid(each)), [false, false, false]);
  assert.equal(laid({}, true), false, "an aura, a summon's flames");
});

test("a trigger with once: \"turn\" keeps its own record: an entering neither repeats nor cancels the turn end's repeat", async t => {
  for ( const oncePerTurn of [true, false] ) {
    const {scene, targetActor, targetToken, player, areas, intent, game} = lastingAreaFixture(t);
    await player.declareActionIntent({...intent, area: {points: [{x: 125, y: 25}]}});
    const [region] = scene.regions;
    const flag = region.flags.wildpath.area;
    flag.persistence.oncePerTurn = oncePerTurn;
    flag.persistence.triggers = [{on: ["area.entered", "turn.started"], once: "turn", action: BURNING},
      {on: ["turn.ended"], action: {...BURNING, id: "action:burning-end"}}];
    await areas.onTurn("turn.started", {combatant: {token: targetToken, combat: game.combat}, context: {round: 1, turn: 0}});
    assert.equal(targetActor.system.resources.health.value, 20, `starting its turn (oncePerTurn ${oncePerTurn})`);
    assert.deepEqual(await areas.apply(region, flag, targetToken, "area.entered"), [], "re-entering the same turn: nothing, the move goes on");
    assert.equal(flag.applied[`${targetToken.id}-0`], "combat-1:1:0", "its own record");
    game.combat.turn = 1;
    await endTurn(areas, game, targetToken, 0);
    assert.equal(targetActor.system.resources.health.value, 16, `the turn end still repeats (oncePerTurn ${oncePerTurn})`);
  }
});

test("a lasting area an earlier one ended during the same turn is passed by", async t => {
  const {scene, targetActor, targetToken, player, areas, intent, game} = lastingAreaFixture(t);
  await player.declareActionIntent({...intent, area: {points: [{x: 125, y: 25}]}});
  const [first] = scene.regions;
  const second = {...first, id: "second", flags: structuredClone(first.flags), async update() { throw new Error("id [second] does not exist"); }};
  scene.regions.push(second);
  // The first area's burn breaks the concentration that holds the second.
  const update = first.update;
  first.update = async function(changes) { scene.regions = scene.regions.filter(region => region !== second); return update.call(this, changes); };
  await areas.onTurn("turn.started", {combatant: {token: targetToken, combat: game.combat}, context: {round: 1, turn: 0}});
  assert.equal(targetActor.system.resources.health.value, 20, "burned by the first alone");
});

test("a lasting area whose deletion is still on its way as a turn starts takes no other area with it", async t => {
  const {scene, targetActor, targetToken, player, areas, intent, game} = lastingAreaFixture(t);
  await player.declareActionIntent({...intent, area: {points: [{x: 125, y: 25}]}});
  const [area] = scene.regions;
  scene.regions.unshift({...area, id: "going", flags: structuredClone(area.flags), async update() { throw new Error("id [going] does not exist"); }});
  await areas.onTurn("turn.started", {combatant: {token: targetToken, combat: game.combat}, context: {round: 1, turn: 0}});
  assert.equal(targetActor.system.resources.health.value, 20);
});

test("a lasting area's trigger may answer its caster's turn (turnOf: \"source\") and come once in the area's life (once: \"area\")", () => {
  const reasons = trigger => validateActionDefinition({schemaVersion: 1, id: "action:a", label: "A", costs: {allOf: []},
    targeting: {type: "area"}, area: {shape: "radial", size: {value: 5, unit: "ft"}, persistence: {triggers: [trigger]}}})
    .errors.map(error => error.path);
  assert.deepEqual(reasons({on: ["turn.ended"], turnOf: "source", once: "area", action: BURNING}), []);
  assert.deepEqual(reasons({on: ["turn.ended"], turnOf: "caster", action: BURNING}), ["area.persistence.triggers.0.turnOf"]);
  assert.deepEqual(reasons({on: ["turn.ended"], once: "life", action: BURNING}), ["area.persistence.triggers.0.once"]);
});

test("a caster-turn trigger (turnOf: \"source\") acts as its caster's turn ends, one Action for every creature in the area, never on theirs", async t => {
  const pulse = {on: ["turn.ended"], turnOf: "source", action: {...BURNING, id: "action:pulse"}};
  const {targetActor, targetToken, far, farToken, sourceToken, player, areas, intent, game} = lastingAreaFixture(t, {triggers: [pulse]});
  await player.declareActionIntent({...intent, area: {points: [{x: 125, y: 25}]}});
  assert.equal(targetActor.system.resources.health.value, 24, "the cast's own burst");
  farToken.getOccupiedGridSpaceOffsets = () => [{i: 3, j: 0}]; // a second creature in the area
  const health = () => [targetActor.system.resources.health.value, far.system.resources.health.value];
  assert.deepEqual(await endTurn(areas, game, targetToken, 0), [], "a creature in it ending its own turn: nothing");
  assert.equal((await endTurn(areas, game, sourceToken, 0)).length, 1, "one Action for both");
  assert.deepEqual(health(), [20, 26]);
  assert.deepEqual(await endTurn(areas, game, sourceToken, 0), [], "once a turn");
  game.combat.turn = 1;
  await endTurn(areas, game, sourceToken, 1);
  assert.deepEqual(health(), [16, 22], "its next turn, again");
  farToken.elevation = 30;
  game.combat.turn = 2;
  await endTurn(areas, game, sourceToken, 2);
  assert.deepEqual(health(), [12, 22], "a flyer above its band is left out");
});

test("a self-targeted caster-turn trigger with once: \"area\" acts on its caster once: at once with no combat turn, else as its turn ends", async t => {
  const opens = {on: ["turn.ended"], turnOf: "source", once: "area", action: {...BURNING, id: "action:opens", targeting: {type: "self"}}};
  for ( const fighting of [false, true] ) {
    const {sourceActor, targetActor, sourceToken, scene, player, areas, intent, game} = lastingAreaFixture(t, {triggers: [opens]});
    sourceActor.system.resources.health = {value: 20, max: 20};
    if ( fighting ) game.combats = [{...game.combat, started: true, combatants: [{tokenId: sourceToken.id, sceneId: scene.id}], combatant: {actor: sourceActor}}];
    await player.declareActionIntent({...intent, area: {points: [{x: 125, y: 25}]}});
    assert.equal(sourceActor.system.resources.health.value, fighting ? 20 : 16, fighting ? "a Combatant waits for its turn" : "at once");
    await endTurn(areas, game, sourceToken, 0);
    assert.equal(sourceActor.system.resources.health.value, 16, `on its caster, outside the area (fighting ${fighting})`);
    assert.equal(targetActor.system.resources.health.value, 24, "not on the creature in it: the cast's burst only");
    game.combat.turn = 1;
    await endTurn(areas, game, sourceToken, 1);
    assert.equal(sourceActor.system.resources.health.value, 16, "never again");
    assert.equal(scene.regions[0].flags.wildpath.area.applied["area-0"], fighting ? "combat-1:1:0" : "area");
  }
});

test("a caster-turn trigger finds its area gone once an earlier one ended it, and answers no more", async t => {
  const triggers = ["first", "second"].map(id => ({on: ["turn.ended"], turnOf: "source", action: {...BURNING, id: `action:${id}`}}));
  const {scene, targetActor, sourceToken, player, areas, intent, game, gm} = lastingAreaFixture(t, {triggers});
  await player.declareActionIntent({...intent, area: {points: [{x: 125, y: 25}]}});
  const resolve = gm.resolveAuthorityAction;
  gm.resolveAuthorityAction = async options => { await scene.regions[0]?.delete(); return resolve.call(gm, options); };
  assert.equal((await endTurn(areas, game, sourceToken, 0)).length, 1);
  assert.equal(targetActor.system.resources.health.value, 20, "the first acts; the second does not");
});

test("a caster-turn trigger that breaks its caster's concentration ends the area's later triggers before its Region goes", async t => {
  const triggers = ["first", "second"].map(id => ({on: ["turn.ended"], turnOf: "source", action: {...BURNING, id: `action:${id}`}}));
  const {scene, targetActor, sourceToken, player, areas, intent, game, gm} = lastingAreaFixture(t, {triggers, concentration: true});
  await player.declareActionIntent({...intent, area: {points: [{x: 125, y: 25}]}});
  // The Action returns as it completes; the area is deleted only by its follow-ups after that (afterResolution).
  const resolve = gm.resolveAuthorityAction;
  gm.resolveAuthorityAction = options => resolve.call(gm, {...options, onComplete: ({state, ...rest}) => options.onComplete({...rest,
    state: {...state, results: {...state.results, concentrationResolution: {checks: {breakEvents: [{sourceRef: "token:source-token"}]}}}}})});
  assert.equal((await endTurn(areas, game, sourceToken, 0)).length, 1);
  assert.equal(scene.regions.length, 1, "its Region is still there");
  assert.equal(targetActor.system.resources.health.value, 20, "the first acts; the second does not");
});

test("a caster-turn trigger whose ends.concentration reaches its caster ends the area's later triggers; one reaching others does not", async t => {
  const second = {on: ["turn.ended"], turnOf: "source", action: {...BURNING, id: "action:second"}};
  // A self trigger deals no damage unless `hurts`: a concentrating caster it hurt would wait on a check nobody answers.
  const first = (self, ends, {hurts=!self}={}) => ({on: ["turn.ended"], turnOf: "source", action: {...BURNING, id: "action:first",
    ...(self ? {targeting: {type: "self"}} : {}), ...(hurts ? {} : {damage: []}), ...(ends ? {ends} : {})}});
  const run = async (trigger, status=null) => {
    const {sourceActor, targetActor, sourceToken, scene, player, areas, intent, game, gm} = lastingAreaFixture(t,
      {triggers: [trigger, second], concentration: true});
    sourceActor.system.resources.health = {value: 20, max: 20};
    await player.declareActionIntent({...intent, area: {points: [{x: 125, y: 25}]}});
    // Its marker, read as a document when the caster is a target (its concentration context).
    for ( const effect of sourceActor.effects ) effect.toObject = () => ({name: effect.name, flags: structuredClone(effect.flags)});
    // `status`: the first trigger's Action as returned failed, with a broken check too.
    if ( status ) {
      const resolve = gm.resolveAuthorityAction;
      gm.resolveAuthorityAction = options => resolve.call(gm, {...options, onComplete: ({state, ...rest}) => options.onComplete({...rest,
        state: (state.actionDefinition?.id === "action:first") ? {...state, status, results: {...state.results,
          concentrationResolution: {checks: {breakEvents: [{sourceRef: "token:source-token"}]}}}} : state})});
    }
    await endTurn(areas, game, sourceToken, 0);
    return {regions: scene.regions.length, health: targetActor.system.resources.health.value};
  };
  // The runtime ends it only after the Action returns (endBrokenConcentration), so the Region is still there.
  assert.deepEqual(await run(first(true, {concentration: true})), {regions: 1, health: 24}, "the caster's own: the second does not act");
  assert.deepEqual(await run(first(false, {concentration: true})), {regions: 1, health: 16}, "the creatures in it only: the second acts");
  assert.deepEqual(await run(first(true, null)), {regions: 1, health: 20}, "no ends: the second acts");
  // A first trigger that did not complete ran no follow-ups, so it broke nothing (ends.concentration's or a check's).
  assert.deepEqual(await run(first(true, {concentration: true}, {hurts: true})), {regions: 1, health: 20},
    "cancelled at its caster's unanswered concentration check: the second acts");
  assert.deepEqual(await run(first(true, {concentration: true}), "failed"), {regions: 1, health: 20}, "a failed one: the second acts");
  const reasons = ends => validateActionDefinition({...BURNING, ends}).errors.map(error => error.path);
  assert.deepEqual(reasons({concentration: true, on: "failure"}), []);
  assert.deepEqual(reasons({concentration: "yes", on: "failed"}), ["ends.on", "ends.concentration"]);
});

test("an area Action ends a lasting area its area reaches that names it in endsWhenReached, never the area it leaves itself", async t => {
  // The burst deals fire (untagged); its lasting area is ended by fire, as webs are.
  const {scene, sourceActor, player, intent, game} = lastingAreaFixture(t, {persistence: {endsWhenReached: [{actions: {tagsAny: ["damage:fire"]}}]}});
  const staged = await foundryActionIntentToStagedOptions({intent: {...intent, area: {points: [{x: 125, y: 25}]}}, senderUserId: "player-a", game});
  assert.deepEqual([staged.options.areaFootprints.sceneId, staged.options.areaFootprints.footprints.map(footprint => footprint.fields)],
    [scene.id, [staged.options.persistentArea.footprint.fields]], "the options carry where its area lay");
  const declared = await player.declareActionIntent({...intent, area: {points: [{x: 125, y: 25}]}});
  assert.equal(declared.ok, true, JSON.stringify(declared));
  const [first] = scene.regions;
  assert.deepEqual(first.flags.wildpath.area.persistence.endsWhenReached, [{actions: {tagsAny: ["damage:fire"]}}], "kept on its flag");
  sourceActor.system.resources.action.value = 1;
  const again = await player.declareActionIntent({...intent, area: {points: [{x: 125, y: 25}]}});
  assert.equal(again.ok, true, JSON.stringify(again));
  assert.equal(scene.regions.length, 1, "the second burst's fire ended the first area");
  assert.notEqual(scene.regions[0], first, "and left its own");
});

test("a caster-turn trigger that ends another area of its caster's leaves that area untouched", async t => {
  const triggers = [{on: ["turn.ended"], turnOf: "source", action: BURNING}];
  const {scene, sourceActor, targetActor, sourceToken, player, areas, intent, game, gm} = lastingAreaFixture(t, {triggers});
  await player.declareActionIntent({...intent, area: {points: [{x: 125, y: 25}]}});
  sourceActor.system.resources.action.value = 1;
  await player.declareActionIntent({...intent, area: {points: [{x: 125, y: 25}]}});
  const [, second] = scene.regions;
  const update = second.update;
  second.update = function(changes) {
    if ( !scene.regions.includes(this) ) throw new Error("a deleted Region");
    return update.call(this, changes);
  };
  const health = targetActor.system.resources.health.value;
  const resolve = gm.resolveAuthorityAction;
  gm.resolveAuthorityAction = async options => {
    if ( scene.regions.includes(second) ) await second.delete();
    return resolve.call(gm, options); };
  assert.equal((await endTurn(areas, game, sourceToken, 0)).length, 1);
  assert.equal(targetActor.system.resources.health.value, health - 4, "the first area's trigger alone");
});

test("a repeating self-targeted caster-turn trigger keeps its own record and acts in an area that spares its caster", async t => {
  const tick = {on: ["turn.ended"], turnOf: "source", action: {...BURNING, id: "action:tick", targeting: {type: "self"}}};
  const {scene, sourceActor, sourceToken, player, areas, intent, game} = lastingAreaFixture(t, {triggers: [tick], affects: "enemies"});
  sourceActor.system.resources.health = {value: 20, max: 20};
  await player.declareActionIntent({...intent, area: {points: [{x: 125, y: 25}]}});
  // The caster's shared record already spent this turn (burned entering its own area).
  scene.regions[0].flags.wildpath.area.applied[sourceToken.id] = "combat-1:1:0";
  await endTurn(areas, game, sourceToken, 0);
  assert.equal(sourceActor.system.resources.health.value, 16);
  game.combat.turn = 1;
  await endTurn(areas, game, sourceToken, 1);
  assert.equal(sourceActor.system.resources.health.value, 12, "again its next turn");
});

test("an area's clock ticks on its caster's turn start, once a turn and never on another's; its triggers read the new age (area.ticks)", async t => {
  // A homebrew rising flood: 1 + its age in damage on each of its caster's turn starts.
  const grow = {on: ["turn.started"], turnOf: "source", action: {...BURNING, id: "action:grow", damage: [{id: "flood", damageType: "cold",
    provenance: "spell-base", expression: {type: "add", terms: [{type: "constant", value: 1}, {type: "context", path: "area.ticks"}]}}]}};
  const {scene, targetActor, targetToken, sourceToken, player, areas, intent, game} = lastingAreaFixture(t,
    {triggers: [grow], persistence: {clock: {}}});
  await player.declareActionIntent({...intent, area: {points: [{x: 125, y: 25}]}});
  assert.equal(targetActor.system.resources.health.value, 24, "the cast's own burst");
  const flag = () => scene.regions[0].flags.wildpath.area;
  assert.deepEqual(flag().persistence.clock, {}, "its Region keeps the clock");
  const startTurn = (token, turn) => areas.onTurn("turn.started", {combatant: {token, combat: game.combat},
    context: {round: game.combat.round, turn}});
  await startTurn(targetToken, 1);
  assert.equal(flag().clock, undefined, "another creature's turn: no tick");
  await startTurn(sourceToken, 0);
  assert.deepEqual(flag().clock, {seconds: 6, last: "combat-1:1:0"});
  assert.equal(targetActor.system.resources.health.value, 22, "1 + 1 tick");
  await startTurn(sourceToken, 0);
  assert.deepEqual([flag().clock.seconds, targetActor.system.resources.health.value], [6, 22], "the same turn again: no tick, no run");
  game.combat.round = 2;
  await startTurn(sourceToken, 0);
  assert.equal(targetActor.system.resources.health.value, 19, "1 + 2 ticks");
  assert.equal((await endTurn(areas, game, sourceToken, 0)).length, 0);
  assert.equal(flag().clock.seconds, 12, "a turn.started clock ignores the turn end");
});

test("a creature's own turn-start trigger reads its area's age as its caster's last turn left it (area.ticks)", async t => {
  const grow = {on: ["turn.started"], action: {...BURNING, id: "action:grow", damage: [{id: "flood", damageType: "cold",
    provenance: "spell-base", expression: {type: "add", terms: [{type: "constant", value: 1}, {type: "context", path: "area.ticks"}]}}]}};
  const {targetActor, targetToken, sourceToken, player, areas, intent, game} = lastingAreaFixture(t,
    {triggers: [grow], persistence: {clock: {}}});
  await player.declareActionIntent({...intent, area: {points: [{x: 125, y: 25}]}});
  const startTurn = (token, turn) => areas.onTurn("turn.started", {combatant: {token, combat: game.combat},
    context: {round: game.combat.round, turn}});
  await startTurn(sourceToken, 0);
  const health = targetActor.system.resources.health.value;
  await startTurn(targetToken, 1);
  assert.equal(targetActor.system.resources.health.value, health - 2, "1 + 1 tick, on its own turn");
});

test("a clock at turn.ended ticks as its caster's turn ends; a trigger's ticks gate stages the area's life (a storm's rounds)", async t => {
  const stage = (id, ticks, value) => ({on: ["turn.ended"], turnOf: "source", ticks, action: {...BURNING, id: `action:${id}`,
    damage: [{id, expression: {type: "constant", value}, damageType: "fire", provenance: "spell-base"}]}});
  const {targetActor, sourceToken, player, areas, intent, game} = lastingAreaFixture(t, {persistence: {clock: {at: "turn.ended"}},
    triggers: [stage("second", {from: 1, to: 1}, 4), stage("later", {from: 2}, 1), stage("unaged", {to: 0}, 10)]});
  await player.declareActionIntent({...intent, area: {points: [{x: 125, y: 25}]}});
  assert.equal(targetActor.system.resources.health.value, 24, "the cast's own burst");
  const healths = [];
  for ( const round of [1, 2, 3] ) {
    game.combat.round = round;
    await areas.onTurn("turn.started", {combatant: {token: sourceToken, combat: game.combat}, context: {round, turn: 0}});
    await endTurn(areas, game, sourceToken, 0);
    healths.push(targetActor.system.resources.health.value);
  }
  assert.deepEqual(healths, [20, 19, 18], "the first turn end is tick 1: the second stage once, then the later one; tick 0 never comes");
});

test("a lasting area's trigger that refines its targets asks its caster's player, not the GM; one without a policy asks no one (AL P10)", async t => {
  const refining = {type: "multiple", required: true, count: 1, refinementPolicy: {requiresSelection: true}};
  // Whoever is asked spares the target ("one creature of your choice in it").
  const run = async (trigger, act) => {
    const asked = [];
    const fixture = lastingAreaFixture(t, {triggers: [trigger], refine: (userId, request) => {
      asked.push([userId, request.type]);
      const spared = request.payload.candidates.find(candidate => candidate.target?.tokenId === "target-token");
      return {decisions: [{operation: "deselect", targetId: spared.id}]};
    }});
    await fixture.player.declareActionIntent({...fixture.intent, area: {points: [{x: 125, y: 25}]}});
    // The bystander walks in beside the target after the cast's burst.
    fixture.farToken.getOccupiedGridSpaceOffsets = () => [{i: 3, j: 0}];
    const states = await act(fixture);
    return [asked, states.map(state => state?.status), fixture.targetActor.system.resources.health.value,
      fixture.far.system.resources.health.value];
  };
  // Its caster's turn: one Action for everyone in it (runGroup), its player keeping one of the two.
  const storm = {on: ["turn.ended"], turnOf: "source", action: {...BURNING, id: "action:pick", targeting: refining}};
  assert.deepEqual(await run(storm, ({areas, game, sourceToken}) => endTurn(areas, game, sourceToken, 0)),
    [[["player-a", "target-refinement"]], ["completed"], 24, 26], "the target spared, the bystander burned");
  // A creature's own turn in it (runOne): that creature alone. One its caster may spare (`minSelections: 0`) is asked of the
  // caster's player and spared, the Action completing on no one.
  const own = {on: ["turn.started"], action: {...BURNING, id: "action:own",
    targeting: {...refining, refinementPolicy: {requiresSelection: true, minSelections: 0}}}};
  const ownTurn = ({areas, targetToken}) => areas.onTurn("turn.started", {combatant: {token: targetToken}});
  assert.deepEqual(await run(own, ownTurn), [[["player-a", "target-refinement"]], ["completed"], 24, 30], "spared");
  // One that must keep its count (1 of the 1 given) leaves no choice: nobody is asked and it burns.
  assert.deepEqual(await run({...own, action: {...own.action, targeting: refining}}, ownTurn), [[], ["completed"], 20, 30]);
  // Without a refinementPolicy nobody is asked and everyone in it burns, as before.
  assert.deepEqual(await run({...storm, action: BURNING}, ({areas, game, sourceToken}) => endTurn(areas, game, sourceToken, 0)),
    [[], ["completed"], 20, 26]);
  // A pick on a trigger whose effect lasts only while in the area is refused: that Action runs once per creature (runGroup).
  const held = {...storm, action: {...storm.action, effects: [{id: "stuck", type: "condition", conditionId: "restrained", metadata: {endsWhen: "leavesArea"}}]}};
  const {action} = lastingAreaFixture(t, {triggers: [held]});
  assert.deepEqual(validateActionDefinition(action.system.definition).errors.map(error => error.path),
    ["area.persistence.triggers.0.action.targeting.refinementPolicy"]);
});

test("a choice keeps a lasting area's trigger by its id: the area holds and runs only the kept one and those it does not list (S2, AL P4)", async t => {
  const stage = (id, value) => ({...(id ? {id} : {}), on: ["turn.ended"], turnOf: "source", action: {...BURNING, id: `action:${id ?? "always"}`,
    damage: [{id: `${id ?? "always"}-damage`, expression: {type: "constant", value}, damageType: "fire", provenance: "spell-base"}]}});
  const {scene, targetActor, sourceToken, player, areas, intent, game, action} = lastingAreaFixture(t,
    {triggers: [stage("flames", 4), stage("frost", 2), stage(null, 1)]});
  action.system.definition.configuration = [{id: "pick", type: "option", label: "Pick", required: true,
    options: [{id: "flames", label: "Flames", value: "flames"}, {id: "frost", label: "Frost", value: "frost"}],
    effects: [{type: "keepEffect", effectIds: ["flames", "frost"]}]}];
  assert.deepEqual(validateActionDefinition(action.system.definition).errors, []);
  const declared = await player.declareActionIntent({...intent, area: {points: [{x: 125, y: 25}]}, configuration: {choices: {pick: "frost"}}});
  assert.equal(declared.ok, true, JSON.stringify(declared));
  assert.equal(targetActor.system.resources.health.value, 24, "the cast's own burst");
  assert.deepEqual(scene.regions[0].flags.wildpath.area.persistence.triggers.map(trigger => trigger.id ?? null), ["frost", null]);
  await endTurn(areas, game, sourceToken, 0);
  assert.equal(targetActor.system.resources.health.value, 21, "the kept 2 and the unlisted 1; never the dropped 4");
  assert.equal(action.system.definition.area.persistence.triggers.length, 3, "its Item keeps all three");
  // A trigger's id is a non-empty string, as keepEffect lists it.
  const withId = id => ({...action.system.definition, area: {...action.system.definition.area, persistence: {
    ...action.system.definition.area.persistence, triggers: [{...stage(null, 1), id}]}}});
  assert.deepEqual([3, "", " "].map(id => validateActionDefinition(withId(id)).errors.map(error => error.path)),
    [["area.persistence.triggers.0.id"], ["area.persistence.triggers.0.id"], ["area.persistence.triggers.0.id"]]);
});

/** Each clock or shape update's operation on a Region, so a test sees whether each is marked as no GM drag (areaMove). */
const recordUpdates = region => {
  const operations = [];
  const update = region.update;
  region.update = function(changes, operation) {
    if ( ("shapes" in changes) || ("flags.wildpath.area.clock" in changes) ) operations.push(operation);
    return update.call(this, changes, operation);
  };
  return operations;
};
const startCasterTurn = (areas, game, token, round) => {
  game.combat.round = round;
  return areas.onTurn("turn.started", {combatant: {token, combat: game.combat}, context: {round, turn: 0}});
};

test("a clock's resize grows an emanation each tick up to its max, redrawn and entering whom it reaches; no update is a GM drag", async t => {
  // Eversmoking Bottle's smoke, by the round: 5 ft, then 15, then 25 (the far creature, 25 ft off), then no further.
  const {scene, far, sourceToken, player, areas, intent, game} = lastingAreaFixture(t, {shape: "emanation",
    triggers: [{on: ["area.entered"], action: BURNING}], persistence: {clock: {resize: {size: 10, max: 25}}}});
  await player.declareActionIntent({...intent, area: {points: []}});
  const [region] = scene.regions;
  const operations = recordUpdates(region);
  const flag = () => region.flags.wildpath.area;
  const sizes = [];
  const drawn = [];
  for ( const round of [1, 2, 3] ) {
    await startCasterTurn(areas, game, sourceToken, round);
    sizes.push(flag().size);
    drawn.push(region.shapes[0].offsets.length === areaFields(flag(), scene).length);
  }
  assert.deepEqual(sizes, [15, 25, 25], "10 ft a tick, kept at its max");
  assert.deepEqual(drawn, [true, true, true], "its Region drawn as it now is");
  assert.ok(region.shapes[0].offsets.length > 8, "wider than the 5-ft ring it was cast as");
  assert.equal(far.system.resources.health.value, 26, "the far creature entered once it reached it, and only then");
  assert.ok(operations.length && operations.every(operation => operation?.wildpath?.areaMove === true),
    "every clock update is the area's own move, not a GM drag (onRegionUpdated)");
});

test("a clock's resize ends an area at a size of 0 or a top at its bottom; its ends ends it at that many ticks", async t => {
  const ended = async (options, rounds) => {
    const {scene, sourceToken, player, areas, intent, game} = lastingAreaFixture(t, {triggers: [], ...options});
    await player.declareActionIntent({...intent, area: {points: options.shape === "emanation" ? [] : [{x: 125, y: 25}]}});
    const [region] = scene.regions;
    const standing = [];
    for ( const round of Array.from({length: rounds}, (_, index) => index + 1) ) {
      await startCasterTurn(areas, game, sourceToken, round);
      standing.push(scene.regions.includes(region) ? (region.flags.wildpath.area.band.top ?? region.flags.wildpath.area.size) : null);
    }
    return [standing, region];
  };
  const [shrinking] = await ended({shape: "emanation", persistence: {clock: {resize: {size: -5}}}}, 2);
  assert.deepEqual(shrinking, [null, null], "a 5-ft aura shrinking 5 ft a tick ends at its first");
  const [sinking, wall] = await ended({persistence: {elevation: {bottom: 0, top: 20}, clock: {resize: {top: -10}}}}, 2);
  assert.deepEqual(sinking, [10, null], "its top falls 10 ft a tick, and at its bottom it ends");
  assert.equal(wall.elevation.top, 10, "its Region's top fell with it");
  const [fused] = await ended({persistence: {clock: {ends: 2}}}, 3);
  assert.deepEqual(fused, [0, null, null], "a fuse of two ticks");
});

test("a lasting area to the end of its user's next turn: placed on its own turn it outlives that turn's end, on another's not", async t => {
  const standing = async (duration, own) => {
    const {scene, sourceToken, targetToken, player, areas, intent, game} = lastingAreaFixture(t, {triggers: [], persistence: {duration}});
    game.combat.combatant = {id: "c", tokenId: own ? sourceToken.id : targetToken.id};
    await player.declareActionIntent({...intent, area: {points: [{x: 125, y: 25}]}});
    const seen = [scene.regions.length];
    for ( const round of [1, 2] ) {
      game.combat.round = round;
      if ( round > 1 ) await startCasterTurn(areas, game, sourceToken, round), seen.push(scene.regions.length);
      await endTurn(areas, game, sourceToken, 0);
      seen.push(scene.regions.length);
    }
    return seen;
  };
  assert.deepEqual(await standing({unit: "turnEnd"}, true), [1, 1, 1, 0], "its next turn's end");
  assert.deepEqual(await standing({unit: "turnEnd"}, false), [1, 0, 0, 0], "its first turn's end after another's turn");
  assert.deepEqual(await standing({unit: "turnStart"}, true), [1, 1, 0, 0]);
});

test("a minute clock ticks on world time outside its caster's combat, 24 ticks a change at most; a round clock never does", async t => {
  const aged = async (clock, changes, {fighting=false, gm=true}={}) => {
    const {scene, sourceToken, player, areas, intent, game} = lastingAreaFixture(t, {triggers: [], persistence: {clock}});
    await player.declareActionIntent({...intent, area: {points: [{x: 125, y: 25}]}});
    const [region] = scene.regions;
    const operations = recordUpdates(region);
    if ( fighting ) game.combats = [{...game.combat, started: true, combatants: [{tokenId: sourceToken.id, sceneId: scene.id}]}];
    if ( !gm ) game.user = game.users.get("player-a");
    for ( const seconds of changes ) await areas.onWorldTime(seconds);
    assert.ok(operations.every(operation => operation?.wildpath?.areaMove === true));
    return scene.regions.includes(region) ? areaTicks(region.flags.wildpath.area) : null;
  };
  const MINUTE = {every: {value: 1, units: "minutes"}};
  assert.equal(await aged(MINUTE, [30, 30, 60]), 2, "a minute a tick, carried across changes");
  assert.equal(await aged(MINUTE, [3600]), 24, "an hour's jump: 24 ticks, the rest dropped");
  assert.equal(await aged({}, [3600]), 0, "a round clock counts its caster's turns only");
  assert.equal(await aged(MINUTE, [600], {fighting: true}), 0, "its caster in a started combat: its turns count instead");
  assert.equal(await aged(MINUTE, [600], {gm: false}), 0, "only the active GM counts");
  assert.equal(await aged({...MINUTE, ends: 10}, [300, 300]), null, "a bottle's smoke dispersing after 10 minutes");
});

/** An area.ended trigger dealing 1 + the area's age (a homebrew fused bomb; Delayed Blast Fireball's explosion). */
const BURST_AT_END = {on: ["area.ended"], action: {...BURNING, id: "action:explode", damage: [{id: "blast", damageType: "fire",
  provenance: "spell-base", expression: {type: "add", terms: [{type: "constant", value: 1}, {type: "context", path: "area.ticks"}]}}]}};

test("an area's end answers area.ended once, with its age, after its light is gone; nothing before it ends", async t => {
  const {scene, targetActor, far, sourceToken, player, gm, areas, intent, game} = lastingAreaFixture(t,
    {triggers: [BURST_AT_END], persistence: {clock: {at: "turn.ended"}}, light: {bright: 20, dim: 40}});
  await player.declareActionIntent({...intent, area: {points: [{x: 125, y: 25}]}});
  assert.equal(targetActor.system.resources.health.value, 24, "the cast's own burst");
  for ( const round of [1, 2] ) {
    game.combat.round = round;
    await endTurn(areas, game, sourceToken, 0);
  }
  assert.equal(targetActor.system.resources.health.value, 24, "it waits for its end");
  const [region] = scene.regions;
  assert.equal(scene.lights.size, 1);
  const lightsWhenRun = [];
  const resolve = gm.resolveAuthorityAction;
  gm.resolveAuthorityAction = async options => {
    lightsWhenRun.push(scene.lights.size);
    return resolve.call(gm, options); };
  await endArea(areas, region);
  assert.deepEqual(lightsWhenRun, [0], "one Action, once its light has gone");
  assert.equal(targetActor.system.resources.health.value, 21, "1 + 2 ticks");
  assert.equal(far.system.resources.health.value, 30, "outside it, untouched");
});

test("area.ended: a spent budget's end still answers it; a pending opening, a Scene gone and an emanation's lost anchor answer nothing", async t => {
  const ended = async (setup, shape="radial") => {
    const fixture = lastingAreaFixture(t, {shape, triggers: [BURST_AT_END], persistence: {budget: {damage: 5}}});
    await fixture.player.declareActionIntent({...fixture.intent, area: {points: (shape === "emanation") ? [] : [{x: 125, y: 25}]}});
    const [region] = fixture.scene.regions;
    setup(region.flags.wildpath.area, fixture);
    await endArea(fixture.areas, region);
    return fixture.targetActor.system.resources.health.value;
  };
  assert.equal(await ended(flag => { flag.dealt = 5; }), 23, "its budget dealt in all: its end, as any, explodes (1 + 0 ticks)");
  assert.equal(await ended(flag => { flag.pending = true; }), 24, "an opening never opened");
  assert.equal(await ended((flag, {game, scene}) => game.scenes.delete(scene.id)), 24, "its Scene deleted");
  assert.equal(await ended((flag, {scene, sourceToken}) => scene.tokens.splice(scene.tokens.indexOf(sourceToken), 1), "emanation"), 24,
    "the Token it surrounded is gone");
});

/** A glyph of `springs` (Symbol's, a homebrew rune trap): its trigger, with no Action by default, only springs it. */
const glyph = ({leaves=null, springs=1, trigger={on: ["area.entered"]}}={}) => ({triggers: [trigger],
  persistence: {budget: {springs, ...(leaves ? {leaves} : {})}}});
/** What the glyph leaves: a 15-ft radial area lasting 2 rounds that burns everyone in it as it appears. */
const EMBERS = {shape: "radial", size: {value: 15, unit: "ft"}, persistence: {duration: {unit: "round", value: 2},
  triggers: [{on: ["area.created"], action: BURNING}]}};
const health = actor => actor.system.resources.health.value;

test("a glyph springs once on an action-less trigger, ends, and leaves a radial area at its center that burns everyone in it and expires", async t => {
  const {scene, targetActor, far, farToken, player, areas, intent, game} = lastingAreaFixture(t, glyph({leaves: EMBERS}));
  // On field (4,0): its 5 ft covers the far creature at (5,0), not the target at (1,0).
  await player.declareActionIntent({...intent, area: {points: [{x: 225, y: 25}]}});
  assert.deepEqual([health(targetActor), health(far)], [30, 24], "the cast's own burst");
  const [region] = scene.regions;
  const flag = region.flags.wildpath.area;
  assert.deepEqual(flag.persistence.budget, {damage: 0, springs: 1, leaves: EMBERS}, "the Region keeps its springs and what it leaves");
  // What it leaves acting on the mover is the step's result, so a voluntary move stops there (resolveAreaCrossings).
  assert.equal((await areas.apply(region, flag, farToken, "area.entered")).length, 1, "stepped on, only its leavings act");
  assert.equal(region.flags.wildpath.area.sprung, 1);
  assert.equal(scene.regions.length, 1);
  const [left] = scene.regions;
  assert.notEqual(left, region, "the glyph is gone, its leavings in its place");
  assert.deepEqual([health(targetActor), health(far)], [26, 20], "everyone in 15 ft of its center burns as it appears");
  const area = left.flags.wildpath.area;
  assert.deepEqual([area.shape, area.size, area.parentRegionId ?? null, area.castLevel, area.band, area.sourceTokenId],
    ["radial", 15, null, flag.castLevel, flag.band, "source-token"], "standing alone, its caster's, at its band and cast level");
  assert.deepEqual([areaExpired(area, {...game.combat, round: 2}), areaExpired(area, {...game.combat, round: 3})], [false, true],
    "its rounds count in its caster's combat, so it expires");
  assert.deepEqual(await areas.apply(region, flag, farToken, "area.entered"), [], "spent, the glyph answers nothing more");
  assert.deepEqual([scene.regions.length, health(far)], [1, 20], "and leaves nothing again");
});

test("what a glyph leaves works out a duration that is a ValueExpression as it appears, so it still expires", async t => {
  // Its fixture casts at no level, so a plain product stands in for a cast-level or class-level expression.
  const leaves = {...EMBERS, persistence: {...EMBERS.persistence, duration: {unit: "round", value: {type: "multiply", terms: [2, 3]}}}};
  const {scene, farToken, player, areas, intent} = lastingAreaFixture(t, glyph({leaves}));
  await player.declareActionIntent({...intent, area: {points: [{x: 225, y: 25}]}});
  const [region] = scene.regions;
  const flag = region.flags.wildpath.area;
  flag.actionTags = ["rune"];
  await areas.apply(region, flag, farToken, "area.entered");
  assert.notEqual(scene.regions[0], region);
  assert.deepEqual(scene.regions[0].flags.wildpath.area.actionTags, ["rune"], "ends.ownAreas picks it by its Action's tags still");
  assert.deepEqual(scene.regions[0].flags.wildpath.area.persistence.duration, {unit: "round", value: 6},
    "a number areaExpired reads");
});

test("a glyph whose last spring also deals the last of its damage budget still leaves its area", async t => {
  const {scene, targetActor, far, farToken, player, areas, intent} = lastingAreaFixture(t, {triggers: [{on: ["area.entered"], action: BURNING}],
    persistence: {budget: {damage: 4, springs: 1, leaves: EMBERS}}});
  await player.declareActionIntent({...intent, area: {points: [{x: 225, y: 25}]}});
  const [region] = scene.regions;
  assert.equal((await areas.apply(region, region.flags.wildpath.area, farToken, "area.entered")).length, 2, "its own burn, then its leavings'");
  assert.equal(scene.regions.length, 1);
  assert.notEqual(scene.regions[0], region, "its leavings stand in its place");
  assert.deepEqual([health(targetActor), health(far)], [26, 16], "the mover burns twice, the target once as the leavings appear");
});

test("two creatures stepping onto a one-spring glyph at once spring it once (its count is queued per area)", async t => {
  const {scene, targetActor, far, targetToken, farToken, player, areas, intent} = lastingAreaFixture(t,
    glyph({trigger: {on: ["area.entered"], action: BURNING}}));
  await player.declareActionIntent({...intent, area: {points: [{x: 225, y: 25}]}});
  const [region] = scene.regions;
  // A server round trip: one step's count is not back on the Region before the other step reads it.
  const write = region.update;
  region.update = async function (changes, operation) {
    await new Promise(resolve => setTimeout(resolve, 5));
    return write.call(this, changes, operation);
  };
  const flag = region.flags.wildpath.area;
  const states = await Promise.all([targetToken, farToken].map(token => areas.apply(region, flag, token, "area.entered")));
  assert.deepEqual(states.map(list => list.length), [1, 0], "the first burns, the second finds it spent");
  assert.deepEqual([health(targetActor), health(far), scene.regions.length], [26, 24, 0], "and it ended");
});

test("a glyph ended before it springs leaves nothing; one spring on a caster's turn passes the creatures after it by", async t => {
  const dispelled = lastingAreaFixture(t, glyph({leaves: EMBERS}));
  await dispelled.player.declareActionIntent({...dispelled.intent, area: {points: [{x: 225, y: 25}]}});
  const [region] = dispelled.scene.regions;
  await endArea(dispelled.areas, region);
  await dispelled.areas.apply(region, region.flags.wildpath.area, dispelled.farToken, "area.entered");
  assert.deepEqual([dispelled.scene.regions.length, health(dispelled.targetActor)], [0, 30], "Dispel Magic first: no leavings");

  const {scene, targetActor, far, farToken, sourceToken, player, areas, intent, game} = lastingAreaFixture(t,
    glyph({trigger: {on: ["turn.ended"], turnOf: "source", action: BURNING}}));
  await player.declareActionIntent({...intent, area: {points: [{x: 125, y: 25}]}});
  farToken.getOccupiedGridSpaceOffsets = () => [{i: 3, j: 0}];
  assert.equal((await endTurn(areas, game, sourceToken, 0)).length, 1, "one Action");
  assert.deepEqual([health(targetActor), health(far), scene.regions.length], [20, 30, 0],
    "the target (the cast's 6, then 4) springs it; the creature after it is passed by, and it ended");
});

test("a caster-turn trigger giving what it holds only while in the area resolves once per creature, each stamped with its Region", async t => {
  const webs = {on: ["turn.ended"], turnOf: "source", action: {schemaVersion: 1, id: "action:webs", label: "Webs", costs: {allOf: []},
    effects: [{id: "stuck", type: "condition", conditionId: "restrained", metadata: {endsWhen: "leavesArea"}}]}};
  const {scene, targetActor, far, farToken, sourceToken, player, areas, intent, game} = lastingAreaFixture(t, {triggers: [webs]});
  await player.declareActionIntent({...intent, area: {points: [{x: 125, y: 25}]}});
  farToken.getOccupiedGridSpaceOffsets = () => [{i: 3, j: 0}];
  assert.equal((await endTurn(areas, game, sourceToken, 0)).length, 2, "one Action per creature");
  for ( const actor of [targetActor, far] ) {
    assert.deepEqual([...actor.effects].filter(effect => effect.system?.type === "restrained")
      .map(effect => effect.flags?.wildpath?.conditionEffect?.metadata?.regionId), [scene.regions[0].id]);
  }
});

test("once per turn keys a move on the creature's own combat, as its turn does, not the one the GM's tracker shows", async t => {
  const {scene, targetActor, targetToken, player, areas, intent, game} = lastingAreaFixture(t, {on: ["area.entered", "turn.started"]});
  await player.declareActionIntent({...intent, area: {points: [{x: 125, y: 25}]}});
  const [region] = scene.regions;
  const flag = region.flags.wildpath.area;
  const own = {id: "combat-own", round: 3, turn: 0, started: true, combatants: [{tokenId: targetToken.id, sceneId: scene.id}]};
  game.combats = [game.combat, own];
  await areas.onTurn("turn.started", {combatant: {token: targetToken, combat: own}, context: {round: 3, turn: 0}});
  assert.equal(targetActor.system.resources.health.value, 20, "starting its turn in its own combat");
  assert.deepEqual(await areas.apply(region, flag, targetToken, "area.entered"), [], "stepping out and back in the same turn");
  assert.equal(targetActor.system.resources.health.value, 20);
});

test("a Heavily Obscured lasting area (Fog Cloud) hides a creature in it from sight, but not from Blindsight", async t => {
  const {areaObscurityAt} = await import("../module/adapters/foundry-v14-persistent-areas.mjs");
  const heavilyObscuredAt = token => areaObscurityAt(token) === "heavily";
  const {attackSight} = await import("../module/adapters/foundry-v14-senses.mjs");
  const {scene, targetToken, farToken, player, intent} = lastingAreaFixture(t);
  await player.declareActionIntent({...intent, area: {points: [{x: 125, y: 25}]}});
  const [region] = scene.regions;
  assert.equal(heavilyObscuredAt(targetToken), false, "an area that doesn't obscure hides nothing");
  region.flags.wildpath.area.persistence.obscures = "heavily";
  assert.deepEqual([heavilyObscuredAt(targetToken), heavilyObscuredAt(farToken)], [true, false]);
  const {obscurityAt} = await import("../module/adapters/foundry-v14-senses.mjs");
  assert.deepEqual([areaObscurityAt(targetToken), obscurityAt(targetToken), obscurityAt(farToken)], ["heavily", "heavily", null]);
  // A Lightly Obscured area (Web) hides no one, but obscures a creature in it in Bright Light (Nature's Mantle).
  region.flags.wildpath.area.persistence.obscures = "lightly";
  assert.deepEqual([heavilyObscuredAt(targetToken), areaObscurityAt(targetToken), obscurityAt(targetToken), obscurityAt(farToken)],
    [false, "lightly", "lightly", null]);
  region.flags.wildpath.area.persistence.obscures = "heavily";
  // Its area's flag keeps either degree it was cast with.
  const web = lastingAreaFixture(t, {obscures: "lightly"});
  await web.player.declareActionIntent({...web.intent, area: {points: [{x: 125, y: 25}]}});
  assert.equal(web.scene.regions[0].flags.wildpath.area.persistence.obscures, "lightly");
  const creature = senses => ({statuses: new Set(), system: {senses}});
  const sight = senses => attackSight({attacker: creature(senses), target: creature({}), attackerToken: farToken, targetToken, distance: 10});
  assert.deepEqual(sight({truesight: 120}), {seesTarget: false, seenByTarget: false, targetHidden: true, attackerHidden: true},
    "Truesight doesn't see through fog, and the one in it sees nothing out");
  // Fog sight sees in and out within its range; one's own areas only for the creature that made them; the other still doesn't see.
  assert.deepEqual([sight({fogSight: 60}), sight({fogSight: 5}).seesTarget, sight({fogSight: 60, blindBeyond: 5}).seesTarget],
    [{seesTarget: true, seenByTarget: false, targetHidden: false, attackerHidden: true}, false, false]);
  const maker = uuid => attackSight({attacker: creature({}), target: {...creature({ownAreaSight: 60}), uuid}, attackerToken: farToken, targetToken, distance: 10});
  assert.deepEqual([maker(region.flags.wildpath.area.sourceActorRef).seenByTarget, maker("Actor.other").seenByTarget], [true, false]);
  assert.equal(maker(region.flags.wildpath.area.sourceActorRef).seesTarget, false);
  assert.equal(sight({blindsight: 30}).seesTarget, true, "Blindsight within range ignores it");
});

test("a lasting area keeps the slot it was cast with: its stored repeat is the configured one (3d10)", async t => {
  const {scene, areas, sourceToken} = lastingAreaFixture(t);
  const fields = [{i: 2, j: 0}];
  const repeat = dice => ({schemaVersion: 1, id: "action:moonbeam:lasting", costs: {allOf: []}, save: {ability: "fortitude", dc: {value: 15}},
    damage: [{id: "damage-1", expression: {type: "dice", number: dice, faces: 10}, damageType: "radiant"}]});
  const moonbeam = dice => ({id: "action:moonbeam", label: "Moonbeam", area: {shape: "radial", size: {value: 5, unit: "ft"},
    persistence: {duration: {unit: "round", value: 10}, triggers: [{on: ["area.entered", "turn.ended"], action: repeat(dice)}]}}});
  const region = await areas.create({options: {persistentArea: {footprint: {topology: "square", fields}, definition: moonbeam(2),
    sourceTokenId: sourceToken.id, sceneId: scene.id}}, state: {configuration: {castingLevel: 3, effectiveDefinition: moonbeam(3)}}});
  const [trigger] = region.flags.wildpath.area.persistence.triggers;
  assert.deepEqual([trigger.action.damage[0].expression.number, region.flags.wildpath.area.castLevel], [3, 3]);
});

test("moving a lasting area takes its fields and its cast level along, and a creature it moves onto saves", async t => {
  const {scene, areas, sourceToken, targetActor, targetToken} = lastingAreaFixture(t, {on: ["area.entered"]});
  const region = await areas.create({options: {persistentArea: {footprint: {topology: "square", fields: [{x: 9, y: 9}]},
    definition: {id: "action:burn", label: "Burn", area: {shape: "radial", size: {value: 5, unit: "ft"}, persistence: {
      duration: {unit: "round", value: 10}, triggers: [{on: ["area.entered"], action: BURNING}]}}},
    sourceTokenId: sourceToken.id, sceneId: scene.id}}, state: {configuration: {castingLevel: 3}}});
  const health = targetActor.system.resources.health.value;
  // Onto the target's own field: it enters the area ("when it moves into its space").
  const onto = createFoundryV14TacticalGridAdapter({scene}).tokenToFootprint(targetToken).footprint.fields;
  await areas.move({options: {areaMove: {sceneId: scene.id, regionId: region.id, fields: onto}}});
  assert.deepEqual(region.flags.wildpath.area.fields, onto, "the area's fields are where it was moved");
  assert.equal(region.shapes[0].offsets.length, onto.length, "and Foundry draws it there");
  assert.equal(targetActor.system.resources.health.value, health - 4, "the creature it moved onto takes its damage");
  assert.equal(region.flags.wildpath.area.persistence.triggers[0].action.id, BURNING.id, "its triggers go with it");
});

test("a lasting area's blocks: a list of wall senses, on an area placed where it stays only", () => {
  const area = (persistence, shape="wall") => ({schemaVersion: 1, id: "action:a", label: "A", costs: {allOf: []}, targeting: {type: "area"},
    area: {shape, size: {value: 30, unit: "ft"}, persistence}});
  const reasons = (...args) => validateActionDefinition(area(...args)).errors.map(error => error.path);
  assert.deepEqual(reasons({blocks: ["move", "sight"]}), []);
  assert.deepEqual([reasons({blocks: ["move", "smell"]}), reasons({blocks: []}), reasons({blocks: "move"})],
    [["area.persistence.blocks"], ["area.persistence.blocks"], ["area.persistence.blocks"]], "only Wall senses, at least one");
  assert.deepEqual(reasons({blocks: ["move"]}, "emanation"), ["area.persistence.blocks"], "an emanation moves with its creature");
  assert.deepEqual(reasons({blocks: ["move"], onObject: "on-object"}, "radial"), ["area.persistence.blocks"], "nor one cast on an object");
  const summon = {schemaVersion: 1, id: "action:s", label: "S", costs: {allOf: []}, summon: {actorRef: "Actor.x",
    area: {shape: "emanation", size: {value: 5, unit: "ft"}, persistence: {blocks: ["move"]}}}};
  assert.ok(validateActionDefinition(summon).errors.some(error => error.path === "summon.area.persistence.blocks"), "nor a summon's carried area");
});

test("a lasting area's walls: \"open\" only, not beside blocks, on an area placed where it stays only", () => {
  const area = (persistence, shape="line") => ({schemaVersion: 1, id: "action:a", label: "A", costs: {allOf: []}, targeting: {type: "area"},
    area: {shape, size: {value: 30, unit: "ft"}, persistence}});
  const reasons = (...args) => validateActionDefinition(area(...args)).errors.map(error => error.path);
  assert.deepEqual(reasons({walls: "open"}), []);
  assert.deepEqual([reasons({walls: "block"}), reasons({walls: true})], [["area.persistence.walls"], ["area.persistence.walls"]]);
  assert.deepEqual(reasons({walls: "open", blocks: ["move"]}), ["area.persistence.walls"], "it opens walls or raises its own");
  assert.deepEqual(reasons({walls: "open"}, "emanation"), ["area.persistence.walls"], "an emanation moves with its creature");
  assert.deepEqual(reasons({walls: "open", onObject: "on-object"}, "radial"), ["area.persistence.walls"], "nor one cast on an object");
  const summon = {schemaVersion: 1, id: "action:s", label: "S", costs: {allOf: []}, summon: {actorRef: "Actor.x",
    area: {shape: "emanation", size: {value: 5, unit: "ft"}, persistence: {walls: "open"}}}};
  assert.ok(validateActionDefinition(summon).errors.some(error => error.path === "summon.area.persistence.walls"), "nor a summon's carried area");
});

test("a lasting area's sourceRules are a list of RuleElements the engine knows", () => {
  const extra = {schemaVersion: 1, id: "hit", type: "ExtraDamage", data: {domains: ["damage"], expression: {type: "dice", number: 2, faces: 8},
    damageTypes: ["acid", "cold"]}};
  const reasons = sourceRules => validateActionDefinition({schemaVersion: 1, id: "action:a", label: "A", costs: {allOf: []},
    targeting: {type: "area"}, area: {shape: "emanation", size: {value: 15, unit: "ft"}, persistence: {sourceRules}}}).errors.map(error => error.path);
  assert.deepEqual([reasons([extra]), reasons(undefined)], [[], []]);
  assert.deepEqual([reasons(extra), reasons([{schemaVersion: 1, id: "x", type: "Unknown", data: {}}])],
    [["area.persistence.sourceRules"], ["area.persistence.sourceRules.0"]]);
});

test("includesSpace is a boolean on an area that surrounds a Token, a size-0 lasting emanation does not need it, and mover is \"anchor\" or \"creature\" on its entering or leaving", () => {
  const area = (persistence, shape="emanation", size=5) => ({schemaVersion: 1, id: "action:a", label: "A", costs: {allOf: []},
    targeting: {type: "area"}, area: {shape, size: {value: size, unit: "ft"}, persistence}});
  const reasons = (...args) => validateActionDefinition(area(...args)).errors.map(error => error.path);
  assert.deepEqual([reasons({includesSpace: true}), reasons({includesSpace: false}), reasons({includesSpace: true, onObject: "o"}, "radial"),
    reasons({includesSpace: "yes"}), reasons({includesSpace: true}, "radial")],
  [[], [], [], ["area.persistence.includesSpace"], ["area.persistence.includesSpace"]],
  "a boolean, true only on an emanation or an area cast on an object");
  // An area covering nobody still sheds its light and holds concentration (shedLight), so size 0 alone is valid.
  const light = {light: {bright: 20, dim: 40}, concentration: true};
  assert.deepEqual([reasons(light, "emanation", 0), reasons({includesSpace: true}, "emanation", 0)], [[], []],
    "a size-0 lasting emanation that only sheds light from its creature");
  const summon = {schemaVersion: 1, id: "action:s", label: "S", costs: {allOf: []}, summon: {actorRef: "Actor.x",
    area: {shape: "emanation", size: {value: 0, unit: "ft"}, persistence: {light: {bright: 10, dim: 20}}}}};
  assert.deepEqual(validateActionDefinition(summon).errors.filter(error => error.path.startsWith("summon.area")), [], "a summon's carried area of size 0 too");
  const trigger = (fields, on=["area.entered"]) => ({includesSpace: true, triggers: [{on, action: BURNING, ...fields}]});
  assert.deepEqual([reasons(trigger({mover: "anchor"})), reasons(trigger({mover: "anchor"}, ["area.exited", "area.entered"])),
    reasons(trigger({mover: "anchor"}, ["area.entered"]), "radial").filter(path => path.endsWith("mover")),
    reasons(trigger({mover: "anchor"}, ["area.entered", "turn.started"])), reasons(trigger({mover: "other"})),
    reasons(trigger({mover: "creature"})), reasons(trigger({mover: "creature"}, ["turn.ended"]))],
  [[], [], ["area.persistence.triggers.0.mover"], ["area.persistence.triggers.0.mover"], ["area.persistence.triggers.0.mover"],
    [], ["area.persistence.triggers.0.mover"]],
  "only \"anchor\" or \"creature\", only on entering or leaving, only on an area that moves with its Token");
});

/**
 * A lasting area fixture whose Scene keeps Wall documents and whose Tokens move: each Token's footprint follows its x/y
 * (50-px fields, field {x, y} the offset {i: x, j: y}) and its update moves it.
 */
function walledAreaFixture(t, options) {
  const fixture = lastingAreaFixture(t, options);
  const {scene} = fixture;
  const created = scene.createEmbeddedDocuments;
  scene.walls = [];
  fixture.log = [];
  scene.createEmbeddedDocuments = async (type, data) => {
    if ( type !== "Wall" ) return created(type, data);
    fixture.log.push("walls");
    const walls = data.map((source, index) => ({id: `wall-${scene.walls.length + index + 1}`, ...structuredClone(source)}));
    scene.walls.push(...walls);
    return walls;
  };
  scene.deleteEmbeddedDocuments = async (type, ids) => {
    assert.equal(type, "Wall");
    await null; // a database round trip, as Foundry's
    // Foundry refuses to delete a document that is already gone.
    assert.ok(ids.every(id => scene.walls.some(wall => wall.id === id)), `no wall is deleted twice: ${ids}`);
    scene.walls = scene.walls.filter(wall => !ids.includes(wall.id));
  };
  scene.updateEmbeddedDocuments = async (type, updates) => {
    assert.equal(type, "Wall");
    for ( const {_id, ...changes} of updates ) {
      const wall = scene.walls.find(entry => entry.id === _id);
      for ( const [path, value] of Object.entries(changes) ) {
        const keys = path.split(".");
        const last = keys.pop();
        keys.reduce((node, key) => (node[key] ??= {}), wall)[last] = value;
      }
    }
  };
  Object.assign(scene.grid, {getTopLeftPoint: ({i, j}) => ({x: i * 50, y: j * 50}),
    measurePath: ([a, b]) => ({distance: Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y)) / 50 * 5})});
  for ( const token of scene.tokens ) Object.assign(token, {width: 1, height: 1, updates: [],
    getCenterPoint(data={}) { return {x: (data.x ?? this.x) + 25, y: (data.y ?? this.y) + 25}; },
    getOccupiedGridSpaceOffsets(data={}) { return [{i: Math.floor((data.x ?? this.x) / 50), j: Math.floor((data.y ?? this.y) / 50)}]; },
    async update(data, operation) {
      fixture.log.push(`moved ${this.id}`);
      this.updates.push({data, operation});
      Object.assign(this, data);
    }});
  return fixture;
}

/** A Wall of Ice-like area: three fields down column 3, blocking movement and sight. */
const ICE_WALL = {id: "action:ice-wall", label: "Ice Wall", area: {shape: "wall", size: {value: 15, unit: "ft"},
  persistence: {duration: {unit: "round", value: 10}, blocks: ["move", "sight"]}}};
const ICE_FIELDS = [{x: 3, y: 2}, {x: 3, y: 3}, {x: 3, y: 4}];

test("a blocking area (persistence.blocks) pushes the creatures in it aside, then walls its outline; its Region's end removes only its walls", async t => {
  const fixture = walledAreaFixture(t);
  const {scene, areas, sourceToken, targetToken} = fixture;
  sourceToken.level = "level-1";
  Object.assign(targetToken, {x: 150, y: 150, level: "level-1"});
  scene.walls.push({id: "hand-drawn", c: [0, 0, 0, 50], flags: {}}, {id: "other-area", c: [0, 0, 50, 0], flags: {wildpath: {areaRegion: "region-9"}}});
  const region = await areas.create({options: {persistentArea: {footprint: {topology: "square", fields: ICE_FIELDS}, definition: ICE_WALL,
    sourceTokenId: sourceToken.id, sceneId: scene.id}}, state: {configuration: {}}});
  assert.deepEqual(region.flags.wildpath.area.persistence.blocks, ["move", "sight"], "its flag keeps what its walls block");
  assert.deepEqual(fixture.log, ["moved target-token", "walls"], "the creature steps out before any wall stands");
  assert.deepEqual(targetToken.updates.map(update => [update.data, update.operation.wildpath.movementKind]), [[{x: 100, y: 100}, "forced"]],
    "to the nearest free space beside the wall (field 2, 2: not one of its own), as forced movement");
  const own = scene.walls.filter(wall => wall.flags?.wildpath?.areaRegion === region.id);
  assert.equal(own.length, 16, "three fields in a column: eight outline edges, a movement wall and a sight wall on each");
  assert.deepEqual([...new Set(own.map(wall => [wall.move, wall.sight, wall.light, wall.sound, wall.dir === 0, wall.levels.join()].join()))].sort(),
    ["0,20,0,0,false,level-1", "20,0,0,0,true,level-1"], "movement both ways, sight only out of it, on the caster's Level");
  assert.equal(coverBetween({source: {...sourceToken, x: 0, y: 150}, target: {...targetToken, x: 250, y: 150},
    collides: foundrySightCollision(scene)}), "total", "its sight walls are cover, no curtain's");
  assert.equal(scene.walls.length, 18);
  await areas.onRegionDeleted(region);
  assert.deepEqual(scene.walls.map(wall => wall.id), ["hand-drawn", "other-area"], "a hand-drawn wall and another area's stay");
});

test("Prismatic Wall falls layer by layer to Actions a player aims at it, each only in its turn; one with no roll reaches it too (SRD)", async t => {
  const {triggers, endsWhenReached, dispellable} = srdItem("prismatic-wall-create-wall-phbsplPrismaticW").system.definition.area.persistence;
  const {scene, action, intent, player, gm} = lastingAreaFixture(t, {triggers, persistence: {endsWhenReached, dispellable}});
  for ( const token of scene.tokens ) token.getCenterPoint = () => ({x: token.x + 25, y: token.y + 25});
  await player.declareActionIntent({...intent, area: {points: [{x: 125, y: 25}]}});
  const aim = async (tags, damageType, value, targeting={type: "single", required: true}) => {
    action.system.definition = {schemaVersion: 1, id: "action:aimed", label: "Aimed", tags, costs: {allOf: []}, range: {type: "ranged", normal: {value: 60, unit: "ft"}},
      targeting, ...(damageType ? {damage: [{id: "d", expression: {type: "constant", value}, damageType}]} : {}), ...(targeting.required ? {} : {ends: {areas: true, spells: "slot"}})};
    const {resolutionId} = await player.declareActionIntent({...intent, targetRefs: [], untargeted: true, dispelArea: {regionId: scene.regions[0]?.id}});
    await settled();
    return [gm.getRecord(resolutionId)?.state.status ?? "refused", scene.regions[0]?.flags.wildpath.area.persistence.triggers.filter(({on}) => on.length).length ?? 0];
  };
  const dispel = () => aim(["spell:dispel-magic"], null, 0, {type: "single", required: false});
  assert.deepEqual(await dispel(), ["refused", 7], "Dispel Magic first");
  assert.deepEqual(await aim([], "force", 60), ["refused", 7], "the third layer's end before the first's");
  assert.deepEqual(await aim([], "cold", 24), ["completed", 7]);
  assert.deepEqual(await aim([], "cold", 25), ["completed", 6]);
  assert.deepEqual(await aim(["wind"]), ["completed", 5], "a wind that rolls nothing and else needs a target");
  for ( const [args, left] of [[[[], "force", 60], 4], [[["spell:passwall"]], 3], [[[], "fire", 25], 2], [[["spell:daylight"]], 1]] ) {
    assert.deepEqual(await aim(...args), ["completed", left]);
  }
  assert.deepEqual(await dispel(), ["completed", 0]);
  assert.deepEqual(scene.regions, []);
});

test("a barrier nothing crosses either way (Forcecage) leaves no creature across its edge: one partly in it steps out, one wholly in it or that it does not bar stays", async t => {
  const fields = Array.from({length: 16}, (_, index) => ({x: 3 + Math.floor(index / 4), y: 3 + (index % 4)}));
  const cage = bars => ({id: "action:cage", label: "Cage", area: {shape: "cube", size: {value: 20, unit: "ft"}, persistence: {bars}}});
  const both = {moves: ["voluntary", "forced"], way: "both"};
  const moves = async (bars, x) => {
    const {scene, areas, sourceToken, targetToken} = walledAreaFixture(t);
    Object.assign(targetToken, {x, y: 200, width: 2, height: 2, getOccupiedGridSpaceOffsets(data={}) {
      const [i, j] = [Math.floor((data.x ?? this.x) / 50), Math.floor((data.y ?? this.y) / 50)];
      return [{i, j}, {i: i + 1, j}, {i, j: j + 1}, {i: i + 1, j: j + 1}];
    }});
    await areas.create({options: {persistentArea: {footprint: {topology: "square", fields}, definition: cage(bars),
      sourceTokenId: sourceToken.id, sceneId: scene.id}}, state: {configuration: {}}});
    return targetToken.updates.map(update => [update.data.x, update.operation.wildpath.movementKind]);
  };
  assert.deepEqual(await moves(both, 100), [[50, "forced"]], "half in it: out");
  assert.deepEqual(await moves(both, 150), [], "wholly in it: trapped");
  assert.deepEqual(await moves({...both, way: "in"}, 100), [], "a ward one may leave pushes nobody");
  assert.deepEqual(await moves({...both, moves: ["voluntary"]}, 100), [], "nor one only walking is barred by");
  assert.deepEqual(await moves({...both, who: {equals: {path: "actor.name", value: "Nobody"}}}, 100), [], "nor one it does not bar");
});

test("a blocking area's walls stand the whole height of its Level: a flier above its band steps out, a creature on another Level stays", async t => {
  const band = {...ICE_WALL, area: {...ICE_WALL.area, persistence: {...ICE_WALL.area.persistence, elevation: {bottom: 0, top: 10}}}};
  for ( const [level, moved] of [["level-1", 1], ["level-2", 0]] ) {
    const {scene, areas, sourceToken, targetToken} = walledAreaFixture(t);
    sourceToken.level = "level-1";
    Object.assign(targetToken, {x: 150, y: 150, elevation: 30, level});
    await areas.create({options: {persistentArea: {footprint: {topology: "square", fields: ICE_FIELDS}, definition: band,
      sourceTokenId: sourceToken.id, sceneId: scene.id}}, state: {configuration: {}}});
    assert.equal(targetToken.updates.length, moved, `on ${level}`);
  }
});

test("a blocking area pushes no creature on another plane than its caster: an Ethereal one stays, until the caster is Ethereal too", async t => {
  for ( const [casterStatuses, moved] of [[[], 0], [["ethereal"], 1]] ) {
    const fixture = walledAreaFixture(t);
    const {scene, areas, sourceToken, targetToken} = fixture;
    Object.assign(targetToken, {x: 150, y: 150});
    targetToken.actor.statuses = new Set(["ethereal"]);
    sourceToken.actor.statuses = new Set(casterStatuses);
    await areas.create({options: {persistentArea: {footprint: {topology: "square", fields: ICE_FIELDS}, definition: ICE_WALL,
      sourceTokenId: sourceToken.id, sceneId: scene.id}}, state: {configuration: {}}});
    assert.equal(targetToken.updates.length, moved, `a caster with [${casterStatuses}]`);
    assert.ok(fixture.log.includes("walls"), "the walls stand either way");
  }
});

test("a blocking area pushes no Token its rules leave untouched by the area's Action: an object (another wall's section) stays", async t => {
  const fixture = walledAreaFixture(t);
  const {scene, areas, sourceToken, targetToken} = fixture;
  Object.assign(targetToken, {x: 150, y: 150});
  targetToken.actor.unaffectingRule = definition => unaffectingRule([{ruleElements: [OBJECT_RULE], source: {name: "Section"}}], definition);
  await areas.create({options: {persistentArea: {footprint: {topology: "square", fields: ICE_FIELDS}, definition: ICE_WALL,
    sourceTokenId: sourceToken.id, sceneId: scene.id}}, state: {configuration: {}}});
  assert.deepEqual(fixture.log, ["walls"], "the walls stand, the object is not moved");
});

test("an area without blocks raises no walls and moves nobody, as before", async t => {
  const fixture = walledAreaFixture(t);
  const {scene, areas, sourceToken, targetToken} = fixture;
  Object.assign(targetToken, {x: 150, y: 150});
  const {blocks: _blocks, ...persistence} = ICE_WALL.area.persistence;
  await areas.create({options: {persistentArea: {footprint: {topology: "square", fields: ICE_FIELDS},
    definition: {...ICE_WALL, area: {...ICE_WALL.area, persistence}}, sourceTokenId: sourceToken.id, sceneId: scene.id}}, state: {configuration: {}}});
  assert.deepEqual([fixture.log, scene.walls], [[], []]);
});

test("a blocking area stays where it was made: a GM drag is drawn back, and its Action's move is refused before anything is spent", async t => {
  const fixture = walledAreaFixture(t);
  const {scene, areas, sourceToken} = fixture;
  const warned = t.mock.method(console, "warn", () => {});
  const region = await areas.create({options: {persistentArea: {footprint: {topology: "square", fields: ICE_FIELDS}, definition: ICE_WALL,
    sourceTokenId: sourceToken.id, sceneId: scene.id}}, state: {configuration: {}}});
  const drawn = structuredClone(region.shapes);
  region.shapes = [{type: "grid", offsets: [{i: 9, j: 9}]}];
  assert.deepEqual(await areas.onRegionUpdated(region, {shapes: region.shapes}), []);
  assert.deepEqual([region.shapes, region.flags.wildpath.area.fields], [drawn, ICE_FIELDS], "drawn back on its own fields");
  assert.match(String(warned.mock.calls.at(-1)?.arguments[0]), /WILDPATH\.NOTICE\.AreaFixed/, "and the GM is told");
  // Without blocks the drag moves it, as before.
  delete region.flags.wildpath.area.persistence.blocks;
  region.shapes = [{type: "grid", offsets: [{i: 9, j: 9}]}];
  await areas.onRegionUpdated(region, {shapes: region.shapes});
  assert.deepEqual(region.flags.wildpath.area.fields, [{x: 9, y: 9}]);
  region.flags.wildpath.area.persistence.blocks = ["move"];

  const mover = {schemaVersion: 1, id: "action:move-wall", label: "Move Wall", costs: {allOf: [{capability: ECONOMY_CAPABILITIES.ACTION, amount: 1}]},
    targeting: {type: "none"}, moveArea: {of: ICE_WALL.id, distance: 60}};
  const moving = syntheticRuntimeFixture(t, mover);
  moving.scene.grid.measurePath = ([a, b]) => ({distance: Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y)) / 50 * 5});
  moving.scene.regions = [{...region, flags: {wildpath: {area: {...region.flags.wildpath.area, sourceActorRef: moving.sourceActor.uuid,
    fields: ICE_FIELDS, shape: "radial", size: 5}}}}];
  const use = () => foundryActionIntentToStagedOptions({senderUserId: "player-a", game: moving.game,
    intent: {...moving.intent, area: {points: [{x: 175, y: 175}]}}});
  const refused = await use();
  assert.deepEqual([refused.ok, refused.reason], [false, "WILDPATH.REFUSAL.AreaFixed"]);
  assert.equal(moving.sourceActor.system.resources.action.value, 1, "its Action is not spent");
  delete moving.scene.regions[0].flags.wildpath.area.persistence.blocks;
  const moved = await use();
  assert.equal(moved.ok, true, `an area without blocks moves: ${moved.reason}`);
  // A ring is laid out at its new place as hollow as it was made (its flag's width).
  Object.assign(moving.scene.regions[0].flags.wildpath.area, {size: 10, width: 5});
  const ring = await use();
  assert.equal(ring.options.areaMove.fields.length, 25 - 9, "a 5x5 block less its 3x3 middle");
  delete moving.scene.regions[0].flags.wildpath.area.width;
  assert.equal((await use()).options.areaMove.fields.length, 25, "filled without one");
});

/** Wall of Ice-like sections: 10 feet each, AC 12 and 30 HP, immune to cold and vulnerable to fire. */
const ICE_SECTIONS = {size: 10, ac: 12, hp: 30, ruleElements: [
  {schemaVersion: 1, id: "section-immune", type: "GrantImmunity", data: {damageTypes: ["cold"]}},
  {schemaVersion: 1, id: "section-vulnerable", type: "GrantVulnerability", data: {damageTypes: ["fire"]}}]};

/** walledAreaFixture whose Scene also makes and deletes Tokens, and whose Actor class makes world Actors (game.actors). */
function sectionedFixture(t) {
  const fixture = walledAreaFixture(t);
  const {scene, game} = fixture;
  const [create, remove] = [scene.createEmbeddedDocuments, scene.deleteEmbeddedDocuments];
  scene.createEmbeddedDocuments = async (type, data) => {
    if ( type !== "Token" ) return create(type, data);
    fixture.log.push("tokens");
    const tokens = data.map((source, index) => ({id: `section-${scene.tokens.length + index + 1}`, parent: scene, ...structuredClone(source)}));
    scene.tokens.push(...tokens);
    return tokens;
  };
  scene.deleteEmbeddedDocuments = async (type, ids) => {
    if ( type !== "Token" ) return remove(type, ids);
    assert.ok(ids.every(id => scene.tokens.some(token => token.id === id)), `no Token is deleted twice: ${ids}`);
    for ( const id of ids ) scene.tokens.splice(scene.tokens.findIndex(token => token.id === id), 1);
  };
  game.actors = new Map();
  const saved = globalThis.CONFIG;
  t.after(() => { globalThis.CONFIG = saved; });
  globalThis.CONFIG = {...(saved ?? {}), Actor: {documentClass: {async create(data) {
    fixture.log.push("actor");
    const actor = {id: `actor-${game.actors.size + 1}`, source: structuredClone(data),
      async getTokenDocument(tokenData, {parent}) {
        assert.equal(parent, scene);
        return {toObject: () => ({...structuredClone(data.prototypeToken), actorId: this.id, ...structuredClone(tokenData)})};
      },
      async delete() { game.actors.delete(this.id); }};
    game.actors.set(actor.id, actor);
    return actor;
  }}}};
  return fixture;
}

test("a wall in sections (persistence.sections): one object Actor, a Token and its own walls per section; its Region's end removes them all", async t => {
  const fixture = sectionedFixture(t);
  const {scene, areas, sourceToken, targetToken, game} = fixture;
  sourceToken.level = "level-1";
  Object.assign(targetToken, {x: 150, y: 150, level: "level-1"});
  scene.walls.push({id: "hand-drawn", c: [0, 0, 0, 50], flags: {}});
  const definition = {...ICE_WALL, area: {...ICE_WALL.area, persistence: {...ICE_WALL.area.persistence, sections: ICE_SECTIONS}}};
  const region = await areas.create({options: {persistentArea: {footprint: {topology: "square", fields: ICE_FIELDS}, definition,
    sourceTokenId: sourceToken.id, sceneId: scene.id}}, state: {configuration: {}}});
  assert.deepEqual(fixture.log, ["moved target-token", "actor", "tokens", "walls"], "the creature steps out before anything stands");
  assert.deepEqual(region.flags.wildpath.area.persistence.sections, ICE_SECTIONS, "its flag keeps the sections");
  const actor = game.actors.get(region.flags.wildpath.area.sectionActorId);
  assert.deepEqual(actor.source, objectActorData(ICE_SECTIONS, "Ice Wall"));
  const sections = scene.tokens.filter(token => token.flags?.wildpath?.section);
  assert.deepEqual(sections.map(token => [token.x, token.y, token.width, token.height]), [[150, 100, 1, 2], [150, 200, 1, 1]],
    "three fields in 10-foot sections: one over the first two, one over the last");
  assert.deepEqual(sections.map(token => [token.flags.wildpath.section, token.flags.wildpath.leavesAtDeath, token.actorId,
    token.actorLink, token.disposition, token.level]),
  [[{regionId: region.id, index: 0}, true, actor.id, false, 0, "level-1"], [{regionId: region.id, index: 1}, true, actor.id, false, 0, "level-1"]],
  "unlinked and neutral, each knowing its section, and leaving at its death");
  assert.deepEqual(sections.map(token => token.texture?.src), [OBJECT_IMG, OBJECT_IMG], "a standing object's image, not the creature silhouette");
  const own = section => scene.walls.filter(wall => (wall.flags?.wildpath?.areaRegion === region.id) && (wall.flags.wildpath.section === section));
  assert.deepEqual([own(0).length, own(1).length], [12, 8], "each section's own outline, a movement and a sight wall per edge");
  assert.equal(scene.walls.length, 21);
  scene.tokens.push({id: "bystander", flags: {}});
  await areas.onRegionDeleted(region);
  assert.deepEqual(scene.walls.map(wall => wall.id), ["hand-drawn"], "its walls go, a hand-drawn one stays");
  assert.equal(scene.tokens.some(token => token.flags?.wildpath?.section), false, "its sections' Tokens go");
  assert.ok(scene.tokens.some(token => token.id === "bystander"));
  assert.equal(game.actors.size, 0, "and the Actor they stood for");
});

/** A sectioned Ice Wall cast in sectionedFixture: its Region, its section Tokens and a helper for a section's walls. */
async function castSections(fixture) {
  const {scene, areas, sourceToken} = fixture;
  sourceToken.level = "level-1";
  scene.walls.push({id: "hand-drawn", c: [0, 0, 0, 50], flags: {}});
  const definition = {...ICE_WALL, area: {...ICE_WALL.area, persistence: {...ICE_WALL.area.persistence, sections: ICE_SECTIONS}}};
  const region = await areas.create({options: {persistentArea: {footprint: {topology: "square", fields: ICE_FIELDS}, definition,
    sourceTokenId: sourceToken.id, sceneId: scene.id}}, state: {configuration: {}}});
  const own = section => scene.walls.filter(wall => (wall.flags?.wildpath?.areaRegion === region.id) && (wall.flags.wildpath.section === section));
  return {region, sections: scene.tokens.filter(token => token.flags?.wildpath?.section), own};
}

test("a section's Token deleted opens that section: its own walls go, its neighbour's and a hand-drawn wall stay (wave D A15)", async t => {
  const fixture = sectionedFixture(t);
  const {scene, areas, game, targetToken} = fixture;
  const {region, sections, own} = await castSections(fixture);
  assert.deepEqual([own(0).length, own(1).length], [12, 8]);
  // Foundry's deleteToken hook runs on every client after the Token is gone; only the active GM opens the section.
  await scene.deleteEmbeddedDocuments("Token", [sections[0].id]);
  const activeGM = game.users.activeGM;
  game.users.activeGM = {id: "someone-else"};
  await areas.onTokenDeleted(sections[0]);
  assert.equal(own(0).length, 12, "not on a client other than the active GM");
  game.users.activeGM = activeGM;
  await areas.onTokenDeleted(sections[0]);
  assert.deepEqual([own(0).length, own(1).length], [0, 8], "the section's walls go, its neighbour's stay");
  assert.ok(scene.walls.some(wall => wall.id === "hand-drawn"));
  await areas.onTokenDeleted(targetToken);
  assert.equal(scene.walls.length, 9, "a creature's Token leaving opens nothing");
  // The Region's end then deletes the rest, never a wall twice (the fixture refuses it).
  await areas.onRegionDeleted(region);
  assert.deepEqual(scene.walls.map(wall => wall.id), ["hand-drawn"]);
  await areas.onTokenDeleted(sections[1]);
  assert.deepEqual(scene.walls.map(wall => wall.id), ["hand-drawn"], "a section Token its Region's end removed finds no walls left");
});

test("a pasted copy of a section Token deleted leaves the section standing in its original closed (wave D A15 review)", async t => {
  const fixture = sectionedFixture(t);
  const {scene, areas} = fixture;
  const {sections, own} = await castSections(fixture);
  // Foundry's copy and paste keeps the Token's flags.
  const copy = {...sections[0], id: "section-0-copy", flags: structuredClone(sections[0].flags)};
  scene.tokens.push(copy);
  await scene.deleteEmbeddedDocuments("Token", [copy.id]);
  await areas.onTokenDeleted(copy);
  assert.equal(own(0).length, 12, "the original still stands, so its walls stay");
  await scene.deleteEmbeddedDocuments("Token", [sections[0].id]);
  await areas.onTokenDeleted(sections[0]);
  assert.deepEqual([own(0).length, own(1).length], [0, 8], "the last Token of the section gone opens it");
});

test("a section brought to 0 opens through the death settle step: settleDeaths removes its Token, whose deletion takes its walls (wave D A15)", async t => {
  const fixture = sectionedFixture(t);
  const {scene, areas} = fixture;
  const {sections, own} = await castSections(fixture);
  const section = {uuid: "Scene.scene.Token.section-1.Actor.ice", isToken: true, token: sections[1], effects: [],
    system: {details: {type: "object"}}, items: [{type: "feature", name: "Ice", system: {active: true}}]};
  const dying = createFoundryDying({game: {user: {id: "gm"}, users: {activeGM: {id: "gm"}}, combats: [], actors: [], scenes: []},
    coordinator: {}, resolveAction: async () => ({ok: false}), fromUuid: uuid => (uuid === section.uuid ? section : null),
    // The runtime's removeTokens deletes the Token; Foundry's deleteToken hook then reaches the areas adapter.
    removeTokens: async (parent, ids) => {
      const tokens = ids.map(id => parent.tokens.find(token => token.id === id));
      await parent.deleteEmbeddedDocuments("Token", ids);
      for ( const token of tokens ) await areas.onTokenDeleted(token);
    }});
  await dying.settleDeaths([section.uuid]);
  assert.equal(scene.tokens.includes(sections[1]), false, "its Token leaves at its death");
  assert.deepEqual([own(0).length, own(1).length], [12, 0], "the dead section's walls go; the standing one keeps its own");
});

/** Frigid Air-like: what an opened section leaves, its one trigger on entering and leaving, once a turn. */
const FRIGID_AIR = {...BURNING, id: "action:frigid-air", label: "Frigid Air"};
const FRIGID_LEAVES = {triggers: [{on: ["area.entered", "area.exited"], once: "turn", action: FRIGID_AIR}]};

/** An Ice Wall whose sections leave FRIGID_LEAVES, cast at level 7 in a band, on a Scene that deletes Regions too. */
async function castLeavingSections(fixture, leaves=FRIGID_LEAVES) {
  const {scene, areas, sourceToken} = fixture;
  sourceToken.level = "level-1";
  const remove = scene.deleteEmbeddedDocuments;
  scene.deleteEmbeddedDocuments = async (type, ids) => {
    if ( type !== "Region" ) return remove(type, ids);
    for ( const id of ids ) await scene.regions.find(region => region.id === id).delete();
  };
  const definition = {...ICE_WALL, area: {...ICE_WALL.area, persistence: {...ICE_WALL.area.persistence, elevation: {bottom: 0, top: 10},
    sections: {...ICE_SECTIONS, leaves}}}};
  const region = await areas.create({options: {persistentArea: {footprint: {topology: "square", fields: ICE_FIELDS}, definition,
    sourceTokenId: sourceToken.id, sceneId: scene.id}}, state: {configuration: {castingLevel: 7}}});
  const sections = scene.tokens.filter(token => token.flags?.wildpath?.section);
  const open = async section => {
    await scene.deleteEmbeddedDocuments("Token", [section.id]);
    await areas.onTokenDeleted(section);
  };
  const children = () => scene.regions.filter(entry => entry.flags.wildpath.area.parentRegionId === region.id);
  return {region, sections, open, children};
}

test("an opened section leaves its child area (sections.leaves) over its own fields, with the wall's caster, band, Level and cast level (wave D A16)", async t => {
  const fixture = sectionedFixture(t);
  const {scene, sourceToken} = fixture;
  fixture.game.user.color = "#cc2889";
  const {region, sections, open, children} = await castLeavingSections(fixture);
  assert.deepEqual(region.flags.wildpath.area.persistence.sections.leaves, FRIGID_LEAVES, "the wall's flag keeps what it leaves");
  assert.deepEqual(children(), [], "nothing is left while every section stands");
  await open(sections[0]);
  const [child] = children();
  const flag = child.flags.wildpath.area;
  assert.deepEqual([child.name, flag.actionDefinitionId, flag.sourceTokenId, flag.shape, flag.fields],
    ["Frigid Air", "action:ice-wall:leaves", sourceToken.id, "wall", [{x: 3, y: 2}, {x: 3, y: 3}]], "the first section's two fields");
  assert.deepEqual([flag.band, child.elevation, child.levels, flag.castLevel], [{bottom: 0, top: 10}, {bottom: 0, top: 10}, ["level-1"], 7],
    "the wall's band, Level and cast level, so Dispel Magic sees it as the wall's spell");
  assert.deepEqual([region.color, child.color], ["#cc2889", DERIVED_AREA_COLORS.derived], "drawn in its own colour, not its caster's");
  assert.deepEqual([flag.persistence.triggers, flag.persistence.concentration, flag.persistence.duration], [FRIGID_LEAVES.triggers, false, null],
    "an ordinary lasting area of its triggers, lasting as long as the wall");
  await open(sections[1]);
  assert.deepEqual(children().map(entry => entry.flags.wildpath.area.fields), [[{x: 3, y: 2}, {x: 3, y: 3}], [{x: 3, y: 4}]],
    "each opened section leaves its own");
  assert.equal(scene.regions.length, 3);
});

test("crossing what a section left is one save on a turn; stopping in it and leaving on a later turn is two (Q144 default)", async t => {
  const fixture = sectionedFixture(t);
  const {areas, targetActor, targetToken, game} = fixture;
  const {sections, open, children} = await castLeavingSections(fixture);
  await open(sections[0]);
  const [child] = children();
  const health = () => targetActor.system.resources.health.value;
  const start = health();
  await areas.apply(child, child.flags.wildpath.area, targetToken, "area.entered");
  await areas.apply(child, child.flags.wildpath.area, targetToken, "area.exited");
  assert.equal(health(), start - 4, "in and out on one turn: one save");
  game.combat.turn = 1;
  await areas.apply(child, child.flags.wildpath.area, targetToken, "area.entered");
  assert.equal(health(), start - 8, "it stops in it on its next turn");
  game.combat.turn = 2;
  await areas.apply(child, child.flags.wildpath.area, targetToken, "area.exited");
  assert.equal(health(), start - 12, "and leaving on a later turn saves again");
});

test("outside combat a once-a-turn trigger acts once while its creature stays: crossing what a section left is one save, entering again another", async t => {
  const fixture = sectionedFixture(t);
  const {areas, targetActor, targetToken, game} = fixture;
  const {sections, open, children} = await castLeavingSections(fixture);
  await open(sections[0]);
  const [child] = children();
  game.combat = null;
  const health = () => targetActor.system.resources.health.value;
  const start = health();
  await areas.apply(child, child.flags.wildpath.area, targetToken, "area.entered");
  await areas.apply(child, child.flags.wildpath.area, targetToken, "area.exited");
  assert.equal(health(), start - 4, "in and out: one save, not one for each");
  await areas.apply(child, child.flags.wildpath.area, targetToken, "area.entered");
  assert.equal(health(), start - 8, "its leaving freed it: entering again is another");
});

test("what a section leaves is made as any area: a light it sheds that dispels ends an overlapping weaker Darkness", async t => {
  const fixture = sectionedFixture(t);
  const {scene} = fixture;
  const {sections, open, children} = await castLeavingSections(fixture, {light: {bright: 10, dim: 20, dispels: 3}});
  scene.regions.push({id: "shadow", flags: {wildpath: {area: {fields: [{x: 3, y: 3}], topology: "square", castLevel: 2,
    persistence: {light: {bright: 15, darkness: true}}}}},
  async delete() { scene.regions.splice(scene.regions.indexOf(this), 1); }});
  await open(sections[0]);
  const [child] = children();
  assert.equal(scene.regions.some(region => region.id === "shadow"), false, "the Darkness over the opened space ended");
  assert.equal(scene.lights.get(child.flags.wildpath.area.lightId)?.config.bright, 10, "and its light is shed");
});

test("what a section left ends with its wall, and ending it ends the wall; a section its wall's end removes leaves nothing (wave D A16)", async t => {
  const fixture = sectionedFixture(t);
  const {scene, areas} = fixture;
  const {region, sections, open, children} = await castLeavingSections(fixture);
  await open(sections[0]);
  const [child] = children();
  // Dispel Magic choosing the sheet (endEffectsOnTargets' endArea) ends the wall's Region instead.
  await areas.end(child);
  assert.deepEqual(scene.regions.map(entry => entry.id), [child.id], "the wall's Region is deleted");
  // Foundry's deleteRegion hook: the wall's end takes its walls, its standing section, its Actor and the sheet.
  await areas.onRegionDeleted(region);
  assert.deepEqual([scene.regions, scene.walls.length, scene.tokens.some(token => token.flags?.wildpath?.section)], [[], 0, false]);
  await areas.onTokenDeleted(sections[1]);
  assert.deepEqual(scene.regions, [], "the section its end removed finds no wall Region, so leaves nothing");
});

test("an opened section leaves nothing without leaves, and nothing with its caster's Token gone (the GM is told)", async t => {
  const fixture = sectionedFixture(t);
  const {scene, areas} = fixture;
  const {sections} = await castSections(fixture);
  await scene.deleteEmbeddedDocuments("Token", [sections[0].id]);
  await areas.onTokenDeleted(sections[0]);
  assert.equal(scene.regions.length, 1, "a wall without leaves leaves nothing");
  const other = sectionedFixture(t);
  const warned = t.mock.method(console, "warn", () => {});
  const {sections: leaving, open, children} = await castLeavingSections(other);
  other.scene.tokens.splice(other.scene.tokens.indexOf(other.sourceToken), 1);
  await open(leaving[0]);
  assert.deepEqual(children(), []);
  assert.match(String(warned.mock.calls.at(-1)?.arguments[0]), /WILDPATH\.NOTICE\.AreaLeavesNoCaster/u);
});

test("what a wall's sections leave is a lasting area's persistence on a wall that lasts and stands as the wall does", () => {
  const area = persistence => ({schemaVersion: 1, id: "action:a", label: "A", costs: {allOf: []}, targeting: {type: "area"},
    area: {shape: "wall", size: {value: 30, unit: "ft"}, persistence: {blocks: ["move"], sections: {...ICE_SECTIONS, ...persistence}}}});
  const reasons = persistence => validateActionDefinition(area(persistence)).errors.map(error => error.path);
  assert.deepEqual(reasons({leaves: FRIGID_LEAVES}), []);
  assert.deepEqual(reasons({leaves: {difficultTerrain: {}, obscures: "lightly"}}), [], "rubble or shards, with no trigger");
  assert.deepEqual(reasons({leaves: "frigid"}), ["area.persistence.sections.leaves"]);
  assert.deepEqual([reasons({img: "icons/svg/frozen.svg"}), reasons({img: "worlds/w/ice.WEBP?v=2"}), reasons({img: ""}), reasons({img: 3}),
    reasons({img: "ice"}), reasons({img: "icons/wall.mp4"})],
  [[], [], ...Array(4).fill(["area.persistence.sections"])], "an img is a path Foundry takes as an image");
  assert.deepEqual(reasons({leaves: {triggers: [{on: ["area.left"], action: FRIGID_AIR}]}}), ["area.persistence.sections.leaves.triggers.0.on"],
    "its triggers are checked as any area's");
  for ( const key of ["duration", "concentration", "blocks"] ) {
    const own = {duration: {unit: "round", value: 10}, concentration: true, blocks: ["move"]}[key];
    assert.deepEqual(reasons({leaves: {...FRIGID_LEAVES, [key]: own}}), ["area.persistence.sections.leaves"], `no ${key} of its own`);
  }
});

test("the runtime opens a section from its deleteToken hook", async () => {
  const deleted = [];
  const scene = {id: "scene-a", tokens: [], regions: [], walls: [1, 2].map(section => ({id: `wall-${section}`,
    flags: {wildpath: {areaRegion: "ice", section}}})), deleteEmbeddedDocuments: async (type, ids) => { deleted.push([type, ids]); }};
  const {deleteToken} = await runtimeHooks({...hookGame(), actors: new Map(), scenes: new Map([[scene.id, scene]])});
  for ( const hook of deleteToken ) hook({id: "section-1", parent: scene, flags: {wildpath: {section: {regionId: "ice", index: 1}}}}, {}, "gm");
  await settled();
  assert.deepEqual(deleted, [["Wall", ["wall-1"]]], "its walls, not the other section's");
});

test("a section is an object: the object rule passes it by but for attacks and Actions that affect objects; its own rules make its damage profile", () => {
  const data = objectActorData(ICE_SECTIONS, "Ice Wall");
  assert.deepEqual([data.type, data.system.details.threat, data.system.defenses.ac.value, data.system.resources.health.base,
    data.system.resources.health.value, data.prototypeToken], ["npc", 0, 12, 30, 30, {actorLink: false, disposition: 0, texture: {src: OBJECT_IMG}}]);
  assert.equal(data.img, OBJECT_IMG, "a neutral object image when the sections name none");
  assert.equal(data.system.details.type, "object", "its type, which an attack's rules read (attack.targetType)");
  const painted = objectActorData({...ICE_SECTIONS, img: "icons/svg/frozen.svg"}, "Ice Wall");
  assert.deepEqual([painted.img, painted.prototypeToken.texture.src], ["icons/svg/frozen.svg", "icons/svg/frozen.svg"], "its own img when given");
  const [feature] = data.items;
  assert.deepEqual(feature.system.ruleElements[0], OBJECT_RULE, "the object rule first, then its own");
  const owners = [{ruleElements: feature.system.ruleElements, source: {name: "Ice Wall"}}];
  const blast = {schemaVersion: 1, id: "action:blast", tags: ["spell"], save: {ability: "agility", dc: {value: 15}}};
  assert.ok(unaffectingRule(owners, blast), "a save spell passes it by");
  assert.equal(unaffectingRule(owners, {...blast, attack: {type: "ranged", statistic: "spell"}}), null, "an attack reaches it");
  assert.equal(unaffectingRule(owners, {...blast, tags: ["spell", "affects:objects"]}), null, "so does an Action that affects objects");
  const profile = damageProfileFromRuleElements(owners);
  assert.deepEqual([profile.immunities.flatMap(entry => entry.damageTypes), profile.vulnerabilities.flatMap(entry => entry.damageTypes)],
    [["cold"], ["fire"]]);
  const grid = {isSquare: true, getTopLeftPoint: ({i, j}) => ({x: i * 50, y: j * 50})};
  assert.deepEqual(sectionTokenPlacement({grid}, [{x: 0, y: 0}, {x: 1, y: 1}]), {x: 0, y: 0, width: 1, height: 1},
    "a diagonal section's Token stands on its first field");
  assert.deepEqual(sectionTokenPlacement({grid}, [{x: 3, y: 1}, {x: 2, y: 1}]), {x: 100, y: 50, width: 2, height: 1},
    "a straight one's covers it, whichever way the wall runs");
});

test("a lasting area's sections: {size, ac, hp, ruleElements?} on a wall whose blocks stop movement", () => {
  const area = (persistence, shape="wall") => ({schemaVersion: 1, id: "action:a", label: "A", costs: {allOf: []}, targeting: {type: "area"},
    area: {shape, size: {value: 30, unit: "ft"}, persistence}});
  const reasons = (...args) => validateActionDefinition(area(...args)).errors.map(error => error.path);
  assert.deepEqual(reasons({blocks: ["move", "sight"], sections: ICE_SECTIONS}), []);
  assert.deepEqual(reasons({blocks: ["move"], sections: {size: 10, ac: 12, hp: 30}}), [], "its own rules are optional");
  for ( const sections of [{size: 10, ac: 12, hp: 30.5}, {size: 0, ac: 12, hp: 30}, {size: 10, ac: "12", hp: 30},
    {size: 10, ac: 12, hp: 30, ruleElements: {}}, "10"] ) {
    assert.deepEqual(reasons({blocks: ["move"], sections}), ["area.persistence.sections"], JSON.stringify(sections));
  }
  assert.deepEqual(reasons({blocks: ["sight"], sections: ICE_SECTIONS}), ["area.persistence.sections"], "its walls must stop movement");
  assert.deepEqual(reasons({sections: ICE_SECTIONS}), ["area.persistence.sections"], "nor without walls");
  const ring = width => validateActionDefinition({schemaVersion: 1, id: "action:ring", label: "Ring", costs: {allOf: []}, targeting: {type: "area"},
    area: {shape: "radial", size: {value: 20, unit: "ft"}, ...(width ? {width: {value: width, unit: "ft"}} : {}),
      persistence: {blocks: ["move"], sections: ICE_SECTIONS}}}).errors.map(error => error.path);
  assert.deepEqual([ring(5), ring(null)], [[], ["area.persistence.sections"]], "a ring is a wall too, a full circle is not");
  assert.deepEqual(reasons({blocks: ["move"], sections: ICE_SECTIONS}, "line"), ["area.persistence.sections"], "only a wall");
  const nonsense = area({blocks: ["move"], sections: {...ICE_SECTIONS, ruleElements: [{schemaVersion: 1, id: "x", type: "Nonsense", data: {}}]}});
  assert.deepEqual(validateActionDefinition(nonsense).errors.map(error => [error.path, error.code]),
    [["area.persistence.sections.ruleElements.0", ACTION_DEFINITION_CODES.INVALID_RULE_ELEMENT]], "its rules are checked as any, with their code");
});

/** A fissure-like area that opens the walls under it (`walls: "open"`), and a full wall (all senses NORMAL) on Level 1. */
const FISSURE = {id: "action:fissure", label: "Fissure", area: {shape: "line", size: {value: 10, unit: "ft"},
  persistence: {duration: {unit: "round", value: 10}, walls: "open"}}};
const fullWall = (id, c, extra={}) => ({id, c, move: 20, sight: 20, light: 20, sound: 20, dir: 0, door: 0, levels: ["level-1"], flags: {},
  ...extra});
const openArea = (fixture, fields) => fixture.areas.create({options: {persistentArea: {footprint: {topology: "square", fields},
  definition: FISSURE, sourceTokenId: fixture.sourceToken.id, sceneId: fixture.scene.id}}, state: {configuration: {}}});
const piecesOf = (scene, id) => scene.walls.filter(wall => wall.flags?.wildpath?.pieceOf === id).map(wall => wall.c)
  .sort((a, b) => a[0] - b[0]);
const endArea = async (areas, region) => {
  await region.delete();
  await areas.onRegionDeleted(region);
};

test("an opening area (walls: \"open\") hides each original wall its cells cut and stands it again outside them; its end restores it", async t => {
  const fixture = walledAreaFixture(t);
  const {scene, areas, sourceToken, game} = fixture;
  sourceToken.level = "level-1";
  // Field (3, 2) is pixels 150-200 by 100-150: the first four walls cross it.
  scene.walls.push(fullWall("crossing", [0, 125, 400, 125]), fullWall("upstairs", [0, 120, 400, 120], {levels: ["level-2"]}),
    fullWall("door", [175, 0, 175, 400], {door: 1}), fullWall("ice", [160, 0, 160, 400], {flags: {wildpath: {areaRegion: "region-9"}}}),
    fullWall("beside", [0, 25, 400, 25]));
  const region = await openArea(fixture, [{x: 3, y: 2}]);
  assert.equal(region.flags.wildpath.area.persistence.walls, "open", "its flag keeps the key");
  const crossing = scene.walls.find(wall => wall.id === "crossing");
  assert.deepEqual([crossing.move, crossing.sight, crossing.light, crossing.sound], [0, 0, 0, 0], "the original stops nothing");
  assert.deepEqual([crossing.c, crossing.flags.wildpath.openedBy, crossing.flags.wildpath.senses],
    [[0, 125, 400, 125], [region.id], {move: 20, sight: 20, light: 20, sound: 20}], "hidden, not moved, its own senses kept");
  assert.deepEqual(piecesOf(scene, "crossing"), [[0, 125, 150, 125], [200, 125, 400, 125]], "its pieces stand outside the cell");
  const piece = scene.walls.find(wall => wall.flags?.wildpath?.pieceOf === "crossing");
  assert.deepEqual([piece.move, piece.sight, piece.dir, piece.levels, piece.id !== "crossing"], [20, 20, 0, ["level-1"], true],
    "a piece is the original as drawn, as a wall of its own");
  const door = scene.walls.find(wall => wall.id === "door");
  assert.deepEqual([door.move, piecesOf(scene, "door")], [0, []], "a door is opened whole (shortcut)");
  for ( const id of ["upstairs", "ice", "beside"] ) {
    assert.deepEqual(scene.walls.find(wall => wall.id === id).move, 20, `${id} is untouched`);
    assert.equal(scene.walls.find(wall => wall.id === id).flags?.wildpath?.openedBy, undefined, `${id} is not opened`);
  }
  // Only the active GM writes walls.
  game.users.activeGM = {id: "gm-b"};
  await areas.onRegionDeleted(region);
  assert.equal(scene.walls.length, 7, "a client that is not the active GM changes nothing");
  game.users.activeGM = game.user;
  await endArea(areas, region);
  assert.deepEqual(scene.walls.map(wall => [wall.id, wall.move, wall.sight, wall.light, wall.sound, wall.flags?.wildpath?.openedBy ?? null]),
    [["crossing", 20, 20, 20, 20, null], ["upstairs", 20, 20, 20, 20, null], ["door", 20, 20, 20, 20, null], ["ice", 20, 20, 20, 20, null],
      ["beside", 20, 20, 20, 20, null]], "its end restores every wall and removes the pieces");
});

test("two opening areas over one wall, ended in either order, give the same pieces and then the original", async t => {
  for ( const order of [[0, 1], [1, 0]] ) {
    const fixture = walledAreaFixture(t);
    const {scene, areas} = fixture;
    scene.walls.push(fullWall("crossing", [0, 125, 400, 125], {levels: []}));
    const regions = [await openArea(fixture, [{x: 3, y: 2}]), await openArea(fixture, [{x: 6, y: 2}])];
    assert.deepEqual(piecesOf(scene, "crossing"), [[0, 125, 150, 125], [200, 125, 300, 125], [350, 125, 400, 125]], "cut by both");
    assert.deepEqual(scene.walls.find(wall => wall.id === "crossing").flags.wildpath.openedBy, ["region-1", "region-2"]);
    await endArea(areas, regions[order[0]]);
    assert.deepEqual(piecesOf(scene, "crossing"), order[0] ? [[0, 125, 150, 125], [200, 125, 400, 125]] : [[0, 125, 300, 125], [350, 125, 400, 125]],
      `the area still standing still cuts it (${order})`);
    assert.equal(scene.walls.find(wall => wall.id === "crossing").move, 0);
    await endArea(areas, regions[order[1]]);
    assert.deepEqual([scene.walls.length, scene.walls[0].move, scene.walls[0].flags.wildpath.openedBy], [1, 20, null], "then restored");
  }
  // Ended in one batch, their delete hooks run at once: one after the other on the walls, never deleting a piece twice.
  const fixture = walledAreaFixture(t);
  const {scene, areas} = fixture;
  scene.walls.push(fullWall("crossing", [0, 125, 400, 125], {levels: []}));
  const regions = [await openArea(fixture, [{x: 3, y: 2}]), await openArea(fixture, [{x: 6, y: 2}])];
  for ( const region of regions ) await region.delete();
  await Promise.all(regions.map(region => areas.onRegionDeleted(region)));
  assert.deepEqual([scene.walls.length, scene.walls[0].move], [1, 20], "both ended together restore the wall");
});

test("a wall on several Levels is opened on each only by the areas there, and stands whole on a Level none opens it", async t => {
  const fixture = walledAreaFixture(t);
  const {scene, areas, sourceToken} = fixture;
  scene.levels = new Map([["level-1", {elevation: {bottom: 0}}], ["level-2", {elevation: {bottom: 20}}]]);
  scene.walls.push(fullWall("crossing", [0, 125, 400, 125], {levels: []}));
  const piecesOn = () => scene.walls.filter(wall => wall.flags?.wildpath?.pieceOf === "crossing")
    .map(wall => [wall.levels.join(), wall.c.join()]).sort((a, b) => a.join().localeCompare(b.join()));
  sourceToken.level = "level-1";
  const below = await openArea(fixture, [{x: 3, y: 2}]);
  assert.deepEqual(piecesOn(), [["level-1", "0,125,150,125"], ["level-1", "200,125,400,125"], ["level-2", "0,125,400,125"]],
    "an all-Level wall is cut on the area's Level and stands whole on the other");
  sourceToken.level = "level-2";
  const above = await openArea(fixture, [{x: 6, y: 2}]);
  assert.deepEqual(piecesOn(), [["level-1", "0,125,150,125"], ["level-1", "200,125,400,125"],
    ["level-2", "0,125,300,125"], ["level-2", "350,125,400,125"]], "each Level cut only by its own area");
  await endArea(areas, below);
  assert.deepEqual(piecesOn(), [["level-1", "0,125,400,125"], ["level-2", "0,125,300,125"], ["level-2", "350,125,400,125"]]);
  await endArea(areas, above);
  assert.deepEqual([scene.walls.length, scene.walls[0].move, scene.walls[0].levels], [1, 20, []], "then restored");
});

test("dragging an opening area restores the walls it left and opens the ones it now crosses", async t => {
  const fixture = walledAreaFixture(t);
  const {scene, areas} = fixture;
  scene.walls.push(fullWall("left", [0, 125, 400, 125]), fullWall("reached", [0, 425, 400, 425]));
  const region = await openArea(fixture, [{x: 3, y: 2}]);
  assert.deepEqual([scene.walls.find(wall => wall.id === "left").move, piecesOf(scene, "reached")], [0, []]);
  region.shapes = [{type: "grid", offsets: [{i: 3, j: 8}]}];
  await areas.onRegionUpdated(region, {shapes: region.shapes});
  assert.deepEqual(region.flags.wildpath.area.fields, [{x: 3, y: 8}], "the drag moved it");
  const left = scene.walls.find(wall => wall.id === "left");
  assert.deepEqual([left.move, left.flags.wildpath.openedBy, piecesOf(scene, "left")], [20, null, []], "the wall it left stands whole again");
  assert.deepEqual([scene.walls.find(wall => wall.id === "reached").move, piecesOf(scene, "reached")],
    [0, [[0, 425, 150, 425], [200, 425, 400, 425]]], "the wall it now crosses is opened");
});

/**
 * Earthquake-like openings (hand-written, no converter yet: wave D A19): 1d4 fissures, each 1d10 x 10 feet deep and 10 feet
 * wide, not dispellable, opening the walls under them; each burns the creatures in it as it opens and those who enter it.
 */
const OPENINGS = {label: "Fissure", count: {type: "dice", number: 1, faces: 4},
  depth: {type: "multiply", terms: [{type: "dice", number: 1, faces: 10}, {type: "constant", value: 10}]}, width: {value: 10, unit: "ft"},
  persistence: {walls: "open", dispellable: false, elevation: {bottom: 0, top: 0},
    triggers: [{on: ["area.created", "area.entered"], action: BURNING}]}};
/** A 5 by 5 block of fields, columns and rows 0 to 4, as the area that ran the Action stood. */
const QUAKE_FIELDS = [0, 1, 2, 3, 4].flatMap(x => [0, 1, 2, 3, 4].map(y => ({x, y})));
/** The fixture's dice: the policy answers each RollRequest with the next total, and Foundry's Roll is a stand-in. */
function openingDice(t, game, totals) {
  const asked = [];
  game.wildpath = {...game.wildpath, requestRoll: async request => (asked.push(request.formula), (totals.length ? {total: totals.shift()} : null))};
  // Once a test (a second table in it keeps the first's), so its end puts the real globals back.
  if ( globalThis.foundry?.dice?.openingStub ) return asked;
  const saved = globalThis.foundry;
  globalThis.foundry = {...saved, utils: {...saved?.utils, randomID: () => "roll"},
    dice: {openingStub: true, Roll: class { constructor(formula) { this.formula = formula; } async evaluate() { return this; } }}};
  t.after(() => { globalThis.foundry = saved; });
  return asked;
}
async function laidOpenings(t, totals=[2, 3, 5], {walls=null, prepare=() => {}}={}) {
  const fixture = walledAreaFixture(t);
  const {scene, areas, sourceToken, game} = fixture;
  sourceToken.level = "level-1";
  // A wall along row 2 and a post down column 4: the bands that cross fewest of them are rows 0-1 and 3-4.
  scene.walls.push(...(walls ?? [fullWall("row", [0, 125, 400, 125]), fullWall("post", [225, 0, 225, 400])]));
  prepare(fixture);
  const asked = openingDice(t, game, totals);
  const card = {sceneId: scene.id, sourceTokenId: sourceToken.id};
  const entry = {opens: OPENINGS, parentArea: {sceneId: scene.id, regionId: "quake", topology: "square", fields: QUAKE_FIELDS, castLevel: 8},
    actionId: "action:quake", name: "Fissure", tags: ["spell"]};
  const laid = await areas.rollOpenings(entry, card);
  return {...fixture, asked, card, laid};
}

test("opens rolls its count and each depth once and lays pending openings across the area, off the walls, seen by the GM only", async t => {
  const {scene, laid, asked, targetToken, targetActor, areas, game} = await laidOpenings(t);
  assert.deepEqual(asked, ["1d4", "1d10", "1d10"], "the count, then one depth for each opening placed, by the dice policy");
  assert.deepEqual([laid.count, laid.depths, laid.regionIds], [2, [30, 50], ["region-1", "region-2"]]);
  assert.deepEqual(laid.definition, {id: "action:quake:opens", label: "Fissure", tags: ["spell"], area: {shape: "line", persistence: OPENINGS.persistence}});
  const rows = region => [...new Set(region.flags.wildpath.area.fields.map(field => field.y))].sort();
  assert.deepEqual(scene.regions.map(rows), [[0, 1], [3, 4]], "along the row wall, off it: fewest walls crossed");
  assert.deepEqual(scene.regions.map(region => [region.visibility, region.flags.wildpath.area.pending, region.flags.wildpath.area.depth,
    region.flags.wildpath.area.castLevel]), [[1, true, 30, null], [1, true, 50, null]],
    "the GM's only, pending, its own depth, and no cast level (dispellable: false)");
  assert.deepEqual(scene.regions.map(region => region.color), [DERIVED_AREA_COLORS.pending, DERIVED_AREA_COLORS.pending],
    "marked pending in their own colour, not the caster's");
  assert.deepEqual(scene.walls.map(wall => [wall.id, wall.move]), [["row", 20], ["post", 20]], "a pending opening opens no wall");
  Object.assign(targetToken, {x: 100, y: 0});
  assert.deepEqual(await areas.apply(scene.regions[0], scene.regions[0].flags.wildpath.area, targetToken, "area.entered"), [],
    "and answers nothing");
  assert.equal(targetActor.system.resources.health.value, 30);
  // The GM drags one before Open (Q92 (b)): it lies where drawn, still opening nothing.
  scene.regions[0].shapes = [{type: "grid", offsets: [{i: 3, j: 6}, {i: 4, j: 6}]}];
  await areas.onRegionUpdated(scene.regions[0], {shapes: scene.regions[0].shapes});
  assert.deepEqual([scene.regions[0].flags.wildpath.area.fields, scene.walls.map(wall => wall.move)], [[{x: 3, y: 6}, {x: 4, y: 6}], [20, 20]],
    "dragged across the post, it still opens nothing");
  // A die closed unrolled (physical dice): nothing is written.
  const closed = await laidOpenings(t, [2, 3]);
  assert.deepEqual([closed.laid, closed.scene.regions.length], [null, 0], "the second depth closed: no opening, the roll to press again");
  assert.equal(game.users.activeGM.id, game.user.id);
});

test("Open brings each pending opening into effect: seen by all, the walls under it opened, one Action over the creatures in it", async t => {
  const {scene, laid, card, areas, targetToken, targetActor, farToken, far, sourceToken, gm, game} = await laidOpenings(t);
  Object.assign(sourceToken, {x: 400, y: 400});
  Object.assign(targetToken, {x: 100, y: 0});
  // Over the second opening, but 30 feet up: above its ground band.
  Object.assign(farToken, {x: 100, y: 200, elevation: 30});
  const seen = [];
  const persistencePort = createTestDocumentPersistenceAdapter();
  const spied = createFoundryPersistentAreas({game, coordinator: gm, resolveAction: options => {
    seen.push(options);
    return foundryActionIntentToStagedOptions({...options, game, persistencePort});
  }});
  // The GM deleted the second before Open: only the first opens.
  const second = scene.regions[1];
  await second.delete();
  const opened = await spied.openOpenings({regionIds: laid.regionIds, definition: laid.definition}, card);
  assert.deepEqual(opened, {regionIds: ["region-1"]});
  const [region] = scene.regions;
  assert.deepEqual([region.visibility, region.flags.wildpath.area.pending, region.color], [2, false, DERIVED_AREA_COLORS.derived],
    "seen by everyone, in effect, in an opened area's colour");
  assert.deepEqual(scene.walls.find(wall => wall.id === "post").move, 0, "the post under it is opened");
  assert.deepEqual(piecesOf(scene, "post").length > 0, true);
  assert.equal(targetActor.system.resources.health.value, 26, "the creature in it as it opens: one Action");
  assert.equal(far.system.resources.health.value, 30);
  assert.deepEqual(seen.map(options => [options.intent.targetRefs.map(target => target.tokenId), options.noCover, options.parentArea]),
    [[["target-token"], true, {sceneId: scene.id, regionId: "region-1"}]], "with no cover, and the opening as its parentArea");
  assert.equal(await spied.openOpenings({regionIds: laid.regionIds, definition: laid.definition}, card).then(result => result.regionIds.length), 0,
    "an opened one opens no more");
  // Its caster's Token gone: nothing opens, and the GM is told.
  const warned = t.mock.method(console, "warn", () => {});
  assert.equal(await spied.openOpenings({regionIds: laid.regionIds, definition: laid.definition}, {...card, sourceTokenId: "gone"}), null);
  assert.match(String(warned.mock.calls[0]?.arguments[0]), /WILDPATH\.NOTICE\.OpensNoCaster/);
});

test("walls drawn on grid lines steer the openings off them and are opened under them at Open", async t => {
  // Walls on the grid lines inside each row band (y 50 and 200): a row band runs along one (every cell of it touching it),
  // any other band only crosses them. Uncounted, every band would cost nothing and the first direction (rows) win.
  const {scene, laid, card, areas} = await laidOpenings(t, [2, 3, 5],
    {walls: [fullWall("north", [0, 50, 250, 50]), fullWall("south", [0, 200, 250, 200])]});
  const rows = region => new Set(region.flags.wildpath.area.fields.map(field => field.y)).size;
  assert.deepEqual(scene.regions.map(rows).map(count => count > 2), [true, true], "the grid-line walls counted: not along them");
  await areas.openOpenings({regionIds: laid.regionIds, definition: laid.definition}, card);
  assert.deepEqual(scene.walls.filter(wall => ["north", "south"].includes(wall.id)).map(wall => wall.move), [0, 0],
    "both opened: each runs between two cells of an opening");
});

test("a creation that fails partway deletes the openings it made; none laid tells the GM and adds nothing", async t => {
  let failed = null;
  const failing = laidOpenings(t, [2, 3, 5], {prepare: ({scene}) => {
    failed = scene;
    const create = scene.createEmbeddedDocuments;
    let regions = 0;
    scene.createEmbeddedDocuments = async (type, data) => {
      if ( (type === "Region") && (++regions === 2) ) throw new Error("refused");
      return create(type, data);
    };
  }});
  await assert.rejects(failing, /refused/);
  assert.deepEqual(failed.regions.length, 0, "the first opening, made before the second failed, is gone");
  const warned = t.mock.method(console, "warn", () => {});
  const none = await laidOpenings(t, [0]);
  assert.deepEqual([none.laid.regionIds, none.scene.regions.length, none.asked], [[], 0, ["1d4"]], "a count of 0: no depth rolled");
  assert.match(String(warned.mock.calls[0]?.arguments[0]), /WILDPATH\.NOTICE\.OpensNone/);
});

test("a lasting area made in effect answers area.created at once; the Action it runs reads that area as its parentArea", async t => {
  const fixture = walledAreaFixture(t);
  const {scene, areas, sourceToken, targetToken, targetActor, game} = fixture;
  Object.assign(sourceToken, {x: 400, y: 400});
  Object.assign(targetToken, {x: 100, y: 0});
  const definition = {id: "action:pit", label: "Pit", area: {shape: "line", size: {value: 10, unit: "ft"},
    persistence: {depth: 10, triggers: [{on: ["area.created"], action: BURNING}]}}};
  const region = await areas.create({options: {persistentArea: {footprint: {topology: "square", fields: [{x: 2, y: 0}, {x: 3, y: 0}]},
    definition, sourceTokenId: sourceToken.id, sceneId: scene.id}}, state: {configuration: {}}});
  assert.equal(targetActor.system.resources.health.value, 26, "the creature in it as it appears");
  assert.equal(region.flags.wildpath.area.depth, 10, "its own depth (a pit's), for a fall with no feet");
  await areas.apply(region, region.flags.wildpath.area, targetToken, "area.entered");
  assert.equal(targetActor.system.resources.health.value, 26, "area.created answers its appearing only");
  // The authority reads the area that runs an Action as it stands when the Action starts.
  Object.assign(region.flags.wildpath.area, {depth: 40, castLevel: 7});
  const options = await foundryActionIntentToStagedOptions({intent: {actorRef: fixture.sourceActor.uuid, source: {tokenId: sourceToken.id,
    sceneId: scene.id}, targetRefs: [{actorRef: targetActor.uuid, tokenId: targetToken.id, sceneId: scene.id}]}, game,
    senderUserId: game.user.id, action: {id: "x", type: "action", name: "X", system: {definition: BURNING}},
    parentArea: {sceneId: scene.id, regionId: region.id}, persistencePort: createTestDocumentPersistenceAdapter()});
  assert.equal(options.ok, true, JSON.stringify(options.reason ?? ""));
  assert.deepEqual(options.options.parentArea, {sceneId: scene.id, regionId: region.id, topology: "square",
    fields: [{x: 2, y: 0}, {x: 3, y: 0}], castLevel: 7, depth: 40});
});

test("an SRD pit's square drops the creature that enters it: the spikes hurt it, then a fall that gives Prone", async t => {
  const {createFoundryFalling} = await import("../module/adapters/foundry-v14-falling.mjs");
  const pit = srdItem("spiked-pit-trigger-1-4-");
  const {scene, areas, gm, sourceToken, targetToken, targetActor, game} = walledAreaFixture(t, {
    rollProviders: [createTestRollProvider({result: {total: 6}})]});
  const region = await areas.create({options: {persistentArea: {footprint: {topology: "square", fields: [{x: 2, y: 0}]},
    definition: pit.system.definition, sourceTokenId: sourceToken.id, sceneId: scene.id}}, state: {configuration: {}}});
  const health = targetActor.system.resources.health.value;
  const [state] = await areas.apply(region, region.flags.wildpath.area, targetToken, "area.entered");
  assert.equal(state.status, "completed");
  assert.equal(targetActor.system.resources.health.value, health - 6, "the spikes");
  const falls = [];
  const falling = createFoundryFalling({game, coordinator: gm, fromUuid: () => sourceToken, resolveAction: options => {
    falls.push(options.action.system.definition);
    return foundryActionIntentToStagedOptions({...options, game, persistencePort: createTestDocumentPersistenceAdapter()});
  }});
  assert.deepEqual((await falling.afterResolution({state, options: {}})).map(token => token.id), [targetToken.id]);
  assert.equal(targetToken.elevation, -10);
  assert.equal(targetActor.system.resources.health.value, health - 12, "then the fall");
  assert.deepEqual([falls[0].tags, falls[0].effects[0].conditionId], [["fall"], "prone"], "what Feather Fall and Slow Fall answer");
});

test("an area without walls: \"open\" leaves the walls under it alone, as before", async t => {
  const fixture = walledAreaFixture(t);
  const {scene, areas, sourceToken} = fixture;
  scene.walls.push(fullWall("crossing", [0, 125, 400, 125]));
  const {walls: _walls, ...persistence} = FISSURE.area.persistence;
  const region = await areas.create({options: {persistentArea: {footprint: {topology: "square", fields: [{x: 3, y: 2}]},
    definition: {...FISSURE, area: {...FISSURE.area, persistence}}, sourceTokenId: sourceToken.id, sceneId: scene.id}}, state: {configuration: {}}});
  await endArea(areas, region);
  assert.deepEqual(scene.walls, [fullWall("crossing", [0, 125, 400, 125])]);
});

test("Unaffected: a lasting area's trigger leaves out a creature immune to its spell, spending nothing of its turn", async t => {
  const {scene, areas, sourceToken, targetActor, targetToken} = lastingAreaFixture(t);
  const onto = createFoundryV14TacticalGridAdapter({scene}).tokenToFootprint(targetToken).footprint.fields;
  const region = await areas.create({options: {persistentArea: {footprint: {topology: "square", fields: onto},
    definition: {id: "action:burn", label: "Burn", area: {shape: "radial", size: {value: 5, unit: "ft"}, persistence: {
      duration: {unit: "round", value: 10}, triggers: [{on: ["turn.started"], action: {...BURNING, tags: ["spell", "spell:spell-a"]}}]}}},
    sourceTokenId: sourceToken.id, sceneId: scene.id}}, state: {configuration: {}}});
  const health = targetActor.system.resources.health.value;
  targetActor.effects = [SPELL_A_IMMUNITY];
  await areas.onTurn("turn.started", {combatant: {token: targetToken}});
  assert.equal(targetActor.system.resources.health.value, health, "untouched");
  assert.equal(region.flags.wildpath.area.applied?.[targetToken.id], undefined, "its once-per-turn use is not spent");
  targetActor.effects = [];
  await areas.onTurn("turn.started", {combatant: {token: targetToken}});
  assert.equal(targetActor.system.resources.health.value, health - 4, "without the immunity it burns");
});

test("a lasting area for enemies only (Spirit Guardians) spares its caster's side", async t => {
  const {targetActor, targetToken, sourceToken, player, areas, intent, game} = lastingAreaFixture(t, {affects: "enemies"});
  const declared = await player.declareActionIntent({...intent, area: {points: [{x: 125, y: 25}]}});
  assert.equal(declared.ok, true, JSON.stringify(declared));
  const cast = targetActor.system.resources.health.value;
  Object.assign(sourceToken, {disposition: 1});
  Object.assign(targetToken, {disposition: 1});
  await areas.onTurn("turn.started", {combatant: {token: targetToken}});
  assert.equal(targetActor.system.resources.health.value, cast, "an ally starting its turn there is spared");
  targetToken.disposition = -1;
  game.combat.turn = 1;
  await areas.onTurn("turn.started", {combatant: {token: targetToken}});
  assert.equal(targetActor.system.resources.health.value, cast - 4, "an enemy burns");
});

test("a lasting area for allies only (\"you and your allies\") acts on its caster's side and spends nothing on the rest", async t => {
  const {scene, targetActor, targetToken, sourceToken, player, areas, intent, game} = lastingAreaFixture(t, {affects: "allies"});
  const declared = await player.declareActionIntent({...intent, area: {points: [{x: 125, y: 25}]}});
  assert.equal(declared.ok, true, JSON.stringify(declared));
  const [region] = scene.regions;
  assert.equal(region.flags.wildpath.area.persistence.affects, "allies", "the Region's flag keeps its side");
  const cast = targetActor.system.resources.health.value;
  sourceToken.disposition = 1;
  for ( const disposition of [-1, 0] ) {
    targetToken.disposition = disposition;
    await areas.onTurn("turn.started", {combatant: {token: targetToken}});
  }
  assert.equal(targetActor.system.resources.health.value, cast, "a hostile and a neutral creature are spared");
  assert.deepEqual(region.flags.wildpath.area.applied, {}, "and spend none of its once-per-turn use");
  targetToken.disposition = 1;
  await areas.onTurn("turn.started", {combatant: {token: targetToken}});
  assert.equal(targetActor.system.resources.health.value, cast - 4, "an ally is affected");
});

test("a dead creature is an object: a lasting area and an aura pass it by", async t => {
  // Live 9: a dead creature in an area still rolled its save.
  const {targetActor, targetToken, sourceActor, sourceToken, player, areas, automation, intent, game} = lastingAreaFixture(t);
  const declared = await player.declareActionIntent({...intent, area: {points: [{x: 125, y: 25}]}});
  assert.equal(declared.ok, true, JSON.stringify(declared));
  const cast = targetActor.system.resources.health.value;
  targetActor.statuses = new Set(["dead"]);
  assert.deepEqual(await areas.onTurn("turn.started", {combatant: {token: targetToken}}), [], "a lasting area");
  // Its caster's own Emanation as its turn starts, and the aura around it as the dead creature's turn starts.
  sourceActor.items = [triggerFeature("fire-aura", {event: "turn.started", around: {radius: 5, affects: "others"}})];
  assert.deepEqual(await automation.dispatch("turn.started", {actor: sourceActor, token: sourceToken}), [], "its own Emanation");
  sourceActor.items = [triggerFeature("fear-aura", {event: "turn.started", around: {radius: 5, affects: "others", on: "others"}})];
  assert.deepEqual(await automation.dispatch("turn.started", {actor: targetActor, token: targetToken}), [], "another's aura");
  assert.equal(targetActor.system.resources.health.value, cast, "untouched");
  targetActor.statuses = new Set();
  game.combat.turn = 1;
  await areas.onTurn("turn.started", {combatant: {token: targetToken}});
  assert.equal(targetActor.system.resources.health.value, cast - 4, "alive, the area reaches it");
});

test("an aura answering another's turn reads what its own creature did in that turn (attackedThisTurn)", async t => {
  const {targetActor, targetToken, sourceActor, automation, game} = lastingAreaFixture(t);
  game.combat.started = true;
  sourceActor.items = [triggerFeature("idle-aura", {event: "turn.ended", around: {radius: 5, affects: "others", on: "others"},
    triggerPredicate: {not: {equals: {path: "attackedThisTurn", value: true}}}})];
  const endTurn = async () => (await automation.dispatch("turn.ended", {actor: targetActor, token: targetToken, data: {round: 1, turn: 0}})).length;
  sourceActor.flags = {wildpath: {attackTurn: `${game.combat.id}:1:0`}};
  assert.equal(await endTurn(), 0, "it attacked");
  sourceActor.flags = {};
  assert.equal(await endTurn(), 1, "it did not");
});

test("a lasting area that sheds light (Daylight) places it at its center, as sunlight, and takes it away when it ends", async t => {
  const {scene, player, areas, intent} = lastingAreaFixture(t, {light: {bright: 10, dim: 20, sunlight: true}});
  const declared = await player.declareActionIntent({...intent, area: {points: [{x: 125, y: 25}]}});
  assert.equal(declared.ok, true, JSON.stringify(declared));
  const [region] = scene.regions;
  const light = scene.lights.get(region.flags.wildpath.area.lightId);
  assert.deepEqual([light.config, light.flags.wildpath.sunlight, light.flags.wildpath.areaRegion],
    [{bright: 10, dim: 20, negative: false}, true, region.id]);
  assert.ok(Number.isFinite(light.x) && Number.isFinite(light.y), "at the area's center");
  await region.delete();
  await areas.onRegionDeleted(region);
  assert.equal(scene.lights.size, 0, "it goes with the area");
});

test("Daylight cast on an object follows it with that Token's own light, and ends weaker Darkness it overlaps", async t => {
  const darkness = {bright: 15, darkness: true, dispels: 2, spellLevel: 2};
  const {scene, areas, sourceToken, farToken: targetToken, player, gm, intent} = lastingAreaFixture(t, {light: darkness});
  // The object at the area's center: a Token with a light of its own, which the area borrows and gives back.
  const original = targetToken.toObject?.bind(targetToken);
  Object.assign(targetToken, {light: {bright: 5, dim: 10}, flags: {},
    toObject(...args) { return {...(original?.(...args) ?? {}), light: {...this.light}}; },
    async update(changes) {
      if ( changes.light ) this.light = changes.light;
      if ( "flags.wildpath.sunlight" in changes ) this.flags = {wildpath: {sunlight: changes["flags.wildpath.sunlight"]}};
    }});
  const declaredShadow = await player.declareActionIntent({...intent, area: {points: [{x: 275, y: 25}]}});
  assert.equal(declaredShadow.ok, true);
  const [shadow] = scene.regions;
  assert.ok(shadow, JSON.stringify(gm.errors ?? null).slice(0, 300));
  assert.deepEqual([shadow.flags.wildpath.area.castLevel, scene.lights.get(shadow.flags.wildpath.area.lightId).config.negative], [2, true],
    "Darkness sheds darkness; with no slot chosen, its own level");
  const {topology, fields} = shadow.flags.wildpath.area;
  const daylight = {id: "action:daylight", label: "Daylight", area: {shape: "radial", size: {value: 5, unit: "ft"},
    persistence: {light: {bright: 60, dim: 120, sunlight: true, dispels: 3, spellLevel: 3}, onObject: "on-object"}}};
  const cast = (definition, configuration) => areas.create({options: {persistentArea: {footprint: {topology, fields}, definition,
    sourceTokenId: sourceToken.id, sceneId: scene.id}}, state: {configuration}});
  const day = await cast(daylight, {castingLevel: 3, choices: [{id: "on-object", value: true}]});
  assert.equal(scene.regions.includes(shadow), false, "Darkness of level 2 is ended");
  assert.deepEqual([day.attachment.token, day.flags.wildpath.area.anchorTokenId, day.flags.wildpath.area.attached],
    [targetToken.id, targetToken.id, true], "cast on the Token at its center, it goes where that Token goes");
  assert.deepEqual([targetToken.light, targetToken.flags.wildpath.sunlight], [{bright: 60, dim: 120, negative: false}, true]);
  await day.delete();
  await areas.onRegionDeleted(day);
  assert.deepEqual([targetToken.light, targetToken.flags.wildpath.sunlight], [{bright: 5, dim: 10}, false], "its own light comes back");

  const deep = await cast({...daylight, id: "action:darkness", area: {...daylight.area, persistence: {light: darkness}}}, {castingLevel: 4});
  await cast(daylight, {castingLevel: 3});
  assert.ok(scene.regions.includes(deep), "Darkness cast at level 4 outlasts Daylight");
});

test("several areas of light on one Token: it shows the last made one left, and its own light once none is, whichever ends first", async t => {
  const {scene, areas, sourceToken, farToken} = lastingAreaFixture(t);
  const own = {bright: 5, dim: 10};
  Object.assign(farToken, {light: own, flags: {}, toObject() { return {light: structuredClone(this.light)}; },
    async update(changes) {
      this.light = changes.light;
      this.flags = {wildpath: {sunlight: changes["flags.wildpath.sunlight"]}};
    }});
  // Three of a kind, so none ends another; only the second is sunlight.
  const cast = index => areas.create({options: {persistentArea: {footprint: {topology: "square", fields: [{x: 5, y: 0}]},
    definition: {id: `action:light-${index}`, label: `Light ${index}`, area: {shape: "radial", size: {value: 5, unit: "ft"},
      persistence: {light: {bright: 10 * index, sunlight: index === 2}, onObject: "on-object"}}}, sourceTokenId: sourceToken.id,
    sceneId: scene.id}}, state: {configuration: {choices: [{id: "on-object", value: true}]}}});
  const shown = () => [farToken.light.bright, farToken.flags.wildpath?.sunlight];
  const states = [[5, false], [10, false], [20, true], [30, false]];
  const lit = async count => {
    const regions = [];
    for ( let index = 1; index <= count; index++ ) regions.push(await cast(index));
    assert.deepEqual(shown(), states[count], "the last made one shows");
    return regions;
  };
  const orders = [[1, 2], [2, 1], [1, 2, 3], [1, 3, 2], [2, 1, 3], [2, 3, 1], [3, 1, 2], [3, 2, 1]];
  for ( const order of orders ) {
    const regions = await lit(order.length);
    // A Scene's Regions in any order (a reload).
    scene.regions.reverse();
    for ( const [index, ended] of order.entries() ) {
      await regions[ended - 1].delete();
      await areas.onRegionDeleted(regions[ended - 1]);
      assert.deepEqual(shown(), states[Math.max(0, ...order.slice(index + 1))], `${order} ended, up to ${ended}`);
    }
    assert.deepEqual(farToken.light, own, "all of its own light");
  }
  // One made after the first ended still knows the Token's own light.
  const [first, second] = await lit(2);
  await first.delete();
  await areas.onRegionDeleted(first);
  const third = await cast(3);
  for ( const region of [third, second] ) {
    await region.delete();
    await areas.onRegionDeleted(region);
    assert.deepEqual(shown(), (region === third) ? states[2] : states[0]);
  }
  // Ended at once: Foundry takes them all from the Scene before the first one's hook.
  const together = await lit(3);
  scene.regions.length = 0;
  await Promise.all(together.map(region => areas.onRegionDeleted(region)));
  assert.deepEqual(shown(), states[0]);
});

test("a lasting area with dispellable: false keeps no cast level: Dispel Magic never lists it and no light ends it (S7)", async t => {
  const {scene, sourceToken, areas} = lastingAreaFixture(t);
  const cast = (label, persistence, castingLevel) => areas.create({options: {persistentArea: {footprint: {topology: "square",
    fields: [{x: 1, y: 0}]}, definition: {id: `action:${label}`, label, metadata: {spellLevel: 2}, area: {shape: "radial",
      size: {value: 15, unit: "ft"}, persistence}}, sourceTokenId: sourceToken.id, sceneId: scene.id}}, state: {configuration: {castingLevel}}});
  const darkness = {light: {bright: 15, darkness: true, spellLevel: 2}};
  const ward = await cast("Ward", {...darkness, dispellable: false}, 2);
  const shadow = await cast("Shadow", {...darkness, dispellable: true}, 2);
  const plain = await cast("Plain", darkness, null);
  assert.deepEqual([ward, shadow, plain].map(region => region.flags.wildpath.area.castLevel), [null, 2, 2],
    "no cast level whatever its slot or spell level; true and absent as before");
  assert.deepEqual(spellAreasWithin(sourceToken, 120).map(entry => entry.region), [shadow, plain], "Dispel Magic lists only the others");
  await cast("Daylight", {light: {bright: 60, dim: 120, sunlight: true, dispels: 9, spellLevel: 3}}, 3);
  assert.deepEqual([ward, shadow, plain].map(region => scene.regions.includes(region)), [true, false, false],
    "a light dispelling darkness of any level ends the others, not it");
});

test("a lasting area's duration that is a ValueExpression is worked out as it is placed: Magic Circle's hour more a slot level", async t => {
  const {scene, sourceToken, areas} = lastingAreaFixture(t);
  const warn = t.mock.method(console, "warn", () => {});
  const cast = (value, castingLevel) => areas.create({options: {persistentArea: {footprint: {topology: "square",
    fields: [{x: 1, y: 0}]}, definition: {id: "action:circle", label: "Circle", tags: ["spell"], metadata: {spellLevel: 3},
      area: {shape: "radial", size: {value: 10, unit: "ft"}, persistence: {duration: {unit: "round", value}}}}, sourceTokenId: sourceToken.id,
    sceneId: scene.id}}, state: {configuration: {castingLevel}}});
  const hours = {type: "multiply", terms: [600, {type: "subtract", terms: [{type: "context", path: "castLevel"}, 2]}]};
  const circles = [await cast(hours, 5), await cast(hours, null), await cast(10, 5)];
  assert.deepEqual(circles.map(region => region.flags.wildpath.area.persistence.duration), [{unit: "round", value: 1800},
    {unit: "round", value: 600}, {unit: "round", value: 10}], "a 5th-level slot: 3 hours; with no slot, its own level 3; a number unchanged");
  assert.equal(warn.mock.callCount(), 0);
  const lost = await cast({type: "class-level", class: "monk"}, 5);
  assert.equal(lost.flags.wildpath.area.persistence.duration, null, "one its caster can't give lasts until ended");
  assert.equal(warn.mock.callCount(), 1, "and the GM is told");
});

test("a lasting area's dice duration is rolled as it is placed; a closed roll tells the GM and lasts until ended", async t => {
  const {scene, sourceToken, areas, game} = lastingAreaFixture(t);
  const warn = t.mock.method(console, "warn", () => {});
  const [roll, foundryRoll, wildpath] = [globalThis.Roll, globalThis.foundry, game.wildpath];
  t.after(() => { globalThis.Roll = roll; globalThis.foundry = foundryRoll; game.wildpath = wildpath; });
  globalThis.Roll = class { static fromData(data) { return data; } };
  globalThis.foundry = {...foundryRoll, utils: {...foundryRoll?.utils, randomID: () => "die"}};
  const asked = [];
  let answer = {total: 3, raw: {foundryRoll: {total: 3}}};
  game.wildpath = {...wildpath, requestRoll: async request => { asked.push(request.formula); return answer; }};
  const cast = () => areas.create({options: {persistentArea: {footprint: {topology: "square", fields: [{x: 1, y: 0}]},
    definition: {id: "action:mist", label: "Mist", area: {shape: "radial", size: {value: 10, unit: "ft"}, persistence: {duration: {unit: "round",
      value: {type: "add", terms: [{type: "dice", number: 1, faces: 4}, {type: "constant", value: 1}]}}}}}, sourceTokenId: sourceToken.id,
    sceneId: scene.id}}, state: {}});
  assert.deepEqual((await cast()).flags.wildpath.area.persistence.duration, {unit: "round", value: 4});
  assert.deepEqual([asked, warn.mock.callCount()], [["1d4"], 0]);
  const upcast = {type: "dice", number: {type: "context", path: "castLevel"}, faces: 4};
  await areas.create({options: {persistentArea: {footprint: {topology: "square", fields: [{x: 1, y: 0}]}, definition: {id: "action:fog", label: "Fog",
    area: {shape: "radial", size: {value: 10, unit: "ft"}, persistence: {duration: {unit: "round", value: upcast}}}}, sourceTokenId: sourceToken.id,
  sceneId: scene.id}}, state: {configuration: {castingLevel: 3}}});
  assert.equal(asked.at(-1), "3d4", "a die for each level it was cast at");
  answer = null;
  assert.equal((await cast()).flags.wildpath.area.persistence.duration, null);
  assert.equal(warn.mock.callCount(), 1);
});

test("endWithSource ends only its creature's lasting areas with endsWhen: \"sourceDies\" (S2)", async t => {
  const {scene, sourceToken, sourceActor, targetToken, targetActor, game, areas} = lastingAreaFixture(t);
  const cast = (label, token, persistence) => areas.create({options: {persistentArea: {footprint: {topology: "square",
    fields: [{x: 1, y: 0}]}, definition: {id: `action:${label}`, label, area: {shape: "radial", size: {value: 5, unit: "ft"},
      persistence}}, sourceTokenId: token.id, sceneId: scene.id}}, state: {}});
  const mirror = await cast("Mirror", sourceToken, {endsWhen: "sourceDies"});
  const lasting = await cast("Lasting", sourceToken, {});
  const theirs = await cast("Theirs", targetToken, {endsWhen: "sourceDies"});
  assert.deepEqual([mirror, lasting].map(region => region.flags.wildpath.area.persistence.endsWhen), ["sourceDies", undefined],
    "the key reaches the Region's flag");
  game.users.activeGM = game.users.get("player-a");
  await areas.endWithSource(sourceActor);
  assert.equal(scene.regions.length, 3, "only the active GM ends them");
  game.users.activeGM = game.user;
  await areas.endWithSource(null);
  await areas.endWithSource(sourceActor);
  assert.deepEqual(scene.regions, [lasting, theirs], "its own keyed area ends; one without the key and another's stay");
  await areas.endWithSource(targetActor);
  assert.deepEqual(scene.regions, [lasting]);
});

test("endWithSource with \"sourceIncapacitated\" ends only its creature's areas keyed so, and a death only its sourceDies ones", async t => {
  const {scene, sourceToken, sourceActor, targetToken, areas} = lastingAreaFixture(t);
  const cast = (label, token, persistence) => areas.create({options: {persistentArea: {footprint: {topology: "square",
    fields: [{x: 1, y: 0}]}, definition: {id: `action:${label}`, label, area: {shape: "radial", size: {value: 5, unit: "ft"},
      persistence}}, sourceTokenId: token.id, sceneId: scene.id}}, state: {}});
  const grove = await cast("Grove", sourceToken, {endsWhen: "sourceIncapacitated"});
  await cast("Mirror", sourceToken, {endsWhen: "sourceDies"});
  const theirs = await cast("Theirs", targetToken, {endsWhen: "sourceIncapacitated"});
  assert.equal(grove.flags.wildpath.area.persistence.endsWhen, "sourceIncapacitated", "the key reaches the Region's flag");
  await areas.endWithSource(sourceActor);
  assert.deepEqual(scene.regions, [grove, theirs], "a death ends its sourceDies area alone (Dead's own condition ends the other)");
  await areas.endWithSource(sourceActor, "sourceIncapacitated");
  assert.deepEqual(scene.regions, [theirs], "its Incapacitation ends its own keyed area; another creature's stays");
});

test("a lasting area ends as its user falls Unconscious, or with the gear it was made with", async t => {
  const {scene, sourceToken, sourceActor, game, areas} = lastingAreaFixture(t);
  const cast = (label, persistence) => areas.create({options: {persistentArea: {footprint: {topology: "square",
    fields: [{x: 1, y: 0}]}, definition: withCarrier({id: `action:${label}`, label, area: {shape: "radial", size: {value: 5, unit: "ft"},
      persistence}}, {uuid: "Item.orb"}), sourceTokenId: sourceToken.id, sceneId: scene.id}}, state: {}});
  const names = () => scene.regions.map(region => region.name);
  await cast("Sleepless", {endsWhen: ["sourceUnconscious", "itemLost"]});
  await cast("Worn", {endsWhen: "itemGone"});
  await cast("Attuned", {endsWhen: "itemLost"});
  await cast("Lasting", {});
  const falls = type => endConcentrationOnIncapacitation({system: {type}, parent: sourceActor}, game, areas);
  await falls("stunned");
  assert.equal(names().length, 4, "Incapacitated is not enough");
  await falls("unconscious");
  assert.deepEqual(names(), ["Worn", "Attuned", "Lasting"]);
  const worn = {uuid: "Item.orb", system: {active: true, attunement: "attuned"}};
  await areas.endWithItem(worn);
  await areas.endWithItem({...worn, uuid: "Item.other"}, {gone: true});
  assert.equal(names().length, 3, "worn still, or another's gear");
  await areas.endWithItem({...worn, system: {...worn.system, active: false}});
  assert.deepEqual(names(), ["Attuned", "Lasting"], "put away");
  await areas.endWithItem(worn, {gone: true});
  assert.deepEqual(names(), ["Lasting"]);
});

test("endWithSource dismisses a summoned cast once and leaves its other Tokens' Regions to Foundry, then ends the rest (S2)", async t => {
  const dismissed = [];
  const fixture = lastingAreaFixture(t, {dismissSummon: async (scene, ids) => {
    dismissed.push(...ids);
    // dismissCast: the whole cast leaves, and V14 deletes the Tokens' attached Regions itself.
    for ( const token of scene.tokens.filter(entry => entry.flags?.wildpath?.summon) ) scene.tokens.splice(scene.tokens.indexOf(token), 1);
    for ( const region of scene.regions.filter(entry => entry.flags.wildpath.area.anchorTokenId) ) await region.delete();
  }});
  const {scene, sourceToken, sourceActor, areas} = fixture;
  const wolves = [summonedToken(fixture, "wolf-a", {i: 2, j: 0}), summonedToken(fixture, "wolf-b", {i: 4, j: 0})];
  const carried = await areas.carry({state: {source: {tokenId: sourceToken.id},
    actionDefinition: carrying(4, {persistence: {endsWhen: "sourceDies"}})}}, wolves);
  const placed = await areas.create({options: {persistentArea: {footprint: {topology: "square", fields: [{x: 1, y: 0}]},
    definition: {id: "action:mirror", label: "Mirror", area: {shape: "radial", size: {value: 5, unit: "ft"},
      persistence: {endsWhen: "sourceDies"}}}, sourceTokenId: sourceToken.id, sceneId: scene.id}}, state: {}});
  assert.equal(carried.length, 2);
  // A Region Foundry already deleted cannot be deleted again (the server's "does not exist").
  for ( const region of scene.regions ) {
    const remove = region.delete;
    region.delete = async function() {
      if ( !scene.regions.includes(this) ) throw new Error(`Region "${this.id}" does not exist!`);
      return remove.call(this);
    };
  }
  await areas.endWithSource(sourceActor);
  assert.deepEqual([dismissed, scene.regions.includes(placed), scene.regions.length], [["wolf-a"], false, 0],
    "the cast is dismissed once, the second wolf's Region is not deleted again, and the placed area after it still ends");
});

test("a death settled by settleDeaths ends its sourceDies areas before the sourceDies effects it gave (Checkpoint 1, S2)", async t => {
  const {scene, sourceToken, sourceActor, areas} = lastingAreaFixture(t);
  const cast = (label, persistence) => areas.create({options: {persistentArea: {footprint: {topology: "square",
    fields: [{x: 1, y: 0}]}, definition: {id: `action:${label}`, label, area: {shape: "radial", size: {value: 5, unit: "ft"},
      persistence}}, sourceTokenId: sourceToken.id, sceneId: scene.id}}, state: {}});
  const mirror = await cast("Mirror", {endsWhen: "sourceDies"});
  const lasting = await cast("Lasting", {});
  const deleted = [];
  const effect = (id, metadata) => ({id, flags: {wildpath: {conditionEffect: {sourceRef: sourceActor.uuid, metadata}}}});
  const prisoner = {uuid: "Actor.prisoner", id: "prisoner", effects: [effect("trapped", {endsWhen: "sourceDies"}), effect("lasting", {})],
    async deleteEmbeddedDocuments(type, ids) { deleted.push({type, ids, mirrorStanding: scene.regions.includes(mirror)}); }};
  // The runtime's wiring: the dying adapter's endWithSource port is the areas adapter's.
  const dying = createFoundryDying({game: {user: {id: "gm"}, users: {activeGM: {id: "gm"}}, combats: [], actors: [prisoner], scenes: []},
    coordinator: {}, resolveAction: async () => ({ok: false}), fromUuid: uuid => (uuid === sourceActor.uuid ? sourceActor : null),
    endWithSource: actor => areas.endWithSource(actor)});
  await dying.settleDeaths([sourceActor.uuid]);
  assert.deepEqual(scene.regions, [lasting], "its sourceDies area ended; its area without the key stays");
  assert.deepEqual(deleted, [{type: "ActiveEffect", ids: ["trapped"], mirrorStanding: false}],
    "its sourceDies effect is deleted after its area is gone; its other effect stays");
});

/*
 * Mirror of Life Trapping as data (wave D B6): the converter's SRD Actions (wave D MI1), free Actions its GM uses from the
 * mirror's own object Token, as for a trap (its user's Magic action by hand). Its trap asks the save only of a creature
 * that sees it (Q92 (e)) and is not a Construct (Q126 (b) not built).
 */
const mirrorDefinition = prefix => srdItem(prefix).system.definition;
const MIRROR_ACTIVATE = mirrorDefinition("mirror-of-life-trapping-activate-");
const MIRROR_FREE = mirrorDefinition("mirror-of-life-trapping-free-trapped-creature-");

/**
 * The lasting area fixture's caster as the mirror at (0,0), the target 15 feet away at (3,0) and the far creature at
 * (5,0), every save failing. Each creature's statuses come from its effects, and a change to its effects runs the
 * removed adapter as Foundry's effect hooks do (not awaited); its Tokens move, hide and are marked a server trip later,
 * the movement authority fixing a move's area entries as it approves it (`entered`).
 */
function mirrorFixture(t) {
  const rolls = [];
  const provider = createTestRollProvider({result: {natural: 2, total: 2}});
  const execute = provider.execute;
  provider.execute = request => { rolls.push(request); return execute.call(provider, request); };
  const fixture = lastingAreaFixture(t, {rollProviders: [provider]});
  const {scene, game, areas, sourceActor, sourceToken, targetActor, targetToken, far, farToken, action} = fixture;
  action.system.definition = MIRROR_ACTIVATE;
  const free = actionItem(MIRROR_FREE, sourceActor);
  free.uuid = `${sourceActor.uuid}.Item.${free.id}`;
  const resolveFirst = globalThis.fromUuid;
  globalThis.fromUuid = async ref => (ref === free.uuid ? free : resolveFirst(ref));
  const {grid} = scene;
  Object.assign(grid, {getTopLeftPoint: offset => ({x: offset.i * grid.sizeX, y: offset.j * grid.sizeY}),
    measurePath: ([a, b]) => ({distance: Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y)) / grid.sizeX * grid.distance})});
  scene.dimensions.sceneRect = {contains: (x, y) => (x >= 0) && (y >= 0) && (x < 1000) && (y < 1000)};
  sourceActor.documentName = "Actor";
  // A Foundry Collection iterates its documents, as the fixture's Scenes already do.
  game.actors[Symbol.iterator] = function* () { yield* this.values(); };
  const removed = createFoundryRemoved({game, fromUuidSync: ref => [sourceActor, targetActor, far].find(actor => actor.uuid === ref) ?? null});
  const hooks = [];
  const entered = [];
  for ( const [token, field] of [[sourceToken, 0], [targetToken, 3], [farToken, 5]] ) {
    Object.assign(token, {x: field * grid.sizeX, y: 0, hidden: false, flags: {},
      getCenterPoint(position) { return {x: (position?.x ?? this.x) + (grid.sizeX / 2), y: (position?.y ?? this.y) + (grid.sizeY / 2)}; },
      getOccupiedGridSpaceOffsets(position) { return [grid.getOffset({x: (position?.x ?? this.x) + 1, y: (position?.y ?? this.y) + 1})]; },
      async update(data, operation) {
        if ( operation?.movement ) entered.push(...areas.entered(this, {previous: {x: this.x, y: this.y}, position: {x: data.x, y: data.y}}));
        await new Promise(resolve => setTimeout(resolve));
        for ( const [path, value] of Object.entries(data) ) {
          if ( path === "flags.wildpath.removed" ) this.flags = {...this.flags, wildpath: {...this.flags.wildpath, removed: value}};
          else this[path] = value;
        }
      }});
    const actor = token.actor;
    let effects = [...(actor.effects ?? [])];
    Object.defineProperties(actor, {
      statuses: {configurable: true, get: () => new Set(effects.flatMap(effect => [...(effect.statuses ?? [])]))},
      effects: {configurable: true, get: () => effects, set(next) {
        const before = effects;
        effects = [...next];
        for ( const effect of [...before.filter(entry => !effects.includes(entry)), ...effects.filter(entry => !before.includes(entry))] ) {
          hooks.push(removed.onEffectChanged(effect));
        }
      }}});
    actor.deleteEmbeddedDocuments = async (type, ids) => { actor.effects = effects.filter(effect => !ids.includes(effect.id)); };
  }
  const trapped = actor => [...actor.effects].filter(effect => effect.statuses?.includes?.("trapped") || effect.statuses?.has?.("trapped"));
  const settled = () => Promise.all(hooks.splice(0));
  const startTurn = async (token, turn) => {
    game.combat.turn = turn;
    await areas.onTurn("turn.started", {combatant: {token}});
    await settled();
  };
  const activate = async () => {
    const declared = await fixture.player.declareActionIntent({...fixture.intent, area: {points: []}});
    assert.equal(declared.ok, true, JSON.stringify(declared));
    await settled();
  };
  return {...fixture, free, removed, entered, rolls, trapped, settled, startTurn, activate};
}

test("Mirror of Life Trapping (converted): a creature that sees it within 30 feet and fails its save is trapped and removed from the scene; a Blinded one and a Construct are not asked", async t => {
  assert.equal(validateActionDefinition(MIRROR_ACTIVATE).ok, true, JSON.stringify(validateActionDefinition(MIRROR_ACTIVATE).errors));
  assert.equal(validateActionDefinition(MIRROR_FREE).ok, true, JSON.stringify(validateActionDefinition(MIRROR_FREE).errors));
  const {scene, game, areas, sourceActor, targetActor, targetToken, far, farToken, rolls, trapped, settled, startTurn, activate} = mirrorFixture(t);
  far.system.details = {type: "construct"};
  await activate();
  const [region] = scene.regions;
  assert.deepEqual([region.attachment.token, region.flags.wildpath.area.persistence.endsWhen], ["source-token", "sourceDies"]);
  assert.deepEqual([trapped(targetActor), trapped(far)], [[], []], "appearing around a creature asks no save; entering or a turn start does");

  targetActor.effects = [{id: "blind", statuses: new Set(["blinded"]), flags: {}}];
  await startTurn(targetToken, 1);
  assert.deepEqual(trapped(targetActor), [], "a Blinded creature sees no reflection");
  targetActor.effects = [];
  await areas.apply(region, region.flags.wildpath.area, targetToken, "area.entered");
  await settled();
  const [cell] = trapped(targetActor);
  assert.deepEqual([cell?.flags.wildpath.conditionEffect.metadata.returns, cell?.flags.wildpath.conditionEffect.metadata.endsWhen],
    ["source", "sourceDies"], "seeing it in the same turn (being left out spent nothing), it fails the Charisma save and is trapped");
  assert.equal(conditionsFrom(targetActor, sourceActor, game).trapped, true, "by the mirror");
  assert.deepEqual([targetToken.hidden, targetToken.flags.wildpath.removed], [true, {hidden: false}], "its Token is hidden");

  await startTurn(farToken, 2);
  assert.deepEqual(trapped(far), [], "a Construct is not asked");
  const asked = rolls.length;
  assert.ok(asked > 0, "the trapped creature's save was rolled");
  game.combat.turn = 3;
  const spent = structuredClone(region.flags.wildpath.area.applied);
  // Live round 10: the run went ahead and the authority, leaving out a creature on another plane, asked the GM for targets.
  assert.deepEqual(await areas.onTurn("turn.started", {combatant: {token: targetToken}}), [], "a prisoner's turn start in the area runs nothing");
  await settled();
  assert.deepEqual(region.flags.wildpath.area.applied, spent, "nor spends its once per turn there");
  assert.equal(trapped(targetActor).length, 1, "a prisoner's turn start in the area traps it no further");
  assert.equal(rolls.length, asked, "and asks it no save");
});

test("Mirror of Life Trapping (converted): Free from the mirror brings its prisoner back beside it, saved against only at its next turn start (Q135)", async t => {
  const {scene, gm, sourceActor, sourceToken, targetActor, targetToken, free, entered, trapped, settled, startTurn, activate} = mirrorFixture(t);
  await activate();
  await startTurn(targetToken, 1);
  assert.equal(trapped(targetActor).length, 1, "caught as its turn starts in sight of the mirror");
  // The mirror carried 60 feet away: where it was caught is outside the area now, so reappearing beside it is a step in.
  sourceToken.x = 600;
  const area = scene.regions[0].flags.wildpath.area;
  assert.equal(areaCovers(area, targetToken), false, "its hidden Token stands outside the area");
  const intent = buildFoundryActionUseIntent({actor: sourceActor, action: free, game: {user: {targets: new Set([{document: targetToken}])}}});
  const declared = await gm.declareActionIntent(intent.intent);
  assert.equal(declared.ok, true, JSON.stringify(declared));
  await settled();
  assert.deepEqual(trapped(targetActor), [], "freed");
  assert.deepEqual([Math.abs(targetToken.x - 600) <= 50, targetToken.y <= 50, targetToken.hidden, targetToken.flags.wildpath.removed],
    [true, true, false, null], "beside the mirror, shown again");
  assert.equal(areaCovers(area, targetToken), true, "in the mirror's area");
  assert.deepEqual(entered, [], "reappearing in the mirror's area enters it as no walk in does: no save");
  await startTurn(targetToken, 2);
  assert.equal(trapped(targetActor).length, 1, "its next turn start in sight of the mirror: saved against again");
  assert.equal(scene.regions.length, 1, "the mirror stays active");
});

test("Mirror of Life Trapping (converted): the mirror shattering ends its area and frees every prisoner, each beside it in its own space", async t => {
  const {scene, game, sourceActor, targetActor, targetToken, far, farToken, areas, trapped, settled, startTurn, activate} = mirrorFixture(t);
  await activate();
  await startTurn(targetToken, 1);
  await startTurn(farToken, 2);
  assert.deepEqual([trapped(targetActor).length, trapped(far).length, targetToken.hidden, farToken.hidden], [1, 1, true, true]);
  const dying = createFoundryDying({game, coordinator: {}, resolveAction: async () => ({ok: false}),
    fromUuid: uuid => (uuid === sourceActor.uuid ? sourceActor : null), endWithSource: actor => areas.endWithSource(actor)});
  // Its object Token's 10 Hit Points gone: the Action that killed it settles its death (settleDeaths).
  await dying.settleDeaths([sourceActor.uuid]);
  await settled();
  assert.deepEqual(scene.regions, [], "its area ended with it");
  assert.deepEqual([trapped(targetActor), trapped(far)], [[], []], "every prisoner freed");
  assert.deepEqual([[targetToken.x, targetToken.y, targetToken.hidden], [farToken.x, farToken.y, farToken.hidden]],
    [[50, 0, false], [50, 50, false]], "each beside the mirror, the second beside the first rather than on it");
});

test("an emanation is attached to its caster and covers whoever is next to the caster now", async t => {
  const {scene, sourceToken, targetActor, targetToken, player, areas, intent} = lastingAreaFixture(t, {shape: "emanation"});
  const declared = await player.declareActionIntent({...intent, area: {points: []}});
  assert.equal(declared.ok, true, JSON.stringify(declared));
  assert.equal(targetActor.system.resources.health.value, 24, "the emanation's own hit lands on the adjacent target");
  const [region] = scene.regions;
  assert.deepEqual([region.attachment.token, region.flags.wildpath.area.attached], ["source-token", true]);
  await areas.onTurn("turn.started", {combatant: {token: targetToken}});
  assert.equal(targetActor.system.resources.health.value, 20, "starting a turn next to the caster burns");
  // The caster walks away: the aura goes with it and no longer covers the target.
  sourceToken.getOccupiedGridSpaceOffsets = () => [{i: 6, j: 0}];
  scene.regions[0].flags.wildpath.area.applied = {};
  await areas.onTurn("turn.started", {combatant: {token: targetToken}});
  assert.equal(targetActor.system.resources.health.value, 20);
});

test("an area that catches nobody still happens and leaves its lasting area", async t => {
  const {scene, targetActor, player, gm, intent} = lastingAreaFixture(t);
  // Field (8,8) is in range (40 ft) and empty.
  const declared = await player.declareActionIntent({...intent, area: {points: [{x: 425, y: 425}]}});
  assert.equal(declared.ok, true, JSON.stringify(declared));
  const state = gm.getRecord(declared.resolutionId).state;
  assert.equal(state.status, RESOLUTION_STATE_STATUS.COMPLETED, JSON.stringify(state.errors));
  assert.equal(scene.regions.length, 1);
  assert.equal(targetActor.system.resources.health.value, 30);
});

test("a creature that steps out of a lasting area exits it, and only an area answering exits notices", async t => {
  const {scene, targetActor, targetToken, player, areas, intent} = lastingAreaFixture(t, {on: ["area.exited"]});
  await player.declareActionIntent({...intent, area: {points: [{x: 125, y: 25}]}});
  const [region] = scene.regions;
  targetToken.getOccupiedGridSpaceOffsets = position => [position ? scene.grid.getOffset(position) : {i: 1, j: 0}];
  const inside = {x: 50, y: 0};
  const outside = {x: 500, y: 0};
  assert.deepEqual(areas.exited(targetToken, {previous: inside, position: outside}).map(entry => entry.region.id), [region.id]);
  assert.deepEqual(areas.exited(targetToken, {previous: outside, position: inside}), [], "walking in is not leaving");
  assert.deepEqual(areas.entered(targetToken, {previous: outside, position: inside}), [], "an exit-only area ignores entries");
  await areas.apply(region, region.flags.wildpath.area, targetToken, "area.exited");
  assert.equal(targetActor.system.resources.health.value, 20, "leaving it burns (after the cast's own 6)");
});

test("a Token removed from the scene (flags.wildpath.removed) enters and moves in no lasting area, but still leaves one", async t => {
  const {scene, targetToken, player, areas, intent} = lastingAreaFixture(t, {on: ["area.entered", "area.exited"]});
  await player.declareActionIntent({...intent, area: {points: [{x: 125, y: 25}]}});
  const [region] = scene.regions;
  targetToken.getOccupiedGridSpaceOffsets = position => [position ? scene.grid.getOffset(position) : {i: 1, j: 0}];
  const into = {previous: {x: 500, y: 0}, position: {x: 50, y: 0}};
  const out = {previous: {x: 50, y: 0}, position: {x: 500, y: 0}};
  const ids = entries => entries.map(entry => entry.region.id);
  assert.deepEqual(ids(areas.entered(targetToken, into)), [region.id], "unmarked, it enters");
  // Hand-set as the removed adapter leaves it while the release places the Token.
  targetToken.flags = {...targetToken.flags, wildpath: {...targetToken.flags?.wildpath, removed: {hidden: false}}};
  assert.deepEqual(areas.entered(targetToken, into), [], "marked, it enters nothing: reappearing calls for no save");
  assert.deepEqual(ids(areas.exited(targetToken, out)), [region.id], "marked, it still leaves, releasing what it held there");
});

test("a Token removed from the scene moves in no area answering moving in it", async t => {
  const {region, feet, targetToken} = await thornsFixture(t);
  assert.deepEqual(feet(2, 5), [[region.id, 15]]);
  targetToken.flags = {...targetToken.flags, wildpath: {...targetToken.flags?.wildpath, removed: {hidden: true}}};
  assert.deepEqual(feet(2, 5), [], "marked, no feet are counted");
});

/** A strip of thorns over fields 2 to 6 of row 0 that hurt 2d4 for every 5 feet moved in it (Spike Growth's shape). */
async function thornsFixture(t, options={}) {
  const fixture = lastingAreaFixture(t, options);
  const {scene, areas, sourceToken, targetToken} = fixture;
  const thorns = {schemaVersion: 1, id: "action:thorns:lasting", label: "Thorns", costs: {allOf: []},
    damage: options.damage ?? [{id: "damage-1", expression: {type: "dice", number: 2, faces: 4}, damageType: "piercing"}]};
  const region = await areas.create({options: {persistentArea: {footprint: {topology: "square",
    fields: [2, 3, 4, 5, 6].map(x => ({x, y: 0}))}, definition: {id: "action:thorns", label: "Thorns", area: {shape: "radial",
    size: {value: 5, unit: "ft"}, persistence: {duration: {unit: "round", value: 10}, difficultTerrain: {types: []},
      triggers: [{on: ["area.moved"], per: 5, action: thorns}]}}}, sourceTokenId: sourceToken.id, sceneId: scene.id}},
  state: {configuration: {}}});
  targetToken.getOccupiedGridSpaceOffsets = position => [position ? scene.grid.getOffset(position) : {i: 1, j: 0}];
  const at = field => ({x: field * 50, y: 0});
  const feet = (from, to) => areas.moved(targetToken, {previous: at(from), position: at(to)}).map(entry => [entry.region.id, entry.feet]);
  return {...fixture, region, flag: region.flags.wildpath.area, feet};
}

test("moving in a lasting area counts the feet moved inside it on that step, and nothing outside it", async t => {
  const {region, flag, feet, areas, scene} = await thornsFixture(t);
  assert.equal(areas.hasCrossingAreas(scene), true, "moves on its Scene are checkpointed per step");
  assert.deepEqual(feet(2, 5), [[region.id, 15]], "three spaces inside: 15 feet");
  assert.deepEqual(feet(0, 3), [[region.id, 10]], "in from outside: only the two spaces inside count");
  assert.deepEqual(feet(0, 1), [], "outside it: nothing");
  assert.deepEqual(feet(6, 7), [], "a step out of it ends outside: nothing");
  flag.band = {bottom: 0, top: 0};
  const drop = (from, to) => areas.moved(scene.tokens.get("target-token"), {previous: {x: 150, y: 0, elevation: from}, position: {x: 150, y: 0, elevation: to}});
  assert.deepEqual([drop(15, 0), drop(0, 15), drop(0, 0)].map(moves => moves.map(entry => entry.feet)), [[5], [], []], "straight down into it, up out of it");
  assert.deepEqual(flag.difficultTerrain, {types: []});
  assert.deepEqual(feet(3, 4), [[region.id, 5]], "Difficult Terrain costs double but is 5 feet moved, as one step");
  assert.deepEqual(areas.entered(scene.tokens.get("target-token"), {previous: {x: 0, y: 0}, position: {x: 150, y: 0}}), [],
    "it answers no entering of its own");
});

test("moving 15 feet in a lasting area deals its damage three times over in one resolution, with physical dice", async t => {
  const seen = [];
  const physical = createPhysicalDiceProvider();
  const recording = {...physical, execute(request, context) { seen.push(request); return physical.execute.call(this, request, context); }};
  const {region, flag, targetActor, targetToken, areas, game} = await thornsFixture(t, {rollProviders: [recording],
    rollContext: {physicalRolls: [{total: 7}]}});
  const health = targetActor.system.resources.health.value;
  assert.ok(game.combat, "in combat, where once per turn would otherwise apply");
  const results = await areas.apply(region, flag, targetToken, "area.moved", {feet: 15});
  assert.equal(results.length, 1, "one resolution for the step");
  assert.deepEqual(seen.map(request => rollFormulaForRequest(request).formula), ["6d4"], "2d4 for each of the three 5 feet");
  assert.equal(targetActor.system.resources.health.value, health - 7, "the table's physical dice are the damage");
  assert.equal(flag.applied[targetToken.id], undefined, "it spends no once per turn");
  // The one supplied total (7) is possible on both 6d4 and 2d4, so neither roll is rejected and asked again.
  await areas.apply(region, flag, targetToken, "area.moved", {feet: 5});
  assert.equal(seen.length, 2, "the next step in the same turn hurts again");
  assert.equal(targetActor.system.resources.health.value, health - 14);
  assert.deepEqual(await areas.apply(region, flag, targetToken, "area.moved", {feet: 0}), [], "no distance inside: nothing");
  assert.deepEqual(await areas.apply(region, flag, targetToken, "area.moved", {feet: 4}), [], "less than 5 feet: nothing");
  assert.equal(seen.length, 2);
});

test("damage for each 5 feet moved repeats any spelling of its damage: plain dice merge, counted or bonused by an expression add copies", async t => {
  const byLevel = {type: "context", path: "castLevel"};
  const bonused = {type: "dice", number: 1, faces: 6, bonus: {type: "constant", value: 1}};
  const {region, flag, targetToken, areas} = await thornsFixture(t, {rollProviders: [createPhysicalDiceProvider()],
    rollContext: {physicalRolls: [{total: 13}]},
    damage: [{id: "damage-1", dice: {count: 2, faces: 4}, damageType: "piercing"},
      {id: "damage-2", valueExpression: bonused, damageType: "fire"},
      {id: "damage-3", expression: {type: "dice", number: byLevel, faces: 4}, damageType: "cold"},
      {id: "damage-4", amount: 2, damageType: "acid"}]});
  const [state] = await areas.apply(region, flag, targetToken, "area.moved", {feet: 15});
  const thrice = expression => ({type: "add", terms: [expression, expression, expression]});
  assert.deepEqual(state.actionDefinition.damage.map(part => part.expression), [
    {type: "dice", count: 2, faces: 4, number: 6},
    thrice(bonused),
    thrice({type: "dice", number: byLevel, faces: 4}),
    thrice({type: "constant", value: 2})]);
});

test("a hold its area gives only while in it (Web's Restrained: endsWhen leavesArea) ends on leaving, or with the area", async t => {
  const {scene, targetActor, targetToken, player, areas, intent} = lastingAreaFixture(t, {on: ["area.entered"]});
  await player.declareActionIntent({...intent, area: {points: [{x: 125, y: 25}]}});
  const [region] = scene.regions;
  const flag = region.flags.wildpath.area;
  flag.persistence.triggers = [{on: ["area.entered"], action: {schemaVersion: 1, id: "action:webs", label: "Webs", costs: {allOf: []},
    effects: [{id: "stuck", type: "condition", conditionId: "restrained", metadata: {endsWhen: "leavesArea"}}]}}];
  targetToken.getOccupiedGridSpaceOffsets = position => [position ? scene.grid.getOffset(position) : {i: 1, j: 0}];
  const step = {previous: {x: 50, y: 0}, position: {x: 500, y: 0}};
  assert.deepEqual(areas.exited(targetToken, step).map(entry => entry.region.id), [region.id],
    "an area whose hold ends on leaving notices exits without a trigger of its own");
  const held = () => [...targetActor.effects].filter(effect => effect.system?.type === "restrained");
  targetActor.deleteEmbeddedDocuments = async (type, ids) => {
    assert.equal(type, "ActiveEffect");
    targetActor.effects = [...targetActor.effects].filter(effect => !ids.includes(effect.id));
  };
  await areas.apply(region, flag, targetToken, "area.entered");
  assert.deepEqual(held().map(effect => effect.flags?.wildpath?.conditionEffect?.metadata?.regionId), [region.id],
    "the hold names the Region it came from");
  await areas.apply(region, flag, targetToken, "area.exited");
  assert.deepEqual(held(), [], "leaving the webs ends it");

  // The webs moved off it (the GM drags the Region) end it as leaving them does.
  flag.applied = {};
  await areas.apply(region, flag, targetToken, "area.entered");
  assert.equal(held().length, 1);
  const fields = flag.fields;
  await areas.move({options: {areaMove: {sceneId: scene.id, regionId: region.id, fields: [{x: 9, y: 9}]}}});
  assert.deepEqual(held(), [], "the area moved off it ends it");
  await areas.move({options: {areaMove: {sceneId: scene.id, regionId: region.id, fields}}});

  // The area ending ends it too, on whoever it still holds.
  flag.applied = {};
  await areas.apply(region, flag, targetToken, "area.entered");
  assert.equal(held().length, 1);
  await areas.onRegionDeleted(region);
  assert.deepEqual(held(), []);

  // A Restrained it already has from elsewhere (a Net: another Action and source) is its own instance (Q19): the webs'
  // is stamped beside it, and leaving the webs ends only theirs.
  targetActor.effects = [...targetActor.effects, {id: "net", type: "condition", name: "Restrained", statuses: new Set(["restrained"]),
    system: {type: "restrained"}, flags: {wildpath: {conditionEffect: {conditionId: "restrained", sourceRef: "uuid:Actor.hunter",
      metadata: {actionDefinitionId: "action:net", escapeDC: 10}}}}}];
  flag.applied = {};
  await areas.apply(region, flag, targetToken, "area.entered");
  assert.deepEqual(held().map(effect => effect.flags?.wildpath?.conditionEffect?.metadata?.regionId ?? null), [null, region.id],
    "the webs' Restrained beside the Net's, naming the Region");
  await areas.apply(region, flag, targetToken, "area.exited");
  assert.deepEqual(held().map(effect => effect.id), ["net"], "the Net still holds it");
});

test("the Djinni's Create Whirlwind stays while it concentrates: it holds whoever fails, hurts them as their turns start, and never the Djinni", async t => {
  const whirlwind = packCreatureItem("djinni-mmDjinni00000000", "Create Whirlwind");
  const fixture = lastingAreaFixture(t, {rollProviders: [createTestRollProvider({queue: [{natural: 2, total: 2}, {natural: 2, total: 2}, {total: 20}],
    result: {natural: 2, total: 2}})]});
  const {scene, game, areas, sourceActor, targetActor, targetToken, sourceToken, far, farToken, action, player, intent} = fixture;
  action.system.definition = whirlwind.system.definition;
  sourceActor.system.resources.health = {value: 20, max: 20};
  for ( const actor of [targetActor, far] ) actor.deleteEmbeddedDocuments = async (_type, ids) => {
    actor.effects = [...actor.effects].filter(effect => !ids.includes(effect.id));
  };
  const health = () => [sourceActor, targetActor, far].map(actor => actor.system.resources.health.value);
  const held = () => [sourceActor, targetActor, far].map(actor => [...actor.effects].filter(effect => effect.system?.type === "restrained").length);
  const before = health();
  // Its 20 feet around (3,0) cover all three, the far creature at (5,0) too.
  assert.equal((await player.declareActionIntent({...intent, area: {points: [{x: 175, y: 25}]}})).ok, true);
  const [region] = scene.regions;
  assert.equal(areaCovers(region.flags.wildpath.area, sourceToken), true, "the Djinni stands in it");
  assert.deepEqual([health(), held()], [before, [0, 1, 1]], "a save as it appears: Restrained, no damage yet, the Djinni unaffected");
  const start = token => areas.onTurn("turn.started", {combatant: {token, combat: game.combat}, context: {round: 1, turn: game.combat.turn}});
  game.combat.turn = 1;
  await start(targetToken);
  await start(sourceToken);
  assert.deepEqual(health(), [before[0], before[1] - 20, before[2]], "the 6d6 (20) as the held creature's own turn starts");
  // One that is Restrained by something else, or by nothing, takes none.
  far.effects = [];
  await start(farToken);
  assert.equal(health()[2], before[2]);
  // Entering saves once a turn.
  const entered = () => areas.apply(region, region.flags.wildpath.area, farToken, "area.entered");
  assert.deepEqual([(await entered()).length, (await entered()).length, held()[2]], [1, 0, 1]);
  // Moved off the near one, it lets go of it and keeps the far one.
  region.shapes = [{type: "grid", offsets: [{i: 5, j: 0}, {i: 6, j: 0}]}];
  await areas.onRegionUpdated(region, {shapes: region.shapes});
  assert.deepEqual(held(), [0, 0, 1]);
  // Its concentration ending ends it, and what it held.
  const [marker] = sourceActor.effects;
  await areas.onEffectDeleted(marker);
  assert.equal(scene.regions.length, 0);
  await areas.onRegionDeleted(region);
  assert.deepEqual(held(), [0, 0, 0]);
  // Its free move, once a turn on its own turn; the start-of-turn damage is no Action.
  const move = packCreatureItem("djinni-mmDjinni00000000", "Create Whirlwind (Move)").system;
  assert.deepEqual([move.definition.costs, move.definition.requires, move.definition.moveArea, move.ruleElements[0].data.recovery],
    [{allOf: [{capability: "create-whirlwind-move", amount: 1}]}, {equals: {path: "ownTurn", value: true}},
      {of: whirlwind.system.definition.id, distance: 20}, "turn"]);
  assert.equal(packed("srd-creatures", "djinni-mmDjinni00000000.json").items
    .filter(item => item.name.startsWith("Create Whirlwind")).length, 2);
});

test("Smite of Protection: Divine Smite alone gives its paladin and the allies in its aura Half Cover, an aura of 30 feet from level 18", async t => {
  const feature = srdItem("smite-of-protection-phbpdnSmiteOfPro.json");
  const fixture = lastingAreaFixture(t);
  const {scene, areas, automation, sourceActor, sourceToken, targetActor, targetToken, far, farToken} = fixture;
  const level = value => { sourceActor.system.classes = [{id: "paladin", name: "Paladin", level: value}]; };
  level(17);
  sourceActor.items = [{id: "smite", ...feature}];
  const foeToken = summonedToken(fixture, "foe", {i: 0, j: 1});
  const foe = foeToken.actor;
  for ( const token of [sourceToken, targetToken, farToken] ) token.disposition = 1;
  foeToken.disposition = -1;
  for ( const actor of [sourceActor, targetActor, far, foe] ) {
    actor.effects = [];
    actor.deleteEmbeddedDocuments = async (_type, ids) => { actor.effects = [...actor.effects].filter(effect => !ids.includes(effect.id)); };
  }
  const covered = () => [sourceActor, targetActor, far, foe].map(actor => [...actor.effects].filter(effect => effect.statuses?.has?.("coverHalf")
    || (effect.system?.type === "coverHalf")).length);
  const aura = () => [...sourceActor.effects].filter(effect => effect.name === "Smite of Protection");
  // The tags a completed cast of the shipped spell tells: its own Action's, never written by hand.
  const casting = file => actionCompletedEvent({state: {actionDefinition:
    srdItem(`${file}.json`).system.definition}}).tags;
  let key = 0;
  const cast = file => automation.dispatch("action.cast", {actor: sourceActor, token: sourceToken, targets: [], tags: casting(file),
    key: `cast-${++key}`});
  for ( const {data: {action}} of feature.system.ruleElements ) {
    assert.deepEqual([validateActionDefinition(action).errors, validateCarriedArea(action.effects[0].ruleElements[0]).errors], [[], []]);
  }
  assert.deepEqual([(await cast("shining-smite-phbsplShiningSmi")).length, aura().length], [0, 0], "another smite does nothing");
  // Paladin's Smite is Divine Smite too, cast by the 2014 rules.
  for ( const smite of ["divine-smite-phbsplDivineSmit", "divine-smite-undead-or-fiend-1whw1n114z2zon00",
    "paladin-s-smite-1llhn9z4a3md1000", "paladin-s-smite-undead-or-fiend-9aib641e65tp2000"] ) {
    sourceActor.effects = [];
    await cast(smite);
    assert.equal(aura().length, 1, smite);
  }
  await cast("paladin-s-smite-1llhn9z4a3md1000");
  assert.equal(aura().length, 1, "a second smite refreshes the one aura");
  assert.deepEqual([aura()[0].duration, aura()[0].flags.wildpath.conditionEffect.metadata.endsWhen],
    [{value: 1, units: "rounds", expiry: "turnStart"}, "incapacitated"], "until its next turn starts, or it is Incapacitated");
  await areas.ownAreas(sourceToken);
  const [region] = scene.regions;
  assert.deepEqual(covered(), [1, 1, 0, 0], "itself and the ally beside it as it appears; not the ally 25 feet away, nor the enemy");
  const flag = region.flags.wildpath.area;
  await areas.apply(region, flag, targetToken, "area.exited");
  await areas.apply(region, flag, farToken, "area.entered");
  await areas.apply(region, flag, foeToken, "area.entered");
  assert.deepEqual(covered(), [1, 0, 1, 0], "an ally leaving loses it, one entering gains it, an enemy entering does not");
  // Its effect ends (the start of its next turn): so do the area and the cover.
  sourceActor.effects = [...sourceActor.effects].filter(effect => !aura().includes(effect));
  await areas.ownAreas(sourceToken);
  assert.equal(scene.regions.length, 0);
  await areas.onRegionDeleted(region);
  assert.deepEqual(covered(), [0, 0, 0, 0]);
  level(18);
  await cast("divine-smite-phbsplDivineSmit");
  await areas.ownAreas(sourceToken);
  assert.deepEqual([scene.regions.length, covered()], [1, [1, 1, 1, 0]], "30 feet from level 18, once");
});

test("an area's leavesArea ending is read in any form: in a list, as {when}, as a custom effect's own endsWhen (wave E A16)", async t => {
  const {scene, targetActor, targetToken, player, areas, intent} = lastingAreaFixture(t, {on: ["area.entered"]});
  await player.declareActionIntent({...intent, area: {points: [{x: 125, y: 25}]}});
  const [region] = scene.regions;
  const flag = region.flags.wildpath.area;
  // A homebrew bog: Restrained until hurt or out of it, and a custom Mired held only while in it.
  flag.persistence.triggers = [{on: ["area.entered"], action: {schemaVersion: 1, id: "action:bog", label: "Bog", costs: {allOf: []},
    effects: [{id: "stuck", type: "condition", conditionId: "restrained", metadata: {endsWhen: ["damaged", {when: "leavesArea"}]}},
      {id: "effect-1", type: "effect", name: "Mired", endsWhen: "leavesArea", ruleElements: [{schemaVersion: 1, id: "mired-1",
        type: "Modifier", data: {domains: ["speed.multiplier"], modifierType: "untyped", value: 0.5}}]}]}}];
  targetToken.getOccupiedGridSpaceOffsets = position => [position ? scene.grid.getOffset(position) : {i: 1, j: 0}];
  assert.deepEqual(areas.exited(targetToken, {previous: {x: 50, y: 0}, position: {x: 500, y: 0}}).map(entry => entry.region.id),
    [region.id], "an area whose hold ends on leaving, in a list, notices exits without a trigger of its own");
  targetActor.deleteEmbeddedDocuments = async (type, ids) => {
    assert.equal(type, "ActiveEffect");
    targetActor.effects = [...targetActor.effects].filter(effect => !ids.includes(effect.id));
  };
  const held = () => [...targetActor.effects].filter(effect => (effect.system?.type === "restrained") || (effect.name === "Mired"))
    .map(effect => effect.flags?.wildpath?.conditionEffect?.metadata?.regionId);
  await areas.apply(region, flag, targetToken, "area.entered");
  assert.deepEqual(held(), [region.id, region.id], "both name the Region they came from");
  await areas.apply(region, flag, targetToken, "area.exited");
  assert.deepEqual(held(), [], "leaving the bog ends both");
});

test("a custom effect its area gives only while in it (Spirit Guardians' Half Speed) is on it while it is in the area, beside other effects", async t => {
  const halved = {id: "effect-1", type: "effect", name: "Half Speed", ruleElements: [{schemaVersion: 1, id: "half-speed-1", type: "Modifier",
    data: {domains: ["speed.multiplier"], modifierType: "untyped", value: 0.5}}], duration: {value: 600, units: "seconds", expiry: "turnStart"},
    metadata: {endsWhen: "leavesArea"}};
  const {scene, targetActor, targetToken, player, areas, intent} = lastingAreaFixture(t, {on: ["area.entered"],
    action: {...BURNING, id: "action:guardians:lasting", effects: [halved]}});
  // An unrelated custom effect it already has (another spell's, unstamped, no condition type) is not this one held elsewhere.
  targetActor.effects = [...targetActor.effects, {id: "blessed", name: "Blessed", statuses: new Set(["action:bless:effect-1"]), system: {},
    flags: {wildpath: {conditionEffect: {metadata: {}}}}}];
  targetActor.deleteEmbeddedDocuments = async (type, ids) => {
    assert.equal(type, "ActiveEffect");
    targetActor.effects = [...targetActor.effects].filter(effect => !ids.includes(effect.id));
  };
  const slowed = () => [...targetActor.effects].filter(effect => effect.name === "Half Speed");
  const health = () => targetActor.system.resources.health.value;
  await player.declareActionIntent({...intent, area: {points: [{x: 125, y: 25}]}});
  const [region] = scene.regions;
  const flag = region.flags.wildpath.area;
  assert.deepEqual(slowed().map(effect => effect.flags?.wildpath?.conditionEffect?.metadata?.regionId), [region.id],
    "the area appearing around it gives it Half Speed, naming the Region");
  assert.equal(health(), 24, "only the cast's burst: appearing repeats none of the area's damage");
  await areas.apply(region, flag, targetToken, "area.exited");
  assert.deepEqual(slowed(), [], "leaving the Emanation ends it");
  await areas.apply(region, flag, targetToken, "area.entered");
  assert.deepEqual([slowed().length, health()], [1, 20]);
  await areas.apply(region, flag, targetToken, "area.exited");
  await areas.apply(region, flag, targetToken, "area.entered");
  assert.deepEqual([slowed().length, health()], [1, 20], "back in on the same turn: slowed again, but no second damage");
  await areas.onRegionDeleted(region);
  assert.deepEqual(slowed(), [], "the Emanation ending (its caster's concentration moved on) ends it");
  assert.deepEqual([...targetActor.effects].map(effect => effect.id), ["blessed"], "the other spell's effect stays");
});

/** A lasting area's trigger that only holds a custom effect on whoever is in it (an Antimagic Field's, by hand). */
const FIELD = {schemaVersion: 1, id: "action:field:lasting", label: "Field", costs: {allOf: []}, effects: [{id: "effect-1", type: "effect",
  name: "In the Field", ruleElements: [{schemaVersion: 1, id: "field-1", type: "Modifier", data: {domains: ["speed.multiplier"],
    modifierType: "untyped", value: 0.5}}], metadata: {endsWhen: "leavesArea"}}]};

test("an emanation that includesAnchor covers its own Token from the cast on and through its steps (Antimagic Field, Q138 (a))", async t => {
  for ( const includesAnchor of [true, false] ) {
    const {scene, sourceActor, sourceToken, targetActor, player, areas, intent} = lastingAreaFixture(t, {shape: "emanation",
      on: ["area.entered"], action: FIELD, persistence: {includesAnchor}});
    await player.declareActionIntent({...intent, area: {points: []}});
    const [region] = scene.regions;
    const flag = region.flags.wildpath.area;
    const fielded = actor => [...actor.effects].filter(effect => effect.name === "In the Field")
      .map(effect => effect.flags?.wildpath?.conditionEffect?.metadata?.regionId);
    assert.deepEqual([flag.persistence.includesAnchor, areaCovers(flag, sourceToken), fielded(sourceActor), fielded(targetActor)],
      includesAnchor ? [true, true, [region.id], [region.id]] : [undefined, false, [], [region.id]],
      `includesAnchor ${includesAnchor}: the caster is inside its own field, held by it as it appears, as the creature beside it is`);
    sourceToken.getOccupiedGridSpaceOffsets = position => [position ? scene.grid.getOffset(position) : {i: 0, j: 0}];
    const step = {previous: {x: 0, y: 0}, position: {x: 500, y: 0}};
    assert.deepEqual([areas.exited(sourceToken, step), areas.entered(sourceToken, {previous: step.position, position: step.previous})],
      [[], []], "a long step neither leaves nor enters the field it carries");
    flag.persistence.triggers.push({on: ["area.moved"], action: BURNING});
    assert.deepEqual(areas.moved(sourceToken, step), [], "nor moves in it");
  }
});

test("a cast emanation that includesSpace is placed with its caster's own space: a creature sharing it is caught, the caster never", async t => {
  for ( const includesSpace of [true, false] ) {
    const {game, intent, targetToken} = areaFixture(t, {shape: "emanation", persistence: {includesSpace, triggers: []}});
    targetToken.getOccupiedGridSpaceOffsets = () => [{i: 0, j: 0}];
    const resolved = await foundryActionIntentToStagedOptions({intent: {...intent, area: {points: []}}, senderUserId: "player-a", game});
    assert.equal(resolved.ok, true, resolved.reason);
    assert.deepEqual([resolved.options.targets.map(target => target.tokenId), resolved.options.persistentArea.footprint.fields.length],
      includesSpace ? [["target-token"], 9] : [[], 8], `includesSpace ${includesSpace}: its ring, and its caster's space with it`);
  }
});

test("overlapping areas holding one custom effect hand it over: entering the second keeps the first's, leaving or ending the first hands it on", async t => {
  const {scene, sourceToken, targetActor, targetToken, player, areas, intent} = lastingAreaFixture(t, {on: ["area.entered"], action: FIELD});
  await player.declareActionIntent({...intent, area: {points: [{x: 125, y: 25}]}});
  const [first] = scene.regions;
  const [second] = await scene.createEmbeddedDocuments("Region", [{name: first.name, shapes: first.shapes,
    flags: {wildpath: {area: {...structuredClone(first.flags.wildpath.area), applied: {}}}}}]);
  const writes = [];
  targetActor.deleteEmbeddedDocuments = async (type, ids) => {
    writes.push(["delete", ids]);
    targetActor.effects = [...targetActor.effects].filter(effect => !ids.includes(effect.id));
  };
  targetActor.updateEmbeddedDocuments = async (type, updates) => {
    assert.equal(type, "ActiveEffect");
    writes.push(["update", updates.map(update => update._id)]);
    for ( const update of updates ) {
      [...targetActor.effects].find(effect => effect.id === update._id).flags.wildpath.conditionEffect.metadata.regionId
        = update["flags.wildpath.conditionEffect.metadata.regionId"];
    }
  };
  const fielded = () => [...targetActor.effects].filter(effect => effect.name === "In the Field")
    .map(effect => [effect.id, effect.flags?.wildpath?.conditionEffect?.metadata?.regionId]);
  const [[id]] = fielded();
  assert.deepEqual(fielded(), [[id, first.id]], "the first field appearing around it gives it the effect");
  assert.equal((await areas.apply(second, second.flags.wildpath.area, targetToken, "area.entered")).length, 1,
    "entering the second still acts (refreshing it), so it stops a mover as entering any area does (Q139 (b) default)");
  assert.deepEqual(fielded(), [[id, first.id]], "the first keeps its stamp");
  await areas.apply(first, first.flags.wildpath.area, targetToken, "area.exited");
  assert.deepEqual([fielded(), writes], [[[id, second.id]], [["update", [id]]]], "leaving the first hands it to the second: one update");
  const away = {x: 500, y: 0};
  targetToken.getOccupiedGridSpaceOffsets = position => [position ? scene.grid.getOffset(position) : {i: 1, j: 0}];
  await areas.apply(first, first.flags.wildpath.area, targetToken, "area.entered");
  await areas.apply(second, second.flags.wildpath.area, targetToken, "area.exited", {position: away});
  assert.deepEqual(fielded(), [], "a step that left both (judged where it ended, not where the Token stands now) removes it");
  writes.length = 0;
  first.flags.wildpath.area.applied = {};
  await areas.apply(first, first.flags.wildpath.area, targetToken, "area.entered");
  await areas.onRegionDeleted(first);
  assert.deepEqual([fielded().map(([, regionId]) => regionId), writes], [[second.id], [["update", [fielded()[0][0]]]]],
    "the first ending hands it on too");
  await areas.apply(second, second.flags.wildpath.area, targetToken, "area.exited", {position: away});
  assert.deepEqual(fielded(), [], "leaving the last removes it");
  // An area that spares the creature (its caster's side, affects: "enemies") takes nothing over.
  second.flags.wildpath.area.persistence.affects = "enemies";
  targetToken.disposition = sourceToken.disposition;
  first.flags.wildpath.area.applied = {};
  await areas.apply(first, first.flags.wildpath.area, targetToken, "area.entered");
  await areas.apply(first, first.flags.wildpath.area, targetToken, "area.exited");
  assert.deepEqual(fielded(), [], "spared by the second, it loses the effect with the first");
  // A removed Token (it enters no area) or a dead creature (passed by) is not handed over either.
  second.flags.wildpath.area.persistence.affects = null;
  for ( const [removed, statuses] of [[true, []], [false, ["dead"]]] ) {
    targetToken.flags = {wildpath: removed ? {removed: {}} : {}};
    first.flags.wildpath.area.applied = {};
    await areas.apply(first, first.flags.wildpath.area, targetToken, "area.entered");
    assert.equal(fielded().length, 1, "the first gives it while the creature can still enter");
    targetActor.statuses = new Set(statuses);
    await areas.apply(first, first.flags.wildpath.area, targetToken, "area.exited");
    assert.deepEqual(fielded(), [], removed ? "a removed Token loses it with the first" : "so does a dead creature");
    targetActor.statuses = new Set();
  }
});

/** Antimagic Field's second trigger, hand-written (wave D B12): creatures summoned by ongoing spells wink out while inside. */
const WINKED_OUT_RULES = [{schemaVersion: 1, id: "winked-out.unaffected", type: "Unaffected", data: {actions: {}}},
  {schemaVersion: 1, id: "winked-out.sealed", type: "Forbid", data: {actions: {}}},
  {schemaVersion: 1, id: "winked-out.still", type: "ResourceCap", data: {resources: ["movement"], maximum: 0}}];
const WINKED_OUT = {schemaVersion: 1, id: "action:field:lasting-summons", label: "Field", costs: {allOf: []},
  targeting: {eligible: {atLeast: {path: "summon.castLevel", value: 0}}},
  effects: [{id: "effect-1", type: "effect", name: "Winked Out", metadata: {endsWhen: "leavesArea"}, ruleElements: WINKED_OUT_RULES}]};

test("a lasting area's trigger for creatures ongoing spells summoned (summon.castLevel, wave D B12): Winked Out while inside, a Simulacrum's copy too, never a familiar", async t => {
  assert.deepEqual(validateActionDefinition({schemaVersion: 1, id: "action:field", label: "Field", costs: {allOf: []},
    targeting: {type: "area"}, area: {shape: "emanation", size: {value: 10, unit: "ft"},
      persistence: {triggers: [{on: ["area.entered"], action: WINKED_OUT}]}}}).errors, []);
  const {scene, targetActor, targetToken, player, areas, intent} = lastingAreaFixture(t, {on: ["area.entered"], action: WINKED_OUT});
  targetActor.deleteEmbeddedDocuments = async (type, ids) => {
    targetActor.effects = [...targetActor.effects].filter(effect => !ids.includes(effect.id));
  };
  const winked = () => [...targetActor.effects].filter(effect => effect.name === "Winked Out");
  // Its Token's summon flag, as the summons adapter writes it: a level only when Dispel Magic could end it.
  const summoned = extra => { targetToken.flags = {wildpath: {summon: {casterUuid: "Actor.wizard", kind: "summon", ...extra}}}; };
  await player.declareActionIntent({...intent, area: {points: [{x: 125, y: 25}]}});
  assert.deepEqual(winked(), [], "a creature no spell summoned stays itself as the field appears around it");
  const [region] = scene.regions;
  const flag = region.flags.wildpath.area;
  const enter = async extra => { summoned(extra); await areas.apply(region, flag, targetToken, "area.entered"); return winked().length; };
  assert.equal(await enter({}), 0, "an instantaneous spell's creature (Find Familiar) has no cast level");
  assert.equal(await enter({castLevel: 3}), 1, "a conjured creature winks out");
  assert.deepEqual(winked()[0].flags.wildpath.conditionEffect.metadata.regionId, region.id, "held by the field");
  await areas.apply(region, flag, targetToken, "area.exited");
  assert.equal(winked().length, 0, "back when it leaves");
  assert.equal(await enter({castLevel: 0}), 1, "a lasting cantrip's (Mage Hand) at level 0");
  await areas.apply(region, flag, targetToken, "area.exited");
  // The Simulacrum cross-check (plan S7): a dispellable copy keeps its cast level, so it winks out as the 2024 text says.
  assert.equal(await enter({castLevel: 7, of: "Actor.simulacrum"}), 1, "a Simulacrum's copy winks out");
});

test("two overlapping fields: the first ending hands its Winked Out and its other held effect to the second, not barred by Winked Out's own Unaffected", async t => {
  const {scene, targetActor, targetToken, player, areas, intent} = lastingAreaFixture(t, {on: ["area.entered"], action: WINKED_OUT});
  await player.declareActionIntent({...intent, area: {points: [{x: 125, y: 25}]}});
  const [first] = scene.regions;
  // Antimagic Field's two triggers: its held effect (here FIELD's), then Winked Out for a conjured creature.
  first.flags.wildpath.area.persistence.triggers.unshift({on: ["area.entered"], action: FIELD});
  first.flags.wildpath.area.applied = {};
  targetActor.effects = [];
  targetToken.flags = {wildpath: {summon: {casterUuid: "Actor.wizard", kind: "summon", castLevel: 3}}};
  await areas.apply(first, first.flags.wildpath.area, targetToken, "area.entered");
  const [second] = await scene.createEmbeddedDocuments("Region", [{name: first.name, shapes: first.shapes,
    flags: {wildpath: {area: {...structuredClone(first.flags.wildpath.area), applied: {}}}}}]);
  const writes = [];
  targetActor.deleteEmbeddedDocuments = async (type, ids) => {
    writes.push(["delete", ids]);
    targetActor.effects = [...targetActor.effects].filter(effect => !ids.includes(effect.id));
  };
  targetActor.updateEmbeddedDocuments = async (type, updates) => {
    writes.push(["update", updates.map(update => update._id)]);
    for ( const update of updates ) {
      [...targetActor.effects].find(effect => effect.id === update._id).flags.wildpath.conditionEffect.metadata.regionId
        = update["flags.wildpath.conditionEffect.metadata.regionId"];
    }
  };
  const held = () => [...targetActor.effects].filter(effect => ["Winked Out", "In the Field"].includes(effect.name))
    .map(effect => [effect.name, effect.flags.wildpath.conditionEffect.metadata.regionId]).sort();
  assert.deepEqual(held(), [["In the Field", first.id], ["Winked Out", first.id]]);
  assert.ok(targetActor.unaffectingRule(WINKED_OUT), "Winked Out leaves it untouched by the second field's trigger");
  await areas.apply(first, first.flags.wildpath.area, targetToken, "area.exited");
  assert.deepEqual(held(), [["In the Field", second.id], ["Winked Out", second.id]], "both handed to the second");
  assert.equal(writes.some(([kind]) => kind === "delete"), false, "nothing deleted");
});

test("an aura whose caster walks away exits the creatures it leaves behind", async t => {
  const {scene, sourceToken, targetToken, player, areas, intent} = lastingAreaFixture(t, {shape: "emanation", on: ["area.exited"]});
  await player.declareActionIntent({...intent, area: {points: []}});
  sourceToken.getOccupiedGridSpaceOffsets = position => [position ? scene.grid.getOffset(position) : {i: 0, j: 0}];
  const sweeps = areas.swept(sourceToken, {previous: {x: 0, y: 0}, position: {x: 500, y: 0}});
  assert.deepEqual(sweeps.map(({event, tokens}) => [event, tokens.map(token => token.id)]), [["area.exited", [targetToken.id]]]);
  assert.deepEqual(areas.swept(sourceToken, {previous: {x: 500, y: 0}, position: {x: 0, y: 0}}), [],
    "walking back covers the creature again, which an exit-only aura does not answer");
});

test("an aura enters no creature while it or its caster is removed from the scene (flags.wildpath.removed), but still exits", async t => {
  const {scene, sourceToken, targetToken, player, areas, intent} = lastingAreaFixture(t, {shape: "emanation",
    on: ["area.entered", "area.exited"]});
  await player.declareActionIntent({...intent, area: {points: []}});
  sourceToken.getOccupiedGridSpaceOffsets = position => [position ? scene.grid.getOffset(position) : {i: 0, j: 0}];
  const away = {previous: {x: 0, y: 0}, position: {x: 500, y: 0}};
  const back = {previous: {x: 500, y: 0}, position: {x: 0, y: 0}};
  const sweeps = step => areas.swept(sourceToken, step).map(({event, tokens}) => [event, tokens.map(token => token.id)]);
  assert.deepEqual(sweeps(back), [["area.entered", [targetToken.id]]], "unmarked, walking back enters it");
  const mark = token => { token.flags = {...token.flags, wildpath: {...token.flags?.wildpath, removed: {hidden: false}}}; };
  const unmark = token => { delete token.flags.wildpath.removed; };
  mark(targetToken);
  assert.deepEqual(sweeps(back), [], "a marked creature is not entered");
  assert.deepEqual(sweeps(away), [["area.exited", [targetToken.id]]], "a marked creature is still exited");
  unmark(targetToken);
  mark(sourceToken);
  assert.deepEqual(sweeps(back), [], "a marked caster's aura enters nobody");
  assert.deepEqual(sweeps(away), [["area.exited", [targetToken.id]]], "a marked caster's aura still exits");
});

/** A summoned creature's Token (a Flaming Sphere, a Guardian of Faith) beside the lasting area fixture's creatures. */
function summonedToken(fixture, id, offset, actionId="action:sphere") {
  const {scene, sourceActor} = fixture;
  const actor = withFoundryActorSystem(fakeActor(`${id}-model`, {system: targetActorSystem(10, 10)}));
  const token = fakeTokenDocument({id, actor, scene, offset});
  Object.assign(actor, {uuid: `${token.uuid}.Actor.${actor.id}`, isToken: true, token, tokens: [token]});
  token.flags = {wildpath: {summon: {casterUuid: sourceActor.uuid, kind: "summon", actionId}}};
  token.update = async data => { token.light = data.light; };
  scene.tokens.push(token);
  return token;
}

/** A summon Action whose creature carries a lasting area of BURNING, `damage` a time, on `on` (summon.area). */
const carrying = (damage, {on=["turn.ended"], size=5, persistence={}, targeting=null}={}) => ({schemaVersion: 1, id: "action:sphere", label: "Sphere",
  costs: {allOf: []}, summon: {actorRef: "Actor.sphere", count: 1, area: {shape: "emanation", size: {value: size, unit: "ft"},
    persistence: {...persistence, triggers: [{on, action: {...BURNING, damage: [{...BURNING.damage[0], expression: {type: "constant", value: damage}}],
      ...(targeting ? {targeting} : {})}}]}}}});

test("a summon's carried area: attached to its creature, drawn as it is worked out, its caster's, its slot's, never itself (summon.area)", async t => {
  const fixture = lastingAreaFixture(t);
  const {scene, sourceToken, targetActor, targetToken, far, farToken, areas, game} = fixture;
  const sphere = summonedToken(fixture, "sphere", {i: 2, j: 0});
  const light = {persistence: {light: {bright: 20, dim: 40}}};
  const spell = definition => ({...definition, metadata: {spellLevel: 2}});
  const event = {state: {source: {tokenId: sourceToken.id}, actionDefinition: spell(carrying(4, light)),
    configuration: {castingLevel: 3, effectiveDefinition: spell(carrying(6, light))}}};
  const [region] = await areas.carry(event, [sphere]);
  const flag = region.flags.wildpath.area;
  assert.deepEqual([region.attachment.token, flag.anchorTokenId, flag.sourceTokenId, flag.castLevel], ["sphere", "sphere", "source-token", 3],
    "it follows the sphere; it is its caster's; the slot it was cast with, so Dispel Magic can choose it (Q31)");
  assert.deepEqual(spellAreasWithin(sourceToken, 120).map(entry => entry.region), [region], "Dispel Magic lists it");
  assert.deepEqual(flag.fields, areaFields(flag, scene), "drawn where it is worked out");
  assert.equal(region.shapes[0].offsets.length, flag.fields.length);
  assert.ok(flag.fields.length > 1, "its ring, not the sphere's own space");
  assert.deepEqual(sphere.light, {bright: 20, dim: 40, negative: false}, "its light is the sphere's");
  await endTurn(areas, game, targetToken, 0);
  assert.equal(targetActor.system.resources.health.value, 24, "the configured (upcast) damage, as its turn ends beside the sphere");
  const sphereHealth = sphere.actor.system.resources.health.value;
  await endTurn(areas, game, sphere, 0);
  await endTurn(areas, game, farToken, 0);
  assert.deepEqual([sphere.actor.system.resources.health.value, far.system.resources.health.value], [sphereHealth, 30],
    "never the sphere itself, nor one out of reach");
  const [unslotted] = await areas.carry({state: {source: {tokenId: sourceToken.id}, actionDefinition: spell(carrying(4))}},
    [summonedToken(fixture, "sphere-2", {i: 6, j: 0})]);
  assert.equal(unslotted.flags.wildpath.area.castLevel, 2, "with no slot chosen, its spell's own level");
  // An undispellable summon's area keeps no level either: dispelling it would end the summon (wave D S7).
  const undispellable = spell(carrying(4));
  undispellable.summon.dispellable = false;
  const [kept] = await areas.carry({state: {source: {tokenId: sourceToken.id}, actionDefinition: undispellable,
    configuration: {castingLevel: 3}}}, [summonedToken(fixture, "sphere-3", {i: 8, j: 0})]);
  assert.equal(kept.flags.wildpath.area.castLevel, null, "summon.dispellable: false reaches the area it carries");
  game.users.activeGM = game.users.get("player-a");
  assert.deepEqual(await areas.carry(event, [sphere]), [], "only the active GM");
});

for ( const [where, offset, netted] of [["beside the spirit", {i: 2, j: 0}, false], ["in the spirit's own space", {i: 1, j: 0}, false],
  ["Restrained by a net too", {i: 2, j: 0}, true]] ) {
  test(`Conjure Elemental's spirit holds an enemy ${where}, and one successful repeat ends all of its hold`, async t => {
    const fixture = lastingAreaFixture(t, {rollProviders: [createTestRollProvider({queue: [{natural: 2, total: 2}, {total: 20}, {natural: 20, total: 40}], result: {natural: 20, total: 40}})]});
    const {sourceToken, targetActor, targetToken, areas, automation, game} = fixture;
    const definition = structuredClone(srdItem("conjure-elemental-phbsplConjureEle").system.definition);
    definition.summon.area.persistence.triggers[0].action.save.dc = {value: 15};
    if ( netted ) targetActor.effects = [{id: "net", type: "condition", name: "Restrained", statuses: new Set(["restrained"]), system: {type: "restrained"},
      flags: {wildpath: {conditionEffect: {conditionId: "restrained", sourceRef: "uuid:Actor.hunter", metadata: {actionDefinitionId: "action:net"}}}}}];
    sourceToken.disposition = 1;
    await areas.carry({state: {source: {tokenId: sourceToken.id}, actionDefinition: definition}}, [summonedToken(fixture, "spirit", offset, definition.id)]);
    targetActor.deleteEmbeddedDocuments = async (_type, ids) => { targetActor.effects = [...targetActor.effects].filter(({id}) => !ids.includes(id)); };
    const others = () => [...targetActor.effects].filter(({id}) => id !== "net").flatMap(({statuses}) => [...statuses]).sort();
    await areas.onTurn("turn.started", {combatant: {actor: targetActor, token: targetToken, combat: game.combat}, context: {round: 1, turn: 0}});
    assert.deepEqual(others(), ["held-by-spirit", "restrained"]);
    const effects = [...targetActor.effects];
    effects.get = id => effects.find(effect => effect.id === id);
    targetActor.effects = effects;
    await automation.dispatch("turn.started", {actor: targetActor, token: targetToken, data: {hadEffects: effects.map(({id}) => id), round: 2, turn: 0}});
    assert.deepEqual([others(), [...targetActor.effects].length], [[], netted ? 1 : 0], "the spirit is free to hold another; the net stays");
  });
}

/** A CarriedArea rule (a gibbering mouther's Aberrant Ground: 10-foot Difficult Terrain around it), `rest` its other rule keys. */
const aberrantGround = (rest={}) => ({schemaVersion: 1, id: "aberrant-ground", type: "CarriedArea", data: {label: "Aberrant Ground",
  area: {shape: "emanation", size: {value: 10, unit: "ft"}, persistence: {difficultTerrain: {types: []}, triggers: []}}}, ...rest});

test("validateCarriedArea: an emanation with no lifetime of its own, a valid lasting area, and no predicate; a summon's area keeps its own rules", () => {
  assert.deepEqual(validateCarriedArea(aberrantGround()), {ok: true, errors: []});
  const paths = rule => validateCarriedArea(rule).errors.map(entry => entry.path);
  const persisting = extra => aberrantGround({data: {area: {...aberrantGround().data.area, persistence: {...aberrantGround().data.area.persistence, ...extra}}}});
  assert.deepEqual([{concentration: true}, {duration: {unit: "round", value: 10}}, {onObject: "o"}, {budget: {damage: 60}}, {endsWhen: "sourceDies"}]
    .map(extra => paths(persisting(extra))), Array(5).fill(["data.area.persistence"]), "concentration, a duration, an object, a budget, an ending");
  assert.deepEqual(paths(aberrantGround({predicate: {equals: {path: "a", value: 1}}})), ["predicate"], "gated by an effect, not a predicate");
  assert.deepEqual([paths({...aberrantGround(), data: {area: {shape: "radial"}}}), paths({...aberrantGround(), data: {}})],
    [["data.area"], ["data.area"]], "not an emanation, or none");
  assert.deepEqual(paths(persisting({affects: "everyone"})), ["data.area.persistence.affects"], "then its persistence as any lasting area's");
  // A summon's carried area may still spend a budget (Guardian of Faith), but has no duration of its own.
  const summon = persistence => validateActionDefinition({schemaVersion: 1, id: "action:guardian", label: "Guardian", costs: {allOf: []},
    summon: {actorRef: "Actor.guardian", area: {shape: "emanation", size: {value: 10, unit: "ft"}, persistence}}}).errors
    .filter(entry => entry.path.startsWith("summon.area")).map(entry => entry.path);
  assert.deepEqual([summon({budget: {damage: 60}}), summon({duration: {unit: "round", value: 1}})], [[], ["summon.area.persistence"]]);
});

test("a creature's own carried areas: one Region per counted CarriedArea rule, its own, GM-only while hidden, gone with its owner (ownAreas)", async t => {
  const fixture = lastingAreaFixture(t);
  const {scene, game, areas} = fixture;
  const mouther = summonedToken(fixture, "mouther", {i: 4, j: 0});
  const actor = mouther.actor;
  const item = {id: "feat", uuid: `${actor.uuid}.Item.feat`, name: "Aberrant Ground", type: "feature", system: {ruleElements: [aberrantGround()]}};
  Object.assign(actor, {items: [item], effects: [], statuses: new Set()});
  const own = () => scene.regions.filter(region => region.flags.wildpath.area.carriedBy);
  // Two runs at once (a Token placed while its creature's effects change) make one Region.
  await Promise.all([areas.ownAreas(mouther), areas.ownAreas(mouther)]);
  assert.equal(own().length, 1, "one, however often it runs");
  const [region] = own();
  const flag = region.flags.wildpath.area;
  assert.deepEqual([flag.carriedBy.owner, flag.carriedBy.rule, flag.anchorTokenId, flag.sourceTokenId, flag.sourceActorRef, flag.castLevel, region.attachment.token,
    region.name, flag.actionDefinitionId, region.visibility, region.behaviors?.[0]?.type],
  [item.uuid, "aberrant-ground", "mouther", "mouther", actor.uuid, null, "mouther", "Aberrant Ground", "carried:feat:aberrant-ground",
    2, "modifyMovementCost"], "the creature's own, carried around it, seen by everyone, Difficult Terrain");
  assert.deepEqual(flag.fields, areaFields(flag, scene));
  await areas.ownAreas(mouther);
  assert.deepEqual(own(), [region], "a second run keeps it");
  // Hidden, only the GM sees it; revealed, everyone again.
  mouther.hidden = true;
  await areas.ownAreas(mouther);
  assert.deepEqual([own().length, region.visibility], [1, 1], "the same Region, the GM's only");
  mouther.hidden = false;
  await areas.ownAreas(mouther);
  assert.equal(region.visibility, 2);
  // Gone while its owner doesn't count; back when it does.
  const cases = [["unequipped", () => { item.system.active = false; }, () => { delete item.system.active; }],
    ["needing attunement", () => { item.system.attunement = "required"; }, () => { item.system.attunement = "attuned"; }],
    ["the rule disabled", () => { item.system.ruleElements[0].enabled = false; }, () => { delete item.system.ruleElements[0].enabled; }],
    ["dead", () => actor.statuses.add("dead"), () => actor.statuses.delete("dead")],
    ["deleted", () => actor.items.splice(0), () => actor.items.push(item)]];
  for ( const [label, off, on] of cases ) {
    off();
    await areas.ownAreas(mouther);
    assert.equal(own().length, 0, `${label}: it ends`);
    on();
    await areas.ownAreas(mouther);
    assert.equal(own().length, 1, `${label} no more: it is made again`);
  }
  // A hidden Token's area is made the GM's only.
  mouther.hidden = true;
  actor.items.splice(0);
  await areas.ownAreas(mouther);
  actor.items.push(item);
  await areas.ownAreas(mouther);
  assert.equal(own()[0].visibility, 1, "made hidden");
  mouther.hidden = false;
  // An effect's rule: while it is enabled and not suppressed (an Antimagic Field over its source).
  actor.items.splice(0);
  const effect = {id: "cloak", uuid: `${actor.uuid}.ActiveEffect.cloak`, name: "Cloak of Hush", disabled: false, isSuppressed: false,
    system: {ruleElements: [aberrantGround({id: "hush", data: {area: {shape: "emanation", size: {value: 5, unit: "ft"}}}})]}};
  actor.effects.push(effect);
  await areas.ownAreas(mouther);
  assert.deepEqual(own().map(entry => [entry.name, entry.flags.wildpath.area.carriedBy.rule]), [["Cloak of Hush", "hush"]],
    "the Item's gone, the effect's made, named by its owner when the rule has no label");
  effect.isSuppressed = true;
  await areas.ownAreas(mouther);
  assert.equal(own().length, 0, "suppressed");
  effect.isSuppressed = false;
  effect.disabled = true;
  await areas.ownAreas(mouther);
  assert.equal(own().length, 0, "disabled");
  effect.disabled = false;
  // Each Token of one creature carries its own.
  const twin = summonedToken(fixture, "twin", {i: 9, j: 0});
  twin.actor = actor;
  await areas.ownAreas(mouther);
  await areas.ownAreas(twin);
  assert.deepEqual(own().map(entry => entry.flags.wildpath.area.anchorTokenId).sort(), ["mouther", "twin"]);
  // Only the active GM makes or ends any.
  game.users.activeGM = game.users.get("player-a");
  actor.effects.splice(0);
  assert.deepEqual(await areas.ownAreas(mouther), []);
  assert.equal(own().length, 2, "a non-GM client ends nothing");
});

test("ownAreas reads rules as its creature does: suppressed is not wanted, an edit is made again, id-less rules are each one, {{host}} is bound", async t => {
  const fixture = lastingAreaFixture(t);
  const {scene, areas} = fixture;
  const mouther = summonedToken(fixture, "mouther", {i: 4, j: 0});
  const item = {id: "feat", uuid: "Item.feat", name: "Aberrant Ground", type: "feature", system: {ruleElements: [aberrantGround()]}};
  Object.assign(mouther.actor, {items: [item], effects: [], statuses: new Set()});
  const own = () => scene.regions.filter(region => region.flags.wildpath.area.carriedBy);
  await areas.ownAreas(mouther);
  item.system.ruleElements[0].suppressed = true;
  await areas.ownAreas(mouther);
  assert.equal(own().length, 0, "a suppressed rule carries nothing");
  delete item.system.ruleElements[0].suppressed;
  await areas.ownAreas(mouther);
  const [before] = own();
  item.system.ruleElements[0].data.area.size.value = 15;
  await areas.ownAreas(mouther);
  assert.deepEqual([own().length, own()[0] === before, own()[0].flags.wildpath.area.size], [1, false, 15], "an edited rule is made again");
  await areas.ownAreas(mouther);
  assert.equal(own()[0].flags.wildpath.area.size, 15, "and then kept");
  // Two rules with no id (the sheet's default) are two areas.
  item.system.ruleElements = [aberrantGround({id: ""}), aberrantGround({id: ""})];
  await areas.ownAreas(mouther);
  assert.deepEqual(own().map(region => region.flags.wildpath.area.carriedBy.rule).sort(), ["#0", "#1"]);
  // An effect's {{host}} is the Item holding it.
  mouther.actor.items.splice(0);
  mouther.actor.effects.push({id: "ward", uuid: "Item.staff.ActiveEffect.ward", name: "Ward", parent: {documentName: "Item", id: "staff"},
    system: {ruleElements: [aberrantGround({data: {label: "{{host}} ward", area: {shape: "emanation", size: {value: 5, unit: "ft"}}}})]}});
  await areas.ownAreas(mouther);
  assert.deepEqual(own().map(region => region.name), ["staff ward"]);
});

test("every area attached to a Token is the GM's only while it is hidden, a summon's too (create, ownAreas)", async t => {
  const fixture = lastingAreaFixture(t);
  const {sourceToken, areas} = fixture;
  const sphere = summonedToken(fixture, "sphere", {i: 2, j: 0});
  Object.assign(sphere.actor, {items: [], effects: [], statuses: new Set()});
  sphere.hidden = true;
  const [region] = await areas.carry({state: {source: {tokenId: sourceToken.id}, actionDefinition: carrying(4)}}, [sphere]);
  assert.equal(region.visibility, 1, "made hidden");
  sphere.hidden = false;
  await areas.ownAreas(sphere);
  assert.equal(region.visibility, 2, "revealed with its Token");
});

test("an invalid CarriedArea rule makes nothing, and the GM is told once (ownAreas)", async t => {
  const fixture = lastingAreaFixture(t);
  const {scene, areas} = fixture;
  const mouther = summonedToken(fixture, "mouther", {i: 4, j: 0});
  const warn = t.mock.method(globalThis.console, "warn", () => {});
  Object.assign(mouther.actor, {effects: [], statuses: new Set(), items: [{id: "feat", uuid: "Item.feat", name: "Aberrant Ground", type: "feature",
    system: {ruleElements: [aberrantGround({predicate: {equals: {path: "a", value: 1}}}), aberrantGround({id: "lasting",
      data: {area: {shape: "emanation", size: {value: 10, unit: "ft"}, persistence: {duration: {unit: "round", value: 10}}}}})]}}]});
  await areas.ownAreas(mouther);
  await areas.ownAreas(mouther);
  assert.equal(scene.regions.length, 0, "neither is made");
  assert.equal(warn.mock.calls.filter(call => String(call.arguments[0]).includes("CarriedAreaInvalid")).length, 2, "once for each rule");
});

test("an area that includesSpace covers its anchor's space, not its anchor, and a mover: \"anchor\" trigger answers only its anchor's step (Fire Form), a \"creature\" one only a creature's own (Ooze Cube)", async t => {
  for ( const mover of ["anchor", "creature", null] ) {
    const fixture = lastingAreaFixture(t);
    const {scene, sourceToken, targetActor, targetToken, far, farToken, areas} = fixture;
    let at = {i: 2, j: 0};
    const elemental = summonedToken(fixture, "elemental", at);
    elemental.getOccupiedGridSpaceOffsets = position => [position ? scene.grid.getOffset(position) : at];
    const fireForm = carrying(5, {on: ["area.entered"], size: 0, persistence: {includesSpace: true}});
    Object.assign(fireForm.summon.area.persistence.triggers[0], {once: "turn", ...(mover ? {mover} : {})});
    assert.deepEqual(validateActionDefinition(fireForm).errors.filter(error => error.path.startsWith("summon.area")), []);
    const [region] = await areas.carry({state: {source: {tokenId: sourceToken.id}, actionDefinition: fireForm}}, [elemental]);
    const flag = region.flags.wildpath.area;
    assert.deepEqual([flag.persistence.includesSpace, flag.fields.length, region.shapes[0].offsets.length], [true, 1, 1],
      "drawn as its own space, the only field it covers");
    assert.deepEqual([areaCovers(flag, elemental), areaCovers(flag, targetToken)], [false, false], "neither itself nor the creature beside it");
    const step = {previous: {x: 100, y: 0}, position: {x: 50, y: 0}};
    assert.deepEqual(areas.swept(elemental, step).map(({event, tokens}) => [event, tokens.map(token => token.id)]),
      [["area.entered", [targetToken.id]]], "its step into the target's space enters it");
    at = {i: 1, j: 0};
    assert.deepEqual([areaCovers(flag, elemental), areaCovers(flag, targetToken)], [false, true], "a creature sharing its space is in it");
    await areas.apply(region, flag, targetToken, "area.entered", {swept: true});
    const sweeps = mover !== "creature";
    assert.equal(targetActor.system.resources.health.value, sweeps ? 25 : 30,
      sweeps ? "burned as the elemental enters its space" : "mover \"creature\": the elemental moving onto it burns nobody");
    await areas.apply(region, flag, targetToken, "area.entered", {swept: true});
    assert.equal(targetActor.system.resources.health.value, sweeps ? 25 : 30, "only the first time on a turn");
    // Another creature walks into the elemental's space: its own step, not the elemental's.
    farToken.getOccupiedGridSpaceOffsets = () => [{i: 1, j: 0}];
    await areas.apply(region, flag, farToken, "area.entered");
    assert.equal(far.system.resources.health.value, (mover === "anchor") ? 30 : 25,
      (mover === "anchor") ? "mover \"anchor\": walking into it burns nobody" : "without mover or with \"creature\", walking into it burns");
  }
});

test("a ram ending in a creature's space: the area its creature carries answers area.rammed there, and its move is over (Q33)", async t => {
  const fixture = lastingAreaFixture(t);
  const {scene, sourceToken, targetActor, far, areas, game} = fixture;
  // Rolled into the target's square (1,0); the far creature at (5,0) is out of its 5-foot reach.
  const sphere = summonedToken(fixture, "sphere", {i: 1, j: 0});
  await areas.carry({state: {source: {tokenId: sourceToken.id}, actionDefinition: carrying(4, {on: ["turn.ended", "area.rammed"]})}}, [sphere]);
  const updates = [];
  sphere.actor.update = async data => { updates.push(data); };
  sphere.actor.system.resources.movement = {spent: 10, max: 30};
  const event = {type: "movement.completed", data: {movementKind: "voluntary", tokenRef: `token:${scene.id}.sphere`}};
  assert.deepEqual(await areas.rammed(event), [], "a creature without occupancy.ram rams nothing");
  sphere.actor.getStatistic = domains => ([domains].flat().includes("occupancy.ram") ? {totalModifier: 1} : null);
  assert.deepEqual(await areas.rammed({...event, data: {...event.data, movementKind: "forced"}}), [], "only its own move");
  assert.deepEqual(await areas.rammed({...event, type: "movement.interrupted"}), [], "only a completed one");
  assert.equal(targetActor.system.resources.health.value, 30);
  // The move's own payment (10 feet) lands after the event: the ram spends the rest after it, not under it.
  const settled = async () => { updates.push("paid"); };
  assert.equal((await areas.rammed(event, {settled})).length, 1);
  assert.equal(updates.shift(), "paid");
  assert.deepEqual([targetActor.system.resources.health.value, far.system.resources.health.value], [26, 30],
    "the creature it was rolled into takes its spell's damage, no one else");
  assert.deepEqual(updates, [{"system.resources.movement.spent": 30}], "it moves no more this turn");
  const {footprint} = createFoundryV14TacticalGridAdapter({scene}).tokenToFootprint(sphere);
  // Live, the Token document still reads the square before when the event comes: where it ended is the event's to say.
  sphere.x -= 100;
  await areas.rammed({...event, data: {...event.data, actualDestination: {footprint}}});
  sphere.x += 100;
  assert.equal(updates.length, 2, "stopped again; its area has already acted on the creature this turn");
  updates.length = 1;
  assert.deepEqual(await areas.rammed({...event, data: {...event.data, origin: {footprint}}}), [],
    "a move that set out in the creature's space (on within a Large one) rams it no more");
  assert.deepEqual([targetActor.system.resources.health.value, updates.length], [26, 1]);
  game.users.activeGM = game.users.get("player-a");
  assert.deepEqual(await areas.rammed(event), [], "only the active GM");
});

test("a lasting area's budget: it ends once its triggers dealt that much, dismissing the summon carrying it; the rest of a sweep is spared", async t => {
  const dismissed = [];
  const fixture = lastingAreaFixture(t, {dismissSummon: async (scene, ids) => dismissed.push(...ids)});
  const {scene, sourceToken, targetActor, targetToken, far, farToken, areas, game} = fixture;
  // A guardian at (3,0): 10 feet reaches both the target at (1,0) and the far creature at (5,0).
  const guardian = summonedToken(fixture, "guardian", {i: 3, j: 0});
  const [region] = await areas.carry({state: {source: {tokenId: sourceToken.id},
    actionDefinition: carrying(4, {on: ["area.entered"], size: 10, persistence: {budget: {damage: 10}}})}}, [guardian]);
  const flag = region.flags.wildpath.area;
  for ( const turn of [1, 2] ) {
    game.combat.turn = turn;
    await areas.apply(region, flag, targetToken, "area.entered");
  }
  assert.deepEqual([targetActor.system.resources.health.value, flag.dealt, dismissed], [22, 8, []], "8 of 10 dealt");
  game.combat.turn = 3;
  await areas.apply(region, {...flag}, farToken, "area.entered");
  assert.deepEqual([far.system.resources.health.value, flag.dealt, dismissed], [26, 12, ["guardian"]],
    "the strike crossing it deals its full damage, then the guardian vanishes");
  // Foundry deletes its Region with its Token without waiting: a creature the same sweep listed after it is spared.
  game.combat.turn = 4;
  assert.deepEqual(await areas.apply(region, {...flag, dealt: 0}, targetToken, "area.entered"), [], "read from the live Region");
  assert.equal(targetActor.system.resources.health.value, 22);
  // An area no summon carries is deleted instead.
  const placed = await areas.create({options: {persistentArea: {footprint: {topology: "square",
    fields: createFoundryV14TacticalGridAdapter({scene}).tokenToFootprint(targetToken).footprint.fields},
    definition: {id: "action:ward", label: "Ward", area: {shape: "radial", size: {value: 5, unit: "ft"}, persistence: {budget: {damage: 4},
      triggers: [{on: ["area.entered"], action: BURNING}]}}}, sourceTokenId: sourceToken.id, sceneId: scene.id}}, state: {}});
  game.combat.turn = 5;
  await areas.apply(placed, placed.flags.wildpath.area, targetToken, "area.entered");
  assert.equal(scene.regions.includes(placed), false);
});

test("a carried area's spell ends with it: its summon dismissed when it is dispelled or 2024 Darkness of its level covers its light (Q31, Q99 (f))", async t => {
  const dismissed = [];
  const fixture = lastingAreaFixture(t, {dismissSummon: async (scene, ids) => dismissed.push(...ids)});
  const {scene, sourceToken, areas} = fixture;
  const sphere = summonedToken(fixture, "sphere", {i: 2, j: 0});
  const lit = {...carrying(4, {persistence: {light: {bright: 20, dim: 40}}}), metadata: {spellLevel: 2}};
  const carry = castingLevel => areas.carry({state: {source: {tokenId: sourceToken.id}, actionDefinition: lit,
    configuration: {castingLevel}}}, [sphere]);
  const [region] = await carry(2);
  await areas.end(region);
  assert.deepEqual([dismissed, scene.regions.includes(region)], [["sphere"], true],
    "the sphere is dismissed (its Region goes with its Token), not its Region deleted alone");
  // 2024 Darkness at level 2 cast over the sphere's light ends a sphere cast at level 2, not one cast at level 3.
  const darkness = castingLevel => areas.create({options: {persistentArea: {footprint: {topology: region.flags.wildpath.area.topology,
    fields: region.flags.wildpath.area.fields}, definition: {id: "action:darkness", label: "Darkness", area: {shape: "radial",
    size: {value: 15, unit: "ft"}, persistence: {light: {bright: 15, darkness: true, dispels: 2, spellLevel: 2}}}},
    sourceTokenId: sourceToken.id, sceneId: scene.id}}, state: {configuration: {castingLevel}}});
  dismissed.length = 0;
  await darkness(2);
  assert.deepEqual(dismissed, ["sphere"], "Darkness ends the sphere's spell");
  scene.regions.splice(0);
  dismissed.length = 0;
  const [stronger] = await carry(3);
  await darkness(2);
  assert.deepEqual([dismissed, scene.regions.includes(stronger)], [[], true], "a sphere cast at level 3 outlasts it");
  // An area no summon carries: its Region is deleted.
  await areas.end(stronger);
  assert.deepEqual(dismissed, ["sphere"]);
  const placed = scene.regions.find(entry => entry.flags.wildpath.area.label === "Darkness");
  await areas.end(placed);
  assert.equal(scene.regions.includes(placed), false);
  // Darkness cast on another spell's summon (a Spiritual Weapon): dispelling it ends only the Darkness.
  const weapon = summonedToken(fixture, "weapon", {i: 9, j: 9}, "action:spiritual-weapon");
  const anchored = await areas.create({options: {persistentArea: {footprint: {topology: "square", fields: [{x: 9, y: 9}]},
    definition: {id: "action:darkness", label: "Darkness", area: {shape: "radial",
      size: {value: 15, unit: "ft"}, persistence: {light: {bright: 15, darkness: true}}}}, sourceTokenId: sourceToken.id,
    sceneId: scene.id}}}, {anchor: weapon});
  await areas.end(anchored);
  assert.deepEqual([dismissed, scene.regions.includes(anchored)], [["sphere"], false], "the weapon stays; the Darkness goes");
});

test("2024 Darkness ends a carried area's light where it reaches, its dim light, not only its own ring (Q99 (f))", async t => {
  const dismissed = [];
  const fixture = lastingAreaFixture(t, {dismissSummon: async (scene, ids) => dismissed.push(...ids)});
  const {scene, sourceToken, areas} = fixture;
  const sphere = summonedToken(fixture, "sphere", {i: 2, j: 0});
  const lit = {...carrying(4, {persistence: {light: {bright: 20, dim: 40}}}), metadata: {spellLevel: 2}};
  await areas.carry({state: {source: {tokenId: sourceToken.id}, actionDefinition: lit, configuration: {castingLevel: 2}}}, [sphere]);
  const darkness = x => areas.create({options: {persistentArea: {footprint: {topology: "square", fields: [{x, y: 0}]},
    definition: {id: "action:darkness", label: "Darkness", area: {shape: "radial", size: {value: 15, unit: "ft"},
      persistence: {light: {bright: 15, darkness: true, dispels: 2, spellLevel: 2}}}}, sourceTokenId: sourceToken.id, sceneId: scene.id}},
    state: {configuration: {castingLevel: 2}}});
  await darkness(14);
  assert.deepEqual(dismissed, [], "past its 40 feet of dim light");
  await darkness(8);
  assert.deepEqual(dismissed, ["sphere"], "30 feet off, in its dim light, though far from its 5-foot ring");
});

test("a lasting area's budget counts only completed runs, and two runs resolved together both", async t => {
  let fail = () => false;
  const fixture = lastingAreaFixture(t, {failOn: operation => fail(operation)});
  const {sourceToken, targetToken, targetActor, far, farToken, areas, game} = fixture;
  const guardian = summonedToken(fixture, "guardian", {i: 3, j: 0});
  const [region] = await areas.carry({state: {source: {tokenId: sourceToken.id},
    actionDefinition: carrying(4, {on: ["area.entered"], size: 10, persistence: {budget: {damage: 100}}})}}, [guardian]);
  const flag = region.flags.wildpath.area;
  // Its damage planned, then its commit fails: no Hit Points changed, so nothing is spent.
  fail = operation => (operation.type === "updateActor") && (operation.actorRef === far.uuid);
  game.combat.turn = 1;
  const [failed] = await areas.apply(region, flag, farToken, "area.entered");
  assert.notEqual(failed.status, "completed");
  assert.deepEqual([far.system.resources.health.value, flag.dealt ?? 0], [30, 0], "a failed run spends nothing");
  fail = () => false;
  // A Region's update lands only after its round trip, as Foundry's does: two runs ending together must both count.
  const update = region.update;
  region.update = async changes => { await new Promise(resolve => setTimeout(resolve, 5)); return update.call(region, changes); };
  game.combat.turn = 2;
  await Promise.all([areas.apply(region, flag, targetToken, "area.entered"), areas.apply(region, flag, farToken, "area.entered")]);
  assert.deepEqual([targetActor.system.resources.health.value, far.system.resources.health.value, flag.dealt], [26, 26, 8],
    "neither run's damage is lost");
});

test("a carried area's trigger gives no cover (Q37): not from its caster behind a wall, nor from the creature carrying it", async t => {
  const fixture = lastingAreaFixture(t);
  const {scene, sourceToken, far, farToken, areas} = fixture;
  const guardian = summonedToken(fixture, "guardian", {i: 4, j: 0});
  const [region] = await areas.carry({state: {source: {tokenId: sourceToken.id}, actionDefinition: carrying(4, {on: ["turn.started"]})}},
    [guardian]);
  // A wall across x = 150 (a 50 px grid): between the caster at (0,0) and the far creature at (5,0), not the guardian at (4,0).
  walled(t, scene, (a, b) => (Math.min(a.x, b.x) < 150) && (Math.max(a.x, b.x) > 150));
  assert.equal(actionCover({definition: BURNING, sourceToken, targetToken: farToken}), "total", "from the caster: Total Cover");
  const [state] = await areas.apply(region, region.flags.wildpath.area, farToken, "turn.started");
  assert.equal(far.system.resources.health.value, 26, "beside the guardian, it is still affected");
  // The guardian the lines start from gives no cover itself (live 2026-11-14: Half Cover on every save).
  assert.equal(state.input.context.cover, undefined, "nothing between the guardian and it: no cover");
});

test("a carried area's trigger for those its caster sees (targeting.eligible seenBySource, 2024 Conjure Animals, Q30): not one behind a wall or its caster Blinded", async t => {
  const fixture = lastingAreaFixture(t);
  const {scene, sourceToken, sourceActor, far, farToken, areas} = fixture;
  const pack = summonedToken(fixture, "pack", {i: 4, j: 0});
  const carry = async targeting => (await areas.carry({state: {source: {tokenId: sourceToken.id},
    actionDefinition: carrying(4, {on: ["turn.ended", "area.entered"], persistence: {oncePerTurn: true}, targeting})}}, [pack]))[0];
  const seen = await carry({type: "single", eligible: {equals: {path: "seenBySource", value: true}}});
  // Its caster Blinded: the creature beside the pack is left alone, on entering and ending its turn alike.
  sourceActor.statuses = new Set(["blinded"]);
  for ( const event of ["area.entered", "turn.ended"] ) {
    assert.deepEqual(await areas.apply(seen, seen.flags.wildpath.area, farToken, event), [], event);
  }
  assert.equal(far.system.resources.health.value, 30);
  sourceActor.statuses = new Set();
  // A wall across x = 150 (a 50 px grid): between the caster at (0,0) and the creature at (5,0), not the pack at (4,0).
  const unwalled = await carry(null);
  walled(t, scene, (a, b) => (Math.min(a.x, b.x) < 150) && (Math.max(a.x, b.x) > 150));
  assert.deepEqual(await areas.apply(seen, seen.flags.wildpath.area, farToken, "turn.ended"), [], "unseen behind the wall");
  assert.equal(far.system.resources.health.value, 30);
  // Without the flag the same creature is reached (Flaming Sphere: any creature).
  await areas.apply(unwalled, unwalled.flags.wildpath.area, farToken, "turn.ended");
  assert.equal(far.system.resources.health.value, 26);
  // Seen again, it saves, in the same turn: being left out spent none of its once per turn.
  globalThis.CONFIG.Canvas.polygonBackends.sight.testCollision = () => false;
  await areas.apply(seen, seen.flags.wildpath.area, farToken, "turn.ended");
  assert.equal(far.system.resources.health.value, 22);
});

test("no cover against a lasting area's or an aura's own trigger (Q37); a creature's own Total Cover still keeps it out (Q103)", async t => {
  const fixture = syntheticRuntimeFixture(t, fortitudeBlast("agility"));
  const {targetActor, sourceToken, targetToken, action, intent, game} = fixture;
  const resolve = (statuses, options) => {
    targetActor.statuses = new Set(statuses);
    return foundryActionIntentToStagedOptions({intent, senderUserId: "player-a", game, ...options});
  };
  const covered = resolved => [(resolved.options.context.cover ?? []).map(entry => entry.degree),
    resolved.options.save?.modifiersByTarget?.["target-token"] ?? 0];
  assert.deepEqual(covered(await resolve(["coverHalf"], {action})), [["half"], 2], "an automatic Action keeps cover");
  assert.deepEqual(covered(await resolve(["coverHalf"], {action, noCover: true})), [[], 0], "a lasting area's trigger: none");
  assert.deepEqual(covered(await resolve(["coverHalf"], {noCover: true})), [["half"], 2], "only the authority's own Actions");
  const swallowed = await resolve(["coverTotal"], {action, noCover: true});
  assert.deepEqual([swallowed.ok, swallowed.noTargets], [false, true], "a swallowed creature is left out, so none is left");
  targetActor.statuses = new Set();
  walled(t, fixture.scene);
  const definition = fortitudeBlast("agility");
  assert.deepEqual([actionCover({definition, sourceToken, targetToken}), actionCover({definition, sourceToken, targetToken, noCover: true})],
    ["total", "none"], "walls give it nothing");
});

test("an authority Action whose every creature is left out ends with noTargets instead of waiting for targets", async t => {
  const fixture = syntheticRuntimeFixture(t, fortitudeBlast("agility"));
  const {action, intent, game} = fixture;
  walled(t, fixture.scene);
  const resolve = options => foundryActionIntentToStagedOptions({intent, senderUserId: "player-a", game, action, ...options});
  const behind = await resolve({});
  assert.deepEqual([behind.ok, behind.noTargets, behind.reason], [false, true, "WILDPATH.NOTICE.AuthorityNoTargets"],
    "Total Cover from its source left none");
  const chosen = await resolve({noCover: true});
  assert.deepEqual([chosen.ok, chosen.options.targets.length], [true, 1], "a GM's chosen creature (noCover) is reached");
  const definition = action.system.definition;
  const sparing = {...action, system: {...action.system, definition: {...definition, targeting: {...definition.targeting, required: false}}}};
  const optional = await resolve({action: sparing});
  assert.deepEqual([optional.ok, optional.options.targets.length], [true, 0], "one that may complete on no one still does");
});

test("a placed area's trigger reaches a creature its caster sees only through a wall, with no cover (Q37)", async t => {
  const {scene, targetActor, targetToken, player, areas, intent} = lastingAreaFixture(t);
  await player.declareActionIntent({...intent, area: {points: [{x: 125, y: 25}]}});
  assert.equal(targetActor.system.resources.health.value, 24);
  walled(t, scene);
  const [state] = await areas.apply(scene.regions[0], scene.regions[0].flags.wildpath.area, targetToken, "turn.started");
  assert.equal(targetActor.system.resources.health.value, 20, "still burned, though its caster has Total Cover from it");
  assert.equal(state.input.context.cover, undefined);
});

test("an aura on a turn gives no cover (Q37); a death burst keeps cover from its creature (Q103)", async t => {
  const {scene, sourceActor, sourceToken, targetActor, targetToken, automation} = lastingAreaFixture(t);
  let walls = true;
  walled(t, scene, () => walls);
  sourceActor.items = [triggerFeature("fear-aura", {event: "turn.started", around: {radius: 5, affects: "others", on: "others"}})];
  await automation.dispatch("turn.started", {actor: targetActor, token: targetToken});
  assert.equal(targetActor.system.resources.health.value, 26, "another's aura reaches it through the wall");
  sourceActor.items = [triggerFeature("fire-aura", {event: "turn.ended", around: {radius: 5, affects: "others"}})];
  await automation.dispatch("turn.ended", {actor: sourceActor, token: sourceToken});
  assert.equal(targetActor.system.resources.health.value, 22, "its own aura as its turn ends, too");
  sourceActor.items = [triggerFeature("death-burst", {event: "creature.died", around: {radius: 5, affects: "others"}})];
  await automation.dispatch("creature.died", {actor: sourceActor, token: sourceToken});
  assert.equal(targetActor.system.resources.health.value, 22, "a death burst is an instant area: Total Cover leaves it out");
  walls = false;
  await automation.dispatch("creature.died", {actor: sourceActor, token: sourceToken});
  assert.equal(targetActor.system.resources.health.value, 18, "without the wall it burns");
});

test("a Trigger's around.anchor centres its burst on its event's first target, that creature in it, cover judged from there", async t => {
  // The caster at (0,0), the target at (1,0), the bystander at (5,0): Ice Knife's shard bursting where it was flung.
  const {scene, sourceActor, sourceToken, targetActor, targetToken, far, farToken, automation} = lastingAreaFixture(t);
  sourceActor.system.resources.health = structuredClone(targetActor.system.resources.health);
  const health = () => [sourceActor, targetActor, far].map(actor => actor.system.resources.health.value);
  const [caster, target, bystander] = health();
  sourceActor.items = [triggerFeature("shard", {event: "action.completed", around: {radius: 5, anchor: "trigger-target"}})];
  let key = 0;
  const completed = async tokenId => (await automation.dispatch("action.completed", {actor: sourceActor, token: sourceToken,
    targets: [{tokenId}], key: `ice-knife-${++key}`})).flatMap(state => state.targets.map(entry => entry.tokenId)).sort();
  assert.deepEqual(await completed(farToken.id), [farToken.id], "on the bystander alone, 20 feet from anyone");
  assert.deepEqual(health(), [caster, target, bystander - 4]);
  assert.deepEqual(await completed(targetToken.id), [sourceToken.id, targetToken.id], "on the target and its caster beside it");
  assert.deepEqual(health(), [caster - 4, target - 4, bystander - 4]);
  assert.deepEqual(await completed("gone-token"), [], "no anchor on the scene: nothing");
  // Without the creature it is centred on (`includeAnchor: false`), or without its own creature (`notSelf`).
  const before = health();
  const shard = (around, targeting) => {
    const feature = triggerFeature("shard", {event: "action.completed", around: {radius: 5, anchor: "trigger-target", ...around}});
    if ( targeting ) feature.system.ruleElements[0].data.action.targeting = targeting;
    sourceActor.items = [feature];
  };
  shard({includeAnchor: false});
  assert.deepEqual([await completed(targetToken.id), await completed(farToken.id)], [[sourceToken.id], []]);
  shard({}, {type: "multiple", count: 99, notSelf: true});
  assert.deepEqual(await completed(targetToken.id), [targetToken.id], "other than its own creature");
  assert.deepEqual(health(), [before[0] - 4, before[1] - 4, before[2]]);
  [sourceActor, targetActor].forEach((actor, index) => { actor.system.resources.health.value = before[index]; });
  shard({});
  // Behind walls everywhere: the target is its centre, so no wall stands between it and the burst; its caster is behind one.
  walled(t, scene);
  assert.deepEqual(await completed(targetToken.id), [targetToken.id], "cover from the burst's centre, not from its caster");
  assert.deepEqual(health(), [caster - 4, target - 8, bystander - 4]);
});

test("a reaction with a cost, a tag and a targetChoice alone completes, naming its centre for its creature's action.completed burst", async t => {
  // The first half of a burst answering a hit (rule-elements.md): the second is the around.anchor Trigger above.
  const resumed = [];
  const spray = {id: "spray", type: "action", name: "Spray", system: {active: true,
    definition: {schemaVersion: 1, id: "action:spray", label: "Spray", tags: ["spray-burst"],
      costs: {allOf: [{capability: ECONOMY_CAPABILITIES.REACTION, amount: 1}]}, range: {type: "special"},
      targeting: {type: "single", required: true, count: 1}, targetChoice: {from: "trigger-source"}},
    ruleElements: [{schemaVersion: 1, id: "spray", type: "Trigger", data: {kind: "reaction", event: "attack.hit",
      match: {phase: "interrupt", targetTokenId: "{self}"}}}]}};
  const fixture = counterattackFixture(t, {holderItems: [spray], afterResumed: event => { resumed.push(event); }});
  const declared = await fixture.player.declareActionIntent(fixture.intent);
  assert.equal(fixture.gm.getRecord(declared.resolutionId).state.status, RESOLUTION_STATE_STATUS.COMPLETED);
  assert.equal(resumed.length, 1);
  const event = actionCompletedEvent({state: resumed[0].state});
  assert.deepEqual([event.tags.includes("spray-burst"), event.targets.map(target => target.tokenId)], [true, ["source-token"]]);
});

test("a Trigger's around.includeSelf reaches its own creature beside those around it (Inspiring Smite's \"which can include you\")", async t => {
  // The caster at (0,0), the target at (1,0), the bystander at (5,0), out of a 5-foot Emanation.
  const {sourceActor, sourceToken, targetToken, automation} = lastingAreaFixture(t);
  sourceActor.system.resources.health = {value: 30, max: 30};
  let key = 0;
  const reached = async around => {
    sourceActor.items = [triggerFeature("rider", {event: "action.completed", around})];
    return (await automation.dispatch("action.completed", {actor: sourceActor, token: sourceToken, targets: [], key: `rider-${++key}`}))
      .flatMap(state => state.targets.map(entry => entry.tokenId)).sort();
  };
  assert.deepEqual(await reached({radius: 5, affects: "others", includeSelf: true}), [sourceToken.id, targetToken.id].sort());
  assert.deepEqual(await reached({radius: 5, affects: "others"}), [targetToken.id], "without it, only the others");
});

test("an aura's trigger leaves out a creature its Action's targeting.eligible doesn't admit (\"that can hear it\"), its own and another's", async t => {
  const {sourceActor, sourceToken, targetActor, targetToken, automation} = lastingAreaFixture(t);
  const hearing = {...BURNING, targeting: {type: "single", eligible: {missingCondition: "deafened"}}};
  const aura = (id, event, around) => triggerFeature(id, {event, around, action: hearing});
  targetActor.statuses = new Set(["deafened"]);
  sourceActor.items = [aura("whisper", "turn.ended", {radius: 5, affects: "others"})];
  await automation.dispatch("turn.ended", {actor: sourceActor, token: sourceToken});
  sourceActor.items = [aura("whisper-others", "turn.started", {radius: 5, affects: "others", on: "others"})];
  await automation.dispatch("turn.started", {actor: targetActor, token: targetToken});
  assert.equal(targetActor.system.resources.health.value, 30, "a Deafened creature: neither its own aura's nor another's");
  targetActor.statuses = new Set();
  await automation.dispatch("turn.started", {actor: targetActor, token: targetToken});
  assert.equal(targetActor.system.resources.health.value, 26, "one that hears it burns");
});

test("an Item's automatic trigger runs its Action on its owner through the authority when its event happens", async t => {
  const {targetActor, targetToken, automation} = lastingAreaFixture(t);
  targetActor.items = [
    triggerFeature("cursed-blood", {event: "turn.started"}),
    triggerFeature("inactive", {event: "turn.started"}, {active: false}),
    triggerFeature("a-reaction", {event: "turn.started", kind: "reaction"}),
    triggerFeature("never", {event: "turn.started", predicate: {equals: {path: "event.data.never", value: true}}})
  ];
  await automation.dispatch("turn.ended", {actor: targetActor, token: targetToken});
  assert.equal(targetActor.system.resources.health.value, 30, "another event reaches nothing");
  const states = await automation.dispatch("turn.started", {actor: targetActor, token: targetToken});
  assert.deepEqual(states.map(state => state.status), [RESOLUTION_STATE_STATUS.COMPLETED],
    "only the active automatic trigger whose predicate holds runs");
  assert.equal(targetActor.system.resources.health.value, 26);
});

test("another creature's aura its creature may use on one starting its turn there follows its Item's Never or Always", async t => {
  const {sourceActor, targetActor, targetToken, automation} = lastingAreaFixture(t);
  // "the spirit can target it" (Stony Lethargy): a `use` choice, as a creature's own "you can".
  const use = {id: "use", type: "option", label: "Use", required: true, defaultValue: "use",
    options: [{id: "use", label: "Use it", value: "use"}, {id: "decline", label: "Not now", value: "decline"}], effects: [{type: "decline"}]};
  const aura = policy => ({...triggerFeature("lethargy", {event: "turn.started", around: {radius: 5, affects: "others", on: "others"},
    action: {...BURNING, configuration: [use]}}), flags: {wildpath: {reactionPolicy: policy}}});
  sourceActor.items = [aura("never")];
  assert.deepEqual(await automation.dispatch("turn.started", {actor: targetActor, token: targetToken}), []);
  assert.equal(targetActor.system.resources.health.value, 30, "Never lets it be");
  sourceActor.items = [aura("always")];
  await automation.dispatch("turn.started", {actor: targetActor, token: targetToken});
  assert.equal(targetActor.system.resources.health.value, 26, "Always uses it");
});

test("a summon's aura with around.notSummoner spares its summoner, not the summoner's allies (Festering Aura, Q76)", async t => {
  const {sourceActor, sourceToken, targetActor, targetToken, automation} = lastingAreaFixture(t);
  sourceActor.items = [triggerFeature("festering", {event: "turn.started", around: {radius: 5, affects: "others", on: "others",
    notSummoner: true}})];
  sourceToken.flags = {wildpath: {summon: {casterUuid: targetActor.uuid}}};
  assert.deepEqual(await automation.dispatch("turn.started", {actor: targetActor, token: targetToken}), []);
  assert.equal(targetActor.system.resources.health.value, 30, "its summoner starting its turn beside it");
  // Another's summon (the creature is that summoner's ally), and one placed by hand, naming nobody: it is reached.
  for ( const flags of [{wildpath: {summon: {casterUuid: "Actor.someone-else"}}}, {}] ) {
    sourceToken.flags = flags;
    targetActor.system.resources.health.value = 30;
    await automation.dispatch("turn.started", {actor: targetActor, token: targetToken});
    assert.equal(targetActor.system.resources.health.value, 26, JSON.stringify(flags));
  }
});

test("an aura skips a creature immune to its Action: an Unaffected effect, or the immuneTo mark of effects converted before it", async t => {
  const {sourceActor, targetActor, targetToken, automation} = lastingAreaFixture(t);
  sourceActor.items = [triggerFeature("fear-aura", {event: "turn.started", around: {radius: 5, affects: "others", on: "others"}})];
  const unaffected = {name: "Fear Aura: immune", disabled: false, isSuppressed: false, system: {ruleElements: [{schemaVersion: 1,
    id: "immune", type: "Unaffected", data: {actions: {tagsAny: [`id:${BURNING.id}`], notTagsAny: ["attack"]}}}]}};
  const marked = {name: "Fear Aura: immune", disabled: false, flags: {wildpath: {conditionEffect: {metadata: {immuneTo: BURNING.id}}}}};
  for ( const effect of [unaffected, marked] ) {
    targetActor.effects = [effect];
    assert.deepEqual(await automation.dispatch("turn.started", {actor: targetActor, token: targetToken}), [], effect.system ? "Unaffected" : "immuneTo");
    assert.equal(targetActor.system.resources.health.value, 30, "no card, no damage");
  }
  targetActor.effects = [];
  await automation.dispatch("turn.started", {actor: targetActor, token: targetToken});
  assert.equal(targetActor.system.resources.health.value, 26, "without it the aura reaches it");
});

test("another's aura with a predicate holds on its bearer's statuses: none while it is disguised (a Sea Hag's true form)", async t => {
  const {sourceActor, targetActor, targetToken, automation} = lastingAreaFixture(t);
  sourceActor.items = [triggerFeature("vile-appearance", {event: "turn.started", predicate: {missingCondition: "disguise-self"},
    around: {radius: 5, affects: "others", on: "others"}})];
  sourceActor.statuses = new Set(["disguise-self"]);
  assert.deepEqual(await automation.dispatch("turn.started", {actor: targetActor, token: targetToken}), []);
  assert.equal(targetActor.system.resources.health.value, 30, "its disguise hides its true form");
  targetActor.statuses = new Set(["disguise-self"]);
  sourceActor.statuses = new Set();
  await automation.dispatch("turn.started", {actor: targetActor, token: targetToken});
  assert.equal(targetActor.system.resources.health.value, 26, "undisguised it reaches the creature, whatever that one's own statuses");
});

test("an effect's automatic trigger sees its giver through related, and the legacy giver path: how far its nearest Token stands and its statuses (Pipes of the Sewers' Swayed, Q18.6)", async t => {
  const {sourceActor, sourceToken, targetActor, targetToken, scene, automation} = lastingAreaFixture(t);
  setGlobal(t, "fromUuidSync", ref => ((ref === sourceActor.uuid) ? sourceActor : null));
  sourceActor.documentName = "Actor";
  sourceActor.statuses = new Set(["pipes-playing"]);
  // A world Actor's linked Token (creatureTokens), so its Token can leave the Scene while it is still found.
  Object.assign(sourceActor, {isToken: false, getDependentTokens: () => scene.tokens.filter(each => each === sourceToken)});
  const burns = async (predicate, {item=false}={}) => {
    targetActor.system.resources.health.value = 30;
    const trigger = {id: "trigger", type: "Trigger", data: {event: "turn.started", predicate, action: BURNING}};
    const owner = item ? triggerFeature("feature", {event: "turn.started", predicate})
      : {id: "swayed", type: "effect", name: "Swayed", disabled: false, flags: {wildpath: {conditionEffect: {sourceRef: sourceActor.uuid}}},
        system: {ruleElements: [trigger]}};
    targetActor.effects = item ? [] : [owner];
    targetActor.items = item ? [owner] : [];
    await automation.dispatch("turn.started", {actor: targetActor, token: targetToken});
    return targetActor.system.resources.health.value < 30;
  };
  const giver = predicate => ({related: {creature: "giver", predicate}});
  for ( const [within, legacy] of [[giver({atMost: {path: "distance", value: 5}}), {atMost: {path: "giver.distance", value: 5}}],
    [giver({atMost: {path: "distance", value: 0}}), {atMost: {path: "giver.distance", value: 0}}]] ) {
    const expected = within.related.predicate.atMost.value === 5;
    assert.equal(await burns(within), expected, `related: its giver stands 5 feet away (within ${within.related.predicate.atMost.value})`);
    assert.equal(await burns(legacy), expected, "the legacy giver.distance the same");
  }
  const playing = giver({hasCondition: "pipes-playing"});
  const legacyPlaying = {equals: {path: "giver.statuses.pipes-playing", value: true}};
  assert.equal(await burns(playing), true, "its giver is playing");
  assert.equal(await burns(legacyPlaying), true);
  sourceActor.statuses = new Set();
  assert.equal(await burns(playing), false, "and once it stops");
  assert.equal(await burns(legacyPlaying), false);
  assert.equal(await burns(playing, {item: true}), false, "an Item's Trigger has no giver");
  assert.equal(await burns(legacyPlaying, {item: true}), false);
  // Its giver gone from the Scene: no distance, so "more than 30 feet away" holds.
  scene.tokens.splice(scene.tokens.indexOf(sourceToken), 1);
  assert.equal(await burns({not: giver({atMost: {path: "distance", value: 30}})}), true);
  assert.equal(await burns({not: {atMost: {path: "giver.distance", value: 30}}}), true);
});

test("an effect's Trigger with actsFor giver runs its Action as the effect's giver: a held creature's death heals the creature holding it", async t => {
  const {sourceActor, targetActor, targetToken, automation} = lastingAreaFixture(t);
  setGlobal(t, "fromUuidSync", ref => ((ref === sourceActor.uuid) ? sourceActor : null));
  sourceActor.documentName = "Actor";
  const ABSORB = {schemaVersion: 1, id: "action:absorb", label: "Absorb", costs: {allOf: []}, range: {type: "self"},
    targeting: {type: "self"}, healing: [{id: "fixed", expression: {type: "constant", value: 10}}]};
  const dies = async ({actsFor="giver", sourceRef=sourceActor.uuid}={}) => {
    sourceActor.system.resources.health = {value: 5, max: 30};
    targetActor.system.resources.health = {value: 5, max: 30};
    targetActor.effects = [{id: "held", type: "effect", name: "Held", disabled: false,
      flags: {wildpath: {conditionEffect: {sourceRef}}}, system: {ruleElements: [{id: "absorb", type: "Trigger",
        data: {event: "creature.died", ...(actsFor ? {actsFor} : {}), action: ABSORB}}]}}];
    const states = await automation.dispatch("creature.died", {actor: targetActor, token: targetToken});
    return [states.length, sourceActor.system.resources.health.value, targetActor.system.resources.health.value];
  };
  assert.deepEqual(await dies(), [1, 15, 5], "its giver regains 10; the creature carrying it none");
  assert.deepEqual(await dies({actsFor: null}), [1, 5, 15], "without actsFor it acts as its own creature");
  assert.deepEqual(await dies({sourceRef: "Actor.gone"}), [0, 5, 5], "no giver found: nothing runs");
  sourceActor.statuses = new Set(["dead"]);
  assert.deepEqual(await dies(), [0, 5, 5], "a dead giver acts for nothing");
});

test("an automatic trigger's predicate sees form.distance, how far a possession's Token stands from its body's (wave D B18)", async t => {
  const {targetActor, targetToken, automation} = lastingAreaFixture(t);
  targetActor.items = [triggerFeature("far", {event: "turn.started", predicate: {atLeast: {path: "form.distance", value: 101}}})];
  const burns = async distance => {
    targetActor.system.resources.health.value = 30;
    targetActor.formDistance = distance;
    await automation.dispatch("turn.started", {actor: targetActor, token: targetToken});
    return targetActor.system.resources.health.value < 30;
  };
  assert.equal(await burns(120), true, "more than 100 feet from its body");
  assert.equal(await burns(100), false);
  assert.equal(await burns(null), false, "no possession standing in its body's place");
});

test("an automatic trigger's predicate sees its creature: Regeneration needs at least 1 Hit Point", async t => {
  const {targetActor, targetToken, automation} = lastingAreaFixture(t);
  targetActor.items = [triggerFeature("regeneration", {event: "turn.started",
    predicate: {not: {equals: {path: "actor.system.resources.health.value", value: 0}}}})];
  targetActor.system.resources.health.value = 0;
  assert.deepEqual(await automation.dispatch("turn.started", {actor: targetActor, token: targetToken}), [], "at 0 Hit Points");
  targetActor.system.resources.health.value = 10;
  assert.equal((await automation.dispatch("turn.started", {actor: targetActor, token: targetToken})).length, 1);
});

test("a turn Trigger acts on the creatures a condition binds to its own (around.condition): held by it, holding it, or both", async t => {
  const {sourceActor, sourceToken, targetActor, far, automation} = lastingAreaFixture(t);
  // A Grappled effect names whoever gave it; one a GM toggles by hand names nobody.
  const grappled = by => ({name: "Grappled", disabled: false, statuses: ["grappled"], flags: {wildpath: {conditionEffect: {sourceRef: by}}}});
  const hide = from => {
    sourceActor.items = [triggerFeature("barbed-hide", {event: "turn.started", around: {condition: "grappled", from}})];
    for ( const actor of [targetActor, far] ) actor.system.resources.health.value = 30;
  };
  hide("it");
  targetActor.effects = [grappled(sourceActor.uuid)];
  far.effects = [grappled("Actor.someone-else"), {...grappled(null), flags: {}}];
  await automation.dispatch("turn.started", {actor: sourceActor, token: sourceToken});
  assert.deepEqual([targetActor.system.resources.health.value, far.system.resources.health.value], [26, 30],
    "the creature it grapples; not one grappled by another or by nobody named");
  // "Any creature grappling it": its own Grappled names the other.
  hide("them");
  sourceActor.effects = [grappled(far.uuid)];
  await automation.dispatch("turn.started", {actor: sourceActor, token: sourceToken});
  assert.deepEqual([targetActor.system.resources.health.value, far.system.resources.health.value], [30, 26]);
  hide("either");
  await automation.dispatch("turn.started", {actor: sourceActor, token: sourceToken});
  assert.deepEqual([targetActor.system.resources.health.value, far.system.resources.health.value], [26, 26], "both, one roll");
  sourceActor.effects = [grappled(targetActor.uuid)];
  far.effects = [];
  hide("either");
  await automation.dispatch("turn.started", {actor: sourceActor, token: sourceToken});
  assert.deepEqual([targetActor.system.resources.health.value, far.system.resources.health.value], [26, 30],
    "a creature both grappling it and grappled by it is reached once");
  far.effects = [grappled(sourceActor.uuid)];
  for ( const from of [undefined, "its"] ) {
    hide(from);
    assert.deepEqual(await automation.dispatch("turn.started", {actor: sourceActor, token: sourceToken}), [], `from ${from}`);
    assert.deepEqual([targetActor.system.resources.health.value, far.system.resources.health.value], [30, 30],
      "no relation named, nobody reached: never both ways");
  }
  // A creature that died held (or swallowed, which is held the same way) is an object: no longer reached.
  hide("it");
  far.statuses = new Set(["dead"]);
  await automation.dispatch("turn.started", {actor: sourceActor, token: sourceToken});
  assert.deepEqual([targetActor.system.resources.health.value, far.system.resources.health.value], [26, 30], "not the dead one");
});

test("the packed Fire Auras burn the enemies around their creature as its own turn ends; the Fire Elemental's sets them burning", async t => {
  const aura = name => packed("srd-creatures", `${name}-mm`).items.find(item => /^(?:Fire|Heat) Aura$/u.test(item.name));
  for ( const [name, conditions] of [["fire-elemental", ["burning"]], ["salamander", []], ["balor", []], ["remorhaz", []]] ) {
    const {sourceActor, sourceToken, targetActor, targetToken, automation} = lastingAreaFixture(t, {
      rollProviders: [createTestRollProvider({result: {natural: 5, total: 5}})]});
    [sourceToken.disposition, targetToken.disposition] = [-1, 1];
    sourceActor.items = [{id: "aura", ...aura(name)}];
    targetActor.effects = [];
    targetActor.createEmbeddedDocuments = async (type, data) => (targetActor.effects.push(...data), data);
    targetActor.system.resources.health = {value: 90, max: 90};
    assert.equal((await automation.dispatch("turn.started", {actor: sourceActor, token: sourceToken})).length, 0, `${name}: not as it starts`);
    assert.equal(targetActor.system.resources.health.value, 90);
    await automation.dispatch("turn.ended", {actor: sourceActor, token: sourceToken});
    assert.ok(targetActor.system.resources.health.value < 90, `${name}: its damage`);
    assert.deepEqual(targetActor.effects.flatMap(effect => effect.statuses ?? []), conditions, name);
  }
});

test("the packed Stirge: its hit attaches it, it drains on its own turns and can't attack again until it lets go or is pulled off", async t => {
  const stirge = packed("srd-creatures", "stirge-mm");
  const itemNamed = name => stirge.items.find(item => item.name === name);
  const rolls = createTestRollProvider({result: {natural: 15}}), damage = createTestRollProvider({result: {total: 5}});
  const {game, scene, player, automation, sourceActor, sourceToken, targetActor, targetToken, far, farToken, action, intent} = lastingAreaFixture(t, {
    rollProviders: [{...rolls, execute: request => (request.id.endsWith("attack-roll") ? rolls : damage).execute(request)}]});
  // An effect names its giver by its Token, which the world's Scenes resolve.
  setGlobal(t, "game", game);
  const [bite, detach] = [itemNamed("Proboscis (attack)"), itemNamed("Proboscis (Detach)")];
  action.system.definition = bite.system.definition;
  sourceActor.items = [action, {id: "drain", type: "feature", name: "Drain", system: {active: true, ruleElements: bite.system.ruleElements}}];
  sourceActor.items.get = id => sourceActor.items.find(item => item.id === id);
  let made = 0;
  for ( const actor of [targetActor, far] ) {
    actor.system.resources.health = {value: 90, max: 90};
    actor.effects = [];
    actor.createEmbeddedDocuments = async (type, data) => {
      const effects = data.map(source => ({...structuredClone(source), id: `effect-${++made}`, statuses: new Set(source.statuses)}));
      actor.effects.push(...effects);
      return effects;
    };
    actor.deleteEmbeddedDocuments = async (type, ids) => { actor.effects = actor.effects.filter(effect => !ids.includes(effect.id)); };
  }
  const attack = async () => {
    sourceActor.system.resources.action.value = 1;
    const {area, ...plain} = intent;
    return player.declareActionIntent({...plain, targetRefs: [{actorRef: targetActor.uuid, tokenId: targetToken.id, sceneId: scene.id}]});
  };
  const drained = async (actor=sourceActor, token=sourceToken) => {
    const before = [targetActor, far].map(actor => actor.system.resources.health.value);
    await automation.dispatch("turn.started", {actor, token});
    return [targetActor, far].map((actor, index) => before[index] - actor.system.resources.health.value > 0);
  };
  assert.deepEqual(await drained(), [false, false], "attached to nobody");
  const hit = await attack();
  assert.equal(hit.ok, true, JSON.stringify(hit));
  assert.deepEqual([conditionsFrom(targetActor, sourceActor, game), conditionsFrom(far, sourceActor, game)], [{attached: true}, {}]);
  assert.deepEqual(await drained(), [true, false], "only the one it is attached to");
  // A second Stirge's hit on the same creature is a hold of its own, beside the first's.
  const second = withFoundryActorSystem(fakeActor("second-model", {system: actorSystem(), statistics: {"attack.weapon": runtimeStatistic("attack.weapon", 4)}}));
  const secondToken = fakeTokenDocument({id: "second-token", actor: second, scene, offset: {i: 2, j: 0}});
  Object.assign(second, {uuid: `${secondToken.uuid}.Actor.${second.id}`, isToken: true, token: secondToken, tokens: [secondToken], effects: []});
  scene.tokens.push(secondToken);
  const secondBite = {...action, uuid: `${second.uuid}.Item.${action.id}`, actor: second};
  second.items = [secondBite, sourceActor.items[1]];
  second.items.get = id => second.items.find(item => item.id === id);
  const resolveRest = globalThis.fromUuid;
  globalThis.fromUuid = async ref => ({[second.uuid]: second, [secondBite.uuid]: secondBite}[ref] ?? resolveRest(ref));
  const target = {actorRef: targetActor.uuid, tokenId: targetToken.id, sceneId: scene.id};
  const both = await player.declareActionIntent({...buildFoundryActionUseIntent({actor: second, action: secondBite,
    game: {user: {targets: new Set([{document: targetToken}])}}}).intent, targetRefs: [target]});
  assert.equal(both.ok, true, JSON.stringify(both));
  assert.deepEqual([targetActor.effects.length, await drained(), await drained(second, secondToken)], [2, [true, false], [true, false]], "both drain");
  // `resolve`: what the authority says of the source's Item doing `definition` at `actor`'s Token.
  const resolve = (definition, actor, token) => (action.system.definition = definition, sourceActor.system.resources.action.value = 1,
    foundryActionIntentToStagedOptions({intent: {...intent, area: undefined,
      targetRefs: [{actorRef: actor.uuid, tokenId: token.id, sceneId: scene.id}]}, senderUserId: "player-a", game}));
  assert.equal((await resolve(bite.system.definition, targetActor, targetToken)).ok, false, "no Proboscis attack while attached");
  // It lets go for 5 feet of its movement; the creature it is on, or another beside it, pulls it off with no check.
  assert.equal((await resolve(detach.system.definition, far, farToken)).ok, false, "Detach only from one it is attached to");
  const {commonAction} = await import("../module/helpers/common-actions.mjs");
  const pulled = [commonAction(targetActor, "escape"), commonAction(far, "free", {target: targetActor})].map(item => item.system.definition);
  assert.deepEqual(pulled.map(definition => [definition.check, definition.costs.allOf[0].capability]), [[undefined, "action"], [undefined, "action"]]);
  const freed = await resolve(detach.system.definition, targetActor, targetToken);
  assert.equal(freed.ok, true, freed.reason);
  const {endEffectsOnTargets} = await import("../module/resolvers/foundry-multiplayer-runtime.mjs");
  await endEffectsOnTargets({state: {actionDefinition: detach.system.definition, source: {tokenRef: sourceToken.uuid},
    targets: [{actorRef: targetActor.uuid, tokenId: targetToken.id, sceneId: scene.id}]}}, {fromUuid: async () => sourceToken, game});
  assert.deepEqual([conditionsFrom(targetActor, sourceActor, game), await drained()], [{}, [false, false]]);
  assert.deepEqual(await drained(second, secondToken), [true, false], "the other holds on");
  assert.equal((await resolve(bite.system.definition, targetActor, targetToken)).ok, true, "and it may attack again");
});

/** An Item whose time.elapsed Trigger runs `action` every 10 minutes, keeping what its update writes (its carry). */
const intervalFeature = (data={}) => {
  const feature = {...triggerFeature("ring", {event: "time.elapsed", every: {value: 10, units: "minutes"}, ...data}), flags: {}};
  feature.update = async changes => {
    // Written only after a round trip, as the server's update is.
    await Promise.resolve();
    for ( const [path, value] of Object.entries(changes) ) {
      const keys = path.split(".");
      const last = keys.pop();
      keys.reduce((node, key) => (node[key] ??= {}), feature)[last] = value;
    }
  };
  return feature;
};

test("a time.elapsed Trigger runs once per interval the world time covered, counting on from what was left over", async t => {
  const {targetActor, automation} = lastingAreaFixture(t);
  const ring = intervalFeature();
  targetActor.items = [ring];
  const elapse = seconds => automation.dispatch("time.elapsed", {actor: targetActor, data: {seconds}});
  assert.deepEqual(await elapse(300), [], "half an interval runs nothing");
  assert.equal(ring.flags.wildpath.elapsed.trigger, 300, "and is kept on its Item");
  assert.equal((await elapse(300)).length, 1, "the other half completes one");
  assert.equal(ring.flags.wildpath.elapsed.trigger, 0);
  assert.equal((await elapse(3600)).length, 6, "an hour is six");
  assert.equal(targetActor.system.resources.health.value, 2);
  assert.deepEqual(await elapse(-3600), [], "time turned back counts nothing");
  assert.equal(ring.flags.wildpath.elapsed.trigger, 0);

  targetActor.system.resources.health = {value: 1000, max: 1000};
  assert.equal((await elapse((10 * 86400) + 123)).length, 24, "ten days run a day of hourly intervals at most");
  assert.equal(ring.flags.wildpath.elapsed.trigger, 123, "the rest of the jump is dropped");
});

test("a time.elapsed Trigger stops as soon as its predicate no longer holds: healing stops once its creature is full", async t => {
  const {targetActor, automation} = lastingAreaFixture(t);
  const elapse = () => automation.dispatch("time.elapsed", {actor: targetActor, data: {seconds: 3600}});
  targetActor.items = [intervalFeature({predicate: {atLeast: {path: "actor.system.resources.health.value", value: 20}}})];
  assert.equal((await elapse()).length, 3, "30, 26 and 22 Hit Points; not 18");
  const MEND = {schemaVersion: 1, id: "action:mend", label: "Mend", costs: {allOf: []},
    healing: [{id: "fixed", expression: {type: "constant", value: 4}}]};
  targetActor.items = [intervalFeature({action: MEND, predicate: {equals: {path: "damaged", value: true}}})];
  targetActor.system.resources.health = {value: 25, max: 30};
  assert.equal((await elapse()).length, 2, "25 to 29 to 30, then full");
  assert.equal(targetActor.system.resources.health.value, 30);
  const unattuned = {...intervalFeature({predicate: {not: {equals: {path: "owner.system.attunement", value: "required"}}}})};
  unattuned.system.attunement = "required";
  targetActor.system.resources.health.value = 20;
  targetActor.items = [unattuned];
  assert.deepEqual(await elapse(), [], "an Item not yet attuned");
  assert.equal(unattuned.flags.wildpath, undefined, "counts no time");
});

test("world time moving on runs each creature's intervals on the active GM only, one time change after another", async t => {
  const {targetActor, game, automation} = lastingAreaFixture(t);
  game.actors[Symbol.iterator] = function* () { yield* this.values(); };
  const ring = intervalFeature();
  targetActor.items = [ring];
  const gm = game.users.activeGM;
  game.users.activeGM = game.users.get("player-a");
  await automation.onWorldTime(600);
  game.users.activeGM = gm;
  await automation.onWorldTime(0);
  assert.equal(targetActor.system.resources.health.value, 30, "another client, or no time, runs nothing");
  assert.equal(ring.flags.wildpath, undefined);
  void automation.onWorldTime(300);
  await automation.onWorldTime(300);
  assert.equal(targetActor.system.resources.health.value, 26, "two quick changes count on from each other: one interval");
  assert.equal(ring.flags.wildpath.elapsed.trigger, 0);

  game.scenes[Symbol.iterator] = () => { throw new Error("broken scene"); };
  await assert.rejects(automation.onWorldTime(600), /broken scene/);
  await assert.doesNotReject(automation.onWorldTime(-600), "time turned back does not report the earlier failure again");
});

test("world time passes for each Token's creature, with its Token, and not for a template whose Tokens are unlinked", async t => {
  const {sourceActor, targetActor, targetBase, game, automation} = lastingAreaFixture(t);
  game.actors[Symbol.iterator] = function* () { yield* this.values(); };
  targetBase.prototypeToken = {actorLink: false};
  targetBase.items = [intervalFeature()];
  // A burning aura on the source's own Token: it reaches the target beside it only through that Token.
  sourceActor.items = [intervalFeature({around: {radius: 5}})];
  await automation.onWorldTime(600);
  assert.equal(targetActor.system.resources.health.value, 26, "the aura around the source's Token burned the target");
  assert.equal(targetBase.system.resources.health.value, 99, "the template counted nothing");
  assert.equal(targetBase.items[0].flags.wildpath, undefined);
});

test("world time builds no creature V14 has not built yet, but one that time does something to", async t => {
  const {targetActor, targetToken, targetBase, game, scene, automation} = lastingAreaFixture(t);
  game.actors[Symbol.iterator] = function* () { yield* this.values(); };
  const lazy = (baseActor, delta=null, actor=null) => ({isLazyDelta: true, actorLink: false, _source: {delta}, baseActor,
    get actor() { return actor ?? assert.fail("built"); }});
  const plain = {items: [triggerFeature("claw", {event: "turn.started"})], effects: [{duration: {value: null}}], flags: {}};
  const others = [...scene.tokens].filter(token => token !== targetToken);
  const place = (...tokens) => { scene.tokens[Symbol.iterator] = function* () { yield* others; yield* tokens; }; };
  place(lazy(plain));
  await automation.onWorldTime(600);

  // Its base Actor's ring works through its Token's own creature.
  targetBase.prototypeToken = {actorLink: false};
  targetBase.items = [intervalFeature()];
  targetActor.items = [intervalFeature()];
  place(lazy(targetBase, null, targetActor));
  game.scenes.set("far", {id: "far", tokens: [lazy(plain)]});
  await automation.onWorldTime(600);
  assert.equal(targetActor.system.resources.health.value, 26);

  // One stored on the Token, on an Item's effect or as an effect that runs out, is asked for too.
  const asked = [];
  const told = (id, delta) => Object.defineProperty(lazy(plain, delta), "actor", {get() { asked.push(id); return null; }});
  place(told("trigger", {items: [{effects: [intervalFeature()]}]}), told("runs out", {items: [{effects: [{duration: {value: 60}}]}]}));
  await automation.onWorldTime(600);
  assert.deepEqual([...new Set(asked)], ["trigger", "runs out"]);
  place(told("ends with a turn", {effects: [{duration: {value: null, expiry: "turnEnd"}}]}));
  await automation.onWorldTime(600);
  assert.ok(asked.includes("ends with a turn"));
});

test("a time.elapsed Trigger after another interval's Actions counts only while its predicate still holds", async t => {
  const {targetActor, automation} = lastingAreaFixture(t);
  const MEND = {schemaVersion: 1, id: "action:mend", label: "Mend", costs: {allOf: []},
    healing: [{id: "fixed", expression: {type: "constant", value: 4}}]};
  const whileDamaged = every => ({...intervalFeature({action: MEND, every, predicate: {equals: {path: "damaged", value: true}}}),
    id: `mend-${every.units}`});
  const hourly = whileDamaged({value: 1, units: "hours"});
  targetActor.items = [whileDamaged({value: 10, units: "minutes"}), hourly];
  targetActor.system.resources.health = {value: 26, max: 30};
  const states = await automation.dispatch("time.elapsed", {actor: targetActor, data: {seconds: 3600}});
  assert.equal(states.length, 1, "the first heals it full; the hourly one finds it full and does not run");
  assert.equal(hourly.flags.wildpath, undefined, "nor counts the time");
});

test("an automatic trigger's predicate sees where its creature stands: running water as its turn ends, a curse outside water", async t => {
  const {scene, targetActor, targetToken, automation} = lastingAreaFixture(t);
  const river = {id: "river", flags: {wildpath: {environment: {water: true, runningWater: true}}}, testPoint: () => true};
  const RUNNING_WATER = {equals: {path: "environment.runningWater", value: true}};
  targetActor.items = [triggerFeature("vampire-weakness", {event: "turn.ended", predicate: RUNNING_WATER})];
  assert.deepEqual(await automation.dispatch("turn.ended", {actor: targetActor, token: targetToken}), [], "on dry land");
  scene.regions = [river];
  assert.equal((await automation.dispatch("turn.ended", {actor: targetActor, token: targetToken})).length, 1, "in the river");
  assert.equal(targetActor.system.resources.health.value, 26);

  // A curse's effect deals its damage every 10 minutes while its creature is cursed and out of water (Mucus Cloud).
  const curse = {...intervalFeature({predicate: {all: [{hasCondition: "cursed"},
    {not: {equals: {path: "environment.water", value: true}}}]}}), type: "effect", disabled: false};
  targetActor.items = [];
  targetActor.effects = [curse];
  targetActor.statuses = new Set(["cursed"]);
  const elapse = () => automation.dispatch("time.elapsed", {actor: targetActor, token: targetToken, data: {seconds: 600}});
  assert.deepEqual(await elapse(), [], "in water");
  scene.regions = [];
  assert.equal((await elapse()).length, 1, "out of water");
  assert.equal(targetActor.system.resources.health.value, 22);
  targetActor.statuses = new Set();
  assert.deepEqual(await elapse(), [], "no longer cursed");
});

test("time.elapsed Triggers without an id, or with a dotted one, each keep their own carry", async t => {
  const {targetActor, automation} = lastingAreaFixture(t);
  const item = intervalFeature();
  const rule = item.system.ruleElements[0];
  item.system.ruleElements = [{type: "Trigger", data: rule.data},
    {type: "Trigger", data: {...rule.data, every: {value: 1, units: "hours"}}}, {...rule, id: "regen.v2"}];
  targetActor.items = [item];
  const elapse = seconds => automation.dispatch("time.elapsed", {actor: targetActor, data: {seconds}});
  assert.deepEqual(await elapse(300), []);
  assert.deepEqual(item.flags.wildpath.elapsed, {"Trigger:0": 300, "Trigger:1": 300, "regen-v2": 300});
  assert.equal((await elapse(300)).length, 2, "the two 10-minute intervals run once each");
  assert.deepEqual(item.flags.wildpath.elapsed, {"Trigger:0": 0, "Trigger:1": 600, "regen-v2": 0});
});

test("every automatic trigger's predicate sees whether its creature is missing Hit Points, an aura's bearer too", () => {
  const actor = {id: "bearer", uuid: "Actor.bearer", system: {resources: {health: {value: 5, max: 10}}},
    items: [triggerFeature("wounded", {event: "turn.started", predicate: {equals: {path: "damaged", value: true}}})]};
  assert.equal(automationTriggers(actor, {type: "turn.started"}, {}).length, 1);
  actor.system.resources.health.value = 10;
  assert.equal(automationTriggers(actor, {type: "turn.started"}, {}).length, 0);
});

test("a rest a Player reports is dispatched only for an Actor that Player owns, with only the rest type taken", async t => {
  const {targetActor, game, automation} = lastingAreaFixture(t);
  targetActor.items = [triggerFeature("long-rest-curse", {event: "rest.completed",
    predicate: {equals: {path: "event.data.restType", value: "longRest"}}})];
  const owner = game.users.get("player-a");
  const stranger = {id: "player-b", isGM: false};
  assert.deepEqual(await automation.handleQuery({type: "turn.started", actorUuid: targetActor.uuid}, {user: owner}), {ok: false},
    "a client cannot raise the GM's own events");
  assert.deepEqual(await automation.handleQuery({type: "rest.completed", actorUuid: targetActor.uuid,
    data: {restType: "longRest"}}, {user: stranger}), {ok: false}, "nor rest someone else's creature");
  assert.deepEqual(await automation.handleQuery({type: "rest.completed", actorUuid: targetActor.uuid,
    data: {restType: "shortRest"}}, {user: owner}), {ok: true});
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(targetActor.system.resources.health.value, 30, "a short rest does not match the long-rest trigger");
  await automation.handleQuery({type: "rest.completed", actorUuid: targetActor.uuid, data: {restType: "longRest"}}, {user: owner});
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(targetActor.system.resources.health.value, 26);
});

test("a lasting area runs out after its rounds, at the turn it was created on", () => {
  const flag = {persistence: {duration: {unit: "round", value: 2}}, createdAt: {combatId: "c", round: 1, turn: 3}};
  assert.equal(areaExpired(flag, {id: "c", round: 3, turn: 2}), false);
  assert.equal(areaExpired(flag, {id: "c", round: 3, turn: 3}), true);
  assert.equal(areaExpired(flag, {id: "other", round: 9, turn: 0}), false, "rounds pass only in its own combat");
  assert.equal(areaExpired(flag, null), false);
});

test("an expired area is gone before anyone starts a turn in it, its rounds counted in its caster's combat", async t => {
  const {scene, sourceActor, targetActor, targetToken, game, player, areas, intent} = lastingAreaFixture(t, {rounds: 1});
  const fight = {id: "fight", round: 1, turn: 0, started: true, combatants: [{tokenId: "source-token", sceneId: scene.id}], combatant: {actor: sourceActor}};
  // The GM's tracker (`game.combat`) shows a fight elsewhere, which never reaches round 2.
  game.combats = [game.combat, fight];
  await player.declareActionIntent({...intent, area: {points: [{x: 125, y: 25}]}});
  assert.equal(scene.regions.length, 1);
  assert.equal(scene.regions[0].flags.wildpath.area.createdAt.combatId, "fight");
  fight.round = 2;
  await areas.onTurn("turn.started", {combatant: {token: targetToken, combat: fight}});
  assert.equal(scene.regions.length, 0);
  assert.equal(targetActor.system.resources.health.value, 24, "only the cast itself hit");
});

test("a concentration area marks its caster, and ends when that concentration ends", async t => {
  const {scene, sourceActor, targetActor, game, player, areas, intent} = lastingAreaFixture(t, {concentration: true});
  await player.declareActionIntent({...intent, area: {points: [{x: 125, y: 25}]}});
  const [region] = scene.regions;
  const [marker] = sourceActor.effects;
  assert.deepEqual(marker.flags.wildpath.conditionEffect.concentration, {sourceRef: "token:source-token"},
    "the existing concentration checks see the caster as concentrating");
  assert.equal(region.flags.wildpath.area.concentrationEffect, marker.uuid);
  // A check broken on someone else leaves the area; one broken on the caster ends its marker, and the area with it.
  const {endFailedConcentration} = await import("../module/resolvers/foundry-multiplayer-runtime.mjs");
  sourceActor.deleteEmbeddedDocuments = async () => { await areas.onEffectDeleted(sourceActor.effects.pop()); };
  const broken = actor => endFailedConcentration({state: {results: {concentrationResolution: {checks: {breakEvents: [{actorRef: actor.uuid}]}}}}},
    {game, fromUuid: async uuid => [sourceActor, targetActor].find(entry => entry.uuid === uuid) ?? null});
  await broken(targetActor);
  assert.equal(scene.regions.length, 1);
  await broken(sourceActor);
  assert.equal(scene.regions.length, 0, "a broken concentration ends the area");
  // Removing the marker by hand ends the area too (a fresh cast; the first one spent the caster's action).
  sourceActor.system.resources.action.value = 1;
  await player.declareActionIntent({...intent, area: {points: [{x: 125, y: 25}]}});
  assert.equal(scene.regions.length, 1);
  await areas.onEffectDeleted(sourceActor.effects.at(-1));
  assert.equal(scene.regions.length, 0);
});

test("a lasting area's sourceRules are its caster's on its marker while it lasts, its cast level written in", async t => {
  const rule = {schemaVersion: 1, id: "own-area-hit", type: "ExtraDamage", predicate: {atMost: {path: "attack.distance", value: 15}},
    data: {domains: ["damage"], expression: {type: "dice", number: {type: "add", terms: [-2, {type: "context", path: "castLevel"}]}, faces: 8}}};
  const {scene, sourceActor, sourceToken, player, areas, intent, action} = lastingAreaFixture(t, {persistence: {sourceRules: [rule]}});
  action.system.definition.metadata = {spellLevel: 4};
  await player.declareActionIntent({...intent, area: {points: [{x: 125, y: 25}]}});
  const [region] = scene.regions;
  const [marker] = sourceActor.effects;
  assert.equal(marker.flags.wildpath.conditionEffect, undefined, "no concentration: the area is not a concentration one");
  assert.deepEqual(marker.system.ruleElements, [{...rule, data: {...rule.data, expression: {type: "dice", number: 2, faces: 8}}}],
    "cast at its own level 4: 2d8");
  assert.equal(marker.name, "Runtime Burst");
  assert.equal(region.flags.wildpath.area.concentrationEffect, marker.uuid);
  await areas.onEffectDeleted(marker);
  assert.equal(scene.regions.length, 0, "the marker and the area end together");
  // One Dispel Magic never lists (no castLevel kept) still has its upcast's dice.
  await areas.create({options: {persistentArea: {footprint: {topology: "square", fields: [{x: 1, y: 0}]},
    definition: {id: "action:ward", label: "Ward", metadata: {spellLevel: 4}, area: {shape: "radial", size: {value: 15, unit: "ft"},
      persistence: {dispellable: false, sourceRules: [rule]}}}, sourceTokenId: sourceToken.id, sceneId: scene.id}},
    state: {configuration: {castingLevel: 6}}});
  assert.equal(scene.regions[0].flags.wildpath.area.castLevel, null);
  assert.deepEqual(sourceActor.effects.at(-1).system.ruleElements[0].data.expression, {type: "dice", number: 4, faces: 8},
    "an undispellable area cast at 6th level: 4d8");
});

test("Action targets carry the Token's public name, never a hidden Token's or the base Actor's", async t => {
  const {targetActor, targetToken, game, intent} = syntheticRuntimeFixture(t, undefined, {targetHealth: 30});
  targetActor.name = "Vampire Lord";
  targetToken.name = "Masked Figure";
  const named = await foundryActionIntentToStagedOptions({intent, senderUserId: "player-a", game});
  assert.equal(named.options.targets[0].name, "Masked Figure");
  targetToken.hidden = true;
  const hidden = await foundryActionIntentToStagedOptions({intent, senderUserId: "player-a", game});
  assert.equal(hidden.options.targets[0].name, null);
});

test("target snapshots retain all live-document aliases, serialize once, and detach synthetic source data", async t => {
  const f = syntheticRuntimeFixture(t);
  const resolved = await foundryActionIntentToStagedOptions({senderUserId: "player-a", intent: {...f.intent,
    targetRefs: [...f.intent.targetRefs, {actorRef: "Actor.target-alias"}]}, game: f.game});
  assert.equal(resolved.ok, true, resolved.reason);
  const systems = resolved.options.durability.targetSystems;
  assert.ok(systems, "Foundry reconstruction must provide explicit plain target systems");
  const snapshot = systems[f.targetActor.uuid];
  for (const key of [f.targetActor.uuid, f.targetActor.id, `actor:${f.targetActor.id}`, "Actor.target-alias"]) {
    assert.equal(resolved.options.targetActors[key], f.targetActor);
    assert.equal(systems[key], snapshot);
  }
  assert.deepEqual(f.targetActor.sourceSnapshotCalls, [true]);
  assert.deepEqual(f.targetBase.sourceSnapshotCalls, []);
  assert.equal(isPlainSerializableData(f.targetActor.system), false);
  assert.equal(isPlainSerializableData(systems), true);
  assert.equal(snapshot.resources.health.value, 20);
  assert.equal(snapshot.resources.health.max, 30);
  assert.equal(f.targetSource.resources.health.max, 10);
  assert.equal(validateResolutionStateSerializable(createActionResolutionState(resolved.options)).ok, true);
  snapshot.resources.health.value = 1;
  assert.equal(f.targetActor.system.resources.health.value, 20);
  assert.equal(f.targetBase.system.resources.health.value, 99);
});

test("walls that stop only sight (Wall of Fire) leave the creatures in them where they stand", async t => {
  const fixture = walledAreaFixture(t);
  const {scene, areas, sourceToken, targetToken} = fixture;
  Object.assign(targetToken, {x: 150, y: 150});
  const fire = {...ICE_WALL, area: {...ICE_WALL.area, persistence: {...ICE_WALL.area.persistence, blocks: ["sight"]}}};
  await areas.create({options: {persistentArea: {footprint: {topology: "square", fields: ICE_FIELDS}, definition: fire,
    sourceTokenId: sourceToken.id, sceneId: scene.id}}, state: {configuration: {}}});
  assert.deepEqual([targetToken.x, targetToken.y, fixture.log], [150, 150, ["walls"]]);
  assert.ok(scene.walls.length && scene.walls.every(wall => (wall.move === 0) && (wall.sight === 20)));
  // Its own cells are seen from both sides (Foundry draws a Region only where a player has vision), and nothing past them.
  const sees = (from, to) => !wallsBlock(scene, {x: from, y: 175}, {x: to, y: 175}, {type: "sight"});
  assert.deepEqual([sees(25, 175), sees(325, 175), sees(25, 325), sees(325, 25)], [true, true, false, false]);
  for ( const prefix of ["wall-of-fire-create-wall", "wall-of-fire-create-ring", "wall-of-thorns-create-wall"] ) {
    assert.deepEqual(srdItem(prefix).system.definition.area.persistence.blocks, ["sight"], prefix);
  }
  assert.equal(srdItem("fog-cloud-").system.definition.area.persistence.blocks, undefined);
});

test("a floor stops a lasting area, placed or around its creature (Q168); one made before floors were read keeps its heights alone", async t => {
  const {areaCovers} = await import("../module/adapters/foundry-v14-persistent-areas.mjs");
  const covered = async (floors, {emanation=false, up=10, old=false}={}) => {
    const {scene, areas, sourceToken, targetToken} = lastingAreaFixture(t);
    withFloors(scene, floors);
    Object.assign(sourceToken, {elevation: 0, level: "ground"});
    Object.assign(targetToken, {elevation: up, level: up ? "upper" : "ground"});
    const definition = {id: "action:fog", label: "Fog", area: {shape: emanation ? "emanation" : "radial", size: {value: 20, unit: "ft"},
      persistence: {duration: {unit: "round", value: 10}, triggers: []}}};
    const fields = [{x: 0, y: 0}, {x: 1, y: 0}, {x: 2, y: 0}];
    const region = await areas.create({options: {persistentArea: {footprint: {topology: "square", fields, origin: {x: 2, y: 0}}, definition,
      sourceTokenId: sourceToken.id, sceneId: scene.id}}, state: {configuration: {}}});
    const flag = region.flags.wildpath.area;
    if ( old ) delete flag.floor;
    return areaCovers(flag, targetToken);
  };
  const floor = [{elevation: 10}];
  for ( const emanation of [false, true] ) {
    assert.deepEqual([await covered([], {emanation}), await covered(floor, {emanation}), await covered(floor, {emanation, up: 0}),
      await covered([{elevation: 10, hole: () => true}], {emanation})], [true, false, true, true], emanation ? "an emanation" : "placed");
  }
  assert.equal(await covered(floor, {old: true}), true);
});

test("over a floor, what an area leaves lies where that area lay, and one its caster moves lies where they aim it now (Q168)", async t => {
  const {scene, areas, sourceToken, targetToken, farToken} = lastingAreaFixture(t, glyph({leaves: EMBERS}));
  withFloors(scene, [{elevation: 10, levels: ["upper"]}]);
  scene.levels = new Map([["ground", {elevation: {bottom: 0}}], ["upper", {elevation: {bottom: 10}}]]);
  Object.assign(sourceToken, {elevation: 0, level: "ground"});
  for ( const token of [targetToken, farToken] ) Object.assign(token, {elevation: 0, level: "ground"});
  const make = definition => areas.create({options: {persistentArea: {footprint: {topology: "square", fields: [{x: 4, y: 0}], origin: {x: 4, y: 0}},
    definition, sourceTokenId: sourceToken.id, sceneId: scene.id}}, state: {configuration: {}}});
  const upstairs = () => Object.assign(sourceToken, {elevation: 10, level: "upper"});
  const first = await make({id: "action:glyph", label: "Glyph", area: {shape: "radial", size: {value: 5, unit: "ft"},
    persistence: {duration: {unit: "round", value: 10}, triggers: [{on: ["area.entered"]}], budget: {springs: 1, leaves: EMBERS}}}});
  upstairs();
  await areas.apply(first, first.flags.wildpath.area, farToken, "area.entered");
  const [left] = scene.regions.filter(region => region !== first);
  assert.deepEqual(left.flags.wildpath.area.floor, {height: 0, level: "ground"}, "its caster upstairs by now");
  assert.equal(areaCovers(left.flags.wildpath.area, farToken), true);
  // A step up the stairs, judged before its Token is on the upper Level, which alone has the floor.
  assert.equal(areaCovers(left.flags.wildpath.area, farToken, {position: {x: farToken.x, y: farToken.y, elevation: 10}}), false);

  Object.assign(sourceToken, {elevation: 0, level: "ground"});
  const beam = await make({id: "action:beam", label: "Beam", area: {shape: "radial", size: {value: 5, unit: "ft"}, height: {value: 40, unit: "ft"},
    persistence: {duration: {unit: "round", value: 10}, triggers: []}}});
  Object.assign(farToken, {elevation: 10, level: "upper"});
  const fields = createFoundryV14TacticalGridAdapter({scene}).tokenToFootprint(farToken).footprint.fields;
  await areas.onRegionUpdated(beam, {shapes: beam.shapes});
  assert.deepEqual(beam.flags.wildpath.area.floor, {height: 0, level: "ground"}, "a GM's drag keeps its height");
  upstairs();
  await areas.move({options: {areaMove: {sceneId: scene.id, regionId: beam.id, fields}}});
  assert.equal(beam.flags.wildpath.area.floor.level, "upper");
  assert.equal(areaCovers(beam.flags.wildpath.area, farToken), true, "moved onto a creature upstairs by its caster there");
  assert.deepEqual([beam.flags.wildpath.area.band, beam.levels], [{bottom: 10, top: 50}, ["upper"]], "its heights and Level go along");
  Object.assign(sourceToken, {elevation: 0, level: "ground"});
  Object.assign(farToken, {elevation: 0, level: "ground"});
  await areas.move({options: {areaMove: {sceneId: scene.id, regionId: beam.id, fields}}});
  assert.deepEqual([beam.flags.wildpath.area.band, areaCovers(beam.flags.wildpath.area, farToken)], [{bottom: 0, top: 40}, true], "and back down");
});

test("damage passed on to an effect's giver (Warding Bond) deals it the same amount, and damage so passed on is not passed on again", async t => {
  const {sourceActor, targetActor, targetToken, automation} = lastingAreaFixture(t);
  setGlobal(t, "fromUuidSync", ref => ((ref === sourceActor.uuid) ? sourceActor : null));
  sourceActor.documentName = "Actor";
  sourceActor.system.resources.health = {value: 30, max: 30};
  targetActor.system.resources.health = {value: 20, max: 30};
  targetActor.effects = [{id: "bond", type: "effect", name: "Bonded", disabled: false, flags: {wildpath: {conditionEffect: {sourceRef: sourceActor.uuid}}},
    system: {ruleElements: [{schemaVersion: 1, id: "share", type: "Trigger", data: {kind: "automation", event: "damage.taken", actsFor: "giver",
      match: {notTagsAny: ["shared-damage"]}, action: {schemaVersion: 1, id: "action:share", label: "Bond", tags: ["shared-damage"], costs: {allOf: []},
        range: {type: "self"}, targeting: {type: "self"}, damage: [{id: "damage-1", expression: {type: "context", path: "event.data.damage"}, damageType: "untyped"}]}}}]}}];
  const taken = tags => automation.dispatch("damage.taken", {actor: targetActor, token: targetToken, data: {damage: 7, damageByType: {fire: 7}}, tags});
  await taken([]);
  assert.deepEqual([sourceActor, targetActor].map(actor => actor.system.resources.health.value), [23, 20]);
  await taken(["shared-damage"]);
  assert.equal(sourceActor.system.resources.health.value, 23, "damage already passed on stops there");
});

test("a Reaction used as another's turn starts (Unnerving Gaze) spends the Reaction; spent, it is not used again", async t => {
  const {sourceActor, targetActor, targetToken, automation} = lastingAreaFixture(t);
  const use = {id: "use", type: "option", label: "Use", required: true, defaultValue: "use", options: [{id: "use", label: "Use it", value: "use"},
    {id: "decline", label: "Not now", value: "decline", effects: [{type: "decline"}]}]};
  const gaze = triggerFeature("gaze", {event: "turn.started", around: {radius: 30, affects: "others", on: "others"},
    action: {...BURNING, costs: {allOf: [{capability: "reaction", amount: 1}]}, configuration: [use]}});
  sourceActor.items = [{...gaze, flags: {wildpath: {reactionPolicy: "never"}}}];
  const health = () => targetActor.system.resources.health.value;
  const full = health();
  await automation.dispatch("turn.started", {actor: targetActor, token: targetToken});
  assert.equal(health(), full, "set to Never");
  sourceActor.items = [{...gaze, flags: {wildpath: {reactionPolicy: "always"}}}];
  await automation.dispatch("turn.started", {actor: targetActor, token: targetToken});
  assert.equal(health(), full - 4);
  await automation.dispatch("turn.started", {actor: targetActor, token: targetToken});
  assert.equal(health(), full - 4, "its Reaction is spent");
});
