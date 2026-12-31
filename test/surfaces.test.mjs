import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {WILDPATH} from "../module/config.mjs";
import {validateActionDefinition} from "../module/helpers/action-definitions.mjs";
import {laidPersistence, surfaceEndings} from "../module/helpers/surfaces.mjs";
import {areasEndedBy, createFoundryPersistentAreas} from "../module/adapters/foundry-v14-persistent-areas.mjs";
import {foundryAreaFootprint, foundryAreaHeights} from "../module/adapters/foundry-v14-area-placement.mjs";
import {paintedSurface} from "../module/applications/paint-surface.mjs";
import {FOUNDRY_GRID_TYPES} from "../module/adapters/foundry-v14-tactical-grid-adapter.mjs";
import {damageProfileFromRuleElements} from "../module/helpers/rule-elements.mjs";
import {adjustDamageResult} from "../module/resolvers/damage-adjustment-resolver.mjs";
import {v14Dimensions, v14HexGrid, v14SquareGrid, withFloors} from "./fixtures/foundry-grids.mjs";
import {lastingAreaFixture} from "./fixtures/action-runtime.mjs";
import {srdItem} from "./fixtures/packed.mjs";
import {endMagicBy} from "../module/resolvers/foundry-multiplayer-runtime.mjs";
import {createTestRollProvider} from "../module/resolvers/roll-provider-resolver.mjs";
import {withGet} from "./fixtures/collection.mjs";

// Surfaces (Baldur's Gate 3's, gap-roadmap B3): a lasting area with a kind, which other Actions change where they reach it.

const lang = JSON.parse(readFileSync(new URL("../lang/en.json", import.meta.url), "utf8"));
const text = key => key.split(".").reduce((node, part) => node?.[part], lang) ?? key;
const i18n = {localize: text, format: (key, data) => text(key).replace(/\{(\w+)\}/gu, (_, name) => data[name])};

/** The world setting, chat and i18n for the length of a test; the chat lines everyone read. */
function world(t, {on=true}={}) {
  const saved = Object.fromEntries(["game", "ChatMessage", "foundry"].map(key => [key, globalThis[key]]));
  t.after(() => Object.assign(globalThis, saved));
  const said = [];
  globalThis.game = {...(saved.game ?? {}), i18n, settings: {get: (_scope, key) => (key === "surfaces") && on}};
  globalThis.ChatMessage = {create: async ({content}) => said.push(content)};
  globalThis.foundry = {...(saved.foundry ?? {}), utils: {...(saved.foundry?.utils ?? {}), escapeHTML: line => line}};
  return said;
}

/** A 100-px, 5-ft square Scene of 1x1 creatures (`[id, column, row]`) whose Regions are kept in `scene.regions`. */
function sceneOf(tokens=[["caster", 0, 0]]) {
  const scene = {id: "scene", grid: v14SquareGrid(), dimensions: v14Dimensions(), walls: [], regions: [],
    async createEmbeddedDocuments(_type, data) {
      return data.map(entry => region(scene, `made-${scene.regions.length}`, entry.flags.wildpath.area, entry));
    }};
  const list = tokens.map(([id, x, y]) => ({id, uuid: `Scene.scene.Token.${id}`, x: x * 100, y: y * 100, width: 1, height: 1, elevation: 0, parent: scene,
    actor: {id, uuid: `Actor.${id}`, statuses: new Set(), effects: []}, getCenterPoint: () => ({x: (x * 100) + 50, y: (y * 100) + 50}),
    getOccupiedGridSpaceOffsets: (at={x: x * 100, y: y * 100}) => [{i: at.y / 100, j: at.x / 100}]}));
  scene.tokens = withGet(list);
  return scene;
}

function region(scene, id, area, data={}) {
  const made = {...data, id, parent: scene, flags: {wildpath: {area}},
    async update(changes) {
      for ( const [path, value] of Object.entries(changes) ) {
        const keys = path.split(".");
        const last = keys.pop();
        keys.reduce((node, key) => (node[key] ??= {}), this)[last] = value;
      }
    },
    async delete() { scene.regions.splice(scene.regions.indexOf(this), 1); }};
  scene.regions.push(made);
  return made;
}

/** The areas adapter on the active GM, with what it runs in `ran`. */
function adapterOf(scene, ran=[]) {
  const game = {user: {id: "gm"}, users: {activeGM: {id: "gm"}}, combat: null, combats: [], i18n,
    scenes: Object.assign([scene], {get: () => scene})};
  return createFoundryPersistentAreas({game, logger: {warn() {}}, coordinator: {resolveAuthorityAction: async () => ({ok: false})},
    resolveAction: async options => (ran.push(options), {ok: false, reason: "not run here"})});
}

const block = (left, top, size=2) => Array.from({length: size * size}, (_, index) => ({x: left + (index % size), y: top + Math.floor(index / size)}));
/** A surface the caster's spell left over `fields`. */
const lies = (scene, surface, fields, persistence={}, extra={}) => region(scene, surface, {schemaVersion: 1, label: surface, actionDefinitionId: "action:spell",
  topology: "square", fields, shape: "cube", size: 10, attached: false, band: {bottom: 0, top: 0}, sourceTokenId: "caster", sourceActorRef: "Actor.caster",
  createdAt: null, applied: {}, castLevel: 2,
  persistence: {oncePerTurn: true, concentration: false, duration: null, triggers: [], surface, ...persistence}, ...extra});
/** A completed Action over `fields`, dealing `damageType` or tagged. */
const reaching = (fields, damageType, tags=[]) => ({options: {areaFootprints: {sceneId: "scene", footprints: [{topology: "square", fields}]}},
  state: {configuration: null, actionDefinition: {schemaVersion: 1, id: "action:reaching", label: "Reaching", costs: {allOf: []}, tags,
    ...(damageType ? {damage: [{id: "d", expression: {type: "constant", value: 1}, damageType}]} : {})}}});
const lying = scene => scene.regions.map(({flags: {wildpath: {area}}}) => [area.persistence.surface, area.fields.map(({x, y}) => `${x},${y}`).sort().join(" ")]);
const over = (...fields) => fields.flat().map(({x, y}) => `${x},${y}`).sort().join(" ");

test("each damage type, wind and water make of a surface what the table says, and it is told once", async t => {
  const said = world(t);
  const cases = [["grease", "fire", [], "fire", "Grease turns into Burning ground."], ["oil", "fire", [], "fire", "Oil turns into Burning ground."],
    ["web", "fire", [], "fire", "Web turns into Burning ground."], ["water", "cold", [], "ice", "Water turns into Ice."],
    ["ice", "fire", [], "water", "Ice turns into Water."], ["water", "fire", [], "steam", "Water turns into Steam."],
    ["fire", null, ["water"], null, "Burning ground is gone."], ["steam", null, ["wind"], null, "Steam is gone."],
    ["electrified", "cold", [], null, "Electrified water is gone."]];
  for ( const [from, damage, tags, to, line] of cases ) {
    const scene = sceneOf();
    lies(scene, from, block(4, 4));
    await adapterOf(scene).reach(reaching(block(4, 4), damage, tags));
    assert.deepEqual(lying(scene), to ? [[to, over(block(4, 4))]] : [], `${from} by ${damage ?? tags}`);
    assert.deepEqual(said.splice(0), [`<p>${line}</p>`]);
  }
  const scene = sceneOf();
  lies(scene, "grease", block(4, 4));
  await adapterOf(scene).reach(reaching(block(4, 4), "acid"));
  assert.deepEqual([lying(scene), said], [[["grease", over(block(4, 4))]], []], "acid does nothing to grease");
});

test("a sweep with a weapon dipped in fire lights what it reaches when it hits, as one attack with it does", async t => {
  world(t);
  for ( const [attack, byDamageType, lit] of [[{type: "melee"}, {slashing: 6, fire: 2}, true], [{type: "melee"}, {slashing: 6}, false], [null, {slashing: 6, fire: 2}, false]] ) {
    const scene = sceneOf();
    lies(scene, "grease", block(4, 4));
    const event = reaching(block(4, 4), "slashing");
    Object.assign(event.state.actionDefinition, {attack});
    event.state.results = {damageResolution: {results: [{byDamageType}]}};
    await adapterOf(scene).reach(event);
    assert.deepEqual(lying(scene).map(([kind]) => kind), [lit ? "fire" : "grease"], JSON.stringify([attack, byDamageType]));
  }
});

test("only the squares reached change, and two surfaces that turn into one never lie on one square twice", async t => {
  const said = world(t);
  const scene = sceneOf();
  lies(scene, "grease", block(4, 4));
  lies(scene, "oil", block(5, 5));
  await adapterOf(scene).reach(reaching(block(5, 4), "fire"));
  assert.deepEqual(lying(scene), [["grease", "4,4 4,5"], ["oil", "5,6 6,6"], ["fire", "5,4 5,5"], ["fire", "6,5"]]);
  assert.deepEqual(said, ["<p>Grease turns into Burning ground.</p><p>Oil turns into Burning ground.</p>"], "one message");
});

test("lightning electrifies water, which stays below it, and only once", async t => {
  const said = world(t);
  const scene = sceneOf();
  lies(scene, "water", block(4, 4));
  const areas = adapterOf(scene);
  for ( const _again of [1, 2] ) await areas.reach(reaching([{x: 4, y: 4}], "lightning"));
  assert.deepEqual(lying(scene), [["water", over(block(4, 4))], ["electrified", "4,4"]]);
  assert.equal(said.length, 1);
});

test("what a spell's surface becomes is its caster's, at its level; frozen water lasts as long as the water would have", async t => {
  world(t);
  const scene = sceneOf();
  lies(scene, "water", block(4, 4), {duration: {unit: "round", value: 60}}, {lasted: {at: 0, seconds: 90}});
  await adapterOf(scene).reach(reaching(block(4, 4), "cold"));
  const ice = scene.regions[0].flags.wildpath.area;
  assert.deepEqual([ice.sourceActorRef, ice.castLevel, ice.persistence.duration, ice.lasted], ["Actor.caster", 2, {unit: "round", value: 60}, {at: 0, seconds: 90}]);
  assert.deepEqual([ice.difficultTerrain, ice.persistence.triggers[0].on], [{types: ["ice"]}, ["area.entered", "turn.started"]], "and is ice");
  const fire = sceneOf();
  lies(fire, "grease", block(4, 4), {duration: {unit: "round", value: 60}});
  await adapterOf(fire).reach(reaching(block(4, 4), "fire"));
  assert.deepEqual(fire.regions[0].flags.wildpath.area.persistence.duration, {unit: "round", value: 2}, "fire burns as long as fire does");
  for ( const [persistence, duration] of [[{}, null], [{concentration: true}, {unit: "round", value: 10}], [{clock: {ends: 3}}, {unit: "round", value: 3}]] ) {
    const other = sceneOf();
    lies(other, "water", block(4, 4), persistence);
    await adapterOf(other).reach(reaching(block(4, 4), "cold"));
    assert.deepEqual(other.regions[0].flags.wildpath.area.persistence.duration, duration, JSON.stringify(persistence));
  }
});

test("a spell's own ending goes before the table; without the setting only that one counts", async t => {
  const own = {endsWhenReached: [{actions: {tagsAny: ["damage:fire"]}, fields: "reached", leaves: {surface: "fire", duration: {unit: "round", value: 1},
    triggers: [{on: ["turn.started"], action: {schemaVersion: 1, id: "action:own", label: "Own", costs: {allOf: []}}}]}}]};
  const said = world(t);
  const scene = sceneOf();
  lies(scene, "web", block(4, 4), own);
  await adapterOf(scene).reach(reaching(block(4, 4), "fire"));
  const {persistence} = scene.regions[0].flags.wildpath.area;
  assert.deepEqual([persistence.surface, persistence.duration.value, persistence.triggers.length], ["fire", 1, 1]);
  assert.deepEqual(said, ["<p>Web turns into Burning ground.</p>"]);
  const off = world(t, {on: false});
  const plain = sceneOf();
  lies(plain, "web", block(4, 4), own);
  lies(plain, "grease", block(8, 8));
  await adapterOf(plain).reach(reaching(block(4, 4, 6), "fire"));
  assert.deepEqual([lying(plain).map(([kind]) => kind), off], [["grease", "fire"], []]);
});

test("an area that only names its surface gets that kind's rules; one with rules of its own keeps those; off, a bare one is not laid", t => {
  world(t);
  const water = laidPersistence({surface: "water", duration: {unit: "round", value: 5}});
  assert.deepEqual([water.duration.value, water.triggers[0].action.label, water.elevation], [5, "Water", {bottom: 0, top: 0}]);
  const own = {surface: "ice", difficultTerrain: {types: ["ice"]}, triggers: []};
  assert.equal(laidPersistence(own), own);
  world(t, {on: false});
  assert.equal(laidPersistence({surface: "water", triggers: []}), null);
  assert.equal(laidPersistence(own), own);
  assert.deepEqual(surfaceEndings({surface: "water"}), []);
});

test("every kind's rules are a valid lasting area, and every row names kinds there are", t => {
  world(t);
  for ( const surface of Object.keys(WILDPATH.SURFACES) ) {
    const persistence = laidPersistence({surface});
    const definition = {schemaVersion: 1, id: "action:a", label: "A", costs: {allOf: []}, targeting: {type: "area"},
      area: {shape: "cube", size: {value: 10, unit: "ft"}, persistence}};
    assert.deepEqual(validateActionDefinition(definition).errors, [], surface);
    assert.notEqual(text(WILDPATH.SURFACES[surface].name), WILDPATH.SURFACES[surface].name);
  }
  for ( const {from, to} of WILDPATH.SURFACE_CHANGES ) for ( const kind of [...from, to ?? "fire"] ) assert.ok(WILDPATH.SURFACES[kind], kind);
  const reasons = (persistence, shape="cube") => validateActionDefinition({schemaVersion: 1, id: "action:a", label: "A", costs: {allOf: []}, targeting: {type: "area"},
    area: {shape, size: {value: 10, unit: "ft"}, persistence}}).errors.map(({path}) => path);
  assert.deepEqual(reasons({surface: ""}), ["area.persistence.surface"]);
  assert.deepEqual(reasons({surface: "ice"}, "emanation"), ["area.persistence.surface"]);
  assert.deepEqual(reasons({triggers: [{on: ["area.entered"], passes: false, action: {schemaVersion: 1, id: "b", label: "B", costs: {allOf: []}}}]}),
    ["area.persistence.triggers.0.passes"]);
});

test("a painted surface changes what it lies on, then lies there, nobody's, and is told", async t => {
  const said = world(t);
  const scene = sceneOf();
  lies(scene, "fire", block(4, 4));
  const areas = adapterOf(scene);
  const paint = data => areas.paint({sceneId: "scene", topology: "square", fields: block(5, 4), ...data});
  await paint({surface: "water", rounds: 3});
  assert.deepEqual(lying(scene), [["fire", "4,4 4,5"], ["water", over(block(5, 4))]]);
  const {sourceActorRef, sourceTokenId, persistence, floor} = scene.regions[1].flags.wildpath.area;
  assert.deepEqual([sourceActorRef, sourceTokenId, persistence.duration, floor], ["", null, {unit: "round", value: 3}, {height: 0, level: null}]);
  assert.deepEqual(said, ["<p>Gone in part: Burning ground.</p>", "<p>On the ground now: Water.</p>"]);
  await paint({surface: "water"});
  assert.deepEqual([scene.regions.length, said.length], [2, 2], "no water on water");
  await paint({surface: "nothing"});
  assert.equal(scene.regions.length, 2);
  assert.deepEqual([paintedSurface({surface: "ice", size: "15", rounds: ""}).rounds, paintedSurface({surface: "ice", size: "15", rounds: "4"}).rounds,
    paintedSurface({surface: "ice", size: "15"}).definition.area.size.value], [null, 4, 15]);
});

test("the GM takes surfaces away with the same tool: only the squares clicked, every kind there, on that Level", async t => {
  const said = world(t);
  assert.equal(paintedSurface({surface: "", size: 10}).surface, null);
  const scene = sceneOf();
  scene.levels = new Map([["low", {elevation: {bottom: 0}}], ["high", {elevation: {bottom: 20}}]]);
  for ( const [kind, level] of [["water", "low"], ["electrified", "low"], ["grease", "high"]] ) lies(scene, kind, block(4, 4), {}, {}).levels = [level];
  lies(scene, null, block(4, 4)).levels = ["low"];
  await adapterOf(scene).unpaint({sceneId: "scene", topology: "square", fields: [...block(4, 4, 1), {x: 5, y: 4}], level: "low"});
  const left = over({x: 4, y: 5}, {x: 5, y: 5});
  assert.deepEqual(lying(scene), [["water", left], ["electrified", left], ["grease", over(block(4, 4))], [null, over(block(4, 4))]]);
  assert.deepEqual(said, ["<p>Gone in part: Water.</p><p>Gone in part: Electrified water.</p>"]);
  await adapterOf(scene).unpaint({sceneId: "scene", topology: "square", fields: block(4, 4), level: "low"});
  assert.deepEqual(lying(scene).map(([kind]) => kind), ["grease", null]);
  // The ice a wall left beside it goes, not the wall.
  const wall = lies(scene, null, block(8, 8));
  lies(scene, "ice", block(6, 6), {}, {parentRegionId: wall.id});
  await adapterOf(scene).unpaint({sceneId: "scene", topology: "square", fields: block(6, 6)});
  assert.deepEqual([scene.regions.includes(wall), lying(scene).some(([kind]) => kind === "ice")], [true, false]);
});

test("a nobody's surface acts on each creature as its own source, with none of its bonuses; water lets a walker pass, ice does not", async t => {
  world(t);
  const scene = sceneOf([["a", 4, 4], ["b", 5, 5]]);
  const ran = [];
  const areas = adapterOf(scene, ran);
  await areas.paint({sceneId: "scene", surface: "electrified", topology: "square", fields: block(4, 4)});
  assert.deepEqual(ran.map(({intent, action}) => [intent.actorRef, intent.source.tokenId, intent.targetRefs.map(({tokenId}) => tokenId), action.system.definition.metadata.sourceless]),
    [["Actor.a", "a", ["a"], true], ["Actor.b", "b", ["b"], true]]);
  // An Action that resolves: what it did stops a creature walking in, but not what `passes`.
  const {createFoundryPersistentAreas: create} = await import("../module/adapters/foundry-v14-persistent-areas.mjs");
  const game = {user: {id: "gm"}, users: {activeGM: {id: "gm"}}, combat: null, combats: [], i18n, scenes: Object.assign([scene], {get: () => scene})};
  const acting = create({game, coordinator: {resolveAuthorityAction: async ({onComplete}) => (onComplete({state: {status: "completed"}}), {ok: true})},
    resolveAction: async () => ({ok: true})});
  for ( const [surface, stops, at] of [["water", 0, 8], ["ice", 1, 12]] ) {
    const laid = await acting.paint({sceneId: "scene", surface, topology: "square", fields: block(at, 8)});
    assert.equal((await acting.apply(laid, laid.flags.wildpath.area, scene.tokens.get("a"), "area.entered")).length, stops, surface);
  }
});

test("a spell aimed at a surface with no area of its own can change it, as it ends a wall", t => {
  world(t);
  const scene = sceneOf();
  lies(scene, "grease", block(1, 1));
  const bolt = {...reaching([], "fire").state.actionDefinition, range: {type: "ranged", normal: {value: 30}}, targeting: {type: "single"}};
  assert.deepEqual(areasEndedBy(scene.tokens.get("caster"), bolt).map(({region: {id}}) => id), ["grease"]);
});

test("a cast surface lies with its kind's rules and its caster as source; with the setting off it leaves nothing", async t => {
  for ( const on of [true, false] ) {
    const {scene, player, intent} = lastingAreaFixture(t, {persistence: {surface: "water", triggers: []}});
    world(t, {on});
    assert.equal((await player.declareActionIntent({...intent, area: {points: [{x: 125, y: 25}]}})).ok, true);
    assert.deepEqual(scene.regions.map(({flags: {wildpath: {area}}}) => [area.sourceTokenId, area.persistence.surface, area.persistence.triggers.length]),
      on ? [["source-token", "water", 1]] : []);
  }
});

test("painted under a creature, electrified water shocks it and water makes it Wet for 3 rounds, through the authority", async t => {
  const {scene, targetActor, targetToken, areas} = lastingAreaFixture(t, {rollProviders: [createTestRollProvider({result: {total: 3}})]});
  world(t);
  const fields = [{x: targetToken.x / scene.grid.size, y: targetToken.y / scene.grid.size}];
  const paint = surface => areas.paint({sceneId: scene.id, surface, topology: "square", fields});
  await paint("electrified");
  assert.equal(targetActor.system.resources.health.value, 27);
  await paint("water");
  assert.deepEqual([...targetActor.effects].map(({statuses, duration}) => [[...statuses], duration.value, duration.units]), [[["wet"], 3, "rounds"]]);
});

test("an area lights only the grease at its height and on its Level: not from high in the air, nor through a floor", async t => {
  world(t);
  /** Whether a burst of `radius` feet at field 5, 5, its caster and whoever it is aimed at `up` feet high, lights grease at `lying`. */
  const lights = async ({up=0, radius=20, grease=0, floors=[], levels={}, shape="radial"}={}) => {
    const scene = withFloors(sceneOf([["caster", 0, 5], ["flyer", 5, 5]]), floors);
    const [caster, flyer] = [scene.tokens.get("caster"), scene.tokens.get("flyer")];
    Object.assign(caster, {elevation: (shape === "line") ? 0 : up, level: levels.caster ?? null});
    Object.assign(flyer, {elevation: up, level: levels.caster ?? null});
    lies(scene, "grease", block(4, 5), {}, {band: {bottom: grease, top: grease}, floor: {height: grease, level: levels.grease ?? null}});
    const definition = {area: {shape, size: {value: (shape === "line") ? 60 : radius}, ...((shape === "line") ? {width: {value: 5}} : {})}, targeting: {type: "area"}, range: {type: "ft", normal: {value: 150}}};
    const {ok, footprint, reason} = foundryAreaFootprint({definition, sourceToken: caster, points: (shape === "line") ? [{x: 100, y: 550}, {x: 550, y: 550}] : [{x: 550, y: 550}]});
    assert.ok(ok, reason);
    const event = reaching(footprint.fields, "fire");
    event.options.areaFootprints = {sceneId: "scene", level: levels.caster ?? null, footprints: [{...footprint, heights: foundryAreaHeights({sourceToken: caster, footprint, definition})}]};
    await adapterOf(scene).reach(event);
    return lying(scene).some(([kind]) => kind === "fire");
  };
  assert.equal(await lights(), true);
  assert.equal(await lights({up: 20}), true, "20 feet up, its lowest cube is on the ground");
  assert.equal(await lights({up: 60}), false);
  assert.equal(await lights({up: 40, shape: "line"}), false, "a line tilted up to a flying creature passes over");
  assert.equal(await lights({shape: "line"}), true);
  const floors = [{elevation: 10}];
  assert.equal(await lights({floors, grease: 10}), false, "a gallery's floor keeps the fire below it");
  assert.equal(await lights({floors, up: 10}), false, "and above it");
  assert.equal(await lights({floors, up: 10, grease: 10}), true, "on the gallery itself");
  assert.equal(await lights({levels: {caster: "low", grease: "high"}}), false);
  assert.equal(await lights({levels: {caster: "low", grease: "low"}}), true);
});

test("the authority hands on how high an Action's area reaches", async t => {
  for ( const [elevation, left] of [[100, true], [0, false]] ) {
    const {scene, player, intent} = lastingAreaFixture(t, {persistence: {surface: "water", triggers: []}});
    world(t);
    const fire = lies(scene, "fire", block(1, 0), {}, {band: {bottom: elevation, top: elevation}});
    assert.equal((await player.declareActionIntent({...intent, area: {points: [{x: 125, y: 25}]}})).ok, true);
    assert.equal(scene.regions.includes(fire), left, String(elevation));
  }
});

test("Wet: Resistance to Fire, Vulnerability to Cold and Lightning, and no Burning", () => {
  const rules = WILDPATH.CONDITIONS.wet.ruleElements.map(({type, data}) => [type, data.damageTypes ?? data.conditions]);
  assert.deepEqual(rules, [["GrantResistance", ["fire"]], ["GrantVulnerability", ["cold", "lightning"]], ["ConditionImmunity", ["burning"]]]);
});

test("a surface laid under a creature, its turn's start and another of its kind side by side are one hit a turn", async t => {
  const {scene, game, targetActor, targetToken, areas} = lastingAreaFixture(t, {rollProviders: [createTestRollProvider({result: {total: 3}})]});
  world(t);
  const at = {x: targetToken.x / scene.grid.size, y: targetToken.y / scene.grid.size};
  const paint = fields => areas.paint({sceneId: scene.id, surface: "electrified", topology: "square", fields});
  await paint([at]);
  const beside = await paint([{x: at.x + 1, y: at.y}]);
  const [combat, health] = [game.combat, () => targetActor.system.resources.health.value];
  const combatant = {id: "target", tokenId: targetToken.id, token: targetToken, combat};
  Object.assign(combat, {started: true, combatant, combatants: [combatant], turns: [combatant]});
  game.combats = [combat];
  for ( const [round, left] of [[2, 27 - 3], [3, 27 - 6]] ) {
    combat.round = round;
    await areas.onTurn("turn.started", {combatant});
    await areas.apply(beside, beside.flags.wildpath.area, targetToken, "area.entered");
    assert.equal(health(), left, `round ${round}`);
  }
  // Laid on its own turn, then walked back into.
  combat.round = 4;
  await scene.regions[0].delete();
  const again = await paint([at]);
  await areas.apply(again, again.flags.wildpath.area, targetToken, "area.entered");
  await areas.onTurn("turn.started", {combatant});
  assert.equal(health(), 27 - 9);
});

test("out of a fight too: two surfaces of one kind are entered once, and two laid at once act once on who stands in both", async t => {
  world(t);
  const scene = sceneOf([["a", 4, 4]]);
  const token = scene.tokens.get("a");
  const ran = [];
  const areas = adapterOf(scene, ran);
  token.getOccupiedGridSpaceOffsets = ({x, y}={x: 400, y: 400}) => [0, 1].flatMap(i => [0, 1].map(j => ({i: (y / 100) + i, j: (x / 100) + j})));
  Object.assign(token, {width: 2, height: 2});
  lies(scene, "water", [{x: 4, y: 4}, {x: 4, y: 5}]);
  lies(scene, "water", [{x: 5, y: 4}, {x: 5, y: 5}]);
  await areas.reach(reaching(block(4, 4), "lightning"));
  assert.deepEqual([lying(scene).filter(([kind]) => kind === "electrified").length, ran.length], [2, 1]);
  const step = (from, to) => areas.entered(token, {previous: {x: from * 100, y: 400, elevation: 0}, position: {x: to * 100, y: 400, elevation: 0}})
    .filter(({flag}) => flag.persistence.surface === "electrified").length;
  assert.deepEqual([step(1, 4), step(1, 3), step(3, 4)], [1, 1, 0], "into both; into one; from one into the other");
});

test("a creature struck in the air changes no surface below it", async t => {
  const said = world(t);
  const scene = sceneOf([["caster", 0, 0], ["bird", 4, 4]]);
  lies(scene, "grease", block(4, 4));
  const bolt = {options: {}, state: {source: {tokenRef: "Scene.scene.Token.caster"}, targets: [{id: "bird", tokenId: "bird"}],
    actionDefinition: {...reaching([], "fire").state.actionDefinition, targeting: {type: "single"}}}};
  scene.tokens.get("bird").elevation = 30;
  assert.deepEqual(await adapterOf(scene).reach(bolt), []);
  assert.deepEqual([lying(scene).length, said], [1, []]);
  scene.tokens.get("bird").elevation = 0;
  assert.deepEqual(await adapterOf(scene).reach(bolt), ["Grease turns into Burning ground."], "told, as an Action taken back leaves it");
  assert.deepEqual(lying(scene).map(([kind]) => kind), ["grease", "fire"]);
});

test("two oils poured on one space burn there as one fire", async t => {
  const {area} = srdItem("oil-douse-space-14wrsq71y6fv4n00").system.definition;
  world(t);
  const scene = sceneOf();
  for ( const _flask of [1, 2] ) lies(scene, "oil", block(4, 4, 1), structuredClone(area.persistence));
  await adapterOf(scene).reach(reaching(block(4, 4), "fire"));
  assert.deepEqual(lying(scene), [["fire", "4,4"]]);
});

test("painted fire on grease lasts as long as the GM said; paint changes only its own Level", async t => {
  world(t);
  const scene = sceneOf();
  scene.levels = new Map([["low", {elevation: {bottom: 0}}], ["high", {elevation: {bottom: 20}}]]);
  lies(scene, "grease", block(4, 4)).levels = ["low"];
  const paint = level => adapterOf(scene).paint({sceneId: "scene", surface: "fire", topology: "square", fields: block(4, 4), rounds: 5, level});
  await paint("high");
  assert.deepEqual(lying(scene).map(([kind]) => kind), ["grease", "fire"]);
  await paint("low");
  assert.deepEqual(scene.regions.map(({levels, flags: {wildpath: {area: {persistence}}}}) => [levels[0], persistence.surface, persistence.duration.value]),
    [["high", "fire", 5], ["low", "fire", 5]]);
});

test("on hexes the squares are hexes: only those reached change", async t => {
  world(t);
  const scene = sceneOf();
  scene.grid = v14HexGrid(FOUNDRY_GRID_TYPES.HEXODDR);
  const fields = [{q: 1, r: 1}, {q: 2, r: 1}];
  const areas = adapterOf(scene);
  await areas.paint({sceneId: "scene", surface: "water", topology: "hex", fields});
  await areas.paint({sceneId: "scene", surface: "ice", topology: "hex", fields: fields.slice(1)});
  assert.deepEqual(scene.regions.map(({flags: {wildpath: {area}}}) => [area.persistence.surface, area.fields]), [["water", fields.slice(0, 1)], ["ice", fields.slice(1)]]);
});

test("another module's kind: its own rules, none at all, and one that is gone; switched off, what lies there stays as it is", async t => {
  world(t);
  t.after(() => ["slime", "dust"].forEach(kind => { delete WILDPATH.SURFACES[kind]; }));
  WILDPATH.SURFACES.slime = {name: "Slime", persistence: {duration: {unit: "round", value: 1}, triggers: [{on: ["area.created"], action: {id: "sting"}}]}};
  WILDPATH.SURFACES.dust = {name: "Dust"};
  assert.deepEqual([laidPersistence({surface: "slime"}).triggers[0].action.id, laidPersistence({surface: "dust"}).triggers, laidPersistence({surface: "gone"})],
    ["surface:slime:sting", [], null]);
  const scene = sceneOf([["a", 4, 4]]);
  const ran = [];
  const areas = adapterOf(scene, ran);
  await areas.paint({sceneId: "scene", surface: "slime", topology: "square", fields: block(4, 4)});
  await areas.paint({sceneId: "scene", surface: "grease", topology: "square", fields: block(4, 4)});
  assert.equal(ran.length, 1);
  world(t, {on: false});
  assert.deepEqual(await areas.reach(reaching(block(4, 4), "fire")), []);
  assert.equal(await areas.paint({sceneId: "scene", surface: "fire", topology: "square", fields: block(4, 4)}), null);
  assert.deepEqual(lying(scene).map(([kind]) => kind), ["slime", "grease"]);
});

test("Wet beside a creature's own Resistance, Vulnerability or Immunity: each counts once", () => {
  const taken = (damageType, ...own) => adjustDamageResult({ok: true, target: {id: "t"}, components: [{id: "d", amount: 11, damageType}], total: 11},
    damageProfileFromRuleElements([WILDPATH.CONDITIONS.wet, WILDPATH.CONDITIONS.wet, {ruleElements: own.map(type => ({schemaVersion: 1, id: type, type, data: {damageTypes: [damageType]}}))}]))
    .damageResult.total;
  assert.deepEqual([taken("fire"), taken("fire", "GrantResistance"), taken("fire", "GrantVulnerability"), taken("fire", "GrantImmunity")], [5, 5, 10, 0]);
  assert.deepEqual([taken("cold"), taken("cold", "GrantVulnerability"), taken("cold", "GrantResistance"), taken("cold", "GrantImmunity")], [22, 22, 10, 0]);
});

test("the converter gives an area its kind where its text says it is one", () => {
  const read = name => srdItem(name).system.definition;
  const {area: web} = read("web-phbsplWeb0000000");
  assert.deepEqual([web.persistence.surface, web.persistence.endsWhenReached[0].leaves.surface], ["web", "fire"]);
  assert.deepEqual(["ice-storm-phbsplIceStorm00", "sleet-storm-phbsplSleetStorm"].map(name => read(name).area.persistence.surface), ["ice", "ice"]);
  assert.ok(read("sleet-storm-phbsplSleetStorm").tags.includes("water"), "its sleet douses flames");
  assert.equal(read("grease-phbsplGrease0000").area.persistence.surface, undefined, "its grease is nonflammable");
  const rain = read("create-or-destroy-water-phbsplCreateorDe");
  assert.deepEqual([rain.area, rain.ends, rain.range.normal.value], [{shape: "cube", size: {value: 30, unit: "ft"}, persistence: {surface: "water"}}, {statuses: ["burning"]}, 30]);
  assert.deepEqual(rain.configuration[0].effects, [{type: "scaleArea", levelChoiceId: "spell-slot", baseLevel: 1, perLevel: 5}]);
  const oil = read("oil-douse-space-14wrsq71y6fv4n00");
  const [{leaves}] = oil.area.persistence.endsWhenReached;
  assert.deepEqual([oil.damage, oil.area.persistence.surface, leaves.duration.value, leaves.triggers[0].on, leaves.triggers[0].action.damage[0].expression.value],
    [undefined, "oil", 2, ["area.entered", "turn.ended"], 5], "poured, it deals nothing until it is lit");
});

test("getting Wet ends magical sleep and invisibility, and nothing else, while surfaces are on", async t => {
  const said = world(t);
  const user = {id: "gm"};
  const game = {user, users: {activeGM: user}, i18n: {format: (key, data) => `${key.split(".").at(-1)}: ${Object.values(data).join(" | ")}`}};
  /** What is left on a creature with these effects once it is Wet. */
  const left = async (rows, {health=10, options={}, on=true}={}) => {
    globalThis.game.settings = {get: (_scope, key) => (key === "surfaces") && on};
    const actor = {uuid: "Actor.a", name: "Ann", system: {resources: {health: {value: health}}}, items: [], effects: [],
      deleteEmbeddedDocuments: async (_type, ids) => { actor.effects = actor.effects.filter(({id}) => !ids.includes(id)); }};
    const made = (id, type, metadata={}) => ({id, name: id, documentName: "ActiveEffect", parent: actor, statuses: new Set([type]), system: {type}, flags: {wildpath: {conditionEffect: {metadata}}}});
    actor.effects = [...rows.map(([id, type, metadata]) => made(id, type, metadata)), made("wet", "wet")];
    await endMagicBy(actor.effects.at(-1), options, {game});
    return actor.effects.map(({id}) => id).filter(id => id !== "wet");
  };
  const spell = {tags: ["spell"]};
  const wakes = {...spell, endsWhen: ["damaged"]};
  assert.deepEqual(await left([["cast", "invisible", spell], ["cloak", "invisible", {tags: ["magical"]}], ["hiding", "invisible"], ["feature", "invisible", {tags: ["feature"]}],
    ["bless", "blessed", spell]]), ["hiding", "feature", "bless"]);
  assert.deepEqual(said.splice(0), ["<p>EndedEffects: wet | cast (Ann), cloak (Ann)</p>"], "the chat says so");
  assert.deepEqual(await left([["asleep", "unconscious", wakes], ["dream", "unconscious", spell], ["knocked", "unconscious", {endsWhen: ["damaged"]}]]), ["dream", "knocked"],
    "a sleep a wound would break; not one that has its own end, nor one no magic gave");
  const own = {endsWhen: [{when: "statusEnds", status: "slumber"}]};
  assert.deepEqual(await left([["deep", "unconscious", own], ["marker", "slumber", wakes]]), ["marker"], "a failed repeat's: the spell's by its marker, which then ends by its own rule");
  const poison = {endsWhen: ["damaged", {when: "statusEnds", status: "poisoned"}]};
  assert.deepEqual(await left([["drugged", "unconscious", poison], ["venom", "poisoned"], ["ray", "poisoned", spell]]), ["drugged", "venom", "ray"], "a poison's sleep beside a spell's Poisoned");
  assert.deepEqual(await left([["asleep", "unconscious", wakes], ["cast", "invisible", spell]], {health: 0}), ["asleep"], "at 0 Hit Points it stays down");
  for ( const over of [{on: false}, {options: {wildpath: {rollback: true}}}, {options: {wildpath: {settled: true}}}] ) {
    said.length = 0;
    assert.deepEqual(await left([["cast", "invisible", spell]], over), ["cast"], JSON.stringify(over));
    assert.deepEqual(said, []);
  }
});
