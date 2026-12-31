import {test} from "node:test";
import assert from "node:assert/strict";
import {
  ACTION_DEFINITION_CODES,
  actionDefinitionActivationCost,
  actionDefinitionFromItem,
  actionDefinitionToResolverInput,
  validateActionDefinition
} from "../module/helpers/action-definitions.mjs";
import {TARGET_DEFAULT_SELECTION} from "../module/helpers/targeting.mjs";
import {srdItem} from "./fixtures/packed.mjs";

const ACTOR_SYSTEM = {
  abilities: {
    might: {value: 18},
    wits: {value: 14}
  },
  details: {level: 5},
  resources: {
    focus: {value: 2, max: 3}
  }
};

function meleeFixture() {
  return {
    schemaVersion: 1,
    id: "action:longsword-strike",
    slug: "longsword-strike",
    label: "Longsword Strike",
    tags: ["weapon-attack", "melee"],
    source: {type: "item", ref: "item:longsword"},
    origin: {type: "self"},
    activation: {type: "action"},
    costs: {allOf: [{capability: "action", amount: 1}]},
    range: {type: "reach", distance: {value: 5, unit: "ft"}},
    targeting: {
      type: "single",
      required: true,
      count: {type: "constant", value: 1},
      eligibilityPolicy: {
        kinds: ["creature"],
        dispositions: ["enemy"],
        predicate: {tagsAny: ["hostile"]}
      },
      refinementPolicy: {
        defaultSelection: TARGET_DEFAULT_SELECTION.NONE,
        maxSelections: {type: "constant", value: 1}
      }
    },
    attack: {
      type: "melee",
      statistic: "attack.melee.weapon",
      ability: "might",
      proficiency: "proficient",
      rangeMode: "reach",
      selectors: ["weapon-attack"]
    },
    damage: [{
      id: "weapon-base",
      expression: {type: "constant", value: 8},
      damageType: "slashing",
      provenance: "weapon-base",
      scalingCategory: "weapon-size",
      predicate: {tagsAny: ["weapon-attack"]}
    }],
    ruleElements: [{
      schemaVersion: 1,
      id: "strike.audit",
      type: "Modifier",
      data: {
        domains: ["attack.melee.weapon"],
        valueExpression: {type: "constant", value: 1}
      }
    }]
  };
}

test("ActionDefinition serialization round-trips without mutating authored data", () => {
  const authored = meleeFixture();
  const before = structuredClone(authored);
  const serialized = validateActionDefinition(authored);
  const roundTrip = validateActionDefinition(JSON.parse(JSON.stringify(serialized.definition)));

  assert.equal(serialized.ok, true);
  assert.equal(roundTrip.ok, true);
  assert.deepEqual(roundTrip.definition, serialized.definition);
  assert.deepEqual(authored, before);
});

test("ActionDefinition maps legacy Action Item cost into a migration-safe domain definition", () => {
  const item = {
    id: "item-dash",
    uuid: "Item.item-dash",
    type: "action",
    name: "Dash",
    system: {
      cost: {action: 1, bonus: 0, reaction: 0, movement: 0, custom: []},
      getActivationCost: () => ({allOf: [{capability: "action", amount: 1}]})
    }
  };
  const result = actionDefinitionFromItem(item);

  assert.equal(result.ok, true);
  assert.equal(result.migrated, true);
  assert.equal(result.definition.id, "item-dash");
  assert.deepEqual(actionDefinitionActivationCost(result.definition), {
    allOf: [{capability: "action", amount: 1, unit: null}]
  });
  assert.equal(result.definition.metadata.migration.from, "legacy-action-cost");
  assert.equal(result.definition.source.ref, "uuid:Item.item-dash");
});

test("ActionDefinition preserves melee reach, attack, damage, Predicate, and RuleElement data", () => {
  const result = validateActionDefinition(meleeFixture());

  assert.equal(result.ok, true);
  assert.equal(result.definition.range.type, "reach");
  assert.equal(result.definition.range.distance.value, 5);
  assert.equal(result.definition.attack.statistic, "attack.melee.weapon");
  assert.equal(result.definition.damage[0].damageType, "slashing");
  assert.deepEqual(result.definition.targeting.eligibilityPolicy.predicate, {tagsAny: ["hostile"]});
  assert.equal(result.definition.ruleElements[0].type, "Modifier");
});

test("ActionDefinition accepts a damage bonus worked out for its creature's summoner (related ValueExpression)", () => {
  const expression = {type: "related", creature: "summoner", value: {type: "ability-modifier", ability: "intellect"}};
  const result = validateActionDefinition({...meleeFixture(), damage: [{id: "bonus", expression, damageType: "force"}]});
  assert.equal(result.ok, true, JSON.stringify(result.errors));
});

test("ActionDefinition preserves ranged normal and long range without scene fields", () => {
  const definition = {
    ...meleeFixture(),
    id: "action:longbow-shot",
    range: {
      type: "ranged",
      normal: {value: 150, unit: "ft"},
      long: {value: 600, unit: "ft"}
    },
    attack: {
      type: "ranged",
      statistic: "attack.ranged.weapon",
      ability: "agility",
      proficiency: "proficient",
      rangeMode: "normal-long"
    }
  };
  const result = validateActionDefinition(definition);

  assert.equal(result.ok, true);
  assert.equal(result.definition.range.normal.value, 150);
  assert.equal(result.definition.range.long.value, 600);
  assert.equal(result.definition.range.fields, undefined);
});

test("ActionDefinition adapts Area save half-damage definitions into resolver input", () => {
  const definition = {
    schemaVersion: 1,
    id: "action:ember-burst",
    source: {type: "item", ref: "item:ember-burst"},
    activation: {type: "action"},
    costs: {allOf: [{capability: "action", amount: 1}]},
    targeting: {
      type: "area",
      required: true
    },
    area: {
      shape: "radial",
      size: {value: 20, unit: "ft"},
      placement: {type: "chosen-origin"}
    },
    save: {
      ability: "agility",
      dc: {
        valueExpression: {
          type: "add",
          terms: [
            {type: "constant", value: 8},
            {type: "proficiency-bonus"},
            {type: "ability-modifier", ability: "wits"}
          ]
        },
        ability: "wits"
      }
    },
    damage: [{
      id: "fire",
      expression: {type: "constant", value: 14},
      damageType: "fire",
      provenance: "spell-base",
      outcomePolicy: {
        saveOutcomePolicy: {success: "half", failure: "full"}
      }
    }]
  };
  const resolverInput = actionDefinitionToResolverInput(definition, {actorSystem: ACTOR_SYSTEM});

  assert.equal(validateActionDefinition(definition).ok, true);
  assert.equal(resolverInput.targeting.required, true);
  assert.equal(resolverInput.targeting.metadata.area.shape, "radial");
  assert.equal(resolverInput.save.saveKey, "agility");
  assert.equal(resolverInput.save.dc.value, 13);
  assert.deepEqual(resolverInput.damage.saveOutcomePolicy, {success: "half", failure: "full"});
  assert.equal(resolverInput.damage.components[0].amount, 14);
});

test("ActionDefinition adapts target count ValueExpressions and target Predicates", () => {
  const definition = {
    ...meleeFixture(),
    id: "action:focus-command",
    targeting: {
      type: "multiple",
      required: true,
      count: {type: "resource-current", resource: "focus"},
      eligibilityPolicy: {
        kinds: ["creature"],
        predicate: {tagsAny: ["ally"]}
      }
    }
  };
  const resolverInput = actionDefinitionToResolverInput(definition, {actorSystem: ACTOR_SYSTEM});

  assert.equal(validateActionDefinition(definition).ok, true);
  assert.equal(resolverInput.targeting.refinementPolicy.maxSelections, 2, "worked out here: the targeting stage knows no creature");
  assert.deepEqual(resolverInput.targeting.eligibilityPolicy.predicate, {tagsAny: ["ally"]});
});

test("a target count worked out from its creature is that number: Abjure Foes reaches Presence modifier creatures, at least one", () => {
  const {system: {definition}} = srdItem("abjure-foes-phbpdnAbjureFoes");
  for ( const [value, count] of [[18, 4], [8, 1]] ) {
    const {targeting} = actionDefinitionToResolverInput(definition, {actorSystem: {abilities: {presence: {value}}}});
    assert.deepEqual([targeting.refinementPolicy.minSelections, targeting.refinementPolicy.maxSelections], [1, count], `Presence ${value}`);
  }
});

test("a target count that is a table is its row for the creature (Eldritch Blast's beams by character level)", () => {
  const beams = {...meleeFixture(), id: "action:beams", targeting: {type: "multiple", required: true, repeatable: true,
    count: {type: "table", key: {type: "character-level"}, rows: {1: 1, 5: 2, 11: 3, 17: 4}}, refinementPolicy: {minSelections: 1}}};
  assert.equal(validateActionDefinition(beams).ok, true, JSON.stringify(validateActionDefinition(beams).errors));
  const at = level => actionDefinitionToResolverInput(beams, {actorSystem: {details: {level}}}).targeting.refinementPolicy;
  assert.deepEqual(at(5), {minSelections: 1, maxSelections: 2, instances: 2}, "two beams at level 5");
  assert.deepEqual([at(1).instances, at(16).instances, at(17).instances], [1, 3, 4]);
});

test("ActionDefinition keeps healing separate from damage", () => {
  const definition = {
    schemaVersion: 1,
    id: "action:cure",
    source: {type: "item", ref: "item:cure"},
    costs: {allOf: [{capability: "action", amount: 1}]},
    range: {type: "touch"},
    targeting: {
      type: "single",
      required: true,
      eligibilityPolicy: {dispositions: ["ally"]}
    },
    healing: [{
      id: "cure",
      expression: {
        type: "add",
        terms: [
          {type: "constant", value: 4},
          {type: "ability-modifier", ability: "wits"}
        ]
      },
      healingType: "vitality"
    }]
  };
  const resolverInput = actionDefinitionToResolverInput(definition, {actorSystem: ACTOR_SYSTEM});

  assert.equal(validateActionDefinition(definition).ok, true);
  assert.equal(resolverInput.damage, null);
  assert.equal(resolverInput.healing.components[0].amount, 6);
  assert.equal(resolverInput.healing.components[0].healingType, "vitality");
});

test("healing for its own user (appliesTo) is validated, kept when stored, and kept apart from its targets' healing", () => {
  const base = {schemaVersion: 1, id: "action:bite", label: "Bite", targeting: {type: "single", required: true, count: 1}};
  const paths = healing => validateActionDefinition({...base, healing}).errors.map(entry => entry.path);
  const share = {id: "share", healingType: "healing", appliesTo: "source", amount: {damage: ["necrotic"]}, saveOutcomePolicy: "failure"};
  assert.deepEqual(paths([share]), [], "an amount with no expression is that amount");
  const stored = validateActionDefinition({...base, healing: [share]}).definition.healing[0];
  assert.deepEqual([stored.appliesTo, stored.amount, stored.saveOutcomePolicy, stored.expression],
    ["source", {damage: ["necrotic"]}, "failure", {type: "context", path: "amount"}]);
  assert.equal("appliesTo" in validateActionDefinition({...base, healing: [{id: "cure", expression: 4}]}).definition.healing[0], false,
    "absent stays absent");
  const dice = {id: "boon", healingType: "temporary", expression: {type: "dice", number: 1, faces: 10}};
  assert.deepEqual([
    paths([{...dice, appliesTo: "target"}]), paths([{...dice, appliesTo: {from: "everyone"}}]), paths([{...dice, appliesTo: {from: "target"}}]),
    paths([{...dice, appliesTo: {from: "area", includeSelf: "yes"}}]), paths([{...share, amount: {damage: ["Not a type"]}}]),
    paths([{...dice, saveOutcomePolicy: "failure"}]), paths([{...dice, appliesTo: "source", saveOutcomePolicy: "half"}]),
    paths([{...dice, appliesTo: {from: "area"}}, {...dice, id: "two", appliesTo: {from: "target", range: 5}}]),
    paths([{...dice, appliesTo: {from: "target", range: 10, includeSelf: true}}]),
    paths([{id: "leech", healingType: "healing", amount: {damage: "all"}}]), paths([{...share, amount: {damage: "all", cap: 5}}])
  ], [["healing.0.appliesTo"], ["healing.0.appliesTo"], ["healing.0.appliesTo.range"], ["healing.0.appliesTo.includeSelf"],
    ["healing.0.amount"], ["healing.0.saveOutcomePolicy"], ["healing.0.saveOutcomePolicy"], ["healing"], [],
    ["healing.0.amount"], ["healing.0.amount"]], "an amount only beside an appliesTo, and no cap it would not read");
  const input = actionDefinitionToResolverInput({...base, healing: [{id: "cure", healingType: "healing", expression: {type: "constant", value: 5}},
    share, {...dice, appliesTo: {from: "target", range: 10, includeSelf: true}}]}, {actorSystem: ACTOR_SYSTEM});
  assert.deepEqual(input.healing.components.map(component => component.id), ["cure"], "its targets' only");
  assert.deepEqual(input.ownHealing.components.map(component => [component.id, component.amount, component.share ?? null,
    component.dice?.faces ?? null, component.appliesTo]), [["share", null, {damage: ["necrotic"]}, null, "source"],
    ["boon", null, null, 10, {from: "target", range: 10, includeSelf: true}]]);
  assert.equal(actionDefinitionToResolverInput({...base, healing: [share]}, {actorSystem: ACTOR_SYSTEM, healing: {modifierTotal: 2}}).healing, null,
    "nothing healing its targets: no target healing, a runtime healing bonus or not");
});

test("divided healing (divided) is validated, kept when stored and carried to its targets' resolver component", () => {
  const base = {schemaVersion: 1, id: "action:mass", label: "Mass", targeting: {type: "multiple", required: true}};
  const pool = {id: "pool", healingType: "healing", expression: {type: "constant", value: 700}, divided: true};
  const paths = healing => validateActionDefinition({...base, healing}).errors.map(entry => entry.path);
  assert.deepEqual([paths([pool]), paths([{...pool, divided: "yes"}]), paths([{...pool, appliesTo: "source"}])],
    [[], ["healing.0.divided"], ["healing.0.divided"]], "true or false, never beside an appliesTo");
  assert.equal(validateActionDefinition({...base, healing: [pool]}).definition.healing[0].divided, true);
  assert.equal("divided" in validateActionDefinition({...base, healing: [{...pool, divided: undefined}]}).definition.healing[0], false,
    "absent stays absent");
  const input = actionDefinitionToResolverInput({...base, healing: [pool]}, {actorSystem: ACTOR_SYSTEM});
  assert.deepEqual([input.healing.components[0].amount, input.healing.components[0].divided], [700, true]);

  // Its cap: a ValueExpression read on each creature, only beside divided; kept when stored and carried.
  const cap = {type: "subtract", terms: [{type: "resource-max", resource: "health"}, {type: "resource-current", resource: "health"}]};
  const {divided: _divided, ...undivided} = pool;
  assert.deepEqual([paths([{...pool, cap}]), paths([{...undivided, cap}]), paths([{...pool, cap: {type: "nonsense"}}])],
    [[], ["healing.0.cap"], ["healing.0.cap"]], "beside divided, a ValueExpression");
  assert.deepEqual(validateActionDefinition({...base, healing: [{...pool, cap}]}).definition.healing[0].cap, cap);
  assert.deepEqual(actionDefinitionToResolverInput({...base, healing: [{...pool, cap}]}, {actorSystem: ACTOR_SYSTEM}).healing.components[0].cap, cap);
  assert.equal("cap" in input.healing.components[0], false, "absent stays absent");
  // An effect row's whenHealed: true, never on its user's own row; kept for its resolver.
  const effectPaths = effect => validateActionDefinition({...base, healing: [pool], effects: [{id: "cure", type: "condition",
    conditionId: "blinded", levels: -1, ...effect}]}).errors.map(entry => entry.path);
  assert.deepEqual([effectPaths({whenHealed: true}), effectPaths({whenHealed: "yes"}), effectPaths({whenHealed: true, appliesTo: "source"})],
    [[], ["effects.0.whenHealed"], ["effects.0.whenHealed"]]);
  assert.equal(actionDefinitionToResolverInput({...base, healing: [pool], effects: [{id: "cure", type: "condition", conditionId: "blinded",
    levels: -1, whenHealed: true}]}, {actorSystem: ACTOR_SYSTEM}).effects.conditions[0].whenHealed, true);
});

test("a rider's healing (rider.healing) is healing entries for the user of the Action it rides, validated as healing is", () => {
  const base = {schemaVersion: 1, id: "action:drain", label: "Drain", targeting: {type: "self"}};
  const paths = healing => validateActionDefinition({...base, rider: {healing}}).errors.map(entry => entry.path);
  const drain = {id: "drain", appliesTo: "source", amount: {damage: ["necrotic"]}, healingType: "temporary"};
  assert.deepEqual(paths([drain]), [], "an amount of the damage dealt, with no expression");
  assert.deepEqual(validateActionDefinition({...base, rider: {healing: [drain]}}).definition.rider.healing, [drain], "kept as written");
  assert.deepEqual([
    paths([{...drain, appliesTo: undefined}]), paths([{...drain, appliesTo: {from: "target", range: 10}}]),
    paths([drain, {...drain, amount: {damage: ["Not a type"]}}]), paths(drain)
  ], [["rider.healing.0.amount", "rider.healing.0.appliesTo"], ["rider.healing.0.appliesTo"], ["rider.healing.1.amount"], ["rider.healing"]],
  "only its Action's user, never its targets or a pick; each entry checked as healing at its own path");
});

test("ActionDefinition represents condition applications through structured effect definitions", () => {
  const definition = {
    ...meleeFixture(),
    id: "action:trip",
    effects: [{
      id: "trip-prone",
      type: "condition",
      conditionId: "prone",
      application: {target: "hit"},
      duration: {type: "rounds", value: 1},
      concentration: false
    }]
  };
  const resolverInput = actionDefinitionToResolverInput(definition);

  assert.equal(validateActionDefinition(definition, {conditionDefinitions: {prone: {id: "prone"}}}).ok, true);
  assert.deepEqual(resolverInput.effects.conditions.map(effect => effect.conditionId), ["prone"]);
  assert.deepEqual(resolverInput.effects.conditions[0].duration, {type: "rounds", value: 1});
});

test("ActionDefinition supports multiple damage components and runtime roll overlays", () => {
  const definition = {
    ...meleeFixture(),
    id: "action:flame-brand",
    damage: [
      {
        id: "blade",
        expression: {type: "dice", number: 1, faces: 8},
        damageType: "slashing",
        provenance: "weapon-base",
        scalingCategory: "weapon-size"
      },
      {
        id: "flame",
        expression: {type: "dice", number: 1, faces: 6},
        damageType: "fire",
        provenance: "additional"
      }
    ]
  };
  const resolverInput = actionDefinitionToResolverInput(definition, {
    damage: {
      components: [
        {id: "blade", amount: 5},
        {id: "flame", amount: 3}
      ]
    }
  });

  assert.equal(validateActionDefinition(definition).ok, true);
  assert.deepEqual(resolverInput.damage.components.map(component => component.amount), [5, 3]);
  assert.deepEqual(resolverInput.damage.components.map(component => component.damageType), ["slashing", "fire"]);
});

test("damageTypeFrom: \"event\" is kept as written on an Action's own damage; another value, or on repeatDamage, is refused", () => {
  const component = extra => ({id: "redirect", expression: {type: "constant", value: 4}, damageType: "force", ...extra});
  const valid = validateActionDefinition({...meleeFixture(), damage: [component({damageTypeFrom: "event"}), component({id: "plain"})]});
  assert.equal(valid.ok, true, JSON.stringify(valid.errors));
  assert.deepEqual(valid.definition.damage.map(entry => entry.damageTypeFrom), ["event", undefined], "absent unless written");
  const paths = definition => validateActionDefinition(definition).errors.map(entry => entry.path);
  assert.deepEqual(paths({...meleeFixture(), damage: [component({damageTypeFrom: "target"})]}), ["damage.0.damageTypeFrom"]);
  assert.deepEqual(paths({...meleeFixture(), save: {ability: "fortitude", dc: {value: 12}}, effects: [{id: "killer", type: "condition",
    conditionId: "frightened", repeatSave: "turnEnd", repeatDamage: [component({damageTypeFrom: "event"})]}]}),
  ["effects.0.repeatDamage.0.damageTypeFrom"], "only an Action's own damage reads its event");
});

test("ActionDefinition rejects malformed definitions with structured validation", () => {
  const cases = [
    {
      definition: {...meleeFixture(), attack: {type: "melee"}},
      code: ACTION_DEFINITION_CODES.INVALID_ATTACK
    },
    {
      definition: {...meleeFixture(), targeting: {type: "area", required: true}, area: null},
      code: ACTION_DEFINITION_CODES.MISSING_AREA_DEFINITION
    },
    {
      definition: {...meleeFixture(), damage: [{id: "bad", expression: {type: "constant", value: 1}, damageType: "Fire Damage!"}]},
      code: ACTION_DEFINITION_CODES.INVALID_DAMAGE_TYPE
    },
    {
      definition: {...meleeFixture(), damage: [{id: "bad", expression: {type: "not-real"}, damageType: "fire"}]},
      code: ACTION_DEFINITION_CODES.INVALID_VALUE_EXPRESSION
    },
    {
      // A related creature's value names a creature it knows (gap framework 10), and a valid value.
      definition: {...meleeFixture(), damage: [{id: "bad", expression: {type: "related", creature: "cousin", value: 1}, damageType: "fire"}]},
      code: ACTION_DEFINITION_CODES.INVALID_VALUE_EXPRESSION
    },
    {
      definition: {...meleeFixture(), damage: [{id: "bad", expression: {type: "related", creature: "summoner", value: {type: "not-real"}},
        damageType: "fire"}]},
      code: ACTION_DEFINITION_CODES.INVALID_VALUE_EXPRESSION
    },
    {
      // An effect by reference would be dropped when the Action runs, so it is refused.
      definition: {...meleeFixture(), effects: [{id: "missing", type: "ref", ref: "effect:missing"}]},
      code: ACTION_DEFINITION_CODES.INVALID_EFFECT
    },
    {
      definition: {...meleeFixture(), effects: [{id: "bless", type: "effect", ruleElements: []}]},
      code: ACTION_DEFINITION_CODES.INVALID_EFFECT
    },
    {
      definition: {...meleeFixture(), effects: [{id: "fake", type: "effect", name: "Fake", slug: "prone"}]},
      code: ACTION_DEFINITION_CODES.INVALID_EFFECT
    },
    {
      definition: {...meleeFixture(), effects: [{id: "odd", type: "effect", name: "Odd", ruleElements: [{schemaVersion: 1, id: "x", type: "Nope"}]}]},
      code: ACTION_DEFINITION_CODES.INVALID_RULE_ELEMENT
    },
    {
      definition: {...meleeFixture(), effects: [{id: "long", type: "effect", name: "Long", duration: {value: 1, units: "weeks"}}]},
      code: ACTION_DEFINITION_CODES.INVALID_EFFECT
    },
    {
      definition: {...meleeFixture(), costs: {allOf: [{capability: "action", amount: -1}]}},
      code: ACTION_DEFINITION_CODES.INVALID_COST
    }
  ];

  for ( const entry of cases ) {
    const result = validateActionDefinition(entry.definition, entry.options ?? {});
    assert.equal(result.ok, false);
    assert.equal(result.code, entry.code);
    assert.equal(result.errors.length > 0, true);
  }
});

test("a save's own outcomes (save.rollOutcomes) are checked as the Action is, not skipped when the save runs", () => {
  const demons = {schemaVersion: 1, id: "demons", type: "RollOutcome", data: {domains: ["save"], outcome: "automatic-success"},
    predicate: {equals: {path: "save.saverSubtype", value: "demon"}}};
  const withOutcomes = rollOutcomes => ({...meleeFixture(), save: {ability: "fortitude", dc: {value: 15}, rollOutcomes}});
  assert.equal(validateActionDefinition(withOutcomes([demons, {...demons, id: "agile", data: {domains: ["save.agility"], outcome: "evasion"}}])).ok, true);
  for ( const [bad, why] of [
    [{...demons, data: {domains: ["save"], outcome: "automatic-sucess"}}, "a misspelled outcome"],
    [{...demons, data: {domains: ["saves"], outcome: "automatic-success"}}, "a domain the save never reads"],
    [{...demons, data: {outcome: "automatic-success"}}, "no domains"],
    [{...demons, type: "RollMode"}, "another kind of rule"],
    [{...demons, predicate: {nope: true}}, "a malformed predicate"]
  ] ) {
    const result = validateActionDefinition(withOutcomes([demons, bad]));
    assert.equal(result.ok, false, why);
    assert.deepEqual(result.errors.map(entry => [entry.path, entry.code]),
      [["save.rollOutcomes.1", ACTION_DEFINITION_CODES.INVALID_RULE_ELEMENT]], why);
  }
});

test("ActionDefinition rejects non-serializable persisted data", () => {
  const definition = meleeFixture();
  definition.metadata = {};
  definition.metadata.bad = () => false;
  const result = validateActionDefinition(definition);

  assert.equal(result.ok, false);
  assert.equal(result.code, ACTION_DEFINITION_CODES.NON_SERIALIZABLE);
});

test("an Action whose definition has a blank label goes by its Item's name (made in the Builder of 1.0.0)", () => {
  const item = {id: "cry", name: "War Cry", type: "action", system: {definition: {...meleeFixture(), label: ""}}};
  assert.equal(actionDefinitionFromItem(item).definition.label, "War Cry");
  assert.equal(actionDefinitionFromItem({...item, system: {definition: {...meleeFixture(), label: "Its own"}}}).definition.label, "Its own");
});

test("ActionDefinition rejects non-plain persisted objects before lossy JSON cloning", () => {
  const withMap = meleeFixture();
  withMap.metadata = {bad: new Map([["lost", true]])};
  const withDate = meleeFixture();
  withDate.source = {createdAt: new Date("2026-08-30T00:00:00Z")};

  for ( const definition of [withMap, withDate] ) {
    const result = validateActionDefinition(definition);
    assert.equal(result.ok, false);
    assert.equal(result.code, ACTION_DEFINITION_CODES.NON_SERIALIZABLE);
    assert.match(result.errors[0].reason, /plain JSON data/);
  }
});

test("`requires` is kept as a predicate, and an invalid one is refused", async () => {
  const {validateActionDefinition} = await import("../module/helpers/action-definitions.mjs");
  const requires = {equals: {path: "actorSystem.resources.movement.spent", value: 0}};
  const ok = validateActionDefinition({schemaVersion: 1, id: "action:aim", costs: {allOf: []}, requires});
  assert.deepEqual(ok.definition.requires, requires);
  assert.equal(validateActionDefinition({schemaVersion: 1, id: "action:aim", costs: {allOf: []}, requires: {bogus: 1}}).ok, false);
});

test("a custom effect may last some Long Rests (Resurrection Sickness): restsLeft is kept, a non-count dropped", () => {
  const definition = restsLeft => ({schemaVersion: 1, id: "action:raise-dead", label: "Raise Dead", costs: {allOf: []},
    effects: [{id: "sick", type: "effect", name: "Resurrection Sickness (Day 3)", ruleElements: [], restsLeft}]});
  const kept = actionDefinitionFromItem({type: "action", name: "Raise Dead", system: {definition: definition(3)}});
  assert.equal(kept.definition.effects[0].restsLeft, 3);
  const dropped = actionDefinitionFromItem({type: "action", name: "Raise Dead", system: {definition: definition("3")}});
  assert.equal(dropped.definition.effects[0].restsLeft, undefined);
});

test("a hold's metadata: escapeAdds holds effect rows and damage, holder a body; ends.fromSource is a boolean (wave E B16)", async () => {
  const {validateActionDefinition} = await import("../module/helpers/action-definitions.mjs");
  const net = metadata => ({schemaVersion: 1, id: "action:net", label: "Net", costs: {allOf: []},
    effects: [{id: "netted", type: "effect", name: "Netted", ruleElements: [], metadata: {escapeDC: 10, ...metadata}}]});
  const paths = definition => validateActionDefinition(definition).errors.map(entry => entry.path);
  const acid = {id: "acid", expression: {type: "dice", number: 3, faces: 6}, damageType: "acid"};
  const row = {id: "lockout", type: "effect", name: "Locked Out", appliesTo: "source", checkOutcomePolicy: "failure", ruleElements: []};
  assert.deepEqual(paths(net({escapeAdds: {free: {sourceDamage: [acid], effects: [row]}, escape: {effects: [row]}}})), []);
  assert.deepEqual(paths(net({escapeAdds: {pull: {}}})), ["effects.0.metadata.escapeAdds"], "only escape and free");
  assert.deepEqual(paths(net({escapeAdds: {free: {damage: [acid]}}})), ["effects.0.metadata.escapeAdds.free"], "only effects and sourceDamage");
  assert.deepEqual(paths(net({escapeAdds: {free: {effects: row}}})), ["effects.0.metadata.escapeAdds.free"], "a list");
  assert.deepEqual(paths(net({escapeAdds: {escape: {effects: [{id: "bad", type: "effect", ruleElements: []}]},
    free: {sourceDamage: [{id: "acid", damageType: "acid"}]}}})),
  ["effects.0.metadata.escapeAdds.escape.effects.0.name", "effects.0.metadata.escapeAdds.free.sourceDamage.0.expression"],
  "each row and damage checked as an Action's own, at its path");
  assert.deepEqual(paths(net({escapeAdds: {escape: {effects: [{...row, predicate: {bogusOperator: [1]}}]}}})),
    ["effects.0.metadata.escapeAdds.escape.effects.0.predicate"], "a row's predicate too, as the built Escape would refuse it");

  const body = {name: "Net", ac: 10, hp: 5, img: "icons/svg/net.svg",
    ruleElements: [{schemaVersion: 1, id: "net-immune", type: "GrantImmunity", data: {damageTypes: ["poison", "psychic"]}}]};
  assert.deepEqual(paths(net({holder: body})), []);
  assert.deepEqual(paths(net({holder: {ac: 10, hp: 5}})), [], "name, img and rules optional");
  for ( const bad of [{...body, hp: 0}, {...body, ac: 2.5}, {...body, img: "net"}, {...body, ruleElements: {}}, {...body, name: 3}, "net"] ) {
    assert.deepEqual(paths(net({holder: bad})), ["effects.0.metadata.holder"], JSON.stringify(bad));
  }
  assert.deepEqual(paths(net({holder: {...body, ruleElements: [{schemaVersion: 1, id: "x", type: "Nonsense", data: {}}]}})),
    ["effects.0.metadata.holder.ruleElements.0"]);

  const release = fromSource => ({schemaVersion: 1, id: "action:detach", label: "Detach", costs: {allOf: []},
    ends: {statuses: ["blinded"], fromSource}});
  assert.deepEqual([paths(release(true)), paths(release("yes"))], [[], ["ends.fromSource"]]);
});

test("rider.rerollDamage: a count from 1, an expression, or an amount a choice binds; damage types as a list", () => {
  const issues = (rerollDamage, configuration=[]) => validateActionDefinition({schemaVersion: 1, id: "action:charm", label: "Charm", costs: {allOf: []},
    configuration, rider: {rerollDamage}}).errors.map(entry => entry.path);
  const chosen = {id: "charges", type: "option", label: "Charges", options: [{id: "one", value: 1}], effects: [{type: "bindChoice"}]};
  assert.deepEqual(issues({count: 2, damageTypes: ["fire"]}), []);
  assert.deepEqual(issues({count: {type: "proficiency-bonus"}}), []);
  assert.deepEqual(issues({count: "{{charges}}"}, [chosen]), []);
  for ( const count of [0, 1.5, "2", "{{charges}}", undefined] ) assert.deepEqual(issues({count}), ["rider.rerollDamage.count"], String(count));
  assert.deepEqual(issues({count: 1, damageTypes: "fire"}), ["rider.rerollDamage.damageTypes"]);
});
