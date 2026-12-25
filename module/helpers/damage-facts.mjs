/**
 * What an event tells of damage (`event.data`, and each creature's own in `event.data.relations.<Token id>`), from the
 * damage results it is about: `damage` (every type together), `damageByType` (each type dealt) and `dice` (the faces its
 * damage dice show, absent when that is not known: a typed total several faces could make, unrolled or fixed damage).
 * @param {object[]} results  damage results, `{byDamageType, components}`
 */
export function damageFacts(results) {
  const damageByType = {};
  for ( const result of results ) for ( const [type, amount] of Object.entries(result?.byDamageType ?? {}) ) {
    if ( Number(amount) > 0 ) damageByType[type] = (damageByType[type] ?? 0) + Number(amount);
  }
  const dice = diceFacts(results.flatMap(result => result?.components ?? []));
  return {damage: Object.values(damageByType).reduce((sum, amount) => sum + amount, 0), damageByType, ...(dice ? {dice} : {})};
}

/**
 * The faces of rolled damage components' dice: every die's facts (facesFacts) at the top, the weapon's own dice under
 * `weapon`, and each part's under `parts.<id>`: its component id, or its rule's id for extra damage (a `.` in it is a `-`,
 * as a path splits there). A shared roll counts once however many creatures took it.
 */
function diceFacts(components) {
  const seen = new Set();
  const all = [], weapon = [], parts = {};
  for ( const component of components ) {
    const roll = component?.metadata?.rollRequestId;
    // A penalty's dice (`subtract`) are not damage dice.
    if ( !roll || component.metadata.subtract || seen.has(roll) ) continue;
    seen.add(roll);
    const shown = shownDice(component.metadata);
    if ( !shown.length ) continue;
    all.push(...shown);
    if ( component.provenance === "weapon-base" ) weapon.push(...shown);
    // A Critical Hit's dice rolled apart (withCriticalDice) are their part's.
    const id = String(component.metadata.ruleId ?? component.id ?? "").replace(/:critical$/, "").replaceAll(".", "-");
    (parts[id] ??= []).push(...shown);
  }
  if ( !all.length ) return null;
  return {...facesFacts(all), ...(weapon.length ? {weapon: facesFacts(weapon)} : {}),
    parts: Object.fromEntries(Object.entries(parts).map(([id, dice]) => [id, facesFacts(dice)]))};
}

/** A rolled component's dice that count, `{face, faces}`: a die rolled again or dropped is not one of them. */
function shownDice({rollResult, rerolledFaces}) {
  // Rerolled by a total alone: which die shows what is not known.
  if ( rerolledFaces === null ) return [];
  return (rollResult?.dice?.length ? rollResult.dice : typedDice(rollResult, rerolledFaces)).flatMap((die, index) => (die.results ?? [])
    .map((result, at) => ({face: Number((index === 0 ? rerolledFaces?.[at] : null) ?? result?.result), faces: Number(die.faces),
      counts: (result?.active !== false) && (result?.result != null)}))
    .filter(entry => entry.counts && Number.isFinite(entry.face)));
}

/** The dice of a typed total when only one answer is possible: a single die, or every die at its lowest or highest. */
function typedDice(rollResult, rerolledFaces) {
  const [, count, die, sign, flat] = /^(\d+)d(\d+)(?: ([+-]) (\d+))?$/.exec(rollResult?.formula ?? "") ?? [];
  const number = Number(count), faces = Number(die);
  const total = Number(rollResult?.total) - (Number(flat ?? 0) * ((sign === "-") ? -1 : 1));
  const shown = rerolledFaces ?? ((number === 1) ? [total] : [1, faces].filter(face => total === (face * number)).flatMap(face => Array(number).fill(face)));
  return shown.length ? [{faces, results: shown.map(result => ({result}))}] : [];
}

/**
 * `{count, total, first, highest, lowest, maximum, same, shows}`: how many dice, their sum, the first one's face, the
 * highest and lowest, how many show their own maximum, the most showing one same number (2: doubles) and how many show each
 * number (`shows.4`).
 */
function facesFacts(dice) {
  const faces = dice.map(die => die.face);
  const shows = {};
  for ( const face of faces ) shows[face] = (shows[face] ?? 0) + 1;
  return {count: faces.length, total: faces.reduce((sum, face) => sum + face, 0), first: faces[0], highest: Math.max(...faces),
    lowest: Math.min(...faces), maximum: dice.filter(die => die.face === die.faces).length, same: Math.max(...Object.values(shows)), shows};
}
