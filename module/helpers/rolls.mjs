export const ROLL_SCHEMA_VERSION = 1;

export const ROLL_TYPES = Object.freeze({
  ATTACK: "attack",
  SAVING_THROW: "saving-throw",
  ABILITY_CHECK: "ability-check",
  SKILL_CHECK: "skill-check",
  DAMAGE: "damage",
  HEALING: "healing",
  INITIATIVE: "initiative",
  CONCENTRATION: "concentration",
  DEATH_SAVE: "death-save",
  CUSTOM: "custom"
});

export const ROLL_MODES = Object.freeze({
  NORMAL: "normal",
  ADVANTAGE: "advantage",
  DISADVANTAGE: "disadvantage"
});

export const ROLL_VISIBILITY = Object.freeze({
  SYSTEM: "system",
  PUBLIC: "public",
  PRIVATE: "private",
  SELF: "self",
  GM_ONLY: "gm-only",
  BLIND: "blind"
});

export const ROLL_AUTHORITY = Object.freeze({
  SOURCE_CONTROLLER: "source-controller",
  TARGET_CONTROLLER: "target-controller",
  GM: "gm",
  AUTOMATIC: "automatic",
  SPECIFIC: "specific"
});

export const ROLL_INPUT_MODES = Object.freeze({
  NATURAL: "natural",
  TOTAL: "total",
  STRUCTURED: "structured"
});

export const ROLL_PROVENANCE_TYPES = Object.freeze({
  FOUNDRY_DIGITAL: "foundry-digital",
  MANUAL: "manual",
  PHYSICAL: "physical",
  FAKE: "fake",
  IMPORTED: "imported",
  UNKNOWN: "unknown"
});

export const ROLL_PROVIDER_OUTCOMES = Object.freeze({
  RESULT: "result",
  PENDING: "pending",
  FAILURE: "failure",
  CANCELLED: "cancelled"
});

export const ROLL_CODES = Object.freeze({
  OK: "OK",
  NO_PROVIDER_AVAILABLE: "NO_PROVIDER_AVAILABLE",
  MANUAL_INPUT_REQUIRED: "MANUAL_INPUT_REQUIRED",
  INVALID_MANUAL_RESULT: "INVALID_MANUAL_RESULT",
  REQUEST_MISMATCH: "REQUEST_MISMATCH",
  STALE_ROLL_RESULT: "STALE_ROLL_RESULT",
  PROVIDER_FAILURE: "PROVIDER_FAILURE",
  ROLL_CANCELLED: "ROLL_CANCELLED",
  UNSUPPORTED_ROLL_TYPE: "UNSUPPORTED_ROLL_TYPE",
  INVALID_ROLL_DEFINITION: "INVALID_ROLL_DEFINITION",
  INVALID_ROLL_RESULT: "INVALID_ROLL_RESULT",
  NON_SERIALIZABLE_ROLL_DATA: "NON_SERIALIZABLE_ROLL_DATA"
});

const D20_ROLL_TYPES = new Set([
  ROLL_TYPES.ATTACK,
  ROLL_TYPES.SAVING_THROW,
  ROLL_TYPES.ABILITY_CHECK,
  ROLL_TYPES.SKILL_CHECK,
  ROLL_TYPES.INITIATIVE,
  ROLL_TYPES.CONCENTRATION,
  ROLL_TYPES.DEATH_SAVE
]);

let nextRollRequestSequence = 1;

/* -------------------------------------------- */

export function createRollRequest(options={}) {
  const request = normalizeRollRequest(options);
  const validation = validateRollRequest(request);
  if ( !validation.ok ) {
    throw new TypeError(validation.reason ?? `Invalid RollRequest: ${validation.code}`);
  }
  return request;
}

/* -------------------------------------------- */

export function createD20RollRequest({
  type=ROLL_TYPES.ABILITY_CHECK,
  modifier=0,
  modifierTotal=null,
  rollMode=ROLL_MODES.NORMAL,
  formula=null,
  definition={},
  expected={},
  metadata={},
  ...options
}={}) {
  const totalModifier = finiteNumber(modifierTotal ?? modifier) ?? 0;
  const normalizedMode = normalizeRollMode(rollMode);
  return createRollRequest({
    ...options,
    type,
    formula,
    rollMode: normalizedMode,
    definition: {
      ...(clonePlainData(definition, "definition") ?? {}),
      dice: normalizeRollDiceTerms(definition.dice ?? [{id: "d20", number: 1, faces: 20, purpose: "d20"}]),
      modifierTotal: totalModifier
    },
    modifiers: normalizeRollModifiers(options.modifiers ?? [{id: "modifier", value: totalModifier}]),
    expected: {
      primaryDieFaces: 20,
      requireNatural: true,
      manualInputMode: ROLL_INPUT_MODES.NATURAL,
      validateTotalFromNatural: true,
      modifierTotal: totalModifier,
      ...(clonePlainData(expected, "expected") ?? {})
    },
    metadata: {
      ...(clonePlainData(metadata, "metadata") ?? {}),
      d20: true
    }
  });
}

/* -------------------------------------------- */

export function createDamageRollRequest({
  type=ROLL_TYPES.DAMAGE,
  components=[],
  formula=null,
  definition={},
  expected={},
  metadata={},
  ...options
}={}) {
  const componentDice = normalizeArray(components)
    .flatMap((component, index) => diceTermsFromDamageComponent(component, index));
  return createRollRequest({
    ...options,
    type,
    formula,
    definition: {
      ...(clonePlainData(definition, "definition") ?? {}),
      components: clonePlainData(components, "components") ?? [],
      dice: normalizeRollDiceTerms(definition.dice ?? componentDice),
      modifierTotal: finiteNumber(definition.modifierTotal ?? definition.bonus) ?? 0
    },
    expected: {
      manualInputMode: ROLL_INPUT_MODES.TOTAL,
      requireNatural: false,
      ...(clonePlainData(expected, "expected") ?? {})
    },
    metadata: clonePlainData(metadata, "metadata") ?? {}
  });
}

/* -------------------------------------------- */

export function createConcentrationRollRequest({
  checkRequest,
  resolutionId=null,
  modifier=0,
  ...options
}={}) {
  return createD20RollRequest({
    ...options,
    id: options.id ?? checkRequest?.id,
    resolutionId: resolutionId ?? options.resolutionId ?? null,
    type: ROLL_TYPES.CONCENTRATION,
    modifier,
    dc: {value: checkRequest?.dc, slug: checkRequest?.saveKey ?? "concentration", ability: checkRequest?.ability ?? null},
    source: checkRequest?.actorRef ?? checkRequest?.sourceRef ?? null,
    target: checkRequest?.target ?? checkRequest?.targetRef ?? null,
    authority: options.authority ?? {kind: ROLL_AUTHORITY.TARGET_CONTROLLER},
    metadata: {
      ...(clonePlainData(options.metadata ?? {}, "metadata") ?? {}),
      checkRequest: clonePlainData(checkRequest ?? null, "checkRequest"),
      checkRequestId: checkRequest?.id ?? null,
      saveKey: checkRequest?.saveKey ?? "concentration",
      ability: checkRequest?.ability ?? "con"
    }
  });
}

/* -------------------------------------------- */

export function validateRollRequest(request) {
  const serializableIssue = findNonPlainData(request, "rollRequest");
  if ( serializableIssue ) {
    return validationFailure(ROLL_CODES.NON_SERIALIZABLE_ROLL_DATA, serializableIssue.reason, serializableIssue.path);
  }

  const data = normalizeRollRequest(request, {skipSerializableClone: true});
  if ( data.schemaVersion !== ROLL_SCHEMA_VERSION ) {
    return validationFailure(ROLL_CODES.INVALID_ROLL_DEFINITION, "RollRequest schemaVersion must be 1.", "schemaVersion");
  }
  if ( !data.id ) return validationFailure(ROLL_CODES.INVALID_ROLL_DEFINITION, "RollRequest requires a stable id.", "id");
  if ( !data.type ) return validationFailure(ROLL_CODES.UNSUPPORTED_ROLL_TYPE, "RollRequest requires a semantic type.", "type");

  for ( const [index, die] of data.definition.dice.entries() ) {
    if ( die.number < 0 || die.faces <= 0 ) {
      return validationFailure(ROLL_CODES.INVALID_ROLL_DEFINITION, "RollRequest dice require non-negative count and positive faces.", `definition.dice.${index}`);
    }
  }

  const formula = rollFormulaForRequest(data);
  if ( !formula.ok && !data.definition.dice.length && !data.formula ) {
    return validationFailure(formula.code, formula.reason, "formula");
  }

  return {
    ok: true,
    code: ROLL_CODES.OK,
    reason: null,
    path: null,
    request: data
  };
}

/* -------------------------------------------- */

export function createRollResult(options={}) {
  const result = normalizeRollResult(options);
  const validation = validateRollResult(result, {request: options.request ?? null});
  if ( !validation.ok ) {
    throw new TypeError(validation.reason ?? `Invalid RollResult: ${validation.code}`);
  }
  return result;
}

/* -------------------------------------------- */

export function normalizeRollResponseValue(value, {request=null, provider=null, completedRequestIds=[]}={}) {
  const rollResult = normalizeRollResult({
    ...(isPlainObject(value) ? value : {total: value}),
    request,
    provider: provider ?? value?.provider ?? null
  });
  const validation = validateRollResult(rollResult, {request, completedRequestIds});
  if ( !validation.ok ) return {
    ok: false,
    code: validation.code,
    reason: validation.reason,
    validation,
    result: rollResult
  };
  return {
    ok: true,
    code: ROLL_CODES.OK,
    result: rollResult,
    validation
  };
}

/* -------------------------------------------- */

export function validateRollResult(result, {
  request=null,
  completedRequestIds=[]
}={}) {
  const serializableIssue = findNonPlainData(result, "rollResult");
  if ( serializableIssue ) {
    return validationFailure(ROLL_CODES.NON_SERIALIZABLE_ROLL_DATA, serializableIssue.reason, serializableIssue.path);
  }

  const data = normalizeRollResult(result, {skipSerializableClone: true});
  const requestData = request ? normalizeRollRequest(request) : null;
  if ( data.schemaVersion !== ROLL_SCHEMA_VERSION ) {
    return validationFailure(ROLL_CODES.INVALID_ROLL_RESULT, "RollResult schemaVersion must be 1.", "schemaVersion");
  }
  if ( !data.requestId ) return validationFailure(ROLL_CODES.REQUEST_MISMATCH, "RollResult requires a request id.", "requestId");
  if ( completedRequestIds.map(String).includes(data.requestId) ) {
    return validationFailure(ROLL_CODES.STALE_ROLL_RESULT, "RollResult request has already been completed.", "requestId");
  }
  if ( requestData ) {
    if ( data.requestId !== requestData.id ) {
      return validationFailure(ROLL_CODES.REQUEST_MISMATCH, "RollResult request id does not match the RollRequest.", "requestId");
    }
    if ( requestData.resolutionId && data.resolutionId !== requestData.resolutionId ) {
      return validationFailure(ROLL_CODES.REQUEST_MISMATCH, "RollResult resolution id does not match the RollRequest.", "resolutionId");
    }
    if ( data.type !== requestData.type ) {
      return validationFailure(ROLL_CODES.REQUEST_MISMATCH, "RollResult semantic type does not match the RollRequest.", "type");
    }
  }

  if ( data.total == null ) {
    return validationFailure(ROLL_CODES.INVALID_ROLL_RESULT, "RollResult total is required.", "total");
  }

  const expectedFaces = finiteNumber(requestData?.expected?.primaryDieFaces);
  const requiresNatural = requestData?.expected?.requireNatural === true
    || (expectedFaces === 20 && D20_ROLL_TYPES.has(data.type));
  if ( requiresNatural && data.natural == null ) {
    return validationFailure(ROLL_CODES.INVALID_MANUAL_RESULT, "RollResult requires an unmodified natural die result.", "natural");
  }
  if ( data.natural != null ) {
    const faces = expectedFaces ?? primaryDieFaces(data.dice) ?? 20;
    if ( !isIntegerInRange(data.natural, 1, faces) ) {
      return validationFailure(ROLL_CODES.INVALID_MANUAL_RESULT, `Natural die result must be between 1 and ${faces}.`, "natural");
    }
  }

  for ( const [dieIndex, die] of data.dice.entries() ) {
    for ( const [resultIndex, entry] of die.results.entries() ) {
      if ( entry.result != null && !isIntegerInRange(entry.result, 1, die.faces) ) {
        return validationFailure(ROLL_CODES.INVALID_ROLL_RESULT, `Die result must be between 1 and ${die.faces}.`, `dice.${dieIndex}.results.${resultIndex}.result`);
      }
    }
  }

  // A total the requested dice cannot produce is never accepted, whoever rolled it (digital, physical or forged).
  // A total-mode request (damage, healing) is fully described by its formula; a d20 request only when its
  // modifier is known (validateTotalFromNatural), since the roller may add one the authority cannot see.
  const formulaComplete = requestData && ((requestData.expected?.manualInputMode === ROLL_INPUT_MODES.TOTAL)
    || (requestData.expected?.validateTotalFromNatural !== false));
  const bounds = formulaComplete ? rollBounds(requestData) : null;
  if ( bounds && ((data.total < bounds.min) || (data.total > bounds.max)) ) {
    return validationFailure(ROLL_CODES.INVALID_ROLL_RESULT,
      `RollResult total must be between ${bounds.min} and ${bounds.max} for ${bounds.formula}.`, "total");
  }

  if ( requestData?.expected?.validateTotalFromNatural !== false
    && requestData?.expected?.manualInputMode === ROLL_INPUT_MODES.NATURAL
    && data.natural != null
    && requestData?.expected?.modifierTotal != null
  ) {
    const expectedTotal = countedNatural(data.natural, requestData.expected) + (finiteNumber(requestData.expected.modifierTotal) ?? 0);
    if ( data.total !== expectedTotal ) {
      return validationFailure(
        ROLL_CODES.INVALID_MANUAL_RESULT,
        "RollResult total does not match natural die plus the RollRequest modifier.",
        "total"
      );
    }
  }

  return {
    ok: true,
    code: ROLL_CODES.OK,
    reason: null,
    path: null,
    result: data
  };
}

/* -------------------------------------------- */

export function createRollResultFromManualInput({request, input, provider=null, provenance={}}={}) {
  const requestData = createRollRequest(request);
  const supplied = manualInputSource(input);
  if ( supplied.cancelled || supplied.status === ROLL_PROVIDER_OUTCOMES.CANCELLED ) {
    return {
      ok: false,
      status: ROLL_PROVIDER_OUTCOMES.CANCELLED,
      code: ROLL_CODES.ROLL_CANCELLED,
      reason: "Roll request was cancelled.",
      request: requestData
    };
  }

  const suppliedRequestId = stringOrNull(supplied.requestId ?? supplied.id);
  if ( suppliedRequestId && suppliedRequestId !== requestData.id ) {
    return providerFailure(ROLL_CODES.REQUEST_MISMATCH, "Manual roll result request id does not match.", {request: requestData});
  }
  const suppliedResolutionId = stringOrNull(supplied.resolutionId);
  if ( suppliedResolutionId && requestData.resolutionId && suppliedResolutionId !== requestData.resolutionId ) {
    return providerFailure(ROLL_CODES.REQUEST_MISMATCH, "Manual roll result resolution id does not match.", {request: requestData});
  }
  const suppliedType = stringOrNull(supplied.type ?? supplied.semanticType);
  if ( suppliedType && suppliedType !== requestData.type ) {
    return providerFailure(ROLL_CODES.REQUEST_MISMATCH, "Manual roll result semantic type does not match.", {request: requestData});
  }

  const natural = finiteNumber(supplied.natural ?? supplied.die ?? supplied.d20);
  const expectedMode = requestData.expected.manualInputMode ?? ROLL_INPUT_MODES.TOTAL;
  const suppliedTotal = finiteNumber(supplied.total ?? supplied.value ?? supplied.amount);
  const total = suppliedTotal
    ?? (expectedMode === ROLL_INPUT_MODES.NATURAL && natural != null
      ? countedNatural(natural, requestData.expected) + (finiteNumber(requestData.expected.modifierTotal) ?? rollModifierTotal(requestData))
      : null);
  const result = normalizeRollResult({
    request: requestData,
    requestId: requestData.id,
    resolutionId: requestData.resolutionId,
    type: requestData.type,
    total,
    natural,
    dice: supplied.dice ?? diceFromManualNatural({request: requestData, natural, doubles: supplied.doubles === true}),
    formula: supplied.formula ?? rollFormulaForRequest(requestData).formula ?? requestData.formula,
    terms: supplied.terms ?? null,
    provider,
    provenance: {
      type: provider?.type ?? provider?.providerType ?? ROLL_PROVENANCE_TYPES.MANUAL,
      providerId: provider?.id ?? null,
      method: expectedMode,
      authority: clonePlainData(requestData.authority, "authority"),
      ...(clonePlainData(provenance, "provenance") ?? {}),
      ...(clonePlainData(supplied.provenance ?? {}, "input.provenance") ?? {})
    },
    metadata: supplied.metadata ?? {},
    raw: supplied.raw ?? null
  });
  const validation = validateRollResult(result, {request: requestData});
  if ( !validation.ok ) {
    return {
      ok: false,
      status: ROLL_PROVIDER_OUTCOMES.FAILURE,
      code: validation.code === ROLL_CODES.REQUEST_MISMATCH ? validation.code : ROLL_CODES.INVALID_MANUAL_RESULT,
      reason: validation.reason,
      validation,
      request: requestData,
      result
    };
  }

  return {
    ok: true,
    status: ROLL_PROVIDER_OUTCOMES.RESULT,
    code: ROLL_CODES.OK,
    request: requestData,
    result
  };
}

/* -------------------------------------------- */

/**
 * Min/max of a formula made only of `NdF` and integer terms joined by + or -. Anything else (keep, explode,
 * roll data) returns null, so the caller skips the check rather than reject a valid roll.
 */
export function simpleFormulaBounds(formula) {
  // A pool of one term twice, the higher kept (`{2d6,2d6}kh`), has that term's bounds.
  const text = String(formula ?? "").replace(/\s+/gu, "").replace(/\{([^,{}]+),\1\}kh/gu, "$1");
  // Dice may keep their highest or lowest (advantage: 2d20kh), which keeps one die unless a count is given.
  // A die may count as at least a minimum (`1d20min10`, Reliable Talent), and a low one be rolled again (`1d6r1`).
  if ( !text || !/^[+-]?(\d+d\d+(r(<=)?\d+)?(min\d+)?(k[hl]\d*)?|\d+)([+-](\d+d\d+(r(<=)?\d+)?(min\d+)?(k[hl]\d*)?|\d+))*$/iu.test(text) ) return null;
  let min = 0;
  let max = 0;
  for ( const [, sign, number, faces, floor, keep, kept, constant] of text.matchAll(/([+-]?)(?:(\d+)d(\d+)(?:r(?:<=)?\d+)?(?:min(\d+))?(k[hl](\d*))?|(\d+))/giu) ) {
    const direction = sign === "-" ? -1 : 1;
    const count = keep ? (Number(kept) || 1) : Number(number);
    const low = constant != null ? Number(constant) : count * Math.min(Math.max(Number(floor) || 1, 1), Number(faces));
    const high = constant != null ? Number(constant) : count * Number(faces);
    min += direction > 0 ? low : -high;
    max += direction > 0 ? high : -low;
  }
  return {formula, min, max};
}

export function rollFormulaForRequest(request) {
  const data = normalizeRollRequest(request);
  if ( data.formula ) return {ok: true, code: ROLL_CODES.OK, formula: data.formula};

  const dice = data.definition.dice.map(die => formulaForDieTerm(die, data.rollMode)).filter(Boolean);
  const expressionFormula = formulaFromValueExpression(data.definition.expression);
  if ( expressionFormula ) dice.push(expressionFormula);

  const modifier = finiteNumber(data.definition.modifierTotal) ?? rollModifierTotal(data);
  const formula = joinFormulaTerms([
    ...dice,
    modifier === 0 ? null : String(modifier)
  ]);
  if ( !formula ) return {
    ok: false,
    code: ROLL_CODES.INVALID_ROLL_DEFINITION,
    formula: null,
    reason: "RollRequest requires a formula or structured dice definition."
  };
  return {
    ok: true,
    code: ROLL_CODES.OK,
    formula
  };
}

/* -------------------------------------------- */

/** A RollResult's total as it counts: at least its floor (`totalMinimum`, Indomitable Might); null when there is none. */
export function countedRollTotal(result) {
  const total = Number.isFinite(result?.total) ? result.total : null;
  return ((total != null) && (Number(result.totalMinimum) > total)) ? Number(result.totalMinimum) : total;
}

/**
 * A d20 request's dice with its bonus dice (Bless +1d4), for an Action's roll or a sheet roll. With bonus dice, the total
 * is no longer the natural d20 plus the modifier, so only the formula's bounds check it (a physical roller types it).
 */
export function bonusDiceRequest(dice, modifier) {
  const bonus = (Array.isArray(dice) ? dice : []).filter(die => (Number(die?.number) > 0) && (Number(die?.faces) > 0));
  if ( !bonus.length ) return {};
  return {definition: {dice: [{id: "d20", number: 1, faces: 20, purpose: "d20"}, ...bonus.map((die, index) => ({
    id: `bonus:${die.id ?? index}`, number: die.number, faces: die.faces, purpose: "bonus", ...(die.sign < 0 ? {sign: -1} : {})}))]},
  expected: {validateTotalFromNatural: modifier.known, modifierTotal: null}};
}

/** Whether both d20s of a roll with Advantage or Disadvantage show the same number, however they were rolled. */
function d20Doubles({rollMode, dice, natural}) {
  const shown = (dice ?? []).find(die => die.faces === 20)?.results?.filter(entry => !entry.rerolled).map(entry => entry.result) ?? [];
  return (rollMode !== ROLL_MODES.NORMAL) && (shown.length === 2) && shown.every(face => face === natural);
}

export function rollResultToResolverRoll(result) {
  const data = normalizeRollResult(result);
  return {
    total: data.total,
    // What its total counts as at least when judged (Indomitable Might), whatever changes it later.
    ...(data.totalMinimum ? {totalMinimum: data.totalMinimum} : {}),
    ...(data.naturalMinimum ? {naturalMinimum: data.naturalMinimum} : {}),
    die: data.natural,
    natural: data.natural,
    d20: data.natural,
    ...(d20Doubles(data) ? {doubles: data.natural} : {}),
    formula: data.formula,
    mode: data.rollMode,
    modifiers: data.modifiers,
    dice: data.dice,
    metadata: {
      ...(clonePlainData(data.metadata, "metadata") ?? {}),
      rollRequestId: data.requestId,
      rollResult: data
    }
  };
}

/* -------------------------------------------- */

export function rollResultToDamageComponents({result, components=[]}={}) {
  const data = normalizeRollResult(result);
  if ( !components?.length ) return [];
  const componentCount = components.length;
  if ( componentCount === 1 ) {
    return components.map(component => ({
      ...(clonePlainData(component, "component") ?? {}),
      amount: data.total,
      rolled: data.total,
      dice: firstDieSummary(data.dice),
      metadata: {
        ...(clonePlainData(component.metadata ?? {}, "component.metadata") ?? {}),
        rollRequestId: data.requestId,
        rollResult: data
      }
    }));
  }
  return components.map(component => clonePlainData(component, "component"));
}

/* -------------------------------------------- */

export function cloneRollData(value, path="rollData") {
  return clonePlainData(value, path);
}

/* -------------------------------------------- */

function normalizeRollRequest(raw={}, {skipSerializableClone=false}={}) {
  const source = skipSerializableClone ? raw : (clonePlainData(raw, "rollRequest") ?? {});
  const definition = normalizeRollDefinition(source.definition ?? source.rollDefinition ?? source.expression ?? {});
  const expected = normalizeRollExpected(source.expected ?? source.validation ?? {}, source.type);
  const id = stringOrDefault(source.id ?? source.requestId, createGeneratedRollRequestId(source.resolutionId, source.type));
  return {
    schemaVersion: finiteInteger(source.schemaVersion) ?? ROLL_SCHEMA_VERSION,
    id,
    resolutionId: stringOrNull(source.resolutionId),
    type: normalizeRollType(source.type ?? source.semanticType ?? ROLL_TYPES.CUSTOM),
    formula: stringOrNull(source.formula ?? source.rollFormula ?? definition.formula),
    data: skipSerializableClone ? (source.data ?? {}) : (clonePlainData(source.data ?? {}, "rollRequest.data") ?? {}),
    definition,
    modifiers: normalizeRollModifiers(source.modifiers ?? []),
    rollMode: normalizeRollMode(source.rollMode ?? source.mode ?? source.advantageState),
    dc: normalizeRollDC(source.dc ?? source.difficulty),
    visibility: normalizeRollVisibility(source.visibility ?? source.visibilityPolicy ?? source.rollVisibility),
    chooser: skipSerializableClone ? (source.chooser ?? null) : clonePlainData(source.chooser ?? null, "rollRequest.chooser"),
    authority: skipSerializableClone ? (source.authority ?? null) : clonePlainData(source.authority ?? null, "rollRequest.authority"),
    source: skipSerializableClone ? (source.source ?? null) : clonePlainData(source.source ?? null, "rollRequest.source"),
    target: skipSerializableClone ? (source.target ?? null) : clonePlainData(source.target ?? null, "rollRequest.target"),
    provenance: normalizeRollProvenance(source.provenance ?? {}),
    expected,
    metadata: skipSerializableClone ? (source.metadata ?? {}) : (clonePlainData(source.metadata ?? {}, "rollRequest.metadata") ?? {})
  };
}

function normalizeRollDefinition(definition) {
  const data = typeof definition === "string"
    ? {formula: definition}
    : isPlainObject(definition)
      ? definition
      : {};
  const expression = data.expression ?? (data.type === "dice" ? data : null);
  const dice = data.dice ?? diceTermsFromValueExpression(expression);
  return {
    formula: stringOrNull(data.formula),
    expression: clonePlainData(expression, "definition.expression"),
    dice: normalizeRollDiceTerms(dice),
    terms: normalizeArray(data.terms).map((term, index) => clonePlainData(term, `definition.terms.${index}`)),
    modifierTotal: finiteNumber(data.modifierTotal ?? data.modifier ?? data.bonus) ?? null,
    components: clonePlainData(data.components ?? [], "definition.components") ?? [],
    metadata: clonePlainData(data.metadata ?? {}, "definition.metadata") ?? {}
  };
}

function normalizeRollExpected(expected, type=null) {
  const data = isPlainObject(expected) ? expected : {};
  const rollType = normalizeRollType(type ?? ROLL_TYPES.CUSTOM);
  const d20 = D20_ROLL_TYPES.has(rollType);
  return {
    primaryDieFaces: finiteInteger(data.primaryDieFaces ?? data.faces ?? (d20 ? 20 : null)),
    requireNatural: data.requireNatural ?? d20,
    manualInputMode: stringOrDefault(data.manualInputMode ?? data.inputMode, d20 ? ROLL_INPUT_MODES.NATURAL : ROLL_INPUT_MODES.TOTAL),
    validateTotalFromNatural: data.validateTotalFromNatural ?? d20,
    modifierTotal: finiteNumber(data.modifierTotal ?? data.modifier) ?? null,
    // A d20 below it counts as it (Reliable Talent: 10); `natural` stays the die as rolled.
    ...(finiteInteger(data.naturalMinimum) > 1 ? {naturalMinimum: finiteInteger(data.naturalMinimum)} : {}),
    // Whether both d20s of its Advantage or Disadvantage show one number counts (`critical-on-doubles`): asked of typed dice.
    ...(data.asksDoubles === true ? {asksDoubles: true} : {}),
    // Its total counts as at least it when judged (Indomitable Might: the Might score); the total stays as rolled, so a
    // later change to the roll (Portent, Bardic Inspiration, Cutting Words) works from it (save-resolver).
    ...(finiteInteger(data.totalMinimum) > 1 ? {totalMinimum: finiteInteger(data.totalMinimum)} : {}),
    staleAfterStageId: stringOrNull(data.staleAfterStageId),
    metadata: clonePlainData(data.metadata ?? {}, "expected.metadata") ?? {}
  };
}

function normalizeRollResult(raw={}, {skipSerializableClone=false}={}) {
  const request = raw.request ? normalizeRollRequest(raw.request) : null;
  const source = skipSerializableClone ? raw : (clonePlainData(raw, "rollResult") ?? {});
  const resultData = isPlainObject(source.result) ? source.result : {};
  const provider = normalizeRollProviderReference(source.provider ?? request?.provenance ?? {});
  const dice = normalizeRollResultDice(source.dice ?? resultData.dice ?? []);
  const natural = finiteNumber(source.natural ?? source.die ?? source.d20 ?? resultData.natural ?? resultData.die)
    ?? naturalFromDice(dice, request?.expected?.primaryDieFaces);
  const total = finiteNumber(source.total ?? source.value ?? source.amount ?? resultData.total)
    ?? (request?.expected?.manualInputMode === ROLL_INPUT_MODES.NATURAL && natural != null
      ? countedNatural(natural, request.expected) + (finiteNumber(request.expected.modifierTotal) ?? rollModifierTotal(request))
      : null);
  // The request's floor when there is one: a roller's answer can't set its own (a trust boundary).
  const totalMinimum = finiteInteger(request ? request.expected?.totalMinimum : source.totalMinimum);
  // Its d20's floor, from the request too (Trance of Order: an attack's natural 1 counts as 10, so it is no miss).
  const naturalMinimum = finiteInteger(request ? request.expected?.naturalMinimum : source.naturalMinimum);

  return {
    schemaVersion: finiteInteger(source.schemaVersion) ?? ROLL_SCHEMA_VERSION,
    requestId: stringOrNull(source.requestId ?? source.id) ?? request?.id ?? null,
    resolutionId: stringOrNull(source.resolutionId) ?? request?.resolutionId ?? null,
    type: normalizeRollType(source.type ?? source.semanticType ?? request?.type ?? ROLL_TYPES.CUSTOM),
    total,
    ...((totalMinimum > 1) ? {totalMinimum} : {}),
    ...((naturalMinimum > 1) ? {naturalMinimum} : {}),
    natural,
    dice,
    formula: stringOrNull(source.formula ?? resultData.formula) ?? rollFormulaForRequestOrNull(request),
    terms: clonePlainData(source.terms ?? resultData.terms ?? [], "rollResult.terms") ?? [],
    modifiers: normalizeRollModifiers(source.modifiers ?? request?.modifiers ?? []),
    // The request's mode when there is one: a roller's answer can't set its own (a trust boundary; extra damage gated on
    // the mode reads it, gateShown).
    rollMode: normalizeRollMode(request?.rollMode ?? source.rollMode ?? source.mode),
    provider,
    provenance: normalizeRollProvenance({
      type: provider.type,
      providerId: provider.id,
      ...(source.provenance ?? resultData.provenance ?? {})
    }),
    validation: normalizeValidation(source.validation),
    raw: clonePlainData(source.raw ?? source.rawProviderData ?? null, "rollResult.raw"),
    metadata: clonePlainData(source.metadata ?? {}, "rollResult.metadata") ?? {}
  };
}

function normalizeRollDiceTerms(dice) {
  return normalizeArray(dice).map((die, index) => {
    const data = typeof die === "number" ? {faces: die, number: 1} : (die ?? {});
    return {
      id: stringOrDefault(data.id ?? data.key, `die:${index}`),
      number: Math.max(finiteInteger(data.number ?? data.count ?? 1) ?? 1, 0),
      faces: Math.max(finiteInteger(data.faces ?? data.sides) ?? 0, 0),
      modifiers: normalizeStrings(data.modifiers ?? []),
      purpose: stringOrNull(data.purpose ?? data.type),
      ...(Number(data.sign) < 0 ? {sign: -1} : {}),
      source: clonePlainData(data.source ?? null, `dice.${index}.source`),
      metadata: clonePlainData(data.metadata ?? {}, `dice.${index}.metadata`) ?? {}
    };
  });
}

function normalizeRollResultDice(dice) {
  return normalizeArray(dice).map((die, index) => {
    const data = die ?? {};
    const faces = Math.max(finiteInteger(data.faces ?? data.sides) ?? 0, 0);
    return {
      id: stringOrDefault(data.id ?? data.key, `die:${index}`),
      number: Math.max(finiteInteger(data.number ?? data.count ?? data.results?.length ?? 0) ?? 0, 0),
      faces,
      modifiers: normalizeStrings(data.modifiers ?? []),
      purpose: stringOrNull(data.purpose ?? data.type),
      results: normalizeArray(data.results ?? data.values).map((entry, resultIndex) => normalizeDieResult(entry, resultIndex)),
      source: clonePlainData(data.source ?? null, `resultDice.${index}.source`),
      metadata: clonePlainData(data.metadata ?? {}, `resultDice.${index}.metadata`) ?? {}
    };
  });
}

function normalizeDieResult(entry, index) {
  const data = typeof entry === "number" ? {result: entry} : (entry ?? {});
  const active = data.active ?? data.kept ?? data.counted ?? data.discarded !== true;
  return {
    index: finiteInteger(data.index) ?? index,
    result: finiteInteger(data.result ?? data.value ?? data.roll),
    active: active !== false,
    discarded: data.discarded === true || active === false,
    rerolled: data.rerolled === true,
    exploded: data.exploded === true,
    critical: data.critical === true,
    fumble: data.fumble === true,
    metadata: clonePlainData(data.metadata ?? {}, `dieResult.${index}.metadata`) ?? {}
  };
}

function normalizeRollModifiers(modifiers) {
  return normalizeArray(modifiers)
    .filter(modifier => modifier != null)
    .map((modifier, index) => {
      if ( typeof modifier === "number" ) {
        return {id: `modifier:${index}`, value: modifier, label: null, source: null, metadata: {}};
      }
      return {
        id: stringOrDefault(modifier.id ?? modifier.slug ?? modifier.key, `modifier:${index}`),
        value: finiteNumber(modifier.value ?? modifier.amount ?? modifier.modifier) ?? 0,
        label: stringOrNull(modifier.label ?? modifier.name),
        source: clonePlainData(modifier.source ?? null, `modifier.${index}.source`),
        metadata: clonePlainData(modifier.metadata ?? {}, `modifier.${index}.metadata`) ?? {}
      };
    });
}

function normalizeRollProvenance(provenance) {
  const data = isPlainObject(provenance) ? provenance : {};
  return {
    type: stringOrDefault(data.type ?? data.method ?? data.providerType, ROLL_PROVENANCE_TYPES.UNKNOWN),
    providerId: stringOrNull(data.providerId ?? data.provider),
    method: stringOrNull(data.method),
    userRef: stringOrNull(data.userRef),
    authority: clonePlainData(data.authority ?? null, "provenance.authority"),
    source: clonePlainData(data.source ?? null, "provenance.source"),
    metadata: clonePlainData(data.metadata ?? {}, "provenance.metadata") ?? {}
  };
}

function normalizeRollProviderReference(provider) {
  const data = isPlainObject(provider) ? provider : {};
  return {
    id: stringOrDefault(data.id ?? data.providerId, null),
    type: stringOrDefault(data.type ?? data.providerType, ROLL_PROVENANCE_TYPES.UNKNOWN),
    label: stringOrNull(data.label ?? data.name)
  };
}

function normalizeValidation(validation) {
  if ( validation == null ) return {ok: true, code: ROLL_CODES.OK, reason: null};
  return {
    ok: validation.ok !== false,
    code: stringOrDefault(validation.code, validation.ok === false ? ROLL_CODES.INVALID_ROLL_RESULT : ROLL_CODES.OK),
    reason: stringOrNull(validation.reason)
  };
}

function normalizeRollType(value) {
  return stringOrDefault(value, ROLL_TYPES.CUSTOM);
}

export function normalizeRollMode(value) {
  const token = String(value ?? "").trim().toLowerCase().replace(/[_\s]/g, "-");
  switch ( token ) {
    case "adv":
    case "advantage":
      return ROLL_MODES.ADVANTAGE;
    case "dis":
    case "disadvantage":
      return ROLL_MODES.DISADVANTAGE;
    default:
      return ROLL_MODES.NORMAL;
  }
}

export function normalizeRollVisibility(value) {
  const token = String(value ?? "").trim().toLowerCase().replace(/[_\s]/g, "-");
  switch ( token ) {
    case "public":
    case "publicroll":
    case "ic":
      return ROLL_VISIBILITY.PUBLIC;
    case "private":
    case "privateroll":
      return ROLL_VISIBILITY.PRIVATE;
    case "self":
    case "selfroll":
      return ROLL_VISIBILITY.SELF;
    case "gm":
    case "gm-only":
    case "gmroll":
      return ROLL_VISIBILITY.GM_ONLY;
    case "blind":
    case "blindroll":
      return ROLL_VISIBILITY.BLIND;
    default:
      return ROLL_VISIBILITY.SYSTEM;
  }
}

function normalizeRollDC(dc) {
  if ( dc == null ) return null;
  if ( typeof dc === "number" || typeof dc === "string" ) {
    const value = finiteNumber(dc);
    return value == null ? null : {value, slug: "dc", source: null, metadata: {}};
  }
  return {
    value: finiteNumber(dc.value ?? dc.dc ?? dc.total),
    slug: stringOrDefault(dc.slug ?? dc.key, "dc"),
    ability: stringOrNull(dc.ability),
    source: clonePlainData(dc.source ?? null, "dc.source"),
    metadata: clonePlainData(dc.metadata ?? {}, "dc.metadata") ?? {}
  };
}

function diceTermsFromDamageComponent(component, index) {
  if ( !component || typeof component !== "object" ) return [];
  const dice = component.dice ? [component.dice] : diceTermsFromValueExpression(component.expression ?? component.valueExpression);
  return dice.map((die, dieIndex) => ({
    ...die,
    id: die.id ?? `${component.id ?? `component:${index}`}:die:${dieIndex}`,
    purpose: component.damageType ?? "damage",
    source: {
      componentId: component.id ?? null,
      damageType: component.damageType ?? component.type ?? null
    }
  }));
}

function diceTermsFromValueExpression(expression) {
  if ( !expression || typeof expression !== "object" ) return [];
  if ( expression.type === "dice" ) return [{
    number: finiteInteger(expression.number ?? expression.count ?? 1) ?? 1,
    faces: finiteInteger(expression.faces ?? expression.sides) ?? 0,
    modifiers: diceRerollModifiers(expression),
    purpose: expression.purpose ?? "expression",
    metadata: clonePlainData(expression.metadata ?? {}, "expression.metadata") ?? {}
  }];
  if ( Array.isArray(expression.terms) ) return expression.terms.flatMap(diceTermsFromValueExpression);
  return [
    expression.left,
    expression.right,
    expression.value,
    expression.bonus,
    expression.minus,
    expression.numerator,
    expression.denominator
  ].flatMap(diceTermsFromValueExpression);
}

/**
 * A dice ValueExpression's `reroll` (Healer's and Tavern Brawler's "reroll the die if it rolls a 1"): each die showing
 * that number or lower is rolled once more and the new roll kept, as Foundry's `r` modifier (`r1`, `r<=2`), so physical
 * dice see it in the formula too.
 */
export function diceRerollModifiers(expression) {
  const reroll = finiteInteger(expression?.reroll);
  return (reroll >= 1) ? [(reroll === 1) ? "r1" : `r<=${reroll}`] : [];
}

const COMPOUND_TYPES = new Set(["multiply", "divide", "min", "max", "floor", "ceil"]);
const expressionParts = expression => [...normalizeArray(expression?.terms), expression?.left, expression?.right, expression?.value, expression?.bonus,
  expression?.minus, expression?.numerator, expression?.denominator].filter(part => part && (typeof part === "object"));
const hasDice = expression => (expression?.type === "dice") || expressionParts(expression).some(hasDice);

/**
 * Whether an expression does more with its dice than add them up: it multiplies, divides, rounds, bounds or takes them away
 * ("2 * 1d4", "max(1, 1d6 - 2)"). Such a component rolls as its whole formula (compoundFormula), not as a list of dice.
 */
export function isCompoundRoll(expression) {
  if ( COMPOUND_TYPES.has(expression?.type) && hasDice(expression) ) return true;
  if ( (expression?.type === "subtract") && (Array.isArray(expression.terms) ? expression.terms.slice(1)
    : [expression.right ?? expression.minus]).some(hasDice) ) return true;
  return expressionParts(expression).some(isCompoundRoll);
}

/** The roll formula of a compound roll whose other parts are constants; a division with no rounding of its own rounds down. */
export function compoundFormula(expression) {
  return foldCompound(expression, {
    dice: die => `${die.number ?? die.count ?? 1}d${die.faces ?? die.sides}${diceRerollModifiers(die).join("")}${Number(die.bonus) ? ` + ${Number(die.bonus)}` : ""}`,
    join: (sign, parts) => parts.join(` ${sign} `),
    call: (name, parts) => `${name}(${parts.join(", ")})`,
    group: text => (/^(?:[\d.]+|\d+d\d+[^ ]*|[a-z]+\([^()]*\))$/.test(text) ? text : `(${text})`),
    value: String
  });
}

/** The least and most a compound roll whose other parts are constants can come to, or null when that is no number. */
function compoundBounds(expression) {
  const math = {"+": (a, b) => a + b, "-": (a, b) => a - b, "*": (a, b) => a * b, "/": (a, b) => a / b};
  // Each operation is at its least and most where its parts are at an end of theirs.
  const between = operation => (a, b) => {
    const ends = [a.min, a.max].flatMap(x => [b.min, b.max].map(y => operation(x, y)));
    return {min: Math.min(...ends), max: Math.max(...ends)};
  };
  const {min, max} = foldCompound(expression, {
    dice: die => {
      const number = Number(die.number ?? die.count ?? 1) || 0, bonus = Number(die.bonus) || 0;
      return {min: number + bonus, max: (number * (Number(die.faces ?? die.sides) || 0)) + bonus};
    },
    join: (sign, parts) => parts.reduce(between(math[sign])),
    call: (name, parts) => ({min: Math[name](...parts.map(part => part.min)), max: Math[name](...parts.map(part => part.max))}),
    group: bounds => bounds,
    value: number => ({min: number, max: number})
  });
  return (Number.isFinite(min) && Number.isFinite(max)) ? {min, max} : null;
}

/** The least and most a roll request's total can be, `{formula, min, max}`; null when its formula is not one whose bounds are known. */
export function rollBounds(request, formula=rollFormulaForRequestOrNull(request)) {
  const whole = request?.definition?.components?.[0]?.expression;
  if ( !isCompoundRoll(whole) ) return simpleFormulaBounds(formula);
  const bounds = compoundBounds(whole);
  const modifier = finiteNumber(request.definition.modifierTotal) ?? 0;
  return bounds && {formula, min: bounds.min + modifier, max: bounds.max + modifier};
}

/** One walk of a compound roll for both readers above, so its formula and its bounds cannot differ. */
function foldCompound(expression, as) {
  const fold = node => foldCompound(node, as);
  const grouped = nodes => nodes.map(node => as.group(fold(node)));
  switch ( expression?.type ) {
    case "dice": return as.dice(expression);
    case "add": return as.join("+", grouped(normalizeArray(expression.terms)));
    case "subtract": return as.join("-", grouped(Array.isArray(expression.terms) ? expression.terms
      : [expression.left ?? expression.value ?? 0, expression.right ?? expression.minus ?? 0]));
    case "multiply": return as.join("*", grouped(normalizeArray(expression.terms)));
    case "divide": return as.call(["ceil", "round"].includes(expression.round) ? expression.round : "floor",
      [as.join("/", grouped([expression.numerator ?? expression.left, expression.denominator ?? expression.right]))]);
    case "min":
    case "max": return as.call(expression.type, normalizeArray(expression.terms).map(fold));
    case "floor":
    case "ceil": return as.call(expression.type, [fold(expression.value)]);
    default: return as.value(finiteNumber(expression?.value ?? expression) ?? 0);
  }
}

function formulaFromValueExpression(expression) {
  if ( expression == null ) return null;
  if ( typeof expression === "number" ) return String(expression);
  if ( !isPlainObject(expression) ) return null;
  switch ( expression.type ) {
    case "constant":
      return finiteNumber(expression.value) == null ? null : String(finiteNumber(expression.value));
    case "dice": {
      const number = finiteInteger(expression.number ?? expression.count ?? 1) ?? 1;
      const faces = finiteInteger(expression.faces ?? expression.sides);
      if ( faces == null || faces <= 0 ) return null;
      const dice = `${number}d${faces}${diceRerollModifiers(expression).join("")}`;
      return joinFormulaTerms([dice, formulaFromValueExpression(expression.bonus)]);
    }
    case "add":
      return joinFormulaTerms(normalizeArray(expression.terms).map(formulaFromValueExpression));
    case "subtract": {
      if ( Array.isArray(expression.terms) && expression.terms.length ) {
        const [first, ...rest] = expression.terms.map(formulaFromValueExpression);
        return [first, ...rest.map(term => term ? `-${term}` : null)].filter(Boolean).join(" ");
      }
      const left = formulaFromValueExpression(expression.left ?? expression.value);
      const right = formulaFromValueExpression(expression.right ?? expression.minus);
      return [left, right ? `-${right}` : null].filter(Boolean).join(" ");
    }
    default:
      return null;
  }
}

/**
 * Advantage and disadvantage cancel source for source (maintainer decision, 2026-10-14): more sources of
 * advantage than of disadvantage give advantage, more of disadvantage give disadvantage, and an equal count
 * a normal roll. `modes` are mode strings or `{mode}` entries, one per source.
 */
export function combineRollModes(modes=[]) {
  const balance = modes.map(entry => normalizeRollMode(entry?.mode ?? entry))
    .reduce((sum, mode) => sum + (mode === ROLL_MODES.ADVANTAGE ? 1 : mode === ROLL_MODES.DISADVANTAGE ? -1 : 0), 0);
  if ( balance === 0 ) return ROLL_MODES.NORMAL;
  return balance > 0 ? ROLL_MODES.ADVANTAGE : ROLL_MODES.DISADVANTAGE;
}

/**
 * The chance that d20 + `modifier` reaches `target`, rolled with `rollMode`. With `natural` (attack rolls), a
 * natural 20 always succeeds and a natural 1 always fails; 2024 saves and checks have no such rule. A lower face counts
 * as `naturalMinimum` (Reliable Talent's 10).
 * @param {{modifier?: number, target: number, rollMode?: string, natural?: boolean, naturalMinimum?: number|null}} options
 * @returns {number}  between 0 and 1
 */
export function d20Chance({modifier=0, target, rollMode=ROLL_MODES.NORMAL, natural=false, naturalMinimum=null, dice=[]}) {
  // Bonus dice (Bless +1d4): the chance over each of their outcomes, equally likely.
  const [die, ...rest] = dice ?? [];
  if ( die && (die.number > 0) && (die.faces > 0) ) {
    const once = {...die, number: die.number - 1};
    let sum = 0;
    for ( let face = 1; face <= die.faces; face++ ) {
      sum += d20Chance({modifier: modifier + ((die.sign < 0 ? -1 : 1) * face), target, rollMode, natural, naturalMinimum,
        dice: once.number ? [once, ...rest] : rest});
    }
    return sum / die.faces;
  }
  let faces = 0;
  for ( let rolled = 1; rolled <= 20; rolled++ ) {
    const face = Math.max(rolled, Number(naturalMinimum) || 0);
    if ( natural && (face === 1) ) continue;
    if ( (natural && (face === 20)) || ((face + modifier) >= target) ) faces += 1;
  }
  const single = faces / 20;
  const mode = normalizeRollMode(rollMode);
  if ( mode === ROLL_MODES.ADVANTAGE ) return 1 - ((1 - single) ** 2);
  if ( mode === ROLL_MODES.DISADVANTAGE ) return single ** 2;
  return single;
}

/**
 * A d20 formula rolled with advantage or disadvantage (`2d20kh`/`2d20kl` in place of its first `1d20`) and with
 * a flat modifier added, for rolls made outside RollRequests (initiative).
 * @param {string} formula
 * @param {{rollMode?: string, modifier?: number}} [options]
 * @returns {string}
 */
export function d20FormulaWith(formula, {rollMode=ROLL_MODES.NORMAL, modifier=0, naturalMinimum=null}={}) {
  // A minimum (Reliable Talent: `min10`) goes on the d20 itself, before keeping the higher or lower one.
  const floor = (Number(naturalMinimum) > 1) ? `min${Math.trunc(naturalMinimum)}` : "";
  const dice = {[ROLL_MODES.ADVANTAGE]: `2d20${floor}kh`, [ROLL_MODES.DISADVANTAGE]: `2d20${floor}kl`}[normalizeRollMode(rollMode)]
    ?? (floor ? `1d20${floor}` : null);
  const rolled = dice ? String(formula).replace(/\b1?d20\b/, dice) : String(formula);
  if ( !modifier ) return rolled;
  return `${rolled} ${modifier < 0 ? "-" : "+"} ${Math.abs(modifier)}`;
}

/** The d20 as it counts: at least the request's minimum (Reliable Talent), the die itself otherwise. */
function countedNatural(natural, expected) {
  const minimum = finiteInteger(expected?.naturalMinimum);
  return (minimum > 1) ? Math.max(natural, minimum) : natural;
}

function formulaForDieTerm(die, rollMode) {
  if ( die.faces <= 0 || die.number <= 0 ) return null;
  // A bonus die (Bless 1d4) is added, or subtracted (Bane); advantage applies to the d20 alone.
  if ( die.purpose === "bonus" ) return `${die.sign < 0 ? "-" : ""}${die.number}d${die.faces}`;
  const isD20 = die.faces === 20 && die.number === 1;
  // Its modifiers (Reliable Talent's `min10`) stay on both dice.
  if ( isD20 && rollMode === ROLL_MODES.ADVANTAGE ) return `2d20${die.modifiers.join("")}kh`;
  if ( isD20 && rollMode === ROLL_MODES.DISADVANTAGE ) return `2d20${die.modifiers.join("")}kl`;
  const term = `${die.number}d${die.faces}${die.modifiers.join("")}`;
  // Rolled twice, the higher total kept (Savage Attacker): Foundry's dice pool.
  return die.metadata?.bestOfTwo ? `{${term},${term}}kh` : term;
}

function joinFormulaTerms(terms) {
  const parts = terms.filter(term => term != null && term !== "").map(String);
  if ( !parts.length ) return null;
  return parts.reduce((formula, term, index) => {
    if ( index === 0 ) return term;
    if ( (Number(term) < 0) || /^-\d+d\d+$/.test(term) ) return `${formula} - ${term.replace(/^-/, "")}`;
    return `${formula} + ${term}`;
  }, "");
}

function manualInputSource(input) {
  const source = input?.rollResult ?? input?.result ?? input?.value ?? input;
  if ( finiteNumber(source) != null ) return {natural: finiteNumber(source)};
  return clonePlainData(source ?? {}, "manualInput") ?? {};
}

/** `doubles`: the other d20 of its Advantage or Disadvantage shows the same number, where the request asks. */
function diceFromManualNatural({request, natural, doubles=false}) {
  if ( natural == null ) return [];
  const faces = finiteInteger(request.expected.primaryDieFaces) ?? 20;
  const two = doubles && request.expected.asksDoubles && (request.rollMode !== ROLL_MODES.NORMAL);
  return [{
    id: "manual-natural",
    number: two ? 2 : 1,
    faces,
    purpose: request.type,
    results: [{index: 0, result: natural, active: true, discarded: false, rerolled: false, exploded: false, critical: false, fumble: false, metadata: {}},
      ...(two ? [{index: 1, result: natural, active: false, discarded: true, rerolled: false, exploded: false, critical: false, fumble: false, metadata: {}}] : [])],
    modifiers: [],
    source: null,
    metadata: {}
  }];
}

function rollModifierTotal(request) {
  const definitionTotal = finiteNumber(request?.definition?.modifierTotal);
  if ( definitionTotal != null ) return definitionTotal;
  return normalizeRollModifiers(request?.modifiers ?? [])
    .reduce((sum, modifier) => sum + modifier.value, 0);
}

function naturalFromDice(dice, faces=null) {
  const desiredFaces = finiteInteger(faces);
  const candidates = dice
    .filter(die => desiredFaces == null || die.faces === desiredFaces)
    .flatMap(die => die.results.map(result => ({...result, faces: die.faces})))
    .filter(result => result.active !== false && result.result != null);
  return candidates[0]?.result ?? null;
}

function primaryDieFaces(dice) {
  return dice.find(die => die.faces > 0)?.faces ?? null;
}

function firstDieSummary(dice) {
  const die = dice[0];
  if ( !die ) return null;
  return {
    number: die.number,
    faces: die.faces,
    results: die.results.map(result => result.result).filter(value => value != null),
    formula: `${die.number}d${die.faces}`,
    metadata: {
      rollDice: die
    }
  };
}

function rollFormulaForRequestOrNull(request) {
  if ( !request ) return null;
  const formula = rollFormulaForRequest(request);
  return formula.ok ? formula.formula : null;
}

function providerFailure(code, reason, data={}) {
  return {
    ok: false,
    status: ROLL_PROVIDER_OUTCOMES.FAILURE,
    code,
    reason,
    ...clonePlainData(data, "failure")
  };
}

function validationFailure(code, reason, path=null) {
  return {ok: false, code, reason, path};
}

function createGeneratedRollRequestId(resolutionId, type) {
  const prefix = resolutionId ? `roll:${resolutionId}` : "roll";
  return `${prefix}:${stringOrDefault(type, ROLL_TYPES.CUSTOM)}:${nextRollRequestSequence++}`;
}

function clonePlainData(value, path) {
  const issue = findNonPlainData(value, path);
  if ( issue ) throw new TypeError(issue.reason);
  return clonePlainDataUnchecked(value);
}

function clonePlainDataUnchecked(value) {
  if ( value == null || typeof value !== "object" ) return value;
  if ( Array.isArray(value) ) return value.map(clonePlainDataUnchecked);
  return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, clonePlainDataUnchecked(entry)]));
}

function findNonPlainData(value, path="value", seen=new WeakSet()) {
  if ( value == null ) return null;
  const type = typeof value;
  if ( type === "string" || type === "boolean" ) return null;
  if ( type === "number" ) return Number.isFinite(value)
    ? null
    : {path, reason: `${path} must be finite plain data.`};
  if ( type === "function" || type === "symbol" || type === "bigint" || type === "undefined" ) {
    return {path, reason: `${path} must be plain serializable data, not ${type}.`};
  }
  if ( seen.has(value) ) return {path, reason: `${path} must not contain circular references.`};
  seen.add(value);
  if ( Array.isArray(value) ) {
    for ( const [index, entry] of value.entries() ) {
      const issue = findNonPlainData(entry, `${path}.${index}`, seen);
      if ( issue ) return issue;
    }
    seen.delete(value);
    return null;
  }
  if ( !isPlainObject(value) ) {
    seen.delete(value);
    return {path, reason: `${path} must be plain serializable data.`};
  }
  for ( const [key, entry] of Object.entries(value) ) {
    const issue = findNonPlainData(entry, `${path}.${key}`, seen);
    if ( issue ) return issue;
  }
  seen.delete(value);
  return null;
}

function isPlainObject(value) {
  return typeof value === "object"
    && value !== null
    && Object.getPrototypeOf(value) === Object.prototype;
}

function normalizeArray(value) {
  if ( value == null ) return [];
  return Array.isArray(value) ? value : [value];
}

function normalizeStrings(values) {
  return [...new Set(normalizeArray(values).filter(value => value != null && value !== "").map(String))];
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
  if ( typeof value === "object" || typeof value === "function" || typeof value === "boolean" ) return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function finiteInteger(value) {
  const number = finiteNumber(value);
  return number == null ? null : Math.floor(number);
}

function isIntegerInRange(value, min, max) {
  return Number.isInteger(value) && value >= min && value <= max;
}
