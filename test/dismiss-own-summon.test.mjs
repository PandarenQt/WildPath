import {test} from "node:test";
import assert from "node:assert/strict";
import {convertItem, dismissesOwnSummon} from "../scripts/content/dnd5e-to-wildpath.mjs";
import {validateActionDefinition} from "../module/helpers/action-definitions.mjs";
import {assertReads} from "./fixtures/converter-reads.mjs";

// Gap cluster p-dismiss-own: an Action that dismisses its user's own summon (`ends.summons`), and the converter read for a
// summoning item's utility that turns the creature back into its object (Baba Yaga's Dancing Broom). Synthetic documents in
// dnd5e's shape; the wording is this project's own.

test("dismissesOwnSummon: text turning a summon back into its object", () => {
  assertReads(dismissesOwnSummon, {reads: [
    {name: "inanimate", text: "The mop stays animate until you spend a Bonus Action to render it inanimate.", expected: true},
    {name: "revert to a form", text: "Touch the creature and take a Magic action to make it revert to statuette form.", expected: true}
  ], misses: [
    {name: "dismissed by name", text: "The spirit vanishes after 1 hour, when it dies, or when you dismiss it as a Bonus Action."},
    {name: "no reverting", text: "The mop animates for 1 hour and then falls still."}
  ]});
});

const SRD = {license: "CC-BY-4.0", rules: "2024", book: ""};
const MOP = "<p>As a Magic action you can wake the mop into a Dancing Mop under your control. It keeps moving until you take a"
  + " Bonus Action to render it inanimate.</p>";
const activity = (id, type, activation, extra={}) => ({_id: id, type, sort: 0, activation: {type: activation, override: false},
  range: {units: "self", override: false}, target: {override: false, template: {}, affects: {}}, effects: [], consumption: {targets: []},
  duration: {units: "inst"}, ...extra});
const mop = (text, {summon=true}={}) => ({_id: "testDancingMop01", name: "Test Mop", type: "equipment",
  system: {source: SRD, description: {value: text}, activities: {
    ...(summon ? {s: activity("actMopSummon0001", "summon", "action", {profiles: [{_id: "p1", count: "1", uuid: "Compendium.x.Actor.testMopCreature"}]})} : {}),
    u: {...activity("actMopStill00001", "utility", "bonus"), name: "Still the Mop"}}}});
const stillAction = converted => converted.items.find(item => item.name.endsWith("(Still the Mop)") || (item.name === "Test Mop"
  && item.system.definition?.costs?.allOf?.[0]?.capability === "bonus-action"));
// Its utility's "not automated (utility)" or "(utility, narrative)" note, on any Item it made.
const byHand = converted => converted.items.some(item => (item.flags.wildpath.conversion?.notes ?? [])
  .some(note => /^not automated \(utility[,)]/u.test(note)));

test("a utility beside a summon that renders it inanimate dismisses its user's own summon it targets; nothing by hand", () => {
  const converted = convertItem(mop(MOP), {creatures: {testMopCreature: "Compendium.wildpath.test.Actor.mop"}});
  const action = stillAction(converted);
  const {definition} = action.system;
  assert.deepEqual([definition.targeting, definition.range, definition.ends],
    [{type: "single", required: true, count: 1}, {type: "special"}, {summons: true, fromSource: true}]);
  assert.equal(validateActionDefinition(definition).ok, true);
  assert.equal(byHand(converted), false);
  // Without the wording, or without a summon beside it, the utility stays as it was, by hand.
  for ( const other of [convertItem(mop(MOP.replace("render it inanimate", "make it bow")), {creatures: {testMopCreature: "x"}}),
    convertItem(mop(MOP, {summon: false}))] ) {
    const kept = other.items.find(item => item.system.definition?.costs?.allOf?.[0]?.capability === "bonus-action");
    assert.equal(kept.system.definition.ends, undefined);
    assert.equal(byHand(other), true);
  }
});

test("ends.summons is validated as a boolean", () => {
  const base = {schemaVersion: 1, id: "action:still", label: "Still", targeting: {type: "single", count: 1}};
  assert.equal(validateActionDefinition({...base, ends: {summons: true}}).ok, true);
  assert.equal(validateActionDefinition({...base, ends: {summons: "yes"}}).ok, false);
});

test("ends.summons dismisses the targeted summon alone; with fromSource only its user's; other creatures untouched", async () => {
  const {endEffectsOnTargets} = await import("../module/resolvers/foundry-multiplayer-runtime.mjs");
  const dismissed = [];
  const cast = [];
  const tokens = {
    mop: {id: "mop", uuid: "Scene.s.Token.mop", name: "Dancing Mop", actor: {uuid: "Actor.mop", effects: []},
      flags: {wildpath: {summon: {casterUuid: "Actor.witch"}}}},
    wolf: {id: "wolf", uuid: "Scene.s.Token.wolf", name: "Wolf", actor: {uuid: "Actor.wolf", effects: []},
      flags: {wildpath: {summon: {casterUuid: "Actor.druid"}}}},
    ogre: {id: "ogre", uuid: "Scene.s.Token.ogre", name: "Ogre", actor: {uuid: "Actor.ogre", effects: []}, flags: {}}
  };
  const scene = {tokens: {get: id => tokens[id] ?? null}};
  globalThis.ChatMessage = {create: async () => null};
  const run = (ends, tokenId, deps={}) => endEffectsOnTargets({state: {actionDefinition: {ends}, source: {tokenRef: "Scene.s.Token.witch"},
    targets: [{tokenId}]}}, {fromUuid: async () => ({parent: scene, actor: {uuid: "Actor.witch", id: "witch"}}), game: {scenes: []},
    endSummon: async (_scene, ids) => cast.push(...ids), dismissSummon: async (_scene, ids) => dismissed.push(...ids), ...deps});
  const ended = await run({summons: true, fromSource: true}, "mop");
  assert.deepEqual([dismissed, cast, Object.keys(ended)], [["mop"], [], ["Scene.s.Token.mop"]], "its own summon, that Token alone");
  dismissed.length = 0;
  await run({summons: true, fromSource: true}, "wolf");
  assert.deepEqual(dismissed, [], "another's summon stays with fromSource");
  await run({summons: true}, "wolf");
  assert.deepEqual(dismissed, ["wolf"], "and goes without it");
  dismissed.length = 0;
  await run({summons: true}, "ogre");
  assert.deepEqual(dismissed, [], "a creature nobody summoned is not dismissed");
  await run({fromSource: true}, "mop");
  assert.deepEqual(dismissed, [], "without summons, a summon without a spell level stays");
  await run({summons: true, fromSource: true}, "mop", {dismissSummon: null});
  assert.deepEqual([dismissed, cast], [[], []], "nothing to dismiss it with: left as it was");
  delete globalThis.ChatMessage;
});
