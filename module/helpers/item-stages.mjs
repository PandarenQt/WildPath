/**
 * Items that grow in stages: `system.stages` names them in order, `system.stage` (from 1) is the one the Item is in. Its
 * rules and Actions read it as the predicate `itemStage: {atLeast?, atMost?}` and the value `{type: "item-stage"}`, both
 * written in as the Item is prepared (WildPathItem#prepareBaseData): every reader then sees plain numbers, whatever its context.
 */
import {PREDICATE_CODES, evaluatePredicate} from "./predicates.mjs";

/** The Item whose stages `item` reads: itself, else the gear that brought it (a blade's strike, the blade); null for none. */
function growingItem(item) {
  const seen = new Set();
  for ( let at = item; at && !seen.has(at); at = item.parent?.items?.get?.(at.flags?.wildpath?.grantedBy) ?? null ) {
    if ( (at._source ?? at).system?.stages?.length ) return at;
    seen.add(at);
  }
  return null;
}

/** The names of the stages it reads, in order; none for one that does not grow. */
export const stageNames = item => { const growing = growingItem(item); return (growing?._source ?? growing)?.system.stages ?? []; };

/** The stage `item` is in, from 1; 0 for one that does not grow. */
export function itemStage(item) {
  const {stages, stage} = (growingItem(item)?._source ?? growingItem(item))?.system ?? {};
  return stages?.length ? Math.min(Math.max(Math.trunc(Number(stage)) || 1, 1), stages.length) : 0;
}

/**
 * The stage a row's `stage` leaves an Item of `count` stages at `now` in.
 * @param {{change?: number, set?: number|null}} stage
 * @param {number} now
 * @param {number} count
 */
export const nextStage = ({change=0, set=null}, now, count) => Math.min(Math.max(set ?? (now + change), 1), count);

/** Whether a row's `stage` is `{set: a stage from 1}` or `{change: a whole number, not 0}`. */
export const isStageChange = stage => Boolean(stage) && (typeof stage === "object") && (Object.keys(stage).length === 1)
  && ((Number.isInteger(stage.set) && (stage.set >= 1)) || (Number.isInteger(stage.change) && (stage.change !== 0)));

/** `data` (rules, an Action's definition) with each reading of its Item's stage written in as what it gives at `stage`; `data` itself when it reads none. */
export function withItemStage(data, stage) {
  if ( !data || !/"item-?[sS]tage"/.test(JSON.stringify(data)) ) return data;
  const written = value => {
    if ( Array.isArray(value) ) return value.map(written);
    if ( !value || (typeof value !== "object") ) return value;
    if ( value.type === "item-stage" ) return {type: "constant", value: stage};
    if ( !("itemStage" in value) ) return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, written(entry)]));
    const {itemStage: asked, ...rest} = value;
    const result = evaluatePredicate({itemStage: asked}, {itemStage: stage});
    // Kept, so it is still reported wrong.
    if ( result.code === PREDICATE_CODES.INVALID ) return value;
    return !result.ok ? {any: []} : Object.keys(rest).length ? written(rest) : {all: []};
  };
  return written(data);
}

/**
 * The abilities the Item raised, as a level-up recorded it (`flags.wildpath.increases`): its own, else those of the Item
 * that brought it (a feat's Action, the feat); none when nothing was recorded.
 */
export function increasedAbilities(item) {
  const seen = new Set();
  for ( let at = item; at && !seen.has(at); at = at.parent?.items?.get?.(at.flags?.wildpath?.grantedBy) ?? null ) {
    const raised = Object.entries(at.flags?.wildpath?.increases ?? {}).filter(([, points]) => Number(points) > 0).map(([ability]) => ability);
    if ( raised.length ) return raised;
    seen.add(at);
  }
  return [];
}

/**
 * `data` (rules, an Action's definition) with each `{type: "max", onlyIncreased: true, terms}` left only its terms of the
 * abilities in `raised` ("the ability increased by this feat"), so it is that ability's. One with no such term, or an Item that
 * records none (raised by hand), keeps the highest of them all. `data` itself when nothing asks.
 */
export function withIncreasedAbility(data, raised) {
  if ( !data || !raised.length || !JSON.stringify(data).includes('"onlyIncreased"') ) return data;
  const written = value => {
    if ( Array.isArray(value) ) return value.map(written);
    if ( !value || (typeof value !== "object") ) return value;
    const own = value.onlyIncreased ? (value.terms ?? []).filter(term => raised.includes(term?.ability)) : [];
    return Object.fromEntries(Object.entries(own.length ? {...value, terms: own} : value).map(([key, entry]) => [key, written(entry)]));
  };
  return written(data);
}
