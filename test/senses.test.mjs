import {test} from "node:test";
import assert from "node:assert/strict";
import {bestSenses, onGround, perceives, obscured, brightestLight} from "../module/helpers/senses.mjs";
import {applySensesToToken, registerDarknessSight, registerLimitedSenses, attackSight, applyLightToToken, ineligibleTarget} from "../module/adapters/foundry-v14-senses.mjs";
import {rollModesFromRuleElements, grantedLightsFromRuleElements, grantedSensesFromRuleElements, unseenByFromRuleElements, evaluateRuleElement} from "../module/helpers/rule-elements.mjs";
import {combineRollModes} from "../module/helpers/rolls.mjs";
import {WILDPATH} from "../module/config.mjs";

test("a creature's senses are the best range each grant gives", () => {
  assert.deepEqual(bestSenses([{sense: "darkvision", range: 60}, {sense: "darkvision", range: 120}, {sense: "truesight", range: 30},
    {sense: "smell", range: 10}]), {darkvision: 120, blindsight: 0, tremorsense: 0, truesight: 30, devilsSight: 0, seeInvisibility: 0,
    fogSight: 0, ownAreaSight: 0, etherealSight: 0, blindBeyond: 0});
  assert.equal(bestSenses([{sense: "blindBeyond", range: 60}, {sense: "blindBeyond", range: 0}, {sense: "blindBeyond", range: 30},
    {sense: "darkvision", range: 60}]).blindBeyond, 30, "the tightest limit, a zero range no limit");
});

test("blind beyond a radius: unseen past it in any light, its Blindsight perceiving within; its Token's sight capped there", async () => {
  const creature = senses => ({statuses: new Set(), system: {senses}});
  const armor = creature({blindsight: 60, blindBeyond: 60});
  assert.deepEqual([obscured(armor, {distance: 60}), obscured(armor, {distance: 65}), obscured(armor)], [false, true, false],
    "in Bright Light: within reach, beyond it, and an unknown distance");
  assert.equal(obscured(creature({blindBeyond: 30}), {distance: 20, observedLight: "dark"}), true, "a limit is not Darkvision");
  assert.equal(obscured(creature({blindBeyond: 30, tremorsense: 90}), {distance: 60}), false, "Tremorsense feels past it");
  assert.deepEqual(attackSight({attacker: armor, target: creature({}), distance: 90}),
    {seesTarget: false, seenByTarget: true, targetHidden: true, attackerHidden: false}, "Disadvantage at it, by the unseen rule");
  assert.deepEqual(attackSight({attacker: creature({}), target: armor, distance: 90}).attackerHidden, true, "Advantage on it");
  assert.equal(attackSight({attacker: armor, target: creature({}), distance: 30}).seesTarget, true);
  const token = senses => ({sight: {}, detectionModes: {}, actor: {system: {senses}}});
  const capped = token({blindsight: 60, blindBeyond: 60, darkvision: 120});
  applySensesToToken(capped);
  assert.deepEqual([capped.sight.range, capped.detectionModes.lightPerception, capped.detectionModes.blindsight],
    [60, {enabled: true, range: 60}, {enabled: true, range: 60}]);
  const sighted = token({truesight: 120, seeInvisibility: 90, tremorsense: 90, blindBeyond: 60});
  applySensesToToken(sighted);
  assert.deepEqual(["seeAll", "seeInvisibility", "feelTremor"].map(id => sighted.detectionModes[id].range), [60, 60, 90],
    "Truesight and See Invisibility stop at the limit, Tremorsense does not");
  const plain = token({darkvision: 60});
  applySensesToToken(plain);
  assert.equal(plain.detectionModes.lightPerception, undefined, "no limit: Foundry's unlimited light perception");
});

test("Devil's Sight and Truesight see in the dark and through magical Darkness: sight range, and the highest priority", () => {
  const token = senses => ({sight: {}, detectionModes: {}, actor: {system: {senses}}});
  const sees = token({darkvision: 60, devilsSight: 120});
  applySensesToToken(sees);
  assert.deepEqual(sees.sight, {range: 120, visionMode: "darkvision"});
  const config = {Token: {objectClass: class { _getVisionSourceData() { return {radius: 1}; } }}};
  registerDarknessSight(config);
  const source = senses => Object.assign(new config.Token.objectClass(), {document: {actor: {system: {senses}}}})._getVisionSourceData();
  assert.deepEqual([source({devilsSight: 120}).priority, source({truesight: 30}).priority, source({darkvision: 60}).priority],
    [Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER, undefined], "Darkvision alone is blinded by magical Darkness");
});

test("a Token never drawn (no mesh) ignores a special status change; a drawn one applies it (live QA round 1)", () => {
  const applied = [];
  const config = {Token: {objectClass: class { _getVisionSourceData() { return {}; } _onApplyStatusEffect(id, active) { applied.push([id, active]); } }}};
  registerDarknessSight(config);
  const phantom = new config.Token.objectClass();
  phantom._onApplyStatusEffect("invisible", false);
  assert.deepEqual(applied, [], "core would set the Invisible filter on its missing mesh");
  const drawn = Object.assign(new config.Token.objectClass(), {mesh: {}});
  drawn._onApplyStatusEffect("invisible", true);
  assert.deepEqual(applied, [["invisible", true]]);
});

test("perceiving despite Blinded and Invisible: Blindsight, Truesight and Tremorsense within range", () => {
  const creature = (statuses=[], senses={}) => ({statuses: new Set(statuses), system: {senses}});
  assert.equal(perceives(creature(), creature()), true);
  assert.equal(perceives(creature(), creature(["invisible"])), false);
  assert.equal(perceives(creature([], {truesight: 30}), creature(["invisible"]), {distance: 30}), true);
  assert.equal(perceives(creature([], {truesight: 30}), creature(["invisible"]), {distance: 35}), false, "out of range");
  assert.equal(perceives(creature(["blinded"], {truesight: 120}), creature()), false, "Truesight is sight");
  assert.equal(perceives(creature(["blinded"], {blindsight: 10}), creature(["invisible"]), {distance: 10}), true);
  assert.equal(perceives(creature(["blinded"], {tremorsense: 60}), creature(), {distance: 20, grounded: false}), false, "a flier");
  assert.equal(perceives(creature([], {seeInvisibility: 5280}), creature(["invisible"]), {distance: 60}), true, "See Invisibility");
  assert.equal(perceives(creature(["blinded"], {seeInvisibility: 5280}), creature(["invisible"]), {distance: 60}), false, "and it is sight");
  const token = {sight: {}, detectionModes: {}, actor: {system: {senses: {seeInvisibility: 5280}}}};
  applySensesToToken(token);
  assert.deepEqual([token.sight.visionMode, token.detectionModes.seeInvisibility], ["basic", {enabled: true, range: 5280}]);
  assert.equal(onGround({elevation: 20, level: "l", parent: {levels: {get: () => ({elevation: {bottom: 0}})}}}), false);
});

test("a creature on the Ethereal Plane is seen only from there or by a sense that sees into it; it sees out", () => {
  const creature = (statuses=[], senses={}) => ({statuses: new Set(statuses), system: {senses}});
  const ghost = creature(["ethereal"]);
  const sees = (attacker, target, distance=30) => attackSight({attacker, target, distance}).seesTarget;
  assert.deepEqual([sees(creature(), ghost), sees(ghost, creature()), sees(creature(["ethereal"]), ghost)], [false, true, true]);
  assert.deepEqual([sees(creature([], {etherealSight: 60}), ghost, 60), sees(creature([], {etherealSight: 60}), ghost, 65)], [true, false]);
  assert.deepEqual([sees(creature([], {truesight: 60}), ghost), sees(creature([], {seeInvisibility: 60}), ghost), sees(creature([], {blindsight: 60}), ghost)],
    [true, true, false]);
  assert.equal(attackSight({attacker: ghost, target: creature(), distance: 30}).seenByTarget, false);
});

test("a homebrew plane hides its creatures only when its status says which senses see into it", t => {
  t.after(() => { delete WILDPATH.CONDITIONS.shadowed; });
  const at = {statuses: new Set(["shadowed"]), system: {senses: {}}};
  WILDPATH.CONDITIONS.shadowed = {plane: "shadow"};
  assert.equal(attackSight({attacker: {statuses: new Set(), system: {senses: {}}}, target: at, distance: 5}).seesTarget, true);
  WILDPATH.CONDITIONS.shadowed.seenBy = [];
  assert.equal(attackSight({attacker: {statuses: new Set(), system: {senses: {}}}, target: at, distance: 5}).seesTarget, false);
});

test("a Token on the Ethereal Plane is drawn for the GM, its owners and those who see into it, with Token vision or without", t => {
  const {game, canvas} = globalThis;
  t.after(() => Object.assign(globalThis, {game, canvas}));
  const config = {Token: {objectClass: class { get isVisible() { return true; } _getVisionSourceData() { return {}; } }}};
  registerDarknessSight(config);
  const parent = {grid: {distance: 5, size: 100, type: 1}};
  const token = (id, x, {statuses=[], senses={}, isOwner=false}={}) => Object.assign(new config.Token.objectClass(), {center: {x, y: 0},
    document: {id, x, y: 0, width: 1, height: 1, elevation: 0, parent, isOwner, actor: {uuid: `Actor.${id}`, statuses: new Set(statuses), system: {senses}}}});
  const ghost = token("ghost", 200, {statuses: ["ethereal"]});
  const shown = (viewers, {isGM=false, tokenVision=false, reaches=true}={}) => {
    globalThis.game = {user: {isGM}};
    globalThis.canvas = {visibility: {tokenVision}, tokens: {placeables: [ghost, ...viewers]},
      effects: {visionSources: viewers.map(object => ({active: true, object, los: {contains: () => reaches}}))}};
    return ghost.isVisible;
  };
  const plain = token("hero", 0, {isOwner: true});
  const seer = token("seer", 0, {isOwner: true, senses: {etherealSight: 60}});
  for ( const tokenVision of [false, true] ) {
    assert.deepEqual([shown([plain], {tokenVision}), shown([plain, seer], {tokenVision}), shown([], {tokenVision}), shown([plain], {tokenVision, isGM: true})],
      [false, true, false, true], `Token vision ${tokenVision}`);
  }
  assert.equal(shown([plain, seer], {tokenVision: true, reaches: false}), false, "a wall between it and the one that sees there");
  assert.equal(shown([token("other", 0, {statuses: ["ethereal"], isOwner: true})]), true, "from the same plane");
  ghost.document.isOwner = true;
  assert.equal(shown([plain]), true, "its owner");
});

test("the turn order leaves out a creature on a plane none of the user's own creatures sees into", async t => {
  const {game} = globalThis;
  t.after(() => { globalThis.game = game; });
  const {planeHidesFromUser} = await import("../module/adapters/foundry-v14-senses.mjs");
  const token = (id, {statuses=[], senses={}, isOwner=false}={}) => ({id, x: 0, y: 0, width: 1, height: 1, elevation: 0,
    actor: {uuid: `Actor.${id}`, isOwner, hasPlayerOwner: isOwner, statuses: new Set(statuses), system: {senses}}});
  const ghost = token("ghost", {statuses: ["ethereal"]});
  const hidden = (others, {isGM=false, of=ghost}={}) => {
    globalThis.game = {user: {isGM}};
    const parent = {grid: {distance: 5, size: 100, type: 1}, tokens: [ghost, ...others]};
    for ( const entry of parent.tokens ) entry.parent = parent;
    return planeHidesFromUser(of);
  };
  const seer = isOwner => token("seer", {senses: {etherealSight: 60}, isOwner});
  assert.deepEqual([hidden([token("hero", {isOwner: true})]), hidden([seer(true)]), hidden([seer(false)]), hidden([])], [true, false, true, true],
    "another player's creature seeing it is not this one's");
  assert.equal(hidden([], {isGM: true}), false);
  assert.equal(hidden([], {of: token("goblin")}), false, "a creature here");
  // Judged for another user, on the GM's client.
  const other = {id: "ann"};
  const theirs = {...token("seer", {senses: {etherealSight: 60}}), id: "theirs"};
  theirs.actor.testUserPermission = user => user === other;
  globalThis.game = {user: {isGM: true}};
  for ( const [tokens, expected] of [[[ghost], true], [[ghost, theirs], false]] ) {
    for ( const entry of tokens ) entry.parent = {grid: {distance: 5, size: 100, type: 1}, tokens};
    assert.equal(planeHidesFromUser(ghost, other), expected);
  }
  assert.equal(planeHidesFromUser(null), false, "a combatant with no Token");
  assert.equal(hidden([], {of: Object.assign(token("own", {statuses: ["ethereal"], isOwner: true}), {parent: {tokens: []}})}), false, "its owner");
});

test("Invisible and Blinded give their roll modes only while the other creature can't perceive them", () => {
  const modes = (condition, domains, attack) => combineRollModes(rollModesFromRuleElements([{ruleElements: WILDPATH.CONDITIONS[condition].ruleElements}],
    {domains, context: {attack}}));
  assert.equal(modes("invisible", ["attacked"], {}), "disadvantage", "attacking an Invisible creature");
  assert.equal(modes("invisible", ["attacked"], {seesTarget: true}), "normal", "with Truesight in range");
  assert.equal(modes("invisible", ["attack"], {seenByTarget: true}), "normal", "its target sees it");
  assert.equal(modes("blinded", ["attack"], {seesTarget: true}), "normal", "Blindsight");
  assert.equal(modes("blinded", ["attacked"], {}), "advantage");
});

test("light its creature's grants shed: the brightest, on its Token unless the Token's own is brighter", async () => {
  const torch = {schemaVersion: 1, id: "light", type: "GrantLight", data: {bright: 20, dim: 40}};
  const bullseye = {schemaVersion: 1, id: "cone", type: "GrantLight", data: {bright: 60, dim: 120, angle: 60}};
  const lights = grantedLightsFromRuleElements([{ruleElements: [torch]}, {ruleElements: [bullseye]}]);
  assert.deepEqual(lights.map(({source: _source, ...light}) => light), [{bright: 20, dim: 40}, {bright: 60, dim: 120, angle: 60}]);
  assert.deepEqual(brightestLight(lights), {bright: 60, dim: 120, angle: 60});
  assert.equal(brightestLight([]), null);
  const token = light => ({light: {bright: 0, dim: 0, angle: 360}, actor: {system: {light}}});
  const lit = token({bright: 20, dim: 40});
  applyLightToToken(lit);
  assert.deepEqual(lit.light, {bright: 20, dim: 40, angle: 360});
  const lantern = {light: {bright: 30, dim: 60}, actor: {system: {light: {bright: 20, dim: 40}}}};
  applyLightToToken(lantern);
  assert.deepEqual(lantern.light, {bright: 30, dim: 60}, "its own is brighter");
});

test("targeting.eligible reads a creature's Speeds as its rules grant them, a restrained flier's too", async () => {
  const token = grants => ({id: "t", actor: {statuses: new Set(["restrained"]), getGrantedMovement: () => grants,
    system: {speeds: {walk: 0, fly: 0}, resources: {movement: {max: 30}}}}});
  const has = mode => ({atLeast: {path: `speeds.${mode}`, value: 1}});
  const bird = token([{mode: "fly", distance: 60}]);
  assert.deepEqual([has("fly"), has("swim"), has("burrow"), has("walk")].map(predicate => ineligibleTarget(predicate, bird, null)), [false, true, true, false]);
  assert.deepEqual([ineligibleTarget(has("fly"), token([]), null), ineligibleTarget({not: has("fly")}, token([]), null)], [true, false], "\"that can't fly\"");
  assert.equal(ineligibleTarget(has("fly"), {id: "o"}, null), true, "a Token without an Actor has none");
});

test("targeting.eligible reads what a creature wears and carries", async () => {
  const carrying = (...items) => ({id: "t", actor: {statuses: new Set(), items, system: {}}});
  const ring = {type: "gear", system: {active: true}, flags: {wildpath: {source: {identifier: "ember-ring"}}}};
  const worn = {itemCount: {items: ["ember-ring"], atLeast: 1}};
  assert.deepEqual([ineligibleTarget(worn, carrying(ring), null), ineligibleTarget(worn, carrying(), null)], [false, true]);
  assert.deepEqual([ineligibleTarget({wearing: {metal: true}}, carrying(), null), ineligibleTarget({wearing: {metal: true}}, {id: "o"}, null)], [true, true]);
});

test("GrantSense extend gives a sense, or lengthens the one its creature has; two both count; beside `add` it is refused", async () => {
  const extend = {sense: "darkvision", range: 60, extend: true};
  assert.deepEqual([bestSenses([extend]).darkvision, bestSenses([extend, {sense: "darkvision", range: 60}]).darkvision,
    bestSenses([extend, {sense: "truesight", range: 10}]).truesight], [60, 120, 10]);
  const rule = data => evaluateRuleElement({schemaVersion: 1, id: "lens", type: "GrantSense", data});
  assert.equal(rule(extend).contributions.senses[0].extend, true);
  assert.deepEqual([rule({...extend, add: true}).ok, rule({...extend, extend: "yes"}).ok, rule({...extend, sense: "blindBeyond"}).ok], [false, false, false]);
});

test("GrantSense add lengthens a sense its creature has from elsewhere, and gives nothing without it", async () => {
  const add = (sense, range) => ({sense, range, add: true});
  assert.deepEqual([bestSenses([add("darkvision", 60), {sense: "darkvision", range: 60}, add("darkvision", 30)]).darkvision,
    bestSenses([add("darkvision", 60)]).darkvision, bestSenses([{sense: "truesight", range: 10}, add("darkvision", 60)]).truesight], [150, 0, 10]);
  const rule = data => evaluateRuleElement({schemaVersion: 1, id: "lens", type: "GrantSense", data});
  assert.deepEqual(rule(add("darkvision", 60)).contributions.senses.map(({sense, range, add}) => ({sense, range, add})), [add("darkvision", 60)]);
  assert.equal("add" in rule({sense: "darkvision", range: 60}).contributions.senses[0], false);
  assert.deepEqual([rule({...add("darkvision", 60), add: "yes"}).ok, rule(add("blindBeyond", 60)).ok], [false, false]);
});

test("a sense of some creatures alone notices those, in the rules and as a detection mode of its own, and no others", () => {
  const damaged = {equals: {path: "damaged", value: true}};
  const hunter = {statuses: new Set(["blinded"]), system: {senses: {}, limitedSenses: [{sense: "blindsight", range: 60, of: damaged}]}};
  const prey = value => ({statuses: new Set(["invisible"]), system: {senses: {}, resources: {health: {value, max: 10}}}});
  assert.deepEqual([perceives(hunter, prey(4), {distance: 60}), perceives(hunter, prey(4), {distance: 65}), perceives(hunter, prey(10), {distance: 5})], [true, false, false]);
  assert.deepEqual([4, 10].map(value => obscured(hunter, {distance: 30, observedLight: "dark", observed: prey(value)})), [false, true]);
  const token = {sight: {}, detectionModes: {}, actor: hunter};
  applySensesToToken(token);
  assert.deepEqual([token.detectionModes.blindsightOf, token.detectionModes.blindsight], [{enabled: true, range: 60}, undefined]);
  class Mode {
    constructor(data) { Object.assign(this, data); }
    testVisibility(_source, mode) { return mode.range; }
  }
  const config = {Canvas: {detectionModes: {blindsight: new Mode({label: "sense", type: 3, walls: true, angle: false})}}};
  registerLimitedSenses(config);
  const limited = config.Canvas.detectionModes.blindsightOf;
  assert.deepEqual([limited.id, limited.type, limited.walls], ["blindsightOf", 3, true]);
  const shows = value => limited.testVisibility({object: {document: {actor: hunter}}}, token.detectionModes.blindsightOf, {object: {document: {actor: prey(value)}}});
  assert.deepEqual([shows(4), shows(10)], [60, false]);
  const rule = data => ({ruleElements: [{schemaVersion: 1, id: "scent", type: "GrantSense", data}]});
  const [grant] = grantedSensesFromRuleElements([rule({sense: "blindsight", range: 60, of: damaged})]);
  assert.deepEqual([grant.of, bestSenses([grant]).blindsight], [damaged, 0], "never a sense of everyone");
});

test("a creature unseen by one other alone is hidden from it as if Invisible, and from nobody else", () => {
  const by = {equals: {path: "fromSource.lost-track", value: true}};
  const [unseenBy] = unseenByFromRuleElements([{ruleElements: [{schemaVersion: 1, id: "slip", type: "Unseen", data: {by}}]}]);
  const rogue = {id: "rogue", uuid: "Actor.rogue", statuses: new Set(), items: [], system: {senses: {}, unseenBy: [unseenBy]}};
  const guard = (senses, from) => ({uuid: "Actor.guard", statuses: new Set(from ? ["lost-track"] : []), system: {senses},
    effects: from ? [{id: "e", statuses: new Set(["lost-track"]), flags: {wildpath: {conditionEffect: {sourceRef: from}}}}] : []});
  const sight = attacker => { const {seesTarget, targetHidden, seenByTarget} = attackSight({attacker, target: rogue, distance: 30}); return [seesTarget, targetHidden, seenByTarget]; };
  assert.deepEqual(sight(guard({}, "Actor.rogue")), [false, true, true]);
  assert.deepEqual([sight(guard({}, null)), sight(guard({}, "Actor.other"))], [[true, false, true], [true, false, true]]);
  assert.deepEqual(["truesight", "seeInvisibility", "blindsight", "darkvision"].map(sense => sight(guard({[sense]: 60}, "Actor.rogue"))[0]), [true, true, true, false]);
  assert.equal(attackSight({attacker: rogue, target: guard({}, "Actor.rogue"), distance: 30}).attackerHidden, true, "its attacks on it have Advantage");
});

test("a creature unseen by one other alone is not drawn for that one's player only, and any creature's change draws it again", async t => {
  const {game, canvas, TokenDocument} = globalThis;
  t.after(() => Object.assign(globalThis, {game, canvas, TokenDocument}));
  const config = {Token: {objectClass: class { get isVisible() { return true; } _getVisionSourceData() { return {}; } }}};
  registerDarknessSight(config);
  const parent = {grid: {distance: 5, size: 100, type: 1}};
  const token = (id, x, {unseenBy, marked=false, isOwner=false}={}) => Object.assign(new config.Token.objectClass(), {center: {x, y: 0},
    document: {id, x, y: 0, width: 1, height: 1, elevation: 0, parent, isOwner, actor: {uuid: `Actor.${id}`, statuses: new Set(), items: [], system: {senses: {}, unseenBy},
      effects: marked ? [{id: "e", statuses: new Set(["lost-track"]), flags: {wildpath: {conditionEffect: {sourceRef: "Actor.rogue"}}}}] : []}}});
  const rogue = token("rogue", 200, {unseenBy: [{equals: {path: "fromSource.lost-track", value: true}}]});
  const shown = viewers => {
    globalThis.game = {user: {isGM: false}};
    globalThis.canvas = {visibility: {tokenVision: false}, tokens: {placeables: [rogue, ...viewers]}};
    return rogue.isVisible;
  };
  const marked = token("marked", 0, {isOwner: true, marked: true}), plain = token("plain", 0, {isOwner: true});
  assert.deepEqual([shown([marked]), shown([plain]), shown([marked, plain]), shown([])], [false, true, true, true]);

  globalThis.TokenDocument = class { _prepareDetectionModes() {} _onRelatedUpdate() {} };
  const {default: WildPathTokenDocument} = await import("../module/documents/token.mjs");
  const drawn = [];
  globalThis.canvas = {perception: {update: flags => drawn.push(flags)}};
  const changed = others => {
    const document = Object.assign(new WildPathTokenDocument(), {actor: marked.document.actor, object: {}, sight: {}, detectionModes: {}, parent: {tokens: others}});
    document._prepareDetectionModes();
    document._onRelatedUpdate();
    return drawn.splice(0);
  };
  assert.deepEqual([changed([plain.document]), changed([rogue.document])], [[], [{refreshVision: true}]]);
});
