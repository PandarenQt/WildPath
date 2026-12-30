import {test} from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {drawnThisTurn, recordAttackTurn, recordDrawnTurn, recordMagicTurn} from "../module/resolvers/foundry-multiplayer-runtime.mjs";
import {combatTurnKey, encounterTurnKey, requiresContext, tooLongForCombat, turnFacts} from "../module/helpers/combat.mjs";
import {evaluatePredicate} from "../module/helpers/predicates.mjs";

const game = {combat: {id: "combat-1", started: true, round: 2, turn: 0}};
const creature = () => {
  const actor = {flags: {wildpath: {}}, system: {}};
  actor.setFlag = async (scope, key, value) => { actor.flags[scope][key] = value; };
  return actor;
};
const cast = (capability, tags=["spell"]) => ({state: {configuration: {effectiveDefinition: {tags, costs: {allOf: [{capability, amount: 1}]}}}}});

test("a spell cast with the Action is this turn's Magic action; Boon of Dimensional Travel's Blink Steps needs it or an attack roll", async () => {
  const actor = creature();
  await recordMagicTurn({options: {actor}, ...cast("bonus-action")}, {game});
  assert.equal(requiresContext(actor, {game}).magicActionThisTurn, false, "a Bonus Action spell (or a Quickened one) is not");
  await recordMagicTurn({options: {actor}, ...cast("action", ["weapon"])}, {game});
  assert.equal(requiresContext(actor, {game}).magicActionThisTurn, false, "an Action that is no spell is not");
  await recordMagicTurn({options: {actor}, ...cast("action")}, {game});
  assert.equal(requiresContext(actor, {game}).magicActionThisTurn, true);
  assert.equal(requiresContext(actor, {game: {combat: {...game.combat, turn: 1}}}).magicActionThisTurn, false, "another turn");
  // Its statuses, for `hasCondition` (Expeditious Retreat's Bonus Action Dash).
  assert.equal(evaluatePredicate({hasCondition: "expeditious-retreat"}, requiresContext({...actor, statuses: new Set(["expeditious-retreat"])}, {game})).ok, true);
  assert.equal(evaluatePredicate({hasCondition: "expeditious-retreat"}, requiresContext(actor, {game})).ok, false);
  // Control Weather's Change Conditions only while its cast's marker lasts.
  const change = JSON.parse(fs.readFileSync("packs/_source/srd-items/control-weather-change-conditions-hd112v1ygy7jt000.json", "utf8")).system.definition;
  assert.deepEqual([true, false].map(marked => evaluatePredicate(change.requires,
    requiresContext(marked ? {...actor, statuses: new Set(["control-weather"])} : actor, {game})).ok), [true, false]);
  const boon = JSON.parse(fs.readFileSync("packs/_source/srd-items/boon-of-dimensional-travel-5nr432zyvqpw0000.json", "utf8")).system;
  assert.deepEqual([boon.definition.teleport, boon.ruleElements[0].data.recovery], [{distance: 30}, "turn"]);
  const allowed = context => evaluatePredicate(boon.definition.requires, context).ok;
  assert.deepEqual([allowed({attackedThisTurn: false, magicActionThisTurn: true}), allowed({attackedThisTurn: true, magicActionThisTurn: false}),
    allowed({attackedThisTurn: false, magicActionThisTurn: false})], [true, true, false]);
});

test("a noRepeat draw's options are its creature's record for the turn, by Action, merged in a turn and replaced on the next (Q25)", async () => {
  const actor = creature();
  const drew = (id, byTarget, draw={choiceId: "drawn", formula: "1d10", noRepeat: "turn"}) => ({options: {actor},
    state: {actionDefinition: {id, draw}, results: {drawResolution: {byTarget}}}});
  await recordDrawnTurn(drew("action:eye-rays", {all: ["charm-ray"]}), {game});
  await recordDrawnTurn(drew("action:eye-rays", {all: ["sleep-ray", "charm-ray"]}), {game});
  await recordDrawnTurn(drew("action:other", {"token-a": ["fear-ray"]}), {game});
  assert.deepEqual(drawnThisTurn(actor, "action:eye-rays", game), ["charm-ray", "sleep-ray"], "merged, once each");
  assert.deepEqual(drawnThisTurn(actor, "action:other", game), ["fear-ray"], "each Action its own");
  await recordDrawnTurn(drew("action:plain", {all: ["red"]}, {choiceId: "drawn", formula: "1d8"}), {game});
  assert.deepEqual(drawnThisTurn(actor, "action:plain", game), [], "a draw without noRepeat is not recorded");
  const next = {combat: {...game.combat, turn: 1}};
  assert.deepEqual(drawnThisTurn(actor, "action:eye-rays", next), [], "another turn reads nothing");
  await recordDrawnTurn(drew("action:eye-rays", {all: ["death-ray"]}), {game: next});
  assert.deepEqual(actor.flags.wildpath.drawnTurn, {turn: "combat-1:2:1", drawn: [["action:eye-rays", "death-ray"]]}, "replaced");
  const outside = creature();
  await recordDrawnTurn({...drew("action:eye-rays", {all: ["charm-ray"]}), options: {actor: outside}}, {game: {combat: null}});
  assert.deepEqual(outside.flags.wildpath, {}, "outside combat nothing is recorded (Q98 default)");
});

test("ownTurn: an Action requiring its creature's own turn is usable only on it in combat, any time outside it (wave E E4)", () => {
  const requires = {equals: {path: "ownTurn", value: true}};
  const caster = {uuid: "Actor.caster", flags: {}, system: {}};
  const goblin = {uuid: "Scene.s.Token.g.Actor.goblin", flags: {}, system: {}};
  const turnOf = (uuid, started=true) => ({combat: {...game.combat, started, combatant: {actor: {uuid}}}});
  const met = (actor, context) => evaluatePredicate(requires, requiresContext(actor, {game: context})).ok;
  assert.equal(requiresContext(caster, {game: turnOf("Actor.caster")}).ownTurn, true);
  assert.deepEqual([met(caster, turnOf("Actor.caster")), met(caster, turnOf(goblin.uuid)), met(goblin, turnOf(goblin.uuid))], [true, false, true],
    "its own turn, not another's; an unlinked Token's creature by its synthetic Actor");
  assert.deepEqual([met(caster, turnOf("Actor.caster", false)), met(caster, turnOf(goblin.uuid, false)), met(caster, {combat: null}),
    met(caster, {})], [true, true, true, true],
    "a combat not started, or none: any time is its turn, as for a Trigger's ownTurn (reaction-provider)");
  assert.equal(met(caster, turnOf(goblin.uuid)) || met({flags: {}, system: {}}, turnOf(undefined)), false,
    "in a started combat another's turn, or a creature without a uuid, is not its own");
  assert.equal(evaluatePredicate({not: requires}, requiresContext(caster, {game: {}})).ok, false, "{not: ownTurn} waits for a combat");
});

test("two fights at once: a creature's turn is its own fight's, whichever one the tracker shows", async () => {
  const [rogue, goblin, owl, bystander] = ["rogue", "goblin", "owl", "bystander"].map(id => Object.assign(creature(), {uuid: `Actor.${id}`}));
  owl.system = {companion: {controllers: ["Actor.rogue"]}};
  const entry = actor => ({actor, tokenId: actor.uuid});
  const own = {id: "own", started: true, round: 1, turn: 0, combatant: entry(rogue), combatants: [entry(rogue)]};
  const other = {id: "other", started: true, round: 3, turn: 1, combatant: entry(goblin), combatants: [entry(goblin)]};
  const combats = [other, own];
  const attack = {options: {actor: rogue}, state: {results: {attackResolution: {ok: true}}}};
  for ( const combat of [own, other, null] ) {
    const world = {combat, combats};
    own.turn = 0;
    rogue.flags.wildpath = {};
    const {ownTurn, firstTurn} = requiresContext(rogue, {game: world});
    assert.deepEqual([ownTurn, firstTurn, combatTurnKey(rogue, world), combatTurnKey(owl, world), combatTurnKey(goblin, world)],
      [true, true, "own:1:0", "own:1:0", "other:3:1"], `the tracker shows ${combat?.id ?? "none"}`);
    assert.equal(requiresContext(goblin, {game: world}).firstTurn, false, "round 3 of its own");
    assert.equal(tooLongForCombat({longUse: true}, rogue, world), true);
    await recordAttackTurn(attack, {game: world});
    // Whoever reads the record looks at another fight, or at none.
    for ( const viewed of [own, other, null] ) assert.equal(requiresContext(rogue, {game: {combat: viewed, combats}}).attackedThisTurn, true);
    own.turn = 1;
    assert.equal(requiresContext(rogue, {game: world}).attackedThisTurn, false, "its own fight's next turn");
  }
  own.combatant = entry(goblin);
  assert.equal(requiresContext(rogue, {game: {combat: null, combats}}).ownTurn, false, "another's turn in its own fight");
  // In no fight: the one the tracker shows, as before.
  assert.deepEqual([other, null].map(combat => [combatTurnKey(bystander, {combat, combats}), requiresContext(bystander, {game: {combat, combats}}).ownTurn,
    tooLongForCombat({longUse: true}, bystander, {combat, combats})]), [["other:3:1", false, true], [null, true, false]]);
  // Left started on an old Scene, it does not hide the fight the table plays.
  own.combatants.push(entry(goblin));
  assert.equal(combatTurnKey(goblin, {combat: own, combats}), "own:1:1");
});

test("a mount joining ahead of its rider moves the turn's place, not the turn: the rider has still attacked in it", async () => {
  const rider = Object.assign(creature(), {uuid: "Actor.rider"});
  const [own, mount] = [{id: "r", actor: rider}, {id: "m", actor: {uuid: "Actor.mount"}}];
  const combat = {id: "c", started: true, round: 1, turn: 0, combatant: own, combatants: [own]};
  const world = {combat, combats: [combat]};
  await recordAttackTurn({options: {actor: rider}, state: {results: {attackResolution: {ok: true}}}}, {game: world});
  Object.assign(combat, {turn: 1, combatants: [mount, own]});
  assert.equal(requiresContext(rider, {game: world}).attackedThisTurn, true, "still its turn");
  Object.assign(combat, {round: 2, turn: 0, combatant: mount});
  const ended = round => turnFacts(rider, {game: world, at: {round, turn: 1, combatantId: "r"}}).attackedThisTurn;
  assert.deepEqual([ended(1), ended(2)], [true, false], "as it ends, the combat gone on");
  assert.equal(requiresContext(rider, {game: world}).attackedThisTurn, false, "the next turn");
});

test("a move's turn (encounterTurnKey) is its Combatant's: a mount joining ahead keeps it, another creature in the same place has its own", () => {
  const [hero, foe] = [{id: "h", actor: {uuid: "Actor.hero"}}, {id: "f", actor: {uuid: "Actor.foe"}}];
  const combat = {id: "c", started: true, round: 1, turn: 0, combatant: hero, combatants: [hero, foe]};
  const key = () => encounterTurnKey(hero.actor, {game: {combats: [combat]}});
  const own = key();
  combat.turn = 1;
  assert.equal(key(), own, "a mount joined ahead");
  Object.assign(combat, {turn: 0, combatant: foe});
  assert.notEqual(key(), own, "another creature in its place");
});

test("a spell's marker begun this combat turn (startedThisTurn): Telekinesis (Again) only on later turns (Q38)", () => {
  const marker = begunTurn => ({statuses: new Set(["telekinesis"]), flags: {wildpath: {begunTurn}}});
  const actor = {flags: {}, statuses: new Set(["telekinesis"]), effects: [marker("combat-1:2:0"),
    {statuses: new Set(["blessed"]), flags: {wildpath: {begunTurn: "combat-1:1:0"}}}, {statuses: new Set(["old"]), flags: {}}]};
  assert.deepEqual(requiresContext(actor, {game}).startedThisTurn, {telekinesis: true}, "only this turn's, by its statuses");
  assert.deepEqual(requiresContext(actor, {game: {combat: {...game.combat, turn: 1}}}).startedThisTurn, {}, "another turn");
  assert.deepEqual(requiresContext(actor, {game: {combat: {...game.combat, round: 3}}}).startedThisTurn, {}, "the next round");
  assert.deepEqual(requiresContext(actor, {game: {combat: {...game.combat, id: "combat-2"}}}).startedThisTurn, {}, "another combat");
  assert.deepEqual(requiresContext(actor, {game: {}}).startedThisTurn, {}, "no combat: no turn (Q104)");
  const again = JSON.parse(fs.readFileSync("packs/_source/srd-items/telekinesis-again-r9jk9t110nwjr000.json", "utf8")).system.definition;
  const allowed = context => evaluatePredicate(again.requires, requiresContext(actor, context)).ok;
  assert.deepEqual([allowed({game}), allowed({game: {combat: {...game.combat, turn: 1}}}), allowed({game: {}})], [false, true, true],
    "not on the cast's turn; on a later one, and outside combat");
  actor.statuses = new Set();
  assert.equal(allowed({game: {combat: {...game.combat, turn: 1}}}), false, "never without its marker");
});

test("Perfect Focus: rolling Initiative brings Focus back up to 4, never down", async () => {
  const {withResourceRestores, resolveActorResourcePayment} = await import("../module/resolvers/resource-resolver.mjs");
  const [trigger] = JSON.parse(fs.readFileSync("packs/_source/srd-items/perfect-focus-phbmnkPerfectFoc.json", "utf8")).system.ruleElements;
  assert.deepEqual([trigger.data.event, trigger.data.predicate], ["initiative.rolled", {all: [{poolBelowMax: "monk-s-focus"}]}]);
  const after = value => {
    const actorSystem = {resources: {}, pools: [{id: "monk-s-focus", value, max: 15}]};
    const paid = resolveActorResourcePayment({actorSystem, cost: {allOf: []}});
    const plan = withResourceRestores(actorSystem, paid.mutationPlan, trigger.data.action.restores);
    return plan.updates?.["system.pools.0.value"] ?? value;
  };
  assert.deepEqual([after(1), after(4), after(9)], [4, 4, 9]);
});
