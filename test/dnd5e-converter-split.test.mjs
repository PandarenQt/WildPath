import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {evaluatePredicate} from "../module/helpers/predicates.mjs";
import {validateActionDefinition} from "../module/helpers/action-definitions.mjs";

// The SRD oozes as converted: when each splits.
for ( const file of ["black-pudding-mmBlackPudding00", "ochre-jelly-mmOchreJelly0000"] ) test(`${file}: when it splits`, () => {
  const creature = JSON.parse(readFileSync(new URL(`../packs/_source/srd-creatures/${file}.json`, import.meta.url), "utf8"));
  const split = creature.items.find(item => item.name === "Split");
  assert.equal(validateActionDefinition(split.system.definition).ok, true);
  assert.equal(validateActionDefinition({...split.system.definition, summon: {...split.system.definition.summon, replacesSource: {sizeSteps: "one"}}}).ok, false);
  assert.deepEqual(split.system.definition.summon.replacesSource, {sizeSteps: -1});
  assert.deepEqual(split.flags.wildpath.conversion?.notes ?? [], []);
  const [trigger] = split.system.ruleElements;
  assert.equal(trigger.data.event, "damage.subjected");
  const splits = ({size="large", health=30, data={damageByType: {slashing: 7}}, conditions=[]}={}) => evaluatePredicate(trigger.data.predicate,
    {size, conditions, actor: {system: {resources: {health: {value: health}}}}, event: {data}}).ok;
  assert.equal(splits(), true, "Slashing, Immune to it or not");
  assert.equal(splits({size: "medium", data: {damageByType: {lightning: 1}}}), true);
  assert.equal(splits({data: {damageByType: {fire: 9}, becameBloodied: true}}), true);
  assert.equal(splits({data: {damageByType: {fire: 9}, becameBloodied: false}}), false, "another type that did not make it Bloodied");
  assert.equal(splits({size: "small"}), false);
  assert.equal(splits({health: 9}), false);
  assert.equal(splits({health: 10}), true);
  assert.equal(splits({conditions: ["incapacitated"]}), false, "no Reaction");
});
