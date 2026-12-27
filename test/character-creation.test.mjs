import {test} from "node:test";
import assert from "node:assert/strict";
import {readdirSync, readFileSync} from "node:fs";

/* Making a character by dropping Items on the real sheet, with only the globals it, the level-up and the Ability Scores dialogs need. */
globalThis.Actor = class {};
class SheetBase {
  async _onDropItem(_event, item) { return this.actor.add(item.data); }
}
/** The answers of the dialogs as they open (a FormData, null for a closed one, or a function giving either), and the titles they opened with. */
const answers = [];
const opened = [];
const notices = [];
globalThis.foundry = {
  applications: {api: {HandlebarsApplicationMixin: Base => class extends Base {}, ApplicationV2: class {},
    DialogV2: {wait: async config => { opened.push(config.window.title); const answer = answers.shift(); return (typeof answer === "function" ? answer(config) : answer) ?? null; }}},
  sheets: {ActorSheetV2: SheetBase, ItemSheetV2: class {}}},
  data: {fields: {}, ActiveEffectTypeDataModel: class {}},
  documents: {Combat: class {}, Combatant: class {}},
  utils: {isEmpty: value => Object.keys(value).length === 0, escapeHTML: String,
    mergeObject: (original, other) => ({...original, flags: {wildpath: {grantedBy: other["flags.wildpath.grantedBy"]}}})}
};
globalThis.game = {i18n: {localize: key => key, format: (key, data) => `${key}:${data.name}`}, packs: [], settings: {get: () => false},
  items: {fromCompendium: data => data}};
globalThis.ui = {notifications: {info: message => void notices.push(message), warn: () => {}}};
globalThis.CONFIG = {WILDPATH: {ABILITIES: Object.fromEntries(["might", "agility", "fortitude", "wits", "intellect", "presence"].map(key => [key, {label: key}])),
  SKILLS: {}}};
const toughness = {name: "Toughness", type: "feature", system: {perLevel: 1}};
globalThis.fromUuid = async () => toughness;
globalThis.fromUuidSync = () => toughness;
const {default: WildPathActorSheet} = await import("../module/applications/actor-sheet.mjs");
const {actions} = WildPathActorSheet.DEFAULT_OPTIONS;

/** A character whose maximum counts its Fortitude at every level and each Item's `perLevel`, as the data model works it out. */
function character({value=10, fortitude=10, others=10}={}) {
  const items = Object.assign([], {get: id => items.find(item => item.id === id)});
  const scores = Object.fromEntries(Object.keys(CONFIG.WILDPATH.ABILITIES).map(key => [key, {value: key === "fortitude" ? fortitude : others}]));
  const health = {base: 10, value, perLevelFortitude: null, get max() {
    const level = items.reduce((sum, item) => sum + (item.system.levels ?? 0), 0);
    const counted = health.perLevelFortitude;
    return health.base + ((counted === null) ? 0 : (Math.floor((scores.fortitude.value - 10) / 2) - counted) * level)
      + (level * items.reduce((sum, item) => sum + (item.system.perLevel ?? 0), 0));
  }};
  const write = (target, data) => { for ( const [path, entry] of Object.entries(data) ) {
    const keys = path.split(".");
    keys.slice(0, -1).reduce((at, key) => (at[key] ??= {}), target)[keys.at(-1)] = entry;
  } };
  const updates = [];
  const actor = {uuid: "Actor.hero", name: "Hero", type: "character", items, effects: [], updates,
    system: {abilities: scores, resources: {health}}, forbidsActivity: () => false, recordsSettled: async () => {},
    toObject: () => ({system: {pools: []}}), getActiveTokens: () => [],
    update: async (data, options) => { updates.push(options); write(actor, data); },
    add: data => {
      const item = {flags: {}, ...structuredClone(data), id: `item-${items.length}`};
      item.update = async changes => write(item, changes);
      item.delete = async () => void items.splice(items.indexOf(item), 1);
      items.push(item);
      return item;
    },
    createEmbeddedDocuments: async (_type, list) => list.map(actor.add)};
  const sheet = Object.assign(Object.create(WildPathActorSheet.prototype), {actor});
  Object.defineProperty(sheet, "isEditable", {value: true});
  opened.length = notices.length = answers.length = 0;
  return {actor, sheet, hitPoints: () => [health.value, health.max], names: () => items.map(item => item.name),
    drop: (data, from={}) => sheet._onDropItem({}, {...data, data, parent: null, ...from})};
}
const form = values => Object.entries(values).reduce((data, [key, value]) => { data.set(key, String(value)); return data; }, new FormData());
const scoresForm = values => form({method: "array", ...Object.fromEntries(Object.entries({might: 15, agility: 13, fortitude: 14, wits: 12, intellect: 10, presence: 8,
  ...values}).map(([key, value]) => [`pick.${key}`, value]))});
const fighter = {name: "Fighter", type: "class", system: {levels: 1, hitDie: 10, identifier: "fighter", advancement: []}};
const soldier = {name: "Soldier", type: "background", system: {advancement: [{type: "improvement", level: 0, abilities: ["fortitude", "might"], points: 2, cap: 2}]}};
const dwarf = {name: "Dwarf", type: "species", system: {advancement: [{type: "grant", level: 0, items: ["toughness"]}]}};
const feat = {name: "Durable", type: "feature", system: {advancement: [{type: "improvement", level: 0, abilities: ["fortitude"], points: 1, cap: 1}]}};

test("a class, species, background or feat whose choices are closed is not added; confirmed, it is", async () => {
  const {drop, names} = character({others: 12});
  for ( const item of [fighter, dwarf, soldier, feat] ) assert.equal(await drop(item), null);
  assert.deepEqual(names(), []);
  assert.deepEqual(notices, ["Fighter", "Dwarf", "Soldier", "Durable"].map(name => `WILDPATH.LEVELUP.Closed:${name}`));
  answers.push(form({}), form({"s0.fortitude": 1}));
  assert.equal((await drop(fighter)).name, "Fighter");
  assert.equal((await drop(feat)).name, "Durable");
  assert.deepEqual(names(), ["Fighter", "Durable"]);
  assert.equal(notices.length, 4);
});

test("an Item moved here from another creature stays when its choices are closed, as its original is gone", async () => {
  const {drop, names} = character();
  const gone = [];
  await drop(feat, {parent: {documentName: "Actor", uuid: "Actor.other", isOwner: true, items: []}, effects: [{flags: {wildpath: {enchantment: {}}}}],
    delete: async () => void gone.push("original")});
  assert.deepEqual([gone, names(), notices], [["original"], ["Durable"], []]);
});

test("a character ends at full Hit Points whatever the order: scores after the class, a background with Fortitude, a Dwarf leveling", async () => {
  const {actor, sheet, drop, hitPoints} = character();
  answers.push(form({}));
  await drop(fighter);
  assert.deepEqual(hitPoints(), [10, 10]);
  answers.push(scoresForm());
  await actions.abilityScores.call(sheet);
  assert.deepEqual(hitPoints(), [12, 12]);
  answers.push(form({"s0.fortitude": 2}));
  await drop(soldier);
  assert.deepEqual(hitPoints(), [13, 13]);
  answers.push(form({}));
  await drop(dwarf);
  assert.deepEqual(hitPoints(), [14, 14]);
  answers.push(form({}));
  await actions.levelUp.call(sheet, {}, {dataset: {itemId: actor.items[0].id}});
  assert.deepEqual(hitPoints(), [24, 24], "6 for the Hit Die, 3 for Fortitude, 1 for its Toughness");
  assert.ok(actor.updates.at(-1).wildpath.notHealing);
});

test("a first class fills its creature's Hit Points; a hurt character stays hurt", async () => {
  const {actor, sheet, drop, hitPoints} = character({value: 4});
  answers.push(form({}), form({}));
  await drop(dwarf);
  assert.deepEqual(hitPoints(), [4, 10]);
  await drop(fighter);
  assert.deepEqual(hitPoints(), [11, 11]);
  actor.system.resources.health.value = 5;
  answers.push(form({}), scoresForm());
  await actions.levelUp.call(sheet, {}, {dataset: {itemId: actor.items.find(item => item.type === "class").id}});
  assert.deepEqual(hitPoints(), [11, 18], "the level's 6, not the 1 its Toughness adds");
  await actions.abilityScores.call(sheet);
  assert.deepEqual(hitPoints(), [11, 22], "Fortitude 14 raises the maximum alone");
});

test("damage taken while a window is open stays, closed or confirmed", async () => {
  const {actor, sheet, drop, hitPoints} = character();
  answers.push(form({}));
  await drop(fighter);
  const hurt = answer => () => { actor.system.resources.health.value = 1; return answer; };
  const full = () => { actor.system.resources.health.value = actor.system.resources.health.max; };
  const level = () => actions.levelUp.call(sheet, {}, {dataset: {itemId: actor.items[0].id}});
  for ( const open of [level, () => actions.abilityScores.call(sheet), () => drop(dwarf)] ) {
    full();
    answers.push(hurt(null));
    await open();
    assert.deepEqual(hitPoints(), [1, 10]);
  }
  full();
  answers.push(hurt(scoresForm()));
  await actions.abilityScores.call(sheet);
  assert.deepEqual(hitPoints(), [1, 12]);
  full();
  answers.push(hurt(form({})));
  await level();
  assert.deepEqual(hitPoints(), [9, 20], "the level's 8 alone");
});

test("a background dropped first asks for untouched ability scores before its own; closed, it is still added", async () => {
  const asked = async (scores, ...given) => {
    const {actor, drop, names} = character(scores);
    answers.push(...given);
    await drop(soldier);
    return [opened.map(title => title.split(":")[0].split(".")[1]), names(), actor.system.abilities.fortitude.value];
  };
  assert.deepEqual(await asked({}, scoresForm(), form({"s0.fortitude": 2})), [["ABILITYSCORES", "LEVELUP"], ["Soldier"], 16]);
  assert.deepEqual(await asked({}, null, form({"s0.fortitude": 2})), [["ABILITYSCORES", "LEVELUP"], ["Soldier"], 12]);
  assert.deepEqual(await asked({fortitude: 14}, form({"s0.fortitude": 2})), [["LEVELUP"], ["Soldier"], 16], "scores already set are kept");
});

test("a level 20 Barbarian's and Monk's ability scores rise by 4, to 25: shown in the window, no feat and no points asked", async () => {
  const folder = "packs/_source/";
  const packed = (pack, start) => JSON.parse(readFileSync(`${folder}${pack}/${readdirSync(folder + pack).find(file => file.startsWith(start))}`, "utf8"));
  const features = {phbbrbPrimalCham: packed("srd-items", "primal-champion-"), phbmnkBodyAndMin: packed("srd-items", "body-and-mind-")};
  const {fromUuid} = globalThis;
  globalThis.fromUuid = async uuid => features[uuid.split(".").pop()];
  try {
    const reach20 = async (name, scores) => {
      const {actor, sheet, names} = character({fortitude: 20, others: 18});
      for ( const [ability, value] of Object.entries(scores) ) actor.system.abilities[ability].value = value;
      const document = packed("srd-classes", `${name}-`);
      const owned = actor.add({...document, system: {...document.system, levels: 19, original: true}});
      let content;
      answers.push(config => { content = config.content; return form({}); });
      await actions.levelUp.call(sheet, {}, {dataset: {itemId: owned.id}});
      assert.equal(answers.length, 0);
      return {names: names().slice(1), content, scores: Object.fromEntries(Object.entries(actor.system.abilities).map(([key, {value}]) => [key, value]))};
    };
    const rest = {might: 18, agility: 18, wits: 18, intellect: 18, presence: 18, fortitude: 20};
    const barbarian = await reach20("barbarian", {might: 22});
    assert.deepEqual([barbarian.names, barbarian.scores], [["Primal Champion"], {...rest, might: 25, fortitude: 24}]);
    const monk = await reach20("monk", {agility: 20});
    assert.deepEqual([monk.names, monk.scores], [["Body and Mind"], {...rest, agility: 24, wits: 22}]);
    assert.match(monk.content, /IncreaseFixed/u);
    assert.doesNotMatch(monk.content, /<(?:input|select)/u);
  } finally {
    globalThis.fromUuid = fromUuid;
  }
});
