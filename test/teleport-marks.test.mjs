import {test} from "node:test";
import assert from "node:assert/strict";
import {createFoundryTeleports, markedRegions} from "../module/adapters/foundry-v14-teleport.mjs";
import {validateActionDefinition} from "../module/helpers/action-definitions.mjs";

/** A square Scene of 100-pixel, 5-foot fields with Medium Tokens `{id: [x, y]}` and Regions `{mark, places: [[x, y]]}`. */
function scene(id, tokens={}, regions=[]) {
  const grid = {type: 1, size: 100, distance: 5, isSquare: true, getOffset: point => ({i: Math.floor(point.y / 100), j: Math.floor(point.x / 100)}),
    getTopLeftPoint: offset => ({x: offset.j * 100, y: offset.i * 100}), measurePath: () => ({distance: 0})};
  const result = {id, grid, dimensions: {sceneRect: {contains: () => true}}, tokens: [], levels: [{id: `${id}-ground`}], pulled: []};
  const tokenAt = (tokenId, x, y) => ({id: tokenId, name: tokenId, x, y, width: 1, height: 1, elevation: 0, level: `${id}-ground`, parent: result, updates: [],
    actor: {uuid: `Actor.${tokenId}`, statuses: new Set(), effects: []},
    testUserPermission: user => user.owns.split(" ").includes(tokenId),
    getCenterPoint(data={}) { return {x: (data.x ?? this.x) + 50, y: (data.y ?? this.y) + 50}; },
    getOccupiedGridSpaceOffsets(data={}) { return [grid.getOffset({x: (data.x ?? this.x) + 1, y: (data.y ?? this.y) + 1})]; },
    async update(data, operation) { this.updates.push({data, operation}); Object.assign(this, data); }});
  result.tokens = Object.entries(tokens).map(([tokenId, [x, y]]) => tokenAt(tokenId, x, y));
  result.tokens.get = tokenId => result.tokens.find(token => token.id === tokenId);
  result.pullUsers = (users, view) => result.pulled.push([users.map(user => user.id), view]);
  result.regions = regions.map(({mark, places=[], flags={}}, index) => {
    let next = 0;
    const place = token => { const [x, y] = places[next++ % places.length]; return {...token, x, y, elevation: 0, level: `${id}-ground`, parent: result}; };
    return {id: `${id}-region${index}`, parent: result, flags: {wildpath: {mark, ...flags}}, levels: new Set(), includedInLevel: () => true,
      spawnTokens: async ([token], {create}) => { assert.equal(create, false, "only looked for, never written"); return places.length ? [place(token)] : []; },
      teleportToken: async token => {
        const {x, y} = place(token);
        token.parent.tokens.splice(token.parent.tokens.indexOf(token), 1);
        result.tokens.push(tokenAt(token.id, x, y));
        return result.tokens.at(-1);
      }};
  });
  return result;
}

const run = (scenes, teleport, {state={}, options={}, user="gm", random, users=[]}={}) => {
  const game = {user: {id: user}, users: Object.assign([...users], {activeGM: {id: "gm"}}), scenes: Object.assign([...scenes], {get: id => scenes.find(each => each.id === id)})};
  const teleports = createFoundryTeleports({game, logger: {warn() {}}, ...(random ? {random} : {})});
  const go = (extra={}) => teleports.toMarks({state: {actionDefinition: {teleport, ...(state.definition ?? {})}, source: {tokenId: "hero"}, targets: [], ...state, ...extra}, options});
  return {go, teleports};
};
const at = ({x, y}) => [x, y];

test("its user goes to a free place in the first marked Region, displaced, spending no movement", async () => {
  const where = scene("here", {hero: [0, 0], orc: [500, 500]}, [{mark: "Elsewhere", places: [[900, 900]]}, {mark: " Gate ", places: [[500, 500], [600, 500]]}]);
  await run([where], {to: {marks: ["gate"]}}).go();
  const hero = where.tokens.get("hero");
  assert.deepEqual(at(hero), [600, 500], "not onto the orc");
  assert.deepEqual(hero.updates[0].operation, {movement: {hero: {waypoints: [{x: 600, y: 500, elevation: 0, level: "here-ground", action: "displace"}], showRuler: false}},
    wildpath: {movementKind: "teleport"}});
  assert.equal((await run([where], {to: {marks: ["gate"]}}, {user: "player"}).go()).length, 0, "only the active GM moves it");
});

test("who targets: each whose save failed, never its user; a success, a miss and a full Region keep them", async () => {
  const tokens = {hero: [0, 0], failed: [100, 0], saved: [200, 0]};
  const target = tokenId => ({tokenId});
  const results = {saveResolution: {results: [{ok: true, success: false, target: target("failed")}, {ok: true, success: true, target: target("saved")}]}};
  const where = scene("here", tokens, [{mark: "cell", places: [[900, 900]]}]);
  await run([where], {to: {marks: ["cell"]}, who: "targets"}, {state: {definition: {save: {}}, results, targets: [target("failed"), target("saved")]}}).go();
  assert.deepEqual(where.tokens.map(at), [[0, 0], [900, 900], [200, 0]]);
  await run([where], {to: {marks: ["cell"]}, who: "targets"}, {state: {definition: {attack: {}}, results: {attackResolution: {hits: [{target: target("saved")}]}}}}).go();
  assert.deepEqual(at(where.tokens.get("saved")), [200, 0], "the one place is taken, so it stays");
  await run([where], {to: {marks: ["cell"]}}, {state: {definition: {check: {}}, results: {checkResolution: {success: false}}}}).go();
  assert.deepEqual(at(where.tokens.get("hero")), [0, 0], "a failed check opens no way");
});

test("random: any marked Region; a party goes to one together, each target alone draws its own", async () => {
  const rooms = () => scene("here", {hero: [0, 0], friend: [100, 0], other: [200, 0]}, [{mark: "a", places: [[1000, 0], [1100, 0], [1200, 0]]}, {mark: "b", places: [[2000, 0], [2100, 0], [2200, 0]]}]);
  const draws = (...values) => () => values.shift();
  const state = {targets: [{tokenId: "friend"}, {tokenId: "other"}]};
  const together = rooms();
  await run([together], {to: {marks: ["a", "b"], random: true}, withTargets: true}, {state, random: draws(0.9, 0.1)}).go();
  assert.deepEqual(together.tokens.map(at), [[2000, 0], [2100, 0], [2200, 0]]);
  const apart = rooms();
  await run([apart], {to: {marks: ["a", "b"], random: true}, who: "targets"}, {state, random: draws(0.9, 0.1, 0.1, 0.9)}).go();
  assert.deepEqual(apart.tokens.map(at), [[0, 0], [2000, 0], [1000, 0]]);
});

test("a mark no Region of this Scene has is looked for in the others, and its player follows it there", async () => {
  const here = scene("here", {hero: [0, 0], orc: [300, 0]}, [{mark: "yard", places: [[700, 0]]}]);
  const far = scene("far", {}, [{mark: "vault", places: [[400, 400]]}, {mark: "yard", places: [[100, 100]]}]);
  assert.deepEqual(markedRegions(["yard", "vault"], here, [here, far]).map(region => region.id), ["here-region0", "far-region0"]);
  const users = [{id: "player", active: true, viewedScene: "here", owns: "hero"}, {id: "watcher", active: true, viewedScene: "here", owns: "orc"}, {id: "gm", active: true, isGM: true, viewedScene: "here"}];
  await run([here, far], {to: {marks: ["vault"]}}, {users}).go();
  assert.deepEqual([here.tokens.map(token => token.id), far.tokens.map(token => [token.id, ...at(token)])], [["orc"], [["hero", 400, 400]]]);
  assert.deepEqual(far.pulled, [[["player"], {controlledTokens: ["hero"], level: "far-ground"}]]);
});

test("a mount sent to another Scene takes the view of its riders' players along", async () => {
  const here = scene("here", {horse: [0, 0], hero: [0, 0], orc: [300, 0]});
  here.tokens.get("hero").flags = {wildpath: {mount: "horse"}};
  const far = scene("far", {}, [{mark: "vault", places: [[400, 400]]}]);
  const users = [{id: "rider", active: true, viewedScene: "here", owns: "hero"}, {id: "both", active: true, viewedScene: "here", owns: "horse hero"},
    {id: "watcher", active: true, viewedScene: "here", owns: "orc"}];
  await run([here, far], {to: {marks: ["vault"]}, who: "targets"}, {users, state: {targets: [{tokenId: "horse"}]}}).go();
  assert.deepEqual(far.pulled.map(([ids]) => ids), [["rider", "both"]]);
});

test("a lasting area it arrived in does not send it on until it has moved; its own Action does", async () => {
  const where = scene("here", {hero: [0, 0]}, [{mark: "a", places: [[1000, 0], [1100, 0], [1200, 0]]}]);
  const {go, teleports} = run([where], {to: {marks: ["a"]}, who: "targets"}, {state: {targets: [{tokenId: "hero"}]}, options: {parentArea: {}}});
  const hero = where.tokens.get("hero");
  await go();
  await go();
  assert.equal(hero.updates.length, 1);
  hero.x = 0;
  await go();
  assert.equal(hero.updates.length, 2);
  await teleports.toMarks({state: {actionDefinition: {teleport: {to: {marks: ["a"]}}}, source: {tokenId: "hero"}}});
  assert.equal(hero.updates.length, 3);
});

test("back at the place it arrived at after moving off, a lasting area sends it on again", async () => {
  const where = scene("here", {hero: [0, 0]}, [{mark: "a", places: [[1000, 0], [1100, 0]]}]);
  const {go, teleports} = run([where], {to: {marks: ["a"]}, who: "targets"}, {state: {targets: [{tokenId: "hero"}]}, options: {parentArea: {}}});
  const hero = where.tokens.get("hero");
  await go();
  teleports.onTokenUpdated(hero, {x: 1000});
  await go();
  assert.deepEqual(at(hero), [1000, 0], "its own arrival is no new entering");
  for ( const x of [900, 1000] ) teleports.onTokenUpdated(Object.assign(hero, {x}), {x});
  await go();
  assert.deepEqual(at(hero), [1100, 0]);
});

test("a rider that followed its mount into a lasting area is not taken off it", async () => {
  const where = scene("here", {steed: [0, 0], hero: [0, 0]}, [{mark: "a", places: [[1000, 0], [1100, 0]]}]);
  const [steed, hero] = where.tokens;
  hero.flags = {wildpath: {mount: "steed"}};
  const {teleports} = run([where], {});
  const enters = tokenId => teleports.toMarks({state: {actionDefinition: {teleport: {to: {marks: ["a"]}, who: "targets"}}, source: {}, targets: [{tokenId}]}, options: {parentArea: {}}});
  await enters("steed");
  Object.assign(hero, {x: steed.x, y: steed.y});
  await enters("hero");
  assert.deepEqual([at(steed), at(hero)], [[1000, 0], [1000, 0]]);
});

test("in a duplicated Scene, whose Tokens have the same ids, it moves the one there", async () => {
  const [first, copy] = ["first", "copy"].map(id => scene(id, {hero: [0, 0], orc: [100, 0]}, [{mark: "a", places: [[1000, 0], [1100, 0]]}]));
  await run([first, copy], {to: {marks: ["a"]}, withTargets: true}, {state: {source: {tokenId: "hero", sceneId: "copy"}, targets: [{tokenId: "orc"}]}}).go();
  assert.deepEqual([first.tokens.map(at), copy.tokens.map(at)], [[[0, 0], [100, 0]], [[1000, 0], [1100, 0]]]);
});

test("a lasting area's teleport bar keeps creatures out of a marked Region", async () => {
  const ward = {area: {schemaVersion: 1, label: "Ward", topology: "square", fields: [{x: 0, y: 10}], shape: "radial", size: 5, attached: false, band: {bottom: null, top: null},
    sourceTokenId: null, sourceActorRef: null, persistence: {oncePerTurn: true, concentration: false, duration: null, triggers: [], bars: {moves: ["teleport"], way: "in"}}}};
  const where = scene("here", {hero: [0, 0]}, [{mark: "a", places: [[1000, 0]]}, {flags: ward}]);
  await run([where], {to: {marks: ["a"]}}).go();
  assert.deepEqual(at(where.tokens.get("hero")), [0, 0]);
});

test("the validator takes a distance or a marked place, not both", () => {
  const action = teleport => ({schemaVersion: 1, id: "gate", label: "Gate", costs: {allOf: []}, targeting: {type: "self"}, teleport});
  const ok = teleport => validateActionDefinition(action(teleport)).ok;
  for ( const good of [{distance: 30}, {distance: 30, withTargets: true}, {to: {marks: ["a"]}}, {to: {marks: ["a", "b"], random: true}, who: "targets"}, {to: {marks: ["a"]}, withTargets: true}] ) assert.equal(ok(good), true, JSON.stringify(good));
  for ( const bad of [{}, {distance: 30, who: "self"}, {distance: 30, to: {marks: ["a"]}}, {to: {marks: []}}, {to: {marks: "a"}}, {to: {marks: [""]}}, {to: {marks: ["a"], random: "yes"}},
    {to: {marks: ["a"], pick: 1}}, {to: {marks: ["a"]}, who: "allies"}, {to: {marks: ["a"]}, who: "targets", withTargets: true}] ) assert.equal(ok(bad), false, JSON.stringify(bad));
});
