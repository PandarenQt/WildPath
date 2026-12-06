import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync, readdirSync} from "node:fs";
import {convertItem, dividesHealing} from "../scripts/content/dnd5e-to-wildpath.mjs";
import {validateActionDefinition} from "../module/helpers/action-definitions.mjs";
import {assertReads} from "./fixtures/converter-reads.mjs";

// Gap cluster "divide": healing one total its user divides among the creatures it heals. The SRD rows read its own
// wording; a book row is synthetic wording in the same shape.
test("dividesHealing reads Hit Points its user divides among creatures, and nothing else", () => {
  assertReads(dividesHealing, {
    reads: [
      {name: "Mass Heal", text: "You restore up to 700 Hit Points, divided as you choose among any number of creatures that you can see.",
        expected: true},
      {name: "Preserve Life", text: "Choose Bloodied creatures within 30 feet of yourself (which can include you), and divide those Hit Points"
        + " among them.", expected: true},
      {name: "synthetic Temporary Hit Points", text: "The ward grants 60 Temporary Hit Points, which you divide among the chosen creatures.",
        expected: true}
    ],
    misses: [
      {name: "every creature healed", text: "Each creature of your choice in the area regains Hit Points equal to 2d8."},
      {name: "dividing something else", text: "You divide the darts among the targets. A creature hit regains no Hit Points."},
      {name: "divided Hit Points not shared", text: "Its Hit Points are divided by two."}
    ]
  });
});

const SRD = {license: "CC-BY-4.0", rules: "2024", book: ""};
const ward = text => convertItem({_id: "testWardOfMany00", name: "Ward of Many", type: "spell", img: "icons/svg/item-bag.svg", effects: [],
  system: {source: SRD, identifier: "ward-of-many", description: {value: `<p>${text}</p>`}, level: 3, school: "abj",
    properties: ["vocal"], preparation: {mode: "prepared"}, activation: {type: "action"}, duration: {units: "inst"},
    range: {units: "ft", value: "30"}, target: {affects: {type: "creature", count: "4"}},
    activities: {h: {_id: "actheal000000000", type: "heal", sort: 0, activation: {type: "action", override: false},
      range: {override: false}, target: {override: false, prompt: true, template: {}, affects: {}}, effects: [],
      consumption: {targets: [], spellSlot: true}, duration: {units: "inst", override: false},
      healing: {number: null, denomination: "", bonus: "60", types: ["temphp"], custom: {enabled: false}, scaling: {mode: ""}}}}}})
  .items[0].system.definition;

test("a heal activity whose text divides its Hit Points heals one total divided among its targets; one that doesn't heals each", () => {
  const divided = ward("Up to four creatures you can see within range gain 60 Temporary Hit Points, divided as you choose among them.");
  assert.deepEqual(validateActionDefinition(divided).errors, []);
  assert.deepEqual([divided.healing[0].healingType, divided.healing[0].divided, divided.targeting.count], ["temporary", true, 4],
    "its own count of targets is kept");
  const each = ward("Up to four creatures you can see within range each gain 60 Temporary Hit Points.");
  assert.equal("divided" in each.healing[0], false);
});

test("the SRD's Mass Heal divides its 700 Hit Points among any number of creatures, and Preserve Life its pool among those in its Emanation", () => {
  const pack = prefix => JSON.parse(readFileSync(`packs/_source/srd-items/${readdirSync("packs/_source/srd-items")
    .find(file => file.startsWith(prefix))}`, "utf8")).system.definition;
  const massHeal = pack("mass-heal-");
  assert.deepEqual([massHeal.targeting, massHeal.healing[0].divided], [{type: "multiple", required: true, refinementPolicy: {minSelections: 1}},
    true], "dnd5e gives it no count: any number, at least one");
  const preserve = pack("preserve-life-");
  assert.deepEqual([preserve.targeting.type, preserve.healing[0].divided], ["area", true]);
});
