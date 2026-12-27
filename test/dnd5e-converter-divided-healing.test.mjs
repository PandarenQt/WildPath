import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync, readdirSync} from "node:fs";
import {convertItem, dividedHealingLimits, dividedPool, dividesHealing, listedRemoval} from "../scripts/content/dnd5e-to-wildpath.mjs";
import {ineligibleTarget} from "../module/adapters/foundry-v14-senses.mjs";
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
  assert.deepEqual([massHeal.targeting, massHeal.healing[0].divided], [{type: "multiple", required: true, refinementPolicy: {minSelections: 1},
    eligible: {equals: {path: "seenBySource", value: true}}}, true], "dnd5e gives it no count: any number, at least one");
  assert.deepEqual(massHeal.effects.map(effect => [effect.conditionId, effect.levels, effect.whenHealed]),
    [["blinded", -1, true], ["deafened", -1, true], ["poisoned", -1, true]], "the three conditions end on a creature given a share");
  assert.deepEqual(validateActionDefinition(massHeal).errors, []);
  const preserve = pack("preserve-life-");
  assert.deepEqual([preserve.targeting, preserve.healing[0].divided, preserve.healing[0].cap], [{type: "area", eligible: {bloodied: true}},
    true, HALF_LEFT], "only Bloodied creatures, each to no more than half its Hit Point maximum");
  assert.deepEqual(validateActionDefinition(preserve).errors, []);
});

const HALF_LEFT = {type: "subtract", terms: [{type: "divide", numerator: {type: "resource-max", resource: "health"},
  denominator: {type: "constant", value: 2}, round: "floor"}, {type: "resource-current", resource: "health"}]};

test("listedRemoval reads every named condition ending, on a creature healed by it when its sentence says so", () => {
  assertReads(listedRemoval, {
    reads: [
      {name: "Heal", text: "This spell also ends the &amp;Reference[Blinded], &amp;Reference[Deafened], and &amp;Reference[Poisoned] conditions"
        + " on the target.", expected: {conditions: ["blinded", "deafened", "poisoned"]}},
      {name: "Mass Heal", text: "Creatures healed by this spell also have the &amp;Reference[Blinded], &amp;Reference[Deafened], and"
        + " &amp;Reference[Poisoned] conditions removed from them.", expected: {conditions: ["blinded", "deafened", "poisoned"], whenHealed: true}},
      {name: "synthetic, one condition, not by healing", text: "Each creature in the light has the Frightened condition removed.",
        expected: {conditions: ["frightened"]}}
    ],
    misses: [
      {name: "having a condition, nothing removed", text: "A creature that has the Poisoned condition on it takes no healing."},
      {name: "a condition WildPath lacks", text: "The draught also ends the Blinded and Dazzled conditions on the drinker."},
      {name: "ends without also", text: "The effect ends the Charmed condition on you."}
    ]
  });
});

test("dividedHealingLimits reads Bloodied creatures in its dividing sentence and a half-maximum cap", () => {
  assertReads(dividedHealingLimits, {
    reads: [
      {name: "Preserve Life", text: "Choose &amp;Reference[Bloodied] creatures within 30 feet of yourself (which can include you), and divide"
        + " those Hit Points among them. This feature can restore a creature to no more than half its Hit Point maximum.",
      expected: {eligible: {bloodied: true}, cap: HALF_LEFT}},
      {name: "synthetic, cap alone", text: "You divide 40 Hit Points among your allies. It can restore a creature to no more than half of its"
        + " Hit Point maximum.", expected: {cap: HALF_LEFT}},
      {name: "synthetic, Bloodied alone", text: "Bloodied creatures near you share 20 Hit Points, divided as you choose among them.",
        expected: {eligible: {bloodied: true}}}
    ],
    misses: [
      {name: "Mass Heal", text: "You restore up to 700 Hit Points, divided as you choose among any number of creatures that you can see."},
      {name: "Bloodied outside the dividing sentence", text: "You divide 20 Hit Points among your allies. Bloodied creatures gain Advantage."}
    ]
  });
});

test("dividedPool reads a utility's fixed total its text divides among creatures", () => {
  assertReads(dividedPool, {
    reads: [
      {name: "synthetic Temporary Hit Points (Power Word Fortify's shape)", text: "Up to five creatures you can see are shielded. The spell grants"
        + " 80 Temporary Hit Points, divided as you choose among them.", expected: {amount: 80, healingType: "temporary"}},
      {name: "synthetic Hit Points with a comma", text: "You restore 1,200 Hit Points, which you divide among the creatures in range.",
        expected: {amount: 1200, healingType: "healing"}}
    ],
    misses: [
      {name: "no fixed number", text: "You divide those Hit Points among them."},
      {name: "not divided", text: "Each creature gains 80 Temporary Hit Points."},
      {name: "a number in another sentence", text: "You divide the darts among the targets. Each restores 10 Hit Points."}
    ]
  });
});

// A dnd5e spell whose only activity is a utility refilling a pool of uses its text divides (Power Word Fortify's shape), in
// synthetic words.
const bulwark = text => convertItem({_id: "testBulwarkWord0", name: "Bulwark Word", type: "spell", img: "icons/svg/item-bag.svg", effects: [],
  system: {source: SRD, identifier: "bulwark-word", description: {value: `<p>${text}</p>`}, level: 6, school: "abj", properties: ["vocal"],
    preparation: {mode: "prepared"}, activation: {type: "action"}, duration: {units: "inst"}, uses: {max: "80", spent: 0, recovery: []},
    range: {units: "ft", value: "60"}, target: {affects: {type: "creature", count: "5"}},
    activities: {u: {_id: "actutil000000000", type: "utility", sort: 0, activation: {type: "action", override: false},
      range: {override: false}, target: {override: false, prompt: true, template: {}, affects: {}}, effects: [],
      consumption: {targets: [{type: "itemUses", value: "-80", target: ""}], spellSlot: true}, duration: {units: "inst", override: false},
      roll: {}}}}}).items[0];

test("a utility whose text divides a fixed pool heals that total divided among its targets; one that does not stays by hand", () => {
  const item = bulwark("Up to five creatures you can see within range are shielded. The spell grants 80 Temporary Hit Points, divided as you"
    + " choose among them.");
  const definition = item.system.definition;
  assert.deepEqual(validateActionDefinition(definition).errors, []);
  assert.deepEqual([definition.range, definition.targeting, definition.healing], [{type: "ranged", normal: {value: 60, unit: "ft"}},
    {type: "multiple", required: true, count: 5, refinementPolicy: {minSelections: 1}},
    [{id: "healing-1", expression: {type: "constant", value: 80}, healingType: "temporary", divided: true}]]);
  assert.equal(item.flags.wildpath.conversion.notes.some(note => note.startsWith("not automated")), false);
  const plain = bulwark("Up to five creatures you can see within range are shielded until the spell ends.").system.definition;
  assert.equal(plain.healing, undefined);
});

test("only a Bloodied creature passes Preserve Life's eligible, as the Scene says of its Token", () => {
  const token = (value, max) => ({id: "t", actor: {statuses: new Set(), system: {resources: {health: {value, max}}}}});
  assert.deepEqual([ineligibleTarget({bloodied: true}, token(15, 30), null), ineligibleTarget({bloodied: true}, token(16, 30), null)],
    [false, true], "at half or fewer it is Bloodied; above, it is not eligible");
});
