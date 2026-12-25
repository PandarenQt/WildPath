import {test} from "node:test";
import assert from "node:assert/strict";
import {convertItem, dismissedAsBonusAction, dismissesOwnSummon} from "../scripts/content/dnd5e-to-wildpath.mjs";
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
  assert.equal(validateActionDefinition({...base, ends: {summons: true, summonedBy: ["id:action:call"]}}).ok, true);
  for ( const ends of [{summons: true, summonedBy: "id:action:call"}, {summons: true, summonedBy: []}, {summonedBy: ["id:action:call"]}] )
    assert.equal(validateActionDefinition({...base, ends}).ok, false);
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

test("ends.summons used on its user itself dismisses every creature it summoned, and nobody else's", async () => {
  const {endEffectsOnTargets} = await import("../module/resolvers/foundry-multiplayer-runtime.mjs");
  const summon = (id, casterUuid) => ({id, uuid: `Scene.s.Token.${id}`, name: id, actor: {uuid: `Actor.${id}`, effects: []},
    flags: {wildpath: {summon: {casterUuid}}}});
  const keeper = {id: "keeper", uuid: "Scene.s.Token.keeper", name: "Keeper", actor: {uuid: "Actor.keeper", effects: []}, flags: {}};
  const tokens = [keeper, summon("lantern", "Actor.keeper"), summon("bell", "Actor.keeper"), summon("wolf", "Actor.druid")];
  const scene = {tokens: Object.assign(tokens, {get: id => tokens.find(token => token.id === id) ?? null})};
  keeper.parent = scene;
  globalThis.ChatMessage = {create: async () => null};
  const run = async type => {
    const dismissed = [];
    await endEffectsOnTargets({state: {actionDefinition: {ends: {summons: true}, targeting: {type}}, source: {tokenRef: keeper.uuid},
      targets: [{tokenId: "keeper"}]}}, {fromUuid: async () => keeper, game: {scenes: []}, dismissSummon: async (_scene, ids) => dismissed.push(...ids)});
    return dismissed;
  };
  assert.deepEqual(await run("self"), ["lantern", "bell"]);
  assert.deepEqual(await run("area"), [], "caught in its own area it is no more than a creature nobody summoned");
  delete globalThis.ChatMessage;
});

test("ends.summonedBy keeps it to what an Action with one of those tags summoned, on its user and targeted", async () => {
  const {endEffectsOnTargets} = await import("../module/resolvers/foundry-multiplayer-runtime.mjs");
  const summon = (id, tags) => ({id, uuid: `Scene.s.Token.${id}`, name: id, actor: {uuid: `Actor.${id}`, effects: []},
    flags: {wildpath: {summon: {casterUuid: "Actor.keeper", ...(tags ? {tags} : {})}}}});
  const keeper = {id: "keeper", uuid: "Scene.s.Token.keeper", name: "Keeper", actor: {uuid: "Actor.keeper", effects: []}, flags: {}};
  const tokens = [keeper, summon("lantern", ["id:action:lantern"]), summon("bell", ["id:action:bell"]), summon("untagged")];
  keeper.parent = {tokens: Object.assign(tokens, {get: id => tokens.find(token => token.id === id) ?? null})};
  globalThis.ChatMessage = {create: async () => null};
  const run = async (type, tokenId) => {
    const dismissed = [];
    await endEffectsOnTargets({state: {actionDefinition: {ends: {summons: true, summonedBy: ["id:action:lantern"]}, targeting: {type}},
      source: {tokenRef: keeper.uuid}, targets: [{tokenId}]}}, {fromUuid: async () => keeper, game: {scenes: []},
      dismissSummon: async (_scene, ids) => dismissed.push(...ids)});
    return dismissed;
  };
  assert.deepEqual(await run("self", "keeper"), ["lantern"]);
  assert.deepEqual([await run("single", "lantern"), await run("single", "bell")], [["lantern"], []]);
  delete globalThis.ChatMessage;
});

// Gap leftover dismiss-summon-bonus: a summon its text dismisses "as a Bonus Action" with no activity of its own (the
// SRD's elemental bowls, brazier, censer, stone and gems) brings a Bonus Action that dismisses its user's own summon.
test("dismissedAsBonusAction: text dismissing a summon as a Bonus Action", () => {
  assertReads(dismissedAsBonusAction, {reads: [
    {name: "it", text: "The spirit leaves after 1 hour, when it drops to 0 Hit Points, or when you dismiss it as a Bonus Action.", expected: true},
    {name: "them", text: "The hounds stay until dawn, though you can dismiss them as a bonus action.", expected: true}
  ], misses: [
    {name: "as an action", text: "The spirit stays for 1 hour unless you dismiss it as an action."},
    {name: "no action", text: "You can dismiss the spirit at any time (no action required)."},
    {name: "rendered inanimate", text: "It moves until you take a Bonus Action to render it inanimate."}
  ]});
});

const URN = "<p>Take a Magic action to call a Test Spirit from the urn. The spirit obeys you and leaves after 1 hour, when it"
  + " drops to 0 Hit Points, or when you dismiss it as a Bonus Action.</p>";
const urn = (text, {type="equipment", summon=true, utility=false}={}) => ({_id: "testSpiritUrn001", name: "Test Urn", type,
  system: {source: SRD, description: {value: text}, activities: {
    ...(summon ? {s: activity("actUrnSummon0001", "summon", "action", {profiles: [{_id: "p1", count: "1", uuid: "Compendium.x.Actor.testUrnSpirit"}]})} : {}),
    ...(utility ? {u: {...activity("actUrnStill00001", "utility", "bonus"), name: "Still the Spirit"}} : {})}}});
const urnCreatures = {creatures: {testUrnSpirit: "Compendium.wildpath.test.Actor.spirit"}};
const dismissOf = converted => converted.items.find(item => item.name.endsWith("(Dismiss)"));

test("a summon its text dismisses as a Bonus Action brings a Bonus Action dismissing its user's own summon; its gear grants both", () => {
  const converted = convertItem(urn(URN), urnCreatures);
  const gear = converted.items.find(item => item.type === "gear");
  const summon = converted.items.find(item => item.system.definition?.summon);
  const dismiss = dismissOf(converted);
  const {definition} = dismiss.system;
  assert.deepEqual([definition.costs, definition.targeting, definition.range, definition.ends],
    [{allOf: [{capability: "bonus-action", amount: 1}]}, {type: "single", required: true, count: 1}, {type: "special"},
      {summons: true, fromSource: true}]);
  assert.equal(definition.summon, undefined);
  assert.equal(validateActionDefinition(definition).ok, true);
  assert.deepEqual(gear.flags.wildpath.grants, [summon._id, dismiss._id]);
  assert.equal(summon._id, "testSpiritUrn001", "the summon Action keeps its id");
  assert.equal(summon.flags.wildpath.grants, undefined, "gear grants it, not the summon Action again");
});

test("a consumable's summon Action grants its Bonus Action dismissal (it has no gear)", () => {
  const converted = convertItem(urn(URN, {type: "consumable"}), urnCreatures);
  assert.equal(converted.items.some(item => item.type === "gear"), false);
  const summon = converted.items.find(item => item.system.definition?.summon);
  assert.deepEqual(summon.flags.wildpath.grants, [dismissOf(converted)._id]);
});

test("each summon Action of a consumable with several grants its one Bonus Action dismissal", () => {
  const document = urn(URN, {type: "consumable"});
  document.system.activities.t = activity("actUrnSummon0002", "summon", "action",
    {profiles: [{_id: "p2", count: "1", uuid: "Compendium.x.Actor.testUrnSpirit"}]});
  const converted = convertItem(document, urnCreatures);
  const summons = converted.items.filter(item => item.system.definition?.summon);
  const dismissals = converted.items.filter(item => item.name.endsWith("(Dismiss)"));
  assert.equal(summons.length, 2);
  assert.equal(dismissals.length, 1);
  for ( const summon of summons ) assert.deepEqual(summon.flags.wildpath.grants, [dismissals[0]._id]);
});

test("no Bonus Action dismissal as an action, without a summon, or beside a utility of its own", () => {
  for ( const [why, document] of [["as an action", urn(URN.replace("as a Bonus Action", "as an action"))],
    ["no summon", urn(URN, {summon: false})], ["own utility", urn(URN, {utility: true})]] ) {
    assert.equal(dismissOf(convertItem(document, urnCreatures)), undefined, why);
  }
});

test("ends.ownAreas is true or a list of tags, and not beside a lasting area of its own", () => {
  const paths = (ends, extra={}) => validateActionDefinition({schemaVersion: 1, id: "action:snuff", label: "Snuff", targeting: {type: "self"}, ends, ...extra})
    .errors.map(error => error.path);
  assert.deepEqual([paths({ownAreas: true}), paths({ownAreas: ["id:action:hang"]})], [[], []]);
  for ( const ownAreas of [false, [], [""], "lantern"] ) assert.deepEqual(paths({ownAreas}), ["ends.ownAreas"], JSON.stringify(ownAreas));
  assert.deepEqual(paths({ownAreas: true}, {targeting: {type: "area"}, area: {shape: "radial", size: {value: 5}, persistence: {}}}), ["ends.ownAreas"]);
  // Its summon's carried area exists before the endings run, so ending it would dismiss the new summon.
  assert.deepEqual(paths({ownAreas: true}, {summon: {actorRef: "Actor.wisp", area: {shape: "emanation", size: {value: 5}, persistence: {triggers: []}}}}), ["ends.ownAreas"]);
});

test("ends.ownAreas ends its user's own areas on any Scene, by tag or all; another's, a carried and a section's stay", async () => {
  const {endEffectsOnTargets} = await import("../module/resolvers/foundry-multiplayer-runtime.mjs");
  const {createFoundryPersistentAreas} = await import("../module/adapters/foundry-v14-persistent-areas.mjs");
  const deleted = [];
  const fixture = () => {
    deleted.length = 0;
    const scenes = [];
    const scene = (id, areas) => {
      const parent = {id, regions: [], tokens: {get: () => null}};
      parent.regions = areas.map(([name, area]) => ({id: name, uuid: `Scene.${id}.Region.${name}`, parent, flags: {wildpath: {area: {label: name,
        sourceActorRef: "Actor.witch", actionDefinitionId: `action:${name}`, persistence: {triggers: []}, ...area}}},
        delete: async () => { deleted.push(name); parent.regions = parent.regions.filter(region => region.id !== name); }}));
      scenes.push(parent);
    };
    scene("s", [["lantern", {actionTags: ["light", "id:action:lantern"]}], ["fog", {}], ["theirs", {sourceActorRef: "Actor.druid"}],
      ["aura", {carriedBy: {owner: "x", rule: "y"}}], ["frost", {parentRegionId: "wall"}]]);
    scene("t", [["candle", {actionTags: ["light"]}], ["burst", {actionDefinitionId: "action:rune:leaves"}], ["pit", {actionDefinitionId: "action:rune:opens"}]]);
    return {scenes: Object.assign(scenes, {get: id => scenes.find(entry => entry.id === id)}), user: {id: "gm"}, users: {activeGM: {id: "gm"}}};
  };
  const run = async (ends, extra={}) => {
    const game = fixture();
    const areas = createFoundryPersistentAreas({game, coordinator: {}, resolveAction: async () => null, fromUuid: async () => null, logger: console});
    await endEffectsOnTargets({state: {actionDefinition: {ends, ...extra.definition}, source: {tokenRef: "x"}, targets: [], results: extra.results ?? {}}},
      {fromUuid: async () => ({id: "witch", parent: game.scenes[0], actor: {uuid: "Actor.witch"}}), game, endOwnAreas: (actor, tags) => areas.endOwn(actor, tags)});
    return [...deleted];
  };
  assert.deepEqual(await run({ownAreas: true}), ["lantern", "fog", "candle", "burst", "pit"]);
  assert.deepEqual(await run({ownAreas: ["id:action:rune"]}), ["burst", "pit"], "what its spent area left, and its openings");
  assert.deepEqual(await run({ownAreas: ["light"]}), ["lantern", "candle"]);
  assert.deepEqual(await run({ownAreas: ["id:action:fog"]}), ["fog"], "an area placed before tags were kept");
  assert.deepEqual(await run({ownAreas: true, on: "failure"}, {definition: {save: {ability: "wits"}},
    results: {saveResolution: {results: [{ok: true, success: true, target: {tokenId: "t"}}]}}}), [], "nobody failed the save");
  assert.deepEqual(await run({summons: true}), [], "an Action without it ends none");
});
