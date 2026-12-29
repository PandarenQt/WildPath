import {test} from "node:test";
import assert from "node:assert/strict";
import {validateActionDefinition, actionDefinitionFromItem, normalizeActionDefinition} from "../module/helpers/action-definitions.mjs";
import {EFFECT_ENDINGS, builderGaps, definitionToBuilder} from "../module/helpers/action-builder.mjs";
import {commonAction} from "../module/helpers/common-actions.mjs";
import {resolveActionConfiguration} from "../module/helpers/action-configuration.mjs";
import {planStagedActionResolution} from "../module/resolvers/action-pipeline-resolver.mjs";
import {conditionImmunitiesFromRuleElements, resourceCapsFromRuleElements} from "../module/helpers/rule-elements.mjs";
import {ruleGaps, rulesToRows} from "../module/helpers/rule-builder.mjs";
import {suffocate} from "../module/adapters/foundry-v14-automation-dispatcher.mjs";
import {changedDeathSaves, createFoundryDying} from "../module/adapters/foundry-v14-dying.mjs";
import {createFoundrySummons} from "../module/adapters/foundry-v14-summons.mjs";
import {endEffectsByPlace, endEffectsOnTargets, endEffectsWhenEscaped, endEffectsWithItem} from "../module/resolvers/foundry-multiplayer-runtime.mjs";

/* What happens to a creature: its breath, its death saves, a hold on it, and what ends its effects and its summons. */

const action = (more={}) => ({schemaVersion: 1, id: "action:lantern", label: "Lantern", costs: {allOf: []}, targeting: {type: "self"}, ...more});
const errorsOf = definition => validateActionDefinition(normalizeActionDefinition(definition)).errors.map(entry => entry.path);

/* Breathing */

test("a creature that needs no air never runs out; one that breathes water only in water, and gets back what it lost", async () => {
  const drown = async (rules, {water=false, statuses=["suffocating"], gained=0}={}) => {
    let exhaustion = gained;
    const flags = {breathLeft: 0, exhaustionGained: gained};
    const effect = {statuses: new Set(statuses), flags: {wildpath: flags}, async setFlag(_scope, key, value) { flags[key] = value; }};
    const actor = {effects: [effect], system: {}, async toggleCondition(_type, {levels}) { exhaustion += levels; },
      getConditionImmunities: () => conditionImmunitiesFromRuleElements([{ruleElements: rules}])};
    effect.parent = actor;
    const token = {_source: {x: 0, y: 0, width: 1, height: 1}, parent: {grid: {size: 100}, regions: [], flags: {wildpath: {environment: {water}}}}};
    return [await suffocate(actor, token), exhaustion, flags.breathLeft];
  };
  const immune = id => [{schemaVersion: 1, id: "gills", type: "ConditionImmunity", data: {conditions: [id]}}];
  assert.deepEqual(await drown([]), [true, 1, 0], "without the rule, as before");
  assert.deepEqual(await drown(immune("suffocating"), {gained: 2}), [false, 0, null], "it breathes again");
  assert.deepEqual(await drown(immune("drowning"), {water: true}), [false, 0, null]);
  assert.deepEqual(await drown(immune("drowning"), {statuses: ["suffocating", "drowning"]}), [false, 0, null], "an effect that drowns it out of water");
  assert.deepEqual(await drown(immune("drowning")), [true, 1, 0], "strangled on land");
  // Under water and in smoke at once: the water costs it nothing, the smoke still does.
  const effect = statuses => { const flags = {breathLeft: 5}; return {statuses: new Set(statuses), flags: {wildpath: flags}, async setFlag(_scope, key, value) { flags[key] = value; }}; };
  const [water, smoke] = [effect(["suffocating", "drowning"]), effect(["suffocating"])];
  await suffocate({effects: [water, smoke], system: {}, getConditionImmunities: () => ["drowning"]});
  assert.deepEqual([water.flags.wildpath.breathLeft, smoke.flags.wildpath.breathLeft], [null, 4]);
});

/* Death saves */

const hero = ({id="hero", health=0, saves={successes: 0, failures: 0}, type="character", caps={}}={}) => ({uuid: `Actor.${id}`, id, type, effects: [], items: [],
  system: {resources: {health: {value: health, max: 30}}, deathSaves: saves, resourceCaps: caps, details: {}}, flags: {},
  async update(data) { for ( const [path, value] of Object.entries(data) ) {
    if ( path === "system.deathSaves" ) this.system.deathSaves = value;
    if ( path === "system.resources.health.value" ) this.system.resources.health.value = value;
  } },
  async toggleCondition(type) { this.effects.push({system: {type}}); }, async toggleStatusEffect(type) { this.effects.push({system: {type}}); },
  async setFlag(_scope, key, value) { this.flags.wildpath = {...this.flags.wildpath, [key]: value}; }, async unsetFlag() {}});
const dyingFor = (roll, user="gm") => {
  const rolled = [];
  const dying = createFoundryDying({game: {user: {id: user}, users: {activeGM: {id: "gm"}}, combats: []}, rollHours: async () => 1,
    coordinator: {resolveAuthorityAction: async ({onComplete}) => { rolled.push(roll); onComplete({state: {status: "completed",
      results: {saveResolution: {results: [{roll}]}}}}); return {ok: true}; }}, resolveAction: async () => ({ok: true, options: {}})});
  return {dying, rolled};
};
const listening = async run => {
  const heard = [], before = globalThis.game;
  globalThis.game = {wildpath: {automation: {dispatch: async (type, {actor, data}) => { heard.push([type, actor.id, data]); }}}};
  try { await run(); } finally { globalThis.game = before; }
  return heard;
};

test("a death save tells its creature's Triggers once its outcome counts, by one client", async () => {
  const roll = async (roll, options, user) => {
    const actor = hero(options);
    const {dying} = dyingFor(roll, user);
    return (await listening(() => dying.onTurnStart({combatant: {actor}}))).filter(([type]) => type === "deathSave.resolved").map(entry => entry[2]);
  };
  assert.deepEqual(await roll({die: 14, total: 14}), [{success: true, natural: 14, total: 14, margin: 4, successes: 1, failures: 0, stable: false, died: false}]);
  assert.deepEqual(await roll({die: 1, total: 6}, {saves: {successes: 1, failures: 0}}),
    [{success: false, natural: 1, total: 6, margin: -4, successes: 1, failures: 2, stable: false, died: false}]);
  assert.deepEqual((await roll({die: 5, total: 5}, {saves: {successes: 0, failures: 2}})).map(({failures, died}) => [failures, died]), [[3, true]]);
  assert.deepEqual((await roll({die: 12, total: 12}, {saves: {successes: 2, failures: 1}})).map(({stable, failures}) => [stable, failures]), [[true, 0]]);
  assert.deepEqual(await roll({die: 14, total: 14}, {}, "player"), []);
});

test("a ResourceCap of 0 on deathSaves: no death save while it lasts, and damage still counts", async () => {
  const caps = resourceCapsFromRuleElements([{system: {ruleElements: []}, ruleElements: [{schemaVersion: 1, id: "still", type: "ResourceCap", data: {resources: ["deathSaves"], maximum: 0}}]}]);
  assert.equal(caps.deathSaves, 0);
  const actor = hero({caps});
  const {dying, rolled} = dyingFor({die: 3, total: 3});
  await dying.onTurnStart({combatant: {actor}});
  assert.deepEqual([rolled.length, actor.system.deathSaves.failures, actor.effects.length], [0, 0, 0], "it lies there");
  await dying.afterPlans(actor, [{type: "durabilityDamage", plan: {type: "damage", from: 0, to: 0, max: 30, amount: 2}}]);
  assert.equal(actor.system.deathSaves.failures, 1);
});

test("deathSaves adds, sets and clears on each dying target, by save and check", async () => {
  assert.deepEqual(changedDeathSaves({failures: {set: 0}}, {successes: 1, failures: 2}), {deathSaves: {successes: 1, failures: 0}});
  assert.deepEqual(changedDeathSaves({failures: {add: 1}}, {successes: 3, failures: 0}), {deathSaves: {successes: 0, failures: 1}}, "stable no more");
  assert.deepEqual(changedDeathSaves({successes: {add: 2}, failures: {add: -1}}, {successes: 1, failures: 2}), {deathSaves: {successes: 3, failures: 0}});
  const run = async (deathSaves, more={}) => {
    const all = [hero({id: "a", saves: {successes: 0, failures: 2}}), hero({id: "b", saves: {successes: 1, failures: 0}}), hero({id: "up", health: 9}), hero({id: "beast", type: "npc"})];
    const targets = all.map(actor => ({actorRef: actor.uuid, tokenId: actor.id}));
    const {results={}, save} = more;
    const killed = await dyingFor({}).dying.afterResolution({options: {targetActors: Object.fromEntries(all.map(actor => [`token:${actor.id}`, actor]))},
      state: {actionDefinition: {deathSaves, ...(save ? {save} : {})}, targets, mutationPlans: [], results}});
    return [killed, all.map(actor => Object.values(actor.system.deathSaves).join())];
  };
  assert.deepEqual(await run({failures: {add: 1}}), [["Actor.a"], ["0,3", "1,1", "0,0", "0,0"]], "the third failure kills; only who makes death saves at 0");
  assert.deepEqual(await run({failures: {add: 1}}, {results: {checkResolution: {success: false}}}), [[], ["0,2", "1,0", "0,0", "0,0"]]);
  const saves = {saveResolution: {results: [{ok: true, success: true, target: {actorRef: "Actor.a", tokenId: "a"}}, {ok: true, success: false, target: {actorRef: "Actor.b", tokenId: "b"}}]}};
  assert.deepEqual(await run({failures: {add: 1}}, {save: {ability: "might"}, results: saves}), [[], ["0,2", "1,1", "0,0", "0,0"]], "who failed");
  assert.deepEqual(errorsOf(action({deathSaves: {failures: {set: 0}, successes: {add: 1}}})), []);
  for ( const bad of [{}, true, {failures: 1}, {failures: {add: 0}}, {failures: {set: 4}}, {failures: {add: 1, set: 1}}, {fails: {add: 1}}] ) assert.deepEqual(errorsOf(action({deathSaves: bad})), ["deathSaves"], JSON.stringify(bad));
  assert.deepEqual(errorsOf(action({deathSaves: {failures: {add: 1}, on: "failure"}})), ["deathSaves.on"], "no save to fail");
});

test("a reaction's deathSaves count on its state alone, by the active GM only", async () => {
  const [ally, before] = [hero({id: "ally", saves: {successes: 1, failures: 2}}), globalThis.fromUuid];
  const state = {actionDefinition: {deathSaves: {failures: {set: 0}}}, targets: [{actorRef: "Actor.ally", tokenId: "ally"}], mutationPlans: [], results: {}};
  globalThis.fromUuid = async uuid => (uuid === "Actor.ally") ? ally : null;
  try {
    assert.deepEqual(await dyingFor({}, "player").dying.afterResolution({state}), []);
    assert.equal(ally.system.deathSaves.failures, 2);
    assert.deepEqual(await dyingFor({}).dying.afterResolution({state}), []);
    assert.deepEqual(ally.system.deathSaves, {successes: 1, failures: 0});
    state.actionDefinition.deathSaves = {failures: {add: 3}};
    assert.deepEqual(await dyingFor({}).dying.afterResolution({state}), ["Actor.ally"]);
  } finally { globalThis.fromUuid = before; }
});

test("a death save made to succeed, or decided without its roll, counts as decided", async () => {
  const run = async result => {
    const actor = hero({saves: {successes: 0, failures: 1}});
    const dying = createFoundryDying({game: {user: {id: "gm"}, users: {activeGM: {id: "gm"}}, combats: []}, rollHours: async () => 1,
      coordinator: {resolveAuthorityAction: async ({onComplete}) => { onComplete({state: {status: "completed", results: {saveResolution: {results: [result]}}}}); return {ok: true}; }},
      resolveAction: async () => ({ok: true, options: {}})});
    const [[, , data] = []] = (await listening(() => dying.onTurnStart({combatant: {actor}}))).filter(([type]) => type === "deathSave.resolved");
    return [Object.values(actor.system.deathSaves).join(), data?.success, data?.natural, data?.total, data?.margin];
  };
  assert.deepEqual(await run({ok: true, success: true, succeededInstead: true, roll: {die: 1, total: 1}}), ["1,1", true, 1, 1, -9]);
  assert.deepEqual(await run({ok: true, success: true, automatic: true, roll: null}), ["1,1", true, null, null, null]);
  assert.deepEqual(await run({ok: true, success: false, automatic: true, roll: null}), ["0,2", false, null, null, null]);
  assert.deepEqual(await run({ok: false, success: false, roll: null}), ["0,1", undefined, undefined, undefined, undefined], "no roll at all");
});

test("deathSaves counts after its Action's own damage, once a creature however often it was hit, and never on the dead", async () => {
  const run = async (actor, {hits=1, plans=[], deathSaves={failures: {add: 1}}}={}) => {
    const target = {actorRef: actor.uuid, tokenId: actor.id};
    const {dying} = dyingFor({});
    let killed;
    const heard = await listening(async () => { killed = await dying.afterResolution({options: {targetActors: {[`token:${actor.id}`]: actor}},
      state: {actionDefinition: {deathSaves, attack: {}}, targets: [target], mutationPlans: plans.map(plan => ({type: "durabilityDamage", target, plan})),
        results: {attackResolution: {hits: Array.from({length: hits}, () => ({outcome: "hit", target}))}}}}); });
    return [killed, Object.values(actor.system.deathSaves).join(), heard.filter(([type]) => type === "creature.died").length];
  };
  const drop = {type: "damage", from: 9, to: 0, max: 30, amount: 9, overflow: 0};
  assert.deepEqual(await run(hero(), {plans: [drop]}), [[], "0,1", 0], "dropped by the hit that adds a failure");
  assert.deepEqual(await run(hero(), {hits: 3}), [[], "0,1", 0], "three hits, one creature");
  assert.deepEqual(await run(hero({saves: {successes: 0, failures: 2}}), {plans: [{...drop, from: 0, amount: 2}]}), [["Actor.hero"], "0,3", 1], "killed once");
  assert.deepEqual(await run(hero({saves: {successes: 0, failures: 3}}), {deathSaves: {failures: {set: 0}}}), [[], "0,3", 0], "the dead stay dead");
});

/* Holds */

const held = (id, type, metadata) => ({id, name: id, system: {type}, flags: {wildpath: {conditionEffect: {metadata}}}});
const holder = (id, effects=[]) => ({uuid: `Actor.${id}`, id, items: [], effects, system: {abilities: {might: {value: 18}, wits: {value: 8}}, skills: {athletics: {proficiency: 1}}, level: 5, details: {level: 5}},
  async deleteEmbeddedDocuments(_type, ids) { this.effects = this.effects.filter(effect => !ids.includes(effect.id)); }});

test("a hold escaped by a plain ability check, without a skill", () => {
  const check = skills => commonAction(holder("a", [held("roots", "restrained", {escapeDC: 13, escapeSkills: skills})]), "escape").system.definition.check;
  assert.deepEqual([check(["might"]).ability, check(["might"]).skill, check(["wits", "might"]).ability], ["might", undefined, "might"]);
  assert.equal(check(["athletics"]).skill, "athletics");
  const row = metadata => action({effects: [{id: "roots", type: "condition", conditionId: "restrained", metadata}]});
  assert.deepEqual(errorsOf(row({escapeDC: 13, escapeSkills: ["might"]})), []);
  assert.deepEqual(errorsOf(row({escapeDC: 18, escapeSkills: ["acrobatics", "athletics"], escapeSkillDCs: {athletics: 20}})), []);
  assert.deepEqual(errorsOf(row({escapeDC: 18, escapeSkills: ["acrobatics"], escapeSkillDCs: {athletics: 20}})), ["effects.0.metadata.escapeSkillDCs"]);
  assert.deepEqual(errorsOf(row({escapeDC: "never", escapeSkills: ["strength"], escapeByOthers: "all"})),
    ["escapeDC", "escapeSkills", "escapeByOthers"].map(key => `effects.0.metadata.${key}`));
  for ( const escapeDC of [{value: 13}, true] ) assert.deepEqual(errorsOf(row({escapeDC})), ["effects.0.metadata.escapeDC"], "no number, so no hold");
});

test("escapeDC \"none\": another creature beside it ends the effect with an Action and no check; \"only\", not its own creature", async () => {
  const sleeper = holder("sleeper", [held("doze", "unconscious", {escapeDC: "none", escapeByOthers: "only"}), held("flame", "", {escapeDC: "none", escapeByOthers: true})]);
  const helper = holder("helper");
  assert.equal(commonAction(holder("x", [sleeper.effects[0]]), "escape"), null, "it cannot shake itself awake");
  const wake = commonAction(helper, "free", {target: holder("x", [sleeper.effects[0]])}).system.definition;
  assert.deepEqual([wake.check, wake.costs.allOf[0].capability, wake.range.distance.value, wake.effects.map(({conditionId, levels, checkOutcomePolicy, metadata}) => [conditionId, levels, checkOutcomePolicy, metadata.effectId])],
    [undefined, "action", 5, [["unconscious", -1, "any", "doze"]]]);
  assert.equal(validateActionDefinition(wake).ok, true);
  const douse = commonAction(sleeper, "escape").system.definition;
  assert.deepEqual([douse.check, douse.metadata, douse.effects], [undefined, {endsEffects: ["flame"]}, []], "a custom effect, which it may end itself");
  await endEffectsWhenEscaped({options: {action: {uuid: "common:escape"}, actor: sleeper}, state: {actionDefinition: douse, results: {}}}, {game: {}});
  assert.deepEqual(sleeper.effects.map(effect => effect.id), ["doze"]);
  // An authored Action naming effects this way is not trusted, nor a failed check.
  await endEffectsWhenEscaped({options: {action: {uuid: "Actor.a.Item.b"}, actor: sleeper}, state: {actionDefinition: {metadata: {endsEffects: ["doze"]}}, results: {}}}, {game: {}});
  await endEffectsWhenEscaped({options: {action: {uuid: "common:free"}, actor: sleeper}, state: {actionDefinition: {check: {endsEffects: ["doze"]}}, results: {checkResolution: {success: false}}}}, {game: {}});
  assert.equal(sleeper.effects.length, 1);
});

test("of several holds the one without a check is a choice that takes the check away", async () => {
  const actorSystem = {resources: {action: {value: 1, max: 1}}, pools: []};
  const both = commonAction(holder("a", [held("net", "", {escapeDC: 12}), held("flame", "", {escapeDC: "none"})]), "escape").system.definition;
  assert.equal(both.check.dc.value, 12);
  assert.equal(validateActionDefinition(both).ok, true);
  const pick = value => resolveActionConfiguration({definition: both, actorSystem, choices: {hold: value}}).configuration.effectiveDefinition;
  assert.deepEqual([pick("escaped-1").check.endsEffects, pick("escaped-2").check, pick("escaped-2").metadata.endsEffects], [["net"], null, ["flame"]]);
  // Through the pipeline: no roll is asked for, and only that hold ends.
  const {state} = planStagedActionResolution({id: "resolution:douse", actorSystem, configuration: {choices: {hold: "escaped-2"}},
    action: {id: "common-escape", type: "action", name: "Escape", system: {definition: both}}, source: {actorId: "a"}, targets: []});
  assert.deepEqual([state.status, state.pendingRequests], ["ready-to-commit", []]);
  const actor = holder("a", [held("net", "", {}), held("flame", "", {})]);
  assert.deepEqual(await endEffectsWhenEscaped({options: {action: {uuid: "common:escape"}, actor}, state}, {game: {}}), ["flame"]);
});

/* Endings */

test("itemLost ends with the attunement or the item, not as it is put away; itemGone as before", async () => {
  const run = async (system, options) => {
    const wearer = {id: "w", uuid: "Actor.w", ended: [], effects: ["itemGone", "itemLost"].map(when => ({id: when, flags: {wildpath: {conditionEffect: {definition: {endsWhen: when}, metadata: {fromItem: "I"}}}}})),
      async deleteEmbeddedDocuments(_type, ids, {wildpath}) { this.ended.push(...ids.map(id => `${id}:${wildpath.endedBy}`)); }};
    await endEffectsWithItem({uuid: "I", actor: wearer, system}, {game: {user: {id: "gm"}, users: {activeGM: {id: "gm"}}, actors: [wearer], scenes: []}, ...options});
    return wearer.ended;
  };
  const both = ["itemGone:itemGone", "itemLost:itemLost"];
  assert.deepEqual(await run({active: false, attunement: "attuned"}), ["itemGone:itemGone"]);
  assert.deepEqual(await run({active: true, attunement: "attuned"}), []);
  assert.deepEqual(await run({active: true, attunement: "required"}), both);
  assert.deepEqual(await run({active: true}, {gone: true}), both);
  const item = {id: "i", uuid: "Actor.w.Item.i", type: "action", documentName: "Item", system: {definition: action({effects: [{id: "e", type: "condition", conditionId: "prone", metadata: {endsWhen: "itemLost"}}],
    summon: {actorRef: "Actor.pet", endsWhen: ["itemLost", {when: "sourceFar", feet: 60}]}})}};
  const {definition, errors} = actionDefinitionFromItem(item);
  assert.deepEqual([errors ?? [], definition.effects[0].metadata.fromItem, definition.summon.metadata.fromItem], [[], item.uuid, item.uuid]);
});

test("place: an effect ends as its creature's own move ends in sunlight, Bright Light or out of water", async () => {
  const run = async (scene, {type="movement.completed", user="gm", token="a"}={}) => {
    const places = {sun: {equals: {path: "inSunlight", value: true}}, dry: {not: {equals: {path: "environment.water", value: true}}}};
    const actor = {ended: [], effects: Object.entries(places).map(([id, where]) => ({id, flags: {wildpath: {conditionEffect: {definition: {endsWhen: ["attacks", {when: "place", where}]}}}}})),
      async deleteEmbeddedDocuments(_type, ids, {wildpath}) { this.ended.push(...ids, wildpath.endedBy); }};
    const document = {id: "a", actor, _source: {x: 0, y: 0, width: 1, height: 1}, parent: {id: "s", grid: {size: 100, distance: 5}, lights: [], tokens: [], regions: [], ...scene}};
    await endEffectsByPlace({type, data: {tokenRef: `token:s.${token}`}}, {game: {user: {id: user}, users: {activeGM: {id: "gm"}},
      scenes: {get: () => ({tokens: {get: id => (id === "a" ? document : null)}})}}});
    return actor.ended;
  };
  const tags = (sunlight, water) => ({flags: {wildpath: {sunlight, environment: {water}}}});
  assert.deepEqual(await run(tags(false, true)), []);
  assert.deepEqual(await run(tags(true, true)), ["sun", "place"]);
  assert.deepEqual(await run(tags(true, false)), ["sun", "dry", "place"]);
  for ( const options of [{type: "movement.transition"}, {user: "player"}, {token: "other"}] ) assert.deepEqual(await run(tags(true, false), options), []);
  const ending = endsWhen => errorsOf(action({effects: [{id: "veil", type: "effect", name: "Veil", ruleElements: [], endsWhen}]}));
  assert.deepEqual(ending([{when: "place", where: {equals: {path: "inBrightLight", value: true}}}, "itemLost"]), []);
  assert.deepEqual(ending(["place", {when: "place"}, {when: "attacks", where: {}}]).length, 3);
  // The sheet offers the three by name; another place is kept as JSON.
  const veil = endsWhen => action({effects: [{id: "veil", type: "effect", name: "Veil", ruleElements: [], endsWhen}]});
  assert.ok(["brightLight", "sunlight", "leavesWater", "itemLost", "incapacitated", "sourceIncapacitated"].every(key => EFFECT_ENDINGS.includes(key)) && !EFFECT_ENDINGS.includes("place"));
  assert.deepEqual(definitionToBuilder(normalizeActionDefinition(veil([{when: "place", where: {equals: {path: "inSunlight", value: true}}}]))).effects[0].endsWhen, ["sunlight"]);
  assert.deepEqual(definitionToBuilder(normalizeActionDefinition(veil([{when: "incapacitated", of: "source"}, "incapacitated"]))).effects[0].endsWhen, ["incapacitated", "sourceIncapacitated"]);
  assert.deepEqual(builderGaps(veil({when: "place", where: {equals: {path: "environment.lava", value: true}}})), ["effects.endsWhen"]);
});

test("an effect that ends by moving and by place is ended once by one move", async () => {
  const ended = [];
  const actor = {uuid: "Actor.a", effects: [{id: "veil", flags: {wildpath: {conditionEffect: {definition: {endsWhen: [{when: "place", where: {equals: {path: "inSunlight", value: true}}}]}}}}}],
    async deleteEmbeddedDocuments(_type, ids) { ended.push(...ids); await null; this.effects = []; }};
  const document = {id: "a", actor, _source: {x: 0, y: 0, width: 1, height: 1}, parent: {id: "s", grid: {size: 100, distance: 5}, lights: [], tokens: [], regions: [], flags: {wildpath: {sunlight: true}}}};
  const options = {game: {user: {id: "gm"}, users: {activeGM: {id: "gm"}}, scenes: {get: () => ({tokens: {get: () => document}})}}};
  const event = {type: "movement.completed", data: {tokenRef: "token:s.a"}};
  await Promise.all([endEffectsByPlace(event, options), endEffectsByPlace(event, options)]);
  assert.deepEqual(ended, ["veil"]);
});

/* Summons */

const board = () => {
  const grid = {type: 1, isSquare: true, isHexagonal: false, isGridless: false, distance: 5, size: 100, sizeX: 100, sizeY: 100, units: "ft",
    getOffset: point => ({i: Math.floor(point.y / 100), j: Math.floor(point.x / 100)})};
  const scene = {id: "s", grid, dimensions: {distance: 5, size: 100, units: "ft"}, async deleteEmbeddedDocuments(_type, ids) { gone.push(...ids); tokens = tokens.filter(token => !ids.includes(token.id)); }};
  const gone = [], controlled = [];
  const token = (id, field, summon, disposition=1) => ({id, uuid: `Scene.s.Token.${id}`, documentName: "Token", parent: scene, actor: {uuid: `Actor.${id}`, id, effects: [], items: [], system: {}}, disposition, name: id,
    width: 1, height: 1, elevation: 0, x: 0, y: 0, _source: {x: field * 100, y: 0, elevation: 0}, flags: {wildpath: summon ? {summon: {casterUuid: "Actor.witch", ...summon}} : {}},
    getOccupiedGridSpaceOffsets: (at={}) => [{i: 0, j: (at.x ?? 0) / 100}], async update(data) { Object.assign(this, data); }});
  const leash = {endsWhen: [{when: "sourceFar", feet: 30}, "itemLost"], metadata: {fromItem: "I"}, tags: ["id:call"]};
  let tokens = [token("witch", 0), token("near", 6, leash), token("far", 9, leash), token("free", 40, {endsWhen: "itemGone", metadata: {fromItem: "I"}, tags: ["id:other"]}), token("stranger", 50, {casterUuid: "Actor.other", ...leash})];
  Object.defineProperty(scene, "tokens", {get: () => Object.assign([...tokens], {get: id => tokens.find(entry => entry.id === id)})});
  const of = user => createFoundrySummons({game: {user: {id: user}, users: {activeGM: {id: "gm"}}, scenes: [scene], combats: [], actors: []},
    companions: {setControllers: async (actor, options) => controlled.push([actor.id, options.controllers])},
    fromUuid: async uuid => tokens.find(entry => entry.actor.uuid === uuid)?.actor ?? null});
  return {scene, of, gone, controlled};
};

test("a summon leaves once its summoner is too far, whoever moved, or its item is gone; on the active GM", async () => {
  const moved = async (id, {type="movement.completed", user="gm"}={}) => {
    const {of, gone} = board();
    await of(user).onMoved({type, data: {tokenRef: `token:s.${id}`}});
    return gone;
  };
  assert.deepEqual([await moved("witch"), await moved("far"), await moved("near"), await moved("stranger")], [["far"], ["far"], [], []], "exactly 30 feet stays; a summoner not here is not judged");
  assert.deepEqual([await moved("witch", {type: "movement.started"}), await moved("witch", {user: "player"})], [[], []]);
  // Its own leash: to where it appeared, whatever its summoner does.
  const strayed = async (field, placed) => {
    const {scene, of, gone} = board();
    Object.assign(scene.tokens.get("free").flags.wildpath.summon, {endsWhen: [{when: "placeFar", feet: 60}], placed: {x: placed * 100, y: 0, elevation: 0}});
    scene.tokens.get("free")._source.x = field * 100;
    await of("gm").onMoved({type: "movement.completed", data: {tokenRef: "token:s.free"}});
    return gone;
  };
  assert.deepEqual([await strayed(12, 0), await strayed(13, 0), await strayed(40, 30)], [[], ["free"], []]);
  const ended = async (system, options) => {
    const {of, gone} = board();
    await of("gm").onItemEnded({uuid: "I", actor: {}, system}, options);
    return gone;
  };
  assert.deepEqual(await ended({active: false}), ["free"], "put away: only itemGone");
  assert.deepEqual(await ended({active: true, attunement: "required"}), ["near", "far", "free", "stranger"]);
  assert.deepEqual(await ended({active: true, attunement: "attuned"}), []);
  const summon = endsWhen => errorsOf(action({summon: {actorRef: "Actor.pet", endsWhen}}));
  assert.deepEqual([summon("damaged"), errorsOf(action({summon: {actorRef: "Actor.pet", fades: 10}})), errorsOf(action({summon: {actorRef: "Actor.pet", fades: 0}}))], [[], [], ["summon.fades"]]);
  assert.deepEqual([summon("itemGone"), summon({when: "sourceFar"}), summon("attacks"), summon([])], [[], ["summon.endsWhen"], ["summon.endsWhen"], ["summon.endsWhen"]]);
  assert.deepEqual([summon({when: "placeFar", feet: 60}), summon("placeFar"), summon({when: "placeFar"})].map(errors => errors.length), [0, 1, 1]);
});

test("ends.control: a summon turns on its summoner and stays, by its own Trigger, as a target, or all of its user's", async () => {
  const turn = async (sourceId, targetId, ends={}, type="self") => {
    const {scene, of, gone, controlled} = board();
    const definition = {ends: {control: "hostile", ...ends}, targeting: {type}};
    const targets = [{tokenId: targetId, actorId: targetId}];
    await endEffectsOnTargets({options: {}, state: {actionDefinition: definition, targets, source: {tokenRef: sourceId}, results: {actionResult: {context: {targets}}}}},
      {fromUuid: async () => scene.tokens.get(sourceId), game: {}, turnSummons: (scene, ids) => of("gm").turnHostile(scene, ids)});
    return [controlled.map(([id, by]) => [id, by.length]), scene.tokens.filter(token => token.disposition === -1).map(token => token.id), gone];
  };
  assert.deepEqual(await turn("near", "near"), [[["near", 0]], ["near"], []], "its own Trigger");
  assert.deepEqual((await turn("witch", "witch", {summonedBy: ["id:call"]}))[1], ["near", "far"], "all its user's of one Action");
  assert.deepEqual((await turn("witch", "stranger", {fromSource: true}, "single"))[1], [], "not its own");
  assert.deepEqual(errorsOf(action({ends: {control: "hostile", summonedBy: ["id:call"]}})), []);
  assert.deepEqual([errorsOf(action({ends: {control: "gone"}})), errorsOf(action({ends: {control: "hostile", summons: true}}))], [["ends.control"], ["ends.control"]]);
});

test("the item sheet keeps the breathing immunity and the death-save cap", () => {
  const rules = [{schemaVersion: 1, id: "a", type: "ConditionImmunity", data: {conditions: ["suffocating", "drowning"]}},
    {schemaVersion: 1, id: "b", type: "ResourceCap", data: {resources: ["deathSaves"], maximum: 0}}];
  const rows = rulesToRows(rules);
  assert.deepEqual([rows[0].conditions, rows[1].caps.deathSaves, ruleGaps(rules)], ["suffocating, drowning", true, []]);
});

test("ends.summons and ends.control on all of one's summons: from a Trigger as from a click, never from a creature that picks itself", async () => {
  const run = async (ends, {type="single", uuid=null}={}) => {
    const {scene, of, gone, controlled} = board();
    const targets = [{tokenId: "witch", actorId: "witch"}];
    await endEffectsOnTargets({options: {action: {uuid}}, state: {actionDefinition: {ends, targeting: {type}}, targets, source: {tokenRef: "witch"}, results: {actionResult: {context: {targets}}}}},
      {fromUuid: async () => scene.tokens.get("witch"), game: {}, turnSummons: (scene, ids) => of("gm").turnHostile(scene, ids), dismissSummon: (_scene, ids) => gone.push(...ids)});
    return ends.summons ? gone : controlled.map(([id]) => id);
  };
  const all = ["near", "far", "free"];
  for ( const ends of [{summons: true}, {control: "hostile"}] ) {
    assert.deepEqual(await run(ends), all, "a Trigger's, which runs as a single target's");
    assert.deepEqual(await run(ends, {type: "self", uuid: "Actor.witch.Item.a"}), all);
    assert.deepEqual(await run(ends, {uuid: "Actor.witch.Item.a"}), [], "one target, itself: no summon");
  }
});
