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

test("a second species asks to replace the first, which goes once the new one's choices are made", async () => {
  const {DialogV2} = foundry.applications.api;
  const {packs} = game;
  const asked = [];
  let yes = false;
  DialogV2.confirm = async ({window: {title}, content}) => { asked.push([title, content]); return yes; };
  CONFIG.WILDPATH.SKILLS = {insight: {label: "Insight"}, perception: {label: "Perception"}};
  const senses = {type: "trait", level: 0, choices: [{count: 1, pool: ["skills:insight", "skills:perception"]}]};
  const alert = {uuid: "alert", name: "Alert", flags: {wildpath: {source: {identifier: "alert"}, prerequisites: {}}}};
  game.packs = [{documentName: "Item", getIndex: async () => [alert]}];
  const elf = {name: "Elf", type: "species", system: {advancement: [senses]}};
  const human = {name: "Human", type: "species", system: {advancement: [senses, {type: "choice", level: 0, count: 1, items: ["alert"]}]}};
  try {
    const {actor, drop, names} = character({others: 12});
    actor.system.skills = {insight: {proficiency: 1}, perception: {proficiency: 1}};
    actor.add({...elf, flags: {wildpath: {training: ["skills:insight", "skills:perception"]}}});
    actor.add({name: "Versatile", type: "feature", system: {}, flags: {wildpath: {grantedBy: "item-0"}}});
    actor.add({...alert, type: "feature", system: {}, _stats: {compendiumSource: "alert"}, flags: {wildpath: {...alert.flags.wildpath, grantedBy: "item-1"}}});
    actor.add({...soldier, flags: {wildpath: {training: ["skills:perception"]}}});
    const held = names();
    assert.equal(await drop(human), null);
    assert.deepEqual([names(), opened, notices], [held, [], []], "declined, nothing changes");
    assert.match(asked[0].join(), /SwapTitle.*Swap:Human/u);
    yes = true;
    let content;
    answers.push(config => { content = config.content; return null; });
    assert.equal(await drop(human), null);
    assert.deepEqual([names(), notices], [held, ["WILDPATH.LEVELUP.Closed:Human"]], "its choices closed, the first stays");
    assert.match(content, /value="skills:insight"/u, "a skill only the Elf gave can be chosen again");
    assert.doesNotMatch(content, /value="skills:perception"/u, "the background gives it still");
    assert.match(content, /value="alert"/u, "so can a feat its feature gave");
    answers.push(form({"s0.0": "skills:insight"}));
    assert.equal((await drop(human)).name, "Human");
    assert.ok(!names().includes("Elf"));
    assert.deepEqual(actor.items.find(item => item.name === "Human").flags.wildpath.training, ["skills:insight"]);
    asked.length = 0;
    await drop(human, {parent: actor});
    answers.push(form({"s0.fortitude": 2}));
    await drop(soldier);
    assert.deepEqual(asked, [], "a species moved on its own sheet and a background ask nothing");
  } finally {
    delete DialogV2.confirm;
    CONFIG.WILDPATH.SKILLS = {};
    game.packs = packs;
  }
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

test("starting equipment: one option's Items and coins or none, a pick of its own, and nothing for a multiclass", async () => {
  const packed = (pack, start) => JSON.parse(readFileSync(`packs/_source/${pack}/${readdirSync(`packs/_source/${pack}`).find(file => file.startsWith(start))}`, "utf8"));
  const goods = readdirSync("packs/_source/srd-items").map(file => JSON.parse(readFileSync(`packs/_source/srd-items/${file}`, "utf8")));
  const pack = {getIndex: async () => goods, getDocument: async id => document(id)};
  const document = id => {
    const data = goods.find(good => good._id === id);
    return data && {...data, id, pack: "wildpath.srd-items", inCompendium: true, parent: null, data};
  };
  const {fromUuid} = globalThis;
  globalThis.fromUuid = async uuid => document(uuid.split(".").pop());
  Object.assign(globalThis.game, {packs: Object.assign([], {get: () => pack}), items: {fromCompendium: ({data}) => structuredClone(data)}});
  const fighters = packed("srd-classes", "fighter-");
  const only = (source, type) => ({...source, system: {...source.system, advancement: source.system.advancement.filter(entry => entry.type === type)}});
  const take = async (source, answer, before=[]) => {
    const {actor, drop, names} = character({others: 12});
    actor.system.currency = {gp: 5, sp: 2};
    for ( const data of before ) actor.add(data);
    let content;
    answers.push(config => { content = config.content; return form(answer); });
    await drop(only(source, "equipment"));
    return {actor, content, names: names().slice(before.length + 1), gp: actor.system.currency.gp};
  };
  try {
    const armed = await take(fighters, {s0: "0"});
    assert.deepEqual(armed.names, ["Chain Mail", "Greatsword", "Flail", "Javelin", "Javelin (Thrown)", "Dungeoneer's Pack"], "a weapon with all its attacks");
    assert.deepEqual([armed.gp, armed.actor.system.currency.sp], [9, 2], "added to the coins it has");
    assert.ok(armed.actor.items.slice(1).every(item => !item.flags.wildpath.grantedBy), "its own, not its class's");
    const archer = await take(fighters, {s0: "1"});
    assert.equal(archer.actor.items.find(item => item.name === "Arrows").system.quantity, 20);
    assert.deepEqual([archer.names.includes("Longbow"), archer.gp], [true, 16]);
    const gold = await take(fighters, {s0: "2"});
    assert.deepEqual([gold.names, gold.gp], [[], 160]);
    const none = await take(fighters, {s0: "none"});
    assert.deepEqual([none.names, none.gp], [[], 5]);
    assert.equal(none.content.match(/type="radio"/gu).length, 4, "three options and none");
    // Another class beside its first is not asked.
    const other = await take(fighters, {s0: "0"}, [{name: "Rogue", type: "class", system: {levels: 1, hitDie: 8, identifier: "rogue", original: true, advancement: []}}]);
    assert.deepEqual([other.names, other.gp], [[], 5]);
    assert.doesNotMatch(other.content, /radio/u);
    const soldierPack = packed("srd-classes", "soldier-");
    const [, , , dice] = soldierPack.system.advancement.find(entry => entry.type === "equipment").options[0].items;
    const picked = await take(soldierPack, {s0: "0", "s0.0.3": dice.uuids[2]});
    assert.match(picked.content, /<select name="s0\.0\.3"[^>]* required>/u);
    assert.deepEqual([picked.names.includes("Playing Cards"), picked.names.includes("Dice"), picked.gp], [true, false, 19]);
  } finally {
    Object.assign(globalThis, {fromUuid});
    Object.assign(globalThis.game, {packs: [], items: {fromCompendium: data => data}});
  }
});
