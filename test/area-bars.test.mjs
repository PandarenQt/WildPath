import {test} from "node:test";
import assert from "node:assert/strict";
import {areaBarPolicy, areaBarsLanding, areaBarsReach, barredCrossing, createFoundryPersistentAreas, persistentAreaRegionData,
  pressedAreas} from "../module/adapters/foundry-v14-persistent-areas.mjs";
import {validateActionDefinition} from "../module/helpers/action-definitions.mjs";
import {resolveActionConfiguration} from "../module/helpers/action-configuration.mjs";
import {evaluateMovementPath} from "../module/helpers/movement-paths.mjs";
import {movementMessage} from "../module/helpers/refusal-messages.mjs";
import {createFoundryReactionProvider} from "../module/adapters/foundry-v14-reaction-provider.mjs";
import {evaluatePredicate} from "../module/helpers/predicates.mjs";

const UNDEAD = {oneOf: {path: "actor.system.details.type", values: ["undead"]}};

/**
 * A 100-px, 5-ft square Scene with one lasting area over squares 3 and 4 of row 0 (or an emanation around the caster), a
 * caster at square 8 and a mover at square 0. `bars` and the rest are the area's persistence; `area` its other flag keys.
 */
function world({bars={}, affects=null, area={}, mover={}, caster={}}={}) {
  const tokens = Object.assign([], {get(id) { return this.find(token => token.id === id); }});
  const scene = {id: "scene", grid: {type: 1, size: 100, distance: 5}, dimensions: {size: 100, distance: 5}, tokens, regions: []};
  const token = (id, x, {disposition=1, type="humanoid", statuses=[], elevation=0}={}) => ({id, uuid: `Token.${id}`, x: x * 100, y: 0,
    width: 1, height: 1, depth: 1, elevation, disposition, parent: scene,
    actor: {uuid: `Actor.${id}`, statuses: new Set(statuses), system: {traits: {size: "medium"}, details: {type}}}});
  tokens.push(token("caster", 8, caster), token("mover", 0, {disposition: -1, ...mover}));
  const flag = {schemaVersion: 1, label: "Ward", topology: "square", fields: [{x: 3, y: 0}, {x: 4, y: 0}], shape: "radial", size: 5,
    attached: false, band: {bottom: null, top: null}, sourceTokenId: "caster", sourceActorRef: "Actor.caster",
    persistence: {oncePerTurn: true, concentration: false, duration: null, triggers: [], ...(affects ? {affects} : {}),
      ...(bars ? {bars} : {})}, ...area};
  scene.regions.push({id: "ward", flags: {wildpath: {area: flag}}});
  return {scene, flag, mover: tokens[1], caster: tokens[0]};
}

/** A voluntary walk along row 0 through the squares `xs`, judged by `policy`: whether it is allowed, and its first refusal. */
function walk(policy, xs) {
  const result = evaluateMovementPath({anchors: xs.map(x => ({x, y: 0}))}, {gridDistance: 5, transitionPolicy: policy});
  return {ok: result.valid, code: result.failures[0]?.code ?? null, reason: result.failures[0]?.reason ?? null};
}

test("a lasting area's bars are validated: who a predicate, moves voluntary, forced or teleport, way in, out or both; an emanation may bar", () => {
  const reasons = (bars, shape="radial") => {
    const result = validateActionDefinition({schemaVersion: 1, id: "action:ward", label: "Ward", costs: {allOf: []},
      targeting: {type: "area"}, area: {shape, size: {value: 10, unit: "ft"}, persistence: {bars}}});
    return (result.errors ?? []).map(entry => entry.path);
  };
  assert.deepEqual(reasons({}), [], "every creature, walking in");
  assert.deepEqual(reasons({who: UNDEAD, moves: ["voluntary"], way: "both"}), []);
  assert.deepEqual(reasons({moves: ["voluntary", "forced", "teleport"]}), []);
  assert.deepEqual(reasons({way: "out"}, "emanation"), [], "an emanation may bar, unlike blocks");
  assert.deepEqual(reasons({who: {oneOf: "undead"}}), ["area.persistence.bars.who"], "a malformed predicate");
  assert.deepEqual([reasons({moves: []}), reasons({moves: ["fly"]}), reasons({moves: "voluntary"})],
    [["area.persistence.bars.moves"], ["area.persistence.bars.moves"], ["area.persistence.bars.moves"]]);
  assert.deepEqual(reasons({way: "up"}), ["area.persistence.bars.way"]);
  assert.deepEqual(reasons(["voluntary"]), ["area.persistence.bars"], "an object");
});

test("a lasting area's Region flag keeps its bars; one without has none", () => {
  const sourceToken = {id: "caster", actor: {uuid: "Actor.caster"}, parent: {grid: {size: 100, distance: 5}}};
  const placement = bars => ({footprint: {topology: "square", fields: []}, definition: {id: "action:ward", label: "Ward",
    area: {shape: "radial", size: {value: 10}, persistence: {...(bars ? {bars} : {})}}}});
  const bars = {who: UNDEAD, way: "both"};
  const data = persistentAreaRegionData({placement: placement(bars), sourceToken, combat: null});
  assert.deepEqual(data.flags.wildpath.area.persistence.bars, bars);
  assert.notEqual(data.flags.wildpath.area.persistence.bars, bars, "a copy, not the definition's own object");
  assert.equal("bars" in persistentAreaRegionData({placement: placement(null), sourceToken, combat: null}).flags.wildpath.area.persistence,
    false, "an older or bar-free area bars nothing");
});

test("a lasting area without its own band keeps its cast's height as its band (a Cylinder, a whirlpool)", () => {
  const sourceToken = {id: "caster", actor: {uuid: "Actor.caster"}, parent: {grid: {size: 100, distance: 5}}};
  const band = (area, persistence = {}) => persistentAreaRegionData({sourceToken, combat: null, placement: {footprint: {topology: "square",
    fields: []}, definition: {id: "action:area", area: {size: {value: 20}, ...area, persistence}}}}).flags.wildpath.area.band;
  assert.deepEqual(band({shape: "radial", height: {value: 40}}), {bottom: 0, top: 40}, "a Cylinder");
  assert.deepEqual(band({shape: "radial", height: {value: -25}}), {bottom: -25, top: 0}, "a whirlpool");
  assert.deepEqual(band({shape: "radial", height: {value: 0}}, {elevation: {bottom: 0, top: 5}}), {bottom: 0, top: 5}, "its own band wins");
  assert.deepEqual([band({shape: "radial"}), band({shape: "cube"})], Array(2).fill({bottom: null, top: 20}), "a Sphere and a Cube: their size up");
  assert.deepEqual([band({shape: "cube"}, {elevation: {}}), band({shape: "line"})], Array(2).fill({bottom: null, top: null}), "open where it says so; a line");
  sourceToken.elevation = 30;
  assert.deepEqual(band({shape: "radial"}), {bottom: null, top: 50}, "never lower than where its caster is, who may stand on a roof");
  assert.deepEqual(band({shape: "emanation", height: {value: 40}}), {bottom: null, top: null}, "an emanation goes with its creature");
});

test("a barred creature can't willingly step into the area; within it, beside it and unbarred creatures move freely", () => {
  const refused = walk(areaBarPolicy(world().mover), [0, 1, 2, 3]);
  assert.deepEqual([refused.ok, refused.code, refused.reason], [false, "AREA_BARRED", "Ward bars it from entering."]);
  assert.equal(movementMessage(refused, {i18n: {localize: key => `loc:${key}`}}), "loc:WILDPATH.REFUSAL.AreaBarred",
    "the player is told in words");
  assert.equal(walk(areaBarPolicy(world().mover), [0, 1, 2]).ok, true, "up to its edge");
  assert.equal(walk(areaBarPolicy(world().mover), [3, 4]).ok, true, "a step within it (already inside)");
  assert.equal(walk(areaBarPolicy(world().mover), [4, 5]).ok, true, "and out of it, by default");
  assert.equal(walk(areaBarPolicy(world({bars: {who: UNDEAD}}).mover), [0, 1, 2, 3]).ok, true, "who leaves a goblin out");
  assert.equal(walk(areaBarPolicy(world({bars: {who: UNDEAD}, mover: {type: "undead"}}).mover), [2, 3]).ok, false, "and holds a skeleton");
  assert.equal(walk(areaBarPolicy(world({affects: "enemies", mover: {disposition: 1}}).mover), [2, 3]).ok, true,
    "a creature its affects spares (the caster's ally)");
  assert.equal(walk(areaBarPolicy(world({affects: "enemies"}).mover), [2, 3]).ok, false, "but not a foe");
  assert.equal(walk(areaBarPolicy(world({mover: {statuses: ["ethereal"]}}).mover), [2, 3]).ok, true, "one on another plane");
  assert.equal(walk(areaBarPolicy(world({area: {pending: true}}).mover), [2, 3]).ok, true, "an opening not yet confirmed");
  assert.equal(areaBarPolicy(world({bars: null}).mover), null, "no area on the Scene bars");
});

test("a creature its rules leave untouched by the area's Action (Antimagic Field's Unaffected by spells) is not barred", () => {
  const spellProof = actor => { actor.unaffectingRule = definition => (definition.tags.includes("spell") ? {id: "antimagic"} : null); };
  const {mover} = world({area: {tags: ["spell", "spell:leveled"]}});
  spellProof(mover.actor);
  assert.equal(walk(areaBarPolicy(mover), [2, 3]).ok, true, "a spell's ward lets it by");
  const plain = world({area: {tags: ["fortification"]}}).mover;
  spellProof(plain.actor);
  assert.equal(walk(areaBarPolicy(plain), [2, 3]).ok, false, "a ward that is no spell still bars it");
  const {caster} = world({bars: {way: "out"}, area: {tags: ["spell"]}});
  spellProof(caster.actor);
  caster.x = 300;
  assert.equal(walk(areaBarPolicy(caster), [3, 2]).ok, false, "its caster's own rules are excepted, as for its triggers");
  const sourceToken = {id: "caster", actor: {uuid: "Actor.caster"}, parent: {grid: {size: 100, distance: 5}}};
  const flag = bars => persistentAreaRegionData({sourceToken, combat: null, placement: {footprint: {topology: "square", fields: []},
    definition: {id: "action:ward", label: "Ward", tags: ["spell"], metadata: {spellLevel: 2},
      area: {shape: "radial", size: {value: 10}, persistence: {...(bars ? {bars} : {})}}}}}).flags.wildpath.area;
  assert.deepEqual(flag({}).tags, ["spell", "spell:leveled", "id:action:ward"], "the flag keeps the tags Unaffected tests");
  assert.equal("tags" in flag(null), false, "only an area that bars");
});

test("way out keeps a barred creature in, way both either way; forced moves are not voluntary", () => {
  const out = world({bars: {way: "out"}}).mover;
  assert.equal(walk(areaBarPolicy(out), [2, 3]).ok, true, "in");
  assert.deepEqual(walk(areaBarPolicy(out), [4, 5]).reason, "Ward bars it from leaving.");
  assert.equal(movementMessage({reason: "This creature is still resolving another Action."}, {i18n: {localize: key => key}}), "WILDPATH.REFUSAL.StillResolving");
  assert.equal(movementMessage({reason: "Ward bars it from leaving."}, {i18n: {localize: key => key}}), "WILDPATH.REFUSAL.AreaBarredOut");
  const both = world({bars: {way: "both"}}).mover;
  assert.deepEqual([walk(areaBarPolicy(both), [2, 3]).ok, walk(areaBarPolicy(both), [4, 5]).ok, walk(areaBarPolicy(both), [3, 4]).ok],
    [false, false, true]);
  const {flag, mover} = world();
  const step = {from: [{x: 2, y: 0}], to: [{x: 3, y: 0}], feet: [0, 0]};
  assert.deepEqual([barredCrossing(flag, mover, step, "voluntary"), barredCrossing(flag, mover, step, "forced")], ["in", null]);
});

test("areaBarsLanding: a teleport's landing across the edge of an area barring teleports, judged from where the creature stands", () => {
  const into = {x: 300, y: 0};
  assert.deepEqual(areaBarsLanding(world({bars: {moves: ["teleport"]}}).mover, into, "teleport"), {label: "Ward", way: "in"});
  assert.equal(areaBarsLanding(world().mover, into, "teleport"), null, "an area barring voluntary moves only");
  assert.equal(areaBarsLanding(world({bars: {moves: ["teleport"]}}).mover, into, "forced"), null, "another kind of move");
  const inside = world({bars: {moves: ["teleport"], way: "both"}}).mover;
  inside.x = 300;
  assert.equal(areaBarsLanding(inside, {x: 400, y: 0}, "teleport"), null, "inside to inside");
  assert.deepEqual(areaBarsLanding(inside, {x: 700, y: 0}, "teleport"), {label: "Ward", way: "out"}, "out, with way both");
  assert.equal(areaBarsLanding(inside, {x: 700, y: 0}, "teleport", {from: {x: 600, y: 0}}), null, "from outside it (a step's own start)");
  const banded = world({bars: {moves: ["teleport"]}, area: {band: {bottom: 0, top: 10}}}).mover;
  assert.equal(areaBarsLanding(banded, {...into, elevation: 30}, "teleport"), null, "above its band");
  assert.equal(areaBarsLanding(world({bars: null}).mover, into, "teleport"), null, "no area on the Scene bars");
});

test("an area around a creature reaches its size above and below it, wherever it is; its Region too, and one left standing keeps that", () => {
  // Around the caster at square 8, 10 feet: squares 6 and 7 on the near side.
  const around = (caster, mover, area={}) => world({caster: {elevation: caster}, mover: {elevation: mover},
    area: {attached: true, shape: "emanation", size: 10, ...area}});
  const enters = (...at) => walk(areaBarPolicy(around(...at).mover), [4, 5, 6]).ok;
  assert.deepEqual([enters(0, 0), enters(0, 15), enters(0, 20), enters(0, 60)], [false, false, true, true], "its caster on the ground");
  assert.deepEqual([enters(60, 60), enters(60, 0), enters(60, 50)], [false, true, false], "its caster in the air");
  assert.equal(enters(0, 60, {band: {bottom: 0, top: 100}}), false, "a band of its own wins");
  const {caster} = around(30, 0);
  const data = persistence => persistentAreaRegionData({sourceToken: caster, combat: null, placement: {footprint: {topology: "square", fields: []},
    definition: {id: "action:area", area: {shape: "emanation", size: {value: 10}, persistence}}}});
  assert.deepEqual([data({}).elevation, data({}).flags.wildpath.area.band], [{bottom: 20, top: 45}, {bottom: null, top: null}], "Foundry moves the Region's heights along");
  assert.deepEqual([data({fixed: true}).elevation, data({fixed: true}).flags.wildpath.area.band], Array(2).fill({bottom: 20, top: 45}), "one that stays where it was made");
});

test("an area's band bars only a creature at its height; the destination's elevation counts on the last step", () => {
  const {mover} = world({area: {band: {bottom: 0, top: 10}}});
  assert.equal(walk(areaBarPolicy(mover), [2, 3]).ok, false, "on the ground");
  assert.equal(walk(areaBarPolicy(mover, {elevation: 30}), [2, 3]).ok, true, "flying in above it");
  mover.elevation = 30;
  assert.equal(walk(areaBarPolicy(mover), [2, 3]).ok, true, "a flier over it");
  assert.equal(walk(areaBarPolicy(mover, {elevation: 0}), [1, 2, 3]).ok, false, "landing in it");
});

test("an emanation's bars move with its caster, which never crosses its own edge", () => {
  const {mover, caster} = world({area: {attached: true, fields: [], shape: "emanation", size: 5}});
  caster.x = 300;
  assert.equal(walk(areaBarPolicy(mover), [0, 1, 2]).ok, false, "the square beside the caster is in it");
  assert.equal(walk(areaBarPolicy(caster), [3, 4, 5]).ok, true, "its caster carries it");
});

test("bars pressed is \"ends\", only on an area that surrounds a creature or object", () => {
  const reasons = (bars, shape="emanation", persistence={}) => (validateActionDefinition({schemaVersion: 1, id: "action:shell",
    label: "Shell", costs: {allOf: []}, targeting: {type: "area"}, area: {shape, size: {value: 10, unit: "ft"},
      persistence: {bars, ...persistence}}}).errors ?? []).map(entry => entry.path);
  assert.deepEqual(reasons({way: "both", pressed: "ends"}), [], "an emanation");
  assert.deepEqual(reasons({pressed: "ends"}, "radial", {onObject: "object"}), [], "an area cast on an object");
  assert.deepEqual(reasons({pressed: "breaks"}), ["area.persistence.bars.pressed"]);
  assert.deepEqual(reasons({pressed: "ends"}, "radial"), ["area.persistence.bars.pressed"], "a placed area moves with no one");
});

/** The world's ward as a `size`-ft emanation pressed: "ends" around the caster at square `at`, the goblin (mover) at square 0. */
function shell({bars={}, at=2, size=5, ...rest}={}) {
  const made = world({bars: {pressed: "ends", ...bars}, area: {attached: true, fields: [], shape: "emanation", size}, ...rest});
  made.caster.x = at * 100;
  const step = to => ({previous: {x: made.caster.x, y: 0}, position: {x: to * 100, y: 0}});
  return {...made, pressed: to => pressedAreas(made.caster, step(to)).map(region => region.id)};
}

test("pressedAreas: the caster's step that carries its pressed emanation's edge across a creature it bars", () => {
  assert.deepEqual(shell().pressed(1), ["ward"], "the edge comes over the goblin: it would be inside");
  assert.deepEqual(shell().pressed(3), [], "a step away from it");
  assert.deepEqual(shell({bars: {pressed: null}}).pressed(1), [], "without pressed the edge just passes over");
  assert.deepEqual(shell({bars: {who: UNDEAD}}).pressed(1), [], "a creature who leaves out (a goblin, not undead)");
  assert.deepEqual(shell({bars: {who: UNDEAD}, mover: {type: "undead"}}).pressed(1), ["ward"], "and one it holds");
  assert.deepEqual(shell({affects: "enemies", mover: {disposition: 1}}).pressed(1), [], "an ally its affects spares");
  assert.deepEqual(shell({bars: {moves: ["teleport"]}}).pressed(1), ["ward"], "its moves aside: the creature does not move");
  const removed = shell();
  removed.mover.flags = {wildpath: {removed: {hidden: false}}};
  assert.deepEqual(removed.pressed(1), [], "a creature removed from the scene");
  assert.deepEqual(shell({mover: {statuses: ["dead"]}}).pressed(1), [], "a dead creature is an object");
  const actorless = shell();
  actorless.mover.actor = null;
  assert.deepEqual(actorless.pressed(1), [], "and so is a Token with no actor");
  const other = shell();
  assert.deepEqual(pressedAreas(other.mover, {previous: {x: 0, y: 0}, position: {x: 100, y: 0}}), [],
    "only its anchor's move presses it (the goblin's own walk is barredCrossing's)");
});

test("pressedAreas: a barred creature already inside is pressed out only where the way bars leaving", () => {
  const inside = options => {
    const made = shell({at: 1, ...options});
    return made.pressed(3);
  };
  assert.deepEqual(inside(), [], "way in: the caster may walk away from a creature already inside");
  assert.deepEqual(inside({bars: {way: "out"}}), ["ward"], "way out keeps it in, so leaving it outside presses");
  assert.deepEqual(inside({bars: {way: "both"}}), ["ward"], "and way both (Antilife Shell)");
  assert.deepEqual(shell({at: 2, size: 10, bars: {way: "both"}}).pressed(1), [], "a step that keeps it inside");
});

test("a pressed area checkpoints its Scene's moves, and pressing it ends it with a GM notice", async () => {
  const warned = [];
  const areas = createFoundryPersistentAreas({game: {user: {id: "gm", isGM: true}, users: {activeGM: {id: "gm"}},
    i18n: {format: (key, data) => `${key}:${data.name}`}}, coordinator: {}, resolveAction: async () => ({ok: true}),
  logger: {warn: text => warned.push(text)}});
  assert.equal(areas.hasCrossingAreas(shell().scene), true, "the anchor's drag is stepped");
  assert.equal(areas.hasCrossingAreas(shell({bars: {pressed: null}}).scene), false, "bars alone answer no step");
  assert.equal(areas.hasCrossingAreas(shell({area: {attached: false, fields: [], shape: "radial", size: 5}}).scene), false,
    "an area cast without its object is placed: nothing carries it, so nothing presses");
  const {scene} = shell();
  const [region] = scene.regions;
  let deleted = 0;
  region.delete = async () => { deleted += 1; };
  await areas.press(region);
  assert.equal(deleted, 1, "its Region ends");
  assert.deepEqual(warned, ["Wild Path | WILDPATH.NOTICE.AreaPressed:Ward"]);
});

/** Antilife Shell's reach bar: a reach of 5 ft that is no spell (range:reach tags, wave E B3). */
const SHORT_REACH = {all: [{tagsAny: ["range:reach"]}, {notTagsAny: ["range:reach-long", "spell"]}]};
const reachAction = (id, extra) => ({schemaVersion: 1, id: `action:${id}`, costs: {allOf: []}, ...extra});
const SWORD = reachAction("sword", {attack: {type: "melee"}, range: {type: "reach", distance: {value: 5, unit: "ft"}}});
const GRAPPLE = reachAction("grapple", {range: {type: "reach"}, check: {}});
const GLAIVE = reachAction("glaive", {attack: {type: "melee"}, range: {type: "reach", distance: {value: 10, unit: "ft"}}});
const BOW = reachAction("bow", {attack: {type: "ranged"}, range: {type: "ranged", normal: {value: 80, unit: "ft"}}});
const GRASP = reachAction("grasp", {tags: ["spell"], attack: {type: "melee", statistic: "spell"}, range: {type: "reach"}});

/** The world's ward with an ally of the caster's at square `at` (inside it at 3), the goblin (mover) at square 0. */
function reachWorld({at=3, ...options}={}) {
  const made = world(options);
  const ally = {...made.caster, id: "ally", uuid: "Token.ally", x: at * 100, actor: {...made.caster.actor, uuid: "Actor.ally"}};
  made.scene.tokens.push(ally);
  return {...made, ally};
}

test("a lasting area's bars.attacks is a predicate over the Action's tags", () => {
  const reasons = attacks => (validateActionDefinition({schemaVersion: 1, id: "action:shell", label: "Shell", costs: {allOf: []},
    targeting: {type: "area"}, area: {shape: "emanation", size: {value: 10, unit: "ft"}, persistence: {bars: {way: "both", attacks}}}})
    .errors ?? []).map(entry => entry.path);
  assert.deepEqual(reasons(SHORT_REACH), []);
  assert.deepEqual(reasons({tagsAny: "range:reach"}), ["area.persistence.bars.attacks"], "a malformed predicate");
  const hedge = (validateActionDefinition({schemaVersion: 1, id: "action:hedge", label: "Hedge", costs: {allOf: []},
    targeting: {type: "area"}, area: {shape: "radial", size: {value: 10, unit: "ft"}, persistence: {bars: {moves: [],
      way: "both", attacks: {tagsAny: ["range:reach"]}}}}}).errors ?? []).map(entry => entry.path);
  assert.deepEqual(hedge, [], "no moves at all beside attacks: a hedge no one melees across");
  const {mover, ally} = reachWorld({bars: {moves: [], way: "both", attacks: {tagsAny: ["range:reach"]}}});
  assert.equal(walk(areaBarPolicy(mover), [0, 1, 2, 3]).ok, true, "creatures walk through it");
  assert.ok(areaBarsReach(mover, ally, GLAIVE), "but no one reaches across it");
});

test("areaBarsReach: a barred creature can't aim the Actions bars.attacks names across the edge in a barred way", () => {
  const {mover, ally} = reachWorld({bars: {way: "both", attacks: SHORT_REACH}});
  assert.deepEqual(areaBarsReach(mover, ally, SWORD), {label: "Ward", way: "in"}, "a goblin's sword at an ally inside");
  assert.deepEqual(areaBarsReach(mover, ally, GRAPPLE), {label: "Ward", way: "in"}, "a Grapple makes no attack roll but reaches");
  assert.deepEqual([GLAIVE, BOW, GRASP].map(definition => areaBarsReach(mover, ally, definition)), [null, null, null],
    "a Glaive's 10 ft, a bow and a melee spell attack pass");
  mover.x = 400;
  ally.x = 0;
  assert.deepEqual(areaBarsReach(mover, ally, SWORD), {label: "Ward", way: "out"}, "way both bars reaching out too");
  ally.x = 300;
  assert.equal(areaBarsReach(mover, ally, SWORD), null, "both inside");
  const breath = {id: "action:breath", damage: [{id: "damage-1", damageType: "fire"}]};
  const solid = reachWorld({bars: {way: "both", unaffected: {tagsAny: ["damage:fire"]}}});
  assert.ok(areaBarsReach(solid.mover, solid.ally, breath, {bar: "unaffected"}), "its damage counts though it is not tagged so (a dragon's breath at a solid barrier)");
  const plain = reachWorld({bars: {way: "both"}});
  assert.equal(areaBarsReach(plain.mover, plain.ally, SWORD), null, "bars without attacks bar no reach");
  const inward = reachWorld({bars: {attacks: SHORT_REACH}});
  assert.ok(areaBarsReach(inward.mover, inward.ally, SWORD), "way in (the default) bars reaching in");
  inward.mover.x = 300;
  inward.ally.x = 0;
  assert.equal(areaBarsReach(inward.mover, inward.ally, SWORD), null, "but not out");
  const typed = options => reachWorld({bars: {way: "both", who: UNDEAD, attacks: SHORT_REACH}, ...options});
  assert.equal(areaBarsReach(typed().mover, typed().ally, SWORD), null, "who leaves the goblin out");
  const skeleton = typed({mover: {type: "undead"}});
  assert.ok(areaBarsReach(skeleton.mover, skeleton.ally, SWORD), "and holds a skeleton");
  const friend = reachWorld({bars: {way: "both", attacks: SHORT_REACH}, affects: "enemies", mover: {disposition: 1}});
  assert.equal(areaBarsReach(friend.mover, friend.ally, SWORD), null, "a creature its affects spares");
});

test("areaBarsReach: an emanation's own creature counts as inside it, and is never barred itself", () => {
  const made = world({bars: {way: "both", attacks: SHORT_REACH}, area: {attached: true, fields: [], shape: "emanation", size: 5}});
  made.caster.x = 200;
  assert.deepEqual(areaBarsReach(made.mover, made.caster, SWORD), {label: "Ward", way: "in"},
    "a goblin outside Antilife Shell can't reach its caster");
  assert.equal(areaBarsReach(made.caster, made.mover, SWORD), null, "nor is the caster kept from reaching out");
  made.mover.x = 100;
  assert.equal(areaBarsReach(made.mover, made.caster, SWORD), null, "a goblin already inside reaches it");
  // A staged move keeps the caster's Token at its origin (square 2): its ward is judged around its step start (square 5).
  made.mover.x = 400;
  assert.equal(areaBarsReach(made.mover, made.caster, SWORD, {targetFields: [{x: 5, y: 0}]}), null,
    "the goblin beside the step start is inside the ward its target carries there");
  assert.deepEqual(areaBarsReach(made.mover, made.caster, SWORD, {targetFields: [{x: 7, y: 0}]}), {label: "Ward", way: "in"},
    "and outside it once the step starts farther on");
});

test("a cast-time choice bound into bars reaches the Region and bars only the chosen types (S2 into A2 and A14)", () => {
  const definition = {schemaVersion: 1, id: "action:hallow", label: "Ward", costs: {allOf: []}, targeting: {type: "area"},
    area: {shape: "radial", size: {value: 10, unit: "ft"}, persistence: {
      bars: {who: {oneOf: {path: "actor.system.details.type", values: ["{{creature-types}}"]}}, attacks: SHORT_REACH},
      triggers: [{on: ["area.entered"], action: {schemaVersion: 1, id: "action:fear", costs: {allOf: []},
        targeting: {type: "single", required: true, count: 1,
          eligible: {oneOf: {path: "actor.system.details.type", values: ["{{creature-types}}"]}}}}}]}},
    configuration: [{id: "creature-types", type: "select-many", required: true, effects: [{type: "bindChoice"}],
      options: ["fiend", "undead", "celestial"].map(type => ({id: type, value: type}))}]};
  assert.equal(validateActionDefinition(definition).ok, true, "the stored definition, its token in a list of strings, is valid");
  const result = resolveActionConfiguration({definition, actorSystem: {resources: {action: {value: 1, max: 1}}, pools: []},
    choices: {"creature-types": ["fiend", "undead"]}});
  assert.equal(result.ok, true, JSON.stringify(result.errors));
  const effective = result.configuration.effectiveDefinition;
  assert.equal(validateActionDefinition(effective).ok, true, "and so is the configured one");
  assert.deepEqual(effective.area.persistence.triggers[0].action.targeting.eligible.oneOf.values, ["fiend", "undead"],
    "a trigger's eligible gets the picks too");
  const sourceToken = {id: "caster", actor: {uuid: "Actor.caster"}, parent: {grid: {size: 100, distance: 5}}};
  const {bars} = persistentAreaRegionData({sourceToken, combat: null, placement: {footprint: {topology: "square", fields: []},
    definition: effective}}).flags.wildpath.area.persistence;
  const barred = type => walk(areaBarPolicy(world({bars, mover: {type}}).mover), [2, 3]).ok === false;
  assert.deepEqual(["fiend", "undead", "celestial", "humanoid"].map(barred), [true, true, false, false]);
  const reaching = type => {
    const made = reachWorld({bars, mover: {type}});
    return areaBarsReach(made.mover, made.ally, SWORD) !== null;
  };
  assert.deepEqual(["fiend", "celestial"].map(reaching), [true, false], "and keeps only those from reaching in");
});

test("a reaction aimed across a reach bar is not offered: an Opportunity Attack at a creature stepping out of a ward (Antilife Shell)", () => {
  const opportunity = (id, definition, event="movement.transition-proposed") => ({id, type: "action", system: {active: true, definition: {...definition,
    label: id, attack: {type: "melee", statistic: "weapon", defenseKey: "ac"}, costs: {allOf: [{capability: "reaction", amount: 1}]},
    targeting: {type: "single", required: true, count: 1}},
  ruleElements: [{id: "oa", type: "Trigger", data: {kind: "reaction", event, match: {phase: "interrupt"},
    triggerPredicate: {equals: {path: "event.data.relations.{self}.leavesReach", value: true}}}}]}});
  const made = reachWorld({bars: {way: "both", attacks: SHORT_REACH}});
  // The goblin beside the ward, at square 2, with a 5-ft sword and a 10-ft glaive; the ally steps from square 3 to 4.
  made.mover.x = 200;
  made.mover.actor.items = [opportunity("sword", SWORD), opportunity("glaive", GLAIVE), opportunity("riposte", {...SWORD, id: "action:riposte"}, "attack.miss")];
  const services = createFoundryReactionProvider({resolve: () => null})({scene: made.scene, token: made.ally});
  const step = fields => ({type: "movement.transition-proposed", source: {tokenId: "ally"},
    data: {previous: {fields}, relations: {mover: {leavesReach: true}}}});
  const offered = event => {
    const context = services.reactions.context({event});
    return services.reactions.triggers.filter(trigger => (trigger.owner.tokenId === "mover") && (trigger.event.type === event.type))
      .filter(trigger => evaluatePredicate(trigger.predicate, {event, ...context}).ok).map(trigger => trigger.reaction.action.id);
  };
  assert.deepEqual(offered(step([{x: 3, y: 0}])), ["action:glaive"], "the sword can't reach into the ward; the glaive's 10 ft can");
  assert.deepEqual(offered(step([{x: 1, y: 0}])), ["action:sword", "action:glaive"],
    "judged where the step starts, not where its Token stands");
  const miss = {type: "attack.miss", source: {tokenId: "ally"}, targets: [{tokenId: "mover"}], data: {relations: {mover: {leavesReach: true}}}};
  assert.deepEqual(offered(miss), [], "a Riposte at an attacker inside the ward, judged where its Token stands");
  made.ally.x = 100;
  assert.deepEqual(offered(miss), ["action:riposte"], "and offered once the attacker stands outside it");
  const plain = reachWorld({bars: {way: "both"}});
  plain.mover.x = 200;
  plain.mover.actor.items = [opportunity("sword", SWORD)];
  const ungated = createFoundryReactionProvider({resolve: () => null})({scene: plain.scene, token: plain.ally});
  assert.deepEqual(ungated.reactions.triggers.find(trigger => trigger.owner.tokenId === "mover").predicate,
    {equals: {path: "event.data.relations.mover.leavesReach", value: true}}, "an area barring no reach adds no gate");
});

/** Globe of Invulnerability's ward: a spell below the level of its slot (bound into `{{spell-slot}}`). */
const BELOW_SLOT = {all: [{tagsAny: ["spell"]}, {not: {atLeast: {path: "castLevel", value: "{{spell-slot}}"}}}]};
const spellAt = (id, level) => reachAction(id, {tags: ["spell"], metadata: {spellLevel: level}, range: {type: "ranged", normal: {value: 120, unit: "ft"}}});

test("a lasting area's bars.unaffected is a predicate, its slot token valid once bound, with no moves beside it", () => {
  const slot = {id: "spell-slot", type: "choice", label: "Slot", options: [{id: "7", label: "7th"}], effects: [{type: "bindChoice"}]};
  const reasons = (bars, configuration = [slot]) => (validateActionDefinition({schemaVersion: 1, id: "action:globe", label: "Globe",
    costs: {allOf: []}, configuration, targeting: {type: "area"}, area: {shape: "emanation", size: {value: 10, unit: "ft"},
      persistence: {bars}}}).errors ?? []).map(entry => entry.path);
  assert.deepEqual(reasons({moves: [], way: "in", unaffected: BELOW_SLOT}), [], "the bound slot token stands for a number");
  const belowToken = token => ({not: {atLeast: {path: "castLevel", value: `{{${token}}}`}}});
  assert.deepEqual(reasons({moves: [], unaffected: belowToken("spell-slot")}), []);
  assert.deepEqual(reasons({moves: [], unaffected: belowToken("spell-slot")}, []), ["area.persistence.bars.unaffected"],
    "an unbound one would never be a number at runtime");
  assert.deepEqual(reasons({moves: [], unaffected: belowToken("other")}), ["area.persistence.bars.unaffected"],
    "nor a token no choice binds");
  assert.deepEqual(reasons({moves: [], unaffected: {atMost: {path: "castLevel", value: 5}}}), []);
  assert.deepEqual(reasons({unaffected: {tagsAny: "spell"}}), ["area.persistence.bars.unaffected"], "a malformed predicate");
  assert.deepEqual(reasons({unaffected: {atMost: {path: "castLevel", value: "five"}}}), ["area.persistence.bars.unaffected"],
    "a word that is no token is no number");
  assert.deepEqual(reasons({moves: []}), ["area.persistence.bars.moves"], "no moves alone still bars nothing");
});

test("areaBarsReach with bar \"unaffected\": a spell from outside below the ward's level, by its cast level, at a creature inside", () => {
  const {mover, ally} = reachWorld({bars: {moves: [], way: "in", unaffected: {all: [BELOW_SLOT.all[0], {not: {atLeast:
    {path: "castLevel", value: 7}}}]}}});
  const unaffected = (definition, options) => areaBarsReach(mover, ally, definition, {bar: "unaffected", ...options});
  assert.deepEqual(unaffected(spellAt("fireball", 3)), {label: "Ward", way: "in"}, "a 3rd-level spell at a creature inside");
  assert.ok(unaffected(spellAt("fire-bolt", 0)), "a cantrip too");
  assert.equal(unaffected(spellAt("fireball", 3), {castLevel: 7}), null, "but not one cast with a 7th-level slot");
  assert.ok(unaffected(spellAt("chain-lightning", 6), {castLevel: 6}), "a 6th-level one below a 7th-level ward");
  assert.equal(unaffected(BOW), null, "nor an Action that is no spell");
  assert.equal(areaBarsReach(mover, ally, spellAt("fireball", 3)), null, "the attacks bar reads only its own predicate");
  mover.x = 400;
  assert.equal(unaffected(spellAt("fireball", 3)), null, "nor one cast from inside");
  mover.x = 0;
  ally.x = 600;
  assert.equal(unaffected(spellAt("fireball", 3)), null, "nor one at a creature outside");
});
