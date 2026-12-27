import {test} from "node:test";
import assert from "node:assert/strict";
import {qaActionData, verifyDigitalRoll} from "../module/tests/quench/qa-helpers.mjs";
import {actionDefinitionFromAction, actionDefinitionToResolverInput} from "../module/helpers/action-definitions.mjs";
import {createD20RollRequest} from "../module/helpers/rolls.mjs";
import {resolveAttackAgainstDefense, ATTACK_DEFAULT_POLICY} from "../module/resolvers/attack-resolver.mjs";
import {createFoundryDigitalRollProvider} from "../module/adapters/foundry-digital-roll-provider.mjs";

test("persisted QA Action uses current definition translation and guarantees both outcomes for all natural dice", () => {
  const data = qaActionData("run");
  const parsed = actionDefinitionFromAction(JSON.parse(JSON.stringify(data)));
  assert.equal(parsed.ok, true, JSON.stringify(parsed));
  assert.equal(parsed.migrated, false);
  const input = actionDefinitionToResolverInput(parsed.definition);
  assert.deepEqual(data.system.modifiers[0].domains, ["attack.weapon"]);
  assert.equal(parsed.definition.range.distance.value, 5);
  assert.equal(parsed.definition.costs.allOf[0].capability, "action");
  assert.equal(input.damage.components[0].amount, 6);
  for (let natural = 1; natural <= 20; natural++) for (const [ac, hit] of [[1, true], [100, false]]) {
    const resolved = resolveAttackAgainstDefense({roll: {natural, total: natural + 4},
      defense: {value: ac}, policy: input.attack.policy});
    assert.equal(resolved.ok, true);
    assert.equal(resolved.hit, hit, `d20=${natural}, AC=${ac}`);
    assert.equal(resolved.critical, false);
  }
  assert.equal(ATTACK_DEFAULT_POLICY.naturalCriticalHits, true);
  assert.equal(ATTACK_DEFAULT_POLICY.naturalCriticalMisses, true);
  data.system.definition.damage[0].expression.value = 99;
  assert.equal(qaActionData("another").system.definition.damage[0].expression.value, 6);
});

test("digital proof checks actual provider output and rejects numeric-only, manual and uncorrelated results", async () => {
  // Deterministic Roll class is confined to this Node test. Quench never installs one.
  class TestFoundryRoll {
    constructor(formula) { this.formula = formula; }
    async evaluate(options) {
      assert.equal(options.allowInteractive, false);
      this.total = 15;
      this.dice = [{number: 1, faces: 20, results: [{result: 11, active: true}]}];
      return this;
    }
    toJSON() { return {formula: this.formula, total: this.total, terms: this.dice}; }
  }
  const request = createD20RollRequest({id: "roll", resolutionId: "resolution", type: "attack", modifierTotal: 4, modifiers: [{value: 4}]});
  const provided = await createFoundryDigitalRollProvider({RollClass: TestFoundryRoll}).execute(request);
  assert.equal(provided.ok, true, JSON.stringify(provided));
  assert.doesNotThrow(() => verifyDigitalRoll(provided.result, "resolution"));
  for (const patch of [{raw: null}, {provider: {id: "test", type: "test"}},
    {provenance: {type: "manual", method: "manual"}}, {natural: null}, {total: 16}, {resolutionId: "other"}]) {
    assert.throws(() => verifyDigitalRoll({...provided.result, ...patch}, "resolution"));
  }
});
