import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {createFoundryDying} from "../module/adapters/foundry-v14-dying.mjs";
import {createFoundryV14DocumentPersistenceAdapter, foldArrayElementUpdates} from "../module/adapters/foundry-v14-persistence-adapter.mjs";
import {createTakeBack, leftInPlace} from "../module/adapters/foundry-v14-take-back.mjs";
import {buildFoundryActionUseIntent, endEffectsOnTargets, foundryActionIntentToStagedOptions, markCasterConcentration, recordSlotSpell, redrawEarlierCards} from "../module/resolvers/foundry-multiplayer-runtime.mjs";
import {createTestRollProvider} from "../module/resolvers/roll-provider-resolver.mjs";
import {actionItem, actorSystem, completed, fakeActor, fakeGame, fakeScene, fakeTokenDocument, runtimeClients, setGlobal, targetActorSystem} from "./fixtures/action-runtime.mjs";
import {FakeSquareGrid} from "./fixtures/foundry-grids.mjs";
import {srdItem} from "./fixtures/packed.mjs";
import {withGet} from "./fixtures/collection.mjs";

const set = (target, path, value) => {
  const keys = path.split(".");
  keys.slice(0, -1).reduce((parent, key) => (parent[key] ??= {}), target)[keys.at(-1)] = structuredClone(value);
};

/** V14's Document#update and #delete write the parent and pack onto the operation they get, so a frozen one throws. */
const asFoundry = (operation, parent) => { if ( operation ) Object.assign(operation, {parent, pack: null}); };

/** An Actor that stores what is written to it, with its effects as documents; `writes` are their operations. */
function liveActor(id, options) {
  const actor = Object.assign(fakeActor(id, options), {flags: {}, writes: [], nextId: 1});
  const made = data => {
    const stored = structuredClone(data);
    const effect = {get id() { return stored._id; }, uuid: `${actor.uuid}.ActiveEffect.${stored._id}`, parent: actor,
      get type() { return stored.type; }, get system() { return stored.system; }, get flags() { return stored.flags; }, get statuses() { return stored.statuses; },
      toObject: () => structuredClone(stored),
      async update(data, operation) {
        actor.writes.push(["update", operation && {...operation}]);
        asFoundry(operation, actor);
        for ( const [path, value] of Object.entries(data) ) set(stored, path, value);
        return effect;
      },
      async delete(operation) {
        actor.writes.push(["delete", stored.system?.type ?? stored.name, operation && {...operation}]);
        asFoundry(operation, actor);
        actor.effects = actor.effects.filter(other => other !== effect);
        return effect;
      }};
    return effect;
  };
  return Object.assign(actor, {
    toObject: () => structuredClone({system: actor.system, flags: actor.flags}),
    async update(data, operation) {
      actor.writes.push(["update", operation && {...operation}]);
      asFoundry(operation, null);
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
    async deleteEmbeddedDocuments(_type, ids) { for ( const effect of actor.effects.filter(effect => ids.includes(effect.id)) ) await effect.delete(); },
    async setFlag(_scope, key, value) { set(actor.flags, `wildpath.${key}`, value); },
    async unsetFlag(_scope, key) { delete actor.flags.wildpath?.[key]; }
  });
}

const BLAST = {schemaVersion: 1, id: "blast", label: "Blast", tags: ["spell"],
  costs: {allOf: [{capability: "action", amount: 1}, {capability: "spell-slot.3", amount: 1}]},
  range: {type: "ranged", normal: {value: 60, unit: "ft"}}, targeting: {type: "multiple", required: true, count: 2},
  damage: [{id: "fire", expression: {type: "constant", value: 9}, damageType: "fire", provenance: "spell-base"}],
  effects: [{id: "poison", type: "condition", conditionId: "poisoned"}]};
const HEALTH = "system.resources.health.value";
const JAB = {...BLAST, id: "jab", label: "Jab", tags: [], costs: {allOf: []}, effects: []};
const HEAL = {...JAB, id: "heal", label: "Heal", damage: [], healing: [{id: "heal", expression: {type: "constant", value: 1}, healingType: "healing"}]};

const counted = (definition, count) => ({...definition, targeting: {...definition.targeting, count}});

/** A caster, a goblin the blast kills and an ally with Temporary Hit Points; Actions run by player-a, resolved on gm-a. */
function table(t, {player: rolling={}}={}) {
  const scene = fakeScene(new FakeSquareGrid());
  const caster = liveActor("caster", {system: actorSystem({pools: [{id: "spell-slot.3", label: "Slot", value: 2, max: 2}]})});
  caster.system.resources.health = {value: 20, max: 20};
  const goblin = liveActor("goblin", {system: targetActorSystem(7, 7)});
  goblin.type = "npc";
  const ally = liveActor("ally", {system: targetActorSystem(20, 20)});
  ally.system.resources.health.temp = 4;
  const tokens = [caster, goblin, ally].map((actor, i) => fakeTokenDocument({id: `${actor.id}-token`, actor, scene, offset: {i, j: 0}}));
  tokens.forEach(token => { token.actor.tokens = [token]; });
  scene.tokens = withGet(tokens);
  const game = Object.assign(fakeGame({actors: [caster, goblin, ally], scenes: [scene]}), {user: {id: "gm-a", isGM: true}, combats: [], i18n: {format: key => key}});
  game.users.activeGM = game.users.get("gm-a");
  const documents = new Map([caster, goblin, ally, ...tokens].map(document => [document.uuid, document]));
  setGlobal(t, "fromUuid", async uuid => documents.get(uuid) ?? null);
  let active = true;
  const notices = [];
  const combats = [];
  const takeBack = createTakeBack({isActiveGM: () => active, records: () => gm.records.values(), combats: () => combats, fromUuidSync: uuid => documents.get(uuid) ?? null,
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
    }}, player: rolling});
  const intentOf = (definition, targets) => buildFoundryActionUseIntent({actor: caster, action: actionItem(counted(definition, targets.length), caster),
    game: {user: {targets: new Set(targets.map(actor => ({document: actor.tokens[0]})))}}}).intent;
  const use = async (definition, targets) => (await completed({player, gm}, intentOf(definition, targets))).resolutionId;
  /** An Action the authority starts on the ally: the jab's 9 damage. */
  const startOnAlly = async resolutionId => {
    const token = ally.tokens[0];
    const resolved = await resolveAction({senderUserId: "gm-a", authorityAction: true, action: actionItem(counted(JAB, 1), caster), intent: {actorRef: caster.uuid, actionRef: "Item.jab",
      source: {tokenId: "caster-token", tokenRef: caster.tokens[0].uuid, sceneId: token.parent.id},
      targetRefs: [{actorRef: ally.uuid, tokenId: token.id, sceneId: token.parent.id}]}});
    const run = await gm.resolveAuthorityAction({resolutionId, resolved});
    assert.equal(run.state?.status, "completed", JSON.stringify(run).slice(0, 400));
  };
  return {gm, player, game, caster, goblin, ally, documents, combats, takeBack, notices, startOnAlly, use, setActive: value => { active = value; }, setAfter: run => { after = run; }};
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

test("a weapon action's use is spent on a hit and on a miss, not with no target, and comes back when it is taken back", async t => {
  for ( const natural of [15, 2] ) {
    const {gm, player, game, caster, goblin, takeBack} = table(t, {player: {rollProviders: [createTestRollProvider({queue: [{natural, total: natural}, {total: 5}]})]}});
    game.settings = {get: (_scope, key) => ((key === "weaponActions") ? "characters" : null)};
    caster.system.pools = [{id: "weapon-action.gap", label: "Gap", value: 1, max: 1}];
    const rapier = {...srdItem("rapier-phb"), id: "rapier", uuid: `${caster.uuid}.Item.rapier`, effects: [], actor: caster};
    caster.items = Object.assign([rapier], {get: id => ((id === "rapier") ? rapier : undefined)});
    const intent = targets => buildFoundryActionUseIntent({actor: caster, action: {id: "common-weapon:gap:rapier", uuid: "common:weapon:gap:rapier"},
      game: {user: {targets: new Set(targets.map(({tokens: [document]}) => ({document})))}}}).intent;
    const now = () => [caster.system.pools[0].value, caster.system.resources.action.value, goblin.effects.length];
    await player.declareActionIntent(intent([]));
    assert.deepEqual(now(), [1, 1, 0], "nobody attacked");
    const {resolutionId} = await completed({player, gm}, intent([goblin]));
    assert.deepEqual(now().slice(0, 2), [0, 0], `rolled ${natural}`);
    assert.equal(goblin.effects.some(effect => effect.toObject().name.includes("GuardOpen")), natural === 15);
    assert.equal((await takeBack.take(resolutionId)).ok, true);
    assert.deepEqual(now(), [1, 1, 0]);
  }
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
  const {caster, ally, takeBack, startOnAlly, use, setAfter} = table(t);
  const refused = [];
  setAfter(async ({resolutionId}) => {
    if ( resolutionId.startsWith("graze") ) return;
    refused.push((await takeBack.take(resolutionId)).code);
    await startOnAlly("graze:1");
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
    const pending = takeBack.prepare([{actor, actorRef: actor.uuid, updates: {[path]: value}, rollbackUpdates: {[path]: from}}], {record, root, state: {}});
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

test("asked about the Action on the card, not about the reaction to it that was written first", async t => {
  const guard = liveActor("guard", {system: {...targetActorSystem(20, 20), ...actorSystem()}});
  const takeBack = createTakeBack({isActiveGM: () => true, records: () => [], fromUuidSync: () => guard});
  const asked = [];
  let click;
  setGlobal(t, "game", {i18n: {localize: key => key, format: (_key, {name}) => name}});
  setGlobal(t, "foundry", {utils: {escapeHTML: text => text}, applications: {api: {DialogV2: {confirm: async options => { asked.push(options.content); return false; }}}}});
  setGlobal(t, "document", {createElement: () => ({dataset: {}, addEventListener: (_type, run) => { click = run; }}), querySelectorAll: () => []});
  const attack = {resolutionId: "attack", intentId: "i1", state: {status: "completed"}};
  const root = "attack";
  for ( const [id, label, path] of [["parry", "Parry", "system.resources.reaction.value"], ["attack", "Bite", "system.resources.health.value"],
    ["fall", "Fall", "system.resources.health.value"]] ) {
    const state = {id, actionDefinition: {label}};
    const pending = takeBack.prepare([{actor: guard, actorRef: guard.uuid, updates: {[path]: 0}, rollbackUpdates: {[path]: 1}}], {record: attack, root, state});
    await guard.update({[path]: 0});
    takeBack.commit(pending, {record: attack, root, state});
  }
  takeBack.settled(attack);
  takeBack.onRender({flags: {wildpath: {resolutionId: "attack"}}}, {querySelector: () => ({append() {}})});
  click({preventDefault() {}});
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(asked, ["<p>Bite</p>"]);
});

const DISPEL = {...JAB, id: "dispel", label: "Dispel", costs: BLAST.costs, damage: [], ends: {spells: 3}};
const HASTE = {type: "effect", name: "Haste", flags: {wildpath: {conditionEffect: {conditionId: "haste", metadata: {spellLevel: 3},
  concentration: {sourceRef: "token:goblin-token"}}}}};

test("a spell Dispel Magic ended is back; a form or a summoned creature it ended is listed", async t => {
  const {caster, ally, goblin, documents, takeBack, use, setAfter} = table(t);
  const polymorph = {type: "effect", name: "Wolf", flags: {wildpath: {transformation: {formRef: "Actor.wolf"}, conditionEffect: {metadata: {spellLevel: 3}}}}};
  const [haste] = await ally.createEmbeddedDocuments("ActiveEffect", [HASTE, polymorph]);
  const before = haste.toObject();
  setAfter(async event => {
    await endEffectsOnTargets(event, {game: globalThis.game});
    if ( event.state.targets.some(target => target.actorId === goblin.id) ) documents.delete(goblin.uuid);
  });
  const id = await use(DISPEL, [ally]);
  assert.equal(ally.effects.length, 0);
  assert.deepEqual(await takeBack.take(id), {ok: true, left: ["effects", "form"]});
  assert.deepEqual([caster.system.pools[0].value, ally.effects.map(effect => effect.toObject())], [2, [before]]);

  const dismissed = await use(DISPEL, [goblin]);
  assert.deepEqual(await takeBack.take(dismissed), {ok: true, left: ["summon"]});
  assert.equal(caster.system.pools[0].value, 2);
});

test("an effect an Action made last longer (ends.instead) has its old length back", async t => {
  const {ally, takeBack, use, setAfter} = table(t);
  const [haste] = await ally.createEmbeddedDocuments("ActiveEffect", [{...HASTE, duration: {value: 1, units: "minutes"}}]);
  Object.defineProperty(haste, "duration", {get: () => haste.toObject().duration});
  ally.updateEmbeddedDocuments = async (_type, updates) => { for ( const {_id, ...data} of updates ) await ally.effects.find(effect => effect.id === _id).update(data); };
  setAfter(event => endEffectsOnTargets(event, {game: globalThis.game}));
  const id = await use({...DISPEL, ends: {spells: 9, instead: {addTime: {value: 1, units: "minutes"}}}}, [ally]);
  assert.equal(haste.duration.value, 2);
  assert.equal((await takeBack.take(id)).ok, true);
  assert.equal(haste.duration.value, 1);
});

test("a creature back in its own body keeps its own Hit Points", async t => {
  const {caster, ally, takeBack, use, setAfter} = table(t);
  ally.system.resources.health = {value: 14, max: 20, temp: 0};
  const [possession] = await ally.createEmbeddedDocuments("ActiveEffect", [{type: "effect", name: "Body",
    flags: {wildpath: {transformation: {formRef: "Actor.body", hitPoints: {own: {value: 18, temp: 0}}}}}}]);
  setAfter(async () => {
    await possession.delete();
    await ally.update({"system.resources.health.value": 18});
  });
  const id = await use(BLAST, [ally]);
  assert.deepEqual(await takeBack.take(id), {ok: true, left: ["effects", "form"]});
  assert.deepEqual([ally.system.resources.health.value, kinds(ally).includes("poisoned"), caster.system.pools[0].value], [18, false, 2]);
});

test("a fall its condition causes is part of it, though it ends after the Action's own steps", async t => {
  const {ally, takeBack, startOnAlly, use, setAfter} = table(t);
  let land;
  const landing = new Promise(resolve => { land = resolve; });
  let falling;
  setAfter(async ({resolutionId}) => {
    if ( resolutionId.startsWith("fall") ) return;
    falling = takeBack.follow(async () => {
      await landing;
      await startOnAlly("fall:ally:1");
      return ["ally-token"];
    }, "moved");
  });
  const id = await use(BLAST, [ally]);
  assert.equal((await takeBack.take(id)).code, "Busy", "still falling");
  land();
  await falling;
  assert.deepEqual([ally.system.resources.health.value, takeBack.offers(id)], [6, true]);
  assert.deepEqual(await takeBack.take(id), {ok: true, left: ["moved"]});
  assert.deepEqual([ally.system.resources.health.value, ally.system.resources.health.temp, kinds(ally)], [20, 4, []]);

  await takeBack.follow(() => startOnAlly("fall:ally:2"));
  assert.equal(takeBack.offers("fall:ally:2"), true, "one no Action caused is its own");
});

test("a fall that waits on a prompt after its Action ended still joins it", async () => {
  const guard = liveActor("guard", {system: targetActorSystem(20, 20)});
  const records = [];
  const takeBack = createTakeBack({isActiveGM: () => true, records: () => records, fromUuidSync: () => guard});
  const hit = async (record, value) => {
    const from = guard.system.resources.health.value;
    const part = {record, root: record.resolutionId, state: {}};
    const pending = takeBack.prepare([{actor: guard, actorRef: guard.uuid, updates: {[HEALTH]: value}, rollbackUpdates: {[HEALTH]: from}}], part);
    await guard.update({[HEALTH]: value});
    takeBack.commit(pending, part);
  };
  const [attack, fall] = [{resolutionId: "attack", intentId: "i1", state: {status: "running"}}, {resolutionId: "fall:guard:1", state: {status: "running"}}];
  records.push(attack);
  await hit(attack, 12);
  await takeBack.follow(async () => { records.push(fall); });
  attack.state.status = "completed";
  takeBack.settled(attack);
  assert.equal((await takeBack.take("attack")).code, "Busy");
  await hit(fall, 5);
  fall.state.status = "completed";
  takeBack.settled(fall);
  assert.deepEqual([(await takeBack.take("attack")).ok, guard.system.resources.health.value], [true, 20]);
});

test("a phase it began and a neutral creature it turned hostile go back", async t => {
  const {goblin, combats, takeBack, use, setAfter} = table(t);
  const flags = {turnedHostile: {old: [1]}};
  const combat = {flags: {wildpath: flags}, async setFlag(_scope, key, value) { flags[key] = {...flags[key], ...value}; }, async unsetFlag(_scope, key) { delete flags[key]; }};
  combats.push(combat);
  setAfter(async () => {
    await goblin.setFlag("wildpath", "mythicPhase", true);
    await combat.setFlag("wildpath", "turnedHostile", {old: [1], goblin: [1]});
  });
  await takeBack.take(await use(BLAST, [goblin]));
  assert.deepEqual([goblin.flags.wildpath.mythicPhase, flags], [undefined, {turnedHostile: {old: [1]}}]);
});

test("what stays is listed", () => {
  const left = (definition, more={}, options={}) => leftInPlace({actionDefinition: definition, ...more}, options);
  assert.deepEqual(left({}), []);
  assert.deepEqual(left({area: {persistence: {rounds: 10}}, summon: {}, push: {}, transform: {}}), ["area", "summon", "moved", "form"]);
  assert.deepEqual(left({mount: "on"}), ["moved"]);
  assert.deepEqual(left({moveArea: {of: "action:cloud", detach: {}}}), ["area"], "an area moved, or left where it is");
  assert.deepEqual(left({area: {shape: "radial"}}, {}, {endsConcentration: ["uuid"]}), ["concentration"]);
  assert.deepEqual(left({}, {results: {concentrationResolution: {checks: {breakEvents: [{}]}}, itemOutcomes: [{}]}}), ["concentration", "items"]);
  for ( const definition of [{enchant: {}}, {storeSpell: {}}, {held: true}] ) assert.deepEqual(left(definition), ["items"]);
  assert.deepEqual(left({ends: {summons: true, ownAreas: true, enchantments: ["jar"], concentration: true}}), ["area", "summon", "concentration", "items"]);
  assert.deepEqual([left({ends: {spells: "slot", areas: true}}), left({ends: {areas: true}}, {}, {dispelArea: {}}), left({ends: {areas: true}}, {}, {dispelObject: {}})],
    [[], ["area"], ["items"]]);
  assert.deepEqual([left({ammunition: "arrow"}, {}, {actor: {type: "character"}}), left({ammunition: "arrow"}, {}, {actor: {type: "npc"}})], [["items"], []]);
  assert.deepEqual(left({}, {}, {action: {uuid: "common:picklock"}}), ["lock"]);
  assert.deepEqual(leftInPlace({actionDefinition: {}, results: {checkResolution: {success: false}}}, {action: {uuid: "common:picklock"}}), [], "a failed try opened nothing");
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
  assert.match(runtime, /reach: event => takeBack\.follow\(\(\) => areas\.reach\(event\), "area"\)/u, "the surfaces it changed are listed");
  for ( const step of ["falling.onEffectCreated", "falling.onFlightEnded", "automation.onEffectCreated", "automation.onEffectDeleted"] ) {
    assert.ok(runtime.includes(`takeBack.follow(() => ${step}(`), `${step} runs as part of the Action that caused it`);
  }
});

test("after a reload, the cards drawn before the system's chat hooks are drawn again: a taken-back one and a GM decision's", () => {
  const drawn = [], message = (id, wildpath, logged=true) => ({id, logged, flags: {wildpath}});
  redrawEarlierCards({chat: {updateMessage: ({id}) => { drawn.push(id); }}, game: {messages: [message("plain", {resolutionId: "r1"}),
    message("taken", {resolutionId: "r2", takenBack: []}), message("decision", {gmPrompt: {entries: []}}), message("older", {takenBack: []}, false)]}});
  assert.deepEqual(drawn, ["taken", "decision"]);
});
