import {test} from "node:test";
import assert from "node:assert/strict";
import {dipsNear} from "../module/adapters/foundry-v14-dip.mjs";
import {commonAction, commonActionRules} from "../module/helpers/common-actions.mjs";
import {actionDefinitionFromItem, validateActionDefinition} from "../module/helpers/action-definitions.mjs";
import {resolveActionConfiguration} from "../module/helpers/action-configuration.mjs";

/** A hero at (0, 0) on 100-pixel, 5-foot fields, `areas` `{x, persistence, hidden}` (one field each) and `others` `{x, effects, hidden}`. */
function scene({areas=[], others=[], items=[]}={}) {
  const where = {id: "scene", grid: {type: 1, size: 100, distance: 5, isSquare: true}};
  const token = (id, x, actor, extra={}) => ({id, x, y: 0, width: 1, height: 1, elevation: 0, parent: where, actor, ...extra,
    getOccupiedGridSpaceOffsets: (data={}) => [{i: 0, j: (data.x ?? x) / 100}]});
  where.tokens = [token("hero", 0, {items}), ...others.map(({x, effects, hidden=false}, index) => token(`o${index}`, x * 100, {effects}, {hidden}))];
  where.tokens.get = id => where.tokens.find(each => each.id === id);
  where.regions = areas.map(({x, persistence, hidden=false}, index) => ({id: `r${index}`, visibility: hidden ? 1 : 2, flags: {wildpath: {area: {topology: "square",
    fields: [{x, y: 0}], band: {bottom: 0, top: 0}, persistence}}}}));
  return where.tokens[0];
}
const deals = damageType => ({triggers: [{on: ["area.entered"], action: {damage: [{damageType}]}}]});

test("a weapon can be dipped in fire or poison within 10 feet: areas, a burning creature, gear in use", t => {
  const {CONST} = globalThis;
  t.after(() => { globalThis.CONST = CONST; });
  globalThis.CONST = {...CONST, REGION_VISIBILITY: {LAYER: 0, GAMEMASTER: 1, ALWAYS: 2, LAYER_UNLOCKED: 3, OBSERVER: 4}};
  assert.deepEqual(dipsNear(scene()), []);
  assert.deepEqual(dipsNear(scene({areas: [{x: 2, persistence: deals("fire")}, {x: 1, persistence: deals("poison")}, {x: 1, persistence: deals("cold")}]})), ["fire", "poison"]);
  assert.deepEqual(dipsNear(scene({areas: [{x: 3, persistence: deals("fire")}]})), [], "15 feet away");
  assert.deepEqual(dipsNear(scene({areas: [{x: 1, persistence: deals("fire"), hidden: true}]})), [], "one the players can't see");
  assert.deepEqual(dipsNear(scene({areas: [{x: 1, persistence: {...deals("fire"), dip: false}}, {x: 1, persistence: {dip: "acid"}}]})), ["acid"], "as the area says");
  const burning = {system: {type: "burning"}};
  assert.deepEqual(dipsNear(scene({others: [{x: 1, effects: [burning]}]})), ["fire"]);
  assert.deepEqual(dipsNear(scene({others: [{x: 1, effects: [{...burning, disabled: true}]}, {x: 1, effects: [burning], hidden: true}, {x: 4, effects: [burning]}]})), []);
  const lit = {flags: {wildpath: {conditionEffect: {metadata: {dip: "fire"}}}}};
  assert.deepEqual(dipsNear(scene({others: [{x: 2, effects: [lit]}]})), ["fire"], "an effect that says so: a torch lit");
  const torch = active => ({type: "gear", system: {active, dip: "fire"}});
  assert.deepEqual([true, false].map(active => dipsNear(scene({items: [torch(active)]}))), [["fire"], []], "only while in use");
});

test("Dip, with its world setting, is a Bonus Action that adds the source's damage to the weapon chosen for some turns", () => {
  const sword = {id: "sword", type: "action", name: "Sword", system: {definition: {schemaVersion: 1, id: "action:sword", label: "Sword",
    costs: {allOf: [{capability: "action", amount: 1}]}, targeting: {type: "single", required: true, count: 1}, range: {type: "reach", distance: {value: 5, unit: "ft"}},
    attack: {type: "melee", statistic: "weapon", defenseKey: "ac", weapon: {category: "martial", base: "longsword"}}, damage: [{id: "d", expression: {type: "dice", number: 1, faces: 8}, damageType: "slashing", provenance: "weapon-base"}]}}};
  const actor = {uuid: "Actor.hero", items: [sword], system: {}};
  const on = commonActionRules({get: (_scope, key) => key === "dipWeapons"});
  assert.equal(commonAction(actor, "dip", {dips: ["fire"]}), null, "off by default");
  assert.equal(commonAction(actor, "dip", on), null, "nothing to dip in");
  assert.equal(commonAction({...actor, items: []}, "dip", {...on, dips: ["fire"]}), null, "no weapon");
  const {definition} = actionDefinitionFromItem(commonAction(actor, "dip", {...on, dips: ["fire", "poison"]}));
  assert.equal(validateActionDefinition(definition).ok, true, JSON.stringify(validateActionDefinition(definition).errors));
  assert.deepEqual([definition.costs.allOf[0].capability, definition.effects.map(effect => effect.duration.value)], ["bonus-action", [3, 10]]);
  const used = resolveActionConfiguration({definition, actorSystem: {resources: {bonus: {value: 1, max: 1}}}, choices: {weapon: "sword", source: "dipped-poison"}, actor});
  assert.equal(used.ok, true, JSON.stringify(used));
  const effects = used.configuration.effectiveDefinition.effects;
  assert.deepEqual([effects.length, effects[0].ruleElements[0].predicate, effects[0].ruleElements[0].data.damageType], [1, {tagsAny: ["weapon:sword"]}, "poison"]);
});

test("an area's dip is a damage type or false", () => {
  const valid = dip => validateActionDefinition({schemaVersion: 1, id: "action:pool", label: "Pool", costs: {allOf: []}, range: {type: "ranged", normal: {value: 30, unit: "ft"}},
    targeting: {type: "area"}, area: {shape: "sphere", size: {value: 5, unit: "ft"}, persistence: {dip}}}).ok;
  assert.deepEqual([valid("poison"), valid(false), valid(undefined), valid(3), valid("")], [true, true, true, false, false]);
});
