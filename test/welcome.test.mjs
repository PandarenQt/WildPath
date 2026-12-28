import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {GUIDE_UUID, WELCOME_LINKS, registerGuideMenu, welcome} from "../module/applications/welcome.mjs";
import {isNewWorld, runMigrations} from "../module/helpers/migrations.mjs";
import {warnUnlitScene} from "../module/adapters/foundry-v14-scene-light.mjs";

const lang = JSON.parse(readFileSync("lang/en.json", "utf8"));

function world({version=0, actors=[], items=[]}={}) {
  const stored = {migrationVersion: version, contentStamp: ""};
  const user = {id: "gm", isGM: true};
  const told = [];
  const posted = [];
  return {told, posted, ui: {notifications: {info: text => told.push(text)}},
    ChatMessage: {create: async data => { posted.push(data); }, getWhisperRecipients: () => [user]},
    game: {user, users: {activeGM: user}, actors, items, modules: [], i18n: {localize: key => key, format: key => key},
      settings: {get: (_scope, key) => stored[key], set: async (_scope, key, value) => { stored[key] = value; }}}};
}

test("a new world's first start is quiet; a world with anything in it is told of its update", async () => {
  const migrations = [{version: 1, name: "one", run: async () => {}}];
  const fresh = world();
  assert.equal(isNewWorld(fresh.game), true);
  await runMigrations({...fresh, migrations});
  assert.deepEqual(fresh.told, []);
  assert.equal(isNewWorld(fresh.game), false, "its next start is no first one");
  const old = world({actors: [{id: "pia"}]});
  assert.equal(isNewWorld(old.game), false);
  await runMigrations({...old, migrations});
  assert.deepEqual(old.told, ["WILDPATH.MIGRATION.Start", "WILDPATH.MIGRATION.Done"]);
  assert.equal(isNewWorld(world({version: 8}).game), false, "an emptied world that has run before");
});

test("the welcome card is whispered to the GMs by the active one, and each link is a heading of the guide", async () => {
  const fresh = world();
  await welcome(fresh);
  assert.equal(fresh.posted.length, 1);
  assert.deepEqual([fresh.posted[0].whisper, fresh.posted[0].flags.wildpath.welcome], [["gm"], true]);
  const other = world();
  other.game.users.activeGM = {id: "another"};
  await welcome(other);
  assert.deepEqual(other.posted, []);
  const guide = JSON.parse(readFileSync("packs/_source/guide/wildpath-guide.json", "utf8"));
  assert.equal(GUIDE_UUID, `Compendium.wildpath.guide.JournalEntry.${guide._id}`);
  for ( const [key, uuid] of Object.entries(WELCOME_LINKS) ) {
    assert.ok(fresh.posted[0].content.includes(`@UUID[${uuid}]{WILDPATH.WELCOME.${key}Link}`));
    assert.ok(lang.WILDPATH.WELCOME[key] && lang.WILDPATH.WELCOME[`${key}Link`], key);
    const [, id, slug] = /JournalEntryPage\.(\w+)(?:#(.+))?$/u.exec(uuid);
    const page = guide.pages.find(entry => entry._id === id);
    assert.ok(page, uuid);
    if ( slug ) assert.ok([...page.text.content.matchAll(/<h2>([^<]*)<\/h2>/gu)].some(([, text]) => text.toLowerCase().replaceAll(" ", "-") === slug), uuid);
    else assert.equal(page.name, lang.WILDPATH.WELCOME[`${key}Link`]);
  }
});

test("the settings window's guide button opens the guide, for players too", async t => {
  const before = {foundry: globalThis.foundry, game: globalThis.game, fromUuid: globalThis.fromUuid};
  t.after(() => Object.assign(globalThis, before));
  let menu = null;
  const opened = [];
  globalThis.foundry = {applications: {api: {ApplicationV2: class {}}}};
  globalThis.game = {settings: {registerMenu: (_scope, _key, data) => { menu = data; }}};
  globalThis.fromUuid = async uuid => ({sheet: {render: () => opened.push(uuid)}});
  registerGuideMenu();
  assert.equal(menu.restricted, false);
  await new menu.type().render(true);
  assert.deepEqual(opened, [GUIDE_UUID]);
});

test("the GM is told once of a Scene that nothing lights; not of a dark, a lit or a visionless one", t => {
  const before = {game: globalThis.game, ui: globalThis.ui};
  t.after(() => Object.assign(globalThis, before));
  t.mock.method(console, "warn", () => {});
  const warnings = [];
  globalThis.ui = {notifications: {warn: text => warnings.push(text)}};
  const view = (uuid, changes={}, isGM=true) => {
    globalThis.game = {user: {isGM}, i18n: {format: key => key}};
    warnUnlitScene({uuid, tokenVision: true, environment: {darknessLevel: 0, globalLight: {enabled: false}}, lights: new Map(), tokens: [], ...changes});
  };
  view("Scene.new", {}, false);
  assert.deepEqual(warnings, [], "a player is not told");
  view("Scene.new");
  view("Scene.new");
  assert.deepEqual(warnings, ["WILDPATH.NOTICE.SceneUnlit"]);
  view("Scene.day", {environment: {darknessLevel: 0, globalLight: {enabled: true}}});
  view("Scene.night", {environment: {darknessLevel: 1, globalLight: {enabled: false}}});
  view("Scene.lamp", {lights: new Map([["lamp", {}]])});
  view("Scene.torch", {tokens: [{light: {bright: 0, dim: 0}}, {light: {bright: 20, dim: 40}}]});
  view("Scene.landing", {tokenVision: false});
  warnUnlitScene(null);
  assert.equal(warnings.length, 1);
});
