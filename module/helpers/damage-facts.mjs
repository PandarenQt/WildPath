/**
 * What an event tells of damage (`event.data`, and each creature's own in `event.data.relations.<Token id>`), from the
 * damage results it is about: `damage` (every type together), `damageByType` (each type dealt) and `dice` (the faces its
 * damage dice show; a typed total several faces could make tells their number and sum alone; absent for unrolled or fixed damage).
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
 * What a healing plan gave its creature: `amount`, the Hit Points it regained once committed (what landed, as the creature's
 * own rules may change the write), and `overheal`, what its maximum left over. A 2014 form's are its Temporary Hit Points.
 * shortcut: what a creature's own rules add to or scale healing by counts in `amount` alone, never in `overheal` (one that
 * halves it leaves `overheal` too high); have receiveHealing tell it when a rule needs it.
 */
export function regainedOf(plan) {
  if ( !plan || (plan.ok === false) || plan.metadata?.notHealing ) return {amount: 0, overheal: 0};
  const {form, healingResult} = plan.metadata ?? {};
  const asked = askedOf(plan);
  if ( form ) {
    const amount = plan.temporary ? Math.max(plan.temporary.to - plan.temporary.from, 0) : 0;
    return {amount, overheal: healingResult ? Math.max(asked - amount, 0) : 0};
  }
  const to = Number(plan.landed ?? plan.to) || 0;
  const amount = Math.max(to - (Number(plan.from) || 0), 0);
  return {amount, overheal: (to >= Number(plan.max)) ? Math.max(asked - amount, 0) : 0};
}

/** The Hit Points a healing plan was to give, Temporary Hit Points apart. */
const askedOf = ({amount, metadata}) => (metadata?.form ? Math.max((Number(metadata.healingResult?.total) || 0)
  - (Number(metadata.healingResult?.byHealingType?.temporary) || 0), 0) : Number(amount) || 0);

/**
 * What an Action's own healing came to (`event.data.healing`), from its healing plans `{target, plan}` as they committed:
 * `total` before any maximum, the `amount` regained and the `overheal`, over every creature and per creature (`targets`),
 * and its `dice` as damage tells them. Null when it healed nobody (Temporary Hit Points are no healing).
 */
export function healingFacts(entries) {
  const healing = entries.filter(({plan}) => plan && (plan.ok !== false) && (askedOf(plan) > 0));
  if ( !healing.length ) return null;
  const targets = healing.map(({target, plan}) => ({actorId: target?.actorId ?? null, tokenId: target?.tokenId ?? null, ...regainedOf(plan)}));
  const sum = key => targets.reduce((total, target) => total + target[key], 0);
  const dice = diceFacts(healing.flatMap(({plan}) => (plan.metadata?.healingResult?.components ?? []).filter(component => component?.healingType !== "temporary")));
  return {total: healing.reduce((total, {plan}) => total + askedOf(plan), 0), amount: sum("amount"), overheal: sum("overheal"), targets, ...(dice ? {dice} : {})};
}

/**
 * The faces of rolled damage or healing components' dice: every die's facts (facesFacts) at the top, the weapon's own dice under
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
    const known = shownDice(component.metadata);
    // Faces nobody told: one entry with the dice's number and sum.
    const shown = known.length ? known : typedSum(component.metadata);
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
  const {number, faces, total} = typedFormula(rollResult) ?? {};
  if ( !number && !rerolledFaces ) return [];
  const shown = rerolledFaces ?? ((number === 1) ? [total] : [1, faces].filter(face => total === (face * number)).flatMap(face => Array(number).fill(face)));
  return shown.length ? [{faces, results: shown.map(result => ({result}))}] : [];
}

/** A typed total whose faces are not known, as one entry `{count, sum}`, or none: rerolled or compound dice tell nothing. */
function typedSum({rollResult, rerolledFaces}) {
  const typed = (rerolledFaces || (rerolledFaces === null) || rollResult?.dice?.length) ? null : typedFormula(rollResult);
  return typed ? [{count: typed.number, sum: typed.total}] : [];
}

/** The number of dice, their faces and their sum in a typed total of one kind of die (`2d6 + 3`), or null. */
function typedFormula(rollResult) {
  const [, count, die, sign, flat] = /^(\d+)d(\d+)(?: ([+-]) (\d+))?$/.exec(rollResult?.formula ?? "") ?? [];
  const total = Number(rollResult?.total) - (Number(flat ?? 0) * ((sign === "-") ? -1 : 1));
  return (count && (rollResult?.total != null) && Number.isFinite(total)) ? {number: Number(count), faces: Number(die), total} : null;
}

/**
 * `{count, total, first, highest, lowest, maximum, same, shows}`: how many dice, their sum, the first one's face, the
 * highest and lowest, how many show their own maximum, the most showing one same number (2: doubles) and how many show each
 * number (`shows.4`). `count` and `total` count dice whose faces are not known (typedSum) too; the rest reads the known ones,
 * and is absent with none.
 */
function facesFacts(entries) {
  const unknown = entries.filter(entry => entry.sum != null);
  const dice = entries.filter(entry => entry.sum == null);
  const faces = dice.map(die => die.face);
  const [count, total] = unknown.reduce(([number, sum], entry) => [number + entry.count, sum + entry.sum],
    [faces.length, faces.reduce((sum, face) => sum + face, 0)]);
  if ( !faces.length ) return {count, total};
  const shows = {};
  for ( const face of faces ) shows[face] = (shows[face] ?? 0) + 1;
  return {count, total, first: faces[0], highest: Math.max(...faces),
    lowest: Math.min(...faces), maximum: dice.filter(die => die.face === die.faces).length, same: Math.max(...Object.values(shows)), shows};
}
