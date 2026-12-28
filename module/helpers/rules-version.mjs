/**
 * Which change rules are at: what is kept for one reading (a creature's auras, where the creatures around it stand) stays
 * good while this is the same. It moves with a creature prepared, a Token made, moved or deleted, and a Scene, combat or
 * setting changed (WildPathActor's prepareData, wildpath.mjs's hooks).
 */
let version = 0;
export function invalidateRules() { version++; }
export function rulesVersion() { return version; }
