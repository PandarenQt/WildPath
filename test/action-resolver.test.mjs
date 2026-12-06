import {test} from "node:test";
import assert from "node:assert/strict";
import {ACTION_RESOLUTION_STAGES, ACTION_RESULT_STATUS} from "../module/helpers/action-resolution.mjs";
import {AUTOMATION_EVENT_TYPES} from "../module/helpers/automation-events.mjs";
import {ECONOMY_CAPABILITIES} from "../module/helpers/action-economy.mjs";
import {CREATURE_SIZES} from "../module/helpers/grid-footprints.mjs";
import {TARGET_DEFAULT_SELECTION, TARGET_OPERATIONS} from "../module/helpers/targeting.mjs";
import {WEAPON_SIZE_POLICY_IDS} from "../module/helpers/weapon-sizing.mjs";
import {
  DAMAGE_SCALING_CATEGORIES
} from "../module/resolvers/damage-resolver.mjs";
import {
  ACTION_RESOLVER_CODES,
  commitPlannedActionResult,
  planActionResolution
} from "../module/resolvers/action-resolver.mjs";

/** The legacy planner, then `commitPlannedActionResult`: the commit path the staged pipeline uses. */
async function planAndCommit({actor, targetActors=null, authority=null, durability=null, ...options}) {
  const targetSystems = targetActors ? Object.fromEntries(Object.entries(targetActors).map(([ref, target]) => [ref, target.system])) : null;
  const result = planActionResolution({actorSystem: actor.system, source: {id: actor.id, actorId: actor.id, name: actor.name,
    type: actor.type ?? "actor"}, ...options, durability: durability && targetSystems && !durability.targetSystems
      ? {...(durability === true ? {} : durability), targetSystems} : durability,
    complete: false});
  return commitPlannedActionResult({result, actor, targetActors, authority});
}

function actorSystem(actionValue=1) {
  return {
    resources: {
      action: {value: actionValue, max: 1},
      bonus: {value: 1, max: 1},
      reaction: {value: 1, max: 1},
      movement: {value: 30, max: 30}
    },
    pools: []
  };
}

function targetActorSystem(value=14, max=20) {
  return {
    resources: {
      health: {value, max}
    },
    pools: []
  };
}

function action(cost={allOf: [{capability: ECONOMY_CAPABILITIES.ACTION, amount: 1}]}) {
  return {
    id: "strike",
    type: "action",
    name: "Strike",
    system: {
      tags: ["weapon-attack"],
      getActivationCost: () => cost
    }
  };
}

function attackCandidate(id, defense=null) {
  return {
    id,
    target: {
      id,
      actorId: `actor-${id}`,
      tokenId: `token-${id}`,
      disposition: "enemy",
      defenses: defense == null ? {} : {ac: {value: defense}}
    },
    actor: {id: `actor-${id}`, name: id},
    disposition: "enemy",
    kind: "creature"
  };
}

function saveCandidate(id, total=null) {
  return {
    id,
    target: {
      id,
      actorId: `actor-${id}`,
      tokenId: `token-${id}`,
      disposition: "enemy",
      saves: total == null ? {} : {dex: {total, die: Math.max(total - 5, 1)}}
    },
    actor: {id: `actor-${id}`, name: id},
    disposition: "enemy",
    kind: "creature"
  };
}

function damageComponent(id="base", amount=6, damageType="slashing") {
  return {id, amount, damageType};
}

const CONDITION_DEFINITIONS = {
  restrained: {
    id: "restrained",
    name: "Restrained"
  },
  prone: {
    id: "prone",
    name: "Prone"
  }
};

function conditionTargetActor(id, effects=[]) {
  const actor = {
    id,
    system: targetActorSystem(14, 20),
    effects: [],
    effectCreates: [],
    effectUpdates: [],
    effectDeletes: [],
    async createEmbeddedDocuments(documentName, documents) {
      assert.equal(documentName, "ActiveEffect");
      const created = documents.map(document => createFakeConditionEffect(actor, {
        id: document.id ?? `effect-${actor.effects.length + 1}`,
        ...document
      }));
      actor.effects.push(...created);
      actor.effectCreates.push(...created.map(effect => effect.toObject()));
      return created;
    }
  };
  actor.effects = effects.map(effect => createFakeConditionEffect(actor, effect));
  return actor;
}

function createFakeConditionEffect(actor, data) {
  const effect = {
    id: data.id ?? data._id ?? `effect-${data.system?.type ?? "condition"}`,
    uuid: data.uuid ?? null,
    type: data.type ?? "condition",
    name: data.name ?? data.system?.type ?? "Condition",
    img: data.img ?? null,
    statuses: data.statuses ?? [data.system?.type].filter(Boolean),
    system: structuredClone(data.system ?? {}),
    duration: structuredClone(data.duration ?? null),
    origin: data.origin ?? null,
    flags: structuredClone(data.flags ?? {}),
    async update(updates) {
      actor.effectUpdates.push({id: effect.id, updates: structuredClone(updates)});
      applyDocumentUpdates(effect, updates);
      return effect;
    },
    async delete() {
      actor.effectDeletes.push(effect.id);
      actor.effects = actor.effects.filter(candidate => candidate !== effect);
      return true;
    },
    toObject() {
      return {
        id: effect.id,
        uuid: effect.uuid,
        type: effect.type,
        name: effect.name,
        img: effect.img,
        statuses: structuredClone(effect.statuses),
        system: structuredClone(effect.system),
        duration: structuredClone(effect.duration),
        origin: effect.origin,
        flags: structuredClone(effect.flags)
      };
    }
  };
  return effect;
}

function applyDocumentUpdates(document, updates) {
  for ( const [path, value] of Object.entries(updates) ) {
    const parts = path.split(".");
    let cursor = document;
    for ( const part of parts.slice(0, -1) ) {
      cursor[part] ??= {};
      cursor = cursor[part];
    }
    cursor[parts.at(-1)] = structuredClone(value);
  }
}

test("ActionResolver plans current cost-only action resolution without mutating Actor system", () => {
  const system = actorSystem(1);
  const result = planActionResolution({
    actorSystem: system,
    action: action(),
    source: {actorId: "actor-a", tokenId: "token-a"}
  });

  assert.equal(result.ok, true);
  assert.equal(result.status, ACTION_RESULT_STATUS.SUCCEEDED);
  assert.deepEqual(result.events.map(event => event.type), [
    AUTOMATION_EVENT_TYPES.ACTION_DECLARED,
    AUTOMATION_EVENT_TYPES.PAYMENT_REQUIRED
  ]);
  assert.deepEqual(result.mutationPlans[0].plan.updates, {"system.resources.action.value": 0});
  assert.equal(system.resources.action.value, 1);
});

test("ActionResolver can spend an Action for a Bonus Action activity after Bonus Actions are depleted", () => {
  const system = actorSystem(1);
  system.resources.bonus.value = 0;
  const result = planActionResolution({
    actorSystem: system,
    action: action({allOf: [{capability: ECONOMY_CAPABILITIES.BONUS_ACTION, amount: 1}]}),
    source: {actorId: "actor-a", tokenId: "token-a"}
  });

  assert.equal(result.ok, true);
  assert.equal(result.consequences.at(-1).paymentPlan.mode, "alternative");
  assert.equal(result.consequences.at(-1).paymentPlan.resources[0].resourceId, "economy.action");
  assert.equal(result.consequences.at(-1).paymentPlan.resources[0].policy, "action-for-spent-bonus-action");
  assert.deepEqual(result.mutationPlans[0].plan.updates, {"system.resources.action.value": 0});
  assert.equal(system.resources.action.value, 1);
});

test("ActionResolver reports payment failure as a failed action result", () => {
  const result = planActionResolution({
    actorSystem: actorSystem(0),
    action: action(),
    source: {actorId: "actor-a"}
  });

  assert.equal(result.ok, false);
  assert.equal(result.status, ACTION_RESULT_STATUS.FAILED);
  assert.equal(result.code, ACTION_RESOLVER_CODES.PAYMENT_UNAVAILABLE);
  assert.equal(result.steps.at(-1).stage, ACTION_RESOLUTION_STAGES.RESOURCE_PAYMENT);
  assert.equal(result.mutationPlans.length, 0);
});

test("ActionResolver can resolve explicit targets before payment", () => {
  const result = planActionResolution({
    actorSystem: actorSystem(1),
    action: action(),
    source: {actorId: "actor-a"},
    targets: [{id: "target-a", actorId: "actor-b", disposition: "enemy"}],
    targeting: {
      required: true,
      eligibilityPolicy: {dispositions: ["enemy"]}
    }
  });

  assert.equal(result.ok, true);
  assert.deepEqual(result.events.map(event => event.type), [
    AUTOMATION_EVENT_TYPES.ACTION_DECLARED,
    AUTOMATION_EVENT_TYPES.TARGETS_SELECTED,
    AUTOMATION_EVENT_TYPES.PAYMENT_REQUIRED
  ]);
  assert.deepEqual(result.context.targets.map(target => target.id), ["target-a"]);
  assert.equal(result.steps.find(step => step.stage === ACTION_RESOLUTION_STAGES.TARGETING).code, "OK");
});

test("ActionResolver can resolve an attack after targeting and before payment", () => {
  const result = planActionResolution({
    actorSystem: actorSystem(1),
    action: action(),
    source: {actorId: "actor-a"},
    targeting: {
      required: true,
      candidates: [
        attackCandidate("orc", 14),
        attackCandidate("knight", 19)
      ],
      eligibilityPolicy: {dispositions: ["enemy"]}
    },
    attack: {
      roll: {total: 17, die: 12}
    }
  });

  assert.equal(result.ok, true);
  assert.deepEqual(result.steps.map(step => step.stage), [
    ACTION_RESOLUTION_STAGES.VALIDATION,
    ACTION_RESOLUTION_STAGES.TARGETING,
    ACTION_RESOLUTION_STAGES.ROLL,
    ACTION_RESOLUTION_STAGES.RESOURCE_PAYMENT,
    ACTION_RESOLUTION_STAGES.COMPLETE
  ]);
  assert.deepEqual(result.events.map(event => event.type), [
    AUTOMATION_EVENT_TYPES.ACTION_DECLARED,
    AUTOMATION_EVENT_TYPES.TARGETS_SELECTED,
    AUTOMATION_EVENT_TYPES.ATTACK_ROLL,
    AUTOMATION_EVENT_TYPES.ATTACK_HIT,
    AUTOMATION_EVENT_TYPES.ATTACK_MISS,
    AUTOMATION_EVENT_TYPES.PAYMENT_REQUIRED
  ]);
  const attackStep = result.steps.find(step => step.stage === ACTION_RESOLUTION_STAGES.ROLL);
  assert.deepEqual(attackStep.data.attackResolution.hits.map(hit => hit.target.id), ["orc"]);
  assert.deepEqual(attackStep.data.attackResolution.misses.map(miss => miss.target.id), ["knight"]);
  assert.deepEqual(result.mutationPlans[0].plan.updates, {"system.resources.action.value": 0});
});

test("ActionResolver can resolve saves after targeting and before payment", () => {
  const result = planActionResolution({
    actorSystem: actorSystem(1),
    action: action(),
    source: {actorId: "actor-a"},
    targeting: {
      required: true,
      candidates: [
        saveCandidate("rogue", 18),
        saveCandidate("ogre", 9)
      ]
    },
    save: {
      saveKey: "dex",
      dc: {value: 15, ability: "dex"}
    }
  });

  assert.equal(result.ok, true);
  assert.deepEqual(result.steps.map(step => step.stage), [
    ACTION_RESOLUTION_STAGES.VALIDATION,
    ACTION_RESOLUTION_STAGES.TARGETING,
    ACTION_RESOLUTION_STAGES.ROLL,
    ACTION_RESOLUTION_STAGES.RESOURCE_PAYMENT,
    ACTION_RESOLUTION_STAGES.COMPLETE
  ]);
  const saveStep = result.steps.find(step => step.stage === ACTION_RESOLUTION_STAGES.ROLL);
  assert.deepEqual(saveStep.data.saveResolution.successes.map(save => save.target.id), ["rogue"]);
  assert.deepEqual(saveStep.data.saveResolution.failures.map(save => save.target.id), ["ogre"]);
  assert.deepEqual(result.events.map(event => event.type), [
    AUTOMATION_EVENT_TYPES.ACTION_DECLARED,
    AUTOMATION_EVENT_TYPES.TARGETS_SELECTED,
    AUTOMATION_EVENT_TYPES.SAVE_ROLL,
    AUTOMATION_EVENT_TYPES.SAVE_SUCCESS,
    AUTOMATION_EVENT_TYPES.SAVE_ROLL,
    AUTOMATION_EVENT_TYPES.SAVE_FAILURE,
    AUTOMATION_EVENT_TYPES.PAYMENT_REQUIRED
  ]);
  assert.deepEqual(result.consequences.map(consequence => consequence.type), [
    "targetsSelected",
    "saveResolved",
    "resourcePayment"
  ]);
  assert.deepEqual(result.mutationPlans[0].plan.updates, {"system.resources.action.value": 0});
});

test("ActionResolver can resolve damage for attack hits before payment", () => {
  const result = planActionResolution({
    actorSystem: actorSystem(1),
    action: action(),
    source: {actorId: "actor-a"},
    targeting: {
      required: true,
      candidates: [
        attackCandidate("orc", 14),
        attackCandidate("knight", 19)
      ]
    },
    attack: {
      roll: {total: 17, die: 12}
    },
    damage: {
      components: [damageComponent("slash", 6, "slashing")]
    }
  });

  assert.equal(result.ok, true);
  assert.deepEqual(result.steps.map(step => step.stage), [
    ACTION_RESOLUTION_STAGES.VALIDATION,
    ACTION_RESOLUTION_STAGES.TARGETING,
    ACTION_RESOLUTION_STAGES.ROLL,
    ACTION_RESOLUTION_STAGES.CONSEQUENCE,
    ACTION_RESOLUTION_STAGES.RESOURCE_PAYMENT,
    ACTION_RESOLUTION_STAGES.COMPLETE
  ]);
  const damageStep = result.steps.find(step => step.stage === ACTION_RESOLUTION_STAGES.CONSEQUENCE);
  assert.deepEqual(damageStep.data.damageResolution.totals, {orc: 6});
  assert.deepEqual(damageStep.data.damageResolution.results.map(target => target.target.id), ["orc"]);
  assert.deepEqual(result.consequences.map(consequence => consequence.type), [
    "targetsSelected",
    "attackResolved",
    "damageResolved",
    "resourcePayment"
  ]);
  assert.deepEqual(result.mutationPlans[0].plan.updates, {"system.resources.action.value": 0});
});

test("ActionResolver can attach target durability plans to resolved damage", () => {
  const orcSystem = targetActorSystem(14, 20);
  const result = planActionResolution({
    actorSystem: actorSystem(1),
    action: action(),
    source: {actorId: "actor-a"},
    targets: [{id: "orc", actorId: "actor-orc", tokenId: "token-orc"}],
    damage: {
      components: [damageComponent("slash", 6, "slashing")]
    },
    durability: {
      targetSystems: {
        "actor:actor-orc": orcSystem
      }
    }
  });

  assert.equal(result.ok, true);
  const damageStep = result.steps.find(step => step.stage === ACTION_RESOLUTION_STAGES.CONSEQUENCE);
  assert.deepEqual(damageStep.data.damageResolution.totals, {orc: 6});
  assert.equal(damageStep.data.durabilityResolution.ok, true);
  assert.deepEqual(damageStep.data.durabilityResolution.mutationPlans[0].plan.updates, {
    "system.resources.health.value": 8
  });
  assert.deepEqual(result.mutationPlans.map(plan => plan.type), ["durabilityDamage", "resourcePayment"]);
  assert.equal(orcSystem.resources.health.value, 14);
});

test("ActionResolver can attach concentration check requests after adjusted damage", () => {
  const mageSystem = targetActorSystem(40, 40);
  const result = planActionResolution({
    actorSystem: actorSystem(1),
    action: action(),
    source: {actorId: "actor-a"},
    targets: [{id: "mage", actorId: "actor-mage"}],
    damage: {
      components: [damageComponent("force", 28, "force")],
      concentration: {
        states: {
          "actor:actor-mage": {
            active: true,
            actorId: "actor-mage",
            originRef: "item:spell"
          }
        }
      }
    },
    durability: {
      targetSystems: {
        "actor:actor-mage": mageSystem
      }
    }
  });

  assert.equal(result.ok, true);
  const damageStep = result.steps.find(step => step.stage === ACTION_RESOLUTION_STAGES.CONSEQUENCE);
  const concentration = damageStep.data.durabilityResolution.concentration;
  assert.equal(concentration.checkRequests.length, 1);
  assert.equal(concentration.checkRequests[0].dc, 14);
  assert.equal(concentration.checkRequests[0].originRef, "item:spell");
  assert.deepEqual(result.mutationPlans.map(plan => plan.type), ["durabilityDamage", "resourcePayment"]);
});

test("ActionResolver stops before payment when requested durability target systems are missing", () => {
  const result = planActionResolution({
    actorSystem: actorSystem(1),
    action: action(),
    source: {actorId: "actor-a"},
    targets: [{id: "orc", actorId: "actor-orc"}],
    damage: {
      components: [damageComponent("slash", 6, "slashing")]
    },
    durability: true
  });

  assert.equal(result.ok, false);
  assert.equal(result.code, ACTION_RESOLVER_CODES.DAMAGE_FAILED);
  assert.equal(result.steps.at(-1).stage, ACTION_RESOLUTION_STAGES.CONSEQUENCE);
  assert.equal(result.events.some(event => event.type === AUTOMATION_EVENT_TYPES.PAYMENT_REQUIRED), false);
  assert.equal(result.mutationPlans.length, 0);
});

test("ActionResolver can attach target durability plans to resolved healing", () => {
  const allySystem = targetActorSystem(3, 12);
  const result = planActionResolution({
    actorSystem: actorSystem(1),
    action: action(),
    source: {actorId: "actor-a"},
    targets: [{id: "ally", actorId: "actor-ally", tokenId: "token-ally"}],
    healing: {
      components: [{id: "cure", amount: 6, healingType: "vitality"}]
    },
    durability: {
      targetSystems: {
        "actor:actor-ally": allySystem
      }
    }
  });

  assert.equal(result.ok, true);
  const healingStep = result.steps.find(step => step.data.healingResolution);
  assert.deepEqual(healingStep.data.healingResolution.totals, {ally: 6});
  assert.equal(healingStep.data.durabilityResolution.ok, true);
  assert.deepEqual(healingStep.data.durabilityResolution.mutationPlans[0].plan.updates, {
    "system.resources.health.value": 9
  });
  assert.deepEqual(result.mutationPlans.map(plan => plan.type), ["durabilityHealing", "resourcePayment"]);
  assert.equal(allySystem.resources.health.value, 3);
});

test("ActionResolver can apply save outcome policies to per-target damage", () => {
  const result = planActionResolution({
    actorSystem: actorSystem(1),
    action: action(),
    source: {actorId: "actor-a"},
    targeting: {
      required: true,
      candidates: [
        saveCandidate("rogue", 18),
        saveCandidate("ogre", 9)
      ]
    },
    save: {
      saveKey: "dex",
      dc: {value: 15, ability: "dex"}
    },
    damage: {
      saveOutcomePolicy: {
        success: "half",
        failure: "full"
      },
      components: [damageComponent("burst", 9, "fire")]
    }
  });

  const damageResolution = result.steps.find(step => step.stage === ACTION_RESOLUTION_STAGES.CONSEQUENCE)
    .data.damageResolution;
  const rogueDamage = damageResolution.results.find(entry => entry.target.id === "rogue");
  const ogreDamage = damageResolution.results.find(entry => entry.target.id === "ogre");

  assert.equal(result.ok, true);
  assert.deepEqual(damageResolution.totals, {rogue: 4, ogre: 9});
  assert.equal(rogueDamage.components[0].metadata.saveOutcomeDamagePolicy.multiplier, 0.5);
  assert.equal(rogueDamage.components[0].metadata.saveOutcomeDamagePolicy.originalAmount, 9);
  assert.equal(ogreDamage.components[0].metadata.saveOutcomeDamagePolicy, undefined);
});

test("ActionResolver plans save-gated condition effects only for matching save outcomes", () => {
  const result = planActionResolution({
    actorSystem: actorSystem(1),
    action: action(),
    source: {actorId: "caster"},
    targeting: {
      required: true,
      candidates: [
        saveCandidate("rogue", 18),
        saveCandidate("ogre", 9)
      ]
    },
    save: {
      saveKey: "dex",
      dc: {value: 15, ability: "dex"}
    },
    effects: {
      conditionDefinitions: CONDITION_DEFINITIONS,
      conditions: [{
        conditionId: "restrained",
        saveOutcomePolicy: {applyOn: ["failure"]},
        duration: {
          unit: "round",
          value: 1,
          expires: "sourceTurnEnd"
        },
        concentration: true,
        origin: "item:ensnaring-strike"
      }]
    }
  });

  const effectsStep = result.steps.find(step => step.stage === ACTION_RESOLUTION_STAGES.EFFECTS);
  const effectResolution = effectsStep.data.effectResolution;
  const conditionPlan = effectResolution.conditionPlans[0];

  assert.equal(result.ok, true);
  assert.deepEqual(result.mutationPlans.map(plan => plan.type), ["conditionEffect", "resourcePayment"]);
  assert.deepEqual(effectResolution.conditionPlans.map(plan => plan.target.id), ["ogre"]);
  assert.deepEqual(effectResolution.skipped.map(entry => entry.target.id), ["rogue"]);
  assert.equal(conditionPlan.conditionId, "restrained");
  assert.equal(conditionPlan.mutationPlan.metadata.saveOutcome, "failure");
  assert.equal(conditionPlan.mutationPlan.duration.expires, "sourceTurnEnd");
  assert.equal(conditionPlan.mutationPlan.concentration.required, true);
  assert.equal(conditionPlan.mutationPlan.concentration.originRef, "item:ensnaring-strike");
});

test("ActionResolver fails before payment when condition effect data is invalid", () => {
  const result = planActionResolution({
    actorSystem: actorSystem(1),
    action: action(),
    source: {actorId: "caster"},
    targets: [{id: "target-a", actorId: "actor-target"}],
    effects: {
      conditionDefinitions: CONDITION_DEFINITIONS,
      conditions: [{
        conditionId: "not-real"
      }]
    }
  });

  assert.equal(result.ok, false);
  assert.equal(result.code, ACTION_RESOLVER_CODES.EFFECTS_FAILED);
  assert.equal(result.steps.at(-1).stage, ACTION_RESOLUTION_STAGES.EFFECTS);
  assert.equal(result.events.some(event => event.type === AUTOMATION_EVENT_TYPES.PAYMENT_REQUIRED), false);
  assert.equal(result.mutationPlans.length, 0);
});

test("ActionResolver applies WeaponSizePolicy to manufactured weapon damage before resolution", () => {
  const result = planActionResolution({
    actorSystem: actorSystem(1),
    action: action(),
    source: {actorId: "actor-a"},
    targeting: {
      required: true,
      candidates: [attackCandidate("ogre", 12)]
    },
    attack: {
      roll: {total: 18, die: 13}
    },
    damage: {
      weaponSize: {
        manufactured: true,
        ruleset: WEAPON_SIZE_POLICY_IDS.RULES_2014,
        effectiveWielderSize: CREATURE_SIZES.LARGE,
        effectiveWeaponSize: CREATURE_SIZES.LARGE
      },
      components: [
        {
          id: "weapon-base",
          amount: 7,
          dice: {number: 1, faces: 8},
          damageType: "slashing",
          scalingCategory: DAMAGE_SCALING_CATEGORIES.WEAPON_SIZE
        },
        {
          id: "flame",
          amount: 4,
          dice: {number: 1, faces: 6},
          damageType: "fire"
        }
      ]
    }
  });

  const damageResolution = result.steps.find(step => step.stage === ACTION_RESOLUTION_STAGES.CONSEQUENCE)
    .data.damageResolution;
  const [weaponBase, flame] = damageResolution.results[0].components;

  assert.equal(result.ok, true);
  assert.equal(damageResolution.weaponDamageScaling.multiplier, 2);
  assert.equal(weaponBase.dice.number, 2);
  assert.equal(weaponBase.metadata.weaponSizeScaling.multiplier, 2);
  assert.equal(flame.dice.number, 1);
  assert.deepEqual(damageResolution.totals, {ogre: 11});
});

test("ActionResolver does not apply WeaponSizePolicy without a manufactured weapon marker", () => {
  const result = planActionResolution({
    actorSystem: actorSystem(1),
    action: action(),
    source: {actorId: "actor-a"},
    targets: [{id: "bear", actorId: "actor-bear"}],
    damage: {
      weaponSize: {
        weapon: {kind: "natural"},
        ruleset: WEAPON_SIZE_POLICY_IDS.RULES_2014,
        effectiveWielderSize: CREATURE_SIZES.LARGE,
        effectiveWeaponSize: CREATURE_SIZES.LARGE
      },
      components: [{
        id: "claw",
        amount: 8,
        dice: {number: 1, faces: 8},
        damageType: "slashing",
        scalingCategory: DAMAGE_SCALING_CATEGORIES.WEAPON_SIZE
      }]
    }
  });

  const damageResolution = result.steps.find(step => step.stage === ACTION_RESOLUTION_STAGES.CONSEQUENCE)
    .data.damageResolution;

  assert.equal(result.ok, true);
  assert.equal(damageResolution.weaponDamageScaling, undefined);
  assert.equal(damageResolution.results[0].components[0].dice.number, 1);
});

test("ActionResolver skips damage when an attack misses but still plans payment", () => {
  const result = planActionResolution({
    actorSystem: actorSystem(1),
    action: action(),
    source: {actorId: "actor-a"},
    targeting: {
      required: true,
      candidates: [attackCandidate("armored", 20)]
    },
    attack: {
      roll: {total: 12, die: 7}
    },
    damage: {
      components: [damageComponent("slash", 6, "slashing")]
    }
  });

  assert.equal(result.ok, true);
  const damageStep = result.steps.find(step => step.stage === ACTION_RESOLUTION_STAGES.CONSEQUENCE);
  assert.deepEqual(damageStep.data.damageResolution.totals, {});
  assert.deepEqual(damageStep.data.damageResolution.skipped.map(skip => skip.target.id), ["armored"]);
  assert.equal(damageStep.data.damageResolution.skipped[0].reason, "attack did not hit");
  assert.equal(result.events.some(event => event.type === AUTOMATION_EVENT_TYPES.PAYMENT_REQUIRED), true);
  assert.deepEqual(result.mutationPlans[0].plan.updates, {"system.resources.action.value": 0});
});

test("ActionResolver stops before payment when damage data is invalid", () => {
  const result = planActionResolution({
    actorSystem: actorSystem(1),
    action: action(),
    source: {actorId: "actor-a"},
    targets: [{id: "target-a", actorId: "actor-b", disposition: "enemy"}],
    damage: {
      components: [{id: "missing-amount", damageType: "fire"}]
    }
  });

  assert.equal(result.ok, false);
  assert.equal(result.code, ACTION_RESOLVER_CODES.DAMAGE_FAILED);
  assert.equal(result.steps.at(-1).stage, ACTION_RESOLUTION_STAGES.CONSEQUENCE);
  assert.equal(result.errors[0].reason, "MISSING_AMOUNT");
  assert.equal(result.events.some(event => event.type === AUTOMATION_EVENT_TYPES.PAYMENT_REQUIRED), false);
  assert.equal(result.mutationPlans.length, 0);
});

test("ActionResolver stops before payment when attack data is invalid", () => {
  const result = planActionResolution({
    actorSystem: actorSystem(1),
    action: action(),
    source: {actorId: "actor-a"},
    targeting: {
      required: true,
      candidates: [attackCandidate("unknown")]
    },
    attack: {
      roll: {total: 17, die: 12}
    }
  });

  assert.equal(result.ok, false);
  assert.equal(result.code, ACTION_RESOLVER_CODES.ATTACK_FAILED);
  assert.equal(result.steps.at(-1).stage, ACTION_RESOLUTION_STAGES.ROLL);
  assert.equal(result.errors[0].reason, "MISSING_DEFENSE");
  assert.equal(result.events.some(event => event.type === AUTOMATION_EVENT_TYPES.PAYMENT_REQUIRED), false);
  assert.equal(result.mutationPlans.length, 0);
});

test("ActionResolver stops before payment when save data is invalid", () => {
  const result = planActionResolution({
    actorSystem: actorSystem(1),
    action: action(),
    source: {actorId: "actor-a"},
    targets: [{id: "target-a", actorId: "actor-b"}],
    save: {
      dc: {value: 15}
    }
  });

  assert.equal(result.ok, false);
  assert.equal(result.code, ACTION_RESOLVER_CODES.SAVE_FAILED);
  assert.equal(result.steps.at(-1).stage, ACTION_RESOLUTION_STAGES.ROLL);
  assert.equal(result.errors[0].reason, "MISSING_SAVE_TOTAL");
  assert.equal(result.events.some(event => event.type === AUTOMATION_EVENT_TYPES.PAYMENT_REQUIRED), false);
  assert.equal(result.mutationPlans.length, 0);
});

test("ActionResolver stops before payment when required targets are missing", () => {
  const result = planActionResolution({
    actorSystem: actorSystem(1),
    action: action(),
    source: {actorId: "actor-a"},
    targeting: {required: true}
  });

  assert.equal(result.ok, false);
  assert.equal(result.code, ACTION_RESOLVER_CODES.TARGETING_FAILED);
  assert.equal(result.events.some(event => event.type === AUTOMATION_EVENT_TYPES.PAYMENT_REQUIRED), false);
  assert.equal(result.mutationPlans.length, 0);
});

test("ActionResolver preserves TargetResolver refinement failures", () => {
  const result = planActionResolution({
    actorSystem: actorSystem(1),
    action: action(),
    source: {actorId: "actor-a"},
    targets: [
      {id: "target-a", actorId: "actor-a"},
      {id: "target-b", actorId: "actor-b"}
    ],
    targeting: {
      required: true,
      refinementPolicy: {
        defaultSelection: TARGET_DEFAULT_SELECTION.NONE,
        allowedOperations: [TARGET_OPERATIONS.SELECT],
        maxSelections: 1
      },
      decisions: [
        {operation: TARGET_OPERATIONS.SELECT, targetId: "target-a"},
        {operation: TARGET_OPERATIONS.SELECT, targetId: "target-b"}
      ]
    }
  });

  assert.equal(result.ok, false);
  assert.equal(result.code, ACTION_RESOLVER_CODES.TARGETING_FAILED);
  assert.equal(result.errors[0].reason, "TARGETING_FAILED");
});

test("ActionResolver execution commits resource plans and emits payment committed", async () => {
  const calls = [];
  const actor = {
    id: "actor-a",
    name: "Aria",
    type: "character",
    system: actorSystem(1),
    async update(updates) {
      calls.push(updates);
    }
  };
  const result = await planAndCommit({actor, action: action()});

  assert.equal(result.ok, true);
  assert.deepEqual(calls, [{"system.resources.action.value": 0}]);
  assert.deepEqual(result.events.map(event => event.type), [
    AUTOMATION_EVENT_TYPES.ACTION_DECLARED,
    AUTOMATION_EVENT_TYPES.PAYMENT_REQUIRED,
    AUTOMATION_EVENT_TYPES.PAYMENT_COMMITTED
  ]);
  assert.equal(result.steps.at(-1).stage, ACTION_RESOLUTION_STAGES.COMPLETE);
});

test("two payments from one pool, both planned before the Action, spend one after the other", async () => {
  const {executeActionMutationTransaction} = await import("../module/resolvers/action-resolver.mjs");
  const calls = [];
  const actor = {id: "sorc", uuid: "Actor.sorc", name: "Sorc", type: "character", system: actorSystem(1),
    async update(updates) { calls.push(updates); }};
  const spend = (amount, extra={}) => ({type: "resourcePayment", resolver: "ResourceResolver", ...extra, plan: {ok: true,
    updates: {"system.pools.0.value": 3 - amount}, payments: [{resourceId: "font-of-magic", path: "system.pools.0.value", from: 3, to: 3 - amount, amount}]}});
  const committed = await executeActionMutationTransaction({result: {mutationPlans: [spend(2), spend(1, {payerRef: "Actor.sorc"})], context: {}},
    actor, targetActors: {"Actor.sorc": actor}});
  assert.equal(committed.ok, true, JSON.stringify(committed));
  assert.deepEqual(calls.map(call => call["system.pools.0.value"]), [1, 0], "Quickened's 2, then Seeking's 1, of 3");
});

test("a payment planned when the Action began is spent from what the pool holds at commit, or refused when it no longer pays", async () => {
  const {executeActionMutationTransaction} = await import("../module/resolvers/action-resolver.mjs");
  // A sorcerer whose writes land a tick after they are sent, as Foundry's round trip does.
  const sorcerer = (points, {failing=false}={}) => {
    const actor = {id: "sorc", uuid: "Actor.sorc", name: "Sorc", type: "character", writes: [],
      system: {...actorSystem(1), pools: [{id: "font-of-magic", value: points, max: 5}]},
      async update(updates) {
        await new Promise(resolve => setImmediate(resolve));
        if ( failing ) throw new Error("refused");
        actor.writes.push(updates);
        for ( const [path, value] of Object.entries(updates) ) actor.system.pools[Number(path.split(".")[2])].value = value;
        return true;
      }};
    return actor;
  };
  const snapshotActor = actor => structuredClone(actor.system);
  // Planned from 3 points, as the Action began.
  const spend = (amount, extra={}) => ({type: "resourcePayment", resolver: "ResourceResolver", ...extra, plan: {ok: true,
    updates: {"system.pools.0.value": 3 - amount}, payments: [{resourceId: "font-of-magic", path: "system.pools.0.value", from: 3, to: 3 - amount, amount}]}});
  const commit = (actor, plans, targetActors={}) => executeActionMutationTransaction({result: {mutationPlans: plans, context: {}}, actor,
    targetActors, snapshotActor});

  const spent = sorcerer(2);
  assert.equal((await commit(spent, [spend(2)])).ok, true);
  assert.equal(spent.system.pools[0].value, 0, "another Action spent 1 meanwhile: 2 - 2, not the planned 3 - 2");

  const short = sorcerer(1);
  const refused = await commit(short, [spend(2)]);
  assert.equal(refused.ok, false);
  assert.deepEqual([refused.stage, refused.code], [ACTION_RESOLUTION_STAGES.RESOURCE_PAYMENT, "RESOURCE_COMMIT_FAILED"]);
  assert.deepEqual(short.writes, [], "1 point can't pay 2: nothing is written");

  const racing = sorcerer(3);
  const both = await Promise.all([commit(racing, [spend(1)]), commit(racing, [spend(1)])]);
  assert.equal(both.every(result => result.ok), true);
  assert.equal(racing.system.pools[0].value, 1, "two Actions planned from 3 points each spend 1");

  const undone = sorcerer(2);
  const controller = sorcerer(3, {failing: true});
  const rolledBack = await commit(undone, [spend(2), spend(1, {payerRef: "Actor.ctrl"})], {"Actor.ctrl": controller});
  assert.equal(rolledBack.ok, false);
  assert.equal(undone.system.pools[0].value, 2, "its own 2 given back, to what it held at commit, not the planned 3");
});

test("an Action taking the last Temporary Hit Points ends temporaryHealthGone effects only after it commits, never when rolled back", async () => {
  const {executeActionMutationTransaction} = await import("../module/resolvers/action-resolver.mjs");
  const {createActorDamageMutationPlan} = await import("../module/resolvers/durability-resolver.mjs");
  const creature = (id, {failing=false}={}) => {
    const actor = {id, uuid: `Actor.${id}`, name: id, type: "npc", system: {resources: {health: {value: 10, max: 10, temp: 5}},
      pools: [{id: "p", value: 1, max: 1}]}, options: [], ended: 0,
      endTemporaryHealthEffects() { actor.ended += 1; return Promise.resolve([]); },
      async update(updates, options) {
        if ( failing ) throw new Error("refused");
        actor.options.push(options);
        for ( const [path, next] of Object.entries(updates) ) {
          const keys = path.replace(/^system\./, "").split(".");
          keys.slice(0, -1).reduce((node, key) => node[key], actor.system)[keys.at(-1)] = next;
        }
        return true;
      }};
    return actor;
  };
  const target = {id: "warlock", actorId: "warlock"};
  const damage = {type: "durabilityDamage", targetRef: "Actor.warlock", target,
    plan: createActorDamageMutationPlan({resources: {health: {value: 10, max: 10, temp: 5}}}, {amount: 7, target})};
  const failingPay = {type: "resourcePayment", resolver: "ResourceResolver", payerRef: "Actor.payer",
    plan: {ok: true, updates: {"system.pools.0.value": 0}, payments: [{resourceId: "p", path: "system.pools.0.value", from: 1, to: 0, amount: 1}]}};
  const run = async plans => {
    const warlock = creature("warlock");
    const result = await executeActionMutationTransaction({result: {mutationPlans: plans, context: {}}, actor: creature("source"),
      targetActors: {"Actor.warlock": warlock, "actor:warlock": warlock, "Actor.payer": creature("payer", {failing: true})},
      authority: true, snapshotActor: actor => structuredClone(actor.system)});
    return {result, warlock};
  };
  const done = await run([damage]);
  assert.equal(done.result.ok, true, JSON.stringify(done.result));
  assert.equal(done.warlock.options[0]?.wildpath?.endsAfterCommit, true, "its update ends nothing itself");
  assert.equal(done.warlock.ended, 1, "ended once the transaction committed");
  const undone = await run([damage, failingPay]);
  assert.equal(undone.result.ok, false);
  assert.equal(undone.warlock.system.resources.health.temp, 5, "its Temporary Hit Points restored");
  assert.equal(undone.warlock.ended, 0, "a rolled-back Action ends nothing");
});

test("a drop to 0 the commit no longer makes pays no rescue and gives no reward; one it still makes does (whenDropped)", async () => {
  const {executeActionMutationTransaction} = await import("../module/resolvers/action-resolver.mjs");
  const {createActorDamageMutationPlan, createActorHealingMutationPlan} = await import("../module/resolvers/durability-resolver.mjs");
  // Creatures whose writes land a tick after they are sent, as Foundry's round trip does.
  const creature = (id, system) => {
    const actor = {id, uuid: `Actor.${id}`, name: id, type: "npc", system, writes: [],
      async update(updates) {
        await new Promise(resolve => setImmediate(resolve));
        actor.writes.push(updates);
        for ( const [path, next] of Object.entries(updates) ) {
          const keys = path.replace(/^system\./, "").split(".");
          keys.slice(0, -1).reduce((node, key) => node[key], actor.system)[keys.at(-1)] = next;
        }
        return true;
      }};
    return actor;
  };
  const snapshotActor = actor => structuredClone(actor.system);
  const orcTarget = {id: "orc", actorId: "orc", tokenId: "token-orc"};
  // Planned on an orc at 3: 10 damage drops it, its Relentless Endurance keeps it at 1 for a use, and the warlock that
  // dropped it gains 7 Temporary Hit Points.
  const planned = keptUp => {
    const damage = createActorDamageMutationPlan({resources: {health: {value: 3, max: 30}}}, {amount: 10, target: orcTarget});
    return [
      {type: "durabilityDamage", targetRef: "Actor.orc", target: orcTarget,
        plan: keptUp ? {...damage, to: 1, updates: {"system.resources.health.value": 1}} : damage},
      ...(keptUp ? [] : [{type: "durabilityHealing", targetRef: "Actor.warlock", target: {actorId: "warlock"},
        plan: createActorHealingMutationPlan({resources: {health: {value: 10, max: 10, temp: 0}}},
          {healingResult: {total: 7, byHealingType: {temporary: 7}}, target: {actorId: "warlock"}}),
        whenDropped: {targets: [orcTarget], down: true}}]),
      ...(keptUp ? [{type: "resourcePayment", resolver: "ResourceResolver", payerRef: "Actor.orc", whenDropped: {targets: [orcTarget]},
        plan: {ok: true, updates: {"system.pools.0.value": 0},
          payments: [{resourceId: "relentless", path: "system.pools.0.value", from: 1, to: 0, amount: 1}]}}] : [])
    ];
  };
  const run = async (health, keptUp) => {
    const orc = creature("orc", {resources: {health: {value: health, max: 30}}, pools: [{id: "relentless", value: 1, max: 1}]});
    const warlock = creature("warlock", {resources: {health: {value: 10, max: 10, temp: 0}}, pools: []});
    const committed = await executeActionMutationTransaction({result: {mutationPlans: planned(keptUp), context: {}}, actor: warlock,
      targetActors: {"Actor.orc": orc, "token:token-orc": orc, "actor:warlock": warlock}, authority: true, snapshotActor});
    assert.equal(committed.ok, true, JSON.stringify(committed));
    return {orc, warlock, types: committed.mutationPlans.map(entry => entry.type)};
  };

  const healed = await run(20, true);
  assert.deepEqual([healed.orc.system.resources.health.value, healed.orc.system.pools[0].value], [10, 1],
    "healed to 20 meanwhile: 10 leaves it at 10, and Relentless Endurance's use is not spent");
  assert.deepEqual(healed.types, ["durabilityDamage"], "the payment that wrote nothing is left out");
  const kept = await run(3, true);
  assert.deepEqual([kept.orc.system.resources.health.value, kept.orc.system.pools[0].value], [1, 0], "still dropped: kept up, use spent");

  const spared = await run(20, false);
  assert.deepEqual([spared.orc.system.resources.health.value, spared.warlock.system.resources.health.temp, spared.warlock.writes],
    [10, 0, []], "no longer dropped: no Dark One's Blessing");
  assert.deepEqual(spared.types, ["durabilityDamage"]);
  const dropped = await run(5, false);
  assert.deepEqual([dropped.orc.system.resources.health.value, dropped.warlock.system.resources.health.temp], [0, 7],
    "at 5 it still drops: the reward is given");

  // Planned on an orc at 20 (no drop), lowered to 5 meanwhile: only the commit drops it (zeroHpUnchecked), and its rescue,
  // checked after the commit, may yet keep it up, so that drop gives no reward.
  const orc = creature("orc", {resources: {health: {value: 5, max: 30}}, pools: []});
  const warlock = creature("warlock", {resources: {health: {value: 10, max: 10, temp: 0}}, pools: []});
  const [, reward] = planned(false);
  const late = await executeActionMutationTransaction({result: {context: {}, mutationPlans: [{type: "durabilityDamage",
    targetRef: "Actor.orc", target: orcTarget, plan: createActorDamageMutationPlan({resources: {health: {value: 20, max: 30}}},
      {amount: 10, target: orcTarget})}, reward]}, actor: warlock,
    targetActors: {"Actor.orc": orc, "token:token-orc": orc, "actor:warlock": warlock}, authority: true, snapshotActor});
  assert.equal(late.ok, true, JSON.stringify(late));
  assert.equal(late.mutationPlans[0].plan.zeroHpUnchecked, true);
  assert.deepEqual([orc.system.resources.health.value, warlock.system.resources.health.temp], [0, 0], "dropped only at commit: no reward");
});

test("an Action's effect writes carry wildpath.byAction, so the dying hook leaves its Exhaustion 6 to the Action", async () => {
  const {executeActionMutationTransaction} = await import("../module/resolvers/action-resolver.mjs");
  const operations = [];
  const hero = {id: "hero", uuid: "Actor.hero", name: "Hero", type: "character", system: actorSystem(1), effects: [],
    async update() { return true; },
    async createEmbeddedDocuments(name, documents, operation) {
      operations.push(operation);
      const created = documents.map(data => ({...data, id: "effect-exhaustion"}));
      this.effects.push(...created);
      return created;
    }};
  const plan = {type: "conditionEffect", conditionId: "exhaustion", levels: 6, action: "update", stacking: true, maxLevel: 6,
    definition: {name: "Exhaustion"}, duration: null, concentration: null, sourceRef: null, originRef: null, metadata: {}};
  const committed = await executeActionMutationTransaction({result: {mutationPlans: [{type: "conditionEffect", resolver: "EffectResolver",
    targetRef: "Actor.hero", target: {actorId: "hero"}, conditionId: "exhaustion", levels: 6, plan}], context: {}},
    actor: hero, targetActors: {"Actor.hero": hero, "actor:hero": hero}, authority: true});
  assert.equal(committed.ok, true, JSON.stringify(committed));
  assert.equal(hero.effects[0].system.level, 6);
  assert.deepEqual(operations, [{wildpath: {byAction: true}}]);
});

test("ActionResolver execution commits payment after an attack miss", async () => {
  const calls = [];
  const actor = {
    id: "actor-a",
    name: "Aria",
    type: "character",
    system: actorSystem(1),
    async update(updates) {
      calls.push(updates);
    }
  };
  const result = await planAndCommit({
    actor,
    action: action(),
    targeting: {
      required: true,
      candidates: [attackCandidate("armored", 20)]
    },
    attack: {
      roll: {total: 12, die: 7}
    }
  });

  assert.equal(result.ok, true);
  assert.deepEqual(calls, [{"system.resources.action.value": 0}]);
  assert.equal(result.events.some(event => event.type === AUTOMATION_EVENT_TYPES.ATTACK_MISS), true);
  assert.equal(result.events.at(-1).type, AUTOMATION_EVENT_TYPES.PAYMENT_COMMITTED);
});

test("ActionResolver execution requires explicit authority for target durability commits", async () => {
  const calls = [];
  const actor = {
    id: "actor-a",
    name: "Aria",
    type: "character",
    system: actorSystem(1),
    async update(updates) {
      calls.push(updates);
    }
  };
  const result = await planAndCommit({
    actor,
    action: action(),
    targets: [{id: "orc", actorId: "actor-orc"}],
    damage: {
      components: [damageComponent("slash", 6, "slashing")]
    },
    durability: true,
    targetActors: {
      "actor:actor-orc": {id: "actor-orc", system: targetActorSystem()}
    }
  });

  assert.equal(result.ok, false);
  assert.equal(result.code, ACTION_RESOLVER_CODES.MUTATION_COMMIT_FAILED);
  assert.deepEqual(calls, []);
});

test("ActionResolver execution requires explicit authority for condition effect commits", async () => {
  const sourceCalls = [];
  const targetActor = conditionTargetActor("actor-ogre");
  const actor = {
    id: "actor-a",
    name: "Aria",
    type: "character",
    system: actorSystem(1),
    async update(updates) {
      sourceCalls.push(updates);
    }
  };
  const result = await planAndCommit({
    actor,
    action: action(),
    targets: [{id: "ogre", actorId: "actor-ogre"}],
    effects: {
      conditionDefinitions: CONDITION_DEFINITIONS,
      conditions: [{conditionId: "prone"}]
    },
    targetActors: {"actor:actor-ogre": targetActor}
  });

  assert.equal(result.ok, false);
  assert.equal(result.code, ACTION_RESOLVER_CODES.MUTATION_COMMIT_FAILED);
  assert.deepEqual(sourceCalls, []);
  assert.equal(targetActor.effects.length, 0);
});

test("ActionResolver execution commits target durability plans with active GM authority", async () => {
  const sourceCalls = [];
  const targetCalls = [];
  const actor = {
    id: "actor-a",
    name: "Aria",
    type: "character",
    system: actorSystem(1),
    async update(updates) {
      sourceCalls.push(updates);
    }
  };
  const targetActor = {
    id: "actor-orc",
    system: targetActorSystem(14, 20),
    async update(updates) {
      targetCalls.push(updates);
    }
  };
  const result = await planAndCommit({
    actor,
    action: action(),
    targets: [{id: "orc", actorId: "actor-orc"}],
    damage: {
      components: [damageComponent("slash", 6, "slashing")]
    },
    durability: true,
    targetActors: {"actor:actor-orc": targetActor},
    authority: {isGM: true, userId: "gm-a", activeGMId: "gm-a"}
  });

  assert.equal(result.ok, true);
  assert.deepEqual(targetCalls, [{"system.resources.health.value": 8}]);
  assert.deepEqual(sourceCalls, [{"system.resources.action.value": 0}]);
  assert.equal(result.events.at(-1).type, AUTOMATION_EVENT_TYPES.PAYMENT_COMMITTED);
});

test("ActionResolver execution commits condition effect plans with active GM authority", async () => {
  const sourceCalls = [];
  const targetActor = conditionTargetActor("actor-ogre");
  const actor = {
    id: "actor-a",
    name: "Aria",
    type: "character",
    system: actorSystem(1),
    async update(updates) {
      sourceCalls.push(updates);
    }
  };
  const result = await planAndCommit({
    actor,
    action: action(),
    targets: [{id: "ogre", actorId: "actor-ogre"}],
    effects: {
      conditionDefinitions: CONDITION_DEFINITIONS,
      conditions: [{
        conditionId: "prone",
        duration: {unit: "round", value: 1},
        concentration: true,
        origin: "item:trip"
      }]
    },
    targetActors: {"actor:actor-ogre": targetActor},
    authority: {isGM: true, userId: "gm-a", activeGMId: "gm-a"}
  });

  assert.equal(result.ok, true);
  assert.deepEqual(sourceCalls, [{"system.resources.action.value": 0}]);
  assert.equal(targetActor.effects.length, 1);
  assert.equal(targetActor.effects[0].system.type, "prone");
  assert.deepEqual(targetActor.effects[0].duration, {unit: "round", value: 1});
  assert.equal(targetActor.effects[0].origin, "item:trip");
  assert.equal(targetActor.effects[0].flags.wildpath.conditionEffect.concentration.required, true);
  assert.equal(result.events.at(-1).type, AUTOMATION_EVENT_TYPES.PAYMENT_COMMITTED);
});

test("ActionResolver execution commits target absorption plans with active GM authority", async () => {
  const sourceCalls = [];
  const targetCalls = [];
  const actor = {
    id: "actor-a",
    name: "Aria",
    type: "character",
    system: actorSystem(1),
    async update(updates) {
      sourceCalls.push(updates);
    }
  };
  const targetActor = {
    id: "actor-salamander",
    system: targetActorSystem(10, 20),
    async update(updates) {
      targetCalls.push(updates);
    }
  };
  const result = await planAndCommit({
    actor,
    action: action(),
    targets: [{id: "salamander", actorId: "actor-salamander"}],
    damage: {
      components: [{id: "flame", amount: 10, damageType: "fire"}]
    },
    durability: {
      adjustmentProfiles: {
        "actor:actor-salamander": {
          absorptions: [{id: "fire-feed", damageTypes: ["fire"], scale: 0.5, resourceId: "health"}]
        }
      }
    },
    targetActors: {"actor:actor-salamander": targetActor},
    authority: {isGM: true, userId: "gm-a", activeGMId: "gm-a"}
  });

  assert.equal(result.ok, true);
  assert.deepEqual(targetCalls, [
    {"system.resources.health.value": 5},
    {"system.resources.health.value": 10}
  ]);
  assert.deepEqual(sourceCalls, [{"system.resources.action.value": 0}]);
});

test("ActionResolver execution rolls target mutations back when source payment commit fails", async () => {
  const sourceCalls = [];
  const targetCalls = [];
  const actor = {
    id: "actor-a",
    name: "Aria",
    type: "character",
    system: actorSystem(1),
    async update(updates) {
      sourceCalls.push(updates);
      throw new Error("payment failed");
    }
  };
  const targetActor = {
    id: "actor-orc",
    system: targetActorSystem(14, 20),
    async update(updates) {
      targetCalls.push(updates);
    }
  };
  const result = await planAndCommit({
    actor,
    action: action(),
    targets: [{id: "orc", actorId: "actor-orc"}],
    damage: {
      components: [damageComponent("slash", 6, "slashing")]
    },
    durability: true,
    targetActors: {"actor:actor-orc": targetActor},
    authority: {isGM: true, userId: "gm-a", activeGMId: "gm-a"}
  });

  assert.equal(result.ok, false);
  assert.equal(result.code, ACTION_RESOLVER_CODES.RESOURCE_COMMIT_FAILED);
  assert.deepEqual(sourceCalls, [{"system.resources.action.value": 0}]);
  assert.deepEqual(targetCalls, [
    {"system.resources.health.value": 8},
    {"system.resources.health.value": 14}
  ]);
  assert.equal(result.steps.at(-1).data.transaction.rolledBack, true);
});

test("ActionResolver execution rolls condition effects back when source payment commit fails", async () => {
  const sourceCalls = [];
  const targetActor = conditionTargetActor("actor-ogre");
  const actor = {
    id: "actor-a",
    name: "Aria",
    type: "character",
    system: actorSystem(1),
    async update(updates) {
      sourceCalls.push(updates);
      throw new Error("payment failed");
    }
  };
  const result = await planAndCommit({
    actor,
    action: action(),
    targets: [{id: "ogre", actorId: "actor-ogre"}],
    effects: {
      conditionDefinitions: CONDITION_DEFINITIONS,
      conditions: [{conditionId: "prone"}]
    },
    targetActors: {"actor:actor-ogre": targetActor},
    authority: {isGM: true, userId: "gm-a", activeGMId: "gm-a"}
  });

  assert.equal(result.ok, false);
  assert.equal(result.code, ACTION_RESOLVER_CODES.RESOURCE_COMMIT_FAILED);
  assert.deepEqual(sourceCalls, [{"system.resources.action.value": 0}]);
  assert.equal(targetActor.effectCreates.length, 1);
  assert.deepEqual(targetActor.effectDeletes, ["effect-1"]);
  assert.equal(targetActor.effects.length, 0);
  assert.equal(result.steps.at(-1).data.transaction.rolledBack, true);
});

test("ActionResolver execution rolls back earlier target mutations when a later target commit fails", async () => {
  const sourceCalls = [];
  const orcCalls = [];
  const knightCalls = [];
  const actor = {
    id: "actor-a",
    name: "Aria",
    type: "character",
    system: actorSystem(1),
    async update(updates) {
      sourceCalls.push(updates);
    }
  };
  const orcActor = {
    id: "actor-orc",
    system: targetActorSystem(14, 20),
    async update(updates) {
      orcCalls.push(updates);
    }
  };
  const knightActor = {
    id: "actor-knight",
    system: targetActorSystem(16, 20),
    async update(updates) {
      knightCalls.push(updates);
      throw new Error("target failed");
    }
  };
  const result = await planAndCommit({
    actor,
    action: action(),
    targets: [
      {id: "orc", actorId: "actor-orc"},
      {id: "knight", actorId: "actor-knight"}
    ],
    damage: {
      components: [damageComponent("slash", 6, "slashing")]
    },
    durability: true,
    targetActors: {
      "actor:actor-orc": orcActor,
      "actor:actor-knight": knightActor
    },
    authority: {isGM: true, userId: "gm-a", activeGMId: "gm-a"}
  });

  assert.equal(result.ok, false);
  assert.equal(result.code, ACTION_RESOLVER_CODES.MUTATION_COMMIT_FAILED);
  assert.deepEqual(sourceCalls, []);
  assert.deepEqual(orcCalls, [
    {"system.resources.health.value": 8},
    {"system.resources.health.value": 14}
  ]);
  assert.deepEqual(knightCalls, [{"system.resources.health.value": 10}]);
  assert.equal(result.steps.at(-1).data.transaction.rolledBack, true);
});

test("ActionResolver execution commits target healing durability plans with active GM authority", async () => {
  const sourceCalls = [];
  const targetCalls = [];
  const actor = {
    id: "actor-a",
    name: "Aria",
    type: "character",
    system: actorSystem(1),
    async update(updates) {
      sourceCalls.push(updates);
    }
  };
  const targetActor = {
    id: "actor-ally",
    system: targetActorSystem(3, 12),
    async update(updates) {
      targetCalls.push(updates);
    }
  };
  const result = await planAndCommit({
    actor,
    action: action(),
    targets: [{id: "ally", actorId: "actor-ally"}],
    healing: {
      components: [{id: "cure", amount: 6}]
    },
    durability: true,
    targetActors: {"actor:actor-ally": targetActor},
    authority: {isGM: true, userId: "gm-a", activeGMId: "gm-a"}
  });

  assert.equal(result.ok, true);
  assert.deepEqual(targetCalls, [{"system.resources.health.value": 9}]);
  assert.deepEqual(sourceCalls, [{"system.resources.action.value": 0}]);
});

test("ActionResolver execution supports zero-cost actions without Actor updates", async () => {
  const calls = [];
  const actor = {
    id: "actor-a",
    system: actorSystem(1),
    async update(updates) {
      calls.push(updates);
    }
  };
  const result = await planAndCommit({
    actor,
    action: action({allOf: [{capability: ECONOMY_CAPABILITIES.ACTION, amount: 0}]})
  });

  assert.equal(result.ok, true);
  assert.deepEqual(calls, []);
  assert.equal(result.events.at(-1).type, AUTOMATION_EVENT_TYPES.PAYMENT_COMMITTED);
});
