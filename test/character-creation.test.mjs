import {test} from "node:test";
import assert from "node:assert/strict";
import {readdirSync, readFileSync} from "node:fs";
import {packed} from "./fixtures/packed.mjs";
import {setGlobals} from "./fixtures/restore-globals.mjs";

/* Making a character by dropping Items on the real sheet, with only the globals it, the level-up and the Ability Scores dialogs need. */
globalThis.Actor = class { _onDeleteDescendantDocuments() {} };
globalThis.Item = class { async _preCreate() {} };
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
  utils: {randomID: () => crypto.randomUUID(), isEmpty: value => Object.keys(value).length === 0, escapeHTML: String,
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
const {default: WildPathActor} = await import("../module/documents/actor.mjs");
const {actions} = WildPathActorSheet.DEFAULT_OPTIONS;

/** A character whose maximum counts its Fortitude at every level and each Item's `perLevel`, as the data model works it out. */
function character({value=10, fortitude=10, others=10}={}) {
  const items = Object.assign([], {get: id => items.find(item => item.id === id)});
  const scores = Object.fromEntries(Object.keys(CONFIG.WILDPATH.ABILITIES).map(key => [key, {value: key === "fortitude" ? fortitude : others}]));
  const maximum = (items, {base, perLevelFortitude: counted}) => {
    const level = items.reduce((sum, item) => sum + (item.system.levels ?? 0), 0);
    return base + ((counted === null) ? 0 : (Math.floor((scores.fortitude.value - 10) / 2) - counted) * level)
      + (level * items.reduce((sum, item) => sum + (item.system.perLevel ?? 0), 0));
  };
  const health = {base: 10, value, perLevelFortitude: null, get max() { return maximum(items, health); }};
  const write = (target, data) => { for ( const [path, entry] of Object.entries(data) ) {
    const keys = path.split(".");
    keys.slice(0, -1).reduce((at, key) => (at[key] ??= {}), target)[keys.at(-1)] = entry;
  } };
  const updates = [];
  const actor = {uuid: "Actor.hero", name: "Hero", type: "character", items, effects: [], updates,
    system: {abilities: scores, resources: {health}}, forbidsActivity: () => false, recordsSettled: async () => {},
    toObject: () => ({system: {pools: []}, items: items.map(item => ({...item, _id: item.id}))}),
    clone: data => ({system: {resources: {health: {max: maximum(data.items, data.system.resources.health)}}}}), getActiveTokens: () => [],
    update: async (data, options) => { updates.push(options); write(actor, data); },
    add: (data, id) => {
      const item = {flags: {}, ...structuredClone(data), id: id ?? `item-${items.length}`};
      item.update = async changes => write(item, changes);
      item.delete = async () => void items.splice(items.indexOf(item), 1);
      items.push(item);
      return item;
    },
    createEmbeddedDocuments: async (_type, list, {keepId}={}) => list.map(data => actor.add(data, keepId ? data._id : undefined))};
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

test("an empty character lists what it lacks, and one picked from the compendiums comes as a dropped one does", async () => {
  const {creationSteps} = await import("../module/applications/actor-sheet.mjs");
  const {packs} = game;
  const {fromUuid} = globalThis;
  const {actor, sheet, names} = character({others: 10});
  assert.deepEqual(creationSteps(actor), ["class", "abilities", "species", "background"]);
  assert.deepEqual([creationSteps({...actor, type: "npc"}), creationSteps({...actor, system: {...actor.system, companion: {kind: "summon"}}})], [[], []]);
  const entry = (uuid, data, book) => ({...data, uuid, flags: {wildpath: {source: {book}}}});
  const entries = [entry("old", fighter, "Old Book"), entry("new", fighter, "SRD 5.2"), entry("dwarf", dwarf, "SRD 5.2")];
  game.packs = [{documentName: "Item", getIndex: async () => entries}];
  const {get} = game.settings;
  game.settings.get = (_scope, key) => key.startsWith("source");
  globalThis.fromUuid = async uuid => ({...fighter, data: fighter, uuid, parent: null});
  const pick = type => actions.pickOrigin.call(sheet, {}, {dataset: {type}});
  try {
    let content;
    answers.push(config => { content = config.content; return form({uuid: "new"}); }, form({}));
    await pick("class");
    assert.deepEqual([...content.matchAll(/<option value="(\w+)">([^<]+)</gu)].map(([, uuid, label]) => [uuid, label]), [["old", "Fighter (Old Book)"], ["new", "Fighter (SRD 5.2)"]]);
    assert.deepEqual(names(), ["Fighter"]);
    assert.deepEqual(creationSteps(actor), ["abilities", "species", "background"]);
    answers.push(null);
    await pick("species");
    assert.deepEqual(names(), ["Fighter"], "closed, nothing is added");
    actor.system.abilities.might.value = 15;
    assert.deepEqual(creationSteps(actor), ["species", "background"]);
    actor.add(dwarf);
    actor.add(soldier);
    assert.deepEqual(creationSteps(actor), []);
  } finally {
    game.packs = packs;
    game.settings.get = get;
    globalThis.fromUuid = fromUuid;
  }
});

test("a second species asks to replace the first, which goes once the new one's choices are made", async () => {
  const {DialogV2} = foundry.applications.api;
  const {packs, settings: {get}} = game;
  game.settings.get = (_scope, key) => key.startsWith("source");
  const asked = [];
  let yes = false;
  DialogV2.confirm = async ({window: {title}, content}) => { asked.push([title, content]); return yes; };
  CONFIG.WILDPATH.SKILLS = {insight: {label: "Insight"}, perception: {label: "Perception"}};
  const senses = {type: "trait", level: 0, choices: [{count: 1, pool: ["skills:insight", "skills:perception"]}]};
  const alert = {uuid: "alert", name: "Alert", flags: {wildpath: {source: {identifier: "alert"}, prerequisites: {}}}};
  // Options that ask for one chosen earlier: a pick recorded on an Item it keeps, and one nothing recorded.
  const asks = (uuid, items) => ({uuid, name: uuid, flags: {wildpath: {source: {identifier: uuid}, prerequisites: {items}}}});
  const entries = [alert, asks("keen", [["skills:arcana", "skills:perception"]]), asks("learned", ["adept:fire"])];
  game.packs = [{documentName: "Item", getIndex: async () => entries}];
  const elf = {name: "Elf", type: "species", system: {advancement: [senses]}};
  const human = {name: "Human", type: "species", system: {advancement: [senses, {type: "choice", level: 0, count: 1, items: ["alert", "keen", "learned"]}]}};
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
    assert.deepEqual([/value="keen"/u.test(content), /value="learned"/u.test(content)], [true, false], "the background's Perception is a pick to ask for");
    answers.push(form({"s0.0": "skills:insight"}));
    assert.equal((await drop(human)).name, "Human");
    assert.ok(!names().includes("Elf"));
    assert.deepEqual(actor.items.find(item => item.name === "Human").flags.wildpath.training, ["skills:insight"]);
    asked.length = 0;
    await drop(human, {parent: actor});
    assert.deepEqual(asked, [], "a species moved on its own sheet asks nothing");
  } finally {
    delete DialogV2.confirm;
    CONFIG.WILDPATH.SKILLS = {};
    game.packs = packs;
    game.settings.get = get;
  }
});

/** A character whose Items go as Foundry deletes them: the real Actor hears of each, and what it gave goes after it. */
function deletingCharacter(options) {
  const made = character(options);
  const {actor} = made;
  const hero = Object.assign(new WildPathActor(), actor, {getGrantedResources: () => [], rolledGrants: () => [],
    toObject: () => structuredClone({system: {pools: [], abilities: actor.system.abilities}})});
  delete hero.recordsSettled;
  actor.recordsSettled = () => hero.recordsSettled();
  const {add} = actor;
  actor.add = (data, id) => {
    const item = add(data);
    item.id = id ?? `made-${count++}`;
    item.toObject = () => structuredClone({system: item.system, flags: item.flags});
    const remove = item.delete;
    item.delete = async () => {
      await remove();
      hero._onDeleteDescendantDocuments(hero, "items", [item], [item.id], {}, "user");
      for ( const given of actor.items.filter(entry => entry.flags.wildpath?.grantedBy === item.id) ) await given.delete();
    };
    return item;
  };
  actor.deleteEmbeddedDocuments = async (_type, ids) => { for ( const id of ids ) await actor.items.get(id)?.delete(); };
  let count = 0;
  const scores = () => ["might", "agility", "fortitude"].map(key => actor.system.abilities[key].value);
  return {...made, scores, remove: async name => { await actor.items.find(item => item.name === name).delete(); await hero.recordsSettled(); }};
}
const strengthener = {type: "background", system: {advancement: [{type: "improvement", level: 0, abilities: ["might", "agility", "fortitude"], points: 3, cap: 2},
  {type: "equipment", level: 0, options: [{items: [], coins: {gold: 50}}]}]}};

test("a second background replaces the first: its increases go, and what they really added is what comes off", async t => {
  const asked = [];
  let yes = true;
  foundry.applications.api.DialogV2.confirm = async ({content}) => { asked.push(content); return yes; };
  t.after(() => { delete foundry.applications.api.DialogV2.confirm; });
  setGlobals(t, {game: {...game, user: {id: "user"}}});
  const {actor, drop, names, scores, hitPoints} = deletingCharacter({others: 15, fortitude: 14, value: 5});
  actor.system.abilities.agility.value = 19;
  answers.push(form({"s0.might": 2, "s0.agility": 1, s1: 0}));
  await drop({name: "Soldier", ...strengthener});
  assert.deepEqual([scores(), asked], [[17, 20, 14], []], "a first background asks nothing");
  yes = false;
  assert.equal(await drop({name: "Guard", ...strengthener}), null);
  assert.deepEqual([names(), scores()], [["Soldier"], [17, 20, 14]]);
  assert.match(asked[0], /SwapKeeps/u, "its equipment stays, says the question");
  assert.doesNotMatch(asked[0], /SwapUnrecorded/u);
  yes = true;
  assert.equal(await drop({name: "Guard", ...strengthener}), null);
  assert.deepEqual([names(), scores()], [["Soldier"], [17, 20, 14]], "a closed window takes nothing off");
  answers.push(({content}) => {
    assert.match(content, /<span>15<\/span>[^]*<span>19<\/span>/u, "the window shows the scores without the old one's");
    return form({"s0.might": 1, "s0.agility": 2, s1: 0});
  });
  await drop({name: "Guard", ...strengthener});
  assert.deepEqual([names(), scores()], [["Guard"], [16, 20, 14]], "Agility 19, raised by 1 of its 2, to 20");
  assert.deepEqual(actor.items[0].flags.wildpath.increases, {might: 1, agility: 1});
  assert.equal(hitPoints()[0], 5, "no healing");
  delete actor.items[0].flags.wildpath.increases;
  yes = false;
  await drop({name: "Soldier", ...strengthener});
  assert.match(asked.at(-1), /SwapUnrecorded/u, "one from before increases were recorded says they stay");
});

test("a deleted background, feat or class takes back what it, and the feats it gave, added to the scores", async t => {
  setGlobals(t, {game: {...game, user: {id: "user"}}, fromUuid: async () => feat, fromUuidSync: () => feat});
  const {actor, drop, scores, remove} = deletingCharacter({others: 15, fortitude: 14});
  answers.push(form({"s0.might": 2, "s0.agility": 1, s1: 0}));
  await drop({name: "Soldier", ...strengthener});
  await remove("Soldier");
  assert.deepEqual(scores(), [15, 15, 14]);
  const asi = level => ({type: "improvement", level, abilities: ["might"], points: 2, cap: 2, feat: true});
  answers.push(form({"s0.might": 2}));
  await drop({...fighter, system: {...fighter.system, advancement: [asi(1), asi(2), asi(3)]}});
  const {system: {resources: {health}}} = actor;
  const levelUpClass = () => actions.levelUp.call({actor}, {}, {dataset: {itemId: actor.items[0].id}});
  answers.push(form({"s0.might": 2}));
  await levelUpClass();
  answers.push(form({"s0.feat": "durable"}), form({"s0.fortitude": 1}));
  await levelUpClass();
  assert.deepEqual([scores(), actor.items.map(item => item.name)], [[19, 15, 15], ["Fighter", "Durable"]]);
  assert.deepEqual(actor.items[0].flags.wildpath.increases, {might: 4}, "both levels' together");
  const {base} = health;
  await remove("Fighter");
  assert.deepEqual([scores(), actor.items.length, health.base], [[15, 15, 14], 0, base]);
  actor.add({name: "Old Feat", type: "feature", system: {}});
  await remove("Old Feat");
  assert.deepEqual(scores(), [15, 15, 14], "one with no record takes nothing");
});

test("a level and its undoing give the same character, whatever changed since; the level a class came with takes the class along", async t => {
  const {undoLevel} = await import("../module/applications/level-up.mjs");
  const asked = [];
  let yes = true;
  foundry.applications.api.DialogV2.confirm = async ({content}) => { asked.push(content); return yes; };
  t.after(() => { delete foundry.applications.api.DialogV2.confirm; });
  setGlobals(t, {game: {...game, user: {id: "user"}}, fromUuid: async () => feat, fromUuidSync: () => feat});
  const {actor, drop, names, hitPoints} = deletingCharacter({others: 15, fortitude: 15});
  const pools = [{id: "hitDice.d10", value: 0}];
  actor.toObject = () => structuredClone({system: {pools}, items: []});
  const {update} = actor;
  actor.update = async (data, options) => { if ( data["system.pools"] ) pools.splice(0, 1, ...data["system.pools"]); return update(data, options); };
  const shown = () => structuredClone({items: actor.items.map(({name, system, flags}) => ({name, levels: system.levels, training: flags.wildpath?.training ?? [],
    increases: Object.fromEntries(Object.entries(flags.wildpath?.increases ?? {}).filter(([, points]) => points))})), pools,
    abilities: actor.system.abilities, health: {...actor.system.resources.health, base: actor.system.resources.health.base, max: hitPoints()[1]}});
  const start = shown();
  const asi = level => ({type: "improvement", level, abilities: ["might"], points: 2, cap: 2, feat: true});
  const armed = {...fighter, system: {...fighter.system, advancement: [asi(2), {type: "trait", level: 2, grants: ["armor:heavy"]}, asi(3)]}};
  answers.push(form({}));
  await drop(armed);
  const levelUpClass = () => actions.levelUp.call({actor}, {}, {dataset: {itemId: actor.items[0].id}});
  const undo = () => undoLevel(actor, actor.items[0]);
  const first = shown();
  answers.push(form({"s0.might": 2}));
  await levelUpClass();
  await actor.update({"system.resources.health.value": 9});
  const second = shown();
  assert.deepEqual([second.items[0].training, second.items[0].increases], [["armor:heavy"], {might: 2}]);
  // Durable raises Fortitude to 16, so the next level counts +3 for each level.
  answers.push(form({"s0.feat": "durable"}), form({"s0.fortitude": 1}));
  await levelUpClass();
  assert.deepEqual([names(), actor.system.abilities.fortitude.value], [["Fighter", "Durable"], 16]);
  yes = false;
  assert.equal(await undo(), false);
  assert.deepEqual(names(), ["Fighter", "Durable"], "not confirmed, nothing goes");
  yes = true;
  assert.equal(await undo(), true);
  assert.deepEqual(shown(), second, "still as hurt");
  // The base counting another modifier since (a class of the same creature gone meanwhile): the maximum falls by this level alone.
  const {health} = actor.system.resources;
  Object.assign(health, {base: health.base + 2, perLevelFortitude: 3});
  await actor.update({"system.resources.health.value": health.max});
  assert.equal(await undo(), true);
  assert.deepEqual(shown(), first);
  assert.equal(asked.some(content => /UndoClass/u.test(content)), false);
  assert.equal(await undo(), true);
  assert.match(asked.at(-1), /UndoClass/u, "it says the class goes");
  assert.deepEqual(shown(), start);
});

test("only the last recorded level can be undone, and only once by two windows", async t => {
  const {undoLevel} = await import("../module/applications/level-up.mjs");
  const {undoableLevel} = await import("../module/helpers/level-up.mjs");
  setGlobals(t, {game: {...game, user: {id: "user"}}});
  const {actor, drop} = deletingCharacter();
  const answered = [];
  foundry.applications.api.DialogV2.confirm = () => new Promise(resolve => answered.push(resolve));
  t.after(() => { delete foundry.applications.api.DialogV2.confirm; });
  answers.push(form({}), form({}), form({}));
  await drop(fighter);
  const [first] = actor.items;
  assert.equal(undoableLevel(first, actor.items).level, 1);
  await drop({...fighter, name: "Barbarian", system: {...fighter.system, identifier: "barbarian", hitDie: 12}});
  assert.equal(undoableLevel(first, actor.items), null, "the other class's level came later");
  assert.equal(undoableLevel(actor.items[1], actor.items).level, 1);
  await actions.levelUp.call({actor}, {}, {dataset: {itemId: first.id}});
  assert.equal(undoableLevel(first, actor.items).level, 2);
  const windows = [undoLevel(actor, first), undoLevel(actor, first)];
  for ( const answer of answered ) answer(true);
  assert.deepEqual(await Promise.all(windows), [true, false]);
  assert.equal(first.system.levels, 1);
  first.system.levels = 3;
  assert.equal(undoableLevel(first, actor.items), null, "a level typed by hand has no record");
  assert.equal(await undoLevel(actor, first), false);
});

test("deleting another class changes neither which level is the last, nor what undoing it takes off", async t => {
  const {undoLevel} = await import("../module/applications/level-up.mjs");
  const {undoableLevel} = await import("../module/helpers/level-up.mjs");
  setGlobals(t, {game: {...game, user: {id: "user"}}});
  foundry.applications.api.DialogV2.confirm = async () => true;
  t.after(() => { delete foundry.applications.api.DialogV2.confirm; });
  const {actor, drop, hitPoints, remove} = deletingCharacter({fortitude: 14});
  answers.push(form({}), form({}), form({}), form({}));
  await drop(fighter);
  await drop({...fighter, name: "Rogue", system: {...fighter.system, identifier: "rogue"}});
  actor.system.abilities.fortitude.value = 16;
  const [first] = actor.items;
  await actions.levelUp.call({actor}, {}, {dataset: {itemId: first.id}});
  await remove("Rogue");
  assert.equal(undoableLevel(first, actor.items)?.level, 2, "still the last one taken");
  await drop({...fighter, name: "Wizard", system: {...fighter.system, identifier: "wizard"}});
  const wizard = actor.items.at(-1);
  assert.deepEqual([undoableLevel(first, actor.items), undoableLevel(wizard, actor.items)?.level], [null, 1], "newest first");
  assert.equal(undoableLevel({type: "species", system: {}}, actor.items), null, "only a class has levels");
  first.system.levels = 1;
  assert.equal(undoableLevel(wizard, actor.items)?.level, 1);
  first.system.levels = 2;
  assert.equal(await undoLevel(actor, wizard), true);
  const [, max] = hitPoints();
  assert.equal(await undoLevel(actor, first), true);
  assert.equal(max - hitPoints()[1], 9, "a d10's 6 and Fortitude +3");
});

test("an Item copied to another creature forgets what it added to the first one's scores", async () => {
  const {default: WildPathItem} = await import("../module/documents/item.mjs");
  const changes = [];
  const copy = Object.assign(Object.create(WildPathItem.prototype), {type: "feature", flags: {wildpath: {increases: {might: 1}}},
    updateSource: data => changes.push(data)});
  await copy._preCreate({}, {}, {id: "user"});
  assert.deepEqual(changes, [{"flags.wildpath.increases": null}]);
  changes.length = 0;
  copy.flags.wildpath = {levelUps: [{level: 1}]};
  await copy._preCreate({}, {}, {id: "user"});
  assert.deepEqual(changes, [{"flags.wildpath.levelUps": null}], "nor can its levels be undone there");
});

test("a subclass several classes may take follows one of its new creature's classes; one of a single class is left as it is", async () => {
  const {default: WildPathItem} = await import("../module/documents/item.mjs");
  const join = async (system, ...items) => {
    const changes = [];
    const copy = Object.create(WildPathItem.prototype, {actor: {value: {items}}, type: {value: "subclass"}, flags: {value: {}},
      system: {value: system}, updateSource: {value: data => changes.push(data)}});
    await copy._preCreate({}, {}, {id: "user"});
    return changes.map(({system: {classIdentifier, classIdentifiers}}) => [classIdentifier, classIdentifiers]);
  };
  const [bard, wizard] = ["bard", "wizard"].map(identifier => ({type: "class", name: identifier, system: {identifier}}));
  const both = {classIdentifier: "", classIdentifiers: ["bard", "wizard"]};
  assert.deepEqual(await join(both, wizard), [["wizard", ["bard", "wizard"]]]);
  assert.deepEqual(await join(both, bard, wizard, {type: "subclass", system: {classIdentifier: "bard"}}), [["wizard", ["bard", "wizard"]]], "the one with no subclass yet");
  assert.deepEqual(await join({...both, classIdentifier: "wizard"}, bard, wizard), [["wizard", ["bard", "wizard"]]], "the one it was taken with");
  assert.deepEqual(await join({classIdentifier: "sorcerer", classIdentifiers: ["bard"]}, bard), [["bard", ["bard", "sorcerer"]]], "its own class is kept in the list");
  assert.deepEqual([await join(both), await join({classIdentifier: "bard", classIdentifiers: []}, wizard), await join({classIdentifier: "bard"}, bard)], [[], [], []]);
});

test("ability scores generated after an Item raised one keep what it added", async t => {
  setGlobals(t, {game: {...game, user: {id: "user"}}});
  const {actor, sheet, scores, drop, remove} = deletingCharacter();
  answers.push(form({"s0.fortitude": 1}));
  await drop(feat);
  answers.push(scoresForm({}));
  await actions.abilityScores.call(Object.assign(sheet, {actor}));
  assert.deepEqual(scores(), [15, 13, 15]);
  await remove("Durable");
  assert.deepEqual(scores(), [15, 13, 14]);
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

test("the level-up window tells the Hit Point maximum before and after, by the creature's own rules", async t => {
  const {i18n, settings} = game;
  const {format} = i18n;
  const {get} = settings;
  t.after(() => { i18n.format = format; settings.get = get; });
  const told = [];
  i18n.format = (key, data) => { if ( /HitPoints(First|Rolled)?$/u.test(key) ) told.push([key.split(".").at(-1), data.old ?? null, data.value]); return format(key, data); };
  const {actor, sheet, drop, hitPoints} = character({fortitude: 14});
  answers.push(form({}), form({}));
  await drop(dwarf);
  await drop(fighter);
  assert.deepEqual([told.splice(0), hitPoints()[1]], [[["HitPointsFirst", null, 13]], 13]);
  const next = () => actions.levelUp.call(sheet, {}, {dataset: {itemId: actor.items.find(item => item.type === "class").id}});
  answers.push(form({}), null, null);
  await next();
  assert.deepEqual([told.splice(0), hitPoints()[1]], [[["HitPoints", 13, 22]], 22], "6, Fortitude 2 and Toughness 1");
  settings.get = (_scope, key) => key === "rollHitPoints";
  await next();
  assert.deepEqual(told.splice(0), [["HitPointsRolled", 22, 25]], "the die comes on top");
  settings.get = get;
  await drop({...fighter, name: "Rogue", system: {...fighter.system, hitDie: 8, identifier: "rogue"}});
  assert.deepEqual([told, hitPoints()[1]], [[["HitPoints", 22, 30]], 22], "a second class counts as not there yet, and closed it is not");
});

test("uses counted by an ability grow with scores chosen after the class; a spent one stays spent", async () => {
  const {actor, sheet, drop} = character();
  const pools = [{id: "bardic-inspiration", value: 1, recovery: "longRest", get max() { return Math.max(1, Math.floor((actor.system.abilities.presence.value - 10) / 2)); }}];
  Object.assign(actor.system, {pools});
  const {toObject} = actor;
  actor.toObject = () => ({...toObject(), system: {pools: actor.system.pools.map(({id, value}) => ({id, value}))}});
  const update = actor.update;
  actor.update = async (data, options) => ("system.pools" in data) ? void (pools[0].value = data["system.pools"][0].value) : update(data, options);
  const uses = () => [pools[0].value, pools[0].max];
  answers.push(form({}));
  await drop(fighter);
  assert.deepEqual(uses(), [1, 1]);
  answers.push(scoresForm({presence: 15, might: 8}));
  await actions.abilityScores.call(sheet);
  assert.deepEqual(uses(), [2, 2]);
  pools[0].value = 0;
  answers.push(form({"s0.presence": 1}));
  await drop({name: "Entertainer", type: "background", system: {advancement: [{type: "improvement", level: 0, points: 1, abilities: ["presence"]}]}});
  assert.deepEqual(uses(), [1, 3], "the background's own is there to spend");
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

test("a level 20 Barbarian's and Monk's ability scores rise by 4, to 25: shown in the window, no feat and no points asked", async t => {
  const features = {phbbrbPrimalCham: packed("srd-items", "primal-champion-"), phbmnkBodyAndMin: packed("srd-items", "body-and-mind-")};
  setGlobals(t, {fromUuid: async uuid => features[uuid.split(".").pop()]});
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
});

test("starting equipment: one option's Items and coins or none, a pick of its own, and nothing for a multiclass", async () => {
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
    // Armor and a Shield are worn as they come: trained with, none of that kind worn yet, and in no fight.
    const cleric = {...packed("srd-classes", "cleric-")};
    const worn = async (training, before=[], fight=false) => {
      const {actor, drop} = character({others: 12});
      actor.system.training = {armor: training};
      actor.system.currency = {gp: 0};
      for ( const data of before ) actor.add(data);
      if ( fight ) globalThis.game.combats = [{started: true, active: true, combatants: [{actor, actorId: "hero"}], combatant: null}];
      answers.push(form({s0: "0"}));
      await drop(only(cleric, "equipment"));
      delete globalThis.game.combats;
      return actor.items.filter(item => item.system.armor && item.system.active).map(item => item.name);
    };
    assert.deepEqual(await worn(["light", "medium", "shield"]), ["Chain Shirt", "Shield"]);
    assert.deepEqual(await worn(["shield"]), ["Shield"], "not the armor it is not trained with");
    assert.deepEqual(await worn([]), []);
    const leather = {name: "Leather Armor", type: "gear", system: {armor: "light", active: true}};
    assert.deepEqual(await worn(["light", "medium", "shield"], [leather]), ["Leather Armor", "Shield"], "it wears armor already");
    assert.deepEqual(await worn(["light", "medium", "shield"], [], true), [], "in a fight, neither is put on at once");
    const archer = await take(fighters, {s0: "1"});
    assert.equal(archer.actor.items.find(item => item.name === "Arrows").system.quantity, 20);
    assert.deepEqual([archer.names.includes("Longbow"), archer.gp], [true, 16]);
    // Two or more of a Light weapon are two, for its extra attack; gear keeps its count.
    const rogue = await take(packed("srd-classes", "rogue-"), {s0: "0"});
    assert.deepEqual(rogue.names.filter(name => /^Dagger/u.test(name)), ["Dagger", "Dagger (Thrown)", "Dagger", "Dagger (Thrown)"]);
    assert.deepEqual([rogue.names.filter(name => name === "Shortsword").length, rogue.actor.items.find(item => item.name === "Arrows").system.quantity], [1, 20]);
    const barbarian = await take(packed("srd-classes", "barbarian-"), {s0: "0"});
    assert.equal(barbarian.names.filter(name => name === "Handaxe").length, 2, "4 Handaxes");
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
