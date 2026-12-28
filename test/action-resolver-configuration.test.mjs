import {test} from "node:test";
import assert from "node:assert/strict";
import {createResolvedActionPreview} from "../module/helpers/action-configuration.mjs";
import {AUTOMATION_EVENT_TYPES} from "../module/helpers/automation-events.mjs";
import {casterSystem, costedActionItem, plan} from "./fixtures/action-pipeline.mjs";

function configurableActionDefinition() {
  return {
    schemaVersion: 1,
    id: "action:configured-burst",
    label: "Configured Burst",
    tags: ["spell"],
    costs: {allOf: []},
    targeting: {type: "single", required: true},
    damage: [{
      id: "burst",
      expression: {type: "dice", number: 8, faces: 6},
      damageType: "fire",
      provenance: "spell-base"
    }],
    configuration: [{
      id: "casting-resource",
      type: "resource",
      label: "Cast At",
      required: true,
      cost: {
        anyOf: [
          [{capability: "spell-slot.3", amount: 1}],
          [{capability: "spell-slot.4", amount: 1}],
          [{capability: "spell-slot.5", amount: 1}]
        ]
      },
      levelByResourceId: {
        "spell-slot.3": 3,
        "spell-slot.4": 4,
        "spell-slot.5": 5
      },
      effects: [{
        type: "scaleDamage",
        componentIds: ["burst"],
        levelChoiceId: "casting-resource",
        baseLevel: 3,
        dice: {number: 1, faces: 6}
      }]
    }]
  };
}

function conversionFeature() {
  return [
    {
      id: "enable-conversion",
      type: "boolean",
      source: {type: "feature", slug: "elemental-conversion"},
      effects: [{
        type: "addCost",
        cost: {allOf: [{capability: "sorcery-point", amount: 1}]}
      }]
    },
    {
      id: "conversion-type",
      type: "damage-type",
      required: true,
      dependsOn: {choiceId: "enable-conversion", equals: true},
      allowedDamageTypes: ["cold", "lightning"],
      source: {type: "feature", slug: "elemental-conversion"},
      effects: [{
        type: "replaceDamageType",
        componentIds: ["burst"],
        damageTypeChoiceId: "conversion-type"
      }]
    }
  ];
}

test("ActionResolver consumes configured ActionDefinitions for damage and payment planning", () => {
  const definition = configurableActionDefinition();
  const result = plan({
    actorSystem: casterSystem(),
    action: costedActionItem({...definition, configuration: [...definition.configuration, ...conversionFeature()]}),
    source: {actorId: "caster"},
    targets: [{id: "orc", actorId: "actor-orc", disposition: "enemy"}],
    configuration: {
      choices: {
        "casting-resource": {resourceId: "spell-slot.5"},
        "enable-conversion": true,
        "conversion-type": "lightning"
      }
    },
    damage: {
      components: [{id: "burst", amount: 35}]
    }
  });

  assert.equal(result.ok, true);
  assert.equal(result.state.configuration.castingLevel, 5);
  assert.deepEqual(result.state.configuration.choices.filter(choice => choice.type === "damage-type").map(choice => [choice.id, choice.value]),
    [["conversion-type", "lightning"]]);
  assert.equal(result.context.action.metadata.actionDefinition.id, "action:configured-burst");
  const damage = result.consequences.find(consequence => consequence.type === "damageResolved").damageResolution;
  assert.equal(damage.results[0].components[0].damageType, "lightning");
  assert.equal(damage.results[0].components[0].metadata.actionDefinitionComponent.id, "burst");
  const payment = result.consequences.find(consequence => consequence.type === "resourcePayment").paymentPlan;
  assert.deepEqual(payment.resources.map(resource => resource.resourceId).sort(), [
    "sorcery-point",
    "spell-slot.5"
  ]);
  const resourcePlan = result.mutationPlans.find(plan => plan.type === "resourcePayment").plan;
  assert.deepEqual(resourcePlan.payments.map(payment => payment.resourceId).sort(), [
    "sorcery-point",
    "spell-slot.5"
  ]);
});

test("ActionResolver revalidates resolved configurations and fails before payment when resources change", () => {
  const preview = createResolvedActionPreview({
    definition: configurableActionDefinition(),
    actorSystem: casterSystem(),
    choices: {
      "casting-resource": {resourceId: "spell-slot.5"}
    }
  });
  const result = plan({
    actorSystem: casterSystem({
      pools: [
        {id: "spell-slot.3", label: "3rd-level Spell Slot", value: 1, max: 1}
      ]
    }),
    action: costedActionItem(configurableActionDefinition()),
    source: {actorId: "caster"},
    targets: [{id: "orc", actorId: "actor-orc", disposition: "enemy"}],
    configuration: preview.configuration,
    damage: {
      components: [{id: "burst", amount: 35}]
    }
  });

  assert.equal(preview.ok, true);
  assert.equal(result.ok, false);
  assert.equal(result.code, "RESOURCE_UNAVAILABLE");
  assert.equal(result.state.events.some(event => event.type === AUTOMATION_EVENT_TYPES.PAYMENT_REQUIRED), false);
  assert.equal(result.state.mutationPlans.length, 0);
});
