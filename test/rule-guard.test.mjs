import assert from "node:assert/strict";
import test from "node:test";

import {refuseBrokenRules, refuseLockedEnding, refusePlayerMechanics} from "../module/helpers/rule-guard.mjs";

const ward = {schemaVersion: 1, id: "ward", type: "Modifier", data: {domains: ["defense.ac"], value: 1}};
const broken = {schemaVersion: 1, id: "nope", type: "Nope"};
const documentWith = ruleElements => ({name: "Cloak", toObject: () => ({system: {ruleElements}})});
const told = () => {
  const messages = [];
  return {messages, ui: {notifications: {warn: text => messages.push(text)}}, game: {i18n: {format: (key, data) => `${key} ${JSON.stringify(data)}`}}};
};

test("an edit adding a broken rule is refused, with the problem in words", () => {
  const {messages, ui, game} = told();
  assert.equal(refuseBrokenRules(documentWith([ward]), [ward, broken], {ui, game}), true);
  assert.equal(messages.length, 1);
  assert.match(messages[0], /WILDPATH\.RULES\.Refused/);
  assert.match(messages[0], /Cloak/);
});

test("an edit that adds no problem passes, even on a list already broken", () => {
  const {messages, ui, game} = told();
  assert.equal(refuseBrokenRules(documentWith([ward]), undefined, {ui, game}), false, "the rules are not part of the edit");
  assert.equal(refuseBrokenRules(documentWith([ward]), [ward], {ui, game}), false);
  assert.equal(refuseBrokenRules(documentWith([broken]), [broken, ward], {ui, game}), false, "its old problem is not new");
  assert.equal(refuseBrokenRules(documentWith([broken]), [], {ui, game}), false, "removing the broken rule");
  assert.deepEqual(messages, []);
});

test("only a GM edits what a document does: its definition or RuleElements, nested or dotted; the rest is the player's", () => {
  const {messages, ui, game} = told();
  const player = {isGM: false};
  const refused = changes => refusePlayerMechanics({name: "Longsword"}, changes, player, {ui, game});
  assert.equal(refused({system: {definition: {label: "Vorpal"}}}), true);
  assert.equal(refused({"system.definition.damage": []}), true, "a dotted key");
  assert.equal(refused({system: {ruleElements: []}}), true);
  assert.equal(refused({"system.ruleElements": [ward]}), true);
  assert.equal(refused({"system.rarity": "veryRare"}), true, "a magic item's rarity, which picks its tier (Q108 (c))");
  assert.equal(refused({system: {rarity: "rare"}}), true);
  assert.match(messages[0], /WILDPATH\.RULES\.GmOnly.*Longsword/);
  assert.equal(refused({name: "My Sword", system: {description: "Shiny", active: true}}), false, "its name, text, being equipped");
  assert.equal(refused({"flags.wildpath.reactionPolicy": "always"}), false, "its reaction setting");
  assert.equal(refused({system: {definitionNotes: "x"}}), false, "a key that only starts the same");
  assert.equal(refusePlayerMechanics({name: "Longsword"}, {system: {definition: {}}}, {isGM: true}, {ui, game}), false, "the GM");
});

test("only a GM edits what gear is worth and how it is worn, and what a facility is; its count, wear and orders are the player's", () => {
  const {messages, ui, game} = told();
  const edit = (type, changes, isGM=false) => refusePlayerMechanics({name: "Chain Mail", type}, changes, {isGM}, {ui, game});
  for ( const field of ["weight", "price", "slot", "armor"] ) assert.equal(edit("gear", {system: {[field]: 1}}), true, field);
  assert.equal(edit("gear", {"flags.wildpath.metal": "no"}), true);
  for ( const field of ["kind", "level", "hirelings", "order"] ) assert.equal(edit("facility", {[`system.${field}`]: 1}), true, field);
  assert.match(messages[0], /GmOnlyFields.*Chain Mail/u);
  assert.equal(edit("gear", {name: "Old mail", system: {quantity: 2, active: true, attunement: "attuned"}}), false);
  assert.equal(edit("facility", {system: {size: "roomy", current: {order: "craft", craft: "Item.x"}}}), false, "enlarged, and its orders");
  assert.equal(edit("class", {system: {levels: 3}}), false, "a level-up");
  assert.equal(edit("gear", {system: {price: 5}}, true), false, "the GM");
});

test("a locked effect (metadata.locked) is one its player cannot end: deleting it or switching it off; a GM can", () => {
  const {messages, ui, game} = told();
  const player = {isGM: false};
  const prone = locked => ({name: "Prone", flags: {wildpath: {conditionEffect: {metadata: locked === undefined ? {} : {locked}}}}});
  assert.equal(refuseLockedEnding(prone(true), player, {ui, game}), true, "deleted");
  assert.equal(refuseLockedEnding(prone(true), player, {changes: {disabled: true}, ui, game}), true, "switched off");
  assert.match(messages[0], /WILDPATH\.RULES\.Locked.*Prone/);
  assert.equal(refuseLockedEnding(prone(true), player, {changes: {name: "Laughing"}, ui, game}), false, "another edit");
  assert.equal(refuseLockedEnding(prone(true), {isGM: true}, {ui, game}), false, "the GM");
  assert.equal(refuseLockedEnding(prone(true), null, {ui, game}), false, "no user");
  assert.equal(refuseLockedEnding(prone(), player, {ui, game}), false, "a Prone it may end");
  assert.equal(refuseLockedEnding(prone("true"), player, {ui, game}), false, "only true locks");
  assert.equal(refuseLockedEnding({name: "Prone"}, player, {ui, game}), false, "a status toggled by hand");
  assert.equal(messages.length, 2);
});

test("in an encounter a player can't take Prone off for free: the common Stand pays for it", () => {
  const {messages, ui, game} = told();
  const actor = {uuid: "Actor.hero", system: {}};
  Object.assign(game, {users: {activeGM: {id: "gm"}}, combats: [{started: true, combatants: [{actor}]}]});
  const lying = (type, parent=actor) => ({name: "Prone", parent, statuses: new Set([type]), system: {type}});
  const refused = (effect, options={}, user={isGM: false}) => refuseLockedEnding(effect, user, {ui, game, ...options});
  assert.equal(refused(lying("prone")), true, "deleted");
  assert.equal(refused(lying("prone"), {changes: {disabled: true}}), true, "switched off");
  assert.match(messages[0], /WILDPATH\.RULES\.StandUp/);
  assert.equal(refused(lying("prone"), {}, {isGM: true}), false, "the GM");
  assert.equal(refused(lying("prone"), {options: {wildpath: {endedBy: "damaged"}}}), false, "its own ending");
  assert.equal(refused(lying("poisoned")), false);
  assert.equal(refused(lying("prone", {uuid: "Actor.other", system: {}})), false, "a creature in no encounter");
  game.users.activeGM = null;
  assert.equal(refused(lying("prone")), false, "without a GM its own Actions end it on this client");
});

test("a locked effect's sheet edits that end it are refused; a move to a possessed body is no ending", () => {
  const {ui, game} = told();
  const player = {isGM: false};
  const prone = {name: "Prone", statuses: new Set(["prone"]), flags: {wildpath: {conditionEffect: {metadata: {locked: true}}}}};
  const refused = (changes, options) => refuseLockedEnding(prone, player, {changes, options, ui, game});
  assert.equal(refused({statuses: []}), true, "its status deselected");
  assert.equal(refused({statuses: ["prone", "restrained"]}), false, "a status added");
  assert.equal(refused({duration: {value: 1}}), true, "its duration shortened");
  assert.equal(refused({"duration.value": 0}), true, "a dotted duration key");
  assert.equal(refused({description: "x"}), false, "its text");
  assert.equal(refuseLockedEnding(prone, player, {options: {wildpath: {ended: false}}, ui, game}), false, "moved, not ended");
  assert.equal(refuseLockedEnding(prone, player, {options: {wildpath: {endedBy: "healed"}}, ui, game}), false, "its own endsWhen ending");
  assert.equal(refuseLockedEnding(prone, player, {options: {}, ui, game}), true, "deleted");
});

test("WildPathActiveEffect refuses a player's deletion or switching off of a locked effect", async () => {
  globalThis.ActiveEffect ??= class { async _preDelete() {} async _preUpdate() {} };
  globalThis.foundry ??= {utils: {getProperty: (object, path) => path.split(".").reduce((value, key) => value?.[key], object)}};
  globalThis.ui = told().ui;
  const {default: WildPathActiveEffect} = await import("../module/documents/active-effect.mjs");
  const effect = (locked) => Object.assign(Object.create(WildPathActiveEffect.prototype), {name: locked ? "Locked" : "Free",
    flags: {wildpath: {conditionEffect: {metadata: {locked}}}}, toObject: () => ({system: {}})});
  assert.equal(await effect(true)._preDelete({}, {isGM: false}), false);
  assert.notEqual(await effect(false)._preDelete({}, {isGM: false}), false);
  assert.notEqual(await effect(true)._preDelete({}, {isGM: true}), false);
  assert.notEqual(await effect(true)._preDelete({wildpath: {ended: false}}, {isGM: false}), false, "a move to a possessed body");
  assert.equal(await effect(true)._preUpdate({"duration.value": 0}, {}, {isGM: false}), false);
  assert.equal(await effect(true)._preUpdate({disabled: true}, {}, {isGM: false}), false);
  assert.notEqual(await effect(true)._preUpdate({disabled: true}, {}, {isGM: true}), false);
});
