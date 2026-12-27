import {evaluateValueExpression} from "../module/helpers/value-expressions.mjs";
import {test} from "node:test";
import assert from "node:assert/strict";
import {
  RULE_ELEMENT_CODES,
  RULE_ELEMENT_TRACE_STATUS,
  RULE_ELEMENT_TYPES,
  RuleElementRegistry,
  collectRuleElementContributions,
  conditionImmunitiesFromRuleElements,
  evaluateRuleElement,
  grantedResourcesFromRuleElements,
  modifiersFromRuleElements,
  normalizeRuleElementType,
  serializeRuleElementDefinition,
  validateRuleElementDefinition
} from "../module/helpers/rule-elements.mjs";
import {WildPathStatistic} from "../module/helpers/modifiers.mjs";
import {
  AUTOMATION_EVENT_PHASES,
  AUTOMATION_EVENT_TYPES,
  collectTriggeredAutomations,
  createAutomationEvent
} from "../module/helpers/automation-events.mjs";
import {adjustDamageResult} from "../module/resolvers/damage-adjustment-resolver.mjs";

test("Modifier RuleElements contribute modifiers through Predicate and ValueExpression", () => {
  const result = modifiersFromRuleElements({
    domain: "attack.melee",
    source: {type: "item", uuid: "Item.dueling-style", id: "dueling-style"},
    context: {
      actorSystem: {
        abilities: {might: {value: 16}},
        flags: {fightingStyle: "dueling"}
      }
    },
    ruleElements: [{
      id: "dueling-attack",
      type: "Modifier",
      label: "Dueling",
      predicate: {equals: {path: "actorSystem.flags.fightingStyle", value: "dueling"}},
      data: {
        selector: "attack.melee",
        domains: ["attack.melee"],
        modifierType: "status",
        valueExpression: {
          type: "add",
          terms: [1, {type: "ability-modifier", ability: "might"}]
        }
      }
    }]
  });
  const statistic = new WildPathStatistic("attack.melee", result.modifiers, {
    context: {
      actorSystem: {
        abilities: {might: {value: 16}},
        flags: {fightingStyle: "dueling"}
      }
    }
  });

  assert.equal(result.ok, true);
  assert.equal(result.modifiers.length, 1);
  assert.equal(statistic.totalModifier, 4);
  assert.equal(statistic.applied[0].id, "dueling-attack");
  assert.equal(result.traces[0].status, RULE_ELEMENT_TRACE_STATUS.CONTRIBUTED);
  assert.deepEqual(result.modifiers[0].source, {
    type: "ruleElement",
    ruleElementId: "dueling-attack",
    ruleElementType: "Modifier",
    parent: {type: "item", uuid: "Item.dueling-style", id: "dueling-style"}
  });
});

test("RuleElement collection traces disabled, suppressed, and predicate-failed entries", () => {
  const result = collectRuleElementContributions({
    context: {domain: "attack.melee"},
    ruleElements: [
      {id: "disabled", type: "Modifier", enabled: false, data: {domains: ["attack.melee"], value: 1}},
      {id: "suppressed", type: "Modifier", suppressed: true, data: {domains: ["attack.melee"], value: 1}},
      {
        id: "ranged-only",
        type: "Modifier",
        predicate: {equals: {path: "domain", value: "attack.ranged"}},
        data: {domains: ["attack.melee"], value: 1}
      }
    ]
  });

  assert.equal(result.ok, true);
  assert.equal(result.contributions.modifiers.length, 0);
  assert.deepEqual(result.traces.map(trace => trace.status), [
    RULE_ELEMENT_TRACE_STATUS.DISABLED,
    RULE_ELEMENT_TRACE_STATUS.PREDICATE_FAILED,
    RULE_ELEMENT_TRACE_STATUS.SUPPRESSED
  ]);
});

test("unknown RuleElement types fail explicitly", () => {
  const result = evaluateRuleElement({id: "mystery", type: "InventedBranch"});

  assert.equal(result.ok, false);
  assert.equal(result.code, RULE_ELEMENT_CODES.UNKNOWN_TYPE);
  assert.equal(result.trace.status, RULE_ELEMENT_TRACE_STATUS.FAILED);
});

test("RuleElementRegistry rejects duplicate registrations unless explicitly replaced", () => {
  const registry = new RuleElementRegistry();
  const first = () => ({ok: true, contributions: {}});
  const second = () => ({ok: true, contributions: {resources: []}});

  registry.register("modifier", first);
  assert.throws(() => registry.register("Modifier", second), /already registered/);

  registry.register("Modifier", second, {replace: true});
  assert.equal(registry.get("Modifier"), second);
});

test("invalid RuleElement predicates and payloads fail with structured diagnostics", () => {
  const invalidPredicate = evaluateRuleElement({
    id: "bad-predicate",
    type: "Modifier",
    predicate: {script: "return true"},
    data: {domains: ["attack.melee"], value: 1}
  });
  const invalidTrigger = evaluateRuleElement({
    id: "bad-trigger",
    type: "Trigger",
    data: {payload: {actionRef: "item:danger"}}
  });
  const executablePayload = validateRuleElementDefinition({
    id: "function-payload",
    type: "Modifier",
    data: {
      domains: ["attack.melee"],
      value: () => 1
    }
  });
  const invalidSchemaVersion = validateRuleElementDefinition({
    schemaVersion: 0,
    id: "bad-version",
    type: "Modifier",
    data: {domains: ["attack.melee"], value: 1}
  });

  assert.equal(invalidPredicate.ok, false);
  assert.equal(invalidPredicate.code, RULE_ELEMENT_CODES.INVALID);
  assert.match(invalidPredicate.reason, /Invalid Predicate/);
  assert.equal(invalidTrigger.ok, false);
  assert.equal(invalidTrigger.code, RULE_ELEMENT_CODES.INVALID);
  assert.match(invalidTrigger.reason, /requires an event type/);
  assert.equal(executablePayload.ok, false);
  assert.equal(executablePayload.code, RULE_ELEMENT_CODES.INVALID);
  assert.match(executablePayload.reason, /JSON-serializable/);
  assert.equal(invalidSchemaVersion.ok, false);
  assert.match(invalidSchemaVersion.reason, /schemaVersion/);
});

test("a time.elapsed Trigger needs its interval", () => {
  const interval = every => evaluateRuleElement({id: "regrow", type: "Trigger", data: {event: "time.elapsed", ...(every ? {every} : {})}});
  assert.match(interval(null).reason, /needs every/);
  assert.equal(interval({value: 0, units: "minutes"}).ok, false, "no length");
  assert.equal(interval({value: 10, units: "fortnights"}).ok, false, "no unit it knows");
  assert.equal(interval({value: 10, units: "minutes"}).ok, true);
});

test("RuleElement validation rejects non-plain objects before lossy JSON cloning", () => {
  const withMap = validateRuleElementDefinition({
    id: "map-payload",
    type: "Modifier",
    data: {
      domains: ["attack.melee"],
      value: 1,
      metadata: new Map([["lost", true]])
    }
  });
  const withDate = validateRuleElementDefinition({
    id: "date-source",
    type: "Modifier",
    source: {createdAt: new Date("2026-08-30T00:00:00Z")},
    data: {
      domains: ["attack.melee"],
      value: 1
    }
  });

  assert.equal(withMap.ok, false);
  assert.equal(withMap.code, RULE_ELEMENT_CODES.INVALID);
  assert.match(withMap.reason, /plain JSON-serializable data/);
  assert.equal(withDate.ok, false);
  assert.equal(withDate.code, RULE_ELEMENT_CODES.INVALID);
  assert.match(withDate.reason, /plain JSON-serializable data/);
});

test("RuleElement definitions round-trip as persisted JSON without changing behavior", () => {
  const definition = {
    schemaVersion: 1,
    id: "feature.fast-movement",
    type: "Modifier",
    label: "Fast Movement",
    data: {
      domains: ["movement.walk"],
      modifierType: "untyped",
      valueExpression: {type: "constant", value: 10}
    },
    metadata: {ruleset: "house"}
  };
  const serialized = serializeRuleElementDefinition(definition, {
    source: {type: "item", uuid: "Item.fast-movement"}
  });
  const reloaded = JSON.parse(JSON.stringify(serialized.definition));
  const result = modifiersFromRuleElements({
    ruleElements: [reloaded],
    domain: "movement.walk"
  });
  const statistic = new WildPathStatistic("movement.walk", result.modifiers);

  assert.equal(serialized.ok, true);
  assert.deepEqual(reloaded, serialized.definition);
  assert.equal(result.ok, true);
  assert.equal(statistic.totalModifier, 10);
  assert.equal(result.traces[0].schemaVersion, 1);
});

test("a reading of modifiers leaves out the sound rules that add none, and reports a broken one every time", () => {
  const attack = {type: "Modifier", data: {domains: ["attack.melee"], value: 1}};
  const all = {type: "Modifier", domains: ["all"], value: 3};
  const other = {type: "GrantResistance", data: {damageTypes: ["fire"]}};
  const situational = {type: "GrantResistance", predicate: {equals: {path: "raging", value: true}}, data: {damageTypes: ["cold"]}};
  const read = (ruleElements, domain) => modifiersFromRuleElements({ruleElements, domain});
  const rules = [attack, all, other, situational];
  assert.equal(read(rules, "save.might").traces.length, 4, "each rule is read once");
  assert.deepEqual(read(rules, "save.might").traces.map(trace => trace.status), ["predicate-failed", "contributed"],
    "then only what adds to the domain, and a rule not yet seen to work");
  assert.deepEqual(read(rules, "attack.melee").modifiers.map(modifier => [modifier.id, modifier.value]), [["Modifier:0", 1], ["Modifier:1", 3]]);
  const broken = {type: "NoSuchRule"};
  assert.deepEqual([read([...rules, broken], "attack.melee").ok, read([...rules, broken], "attack.melee").ok], [false, false]);
  assert.equal(read([attack, {...other, type: "NoSuchRule"}], "attack.melee").ok, false, "a changed rule is a new object, read again");
  attack.data.domains = ["save.might"];
  assert.equal(read(rules, "save.might").modifiers.length, 2, "a rule changed in place still counts where it now applies");
});

test("a reading of several domains gives each modifier on any of them once, its rule seeing the first", () => {
  const rule = (id, domains, predicate=null) => ({type: "Modifier", id, predicate, data: {domains, value: 1}});
  const rules = [rule("both", ["save.might", "save"]), rule("second", ["save"]), rule("all", ["all"]), rule("other", ["check"]),
    rule("first", ["save"], {equals: {path: "domain", value: "save.might"}}), rule("late", ["save"], {equals: {path: "domain", value: "save"}})];
  const {modifiers} = modifiersFromRuleElements({ruleElements: rules, domain: ["save.might", "save"]});
  assert.deepEqual(modifiers.map(modifier => modifier.id).sort(), ["all", "both", "first", "second"]);
});

test("a rule whose values read the creature is reported once they can't be read, though it worked before", () => {
  const level = {type: "context", path: "monk.level"};
  const rules = [
    {type: "GrantResource", data: {resourceId: "focus", maximum: level}},
    {type: "GrantSense", sense: "darkvision", range: {type: "multiply", terms: [level, 10]}},
    {type: "DamageAbsorption", data: {pool: "ward"}}
  ];
  const context = {monk: {level: 3}, resources: {ward: {value: 5, max: 5}}};
  for ( const rule of rules ) {
    const read = context => modifiersFromRuleElements({ruleElements: [rule], domain: "save.might", context});
    assert.deepEqual([read(context).ok, read({}).ok, read(context).ok], [true, false, true], rule.type);
  }
});

test("resource RuleElements evaluate ValueExpressions without mutating Actor resources", () => {
  const result = collectRuleElementContributions({
    context: {
      actorSystem: {
        level: 5,
        resources: {
          focus: {value: 2, max: 2}
        }
      }
    },
    ruleElements: [
      {
        id: "ki-resource",
        type: "GrantResource",
        data: {
          resourceId: "ki",
          maximum: {
            type: "add",
            terms: [2, {type: "proficiency-bonus"}]
          },
          current: {type: "resource-current", resource: "focus"},
          recovery: "shortRest"
        }
      }
    ]
  });

  assert.equal(result.ok, true);
  assert.deepEqual(result.contributions.resources.map(resource => ({
    id: resource.id,
    current: resource.current,
    maximum: resource.maximum,
    recovery: resource.recovery
  })), [{
    id: "ki",
    current: 2,
    maximum: 5,
    recovery: "shortRest"
  }]);
});

test("RuleElement evaluation is repeatable and does not mutate definitions or contexts", () => {
  const definition = {
    id: "repeatable-resource",
    type: "GrantResource",
    data: {
      resourceId: "focus",
      maximum: {type: "context", path: "actorSystem.level"},
      current: 1
    }
  };
  const context = {
    actorSystem: {
      level: 4,
      resources: {health: {value: 7, max: 10}}
    }
  };
  const definitionBefore = JSON.stringify(definition);
  const contextBefore = JSON.stringify(context);
  const first = collectRuleElementContributions({ruleElements: [definition], context});
  const second = collectRuleElementContributions({ruleElements: [definition], context});

  assert.equal(first.ok, true);
  assert.equal(second.ok, true);
  assert.deepEqual(first.contributions.resources, second.contributions.resources);
  assert.equal(JSON.stringify(definition), definitionBefore);
  assert.equal(JSON.stringify(context), contextBefore);
});

test("damage adjustment RuleElements produce profiles that damage adjustment can consume", () => {
  const result = collectRuleElementContributions({
    ruleElements: [
      {id: "fire-resistant", type: "GrantResistance", data: {damageType: "fire"}},
      {id: "poison-immune", type: "GrantImmunity", data: {damageType: "poison"}}
    ]
  });
  const adjusted = adjustDamageResult({
    ok: true,
    components: [
      {id: "flame", amount: 11, damageType: "fire"},
      {id: "venom", amount: 3, damageType: "poison"}
    ],
    total: 14
  }, result.contributions.damageAdjustments);

  assert.equal(result.ok, true);
  assert.equal(adjusted.ok, true);
  assert.equal(adjusted.damageResult.total, 5);
  assert.deepEqual(adjusted.damageResult.byDamageType, {fire: 5, poison: 0});
});

test("vulnerabilities double damage, and condition immunities name the conditions a creature ignores", async () => {
  const result = collectRuleElementContributions({ruleElements: [{id: "brittle", type: "GrantVulnerability", data: {damageTypes: ["bludgeoning"]}}]});
  const adjusted = adjustDamageResult({ok: true, components: [{id: "club", amount: 4, damageType: "bludgeoning"}], total: 4},
    result.contributions.damageAdjustments);
  assert.equal(adjusted.damageResult.total, 8);

  const owners = [{ruleElements: [{id: "mind", type: "ConditionImmunity", data: {conditions: ["charmed", "frightened"]}}]},
    {ruleElements: [{id: "stone", type: "ConditionImmunity", data: {conditions: ["charmed"]}}]}];
  assert.deepEqual(conditionImmunitiesFromRuleElements(owners), ["charmed", "frightened"]);
  assert.equal(collectRuleElementContributions({ruleElements: [{id: "empty", type: "ConditionImmunity", data: {}}]}).ok, false);

  // 2014 Exhaustion: each rule is gated on the condition effect's level (`source.level`).
  const {WILDPATH} = await import("../module/config.mjs");
  const exhaustion = WILDPATH.CONDITIONS_2014.exhaustion.ruleElements;
  const context = {actorSystem: {resources: {movement: {base: 30, bonus: 5}, health: {base: 41, bonus: 0}}}};
  const at = level => collectRuleElementContributions({ruleElements: exhaustion, context, source: {type: "effect", level}}).contributions;
  assert.deepEqual(at(1).resourceCaps, []);
  // Speed halved: a factor on every Speed, each its own half, by the effect's level.
  const halving = (level, domain="speed.multiplier") => collectRuleElementContributions({ruleElements: exhaustion, context: {...context, effect: {system: {level}}},
    source: {type: "effect", level}}).contributions.modifiers.filter(modifier => modifier.domains.includes(domain))
    .map(modifier => evaluateValueExpression(modifier.valueExpression, {effect: {system: {level}}}).value);
  assert.deepEqual([halving(1), halving(2), halving(4), halving(5)], [[1], [0.5], [0.5], [1]]);
  assert.deepEqual(at(2).resourceCaps, []);
  // The Hit Point maximum halved: a factor on the finished maximum, not a cap (base.mjs #finalizeResources).
  assert.deepEqual([1, 3, 4, 6].map(level => halving(level, "resources.health.max.total.multiplier")), [[1], [1], [0.5], [0.5]]);
  assert.deepEqual(at(4).resourceCaps, []);
  assert.deepEqual(at(5).resourceCaps.map(cap => [cap.resources[0], cap.maximum]), [["movement", 0]]);
  assert.deepEqual(at(3).rollModes.map(mode => mode.domains.join()).sort(), ["attack,save", "check"]);
});

test("movement and trigger RuleElements adapt into existing domain primitives", () => {
  let actionExecuted = false;
  const result = collectRuleElementContributions({
    context: {movementBonus: 20},
    ruleElements: [
      {
        id: "winged-flight",
        type: "GrantMovement",
        data: {
          mode: "fly",
          distance: {type: "context", path: "movementBonus"}
        }
      },
      {
        id: "fire-retaliation",
        type: "Trigger",
        data: {
          event: AUTOMATION_EVENT_TYPES.DAMAGE_APPLIED,
          match: {phase: AUTOMATION_EVENT_PHASES.AFTER, tagsAny: ["fire"]},
          payload: {
            action: "retaliate",
            actionRef: "item:retaliate"
          }
        }
      }
    ]
  });
  const event = createAutomationEvent({
    id: "damage-1",
    type: AUTOMATION_EVENT_TYPES.DAMAGE_APPLIED,
    phase: AUTOMATION_EVENT_PHASES.AFTER,
    tags: ["fire"]
  });
  const triggered = collectTriggeredAutomations({
    triggers: result.contributions.triggers,
    event
  });

  assert.equal(result.ok, true);
  assert.deepEqual(result.contributions.movement[0].capability, {
    mode: "fly",
    distance: 20,
    unit: "ft"
  });
  assert.deepEqual(triggered.matches.map(match => match.triggerId), ["fire-retaliation"]);
  assert.equal(triggered.matches[0].payload.action, "retaliate");
  assert.equal(actionExecuted, false);
});

test("granted resources come from every owner's GrantResource, with level-scaled maxima", () => {
  const owners = [
    {ruleElements: [{schemaVersion: 1, id: "ki", type: "GrantResource", data: {resourceId: "ki", label: "Ki",
      maximum: {type: "table", key: {type: "constant", value: 5}, rows: {"1": 2, "5": 4}, default: 0}, recovery: "shortRest"}}]},
    {ruleElements: [{schemaVersion: 1, id: "ward", type: "GrantResistance", data: {damageTypes: ["fire"]}}]}
  ];
  assert.deepEqual(grantedResourcesFromRuleElements(owners).map(({id, label, maximum, recovery}) => ({id, label, maximum, recovery})),
    [{id: "ki", label: "Ki", maximum: 4, recovery: "shortRest"}]);
  assert.deepEqual(grantedResourcesFromRuleElements([]), []);
});

test("a granted pool's start may be dice, rolled once when the pool is first stored; a broken start still refuses the grant", () => {
  const beads = {type: "add", terms: [{type: "dice", number: 1, faces: 6}, {type: "constant", value: 3}]};
  const [rolled] = grantedResourcesFromRuleElements([{ruleElements: [{schemaVersion: 1, id: "beads", type: "GrantResource",
    data: {resourceId: "beads", label: "Beads", maximum: 9, current: beads}}]}]);
  assert.deepEqual([rolled.roll, rolled.current, rolled.maximum], [beads, 0, 9]);
  const [fixed] = grantedResourcesFromRuleElements([{ruleElements: [{schemaVersion: 1, id: "k", type: "GrantResource",
    data: {resourceId: "k", maximum: 3, current: {type: "constant", value: 2}}}]}]);
  assert.deepEqual([fixed.roll, fixed.current], [undefined, 2], "a start with no dice is not rolled");
  assert.deepEqual(grantedResourcesFromRuleElements([{ruleElements: [{schemaVersion: 1, id: "x", type: "GrantResource",
    data: {resourceId: "x", maximum: 3, current: {type: "nope"}}}]}]), []);
});

test("a GrantResource may pay other capabilities, for the Actions its predicate allows (a limited extra Action)", () => {
  const grant = data => collectRuleElementContributions({ruleElements: [{schemaVersion: 1, id: "extra", type: "GrantResource",
    data: {resourceId: "extra", maximum: 1, recovery: "turn", ...data}}]});
  const [extra] = grant({pays: ["action"], actions: {tagsAny: ["id:common:dash"]}}).contributions.resources;
  assert.deepEqual([extra.pays, extra.actions], [["action"], {tagsAny: ["id:common:dash"]}]);
  const [plain] = grant({}).contributions.resources;
  assert.deepEqual(["pays" in plain, "actions" in plain], [false, false], "a pool that pays only itself says nothing more");
  assert.equal(grant({pays: "action"}).ok, false, "pays is a list");
  assert.equal(grant({pays: [""]}).ok, false);
  assert.equal(grant({pays: ["action"], actions: {unknownKey: true}}).ok, false, "actions is a predicate");
  assert.equal(grant({pays: ["action"], actions: ["id:common:dash"]}).ok, false);
});

test("AbilityScore: add up to a maximum, at least, at most, or set; in that order", async () => {
  const {abilityScoreAfter, abilityScoreChangesFromRuleElements} = await import("../module/helpers/rule-elements.mjs");
  const change = (mode, value, maximum) => ({mode, value, maximum});
  assert.equal(abilityScoreAfter(14, [change("upgrade", 21)]), 21, "a Belt of Giant Strength");
  assert.equal(abilityScoreAfter(23, [change("upgrade", 21)]), 23, "already stronger");
  assert.equal(abilityScoreAfter(19, [change("add", 2, 20)]), 20, "an Ioun Stone: +2, to at most 20");
  assert.equal(abilityScoreAfter(22, [change("add", 2, 20)]), 22, "a score above the maximum stays");
  assert.equal(abilityScoreAfter(19, [change("add", 2, 30)]), 21, "a Tome raises the maximum");
  assert.equal(abilityScoreAfter(14, [change("add", 2, 20), change("upgrade", 19), change("downgrade", 18)]), 18, "add, at least, at most");
  assert.equal(abilityScoreAfter(16, [change("override", 1)]), 1, "Feeblemind sets it");
  assert.equal(abilityScoreAfter(12, [change("add", -3)]), 9, "a Shadow's drain lowers it");
  const owners = [{ruleElements: [{schemaVersion: 1, id: "belt", type: "AbilityScore", data: {ability: "might", mode: "upgrade", value: 21}},
    {schemaVersion: 1, id: "bad", type: "AbilityScore", data: {ability: "might", mode: "double", value: 2}}]}];
  assert.deepEqual(abilityScoreChangesFromRuleElements(owners).map(entry => [entry.ability, entry.mode, entry.value]),
    [["might", "upgrade", 21]], "an unknown mode is refused");
});

test("an aura's radius and bonuses are its bearer's: a paladin's Aura of Protection (Charisma, 30 feet at level 18)", async () => {
  const {aurasFromRuleElements, validateRuleElementDefinition} = await import("../module/helpers/rule-elements.mjs");
  const aura = {schemaVersion: 1, id: "aura-of-protection", type: "Aura", predicate: {missingCondition: "incapacitated"},
    data: {radius: {type: "table", key: {type: "class-level", class: "paladin"}, rows: {1: 10, 18: 30}}, affects: "allies",
      ruleElements: [{schemaVersion: 1, id: "protection", type: "Modifier", data: {domains: ["save"], modifierType: "untyped",
        valueExpression: {type: "max", terms: [{type: "constant", value: 1}, {type: "ability-modifier", ability: "presence"}]}}}]}};
  assert.equal(validateRuleElementDefinition(aura).ok, true);
  const paladin = (level, presence, conditions=[]) => aurasFromRuleElements([{ruleElements: [aura], source: null}],
    {actorSystem: {abilities: {presence: {value: presence}}, classes: [{id: "paladin", levels: level}]}, conditions});
  const [low] = paladin(6, 16);
  assert.deepEqual([low.radius, low.ruleElements[0].data.value, low.ruleElements[0].data.valueExpression], [10, 3, undefined],
    "+3 from the paladin's Charisma, not the creature's in it");
  assert.equal(paladin(18, 8)[0].radius, 30, "Aura Expansion");
  assert.equal(paladin(18, 8)[0].ruleElements[0].data.value, 1, "at least +1");
  assert.deepEqual(paladin(6, 16, ["incapacitated"]), [], "inactive while its paladin is Incapacitated");
});

test("a critical range (Improved Critical): a RollOutcome with a threshold, read as the attack's policy", async () => {
  const {validateRuleElementDefinition, rollOutcomesFromRuleElements} = await import("../module/helpers/rule-elements.mjs");
  const {actionCombatStatistics} = await import("../module/helpers/combat-statistics.mjs");
  const rule = {schemaVersion: 1, id: "improved-critical", type: "RollOutcome", data: {domains: ["attack.weapon"], outcome: "critical-range", threshold: 19}};
  assert.equal(validateRuleElementDefinition(rule).ok, true);
  const actor = {system: {abilities: {might: {value: 16}}}, getRollOutcomes: domains => rollOutcomesFromRuleElements([{ruleElements: [rule]}], {domains})};
  const sword = {attack: {type: "melee", statistic: "weapon", defenseKey: "ac"},
    damage: [{id: "blade", expression: {type: "dice", number: 1, faces: 8}, damageType: "slashing", provenance: "weapon-base"}]};
  assert.deepEqual(actionCombatStatistics(actor, sword).attack.policy, {criticalHitThreshold: 19});
  assert.equal(actionCombatStatistics(actor, {...sword, attack: {...sword.attack, statistic: "spell"}}).attack?.policy, undefined, "weapons only");
});

test("a d20 floor (Trance of Order): minimum-natural on attack, check and save floors each roll's d20; one on save.might only that save", async () => {
  const {rollOutcomesFromRuleElements} = await import("../module/helpers/rule-elements.mjs");
  const {actionCombatStatistics, resolveActorCheckStatistic, resolveActorSaveStatistic} = await import("../module/helpers/combat-statistics.mjs");
  const floor = domains => ({schemaVersion: 1, id: "d20-floor", type: "RollOutcome", data: {domains, outcome: "minimum-natural", threshold: 10}});
  const actor = rules => ({system: {abilities: {might: {value: 16}, agility: {value: 12}, wits: {value: 10}}}, getStatistic: () => ({totalModifier: 0}),
    getRollOutcomes: (domains, options) => rollOutcomesFromRuleElements([{ruleElements: rules}], {domains, ...options})});
  const sorcerer = actor([floor(["attack", "check", "save"])]);
  const sword = {attack: {type: "melee", statistic: "weapon", defenseKey: "ac"}, damage: []};
  assert.equal(actionCombatStatistics(sorcerer, sword).attack.naturalMinimum, 10);
  assert.equal(actionCombatStatistics(sorcerer, {...sword, attack: {...sword.attack, statistic: "spell"}}).attack.naturalMinimum, 10, "a spell attack too");
  assert.equal(resolveActorSaveStatistic(sorcerer, "agility").naturalMinimum, 10);
  assert.equal(resolveActorCheckStatistic(sorcerer, {ability: "wits"}).naturalMinimum, 10, "every check, with no skill");
  const stubborn = actor([floor(["save.might"])]);
  assert.deepEqual([resolveActorSaveStatistic(stubborn, "might").naturalMinimum, resolveActorSaveStatistic(stubborn, "agility").naturalMinimum,
    actionCombatStatistics(stubborn, sword).attack.naturalMinimum], [10, undefined, undefined]);  // A death save's "death" is no score, yet its floor on save.death (Periapt of Wound Closure) still reaches it.
  const periapt = actor([floor(["save.death"])]);
  assert.deepEqual([resolveActorSaveStatistic(periapt, "death").naturalMinimum, resolveActorSaveStatistic(periapt, "agility").naturalMinimum,
    resolveActorSaveStatistic(stubborn, "death").naturalMinimum], [10, undefined, undefined]);
});

test("RollOutcome half-on-success and ignore-resistance validate; ignore-resistance needs damage types, its predicate sees the tags", async () => {
  const {rollOutcomesFromRuleElements} = await import("../module/helpers/rule-elements.mjs");
  const outcome = data => ({schemaVersion: 1, id: "x", type: "RollOutcome", data});
  assert.equal(evaluateRuleElement(outcome({outcome: "half-on-success", domains: ["imposed.save"]})).ok, true);
  assert.equal(evaluateRuleElement(outcome({outcome: "ignore-resistance", domains: ["damage"], damageTypes: ["fire"]})).ok, true);
  const bare = evaluateRuleElement(outcome({outcome: "ignore-resistance", domains: ["damage"]}));
  assert.deepEqual([bare.ok, bare.code], [false, RULE_ELEMENT_CODES.INVALID], "no damage types");
  assert.deepEqual(["maximum", "double"].map(name => evaluateRuleElement(outcome({outcome: name, domains: ["healing.hitDie"]})).ok), [true, true],
    "the Hit Die outcomes");
  assert.equal(evaluateRuleElement(outcome({outcome: "halve-everything", domains: ["damage"]})).ok, false, "an unknown outcome");
  const rule = {...outcome({outcome: "ignore-resistance", domains: ["damage.spell"], damageTypes: ["fire"]}), predicate: {tagsAll: ["spell"]}};
  const found = tags => rollOutcomesFromRuleElements([{ruleElements: [rule]}], {domains: ["damage.spell", "damage"], context: {tags}});
  assert.deepEqual(found(["spell"]).map(entry => [entry.outcome, entry.damageTypes]), [["ignore-resistance", ["fire"]]]);
  assert.deepEqual(found(["weapon"]), [], "a weapon's damage: its predicate fails");
});

test("a shared-healing Trigger shares from its summoner only: another source fails explicitly", () => {
  const trigger = from => evaluateRuleElement({schemaVersion: 1, id: "bond", type: "Trigger", data: {kind: "shared-healing",
    event: "healing.applied", ...(from ? {from} : {})}});
  assert.deepEqual([trigger(null).ok, trigger("summoner").ok], [true, true]);
  assert.deepEqual([trigger("ally").ok, trigger("ally").code], [false, RULE_ELEMENT_CODES.INVALID]);
});

test("a Trigger's around.anchor is self (the default, written or not) or trigger-target, and needs a radius", () => {
  const trigger = around => evaluateRuleElement({schemaVersion: 1, id: "shard", type: "Trigger", data: {event: "action.completed", around}});
  assert.deepEqual([{radius: 5, anchor: "trigger-target"}, {radius: 5}, {radius: 5, anchor: "self"}, {radius: 5, anchor: "first-target"},
    {anchor: "trigger-target"}].map(around => trigger(around).ok), [true, true, true, false, false]);
});

test("a Trigger's actsFor names a related creature", () => {
  const trigger = actsFor => evaluateRuleElement({schemaVersion: 1, id: "absorb", type: "Trigger", data: {event: "creature.died", actsFor}});
  assert.deepEqual(["giver", "summoner", undefined, "killer", 1, "target"].map(actsFor => trigger(actsFor).ok), [true, true, true, false, false, false],
    "an attack's target is no creature a Trigger acts as");
});

test("critical ranges widen and stack: Improved and Superior Critical are 18-20, and a set threshold is widened from", async () => {
  const {rollOutcomesFromRuleElements, validateRuleElementDefinition} = await import("../module/helpers/rule-elements.mjs");
  const {actionCombatStatistics} = await import("../module/helpers/combat-statistics.mjs");
  const outcome = (id, data) => ({schemaVersion: 1, id, type: "RollOutcome", data: {domains: ["attack.weapon"], outcome: "critical-range", ...data}});
  const threshold = rules => actionCombatStatistics({system: {abilities: {might: {value: 16}}},
    getRollOutcomes: domains => rollOutcomesFromRuleElements([{ruleElements: rules}], {domains})}, {attack: {type: "melee", statistic: "weapon",
    defenseKey: "ac"}, damage: []}).attack.policy?.criticalHitThreshold;
  const improved = outcome("improved", {widen: 1});
  assert.deepEqual([threshold([improved]), threshold([improved, outcome("superior", {widen: 1})])], [19, 18]);
  assert.equal(threshold([outcome("homebrew", {threshold: 19}), improved]), 18, "widened from the set 19");
  assert.equal(threshold(Array.from({length: 25}, (_, index) => outcome(`w${index}`, {widen: 1}))), 2, "never below 2");
  assert.equal(validateRuleElementDefinition(outcome("bad", {widen: 0})).ok, true, "the shape validates; its handler refuses it");
  assert.equal(rollOutcomesFromRuleElements([{ruleElements: [outcome("bad", {widen: 0})]}], {domains: ["attack.weapon"]}).length, 0);
});

test("a CarriedArea is a known rule that contributes nothing and checks its shape: an emanation with no lifetime of its own", () => {
  const carried = (area, rest={}) => evaluateRuleElement({schemaVersion: 1, id: "aberrant-ground", type: "CarriedArea", data: {label: "Aberrant Ground", area}, ...rest});
  const ground = {shape: "emanation", size: {value: 10, unit: "ft"}, persistence: {difficultTerrain: {types: []}, triggers: []}};
  const result = carried(ground);
  assert.equal(result.ok, true, result.reason);
  assert.ok(Object.values(result.contributions).every(entries => !entries.length), "the areas adapter reads it, no rule read does");
  assert.equal(carried({shape: "emanation", size: {value: 0, unit: "ft"}}).ok, true, "persistence may be left out");
  assert.equal(evaluateRuleElement({schemaVersion: 1, id: "a", type: "carriedarea", data: {area: ground}}).ok, true, "by its alias");
  const refused = [carried(null), carried({...ground, shape: "sphere"}),
    ...[{concentration: true}, {duration: {value: 1, units: "minutes"}}, {onObject: true}, {budget: {}}, {endsWhen: "leavesArea"}]
      .map(extra => carried({...ground, persistence: {...ground.persistence, ...extra}}))];
  assert.deepEqual(refused.map(entry => [entry.ok, entry.code]), refused.map(() => [false, RULE_ELEMENT_CODES.INVALID]),
    "no area, not an emanation, concentration, a duration, an object, a budget, an ending");
  assert.equal(carried({...ground, persistence: {...ground.persistence, concentration: false}}).ok, true, "concentration false is none");
});

test("a Compel contributes its move or attack, and refuses a move without its band or a band without its move", () => {
  const compel = data => evaluateRuleElement({schemaVersion: 1, id: "c", type: "Compel", data});
  assert.deepEqual(compel({move: "within", feet: 30}).contributions.compulsions.map(({id, move, feet}) => [id, move, feet]), [["c", "within", 30]]);
  assert.deepEqual(compel({attack: "nearest"}).contributions.compulsions.map(({move, attack}) => [move, attack]), [[undefined, "nearest"]]);
  const refused = [{}, {move: "sideways"}, {move: "within"}, {move: "outside", feet: 0}, {move: "away", feet: 10}, {attack: "random"}].map(compel);
  assert.deepEqual(refused.map(entry => [entry.ok, entry.code]), refused.map(() => [false, RULE_ELEMENT_CODES.INVALID]),
    "nothing, an unknown move, a band without feet or with none, feet on a plain move, an unknown attack");
});

test("damage dice outcomes: reroll-damage-die (count, once a turn) and critical-dice, each limited to its damage types", () => {
  const outcome = data => evaluateRuleElement({schemaVersion: 1, id: "o", type: "RollOutcome", data: {domains: ["damage.melee"], damageTypes: ["piercing"], ...data}});
  assert.deepEqual(outcome({outcome: "reroll-damage-die", once: "turn"}).contributions.rollOutcomes.map(entry => [entry.count, entry.once,
    entry.damageTypes]), [[1, "turn", ["piercing"]]], "one die by default");
  assert.deepEqual(outcome({outcome: "critical-dice", dice: 2}).contributions.rollOutcomes.map(entry => [entry.dice, entry.damageTypes]),
    [[2, ["piercing"]]]);
  assert.equal(outcome({outcome: "critical-dice", dice: 0}).ok, false, "at least one die");
  assert.equal(outcome({outcome: "critical-dice"}).ok, false, "dice are required");
  assert.equal(outcome({outcome: "reroll-damage-die", once: "round"}).ok, false, "once a turn or unlimited");
  assert.equal(outcome({outcome: "reroll-damage-die", count: 11}).ok, false);
});

test("an ExtraDamage's damageTypes are the types its attacker picks from, the first its type; an empty list is refused", () => {
  const extra = data => collectRuleElementContributions({ruleElements: [{schemaVersion: 1, id: "hit", type: "ExtraDamage",
    data: {domains: ["damage"], expression: {type: "dice", number: 2, faces: 8}, ...data}}]}).contributions.extraDamage[0];
  const picked = extra({damageTypes: ["acid", "cold"]});
  assert.deepEqual([picked.damageType, picked.damageTypes], ["acid", ["acid", "cold"]]);
  const one = extra({damageTypes: ["fire"]});
  assert.deepEqual([one.damageType, one.damageTypes], ["fire", undefined], "one type is no choice");
  assert.equal(extra({damageType: "fire"}).damageTypes, undefined);
  const empty = evaluateRuleElement({schemaVersion: 1, id: "hit", type: "ExtraDamage",
    data: {domains: ["damage"], expression: {type: "dice", number: 2, faces: 8}, damageTypes: []}});
  assert.equal(empty.code, RULE_ELEMENT_CODES.INVALID);
  assert.match(empty.reason, /damageTypes must list damage types/);
});

test("auras are read from Aura rules only, whatever name their type goes by, and a rule is read once per collection", async () => {
  const {aurasFromRuleElements, collectRuleElementContributions} = await import("../module/helpers/rule-elements.mjs");
  const granted = [{schemaVersion: 1, id: "brave", type: "ConditionImmunity", data: {conditions: ["frightened"]}}];
  let reads = 0;
  const other = {schemaVersion: 1, id: "other", type: "Modifier", data: {domains: ["save"], get value() { reads++; return 1; }}};
  const auras = aurasFromRuleElements([{ruleElements: [other, {id: "a", type: "Aura", data: {radius: 10, affects: "allies", ruleElements: granted}},
    {id: "b", key: "aura", radius: 5, affects: "allies", ruleElements: granted}], source: null}]);
  assert.deepEqual(auras.map(aura => [aura.id, aura.radius]), [["a", 10], ["b", 5]]);
  assert.equal(reads, 0, "another rule is never evaluated for them");
  assert.equal(collectRuleElementContributions({ruleElements: [other]}).ok, true);
  assert.equal(reads, 1, "copied once, not once more to validate it");
  assert.equal(collectRuleElementContributions({ruleElements: [{...other, data: {domains: ["save"], value: 1, predicate: {nonsense: 1}}}]}).ok, false,
    "a rule read this way is still validated");
});

test("a Trigger's around.includeAnchor is a boolean, beside a trigger-target anchor only", () => {
  const trigger = around => evaluateRuleElement({schemaVersion: 1, id: "spray", type: "Trigger", data: {event: "action.completed", around}}).ok;
  assert.deepEqual([{radius: 5, anchor: "trigger-target", includeAnchor: false}, {radius: 5, anchor: "trigger-target", includeAnchor: "no"},
    {radius: 5, includeAnchor: false}, {radius: 5, anchor: "self", includeAnchor: true}].map(trigger), [true, false, false, false]);
});

test("a reading of one kind of rule leaves the others alone, and a rule without an id keeps the name its place gives it", () => {
  let reads = 0;
  const other = {id: "other", type: "Modifier", data: {domains: ["save"], get value() { reads++; return 1; }}};
  const owners = [{ruleElements: [other, {type: "grantresource", data: {maximum: 2}}, {data: {type: "GrantResource", resourceId: "ki", maximum: 1}}]}];
  assert.deepEqual(grantedResourcesFromRuleElements(owners).map(({id, maximum}) => [id, maximum]), [["GrantResource:1", 2], ["ki", 1]]);
  assert.equal(reads, 0, "the Modifier is never evaluated for them");
});

test("every rule type is also read by its name in lower case", () => {
  for ( const type of Object.values(RULE_ELEMENT_TYPES) ) assert.equal(normalizeRuleElementType(type.toLowerCase()), type);
});
