import {test} from "node:test";
import assert from "node:assert/strict";
import {createFoundryMounts, mayMount} from "../module/adapters/foundry-v14-mounts.mjs";
import {liesOnCreature, mountOf, ridersOf} from "../module/adapters/foundry-v14-creature-tokens.mjs";
import {foundryTokenToSpace} from "../module/adapters/foundry-v14-tactical-grid-adapter.mjs";
import {authorizeFoundryMovementIntent} from "../module/adapters/foundry-v14-movement-adapter.mjs";
import {commonAction} from "../module/helpers/common-actions.mjs";
import {validateActionDefinition} from "../module/helpers/action-definitions.mjs";
import {resolveActionConfiguration} from "../module/helpers/action-configuration.mjs";
import {forbiddingRule} from "../module/helpers/rule-elements.mjs";
import {movementTurn} from "../module/helpers/combat.mjs";
import {createFoundryFalling} from "../module/adapters/foundry-v14-falling.mjs";
import {ineligibleTarget} from "../module/adapters/foundry-v14-senses.mjs";
import {endEffectsOffMount} from "../module/resolvers/foundry-multiplayer-runtime.mjs";
import {hookGame, runtimeHooks} from "./fixtures/runtime-hooks.mjs";
import {restoreGlobals} from "./fixtures/restore-globals.mjs";

const RIDE = {ridden: true, control: true, controllerTurn: true};
const turns = () => new Promise(resolve => setImmediate(resolve));

/** A 100-px, 5-ft square Scene: a hero (1x1) at row 5, column 4, a horse (2x2) at row 5, column 5, a bystander beyond it. */
function world({metadata=RIDE, movement=[], inCombat=true, realFalls=false}={}) {
  const scene = {id: "scene", grid: {isSquare: true, type: 1, size: 100, sizeX: 100, sizeY: 100, distance: 5, units: "ft",
    getOffset: ({x, y}) => ({i: Math.floor(y / 100), j: Math.floor(x / 100)}), getTopLeftPoint: ({i, j}) => ({x: j * 100, y: i * 100}),
    getCenterPoint: ({i, j}) => ({x: (j * 100) + 50, y: (i * 100) + 50}),
    measurePath: ([a, b]) => ({distance: Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y)) / 20})},
  dimensions: {sceneRect: {contains: (x, y) => (x >= 0) && (y >= 0) && (x < 3000) && (y < 3000)}}, walls: [], tokens: null};
  let mounts;
  const place = (id, row, column, size, more={}) => {
    const actor = {id, uuid: `Actor.${id}`, type: "npc", effects: [], statuses: new Set(), system: {companion: {controllers: []}, traits: {size: size > 1 ? "large" : "medium"}},
      refills: 0, async refillTurn() { this.refills += 1; }, getGrantedMovement: () => [], ...more};
    const token = {id, uuid: `Scene.scene.Token.${id}`, name: id, x: column * 100, y: row * 100, elevation: 0, width: size, height: size, sort: 3, disposition: 1,
      parent: scene, actor, flags: {}, updates: [],
      getCenterPoint: (p=token) => ({x: p.x + (size * 50), y: p.y + (size * 50)}),
      getOccupiedGridSpaceOffsets: (p=token) => [0, 1].slice(0, size).flatMap(i => [0, 1].slice(0, size)
        .map(j => ({i: Math.floor(p.y / 100) + i, j: Math.floor(p.x / 100) + j}))),
      async update(data, operation={}) {
        token.updates.push({data, operation});
        // As Foundry's Scene does: each change but an undo goes on the undo list, just before the update's hook.
        if ( !operation.isUndo ) globalThis.canvas?.tokens.history.push({type: "update",
          data: [{_id: id, ...Object.fromEntries(Object.keys(data).filter(key => key in token).map(key => [key, token[key]]))}]});
        for ( const [key, value] of Object.entries(data) ) {
          if ( key === "flags.wildpath.mount" ) token.flags = {wildpath: {mount: value}};
          else token[key] = value;
        }
        void mounts?.onTokenUpdated(token, data, operation);
      }};
    actor.getDependentTokens = () => [token];
    return token;
  };
  const [hero, horse, other] = [place("hero", 5, 4, 1), place("horse", 5, 5, 2, {getGrantedMovement: () => movement}), place("other", 5, 7, 1)];
  const list = [hero, horse, other];
  scene.tokens = Object.assign(list, {get: id => list.find(token => token.id === id)});
  const ride = {id: "ride", parent: horse.actor, statuses: new Set(["ridden"]),
    flags: {wildpath: {conditionEffect: {sourceRef: "Actor.hero", originRef: "Actor.hero", metadata}}},
    async delete() { horse.actor.effects.splice(horse.actor.effects.indexOf(ride), 1); await mounts.onEffectDeleted(ride); }};
  horse.actor.effects.push(ride);
  const combat = {id: "fight", started: true, combatants: [], async createEmbeddedDocuments(_type, [data]) {
    combat.combatants.push(Object.assign(fighter(scene.tokens.get(data.tokenId), data.initiative), {flags: data.flags})); }};
  const fighter = (token, initiative) => ({id: token.id, tokenId: token.id, sceneId: "scene", token, actor: token.actor, initiative,
    async update(data) { Object.assign(this, data); }});
  if ( inCombat ) combat.combatants.push(fighter(hero, 14), fighter(horse, 9), fighter(other, 3));
  const game = {user: {id: "gm"}, users: {activeGM: {id: "gm"}, get: () => null}, combats: [combat], scenes: {get: () => scene}};
  const saves = [], falls = [];
  const coordinator = {resolveAuthorityAction: async ({resolved, onComplete}) => {
    saves.push(resolved.action.system.definition);
    await world.during?.();
    onComplete({state: {status: "completed"}});
    return {ok: true, state: {status: "completed"}};
  }};
  const resolveAction = async options => ({ok: true, action: options.action});
  const falling = realFalls ? createFoundryFalling({game, coordinator, resolveAction}) : {fall: async (_actor, token) => falls.push(token.id), landed: async () => {}};
  mounts = createFoundryMounts({game, coordinator, resolveAction, falling, onDismounted: endEffectsOffMount, fromUuid: uuid => [...list, ...(game.arrivals ?? [])].find(token => token.uuid === uuid) ?? null});
  const target = token => ({tokenId: token.id, actorRef: token.actor.uuid});
  const state = (definition, token, results={}) => ({source: {tokenRef: hero.uuid}, actionDefinition: definition, targets: [target(token)], results});
  const mount = () => mounts.afterResolution({state: state({mount: "on"}, horse)});
  return {scene, hero, horse, other, ride, combat, game, mounts, falling, saves, falls, mount, state, target};
}
const at = token => [token.y / 100, token.x / 100];

test("Mount: a creature a size larger that isn't hostile, for half the rider's Speed on its turn; a controlled one only Dashes, Disengages or Dodges", () => {
  const {hero, horse, other} = world();
  assert.deepEqual([mayMount(hero, horse), mayMount(hero, other), mayMount(horse, hero), mayMount(hero, hero)], [true, false, false, false]);
  assert.equal(mayMount(hero, Object.assign(Object.create(horse), {disposition: -1})), false, "a hostile one isn't willing");
  const rider = {uuid: "Actor.hero", system: {walkingSpeed: 35}};
  const steed = {uuid: "Actor.horse", type: "npc", effects: []};
  const mounting = (target, options={}) => commonAction(rider, "mount", {mountable: true, target, ...options}).system.definition;
  const definition = mounting(steed, {ownsTarget: true});
  assert.equal(validateActionDefinition(definition).ok, true);
  assert.deepEqual(definition.costs, {allOf: [{capability: "movement", amount: 17}]});
  assert.equal(definition.targeting.minSizeAboveSource, 1);
  const effects = rides => resolveActionConfiguration({definition, actorSystem: {resources: {movement: {value: 35, max: 35}}}, choices: {rides}}).configuration.effectiveDefinition.effects;
  assert.deepEqual(effects("independent").map(effect => effect.metadata), [{ridden: true}]);
  const [controlled] = effects("controlled");
  assert.deepEqual(controlled.metadata, RIDE);
  const barred = (id, costs, more={}) => Boolean(forbiddingRule([controlled], {id, label: id, costs: {allOf: [{capability: costs, amount: 1}]}, ...more}));
  assert.deepEqual([barred("action:hooves", "action"), barred("common:hide", "action"), barred("common:dash", "action"), barred("common:dodge", "action"),
    barred("common:unarmed", "reaction", {attack: {type: "melee"}})], [true, true, false, false, false], "an Opportunity Attack stays");
  // Its controller says whether it is willing, unless that is the rider's own player.
  assert.deepEqual([definition.targeting.willingUnless, mounting(steed).targeting.willingUnless], [undefined, {any: []}]);
  // One another rider controls takes a passenger only.
  const second = mounting(horse.actor, {ownsTarget: true});
  assert.deepEqual([second.effects.map(effect => effect.id), second.configuration], [["independent"], undefined]);
  // Another player's character is asked, and keeps its own turn.
  const carrier = mounting({uuid: "Actor.bear", type: "character"}, {ownsTarget: true});
  assert.equal(validateActionDefinition(carrier).ok, true);
  assert.deepEqual([carrier.effects.map(effect => effect.id), carrier.configuration, carrier.targeting.willingUnless], [["independent"], undefined, {any: []}]);
  const offered = (id, options, speed=30) => commonAction({uuid: "Actor.hero", system: {walkingSpeed: speed}}, id, options) !== null;
  assert.deepEqual([offered("mount", {}), offered("mount", {mountable: true, riding: true}), offered("mount", {mountable: true}, 0),
    offered("mount", {mountable: true, target: {type: "vehicle"}}), offered("dismount", {}), offered("dismount", {riding: true})],
  [false, false, false, false, false, true]);
});

test("a mounted creature sits on its mount, goes where it goes, and holds no space of its own; Dismount sets it beside", async () => {
  const {scene, hero, horse, other, mounts, mount, state, falls} = world();
  await mount();
  assert.equal(mountOf(hero), horse);
  assert.deepEqual(ridersOf(horse), [hero]);
  assert.deepEqual([at(hero), hero.sort], [[6, 6], 4]);
  assert.equal(liesOnCreature(hero), true);
  const fields = token => foundryTokenToSpace(token, {scene, grid: scene.grid}).footprint.fields;
  assert.deepEqual([fields(hero), fields(hero).length], [fields(horse), 4], "it reaches from its mount's space");
  await horse.update({x: 1000, y: 1000, elevation: 20});
  await turns();
  assert.deepEqual([at(hero), hero.elevation], [[11, 11], 20]);
  const {operation} = hero.updates.at(-1);
  assert.equal(operation.wildpath.movementKind, "teleport", "no Speed, no Opportunity Attack");
  // V14's portals and stairs take whoever moves in but by "displace": one that took the rider too would part it from its mount.
  assert.equal(operation.movement.hero.waypoints[0].action, "displace");
  await mounts.afterResolution({state: state({mount: "off"}, hero)});
  assert.equal(mountOf(hero), null);
  assert.deepEqual(horse.actor.effects, [], "the ride's effect ends with it");
  const [row, column] = at(hero);
  assert.ok((row >= 9) && (row <= 12) && (column >= 9) && (column <= 12) && !([10, 11].includes(row) && [10, 11].includes(column)), `beside: ${row}.${column}`);
  assert.deepEqual([falls, other.updates], [[], []]);
});

test("a controlled mount stands just before its rider in the turn order, acts on both turns, and acts at once", async () => {
  const {hero, horse, combat, game, mount, mounts, state} = world();
  horse.actor.system.companion.controllers = ["Actor.hero"];
  const [own, its] = combat.combatants;
  combat.combatant = own;
  await mount();
  assert.deepEqual([its.initiative, its.flags.wildpath.before, horse.actor.refills], [14.0005, "hero", 1]);
  assert.equal(movementTurn(horse.actor, {game}), true, "on its rider's turn");
  // Off it and on again in the same turn: it has nothing back.
  const again = {...world().ride, parent: horse.actor};
  await mounts.afterResolution({state: state({mount: "off"}, hero)});
  horse.actor.effects.push(again);
  await mount();
  assert.deepEqual([mountOf(hero), horse.actor.refills], [horse, 1]);
  combat.combatant = combat.combatants[2];
  assert.equal(movementTurn(horse.actor, {game}), false);
  // The rider's place changed, or the mount rolled one of its own.
  own.initiative = 20;
  await mounts.onInitiative(own);
  assert.equal(its.initiative, 20.0005);
  its.initiative = 4;
  await mounts.onInitiative(its);
  assert.equal(its.initiative, 20.0005);
  // One not in the fight joins it.
  const joins = world();
  joins.combat.combatants.splice(1, 1);
  await joins.mount();
  assert.deepEqual(joins.combat.combatants.map(({id, initiative, flags}) => [id, initiative, flags?.wildpath.before]).at(-1), ["horse", 14.0005, "hero"]);
  // An independent one keeps its place and its turn.
  const free = world({metadata: {ridden: true}});
  free.combat.combatant = free.combat.combatants[0];
  await free.mount();
  assert.deepEqual([free.combat.combatants[1].initiative, free.horse.actor.refills, movementTurn(free.horse.actor, {game: free.game})], [9, 0, false]);
  assert.equal(mountOf(free.hero), free.horse);
});

test("a rider saves or falls off when its mount is shoved or either is knocked Prone; a failure lands it beside, Prone", async () => {
  const {hero, horse, mounts, mount, saves, state, target} = world();
  await mount();
  await horse.update({x: 700}, {wildpath: {movementKind: "voluntary"}});
  await turns();
  assert.equal(saves.length, 0, "its own move shakes nobody");
  // A drag in two steps is one save.
  await Promise.all([horse.update({x: 800}, {wildpath: {movementKind: "forced"}}), horse.update({x: 900}, {wildpath: {movementKind: "forced"}})]);
  await turns();
  assert.equal(saves.length, 1);
  assert.deepEqual([saves[0].save, saves[0].effects[0].conditionId, saves[0].mount], [{ability: "agility", dc: {value: 10}}, "prone", "off"]);
  assert.equal(validateActionDefinition(saves[0]).ok, true);
  // As Foundry makes a core condition: bare, with its flags in an update after.
  const prone = token => mounts.onEffectCreated({parent: token.actor, statuses: new Set(["prone"]), flags: {}});
  await prone(horse);
  await prone(hero);
  assert.equal(saves.length, 3);
  world.during = () => { world.during = null; return prone(hero); };
  await prone(horse);
  assert.equal(saves.length, 4, "the Prone of its own fall asks no second save");
  horse.actor.effects.push({id: "prone", statuses: new Set(["prone"])});
  await prone(horse);
  assert.equal(saves.length, 4, "nor does a second Prone on a mount that lies already");
  const result = success => ({saveResolution: {results: [{ok: true, success, target: target(hero)}]}});
  await mounts.afterResolution({state: state(saves[0], hero, result(true))});
  assert.equal(mountOf(hero), horse, "a success stays on");
  await mounts.afterResolution({state: state(saves[0], hero, result(false))});
  assert.equal(mountOf(hero), null);
  assert.equal(hero.getOccupiedGridSpaceOffsets().some(field => horse.getOccupiedGridSpaceOffsets().some(({i, j}) => (field.i === i) && (field.j === j))), false);
});

test("the ride ends with its effect, either Token, a death, or the rider moved off; off a flying mount it falls", async () => {
  for ( const [label, end] of [["effect", ({ride}) => ride.delete()],
    ["mount's Token", async ({horse, scene, mounts}) => { scene.tokens.splice(1, 1); await mounts.onTokenDeleted(horse); }],
    ["death", ({horse, mounts}) => mounts.onEffectCreated({parent: horse.actor, statuses: new Set(["dead"])})],
    ["moved off", async ({hero}) => { await hero.update({x: 2000}); await turns(); }]] ) {
    const run = world({movement: [{mode: "fly"}]});
    await run.mount();
    await end(run);
    await turns();
    assert.equal(run.hero.flags.wildpath.mount, null, label);
    assert.deepEqual(run.falls, ["hero"], label);
    if ( label !== "mount's Token" ) assert.deepEqual(run.horse.actor.effects, [], label);
  }
  const gone = world();
  await gone.mount();
  await gone.mounts.onTokenDeleted(gone.hero);
  assert.deepEqual(gone.horse.actor.effects, [], "the rider's Token gone, nobody controls it");
  // Only the active GM moves anyone.
  const player = world();
  player.game.user.id = "ana";
  await player.mount();
  assert.equal(mountOf(player.hero), null);
});

test("a flying mount dies in the air: its rider falls once, whichever write lands first, and one that hovers lets it fall alone", async () => {
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  for ( const [label, height, flag, movement] of [["flag first", 60, 5, [{mode: "fly"}]], ["height first", 5, 20, [{mode: "fly"}]],
    ["hovering", 20, 5, [{mode: "fly", hover: true}]]] ) {
    const {hero, horse, ride, saves, falling, mounts, mount} = world({movement, realFalls: true});
    await horse.update({elevation: 60});
    await mount();
    await turns();
    assert.equal(hero.elevation, 60);
    for ( const token of [hero, horse] ) {
      const land = token.update;
      // As Foundry's: a move writes its whole position, as it was when it began, once the checks before it are done.
      token.update = async (data, operation) => {
        const moves = ["x", "y", "elevation"].some(key => key in data);
        const {x, y, elevation} = token;
        await wait(moves ? height : flag);
        await land(moves ? Object.fromEntries(Object.entries({x, y, elevation, ...data}).filter(([key, value]) => token[key] !== value)) : data, operation);
      };
    }
    const end = ride.delete;
    ride.delete = async () => { await wait(flag); await end(); };
    horse.actor.statuses.add("dead");
    const dead = {parent: horse.actor, statuses: new Set(["dead"])};
    await Promise.all([falling.onEffectCreated(dead), mounts.onEffectCreated(dead)]);
    const hover = label === "hovering";
    assert.deepEqual(saves.map(fall => [fall.id, fall.damage[0].expression.number]), Array(hover ? 1 : 2).fill(["action:fall", 6]), label);
    assert.deepEqual([hero.elevation, horse.elevation, mountOf(hero)], [0, hover ? 60 : 0, null], label);
    assert.notDeepEqual(at(hero), [6, 6], `${label}: beside it`);
    // Down with its mount: a later Prone drops it no more, and that write stays off the GM's undo list.
    await falling.onEffectCreated({parent: hero.actor, statuses: new Set(["prone"])});
    assert.equal(saves.length, hover ? 1 : 2, label);
    if ( !hover ) assert.ok(hero.updates.filter(({data}) => data.elevation === 0).every(({operation}) => operation.wildpath.ofRide), label);
  }
});

test("a mount dismissed as it dies in the air still lets its rider fall, once; one Prone up there takes its rider down in one write", async () => {
  const airborne = async () => {
    const run = world({movement: [{mode: "fly"}], realFalls: true});
    await run.horse.update({elevation: 60});
    await run.mount();
    await turns();
    run.hero.updates.length = 0;
    return run;
  };
  // A Flying Steed: its Token goes while its fall is being written.
  const {scene, hero, horse, saves, falling, mounts} = await airborne();
  horse.update = async () => {
    await turns();
    scene.tokens.splice(scene.tokens.indexOf(horse), 1);
    void mounts.onTokenDeleted(horse);
    throw new Error("Its Token does not exist");
  };
  await assert.rejects(falling.onEffectCreated({parent: horse.actor, statuses: new Set(["dead"])}), /does not exist/);
  await turns();
  assert.deepEqual([saves.map(fall => fall.damage[0].expression.number), hero.elevation, hero.flags.wildpath.mount], [[6], 0, null]);
  // The rider's own write lands after its mount's: no second one beside it.
  const prone = await airborne();
  const land = prone.hero.update;
  prone.hero.update = async (data, operation) => { await turns(); await land(data, operation); };
  await prone.falling.onEffectCreated({parent: prone.horse.actor, statuses: new Set(["prone"])});
  await turns();
  await turns();
  assert.deepEqual([prone.hero.updates.map(({data}) => data), prone.hero.elevation, mountOf(prone.hero)], [[{elevation: 0}], 0, prone.horse]);
});

test("a mount that leaves as it dies is not asked to delete an effect its Token takes with it: the server would refuse", async () => {
  for ( const leaves of [true, false] ) {
    const {hero, horse, ride, mounts, mount} = world();
    await mount();
    Object.assign(horse, {flags: {wildpath: {leavesAtDeath: leaves}}});
    Object.assign(horse.actor, {isToken: true, token: horse});
    horse.actor.statuses.add("dead");
    let deleted = 0;
    ride.delete = async () => { deleted++; };
    await mounts.onEffectCreated({parent: horse.actor, statuses: new Set(["dead"])});
    assert.deepEqual([deleted, hero.flags.wildpath.mount], [leaves ? 0 : 1, null]);
  }
  // Nor hurt and knocked Prone by its fall: only its rider is.
  const {hero, horse, saves, falling, mount} = world({movement: [{mode: "fly"}], realFalls: true});
  await horse.update({elevation: 60});
  await mount();
  await turns();
  Object.assign(horse, {flags: {wildpath: {leavesAtDeath: true}}});
  Object.assign(horse.actor, {isToken: true, token: horse});
  horse.actor.statuses.add("dead");
  await falling.onEffectCreated({parent: horse.actor, statuses: new Set(["dead"])});
  assert.deepEqual([saves.length, hero.elevation], [1, 0]);
});

test("two riders who both control it don't fight over its place; a creature that rides is no mount", async () => {
  const {hero, horse, other, combat, mount, mounts} = world();
  await mount();
  assert.equal(mayMount(horse, hero), false);
  assert.equal(mayMount(Object.assign(Object.create(other), {actor: {...other.actor, system: {traits: {size: "tiny"}}}}), hero), false);
  horse.actor.effects.push({id: "second", flags: {wildpath: {conditionEffect: {sourceRef: "Actor.other", originRef: "Actor.other", metadata: RIDE}}}});
  other.flags = {wildpath: {mount: "horse"}};
  const its = combat.combatants[1];
  let writes = 0;
  its.update = async function(data) {
    if ( ++writes > 5 ) throw new Error("its place moves without end");
    Object.assign(this, data);
    await mounts.onInitiative(this);
  };
  its.initiative = 1;
  await mounts.onInitiative(its);
  assert.deepEqual([writes, its.initiative], [1, 14.0005]);
});

test("a mount that can't be ridden any more keeps no trace of the ride", async () => {
  const run = world();
  run.horse.actor.statuses.add("dead");
  await run.mount();
  assert.deepEqual([mountOf(run.hero), run.horse.actor.effects], [null, []]);
});

test("a mount's Token gone: an unlinked one's effects went with it, a world Actor's and one on its new Scene end", async t => {
  restoreGlobals(t, "foundry");
  // Unlinked: its effects can't be deleted, and its rider still falls.
  const unlinked = world({movement: [{mode: "fly"}]});
  await unlinked.mount();
  unlinked.horse.actor.isToken = true;
  unlinked.ride.delete = async () => { throw new Error("Its Token does not exist"); };
  unlinked.scene.tokens.splice(1, 1);
  await unlinked.mounts.onTokenDeleted(unlinked.horse);
  assert.deepEqual([unlinked.hero.flags.wildpath.mount, unlinked.falls], [null, ["hero"]]);
  // Both Tokens deleted at once: the world Actor lives on, without its rider's control.
  const both = world();
  await both.mount();
  both.scene.tokens.splice(0, 2);
  both.horse.actor.getDependentTokens = () => [];
  await both.mounts.onTokenDeleted(both.hero);
  await both.mounts.onTokenDeleted(both.horse);
  assert.deepEqual(both.horse.actor.effects, []);
  // Taken to another Scene, its rider unable to follow (below): its new Token carries its effects.
  t.mock.method(console, "warn", () => {});
  // V14 throws, or only notifies.
  for ( const modifyBatch of [async () => { throw new Error("refused"); }, async () => []] ) {
    globalThis.foundry = {utils: {}, documents: {modifyBatch}};
    const taken = world();
    await taken.mount();
    taken.scene.tokens.splice(1, 1);
    const deleted = [];
    const landed = {...taken.horse, id: "horse2", uuid: "Scene.next.Token.horse2", parent: {...taken.scene, id: "next", tokens: Object.assign([], {get: () => undefined})}};
    taken.hero.clone = () => ({...taken.hero, toObject: () => ({flags: structuredClone(taken.hero.flags)})});
    landed.actor = {uuid: "Scene.next.Token.horse2.Actor.horse", isToken: true, token: landed, effects: [{flags: taken.ride.flags, async delete() { deleted.push("ride"); }}]};
    taken.scene.tokens.push(landed);
    await taken.mounts.onTokenDeleted(taken.horse, {replacements: {horse: landed.uuid}});
    assert.deepEqual([deleted, taken.hero.flags.wildpath.mount], [["ride"], null]);
  }
  // The rider taken alone: it forgets its mount, which keeps its id if it follows; a pair taken together rides on.
  for ( const together of [false, true] ) {
    const {scene, hero, horse, mounts, mount} = world();
    await mount();
    const next = {id: "next", tokens: {get: id => (together && (id === "horse")) ? horse : undefined}};
    const arrived = {...hero, uuid: "Scene.next.Token.hero", parent: next, flags: structuredClone(hero.flags),
      async update(data) { this.flags = {wildpath: {mount: data["flags.wildpath.mount"]}}; }};
    scene.tokens.splice(0, together ? 2 : 1, arrived);
    await mounts.onTokenDeleted(hero, {replacements: {hero: arrived.uuid}});
    assert.equal(arrived.flags.wildpath.mount, together ? "horse" : null);
  }
});

test("a mount taken to another Scene has its riders after it, on it, and the ride goes on", async t => {
  restoreGlobals(t, "foundry");
  for ( const [label, unlinked, idTaken] of [["linked", false, false], ["both unlinked", true, false], ["its id taken there", false, true],
    ["both unlinked, its id taken there", true, true]] ) {
    const {scene, hero, horse, other, ride, mounts, mount, falls, saves, game} = world({movement: [{mode: "fly"}]});
    if ( unlinked ) {
      hero.actor.uuid = `${hero.uuid}.Actor.hero`;
      hero.actor.isToken = horse.actor.isToken = true;
      Object.assign(ride.flags.wildpath, {controlRef: hero.actor.uuid});
      Object.assign(ride.flags.wildpath.conditionEffect, {sourceRef: "token:hero", originRef: `uuid:${hero.actor.uuid}`});
      horse.actor.system.companion.controllers = ["Actor.other", hero.actor.uuid];
    }
    await mount();
    await turns();
    assert.equal(mountOf(hero), horse, label);
    const next = {...scene, id: "next", uuid: "Scene.next", grid: {...scene.grid, name: "next"}};
    next.tokens = Object.assign([], {get: id => next.tokens.find(token => token.id === id)});
    if ( idTaken ) next.tokens.push({id: "hero", flags: {}});
    const land = (token, data) => {
      const made = {...token, ...data, id: data._id, uuid: `Scene.next.Token.${data._id}`, parent: next,
        getCenterPoint: (point=made) => token.getCenterPoint(point),
        async update(changes) { made.flags = {wildpath: {mount: changes["flags.wildpath.mount"]}}; }};
      if ( token.actor.isToken ) {
        const actor = {...token.actor, uuid: `${made.uuid}.Actor.${token.id}`, token: made, effects: []};
        actor.system = structuredClone(token.actor.system);
        actor.update = async changes => { actor.system.companion.controllers = changes["system.companion.controllers"]; };
        for ( const effect of token.actor.effects ) {
          const copy = {...effect, parent: actor, flags: structuredClone(effect.flags), async update(changes) {
            for ( const key of ["sourceRef", "originRef"] ) copy.flags.wildpath.conditionEffect[key] = changes[`flags.wildpath.conditionEffect.${key}`];
            copy.flags.wildpath.controlRef = changes["flags.wildpath.controlRef"];
          }};
          actor.effects.push(copy);
        }
        made.actor = actor;
      } else token.actor.getDependentTokens = () => [made];
      next.tokens.push(made);
      return made;
    };
    const batches = [], hooks = [];
    globalThis.foundry = {utils: {randomID: () => "fresh"}, documents: {modifyBatch: async ([create, remove]) => {
      batches.push(remove);
      assert.deepEqual([create.parent, create.keepId, remove.parent], [next, true, scene], label);
      assert.equal(create.isUndo, true, "off the undo list");
      for ( const data of create.data ) {
        const made = land(hero, data);
        if ( made.actor.isToken ) hooks.push(mounts.onTokenCreated(made, create));
      }
      scene.tokens.splice(scene.tokens.indexOf(hero), 1);
      hooks.push(mounts.onTokenDeleted(hero, remove));
    }}};
    hero.clone = (_data, context) => ({...hero, ...context, toObject: () => ({x: hero.x, y: hero.y, name: "hero", flags: structuredClone(hero.flags)})});
    game.arrivals = next.tokens;
    const steed = land(horse, {_id: "horse", x: 2000, y: 1000, elevation: 30, level: "cellar"});
    scene.tokens.splice(scene.tokens.indexOf(horse), 1);
    await mounts.onTokenDeleted(horse, {replacements: {horse: steed.uuid}});
    await Promise.all(hooks);
    const rider = next.tokens.at(-1);
    assert.deepEqual([rider.id, mountOf(rider), at(rider), rider.elevation, rider.level], [idTaken ? "fresh" : "hero", steed, [11, 21], 30, "cellar"], label);
    assert.deepEqual([batches.map(({ids, replacements, isUndo}) => [ids, replacements, isUndo])],
      [[[["hero"], {hero: rider.uuid}, true]]], `${label}: gone from the first, off the undo list`);
    assert.deepEqual([steed.actor.effects.length, falls, saves, [...scene.tokens]], [1, [], [], [other]], label);
    if ( unlinked ) {
      const {controlRef, conditionEffect} = steed.actor.effects[0].flags.wildpath;
      assert.deepEqual([conditionEffect.sourceRef, conditionEffect.originRef, controlRef, steed.actor.system.companion.controllers],
        [`token:${rider.id}`, `uuid:${rider.actor.uuid}`, rider.actor.uuid, ["Actor.other", rider.actor.uuid]], "its ride and its control are its new Actor's");
    } else assert.deepEqual(steed.actor.effects, [ride]);
  }
});

test("a Token pasted or restored keeps no half of a ride; a pair restored together rides on", async () => {
  const {scene, hero, horse, other, ride, mounts, mount, falls} = world({movement: [{mode: "fly"}]});
  await mount();
  await turns();
  const before = [at(hero), at(horse)];
  // The pair copied: both unlinked, the new rider naming the first mount, the new mount carrying the first rider's effect.
  const copy = (token, id) => {
    const made = {...token, id, uuid: `Scene.scene.Token.${id}`, flags: structuredClone(token.flags), updates: []};
    made.actor = {...token.actor, uuid: `${made.uuid}.Actor.${token.id}`, id, isToken: true, token: made, effects: []};
    made.actor.effects = token.actor.effects.map(({flags, statuses}) => {
      const effect = {flags, statuses, parent: made.actor, async delete() { made.actor.effects = made.actor.effects.filter(each => each !== effect); await mounts.onEffectDeleted(effect); }};
      return effect;
    });
    made.update = async (data, operation) => { made.updates.push({data, operation}); made.flags = {wildpath: {mount: data["flags.wildpath.mount"]}}; };
    scene.tokens.push(made);
    return made;
  };
  const [rider, steed] = [copy(hero, "hero2"), copy(horse, "horse2")];
  await Promise.all([rider, steed].map(token => mounts.onTokenCreated(token, {})));
  assert.deepEqual([mountOf(rider), steed.actor.effects, rider.updates.length], [null, [], 1]);
  assert.deepEqual(rider.updates[0], {data: {"flags.wildpath.mount": null}, operation: {wildpath: {ofRide: true}}}, "nothing moves it");
  assert.deepEqual([mountOf(hero), horse.actor.effects, at(hero), at(horse), falls], [horse, [ride], ...before, []], "the first ride goes on");
  // A linked creature's second Token here: its creature is ridden still. Both of the first pair restored: they ride on.
  for ( const token of [horse, hero, other] ) await mounts.onTokenCreated(token, {keepId: true, isUndo: true});
  assert.deepEqual([mountOf(hero), horse.actor.effects], [horse, [ride]]);
  // On its way from another Scene: onTokenDeleted's to end.
  const arriving = copy(horse, "horse3");
  await mounts.onTokenCreated(arriving, {keepId: true});
  assert.equal(arriving.actor.effects.length, 1);
  // Restored alone, its rider off since.
  await hero.update({"flags.wildpath.mount": null});
  await mounts.onTokenCreated(arriving, {keepId: true, isUndo: true});
  assert.deepEqual(arriving.actor.effects, []);
  // The rider restored, its ride ended with its Token.
  horse.actor.effects.length = 0;
  await hero.update({"flags.wildpath.mount": "horse"});
  await mounts.onTokenCreated(hero, {keepId: true, isUndo: true});
  assert.deepEqual([mountOf(hero), at(hero), falls], [null, before[0], []]);
});

test("a ride left on the last map ends as play moves to the next, hurting and moving nobody; preparing that map in a fight ends nothing", async () => {
  // Linked creatures: each new Token on the next map is the same Actor. The mount left behind is in the air.
  const party = async ({active}) => {
    const run = world({movement: [{mode: "fly"}]});
    await run.horse.update({elevation: 60});
    await run.mount();
    await turns();
    Object.assign(run.scene, {active: !active});
    const next = {id: "next", active, tokens: []};
    next.tokens = Object.assign([run.hero, run.horse].map(token => {
      const made = {id: `${token.id}2`, actor: token.actor, actorLink: true, flags: {}, parent: next};
      token.actor.getDependentTokens = () => [token, made];
      return made;
    }), {get: id => next.tokens.find(token => token.id === id)});
    return {...run, next, before: [at(run.hero), at(run.horse)]};
  };
  const over = ({hero, horse, falls, before, saves}, label) => {
    assert.deepEqual([mountOf(hero), horse.actor.effects], [null, []], label);
    assert.deepEqual([at(hero), at(horse), hero.elevation, falls, saves], [...before, 60, [], []], `${label}: nobody moves or falls`);
  };
  const prepared = await party({active: false});
  for ( const token of prepared.next.tokens ) await prepared.mounts.onTokenCreated(token, {});
  assert.deepEqual([mountOf(prepared.hero), prepared.horse.actor.effects], [prepared.horse, [prepared.ride]], "the fight goes on mounted");
  Object.assign(prepared.scene, {active: false});
  Object.assign(prepared.next, {active: true});
  await prepared.mounts.onSceneActivated(prepared.next);
  over(prepared, "activated");
  const placed = await party({active: true});
  await Promise.all(placed.next.tokens.map(token => placed.mounts.onTokenCreated(token, {})));
  over(placed, "placed on the active map");
  // Ridden there already: that ride goes on.
  const riding = await party({active: true});
  riding.next.tokens[0].flags = {wildpath: {mount: "horse2"}};
  await riding.mounts.onSceneActivated(riding.next);
  assert.deepEqual(riding.horse.actor.effects, [riding.ride]);
});

test("a Scene duplicated with a ride on it copies no ride and disturbs none; one deleted frees its linked mount", async () => {
  const run = world({movement: [{mode: "fly"}]});
  const {hero, horse, ride, scene, mounts, falls, saves} = run;
  await horse.update({elevation: 60});
  await run.mount();
  await turns();
  const before = [at(hero), at(horse)];
  // As V14 copies one: every id kept, linked creatures the same Actors.
  const duplicate = linked => {
    const copy = {id: "copy", tokens: []};
    for ( const token of [hero, horse] ) {
      const made = {...token, uuid: `Scene.copy.Token.${token.id}`, parent: copy, actorLink: linked, flags: structuredClone(token.flags),
        updates: [], async update(data) { made.updates.push(data); made.flags = {wildpath: {mount: data["flags.wildpath.mount"]}}; }};
      if ( linked ) token.actor.getDependentTokens = () => [token, made];
      else {
        made.actor = {...token.actor, isToken: true, token: made, effects: []};
        for ( const {flags, statuses} of token.actor.effects ) {
          const effect = {flags, statuses, parent: made.actor, async delete() { made.actor.effects = []; await mounts.onEffectDeleted(effect); }};
          made.actor.effects.push(effect);
        }
      }
      copy.tokens.push(made);
    }
    copy.tokens.get = id => copy.tokens.find(token => token.id === id);
    return copy;
  };
  for ( const linked of [true, false] ) {
    const copy = duplicate(linked);
    const [rider, steed] = copy.tokens;
    assert.equal(mountOf(rider), steed);
    await mounts.onSceneCreated(copy);
    assert.deepEqual([mountOf(rider), rider.updates, steed.updates], [null, [{"flags.wildpath.mount": null}], []], "nothing moves there");
    if ( !linked ) assert.deepEqual(steed.actor.effects, []);
    assert.deepEqual([mountOf(hero), horse.actor.effects], [horse, [ride]], "the ride goes on");
  }
  // Deleted: V14 has taken it, and its Tokens, off every list. It was the active one.
  scene.active = true;
  horse.actorLink = hero.actorLink = true;
  const kept = {...horse, parent: {id: "next"}, flags: {}};
  horse.actor.getDependentTokens = () => [kept];
  const elsewhere = {id: "rider2", flags: {wildpath: {mount: "horse"}}, parent: kept.parent};
  kept.parent.tokens = Object.assign([kept, elsewhere], {get: () => kept});
  await mounts.onSceneDeleted(scene);
  assert.deepEqual(horse.actor.effects, [ride], "ridden on another Scene still");
  kept.parent.tokens.pop();
  await mounts.onSceneDeleted(scene);
  assert.deepEqual([horse.actor.effects, falls, saves, at(hero), at(horse)], [[], [], [], ...before], "nobody moves or falls");
});

test("what lasts while its creature rides ends as it gets off, however it does, and not while it still rides", async () => {
  // A mount's gift "to a rider while it is on" it: its target rides the Action's user, and the effect `endsWhen: "dismounts"`.
  const gifted = async (linked = true) => {
    const run = world();
    await run.mount();
    const {actor} = run.hero;
    run.hero.actorLink = run.horse.actorLink = linked;
    run.ended = [];
    const effect = (id, endsWhen) => ({id, flags: {wildpath: {conditionEffect: {metadata: {endsWhen}}}}});
    actor.effects.push(effect("gift", "dismounts"), effect("other", "sourceDies"));
    actor.deleteEmbeddedDocuments = async (_type, ids, options) => {
      run.ended.push([...ids, options.wildpath.endedBy]);
      actor.effects = actor.effects.filter(entry => !ids.includes(entry.id));
    };
    return run;
  };
  const gone = [["gift", "dismounts"]];
  const rider = {equals: {path: "ridesSource", value: true}};
  const off = await gifted();
  assert.deepEqual([off.hero, off.other].map(token => ineligibleTarget(rider, token, off.horse)), [false, true], "only its rider");
  assert.equal(ineligibleTarget(rider, off.hero, off.other), true, "of this mount");
  await off.horse.update({x: off.horse.x + 300});
  await turns();
  assert.deepEqual(off.ended, [], "it rides on");
  await off.mounts.afterResolution({state: off.state({mount: "off"}, off.hero)});
  assert.deepEqual([mountOf(off.hero), off.ended], [null, gone]);

  // The mount's effect ended (dismissed, dead).
  const ended = await gifted();
  await ended.ride.delete();
  assert.deepEqual(ended.ended, gone);

  // Its Token deleted: a world Actor lives on, unless another of its Tokens rides (brought to the next Scene).
  for ( const rides of [false, true] ) {
    const run = await gifted();
    run.scene.tokens.splice(0, 1);
    const next = {id: "next", tokens: {get: () => run.horse}};
    run.hero.actor.getDependentTokens = () => rides ? [{id: "hero", actor: run.hero.actor, parent: next, flags: {wildpath: {mount: "horse"}}}] : [];
    await run.mounts.onTokenDeleted(run.hero);
    assert.deepEqual(run.ended, rides ? [] : gone);
  }

  // Its Scene deleted; and play on to another Scene, where it rides nothing (its unlinked mount stayed), once that is active.
  const scrapped = await gifted();
  scrapped.hero.actor.getDependentTokens = () => [];
  await scrapped.mounts.onSceneDeleted(scrapped.scene);
  assert.deepEqual(scrapped.ended, gone);
  const moved = await gifted();
  moved.horse.actorLink = false;
  const next = {id: "next", active: false, tokens: []};
  const made = {id: "hero2", actor: moved.hero.actor, actorLink: true, flags: {}, parent: next};
  next.tokens.push(made);
  moved.hero.actor.getDependentTokens = () => [moved.hero, made];
  moved.scene.active = true;
  await moved.mounts.onTokenCreated(made, {});
  assert.deepEqual(moved.ended, [], "preparing the next map ends nothing");
  Object.assign(moved.scene, {active: false});
  Object.assign(next, {active: true});
  await moved.mounts.onSceneActivated(next);
  assert.deepEqual([moved.ended, mountOf(moved.hero)], [gone, moved.horse], "nobody gets off or falls there");
});

test("a mount moved while no GM was connected has its rider back as the GM is ready, sees the map, starts a fight or takes over", async () => {
  const ridden = async () => {
    const run = world();
    await run.mount();
    await turns();
    return run;
  };
  const left = ({game, horse}) => { game.user.id = "ana"; return horse.update({x: horse.x + 1000}); };
  const run = await ridden();
  await left(run);
  await turns();
  assert.deepEqual([at(run.hero), at(run.horse)], [[6, 6], [5, 15]]);
  await run.mounts.catchUp([run.scene]);
  assert.deepEqual(at(run.hero), [6, 6], "a player's client moves nobody");
  run.game.user.id = "gm";
  await run.mounts.catchUp([run.scene]);
  assert.deepEqual([at(run.hero), mountOf(run.hero)], [[6, 16], run.horse]);
  assert.equal(run.hero.updates.at(-1).operation.wildpath.ofRide, true, "off the undo list");
  const writes = run.hero.updates.length;
  await run.mounts.catchUp([run.scene]);
  assert.equal(run.hero.updates.length, writes, "one that sits right stays");
  // The runtime calls it, on the active GM's client.
  const wired = await ridden();
  const seated = async step => {
    await left(wired);
    await step();
    await turns();
    return at(wired.hero)[1] === at(wired.horse)[1] + 1;
  };
  const game = {...hookGame(), scenes: {viewed: wired.scene}, combats: {contents: []}};
  let hooks;
  assert.equal(await seated(async () => { hooks = await runtimeHooks(game); }), true, "ready");
  for ( const name of ["canvasReady", "combatStart"] ) assert.equal(await seated(() => hooks[name].forEach(run => run())), true, name);
  const second = {...hookGame(), user: {id: "gm2", isGM: true}, scenes: game.scenes, combats: game.combats};
  assert.equal(await seated(async () => { hooks = await runtimeHooks(second); }), false, "not the active GM");
  second.users.activeGM = {id: "gm2"};
  assert.equal(await seated(() => hooks.userConnected.forEach(run => run({id: "gm", isGM: true}, false))), true, "taken over");
  // So do a Token made and a Scene activated reach it.
  const call = async (name, ...args) => { hooks[name].forEach(run => run(...args)); await turns(); };
  await wired.hero.update({"flags.wildpath.mount": "gone"});
  await call("createToken", wired.hero, {});
  assert.equal(wired.hero.flags.wildpath.mount, null);
  wired.horse.actorLink = true;
  await call("updateScene", wired.scene, {name: "Map"});
  assert.equal(wired.horse.actor.effects.length, 1);
  await call("updateScene", wired.scene, {active: true});
  assert.deepEqual(wired.horse.actor.effects, []);
  // And a Scene made or deleted.
  for ( const [name, effects] of [["createScene", []], ["deleteScene", []]] ) {
    wired.horse.actor.effects.push(wired.ride);
    await wired.hero.update({"flags.wildpath.mount": "horse"});
    if ( name === "deleteScene" ) wired.horse.actor.getDependentTokens = () => [];
    await call(name, wired.scene, {});
    assert.deepEqual(wired.horse.actor.effects, effects, name);
  }
});

test("the GM's Ctrl+Z takes back the mount's move, its rider with it, and never the ride's own changes alone", async t => {
  restoreGlobals(t, "canvas");
  const own = {type: "update", data: [{_id: "hero", x: 100}]};
  const history = [own];
  globalThis.canvas = {tokens: {history}};
  const {scene, hero, horse, falls, mount, mounts, state} = world({movement: [{mode: "fly"}]});
  const undo = async () => {
    const {data: [{_id, ...data}]} = history.pop();
    await scene.tokens.get(_id).update(data, {isUndo: true});
    await turns();
  };
  await mount();
  assert.deepEqual(history, [own], "mounting adds nothing, and the GM's own move of the rider before it stays");
  await horse.update({x: 1000});
  await turns();
  assert.deepEqual([at(hero), history.map(entry => entry.data[0]._id)], [[6, 11], ["hero", "horse"]]);
  await undo();
  assert.deepEqual([at(horse), at(hero), mountOf(hero), horse.actor.effects.length, falls], [[5, 5], [6, 6], horse, 1, []]);
  assert.deepEqual(history, [own]);
  // Nor one in view of the same id as a duplicated Scene's rider.
  Object.assign(globalThis.canvas, {scene});
  history.push({type: "update", data: [{_id: "hero", x: 1}]});
  await mounts.onTokenUpdated({...hero, parent: {id: "copy", tokens: []}}, {flags: {}}, {wildpath: {ofRide: true}});
  assert.equal(history.length, 2);
  history.pop();
  // Another change of the GM's landing while the rider follows keeps its place.
  await horse.update({x: 1000});
  history.push({type: "update", data: [{_id: "other", x: 700}]});
  await turns();
  await mounts.afterResolution({state: state({mount: "off"}, hero)});
  assert.equal(mountOf(hero), null);
  assert.deepEqual(history.map(entry => entry.data[0]._id), ["hero", "horse", "other"], "nor does Dismount");
});

test("a rider's own move is refused to a player: it moves with its mount", async () => {
  const {scene, hero, horse, game} = world();
  hero.flags = {wildpath: {mount: horse.id}};
  const intent = {movementId: "m", tokenRef: {type: "token", id: "hero", scope: "scene"}, sceneRef: {type: "scene", id: "scene"}, sourceUserId: "ana", movementKind: "voluntary",
    origin: {x: hero.x, y: hero.y}, destination: {x: hero.x + 100, y: hero.y}, waypoints: []};
  const approval = await authorizeFoundryMovementIntent({intent, game: {...game, scenes: {get: () => scene}}});
  assert.deepEqual([approval.approved, approval.code], [false, "MOVEMENT_RIDING"]);
});
