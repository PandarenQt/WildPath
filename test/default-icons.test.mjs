import {test} from "node:test";
import assert from "node:assert/strict";
import {existsSync, readFileSync, readdirSync} from "node:fs";
import {join} from "node:path";
import {CLASS_ICON, CLASS_ICONS, CREATURE_ICONS, SUBCLASS_ICON, creatureIcon} from "../scripts/content/default-icons.mjs";
import {convertActor, convertProgression} from "../scripts/content/dnd5e-to-wildpath.mjs";
import {CREATURE_TYPE_IDS} from "../module/helpers/rule-builder.mjs";

const FOUNDRY_PUBLIC = process.env.FOUNDRY_PUBLIC ?? "C:/Program Files/Foundry Virtual Tabletop/resources/app/public";
const licensed = {license: "CC-BY-4.0", rules: "2024"};
const statBlock = (name, type, over={}) => convertActor({_id: "testCreature0001", name, type: "npc", items: [], effects: [],
  system: {source: licensed, details: {cr: 1, type: {value: type}}, attributes: {hp: {max: 5}}}, ...over}).actor;

test("every default icon is one Foundry ships", {skip: !existsSync(join(FOUNDRY_PUBLIC, "icons")) && "Foundry is not installed here"}, () => {
  const icons = [...CREATURE_ICONS.map(row => row.icon), ...Object.values(CLASS_ICONS), CLASS_ICON, SUBCLASS_ICON];
  assert.deepEqual(icons.filter(icon => !existsSync(join(FOUNDRY_PUBLIC, icon))), []);
});

test("a creature's icon follows its name's words, then its type; every type and an unknown one has an icon", () => {
  assert.notEqual(creatureIcon("Goblin Warrior", "fey"), creatureIcon("Ogre", "giant"));
  assert.equal(creatureIcon("Fire Giant", "giant"), creatureIcon("Ogre", "giant"), "a giant, not a fire");
  assert.equal(creatureIcon("Giant Wolf Spider", "beast"), creatureIcon("Spider", "beast"));
  assert.equal(creatureIcon("Pirate", "humanoid") === creatureIcon("Giant Rat", "beast"), false, "whole words only");
  for ( const type of [...CREATURE_TYPE_IDS, "vehicle", "", undefined, "plane-of-force"] ) assert.match(creatureIcon("Nameless", type), /^icons\/.+\.webp$/, type);
});

test("a stat block without a picture of its own shows its icon, and its Tokens a name on hover, an owner's bar and a number", () => {
  const goblin = statBlock("Goblin Warrior", "fey", {img: "systems/dnd5e/tokens/humanoid/Goblin.webp"});
  assert.equal(goblin.img, creatureIcon("Goblin Warrior", "fey"));
  assert.equal(statBlock("Goblin Warrior", "fey", {img: "icons/svg/mystery-man.svg"}).img, goblin.img);
  assert.equal(statBlock("Goblin Warrior", "fey", {img: "icons/svg/sword.svg"}).img, "icons/svg/sword.svg", "its own stays");
  const {displayName, displayBars, appendNumber} = goblin.prototypeToken;
  assert.deepEqual({displayName, displayBars, appendNumber}, {displayName: 30, displayBars: 40, appendNumber: true});
});

test("a class and its subclass do not share one book", () => {
  const converted = (type, identifier) => convertProgression({_id: "testClass0000001", name: identifier, type, img: CLASS_ICON,
    system: {source: licensed, identifier, classIdentifier: "fighter", advancement: []}}).item.img;
  assert.equal(converted("class", "fighter"), CLASS_ICONS.fighter);
  assert.equal(converted("class", "homemade"), CLASS_ICON);
  assert.equal(converted("subclass", "champion"), SUBCLASS_ICON);
});

test("no converted document names a picture from another package", () => {
  const folder = new URL("../packs/_source/", import.meta.url);
  const foreign = readdirSync(folder, {recursive: true}).filter(path => path.endsWith(".json"))
    .filter(path => /"img": "(?!icons\/)[^"]/u.test(readFileSync(new URL(path.replaceAll("\\", "/"), folder), "utf8")));
  assert.deepEqual(foreign, []);
});
