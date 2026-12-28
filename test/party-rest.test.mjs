import {test} from "node:test";
import assert from "node:assert/strict";
import {announceRest, offerRestPicks, partyMembers, registerPartyRest, REST_PICKS_QUERY, restActor, restParty, restedLately} from "../module/applications/party-rest.mjs";
import {restoreGlobals} from "./fixtures/restore-globals.mjs";

test("a party rest rests each player character, then moves the world's time on by its hours", async () => {
  const rested = [];
  const actor = (name, type, owned) => ({name, type, hasPlayerOwner: owned, rest: async kind => rested.push(`${name}:${kind}`)});
  const party = partyMembers([actor("Ana", "character", true), actor("Goblin", "npc", false), actor("Hireling", "character", false)]);
  assert.deepEqual(party.map(entry => entry.name), ["Ana"]);
  // A summoned creature is never in the party, a copy of a player character included (Q137 (f)); a companion is.
  const copy = {...actor("Ana (Simulacrum)", "character", true), system: {companion: {kind: "summon", controllers: ["Actor.ana"]}}};
  const sidekick = {...actor("Kit", "character", true), system: {companion: {kind: "sidekick", controllers: []}}};
  assert.deepEqual(partyMembers([copy, sidekick]).map(entry => entry.name), ["Kit"]);
  const advanced = [];
  await restParty("longRest", {actors: party, time: {advance: async seconds => advanced.push(seconds)}});
  assert.deepEqual([rested, advanced], [["Ana:longRest"], [8 * 3600]]);
  assert.deepEqual(await restParty("nap", {actors: party, time: {advance: async () => advanced.push(0)}}), [], "no such rest");
});

test("a party rest names only the creatures that rested: not one a Forbid barred (rest returned false)", async () => {
  const actor = (name, barred) => ({name, type: "character", hasPlayerOwner: true, rest: async () => !barred});
  const advanced = [];
  const rested = await restParty("longRest", {actors: [actor("Ana", false), actor("Copy", true), actor("Bo", false)],
    time: {advance: async seconds => advanced.push(seconds)}});
  assert.deepEqual(rested.map(entry => entry.name), ["Ana", "Bo"]);
  assert.deepEqual(advanced, [8 * 3600], "the world's time still moves on");
});

test("after a Long Rest a creature's own player is asked what it changes, on their client; no one when it has nothing to change", async t => {
  restoreGlobals(t, "game", "CONFIG", "fromUuidSync", "Hooks");
  const paladin = {id: "class", name: "Paladin", flags: {wildpath: {training: ["masteries:longsword"]}}};
  const mastery = {id: "wm", name: "Weapon Mastery", flags: {wildpath: {grantedBy: "class", restSwap: {pool: ["masteries:*"]}}}};
  const asked = [];
  const user = (id, extra) => ({id, active: true, isGM: false, query: async (name, data) => asked.push(`${id}:${name}:${data.actorUuid}`), ...extra});
  const actor = (extra={}) => ({id: "ana", uuid: "Actor.ana", name: "Ana", items: [paladin, mastery], testUserPermission: () => true,
    rest: async () => true, ...extra});
  const [gm, bo, ana] = [user("gm", {isGM: true}), user("bo"), user("ana", {character: {id: "ana"}})];
  const at = (me, users) => { globalThis.game = {user: me, users: new Map(users.map(each => [each.id, each]))}; };
  const here = [];
  const ask = async each => here.push(each.name);
  const query = `${REST_PICKS_QUERY}:Actor.ana`;
  at(gm, [gm, bo, ana]);
  await restParty("longRest", {actors: [actor()], time: null});
  await restParty("shortRest", {actors: [actor()], time: null});
  await restParty("longRest", {actors: [actor({restBenefits: () => false}), actor({rest: async () => false}), actor({items: [paladin]})], time: null});
  assert.deepEqual(asked, [`ana:${query}`], "once: not after a Short Rest, a rest without benefit or barred, nor with nothing to change");
  at(gm, [gm, bo]);
  await offerRestPicks(actor(), {party: true, ask});
  assert.deepEqual(asked.splice(0), [`ana:${query}`, `bo:${query}`], "else another player who owns it");
  at(gm, [gm, user("observer", {character: {id: "ana"}}), bo]);
  await offerRestPicks(actor({testUserPermission: each => each.id === "bo"}), {party: true, ask});
  assert.deepEqual(asked.splice(0), [`bo:${query}`], "not one whose character it is but who only observes it");
  at(gm, [gm, {...ana, active: false}]);
  await offerRestPicks(actor(), {party: true, ask});
  assert.deepEqual(here, [], "with none connected, a Party Rest asks no one");
  await offerRestPicks(actor(), {ask});
  at(bo, [gm, bo, ana]);
  await offerRestPicks(actor(), {ask});
  assert.deepEqual([here, asked], [["Ana", "Ana"], []], "from its sheet: whoever took the rest");
  // On the player's client: only a GM's question, about a creature of theirs.
  globalThis.CONFIG = {queries: {}};
  globalThis.Hooks = {on: () => {}};
  registerPartyRest();
  globalThis.fromUuidSync = () => ({isOwner: true, items: []});
  assert.deepEqual(globalThis.CONFIG.queries[REST_PICKS_QUERY]({actorUuid: "Actor.ana"}, {user: bo}), {ok: false});
  globalThis.fromUuidSync = () => ({isOwner: false});
  assert.deepEqual(globalThis.CONFIG.queries[REST_PICKS_QUERY]({actorUuid: "Actor.ana"}, {user: gm}), {ok: false});
});

test("the GM's party rest posts no chat line when a Forbid barred every party member", async t => {
  restoreGlobals(t, "Hooks", "game", "foundry", "ChatMessage");
  const posted = [];
  const controls = {tokens: {tools: {}}};
  const member = barred => ({name: "Ana", type: "character", hasPlayerOwner: true, rest: async () => !barred});
  globalThis.Hooks = {on: (hook, fn) => fn(controls)};
  globalThis.foundry = {utils: {escapeHTML: String}, applications: {api: {DialogV2: {wait: async () => "longRest"}}}};
  globalThis.ChatMessage = {getSpeaker: () => ({}), create: async message => posted.push(message.content)};
  for ( const barred of [true, false] ) {
    globalThis.game = {user: {isGM: true}, actors: [member(barred)], time: {advance: async () => {}},
      i18n: {localize: key => key, format: (key, data) => `${data.rest}: ${data.names}.`}};
    registerPartyRest();
    controls.tokens.tools.partyRest.onChange();
    await new Promise(resolve => setTimeout(resolve, 0));
  }
  assert.deepEqual(posted, ["WILDPATH.REST.Long: Ana."], "only the rest that named someone");
});

test("the card of a rest keeps a name with a <", async t => {
  restoreGlobals(t, "game", "foundry", "ChatMessage");
  const posted = [];
  globalThis.foundry = {utils: {escapeHTML: text => text.replaceAll("<", "&lt;").replaceAll(">", "&gt;")}};
  globalThis.game = {i18n: {localize: key => key, format: (_key, {names}) => names}};
  globalThis.ChatMessage = {getSpeaker: () => ({}), create: async ({content}) => posted.push(content)};
  await announceRest("shortRest", [{name: "Bob <the Bold>", hasPlayerOwner: true}]);
  assert.deepEqual(posted, ["Bob &lt;the Bold&gt;"]);
});

test("a Long Rest keeps the time it ended, and one less than 16 hours later is named, not refused", async t => {
  restoreGlobals(t, "game");
  globalThis.game = {time: {worldTime: 1000}};
  const actor = (name, benefits=true) => ({name, flags: {wildpath: {}}, items: [], restBenefits: () => benefits, rest: async () => true,
    async setFlag(_scope, key, value) { this.flags.wildpath[key] = value; }});
  const [ana, bo] = [actor("Ana"), actor("Bo", false)];
  assert.deepEqual(restedLately([ana]), [], "no Long Rest yet");
  await restParty("longRest", {actors: [ana, bo], time: {advance: async () => {}}});
  assert.deepEqual([ana.flags.wildpath.longRestAt, bo.flags.wildpath.longRestAt], [1000 + (8 * 3600), undefined], "it ends 8 hours on; none without a benefit");
  const at = hours => restedLately([ana, bo], 1000 + (hours * 3600)).map(entry => entry.name);
  assert.deepEqual([at(8), at(23), at(24)], [["Ana"], ["Ana"], []]);
  await restActor("shortRest", ana);
  assert.equal(ana.flags.wildpath.longRestAt, 1000 + (8 * 3600));
});
