import {test} from "node:test";
import assert from "node:assert/strict";
import {validateActionDefinition} from "../module/helpers/action-definitions.mjs";
import {summonRig} from "./fixtures/summon-rig.mjs";
import {setGlobals} from "./fixtures/restore-globals.mjs";

/**
 * A creature summoned at world time 1000 with this `summon` (10 rounds unless it says), outside a fight unless `fight` is its
 * caster's. `pass(seconds)` moves the world's clock as V14 does: the time first, then the updateWorldTime hook.
 */
async function conjure(spec={}, {fight=null, dead=false, wildpath={}, ...more}={}, definition={}) {
  const caster = {uuid: "Actor.caster", isToken: true, system: {}, effects: [],
    createEmbeddedDocuments: async (type, data) => { caster.effects.push(...data.map((entry, i) => ({...entry, id: `m${i}`}))); },
    deleteEmbeddedDocuments: async (type, ids) => { caster.effects = caster.effects.filter(effect => !ids.includes(effect.id)); }};
  const users = {activeGM: {id: "gm"}};
  const game = {combat: fight, combats: fight ? [fight] : [], time: {worldTime: 1000}, users, ...more};
  const dismissed = [];
  const updates = [];
  game.wildpath = {...wildpath, automation: {dispatch: async (type, {token}) => { dismissed.push(`${type} ${token.id}`); }}};
  const {scene, scenes, tokens, summons, cast} = summonRig({uuid: "Actor.steed"}, {documents: {"Actor.caster": caster}, game,
    logger: {warn: () => {}},
    token: i => ({name: "Steed", actor: {uuid: `Actor.t${i}`, statuses: new Set(dead ? ["dead"] : [])},
      async update(data) { updates.push(data); for ( const [path, value] of Object.entries(data) ) this.flags.wildpath.summon[path.split(".").at(-1)] = value; }})});
  caster.token = tokens.get("caster");
  await cast({count: 1, rounds: 10, ...spec}, {...definition, actor: caster});
  return {scene, scenes, tokens, summons, users, fights: (...now) => game.combats.splice(0, Infinity, ...now), caster, dismissed, updates, game, flag: (id="t0") => tokens.get(id).flags.wildpath.summon,
    standing: () => [...tokens.keys()].filter(id => id !== "caster").length,
    pass: seconds => summons.onWorldTime(seconds, game.time.worldTime += seconds)};
}
/** A started combat on the Scene, its turn the caster's, with these Tokens in it. */
const fightOf = (tokenIds=["caster"], id="fight") => {
  const turns = tokenIds.map(tokenId => ({id: `c-${tokenId}`, tokenId, sceneId: "s"}));
  return {id, round: 1, turn: 0, started: true, turns, combatants: turns, get combatant() { return turns[this.turn]; }};
};

test("a summon cast outside a fight leaves once its rounds have passed as world time, and its caster's concentration with it", async () => {
  const wolves = await conjure({count: 2, concentration: true});
  await wolves.pass(59);
  assert.deepEqual([wolves.standing(), wolves.caster.effects.length], [2, 1]);
  await wolves.pass(1);
  assert.deepEqual([wolves.standing(), wolves.caster.effects.length], [0, 0]);
  assert.deepEqual(wolves.dismissed, ["creature.dismissed t0", "creature.dismissed t1"]);
  const guardian = await conjure({rounds: 4800});
  await guardian.pass(8 * 3600);
  assert.equal(guardian.standing(), 0, "8 hours, gone after a Long Rest");
});

test("a summon's rounds may be a formula or dice, worked out once as they appear", async t => {
  const byLevel = await conjure({count: 2, spellLevel: 1, rounds: {type: "multiply", terms: [2, {type: "context", path: "castLevel"}]}});
  assert.deepEqual([byLevel.flag().rounds, byLevel.flag("t1").rounds], [2, 2]);
  // A spell the Builder made says its level itself, not in its summon: a scroll of it, cast with no slot, is at that level.
  assert.equal((await conjure({rounds: {type: "context", path: "castLevel"}}, {}, {metadata: {spellLevel: 3}})).flag().rounds, 3);
  await byLevel.pass(12);
  assert.equal(byLevel.standing(), 0);
  setGlobals(t, {foundry: {utils: {randomID: () => "id"}}, Roll: class { async evaluate() { return this; } }});
  const asked = [];
  const roller = total => ({requestRoll: async ({formula}) => { asked.push(formula); return total && {total}; }});
  const rolled = await conjure({count: 2, rounds: {type: "dice", number: 1, faces: 4}}, {wildpath: roller(3)});
  assert.deepEqual([rolled.flag().rounds, rolled.flag("t1").rounds, asked], [3, 3, ["1d4"]], "one roll for all of them");
  const cards = ["other", "cast"].map(resolutionId => ({content: "<div><h4>Call</h4>\n</div>\n", flags: {wildpath: {resolutionId}},
    async update({content}) { this.content = content; }}));
  await conjure({rounds: {type: "dice", number: 1, faces: 4}}, {wildpath: roller(3), messages: cards, i18n: {format: (key, {rounds}) => `${key} ${rounds}`}});
  assert.deepEqual(cards.map(card => card.content.includes("WILDPATH.SUMMON.Rounds 3</p></div>")), [false, true], "the Action's own card says how many");
  const closed = await conjure({rounds: {type: "dice", number: 1, faces: 4}}, {wildpath: roller(null)});
  assert.equal(closed.flag().rounds, null, "its roll closed: until dismissed");
  const unread = await conjure({rounds: {type: "class-level", class: "tinker"}});
  assert.equal(unread.flag().rounds, null, "one that can't be read: until dismissed");
  const checked = rounds => validateActionDefinition({schemaVersion: 1, id: "action:call", label: "Call", costs: {allOf: []}, targeting: {type: "none"},
    summon: {actorRef: "Actor.steed", rounds}}).ok;
  assert.deepEqual([10, null, {type: "dice", number: 1, faces: 4}, "1d4", {}, [2], {type: "moon"}, {type: "add", terms: ["x"]}].map(checked), [true, true, true, false, false, false, false, false]);
});

test("one with no duration (a familiar, a steed) never leaves by time; a dead one leaves when its spell's time is up", async () => {
  const familiar = await conjure({rounds: null});
  const before = structuredClone(familiar.flag());
  await familiar.pass(100 * 24 * 3600);
  const fight = fightOf();
  familiar.fights(fight);
  await familiar.summons.onTurnStart(fight);
  await familiar.summons.onCombatEnded(fight);
  assert.deepEqual([familiar.standing(), familiar.flag()], [1, before]);
  assert.equal("lasted" in before, false);
  const corpse = await conjure({fades: 10}, {dead: true, fight: fightOf()});
  await corpse.pass(60);
  assert.deepEqual([corpse.standing(), corpse.dismissed], [0, []]);
});

test("only the active GM ends it, once; on every Scene; one that fails takes no other along", async () => {
  const {pass, users, dismissed, scene, scenes, tokens, standing, flag} = await conjure({count: 2});
  const wolf = tokens.get("t1");
  scenes.unshift({id: "unviewed", tokens: Object.assign([{id: "x", flags: {wildpath: {summon: {...flag(), lasted: null}}},
    update: async () => { throw new Error("gone"); }}], {get: () => wolf})});
  users.activeGM = {id: "other"};
  await pass(3600);
  assert.equal(standing(), 2, "not another client");
  users.activeGM = {id: "gm"};
  void pass(3600);
  await pass(3600);
  assert.equal(standing(), 0);
  assert.equal(dismissed.length, 2);
  assert.equal(scene.tokens.get("t1"), undefined);
});

test("a summon cast before a fight is counted by it from its first turn, what it had lasted kept, and by world time after it", async () => {
  const {pass, standing, flag, fights, summons} = await conjure();
  await pass(33);
  const fight = fightOf(["caster", "ogre"]);
  fights(fight);
  await summons.onTurnStart(fight);
  assert.deepEqual([flag().createdAt, flag().lasted], [{combatId: "fight", round: 1, turn: 0, combatantId: "c-caster"}, {at: 1033, seconds: 33}]);
  // 27 seconds left: 5 rounds.
  fight.round = 3;
  await summons.onTurnStart(fight);
  assert.equal(standing(), 1);
  fights();
  await summons.onCombatEnded(fight);
  assert.deepEqual([flag().createdAt, flag().lasted], [null, {at: 1033, seconds: 45}]);
  await pass(14);
  assert.equal(standing(), 1);
  await pass(1);
  assert.equal(standing(), 0);
});

test("a fight elsewhere, or one its caster is not in while it fights another, leaves its count alone; an unbegun one counts nothing", async () => {
  const {fights, summons, flag} = await conjure({}, {fight: {...fightOf(), round: 0, started: false}});
  assert.equal(flag().createdAt, null);
  const elsewhere = fightOf(["ogre"], "elsewhere");
  elsewhere.turns[0].sceneId = "s2";
  fights(elsewhere);
  await summons.onTurnStart(elsewhere);
  assert.equal(flag().createdAt, null, "another Scene's");
  const other = fightOf(["ogre"], "other");
  fights(other, fightOf());
  await summons.onTurnStart(other);
  assert.equal(flag().createdAt, null, "its caster's own will count it");
});

test("rounds and world time are never counted twice, also where a round moves the clock (CONFIG.time.roundTime)", async t => {
  const fight = fightOf();
  const plain = await conjure({}, {fight});
  fight.round = 5;
  await plain.pass(30);
  assert.equal(plain.standing(), 1, "4 rounds and 5 of world time");
  fight.round = 6;
  await plain.summons.onTurnStart(fight);
  assert.equal(plain.standing(), 0);
  setGlobals(t, {CONFIG: {...(globalThis.CONFIG ?? {}), time: {roundTime: 6, turnTime: 0}}});
  const moving = fightOf();
  const {pass, standing, summons} = await conjure({}, {fight: moving});
  for ( moving.round = 2; moving.round <= 10; moving.round++ ) {
    await pass(6);
    await summons.onTurnStart(moving);
  }
  assert.equal(standing(), 1, "9 rounds");
  await pass(6);
  await summons.onTurnStart(moving);
  assert.equal(standing(), 0);
});

test("time set back never ends a summon early; one from before the change is counted from the first time that passes", async () => {
  const back = await conjure();
  await back.pass(30);
  await back.pass(-20);
  await back.pass(20);
  await back.pass(-900);
  assert.deepEqual(back.flag().lasted, {at: 130, seconds: 0});
  await back.pass(59);
  assert.equal(back.standing(), 1);
  await back.pass(1);
  assert.equal(back.standing(), 0);
  const old = await conjure();
  delete old.flag().lasted;
  old.flag().createdAt = {combatId: "long gone", round: 1, turn: 0};
  await old.pass(12);
  assert.deepEqual([old.standing(), old.flag().lasted], [1, {at: 1000, seconds: 0}]);
  await old.pass(48);
  assert.equal(old.standing(), 0);
});

test("a steed that fades leaves at once outside a fight; in one it fades first, unless the time that passed covers that too", async () => {
  const steed = {rounds: 600, fades: 10};
  const outside = await conjure(steed);
  await outside.pass(3600);
  assert.equal(outside.standing(), 0);
  const fight = fightOf();
  const fading = await conjure(steed, {fight});
  await fading.pass(3600);
  assert.deepEqual([fading.standing(), fading.flag().rounds, fading.flag().fades, fading.flag().lasted], [1, 10, null, {at: 4600, seconds: 0}]);
  await fading.pass(59);
  assert.equal(fading.standing(), 1);
  await fading.pass(1);
  assert.equal(fading.standing(), 0);
  const rested = await conjure(steed, {fight: fightOf()});
  await rested.pass(8 * 3600);
  assert.equal(rested.standing(), 0, "a Long Rest with the fight never ended");
});

test("with a fight open elsewhere a steed whose time is up outside it leaves at once; one in a fight fades whatever the tracker shows", async () => {
  const steed = {rounds: 600, fades: 10};
  // The GM's tracker shows the other fight, which counted the steed as it was cast.
  const elsewhere = fightOf(["ogre"], "elsewhere");
  elsewhere.turns[0].sceneId = "s2";
  const outside = await conjure(steed, {fight: elsewhere});
  assert.equal(outside.flag().createdAt.combatId, "elsewhere");
  await outside.pass(3600);
  assert.equal(outside.standing(), 0);
  // Its caster is in a fight, the steed has no Combatant, and the tracker shows none.
  const fight = fightOf();
  const ridden = await conjure(steed, {fight});
  ridden.game.combat = null;
  fight.round = 601;
  await ridden.summons.onTurnStart(fight);
  assert.deepEqual([ridden.standing(), ridden.flag().rounds, ridden.flag().createdAt.combatId], [1, 10, "fight"]);
});

test("where a round moves the clock, a steed starts to fade once, and another fight's turns end no summon of this one", async t => {
  setGlobals(t, {CONFIG: {...(globalThis.CONFIG ?? {}), time: {roundTime: 6, turnTime: 0}}});
  for ( const worldFirst of [true, false] ) {
    const fight = fightOf();
    const steed = await conjure({fades: 10}, {fight});
    fight.round = 11;
    const steps = [() => steed.pass(6), () => steed.summons.onTurnStart(fight)];
    await Promise.all((worldFirst ? steps : steps.reverse()).map(step => step()));
    assert.deepEqual([steed.standing(), steed.flag().rounds, steed.flag().fades, steed.updates.length], [1, 10, null, 1]);
  }
  const fight = fightOf();
  const other = fightOf(["ogre"], "other");
  other.turns[0].sceneId = "s2";
  const wolf = await conjure({}, {fight});
  wolf.fights(fight, other);
  // 6 rounds in each: 72 seconds of world time, 6 rounds of its own fight.
  fight.round = other.round = 7;
  await wolf.pass(72);
  await wolf.summons.onTurnStart(other);
  assert.equal(wolf.standing(), 1);
});
