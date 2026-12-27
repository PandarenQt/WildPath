import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {createFoundryAutomationDispatcher} from "../module/adapters/foundry-v14-automation-dispatcher.mjs";
import {createFoundryDying} from "../module/adapters/foundry-v14-dying.mjs";
import {commonAction} from "../module/helpers/common-actions.mjs";
import {resourceCapsFromRuleElements} from "../module/helpers/rule-elements.mjs";

test("a Confused creature draws its behavior table as its turn starts, and only then", async () => {
  const posted = [];
  const table = {draw: async () => ({results: [{name: "8"}], roll: {total: 8}}), toMessage: async results => posted.push(results)};
  const automation = createFoundryAutomationDispatcher({game: {user: {id: "gm"}, users: {activeGM: {id: "gm"}}}, coordinator: {},
    resolveAction: () => null, fromUuid: uuid => (uuid === "Compendium.wildpath.srd-tables.RollTable.confusion" ? table : null)});
  const confused = {id: "c", disabled: false, flags: {wildpath: {conditionEffect: {definition: {
    drawsAtTurnStart: "Compendium.wildpath.srd-tables.RollTable.confusion"}}}}};
  const actor = {id: "a", uuid: "Actor.a", items: [], effects: [confused], statuses: new Set()};
  await automation.dispatch("turn.started", {actor});
  assert.deepEqual(posted, [[{name: "8"}]]);
  await automation.dispatch("turn.ended", {actor});
  confused.disabled = true;
  await automation.dispatch("turn.started", {actor});
  assert.equal(posted.length, 1, "not as its turn ends, nor from a disabled effect");
});

test("a drawn turn table is posted as its turn's Token, not one the Actor has on the GM's canvas", async t => {
  const previous = globalThis.ChatMessage;
  t.after(() => { globalThis.ChatMessage = previous; });
  // Foundry's getSpeaker: a given Token speaks; an Actor alone gets a Token on the viewed Scene.
  globalThis.ChatMessage = {getSpeaker: ({actor, token}) => ({token: (token ?? actor.getActiveTokens()[0]).id})};
  const speakers = [];
  const table = {draw: async () => ({results: [{name: "8"}], roll: {total: 8}}),
    toMessage: async (results, {messageData}) => speakers.push(messageData.speaker)};
  const automation = createFoundryAutomationDispatcher({game: {user: {id: "gm"}, users: {activeGM: {id: "gm"}}}, coordinator: {},
    resolveAction: () => null, fromUuid: async () => table});
  const confused = {id: "c", disabled: false, flags: {wildpath: {conditionEffect: {definition: {drawsAtTurnStart: "RollTable.confusion"}}}}};
  const actor = {id: "a", uuid: "Actor.a", items: [], effects: [confused], statuses: new Set(),
    getActiveTokens: () => [{id: "viewed-scene-token"}]};
  await automation.dispatch("turn.started", {actor, token: {id: "fighting-token"}});
  assert.deepEqual(speakers, [{token: "fighting-token"}]);
  await automation.dispatch("turn.started", {actor, token: {id: "fighting-token", hidden: true}});
  assert.deepEqual(speakers[1], {scene: null, actor: null, token: null, alias: ""}, "a GM-hidden one is not named");
});

test("a suffocating creature holds its breath, then gains Exhaustion each turn, and loses it when it breathes again", async () => {
  const {suffocate, breatheAgain} = await import("../module/adapters/foundry-v14-automation-dispatcher.mjs");
  let exhaustion = 0;
  const effect = {statuses: new Set(["suffocating"]), flags: {wildpath: {}}, async setFlag(scope, key, value) { this.flags.wildpath[key] = value; }};
  const actor = {effects: [effect], system: {abilities: {fortitude: {value: 8}}},
    async toggleCondition(type, {levels}) { exhaustion += levels; }};
  effect.parent = actor;
  assert.equal(await suffocate(actor), false);
  assert.equal(effect.flags.wildpath.breathLeft, 2, "Constitution 8: 30 seconds at least, 3 turns");
  effect.flags.wildpath.breathLeft = 0;
  assert.deepEqual([await suffocate(actor), await suffocate(actor), exhaustion], [true, true, 2]);
  await breatheAgain(effect);
  assert.equal(exhaustion, 0);
});

/** A creature out of breath, its turns ended by the real dispatcher and dying rules under `rulesVersion`. */
function smothered({type="character", fortitude=12, rulesVersion="2014", items=[], health=9}={}) {
  const write = (target, path, value) => { const keys = path.split("."); const last = keys.pop(); keys.reduce((at, key) => at[key] ??= {}, target)[last] = value; };
  const effect = {id: "smother", statuses: new Set(["suffocating"]), flags: {wildpath: {breathLeft: 0}}, system: {ruleElements: []},
    async setFlag(_scope, key, value) { this.flags.wildpath[key] = value; },
    async update(data) { for ( const [path, value] of Object.entries(data) ) write(this, path, value); }};
  const actor = {uuid: "Actor.wizard", id: "wizard", type, items, effects: [effect], flags: {}, conditions: [],
    system: {abilities: {fortitude: {value: fortitude}}, resources: {health: {value: health, max: 20}}, deathSaves: {successes: 0, failures: 0},
      pools: [{id: "relentless-endurance", value: 1, max: 1}],
      get resourceCaps() { return resourceCapsFromRuleElements(actor.effects.map(entry => ({ruleElements: entry.system.ruleElements ?? []})), {}); }},
    toObject() { return {system: {resources: structuredClone(this.system.resources), pools: structuredClone(this.system.pools)}}; },
    async update(data) { for ( const [path, value] of Object.entries(data) ) write(this, path, value); },
    async setFlag(scope, key, value) { this.flags[scope] = {...this.flags[scope], [key]: value}; },
    async unsetFlag(scope, key) { delete this.flags[scope]?.[key]; },
    async toggleCondition(id, {levels=1}={}) { this.conditions.push([id, levels]); this.effects.push({system: {type: id}}); },
    async toggleStatusEffect(id) { this.conditions.push([id, 1]); this.effects.push({system: {type: id}}); }};
  effect.parent = actor;
  const game = {user: {id: "gm"}, users: {activeGM: {id: "gm"}}, combats: [], settings: {get: () => rulesVersion}};
  const dying = createFoundryDying({game, coordinator: {}, resolveAction: async () => ({ok: false})});
  const automation = createFoundryAutomationDispatcher({game, coordinator: {}, resolveAction: () => null, dropToZero: dying.dropToZero});
  return {actor, effect, dying, automation, endTurn: async (count=1) => { for ( let i = 0; i < count; i++ ) await automation.dispatch("turn.ended", {actor}); }};
}

test("2014: out of breath, a creature lasts its Constitution modifier in turns (1 at least), then drops to 0 and is dying", async () => {
  for ( const [fortitude, turns] of [[8, 1], [12, 1], [16, 3]] ) {
    const {actor, endTurn} = smothered({fortitude});
    await endTurn(turns - 1);
    assert.equal(actor.system.resources.health.value, 9, `Constitution ${fortitude}: still up`);
    await endTurn();
    assert.deepEqual([actor.system.resources.health.value, actor.conditions], [0, [["unconscious", 1]]], `Constitution ${fortitude}: dying, no Exhaustion`);
  }
  const monster = smothered({type: "npc"});
  await monster.endTurn();
  assert.deepEqual([monster.actor.conditions, monster.actor.system.deathSaves.failures], [[["dead", 1]], 3], "an NPC dies");
});

test("2014: a creature out of breath can't be healed or stabilized until it can breathe, and one freed in time keeps nothing", async () => {
  const {actor, effect, dying, endTurn} = smothered();
  await endTurn();
  const stabilize = () => dying.afterResolution({options: {targetActors: {"token:w": actor}}, state: {actionDefinition: {stabilize: true}, mutationPlans: [],
    results: {actionResult: {context: {targets: [{actorRef: actor.uuid, tokenId: "w"}]}}}}});
  await stabilize();
  assert.deepEqual([actor.system.resourceCaps.healing, actor.system.deathSaves.successes, commonAction({uuid: "Actor.medic"}, "stabilize", {target: actor})], [0, 0, null]);
  actor.getConditionImmunities = () => ["suffocating"];
  await endTurn();
  assert.deepEqual([effect.system.ruleElements, effect.flags.wildpath.breathLeft], [[], null], "it breathes: the effect holds nothing");
  await stabilize();
  assert.equal(actor.system.deathSaves.successes, 3);

  const freed = smothered({fortitude: 16});
  await freed.endTurn(2);
  freed.actor.effects = [];
  await freed.endTurn(3);
  assert.deepEqual([freed.actor.system.resources.health.value, freed.actor.conditions, freed.actor.system.resourceCaps], [9, [], {}]);
});

test("a creature given breath breathes at once, before any turn ends, and gets its Exhaustion back once", async () => {
  const {actor, effect, automation, endTurn} = smothered();
  await endTurn();
  await automation.onBreathChanged({parent: actor});
  assert.deepEqual(actor.system.resourceCaps, {healing: 0, stabilizing: 0}, "another effect changes nothing");
  actor.getConditionImmunities = () => ["suffocating"];
  await automation.onBreathChanged({parent: {documentName: "Item", parent: actor}});
  assert.deepEqual([actor.system.resourceCaps, effect.flags.wildpath.breathLeft], [{}, null]);
  assert.equal(commonAction({uuid: "Actor.medic"}, "stabilize", {target: actor})?.id != null, true, "Stabilize is offered");

  const modern = smothered({rulesVersion: "2024"});
  await modern.endTurn(2);
  modern.actor.getConditionImmunities = () => ["suffocating"];
  // Two effects made in one write call the hook twice, the second while the first still gives back.
  await Promise.all([modern.automation.onBreathChanged({parent: modern.actor}), modern.automation.onBreathChanged({parent: modern.actor})]);
  assert.deepEqual(modern.actor.conditions, [["exhaustion", 1], ["exhaustion", 1], ["exhaustion", -2]]);
});

test("the runtime gives breath back as effects and Items come and change", () => {
  const runtime = readFileSync(new URL("../module/resolvers/foundry-multiplayer-runtime.mjs", import.meta.url), "utf8");
  assert.match(runtime, /\["createActiveEffect", "updateActiveEffect", "createItem", "updateItem"\][^]{0,160}automation\.onBreathChanged/u);
});

test("2014: Relentless Endurance keeps a creature out of breath up once; its next turn's end drops it. 2024 gives Exhaustion", async () => {
  const {actor, endTurn} = smothered({items: [{name: "Relentless Endurance", system: {active: true, ruleElements: [{type: "Trigger",
    data: {kind: "zero-hp", event: "health.zero", zeroHp: {mode: "set", hitPoints: 1, pool: "relentless-endurance"}}}]}}]});
  await endTurn();
  assert.deepEqual([actor.system.resources.health.value, actor.conditions], [1, []]);
  actor.system.pools[0].value = 0;
  await endTurn();
  assert.deepEqual([actor.system.resources.health.value, actor.conditions], [0, [["unconscious", 1]]]);

  const modern = smothered({rulesVersion: "2024"});
  await modern.endTurn();
  assert.deepEqual([modern.actor.system.resources.health.value, modern.actor.conditions, modern.effect.system.ruleElements], [9, [["exhaustion", 1]], []]);
});

test("the runtime hands the dispatcher the dying rules drop to 0", () => {
  const runtime = readFileSync(new URL("../module/resolvers/foundry-multiplayer-runtime.mjs", import.meta.url), "utf8");
  assert.match(runtime, /createFoundryAutomationDispatcher\(\{[^]{0,200}dropToZero: actor => dying\.dropToZero\(actor\)/u);
});
