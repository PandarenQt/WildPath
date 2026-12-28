import {
  createTargetCandidate,
  createTargetSet,
  fieldKey
} from "./targeting.mjs";

export const AREA_TARGETING_CODES = Object.freeze({
  OK: "OK",
  NO_FOOTPRINT: "NO_FOOTPRINT"
});

/* -------------------------------------------- */

/**
 * Convert a precomputed tactical GridFootprint plus token footprints into physical target
 * candidates. This does not calculate area geometry; it only adapts the geometry engine's field
 * membership into the generic target pipeline.
 * @param {object} options
 * @param {object} options.footprint
 * @param {object[]} [options.tokenFootprints]
 * @param {object} [options.metadata]
 * @returns {object}
 */
export function resolveAreaTargetCandidates({footprint, tokenFootprints=[], metadata={}}={}) {
  const footprintFields = normalizeFields(footprint?.fields ?? footprint?.fieldIds ?? []);
  if ( !footprintFields.length ) {
    return {
      ok: false,
      code: AREA_TARGETING_CODES.NO_FOOTPRINT,
      footprint: footprint ?? null,
      candidates: [],
      targetSet: createTargetSet([], {footprint: footprint ?? null, metadata})
    };
  }

  const footprintKeys = new Set(footprintFields.map(fieldKey));
  const candidates = [];

  for ( const tokenFootprint of tokenFootprints ) {
    const occupiedFields = normalizeFields(tokenFootprint.occupiedFields ?? tokenFootprint.fields ?? []);
    const intersectingFields = occupiedFields.filter(field => footprintKeys.has(fieldKey(field)));
    if ( !intersectingFields.length ) continue;
    candidates.push(createTargetCandidate({
      ...tokenFootprint,
      id: tokenFootprint.id ?? tokenFootprint.target?.id,
      target: tokenFootprint.target ?? {id: tokenFootprint.id},
      occupiedFields,
      intersectingFields
    }));
  }

  return {
    ok: true,
    code: AREA_TARGETING_CODES.OK,
    footprint,
    candidates,
    targetSet: createTargetSet(candidates, {footprint, metadata})
  };
}

/* -------------------------------------------- */

function normalizeFields(fields) {
  return fields.map(field => typeof field === "string" ? {id: field} : {...field});
}
