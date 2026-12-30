import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {createFoundryDying, deathSaveResult, dyingAfterChange, stableRecovered} from "../module/adapters/foundry-v14-dying.mjs";
import {commonAction} from "../module/helpers/common-actions.mjs";
import {makesDeathSaves} from "../module/helpers/death-saves.mjs";
import {evaluatePredicate} from "../module/helpers/predicates.mjs";
import {packed} from "./fixtures/packed.mjs";
import {setGlobals, restoreGlobals} from "./fixtures/restore-globals.mjs";

const damage = (from, amount, max=20) => ({type: "damage", from, to: Math.max(from - amount, 0), max, amount,
  overflow: Math.max(amount - from, 0)});

test("2024 dropping to 0: a character falls Unconscious, an NPC dies, massive damage kills either", () => {
  assert.deepEqual(dyingAfterChange({change: damage(5, 8)}), {unconscious: true, deathSaves: {successes: 0, failures: 0}});
  assert.deepEqual(dyingAfterChange({change: damage(5, 8), character: false}), {die: true});
  assert.deepEqual(dyingAfterChange({change: damage(5, 25)}), {die: true}, "20 left over after reaching 0 is the maximum");
  assert.equal(dyingAfterChange({change: damage(15, 8)}), null, "still standing");
});

test("2024 hurt at 0: a failed death save, two on a critical hit, death on the third or on massive damage", () => {
  const saves = {successes: 1, failures: 0};
  assert.deepEqual(dyingAfterChange({change: damage(0, 3), deathSaves: saves}), {deathSaves: {successes: 1, failures: 1}});
  assert.deepEqual(dyingAfterChange({change: damage(0, 3), critical: true, deathSaves: saves}), {deathSaves: {successes: 1, failures: 2}});
  assert.deepEqual(dyingAfterChange({change: damage(0, 3), deathSaves: {successes: 0, failures: 2}}), {die: true});
  assert.deepEqual(dyingAfterChange({change: damage(0, 20)}), {die: true});
});

test("2024 healing at 0 wakes the creature and clears its death saves", () => {
  assert.deepEqual(dyingAfterChange({change: {type: "healing", from: 0, to: 4, max: 20, amount: 4}}),
    {wake: true, deathSaves: {successes: 0, failures: 0}});
  assert.equal(dyingAfterChange({change: {type: "healing", from: 3, to: 7, max: 20, amount: 4}}), null);
});

test("2024 death saves: 10 or higher succeeds, a natural 1 is two failures, a natural 20 is back with 1", () => {
  const saves = {successes: 2, failures: 1};
  assert.deepEqual(deathSaveResult({natural: 10, total: 10, deathSaves: saves}), {deathSaves: {successes: 3, failures: 0}},
    "stable, and the failures reset (2024)");
  assert.deepEqual(deathSaveResult({natural: 9, total: 9, deathSaves: saves}), {deathSaves: {successes: 2, failures: 2}});
  assert.deepEqual(deathSaveResult({natural: 12, total: 8, deathSaves: saves}), {deathSaves: {successes: 2, failures: 2}},
    "Exhaustion's penalty can turn a 12 into a failure");
  assert.deepEqual(deathSaveResult({natural: 1, total: 1, deathSaves: saves}), {die: true});
  assert.deepEqual(deathSaveResult({natural: 20, total: 20, deathSaves: saves}), {heal: 1, wake: true, deathSaves: {successes: 0, failures: 0}});
});

/** A fake creature that records what the dying rules do to it. */
function creature({type="character", health=0, saves={successes: 0, failures: 0}, conditions=[]}={}) {
  const actor = {uuid: "Actor.hero", id: "hero", type, effects: conditions.map(id => ({system: {type: id}})), calls: [],
    system: {resources: {health: {value: health}}, deathSaves: {...saves}},
    async update(data) {
      this.calls.push(["update", data]);
      for ( const [path, value] of Object.entries(data) ) {
        if ( path === "system.deathSaves" ) this.system.deathSaves = {...value};
        if ( path === "system.resources.health.value" ) this.system.resources.health.value = value;
      }
    },
    async toggleCondition(id, {levels=1}={}) {
      this.calls.push(["condition", id, levels]);
      if ( levels > 0 ) this.effects.push({system: {type: id}});
      else this.effects = this.effects.filter(effect => effect.system.type !== id);
    },
    async toggleStatusEffect(id, options) { this.calls.push(["status", id, options]); this.effects.push({system: {type: id}}); },
    flags: {},
    async setFlag(scope, key, value) { this.flags[scope] = {...(this.flags[scope] ?? {}), [key]: value}; },
    async unsetFlag(scope, key) { delete this.flags[scope]?.[key]; }};
  return actor;
}

/** The dying rules on the active GM's client; `game` adds to its game. */
const dyingRules = ({game, ...ports}={}) => createFoundryDying({game: {user: {id: "gm"}, users: {activeGM: {id: "gm"}}, combats: [], ...game},
  coordinator: {}, resolveAction: async () => ({ok: false}), ...ports});
const combatantOf = (actor, defeated) => ({actor, defeated, async update(data) { Object.assign(this, data); }});

test("the active GM applies the dying rules to the creatures an Action changed: Unconscious, then dead on a critical", async () => {
  const hero = creature({health: 5, saves: {successes: 0, failures: 1}});
  const combatant = combatantOf(hero, false);
  const dying = dyingRules({game: {combats: [{combatants: [combatant]}]}});
  const target = {actorRef: "Actor.hero", tokenId: "hero-token"};
  const event = (plan, outcome="hit") => ({options: {targetActors: {"token:hero-token": hero}}, state: {mutationPlans: [{type: "durabilityDamage",
    target, plan}], results: {attackResolution: {hits: [{outcome, target}]}}}});
  assert.deepEqual(await dying.afterResolution(event(damage(5, 8))), [], "dropped, not killed");
  assert.deepEqual(hero.effects.map(effect => effect.system.type), ["unconscious"]);
  assert.deepEqual(hero.system.deathSaves, {successes: 0, failures: 0}, "falling resets the death saves");
  await dying.afterResolution(event(damage(0, 2), "criticalHit"));
  assert.deepEqual(hero.system.deathSaves, {successes: 0, failures: 2});
  assert.deepEqual(await dying.afterResolution(event(damage(0, 2))), ["Actor.hero"], "finished off at 0: killed by this Action");
  assert.deepEqual(hero.system.deathSaves, {successes: 0, failures: 3}, "the third failure is death");
  assert.ok(hero.effects.some(effect => effect.system.type === "dead"), "Defeated");
  assert.equal(combatant.defeated, true);
  const calls = hero.calls.length;
  assert.deepEqual(await dying.afterResolution(event(damage(0, 2))), []);
  assert.equal(hero.calls.length, calls, "the dead are past the dying rules");
  hero.system.resources.health.value = 10;
  assert.deepEqual(await dying.afterResolution(event(damage(10, 15))), [], "a corpse healed since is not killed again");
});

test("a creature brought back (its Dead removed, healed) is alive: it wakes, its next drop counts, and it fights on", async () => {
  const hero = creature({health: 7, saves: {successes: 0, failures: 3}, conditions: ["unconscious"]});
  const combatant = combatantOf(hero, true);
  const dying = dyingRules({game: {combats: [{combatants: [combatant]}]}});
  // Its healing is read before the hook's own reset is written.
  await dying.afterPlans(hero, [{type: "healing", from: 0, to: 7, max: 20, amount: 7}]);
  assert.deepEqual([hero.effects, hero.system.deathSaves], [[], {successes: 0, failures: 0}]);
  hero.system.deathSaves = {successes: 0, failures: 3};
  await dying.onDeadEnded({system: {type: "prone"}, parent: hero});
  assert.equal(combatant.defeated, true, "another condition's end is no revival");
  await dying.onDeadEnded({system: {type: "dead"}, parent: hero});
  assert.deepEqual([hero.system.deathSaves.failures, combatant.defeated], [0, false]);
  hero.system.resources.health.value = 0;
  await dying.afterPlans(hero, [damage(7, 8)]);
  assert.deepEqual(hero.effects.map(effect => effect.system.type), ["unconscious"]);
});

test("a Dead condition a rolled back Action brings back leaves its Combatant defeated", async () => {
  const hero = creature({saves: {successes: 0, failures: 3}});
  const combatant = combatantOf(hero, true);
  const dying = dyingRules({game: {combats: [{combatants: [combatant]}]}});
  const dead = {system: {type: "dead"}, parent: hero};
  await dying.onDeadEnded(dead);
  hero.effects.push(dead);
  await dying.onEffectChanged(dead, {wildpath: {rollback: true}}, "gm");
  assert.equal(combatant.defeated, true);
  // Brought back while its death saves are still being written.
  hero.effects = [];
  hero.system.deathSaves.failures = 3;
  const ending = dying.onDeadEnded(dead);
  hero.effects.push(dead);
  await Promise.all([ending, dying.onEffectChanged(dead, {wildpath: {rollback: true}}, "gm")]);
  assert.equal(combatant.defeated, true);
});

test("a critical hit counts two failures only on the Token it hit, not on another unlinked Token of the same Actor", async () => {
  const dying = dyingRules();
  const [a, b] = [creature(), creature()];
  const target = tokenId => ({actorId: "hero", tokenId});
  await dying.afterResolution({options: {targetActors: {"token:a": a, "token:b": b}}, state: {
    mutationPlans: ["a", "b"].map(tokenId => ({type: "durabilityDamage", target: target(tokenId), plan: damage(0, 2)})),
    results: {attackResolution: {hits: [{outcome: "criticalHit", target: target("a")}, {outcome: "hit", target: target("b")}]}}}});
  assert.equal(a.system.deathSaves.failures, 2, "critically hit");
  assert.equal(b.system.deathSaves.failures, 1, "a plain hit, though it shares the Actor's refs");
});

test("Exhaustion's sixth level is death; a lower level is not", async () => {
  const hero = creature({health: 12});
  const dying = dyingRules();
  await dying.onEffectChanged({system: {type: "exhaustion", level: 5}, parent: hero});
  assert.equal(hero.system.resources.health.value, 12);
  await dying.onEffectChanged({system: {type: "exhaustion", level: 6}, parent: hero});
  assert.deepEqual([hero.system.resources.health.value, hero.system.deathSaves.failures], [0, 3]);
});

test("a Dead an Action committed (Divine Word) is a death; a GM-toggled Dead stays a status", async t => {
  const dispatched = [];
  setGlobals(t, {game: {wildpath: {automation: {dispatch: async type => { dispatched.push(type); }}}}});
  const setup = (gm="gm") => {
    const hero = creature({health: 20});
    const combatant = combatantOf(hero, false);
    const dying = dyingRules({game: {user: {id: gm}, combats: [{combatants: [combatant]}]}});
    // As Foundry has it once the Action has committed: the effect is already on its creature.
    const dead = flags => { const effect = {system: {type: "dead"}, flags, parent: hero}; hero.effects.push(effect); return effect; };
    return {hero, combatant, dying, dead};
  };
  // The committed Action's plans, run once it has committed (the runtime's afterCompleted).
  const event = (hero, ...plans) => ({options: {targetActors: {"token:hero-token": hero}}, state: {mutationPlans: plans}});
  const target = {actorRef: "Actor.hero", tokenId: "hero-token"};
  const givesDead = (levels=1) => ({type: "conditionEffect", conditionId: "dead", levels, target});

  const toggled = setup();
  await toggled.dying.onEffectChanged(toggled.dead({}));
  assert.deepEqual([toggled.hero.system.resources.health.value, toggled.hero.system.deathSaves.failures, toggled.combatant.defeated],
    [20, 0, false], "the HUD's Dead is no Action's");
  assert.deepEqual(dispatched, []);

  const {hero, combatant, dying, dead} = setup();
  dead({wildpath: {conditionEffect: {conditionId: "dead", sourceRef: "Actor.cleric", metadata: {}}}});
  assert.deepEqual(await dying.afterResolution(event(hero, givesDead())), ["Actor.hero"], "killed by this Action (summon.fromKilled)");
  assert.deepEqual([hero.system.resources.health.value, hero.system.deathSaves.failures, combatant.defeated], [0, 3, true]);
  assert.deepEqual(dispatched, ["creature.downed", "creature.died"]);
  assert.ok(!hero.calls.some(call => call[0] === "status"), "the committed Dead is the Defeated status; none is added");
  assert.deepEqual(await dying.afterResolution(event(hero, givesDead())), [], "Dead given again does not kill again");
  assert.deepEqual(dispatched, ["creature.downed", "creature.died"]);

  dispatched.length = 0;
  const both = setup();
  both.dead({wildpath: {conditionEffect: {conditionId: "dead"}}});
  assert.deepEqual(await both.dying.afterResolution(event(both.hero, {type: "durabilityDamage", target, plan: damage(20, 45)}, givesDead())),
    ["Actor.hero"], "its lethal damage and its Dead are one death");
  assert.deepEqual(dispatched, ["creature.downed", "creature.died"]);

  const ended = setup();
  assert.deepEqual(await ended.dying.afterResolution(event(ended.hero, givesDead(-1))), [], "a Dead removed is no death");
  const player = setup("player");
  player.dead({wildpath: {conditionEffect: {conditionId: "dead"}}});
  assert.deepEqual(await player.dying.afterResolution(event(player.hero, givesDead())), []);
  assert.equal(player.hero.system.resources.health.value, 20, "only the active GM");
});

test("who makes death saves: characters, and companions or sidekicks a Player controls, unless the creature says otherwise", () => {
  const companion = {controllers: ["Actor.ranger"]};
  assert.equal(makesDeathSaves({type: "character"}), true);
  assert.equal(makesDeathSaves({type: "npc"}), false);
  assert.equal(makesDeathSaves({type: "npc", companion, playerControlled: true}), true, "follows its character");
  assert.equal(makesDeathSaves({type: "npc", companion, playerControlled: false}), false, "a GM's companion dies");
  assert.equal(makesDeathSaves({type: "npc", dyingMode: "deathSaves"}), true, "an important NPC");
  assert.equal(makesDeathSaves({type: "character", dyingMode: "dies"}), false);
  // A Shield Guardian as converted, its amulet's wearer (a player's character) its controller.
  const {type, system: {dyingMode}} = packed("srd-creatures", "shield-guardian-mmShieldGuardian");
  assert.equal(makesDeathSaves({type, dyingMode, companion, playerControlled: true}), true);
  assert.equal(makesDeathSaves({type, dyingMode: "dies", companion, playerControlled: true}), false, "unless the GM sets it to die");
});

test("a Player's companion dropped to 0 falls Unconscious instead of dying", async () => {
  const wolf = creature({type: "npc", health: 5});
  Object.assign(wolf, {hasPlayerOwner: true});
  wolf.system.companion = {kind: "companion", controllers: ["Actor.ranger"]};
  const dying = dyingRules();
  await dying.afterPlans(wolf, [damage(5, 8)]);
  assert.deepEqual(wolf.effects.map(effect => effect.system.type), ["unconscious"]);
});

test("a turn-end stopping rule (a Hydra's regrowth): the Fire it took counts through its turn start and ends at its turn end", async () => {
  const dying = dyingRules();
  const hydra = creature({type: "npc", health: 100});
  const rule = event => ({system: {active: true, ruleElements: [{type: "Trigger", data: {event, stoppedBy: ["fire"]}}]}});
  hydra.items = [rule("turn.ended")];
  hydra.update = async function (data) {
    for ( const [path, value] of Object.entries(data) ) if ( path.startsWith("flags.wildpath.damageTaken.") ) this.flags.wildpath = {
      ...this.flags.wildpath, damageTaken: {...this.flags.wildpath?.damageTaken, [path.split(".").pop()]: value}};
  };
  await dying.afterPlans(hydra, [{type: "durabilityDamage", plan: {...damage(100, 5, 184), metadata: {damageResult: {byDamageType: {fire: 5}}}}}]);
  assert.deepEqual(hydra.flags.wildpath.damageTaken, {fire: true});
  await dying.onTurnStart({combatant: {actor: hydra}});
  assert.deepEqual(hydra.flags.wildpath.damageTaken, {fire: true}, "Fire taken before its turn still counts at its turn end");
  await dying.onTurnEnd({combatant: {actor: hydra}});
  assert.equal(hydra.flags.wildpath.damageTaken, undefined, "and ends there");
  // A turn-start one's record is not cleared at the turn end.
  hydra.items = [rule("turn.started")];
  hydra.flags.wildpath = {damageTaken: {fire: true}};
  await dying.onTurnEnd({combatant: {actor: hydra}});
  assert.deepEqual(hydra.flags.wildpath.damageTaken, {fire: true});
});

test("Regeneration: a Troll at 0 lies Unconscious until its turn, Fire stops it, and it dies only if it does not regenerate", async () => {
  const dying = dyingRules();
  const troll = creature({type: "npc", health: 6});
  troll.items = [{system: {active: true, ruleElements: [{type: "Trigger", data: {event: "turn.started", stoppedBy: ["acid", "fire"],
    deferDeath: true}}]}}];
  troll.update = async function (data) {
    this.calls.push(["update", data]);
    for ( const [path, value] of Object.entries(data) ) {
      if ( path.startsWith("flags.wildpath.damageTaken.") ) this.flags.wildpath = {...this.flags.wildpath,
        damageTaken: {...this.flags.wildpath?.damageTaken, [path.split(".").pop()]: value}};
      if ( path === "system.resources.health.value" ) this.system.resources.health.value = value;
    }
  };
  const burn = (from, amount, byDamageType) => ({type: "durabilityDamage", plan: {...damage(from, amount, 84),
    metadata: {damageResult: {byDamageType}}}});
  await dying.afterPlans(troll, [burn(6, 8, {fire: 5, slashing: 3})]);
  assert.deepEqual(troll.effects.map(effect => effect.system.type), ["unconscious"], "not dead at 0");
  assert.deepEqual(troll.flags.wildpath.damageTaken, {fire: true}, "the Fire is recorded; the Slashing stops nothing");
  troll.system.resources.health.value = 0;
  await dying.onTurnStart({combatant: {actor: troll}});
  assert.ok(troll.effects.some(effect => effect.system.type === "dead"), "it started its turn at 0 without regenerating");
  assert.equal(troll.flags.wildpath.damageTaken, undefined, "the record ends with the turn");

  const healed = creature({type: "npc", health: 10});
  healed.items = troll.items;
  await dying.onTurnStart({combatant: {actor: healed}});
  assert.equal(healed.effects.length, 0, "it regenerated");
});

test("a companion lying at 0 that no Player controls any more dies as its turn starts (a released swayed swarm)", async () => {
  const dying = dyingRules();
  const swarm = creature({type: "npc", health: 0, conditions: ["unconscious"]});
  swarm.system.companion = {kind: "companion", controllers: []};
  await dying.onTurnStart({combatant: {actor: swarm}});
  assert.ok(swarm.effects.some(effect => effect.system.type === "dead"), "released, it no longer makes death saves");
  const knockedOut = creature({type: "npc", health: 3, conditions: ["unconscious"]});
  await dying.onTurnStart({combatant: {actor: knockedOut}});
  assert.ok(!knockedOut.effects.some(effect => effect.system.type === "dead"), "one Unconscious above 0 is left alone");
});

test("2024 stability: the third success resets the failures, and damage while stable starts the death saves over", () => {
  assert.deepEqual(deathSaveResult({natural: 12, total: 12, deathSaves: {successes: 2, failures: 2}}),
    {deathSaves: {successes: 3, failures: 0}});
  assert.deepEqual(dyingAfterChange({change: damage(0, 2), deathSaves: {successes: 3, failures: 0}}),
    {deathSaves: {successes: 0, failures: 1}});
  assert.deepEqual(dyingAfterChange({change: damage(0, 2), critical: true, deathSaves: {successes: 3, failures: 0}}),
    {deathSaves: {successes: 0, failures: 2}});
});

test("the common Stabilize makes its dying target stable on a success, and changes nothing on a failure", async () => {
  const dying = dyingRules();
  const hero = creature({health: 0, saves: {successes: 1, failures: 2}});
  const actionDefinition = commonAction({uuid: "Actor.medic"}, "stabilize", {target: hero}).system.definition;
  const used = success => dying.afterResolution({options: {targetActors: {"token:hero": hero}}, state: {actionDefinition, mutationPlans: [],
    results: {checkResolution: {success}, actionResult: {context: {targets: [{actorRef: "Actor.hero", tokenId: "hero"}]}}}}});
  await used(false);
  assert.deepEqual(hero.system.deathSaves, {successes: 1, failures: 2});
  await used(true);
  assert.deepEqual(hero.system.deathSaves, {successes: 3, failures: 0});
  assert.equal(commonAction({uuid: "Actor.medic"}, "stabilize", {target: hero}), null, "stable now: no longer offered");
});

test("a stabilize Action makes a dying target stable, unless its check failed; the living and the dead are left alone", async () => {
  const dying = dyingRules();
  const hero = creature({health: 0, saves: {successes: 1, failures: 2}});
  const standing = creature({health: 6});
  const target = token => ({actorRef: `Actor.${token}`, tokenId: token});
  const event = (checkResolution, tokens=["hero"]) => ({options: {targetActors: {"token:hero": hero, "token:standing": standing}},
    state: {actionDefinition: {stabilize: true}, mutationPlans: [], results: {...(checkResolution ? {checkResolution} : {}),
      actionResult: {context: {targets: tokens.map(target)}}}}});
  await dying.afterResolution(event({success: false}));
  assert.deepEqual(hero.system.deathSaves, {successes: 1, failures: 2}, "a failed check stabilizes no one");
  await dying.afterResolution(event({success: true}, ["hero", "standing"]));
  assert.deepEqual(hero.system.deathSaves, {successes: 3, failures: 0});
  assert.equal(standing.calls.length, 0, "a creature above 0 health is not touched");
});

test("2024: a stable creature regains 1 health after 1d4 hours; world time and rests both count", async () => {
  assert.equal(stableRecovered({worldTime: 100, hours: 2}, 100 + 7199), false);
  assert.equal(stableRecovered({worldTime: 100, hours: 2}, 100 + 7200), true);
  assert.equal(stableRecovered({worldTime: 100, hours: 2, restHours: 1}, 100 + 3600), true, "a short rest's hour counts");
  assert.equal(stableRecovered(null, 1e9), false);

  const game = {user: {id: "gm"}, users: {activeGM: {id: "gm"}}, combats: [], time: {worldTime: 1000}, actors: [], scenes: []};
  const dying = createFoundryDying({game, coordinator: {}, resolveAction: async () => ({ok: false}), rollHours: async () => 2});
  const hero = creature({health: 0, saves: {successes: 1, failures: 1}, conditions: ["unconscious"]});
  game.actors.push(hero);
  const stabilize = {options: {targetActors: {"token:hero": hero}}, state: {actionDefinition: {stabilize: true}, mutationPlans: [],
    results: {actionResult: {context: {targets: [{actorRef: "Actor.hero", tokenId: "hero"}]}}}}};
  await dying.afterResolution(stabilize);
  assert.deepEqual(hero.flags.wildpath.stableSince, {worldTime: 1000, hours: 2}, "becoming stable starts the 1d4-hour wait");

  await dying.onWorldTime(1000 + 3600);
  assert.equal(hero.system.resources.health.value, 0, "one hour is not enough");
  await dying.onWorldTime(1000 + 7200);
  assert.equal(hero.system.resources.health.value, 1, "after the rolled hours it regains 1 health");
  assert.deepEqual(hero.effects.map(effect => effect.system.type), [], "and wakes");
  assert.deepEqual(hero.system.deathSaves, {successes: 0, failures: 0});
  assert.equal(hero.flags.wildpath.stableSince, undefined, "and stops waiting");

  // A table that does not advance world time: a long rest's 8 hours count.
  const resting = creature({health: 0, saves: {successes: 3, failures: 0}, conditions: ["unconscious"]});
  resting.flags.wildpath = {stableSince: {worldTime: 1000, hours: 4}};
  assert.equal(await dying.restHours(resting, 1), false);
  assert.equal(await dying.restHours(resting, 8), true);
  assert.equal(resting.system.resources.health.value, 1);

  // Damage while stable starts the death saves over, and the wait with them.
  const hurt = creature({health: 0, saves: {successes: 3, failures: 0}});
  hurt.flags.wildpath = {stableSince: {worldTime: 1000, hours: 1}};
  const target = {actorRef: "Actor.hero", tokenId: "hero-token"};
  await dying.afterResolution({options: {targetActors: {"token:hero-token": hurt}}, state: {mutationPlans: [{type: "durabilityDamage",
    target, plan: damage(0, 2)}], results: {}}});
  assert.deepEqual(hurt.system.deathSaves, {successes: 0, failures: 1});
  assert.equal(hurt.flags.wildpath.stableSince, undefined);
});

test("drop to 0 outside an Action (a condition's damage): Relentless Endurance keeps 1 HP and pays; without a use the dying rules run", async () => {
  const dying = dyingRules();
  const orc = creature({health: 2});
  orc.items = [{name: "Relentless Endurance", system: {active: true, ruleElements: [{type: "Trigger",
    data: {kind: "zero-hp", event: "health.zero", zeroHp: {mode: "set", hitPoints: 1, pool: "relentless-endurance"}}}]}}];
  orc.system.pools = [{id: "relentless-endurance", value: 1, max: 1}];
  orc.toObject = function () { return {system: structuredClone(this.system)}; };
  const bleed = {type: "durabilityDamage", plan: {...damage(2, 3), metadata: {damageType: "necrotic"}}};
  orc.system.resources.health.value = 0;
  // The pool its use spent raises pool.changed on it (B23), keyed by the rescue.
  const previous = globalThis.game;
  const raised = [];
  globalThis.game = {wildpath: {automation: {raisePoolChanges: async options => { raised.push(options); return []; }}}};
  try {
    await dying.afterPlans(orc, [bleed], {rescue: true});
  } finally {
    globalThis.game = previous;
  }
  assert.equal(orc.system.resources.health.value, 1, "kept at 1 HP");
  assert.deepEqual(orc.effects, [], "not Unconscious");
  assert.ok(orc.calls.some(([kind, data]) => (kind === "update") && JSON.stringify(data).includes("pools")), `its use is paid: ${JSON.stringify(orc.calls)}`);
  assert.deepEqual(raised.map(({actor, key, plans}) => [actor, key, plans[0].payments.map(entry => [entry.resourceId, entry.from, entry.to])]),
    [[orc, `zero-hp:${orc.uuid}:1`, [["relentless-endurance", 1, 0]]]]);
  orc.system.pools = [{id: "relentless-endurance", value: 0, max: 1}];
  orc.system.resources.health.value = 0;
  await dying.afterPlans(orc, [bleed], {rescue: true});
  assert.deepEqual(orc.effects.map(effect => effect.system.type), ["unconscious"], "no use left: it drops");
});

test("massive damage outside an Action: Relentless Endurance does not answer it, Death Ward keeps 1 Hit Point and ends", async t => {
  const dying = dyingRules();
  const hit = async warded => {
    const mage = creature();
    const rules = zeroHp => ({active: true, ruleElements: [{type: "Trigger", data: {kind: "zero-hp", event: "health.zero", zeroHp}}]});
    mage.items = [{name: "Relentless Endurance", system: rules({mode: "set", hitPoints: 1, pool: "relentless-endurance"})}];
    mage.system.pools = [{id: "relentless-endurance", value: 1, max: 1}];
    mage.toObject = function () { return {system: structuredClone(this.system)}; };
    const ward = {uuid: "Actor.hero.ActiveEffect.ward", name: "Death Ward", system: rules({mode: "set", hitPoints: 1, instantDeath: true}),
      async delete() { mage.effects = mage.effects.filter(effect => effect !== ward); }};
    if ( warded ) mage.effects.push(ward);
    setGlobals(t, {fromUuid: async uuid => ((uuid === ward.uuid) ? ward : null)});
    const died = await dying.afterPlans(mage, [damage(4, 17, 6)], {rescue: true});
    return [died, mage.system.resources.health.value, mage.effects.map(effect => effect.system.type ?? effect.name), mage.system.pools[0].value];
  };
  assert.deepEqual(await hit(true), [false, 1, [], 1], "kept at 1, the ward gone, the other use not spent");
  assert.deepEqual((await hit(false)).filter((_, index) => index !== 2), [true, 0, 1], "massive damage kills");
});

test("an Action's drop to 0 that only its commit's rebase made (zeroHpUnchecked) gets its rescue; a planned drop does not", async () => {
  const dying = dyingRules();
  const resolved = async (zeroHpUnchecked, {notOn=[], critical=false, actionDefinition, dropVerdict}={}) => {
    const orc = creature({type: "npc", health: 0});
    orc.items = [{name: "Relentless Endurance", system: {active: true, ruleElements: [{type: "Trigger",
      data: {kind: "zero-hp", event: "health.zero", zeroHp: {mode: "set", hitPoints: 1, pool: "relentless-endurance", notOn}}}]}}];
    orc.system.pools = [{id: "relentless-endurance", value: 1, max: 1}];
    orc.toObject = function () { return {system: structuredClone(this.system)}; };
    const target = {actorRef: "Actor.hero", tokenId: "orc-token"};
    const results = critical ? {attackResolution: {hits: [{outcome: "criticalHit", target}]}} : {};
    await dying.afterResolution({options: {targetActors: {"token:orc-token": orc}}, state: {actionDefinition, mutationPlans: [{type: "durabilityDamage",
      target, plan: {...damage(2, 3), ...(dropVerdict ? {metadata: {dropVerdict}} : {}), ...(zeroHpUnchecked ? {zeroHpUnchecked} : {})}}], results}});
    return orc;
  };
  // A rule a critical hit bars (Undead Fortitude's notOn "critical") keeps it up on a plain hit only.
  assert.equal((await resolved(true, {notOn: ["critical"]})).system.resources.health.value, 1, "not a critical hit: kept");
  assert.equal((await resolved(true, {notOn: ["critical"], critical: true})).system.resources.health.value, 0,
    "a critical hit bars it");
  // A rule an outright kill bars (Relentless Endurance's notOn "killed") does not keep it up against Disintegrate,
  // nor spends its use; against ordinary damage it still does.
  const disintegrated = await resolved(true, {notOn: ["killed"], actionDefinition: {id: "action:test", killsAtZero: true}});
  assert.equal(disintegrated.system.resources.health.value, 0, "killed outright: not kept");
  assert.deepEqual(disintegrated.system.pools.map(pool => pool.value), [1], "its use not spent");
  assert.ok(disintegrated.effects.some(effect => effect.system.type === "dead"));
  assert.equal((await resolved(true, {notOn: ["killed"]})).system.resources.health.value, 1, "ordinary damage: kept");
  // Its dealer's rules count here too: nothing keeps it up (`no-last-stand`), or the damage leaves it at 1 (`leaves-one`).
  const of = orc => [orc.system.resources.health.value, orc.system.pools[0].value];
  assert.deepEqual(of(await resolved(true, {dropVerdict: {beats: [{}]}})), [0, 1], "beaten, its use not spent");
  assert.deepEqual(of(await resolved(true, {dropVerdict: {leavesOne: "Mercy"}})), [1, 1], "left at 1, its use not spent");
  const rescued = await resolved(true);
  assert.equal(rescued.system.resources.health.value, 1, "kept at 1 HP");
  assert.deepEqual(rescued.effects, []);
  const planned = await resolved(false);
  assert.equal(planned.system.resources.health.value, 0, "planning already checked it");
  assert.ok(planned.effects.some(effect => effect.system.type === "dead"), "an NPC at 0 dies");
});

test("a Death Ward answers one hit of an Action: a second ray that drops its creature again meets its other rule, or none", async t => {
  const second = async (amount, {kept=true, endurance=false}={}) => {
    const mage = creature();
    const rules = zeroHp => ({active: true, ruleElements: [{type: "Trigger", data: {kind: "zero-hp", event: "health.zero", zeroHp}}]});
    mage.items = endurance ? [{name: "Relentless Endurance", system: rules({mode: "set", hitPoints: 1, pool: "relentless-endurance"})}] : [];
    mage.system.pools = [{id: "relentless-endurance", value: 1, max: 1}];
    mage.toObject = function () { return {system: structuredClone(this.system)}; };
    // Still on it: endEffectsAfterAction ends a used one after this.
    const ward = {uuid: "Actor.hero.ActiveEffect.ward", name: "Death Ward", system: rules({mode: "set", hitPoints: 1, instantDeath: true}),
      async delete() { mage.effects = mage.effects.filter(effect => effect !== ward); }};
    mage.effects.push(ward);
    setGlobals(t, {fromUuid: async uuid => ((uuid === ward.uuid) ? ward : null)});
    const target = {actorRef: "Actor.hero", tokenId: "hero-token"};
    const killed = await dyingRules().afterResolution({options: {targetActors: {"token:hero-token": mage}}, state: {mutationPlans: [
      {type: "durabilityDamage", target, plan: {...damage(4, 8, 6), ...(kept ? {to: 1} : {})}},
      {type: "durabilityDamage", target, plan: {...damage(1, amount, 6), zeroHpUnchecked: true}}],
    results: {zeroHp: [{targetKey: "hero-token", name: "Death Ward", kept, effectUuid: ward.uuid}]}}});
    return [killed.length, mage.system.resources.health.value, mage.calls.some(call => JSON.stringify(call).includes("pools"))];
  };
  assert.deepEqual(await second(10), [1, 0, false], "9 left over against a maximum of 6 kills");
  assert.deepEqual(await second(3), [0, 0, false], "an ordinary drop: it falls");
  assert.deepEqual(await second(3, {endurance: true}), [0, 1, true], "its other rule keeps it up, for its use");
  assert.deepEqual(await second(10, {endurance: true}), [1, 0, false], "but not against massive damage");
  assert.deepEqual(await second(10, {kept: false}), [0, 1, false], "a ward that kept nothing up still answers");
});

test("damage.subjected: what a creature was dealt before its defenses, Immune or not, and the hit that made it Bloodied", async t => {
  const dispatched = [];
  setGlobals(t, {game: {wildpath: {automation: {dispatch: async (type, data) => dispatched.push([type, data.data])}}}});
  const dying = dyingRules();
  const hit = (from, dealt, took) => ({type: "durabilityDamage", plan: {...damage(from, Object.values(took).reduce((sum, n) => sum + n, 0), 68),
    metadata: {originalDamageResult: {byDamageType: dealt}, damageResult: {byDamageType: took}}}});
  const ooze = creature({type: "npc", health: 68});
  ooze.items = [{system: {active: true, ruleElements: [{type: "Trigger", data: {event: "damage.subjected"}}]}}];
  await dying.afterPlans(ooze, [hit(68, {slashing: 7}, {slashing: 0}), hit(40, {fire: 6}, {fire: 6}), hit(34, {fire: 6}, {fire: 6}), hit(28, {}, {})]);
  assert.deepEqual(dispatched, [
    ["damage.subjected", {damage: 7, damageByType: {slashing: 7}, becameBloodied: false}],
    ["damage.subjected", {damage: 6, damageByType: {fire: 6}, becameBloodied: true}],
    ["damage.subjected", {damage: 6, damageByType: {fire: 6}, becameBloodied: false}]], "nothing dealt says nothing");
  ooze.items[0].system.active = false;
  await dying.afterPlans(ooze, [hit(28, {slashing: 7}, {})]);
  assert.equal(dispatched.length, 3, "nor to one that listens no more");
});

test("a reaction's damage tells its target too: its Triggers and what stops its Regeneration", async t => {
  const dispatched = [];
  setGlobals(t, {game: {wildpath: {automation: {dispatch: async (type, data) => dispatched.push(type)}}}});
  const troll = creature({type: "npc", health: 60});
  troll.uuid = "Actor.troll";
  troll.items = [{system: {active: true, ruleElements: ["damage.taken", "damage.subjected"].map(event => ({type: "Trigger", data: {event}}))}}];
  const dying = dyingRules({fromUuid: uuid => ({[troll.uuid]: troll, "Scene.s.Token.t1": {uuid, actor: troll}})[uuid] ?? null});
  const plan = {...damage(60, 5, 60), metadata: {damageResult: {byDamageType: {fire: 5}}}};
  await dying.afterResolution({state: {id: "r", mutationPlans: [
    // As an Opportunity Attack names its target: by its Token alone.
    {type: "durabilityDamage", target: {id: "t1", uuid: "Scene.s.Token.t1", tokenId: "t1", actorId: "troll"}, plan},
    {type: "durabilityDamage", target: {actorRef: troll.uuid}, plan: {...plan, ok: false}}]}});
  assert.deepEqual(dispatched, ["damage.taken", "damage.subjected"]);
});

test("a reaction's damage and healing run the dying rules: a character falls Unconscious and wakes, a monster dies", async () => {
  const [hero, ogre] = [creature({health: 0}), creature({type: "npc", health: 0})];
  Object.assign(ogre, {uuid: "Actor.ogre", id: "ogre"});
  const dying = dyingRules({fromUuid: uuid => [hero, ogre].find(actor => actor.uuid === uuid) ?? null});
  const hits = [hero, ogre].map(actor => ({type: "durabilityDamage", target: {actorRef: actor.uuid}, plan: damage(5, 5, 20)}));
  assert.deepEqual(await dying.afterResolution({state: {mutationPlans: hits}}), ["Actor.ogre"]);
  assert.deepEqual([hero, ogre].map(actor => actor.effects.map(effect => effect.system.type)), [["unconscious"], ["dead"]]);
  hero.system.resources.health.value = 4;
  await dying.afterResolution({state: {mutationPlans: [{type: "durabilityHealing", target: {actorRef: hero.uuid},
    plan: {type: "healing", from: 0, to: 4, amount: 4, max: 20}}]}});
  assert.deepEqual(hero.effects, [], "healed by a reaction, it wakes");
});

test("damage from a failed save tells its Triggers so (`failed-save`), a success's half not", async t => {
  const tags = [];
  setGlobals(t, {game: {wildpath: {automation: {dispatch: async (type, data) => { tags.push(data.tags); }}}}});
  const wearer = creature({type: "npc", health: 90});
  wearer.items = [{system: {active: true, ruleElements: [{type: "Trigger", data: {event: "damage.taken"}}]}}];
  const target = {actorRef: wearer.uuid, tokenId: "helm"};
  const plan = {type: "durabilityDamage", target, plan: {...damage(90, 9, 93), metadata: {damageResult: {byDamageType: {fire: 9}}}}};
  const dying = dyingRules();
  for ( const saveResolution of [{failures: [{target}]}, {successes: [{target}], failures: []}, null] ) {
    await dying.afterResolution({options: {targetActors: {"token:helm": wearer}}, state: {actionDefinition: {tags: ["spell"]}, mutationPlans: [plan], results: {saveResolution}}});
  }
  assert.deepEqual(tags, [["spell", "failed-save"], ["spell"], ["spell"]]);
});

test("a creature with a damage.taken trigger (Aversion to Fire) is dispatched what it took, by type; others are not", async t => {
  const dispatched = [];
  const tokens = [];
  const tags = [];
  setGlobals(t, {game: {wildpath: {automation: {dispatch: async (type, data) => { dispatched.push([type, data.data]); tokens.push(data.token); tags.push(data.tags); }}}}});
  const dying = dyingRules();
  const hit = byDamageType => ({type: "durabilityDamage", plan: {...damage(90, 9, 93), metadata: {damageResult: {byDamageType}}}});
  const golem = creature({type: "npc", health: 90});
  golem.items = [{system: {active: true, ruleElements: [{type: "Trigger", data: {event: "damage.taken"}}]}}];
  const vault = {id: "golem-token", parent: {id: "vault"}};
  Object.assign(golem, {getActiveTokens: () => [], getDependentTokens: () => [vault]});
  await dying.afterPlans(golem, [hit({fire: 6, slashing: 3, cold: 0})]);
  assert.deepEqual(dispatched, [["damage.taken", {damageTaken: {fire: true, slashing: true}, damage: 9, damageByType: {fire: 6, slashing: 3}, damageThisTurn: 9, damageBeforeThisTurn: 0}]]);
  assert.equal(tokens[0], vault, "at its own Token, on a Scene the GM is not viewing");
  await dying.afterPlans(golem, [hit({fire: 6})], {definition: {tags: ["shared-damage"]}});
  assert.deepEqual(tags, [undefined, ["shared-damage"]], "with the tags of the Action that dealt it (a bond passes nothing on twice)");
  dispatched.pop();
  const ogre = creature({type: "npc", health: 90});
  ogre.items = [];
  await dying.afterPlans(ogre, [hit({fire: 6})]);
  assert.equal(dispatched.length, 1, "no trigger, no dispatch");
  // Dominate Person: an effect whose save its creature repeats as it takes damage listens too; a disabled one does not.
  const dominated = onDamage => ({flags: {wildpath: {conditionEffect: {metadata: {repeatSave: {onDamage, ability: "wits", dc: 15}}}}}});
  ogre.effects = [{...dominated(true), disabled: true}, dominated(false)];
  await dying.afterPlans(ogre, [hit({fire: 6})]);
  assert.equal(dispatched.length, 1, "nothing repeats on damage");
  ogre.effects = [dominated(true)];
  await dying.afterPlans(ogre, [hit({fire: 6})]);
  assert.deepEqual(dispatched.at(-1), ["damage.taken", {damageTaken: {fire: true}, damage: 6, damageByType: {fire: 6}, damageThisTurn: 6, damageBeforeThisTurn: 0}]);
  // An effect carrying its own damage.taken Trigger (Oil's burning) listens too; a disabled one does not.
  const oiled = {system: {ruleElements: [{type: "Trigger", data: {event: "damage.taken", endsEffect: true}}]}};
  const heard = dispatched.length;
  ogre.effects = [{...oiled, disabled: true}];
  await dying.afterPlans(ogre, [hit({fire: 4})]);
  assert.equal(dispatched.length, heard, "a disabled effect's Trigger is not heard");
  ogre.effects = [oiled];
  await dying.afterPlans(ogre, [hit({fire: 4})]);
  assert.deepEqual(dispatched.at(-1), ["damage.taken", {damageTaken: {fire: true}, damage: 4, damageByType: {fire: 4}, damageThisTurn: 4, damageBeforeThisTurn: 0}]);
  // A drop to 0 its zero-HP rule keeps it up from (Relentless Endurance) still took the damage.
  const orc = creature({type: "npc", health: 0});
  orc.items = [{system: {active: true, ruleElements: [{type: "Trigger", data: {event: "damage.taken"}}]}},
    {name: "Relentless Endurance", system: {active: true, ruleElements: [{type: "Trigger",
      data: {kind: "zero-hp", event: "health.zero", zeroHp: {mode: "set", hitPoints: 1, pool: "relentless-endurance"}}}]}}];
  orc.system.pools = [{id: "relentless-endurance", value: 1, max: 1}];
  orc.toObject = function () { return {system: structuredClone(this.system)}; };
  await dying.afterPlans(orc, [{type: "durabilityDamage", plan: {...damage(2, 3), metadata: {damageResult: {byDamageType: {cold: 3}}}}}],
    {rescue: true});
  assert.equal(orc.system.resources.health.value, 1, "kept at 1 HP");
  assert.deepEqual(dispatched.at(-1), ["damage.taken", {damageTaken: {cold: true}, damage: 3, damageByType: {cold: 3}, damageThisTurn: 3, damageBeforeThisTurn: 0}]);
});

test("damage.taken carries the damage its creature took this combat turn, and a threshold predicate answers only the hit reaching it", async t => {
  const dispatched = [];
  setGlobals(t, {game: {wildpath: {automation: {dispatch: async (type, data) => { dispatched.push([data.actor.uuid, data.data]); }}}}});
  const game = {user: {id: "gm"}, users: {activeGM: {id: "gm"}}, combats: [], combat: {started: true, id: "fight", round: 1, turn: 0}};
  const dying = createFoundryDying({game, coordinator: {}, resolveAction: async () => ({ok: false})});
  const hit = byDamageType => ({type: "durabilityDamage", plan: {...damage(90, 9, 93), metadata: {damageResult: {byDamageType}}}});
  const bearer = (uuid) => Object.assign(creature({type: "npc", health: 90}), {uuid, getActiveTokens: () => [], getDependentTokens: () => [],
    items: [{system: {active: true, ruleElements: [{type: "Trigger", data: {event: "damage.taken"}}]}}]});
  const sliver = bearer("Actor.sliver");
  const other = bearer("Actor.other");
  await dying.afterPlans(sliver, [hit({fire: 8, slashing: 4})]);
  await dying.afterPlans(other, [hit({cold: 15})]);
  await dying.afterPlans(sliver, [hit({piercing: 10})]);
  await dying.afterPlans(sliver, [hit({piercing: 5})]);
  game.combat.turn = 1;
  await dying.afterPlans(sliver, [hit({acid: 7})]);
  const totals = dispatched.map(([uuid, data]) => [uuid, data.damageBeforeThisTurn, data.damageThisTurn]);
  assert.deepEqual(totals, [["Actor.sliver", 0, 12], ["Actor.other", 0, 15], ["Actor.sliver", 12, 22], ["Actor.sliver", 22, 27],
    ["Actor.sliver", 0, 7]], "each creature's own running total, started over on a new turn");
  // The converter's threshold predicate (20 or more in one turn) holds on the second hit alone.
  const crossed = {all: [{atLeast: {path: "event.data.damageThisTurn", value: 20}},
    {not: {atLeast: {path: "event.data.damageBeforeThisTurn", value: 20}}}]};
  assert.deepEqual(dispatched.filter(([uuid]) => uuid === "Actor.sliver")
    .map(([, data]) => evaluatePredicate(crossed, {event: {data}}).ok), [false, true, false, false]);
  // Outside combat each hit stands alone.
  game.combat = null;
  await dying.afterPlans(sliver, [hit({fire: 9})]);
  await dying.afterPlans(sliver, [hit({fire: 9})]);
  assert.deepEqual(dispatched.slice(-2).map(([, data]) => [data.damageBeforeThisTurn, data.damageThisTurn]), [[0, 9], [0, 9]]);
});

/**
 * A dead creature placed on a Scene with a Token that leaves at its death, one that stays and a summon's that leaves,
 * and a creature holding effects it and another gave. `calls` records what is removed, in order.
 */
function settling({gm="gm", type="npc", health=0, conditions=[], coordinator={}, resolveAction=async () => ({ok: false}),
  trappedEnds="sourceDies", i18n}={}) {
  const calls = [];
  const dead = creature({type, health, conditions});
  const scene = {id: "scene", tokens: []};
  const token = (id, wildpath) => ({id, uuid: `Scene.scene.Token.${id}`, parent: scene, actor: dead, flags: {wildpath}});
  scene.tokens.push(token("leaving", {leavesAtDeath: true}), token("staying", {}),
    token("summoned", {leavesAtDeath: true, summon: {casterUuid: "Actor.wizard"}}));
  dead.getDependentTokens = () => scene.tokens;
  const effect = (id, sourceRef, metadata={}) => ({id, flags: {wildpath: {conditionEffect: {sourceRef, metadata}}}});
  const prisoner = {uuid: "Actor.prisoner", id: "prisoner", async deleteEmbeddedDocuments(type, ids) { calls.push([type, ...ids]); },
    effects: [effect("trapped", "Actor.hero", {endsWhen: trappedEnds, returns: "source"}), effect("lasting", "Actor.hero"),
      effect("cursed", "Actor.hag", {endsWhen: "sourceDies"})]};
  const dying = createFoundryDying({game: {i18n, user: {id: gm}, users: {activeGM: {id: "gm"}}, combats: [],
    actors: [dead, prisoner], scenes: [scene]}, coordinator, resolveAction,
    fromUuid: uuid => (uuid === dead.uuid ? dead : null), removeTokens: async (from, ids) => { calls.push(["remove", from.id, ...ids]); },
    endWithSource: async actor => { calls.push(["areas", actor.uuid]); }});
  return {calls, dead, dying};
}
const SETTLED = [["areas", "Actor.hero"], ["ActiveEffect", "trapped"], ["remove", "scene", "leaving"], ["remove", "scene", "summoned"]];

test("a death settles: its areas end first, then the effects it gave that end with it, then its Tokens that leave", async () => {
  const {calls, dying} = settling();
  await dying.settleDeaths(["Actor.hero", "Actor.hero", "Actor.gone"]);
  assert.deepEqual(calls, SETTLED, "once each; another giver's sourceDies effect, an effect without the key and an "
    + "unflagged Token stay; a summon's Token and any other leave through removeTokens");
  const player = settling({gm: "player"});
  await player.dying.settleDeaths(["Actor.hero"]);
  assert.deepEqual(player.calls, [], "only the active GM");
  // Its ending written in a list (effectEndings) ends it the same.
  const listed = settling({trappedEnds: ["leavesArea", {when: "sourceDies"}]});
  await listed.dying.settleDeaths(["Actor.hero"]);
  assert.deepEqual(listed.calls, SETTLED);
});

test("a broken object that still holds gear stays to be searched; an empty one leaves", async () => {
  const broken = async (type, ...items) => {
    const {calls, dead, dying} = settling();
    dead.system.details = {type};
    dead.items = [{type: "feature", system: {active: true}}, ...items];
    await dying.settleDeaths(["Actor.hero"]);
    return calls.filter(([kind]) => kind === "remove").length;
  };
  const potion = {type: "gear", system: {quantity: 1}};
  assert.deepEqual([await broken("object", potion), await broken("object"), await broken("construct", potion)], [0, 2, 2],
    "a chest with a potion, an empty door, a Simulacrum with gear");
});

test("one a reaction killed keeps its leaving Tokens while the Action it answers still runs on it", async () => {
  const [stays, goes] = [SETTLED.slice(0, 2), SETTLED.slice(2)];
  const hit = settling({conditions: ["dead"]});
  await hit.dying.settleDeaths(["Actor.hero"], {source: {tokenId: "foe"}, targets: [{tokenId: "leaving"}]});
  assert.deepEqual(hit.calls, stays);
  await hit.dying.settleDeaths([], {source: {tokenId: "other"}});
  assert.deepEqual(hit.calls, stays, "another reaction's follow-ups leave them too");
  await hit.dying.settleDeaths([]);
  assert.deepEqual(hit.calls.slice(2).filter(([kind]) => kind === "remove"), goes, "gone as that Action completes");
  const bystander = settling();
  await bystander.dying.settleDeaths(["Actor.hero"], {source: {tokenId: "foe"}, targets: [{tokenId: "other"}]});
  assert.deepEqual(bystander.calls, SETTLED, "one the event does not name: at once");
});

test("a fatal Strength drain kills as its Action leaves the score at 0, not above it, nor another rule's 0", async () => {
  const drained = async (value, fatal=true) => {
    const hero = creature({health: 9});
    hero.system.abilities = {might: {value}};
    hero.getAbilityScoreChanges = () => [{ability: "might", mode: "add", value: -2, ...(fatal ? {fatal: true} : {})}];
    const killed = await dyingRules().afterResolution({options: {targetActors: {"token:hero-token": hero}},
      state: {mutationPlans: [{type: "conditionEffect", conditionId: null, target: {actorRef: "Actor.hero", tokenId: "hero-token"}}]}});
    return [killed, hero.effects.some(effect => effect.system.type === "dead")];
  };
  assert.deepEqual([await drained(0), await drained(1), await drained(0, false)], [[["Actor.hero"], true], [[], false], [[], false]]);
});

test("an Action's Exhaustion 6 dies among that Action's killed and settles with them, not from its effect hook mid-Action", async () => {
  const exhaustion = level => ({system: {type: "exhaustion", level}, parent: null});
  const byAction = {wildpath: {byAction: true}};
  const plan = {type: "conditionEffect", conditionId: "exhaustion", levels: 1, target: {actorRef: "Actor.hero", tokenId: "hero-token"}};
  const event = hero => ({options: {targetActors: {"token:hero-token": hero}}, state: {mutationPlans: [plan]}});

  const action = settling({type: "character", health: 9});
  const effect = {...exhaustion(6), parent: action.dead};
  action.dead.effects.push(effect);
  await action.dying.onEffectChanged(effect, byAction, "gm");
  assert.deepEqual([action.dead.system.deathSaves.failures, action.calls], [0, []], "its own Action's write waits for the Action");
  const killed = await action.dying.afterResolution(event(action.dead));
  assert.deepEqual(killed, ["Actor.hero"], "among the Action's killed (a summon.fromKilled Action reads them)");
  assert.equal(action.dead.system.deathSaves.failures, 3);
  assert.deepEqual(action.calls, [], "nothing settled before the Action's settleDeaths");
  await action.dying.settleDeaths(killed);
  assert.deepEqual(action.calls, SETTLED);

  // Another client's write (its own afterResolution runs there, not here), or no Action's: dies and settles at once.
  for ( const [options, userId] of [[byAction, "player"], [null, "gm"]] ) {
    const other = settling({type: "character", health: 9});
    await other.dying.onEffectChanged({...exhaustion(6), parent: other.dead}, options, userId);
    assert.deepEqual([other.dead.system.deathSaves.failures, other.calls], [3, SETTLED]);
  }

  // A reaction's (no afterResolution takes it) dies at the next settleDeaths, only while it still has Exhaustion 6.
  const reaction = settling({type: "character", health: 9});
  const reacted = {...exhaustion(6), parent: reaction.dead};
  reaction.dead.effects.push(reacted);
  await reaction.dying.onEffectChanged(reacted, byAction, "gm");
  await reaction.dying.settleDeaths([]);
  assert.deepEqual([reaction.dead.system.deathSaves.failures, reaction.calls], [3, SETTLED]);
  const undone = settling({type: "character", health: 9});
  await undone.dying.onEffectChanged({...exhaustion(6), parent: undone.dead}, byAction, "gm");
  await undone.dying.settleDeaths([]);
  assert.deepEqual([undone.dead.system.deathSaves.failures, undone.calls], [0, []], "rolled back: its Exhaustion is no longer 6");
});

test("the runtime passes an effect write's options and user to the dying rules on creation and update", () => {
  const runtime = readFileSync(new URL("../module/resolvers/foundry-multiplayer-runtime.mjs", import.meta.url), "utf8");
  assert.match(runtime, /"createActiveEffect", \(effect, options, userId\) => void dying\.onEffectChanged\(effect, options, userId\)/u);
  assert.match(runtime, /"updateActiveEffect", \(effect, _changed, options, userId\) => void dying\.onEffectChanged\(effect, options, userId\)/u);
});

test("the runtime wires a death's areas to the areas adapter", () => {
  const runtime = readFileSync(new URL("../module/resolvers/foundry-multiplayer-runtime.mjs", import.meta.url), "utf8");
  assert.match(runtime, /endWithSource: actor => areas\.endWithSource\(actor\)/u);
});

test("endAreas ends only a dead creature's lasting areas, on the active GM, for Combat to call before its turn.started steps", async () => {
  const {calls, dying} = settling();
  await dying.endAreas({uuid: "Actor.hero"});
  assert.deepEqual(calls, [["areas", "Actor.hero"]], "its effects and leaving Tokens wait for onTurnStart");
  const player = settling({gm: "player"});
  await player.dying.endAreas({uuid: "Actor.hero"});
  assert.deepEqual(player.calls, [], "only the active GM");
});

test("an Action's deaths settle when settleDeaths runs; a turn start's last, once its own steps are done", async () => {
  // An Action: its killed are returned, and nothing leaves until the runtime settles them at the end of afterCompleted.
  const action = settling({health: 5});
  const target = {actorRef: "Actor.hero", tokenId: "leaving"};
  const killed = await action.dying.afterResolution({options: {targetActors: {"token:leaving": action.dead}},
    state: {mutationPlans: [{type: "durabilityDamage", target, plan: damage(5, 8)}]}});
  assert.deepEqual(killed, ["Actor.hero"]);
  assert.deepEqual(action.calls, [], "nothing settled mid-Action");
  await action.dying.settleDeaths(killed);
  assert.deepEqual(action.calls, SETTLED);

  // A condition's damage at turn start: afterPlans settles nothing, as Combat's turn start goes on (its turn.started
  // Triggers, its areas), and onTurnStart, last, settles the death Combat passes it.
  const bled = settling({health: 5});
  assert.equal(await bled.dying.afterPlans(bled.dead, [damage(5, 8)]), true);
  assert.deepEqual(bled.calls, [], "the turn start still runs on its Token and Combatant");
  await bled.dying.onTurnStart({combatant: {actor: bled.dead}, died: true});
  assert.deepEqual(bled.calls, SETTLED);
  // A swarm dying as its turn starts, a third failed death save, Exhaustion 6.
  const swarm = settling({conditions: ["unconscious"]});
  await swarm.dying.onTurnStart({combatant: {actor: swarm.dead}});
  assert.deepEqual(swarm.calls, SETTLED);
  const failed = {status: "completed", results: {saveResolution: {results: [{roll: {die: 4, total: 4}}]}}};
  const saving = settling({type: "character", resolveAction: async () => ({ok: true}),
    coordinator: {resolveAuthorityAction: async ({onComplete}) => { onComplete({state: failed}); return {ok: true}; }}});
  saving.dead.system.deathSaves = {successes: 0, failures: 2};
  await saving.dying.onTurnStart({combatant: {actor: saving.dead}});
  assert.deepEqual(saving.calls, SETTLED, "its third failed death save");
  const exhausted = settling({type: "character", health: 9});
  await exhausted.dying.onEffectChanged({system: {type: "exhaustion", level: 6}, parent: exhausted.dead});
  assert.deepEqual(exhausted.calls, SETTLED);
  const hurt = settling({type: "character", health: 9});
  await hurt.dying.afterPlans(hurt.dead, [damage(9, 4)]);
  await hurt.dying.onTurnStart({combatant: {actor: hurt.dead}});
  assert.deepEqual(hurt.calls, [], "no death, nothing settled");
});

test("a third failed death save says in chat that its creature died, never naming a hidden one; a second one does not", async t => {
  restoreGlobals(t, "ChatMessage", "foundry");
  const told = [];
  globalThis.foundry = {utils: {escapeHTML: text => text.replaceAll("<", "&lt;")}};
  globalThis.ChatMessage = {getSpeaker: () => ({alias: "speaker"}), create: async data => { told.push([data.speaker.alias, data.content]); }};
  const i18n = {localize: key => key.split(".").at(-1), format: (key, {name}) => `${name} ${key.split(".").at(-1)}`};
  const fail = async (failures, token) => {
    const saving = settling({type: "character", i18n, resolveAction: async () => ({ok: true}), coordinator: {resolveAuthorityAction: async ({onComplete}) => {
      onComplete({state: {status: "completed", results: {saveResolution: {results: [{roll: {die: 4, total: 4}}]}}}});
      return {ok: true};
    }}});
    saving.dead.system.deathSaves = {successes: 0, failures};
    await saving.dying.onTurnStart({combatant: {actor: saving.dead, token: {id: "t", parent: {id: "scene"}, ...token}}});
    return told.splice(0);
  };
  assert.deepEqual(await fail(2, {name: "Orin <1>"}), [["speaker", "<p>Orin &lt;1> Died</p>"]]);
  assert.deepEqual(await fail(2, {name: "Lurker", hidden: true}), [["Someone", "<p>Someone Died</p>"]]);
  assert.deepEqual(await fail(1, {name: "Orin"}), []);
});

test("a death save's floored natural 1 (Trance of Order: counted as 10) is a success, not two failures", async () => {
  const rolled = roll => ({status: "completed", results: {saveResolution: {results: [{roll}]}}});
  const save = roll => {
    const saving = settling({type: "character", resolveAction: async () => ({ok: true}),
      coordinator: {resolveAuthorityAction: async ({onComplete}) => { onComplete({state: rolled(roll)}); return {ok: true}; }}});
    saving.dead.system.deathSaves = {successes: 0, failures: 2};
    return saving;
  };
  const floored = save({die: 1, total: 10, naturalMinimum: 10});
  const consequence = await floored.dying.onTurnStart({combatant: {actor: floored.dead}});
  assert.deepEqual([consequence?.deathSaves, floored.calls], [{successes: 1, failures: 2}, []]);
  const plain = save({die: 1, total: 10});
  await plain.dying.onTurnStart({combatant: {actor: plain.dead}});
  assert.deepEqual(plain.calls, SETTLED, "without the floor its natural 1 is still two failures");
});

test("Defy Death: a death save's 18 counts as a 20 for a creature with that critical range, not for another", async () => {
  const saved = async outcomes => {
    const roll = {die: 18, total: 18};
    const saving = settling({type: "character", resolveAction: async () => ({ok: true}),
      coordinator: {resolveAuthorityAction: async ({onComplete}) => {
        onComplete({state: {status: "completed", results: {saveResolution: {results: [{roll}]}}}});
        return {ok: true};
      }}});
    saving.dead.system.deathSaves = {successes: 0, failures: 2};
    saving.dead.getRollOutcomes = domains => domains.includes("save.death") ? outcomes : [];
    return saving.dying.onTurnStart({combatant: {actor: saving.dead}});
  };
  assert.deepEqual(await saved([{outcome: "critical-range", threshold: 18}]), deathSaveResult({natural: 20, total: 20, deathSaves: {successes: 0, failures: 2}}));
  assert.deepEqual((await saved([]))?.deathSaves, {successes: 1, failures: 2});
});

test("a creature its Regeneration did not save settles after its turn start's last write to it, not before", async () => {
  const troll = settling();
  troll.dead.items = [{system: {active: true, ruleElements: [{type: "Trigger", data: {event: "turn.started", deferDeath: true}}]}}];
  troll.dead.flags.wildpath = {damageTaken: {fire: true}};
  const unset = troll.dead.unsetFlag;
  troll.dead.unsetFlag = async function (scope, key) { troll.calls.push(["unset", key]); return unset.call(this, scope, key); };
  await troll.dying.onTurnStart({combatant: {actor: troll.dead}});
  assert.ok(troll.dead.effects.some(effect => effect.system.type === "dead"));
  assert.deepEqual(troll.calls, [["unset", "damageTaken"], ...SETTLED], "its Token is not removed while the turn start still writes to it");
});

/**
 * A creature possessing a body (`transform.hitPoints: "form"`), at the body's 3 of 20. Its revert gives it its own 12
 * back and the body what is left, as WildPathActor#releaseForm does; `dispatched` records each event with the
 * creature's Hit Points as it is raised.
 */
function possessing({caster="npc", body="npc", health=3, hitPoints={own: {value: 12, temp: 0}, max: 20}, gone=false}={}) {
  const dispatched = [];
  const host = creature({type: body, health});
  Object.assign(host, {uuid: "Actor.body", id: "body"});
  const self = creature({type: caster, health});
  self.transformation = {policy: {formRef: host.uuid, ...(hitPoints ? {hitPoints} : {})}};
  self.revertTransformation = async function () {
    const left = this.system.resources.health.value;
    this.transformation = null;
    this.calls.push(["revert"]);
    if ( hitPoints ) await this.update({"system.resources.health.value": hitPoints.own.value});
    if ( hitPoints && !gone ) await host.update({"system.resources.health.value": left});
  };
  const areas = [];
  const dying = dyingRules({game: {actors: [self, host]}, fromUuid: uuid => ((uuid === host.uuid) && !gone ? host : null),
    endWithSource: async actor => { areas.push(actor.uuid); }});
  const game = {wildpath: {automation: {dispatch: async (type, {actor, data}) => {
    dispatched.push([type, actor.uuid, data, self.system.resources.health.value]);
  }}}};
  return {self, host, dying, areas, dispatched, game};
}
const types = actor => actor.effects.map(effect => effect.system.type);

test("a possessed NPC body dropped to 0 dies, its creature gets its own Hit Points back, then form.dropped runs (wave D B15)", async t => {
  const {self, host, dying, areas, dispatched, game} = possessing();
  setGlobals(t, {game});
  const target = {actorRef: "Actor.hero", tokenId: "hero-token"};
  // Two rays in one Action: the first drops the body, the second (planned at 0) was the body's too.
  const killed = await dying.afterResolution({options: {targetActors: {"token:hero-token": self}}, state: {mutationPlans: [
    {type: "durabilityDamage", target, plan: damage(3, 10)}, {type: "durabilityDamage", target, plan: damage(0, 4)}]}});
  assert.deepEqual(killed, ["Actor.body"], "the body, settled with the Action's killed; not its creature");
  assert.deepEqual(areas, [], "nothing settled mid-Action");
  assert.equal(self.system.resources.health.value, 12, "the 7 past 0 do not reach the creature");
  assert.deepEqual(self.system.deathSaves, {successes: 0, failures: 0}, "no death save, and an NPC creature does not die");
  assert.deepEqual(types(self), []);
  assert.deepEqual(self.calls.filter(call => call[0] === "revert").length, 1);
  assert.deepEqual([host.system.resources.health.value, host.system.deathSaves.failures], [0, 3]);
  assert.ok(types(host).includes("dead"));
  assert.deepEqual(dispatched, [["creature.downed", "Actor.body", undefined, 12], ["creature.died", "Actor.body", undefined, 12],
    ["form.dropped", "Actor.hero", {formRef: "Actor.body", died: true}, 12]], "once, after the creature is restored");
});

test("a form with a pool of its own (hitPoints fresh) dropped to 0 ends, and its stat block takes nothing", async t => {
  const {self, host, dying, dispatched, game} = possessing({hitPoints: {fresh: true, own: {value: 12, temp: 0}, max: 20}, gone: false});
  setGlobals(t, {game});
  host.update = async () => assert.fail("the stat block is not written to");
  self.revertTransformation = async function () { this.transformation = null; await this.update({"system.resources.health.value": 12}); };
  await dying.afterPlans(self, [damage(3, 10)], {rescue: true});
  assert.deepEqual([self.system.resources.health.value, types(self), types(host)], [12, [], []]);
  assert.deepEqual(dispatched, [["form.dropped", "Actor.hero", {formRef: "Actor.body", died: false}, 12]]);
});

test("a possessed body that makes death saves falls Unconscious (died: false); massive damage against the max it lent kills it", async t => {
  restoreGlobals(t, "game");
  const pc = possessing({body: "character"});
  globalThis.game = pc.game;
  assert.equal(await pc.dying.afterPlans(pc.self, [damage(3, 10)], {rescue: true}), false);
  assert.deepEqual(types(pc.host), ["unconscious"]);
  assert.deepEqual([pc.self.system.resources.health.value, types(pc.self)], [12, []]);
  assert.deepEqual(pc.dispatched, [["form.dropped", "Actor.hero", {formRef: "Actor.body", died: false}, 12]]);
  assert.deepEqual(pc.areas, [], "a living body settles nothing");

  const massive = possessing({body: "character"});
  globalThis.game = massive.game;
  await massive.dying.afterPlans(massive.self, [damage(3, 25)]);
  assert.ok(types(massive.host).includes("dead"), "22 past 0 against the body's maximum of 20");
  assert.deepEqual(massive.areas, ["Actor.body"], "a condition's damage at turn start: the body is no turn's creature and settles at once");
  assert.deepEqual(massive.dispatched.at(-1), ["form.dropped", "Actor.hero", {formRef: "Actor.body", died: true}, 12]);
});

test("a body that is gone still drops: its creature is restored and form.dropped runs with died false", async t => {
  const {self, dying, dispatched, game} = possessing({gone: true});
  setGlobals(t, {game});
  await dying.afterPlans(self, [damage(3, 5)]);
  assert.deepEqual([self.system.resources.health.value, types(self)], [12, []]);
  assert.deepEqual(dispatched, [["form.dropped", "Actor.hero", {formRef: "Actor.body", died: false}, 12]]);
});

test("form.dropped carries the form.distance measured before the revert trades the Tokens back (wave D B18)", async t => {
  const {self, dying, dispatched, game} = possessing();
  // As WildPathActor#formDistance: the possession's record is gone once it reverts.
  Object.defineProperty(self, "formDistance", {get() { return this.transformation ? 120 : null; }});
  setGlobals(t, {game});
  await dying.afterPlans(self, [damage(3, 5)]);
  assert.deepEqual(dispatched.at(-1), ["form.dropped", "Actor.hero", {formRef: "Actor.body", died: true, distance: 120}, 12],
    "Magic Jar's host-died save: dead also when more than 100 feet from the vessel");
});

test("a form without hitPoints (Polymorph) and a hit that leaves the body standing follow the creature's own rules", async () => {
  const polymorphed = possessing({caster: "character", hitPoints: null});
  await polymorphed.dying.afterPlans(polymorphed.self, [damage(3, 10)]);
  assert.deepEqual(types(polymorphed.self), ["unconscious"], "its own dying rule");
  assert.deepEqual(polymorphed.self.calls.filter(call => call[0] === "revert"), []);
  const standing = possessing();
  await standing.dying.afterPlans(standing.self, [damage(3, 2)]);
  assert.deepEqual(standing.self.calls.filter(call => call[0] === "revert"), [], "1 left: still ridden");
});

test("a regenerating body dropped by Fire records the Fire, so its put-off death is not regenerated away", async t => {
  const {self, host, dying, dispatched, game} = possessing();
  host.items = [{system: {active: true, ruleElements: [{type: "Trigger", data: {event: "turn.started", stoppedBy: ["acid", "fire"],
    deferDeath: true}}]}}];
  const update = host.update;
  host.update = async function (data) {
    for ( const [path, value] of Object.entries(data) ) {
      if ( path.startsWith("flags.wildpath.damageTaken.") ) this.flags.wildpath = {...this.flags.wildpath,
        damageTaken: {...this.flags.wildpath?.damageTaken, [path.split(".").pop()]: value}};
    }
    return update.call(this, data);
  };
  setGlobals(t, {game});
  self.system.resources.health.value = 0; // as the Action committed it
  await dying.afterPlans(self, [{type: "durabilityDamage", plan: {...damage(3, 8), metadata: {damageResult: {byDamageType: {fire: 8}}}}}]);
  assert.deepEqual(host.flags.wildpath?.damageTaken, {fire: true}, "the body's own Regeneration is stopped");
  assert.deepEqual(types(host), ["unconscious"], "it lies at 0 until its turn");
  assert.deepEqual(dispatched, [["form.dropped", "Actor.hero", {formRef: "Actor.body", died: false}, 12]]);
  await dying.onTurnStart({combatant: {actor: host}});
  assert.ok(types(host).includes("dead"), "its turn starts at 0 with the Fire recorded");
});

test("form.dropped says died when the body was killed earlier in the Action, and the body is not killed twice", async t => {
  const {self, host, dying, dispatched, game} = possessing();
  host.effects.push({system: {type: "dead"}});
  setGlobals(t, {game});
  const killed = [];
  await dying.afterPlans(self, [damage(3, 10)], {killed});
  assert.deepEqual(killed, [], "its own plan already counted it");
  assert.deepEqual(dispatched, [["form.dropped", "Actor.hero", {formRef: "Actor.body", died: true}, 12]]);
});

test("a smite that knocks out first leaves its creature knocked out by the rest of the hit", async () => {
  for ( const rules of ["2024", "2014"] ) {
    const bandit = creature({type: "npc", health: 0});
    let asked = 0;
    const dying = dyingRules({game: {settings: {get: () => rules}},
      resolveAction: async () => {
        asked += 1;
        bandit.effects.push({system: {type: "unconscious"}, flags: {wildpath: {conditionEffect: {originRef: "item:action:knocked-out"}}}});
        return {ok: false};
      }, logger: {warn() {}}, rollHours: async () => 2});
    const hit = plans => dying.afterResolution({options: {targetActors: {"token:t": bandit}}, state: {input: {context: {knockOut: true}},
      mutationPlans: plans.map(plan => ({type: "durabilityDamage", target: {actorRef: "Actor.hero", tokenId: "t"}, plan})), results: {}}});
    const left = (rules === "2024") ? 1 : 0;
    assert.deepEqual(await hit([damage(5, 8), damage(0, 4)]), [], `${rules}: two parts of one Action`);
    assert.deepEqual(await hit([damage(left, 6)]), [], `${rules}: the attack after its smite`);
    assert.deepEqual([bandit.system.resources.health.value, bandit.effects.map(effect => effect.system.type), asked],
      [left, ["unconscious"], left], rules);
    assert.equal((await hit([damage(left, 30)])).length, 1, `${rules}: massive damage`);
  }
});

test("world time leaves a creature V14 has not built yet alone unless it is stable", async () => {
  const hero = creature({health: 0, saves: {successes: 3, failures: 0}, conditions: ["unconscious"]});
  hero.flags.wildpath = {stableSince: {worldTime: 0, hours: 1}};
  const plain = {isLazyDelta: true, _source: {delta: null}, baseActor: {flags: {}}, get actor() { throw new Error("built"); }};
  const stable = {isLazyDelta: true, _source: {delta: {flags: hero.flags}}, baseActor: {flags: {}}, actor: hero};
  const game = {user: {id: "gm"}, users: {activeGM: {id: "gm"}}, combats: [], time: {worldTime: 0}, actors: [], scenes: [{tokens: [plain, stable]}]};
  await createFoundryDying({game, coordinator: {}, resolveAction: async () => ({ok: false})}).onWorldTime(3600);
  assert.equal(hero.system.resources.health.value, 1);
});

test("a Party Short Rest counts its hour once for a stable creature", async t => {
  // Only the globals needed to import the real Actor class.
  globalThis.Actor ??= class {};
  globalThis.foundry ??= {documents: {Combat: class {}, Combatant: class {}}, data: {fields: {}, ActiveEffectTypeDataModel: class {}}};
  const {default: WildPathActor} = await import("../module/documents/actor.mjs");
  const {restParty} = await import("../module/applications/party-rest.mjs");
  const game = {user: {id: "gm"}, users: {activeGM: {id: "gm"}}, combats: [], time: {worldTime: 1000}, scenes: []};
  const dying = createFoundryDying({game, coordinator: {}, resolveAction: async () => ({ok: false})});
  const hero = Object.assign(creature({health: 0, saves: {successes: 3, failures: 0}, conditions: ["unconscious"]}),
    {rest: WildPathActor.prototype.rest, forbidsActivity: () => false, restBenefits: () => false});
  hero.flags.wildpath = {stableSince: {worldTime: 1000, hours: 2}};
  game.actors = [hero];
  setGlobals(t, {game: {wildpath: {dying}}});
  const time = {advance: async seconds => dying.onWorldTime(game.time.worldTime += seconds)};
  await restParty("shortRest", {actors: [hero], time});
  assert.equal(hero.system.resources.health.value, 0, "one of its two hours has passed");
  await restParty("shortRest", {actors: [hero], time});
  assert.equal(hero.system.resources.health.value, 1);
});

test("a rest wakes a creature knocked out in 2024: its hour has passed, whatever the world time", async () => {
  const dying = dyingRules({game: {user: {id: "player"}, settings: {get: () => "2024"}}});
  for ( const hours of [1, 8] ) {
    const fighter = creature({health: 1});
    fighter.effects = [{id: "out", system: {type: "unconscious"}, flags: {wildpath: {conditionEffect: {originRef: "item:action:knocked-out"}}}},
      {id: "asleep", system: {type: "unconscious"}}];
    fighter.deleteEmbeddedDocuments = async (type, ids) => { fighter.effects = fighter.effects.filter(effect => !ids.includes(effect.id)); };
    await dying.restHours(fighter, hours);
    assert.deepEqual(fighter.effects.map(effect => effect.id), ["asleep"]);
  }
});

test("knocking out: 1 Hit Point and Unconscious in 2024, stable at 0 in 2014; massive damage and an outright kill still kill", async () => {
  const run = async ({rules="2024", knockOut=true, amount=8, definition={}, critical=false}={}) => {
    const bandit = creature({type: "npc", health: 0});
    const asked = [];
    const dying = dyingRules({game: {settings: {get: () => rules}}, resolveAction: async options => { asked.push(options); return {ok: false}; }, logger: {warn() {}}, rollHours: async () => 2});
    const target = {actorRef: "Actor.hero", tokenId: "t"};
    const killed = await dying.afterResolution({options: {targetActors: {"token:t": bandit}}, state: {actionDefinition: definition,
      input: {context: knockOut ? {knockOut: true} : {}}, mutationPlans: [{type: "durabilityDamage", target, plan: damage(5, amount)}],
      results: critical ? {attackResolution: {hits: [{outcome: "criticalHit", target}]}} : {}}});
    return {killed: killed.length, health: bandit.system.resources.health.value, conditions: bandit.effects.map(effect => effect.system.type),
      saves: bandit.system.deathSaves.successes, atZero: bandit.flags.wildpath?.stableSince?.atZero, asked};
  };
  const modern = await run();
  assert.deepEqual([modern.killed, modern.health, modern.conditions, modern.atZero], [0, 1, [], undefined]);
  assert.equal(modern.asked.length, 1, "its Unconscious is an Action of the authority's");
  assert.equal((await run({critical: true})).killed, 0, "a critical hit too");
  const legacy = await run({rules: "2014"});
  assert.deepEqual([legacy.killed, legacy.health, legacy.conditions, legacy.saves, legacy.atZero, legacy.asked.length],
    [0, 0, ["unconscious"], 3, true, 0]);
  for ( const rules of ["2024", "2014"] ) {
    assert.equal((await run({rules, amount: 25})).killed, 1, "massive damage");
    assert.equal((await run({rules, definition: {killsAtZero: true}})).killed, 1);
    assert.equal((await run({rules, knockOut: false})).killed, 1, "without the choice an NPC dies");
  }
  assert.equal((await run({definition: {stableAtZero: true}})).health, 0, "an Action that says so itself stays as written");
});

test("a creature that can't regain Hit Points stays down when healed, but wakes when its maximum brings it Hit Points (Aid)", async () => {
  const wakes = async metadata => {
    const hero = creature({health: 5, saves: {successes: 0, failures: 2}, conditions: ["unconscious"]});
    hero.system.resourceCaps = {healing: 0};
    await dyingRules().afterPlans(hero, [{type: "healing", from: 0, to: 5, max: 30, amount: 5, metadata}]);
    return [hero.effects.length, hero.system.deathSaves.failures];
  };
  assert.deepEqual([await wakes({}), await wakes({notHealing: true})], [[1, 2], [0, 0]]);
});

test("world settings: Exhaustion on dropping to 0 Hit Points, and what a death save must reach", async () => {
  const settings = values => ({settings: {get: (_scope, key) => values[key]}});
  const drop = async (values, more={}) => {
    const hero = Object.assign(creature({health: 5}), more);
    await dyingRules({game: settings(values)}).dropToZero(hero);
    return hero.calls.filter(([kind]) => kind === "condition").map(([, id]) => id);
  };
  assert.deepEqual(await drop({}), ["unconscious"]);
  assert.deepEqual(await drop({exhaustionAtZero: true}), ["unconscious", "exhaustion"]);
  assert.deepEqual(await drop({exhaustionAtZero: true}, {getConditionImmunities: () => ["exhaustion"]}), ["unconscious"]);

  const save = async (values, total) => {
    const hero = creature({health: 0, saves: {successes: 0, failures: 0}});
    let asked;
    const dying = dyingRules({game: settings(values), resolveAction: async () => ({ok: true}), coordinator: {resolveAuthorityAction: async options => {
      asked = JSON.stringify(options);
      options.onComplete({state: {status: "completed", results: {saveResolution: {results: [{roll: {die: total, total}}]}}}});
      return {ok: true};
    }}});
    return [(await dying.onTurnStart({combatant: {actor: hero}})).deathSaves, asked];
  };
  assert.deepEqual((await save({}, 12))[0], {successes: 1, failures: 0});
  assert.deepEqual((await save({deathSaveDC: 15}, 12))[0], {successes: 0, failures: 1});
  assert.deepEqual((await save({deathSaveDC: 15}, 15))[0], {successes: 1, failures: 0});
});
