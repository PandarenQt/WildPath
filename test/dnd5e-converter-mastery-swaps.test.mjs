import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {convertItem, masterySwapsOf, restSwapOf} from "../scripts/content/dnd5e-to-wildpath.mjs";
import {assertReads} from "./fixtures/converter-reads.mjs";

// Gap-analysis mastery-sub: a feature letting a weapon attack use another mastery instead of its own.
const TACTICAL = "<p>When you attack with a weapon whose mastery property you can use, you can replace that property with the Push, Sap, or Slow"
  + " property for that attack.</p>";

test("masterySwapsOf: the masteries named to replace a weapon's own, not one used in addition to it", () => {
  assertReads(masterySwapsOf, {
    reads: [{name: "Tactical Master", text: TACTICAL.replace(/<[^>]+>/g, ""), expected: ["push", "sap", "slow"]},
      {name: "two, homebrew", text: "You can replace the weapon's mastery property with the Topple or Vex property.", expected: ["topple", "vex"]},
      {name: "one", text: "you can replace its property with the Graze property", expected: ["graze"]}],
    misses: [{name: "Battering Roots", text: "you can activate the Push or Topple mastery property in addition to a different mastery property"
      + " you're using with that weapon."},
    {name: "not a mastery", text: "you can replace that property with the Finesse property"},
    {name: "Weapon Mastery", text: "you can use the mastery properties of two kinds of Simple or Martial Melee weapons of your choice."}]});
});

test("restSwapOf: the weapon kinds a Weapon Mastery names, and how many change after a Long Rest", () => {
  const drills = "Whenever you finish a Long Rest, you can practice weapon drills and change one of those weapon choices.";
  const any = "Whenever you finish a Long Rest, you can change the kinds of weapons you chose.";
  const using = kinds => `Your training with weapons allows you to use the mastery properties of two kinds of ${kinds}.`;
  assertReads(restSwapOf, {
    reads: [{name: "Barbarian", text: `${using("Simple or Martial Melee weapons of your choice")} ${drills}`, expected: {pool: ["masteries:melee:*"], count: 1}},
      {name: "Fighter", text: `${using("Simple or Martial weapons of your choice")} ${drills}`, expected: {pool: ["masteries:*"], count: 1}},
      {name: "Paladin", text: `${using("weapons of your choice with which you have proficiency")} ${any}`, expected: {pool: ["masteries:*"]}}],
    misses: [{name: "no change", text: using("weapons of your choice")}, {name: "no mastery", text: any},
      {name: "Tactical Master", text: TACTICAL.replace(/<[^>]+>/g, "")}]});
});

const feature = (text, changes=[]) => convertItem({_id: "testTacticalMast", name: "Tactical Master", type: "feat", img: "icons/svg/item-bag.svg",
  effects: [{_id: "effTactical00000", name: "Tactical Master", transfer: true, changes}],
  system: {source: {license: "CC-BY-4.0", rules: "2024", book: ""}, identifier: "tactical-master", type: {value: "class"},
    description: {value: text}, activities: {}}});
const BONUS = ["push", "sap", "slow"].map(value => ({key: "system.traits.weaponProf.mastery.bonus", value, type: "add"}));

test("Tactical Master converts to a feature whose choiceFor offers Push, Sap or Slow on a mastery attack, its bonus-mastery note gone", () => {
  const [item, ...rest] = feature(TACTICAL, BONUS).items;
  const choiceFor = item.flags.wildpath.choiceFor;
  assert.deepEqual([rest.length, item.type, choiceFor.actions], [0, "feature", {not: {equals: {path: "mastery", value: null}}}]);
  assert.deepEqual([choiceFor.choice.id, choiceFor.choice.required, choiceFor.choice.defaultValue], ["tactical-master", true, "own"]);
  assert.deepEqual(choiceFor.choice.options.map(option => [option.value, option.effects ?? []]), [["own", []],
    ...["push", "sap", "slow"].map(mastery => [mastery, [{type: "weapon-mastery", mastery}]])]);
  assert.deepEqual(item.flags.wildpath.conversion.notes, []);
  const added = feature("<p>You can use the Push or Topple mastery property in addition to the weapon's own.</p>", BONUS).items[0];
  assert.equal(added.flags.wildpath.choiceFor, undefined, "a mastery in addition is no swap");
  assert.ok(added.flags.wildpath.conversion.notes.some(note => note.includes("weaponProf.mastery.bonus")), "its note stays");
  const pack = JSON.parse(readFileSync(new URL("../packs/_source/srd-items/tactical-master-phbftrTacticalMa.json", import.meta.url), "utf8"));
  assert.deepEqual([pack.flags.wildpath.choiceFor, pack.flags.wildpath.conversion.notes], [choiceFor, []], "the SRD pack");
});
