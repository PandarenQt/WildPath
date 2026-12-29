import {test} from "node:test";
import assert from "node:assert/strict";
import {actsFromIssues} from "../module/helpers/acting-origin.mjs";
import {resolveActionConfiguration} from "../module/helpers/action-configuration.mjs";
import {validateActionDefinition} from "../module/helpers/action-definitions.mjs";
import {withCastOptions} from "../module/helpers/cast-options.mjs";
import {sanitizeActionIntentPayload} from "../module/helpers/multiplayer-authority.mjs";
import {foundryActionIntentToStagedOptions, foundryActionOdds} from "../module/resolvers/foundry-multiplayer-runtime.mjs";
import {actingSight, lookFrom, lookingFrom, standingFrom} from "../module/adapters/foundry-v14-acting-origin.mjs";
import {persistentAreaRegionData} from "../module/adapters/foundry-v14-persistent-areas.mjs";
import {flagIssues} from "../scripts/content/authored-flags.mjs";
import {actorSystem, areaFixture, fakeActor, fakeTokenDocument, meleeStrikeDefinition, syntheticRuntimeFixture, targetActorSystem, walled} from "./fixtures/action-runtime.mjs";
import {withFoundryActorSystem} from "./fixtures/foundry-actor-system.mjs";

const SUMMON = {bond: "summon"};
const strike = (extra = {}) => ({...meleeStrikeDefinition(), actsFrom: SUMMON, ...extra});

/** A helper its user summoned, standing at `at`, on the fixture's Scene. */
function helperAt(fixture, at, {id = "helper-token", summoner = fixture.sourceActor.uuid, ...more} = {}) {
  const {scene} = fixture;
  const actor = withFoundryActorSystem(fakeActor(`${id}-model`, {system: targetActorSystem(5, 5)}));
  const token = Object.assign(fakeTokenDocument({id, actor, scene, offset: {i: at, j: 0}}), {flags: {wildpath: {summon: {casterUuid: summoner}}}}, more);
  Object.assign(actor, {uuid: `${token.uuid}.Actor.${actor.id}`, isToken: true, token, tokens: [token]});
  scene.tokens.push(token);
  scene.tokens.get = key => scene.tokens.find(entry => entry.id === key);
  return token;
}
const moveTo = (token, at) => Object.assign(token, {x: at * 50, getOccupiedGridSpaceOffsets: () => [{i: at, j: 0}]});
const resolve = ({game, intent}, extra = {}, senderUserId = "player-a") => foundryActionIntentToStagedOptions({intent: {...intent, ...extra}, senderUserId, game});
const from = token => ({actFrom: {tokenId: token.id}});

test("the validator takes a bond, its mark, a distance and whose sight, and refuses anything else or an Action with nothing to measure", () => {
  assert.deepEqual(actsFromIssues({bond: "marked", status: "echo", within: 30, sight: "own", orSelf: true}), []);
  for ( const [wrong, key] of [[{bond: "friend"}, ".bond"], [{bond: "marked"}, ".status"], [{bond: "summon", status: "echo"}, ".status"], [{bond: "summon", within: 0}, ".within"],
    [{bond: "summon", sight: "its"}, ".sight"], [{bond: "summon", orSelf: false}, ".orSelf"], [{bond: "summon", range: 5}, ".range"]] ) {
    assert.deepEqual(actsFromIssues(wrong).map(issue => issue.path), [key], JSON.stringify(wrong));
  }
  const paths = definition => validateActionDefinition(definition).errors?.map(error => error.path) ?? [];
  assert.deepEqual(paths(strike()), []);
  assert.deepEqual(paths(strike({actsFrom: {bond: "friend"}})), ["actsFrom.bond"]);
  assert.ok(paths(strike({attack: null, damage: [], targeting: {type: "self"}})).includes("actsFrom"));
  const option = effect => ({...meleeStrikeDefinition(), configuration: [{id: "from", type: "select-one", options: [{id: "own"}, {id: "far", effects: [effect]}]}]});
  assert.deepEqual(paths(option({type: "act-from", actsFrom: SUMMON})), []);
  assert.deepEqual(paths(option({type: "act-from", actsFrom: {bond: "friend"}})), ["configuration.0.options.1.effects.0.actsFrom.bond"]);
});

test("reach, cover and odds are measured from the chosen creature's space, with the user's own numbers and cost", async t => {
  const fixture = syntheticRuntimeFixture(t, strike());
  const helper = helperAt(fixture, 8);
  moveTo(fixture.targetToken, 9);
  const plain = await resolve(fixture);
  assert.equal(plain.ok, false);
  assert.equal(plain.reason, "WILDPATH.REFUSAL.NoOrigin", JSON.stringify(plain));
  const {ok, options, reason} = await resolve(fixture, from(helper));
  assert.equal(ok, true, reason);
  assert.deepEqual([options.source.tokenId, options.actor?.uuid ?? options.source.uuid], ["source-token", fixture.sourceActor.uuid]);
  assert.deepEqual(options.actedFrom, {tokenId: "helper-token"});
  const {sourceFootprint, ownFootprint} = options.context.spatial;
  assert.deepEqual([sourceFootprint.fields, ownFootprint.fields], [[{x: 8, y: 0}], [{x: 0, y: 0}]], "what is \"within 5 feet of you\" still asks its user's");
  assert.equal(foundryActionOdds({actor: fixture.sourceActor, action: fixture.action, sourceToken: fixture.sourceToken, targetTokens: [fixture.targetToken],
    user: {isGM: true}, game: fixture.game}).length, 1);
  // A wall between the user and the target does not count; one between the helper and the target does.
  const wallAt = edge => (a, b) => (Math.min(a.x, b.x) < edge) && (Math.max(a.x, b.x) > edge);
  walled(t, fixture.scene, wallAt(200));
  assert.equal((await resolve(fixture, from(helper))).ok, true, "a wall beside its user");
  walled(t, fixture.scene, wallAt(450));
  assert.equal((await resolve(fixture, from(helper))).ok, false, "a wall beside the target");
});

test("without actsFrom the intent's origin is ignored: the Action is measured from its user as before", async t => {
  const fixture = syntheticRuntimeFixture(t);
  const {ok, options} = await resolve(fixture, from(helperAt(fixture, 8)));
  assert.equal(ok, true);
  assert.equal("actedFrom" in options, false);
  assert.equal("ownFootprint" in options.context.spatial, false);
});

test("the authority judges the origin again: bonded, alive, seen, in the distance", async t => {
  const fixture = syntheticRuntimeFixture(t, strike({actsFrom: {...SUMMON, within: 40}}));
  moveTo(fixture.targetToken, 9);
  const helper = helperAt(fixture, 8);
  assert.equal((await resolve(fixture, from(helper))).ok, true, "40 feet away");
  assert.equal((await resolve(fixture, {actFrom: {tokenId: "nobody"}})).ok, false);
  assert.equal((await resolve(fixture, from(helperAt(fixture, 8, {id: "other", summoner: "Actor.someone"})))).ok, false, "another's");
  helper.hidden = true;
  assert.equal((await resolve(fixture, from(helper))).ok, false, "hidden by the GM");
  assert.equal((await resolve(fixture, from(helper), "gm-a")).ok, true, "which the GM may use");
  helper.hidden = false;
  helper.actor.statuses = new Set(["dead"]);
  assert.equal((await resolve(fixture, from(helper))).ok, false, "dead");
  helper.actor.statuses = new Set();
  moveTo(helper, 10);
  assert.equal((await resolve(fixture, from(helper))).ok, false, "50 feet away");
});

test("a creature of another size gives its own space, whatever its user's size", async t => {
  const fixture = syntheticRuntimeFixture(t, strike());
  fixture.sourceActor.system.traits.size = "large";
  fixture.sourceToken.getOccupiedGridSpaceOffsets = () => [{i: 0, j: 0}, {i: 1, j: 0}, {i: 0, j: 1}, {i: 1, j: 1}];
  moveTo(fixture.targetToken, 9);
  const {ok, options, reason} = await resolve(fixture, from(helperAt(fixture, 8)));
  assert.equal(ok, true, reason);
  assert.deepEqual([options.context.spatial.sourceFootprint.fields.length, options.context.spatial.sourceFootprint.size], [1, "medium"]);
});

test("sight: \"own\": a wall between its user and the target hides the target; the space it is used from does not", async t => {
  const fixture = syntheticRuntimeFixture(t);
  const {sourceToken, targetToken, sourceActor: attacker, targetActor: target} = fixture;
  moveTo(targetToken, 9);
  const measured = standingFrom(sourceToken, helperAt(fixture, 8));
  walled(t, fixture.scene, (a, b) => (Math.min(a.x, b.x) < 200) && (Math.max(a.x, b.x) > 200));
  const seen = viewer => { const {seesTarget, targetHidden} = actingSight({attacker, target, measured, viewer, targetToken}); return {seesTarget, targetHidden}; };
  assert.deepEqual([seen(measured), seen(sourceToken)], [{seesTarget: true, targetHidden: false}, {seesTarget: false, targetHidden: true}]);
});

test("orSelf: with no creature named it is used from its user's space", async t => {
  const fixture = syntheticRuntimeFixture(t, strike({actsFrom: {...SUMMON, orSelf: true}}));
  const {ok, options} = await resolve(fixture);
  assert.equal(ok, true);
  assert.equal("actedFrom" in options, false);
});

test("an area starts in the other space, and an Emanation there leaves out that creature, not its user", async t => {
  const fixture = areaFixture(t, {shape: "emanation", self: true});
  fixture.action.system.definition.actsFrom = SUMMON;
  const helper = helperAt(fixture, 4);
  const hit = async () => {
    const {ok, options, reason} = await resolve(fixture, {...from(helper), area: {points: []}});
    assert.equal(ok, true, reason);
    return options.targets.map(target => target.tokenId).sort();
  };
  assert.deepEqual(await hit(), ["far-token"]);
  moveTo(helper, 1);
  moveTo(fixture.targetToken, 9);
  assert.deepEqual(await hit(), ["source-token"]);
});

test("a lasting area is on the Level of the space it was placed from", () => {
  const scene = {id: "s", grid: {size: 50, distance: 5}, tokens: [], levels: new Map([["up", {elevation: {bottom: 10}}], ["down", {elevation: {bottom: 0}}]])};
  const token = (id, level, elevation) => ({id, level, elevation, parent: scene, actor: {uuid: `Actor.${id}`}});
  const data = origin => persistentAreaRegionData({placement: {definition: {area: {shape: "radial", persistence: {}}}, footprint: {fields: [], points: []}, sourceTokenId: "user"},
    sourceToken: token("user", "down", 0), ...(origin ? {origin} : {}), combat: null});
  assert.deepEqual([data().levels, data(token("helper", "up", 10)).levels], [["down"], ["up"]]);
});

test("a choice or a feature can let an Action be used from there: act-from", () => {
  const option = {id: "gift", flags: {wildpath: {castOption: {choice: {id: "from", none: "NONE.x"}, value: "far", name: "From afar", anyAction: true,
    when: {equals: {path: "rangeType", value: "touch"}}, effects: [{type: "act-from", actsFrom: SUMMON}]}}}, system: {}};
  const actor = stands => ({items: [option], system: {pools: []}, statuses: new Set(), hasActingOrigin: asked => stands && (asked.bond === "summon")});
  const touch = {...meleeStrikeDefinition(), range: {type: "touch"}};
  const offered = (definition, stands) => (withCastOptions(definition, actor(stands)).configuration ?? []).flatMap(choice => choice.options).some(entry => entry.effects?.length);
  assert.equal(offered(touch, true), true);
  assert.equal(offered(touch, false), false, "no such creature stands there");
  assert.equal(offered(meleeStrikeDefinition(), true), false, "its range is no touch");
  const chosen = withCastOptions(touch, actor(true));
  const choice = chosen.configuration[0];
  const {configuration, ...told} = resolveActionConfiguration({definition: chosen, actorSystem: actorSystem(), choices: {[choice.id]: choice.options.find(entry => entry.effects?.length).id}});
  assert.ok(configuration, JSON.stringify([told, choice]));
  assert.deepEqual(configuration.effectiveDefinition.actsFrom, SUMMON);
  assert.deepEqual(flagIssues({castOption: {name: "From afar", effects: [{type: "act-from", actsFrom: SUMMON}]}}), []);
  assert.equal(flagIssues({castOption: {name: "From afar", effects: [{type: "act-from", actsFrom: {bond: "friend"}}]}}).length, 1);
});

test("the intent names one creature and nothing else", () => {
  const sent = actFrom => sanitizeActionIntentPayload({actorRef: "Actor.a", actionRef: "Item.b", actFrom});
  const projected = result => (result.intent ?? result.payload ?? result).actFrom;
  assert.deepEqual(projected(sent({tokenId: "helper", within: 500})), {tokenId: "helper"});
  assert.equal(projected(sent({tokenId: {id: "x"}})), undefined);
});

test("while an Action is aimed from another space the canvas shows what its user sees from there, until it is used or cancelled (live)", () => {
  const [drawn, user] = [[], {uuid: "Actor.user"}];
  const placed = id => { const token = {id}; token.object = {initializeVisionSource: () => drawn.push([id, lookingFrom(token)?.uuid ?? null])}; return token; };
  const [first, second] = [placed("first"), placed("second")];
  const endFirst = lookFrom(first, user);
  assert.equal(lookingFrom(first), user);
  assert.equal(lookingFrom(second), null);
  const endSecond = lookFrom(second, user);
  endFirst();
  assert.equal(lookingFrom(second), user, "an earlier use that ends leaves the later one's view");
  endSecond();
  assert.deepEqual(drawn, [["first", "Actor.user"], ["first", null], ["second", "Actor.user"], ["second", null]]);
  assert.equal(lookingFrom(undefined), null);
});
