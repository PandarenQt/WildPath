import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {createFoundryDying} from "../module/adapters/foundry-v14-dying.mjs";
import {createFoundryV14DocumentPersistenceAdapter, foldArrayElementUpdates} from "../module/adapters/foundry-v14-persistence-adapter.mjs";
import {createTakeBack, leftInPlace} from "../module/adapters/foundry-v14-take-back.mjs";
import {buildFoundryActionUseIntent, foundryActionIntentToStagedOptions, markCasterConcentration, recordSlotSpell} from "../module/resolvers/foundry-multiplayer-runtime.mjs";
import {actionItem, actorSystem, completed, fakeActor, fakeGame, fakeScene, fakeTokenDocument, runtimeClients, setGlobal, targetActorSystem} from "./fixtures/action-runtime.mjs";
import {FakeSquareGrid} from "./fixtures/foundry-grids.mjs";

const set = (target, path, value) => {
  const keys = path.split(".");
  keys.slice(0, -1).reduce((parent, key) => (parent[key] ??= {}), target)[keys.at(-1)] = structuredClone(value);
};

/** An Actor that stores what is written to it, with its effects as documents; `writes` are their operations. */
function liveActor(id, options) {
  const actor = Object.assign(fakeActor(id, options), {flags: {}, writes: [], nextId: 1});
  const made = data => {
    const stored = structuredClone(data);
    const effect = {get id() { return stored._id; }, uuid: `${actor.uuid}.ActiveEffect.${stored._id}`, parent: actor,
      get type() { return stored.type; }, get system() { return stored.system; }, get flags() { return stored.flags; }, get statuses() { return stored.statuses; },
      toObject: () => structuredClone(stored),
      async update(data, operation) {
        actor.writes.push(["update", operation]);
        for ( const [path, value] of Object.entries(data) ) set(stored, path, value);
        return effect;
      },
      async delete(operation) {
        actor.writes.push(["delete", stored.system?.type ?? stored.name, operation]);
        actor.effects = actor.effects.filter(other => other !== effect);
        return effect;
      }};
    return effect;
  };
  return Object.assign(actor, {
    toObject: () => structuredClone({system: actor.system, flags: actor.flags}),
    async update(data, operation) {
      actor.writes.push(["update", operation]);
      for ( const [path, value] of Object.entries(foldArrayElementUpdates(actor, data)) ) set(actor, path, value);
      return actor;
    },
    async createEmbeddedDocuments(_type, list, operation) {
      const effects = list.map(data => made({flags: {}, ...data, _id: (operation?.keepId && data._id) || `${id}-effect-${actor.nextId++}`}));
      actor.writes.push(["create", operation]);
      actor.effects = [...actor.effects, ...effects];
      return effects;
    },
    async toggleStatusEffect(status) {
      return (await actor.createEmbeddedDocuments("ActiveEffect", [{type: "condition", name: status, statuses: [status], system: {type: status, level: null}}]))[0];
    },
    async setFlag(_scope, key, value) { set(actor.flags, `wildpath.${key}`, value); },
    async unsetFlag(_scope, key) { delete actor.flags.wildpath?.[key]; }
  });
}

const BLAST = {schemaVersion: 1, id: "blast", label: "Blast", tags: ["spell"],
  costs: {allOf: [{capability: "action", amount: 1}, {capability: "spell-slot.3", amount: 1}]},
  range: {type: "ranged", normal: {value: 60, unit: "ft"}}, targeting: {type: "multiple", required: true, count: 2},
  damage: [{id: "fire", expression: {type: "constant", value: 9}, damageType: "fire", provenance: "spell-base"}],
  effects: [{id: "poison", type: "condition", conditionId: "poisoned"}]};
const JAB = {...BLAST, id: "jab", label: "Jab", tags: [], costs: {allOf: []}, effects: []};
const HEAL = {...JAB, id: "heal", label: "Heal", damage: [], healing: [{id: "heal", expression: {type: "constant", value: 1}, healingType: "healing"}]};

const counted = (definition, count) => ({...definition, targeting: {...definition.targeting, count}});

/** A caster, a goblin the blast kills and an ally with Temporary Hit Points; Actions run by player-a, resolved on gm-a. */
function table(t) {
  const scene = fakeScene(new FakeSquareGrid());
  const caster = liveActor("caster", {system: actorSystem({pools: [{id: "spell-slot.3", label: "Slot", value: 2, max: 2}]})});
  caster.system.resources.health = {value: 20, max: 20};
  const goblin = liveActor("goblin", {system: targetActorSystem(7, 7)});
  goblin.type = "npc";
  const ally = liveActor("ally", {system: targetActorSystem(20, 20)});
  ally.system.resources.health.temp = 4;
  const tokens = [caster, goblin, ally].map((actor, i) => fakeTokenDocument({id: `${actor.id}-token`, actor, scene, offset: {i, j: 0}}));
  tokens.forEach(token => { token.actor.tokens = [token]; });
  scene.tokens = Object.assign(tokens, {get: id => tokens.find(token => token.id === id)});
  const game = Object.assign(fakeGame({actors: [caster, goblin, ally], scenes: [scene]}), {user: {id: "gm-a", isGM: true}, combats: [], i18n: {format: key => key}});
  game.users.activeGM = game.users.get("gm-a");
  const documents = new Map([caster, goblin, ally, ...tokens].map(document => [document.uuid, document]));
  setGlobal(t, "fromUuid", async uuid => documents.get(uuid) ?? null);
  let active = true;
  const notices = [];
  const takeBack = createTakeBack({isActiveGM: () => active, records: () => gm.records.values(), fromUuidSync: uuid => documents.get(uuid) ?? null,
    notice: (...told) => notices.push(told)});
  const resolveAction = options => foundryActionIntentToStagedOptions({...options, game, persistencePort: createFoundryV14DocumentPersistenceAdapter()});
  const dying = createFoundryDying({game, coordinator: {resolveAuthorityAction: options => gm.resolveAuthorityAction(options)}, resolveAction});
  let after = async () => null;
  const {gm, player} = runtimeClients({game, persistencePort: createFoundryV14DocumentPersistenceAdapter(), gm: {takeBack,
    afterCompleted: async event => {
      await dying.afterResolution(event);
      await recordSlotSpell(event, {game: {combats: [{id: "fight", started: true, round: 1, turn: 0, combatants: [{actorId: caster.id, actor: caster}]}]}});
      await markCasterConcentration(event, {game});
      return after(event);
    }}});
  const intentOf = (definition, targets) => buildFoundryActionUseIntent({actor: caster, action: actionItem(counted(definition, targets.length), caster),
    game: {user: {targets: new Set(targets.map(actor => ({document: actor.tokens[0]})))}}}).intent;
  const use = async (definition, targets) => (await completed({player, gm}, intentOf(definition, targets))).resolutionId;
  return {gm, player, caster, goblin, ally, documents, takeBack, notices, resolveAction, use, setActive: value => { active = value; }, setAfter: run => { after = run; }};
}
const facts = actor => ({system: structuredClone(actor.system), effects: actor.effects.map(effect => effect.toObject()), flags: structuredClone(actor.flags.wildpath ?? {})});
const kinds = actor => actor.effects.map(effect => effect.system.type).sort();

test("the newest Action is taken back: slot, Action, Hit Points, Temporary Hit Points, conditions and the death it brought", async t => {
  const {caster, goblin, ally, takeBack, use} = table(t);
  await ally.toggleStatusEffect("prone");
  const before = [caster, goblin, ally].map(facts);
  const id = await use(BLAST, [goblin, ally]);
  assert.deepEqual([caster.system.pools[0].value, caster.system.resources.action.value], [1, 0]);
  assert.deepEqual([goblin.system.resources.health.value, goblin.system.deathSaves.failures, kinds(goblin)], [0, 3, ["dead", "poisoned"]]);
  assert.deepEqual([ally.system.resources.health.value, ally.system.resources.health.temp, kinds(ally)], [15, 0, ["poisoned", "prone"]]);
  goblin.writes = [];

  assert.equal(takeBack.offers(id), true);
  assert.deepEqual(await takeBack.take(id), {ok: true, left: []});
  assert.deepEqual([caster, goblin, ally].map(facts).map(({system: {deathSaves, ...system}, ...rest}) => ({...rest, system})), before);
  assert.equal(goblin.system.deathSaves ?? null, null, "its failed death saves go too");
  assert.ok(goblin.writes.every(([, ...rest]) => rest.at(-1)?.wildpath?.rollback), "every write says it is an undo");
  assert.ok(goblin.writes.filter(([kind]) => kind === "delete").every(([, , operation]) => operation.wildpath.ended === false), "no ending's Triggers run");

  assert.equal(takeBack.offers(id), false);
  assert.deepEqual(await takeBack.take(id), {ok: false, code: "NotNewest"}, "once");
  assert.equal(caster.system.pools[0].value, 2);
});

test("the turn note of a spell cast with a slot goes with it, so the spell can be cast again", async t => {
  const {caster, ally, takeBack, use} = table(t);
  const id = await use(BLAST, [ally]);
  assert.ok(caster.flags.wildpath.slotSpellTurn);
  await takeBack.take(id);
  assert.equal(caster.flags.wildpath.slotSpellTurn, undefined);
});

test("it is refused once a creature it changed has changed since, and nothing is written", async t => {
  for ( const change of [ally => ally.update({"system.resources.health.value": 3}), ally => ally.toggleStatusEffect("prone"),
    (ally, documents) => documents.delete(ally.uuid)] ) {
    const {caster, ally, documents, takeBack, use} = table(t);
    const id = await use(BLAST, [ally]);
    await change(ally, documents);
    const before = [caster, ally].map(facts);
    assert.deepEqual(await takeBack.take(id), {ok: false, code: "Changed", name: "ally"});
    assert.deepEqual([caster, ally].map(facts), before);
  }
});

test("only the newest Action, only on the active GM's client", async t => {
  const {gm, player, ally, takeBack, use, setActive} = table(t);
  const first = await use(BLAST, [ally]);
  const second = await use(JAB, [ally]);
  assert.deepEqual([takeBack.offers(first), takeBack.offers(second)], [false, true]);
  assert.equal((await takeBack.take(first)).code, "NotNewest");
  setActive(false);
  assert.deepEqual([takeBack.offers(second), (await takeBack.take(second)).ok], [false, false], "a player, or a GM who is not the active one");
  setActive(true);
  assert.equal((await takeBack.take(second)).ok, true);
  assert.deepEqual([ally.system.resources.health.value, takeBack.offers(first)], [15, false], "the one before it is not the newest");
  assert.equal(typeof (player.takeBack ?? gm.takeBack), "undefined", "no message asks another client for it");
});

test("an Action it started is part of it, and it waits until both are finished", async t => {
  const {gm, caster, ally, takeBack, resolveAction, use, setAfter} = table(t);
  const refused = [];
  setAfter(async ({resolutionId}) => {
    if ( resolutionId.startsWith("graze") ) return;
    refused.push((await takeBack.take(resolutionId)).code);
    const token = ally.tokens[0];
    const resolved = await resolveAction({senderUserId: "gm-a", authorityAction: true, action: actionItem(counted(JAB, 1), caster), intent: {actorRef: caster.uuid, actionRef: "Item.jab",
      source: {tokenId: "caster-token", tokenRef: caster.tokens[0].uuid, sceneId: token.parent.id},
      targetRefs: [{actorRef: ally.uuid, tokenId: token.id, sceneId: token.parent.id}]}});
    const graze = await gm.resolveAuthorityAction({resolutionId: "graze:1", resolved});
    assert.equal(graze.state?.status, "completed", JSON.stringify(graze).slice(0, 400));
  });
  const id = await use(BLAST, [ally]);
  assert.deepEqual([refused, ally.system.resources.health.value, takeBack.offers("graze:1"), takeBack.offers(id)], [["Busy"], 6, false, true]);
  assert.equal((await takeBack.take(id)).ok, true);
  assert.deepEqual([ally.system.resources.health.value, ally.system.resources.health.temp], [20, 4]);
});

test("a condition healing ended is back; a concentration mark goes unless the spell left something standing", async t => {
  const {caster, goblin, takeBack, use} = table(t);
  goblin.type = "character";
  Object.assign(goblin.system.resources.health, {value: 0});
  goblin.system.deathSaves = {successes: 1, failures: 2};
  goblin.toggleCondition = async () => { for ( const effect of goblin.effects ) await effect.delete(); };
  const {id: unconscious} = await goblin.toggleStatusEffect("unconscious");
  const id = await use({...HEAL, costs: {allOf: [{capability: "action", amount: 1}]}, concentration: {duration: {value: 1, units: "minutes"}}}, [goblin]);
  assert.deepEqual([goblin.system.resources.health.value, kinds(goblin), caster.effects.length], [1, [], 1]);
  assert.equal((await takeBack.take(id)).ok, true);
  assert.deepEqual([goblin.system.resources.health.value, goblin.system.deathSaves, goblin.effects.map(effect => effect.id)],
    [0, {successes: 1, failures: 2}, [unconscious]]);
  assert.equal(caster.effects.length, 0);
});

test("a reaction is taken back with the Action it answers; an Action whose reaction came before another Action's end can't be", async () => {
  const [guard, other] = ["guard", "other"].map(id => liveActor(id, {system: {...targetActorSystem(20, 20), ...actorSystem()}}));
  guard.system.resources.health = {value: 20, max: 20};
  const takeBack = createTakeBack({isActiveGM: () => true, records: () => [], fromUuidSync: uuid => [guard, other].find(actor => actor.uuid === uuid)});
  const write = async (actor, path, value, record, root) => {
    const from = path.split(".").reduce((source, key) => source[key], actor);
    const pending = takeBack.prepare([{actor, actorRef: actor.uuid, updates: {[path]: value}, rollbackUpdates: {[path]: from}}]);
    await actor.update({[path]: value});
    takeBack.commit(pending, {record, root, state: {}});
  };
  const attack = {resolutionId: "attack", intentId: "i1", state: {status: "running"}};
  await write(guard, "system.resources.reaction.value", 0, attack, "attack");
  await write(guard, "system.resources.health.value", 12, attack, "attack");
  assert.equal((await takeBack.take("attack")).code, "Busy");
  attack.state.status = "completed";
  takeBack.settled(attack);
  assert.equal((await takeBack.take("attack")).ok, true);
  assert.deepEqual([guard.system.resources.reaction.value, guard.system.resources.health.value], [1, 20]);

  const slow = {resolutionId: "slow", intentId: "i2", state: {status: "running"}};
  await write(guard, "system.resources.reaction.value", 0, slow, "slow");
  const quick = {resolutionId: "quick", intentId: "i3", state: {status: "completed"}};
  await write(other, "system.resources.action.value", 0, quick, "quick");
  await write(guard, "system.resources.health.value", 12, slow, "slow");
  assert.deepEqual([takeBack.offers("slow"), takeBack.offers("quick")], [false, false], "only part of it is still held");
});

test("what stays is listed", () => {
  const left = (definition, more={}, options={}) => leftInPlace({actionDefinition: definition, ...more}, options);
  assert.deepEqual(left({}), []);
  assert.deepEqual(left({area: {persistence: {rounds: 10}}, summon: {}, push: {}, transform: {}}), ["area", "summon", "moved", "form"]);
  assert.deepEqual(left({area: {shape: "radial"}}, {}, {endsConcentration: ["uuid"]}), ["concentration"]);
  assert.deepEqual(left({}, {results: {concentrationResolution: {checks: {breakEvents: [{}]}}, itemOutcomes: [{}]}}), ["concentration", "items"]);
  assert.deepEqual([left({ammunition: "arrow"}, {}, {actor: {type: "character"}}), left({ammunition: "arrow"}, {}, {actor: {type: "npc"}})], [["items"], []]);
});

test("the active GM's newest card has the button, which asks first; a taken-back card says so to everyone", async t => {
  const {ally, takeBack, notices, use, setActive} = table(t);
  const element = tag => ({tag, dataset: {}, addEventListener(_type, run) { this.click = () => run({preventDefault() {}}); }});
  let removed = 0;
  setGlobal(t, "document", {createElement: element, querySelectorAll: () => [{dataset: {resolutionId: "older"}, remove: () => { removed++; }}]});
  const lang = JSON.parse(readFileSync(new URL("../lang/en.json", import.meta.url), "utf8"));
  const localize = key => key.split(".").reduce((value, part) => value?.[part], lang.WILDPATH ? lang : {WILDPATH: lang}) ?? assert.fail(key);
  const format = (key, data) => Object.entries(data).reduce((text, [name, value]) => text.replaceAll(`{${name}}`, value), localize(key));
  const asked = [];
  let answer = false;
  const rendered = message => {
    const added = [];
    takeBack.onRender(message, {querySelector: () => ({append: node => added.push(node)})});
    return added;
  };
  const id = await use({...BLAST, push: {distance: 5}}, [ally]);
  setGlobal(t, "game", {i18n: {localize, format}});
  setGlobal(t, "foundry", {utils: {escapeHTML: text => text}, applications: {api: {DialogV2: {confirm: async options => { asked.push(options.content); return answer; }}}}});
  assert.equal(removed, 1, "the older card's button goes");
  const message = {flags: {wildpath: {resolutionId: id}}, update: async data => { message.flags.wildpath.takenBack = data["flags.wildpath.takenBack"]; }};
  const [button] = rendered(message);
  assert.equal(button.textContent, "Take back");
  await button.click();
  await new Promise(resolve => setImmediate(resolve));
  assert.match(asked[0], /Take back Blast\?.*creatures it moved/u);
  assert.equal(ally.system.resources.health.value, 15, "asked, and not agreed to");
  answer = true;
  button.click();
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(ally.system.resources.health.value, 20);
  assert.deepEqual(message.flags.wildpath.takenBack, ["moved"]);
  setActive(false);
  assert.deepEqual(rendered(message).map(node => [node.tag, node.textContent]), [["p", "Taken back. Check these by hand: creatures it moved."]]);
  setActive(true);
  button.click();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(notices.at(-1)[0], "WILDPATH.TAKEBACK.NotNewest");
  for ( const code of ["Busy", "Changed", "Failed"] ) localize(`WILDPATH.TAKEBACK.${code}`);
});

test("the runtime keeps the newest Action and draws its button", () => {
  const runtime = readFileSync(new URL("../module/resolvers/foundry-multiplayer-runtime.mjs", import.meta.url), "utf8");
  assert.match(runtime, /createMultiplayerActionCoordinator\(\{\s+takeBack,/u);
  assert.match(runtime, /takeBack\.onRender\(message, html\)/u);
});
