import assert from "node:assert/strict";
import test from "node:test";

import {
  CHAT_OUTCOME_KEYS,
  chatVisibilityForMode,
  createResolutionCardViewModel,
  isRecentRoll
} from "../module/helpers/chat-card-view-model.mjs";
import {
  RESOLUTION_CARD_TEMPLATE,
  createFoundryV14ChatCardAdapter
} from "../module/adapters/foundry-v14-chat-card-adapter.mjs";
import {projectResolutionResultForDisclosure} from "../module/helpers/multiplayer-authority.mjs";
import {DISCLOSURE_CLASSIFICATIONS} from "../module/helpers/multiplayer-disclosure.mjs";
import {setGlobals} from "./fixtures/restore-globals.mjs";

const SECRET = "SECRET_CARD_931";
const foundryRoll = {class: "Roll", formula: "1d20 + 4", evaluated: true, total: 22, terms: [], options: {}};

function publicResult() {
  // Sentinels sit in every extensible place the authority's full result has; the projection and the
  // view model must both drop them.
  return projectResolutionResultForDisclosure({
    resolutionId: "resolution:card", status: "completed", ok: true, initiatorUserId: "player-a",
    action: {id: "strike", name: "Strike", effectiveDefinition: SECRET},
    targets: [
      {id: "goblin", actorRef: "Actor.goblin", name: "Goblin", defense: {value: SECRET}},
      {id: "orc", actorRef: "Actor.orc", name: "Orc", defenses: {ac: {value: SECRET}}}
    ],
    rolls: [
      {requestId: "a", type: "attack-roll", visibility: "public", label: {key: "WILDPATH.CHAT.Roll.Attack"},
        rollResult: {natural: 18, total: 22, raw: {foundryRoll}}},
      {requestId: "s", type: "save", visibility: "system", rollResult: {total: 9, raw: {foundryRoll: {...foundryRoll, total: 9}}}}
    ],
    outcomes: {
      attack: {results: [
        {target: {actorRef: "Actor.goblin"}, hit: true, critical: true, defense: SECRET},
        {target: {actorRef: "Actor.orc"}, hit: false, critical: false, margin: SECRET}
      ]},
      save: {results: [{target: {actorRef: "Actor.orc"}, success: false, dc: {value: SECRET}}]},
      damage: {results: [{target: {id: "goblin"}, total: SECRET}]}
    },
    committedMutations: [{updates: {"system.resources.health.value": SECRET}}]
  }, DISCLOSURE_CLASSIFICATIONS.BROADCAST_SAFE);
}

test("the card view model reads only names, outcomes and public Roll JSON from the public projection", () => {
  const view = createResolutionCardViewModel(publicResult());
  assert.deepEqual(view, {
    resolutionId: "resolution:card",
    actionName: "Strike",
    check: null,
    targets: [
      {name: "Goblin", uuid: "Actor.goblin", attack: {label: CHAT_OUTCOME_KEYS.critical, tone: "success"}, save: null},
      {name: "Orc", uuid: "Actor.orc", attack: {label: CHAT_OUTCOME_KEYS.miss, tone: "failure"},
        save: {label: CHAT_OUTCOME_KEYS.saveFailure, tone: "failure"}}
    ],
    rolls: [foundryRoll],
    rollLabels: [{key: "WILDPATH.CHAT.Roll.Attack"}],
    enteredRolls: []
  });
  assert.equal(JSON.stringify(view).includes(SECRET), false);
});

test("a target the Action did nothing to (Unaffected) is still named on its card, as unaffected", () => {
  const view = createResolutionCardViewModel(projectResolutionResultForDisclosure({
    resolutionId: "resolution:unaffected", status: "completed", initiatorUserId: "player-a",
    targets: [{id: "goblin", actorRef: "Actor.goblin", name: "Goblin"}],
    outcomes: {unaffected: [{id: "golem", actorRef: "Actor.golem", tokenId: "golem-token", name: "Golem", defense: {value: SECRET}}]}
  }, DISCLOSURE_CLASSIFICATIONS.BROADCAST_SAFE));
  assert.deepEqual(view.targets.map(target => [target.name, target.unaffected?.label ?? null]),
    [["Goblin", null], ["Golem", CHAT_OUTCOME_KEYS.unaffected]]);
  assert.equal(JSON.stringify(view).includes(SECRET), false);
});

test("a save an item turned into a success names it on the card (Ring of Evasion), and floats as Saved; Legendary Resistance as before", async () => {
  const {floatingOutcomes} = await import("../module/adapters/foundry-v14-chat-card-adapter.mjs");
  const view = createResolutionCardViewModel(projectResolutionResultForDisclosure({
    resolutionId: "resolution:succeed", status: "completed", initiatorUserId: "player-a",
    targets: [{id: "rogue", uuid: "Actor.rogue", actorRef: "Actor.rogue", name: "Rogue"}, {id: "lich", uuid: "Actor.lich", actorRef: "Actor.lich", name: "Lich"}],
    outcomes: {save: {ok: true, results: [
      {target: {id: "rogue", actorRef: "Actor.rogue"}, success: true, succeededInstead: true, succeededBy: "Ring of Evasion", total: SECRET},
      {target: {id: "lich", actorRef: "Actor.lich"}, success: true, succeededInstead: true}]}}
  }, DISCLOSURE_CLASSIFICATIONS.BROADCAST_SAFE));
  assert.deepEqual(view.targets.map(target => target.save), [
    {label: CHAT_OUTCOME_KEYS.succeededInstead, tone: "success", name: "Ring of Evasion"},
    {label: CHAT_OUTCOME_KEYS.legendaryResistance, tone: "success"}]);
  assert.deepEqual(floatingOutcomes(view).map(entry => entry.label), [CHAT_OUTCOME_KEYS.saveSuccess, CHAT_OUTCOME_KEYS.legendaryResistance]);
  assert.equal(JSON.stringify(view).includes(SECRET), false);
});

test("several attacks at one creature (Scorching Ray's rays) show its best: a hit after a miss is a hit", () => {
  const card = results => createResolutionCardViewModel(projectResolutionResultForDisclosure({
    resolutionId: "resolution:rays", status: "completed", initiatorUserId: "player-a",
    targets: [{id: "goblin", actorRef: "Actor.goblin", name: "Goblin"}], outcomes: {attack: {results: results.map(([hit, critical]) =>
      ({target: {actorRef: "Actor.goblin"}, hit, critical}))}}}, DISCLOSURE_CLASSIFICATIONS.BROADCAST_SAFE)).targets[0].attack;
  assert.deepEqual(card([[false, false], [true, false], [true, false]]), {label: CHAT_OUTCOME_KEYS.hit, tone: "success"});
  assert.deepEqual(card([[true, false], [true, true], [false, false]]), {label: CHAT_OUTCOME_KEYS.critical, tone: "success"});
  assert.deepEqual(card([[false, false], [false, false]]), {label: CHAT_OUTCOME_KEYS.miss, tone: "failure"});
});

test("several attacks at one creature that did not all hit say how many did; a check that may stop another Action says whether it did", () => {
  const card = outcomes => createResolutionCardViewModel(projectResolutionResultForDisclosure({
    resolutionId: "resolution:counted", status: "completed", initiatorUserId: "player-a",
    targets: [{id: "goblin", actorRef: "Actor.goblin", name: "Goblin"}], outcomes}, DISCLOSURE_CLASSIFICATIONS.BROADCAST_SAFE));
  const hits = (...rolls) => card({attack: {results: rolls.map(hit => ({target: {actorRef: "Actor.goblin"}, hit}))}}).targets[0].hits;
  assert.deepEqual(hits(false, true, true), {label: CHAT_OUTCOME_KEYS.someHit, count: 2, total: 3});
  assert.deepEqual([hits(true, true), hits(false, false), hits(true)], [undefined, undefined, undefined], "one word says it all");
  assert.deepEqual([true, false].map(success => card({check: {success, counters: true, dc: SECRET}}).check),
    [{label: CHAT_OUTCOME_KEYS.countered, tone: "success"}, {label: CHAT_OUTCOME_KEYS.notCountered, tone: "failure"}]);
  assert.deepEqual(card({check: {success: true}}).check, {label: CHAT_OUTCOME_KEYS.checkSuccess, tone: "success"});
});

test("an Action that only has its creature repeat a save posts no card of its own", async () => {
  const foundry = fakeFoundry();
  const publish = createFoundryV14ChatCardAdapter(foundry);
  const action = {id: "again", system: {definition: {ends: {instead: {repeatSave: true}}}}};
  const card = {resolutionId: "resolution:card", initiatorUserId: "player-a", messageMode: "public", actor: {id: "hero"}, action};
  assert.equal((await publish({...card, result: {...publicResult(), rolls: []}})).posted, false);
  assert.equal((await publish({...card, result: publicResult()})).posted, true, "one with a roll of its own does");
});

test("rolls entered by hand show what they are, the authority's formula and the validated total", async () => {
  const result = projectResolutionResultForDisclosure({
    resolutionId: "resolution:physical", status: "completed", initiatorUserId: "player-a",
    rolls: [{requestId: "a", type: "saving-throw", visibility: "public", formula: "1d20 + 4",
      label: {key: "WILDPATH.CHAT.Roll.Concentration"}, rollResult: {natural: 15, total: 19, formula: "1d20 + 4 (natural 20!)"}}]
  }, DISCLOSURE_CLASSIFICATIONS.BROADCAST_SAFE);
  const view = createResolutionCardViewModel(result);
  assert.deepEqual(view.rolls, []);
  assert.deepEqual(view.enteredRolls, [{formula: "1d20 + 4", total: 19, label: {key: "WILDPATH.CHAT.Roll.Concentration"}}],
    "never the roller's own formula text");
  const foundry = fakeFoundry();
  await createFoundryV14ChatCardAdapter(foundry)({resolutionId: "resolution:physical", initiatorUserId: "player-a",
    messageMode: "public", actor: {id: "hero"}, action: {id: "strike"}, result});
  assert.deepEqual(JSON.parse(foundry.created[0].content).data.enteredRolls.map(entry => entry.flavor), ["Concentration"],
    "its line is named as a Foundry roll's is (a concentration save typed by hand)");
});

test("a die or number an offer added to a test is named by its offer on the card, with the test's new total", async () => {
  const added = (name, total) => ({key: "WILDPATH.CHAT.Roll.Added", name, total});
  const result = projectResolutionResultForDisclosure({
    resolutionId: "resolution:added", status: "completed", initiatorUserId: "player-a",
    rolls: [{requestId: "a", type: "attack-roll", visibility: "public", label: {key: "WILDPATH.CHAT.Roll.Attack"},
      rollResult: {natural: 3, total: 8, raw: {foundryRoll: {...foundryRoll, formula: "1d20 + 5", total: 8}}}},
    {requestId: "d", type: "attack-added-die", visibility: "public", label: added("Precision Attack", 12),
      rollResult: {total: 4, raw: {foundryRoll: {...foundryRoll, formula: "1d8", total: 4}}}},
    {requestId: null, type: "attack-added", visibility: "public", formula: null, label: added("Guided Strike", 22), rollResult: {total: 10}}]
  }, DISCLOSURE_CLASSIFICATIONS.BROADCAST_SAFE);
  const foundry = fakeFoundry();
  foundry.game.i18n.format = (key, data) => ((key === "WILDPATH.CHAT.Roll.Added") ? `${data.name} (new total ${data.total})` : key);
  await createFoundryV14ChatCardAdapter(foundry)({resolutionId: "resolution:added", initiatorUserId: "player-a",
    messageMode: "public", actor: {id: "hero"}, action: {id: "strike"}, result});
  const {data} = JSON.parse(foundry.created[0].content);
  assert.equal(data.rollHtml, '<roll total="8" flavor="Attack"><roll total="4" flavor="Precision Attack (new total 12)">');
  assert.deepEqual(data.enteredRolls.map(entry => [entry.flavor, entry.formula, entry.total]), [["Guided Strike (new total 22)", null, "+10"]],
    "an added number reads as a bonus");
});

test("damage dealt with no roll reads as its type, an extra one as a bonus named by its item (live 9, 4c)", async () => {
  const {readFileSync} = await import("node:fs");
  const lang = JSON.parse(readFileSync(new URL("../lang/en.json", import.meta.url), "utf8"));
  const text = key => key.split(".").reduce((node, part) => node?.[part], lang);
  const i18n = {has: key => typeof text(key) === "string", localize: key => text(key) ?? key,
    format: (key, data) => (text(key) ?? key).replace(/\{(\w+)\}/gu, (_, name) => data[name])};
  const fixed = (label, total, visibility="public") => ({requestId: null, type: "fixed-damage", visibility, formula: null, label,
    rollResult: {total}});
  const rolls = [{requestId: "d", type: "damage-roll", visibility: "public", label: {key: "WILDPATH.CHAT.Roll.Damage", damageType: "bludgeoning"},
    rollResult: {total: 10, raw: {foundryRoll: {...foundryRoll, formula: "2d6 + 4", total: 10}}}},
  fixed({key: "WILDPATH.CHAT.Roll.NamedDamage", damageType: "bludgeoning", name: "Mace of Smiting"}, 7),
  fixed({key: "WILDPATH.CHAT.Roll.Damage", damageType: "fire"}, 3), fixed({key: "WILDPATH.CHAT.Roll.Damage", damageType: "cold"}, 4, "gm-only")];
  const foundry = fakeFoundry();
  foundry.game.i18n = i18n;
  await createFoundryV14ChatCardAdapter(foundry)({resolutionId: "resolution:fixed", initiatorUserId: "player-a",
    messageMode: "public", actor: {id: "hero"}, action: {id: "mace"}, result: projectResolutionResultForDisclosure({
      resolutionId: "resolution:fixed", status: "completed", rolls}, DISCLOSURE_CLASSIFICATIONS.BROADCAST_SAFE)});
  const {data} = JSON.parse(foundry.created[0].content);
  assert.equal(data.rollHtml, '<roll total="10" flavor="Bludgeoning damage">');
  assert.deepEqual(data.enteredRolls.map(entry => [entry.flavor, entry.formula, entry.total]),
    [["Bludgeoning damage (Mace of Smiting)", null, "+7"], ["Fire damage", null, 3]],
    "10 + 7 + 3 on the card, as dealt; a fixed amount as hidden as its roll (the gm-only 4) stays off a public card");
});

test("a public added die on a GM's private save is named by its offer but never shows the hidden save's new total", async () => {
  const {sanitizeResolutionResultForTransport} = await import("../module/helpers/multiplayer-authority.mjs");
  const {rollFlavor} = await import("../module/adapters/foundry-v14-chat-card-adapter.mjs");
  const save = {id: "save", type: "save", visibility: "gm-only", authority: {kind: "gm"}};
  const die = {id: "die", type: "damage", visibility: "public", authority: {kind: "target-controller"}};
  const state = {id: "resolution:hidden", rollResults: [
    {requestId: "save", type: "save-roll", rollRequest: save, rollResult: {total: 9}, roll: {total: 9}},
    {requestId: "die", type: "save-added-die", rollRequest: die, rollResult: {total: 3}, roll: {total: 12}, addedBy: "Boon"}]};
  const rows = sanitizeResolutionResultForTransport({state}).rolls;
  assert.deepEqual(rows[1].label, {key: "WILDPATH.CHAT.Roll.Added", name: "Boon"}, "no total beside a more open die");
  assert.doesNotMatch(JSON.stringify(projectResolutionResultForDisclosure({resolutionId: state.id, status: "completed", rolls: rows},
    DISCLOSURE_CLASSIFICATIONS.BROADCAST_SAFE)), /12/u, "the save's 12 never reaches the public card");
  assert.equal(rollFlavor(rows[1].label, {format: () => "formatted", localize: key => key}), "Boon", "named alone");
  save.visibility = "public";
  assert.equal(sanitizeResolutionResultForTransport({state}).rolls[1].label.total, 12, "a die as open as its save shows it");
});

test("a roll an offer decided says so on the card, by the offer's name; a d20 it set shows the new total", async () => {
  const {sanitizeResolutionResultForTransport} = await import("../module/helpers/multiplayer-authority.mjs");
  const {rollFlavor} = await import("../module/adapters/foundry-v14-chat-card-adapter.mjs");
  const {readFile} = await import("node:fs/promises");
  const lang = JSON.parse(await readFile(new URL("../lang/en.json", import.meta.url), "utf8"));
  const text = key => key.split(".").reduce((at, part) => at?.[part], lang);
  const i18n = {has: key => Boolean(text(key)), localize: text, format: (key, data) => text(key).replace(/\{(\w+)\}/gu, (_, name) => data[name])};
  const attack = {id: "attack", type: "attack", visibility: "public", authority: {kind: "gm"}, formula: "1d20 + 4"};
  const row = (type, roll, more={addedBy: "Hex"}) => {
    const rolls = sanitizeResolutionResultForTransport({state: {id: "resolution:decided", rollResults: [
      {requestId: "attack", type: "attack-roll", rollRequest: attack, rollResult: {total: 24}, roll: {total: 24}, targetKey: "t"},
      {requestId: null, type, roll, reroll: true, targetKey: "t", ...more}]}}).rolls;
    assert.equal(rolls[1].formula, `${roll.natural ?? roll.die} + 4`, "a save's roll keeps its d20 as its die");
    return [rollFlavor(rolls[1].label, i18n), rolls[1].rollResult.total];
  };
  assert.deepEqual(row("attack-forced-fail", {total: 24, natural: 20}), ["Hex changes the result", 24]);
  assert.deepEqual(row("attack-set-natural", {total: 5, natural: 1}), ["Hex (new total 5)", 5]);
  assert.deepEqual(row("save-forced-fail", {total: 22, die: 20}), ["Hex changes the result", 22]);
  assert.deepEqual(row("attack-set-natural", {total: 5, natural: 1}, {}), ["Attack", 5], "an unnamed one as the roll it changed");
});

test("an area's saves each name their creature; a hidden one's has no name, and a single target's needs none", async () => {
  const {sanitizeResolutionResultForTransport} = await import("../module/helpers/multiplayer-authority.mjs");
  const {rollFlavor} = await import("../module/adapters/foundry-v14-chat-card-adapter.mjs");
  const save = (id, name) => ({requestId: id, type: "save-roll", rollResult: {total: 11},
    rollRequest: {id, type: "saving-throw", visibility: "public", source: {tokenRef: `token:${id}`, ...(name ? {name} : {})}}});
  const flavors = (...rollResults) => projectResolutionResultForDisclosure(sanitizeResolutionResultForTransport({state: {id: "resolution:area",
    targets: rollResults.map(entry => entry.rollRequest.source), rollResults}}), DISCLOSURE_CLASSIFICATIONS.BROADCAST_SAFE).rolls
    .map(roll => rollFlavor(roll.label, {has: () => true, localize: () => "Save", format: (_key, {name, roll: kind}) => `${name}: ${kind}`}));
  assert.deepEqual(flavors(save("a", "Goblin"), save("b", "Orc"), save("c")), ["Goblin: Save", "Orc: Save", "Save"]);
  assert.deepEqual(flavors(save("a", "Goblin")), ["Save"]);
});

test("chat visibility follows the initiator's message mode, never the authority's", () => {
  const options = {initiatorUserId: "player-a", gmUserIds: ["gm-a", "gm-b"]};
  assert.deepEqual(chatVisibilityForMode("public", options), {whisper: [], blind: false});
  assert.deepEqual(chatVisibilityForMode("ic", options), {whisper: [], blind: false});
  assert.deepEqual(chatVisibilityForMode("gm", options), {whisper: ["gm-a", "gm-b"], blind: false});
  assert.deepEqual(chatVisibilityForMode("blind", options), {whisper: ["gm-a", "gm-b"], blind: true});
  assert.deepEqual(chatVisibilityForMode("self", options), {whisper: ["player-a"], blind: false});
  assert.deepEqual(chatVisibilityForMode("bogus", options), {whisper: [], blind: false});
  assert.deepEqual(chatVisibilityForMode(null, options), {whisper: [], blind: false});
});

function fakeFoundry() {
  const created = [];
  return {
    created,
    ChatMessage: {
      create: async data => {
        created.push(data);
        return {id: "message-1", ...data};
      },
      getSpeaker: ({actor}) => ({actor: actor?.id ?? null, alias: actor?.name ?? null})
    },
    Roll: {
      fromData: data => ({render: async ({flavor}={}) => `<roll total="${data.total}"${flavor ? ` flavor="${flavor}"` : ""}>`, toJSON: () => data})
    },
    renderTemplate: async (path, data) => JSON.stringify({path, data}),
    game: {users: [{id: "gm-a", isGM: true}, {id: "player-a", isGM: false}],
      i18n: {has: () => true, localize: key => key.split(".").at(-1), format: (key, data) => `${data.type} damage`}}
  };
}

test("the chat card adapter posts one public card authored by the initiator, with the public rolls attached", async () => {
  const foundry = fakeFoundry();
  const publish = createFoundryV14ChatCardAdapter(foundry);
  const posted = await publish({resolutionId: "resolution:card", initiatorUserId: "player-a", messageMode: "public",
    actor: {id: "hero", name: "Hero"}, action: {id: "strike", img: "icons/strike.webp"}, result: publicResult()});
  assert.equal(posted.posted, true);
  assert.equal(foundry.created.length, 1);
  const [message] = foundry.created;
  assert.equal(message.author, "player-a");
  assert.deepEqual(message.speaker, {actor: "hero", alias: "Hero"});
  assert.deepEqual(message.whisper, []);
  assert.equal(message.blind, false);
  assert.deepEqual(message.rolls, [foundryRoll]);
  assert.deepEqual(message.flags, {wildpath: {resolutionId: "resolution:card", floating: [
    {uuid: "Actor.goblin", label: CHAT_OUTCOME_KEYS.critical}, {uuid: "Actor.orc", label: CHAT_OUTCOME_KEYS.miss}]}},
    "a critical hit and a miss float over their targets; a failed save shows as the damage taken");
  const rendered = JSON.parse(message.content);
  assert.equal(rendered.path, RESOLUTION_CARD_TEMPLATE);
  assert.equal(rendered.data.rollHtml, "<roll total=\"22\" flavor=\"Attack\">", "each roll says what it is");
  assert.equal(rendered.data.actionImg, "icons/strike.webp");
  assert.equal(message.content.includes(SECRET), false);
});

test("a linked Actor with Tokens on two Scenes speaks on its card as the Token it acted from, not the one on the GM's canvas",
  async t => {
    const previous = globalThis.fromUuidSync;
    t.after(() => { globalThis.fromUuidSync = previous; });
    const viewed = {id: "viewed-token", uuid: "Scene.test.Token.viewed-token", parent: {id: "test"}};
    const acting = {id: "acting-token", uuid: "Scene.qa3.Token.acting-token", parent: {id: "qa3"}};
    const hero = {id: "hero", name: "Hero", getActiveTokens: () => [viewed]};
    globalThis.fromUuidSync = uuid => [viewed, acting].find(token => token.uuid === uuid) ?? null;
    const foundry = fakeFoundry();
    // Foundry's getSpeaker: a given Token speaks; an Actor alone gets one of its Tokens on the viewed Scene.
    foundry.ChatMessage.getSpeaker = ({actor, token}) => {
      const speaking = token ?? actor.getActiveTokens()[0];
      return {scene: speaking.parent.id, token: speaking.id, actor: actor.id};
    };
    const result = projectResolutionResultForDisclosure({...publicResult(), source: {actorId: "hero", actorRef: "Actor.hero",
      tokenId: acting.id, tokenRef: acting.uuid}}, DISCLOSURE_CLASSIFICATIONS.BROADCAST_SAFE);
    const publish = createFoundryV14ChatCardAdapter(foundry);
    await publish({resolutionId: "resolution:card", initiatorUserId: "player-a", messageMode: "public", actor: hero,
      action: {id: "strike"}, result});
    assert.deepEqual(foundry.created[0].speaker, {scene: "qa3", token: "acting-token", actor: "hero"});
    await publish({resolutionId: "resolution:card", initiatorUserId: "player-a", messageMode: "public", actor: hero,
      action: {id: "strike"}, result: {...result, source: {actorId: "hero"}}});
    assert.deepEqual(foundry.created[1].speaker, {scene: "test", token: "viewed-token", actor: "hero"},
      "with no source Token, Foundry picks as before");
  });

test("a GM-hidden creature's public card does not name it; a whispered one does", async t => {
  const previous = globalThis.fromUuidSync;
  t.after(() => { globalThis.fromUuidSync = previous; });
  const token = {id: "t", uuid: "Scene.s.Token.t", hidden: true};
  globalThis.fromUuidSync = uuid => (uuid === token.uuid ? token : null);
  const foundry = fakeFoundry();
  const publish = createFoundryV14ChatCardAdapter(foundry);
  const speaker = async messageMode => {
    await publish({resolutionId: "resolution:card", initiatorUserId: "gm-a", messageMode, actor: {id: "assassin", name: "Assassin"},
      action: {id: "shortbow"}, result: {...publicResult(), source: {actorRef: "Actor.assassin", tokenRef: token.uuid}}});
    return foundry.created.at(-1).speaker;
  };
  assert.deepEqual(await speaker("public"), {scene: null, actor: null, token: null, alias: "Someone"});
  assert.deepEqual(await speaker("gm"), {actor: "assassin", alias: "Assassin"}, "only GMs read it");
  token.hidden = false;
  assert.deepEqual(await speaker("public"), {actor: "assassin", alias: "Assassin"});
});

test("a GM-hidden creature in an area is not named or linked on its card", async t => {
  const previous = globalThis.fromUuidSync;
  t.after(() => { globalThis.fromUuidSync = previous; });
  globalThis.fromUuidSync = uuid => ({"Actor.goblin": {hidden: false}, "Actor.orc": {hidden: true}})[uuid] ?? null;
  const foundry = fakeFoundry();
  let shown;
  const publish = createFoundryV14ChatCardAdapter({...foundry, renderTemplate: async (_path, view) => { shown = view.targets; return ""; }});
  await publish({resolutionId: "resolution:card", initiatorUserId: "player-a", messageMode: "public", actor: {id: "hero"},
    action: {id: "slow"}, result: publicResult()});
  assert.deepEqual(shown.map(target => [target.name, target.uuid]), [["Goblin", "Actor.goblin"], [null, null]]);
});

test("the card of an area that reached nobody says so; not one that stays behind, does nothing to creatures or reached somebody", async () => {
  const foundry = fakeFoundry();
  let shown;
  const publish = createFoundryV14ChatCardAdapter({...foundry, renderTemplate: async (_path, view) => { shown = view.emptyArea; return ""; }});
  const said = async (definition, targets=[]) => {
    await publish({resolutionId: "resolution:card", initiatorUserId: "player-a", messageMode: "public", actor: {id: "hero"},
      action: {id: "burst", system: {definition: {targeting: {type: "area"}, area: {shape: "cone"}, ...definition}}}, result: {...publicResult(), outcomes: {}, targets}});
    return shown;
  };
  assert.equal(await said({damage: [{type: "fire"}]}), CHAT_OUTCOME_KEYS.emptyArea);
  assert.equal(await said({damage: [{type: "fire"}]}, [{id: "goblin", name: "Goblin"}]), undefined);
  assert.equal(await said({damage: [{type: "fire"}], area: {shape: "cube", persistence: {}}}), undefined, "a lasting area");
  assert.equal(await said({damage: [], effects: []}), undefined, "light alone");
  assert.equal(await said({damage: [{type: "fire"}], targeting: {type: "creature"}}), undefined);
});

test("setting a hidden area (a trap) is told to GMs only, whatever the message mode", async () => {
  const foundry = fakeFoundry();
  const publish = createFoundryV14ChatCardAdapter(foundry);
  const set = hidden => publish({resolutionId: "resolution:card", initiatorUserId: "gm-a", messageMode: "public", actor: {id: "dungeon"},
    action: {id: "darts", system: {definition: {area: {persistence: {...(hidden ? {hidden} : {})}}}}}, result: publicResult()});
  await set(true);
  await set(false);
  assert.deepEqual(foundry.created.map(card => card.whisper), [["gm-a"], []]);
});

test("the chat card adapter whispers a gm-mode card to the GMs and skips non-Action or unfinished results", async () => {
  const foundry = fakeFoundry();
  const publish = createFoundryV14ChatCardAdapter(foundry);
  const base = {resolutionId: "resolution:card", initiatorUserId: "player-a", actor: {id: "hero"}, action: {id: "strike"}};
  await publish({...base, messageMode: "gm", result: {...publicResult(), rolls: []}});
  assert.deepEqual(foundry.created[0].whisper, ["gm-a"]);
  assert.deepEqual(foundry.created[0].rolls, [], "a gm-mode Action has no public rolls to attach");

  assert.equal((await publish({...base, action: null, messageMode: "public", result: publicResult()})).posted, false,
    "movement and other non-Action resolutions post nothing");
  assert.equal((await publish({...base, messageMode: "public", result: {...publicResult(), status: "failed"}})).posted, false);
  assert.equal(foundry.created.length, 1);
});

test("a card's target link resolves only a Token this client can see", async t => {
  const {visibleTokenFor} = await import("../module/adapters/foundry-v14-chat-card-interactions.mjs");
  const tokens = {"Actor.seen": {token: {object: {visible: true, center: {x: 1, y: 2}}}},
    "Actor.unseen": {token: {object: {visible: false}}}, "Actor.linked": {token: null, getActiveTokens: () => [{visible: true}]},
    "Scene.s.Token.t": {object: {visible: true, center: {x: 5, y: 6}}}};
  const previous = globalThis.fromUuidSync;
  globalThis.fromUuidSync = uuid => tokens[uuid] ?? null;
  t.after(() => { globalThis.fromUuidSync = previous; });
  assert.deepEqual(visibleTokenFor("Actor.seen")?.center, {x: 1, y: 2});
  assert.equal(visibleTokenFor("Actor.unseen"), null);
  assert.equal(visibleTokenFor("Actor.linked")?.visible, true);
  assert.deepEqual(visibleTokenFor("Scene.s.Token.t")?.center, {x: 5, y: 6}, "a Token uuid resolves its placeable");
  assert.equal(visibleTokenFor("Actor.missing"), null);
  assert.equal(visibleTokenFor(undefined), null);
});

test("the card shows the acting creature's own check outcome, and nothing for an Action without one", () => {
  const card = check => createResolutionCardViewModel({...publicResult(), outcomes: {...publicResult().outcomes, check}}).check;
  assert.deepEqual(card({success: true}), {label: CHAT_OUTCOME_KEYS.checkSuccess, tone: "success"});
  assert.deepEqual(card({success: false}), {label: CHAT_OUTCOME_KEYS.checkFailure, tone: "failure"});
  assert.equal(card(null), null);
});

test("Immune floats over a target given a condition it is immune to, unless the condition never reached it", async () => {
  const {floatingOutcomes, immuneOutcomes} = await import("../module/adapters/foundry-v14-chat-card-adapter.mjs");
  const view = {targets: [
    {name: "Golem", uuid: "Actor.golem", attack: null, save: {label: CHAT_OUTCOME_KEYS.saveFailure}},
    {name: "Saver", uuid: "Actor.saver", attack: null, save: {label: CHAT_OUTCOME_KEYS.saveSuccess}},
    {name: "Goblin", uuid: "Actor.goblin", attack: null, save: {label: CHAT_OUTCOME_KEYS.saveFailure}},
    {name: null, uuid: null, attack: null, save: null}]};
  const hold = {system: {definition: {effects: [{type: "condition", conditionId: "paralyzed", saveOutcomePolicy: "failure"}]}}};
  const actors = {"Actor.golem": ["paralyzed"], "Actor.saver": ["paralyzed"], "Actor.goblin": []};
  const resolve = uuid => ({getConditionImmunities: () => actors[uuid] ?? []});
  assert.deepEqual(immuneOutcomes(view, hold, resolve), [{uuid: "Actor.golem", label: CHAT_OUTCOME_KEYS.immune}],
    "the saver resisted it anyway; the goblin is not immune; a hidden target is not named");
  const checked = {targets: [{...view.targets[1], save: {label: CHAT_OUTCOME_KEYS.checkSuccess}}]};
  assert.deepEqual(immuneOutcomes(checked, hold, resolve), [], "nor one whose check in the save's place succeeded");
  assert.deepEqual(floatingOutcomes(checked), [{uuid: "Actor.saver", label: CHAT_OUTCOME_KEYS.checkSuccess}]);
  assert.deepEqual(immuneOutcomes({targets: [{...view.targets[0], attack: {label: CHAT_OUTCOME_KEYS.miss}}]}, hold, resolve), [], "a miss");
  assert.deepEqual(immuneOutcomes(view, {system: {definition: {effects: []}}}, resolve), []);
});

test("damage floats with its types, in the colour of the first", async t => {
  const floats = [];
  setGlobals(t, {canvas: {ready: true, interface: {createScrollingText: async (origin, text, options) => { floats.push({text, fill: options.fill}); }}},
    CONST: {TEXT_ANCHOR_POINTS: {CENTER: 0, TOP: 1, BOTTOM: 2}},
    game: {i18n: {has: key => key !== "WILDPATH.DAMAGE.Eldritch-fire", localize: key => key.split(".").pop()}, user: {isGM: true}}});
  const {floatHealthChange} = await import("../module/applications/floating-text.mjs");
  const actor = {getActiveTokens: () => [{center: {x: 0, y: 0}, h: 100, visible: true, document: {}}]};
  floatHealthChange(actor, -8, ["fire"]);
  floatHealthChange(actor, -12, ["slashing", "fire"]);
  floatHealthChange(actor, 3);
  floatHealthChange(actor, -2, ["eldritch-fire"]);
  assert.deepEqual(floats, [{text: "−8 Fire", fill: 0xff7722}, {text: "−12 Slashing, Fire", fill: 0xdd3333}, {text: "+3", fill: 0x33cc66},
    {text: "−2 Eldritch Fire", fill: 0xdd3333}], "a homebrew type with no lang key by its id");
});

test("combat sounds: what a player sees float is heard once, by damage type, and never for a creature they can't see", async () => {
  const {playCue, soundsFromForm} = await import("../module/applications/combat-sounds.mjs");
  const {floatText} = await import("../module/applications/floating-text.mjs");
  const played = [], before = Object.fromEntries(["game", "foundry", "canvas", "CONST"].map(key => [key, globalThis[key]]));
  const values = {hearCombatSounds: true, combatSounds: {damage: ["hit-a.ogg", "hit-b.ogg"], "damage-fire": ["fire.ogg"], miss: ["miss.ogg"]}};
  globalThis.game = {settings: {get: (_scope, key) => values[key]}};
  globalThis.foundry = {audio: {AudioHelper: {play: ({src, channel}, push) => { played.push([src, channel, push]); }}}};
  globalThis.canvas = {ready: true, interface: {createScrollingText: async () => {}}};
  globalThis.CONST = {TEXT_ANCHOR_POINTS: {CENTER: 0, TOP: 1, BOTTOM: 2}};
  try {
    playCue(["damage-fire", "damage"], {now: 1000});
    playCue(["damage-fire", "damage"], {now: 1100});
    playCue(["damage-cold", "damage"], {now: 1100, random: () => 0.9});
    playCue(["healing"], {now: 1100});
    assert.deepEqual(played, [["fire.ogg", "interface", false], ["hit-b.ogg", "interface", false]], "an area is one sound; no file, no sound");
    playCue(["damage-fire"], {now: 1300});
    assert.equal(played.length, 3);
    const token = (visible, isSecret=false) => ({getActiveTokens: () => [{center: {x: 0, y: 0}, h: 100, visible, document: {isSecret}}]});
    floatText(token(false), "Miss", "miss");
    floatText(token(true, true), "Miss", "miss");
    assert.equal(played.length, 3, "unseen, unheard");
    floatText(token(true), "Miss", "miss");
    assert.equal(played.at(-1)[0], "miss.ogg");
    values.hearCombatSounds = false;
    playCue(["damage-fire"], {now: 9000});
    assert.equal(played.length, 4, "turned off");
    assert.deepEqual(soundsFromForm({"damage.0": "", "damage.1": "b.ogg", "damage-fire.0": "f.ogg", "miss.0": ""}), {damage: ["b.ogg"], "damage-fire": ["f.ogg"]});
  } finally {
    for ( const [key, value] of Object.entries(before) ) { if ( value === undefined ) delete globalThis[key]; else globalThis[key] = value; }
  }
});

test("a creature kept up at 0 Hit Points shows by what (Relentless Endurance), never the DC or roll", async () => {
  const {projectResolutionResultForDisclosure} = await import("../module/helpers/multiplayer-authority.mjs");
  const {createResolutionCardViewModel} = await import("../module/helpers/chat-card-view-model.mjs");
  const orc = {id: "orc", actorRef: "Actor.orc", name: "Orc"};
  const projected = projectResolutionResultForDisclosure({resolutionId: "r", targets: [orc],
    outcomes: {zeroHp: [{target: orc, name: "Relentless Rage", kept: true, dc: 15, total: 17}]}}, "broadcast-safe");
  assert.deepEqual(projected.outcomes.zeroHp, [{target: {id: "orc", actorRef: "Actor.orc", name: "Orc"}, name: "Relentless Rage", kept: true}]);
  assert.deepEqual(createResolutionCardViewModel(projected).targets[0].staysUp, {label: "WILDPATH.CHAT.Outcome.StaysUp", name: "Relentless Rage"});
});

test("a roll is open to a reroll for ten minutes", () => {
  assert.equal(isRecentRoll({timestamp: 1_000_000}, 1_000_000 + 9 * 60_000), true);
  assert.equal(isRecentRoll({timestamp: 1_000_000}, 1_000_000 + 11 * 60_000), false);
  assert.equal(isRecentRoll({}, 1_000_000), false);
});

test("the card names the conditions and effects an Action gave or ended, by target, and nothing of their rules", () => {
  const projected = projectResolutionResultForDisclosure({resolutionId: "resolution:effects", status: "completed",
    targets: [{id: "goblin", tokenId: "goblin", name: "Goblin", uuid: "Actor.goblin"}],
    outcomes: {effects: {mutationPlans: [
      {type: "conditionEffect", target: {id: "goblin", tokenId: "goblin", uuid: "Actor.goblin"}, conditionId: "poisoned", levels: 1,
        definition: {id: "poisoned"}, duration: {value: SECRET}},
      {type: "conditionEffect", target: {id: "goblin", tokenId: "goblin", uuid: "Actor.goblin"}, conditionId: "charmed", levels: -1},
      {type: "conditionEffect", target: {id: "goblin", tokenId: "goblin", uuid: "Actor.goblin"}, conditionId: "action:bless:blessed", levels: 1,
        definition: {custom: true, name: "Blessed", ruleElements: [{secret: SECRET}]}},
      {type: "durabilityDamage", target: {id: "goblin"}, amount: SECRET}]}}
  }, DISCLOSURE_CLASSIFICATIONS.BROADCAST_SAFE);
  assert.equal(JSON.stringify(projected).includes(SECRET), false, "no rules, durations or damage cross");
  const view = createResolutionCardViewModel(projected, {conditionNames: {poisoned: "WILDPATH.CONDITIONS.Poisoned"}});
  assert.deepEqual(view.targets[0].effects, [
    {label: "WILDPATH.CONDITIONS.Poisoned", conditionId: "poisoned", removed: false},
    {label: "charmed", conditionId: "charmed", removed: true},
    {label: "Blessed", conditionId: null, removed: false}]);
});

test("a target's pool is named on its card as players may read it; a hidden creature's is left out", async t => {
  const previous = globalThis.fromUuidSync;
  t.after(() => { globalThis.fromUuidSync = previous; });
  const actor = {system: {pools: [{id: "focus", label: "Focus Points"}, {id: "wand", label: "Wand of Storms"}]}, hiddenPoolNames: forPlayers => new Map(forPlayers ? [["wand", "Old stick"]] : [])};
  globalThis.fromUuidSync = uuid => ({"Actor.goblin": {hidden: false, actor}, "Actor.orc": {hidden: true, actor}})[uuid] ?? null;
  const foundry = fakeFoundry();
  let shown;
  const change = (creature, resourceId, amount) => ({target: {actorRef: `Actor.${creature}`}, resourceId, change: amount, left: SECRET});
  const result = projectResolutionResultForDisclosure({resolutionId: "resolution:pools", status: "completed",
    targets: [{id: "goblin", actorRef: "Actor.goblin", name: "Goblin"}, {id: "orc", actorRef: "Actor.orc", name: "Orc"}],
    outcomes: {pools: [change("goblin", "focus", 2), change("goblin", "wand", -1), change("orc", "focus", -1)]}}, DISCLOSURE_CLASSIFICATIONS.BROADCAST_SAFE);
  assert.equal(JSON.stringify(result).includes(SECRET), false);
  await createFoundryV14ChatCardAdapter({...foundry, renderTemplate: async (_path, view) => { shown = view.targets; return ""; }})({resolutionId: "resolution:pools",
    initiatorUserId: "player-a", messageMode: "public", actor: {id: "hero"}, action: {id: "drain"}, result});
  assert.deepEqual(shown.map(target => target.pools?.map(({label, name, amount}) => [label, name, amount]) ?? null), [[[CHAT_OUTCOME_KEYS.poolGained, "Focus Points", 2],
    [CHAT_OUTCOME_KEYS.poolLost, "Old stick", 1]], null]);
});
