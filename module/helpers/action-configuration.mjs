import {
  economyResourcesFromActorResources,
  normalizeActivationCost,
  resolvePaymentOptions,
  selectDefaultPaymentOption
} from "./action-economy.mjs";
import {
  actionDefinitionActivationCost,
  configuredAreaPersistences,
  normalizeActionDefinition,
  picksNumber,
  validateActionDefinition
} from "./action-definitions.mjs";
import {durationSeconds} from "./combat-timeline.mjs";
import {PREDICATE_CODES, evaluatePredicate} from "./predicates.mjs";
import {RULE_ELEMENT_CODES, actionTags, evaluateRuleElement} from "./rule-elements.mjs";
import {VALUE_EXPRESSION_CODES, evaluateValueExpression} from "./value-expressions.mjs";
import {masteryRider} from "./weapon-mastery.mjs";

export const ACTION_CHOICE_TYPES = Object.freeze({
  SELECT_ONE: "select-one",
  SELECT_MANY: "select-many",
  BOOLEAN: "boolean",
  NUMBER: "number",
  RESOURCE: "resource",
  DAMAGE_TYPE: "damage-type",
  OPTION: "option"
});

export const ACTION_CONFIGURATION_CODES = Object.freeze({
  OK: "OK",
  ACTION_DEFINITION_INVALID: "ACTION_DEFINITION_INVALID",
  INVALID_CHOICE_REQUEST: "INVALID_CHOICE_REQUEST",
  INVALID_CHOICE: "INVALID_CHOICE",
  INVALID_DAMAGE_TYPE: "INVALID_DAMAGE_TYPE",
  MISSING_REQUIRED_CHOICE: "MISSING_REQUIRED_CHOICE",
  OPTION_NOT_AVAILABLE: "OPTION_NOT_AVAILABLE",
  RESOURCE_UNAVAILABLE: "RESOURCE_UNAVAILABLE",
  CONFLICTING_SELECTIONS: "CONFLICTING_SELECTIONS",
  EXCEEDED_CHOICE_LIMIT: "EXCEEDED_CHOICE_LIMIT",
  STALE_CONFIGURATION_STATE: "STALE_CONFIGURATION_STATE",
  INVALID_CONFIGURATION: "INVALID_CONFIGURATION"
});

const DAMAGE_TYPE_PATTERN = /^[a-z][a-z0-9-]*$/i;

/* -------------------------------------------- */

export function discoverActionConfigurationChoices({
  definition=null,
  actionDefinition=null,
  actorSystem=null,
  resources=null,
  choices={},
  responses=null,
  configurationContributions=[],
  context={},
  policies={}
}={}) {
  const validation = validateActionDefinition(definition ?? actionDefinition ?? {});
  if ( !validation.ok ) {
    return {
      ok: false,
      code: ACTION_CONFIGURATION_CODES.ACTION_DEFINITION_INVALID,
      requests: [],
      traces: [],
      errors: validation.errors ?? [],
      actionDefinition: validation.definition ?? null
    };
  }

  const normalizedDefinition = validation.definition ?? normalizeActionDefinition(definition ?? actionDefinition ?? {});
  const responseMap = normalizeChoiceResponses(responses ?? choices);
  const resourceState = normalizeResourceState({actorSystem, resources});
  const resourceById = new Map(resourceState.map(resource => [resource.id, resource]));
  const choiceDefinitions = collectChoiceDefinitions(normalizedDefinition, configurationContributions);
  const requests = [];
  const traces = [];

  for ( const choiceDefinition of choiceDefinitions ) {
    const active = evaluateChoiceActivation({
      choiceDefinition,
      actionDefinition: normalizedDefinition,
      actorSystem,
      resources: resourceState,
      responses: responseMap,
      context
    });
    if ( !active.active ) {
      traces.push({
        choiceId: choiceDefinition.id,
        status: active.status,
        code: active.code,
        reason: active.reason,
        source: clonePlain(choiceDefinition.source)
      });
      continue;
    }

    const request = createChoiceRequest({
      choiceDefinition,
      actionDefinition: normalizedDefinition,
      actorSystem,
      resources: resourceState,
      resourceById,
      responses: responseMap,
      context,
      policies
    });
    requests.push(request);
    traces.push({
      choiceId: choiceDefinition.id,
      status: "requested",
      code: ACTION_CONFIGURATION_CODES.OK,
      source: clonePlain(choiceDefinition.source),
      optionCount: request.options.length
    });
  }

  return {
    ok: true,
    code: ACTION_CONFIGURATION_CODES.OK,
    actionDefinition: normalizedDefinition,
    requests,
    traces,
    resources: resourceState,
    choices: Object.fromEntries(responseMap.entries())
  };
}

/* -------------------------------------------- */

export function resolveActionConfiguration({
  definition=null,
  actionDefinition=null,
  actorSystem=null,
  resources=null,
  choices={},
  responses=null,
  configurationContributions=[],
  context={},
  policies={}
}={}) {
  const discovery = discoverActionConfigurationChoices({
    definition,
    actionDefinition,
    actorSystem,
    resources,
    choices,
    responses,
    configurationContributions,
    context,
    policies
  });
  if ( !discovery.ok ) return {
    ok: false,
    code: discovery.code,
    requests: discovery.requests,
    configuration: null,
    preview: null,
    errors: discovery.errors ?? [],
    traces: discovery.traces ?? []
  };

  const responseMap = normalizeChoiceResponses(responses ?? choices);
  const activeRequestsById = new Map(discovery.requests.map(request => [request.id, request]));
  const selections = [];
  const errors = [];

  for ( const request of discovery.requests ) {
    if ( !responseMap.has(request.id) ) {
      if ( request.required ) {
        errors.push(choiceError(
          ACTION_CONFIGURATION_CODES.MISSING_REQUIRED_CHOICE,
          request.id,
          "Required action choice was not supplied."
        ));
      }
      continue;
    }

    // A bound (a number.s, a select-many.s min, max or budget) may read a choice resolved before it (`choices.<id>`: Arcane
    // Vigor.s dice up to the slot.s level).
    const choices = Object.fromEntries(selections.map(entry => [entry.id, entry]));
    const selection = resolveChoiceSelection(request, responseMap.get(request.id), {actorSystem, choices});
    if ( !selection.ok ) errors.push(...selection.errors);
    else selections.push(selection.selection);
  }

  for ( const choiceId of responseMap.keys() ) {
    if ( !activeRequestsById.has(choiceId) ) {
      errors.push(choiceError(
        ACTION_CONFIGURATION_CODES.OPTION_NOT_AVAILABLE,
        choiceId,
        "Choice response is not currently legal or its dependency is not active."
      ));
    }
  }

  errors.push(...validateChoiceConflicts(selections));
  if ( errors.length ) return configurationFailure({
    code: errors[0].code,
    discovery,
    errors
  });

  const applied = applySelectionsToDefinition({
    baseDefinition: discovery.actionDefinition,
    selections,
    context: {...context, actorSystem}
  });
  if ( applied.errors.length ) return configurationFailure({
    code: applied.errors[0].code,
    discovery,
    errors: applied.errors
  });

  const effectiveValidation = validateActionDefinition(applied.definition);
  if ( !effectiveValidation.ok ) return configurationFailure({
    code: ACTION_CONFIGURATION_CODES.INVALID_CONFIGURATION,
    discovery,
    errors: effectiveValidation.errors
  });

  const payment = resolveConfiguredPayment({
    definition: effectiveValidation.definition,
    resources: discovery.resources,
    policies,
    selectedPlan: null
  });
  if ( !payment.ok ) return configurationFailure({
    code: payment.code,
    discovery,
    errors: [choiceError(payment.code, "payment", payment.reason ?? payment.code)]
  });

  const configuration = createResolvedConfiguration({
    baseDefinition: discovery.actionDefinition,
    effectiveDefinition: effectiveValidation.definition,
    discovery,
    selections,
    applied,
    payment
  });

  return {
    ok: true,
    code: ACTION_CONFIGURATION_CODES.OK,
    requests: discovery.requests,
    configuration,
    errors: [],
    traces: [...discovery.traces, ...applied.trace],
    resources: discovery.resources
  };
}

/* -------------------------------------------- */

export function validateResolvedActionConfiguration({
  configuration=null,
  actorSystem=null,
  resources=null,
  context={},
  policies={}
}={}) {
  if ( !configuration?.effectiveDefinition ) {
    return {
      ok: false,
      code: ACTION_CONFIGURATION_CODES.INVALID_CONFIGURATION,
      reason: "ResolvedActionConfiguration is required.",
      payment: null,
      errors: [choiceError(ACTION_CONFIGURATION_CODES.INVALID_CONFIGURATION, "configuration", "ResolvedActionConfiguration is required.")]
    };
  }

  const validation = validateActionDefinition(configuration.effectiveDefinition);
  if ( !validation.ok ) return {
    ok: false,
    code: ACTION_CONFIGURATION_CODES.ACTION_DEFINITION_INVALID,
    reason: validation.code,
    payment: null,
    errors: validation.errors ?? []
  };

  const resourceState = normalizeResourceState({actorSystem, resources});
  const selectedPlan = configuration.selectedPaymentPlan
    ?? configuration.payment?.selectedPaymentPlan
    ?? null;
  const payment = resolveConfiguredPayment({
    definition: validation.definition,
    resources: resourceState,
    policies,
    selectedPlan,
    context
  });
  if ( !payment.ok ) return {
    ok: false,
    code: payment.code,
    reason: payment.reason,
    payment,
    errors: [choiceError(payment.code, "payment", payment.reason ?? payment.code)]
  };

  return {
    ok: true,
    code: ACTION_CONFIGURATION_CODES.OK,
    payment,
    errors: []
  };
}

/* -------------------------------------------- */

export function createResolvedActionPreview({
  definition=null,
  actionDefinition=null,
  actorSystem=null,
  resources=null,
  choices={},
  responses=null,
  configurationContributions=[],
  context={},
  policies={}
}={}) {
  const resolved = resolveActionConfiguration({
    definition,
    actionDefinition,
    actorSystem,
    resources,
    choices,
    responses,
    configurationContributions,
    context,
    policies
  });
  if ( !resolved.ok ) return {
    ok: false,
    code: resolved.code,
    requests: resolved.requests ?? [],
    configuration: null,
    preview: null,
    errors: resolved.errors ?? [],
    traces: resolved.traces ?? []
  };

  return {
    ok: true,
    code: ACTION_CONFIGURATION_CODES.OK,
    requests: resolved.requests,
    configuration: resolved.configuration,
    preview: createPreviewFromConfiguration(resolved.configuration),
    errors: [],
    traces: resolved.traces
  };
}

/* -------------------------------------------- */

/* -------------------------------------------- */

function collectChoiceDefinitions(actionDefinition, configurationContributions) {
  // A choice its dice fill (`draw.formula`: Prismatic Spray's ray) is rolled by the pipeline's draw stage, never asked; one
  // picked for each creature (`draw.pick`) is asked there too, once its creatures are known.
  const drawn = (actionDefinition.draw?.formula || actionDefinition.draw?.pick) ? actionDefinition.draw.choiceId : null;
  return [
    ...(actionDefinition.configuration ?? []),
    ...normalizeArray(configurationContributions)
  ].map((choice, index) => normalizeChoiceDefinition(choice, index))
    .filter(choice => choice.id && (choice.id !== drawn));
}

function normalizeChoiceDefinition(choice={}, index=0) {
  const type = normalizeChoiceType(choice.type ?? choice.kind ?? choice.control ?? ACTION_CHOICE_TYPES.OPTION);
  return {
    id: stringOrDefault(choice.id ?? choice.choiceId ?? choice.slug, `choice:${index}`),
    type,
    label: stringOrDefault(choice.label ?? choice.name, labelFromId(choice.id ?? choice.slug ?? `choice:${index}`)),
    description: stringOrNull(choice.description ?? choice.prompt),
    required: choice.required === true,
    options: normalizeChoiceOptions(choice.options ?? choice.choices),
    allowedDamageTypes: normalizeStrings(choice.allowedDamageTypes ?? choice.damageTypes),
    min: choice.min ?? choice.minimum ?? null,
    max: choice.max ?? choice.maximum ?? null,
    // A select-many's limit on the sum of its picks' values (Arcane Recovery: slot levels up to half its wizard level).
    budget: clonePlain(choice.budget ?? null),
    // The highest option value it offers (Expert Divination: a slot below the one its cast expended, `event.data.castLevel`).
    maxValue: clonePlain(choice.maxValue ?? null),
    defaultValue: clonePlain(choice.defaultValue ?? choice.default ?? null),
    predicate: clonePlain(choice.predicate ?? null),
    dependsOn: normalizeDependencies(choice.dependsOn ?? choice.dependencies),
    conflictsWith: normalizeStrings(choice.conflictsWith ?? choice.incompatibleWith),
    effects: normalizeArray(choice.effects ?? choice.modifications ?? choice.apply).map(clonePlain),
    cost: clonePlain(choice.cost ?? choice.paymentCost ?? choice.activationCost ?? choice.payment?.cost ?? null),
    levelByResourceId: clonePlain(choice.levelByResourceId ?? choice.payment?.levelByResourceId ?? {}) ?? {},
    metadataByResourceId: clonePlain(choice.metadataByResourceId ?? choice.payment?.metadataByResourceId ?? {}) ?? {},
    // What paying from a resource also does (a slot option's pool branch: Tome of the Stilled Tongue's Bonus Action).
    effectsByResourceId: clonePlain(choice.effectsByResourceId ?? {}) ?? {},
    source: clonePlain(choice.source ?? null),
    metadata: clonePlain(choice.metadata ?? {}) ?? {},
    raw: clonePlain(choice)
  };
}

function normalizeChoiceType(type) {
  const token = String(type ?? "").trim();
  switch ( token ) {
    case "SELECT_ONE":
    case "selectOne":
    case "select-one":
      return ACTION_CHOICE_TYPES.SELECT_ONE;
    case "SELECT_MANY":
    case "selectMany":
    case "select-many":
      return ACTION_CHOICE_TYPES.SELECT_MANY;
    case "BOOLEAN":
    case "bool":
    case "boolean":
      return ACTION_CHOICE_TYPES.BOOLEAN;
    case "NUMBER":
    case "number":
      return ACTION_CHOICE_TYPES.NUMBER;
    case "RESOURCE":
    case "resource":
    case "payment":
      return ACTION_CHOICE_TYPES.RESOURCE;
    case "DAMAGE_TYPE":
    case "damageType":
    case "damage-type":
      return ACTION_CHOICE_TYPES.DAMAGE_TYPE;
    case "OPTION":
    case "option":
    default:
      return ACTION_CHOICE_TYPES.OPTION;
  }
}

function normalizeChoiceOptions(options) {
  return normalizeArray(options).map((option, index) => {
    if ( typeof option === "string" || typeof option === "number" || typeof option === "boolean" ) {
      return {
        id: String(option),
        label: labelFromId(option),
        value: option,
        source: null,
        metadata: {}
      };
    }
    return {
      id: stringOrDefault(option.id ?? option.value ?? option.slug, `option:${index}`),
      label: stringOrDefault(option.label ?? option.name ?? option.value, labelFromId(option.id ?? option.slug ?? `option:${index}`)),
      // A lang-key label's data (Metamagic's cost).
      ...(option.labelData ? {labelData: clonePlain(option.labelData)} : {}),
      value: clonePlain(option.value ?? option.id ?? option.slug),
      source: clonePlain(option.source ?? null),
      metadata: clonePlain(option.metadata ?? {}) ?? {},
      // Its own effects, applied after its choice's when it is chosen (Font of Magic: each slot level's cost and slot).
      ...(option.effects ? {effects: normalizeArray(option.effects).map(clonePlain)} : {})
    };
  });
}

function normalizeDependencies(dependencies) {
  return normalizeArray(dependencies).map(dependency => {
    if ( typeof dependency === "string" ) return {choiceId: dependency, equals: true};
    return {
      choiceId: stringOrNull(dependency.choiceId ?? dependency.id ?? dependency.choice),
      equals: clonePlain(dependency.equals ?? dependency.value ?? true),
      selected: dependency.selected ?? null
    };
  }).filter(dependency => dependency.choiceId);
}

function createChoiceRequest({
  choiceDefinition,
  actionDefinition,
  actorSystem,
  resources,
  resourceById,
  responses,
  context,
  policies
}) {
  const base = {
    id: choiceDefinition.id,
    type: choiceDefinition.type,
    label: choiceDefinition.label,
    description: choiceDefinition.description,
    required: choiceDefinition.required,
    source: clonePlain(choiceDefinition.source),
    predicate: clonePlain(choiceDefinition.predicate),
    dependsOn: clonePlain(choiceDefinition.dependsOn),
    conflictsWith: [...choiceDefinition.conflictsWith],
    min: clonePlain(choiceDefinition.min),
    max: clonePlain(choiceDefinition.max),
    ...(choiceDefinition.budget != null ? {budget: clonePlain(choiceDefinition.budget)} : {}),
    options: [],
    defaultValue: clonePlain(choiceDefinition.defaultValue),
    metadata: clonePlain(choiceDefinition.metadata),
    choiceDefinition: clonePlain(choiceDefinition.raw)
  };

  if ( choiceDefinition.type === ACTION_CHOICE_TYPES.RESOURCE ) {
    const discovery = resolvePaymentOptions({
      cost: choiceDefinition.cost ?? actionDefinitionActivationCost(actionDefinition),
      resources,
      action: actionForPayment(actionDefinition),
      policies
    });
    const options = discovery.options.map(option => createPaymentChoiceOption(option, choiceDefinition, resourceById));
    return {
      ...base,
      options,
      payment: {
        status: discovery.status,
        code: discovery.code,
        defaultOptionId: options.find(option => option.paymentOptionId === selectDefaultPaymentOption(discovery.options)?.id)?.id ?? null,
        options: options.map(option => ({
          id: option.id,
          paymentOptionId: option.paymentOptionId,
          resourceIds: option.resources.map(resource => resource.resourceId),
          label: option.label,
          metadata: clonePlain(option.metadata)
        })),
        failures: clonePlain(discovery.failures ?? [])
      },
      stateFingerprint: fingerprint({
        type: choiceDefinition.type,
        options: options.map(option => ({
          id: option.id,
          resources: option.resources.map(resource => ({
            resourceId: resource.resourceId,
            amount: resource.amount,
            capability: resource.capability
          }))
        }))
      }),
      metadata: {
        ...base.metadata,
        paymentDiscovery: {
          status: discovery.status,
          code: discovery.code
        }
      }
    };
  }

  if ( choiceDefinition.type === ACTION_CHOICE_TYPES.BOOLEAN ) {
    return {
      ...base,
      options: [
        {id: "true", label: "WILDPATH.PROMPT.Yes", value: true, source: null, metadata: {}},
        {id: "false", label: "WILDPATH.PROMPT.No", value: false, source: null, metadata: {}}
      ],
      stateFingerprint: fingerprint({type: choiceDefinition.type, options: ["true", "false"]})
    };
  }

  if ( choiceDefinition.type === ACTION_CHOICE_TYPES.DAMAGE_TYPE ) {
    const options = choiceDefinition.allowedDamageTypes.map(damageType => ({
      id: damageType,
      // Its words come from lang/en.json in the dialog (damageTypeLabel); this is the plain fallback.
      label: labelFromId(damageType),
      value: damageType,
      source: clonePlain(choiceDefinition.source),
      metadata: {}
    }));
    return {
      ...base,
      options,
      stateFingerprint: fingerprint({type: choiceDefinition.type, options: options.map(option => option.id)})
    };
  }

  if ( choiceDefinition.type === ACTION_CHOICE_TYPES.NUMBER ) {
    return {
      ...base,
      stateFingerprint: fingerprint({
        type: choiceDefinition.type,
        min: choiceDefinition.min,
        max: choiceDefinition.max
      })
    };
  }

  // `maxValue` leaves out each option valued above it; one it can't work out (no event to read) offers none, never all.
  const most = evaluateMaybeExpression(choiceDefinition.maxValue, {...context, choice: choiceDefinition, actorSystem,
    choices: Object.fromEntries(responses.entries())});
  const options = (choiceDefinition.maxValue == null) ? choiceDefinition.options
    : choiceDefinition.options.filter(option => (most != null) && !(finiteNumber(option.value) > most));
  return {
    ...base,
    options: options.map(clonePlain),
    stateFingerprint: fingerprint({
      type: choiceDefinition.type,
      options: options.map(option => option.id)
    })
  };
}

function createPaymentChoiceOption(option, choiceDefinition, resourceById) {
  const resources = (option.resources ?? []).map(payment => {
    const resource = resourceById.get(payment.resourceId);
    return {
      ...clonePlain(payment),
      label: resource?.metadata?.label ?? labelFromId(payment.resourceId),
      resourceMetadata: clonePlain(resource?.metadata ?? {})
    };
  });
  const firstResource = resources[0] ?? null;
  const selectedResourceId = firstResource?.resourceId ?? option.id;
  const inferred = inferResourceOptionMetadata({
    option,
    resources,
    choiceDefinition,
    selectedResourceId,
    resourceById
  });

  // A spell cast free (a stored spell released, Spell Mastery) says so with its level; a cantrip's free option (level 0)
  // keeps "No resource". A Ritual's says it is one (`metadata.freeCastAs`).
  const free = !resources.length && (inferred.castingLevel > 0);
  const effects = valueByResourceId(choiceDefinition.effectsByResourceId, firstResource?.resourceId);
  return {
    id: option.id,
    label: resources.length
      ? resources.map(resource => resource.label).join(" + ")
      : free ? (inferred.freeCastAs?.label ?? "WILDPATH.PROMPT.FreeAtLevel") : "WILDPATH.PROMPT.NoResource",
    ...(free ? {labelData: {level: inferred.castingLevel}} : {}),
    value: option.id,
    paymentOptionId: option.id,
    paymentPlan: clonePlain(option),
    resources,
    source: clonePlain(choiceDefinition.source),
    metadata: inferred,
    // Applied after its choice's own when it is chosen (applySelectionsToDefinition reads the selection's option).
    ...(Array.isArray(effects) ? {effects: clonePlain(effects)} : {})
  };
}

/** Foundry expands dotted keys in Document data: `{"spell-slot.2": 2}` persists as `{"spell-slot": {"2": 2}}`. */
function valueByResourceId(map, resourceId) {
  if ( !map || (typeof map !== "object") || (resourceId == null) ) return undefined;
  if ( Object.hasOwn(map, resourceId) ) return map[resourceId];
  return String(resourceId).split(".").reduce((value, key) => value?.[key], map);
}

function inferResourceOptionMetadata({resources, choiceDefinition, selectedResourceId, resourceById}) {
  const metadata = {
    ...(valueByResourceId(choiceDefinition.metadataByResourceId, selectedResourceId) ?? {})
  };
  for ( const resource of resources ) {
    const level = finiteNumber(valueByResourceId(choiceDefinition.levelByResourceId, resource.resourceId))
      ?? finiteNumber(resource.resourceMetadata?.level)
      ?? finiteNumber(resource.resourceMetadata?.castingLevel)
      ?? finiteNumber(resourceById.get(resource.resourceId)?.metadata?.level)
      ?? finiteNumber(resourceById.get(resource.resourceId)?.metadata?.castingLevel);
    if ( level != null && metadata.castingLevel == null ) metadata.castingLevel = level;
    if ( resource.resourceMetadata?.slotType && metadata.slotType == null ) metadata.slotType = resource.resourceMetadata.slotType;
  }
  // A cast that spends nothing (Spell Mastery) is at the level its choice names.
  if ( !resources.length && (metadata.castingLevel == null) && (finiteNumber(choiceDefinition.metadata?.freeCastLevel) != null) ) {
    metadata.castingLevel = finiteNumber(choiceDefinition.metadata.freeCastLevel);
    if ( choiceDefinition.metadata.freeCastAs ) metadata.freeCastAs = clonePlain(choiceDefinition.metadata.freeCastAs);
  }
  return metadata;
}

function evaluateChoiceActivation({
  choiceDefinition,
  actionDefinition,
  actorSystem,
  resources,
  responses,
  context
}) {
  for ( const dependency of choiceDefinition.dependsOn ) {
    const response = responses.get(dependency.choiceId);
    if ( dependency.selected != null ) {
      const selected = responseSelectionIsActive(response);
      if ( selected !== Boolean(dependency.selected) ) {
        return {
          active: false,
          status: "dependency-failed",
          code: ACTION_CONFIGURATION_CODES.OPTION_NOT_AVAILABLE,
          reason: `Dependency ${dependency.choiceId} was not satisfied.`
        };
      }
      continue;
    }

    if ( !valuesEqual(responseValueForDependency(response), dependency.equals) ) {
      return {
        active: false,
        status: "dependency-failed",
        code: ACTION_CONFIGURATION_CODES.OPTION_NOT_AVAILABLE,
        reason: `Dependency ${dependency.choiceId} was not satisfied.`
      };
    }
  }

  const predicate = choiceDefinition.predicate;
  if ( predicate ) {
    const result = evaluatePredicate(predicate, {
      ...context,
      action: actionDefinition,
      actionDefinition,
      actorSystem,
      resources,
      choices: Object.fromEntries(responses.entries()),
      choice: choiceDefinition
    });
    if ( !result.ok ) return {
      active: false,
      status: "predicate-failed",
      code: result.code,
      reason: result.reason
    };
  }

  return {active: true, status: "active", code: ACTION_CONFIGURATION_CODES.OK, reason: null};
}

function resolveChoiceSelection(request, rawResponse, context={}) {
  switch ( request.type ) {
    case ACTION_CHOICE_TYPES.BOOLEAN:
      return resolveBooleanSelection(request, rawResponse);
    case ACTION_CHOICE_TYPES.NUMBER:
      return resolveNumberSelection(request, rawResponse, context);
    case ACTION_CHOICE_TYPES.SELECT_MANY:
      return resolveManySelection(request, rawResponse, context);
    case ACTION_CHOICE_TYPES.RESOURCE:
      return resolveResourceSelection(request, rawResponse);
    case ACTION_CHOICE_TYPES.DAMAGE_TYPE:
      return resolveDamageTypeSelection(request, rawResponse);
    case ACTION_CHOICE_TYPES.SELECT_ONE:
    case ACTION_CHOICE_TYPES.OPTION:
    default:
      return resolveOneSelection(request, rawResponse);
  }
}

function resolveBooleanSelection(request, rawResponse) {
  const value = rawResponse?.value ?? rawResponse?.selected ?? rawResponse;
  if ( typeof value !== "boolean" ) {
    return invalidSelection(request.id, "Boolean choices require true or false.");
  }
  return okSelection(request, {
    value,
    label: value ? "WILDPATH.PROMPT.Yes" : "WILDPATH.PROMPT.No",
    active: value
  });
}

function resolveNumberSelection(request, rawResponse, {actorSystem=null, choices={}}={}) {
  const value = finiteNumber(rawResponse?.value ?? rawResponse);
  if ( value == null ) return invalidSelection(request.id, "Number choices require a finite number.");

  // Its bounds may read its creature (Healing Light: "up to your Charisma modifier") or an earlier choice
  // (`choices.<id>.metadata.castingLevel`).
  const min = evaluateMaybeExpression(request.min, {choice: request, actorSystem, choices});
  const max = evaluateMaybeExpression(request.max, {choice: request, actorSystem, choices});
  // One it can't work out (a choice listed after it, or not made) allows nothing, never anything, as `budget` does.
  const unknown = [request.min, request.max].some((bound, index) => (bound != null) && ([min, max][index] == null));
  if ( unknown ) return invalidSelection(request.id, "Choice bound cannot be worked out.");
  if ( min != null && value < min ) return invalidSelection(request.id, `Choice value is below minimum ${min}.`);
  if ( max != null && value > max ) return invalidSelection(request.id, `Choice value is above maximum ${max}.`);

  return okSelection(request, {
    value,
    label: String(value),
    active: true
  });
}

function resolveOneSelection(request, rawResponse) {
  const optionId = String(rawResponse?.optionId ?? rawResponse?.id ?? rawResponse?.value ?? rawResponse);
  const option = request.options.find(candidate => candidate.id === optionId || String(candidate.value) === optionId);
  if ( !option ) return invalidSelection(request.id, `Option is not available: ${optionId}`);
  return okSelection(request, {
    value: clonePlain(option.value),
    optionId: option.id,
    label: option.label,
    option,
    // Its option's own metadata (a fixed cast level's `castingLevel`), as a resource option's is.
    metadata: clonePlain(option.metadata ?? {}),
    active: true
  });
}

function resolveManySelection(request, rawResponse, {actorSystem=null, choices={}}={}) {
  // A bare array's `values` is Array.prototype.values, not its picks.
  const rawValues = normalizeArray(Array.isArray(rawResponse) ? rawResponse : (rawResponse?.values ?? rawResponse?.value ?? rawResponse));
  const selectedOptions = [];
  for ( const rawValue of rawValues ) {
    const optionId = String(rawValue?.optionId ?? rawValue?.id ?? rawValue?.value ?? rawValue);
    const option = request.options.find(candidate => candidate.id === optionId || String(candidate.value) === optionId);
    if ( !option ) return invalidSelection(request.id, `Option is not available: ${optionId}`);
    selectedOptions.push(option);
  }

  const min = evaluateMaybeExpression(request.min, {choice: request, actorSystem, choices});
  const max = evaluateMaybeExpression(request.max, {choice: request, actorSystem, choices});
  // A bound it can't work out (a choice listed after it, or not made) allows nothing, as a number's does.
  if ( [request.min, request.max].some((bound, index) => (bound != null) && ([min, max][index] == null)) ) {
    return invalidSelection(request.id, "Choice bound cannot be worked out.");
  }
  if ( selectedOptions.length < (min ?? 0) ) return invalidSelection(request.id, `Choice requires at least ${min} selections.`);
  const budget = evaluateMaybeExpression(request.budget, {choice: request, actorSystem, choices});
  const spent = selectedOptions.reduce((total, option) => total + (finiteNumber(option.value) ?? 0), 0);
  // One it can't work out allows nothing, never anything.
  if ( (request.budget != null) && ((budget == null) || (spent > budget)) ) return {ok: false, errors: [choiceError(
    ACTION_CONFIGURATION_CODES.EXCEEDED_CHOICE_LIMIT, request.id, `Choice allows a total of ${budget ?? 0}; ${spent} chosen.`)]};
  if ( selectedOptions.length > (max ?? Infinity) ) {
    return {
      ok: false,
      errors: [choiceError(
        ACTION_CONFIGURATION_CODES.EXCEEDED_CHOICE_LIMIT,
        request.id,
        `Choice allows at most ${max} selections.`
      )]
    };
  }

  return okSelection(request, {
    value: selectedOptions.map(option => clonePlain(option.value)),
    values: selectedOptions.map(option => clonePlain(option.value)),
    optionIds: selectedOptions.map(option => option.id),
    label: selectedOptions.map(option => option.label).join(", "),
    options: selectedOptions.map(clonePlain),
    active: selectedOptions.length > 0
  });
}

function resolveResourceSelection(request, rawResponse) {
  const requested = String(rawResponse?.paymentOptionId
    ?? rawResponse?.optionId
    ?? rawResponse?.id
    ?? rawResponse?.value
    ?? rawResponse?.resourceId
    ?? rawResponse);
  const option = request.options.find(candidate => {
    if ( candidate.id === requested || candidate.paymentOptionId === requested ) return true;
    return candidate.resources.some(resource => resource.resourceId === requested);
  });
  if ( !option ) return {
    ok: false,
    errors: [choiceError(
      ACTION_CONFIGURATION_CODES.RESOURCE_UNAVAILABLE,
      request.id,
      `Resource payment option is not available: ${requested}`
    )]
  };

  return okSelection(request, {
    value: option.id,
    optionId: option.id,
    paymentOptionId: option.paymentOptionId,
    paymentPlan: clonePlain(option.paymentPlan),
    resources: option.resources.map(clonePlain),
    label: option.label,
    option: clonePlain(option),
    metadata: clonePlain(option.metadata ?? {}),
    active: true
  });
}

function resolveDamageTypeSelection(request, rawResponse) {
  const damageType = String(rawResponse?.damageType ?? rawResponse?.value ?? rawResponse).trim();
  if ( !isValidDamageType(damageType) ) {
    return {
      ok: false,
      errors: [choiceError(
        ACTION_CONFIGURATION_CODES.INVALID_DAMAGE_TYPE,
        request.id,
        `Invalid damage type: ${damageType}`
      )]
    };
  }
  const option = request.options.find(candidate => candidate.id === damageType || candidate.value === damageType);
  if ( !option ) return invalidSelection(request.id, `Damage type is not available: ${damageType}`);
  return okSelection(request, {
    value: damageType,
    damageType,
    optionId: option.id,
    label: option.label,
    option,
    active: true
  });
}

function okSelection(request, data) {
  return {
    ok: true,
    selection: {
      id: request.id,
      type: request.type,
      source: clonePlain(request.source),
      requestFingerprint: request.stateFingerprint ?? null,
      conflictsWith: [...(request.conflictsWith ?? [])],
      choiceDefinition: clonePlain(request.choiceDefinition),
      metadata: {
        ...(request.metadata ?? {}),
        ...(data.metadata ?? {})
      },
      ...data
    }
  };
}

function invalidSelection(choiceId, reason) {
  return {
    ok: false,
    errors: [choiceError(ACTION_CONFIGURATION_CODES.INVALID_CHOICE, choiceId, reason)]
  };
}

function validateChoiceConflicts(selections) {
  const activeIds = new Set(selections.filter(selection => selection.active).map(selection => selection.id));
  const errors = [];
  for ( const selection of selections.filter(selection => selection.active) ) {
    const conflict = (selection.conflictsWith ?? []).find(choiceId => activeIds.has(choiceId));
    if ( conflict ) {
      errors.push(choiceError(
        ACTION_CONFIGURATION_CODES.CONFLICTING_SELECTIONS,
        selection.id,
        `Choice conflicts with ${conflict}.`
      ));
    }
  }
  // Two choices whose options share a `metadata.once` (cast-options.mts: the same option asked for twice).
  const taken = new Map();
  for ( const selection of selections.filter(selection => selection.active) ) {
    const once = normalizeArray(selection.option?.metadata?.once);
    const other = once.find(key => taken.has(key));
    if ( other !== undefined ) errors.push(choiceError(ACTION_CONFIGURATION_CODES.CONFLICTING_SELECTIONS, selection.id,
      `Choice conflicts with ${taken.get(other)}.`));
    for ( const key of once ) taken.set(key, selection.id);
  }
  return errors;
}

function applySelectionsToDefinition({baseDefinition, selections, context}) {
  let definition = clonePlain(baseDefinition);
  let declined = false;
  const selectionsById = new Map(selections.map(selection => [selection.id, selection]));
  const trace = [];
  const errors = [];

  for ( const selection of selections ) {
    if ( !selection.active ) continue;
    if ( selection.type === ACTION_CHOICE_TYPES.RESOURCE ) {
      appendCostRequirements(definition, requirementsFromPaymentPlan(selection.paymentPlan), {
        source: selection.source,
        choiceId: selection.id
      });
      trace.push(appliedTrace(selection, "selected-resource-payment", {
        resources: selection.paymentPlan?.resources ?? []
      }));
    }

    // A select-many choice applies each option it selected (Restoring Touch: each condition's cost and removal).
    for ( const effect of [...normalizeArray(selection.choiceDefinition?.effects), ...normalizeArray(selection.option?.effects),
      ...normalizeArray(selection.options).flatMap(option => normalizeArray(option?.effects))] ) {
      const result = applyConfigurationEffect({
        definition,
        effect,
        selection,
        selectionsById,
        context
      });
      if ( result.ok ) trace.push(...result.trace);
      else errors.push(...result.errors);
      if ( result.declined ) declined = true;
    }
  }
  if ( declined ) return {definition: declinedDefinition(definition), trace, errors};
  // Spending 0 is allowed only for something else the use does (Lay on Hands with Restoring Touch's conditions), checked
  // once every choice has applied; otherwise its Bonus Action would buy nothing.
  errors.push(...boundNumberErrors(baseDefinition, definition, selections));
  const zero = selections.find(selection => selection.active && (Number(selection.value) === 0)
    && normalizeArray(selection.choiceDefinition?.effects).some(effect => (normalizeEffectType(effect.type ?? effect.kind) === "spend-amount")
      && (effect.resourceId || normalizeArray(effect.pools).length) && (effect.collection !== "summon")));
  if ( zero && !["healing", "damage", "effects", "restores"].some(key => normalizeArray(definition[key]).length) ) {
    errors.push(choiceError(ACTION_CONFIGURATION_CODES.INVALID_CHOICE, zero.id, "Spending 0 leaves the Action nothing to do."));
  }

  return {definition, trace, errors};
}

/**
 * The effects' rules that held a number choice's lone token, checked again with the number it bound: a rule it broke (a
 * slot with no level to give, a number its rule refuses) is refused by its choice's name rather than landing dead.
 */
function boundNumberErrors(base, definition, selections) {
  const bound = selections.filter(selection => selection.active && picksNumber(selection.choiceDefinition)
    && normalizeArray(selection.choiceDefinition.effects).some(effect => normalizeEffectType(effect.type ?? effect.kind) === "bind-choice"));
  return bound.flatMap(selection => {
    const effect = normalizeArray(selection.choiceDefinition.effects).find(entry => normalizeEffectType(entry.type ?? entry.kind) === "bind-choice");
    const token = JSON.stringify(`{{${effect.token ?? selection.id}}}`);
    return normalizeArray(base.effects).flatMap(entry => normalizeArray(entry.ruleElements).flatMap((rule, index) => {
      if ( !JSON.stringify(rule).includes(token) ) return [];
      const now = normalizeArray(definition.effects).find(kept => kept?.id === entry.id)?.ruleElements?.[index];
      const reason = now ? boundRuleIssue(now) : null;
      return reason ? [choiceError(ACTION_CONFIGURATION_CODES.INVALID_CHOICE, selection.id,
        `${selection.id} gives ${entry.name ?? entry.id} a rule it can't use: ${reason}`)] : [];
    }));
  });
}

/** Why a bound rule is broken, or null: its values, its predicate, the Action its Trigger runs. A value only its creature can tell is fine. */
function boundRuleIssue(rule) {
  const {predicate, ...unconditional} = rule;
  const condition = evaluatePredicate(predicate ?? null, {});
  if ( condition.code === PREDICATE_CODES.INVALID ) return condition.reason;
  const result = evaluateRuleElement(unconditional, {});
  if ( !result.ok && ((result.code !== RULE_ELEMENT_CODES.INVALID_VALUE)
    || (result.result?.valueResult?.code === VALUE_EXPRESSION_CODES.INVALID_EXPRESSION)) ) return result.reason ?? result.code;
  // The effect's own `{{level}}` is a number once its Trigger runs (effectActionDefinition).
  const action = rule.data?.action;
  if ( !action || (typeof action !== "object") ) return null;
  const nested = validateActionDefinition(JSON.parse(JSON.stringify(action).replaceAll("\"{{level}}\"", "1")));
  return nested.ok ? null : (nested.errors?.[0]?.reason ?? nested.code);
}

function applyConfigurationEffect({definition, effect, selection, selectionsById, context}) {
  switch ( normalizeEffectType(effect.type ?? effect.kind) ) {
    case "add-cost":
      return applyAddCostEffect({definition, effect, selection});
    case "scale-damage":
      // `collection: "sourceDamage"`: the damage it deals its own source grows with the level (Overchannel's backlash).
      return applyScaleDamageEffect({definition, effect, selection, selectionsById, context,
        collection: (effect.collection === "sourceDamage") ? "sourceDamage" : "damage"});
    case "scale-healing":
      return applyScaleDamageEffect({definition, effect, selection, selectionsById, context, collection: "healing"});
    case "scale-targets":
      return applyScaleTargetsEffect({definition, effect, selection, selectionsById});
    case "spend-amount":
      return applySpendAmountEffect({definition, effect, selection, context});
    case "restore":
      return applyRestoreEffect({definition, effect, selection, selectionsById, context});
    case "replace-cost":
      return applyReplaceCostEffect({definition, effect, selection});
    case "add-effects":
      // Effects the choice adds to what the Action does (Restoring Touch: a condition it also ends).
      definition.effects = [...normalizeArray(definition.effects), ...normalizeArray(effect.effects).map(clonePlain)];
      return {ok: true, trace: [appliedTrace(selection, "add-effects", {count: normalizeArray(effect.effects).length})], errors: []};
    case "add-to-effect":
      return applyAddToEffectEffect({definition, effect, selection});
    case "weapon-mastery": {
      // Another mastery property for this attack: the rider of the mastery it had comes off, the chosen one's goes on
      // (helpers/weapon-mastery.mts), and `attack.mastery` names it for its follow-ups (Topple, Graze).
      const by = definition.attack?.masteryBy ?? null;
      const own = masteryRider(definition.attack?.mastery, by);
      const chosen = masteryRider(effect.mastery, by);
      const dropped = new Set(normalizeArray(own.effects).map(entry => entry.id));
      definition.attack = {...(definition.attack ?? {}), mastery: effect.mastery};
      definition.effects = [...normalizeArray(definition.effects).filter(entry => !dropped.has(entry?.id)),
        ...normalizeArray(chosen.effects)];
      // shortcut: an Action's own push equal to the Push mastery's is taken for the mastery's; upgrade when one is written.
      if ( own.push && (JSON.stringify(definition.push) === JSON.stringify(own.push)) ) delete definition.push;
      if ( chosen.push && !definition.push ) definition.push = chosen.push;
      return {ok: true, trace: [appliedTrace(selection, "weapon-mastery", {mastery: effect.mastery})], errors: []};
    }
    case "set-range":
      definition.range = clonePlain(effect.range);
      return {ok: true, trace: [appliedTrace(selection, "set-range", {range: effect.range})], errors: []};
    case "set-check":
      // The check its choice decides (Escape: the chosen hold's skill and DC).
      definition.check = clonePlain(effect.check);
      // A hold escaped without a check names what it ends here (endEffectsWhenEscaped).
      if ( effect.metadata ) definition.metadata = {...definition.metadata, ...clonePlain(effect.metadata)};
      return {ok: true, trace: [appliedTrace(selection, "set-check", {check: effect.check})], errors: []};
    case "add-tags":
      // Tags the use carries once chosen, which action.completed and turn records read (a Metamagic option's).
      definition.tags = [...new Set([...normalizeArray(definition.tags), ...normalizeArray(effect.tags).map(String)])];
      return {ok: true, trace: [appliedTrace(selection, "add-tags", {tags: effect.tags})], errors: []};
    case "scale-duration":
      return applyScaleDurationEffect({definition, effect, selection});
    case "set-duration":
      return applySetDurationEffect({definition, effect, selection, selectionsById});
    case "scale-area":
      return applyScaleAreaEffect({definition, effect, selection, selectionsById});
    case "scale-push":
      return applyScalePushEffect({definition, effect, selection, selectionsById});
    case "replace-damage-type":
      return applyReplaceDamageTypeEffect({definition, effect, selection, selectionsById});
    case "keepEffect":
    case "keep-effect":
      return applyKeepEffectEffect({definition, effect, selection});
    case "bindChoice":
    case "bind-choice":
      return applyBindChoiceEffect({definition, effect, selection});
    case "decline":
      return applyDeclineEffect({definition, effect, selection});
    case "remove-components":
      return applyRemoveComponentsEffect({definition, effect, selection});
    case "empower-damage":
      // Empowered Spell: how many of its damage dice below average are rolled again (the damage roll stage).
      definition.metadata = {...(definition.metadata ?? {}), empowered: Math.max(1, Math.trunc(finiteNumber(effect.count) ?? 1))};
      return {ok: true, trace: [appliedTrace(selection, "empower-damage", {count: definition.metadata.empowered})], errors: []};
    case "maximize-damage":
      // Overchannel: its damage dice deal their maximum, unrolled (the damage roll stage).
      definition.metadata = {...(definition.metadata ?? {}), maximized: true};
      return {ok: true, trace: [appliedTrace(selection, "maximize-damage", {})], errors: []};
    case "add-source-damage":
      // Damage the Action also deals its own source (Overchannel's backlash), rolled after its damage.
      definition.sourceDamage = [...normalizeArray(definition.sourceDamage), ...normalizeArray(effect.damage).map(clonePlain)];
      return {ok: true, trace: [appliedTrace(selection, "add-source-damage", {count: normalizeArray(effect.damage).length})], errors: []};
    case "add-damage":
    case "add-healing": {
      // Parts the choice adds to the Action's damage or healing (a held die added to a spell: cast-options.mts). A damage
      // part naming no type takes its first part's as configured so far (a chosen or transmuted type, applied before it).
      const collection = (normalizeEffectType(effect.type) === "add-damage") ? "damage" : "healing";
      const firstType = normalizeArray(definition.damage)[0]?.damageType ?? "untyped";
      definition[collection] = [...normalizeArray(definition[collection]), ...normalizeArray(effect[collection]).map(part => ((collection === "damage")
        && !part?.damageType) ? {...clonePlain(part), damageType: firstType, metadata: {...part?.metadata, followsAttackType: true}} : clonePlain(part))];
      return {ok: true, trace: [appliedTrace(selection, normalizeEffectType(effect.type), {count: normalizeArray(effect[collection]).length})], errors: []};
    }
    case "require-level": {
      // Only at a level from `min` to `max` of its level choice (Overchannel: a slot of level 1 to 5).
      const level = scalingLevel(effect, selection, selectionsById) ?? 0;
      return ((level >= (finiteNumber(effect.min) ?? 0)) && (level <= (finiteNumber(effect.max) ?? Infinity)))
        ? {ok: true, trace: [appliedTrace(selection, "require-level", {level})], errors: []}
        : {ok: false, trace: [], errors: [choiceError(ACTION_CONFIGURATION_CODES.INVALID_CHOICE, selection.id, `Not at level ${level}.`)]};
    }
    case "set-save":
      // Heightened (`heightened: true`), Careful (`careful: <count>`): its save's resolution asks who.
      if ( !definition.save || !effect.key ) return {ok: true, trace: [appliedTrace(selection, "set-save", {skipped: true})], errors: []};
      definition.save = {...definition.save, [effect.key]: clonePlain(effect.value ?? true)};
      return {ok: true, trace: [appliedTrace(selection, "set-save", {key: effect.key})], errors: []};
    default:
      return {ok: true, trace: [appliedTrace(selection, "ignored-unknown-effect", {effectType: effect.type ?? effect.kind ?? null})], errors: []};
  }
}

function normalizeEffectType(type) {
  switch ( String(type ?? "").trim() ) {
    case "addCost":
    case "add-cost":
    case "cost":
      return "add-cost";
    case "scaleDamage":
    case "scale-damage":
      return "scale-damage";
    case "scaleHealing":
    case "scale-healing":
      return "scale-healing";
    case "scaleTargets":
    case "scale-targets":
      return "scale-targets";
    case "scaleArea":
    case "scale-area":
      return "scale-area";
    case "scalePush":
    case "scale-push":
      return "scale-push";
    case "spendAmount":
    case "spend-amount":
      return "spend-amount";
    case "replaceDamageType":
    case "setDamageType":
    case "replace-damage-type":
    case "set-damage-type":
      return "replace-damage-type";
    case "bindChoice":
    case "bind-choice":
      return "bind-choice";
    default:
      return String(type ?? "");
  }
}

/**
 * Of the effects `effectIds` lists, only the chosen option's are applied; the others are dropped. `keep` maps each
 * option's value to its effects (Blindness/Deafness: one condition each); without it the value is an effect id.
 * Hex: one ability's disadvantage out of six.
 */
/**
 * An area that grows with the level chosen (2024 Fog Cloud: "the radius of the fog increases by 20 feet for each spell
 * slot level above 1"): `{type: "scaleArea", levelChoiceId, baseLevel, perLevel}` adds `perLevel` feet to its size.
 */
function applyScaleAreaEffect({definition, effect, selection, selectionsById}) {
  const level = scalingLevel(effect, selection, selectionsById);
  const added = Math.max((level ?? 0) - (finiteNumber(effect.baseLevel) ?? 0), 0) * (finiteNumber(effect.perLevel) ?? 0);
  if ( !(added > 0) || !definition.area?.size ) return {ok: true, trace: [appliedTrace(selection, "area-scaling-noop", {level})], errors: []};
  definition.area = {...definition.area, size: {...definition.area.size, value: (finiteNumber(definition.area.size.value) ?? 0) + added}};
  return {ok: true, trace: [appliedTrace(selection, "scaled-area", {added})], errors: []};
}

/** A push or pull that grows with the level or the charges chosen: `{type: "scalePush", levelChoiceId, baseLevel, perLevel}` adds `perLevel` feet each. */
function applyScalePushEffect({definition, effect, selection, selectionsById}) {
  const level = scalingLevel(effect, selection, selectionsById);
  const added = Math.max((level ?? 0) - (finiteNumber(effect.baseLevel) ?? 0), 0) * (finiteNumber(effect.perLevel) ?? 0);
  if ( !(added > 0) || !definition.push?.distance ) return {ok: true, trace: [appliedTrace(selection, "push-scaling-noop", {level})], errors: []};
  definition.push = {...definition.push, distance: Number(definition.push.distance) + added};
  return {ok: true, trace: [appliedTrace(selection, "scaled-push", {added})], errors: []};
}

/**
 * A choice's value written into the Action's effects wherever `{{<choice id>}}` stands: a chosen weapon's id into its
 * rules' predicates (Magic Weapon's `weapon:{{weapon}}`), a slot choice's casting level where the token stands alone
 * (a number: `{type: "constant", value: "{{spell-slot}}"}`). A token alone in a list takes a select-many's picks as
 * its members (`["{{creature-types}}"]` is `["fiend", "undead"]`). It reaches the effects deep (a granted Action's
 * too), how many areas it places, the lasting area's persistence (its bars, each trigger's Action, what it leaves), a summon's carried area and the
 * Actions it uses (`uses`), and a reaction's `rider`.
 */
function applyBindChoiceEffect({definition, effect, selection}) {
  const token = `{{${effect.token ?? selection.id}}}`;
  const value = finiteNumber(selection.metadata?.castingLevel) ?? selection.value;
  // Alone in a rule, a number choice's pick is a number (an option's value is stored as text), but text in a comparison.
  const number = picksNumber(selection.choiceDefinition) ? finiteNumber(value) : null;
  const bind = (entry, rules=false) => ((typeof entry === "string") ? ((entry === token) ? ((rules ? number : null) ?? value)
    : entry.replaceAll(token, String(value)))
    : Array.isArray(entry) ? entry.flatMap(inner => (((inner === token) && Array.isArray(value)) ? value : [bind(inner, rules)]))
      : (entry && (typeof entry === "object")) ? Object.fromEntries(Object.entries(entry).map(([key, inner]) =>
        [key, bind(inner, (rules || (key === "ruleElements")) && !["equals", "oneOf", "tagsAny", "tagsAll", "notTagsAny"].includes(key))])) : entry);
  definition.effects = bind(normalizeArray(definition.effects));
  if ( definition.area?.count != null ) definition.area.count = bind(definition.area.count);
  if ( definition.area?.persistence ) definition.area.persistence = bind(definition.area.persistence);
  if ( definition.summon?.area?.persistence ) definition.summon.area.persistence = bind(definition.summon.area.persistence);
  // The Actions it uses (`action: "{{weapon}}"`: True Strike's chosen attack) and what it changes in them.
  if ( definition.uses ) definition.uses = bind(normalizeArray(definition.uses));
  // What it changes in the Action it answers (`rider.rerollDamage.count`: as many dice as charges spent).
  if ( definition.rider ) definition.rider = bind(definition.rider);
  return {ok: true, trace: [appliedTrace(selection, "bind-choice", {token, value})], errors: []};
}

/**
 * Not using it after all ("you can": Persistent Rage when initiative is rolled): with its choice's `value` (by default
 * "decline") selected, the Action does nothing and costs nothing. Its definition is cut down to DECLINED_KEEPS once
 * every choice has applied (applySelectionsToDefinition), so a part added later, or by another choice, is dropped too.
 */
function applyDeclineEffect({effect, selection}) {
  const declined = String(selection.value ?? "") === String(effect.value ?? "decline");
  return {ok: true, trace: [appliedTrace(selection, "decline", {declined})], errors: [], declined};
}

/**
 * What a declined Action keeps: who and what it is, whom it is aimed at (its area's shape, so area targeting stays
 * valid and placeable, without the `persistence` that would leave a lasting area) and its choices. Every part that does
 * something (an attack, save, check, damage, transform, summon, push, teleport, a lasting area, `ends`...) is left out, a
 * new one too.
 * shortcut: keeping `targetChoice` keeps its pick asked after "Not now" (the targets the runtime prepared need it to be
 * narrowed to one); upgrade by skipping the pick of an Action that does nothing.
 */
const DECLINED_KEEPS = Object.freeze(["schemaVersion", "id", "slug", "label", "category", "tags", "source", "origin",
  "targeting", "targetChoice", "range", "area", "configuration", "metadata"]);

/** Whether a resolved configuration declined its Action (a `decline` choice picked, its trace says): it did nothing. */
export const configurationDeclined = configuration => normalizeArray(configuration?.trace)
  .some(entry => (entry?.status === "decline") && (entry.data?.declined === true));

function declinedDefinition(definition) {
  const kept = Object.fromEntries(DECLINED_KEEPS.filter(key => key in definition).map(key => [key, definition[key]]));
  if ( kept.area ) {
    const {persistence: _lasting, ...area} = kept.area;
    kept.area = area;
  }
  return {...kept, costs: {allOf: []}};
}

export function applyKeepEffectEffect({definition, effect, selection}) {
  const listed = new Set(normalizeArray(effect.effectIds));
  const kept = new Set(normalizeArray(effect.keep?.[selection.value] ?? String(selection.value ?? "")));
  const stays = entry => !listed.has(entry?.id) || kept.has(entry.id);
  definition.effects = normalizeArray(definition.effects).filter(stays);
  // Its ids may name damage components too (a drawn ray's 12d6 fire).
  definition.damage = normalizeArray(definition.damage).filter(stays);
  // ...its healing, and its save by the save's own `id`, as a draw's parts are (withDrawnParts).
  definition.healing = normalizeArray(definition.healing).filter(stays);
  if ( definition.save && !stays(definition.save) ) definition.save = null;
  // ...and a lasting area's triggers by their own `id`, and their Actions' effects and damage (a held zone's chosen effect).
  for ( const persistence of configuredAreaPersistences(definition) ) {
    persistence.triggers = persistence.triggers.filter(stays);
    for ( const action of persistence.triggers.map(trigger => trigger?.action).filter(Boolean) ) {
      if ( action.effects ) action.effects = normalizeArray(action.effects).filter(stays);
      if ( action.damage ) action.damage = normalizeArray(action.damage).filter(stays);
      if ( action.healing ) action.healing = normalizeArray(action.healing).filter(stays);
      if ( action.save && !stays(action.save) ) action.save = null;
    }
  }
  return {ok: true, trace: [appliedTrace(selection, "keep-effect", {kept: [...kept]})], errors: []};
}

function applyAddCostEffect({definition, effect, selection}) {
  const requirements = activationCostRequirements(effect.cost ?? effect.paymentCost ?? effect.activationCost);
  appendCostRequirements(definition, requirements, {
    source: selection.source,
    choiceId: selection.id
  });
  return {
    ok: true,
    trace: [appliedTrace(selection, "added-cost", {requirements})],
    errors: []
  };
}

/**
 * A number chosen when used is spent from a pool and is the amount (2024 Lay on Hands: "restore a number of Hit Points
 * equal to the points spent"): `{type: "spendAmount", resourceId, componentIds, collection: "healing"}`. Each listed
 * healing (or damage) component becomes that many, times `per`; spending more than the pool holds fails at payment.
 * With `faces` it is that many dice instead (2024 Staff of Striking: "1d6 Force damage per charge spent"). With
 * `collection: "summon"` it is how many creatures come, spent from the pool if it names one (Pipes of the Sewers:
 * "one Swarm of Rats with each expended charge"; a Horn of Valhalla's spirits, chosen without a cost).
 */
function applySpendAmountEffect({definition, effect, selection, context}) {
  const amount = Math.trunc(finiteNumber(selection.value) ?? 0);
  const pools = normalizeArray(effect.pools).filter(pool => pool?.resourceId);
  const paid = effect.resourceId || pools.length;
  // Ward dice spent against damage (Bastion of Law's): that many dice of `faces` rolled off it (`rider.reduceDamage`), and
  // none spent rolls none.
  if ( effect.collection === "reduceDamage" ) {
    // One die size from one pool: a rider's reduction rolls a single dice term, and free dice would be unlimited.
    const faces = finiteNumber(effect.faces);
    if ( pools.length || !effect.resourceId || !(faces > 0) ) return {ok: false, trace: [], errors: [choiceError(
      ACTION_CONFIGURATION_CODES.INVALID_CONFIGURATION, selection.id, "Dice off the damage need one resourceId and faces, not pools.")]};
    const {reduceDamage, ...rider} = definition.rider ?? {};
    definition.rider = (amount > 0) ? {...rider, reduceDamage: {...(reduceDamage ?? {}),
      dice: {type: "dice", number: amount, faces}}} : rider;
    if ( amount > 0 ) appendCostRequirements(definition,
      activationCostRequirements({allOf: [{capability: effect.resourceId, amount}]}), {source: selection.source, choiceId: selection.id});
    return {ok: true, trace: [appliedTrace(selection, (amount > 0) ? "spent-amount" : "spend-amount-noop", {amount})], errors: []};
  }
  if ( (effect.collection === "summon") && (amount > 0) && definition.summon ) definition.summon = {...definition.summon, count: amount};
  // None spent is none of it (Lay on Hands used only for Restoring Touch's conditions).
  if ( (amount === 0) && paid && (effect.collection !== "summon") ) {
    const collection = effect.collection === "damage" ? "damage" : "healing";
    const ids = new Set(effect.componentIds ?? []);
    definition[collection] = (definition[collection] ?? []).filter(component => ids.size && !ids.has(component.id));
  }
  if ( !(amount > 0) || !paid ) return {ok: true, trace: [appliedTrace(selection, "spend-amount-noop", {amount})], errors: []};
  if ( pools.length ) return applySpendPoolsEffect({definition, effect, selection, context, amount, pools});
  appendCostRequirements(definition, activationCostRequirements({allOf: [{capability: effect.resourceId, amount}]}), {
    source: selection.source, choiceId: selection.id});
  if ( effect.collection === "summon" ) return {ok: true, trace: [appliedTrace(selection, "spent-amount", {amount, value: amount})], errors: []};
  const value = amount * (finiteNumber(effect.per) ?? 1);
  const faces = finiteNumber(effect.faces);
  if ( faces ) spendIntoComponents(definition, effect, [{type: "dice", number: value, faces}], amount);
  else spendIntoComponents(definition, effect, null, amount, {type: "constant", value});
  return {ok: true, trace: [appliedTrace(selection, "spent-amount", {amount, value})], errors: []};
}

/**
 * Writes what `spend-amount` spent into its listed components (`componentIds`, every one when empty, of `collection`).
 * Spent `dice` (one term per size): a lone placeholder is replaced whole, an `add` keeps its flat terms (a spellcasting
 * modifier), and `hitDie: true | {minimum}` stamps `metadata.hitDie = {count, minimum?}` for the roll to read. Without
 * dice the component is `constant` whole.
 */
function spendIntoComponents(definition, effect, dice, amount, constant=null) {
  const collection = effect.collection === "damage" ? "damage" : "healing";
  const ids = new Set(effect.componentIds ?? []);
  const marker = (dice && effect.hitDie) ? {hitDie: {count: amount,
    ...((finiteNumber(effect.hitDie?.minimum) != null) ? {minimum: finiteNumber(effect.hitDie.minimum)} : {})}} : null;
  const spentExpression = expression => (!dice ? constant : ((expression?.type === "add")
    ? {...expression, terms: [...dice, ...normalizeArray(expression.terms).filter(term => term?.type !== "dice")]}
    : ((dice.length === 1) ? dice[0] : {type: "add", terms: dice})));
  definition[collection] = (definition[collection] ?? []).map(component => ((!ids.size || ids.has(component.id))
    ? {...component, expression: spentExpression(component.expression),
      ...(marker ? {metadata: {...(component.metadata ?? {}), ...marker}} : {})} : component));
}

/**
 * `spend-amount` paid from several pools in their order, each pool's die its own size (Hit Point Dice of mixed sizes):
 * `pools: [{resourceId, faces}]`, used in place of `resourceId` and `faces`. Each pool gives what it holds until the
 * amount is met; too few in all (or no creature known, which payment refuses anyway) is refused here. Each listed component
 * becomes the spent dice, one term per size, as spendIntoComponents writes them; without `hitDie` the pools are a plain
 * cost (a feat paying necrotic dice with Hit Point Dice).
 */
function applySpendPoolsEffect({definition, effect, selection, context, amount, pools}) {
  const held = new Map(normalizeArray(context?.actorSystem?.pools).map(pool => [pool.id, Number(pool.value) || 0]));
  let left = amount;
  const spent = [];
  for ( const pool of pools ) {
    const take = Math.min(left, held.get(pool.resourceId) ?? 0);
    if ( take > 0 ) spent.push({...pool, count: take});
    left -= take;
  }
  if ( left > 0 ) return {ok: false, trace: [], errors: [choiceError(ACTION_CONFIGURATION_CODES.RESOURCE_UNAVAILABLE, selection.id,
    `Only ${amount - left} of ${amount} can be spent from ${pools.map(pool => pool.resourceId).join(", ")}.`)]};
  appendCostRequirements(definition, activationCostRequirements({allOf: spent.map(pool => ({capability: pool.resourceId, amount: pool.count}))}), {
    source: selection.source, choiceId: selection.id});
  const trace = [appliedTrace(selection, "spent-amount", {amount, pools: spent.map(pool => [pool.resourceId, pool.count])})];
  if ( effect.collection === "summon" ) return {ok: true, trace, errors: []};
  spendIntoComponents(definition, effect, spent.map(pool => ({type: "dice", number: pool.count, faces: finiteNumber(pool.faces) ?? 0})), amount);
  return {ok: true, trace, errors: []};
}

/**
 * A pool of its creature the Action refills when used (`restores`): `{type: "restore", resourceId, amount?}`, its amount
 * by default the level its choice selected (Font of Magic: a spent slot's level in Sorcery Points). Refused when its
 * creature lacks the pool or it is full (Font of Magic: a slot level it has none of).
 */
function applyRestoreEffect({definition, effect, selection, selectionsById, context}) {
  const amount = Math.trunc(finiteNumber(effect.amount) ?? scalingLevel(effect, selection, selectionsById) ?? 1);
  const pool = (context?.actorSystem?.pools ?? []).find(entry => entry.id === effect.resourceId);
  if ( context?.actorSystem && (!pool || ((Number(pool.value) || 0) >= (Number(pool.max) || 0))) ) return {ok: false, trace: [],
    errors: [choiceError(ACTION_CONFIGURATION_CODES.RESOURCE_UNAVAILABLE, selection.id, `${effect.resourceId} is missing or full.`)]};
  definition.restores = [...(definition.restores ?? []), {resourceId: effect.resourceId, amount}];
  return {ok: true, trace: [appliedTrace(selection, "restore", {resourceId: effect.resourceId, amount})], errors: []};
}

/**
 * Rules, and statuses, a choice adds to one of the Action's own custom effects, by its slug or id: `{type: "add-to-effect",
 * effect: "raging", ruleElements?, statuses?}`. They last exactly as long as that effect, ending with it however it ends
 * (Rage of the Wilds' Bear Resistances and Wolf aura, chosen as Rage starts, and its `rage-eagle` status).
 */
function applyAddToEffectEffect({definition, effect, selection}) {
  const index = normalizeArray(definition.effects).findIndex(entry => (entry?.type === "effect")
    && [entry.slug, entry.id].includes(effect.effect));
  if ( index < 0 ) return {ok: false, trace: [], errors: [choiceError(ACTION_CONFIGURATION_CODES.INVALID_CONFIGURATION, selection.id,
    `The Action has no effect ${effect.effect} to add to.`)]};
  const target = definition.effects[index];
  definition.effects = definition.effects.map((entry, at) => ((at !== index) ? entry : {...target,
    ruleElements: [...normalizeArray(target.ruleElements), ...normalizeArray(effect.ruleElements).map(clonePlain)],
    ...(normalizeArray(effect.statuses).length ? {statuses: [...new Set([...normalizeArray(target.statuses), ...normalizeArray(effect.statuses)])]} : {})}));
  return {ok: true, trace: [appliedTrace(selection, "add-to-effect", {effect: effect.effect})], errors: []};
}

/** One activation cost paid as another (Quickened Spell: its Action as a Bonus Action): `{type: "replace-cost", from, to}`. */
function applyReplaceCostEffect({definition, effect, selection}) {
  Object.assign(definition, withReplacedCosts(definition, effect));
  return {ok: true, trace: [appliedTrace(selection, "replace-cost", {from: effect.from, to: effect.to})], errors: []};
}

/**
 * `definition` with its costs replaced (replacedCosts). An Action that stands in for an attack (`replacesAttack`), its Action
 * paid as something else, stands in for none: it neither draws on the extra attacks' pool nor fills it.
 */
export function withReplacedCosts(definition, swap) {
  const {costs, restores} = definition;
  const pools = new Set(((swap.from === "action") && (definition.attack?.statistic !== "weapon")) ? normalizeArray(restores).map(entry => entry?.resourceId) : []);
  const branches = normalizeArray(costs?.anyOf);
  const own = branches.filter(branch => !branch.some(cost => pools.has(cost?.capability)));
  if ( !own.length || (own.length === branches.length) ) return {...definition, costs: replacedCosts(costs, swap)};
  const drawn = new Set(branches.flat().map(cost => cost?.capability).filter(capability => pools.has(capability)));
  return {...definition, costs: replacedCosts((own.length === 1) ? {allOf: own[0]} : {anyOf: own}, swap),
    restores: normalizeArray(restores).filter(entry => !drawn.has(entry?.resourceId))};
}

/** `costs` with each `from` capability paid as `to` (a reaction Trigger's `replaceCost` too: War Caster's spell). */
function replacedCosts(costs, {from, to}) {
  const swap = branch => branch.map(cost => ((cost?.capability === from) ? {...cost, capability: to} : cost));
  return costs?.anyOf ? {anyOf: costs.anyOf.map(swap)} : {allOf: swap(costs?.allOf ?? [])};
}

/** Its effects and its caster's concentration last `factor` times as long (Extended Spell): `{type: "scale-duration", factor}`. */
function applyScaleDurationEffect({definition, effect, selection}) {
  const factor = finiteNumber(effect.factor) ?? 1;
  // Extended Spell: no longer than `maxSeconds` (24 hours).
  const cap = finiteNumber(effect.maxSeconds);
  const seconds = {seconds: 1, second: 1, rounds: 6, round: 6, turns: 6, minutes: 60, minute: 60, hours: 3600, hour: 3600, days: 86400, day: 86400};
  const scaled = duration => {
    // shortcut: a ValueExpression duration (worked out as it lands) is left as it is; upgrade by multiplying the expression.
    if ( !(finiteNumber(duration?.value) > 0) ) return duration;
    const longer = {...duration, value: duration.value * factor};
    const unit = seconds[String(longer.units ?? "")];
    return (cap && unit && ((longer.value * unit) > cap)) ? {...duration, value: cap / unit} : longer;
  };
  definition.effects = normalizeArray(definition.effects).map(entry => (entry?.duration ? {...entry, duration: scaled(entry.duration)} : entry));
  if ( definition.concentration?.duration ) definition.concentration = {...definition.concentration, duration: scaled(definition.concentration.duration)};
  // And Advantage on the Concentration saves it calls for (the caster's concentration marker carries it).
  if ( effect.concentrationAdvantage && definition.concentration ) definition.concentration = {...definition.concentration, advantage: true};
  // A marker its caster holds by that concentration (Detect Thoughts', Control Weather's) carries it in place of one.
  if ( effect.concentrationAdvantage ) definition.effects = definition.effects.map(entry => ((entry?.concentration && (entry.appliesTo === "source"))
    ? {...entry, ruleElements: [...normalizeArray(entry.ruleElements), {schemaVersion: 1, id: "extended-concentration", type: "RollMode",
      data: {domains: ["concentration"], mode: "advantage"}}]} : entry));
  return {ok: true, trace: [appliedTrace(selection, "scale-duration", {factor, cap})], errors: []};
}

/**
 * What it sustains lasts `duration` instead, and with `concentration: false` needs no Concentration (Dragon Companion:
 * "you can modify it so that it doesn't require Concentration. If you do so, the spell's duration becomes 1 minute"):
 * `{type: "set-duration", duration: {value, units}, concentration?: false}`, on its effects that last, its summon
 * (`rounds`), its lasting area (whole rounds), its form and its own concentration.
 * With `rows` (`[{level, duration?, concentration?, endless?}]`), by the level `levelChoiceId` names: the row of the highest
 * level it reaches, or none (2024 Hex: "a spell slot of level 2 (up to 4 hours), 3-4 (up to 8 hours), or 5+ (24 hours)").
 * `endless`: it lasts until it is ended (Bestow Curse at level 9).
 */
function applySetDurationEffect({definition, effect, selection, selectionsById}) {
  const level = effect.rows ? (scalingLevel(effect, selection, selectionsById) ?? 0) : null;
  const row = effect.rows ? normalizeArray(effect.rows).filter(entry => entry.level <= level).sort((a, b) => b.level - a.level)[0] : effect;
  if ( !row ) return {ok: true, trace: [appliedTrace(selection, "set-duration-noop", {level})], errors: []};
  const duration = isPlainObject(row.duration) ? clonePlain(row.duration) : null;
  withDuration(definition, duration, {concentration: row.concentration});
  if ( row.endless ) {
    definition.effects = normalizeArray(definition.effects).map(({duration: _duration, ...entry}) => entry);
    if ( definition.summon ) delete definition.summon.rounds;
  }
  return {ok: true, trace: [appliedTrace(selection, "set-duration", {duration, concentration: row.concentration !== false})], errors: []};
}

/**
 * `definition` (changed in place, and returned) lasting `duration` (`{value, units}`; a ValueExpression value reaches its
 * effects and form only) on its effects that last, its summon, its lasting area, its form and its own concentration; with
 * `concentration: false` none of it is concentrated on. The `set-duration` cast option's, and an item's or a stat block's
 * cast of a spell for another length than the spell's (the converter's castSpell).
 */
export function withDuration(definition, duration, {concentration}={}) {
  const rounds = Math.ceil(durationSeconds(duration) / 6) || null;
  const free = concentration === false ? {concentration: false} : {};
  // Its length replaces theirs; the rest of their duration (its `expiry`) stays.
  const lasting = entry => (duration ? {duration: {...entry.duration, ...clonePlain(duration)}} : {});
  if ( definition.effects ) definition.effects = normalizeArray(definition.effects).map(entry => ((entry?.duration || entry?.concentration)
    ? {...entry, ...lasting(entry), ...free} : entry));
  if ( definition.summon ) definition.summon = {...definition.summon, ...(rounds ? {rounds} : {}), ...free};
  if ( definition.transform ) definition.transform = {...definition.transform, ...lasting(definition.transform), ...free};
  if ( definition.area?.persistence ) definition.area = {...definition.area, persistence: {...definition.area.persistence,
    ...(rounds ? {duration: {value: rounds, unit: "round"}} : {}), ...free}};
  if ( free.concentration === false ) delete definition.concentration;
  // A rolled length is not its caster's marker's (an ActiveEffect duration is a number).
  else if ( Number.isFinite(duration?.value) && definition.concentration ) definition.concentration = {...definition.concentration, duration: clonePlain(duration)};
  return definition;
}

/** Its tags without their Verbal, Somatic and Material components (remove-components); `component:none` when none is left. */
export function withoutComponents(tags, components=["verbal", "somatic", "material"]) {
  const plain = new Set(normalizeArray(components).map(component => `component:${component}`));
  const kept = normalizeArray(tags).filter(tag => !plain.has(tag));
  return kept.some(tag => String(tag).startsWith("component:")) ? kept : [...kept, "component:none"];
}

/**
 * Subtle Spell: cast without its Verbal, Somatic or Material components; a Material one with a cost (or consumed) stays.
 * Without any it is `component:none`, which Counterspell can't answer.
 */
function applyRemoveComponentsEffect({definition, effect, selection}) {
  // Only those `components` when it lists some (Tome of the Stilled Tongue: Verbal and Somatic).
  definition.tags = withoutComponents(definition.tags, effect.components ?? undefined);
  return {ok: true, trace: [appliedTrace(selection, "remove-components", {})], errors: []};
}

/** The casting level a scaling effect reads: its own, or the level its choice (a spell slot) selected. */
function scalingLevel(effect, selection, selectionsById) {
  const levelChoiceId = effect.levelChoiceId ?? effect.choiceId ?? effect.fromChoice ?? selection.id;
  return finiteNumber(effect.selectedLevel ?? effect.level)
    ?? finiteNumber(selectionsById.get(levelChoiceId)?.metadata?.castingLevel)
    ?? finiteNumber(selectionsById.get(levelChoiceId)?.value);
}

/** A spell that targets more creatures per slot level above its own (2024 Hold Person, Scorching Ray's rays). */
function applyScaleTargetsEffect({definition, effect, selection, selectionsById}) {
  const selectedLevel = scalingLevel(effect, selection, selectionsById);
  const baseLevel = finiteNumber(effect.baseLevel ?? effect.minimumLevel ?? effect.fromLevel) ?? 0;
  const added = Math.max((selectedLevel ?? baseLevel) - baseLevel, 0) * (finiteNumber(effect.perLevel) ?? 1);
  if ( !added || !definition.targeting ) {
    return {ok: true, trace: [appliedTrace(selection, "target-scaling-noop", {selectedLevel, baseLevel})], errors: []};
  }
  // A spell its user casts on itself reaching others (Etherealness: "up to three willing creatures (including yourself)"):
  // its user is one of those added, chosen like the rest, all within the effect's `range` and, with `notHostile`, willing.
  const self = definition.targeting.type === "self";
  const before = self ? 0 : (finiteNumber(definition.targeting.count) ?? 1);
  // 2024: "you can target one additional creature" for each level above: up to that many, as few as before.
  const refinementPolicy = definition.targeting.refinementPolicy ?? {};
  definition.targeting = {...definition.targeting, type: ["single", "self"].includes(definition.targeting.type) ? "multiple" : definition.targeting.type,
    count: before + added, refinementPolicy: {...refinementPolicy, minSelections: refinementPolicy.minSelections ?? (self ? 1 : before)},
    ...(effect.notHostile === true ? {notHostile: true} : {})};
  if ( effect.range ) definition.range = clonePlain(effect.range);
  return {ok: true, trace: [appliedTrace(selection, "scaled-targets", {before, after: before + added, selectedLevel, baseLevel})], errors: []};
}

function applyScaleDamageEffect({definition, effect, selection, selectionsById, context, collection="damage"}) {
  const selectedLevel = scalingLevel(effect, selection, selectionsById);
  if ( selectedLevel == null ) return {
    ok: false,
    trace: [],
    errors: [choiceError(
      ACTION_CONFIGURATION_CODES.INVALID_CONFIGURATION,
      selection.id,
      "Damage scaling requires a selected numeric level."
    )]
  };

  const baseLevel = finiteNumber(effect.baseLevel ?? effect.minimumLevel ?? effect.fromLevel) ?? 0;
  const levels = Math.max(selectedLevel - baseLevel, 0);
  const dice = effect.dice ?? effect.perLevel?.dice ?? effect.increment?.dice ?? {};
  // A count worked out for its creature (Overchannel: one more d12 a level for each earlier use, `resource-current`).
  const counted = dice.number ?? dice.count ?? effect.number ?? effect.count;
  const diceNumber = ((counted && (typeof counted === "object")) ? evaluateValueExpression(counted, context ?? {}).value
    : finiteNumber(counted)) ?? 0;
  const diceFaces = finiteNumber(dice.faces ?? dice.sides ?? effect.faces ?? effect.sides);
  const addedDice = {
    type: "dice",
    number: Math.max(levels * diceNumber, 0),
    faces: diceFaces
  };
  // A flat amount per level (Heal's "increases by 10 for each spell slot level above 6"), with dice or alone.
  const addedBonus = levels * (finiteNumber(effect.bonus) ?? 0);
  const diced = (addedDice.number > 0) && Boolean(addedDice.faces);
  if ( levels <= 0 || (!diced && !addedBonus) ) {
    return {
      ok: true,
      trace: [appliedTrace(selection, "damage-scaling-noop", {selectedLevel, baseLevel})],
      errors: []
    };
  }

  const matches = configuredComponents(definition, collection, effect);
  const trace = [];
  for ( const component of matches ) {
    const before = clonePlain(component.expression);
    const grown = diced ? addDiceToExpression(component.expression, addedDice) : clonePlain(component.expression);
    component.expression = addedBonus ? addConstantToExpression(grown, addedBonus) : grown;
    component.metadata = {
      ...(component.metadata ?? {}),
      configurationChanges: [
        ...normalizeArray(component.metadata?.configurationChanges),
        {
          type: collection === "healing" ? "scale-healing" : "scale-damage",
          choiceId: selection.id,
          source: clonePlain(selection.source),
          before,
          after: clonePlain(component.expression),
          selectedLevel,
          baseLevel,
          addedDice,
          ...(addedBonus ? {addedBonus} : {})
        }
      ]
    };
    trace.push(appliedTrace(selection, collection === "healing" ? "scaled-healing" : "scaled-damage", {
      componentId: component.id,
      before,
      after: component.expression,
      selectedLevel,
      baseLevel
    }));
  }

  return {ok: true, trace, errors: []};
}

function applyReplaceDamageTypeEffect({definition, effect, selection, selectionsById}) {
  const choiceId = effect.damageTypeChoiceId ?? effect.choiceId ?? effect.fromChoice ?? selection.id;
  // A fixed type (Transmuted Spell's option), else the type its choice selected.
  const damageType = effect.damageType ?? selectionsById.get(choiceId)?.damageType
    ?? selectionsById.get(choiceId)?.value;
  if ( !isValidDamageType(damageType) ) return {
    ok: false,
    trace: [],
    errors: [choiceError(
      ACTION_CONFIGURATION_CODES.INVALID_DAMAGE_TYPE,
      selection.id,
      `Invalid damage type: ${damageType}`
    )]
  };

  const matches = configuredComponents(definition, "damage", effect);
  const trace = [];
  for ( const component of matches ) {
    const before = component.damageType;
    component.damageType = damageType;
    component.metadata = {
      ...(component.metadata ?? {}),
      configurationChanges: [
        ...normalizeArray(component.metadata?.configurationChanges),
        {
          type: "replace-damage-type",
          choiceId: selection.id,
          source: clonePlain(selection.source),
          before,
          after: damageType
        }
      ]
    };
    trace.push(appliedTrace(selection, "replaced-damage-type", {
      componentId: component.id,
      before,
      after: damageType
    }));
  }

  return {ok: true, trace, errors: []};
}

/**
 * The `collection` components a configuration effect reaches: the Action's own and those it deals later, a lasting area's
 * repeat (Moonbeam's turn-end damage, Spirit Guardians' chosen type, a summon's carried area: Flaming Sphere's, what an
 * opened section leaves: Wall of Ice's Frigid Air, what its spent budget leaves: `budget.leaves`, a GM card entry's:
 * `gmPrompt`) and a failed repeated save's (`repeatDamage`: Phantasmal Killer), so the slot's dice and a chosen type
 * reach them as they reach the cast.
 */
function configuredComponents(definition, collection, effect) {
  return [...matchingDamageComponents(definition[collection] ?? [], effect),
    ...[...configuredAreaPersistences(definition).flatMap(persistence => persistence.triggers), ...(definition.gmPrompt ?? [])]
      .flatMap(trigger => matchingDamageComponents(trigger?.action?.[collection] ?? [], effect)),
    ...((collection === "damage") ? (definition.effects ?? []).flatMap(entry => matchingDamageComponents(entry?.repeatDamage ?? [], effect)) : []),
    // What it adds to an Action it uses (`uses[].with.damage`): a slot's dice and a chosen type reach it too.
    ...((collection === "damage") ? (definition.uses ?? []).flatMap(use => matchingDamageComponents(use?.with?.damage ?? [], effect)) : []),
    // What it adds to the Action it answers (`rider.damage`).
    ...((collection === "damage") ? matchingDamageComponents(normalizeArray(definition.rider?.damage), effect) : [])];
}

function matchingDamageComponents(components, effect) {
  const ids = normalizeStrings(effect.componentIds ?? effect.components ?? effect.componentId ?? effect.selector?.componentIds);
  const tags = normalizeStrings(effect.tags ?? effect.selector?.tags);
  if ( !ids.length && !tags.length ) return components;
  return components.filter(component => {
    if ( ids.length && ids.includes(component.id) ) return true;
    return tags.length && tags.some(tag => (component.tags ?? []).includes(tag));
  });
}

function addDiceToExpression(expression, addedDice) {
  const addition = {
    type: "dice",
    number: addedDice.number,
    faces: addedDice.faces
  };
  if ( !expression ) return addition;
  if ( expression.type === "dice" ) {
    const faces = finiteNumber(expression.faces ?? expression.sides);
    if ( faces === addedDice.faces ) {
      // A count worked out when it runs (an area's ticks) keeps its expression and gains the dice as a term.
      const counted = expression.number ?? expression.count;
      return {
        ...clonePlain(expression),
        number: (counted && (typeof counted === "object")) ? {type: "add", terms: [clonePlain(counted), addedDice.number]}
          : (finiteNumber(counted) ?? 1) + addedDice.number,
        faces
      };
    }
  }
  return {
    type: "add",
    terms: [clonePlain(expression), addition]
  };
}

/** `expression` plus a flat `value`: folded into a constant (Heal's 70 becomes 90), else added as a term. */
function addConstantToExpression(expression, value) {
  if ( !expression ) return {type: "constant", value};
  if ( (expression.type === "constant") && (finiteNumber(expression.value) != null) ) return {...clonePlain(expression), value: finiteNumber(expression.value) + value};
  return {type: "add", terms: [clonePlain(expression), {type: "constant", value}]};
}

function requirementsFromPaymentPlan(paymentPlan) {
  return (paymentPlan?.resources ?? []).map(payment => ({
    type: "resource",
    capability: payment.capability ?? payment.resourceId,
    amount: payment.amount,
    unit: payment.unit ?? null,
    source: clonePlain(payment.source ?? null),
    metadata: {
      resourceId: payment.resourceId,
      mode: payment.mode,
      alternativeFor: payment.alternativeFor ?? null,
      policy: payment.policy ?? null
    }
  }));
}

function appendCostRequirements(definition, requirements, metadata={}) {
  const prepared = requirements.map(requirement => ({
    ...clonePlain(requirement),
    metadata: {
      ...(requirement.metadata ?? {}),
      ...(metadata.choiceId ? {configurationChoiceId: metadata.choiceId} : {}),
      ...(metadata.source ? {configurationSource: clonePlain(metadata.source)} : {})
    }
  })).filter(requirement => requirement.capability && requirement.amount > 0);
  if ( !prepared.length ) return;

  if ( definition.costs?.anyOf ) {
    definition.costs = {
      anyOf: definition.costs.anyOf.map(branch => [...branch.map(clonePlain), ...prepared.map(clonePlain)])
    };
    return;
  }

  definition.costs = {
    allOf: [
      ...(definition.costs?.allOf ?? []).map(clonePlain),
      ...prepared.map(clonePlain)
    ]
  };
}

function activationCostRequirements(cost) {
  const normalized = normalizeActivationCost(cost ?? {allOf: []});
  if ( normalized.anyOf ) return normalized.anyOf[0] ?? [];
  return normalized.allOf ?? [];
}

function resolveConfiguredPayment({definition, resources, policies, selectedPlan=null}) {
  const discovery = resolvePaymentOptions({
    cost: actionDefinitionActivationCost(definition),
    resources,
    action: actionForPayment(definition),
    policies
  });
  if ( discovery.status !== "available" ) return {
    ok: false,
    code: ACTION_CONFIGURATION_CODES.RESOURCE_UNAVAILABLE,
    reason: discovery.code,
    discovery,
    selectedPaymentPlan: null
  };

  const selectedPaymentPlan = selectedPlan
    ? findMatchingPaymentOption(discovery.options, selectedPlan)
    : selectDefaultPaymentOption(discovery.options);
  if ( !selectedPaymentPlan ) return {
    ok: false,
    code: ACTION_CONFIGURATION_CODES.STALE_CONFIGURATION_STATE,
    reason: "Previously selected payment option is no longer available.",
    discovery,
    selectedPaymentPlan: null
  };

  return {
    ok: true,
    code: ACTION_CONFIGURATION_CODES.OK,
    discovery,
    selectedPaymentOptionId: selectedPaymentPlan.id,
    selectedPaymentPlan
  };
}

/** Whether a payment plan spends a spell slot (a Pact Magic slot too). */
export const spendsSpellSlot = plan => (plan?.resources ?? []).some(entry => String(entry?.resourceId ?? "").includes("spell-slot."));

/** The level of the spell slot a resolved configuration spends, or null: a cast paid with an item's charges, or free, has a `castingLevel` but no slot. */
export const spentSlotLevel = configuration => (spendsSpellSlot(configuration?.selectedPaymentPlan) ? configuration.castingLevel ?? null : null);

function createResolvedConfiguration({baseDefinition, effectiveDefinition, discovery, selections, applied, payment}) {
  const selectedPayments = selections
    .filter(selection => selection.type === ACTION_CHOICE_TYPES.RESOURCE)
    .map(selection => clonePlain(selection.paymentPlan));
  const castingLevel = firstDefined(selections.map(selection => finiteNumber(selection.metadata?.castingLevel)));
  const selectedDamageTypes = Object.fromEntries(selections
    .filter(selection => selection.type === ACTION_CHOICE_TYPES.DAMAGE_TYPE)
    .map(selection => [selection.id, selection.damageType]));

  return {
    id: `configuration:${effectiveDefinition.id}`,
    actionDefinitionId: effectiveDefinition.id,
    schemaVersion: 1,
    baseDefinition: clonePlain(baseDefinition),
    effectiveDefinition: clonePlain(effectiveDefinition),
    choices: selections.map(summarizeSelection),
    selectedPayments,
    selectedPaymentPlan: clonePlain(payment.selectedPaymentPlan),
    selectedPaymentOptionId: payment.selectedPaymentOptionId ?? null,
    castingLevel: castingLevel ?? null,
    optionSelections: selections
      .filter(selection => ![ACTION_CHOICE_TYPES.RESOURCE, ACTION_CHOICE_TYPES.DAMAGE_TYPE].includes(selection.type))
      .map(summarizeSelection),
    selectedDamageTypes,
    effectiveActionModes: selections
      .filter(selection => selection.metadata?.actionMode)
      .map(selection => selection.metadata.actionMode),
    appliedConfigurationSources: selections
      .filter(selection => selection.active)
      .map(selection => ({
        choiceId: selection.id,
        source: clonePlain(selection.source),
        label: selection.label ?? null
      })),
    payment: {
      discovery: clonePlain(payment.discovery),
      selectedPaymentOptionId: payment.selectedPaymentOptionId ?? null,
      selectedPaymentPlan: clonePlain(payment.selectedPaymentPlan)
    },
    trace: [...discovery.traces, ...applied.trace],
    metadata: {}
  };
}

function summarizeSelection(selection) {
  return {
    id: selection.id,
    type: selection.type,
    value: clonePlain(selection.value),
    values: clonePlain(selection.values ?? null),
    optionId: selection.optionId ?? null,
    label: selection.label ?? null,
    source: clonePlain(selection.source),
    metadata: clonePlain(selection.metadata ?? {})
  };
}

function createPreviewFromConfiguration(configuration) {
  const base = configuration.baseDefinition;
  const effective = configuration.effectiveDefinition;
  const deltas = createConfigurationDeltas(base, effective);

  return {
    actionDefinitionId: effective.id,
    configurationId: configuration.id,
    selectedOptions: configuration.choices,
    costs: {
      base: summarizeCost(base.costs),
      effective: summarizeCost(effective.costs),
      payment: summarizePayment(configuration.payment)
    },
    actionEconomyPayments: configuration.selectedPaymentPlan?.resources?.map(clonePlain) ?? [],
    damage: {
      components: effective.damage.map(component => previewDamageComponent(component, findById(base.damage, component.id))),
      changed: deltas.some(delta => delta.type.startsWith("damage-"))
    },
    damageExpressions: effective.damage.map(component => ({
      componentId: component.id,
      expression: clonePlain(component.expression),
      formula: formatValueExpression(component.expression),
      before: formatValueExpression(findById(base.damage, component.id)?.expression)
    })),
    damageTypes: effective.damage.map(component => ({
      componentId: component.id,
      damageType: component.damageType,
      before: findById(base.damage, component.id)?.damageType ?? null
    })),
    healing: {
      components: effective.healing.map(component => ({
        id: component.id,
        healingType: component.healingType,
        expression: clonePlain(component.expression),
        formula: formatValueExpression(component.expression),
        // A share of the damage dealt (Vampiric Touch's half) has no number before the roll; its reader says so in words.
        amount: clonePlain(component.amount ?? null)
      }))
    },
    range: clonePlain(effective.range),
    reach: effective.range?.type === "reach" ? clonePlain(effective.range.distance ?? effective.range) : null,
    area: clonePlain(effective.area),
    targetCount: clonePlain(effective.targeting?.count ?? null),
    save: clonePlain(effective.save),
    check: clonePlain(effective.check),
    duration: clonePlain(effective.duration),
    effects: clonePlain(effective.effects),
    conditions: effective.effects.filter(effect => effect.type === "condition").map(clonePlain),
    resourceConsequences: configuration.selectedPaymentPlan?.resources?.map(payment => ({
      type: "resource-spend",
      resourceId: payment.resourceId,
      capability: payment.capability,
      amount: payment.amount,
      mode: payment.mode,
      policy: payment.policy ?? null
    })) ?? [],
    deltas,
    trace: clonePlain(configuration.trace),
    metadata: clonePlain(configuration.metadata ?? {})
  };
}

function previewDamageComponent(component, before=null) {
  return {
    id: component.id,
    damageType: component.damageType,
    expression: clonePlain(component.expression),
    formula: formatValueExpression(component.expression),
    provenance: component.provenance,
    before: before ? {
      damageType: before.damageType,
      expression: clonePlain(before.expression),
      formula: formatValueExpression(before.expression)
    } : null,
    source: clonePlain(component.source),
    metadata: clonePlain(component.metadata ?? {})
  };
}

function createConfigurationDeltas(base, effective) {
  const deltas = [];
  for ( const component of effective.damage ) {
    const before = findById(base.damage, component.id);
    if ( !before ) continue;
    if ( !valuesEqual(before.expression, component.expression) ) {
      deltas.push({
        type: "damage-expression",
        componentId: component.id,
        before: {
          expression: clonePlain(before.expression),
          formula: formatValueExpression(before.expression)
        },
        after: {
          expression: clonePlain(component.expression),
          formula: formatValueExpression(component.expression)
        },
        source: lastConfigurationChangeSource(component, "scale-damage")
      });
    }
    if ( before.damageType !== component.damageType ) {
      deltas.push({
        type: "damage-type",
        componentId: component.id,
        before: before.damageType,
        after: component.damageType,
        source: lastConfigurationChangeSource(component, "replace-damage-type")
      });
    }
  }

  const baseCosts = costRequirementSummaries(base.costs);
  const effectiveCosts = costRequirementSummaries(effective.costs);
  for ( const cost of effectiveCosts ) {
    if ( !baseCosts.some(baseCost => valuesEqual(baseCost, cost)) ) {
      deltas.push({
        type: "cost-added",
        before: null,
        after: clonePlain(cost),
        source: cost.metadata?.configurationSource ?? null
      });
    }
  }

  return deltas;
}

function lastConfigurationChangeSource(component, type) {
  const changes = normalizeArray(component.metadata?.configurationChanges)
    .filter(change => change.type === type);
  return clonePlain(changes.at(-1)?.source ?? null);
}

function summarizeCost(cost) {
  const normalized = normalizeActivationCost(cost ?? {allOf: []});
  const branches = normalized.anyOf ?? [normalized.allOf ?? []];
  return {
    branches: branches.map(branch => branch.map(requirement => ({
      capability: requirement.capability,
      amount: requirement.amount,
      unit: requirement.unit ?? null
    }))),
    isFree: branches.every(branch => branch.length === 0)
  };
}

function summarizePayment(payment) {
  return {
    status: payment.discovery.status,
    code: payment.discovery.code,
    selectedPaymentOptionId: payment.selectedPaymentOptionId,
    selectedPaymentPlan: clonePlain(payment.selectedPaymentPlan),
    options: payment.discovery.options.map(option => ({
      id: option.id,
      resources: option.resources.map(resource => ({
        resourceId: resource.resourceId,
        capability: resource.capability,
        amount: resource.amount,
        mode: resource.mode,
        policy: resource.policy ?? null
      }))
    })),
    failures: clonePlain(payment.discovery.failures ?? [])
  };
}

function costRequirementSummaries(cost) {
  const normalized = normalizeActivationCost(cost ?? {allOf: []});
  const branches = normalized.anyOf ?? [normalized.allOf ?? []];
  return branches.flatMap(branch => branch.map(requirement => clonePlain(requirement)));
}

function findMatchingPaymentOption(options, selectedPlan) {
  return options.find(option => paymentPlansMatch(option, selectedPlan)) ?? null;
}

function paymentPlansMatch(left, right) {
  return valuesEqual(
    paymentResourcesSignature(left?.resources ?? []),
    paymentResourcesSignature(right?.resources ?? [])
  );
}

/** What a payment is made of, in a fixed order, to compare two payments. */
export function paymentResourcesSignature(resources) {
  return resources.map(resource => ({
    resourceId: resource.resourceId,
    capability: resource.capability,
    amount: resource.amount,
    unit: resource.unit ?? null,
    mode: resource.mode ?? null,
    alternativeFor: resource.alternativeFor ?? null,
    policy: resource.policy ?? null
  })).sort((a, b) => `${a.resourceId}:${a.capability}`.localeCompare(`${b.resourceId}:${b.capability}`));
}

function actionForPayment(definition) {
  return {
    id: definition.id,
    slug: definition.slug,
    type: definition.category,
    name: definition.label,
    // The tags a Forbid tests it by (`id:common:dash`, `attack`), which a limited extra Action's predicate reads too.
    tags: actionTags(definition),
    metadata: {
      actionDefinitionId: definition.id,
      ...(definition.metadata ?? {})
    }
  };
}

function configurationFailure({code, discovery, errors}) {
  return {
    ok: false,
    code,
    requests: discovery.requests,
    configuration: null,
    preview: null,
    errors,
    traces: discovery.traces ?? [],
    resources: discovery.resources ?? []
  };
}

function appliedTrace(selection, status, data={}) {
  return {
    choiceId: selection.id,
    status,
    source: clonePlain(selection.source),
    data: clonePlain(data)
  };
}

function choiceError(code, choiceId, reason) {
  return {code, choiceId, reason};
}

function normalizeResourceState({actorSystem, resources}) {
  return (resources ? normalizeArray(resources) : economyResourcesFromActorResources(actorSystem ?? {}))
    .map(resource => clonePlain(resource));
}

function normalizeChoiceResponses(responses) {
  const map = new Map();
  if ( responses instanceof Map ) {
    for ( const [id, value] of responses.entries() ) map.set(String(id), clonePlain(value));
    return map;
  }
  if ( Array.isArray(responses) ) {
    for ( const response of responses ) {
      const id = response?.choiceId ?? response?.id;
      if ( id != null ) map.set(String(id), clonePlain(response));
    }
    return map;
  }
  if ( responses && typeof responses === "object" ) {
    for ( const [id, value] of Object.entries(responses) ) map.set(String(id), clonePlain(value));
  }
  return map;
}

function responseValueForDependency(response) {
  if ( response == null ) return undefined;
  if ( isPlainObject(response) ) {
    if ( response.value !== undefined ) return response.value;
    if ( response.selected !== undefined ) return response.selected;
    if ( response.optionId !== undefined ) return response.optionId;
    if ( response.id !== undefined ) return response.id;
  }
  return response;
}

function responseSelectionIsActive(response) {
  const value = responseValueForDependency(response);
  if ( Array.isArray(value) ) return value.length > 0;
  return Boolean(value);
}

function evaluateMaybeExpression(value, context) {
  if ( value == null ) return null;
  if ( typeof value === "number" ) return Number.isFinite(value) ? value : null;
  if ( typeof value === "object" ) {
    const result = evaluateValueExpressionSafe(value, context);
    return result.ok ? result.value : null;
  }
  const number = finiteNumber(value);
  return number == null ? null : number;
}

function evaluateValueExpressionSafe(expression, context) {
  return evaluateValueExpression(expression, context);
}

function findById(entries, id) {
  return (entries ?? []).find(entry => entry.id === id) ?? null;
}

function isValidDamageType(value) {
  return typeof value === "string" && DAMAGE_TYPE_PATTERN.test(value);
}

function formatValueExpression(expression) {
  if ( expression == null ) return null;
  if ( typeof expression === "number" ) return String(expression);
  switch ( expression.type ) {
    case "constant":
      return String(expression.value);
    case "dice": {
      const number = finiteNumber(expression.number ?? expression.count ?? 1) ?? 1;
      const faces = finiteNumber(expression.faces ?? expression.sides) ?? 0;
      const bonus = expression.bonus ? formatValueExpression(expression.bonus) : null;
      return bonus && bonus !== "0" ? `${number}d${faces}+${bonus}` : `${number}d${faces}`;
    }
    case "add":
      return formatTerms(expression.terms, " + ");
    case "subtract":
      return formatTerms(expression.terms, " - ");
    case "multiply":
      return formatTerms(expression.terms, " * ");
    case "context":
      return `@${expression.path}`;
    default:
      // Not a formula it can write (a floor, a table): null, so a reader shows its own text, never a bare type name.
      return null;
  }
}

/** Every term written, or null: a sum missing a term it cannot write would show a smaller formula than it rolls. */
function formatTerms(terms, separator) {
  const parts = normalizeArray(terms).map(formatValueExpression);
  return parts.length && parts.every(part => part != null) ? parts.join(separator) : null;
}

function fingerprint(value) {
  return JSON.stringify(stablePlain(value));
}

function stablePlain(value) {
  if ( Array.isArray(value) ) return value.map(stablePlain);
  if ( !isPlainObject(value) ) return value;
  return Object.fromEntries(Object.keys(value).sort().map(key => [key, stablePlain(value[key])]));
}

function valuesEqual(a, b) {
  return JSON.stringify(stablePlain(a)) === JSON.stringify(stablePlain(b));
}

function firstDefined(values) {
  return values.find(value => value != null);
}

function normalizeArray(value) {
  if ( value == null ) return [];
  if ( Array.isArray(value) ) return value;
  if ( value instanceof Set ) return [...value];
  if ( typeof value[Symbol.iterator] === "function" && typeof value !== "string" ) return [...value];
  return [value];
}

function normalizeStrings(value) {
  return [...new Set(normalizeArray(value).filter(entry => entry != null && entry !== "").map(String))];
}

function stringOrNull(value) {
  if ( value == null ) return null;
  const string = String(value).trim();
  return string ? string : null;
}

function stringOrDefault(value, fallback) {
  return stringOrNull(value) ?? fallback;
}

function finiteNumber(value) {
  if ( value == null || value === "" ) return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function labelFromId(id) {
  return String(id ?? "unknown")
    .split(/[.\-_]/)
    .filter(Boolean)
    .map(part => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

function clonePlain(value) {
  if ( value == null ) return value;
  return JSON.parse(JSON.stringify(value));
}

function isPlainObject(value) {
  return (typeof value === "object") && value !== null && !Array.isArray(value);
}
