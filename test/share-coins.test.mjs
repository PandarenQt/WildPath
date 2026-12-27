import {test} from "node:test";
import assert from "node:assert/strict";
import {askAndShare, shareCoins} from "../module/applications/share-coins.mjs";

const character = (name, currency, update) => {
  const actor = {name, type: "character", hasPlayerOwner: true, system: {currency}};
  actor.update = update ?? (async data => { actor.system.currency = data["system.currency"]; });
  return actor;
};

test("shared coins are added to each purse as they are; a write that fails gives nobody any", async () => {
  const ana = character("Ana", {pp: 0, gp: 30, ep: 2, sp: 0, cp: 0});
  const bo = character("Bo", {pp: 1, gp: 0, ep: 0, sp: 4, cp: 0});
  assert.deepEqual(await shareCoins({gp: 21}, [ana, bo]), {share: {pp: 0, gp: 10, ep: 0, sp: 5, cp: 0}, left: 0});
  assert.deepEqual([ana.system.currency, bo.system.currency],
    [{pp: 0, gp: 40, ep: 2, sp: 5, cp: 0}, {pp: 1, gp: 10, ep: 0, sp: 9, cp: 0}], "no purse is changed into platinum");
  const broken = character("Cal", {}, async () => { throw new Error("refused"); });
  await assert.rejects(shareCoins({gp: 30}, [ana, bo, broken]), /refused/);
  assert.deepEqual([ana.system.currency.gp, bo.system.currency.gp], [40, 10], "put back, so sharing again pays each once");
});

test("the tool shares among the characters ticked, says so in the chat, and does nothing when closed or with too little", async t => {
  const saved = {foundry: globalThis.foundry, game: globalThis.game};
  t.after(() => Object.assign(globalThis, saved));
  let answer = null;
  let content = "";
  globalThis.foundry = {applications: {api: {DialogV2: {input: async config => { content = config.content; return answer; }}}},
    utils: {escapeHTML: text => text.replaceAll("<", "&lt;")}};
  globalThis.game = {i18n: {localize: key => key.split(".").at(-1), format: (key, data) => `${key.split(".").at(-1)} ${Object.values(data).join(" | ")}`}};
  const empty = () => ({pp: 0, gp: 0, ep: 0, sp: 0, cp: 0});
  const ana = character("<i>Ana", empty());
  const bo = character("Bo", empty());
  const cal = character("Cal", empty());
  const ogre = {name: "Ogre", type: "npc", hasPlayerOwner: true, system: {}};
  const chat = [];
  const warned = [];
  const run = value => {
    answer = value;
    return askAndShare({game: {actors: [ana, ogre, bo, cal]}, ChatMessage: {create: async data => chat.push(data.content)},
      ui: {notifications: {warn: text => warned.push(text), error: assert.fail}}});
  };
  await run(null);
  assert.ok(content.includes("&lt;i>Ana") && !content.includes("Ogre"));
  await run({gp: 5});
  await run({cp: 1, "character.0": true, "character.1": true});
  assert.deepEqual([chat, warned], [[], ["Nothing", "Nothing"]], "nobody ticked, or fewer coins than characters");
  await run({pp: null, gp: 5, sp: 0, cp: 1, "character.0": true, "character.1": true, "character.2": false});
  assert.deepEqual([ana.system.currency, bo.system.currency, cal.system.currency],
    [{pp: 0, gp: 2, ep: 0, sp: 5, cp: 0}, {pp: 0, gp: 2, ep: 0, sp: 5, cp: 0}, empty()]);
  assert.deepEqual(chat, ["<p>Done 2 gp, 5 sp | &lt;i>Ana, Bo</p><p>Left 1 cp</p>"]);
});
