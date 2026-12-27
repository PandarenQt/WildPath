import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {convertItem} from "../scripts/content/dnd5e-to-wildpath.mjs";
import {validateActionDefinition} from "../module/helpers/action-definitions.mjs";
import {discoverActionConfigurationChoices, resolveActionConfiguration} from "../module/helpers/action-configuration.mjs";
import {renderConfigurationPreview} from "../module/adapters/foundry-v14-prompt-adapter.mjs";
import {evaluatePredicate} from "../module/helpers/predicates.mjs";

// A magic item's Action paid with more of its uses for a stronger effect (gap batch M4a).
const SRD = {license: "CC-BY-4.0", rules: "2024"};
const dice = (number, faces) => ({type: "dice", number, faces});
const read = name => JSON.parse(readFileSync(new URL(`../packs/_source/srd-items/${name}.json`, import.meta.url), "utf8")).system.definition;
const holding = (id, value) => ({resources: {action: {value: 1, max: 1}}, pools: [{id, label: "Charges", value, max: 7}]});
const paid = (chosen, id) => chosen.configuration.selectedPaymentPlan.resources.filter(entry => entry.resourceId === id).reduce((sum, entry) => sum + entry.amount, 0);
const levels = (definition, actorSystem) => discoverActionConfigurationChoices({definition, actorSystem}).requests[0].options.map(option => option.value);

test("a Wand of Fireballs spends 1 to 3 charges for a higher level, never offered more than it has left", () => {
  const definition = read("wand-of-fireballs-fireball-1jmo8r3pdhyg3000");
  assert.equal(validateActionDefinition(definition).ok, true);
  for ( const [level, number, charges] of [[3, 8, 1], [4, 9, 2], [5, 10, 3]] ) {
    const chosen = resolveActionConfiguration({definition, actorSystem: holding("wand-of-fireballs", 3), choices: {"spell-slot": `level-${level}`}});
    assert.equal(chosen.ok, true, JSON.stringify(chosen.errors));
    assert.deepEqual([chosen.configuration.castingLevel, chosen.configuration.effectiveDefinition.damage[0].expression, paid(chosen, "wand-of-fireballs")],
      [level, dice(number, 6), charges]);
  }
  assert.deepEqual([7, 2, 1].map(left => levels(definition, holding("wand-of-fireballs", left))), [[3, 4, 5], [3, 4], [3]]);
  assert.equal(resolveActionConfiguration({definition, actorSystem: holding("wand-of-fireballs", 2), choices: {"spell-slot": "level-5"}}).ok, false);
  assert.match(renderConfigurationPreview({definition, actorSystem: holding("wand-of-fireballs", 7), choices: {"spell-slot": "level-5"}}),
    /<dd>[^<]*Charges ×3<\/dd>/u, "one line for all it spends");
});

test("each SRD item that scales a spell by its charges offers its own levels: darts, creatures and healing grow with them", () => {
  const most = (name, id, choice) => resolveActionConfiguration({definition: read(name), actorSystem: holding(id, 7), choices: {"spell-slot": choice}})
    .configuration.effectiveDefinition;
  assert.equal(most("wand-of-magic-missiles-magic-missile-62jm8s17zi2s6000", "wand-of-magic-missiles", "level-3").targeting.count, 5);
  assert.equal(most("eyes-of-charming-charm-person-mj4mo21xtykja000", "eyes-of-charming", "level-3").targeting.count, 3);
  assert.deepEqual(most("necklace-of-fireballs-fireball-tnit421js5nf6000", "necklace-of-fireballs", "level-7").damage[0].expression, dice(12, 6));
  assert.match(JSON.stringify(most("staff-of-healing-cure-wounds-39dl98cmojfi0000", "staff-of-healing", "level-4").healing), /"addedDice":\{"type":"dice","number":6,"faces":8\}/u);
  assert.deepEqual([["wand-of-lightning-bolts-lightning-bolt-174ppau1y1x0li00", "wand-of-lightning-bolts"],
    ["staff-of-healing-cure-wounds-39dl98cmojfi0000", "staff-of-healing"]].map(([name, id]) => levels(read(name), holding(id, 7)).length), [3, 4]);
});

test("a cast that does not scale, or not by one more use a level, keeps its one cost and asks nothing", () => {
  const spell = {_id: "testBolt00000001", name: "Test Bolt", type: "spell", img: "icons/svg/fire.svg", effects: [], system: {source: SRD, level: 3, identifier: "test-bolt",
    description: {value: "<p>A bolt.</p>"}, properties: [], range: {value: 60, units: "ft"}, target: {template: {}, affects: {type: "creature", count: "1"}},
    activities: {a: {_id: "actsave", type: "save", sort: 0, activation: {type: "action"}, consumption: {targets: []}, effects: [], save: {ability: ["dex"], dc: {calculation: "spellcasting"}},
      damage: {onSave: "half", parts: [{number: 8, denomination: 6, types: ["fire"], custom: {enabled: false}, scaling: {mode: "whole", number: 1}}]}}}}};
  const wand = (scaling, target={}) => convertItem({_id: "testWand00000001", name: "Test Wand", type: "equipment", img: "icons/svg/item-bag.svg", effects: [],
    system: {source: SRD, identifier: "test-wand", properties: ["mgc"], type: {value: "wand"}, description: {value: "<p>A wand.</p>"}, uses: {max: "7", spent: 0, recovery: []},
      activities: {a: {_id: "actcast", type: "cast", sort: 0, activation: {type: "action"}, effects: [], spell: {uuid: "Compendium.dnd5e.spells24.Item.testBolt00000001", level: 3},
        consumption: {scaling, targets: [{type: "itemUses", target: "", value: "1", scaling: {mode: "amount", formula: ""}, ...target}]}}}}},
  {spells: {testBolt00000001: spell}}).items.find(item => item.type === "action").system.definition;
  assert.deepEqual(wand({allowed: true, max: "min(@item.uses.value,3)"}).configuration[0].options.map(option => option.value), [3, 4, 5]);
  assert.deepEqual(wand({allowed: true, max: ""}).configuration[0].options.map(option => option.value), [3, 4, 5, 6, 7, 8, 9], "no limit but its uses, and level 9");
  for ( const definition of [wand({allowed: false, max: "3"}), wand({allowed: true, max: "3"}, {value: "2"}), wand({allowed: true, max: "3"}, {scaling: {mode: ""}})] ) {
    assert.equal(definition.configuration, undefined);
  }
});

test("a Ring of the Ram deals 2d10 and pushes 5 feet for each charge chosen, and is unusable with none", () => {
  const definition = read("ring-of-the-ram-attack-dmgRingOfTheRam0");
  assert.equal(validateActionDefinition(definition).ok, true);
  for ( const spent of [1, 3] ) {
    const chosen = resolveActionConfiguration({definition, actorSystem: holding("ring-of-the-ram", 3), choices: {spent}});
    assert.equal(chosen.ok, true, JSON.stringify(chosen.errors));
    const {damage, push} = chosen.configuration.effectiveDefinition;
    assert.deepEqual([damage[0].expression, push.distance, paid(chosen, "ring-of-the-ram")], [dice(2 * spent, 10), 5 * spent, spent]);
  }
  assert.equal(resolveActionConfiguration({definition, actorSystem: holding("ring-of-the-ram", 2), choices: {spent: 3}}).ok, false);
  assert.deepEqual([1, 0].map(left => evaluatePredicate(definition.requires, {actor: {system: holding("ring-of-the-ram", left)}}).ok), [true, false]);
});
