import {test} from "node:test";
import assert from "node:assert/strict";
import {validateActionDefinition} from "../module/helpers/action-definitions.mjs";
import {areaChoiceNames, areasEndedBy, createFoundryPersistentAreas, persistentAreaRegionData} from "../module/adapters/foundry-v14-persistent-areas.mjs";
import {areaEndings, convertItem} from "../scripts/content/dnd5e-to-wildpath.mjs";
import {assertReads} from "./fixtures/converter-reads.mjs";
import {v14Dimensions, v14SquareGrid} from "./fixtures/foundry-grids.mjs";
import {srdItem} from "./fixtures/packed.mjs";
import {withGet} from "./fixtures/collection.mjs";

// Gap-analysis framework 7 (F5c), first slice: a lasting area ended, or burnt in the fields reached, by another Action's
// area (`persistence.endsWhenReached`): a strong wind dispersing a cloud, fire burning webs.

const burn = (dice=[2, 4]) => ({schemaVersion: 1, id: "action:burning", label: "Burning", costs: {allOf: []},
  damage: [{id: "damage-1", expression: {type: "dice", number: dice[0], faces: dice[1]}, damageType: "fire", provenance: "spell-base"}]});
const burning = {duration: {unit: "round", value: 1}, triggers: [{on: ["turn.started"], action: burn()}]};
/** The validation errors' paths of an Action whose area (a 20-ft cube by default) lasts with this persistence. */
const reasons = (persistence, area={}) => validateActionDefinition({schemaVersion: 1, id: "action:webs", label: "Webs",
  costs: {allOf: []}, targeting: {type: "area"}, area: {shape: "cube", size: {value: 20, unit: "ft"}, persistence, ...area}})
  .errors.map(error => error.path);

test("endsWhenReached is validated: a predicate on the Action, reached fields only on a placed area without walls, leaves standing alone", () => {
  assert.deepEqual(reasons({endsWhenReached: [{actions: {tagsAny: ["wind"]}}]}), [], "a cloud a wind disperses");
  assert.deepEqual(reasons({endsWhenReached: [{actions: {tagsAny: ["damage:fire"]}, fields: "reached", leaves: burning}]}), [], "webs that burn");
  assert.deepEqual(reasons({endsWhenReached: [{actions: {tagsAny: ["wind"]}}]}, {shape: "emanation"}), [], "an emanation ends whole");
  for ( const bad of [{actions: {tagsAny: ["wind"]}}, [{}], [{actions: "wind"}], [{actions: {}, fields: "all"}], [{actions: {}, leaves: 3}],
    [{actions: {}, ends: true}]] ) {
    assert.deepEqual(reasons({endsWhenReached: bad}), ["area.persistence.endsWhenReached"], JSON.stringify(bad));
  }
  assert.ok(reasons({endsWhenReached: [{actions: {tagsAny: "wind"}}]}).some(path => path.startsWith("area.persistence.endsWhenReached.0.actions")),
    "its predicate is checked as any predicate");
  const reached = {endsWhenReached: [{actions: {}, fields: "reached"}]};
  assert.deepEqual(reasons(reached, {shape: "emanation"}), ["area.persistence.endsWhenReached.0.fields"], "an emanation's fields go with its Token");
  assert.deepEqual(reasons({...reached, onObject: "object"}), ["area.persistence.endsWhenReached.0.fields"], "nor one cast on an object");
  assert.deepEqual(reasons({...reached, blocks: ["move"]}, {shape: "wall", size: {value: 30, unit: "ft"}}), ["area.persistence.endsWhenReached.0.fields"],
    "a wall's walls stand on its whole outline");
  for ( const own of [{concentration: true}, {blocks: ["move"]}, {endsWhen: "sourceDies"}, {endsWhenReached: []}] ) {
    assert.deepEqual(reasons({endsWhenReached: [{actions: {}, fields: "reached", leaves: {...burning, ...own}}]}), ["area.persistence.endsWhenReached.0.leaves"],
      JSON.stringify(own));
  }
  assert.deepEqual(reasons({endsWhenReached: [{actions: {}, leaves: {duration: {unit: "minute", value: 1}}}]}), ["area.persistence.endsWhenReached.0.leaves.duration"],
    "what it leaves is checked as any lasting area");
});

/**
 * A square 100-px, 5-ft grid Scene of 1x1 creature Tokens (`[id, x, y]` in pixels) and its lasting areas; Regions made on
 * it are kept in `scene.regions` and deleted from there.
 */
function world(tokens) {
  const scene = {id: "scene", grid: v14SquareGrid(),
  dimensions: v14Dimensions(),
  walls: [], regions: [],
  async createEmbeddedDocuments(type, data) {
    return data.map(entry => region(scene, `made-${scene.regions.length}`, entry.flags.wildpath.area, entry));
  }};
  const list = tokens.map(([id, x, y]) => {
    const token = {id, uuid: `Scene.scene.Token.${id}`, x, y, width: 1, height: 1, elevation: 0, parent: scene,
      actor: {id, uuid: `Actor.${id}`, statuses: new Set(), effects: []},
      getCenterPoint: (p=token) => ({x: p.x + 50, y: p.y + 50}),
      getOccupiedGridSpaceOffsets: (p=token) => [{i: p.y / 100, j: p.x / 100}]};
    return token;
  });
  scene.tokens = withGet(list);
  return scene;
}

/** A Region of `scene` holding a lasting area's flag. */
function region(scene, id, area, data={}) {
  const made = {...data, id, parent: scene, shapes: data.shapes ?? [], flags: {wildpath: {area}},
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

/** A placed lasting area cast by "caster" over `fields` (`[row, column]`), with this persistence. */
const placed = (scene, id, fields, persistence, extra={}) => region(scene, id, {schemaVersion: 1, label: id, actionDefinitionId: `action:${id}`,
  topology: "square", fields: fields.map(([x, y]) => ({x, y})), shape: "cube", size: 10, attached: false, band: {bottom: null, top: null},
  sourceTokenId: "caster", sourceActorRef: "Actor.caster", createdAt: null, applied: {}, castLevel: 2,
  persistence: {oncePerTurn: false, concentration: false, duration: null, triggers: [], ...persistence}, ...extra});

/** The areas adapter of `scene`, on the active GM (`gm` false: another client). */
function adapter(scene, {gm=true}={}) {
  const game = {user: {id: "gm"}, users: {activeGM: {id: gm ? "gm" : "other"}}, combat: null, combats: [],
    scenes: Object.assign([scene], {get: () => scene})};
  return createFoundryPersistentAreas({game, logger: {warn() {}}, coordinator: {resolveAuthorityAction: async () => ({ok: false})},
    resolveAction: async () => ({ok: false, reason: "not run here"})});
}

/** A completed Action (`definition`) whose area covered `fields` (`[row, column]`) of the Scene. */
const reaching = (definition, ...footprints) => ({options: {areaFootprints: {sceneId: "scene",
  footprints: footprints.map(fields => ({topology: "square", fields: fields.map(([x, y]) => ({x, y}))}))}},
state: {actionDefinition: definition, configuration: null}});
const action = (tags, damageType=null) => ({schemaVersion: 1, id: "action:reaching", label: "Reaching", costs: {allOf: []}, tags,
  ...(damageType ? {damage: [{id: "d", expression: {type: "constant", value: 1}, damageType}]} : {})});
const block = (row, column, size=2) => Array.from({length: size * size}, (_, index) => [row + Math.floor(index / size), column + (index % size)]);
const fieldsOf = entry => entry.flags.wildpath.area.fields.map(({x, y}) => [x, y]);

test("an Action whose area reaches a cloud a strong wind disperses ends it whole; another Action, or a wind elsewhere, leaves it", async () => {
  const scene = world([["caster", 0, 0]]);
  const fog = placed(scene, "fog", block(4, 4, 4), {endsWhenReached: [{actions: {tagsAny: ["wind"]}}]});
  const areas = adapter(scene);
  await areas.reach(reaching(action(["spell"], "fire"), block(4, 4)));
  await areas.reach(reaching(action(["wind"]), block(10, 10)));
  assert.deepEqual(scene.regions, [fog], "fire, and a wind that misses it, leave the cloud");
  await adapter(scene, {gm: false}).reach(reaching(action(["wind"]), [[7, 7]]));
  assert.deepEqual(scene.regions, [fog], "only the active GM ends it");
  await areas.reach(reaching(action(["spell", "wind"]), [[0, 0]], [[7, 7]]));
  assert.deepEqual(scene.regions, [], "one placement of several touching its corner disperses all of it");
});

test("fire reaching webs burns the fields it reaches, freeing whoever stood there, and leaves them burning; all of them ends the webs", async () => {
  const scene = world([["caster", 0, 0], ["held", 400, 400], ["kept", 500, 500]]);
  const restrained = {id: "r", flags: {wildpath: {conditionEffect: {metadata: {regionId: "webs"}}}}, statuses: new Set(["restrained"])};
  scene.tokens.get("held").actor.effects.push(restrained);
  scene.tokens.get("held").actor.deleteEmbeddedDocuments = async (type, ids) => {
    scene.tokens.get("held").actor.effects = scene.tokens.get("held").actor.effects.filter(effect => !ids.includes(effect.id));
  };
  const webs = placed(scene, "webs", block(4, 4), {endsWhenReached: [{actions: {tagsAny: ["damage:fire"]}, fields: "reached", leaves: burning}],
    triggers: [{on: ["area.entered"], action: {...burn(), effects: [{id: "e", type: "condition", conditionId: "restrained",
      metadata: {endsWhen: "leavesArea"}}]}}]});
  const areas = adapter(scene);
  // Untagged, its fire part still counts as fire; it reaches the webs' top-left field only.
  await areas.reach(reaching(action(["spell"], "fire"), [[3, 3], [3, 4], [4, 3], [4, 4]]));
  assert.deepEqual(fieldsOf(webs), [[4, 5], [5, 4], [5, 5]], "the reached field burns away, the rest stays");
  assert.deepEqual(webs.shapes, [{type: "grid", offsets: [{i: 4, j: 5}, {i: 5, j: 4}, {i: 5, j: 5}]}], "redrawn");
  assert.deepEqual(scene.tokens.get("held").actor.effects, [], "the creature in the burnt field is no longer held");
  const [fire] = scene.regions.filter(entry => entry !== webs);
  assert.deepEqual(fieldsOf(fire), [[4, 4]], "burning where the webs were");
  assert.deepEqual([fire.flags.wildpath.area.persistence.duration, fire.flags.wildpath.area.persistence.triggers, fire.flags.wildpath.area.castLevel,
    fire.flags.wildpath.area.parentRegionId, fire.name], [{unit: "round", value: 1}, burning.triggers, 2, undefined, "Burning"],
  "for a round, standing alone as its caster's, dealing its fire to a creature starting its turn there");
  await areas.reach(reaching(action(["spell", "damage:cold"]), block(4, 4)));
  assert.equal(scene.regions.length, 2, "cold does not burn webs");
  const named = world([["caster", 0, 0]]);
  placed(named, "webs", block(4, 4), {endsWhenReached: [{actions: {tagsAny: ["damage:fire"]}, leaves: {surface: "fire", ...burning}}]});
  await adapter(named).reach(reaching(action(["damage:fire"]), block(4, 4)));
  assert.deepEqual(named.regions.map(({name}) => name), ["WILDPATH.SURFACE.Kind.Fire"], "a surface goes by its own name");
  await areas.reach(reaching(action(["damage:fire"]), block(3, 3, 4)));
  assert.ok(!scene.regions.includes(webs), "every field reached: the webs end");
  assert.deepEqual(scene.regions.filter(entry => entry !== fire).map(fieldsOf), [[[4, 5], [5, 4], [5, 5]]], "and their last fields burn");
});

test("an attached area loses no fields: reached, it ends whole; with its caster gone, what it leaves is not made", async () => {
  const scene = world([["caster", 0, 0]]);
  placed(scene, "aura", [[0, 1]], {endsWhenReached: [{actions: {tagsAny: ["damage:fire"]}, fields: "reached", leaves: burning}]}, {attached: true,
    shape: "emanation", size: 5});
  await adapter(scene).reach(reaching(action([], "fire"), [[0, 1]]));
  assert.deepEqual(scene.regions.map(entry => [entry.flags.wildpath.area.shape, fieldsOf(entry)]), [["radial", block(-1, -1, 3).filter(([x, y]) => x || y)]],
    "ended whole, leaving its burning as a placed area over all it covered around its Token, not only the field reached");
  const lone = world([]);
  placed(lone, "webs", block(4, 4), {endsWhenReached: [{actions: {tagsAny: ["damage:fire"]}, fields: "reached", leaves: burning}]});
  await adapter(lone).reach(reaching(action([], "fire"), block(4, 4)));
  assert.deepEqual(lone.regions, [], "no caster's Token, nothing left");
});

test("a drawn damage part reaches only when a creature drew it; an area ended whole leaves its area over every field", async () => {
  const scene = world([["caster", 0, 0]]);
  const webs = placed(scene, "webs", block(4, 4), {endsWhenReached: [{actions: {tagsAny: ["damage:fire"]}, fields: "reached", leaves: burning}]});
  const areas = adapter(scene);
  const drawnBy = parts => ({...reaching(action(["spell"], "fire"), [[4, 4]]), state: {actionDefinition: action(["spell"], "fire"),
    configuration: null, results: {drawResolution: {parts}}}});
  await areas.reach(drawnBy({d: []}));
  assert.deepEqual(scene.regions, [webs], "a fire ray nobody drew burns nothing");
  await areas.reach(drawnBy({d: ["Actor.a"]}));
  assert.deepEqual(fieldsOf(webs), [[4, 5], [5, 4], [5, 5]], "drawn by a creature, it burns");
  const lone = world([["caster", 0, 0]]);
  placed(lone, "cube", block(4, 4), {endsWhenReached: [{actions: {tagsAny: ["damage:fire"]}, leaves: burning}]});
  await adapter(lone).reach(reaching(action([], "fire"), [[4, 4]]));
  assert.deepEqual(lone.regions.map(fieldsOf), [block(4, 4)], "one corner reached ends it whole, and what it leaves covers all four fields");
});

// The converter's read (areaEndings), on wording written for these fixtures, and the converted SRD documents.
test("the converter reads a strong wind dispersing an area and a damage type burning it away", () => {
  const definition = {id: "action:nest", label: "Nest", tags: ["spell"]};
  assertReads(text => areaEndings(text, definition), {
    reads: [
      {name: "wind", text: "The mist stays for the duration or until a strong wind (such as @UUID[Compendium.x.Item.y]{Gust of Wind}) disperses it.",
        expected: [{actions: {tagsAny: ["wind"]}}]},
      {name: "burns", text: "Every 5-foot square of silk exposed to fire burns away in 2 rounds, dealing 1d6 Fire damage to any creature that "
        + "starts its turn in the fire.", expected: [{actions: {tagsAny: ["damage:fire"]}, fields: "reached", leaves: {surface: "fire", duration: {unit: "round", value: 2},
        triggers: [{on: ["turn.started"], action: {schemaVersion: 1, id: "action:nest:fire", label: "Nest", costs: {allOf: []}, tags: ["spell"],
          damage: [{id: "damage-1", expression: {type: "dice", number: 1, faces: 6}, damageType: "fire", provenance: "spell-base"}]}}]}}]}],
    misses: [
      {name: "a current, not a wind", text: "It lasts until a strong current disperses the ink."},
      {name: "wind that disperses nothing", text: "A strong wind blows through the area."},
      {name: "not a damage type", text: "Each cube exposed to sunlight burns away in 1 round, dealing 1d4 Radiant damage to any creature that starts its turn in the sunlight."},
      {name: "burning that harms no one", text: "Webs exposed to fire burn away instantly."}]});
});

test("a spell that disperses gas is a wind; its cloud's own wording leaves it untagged", () => {
  const SRD = {license: "CC-BY-4.0", rules: "2024", book: ""};
  const spell = (name, text) => convertItem({_id: `test${name.replaceAll(" ", "")}`.padEnd(16, "0").slice(0, 16), name, type: "spell",
    system: {source: SRD, identifier: name.toLowerCase().replaceAll(" ", "-"), level: 2, school: "evo", preparation: {mode: "prepared"},
      properties: ["concentration"], activation: {type: "action"}, range: {value: "120", units: "ft"}, duration: {value: "1", units: "hour"},
      description: {value: text}, target: {template: {type: "sphere", size: "20"}, affects: {}},
      activities: {a: {_id: "actutility", type: "utility", sort: 0, activation: {type: "action", override: false}, range: {override: false},
        target: {override: false, template: {}, affects: {}}, duration: {units: "inst", override: false}, effects: [], consumption: {targets: []}}}}})
    .items[0].system.definition;
  const mist = spell("Test Mist", "<p>The Sphere is Heavily Obscured. It lasts until a strong wind disperses it.</p>");
  assert.deepEqual(mist.area.persistence.endsWhenReached, [{actions: {tagsAny: ["wind"]}}]);
  assert.ok(!mist.tags.includes("wind"), "a cloud's wording is no wind");
  assert.equal(validateActionDefinition(mist).ok, true);
  assert.ok(spell("Test Gale", "<p>The gale disperses gas or vapor in the Sphere.</p>").tags.includes("wind"));
});

test("the SRD's clouds end in a strong wind, Gust of Wind is one, and Web burns where fire reaches it", () => {
  for ( const file of ["fog-cloud-phbsplFogCloud00", "cloudkill-phbsplCloudkill0", "stinking-cloud-create-cloud-phbsplStinkingCl",
    "incendiary-cloud-create-cloud-phbsplIncendiary"] ) {
    assert.deepEqual(srdItem(file).system.definition.area.persistence.endsWhenReached, [{actions: {tagsAny: ["wind"]}}], file);
  }
  assert.ok(srdItem("gust-of-wind-phbsplGustofWind").system.definition.tags.includes("wind"));
  const web = srdItem("web-phbsplWeb0000000");
  const [ending] = web.system.definition.area.persistence.endsWhenReached;
  assert.deepEqual([ending.actions, ending.fields, ending.leaves.duration, ending.leaves.triggers[0].on, ending.leaves.triggers[0].action.damage[0].expression],
    [{tagsAny: ["damage:fire"]}, "reached", {unit: "round", value: 1}, ["turn.started"], {type: "dice", number: 2, faces: 4}]);
  assert.ok(!web.flags.wildpath.conversion.notes.some(note => note.startsWith("damage:")), "its burning is no longer by hand");
  assert.equal(validateActionDefinition(web.system.definition).ok, true);
});

test("fire that hits a creature in webs burns those under it; a miss, a creature outside, a wind and an area's own trigger do not", async () => {
  const struck = async (tokenId, {tags=["spell"], type="fire", hit=true, attack=true, dealt={}, options={}, ends=["damage:fire"]}={}) => {
    const scene = world([["caster", 0, 0], ["held", 400, 400], ["free", 900, 900]]);
    const webs = placed(scene, "webs", block(4, 4), {endsWhenReached: [{actions: {tagsAny: ends}, fields: "reached"}]});
    const target = {id: tokenId, tokenId, tokenRef: `Scene.scene.Token.${tokenId}`};
    await adapter(scene).reach({options, state: {source: {tokenRef: "Scene.scene.Token.caster"}, configuration: null, targets: [target],
      completedTargets: [target], actionDefinition: {...action(tags, type), ...(attack ? {attack: {type: "ranged", statistic: "spell"}} : {save: {ability: "agility"}})},
      results: {attackResolution: {hits: hit ? [{target}] : []}, damageResolution: {results: hit ? [{target, byDamageType: dealt}] : []}}}});
    return fieldsOf(webs).length;
  };
  assert.equal(await struck("held"), 3, "a hit");
  assert.equal(await struck("held", {attack: false}), 3, "a save against it, whatever was rolled");
  assert.equal(await struck("held", {hit: false}), 4, "a miss");
  assert.equal(await struck("free"), 4, "a creature outside");
  assert.equal(await struck("held", {type: "cold"}), 4, "another damage type");
  assert.equal(await struck("held", {type: "slashing", dealt: {slashing: 6, fire: 7}}), 3, "a sword whose fire a rule added");
  assert.equal(await struck("held", {tags: ["wind"], ends: ["wind"]}), 4, "a wind with no area");
  assert.equal(await struck("held", {options: {parentArea: {}}}), 4, "a lasting area's own trigger");
});

test("two areas of one name are told apart in a choice by how far off and which way each lies, and numbered when that is the same too", t => {
  t.after(() => { delete globalThis.game; });
  globalThis.game = {i18n: {localize: key => key.split(".").at(-1), format: (key, {label, distance, heading}) => `${label}, ${distance} ft. ${heading}`}};
  const scene = world([["caster", 500, 500]]);
  const areas = [["web", block(8, 5)], ["other", block(5, 1)], ["again", block(5, 1)], ["fog", block(1, 1)]].map(([id, fields]) => {
    const made = placed(scene, id, fields, {});
    made.flags.wildpath.area.label = (id === "fog") ? "Fog" : "Web";
    return {region: made, flag: made.flags.wildpath.area};
  });
  const names = [...areaChoiceNames(scene.tokens.get("caster"), areas).values()];
  assert.equal(new Set(names).size, 4, names.join());
  assert.equal(names[3], "Fog", "one of its name needs no more");
  assert.deepEqual(names[1].replace("(1)", ""), names[2].replace("(2)", ""));
  assert.match(names[0], /^Web, \d+ ft\. (north|south|east|west)+$/);
});

test("an area aimed at in place of a creature ends by anything it names, or loses the field nearest its user (Disintegrate at a Wall of Force)", async () => {
  const scene = world([["caster", 0, 0]]);
  const force = placed(scene, "force", block(4, 4), {endsWhenReached: [{actions: {tagsAny: ["spell:disintegrate"]}}]});
  const webs = placed(scene, "webs", block(4, 4), {endsWhenReached: [{actions: {tagsAny: ["damage:fire"]}, fields: "reached"}]});
  const ray = (tags, type, extra={}) => ({...action(tags, type), range: {type: "ranged", normal: {value: 60, unit: "ft"}}, targeting: {type: "single", required: true}, ...extra});
  const caster = scene.tokens.get("caster");
  const offered = definition => areasEndedBy(caster, definition).map(({region: {id}}) => id);
  assert.deepEqual(offered(ray(["spell", "spell:disintegrate"], "force")), ["force"]);
  assert.deepEqual(offered(ray(["spell"], "fire")), ["webs"], "a Fire Bolt can be aimed at webs");
  assert.deepEqual(offered(ray(["spell:disintegrate"], "force", {range: {type: "ranged", normal: {value: 10, unit: "ft"}}})), [], "out of range");
  assert.deepEqual(offered(ray(["spell:disintegrate"], "force", {targeting: {type: "area"}})), [], "an area Action reaches with its own area");
  assert.deepEqual(offered(ray([], "fire", {range: {type: "special"}})), [], "a smite's damage, whose range is its weapon's hit, is aimed at no web across the map");
  assert.deepEqual(offered(ray(["spell:disintegrate"], null, {range: undefined})), ["force"], "one with no range reaches any");
  force.visibility = 1;
  assert.deepEqual(offered(ray(["spell:disintegrate"], "force")), [], "one only the GM sees is not told");
  assert.deepEqual(areasEndedBy(caster, ray(["spell:disintegrate"], "force"), {hidden: true}).length, 1);
  const aim = (definition, regionId) => adapter(scene).reach({options: {aimedArea: {sceneId: "scene", regionId}},
    state: {source: {tokenRef: "Scene.scene.Token.caster"}, actionDefinition: definition, configuration: null}});
  await aim(ray(["spell"], "fire"), "webs");
  assert.deepEqual(fieldsOf(webs), [[4, 5], [5, 4], [5, 5]], "the web nearest the caster burns, the rest and the wall over it stay");
  await aim(ray(["spell:disintegrate"], "force"), "force");
  assert.deepEqual(scene.regions, [webs]);
});

test("an area's layers end one at a time, in order, each by what it names and enough damage; the area with its last (Prismatic Wall)", async t => {
  const said = [];
  Object.assign(globalThis, {ChatMessage: {create: async ({content}) => said.push(content)}, foundry: {utils: {escapeHTML: text => text}}});
  t.after(() => { delete globalThis.ChatMessage; delete globalThis.foundry; });
  const scene = world([["caster", 0, 0]]);
  const trigger = (id, label) => ({id, on: ["area.entered"], action: {...burn(), id: `action:${id}`, label}});
  const wall = placed(scene, "wall", block(4, 4), {triggers: [trigger("red", "Red"), trigger("orange", "Orange")], endsWhenReached: [
    {actions: {tagsAny: ["damage:cold"]}, damage: 25, layer: "red"}, {actions: {tagsAny: ["wind"]}, layer: "orange"}]});
  const game = {user: {id: "gm"}, users: {activeGM: {id: "gm"}}, combat: null, combats: [], scenes: Object.assign([scene], {get: () => scene}),
    i18n: {format: (key, data) => `${key}|${data.layer}`}};
  const areas = createFoundryPersistentAreas({game, logger: {warn() {}}, coordinator: {}, resolveAction: async () => ({ok: false})});
  const standing = () => wall.flags.wildpath.area.persistence.triggers.filter(({on}) => on.length).map(({id}) => id);
  const cold = (amount, damageType="cold") => {
    const event = reaching(action([], damageType), [[4, 4]]);
    event.state.input = {damage: {components: [{amount, damageType}]}};
    return event;
  };
  await areas.reach(reaching(action(["wind"]), [[4, 4]]));
  assert.deepEqual(standing(), ["red", "orange"], "a wind does nothing while the first layer stands");
  await areas.reach(cold(24));
  await areas.reach(cold(40, "fire"));
  assert.deepEqual(standing(), ["red", "orange"], "too little, or another type");
  await areas.reach(cold(25));
  assert.deepEqual(standing(), ["orange"]);
  assert.equal(wall.flags.wildpath.area.persistence.triggers.length, 2, "each trigger keeps its place, which its records name");
  await areas.reach(cold(60));
  assert.deepEqual(standing(), ["orange"], "what ended the first does nothing to the second");
  await areas.reach(reaching(action(["wind"]), [[4, 4]]));
  assert.deepEqual(scene.regions, [], "its last layer gone, so is the wall");
  assert.deepEqual(said, ["<p>WILDPATH.AREA.LayerGone|Red</p>", "<p>WILDPATH.AREA.LastLayerGone|Orange</p>"]);
});

test("an area that grows when it is reached spreads all round instead of ending (a mold fed by fire)", async () => {
  const scene = world([["caster", 0, 0]]);
  const mold = placed(scene, "mold", [[4, 4]], {endsWhenReached: [{actions: {tagsAny: ["damage:fire"]}, grows: 5}, {actions: {tagsAny: ["damage:cold"]}}]});
  await adapter(scene).reach(reaching(action([], "fire"), [[4, 4]]));
  assert.deepEqual(fieldsOf(mold).sort(), block(3, 3, 3).sort());
  await adapter(scene).reach(reaching(action([], "cold"), [[3, 3]]));
  assert.deepEqual(scene.regions, [], "and cold ends it");
});

test("a layer names a trigger, and an entry does one thing", () => {
  const triggers = [{id: "red", on: ["area.entered"], action: burn()}];
  assert.deepEqual(reasons({triggers, endsWhenReached: [{actions: {}, damage: 25, layer: "red"}]}), []);
  assert.deepEqual(reasons({endsWhenReached: [{actions: {}, grows: 10}]}), []);
  for ( const bad of [{layer: "blue"}, {layer: "red", fields: "reached"}, {grows: 0}, {grows: 5, layer: "red"}, {damage: -1}] ) {
    assert.deepEqual(reasons({triggers, endsWhenReached: [{actions: {}, ...bad}]}), ["area.persistence.endsWhenReached"], JSON.stringify(bad));
  }
  assert.deepEqual(reasons({endsWhenReached: [{actions: {}, grows: 5}]}, {shape: "emanation"}), ["area.persistence.endsWhenReached.0.grows"]);
});

test("the SRD's Wall of Force ends by Disintegrate, and Prismatic Wall's seven layers each by its own row, Dispel Magic only the last", () => {
  const force = srdItem("wall-of-force-panels").system.definition.area.persistence;
  assert.deepEqual([force.endsWhenReached, force.dispellable], [[{actions: {tagsAny: ["spell:disintegrate"]}}], false]);
  const prism = srdItem("prismatic-wall-create-wall").system.definition;
  assert.deepEqual(prism.area.persistence.endsWhenReached.map(({actions, damage, layer}) => [layer, actions.tagsAny[0], damage]), [
    ["red", "damage:cold", 25], ["orange", "wind", undefined], ["yellow", "damage:force", 60], ["green", "spell:passwall", undefined],
    ["blue", "damage:fire", 25], ["indigo", "spell:daylight", undefined], ["violet", "spell:dispel-magic", undefined]]);
  assert.deepEqual([prism.area.persistence.dispellable, validateActionDefinition(prism).ok], [false, true]);
});

test("an emanation left where it is stands there from then on, its creature in it, for its own time (closing an Eversmoking Bottle)", async () => {
  const scene = world([["caster", 400, 400]]);
  const smoke = placed(scene, "smoke", [], {obscures: "heavily", clock: {every: {value: 1, units: "minutes"}, resize: {size: 10, max: 120}}},
    {attached: true, shape: "emanation", size: 5});
  Object.assign(smoke, {visibility: 1, hidden: true});
  await adapter(scene).move({options: {areaMove: {sceneId: "scene", regionId: "smoke", fields: [], detach: {duration: {unit: "round", value: 100}}}}});
  const {area} = smoke.flags.wildpath;
  assert.deepEqual([area.attached, area.shape, area.persistence.clock, area.persistence.duration, smoke.attachment], [false, "radial", null, {unit: "round", value: 100}, {token: null}]);
  assert.deepEqual([smoke.visibility, smoke.hidden], [2, false], "seen by everyone, though its creature was hidden");
  assert.deepEqual(fieldsOf(smoke).sort(), block(3, 3, 3).sort(), "around where its creature stood, that space too");
  Object.assign(scene.tokens.get("caster"), {x: 900, y: 900});
  assert.equal(fieldsOf(smoke).length, 9, "walking off leaves it");
});

test("a fixed emanation is placed around its caster and stays there (Globe of Invulnerability)", () => {
  const scene = world([["caster", 400, 400]]);
  const make = persistence => persistentAreaRegionData({sourceToken: scene.tokens.get("caster"), placement: {sceneId: "scene", sourceTokenId: "caster",
    footprint: {topology: "square", fields: []}, definition: {id: "action:globe", area: {shape: "emanation", size: {value: 5}, persistence}}}});
  const globe = make({fixed: true});
  assert.deepEqual([globe.attachment.token, globe.flags.wildpath.area.attached, globe.flags.wildpath.area.fields.length, globe.shapes[0].offsets.length], [null, false, 9, 9]);
  assert.equal(make({}).attachment.token, "caster");
  assert.deepEqual(reasons({fixed: true}, {shape: "emanation"}), []);
  assert.deepEqual(reasons({fixed: true}), ["area.persistence.fixed"], "a placed area already stands");
  const moving = moveArea => validateActionDefinition({schemaVersion: 1, id: "action:close", label: "Close", costs: {allOf: []}, targeting: {type: "none"}, moveArea}).ok;
  assert.deepEqual([moving({of: "a", detach: {}}), moving({of: "a", detach: {duration: {unit: "round", value: 100}}}), moving({of: "a", detach: {duration: 5}}),
    moving({of: "a", distance: 5, detach: {}})], [true, true, false, false]);
  assert.equal(srdItem("globe-of-invulnerability").system.definition.area.persistence.fixed, true);
  assert.deepEqual(srdItem("eversmoking-bottle-close").system.definition.moveArea, {of: "action:srd-eversmoking-bottle-open-bottle", detach: {duration: {unit: "round", value: 100}}});
});
