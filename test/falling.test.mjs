import {test} from "node:test";
import assert from "node:assert/strict";
import {createFoundryFalling, fallDamageDice} from "../module/adapters/foundry-v14-falling.mjs";
import {validateActionDefinition} from "../module/helpers/action-definitions.mjs";
import {evaluateRuleElement, grantedMovementFromRuleElements} from "../module/helpers/rule-elements.mjs";
import {withGet} from "./fixtures/collection.mjs";

const game = {user: {id: "gm"}, users: {activeGM: {id: "gm"}}, i18n: {localize: () => "Falling"}};
const resolveAction = async options => ({ok: true, action: options.action});
/** A coordinator that completes each fall at once, after `onEach`. */
const completing = (onEach=() => {}) => ({resolveAuthorityAction: async options => {
  onEach(options);
  options.onComplete({state: {status: "completed"}});
  return {ok: true, state: {status: "completed"}};
}});
/** A bat 30 feet up, whose update resolves before its elevation changes (a forced move still under way). */
function batInAir() {
  const bat = {id: "bat", elevation: 30, level: null, updates: [], parent: {id: "scene", levels: {get: () => undefined}},
    async update(data) { this.updates.push(data); }};
  const actor = {uuid: "Actor.bat", isToken: true, token: bat, getGrantedMovement: () => []};
  return {bat, actor, scene: {id: "scene", levels: {get: () => undefined},
    tokens: {get: id => (id === "bat" ? {...bat, actor, update: bat.update.bind(bat)} : undefined)}}};
}

test("a fall hurts 1d6 per full 10 feet, 20d6 at most", () => {
  assert.deepEqual([0, 9, 10, 35, 500].map(fallDamageDice), [0, 0, 1, 3, 20]);
});

test("a creature in the air that gets Prone, or loses its Speed, falls unless it can hover", async () => {
  const resolved = [];
  const coordinator = completing(({resolved: options}) => resolved.push(options.action.system.definition));
  const falling = createFoundryFalling({game, coordinator, resolveAction});
  const token = (elevation, level=null) => ({id: "bat", elevation, level, updates: [], parent: {id: "scene",
    levels: {get: id => (id === "upper" ? {elevation: {bottom: 20}} : undefined)}}, async update(data, operation) { this.updates.push({data, operation}); }});
  const actor = (bat, movement=[]) => ({uuid: "Actor.bat", isToken: true, token: bat, getGrantedMovement: () => movement});

  const flying = token(35);
  await falling.onEffectCreated({parent: actor(flying), statuses: new Set(["prone"])});
  assert.deepEqual(flying.updates, [{data: {elevation: 0}, operation: {wildpath: {movementKind: "forced"}}}], "to the floor, as forced movement");
  assert.deepEqual(resolved[0].damage, [{id: "fall", expression: {type: "dice", number: 3, faces: 6}, damageType: "bludgeoning"}]);
  assert.equal(resolved[0].effects[0].conditionId, "prone");

  const hovering = token(35);
  await falling.onEffectCreated({parent: actor(hovering, [{hover: true}]), statuses: new Set(["prone"])});
  assert.deepEqual(hovering.updates, [], "a creature that can hover stays up");
  const grounded = token(0);
  await falling.onEffectCreated({parent: actor(grounded), statuses: new Set(["stunned"])});
  assert.deepEqual(grounded.updates, [], "on the floor already");
  const upstairs = token(25, "upper");
  await falling.onEffectCreated({parent: actor(upstairs), statuses: new Set(["restrained"])});
  assert.deepEqual(upstairs.updates[0].data, {elevation: 20}, "to its own Level's floor");
  assert.equal(resolved.length, 1, "5 feet: no damage");
  const blessed = token(30);
  await falling.onEffectCreated({parent: actor(blessed), statuses: new Set(["blessed"])});
  assert.deepEqual(blessed.updates, [], "other effects do nothing");
  // A linked creature whose Token is on a Scene the GM's canvas does not show still falls.
  const away = token(20);
  await falling.onEffectCreated({parent: {uuid: "Actor.bat", getActiveTokens: () => [], getDependentTokens: () => [away],
    getGrantedMovement: () => []}, statuses: new Set(["prone"])});
  assert.deepEqual(away.updates[0]?.data, {elevation: 0}, "on its own Scene");
});

test("a creature on the deck of a vehicle in the air does not fall through it; one above it falls onto it, one beside it to the ground", async () => {
  const scene = {id: "scene", levels: {get: () => undefined}};
  const made = (id, x, elevation, type="npc", half=50) => {
    const token = {id, x, y: 0, elevation, level: null, updates: [], parent: scene, actor: {type},
      getCenterPoint: (at=token) => ({x: at.x + half, y: at.y + half}), async update(data) { this.updates.push(data); }};
    return token;
  };
  const ship = made("ship", 0, 30, "vehicle", 150);
  const [aboard, above, beside] = [made("aboard", 100, 30), made("above", 200, 50), made("beside", 300, 30)];
  scene.tokens = withGet([ship, aboard, above, beside]);
  const falling = createFoundryFalling({game, coordinator: completing(), resolveAction});
  for ( const token of [aboard, above, beside] ) await falling.onEffectCreated({statuses: new Set(["prone"]),
    parent: {uuid: `Actor.${token.id}`, isToken: true, token, getGrantedMovement: () => []}});
  assert.deepEqual([aboard, above, beside].map(token => token.updates), [[], [{elevation: 30}], [{elevation: 0}]]);
});

test("a vehicle destroyed in the air falls with those on its deck; deleted, they fall without it; a flyer and one beside it stay", async () => {
  const scene = {id: "scene", levels: {get: () => undefined}};
  const made = (id, x, elevation, type="npc", half=50, movements=[]) => {
    const token = {id, x, y: 0, elevation, level: null, flags: {}, updates: [], parent: scene,
      actor: {uuid: `Actor.${id}`, type, isToken: true, getGrantedMovement: () => movements},
      getCenterPoint: (at=token) => ({x: at.x + half, y: at.y + half}),
      async update(data) { this.updates.push(data); Object.assign(this, data); }};
    token.actor.token = token;
    return token;
  };
  const aboard = () => {
    const rider = made("rider", 0, 30);
    rider.flags = {wildpath: {mount: "aboard"}};
    return [made("aboard", 100, 30), rider, made("flyer", 0, 30, "npc", 50, [{mode: "fly"}]), made("beside", 300, 30), made("above", 200, 50)];
  };
  const down = [[{elevation: 0}], [{elevation: 0}], [], [], []];
  const hurt = [];
  const coordinator = {resolveAuthorityAction: async ({resolved, onComplete}) => {
    hurt.push(resolved.action.system.definition.damage[0].expression.number);
    onComplete({state: {status: "completed"}});
    return {ok: true, state: {status: "completed"}};
  }};
  const falling = createFoundryFalling({game, coordinator, resolveAction});

  const ship = made("ship", 0, 30, "vehicle", 150);
  let crew = aboard();
  scene.tokens = withGet([ship, ...crew]);
  await falling.onEffectCreated({statuses: new Set(["dead"]), parent: ship.actor});
  assert.deepEqual(ship.updates, [{elevation: 0}], "the wreck comes down");
  assert.deepEqual(crew.map(token => token.updates), down);
  assert.deepEqual(hurt, [3, 3, 3], "each a 30-foot fall");

  hurt.length = 0;
  crew = aboard();
  scene.tokens = withGet(crew);
  await falling.onDeckGone(made("ship", 0, 30, "vehicle", 150));
  assert.deepEqual(crew.map(token => token.updates), down);
  assert.deepEqual(hurt, [3, 3]);
  crew = aboard();
  scene.tokens = withGet(crew);
  await falling.onDeckGone(made("ogre", 0, 30, "npc", 150));
  assert.deepEqual(crew.flatMap(token => token.updates), [], "only a vehicle has a deck");
});

test("a creature falls once: the Prone its fall gives it, created before its Token's elevation lands, does not drop it again", async () => {
  // Live round 11: a flyer 30 ft up fell 3d6 then 2d6, its fall's own Prone reading the Token mid-move.
  let falling;
  const {bat, actor, scene} = batInAir();
  let landing = false;
  const resolved = [];
  const coordinator = {resolveAuthorityAction: async ({resolved: options, onComplete}) => {
    resolved.push(options.action.system.definition.damage[0].expression.number);
    // The fall's Prone arrives (createActiveEffect) while the Token still reads 20 ft, and a second one at once (only
    // from the outer fall, so a broken guard fails on its count instead of falling forever).
    bat.elevation = 20;
    if ( !landing ) {
      landing = true;
      await Promise.all([1, 2].map(() => falling.onEffectCreated({parent: actor, statuses: new Set(["prone"])})));
      landing = false;
    }
    onComplete({state: {status: "completed"}});
    return {ok: true, state: {status: "completed"}};
  }};
  falling = createFoundryFalling({game, coordinator, resolveAction});

  await falling.onEffectCreated({parent: actor, statuses: new Set(["paralyzed"])});
  assert.deepEqual([bat.updates, resolved], [[{elevation: 0}], [3]], "one 30-foot fall, 3d6");
  // Once that fall is resolved, a later condition on a creature still in the air drops it again.
  await falling.onEffectCreated({parent: actor, statuses: new Set(["stunned"])});
  assert.equal(bat.updates.length, 2);

  // An Action's fall into an opening: the Prone it lands with does not drop it a second time.
  bat.elevation = 50;
  bat.updates = [];
  resolved.length = 0;
  const pit = createFoundryFalling({game, coordinator, resolveAction,
    fromUuid: () => ({parent: scene})});
  falling = pit;
  await pit.afterResolution({state: {source: {tokenRef: "Scene.scene.Token.caster"}, actionDefinition: {fall: {feet: 40}},
    targets: [{tokenId: "bat"}]}});
  assert.deepEqual([bat.updates, resolved], [[{elevation: -40}], [9]], "one 90-foot fall into the opening");
});

test("a creature falls once: a fall that paused keeps it from falling again until its follow-ups are written", async () => {
  // The fall waits on a prompt, so it returns as it completes (onComplete), before its follow-ups: the dying step's
  // Unconscious (its damage took it to 0 HP) arrives then, the Token still reading 30 ft.
  let falling;
  const records = new Map();
  const during = [];
  let followedUp;
  const coordinator = {
    getRecord: id => records.get(id) ?? null,
    resolveAuthorityAction: async ({resolutionId, onComplete}) => {
      const record = {followingUp: false};
      records.set(resolutionId, record);
      followedUp = (async () => {
        await new Promise(resolve => setTimeout(resolve, 0));
        record.followingUp = true;
        await onComplete({state: {status: "completed"}});
        // Its caller has returned and its drop has ended before the follow-ups run. Only the first fall's (so a broken
        // guard fails on its count instead of falling forever).
        await new Promise(resolve => setTimeout(resolve, 0));
        if ( records.size === 1 ) during.push(await falling.onEffectCreated({parent: actor, statuses: new Set(["unconscious"])}));
        record.followingUp = false;
      })();
      return {ok: true, state: {status: "running"}};
    }};
  falling = createFoundryFalling({game, coordinator, resolveAction});
  const {bat, actor} = batInAir();

  await falling.onEffectCreated({parent: actor, statuses: new Set(["prone"])});
  await followedUp;
  assert.deepEqual([during, bat.updates.length], [[[]], 1], "its Unconscious does not drop it again");
  // Once its follow-ups are written, a later condition on a creature still in the air drops it again.
  assert.equal((await falling.onEffectCreated({parent: actor, statuses: new Set(["stunned"])})).length, 1);
  await followedUp;
});

test("a creature falls once: one of its drops ending keeps the guard of another still under way", async () => {
  // A condition's fall, and an Action's fall into an opening on the same Token meanwhile, hurt after it and still resolving.
  let falling;
  let release;
  const held = new Promise(resolve => { release = resolve; });
  const coordinator = {resolveAuthorityAction: async ({resolutionId, onComplete}) => {
    if ( resolutionId.endsWith(":2") ) await held;
    onComplete({state: {status: "completed"}});
    return {ok: true, state: {status: "completed"}};
  }};
  const {bat, actor, scene} = batInAir();
  falling = createFoundryFalling({game, coordinator, resolveAction,
    fromUuid: () => ({parent: scene})});

  const first = falling.onEffectCreated({parent: actor, statuses: new Set(["prone"])});
  const second = falling.afterResolution({state: {source: {tokenRef: "Scene.scene.Token.caster"}, actionDefinition: {fall: {feet: 10}},
    targets: [{tokenId: "bat"}]}});
  await first;
  assert.equal(bat.updates.length, 2);
  assert.deepEqual(await falling.onEffectCreated({parent: actor, statuses: new Set(["stunned"])}), [],
    "the Action's fall is still under way");
  release();
  await second;
});

test("falls at once are hurt one after another, and a reaction to one spares its count of those still to come", async () => {
  // Six allies and a foe fall as one; the wizard's Feather Fall on the first spares four more allies it sees.
  const spread = ["ana", "foe", "bo", "cy", "di", "ed", "flo"];
  const hurt = [];
  const told = [];
  globalThis.ChatMessage = {create: async data => { told.push(data.content); }};
  globalThis.foundry = {utils: {escapeHTML: String}};
  const scene = {id: "scene", tokenVision: false, grid: {type: 1, size: 100, distance: 5, sizeX: 100, sizeY: 100}, levels: {get: () => undefined}, tokens: null};
  const token = (id, x, disposition) => {
    const made = {id, name: id, x, y: 0, width: 1, height: 1, elevation: 30, level: null, disposition, parent: scene, async update() {}};
    made.actor = {uuid: `Actor.${id}`, isToken: true, token: made, statuses: new Set(), system: {}, items: [], effects: [], getGrantedMovement: () => []};
    return made;
  };
  scene.tokens = [token("wizard", 0, 1), ...spread.map((id, index) => token(id, 100 * (index + 1), (id === "foe") ? -1 : 1))];
  let falling;
  let open = 0;
  const coordinator = {resolveAuthorityAction: async ({resolved, onComplete}) => {
    assert.equal(open += 1, 1, "one at a time");
    hurt.push(resolved.intent.actorRef.slice(6));
    await new Promise(resolve => setTimeout(resolve, 0));
    // The reaction runs while the first fall waits.
    if ( hurt.length === 1 ) falling.onReaction({state: {source: {tokenId: "wizard"}, actionDefinition: {label: "Feather Fall",
      rider: {otherFalls: {count: 4, range: 60}}}}});
    open -= 1;
    onComplete({state: {status: "completed"}});
    return {ok: true, state: {status: "completed"}};
  }};
  const game = {user: {id: "gm"}, users: {activeGM: {id: "gm"}}, i18n: {localize: () => "Falling", format: (_key, {name, by}) => `${name}: ${by}`}};
  scene.tokens.get = id => scene.tokens.find(each => each.id === id);
  falling = createFoundryFalling({fromUuid: () => scene.tokens[0], game, coordinator, resolveAction: async options => ({ok: true, action: options.action, intent: options.intent})});
  const all = () => Promise.all(scene.tokens.slice(1).map(each => falling.onEffectCreated({parent: each.actor, statuses: new Set(["prone"])})));
  await all();
  assert.deepEqual(hurt, ["ana", "foe", "flo"], "the foe is not spared, nor a sixth ally");
  assert.deepEqual(told, ["bo", "cy", "di", "ed"].map(name => `${name}: Feather Fall`));
  hurt.length = 1; // no second reaction
  await falling.onEffectCreated({parent: scene.tokens[1].actor, statuses: new Set(["prone"])});
  assert.deepEqual(hurt, ["ana", "ana"], "a later fall is not spared: the spell ended with those falls");
  falling.onReaction({state: {source: {tokenId: "wizard"}, actionDefinition: {rider: {otherFalls: {count: 4, range: 60}}}}});
  await falling.onEffectCreated({parent: scene.tokens[1].actor, statuses: new Set(["prone"])});
  assert.equal(hurt.length, 3, "a reaction with no fall going on spares none");
  hurt.length = told.length = 0;
  await falling.afterResolution({state: {source: {tokenRef: "Scene.scene.Token.wizard"}, actionDefinition: {fall: {feet: 30}},
    targets: ["ana", "bo", "cy"].map(id => ({tokenId: id}))}});
  assert.deepEqual([hurt, told.length], [["ana"], 2], "a trap dropping three is one moment too");
  delete globalThis.ChatMessage;
});

test("an Action's fall drops each creature that failed its save (every target without one) its feet and resolves that fall once", async t => {
  const resolved = [];
  const coordinator = completing(({resolved: options}) => resolved.push({definition: options.action.system.definition, intent: options.intent}));
  const scene = {id: "scene", levels: {get: () => undefined}, tokens: null};
  const token = (id, elevation=0) => ({id, elevation, level: null, parent: scene, updates: [],
    actor: {uuid: `Actor.${id}`, getGrantedMovement: () => [{hover: true}]},
    async update(data, operation) { this.updates.push({data, operation}); Object.assign(this, data); }});
  const list = [token("caster"), token("failed"), token("saved"), token("ledge", 50)];
  scene.tokens = {get: id => list.find(entry => entry.id === id)};
  const falling = createFoundryFalling({game, coordinator, resolveAction: async options => ({ok: true, ...options}),
    fromUuid: uuid => (uuid === "Scene.scene.Token.caster" ? list[0] : null)});
  const save = (success, tokenId) => ({ok: true, success, target: {tokenId}});
  const state = {source: {tokenRef: "Scene.scene.Token.caster"}, actionDefinition: {save: {ability: "agility"}, fall: {feet: 40}},
    results: {saveResolution: {results: [save(false, "failed"), save(true, "saved"), save(false, "ledge")]}}};

  const fallen = await falling.afterResolution({state});
  assert.deepEqual(fallen.map(entry => entry.id), ["failed", "ledge"], "one that saved stays");
  assert.deepEqual(list[1].updates, [{data: {elevation: -40}, operation: {wildpath: {movementKind: "forced"}}}],
    "40 feet below where it stood, as forced movement, though it can hover");
  assert.equal(list[3].elevation, -40, "the opening is in the floor: one 50 feet above it falls 90 feet into it");
  assert.deepEqual(resolved.map(entry => entry.definition.damage[0].expression), [{type: "dice", number: 4, faces: 6},
    {type: "dice", number: 9, faces: 6}], "a 40-foot fall, and a 90-foot one");
  assert.deepEqual(resolved[0].definition.effects, [{id: "fall-prone", type: "condition", conditionId: "prone", whenDamaged: true}],
    "Prone only if the fall hurt it (an immune creature stays standing)");
  assert.deepEqual(resolved[0].intent.targetRefs, [{actorRef: "Actor.failed", tokenId: "failed", sceneId: "scene"}]);
  await falling.onEffectCreated({parent: {uuid: "Actor.failed", isToken: true, token: list[1], getGrantedMovement: () => []},
    statuses: new Set(["prone"])});
  assert.equal(list[1].updates.length, 1, "the Prone it lands with does not drop it again");
  await falling.onEffectCreated({parent: {uuid: "Actor.ledge", isToken: true, token: list[3], getGrantedMovement: () => []},
    statuses: new Set(["prone"])});
  assert.equal(list[3].updates.length, 1, "nor one that fell from above the floor");
  assert.equal(resolved.length, 2);

  const all = await falling.afterResolution({state: {...state, actionDefinition: {fall: {feet: 5}}, targets: [{tokenId: "saved"}]}});
  assert.deepEqual([all.map(entry => entry.id), list[2].elevation, resolved.length], [["saved"], -5, 2],
    "without a save every target falls; under 10 feet, no damage");
  const missed = await falling.afterResolution({state: {...state, actionDefinition: {attack: {type: "melee"}, fall: {feet: 10}},
    results: {attackResolution: {hits: [{target: {tokenId: "saved"}}]}}, targets: [{tokenId: "saved"}, {tokenId: "failed"}]}});
  assert.deepEqual([missed.map(entry => entry.id), list[2].elevation, list[1].elevation], [["saved"], -15, -40],
    "with an attack, only the creatures it hit fall, one already in a pit from where it stands");
  // No feet of its own: as deep as the opening whose trigger ran it (parentArea's depth), none without one.
  const opening = {...state, actionDefinition: {fall: {}}, targets: [{tokenId: "caster"}]};
  assert.deepEqual(await falling.afterResolution({state: opening, options: {parentArea: {regionId: "fissure"}}}), [],
    "an area with no depth drops nobody");
  const intoIt = await falling.afterResolution({state: opening, options: {parentArea: {regionId: "fissure", depth: 30}}});
  assert.deepEqual([intoIt.map(entry => entry.id), list[0].elevation], [["caster"], -30], "the fissure's 30 feet");
  assert.deepEqual(await createFoundryFalling({game: {...game, user: {id: "player"}}, coordinator, resolveAction: async () => ({ok: true}),
    fromUuid: () => list[0]}).afterResolution({state}), [], "only the active GM");
  const warned = t.mock.method(console, "warn", () => {});
  assert.deepEqual(await createFoundryFalling({game, coordinator, resolveAction: async () => ({ok: true})}).afterResolution({state}), []);
  assert.match(String(warned.mock.calls[0]?.arguments[0]), /WILDPATH\.NOTICE\.FallNoToken/, "no source Token: the GM is told");
});

test("a fall's feet are a positive number, kept on the Action, or none: as deep as the opening that ran it", () => {
  const definition = {schemaVersion: 1, id: "action:pit", label: "Pit", costs: {allOf: []}, targeting: {type: "self"}};
  assert.equal(validateActionDefinition({...definition, fall: {feet: 10}}).ok, true);
  assert.equal(validateActionDefinition({...definition, fall: {}}).ok, true, "its depth is the area's (parentArea)");
  for ( const fall of [{feet: 0}, {feet: "deep"}, [10]] ) {
    assert.deepEqual(validateActionDefinition({...definition, fall}).errors.map(error => error.path), ["fall.feet"]);
  }
});

test("a push out of an area has no distance, direction or landing, and out is true or false", () => {
  const definition = {schemaVersion: 1, id: "action:edge", label: "Edge", costs: {allOf: []}, targeting: {type: "self"},
    save: {ability: "agility", dc: {value: 15}}};
  assert.equal(validateActionDefinition({...definition, push: {out: true, on: "success", maxSize: "large"}}).ok, true);
  for ( const [push, path] of [[{out: true, distance: 10}, "push.distance"], [{out: true, toward: true}, "push.toward"],
    [{out: true, choose: "space"}, "push.choose"], [{out: true, thrown: true}, "push.thrown"], [{out: false}, "push.distance"]] ) {
    assert.ok(validateActionDefinition({...definition, push}).errors.some(error => error.path === path), JSON.stringify(push));
  }
  assert.ok(validateActionDefinition({...definition, push: {out: "yes"}}).errors.some(error => error.path === "push.out"));
});

test("a fly Speed that can hover says so (GrantMovement hover)", () => {
  const owners = [{ruleElements: [{schemaVersion: 1, id: "fly", type: "GrantMovement", data: {mode: "fly", distance: 90, hover: true}},
    {schemaVersion: 1, id: "swim", type: "GrantMovement", data: {mode: "swim", distance: 30}}]}];
  assert.deepEqual(grantedMovementFromRuleElements(owners).map(movement => [movement.mode, movement.hover ?? false]),
    [["fly", true], ["swim", false]]);
});

test("a flyer falls when its last Fly Speed ends, or it is Incapacitated or dies; one raised some other way does not", async () => {
  const coordinator = completing();
  const {onFlightEnded, onEffectCreated} = createFoundryFalling({game, coordinator, resolveAction});
  const flyer = movement => {
    const token = {id: "bat", elevation: 30, level: null, parent: {id: "scene", levels: {get: () => undefined}}, async update(data) { Object.assign(this, data); }};
    return {uuid: "Actor.bat", isToken: true, token, getGrantedMovement: () => movement};
  };
  const fly = {mode: "fly", distance: 60};
  const ended = async (movement, {mode="fly", options}={}) => {
    const parent = flyer(movement);
    await onFlightEnded({parent, system: {ruleElements: [{type: "GrantMovement", data: {mode, distance: 60, hover: true}}]}}, options);
    return parent.token.elevation;
  };
  assert.equal(await ended([]), 0, "the Fly spell ended");
  assert.equal(await ended([fly]), 30, "another Fly Speed, or the recast's, holds it up");
  assert.equal(await ended([], {mode: "swim"}), 30, "an effect that never held it up");
  assert.equal(await ended([], {options: {wildpath: {ended: false}}}), 30, "a replacement is no ending");
  assert.equal(await ended([], {options: {wildpath: {rollback: true}}}), 30);
  const dropped = async movement => {
    const parent = flyer(movement);
    await onFlightEnded({parent, flags: {wildpath: {aloft: true}}, system: {ruleElements: []}});
    return parent.token.elevation;
  };
  assert.deepEqual([await dropped([]), await dropped([fly])], [0, 30], "let go by the grappler that lifted it: it falls, unless it flies");
  // A safe descent (Wind Walk, Winged Boots): down, with no fall to resolve.
  const falls = [];
  const gentle = createFoundryFalling({game, resolveAction, coordinator: completing(options => falls.push(options))});
  const down = async safeDescent => {
    const parent = flyer([]);
    await gentle.onFlightEnded({parent, system: {ruleElements: [{type: "GrantMovement", data: {mode: "fly", distance: 30, safeDescent}}]}});
    return [parent.token.elevation, falls.length];
  };
  assert.deepEqual([await down(true), await down(false)], [[0, 0], [0, 1]], "a safe descent rolls no damage");
  // Still shown on its way up: the height it is at, not the animation's.
  const rising = flyer([]);
  Object.assign(rising.token, {elevation: 12, _source: {elevation: 30}});
  await gentle.onFlightEnded({parent: rising, system: {ruleElements: [{type: "GrantMovement", data: {mode: "fly", distance: 60}}]}});
  assert.equal(falls.at(-1).resolved.action.system.definition.damage[0].expression.number, 3, "30 feet: 3d6");
  falls.length = 1;
  // A linked creature falls where it is now, not from a Token it left in the air on another Scene.
  const left = {...flyer([]).token, id: "left", parent: {id: "old", active: false, levels: {get: () => undefined}}};
  const here = {...flyer([]).token, id: "here", elevation: 0, parent: {id: "now", active: true, levels: {get: () => undefined}}};
  await gentle.onFlightEnded({parent: {uuid: "Actor.pc", getDependentTokens: () => [left, here], getGrantedMovement: () => []},
    system: {ruleElements: [{type: "GrantMovement", data: {mode: "fly", distance: 60}}]}});
  assert.deepEqual([left.elevation, falls.length], [30, 1]);
  const given = async (status, movement) => {
    const parent = flyer(movement);
    await onEffectCreated({parent, statuses: new Set([status])});
    return parent.token.elevation;
  };
  for ( const status of ["incapacitated", "dead"] ) {
    assert.deepEqual([await given(status, [fly]), await given(status, []), await given(status, [{...fly, hover: true}])], [0, 30, 30], status);
  }
});

test("a rider falls as far as its mount and is hurt with it, and not by itself while it rides", async () => {
  const hurt = [];
  const coordinator = completing(({resolved}) => hurt.push([resolved.action.system.definition.damage[0].expression.number]));
  const falling = createFoundryFalling({game, coordinator, resolveAction});
  const parent = {id: "scene", levels: {get: () => undefined}, tokens: null};
  const token = id => ({id, elevation: 30, level: null, parent, updates: [], flags: {}, async update(data) { this.updates.push(data); }});
  const [griffon, rider] = [token("griffon"), token("rider")];
  rider.flags = {wildpath: {mount: "griffon"}};
  const actorOf = each => (each.actor = {uuid: `Actor.${each.id}`, isToken: true, token: each, getGrantedMovement: () => []});
  parent.tokens = Object.assign([griffon, rider], {get: id => [griffon, rider].find(each => each.id === id)});
  await falling.onEffectCreated({parent: actorOf(rider), statuses: new Set(["prone"])});
  assert.deepEqual([rider.updates, hurt], [[], []], "its mount holds it up");
  await falling.onEffectCreated({parent: actorOf(griffon), statuses: new Set(["prone"])});
  assert.deepEqual([griffon.updates, hurt], [[{elevation: 0}], [[3], [3]]], "3d6 each");
  // An opening under both, each of them failing its save: one fall each.
  hurt.length = 0;
  const pit = createFoundryFalling({game, coordinator, resolveAction, fromUuid: () => ({parent})});
  await pit.afterResolution({state: {source: {tokenRef: "Scene.scene.Token.caster"}, actionDefinition: {fall: {feet: 40}},
    targets: [{tokenId: "rider"}, {tokenId: "griffon"}]}});
  assert.deepEqual(hurt, [[7], [7]]);
});

/** A 100-px, 5-ft grid Scene of 1x1 Tokens (`[id, row, column, elevation, rules]`); `rules`: a creature's fall statistics by domain. */
function drops(list, {statuses={}, movement={}, chooseGlide=null, wall=null}={}) {
  const scene = {id: "scene", grid: {isSquare: true, size: 100, sizeX: 100, sizeY: 100, distance: 5, getOffset: ({x, y}) => ({i: Math.floor(y / 100), j: Math.floor(x / 100)}),
    getTopLeftPoint: ({i, j}) => ({x: j * 100, y: i * 100}), getCenterPoint: ({i, j}) => ({x: (j * 100) + 50, y: (i * 100) + 50}),
    measurePath: ([a, b]) => ({distance: Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y)) / 20})},
  dimensions: {sceneRect: {contains: () => true}}, levels: {get: () => undefined},
  walls: (wall == null) ? [] : [{c: [wall, 0, wall, 3000], move: 20, sight: 20, light: 20, dir: 0, door: 0, ds: 0}]};
  const tokens = list.map(([id, row, column, elevation=0, rules={}]) => {
    const token = {id, x: column * 100, y: row * 100, elevation, level: null, width: 1, height: 1, parent: scene, updates: [],
      getCenterPoint: (p=token) => ({x: p.x + 50, y: p.y + 50}), getOccupiedGridSpaceOffsets: (p=token) => [{i: p.y / 100, j: p.x / 100}],
      update: async (data, operation) => { token.updates.push({data, operation}); Object.assign(token, data); }};
    token.actor = {uuid: `Actor.${id}`, isToken: true, token, statuses: new Set(statuses[id] ?? []), getGrantedMovement: () => movement[id] ?? [],
      getStatistic: ([domain], {context}) => ({totalModifier: (typeof rules[domain] === "function") ? rules[domain](context.fall) : (rules[domain] ?? 0)})};
    return token;
  });
  scene.tokens = withGet(tokens);
  const [hurt, raised] = [[], []];
  const falling = createFoundryFalling({game, resolveAction, chooseGlide,
    coordinator: completing(({resolved}) => hurt.push(resolved.action.system.definition.damage[0].expression.number)),
    raise: async (type, {actor, data, targets}) => { raised.push([type, actor.uuid, data, targets.map(target => target.tokenId)]); }, damageOf: state => (state ? 7 : 0)});
  return {scene, falling, hurt, raised, of: id => scene.tokens.get(id)};
}
const prone = token => ({parent: token.actor, statuses: new Set(["prone"])});

test("feet of a fall a rule ignores do not hurt, and its landing tells how far it fell, what it took and whom it landed on", async () => {
  const {falling, hurt, raised, of} = drops([["cat", 2, 2, 60, {"fall.ignored": 30}], ["owl", 5, 5, 40, {"fall.ignored": 200}], ["ox", 5, 5], ["bird", 5, 5, 30],
    ["brick", 8, 8, 40, {"fall.ignored": ({landedOn}) => (landedOn ? 1000 : 0)}], ["mat", 8, 8]]);
  for ( const id of ["cat", "owl", "brick"] ) await falling.onEffectCreated(prone(of(id)));
  assert.deepEqual(hurt, [3], "60 feet less 30, and nothing for the others");
  assert.deepEqual(raised, [["fall.landed", "Actor.cat", {feet: 60, landedOn: 0, damage: 7}, []],
    ["fall.landed", "Actor.owl", {feet: 40, landedOn: 1, damage: 0}, ["ox"]], ["fall.landed", "Actor.brick", {feet: 40, landedOn: 1, damage: 0}, ["mat"]]],
  "one in the air above is not landed on; a predicate may ask whom it lands on");
});

test("a glide lands where its player picks, within its feet and past no wall; else straight down", async () => {
  const asked = [];
  const glide = async (point, options={}) => {
    const made = drops([["bat", 2, 2, 20, {"fall.glide": 2}]], {...options, chooseGlide: async (_token, feet) => { asked.push(feet); return point; }});
    await made.falling.onEffectCreated(prone(made.of("bat")));
    return [made.of("bat").x, made.of("bat").elevation, made.hurt];
  };
  assert.deepEqual(await glide({x: 950, y: 250}), [900, 0, [2]], "35 feet aside of 40, and still hurt");
  assert.deepEqual(await glide({x: 1550, y: 250}), [200, 0, [2]], "too far");
  assert.deepEqual(await glide({x: 950, y: 250}, {wall: 500}), [200, 0, [2]], "a wall between");
  assert.deepEqual(await glide(null), [200, 0, [2]], "declined");
  assert.deepEqual(asked, [40, 40, 40, 40]);
  await glide({x: 950, y: 250}, {statuses: {bat: ["incapacitated"]}});
  assert.equal(asked.length, 4, "one Incapacitated is not asked");
});

test("an effect that holds a creature up lifts it as it comes, keeps it up, and drops it as it ends", async () => {
  const lifting = data => ({system: {ruleElements: [{type: "GrantMovement", data: {mode: "fly", distance: 0, aloft: 20, ...data}}]}});
  for ( const [data, hurt] of [[{}, [2]], [{safeDescent: true}, []]] ) {
    const movement = {};
    const made = drops([["ogre", 2, 2], ["kite", 4, 4, 50]], {movement});
    const effect = {...lifting(data), parent: made.of("ogre").actor};
    movement.ogre = [{mode: "fly", distance: 0, hover: true}];
    await made.falling.onLifted(effect);
    assert.deepEqual([made.of("ogre").elevation, made.of("ogre").updates[0].operation.wildpath.movementKind], [20, "forced"]);
    await made.falling.onEffectCreated(prone(made.of("ogre")));
    assert.equal(made.of("ogre").elevation, 20, "Prone, it stays up");
    movement.ogre = [];
    await made.falling.onFlightEnded(effect);
    assert.deepEqual([made.of("ogre").elevation, made.hurt], [0, hurt]);
    assert.deepEqual(await made.falling.onLifted({...lifting(data), parent: made.of("kite").actor}), [], "one higher already stays");
    // The Action that raised it taken back: down unhurt, whatever its end would do.
    movement.ogre = [{mode: "fly", distance: 0, hover: true}];
    await made.falling.onLifted(effect);
    movement.ogre = [];
    await made.falling.onFlightEnded(effect, {wildpath: {ended: false, rollback: true}});
    assert.deepEqual([made.of("ogre").elevation, made.hurt], [0, hurt]);
  }
  const flight = data => evaluateRuleElement({schemaVersion: 1, id: "up", type: "GrantMovement", data: {mode: "fly", distance: 0, ...data}}, {});
  assert.equal(flight({aloft: 20}).contributions.movement[0].hover, true, "it counts as hovering");
  assert.deepEqual([flight({aloft: 0}).ok, flight({aloft: "high"}).ok, flight({mode: "walk", aloft: 20}).ok], [false, false, false]);
});
