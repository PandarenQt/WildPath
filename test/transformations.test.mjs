import {test} from "node:test";
import assert from "node:assert/strict";
import {formOverrides, itemContributesWhileTransformed, weaponLostToForm} from "../module/helpers/transformations.mjs";
import {actionBarContext} from "../module/helpers/action-bar-context.mjs";
import {commonAction, commonActionRules} from "../module/helpers/common-actions.mjs";
import {actionDefinitionFromItem} from "../module/helpers/action-definitions.mjs";
import {weaponActionGrants, weaponActionIds} from "../module/helpers/weapon-actions.mjs";

test("a form provides the listed statistics it has; others stay the creature's", () => {
  const beast = {abilities: {might: {value: 18}, agility: {value: 14}, fortitude: {value: 16}, intellect: {value: 2}},
    defenses: {ac: {value: 13}}, resources: {movement: {base: 40}}};
  assert.deepEqual(Object.fromEntries(formOverrides(beast)), {"abilities.might.value": 18, "abilities.agility.value": 14,
    "abilities.fortitude.value": 16, "defenses.ac.value": 13, "resources.movement.base": 40}, "Wild Shape by default: no mental abilities");
  assert.deepEqual(formOverrides(beast, ["abilities.intellect.value", "abilities.wits.value"]), [["abilities.intellect.value", 2]],
    "a statistic the form lacks is skipped");
});

test("while transformed the creature keeps its features and gear by default, and a policy can narrow that", () => {
  const policy = {formRef: "Actor.beast"};
  assert.deepEqual(["feature", "gear", "action"].map(type => itemContributesWhileTransformed(type, policy)), [true, true, false]);
  assert.equal(itemContributesWhileTransformed("gear", {...policy, keepItemTypes: ["feature"]}), false, "gear that melds into the form");
});

/** A level-5 fighter with a Longsword and an Unarmed Strike of its own, and a wolf's bite; `policy`: the form it has. */
function shifter(policy=null) {
  const attack = (id, over={}, extra={}) => ({id, type: "action", name: id, ...extra, system: {active: true, definition: {schemaVersion: 1, id: `action:${id}`, label: id,
    costs: {allOf: [{capability: "action", amount: 1}]}, targeting: {type: "single", required: true, count: 1}, range: {type: "reach", distance: {value: 5, unit: "ft"}},
    attack: {type: "melee", statistic: "weapon", defenseKey: "ac", proficient: true, ...over.attack}, tags: over.tags ?? [],
    damage: [{id: "d", expression: {type: "dice", number: 1, faces: 8}, damageType: "slashing", provenance: "weapon-base"}]}}});
  const items = [attack("sword", {attack: {weapon: {category: "martial", base: "longsword"}, properties: ["versatile"]}}), attack("fist", {tags: ["unarmed"]}),
    attack("spell", {attack: {statistic: "spell"}}), ...(policy ? [attack("bite", {}, {flags: {wildpath: {transformedBy: "shape"}}})] : [])];
  items.get = id => items.find(item => item.id === id);
  return {id: "hero", uuid: "Actor.hero", type: "character", name: "Hero", items, effects: [], transformation: policy ? {effect: {id: "shape"}, policy} : null,
    system: {training: {weapons: ["martial"], masteries: []}, resources: {health: {value: 9, max: 9}, action: {value: 1, max: 1}, bonus: {value: 1, max: 1}, reaction: {value: 1, max: 1}}, pools: []}};
}
const offered = actor => {
  const dip = commonAction(actor, "dip", {...commonActionRules({get: (_scope, key) => key === "dipWeapons"}), dips: ["fire"]});
  return {
    bar: actionBarContext({actor}).groups.flatMap(group => group.actions.map(({id}) => id)),
    opportunity: commonAction(actor, "opportunity").system.definition.id,
    weaponActions: weaponActionIds(actor, "characters").some(id => id.endsWith(":sword")),
    dip: dip ? actionDefinitionFromItem(dip).definition.configuration[0].options.map(({id}) => id) : []
  };
};

test("in a form that can't use them a creature's own weapons are off the bar, and so are their weapon actions, Opportunity Attack and Dip", () => {
  const itself = {bar: ["sword", "fist", "spell"], opportunity: "action:sword", weaponActions: true, dip: ["sword"]};
  assert.deepEqual(offered(shifter()), itself);
  const wolf = shifter({formRef: "Actor.wolf"});
  assert.deepEqual(offered(wolf), {bar: ["fist", "spell", "bite"], opportunity: "action:fist", weaponActions: false, dip: []}, "its features' Unarmed Strike stays");
  assert.deepEqual(weaponActionGrants(wolf, "characters").map(({id}) => id), weaponActionGrants(shifter(), "characters").map(({id}) => id),
    "their uses are kept meanwhile, so taking a form gives none back");
  assert.deepEqual(offered(shifter({formRef: "Actor.newt", keepItemTypes: []})).bar, ["spell", "bite"], "one that keeps no features has the form's attacks only");
  assert.deepEqual(offered(shifter({formRef: "Actor.bat", keepItemTypes: ["feature", "gear", "action"]})), {...itself, bar: [...itself.bar, "bite"]}, "a form that keeps weapons");
});

test("a weapon is lost only to the form its creature has", () => {
  const {items} = shifter();
  assert.equal(weaponLostToForm({...items[0], actor: shifter({formRef: "Actor.wolf"})}), true, "read from its own Actor");
  assert.deepEqual([null, {type: "gear"}, {...items[0], actor: null}].map(item => weaponLostToForm(item)), [false, false, false]);
});
