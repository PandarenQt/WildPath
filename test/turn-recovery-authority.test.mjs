import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {hookGame, runtimeHooks} from "./fixtures/runtime-hooks.mjs";
import {
  TURN_RECOVERY_CODES,
  getCombatTurnStartLifecycleEvents
} from "../module/helpers/combat.mjs";
import {restoreGlobals} from "./fixtures/restore-globals.mjs";

class FakeField {
  constructor(config={}) {
    this.config = config;
  }
}

class FakeFoundryCombat {
  async _preUpdate() {}

  async _onStartTurn(combatant, context) {
    this.superStartTurnCalls.push({combatant, context});
  }

  async _onEndTurn() {}

  async _onStartRound() {}

  async _onEndRound() {}

  async _clearMovementHistoryOnStartTurn(combatant) {
    (this.historiesCleared ??= []).push(combatant.id);
  }
}

globalThis.Actor = class {};
globalThis.foundry = {
  documents: {
    Combat: FakeFoundryCombat
  },
  data: {
    ActiveEffectTypeDataModel: class {
      static defineSchema() {
        return {};
      }
    },
    fields: {
      SchemaField: FakeField,
      NumberField: FakeField,
      StringField: FakeField,
      ArrayField: FakeField,
      SetField: FakeField,
      BooleanField: FakeField,
      ObjectField: FakeField, AnyField: FakeField
    }
  },
  utils: {
    isEmpty(value) {
      return !value || Object.keys(value).length === 0;
    }
  }
};

const {default: WildPathActor} = await import("../module/documents/actor.mjs");
const {default: WildPathCombat} = await import("../module/documents/combat.mjs");

test("Actor sheet no longer exposes or handles manual Start Turn", () => {
  const template = readFileSync(new URL("../templates/actor/actor-sheet.hbs", import.meta.url), "utf8");
  const sheet = readFileSync(new URL("../module/applications/actor-sheet.mjs", import.meta.url), "utf8");
  const css = readFileSync(new URL("../styles/wildpath.css", import.meta.url), "utf8");
  const uiModels = readFileSync(new URL("../module/helpers/ui-view-models.mjs", import.meta.url), "utf8");

  assert.equal(template.includes('data-action="startTurn"'), false);
  assert.equal(template.includes("Start Turn"), false);
  assert.equal(sheet.includes("startTurn:"), false);
  assert.equal(sheet.includes("#onStartTurn"), false);
  assert.equal(sheet.includes("this.actor.startTurn"), false);
  assert.equal(css.includes("turn-button"), false);
  assert.equal(uiModels.includes("actor.startTurn"), false);
});

test("WildPath startup registers the Combat document subclass", () => {
  const source = readFileSync(new URL("../wildpath.mjs", import.meta.url), "utf8");

  assert.match(source, /import WildPathCombat, \{foundryManagedCombatAuthority\} from "\.\/module\/documents\/combat\.mjs";/u);
  assert.match(source, /CONFIG\.Combat\.documentClass\s*=\s*WildPathCombat/u);
});

test("pre-update combat hooks no longer perform turn recovery", () => {
  const source = readFileSync(new URL("../wildpath.mjs", import.meta.url), "utf8");

  assert.doesNotMatch(source, /Hooks\.on\("combatTurn"/u);
  assert.doesNotMatch(source, /Hooks\.on\("combatStart"/u);
  assert.doesNotMatch(source, /onCombatTurnChange/u);
});

test("manual startTurn cannot refresh or fire turn-start triggers", async () => {
  const actor = fakeActor("actor-a");
  const result = await actor.startTurn();

  assert.equal(result.ok, false);
  assert.equal(result.code, TURN_RECOVERY_CODES.MISSING_COMBAT);
  assert.equal(actor.system.resources.action.value, 0);
  assert.equal(actor.system.resources.movement.value, 10);
  assert.equal(actor.triggerCalls.length, 0);
  assert.equal(actor.updateCalls.length, 0);
});

test("a turn advance recovers only the incoming combatant, exactly once, through Foundry's managed start-turn lifecycle", async () => {
  const actorA = fakeActor("actor-a");
  const actorB = fakeActor("actor-b");
  const {combat, combatantB} = managedTurnContext({actorA, actorB, turn: 1});

  const result = await combat._onStartTurn(combatantB, {round: 1, turn: 1, skipped: false});

  assert.equal(result.ok, true);
  assert.equal(actorB.system.resources.action.value, 1);
  assert.equal(actorB.system.resources.movement.value, 30);
  assert.equal(actorB.system.resources.reaction.value, 1);
  assert.equal(actorB.system.pools.find(pool => pool.id === "focus").value, 3);
  assert.equal(actorA.system.resources.action.value, 0);
  assert.equal(actorA.system.resources.movement.value, 10);
  assert.equal(actorB.updateCalls.length, 1);
  assert.equal(actorA.updateCalls.length, 0);
  assert.equal(combat.superStartTurnCalls.length, 1);
});

test("combat start recovers the first combatant through managed start-turn lifecycle", async () => {
  const actor = fakeActor("actor-a");
  const {combat, combatantA} = managedTurnContext({actorA: actor, turn: 0});

  await combat._onStartTurn(combatantA, {round: 1, turn: 0, skipped: false});

  assert.equal(actor.system.resources.action.value, 1);
  assert.equal(actor.system.resources.movement.value, 30);
  assert.equal(actor.system.resources.reaction.value, 1);
  assert.equal(actor.updateCalls.length, 1);
});

test("managed start turn mutates synthetic combatant actor rather than base actor", async () => {
  const baseActor = fakeActor("base-actor");
  const tokenActor = fakeActor("synthetic-actor", {uuid: "Scene.scene-a.Token.token-a.Actor.synthetic-actor"});
  const {combat, combatantA} = managedTurnContext({
    actorA: tokenActor,
    combatantAData: {actorId: baseActor.id, tokenId: "token-a"},
    turn: 0
  });

  await combat._onStartTurn(combatantA, {round: 1, turn: 0, skipped: false});

  assert.equal(tokenActor.system.resources.movement.value, 30);
  assert.equal(tokenActor.system.resources.action.value, 1);
  assert.equal(baseActor.system.resources.movement.value, 10);
  assert.equal(baseActor.system.resources.action.value, 0);
  assert.equal(tokenActor.updateCalls.length, 1);
  assert.equal(baseActor.updateCalls.length, 0);
});

test("managed start turn preserves generic recovery and rest-resource isolation", async () => {
  const actor = fakeActor("actor-a");
  const {combat, combatantA} = managedTurnContext({actorA: actor, turn: 0});
  const before = actor.toObject(true).system.pools;
  actor.system.pools[0].max = 5;
  actor.system.pools[0].modifierBonus = 2;

  await combat._onStartTurn(combatantA, {round: 1, turn: 0, skipped: false});

  assert.equal(actor.system.pools.find(pool => pool.id === "focus").value, 5);
  assert.equal(actor.system.resources.shortRest.value, 0);
  assert.equal(actor.system.resources.longRest.value, 0);
  assert.equal(actor.system.pools.find(pool => pool.id === "short-pool").value, 0);
  assert.equal(actor.system.pools.find(pool => pool.id === "long-pool").value, 0);
  assert.equal(actor.updateCalls.length, 1);
  assert.deepEqual(actor.updateCalls[0]["system.pools"], [{...before[0], value: 5}, ...before.slice(1)],
    "Turn recovery must preserve neighboring source fields and exclude prepared contributions");
  assert.deepEqual(actor.toObject(true).system.pools, actor.updateCalls[0]["system.pools"]);
});

test("a round's first turn refills a spent Lair Action pool by id and leaves a full one unwritten", async () => {
  const lairActor = (value) => {
    const actor = fakeActor("actor-a");
    actor.getGrantedResources = () => [{id: "lair", refillsAtInitiative: 20}];
    const pool = {id: "lair", label: "Lair Actions", value, max: 1, recovery: "longRest"};
    actor.system.pools.push(structuredClone(pool));
    actor.toObject = () => ({system: structuredClone(actor.system)}); // The fixture's source predates the pushed pool.
    return actor;
  };
  const run = async (actor) => {
    const {combat, combatantA} = managedTurnContext({actorA: actor, turn: 0});
    combat.combatants = [combatantA]; // Foundry's Collection iterates its Combatants, not [id, combatant] pairs.
    await combat._onStartTurn(combatantA, {round: 1, turn: 0, skipped: false});
  };

  const spent = lairActor(0);
  await run(spent);
  assert.equal(spent.updateCalls.length, 2, "The refill and the turn recovery each write once");
  assert.deepEqual(Object.keys(spent.updateCalls[0]), ["system.pools"]);
  assert.deepEqual(spent.updateCalls[0]["system.pools"].map(pool => [pool.id, pool.value]),
    [["focus", 0], ["short-pool", 0], ["long-pool", 0], ["lair", 1]]);
  assert.equal(spent.system.pools.find(pool => pool.id === "lair").value, 1);

  const full = lairActor(1);
  await run(full);
  assert.equal(full.updateCalls.length, 1, "A full Lair Action pool makes no refill write");
});

test("Reactions beyond the one: counted from its parts on its own turn, or one on every turn while its own is spent", async () => {
  const less = (from, by) => ({type: "subtract", terms: [from, by]});
  const holds = resource => ({type: "resource-current", resource});
  const one = {type: "constant", value: 1};
  const hydra = fakeActor("actor-a");
  hydra.getGrantedResources = () => [{id: "extra", atTurnStart: less(holds("heads"), one)}];
  hydra.system.pools.push({id: "heads", value: 5, max: 20}, {id: "extra", value: 0, max: 19});
  const marilith = fakeActor("actor-b");
  marilith.getGrantedResources = () => [{id: "every", atEveryTurn: less(one, holds("reaction"))}];
  marilith.system.resources.reaction = {value: 0, max: 1, recovery: "turn"};
  marilith.system.pools.push({id: "every", value: 0, max: 1});
  for ( const actor of [hydra, marilith] ) actor.toObject = () => ({system: structuredClone(actor.system)});
  const held = (actor, id) => actor.system.pools.find(pool => pool.id === id).value;
  const {combat, combatantA} = managedTurnContext({actorA: hydra, turn: 0});
  combat.combatants = [combatantA, {actor: marilith}];
  const turn = () => combat._onStartTurn(combatantA, {round: 1, turn: 0, skipped: false});

  await turn();
  assert.deepEqual([held(hydra, "extra"), held(marilith, "every")], [4, 1], "five heads: four extra; a spent Reaction is made up");
  // Slowed as its turn starts (a Reaction cap of 0), it still has them once that ends within the turn.
  const extra = hydra.system.pools.find(pool => pool.id === "extra");
  Object.assign(extra, {value: 0, max: 0, uncapped: 19});
  await turn();
  assert.equal(held(hydra, "extra"), 4);
  Object.assign(extra, {max: 19});
  hydra.system.pools.find(pool => pool.id === "heads").value = 2;
  await turn();
  assert.equal(held(hydra, "extra"), 1, "a lost head's Reaction is gone, and none pile up");
  marilith.system.resources.reaction.value = 1;
  await turn();
  assert.equal(held(marilith, "every"), 0, "no second Reaction on a turn it still has its own for");
  hydra.system.pools.find(pool => pool.id === "heads").value = 0;
  await turn();
  assert.equal(held(hydra, "extra"), 0, "never below none");
});

test("a creature with no turn its incoming combatant controls has its movement back then (Q99 (c)); others do not", async t => {
  const caster = fakeActor("actor-a");
  const {combat, combatantA} = managedTurnContext({actorA: caster, turn: 0});
  combat.combatants = [combatantA];
  const creature = (id, controllers, spent) => {
    const updates = [];
    return {id, updates, actor: {system: {companion: {controllers}, resources: {movement: {spent}}},
      async update(data) { updates.push(data); }}};
  };
  const eye = creature("eye", [caster.uuid], 30);
  const rested = creature("rested", [caster.uuid], 0);
  const another = creature("another", ["Actor.other"], 30);
  const listed = creature("token-a", [caster.uuid], 30); // Has a Combatant here: its own turn refills it.
  restoreGlobals(t, "game");
  globalThis.game = {scenes: [{tokens: [eye, rested, another, listed]}]};
  await combat._onStartTurn(combatantA, {round: 1, turn: 0, skipped: false});
  assert.deepEqual(eye.updates, [{"system.resources.movement.spent": 0}]);
  assert.deepEqual([rested.updates, another.updates, listed.updates], [[], [], []]);
});

test("managed start turn emits semantic turnStart for condition triggers exactly once", async () => {
  const actor = fakeActor("actor-a");
  const {combat, combatantA} = managedTurnContext({actorA: actor, turn: 0});

  await combat._onStartTurn(combatantA, {round: 1, turn: 0, skipped: false});

  assert.equal(actor.triggerCalls.length, 1);
  assert.deepEqual(actor.triggerCalls[0], [{
    type: "turnStart",
    combatId: "combat-a",
    round: 1,
    turn: 0,
    combatantId: "combatant-a",
    actorId: "actor-a",
    tokenId: "token-a"
  }]);
});

test("a turn's start and end hand lasting areas Foundry's turn context, since a turn ends after the Combat has advanced", async t => {
  const actor = fakeActor("actor-a");
  const {combat, combatantA} = managedTurnContext({actorA: actor, turn: 0});
  restoreGlobals(t, "game");
  const calls = [];
  globalThis.game = {wildpath: {areas: {onTurn: async (event, {combatant, context}) => { calls.push([event, combatant, context]); }}}};
  await combat._onStartTurn(combatantA, {round: 1, turn: 0, skipped: false});
  combat.turn = 1;
  await combat._onEndTurn(combatantA, {round: 1, turn: 0, skipped: false});
  assert.deepEqual(calls, [["turn.started", combatantA, {round: 1, turn: 0, skipped: false}],
    ["turn.ended", combatantA, {round: 1, turn: 0, skipped: false}]]);
});

test("a turn's Triggers are told the effects its creature had before its lasting areas answered", async t => {
  const actor = Object.assign(fakeActor("actor-a"), {effects: [{id: "old"}]});
  const {combat, combatantA} = managedTurnContext({actorA: actor, turn: 0});
  restoreGlobals(t, "game");
  const had = [];
  globalThis.game = {wildpath: {areas: {onTurn: async () => { actor.effects.push({id: "given"}); }},
    automation: {dispatch: async (_event, {data}) => { had.push(data.hadEffects); }}}};
  await combat._onStartTurn(combatantA, {round: 1, turn: 0, skipped: false});
  assert.deepEqual(had, [["old"]]);
});

test("a lasting area that fails on a turn does not keep the creature's own Triggers from running", async t => {
  const {combat, combatantA} = managedTurnContext({actorA: fakeActor("actor-a"), turn: 0});
  restoreGlobals(t, "game");
  t.mock.method(console, "warn", () => {});
  const events = [];
  globalThis.game = {wildpath: {areas: {onTurn: async () => { throw new Error("id [second] does not exist"); }},
    automation: {dispatch: async event => { events.push(event); }}}};
  await combat._onStartTurn(combatantA, {round: 1, turn: 0, skipped: false});
  await combat._onEndTurn(combatantA, {round: 1, turn: 0, skipped: false});
  assert.deepEqual(events, ["turn.started", "turn.ended"]);
});

test("stepping the turn back and forward runs nothing twice; the next round, a missed start and a fight begun again do", async t => {
  const actor = fakeActor("actor-a");
  const {combat, combatantA, combatantB} = managedTurnContext({actorA: actor, actorB: fakeActor("actor-b"), turn: 0});
  for ( const combatant of [combatantA, combatantB] ) {
    combatant.flags = {};
    combatant.update = async changes => { for ( const [path, value] of Object.entries(changes) ) (combatant.flags.wildpath ??= {})[path.split(".").at(-1)] = value; };
  }
  combat.combatants = [combatantA, combatantB]; // Foundry's Collection iterates its Combatants.
  combat.updateEmbeddedDocuments = async (_type, updates) => {
    for ( const {_id, ...changes} of updates ) await combat.combatants.find(({id}) => id === _id).update(changes);
  };
  const calls = [];
  restoreGlobals(t, "game");
  globalThis.game = {wildpath: {areas: {onTurn: async () => {}}, automation: {dispatch: async (event, {data}) => { calls.push(`${event} ${data.round}`); }},
    dying: {onTurnStart: async () => { calls.push("death save"); }, onTurnEnd: async () => {}}}};
  const at = (round, turn) => Object.assign(combat, {round, turn, combatant: combat.turns[turn]});
  const start = async round => { at(round, 0); await combat._onStartTurn(combatantA, {round, turn: 0, skipped: false}); };
  const end = async round => { at(round, 1); await combat._onEndTurn(combatantA, {round, turn: 0, skipped: false}); };
  await start(1);
  await end(1);
  // Previous only moves the order back; Next then ends its turn again, and from before it starts it again.
  await start(1);
  await end(1);
  assert.deepEqual(calls.splice(0), ["turn.started 1", "death save", "turn.ended 1"]);
  // The combat had passed its turn before its start ran: refused, and not kept as run.
  at(2, 1);
  assert.equal((await combat._onStartTurn(combatantA, {round: 2, turn: 0, skipped: true})).ok, false);
  await start(2);
  await end(2);
  // Back across the round's edge and forward again.
  await end(1);
  await start(2);
  assert.deepEqual(calls.splice(0), ["turn.started 2", "death save", "turn.ended 2"], "the next round runs once");
  at(2, 0);
  await combat._preUpdate({round: 3}, {}, null);
  await start(2);
  assert.deepEqual(calls, [], "no reset while it runs");
  at(0, null);
  // As Foundry applies what _preUpdate leaves in the changes; the fight's last round 1 already gave the Lair Action back.
  const pool = {id: "lair", value: 0, max: 1};
  actor.system.pools.push(pool);
  actor.getGrantedResources = () => [{id: "lair", refillsAtInitiative: 20}];
  actor.updatePools = async values => { if ( values.lair ) pool.value = values.lair; };
  combat.flags = {wildpath: {lairRound: 1, kept: true}};
  const changes = {round: 1, turn: 0};
  await combat._preUpdate(changes, {}, null);
  assert.deepEqual(changes, {round: 1, turn: 0, flags: {wildpath: {lairRound: 0}}});
  combat.flags.wildpath = {...combat.flags.wildpath, ...changes.flags.wildpath};
  await start(1);
  assert.deepEqual(calls, ["turn.started 1", "death save"], "begun again");
  assert.equal(pool.value, 1, "with its Lair Action");
});

test("a turn start or end cut off by a reload is told once, and nothing of it runs again; a finished one and an old combat are not", async () => {
  const actor = fakeActor("actor-a");
  const {combat, combatantA, combatantB} = managedTurnContext({actorA: actor, actorB: fakeActor("actor-b"), turn: 0});
  for ( const [combatant, name] of [[combatantA, "Ana"], [combatantB, "Bo"]] ) Object.assign(combatant, {name, flags: {},
    async update(changes) { for ( const [path, value] of Object.entries(changes) ) (this.flags.wildpath ??= {})[path.split(".").at(-1)] = value; }});
  Object.assign(combat, {started: true, combatants: [combatantA, combatantB]});
  const told = [];
  const ran = [];
  let prompt = null; // the area's save prompt, while one is open
  const previous = {game: globalThis.game, ChatMessage: globalThis.ChatMessage, escape: globalThis.foundry.utils.escapeHTML};
  globalThis.foundry.utils.escapeHTML = text => text;
  globalThis.ChatMessage = {getWhisperRecipients: () => [{id: "gm"}], create: async data => { told.push([data.content, data.whisper]); }};
  globalThis.game = {i18n: {format: (key, {name}) => `${key} ${name}`}, wildpath: {areas: {onTurn: async event => { ran.push(event); await prompt; }},
    automation: {dispatch: async () => {}}, dying: {onTurnStart: async () => { ran.push("death save"); }, onTurnEnd: async () => {}}}};
  const start = round => { combat.round = round; return combat._onStartTurn(combatantA, {round, turn: 0, skipped: false}); };
  try {
    combatantA.flags = {wildpath: {turnStarted: 1, turnEnded: 1}};
    await combat.tellCutTurns();
    assert.deepEqual(told, [], "one saved before this has nothing to tell");
    await start(2);
    await combat._onEndTurn(combatantA, {round: 2, turn: 0});
    assert.deepEqual(combatantA.flags.wildpath, {turnStarted: 2, turnStartedOpen: false, turnEnded: 2, turnEndedOpen: false});
    await combat.tellCutTurns();
    assert.deepEqual(told, []);
    prompt = new Promise(() => {}); // never answered: the page reloads
    void start(3);
    void combat._onEndTurn(combatantB, {round: 3, turn: 1});
    await new Promise(resolve => setTimeout(resolve, 5));
    ran.length = 0;
    prompt = null;
    combat.started = false;
    await combat.tellCutTurns();
    assert.deepEqual(told, [], "not in a combat that is over");
    combat.started = true;
    await combat.tellCutTurns();
    await combat.tellCutTurns();
    assert.deepEqual(told, [["<p>WILDPATH.COMBAT.CutTurnStart Ana</p><p>WILDPATH.COMBAT.CutTurnEnd Bo</p>", ["gm"]]]);
    assert.deepEqual([ran, combatantA.flags.wildpath.turnStarted], [[], 3], "it stays run");
    // Stepped back and forward after the cut end: that end stays run, and the next creature's missed start runs.
    combat.round = 4;
    await combat._onEndTurn(combatantB, {round: 3, turn: 1});
    await start(4);
    assert.deepEqual(ran, ["turn.started", "death save"]);
    globalThis.game.wildpath.areas.onTurn = async () => { throw new Error("broken"); };
    await start(5);
    assert.equal(combatantA.flags.wildpath.turnStartedOpen, false, "one that failed is logged, not cut off");
  } finally {
    Object.assign(globalThis, {game: previous.game, ChatMessage: previous.ChatMessage});
    globalThis.foundry.utils.escapeHTML = previous.escape;
  }
});

test("a turn passed while no GM was there: its start runs once a GM is back, and the last creature's missing end is told", async t => {
  const {combat, combatantA, combatantB} = managedTurnContext({actorA: fakeActor("actor-a"), actorB: fakeActor("actor-b"), turn: 1});
  for ( const [combatant, name] of [[combatantA, "Ana"], [combatantB, "Bo"]] ) Object.assign(combatant, {name, flags: {},
    async update(changes) { for ( const [path, value] of Object.entries(changes) ) (this.flags.wildpath ??= {})[path.split(".").at(-1)] = value; }});
  Object.assign(combat, {started: true, round: 2, combatants: [combatantA, combatantB]});
  restoreGlobals(t, "game", "ChatMessage");
  const {escapeHTML} = globalThis.foundry.utils;
  t.after(() => { globalThis.foundry.utils.escapeHTML = escapeHTML; });
  globalThis.foundry.utils.escapeHTML = text => text;
  const told = [];
  const ran = [];
  globalThis.foundry.documents.ActiveEffect = {registry: {refresh: async (event, {round, turn}) => { ran.push(`${event} ${round}.${turn}`); }}};
  t.after(() => { delete globalThis.foundry.documents.ActiveEffect; });
  globalThis.ChatMessage = {getWhisperRecipients: () => [{id: "gm"}], create: async data => { told.push(data.content); }};
  const gm = {id: "gm"};
  globalThis.game = {user: gm, users: {activeGM: gm}, i18n: {format: (key, {name}) => `${key} ${name}`}, wildpath: {
    areas: {onTurn: async event => { ran.push(event); }}, automation: {dispatch: async () => {}},
    dying: {onTurnStart: async () => { ran.push("death save"); }}}};
  await combat.tellCutTurns();
  assert.deepEqual([told, ran], [[], []], "a fight saved before turns were recorded");
  combatantA.flags = {wildpath: {turnStarted: 2, turnEnded: 1}};
  combatantB.flags = {wildpath: {turnStarted: 1, turnEnded: 1}};
  await combat.tellCutTurns();
  await combat.tellCutTurns();
  assert.deepEqual(told, ["<p>WILDPATH.COMBAT.CutTurnEnd Ana</p><p>WILDPATH.COMBAT.MissedTurnStart Bo</p>"]);
  assert.deepEqual([ran, combat.historiesCleared], [["turn.started", "death save", "turnStart 2.1"], ["combatant-b"]], "once, and what Foundry does after it");
  assert.deepEqual([combatantA.flags.wildpath.turnEnded, combatantB.flags.wildpath.turnStarted, combatantB.actor.system.resources.action.value], [2, 2, 1]);
  // Stepped back: Bo's turn is not over, and Ana's has started.
  Object.assign(combat, {turn: 0, combatant: combatantA});
  await combat.tellCutTurns();
  assert.equal(told.length, 1);
});

test("a turn start another GM took over from stays open, and the new active GM is told of it", async t => {
  const {combat, combatantA, combatantB} = managedTurnContext({actorA: fakeActor("actor-a"), actorB: fakeActor("actor-b"), turn: 1});
  for ( const [combatant, name] of [[combatantA, "Ana"], [combatantB, "Bo"]] ) Object.assign(combatant, {name, flags: {},
    async update(changes) { for ( const [path, value] of Object.entries(changes) ) (this.flags.wildpath ??= {})[path.split(".").at(-1)] = value; }});
  Object.assign(combat, {started: true, combatants: [combatantA, combatantB]});
  combatantA.flags = {wildpath: {turnStarted: 1}};
  restoreGlobals(t, "game", "ChatMessage");
  const {escapeHTML} = globalThis.foundry.utils;
  t.after(() => { globalThis.foundry.utils.escapeHTML = escapeHTML; });
  globalThis.foundry.utils.escapeHTML = text => text;
  const told = [];
  globalThis.ChatMessage = {getWhisperRecipients: () => [{id: "gm"}], create: async data => { told.push(data.content); }};
  const users = {activeGM: {id: "assistant"}};
  globalThis.game = {user: {id: "assistant"}, users, i18n: {format: (key, {name}) => `${key} ${name}`}, wildpath: {
    areas: {onTurn: async () => { users.activeGM = {id: "gm"}; }}, automation: {dispatch: async () => {}}, dying: {onTurnStart: async () => {}}}};
  // Foundry's loop on the old GM's client: the takeover comes in the end's prompt, and the start after it never begins there.
  await combat._onEndTurn(combatantA, {round: 1, turn: 0, skipped: false});
  await combat._onStartTurn(combatantB, {round: 1, turn: 1, skipped: false});
  assert.deepEqual([combatantA.flags.wildpath.turnEndedOpen, combatantB.flags], [true, {}]);
  globalThis.game.user = {id: "gm"};
  globalThis.foundry.documents.ActiveEffect = {registry: {refresh: async () => {}}};
  t.after(() => { delete globalThis.foundry.documents.ActiveEffect; });
  await combat.tellCutTurns();
  assert.deepEqual(told, ["<p>WILDPATH.COMBAT.CutTurnEnd Ana</p><p>WILDPATH.COMBAT.MissedTurnStart Bo</p>"]);
  assert.deepEqual([combatantA.flags.wildpath.turnEndedOpen, combatantB.flags.wildpath.turnStarted, combatantB.flags.wildpath.turnStartedOpen], [false, 1, false]);
  // A takeover in the middle of a start leaves that start open.
  combat.round = 2;
  globalThis.game.wildpath.areas.onTurn = async () => { users.activeGM = {id: "other"}; };
  await combat._onStartTurn(combatantB, {round: 2, turn: 1, skipped: false});
  assert.equal(combatantB.flags.wildpath.turnStartedOpen, true);
});

test("cut-off turns are told by the active GM's client as it is ready, and by the one that takes over", async () => {
  for ( const [user, activeAfter, expected] of [["gm", "gm", [1, 1]], ["gm2", "gm2", [0, 1]], ["player", "gm2", [0, 0]]] ) {
    let told = 0;
    const game = {...hookGame(), user: {id: user, isGM: user !== "player"}, combats: {contents: [{combatants: [], tellCutTurns: async () => { told += 1; }}]}};
    const {userConnected: handlers} = await runtimeHooks(game);
    const ready = told;
    game.users.activeGM = {id: activeAfter};
    // While the first GM stays the active one, its own turn's work still runs.
    for ( const handler of handlers ) handler({id: (user === "gm") ? "assistant" : "gm", isGM: true}, false);
    assert.deepEqual([ready, told], expected, user);
  }
});

test("a start stepped back to and forward again refills what was spent since, and ends what lasts until it, without its dice", async t => {
  const actor = fakeActor("actor-a");
  // Spent and recharging: a second Recharge roll would reach for the dice, which this fixture has none of.
  const recharge = {id: "breath", label: "Breath", recharge: 5};
  actor.getGrantedResources = () => [];
  actor.system.pools.push({id: "breath", value: 0, max: 1});
  actor.toObject = () => ({system: structuredClone(actor.system)});
  const {combat, combatantA} = managedTurnContext({actorA: actor, turn: 0});
  combatantA.flags = {wildpath: {turnStarted: 0}};
  combatantA.update = async changes => { combatantA.flags.wildpath.turnStarted = changes["flags.wildpath.turnStarted"]; };
  combat.combatants = [combatantA];
  const flagged = [];
  combat.setFlag = async (_scope, key) => { flagged.push(key); }; // Not kept, as after a step back across the round.
  const eye = {id: "eye", actor: {system: {companion: {controllers: [actor.uuid]}, resources: {movement: {spent: 0}}},
    async update(data) { this.system.resources.movement.spent = data["system.resources.movement.spent"]; }}};
  const calls = [];
  restoreGlobals(t, "game");
  globalThis.game = {scenes: [{tokens: [eye]}], wildpath: {automation: {dispatch: async event => { calls.push(event); }},
    dying: {onTurnStart: async () => { calls.push("death save"); }}}};
  const start = () => combat._onStartTurn(combatantA, {round: 1, turn: 0, skipped: false});
  await start();
  const {resources} = actor.system;
  const pool = id => actor.system.pools.find(entry => entry.id === id);
  resources.reaction.value = 0;
  resources.movement.value = 5;
  pool("focus").value = 1;
  eye.actor.system.resources.movement.spent = 20;
  actor.getGrantedResources = () => [recharge];
  const removed = [];
  actor.effects = [{id: "until-start", type: "condition", name: "Until", system: {type: "blinded", level: 1},
    flags: {wildpath: {conditionEffect: {conditionId: "blinded", level: 1,
      duration: {id: "d", unit: "turns", remaining: 1, tickOn: "turnStart", ownerId: actor.id}}}},
    async delete() { removed.push(this.id); actor.effects = []; }}];
  const again = await start();
  assert.equal(again.ok, true);
  assert.deepEqual([resources.reaction.value, resources.movement.value, pool("focus").value,
    eye.actor.system.resources.movement.spent], [1, 30, 3, 0]);
  assert.deepEqual(removed, ["until-start"]);
  assert.deepEqual(flagged, ["lairRound"], "Lair Actions come back once");
  assert.equal(pool("breath").value, 0, "no second Recharge roll");
  assert.equal(actor.triggerCalls.length, 1, "its conditions deal their damage once");
  assert.deepEqual(calls, ["turn.started", "death save"]);
});

test("a round's start and end are raised once each, never again as the rounds are stepped back and forward, nor before a fight", async t => {
  const {combat} = managedTurnContext({actorA: fakeActor("actor-a"), turn: 0});
  combat.flags = {wildpath: {}};
  combat.setFlag = async (_scope, key, value) => { combat.flags.wildpath[key] = value; };
  const raised = [];
  restoreGlobals(t, "game");
  globalThis.game = {user: {id: "gm"}, users: {activeGM: {id: "gm"}}, wildpath: {automation: {onRound: async (type, round) => { raised.push([type, round]); }}}};
  const pass = async round => { await combat._onEndRound({round: round - 1}); await combat._onStartRound({round}); };
  for ( const round of [1, 2, 2, 3] ) await pass(round);
  assert.deepEqual(raised, [["round.started", 1], ["round.ended", 1], ["round.started", 2], ["round.ended", 2], ["round.started", 3]]);
  // Another GM took over meanwhile: this client raises nothing.
  globalThis.game.users.activeGM = {id: "other"};
  await pass(4);
  assert.equal(raised.length, 5);
});

test("a death the turn start's condition damage brought ends its creature's areas before turn.started, and settles last", async () => {
  for ( const died of [true, false] ) {
    const actor = fakeActor("actor-a");
    const {combat, combatantA} = managedTurnContext({actorA: actor, turn: 0});
    const previous = globalThis.game;
    const calls = [];
    globalThis.game = {wildpath: {
      areas: {onTurn: async event => { calls.push(event); }},
      dying: {afterPlans: async () => died, endAreas: async ended => { calls.push(["endAreas", ended.id]); },
        onTurnStart: async passed => { calls.push(["onTurnStart", passed.died]); }}
    }};
    try {
      await combat._onStartTurn(combatantA, {round: 1, turn: 0, skipped: false});
    } finally {
      globalThis.game = previous;
    }
    assert.deepEqual(calls, [...(died ? [["endAreas", "actor-a"]] : []), "turn.started", ["onTurnStart", died]], `died ${died}`);
  }
});

test("Actor startTurn rejects stale or wrong managed Combat context", async () => {
  const actorA = fakeActor("actor-a");
  const actorB = fakeActor("actor-b");
  const {combat, combatantB} = managedTurnContext({actorA, actorB, turn: 1});
  const events = getCombatTurnStartLifecycleEvents(combat, combatantB, {round: 1, turn: 1, skipped: false});

  const wrongActor = await actorA.startTurn({combat, combatant: combatantB, context: {round: 1, turn: 1}, events});
  const staleTurn = await actorB.startTurn({combat, combatant: combatantB, context: {round: 1, turn: 0}, events});

  assert.equal(wrongActor.ok, false);
  assert.equal(wrongActor.code, TURN_RECOVERY_CODES.ACTOR_NOT_INCOMING_COMBATANT);
  assert.equal(staleTurn.ok, false);
  assert.equal(staleTurn.code, TURN_RECOVERY_CODES.INVALID_LIFECYCLE);
  assert.equal(actorA.system.resources.action.value, 0);
  assert.equal(actorB.system.resources.action.value, 0);
});

test("a creature that joins ahead while the turn's start is being recorded takes nothing from it", async () => {
  const actorA = fakeActor("actor-a");
  const {combat, combatantA} = managedTurnContext({actorA, turn: 0});
  const {update} = combatantA;
  combatantA.update = async function(...args) {
    if ( combat.turns[0] === combatantA ) {
      combat.turns.unshift({id: "joined", parent: combat});
      combat.turn = 1;
    }
    return update?.apply(this, args);
  };
  await combat._onStartTurn(combatantA, {round: 1, turn: 0, skipped: false});
  assert.equal(combat.combatant, combatantA);
  assert.equal(actorA.system.resources.action.value, 1);
});

function fakeActor(id, {uuid=`Actor.${id}`}={}) {
  const actor = Object.assign(new WildPathActor(), {
    id,
    uuid,
    name: id,
    system: {
      resources: {
        action: {value: 0, max: 1, recovery: "turn"},
        bonus: {value: 0, max: 1, recovery: "turn"},
        reaction: {value: 0, max: 1, recovery: "turn"},
        movement: {value: 10, max: 30, recovery: "turn"},
        shortRest: {value: 0, max: 2, recovery: "shortRest"},
        longRest: {value: 0, max: 2, recovery: "longRest"}
      },
      pools: [
        {id: "focus", label: "Focus", value: 0, max: 3, recovery: "turn"},
        {id: "short-pool", label: "Short Pool", value: 0, max: 4, recovery: "shortRest"},
        {id: "long-pool", label: "Long Pool", value: 0, max: 5, recovery: "longRest"}
      ]
    },
    effects: [],
    updateCalls: [],
    triggerCalls: [],
    toObject(sourceOnly) {
      assert.equal(sourceOnly, true);
      return structuredClone(source);
    },
    async update(updates) {
      assert.ok(!Object.keys(updates).some(path => path.startsWith("system.pools.")),
        "ArrayField element paths are not partial persistence updates");
      this.updateCalls.push(JSON.parse(JSON.stringify(updates)));
      for ( const [path, value] of Object.entries(updates) ) {
        setPath(source, path, structuredClone(value));
        setPath(this, path, structuredClone(value));
      }
    },
    async applyConditionTriggers({events=[]}={}) {
      this.triggerCalls.push(JSON.parse(JSON.stringify(events)));
      return {ok: true, events};
    }
  });
  const source = {system: structuredClone(actor.system)};
  return actor;
}

test("a fight deleted before or during a turn's start or end is written to no more", async t => {
  restoreGlobals(t, "game");
  const actor = fakeActor("actor-a");
  const {combat, combatantA} = managedTurnContext({actorA: actor});
  const fights = new Set(["combat-a"]), writes = [];
  globalThis.game = {combats: fights};
  combat.setFlag = async (_scope, key) => { writes.push(key); };
  combatantA.update = async () => { writes.push("turn"); fights.clear(); }; // deleted as the start is recorded
  await combat._onStartTurn(combatantA, {round: 1, turn: 0, skipped: false});
  assert.deepEqual([writes, actor.updateCalls.length], [["turn"], 0]);
  await combat._onStartTurn(combatantA, {round: 1, turn: 0, skipped: false});
  await combat._onEndTurn(combatantA, {round: 1, turn: 0, skipped: false});
  await combat._onStartRound({round: 1});
  assert.deepEqual(writes, ["turn"]);
});

function managedTurnContext({
  actorA,
  actorB=null,
  combatantAData={},
  combatantBData={},
  turn=0
}) {
  const combat = new WildPathCombat();
  combat.id = "combat-a";
  combat.round = 1;
  combat.turn = turn;
  combat.superStartTurnCalls = [];

  const combatantA = createCombatant({
    id: "combatant-a",
    actor: actorA,
    actorId: actorA.id,
    tokenId: "token-a",
    parent: combat,
    ...combatantAData
  });
  const turns = [combatantA];
  let combatantB = null;
  if ( actorB ) {
    combatantB = createCombatant({
      id: "combatant-b",
      actor: actorB,
      actorId: actorB.id,
      tokenId: "token-b",
      parent: combat,
      ...combatantBData
    });
    turns.push(combatantB);
  }

  combat.turns = turns;
  combat.combatants = new Map(turns.map(combatant => [combatant.id, combatant]));
  combat.combatant = turns[turn] ?? combatantA;

  return {
    combat,
    combatantA,
    combatantB
  };
}

function createCombatant(data) {
  return {
    _id: data.id,
    ...data
  };
}

function setPath(target, path, value) {
  const parts = path.split(".");
  let cursor = target;
  for ( const part of parts.slice(0, -1) ) {
    cursor = /^\d+$/u.test(part) ? cursor[Number(part)] : cursor[part];
  }
  const final = parts.at(-1);
  if ( /^\d+$/u.test(final) ) cursor[Number(final)] = value;
  else cursor[final] = value;
}
