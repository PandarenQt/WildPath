import {test} from "node:test";
import assert from "node:assert/strict";
import {concentrationView, endConcentration} from "../module/adapters/foundry-v14-concentration.mjs";
import {actionBarContext} from "../module/helpers/action-bar-context.mjs";
import {renderConfigurationPreview} from "../module/adapters/foundry-v14-prompt-adapter.mjs";

const i18n = {localize: key => ((key === "WILDPATH.AREA.Concentrating") ? "Concentrating: {area}" : key), format: (key, data) => `${key}|${Object.values(data).join("|")}`};
const effect = (id, sourceRef, more={}) => ({id, uuid: `E.${id}`, name: id, img: `${id}.webp`, ...more,
  flags: {wildpath: {conditionEffect: {concentration: {sourceRef}}, ...more.flags}}});
const creature = (id, effects=[]) => {
  const actor = {id, uuid: `Actor.${id}`, name: id, effects, items: [], deleted: [], testUserPermission: user => user.id === id,
    async deleteEmbeddedDocuments(_type, ids) { this.deleted.push(...ids); }};
  return actor;
};

test("the chip names the spell from an ally's effect, or from the caster's marker, which is then no condition of its own", () => {
  globalThis.fromUuidSync = uuid => ((uuid === "Actor.cleric.Item.bless") ? {name: "Bless"} : null);
  // As an Action writes it: the caster's Token sustains it, its Item is where it came from.
  const blessed = effect("Blessed", "token:t1", {isTemporary: true, duration: {remaining: 9, label: "9 Rounds"}});
  blessed.flags.wildpath.conditionEffect.concentration.originRef = "uuid:Actor.cleric.Item.bless";
  const cleric = creature("cleric");
  assert.deepEqual(concentrationView(cleric, [{holder: creature("ally", [blessed]), effect: blessed}], i18n),
    {name: "Bless", img: "Blessed.webp", remaining: "9 Rounds", markers: [], cast: ""});
  const marker = effect("m", "token:t1", {name: "Concentrating: Fog Cloud", flags: {concentrationMarker: true}});
  cleric.effects = [marker, effect("Dodging", null)];
  const view = concentrationView(cleric, [{holder: cleric, effect: marker}], i18n);
  assert.deepEqual([view.name, view.markers], ["Fog Cloud", ["m"]]);
  assert.deepEqual(actionBarContext({actor: cleric, without: view.markers}).conditions.map(entry => entry.id), ["Dodging"]);
  assert.equal(concentrationView(cleric, [], i18n), null);
  // A homebrew Action without a label once left a marker of only the prefix, which Foundry stores trimmed.
  const blank = effect("b", "token:t1", {name: "Concentrating:", flags: {concentrationMarker: true}});
  assert.equal(concentrationView(cleric, [{holder: cleric, effect: blank}], i18n).name, "");
});

test("its owner ends it on every creature, through the active GM; anyone else is refused", async () => {
  const cleric = creature("cleric");
  const held = effect("Blessed", "uuid:Actor.cleric.Item.bless");
  const ally = creature("ally", [held]);
  globalThis.fromUuid = async uuid => ((uuid === cleric.uuid) ? cleric : null);
  const asked = [];
  const game = {user: {id: "gm"}, users: {activeGM: {id: "gm", query: async (...args) => { asked.push(args); return {ok: true}; }}}, actors: [cleric, ally], scenes: [], i18n};
  assert.deepEqual(await endConcentration(cleric.uuid, {id: "thief"}, game), {ok: false});
  assert.deepEqual(await endConcentration("Actor.gone", {id: "cleric"}, game), {ok: false});
  assert.deepEqual(ally.deleted, []);
  assert.deepEqual(await endConcentration(cleric.uuid, {id: "cleric"}, game), {ok: true});
  assert.deepEqual(ally.deleted, ["Blessed"]);
  ally.effects = [];
  assert.deepEqual(await endConcentration(cleric.uuid, {id: "cleric"}, game), {ok: true}, "over meanwhile: nothing failed");
  assert.deepEqual(await endConcentration(cleric.uuid, {id: "cleric"}, {...game, user: {id: "cleric"}}), {ok: true});
  assert.deepEqual(asked, [["wildpath.endConcentration", {actorUuid: cleric.uuid}, {timeout: 15000}]]);
});

test("the choices preview warns only for a spell that starts a concentration, while one is running", () => {
  const spell = {schemaVersion: 1, id: "s", label: "S", costs: {allOf: []}, concentration: {}};
  const {concentration: _none, ...plain} = spell;
  globalThis.game = {i18n};
  const shown = (definition, concentration) => renderConfigurationPreview({definition, actorSystem: {}, choices: {}, concentration});
  assert.match(shown(spell, "Bless"), /CONCENTRATION\.Ends\|Bless/);
  assert.doesNotMatch(shown(spell, null), /CONCENTRATION/);
  assert.doesNotMatch(shown(plain, "Bless"), /CONCENTRATION/);
  delete globalThis.game;
});
