import {test} from "node:test";
import assert from "node:assert/strict";
import {landingOf, landingPageContext, landingSceneChanges, withLink} from "../module/helpers/landing-page.mjs";

const GM = {isGM: true};
const PLAYER = {isGM: false};
const LEVELS = ["NONE", "LIMITED", "OBSERVER", "OWNER"];
/** `level`: what the player has; the GM may do anything. */
const allows = level => (user, needed) => user.isGM || (LEVELS.indexOf(level) >= LEVELS.indexOf(needed));
const hero = (name, level, more={}) => ({uuid: `Actor.${name}`, name, img: `${name}.webp`, items: [], effects: [], testUserPermission: allows(level),
  system: {resources: {health: {value: 5, max: 20}}}, ...more});
const documents = {
  "Scene.map": {documentName: "Scene", name: "Map", testUserPermission: allows("OBSERVER")},
  "JournalEntry.secret": {documentName: "JournalEntry", name: "Secret", testUserPermission: allows("NONE")},
  "Compendium.a.b": {documentName: "Item", name: "Guide", pack: "open"},
  "Compendium.c.d": {documentName: "Item", name: "Hidden guide", pack: "closed"}
};
documents["JournalEntry.secret.JournalEntryPage.p"] = {documentName: "JournalEntryPage", name: "Page", testUserPermission: allows("OBSERVER"),
  parent: documents["JournalEntry.secret"]};
const context = (user, {landing={}, party=[], ...more}={}) => landingPageContext({user, party, players: [PLAYER],
  scene: {name: "Goblin ambush camp", navName: "Camp", flags: {wildpath: {landing: {enabled: true, ...landing}}}},
  resolve: uuid => documents[uuid] ?? null, packVisible: pack => pack === "open", icon: type => type, ...more});

test("only a Scene marked for it is a landing page", () => {
  assert.equal(landingOf(null), null);
  assert.equal(landingOf({flags: {wildpath: {landing: {enabled: false, title: "Home"}}}}), null);
  assert.deepEqual(landingOf({flags: {wildpath: {landing: {enabled: true}}}}), {enabled: true});
});

test("marking a Scene turns its token vision off once; the GM may turn it back on", () => {
  const marks = {flags: {wildpath: {landing: {enabled: true}}}};
  assert.deepEqual(landingSceneChanges({name: "Camp"}, marks), {tokenVision: false});
  assert.deepEqual(landingSceneChanges({name: "Camp", ...marks}, marks), {});
  assert.deepEqual(landingSceneChanges({name: "Camp"}, {name: "Other"}), {});
});

test("its title never gives away the Scene's own name while it has a navigation name", () => {
  assert.equal(context(PLAYER).title, "Camp");
  assert.equal(context(PLAYER, {landing: {title: " Home "}}).title, "Home");
});

test("the party: in sidebar order, its classes, and Hit Points only for the owner and the GM", () => {
  const party = [hero("Bryn", "LIMITED", {sort: 2}), hero("Ash", "OWNER", {sort: 1,
    items: [{type: "class", name: "Fighter", system: {levels: 5}}, {type: "action", name: "Sword"}, {type: "class", name: "Wizard", system: {levels: 2}}]}),
    hero("Cor", "NONE", {sort: 3})];
  const seen = context(PLAYER, {party}).party;
  assert.deepEqual(seen.map(member => [member.name, member.classes, member.health?.percent ?? null, member.opens]),
    [["Ash", "Fighter 5 / Wizard 2", 25, true], ["Bryn", "", null, true], ["Cor", "", null, false]]);
  assert.deepEqual(context(GM, {party}).party.map(member => member.health?.value), [5, 5, 5]);
  assert.deepEqual(context(PLAYER, {party, landing: {party: false}}).party, []);
});

test("what an ally concentrates on shows to its owner and the GM only", () => {
  const marker = {id: "m", img: "aura.svg", name: "Concentrating: Bless", flags: {wildpath: {conditionEffect: {concentration: {}}}}};
  const party = [hero("Ash", "OWNER", {effects: [marker]}), hero("Bryn", "OBSERVER", {effects: [marker]})];
  const shown = user => context(user, {party, concentrationsOf: () => [{text: "Concentrating: Bless", img: null, markers: ["m"], cast: ""}]})
    .party.map(({conditions}) => conditions.map(({name}) => name).join());
  assert.deepEqual([shown(PLAYER), shown(GM)], [["Concentrating: Bless", ""], ["Concentrating: Bless", "Concentrating: Bless"]]);
});

test("a player gets buttons only for what they may open; the GM sees which those are not", () => {
  const landing = {links: [...Object.keys(documents), "Scene.deleted"]};
  assert.deepEqual(context(PLAYER, {landing}).links.map(link => link.name), ["Map", "Guide"]);
  assert.deepEqual(context(GM, {landing}).links.map(link => [link.name, link.closed, link.missing]), [["Map", false, false], ["Secret", true, false],
    ["Guide", false, false], ["Hidden guide", false, false], ["Page", true, false], ["", false, true]]);
});

test("dropping a document adds its button; dropping it again moves it last", () => {
  assert.deepEqual(withLink(undefined, "a"), ["a"]);
  assert.deepEqual(withLink(["a", "b"], "a"), ["b", "a"]);
});
