/**
 * The day's food and water of a journey (world setting `travelSupplies`, off by default). Gear says what it is
 * (`system.supply`: "food" or "water") and how many of it a creature uses in a day (`system.supplyPerDay`): a ration 1, a
 * pint of water 8.
 */
export const SUPPLY_KINDS = Object.freeze(["food", "water"]);
const DAY = 24 * 3600;

const suppliesOf = (actor, kind) => [...(actor.items ?? [])].filter(item => (item.type === "gear") && (item.system?.supply === kind) && (item.system.quantity > 0));

/** What of `items` one creature uses in a day (`Map` item → count), of what `left` says is still there; null when it is too little. */
function dayOf(items, left) {
  const used = new Map();
  // In days; the margin is for eighths and thirds that don't add up to a clean 1.
  let need = 1;
  for ( const item of items ) {
    if ( need < 1e-9 ) break;
    const perDay = Math.max(item.system.supplyPerDay ?? 1, 1);
    const count = Math.min(left.get(item) ?? item.system.quantity, Math.ceil((need * perDay) - 1e-9));
    if ( count > 0 ) used.set(item, count);
    need -= count / perDay;
  }
  return (need < 1e-9) ? used : null;
}

/**
 * What `eaters` use of the supplies `actors` carry, each its own first, then what the others have over: how many are left of
 * each used Item (`Map`), and who goes without enough food or water.
 */
export function daysMeals(eaters, actors=eaters) {
  const left = new Map();
  const hungry = new Set();
  for ( const kind of SUPPLY_KINDS ) {
    const take = (eater, items) => {
      const used = dayOf(items, left);
      for ( const [item, count] of used ?? [] ) left.set(item, (left.get(item) ?? item.system.quantity) - count);
      return Boolean(used);
    };
    for ( const eater of eaters.filter(actor => !take(actor, suppliesOf(actor, kind))) ) {
      const others = actors.filter(actor => actor !== eater).flatMap(actor => suppliesOf(actor, kind));
      if ( !take(eater, [...suppliesOf(eater, kind), ...others]) ) hungry.add(eater);
    }
  }
  return {left, hungry: eaters.filter(eater => hungry.has(eater))};
}

/**
 * The day's food and water of `actors` on a journey from `now` to `until` (world time), once in 24 hours
 * (`flags.wildpath.fedAt`, when its last day of supplies began). One of `foraged` finds its own; one without enough food or
 * water gains 1 Exhaustion level, unless it is immune. The dead need none. Returns the names of those who gained it,
 * or null while everyone's last day of supplies still lasts.
 */
export async function eatAndDrink({actors, now, until, foraged=[]}) {
  const since = actor => until - (actor.flags?.wildpath?.fedAt ?? -Infinity);
  const due = actors.filter(actor => !actor.statuses?.has?.("dead") && ((since(actor) > DAY) || (since(actor) < 0)));
  if ( !due.length ) return null;
  const {left, hungry} = daysMeals(due.filter(actor => !foraged.includes(actor)), actors);
  for ( const [item, quantity] of left ) await item.update({"system.quantity": quantity});
  for ( const actor of due ) {
    // The day's next one begins when the last is used up, or now after days without travel.
    const last = actor.flags?.wildpath?.fedAt ?? -Infinity;
    await actor.setFlag("wildpath", "fedAt", (last + DAY > now) && (last + DAY <= until) ? last + DAY : now);
  }
  const worn = hungry.filter(actor => !actor.getConditionImmunities?.().includes("exhaustion"));
  for ( const actor of worn ) await actor.toggleCondition("exhaustion");
  return worn.map(actor => actor.name);
}

/**
 * How many camp supplies one of a gear Item is worth on a Long Rest (the `campSupplies` world setting, after Baldur's Gate
 * 3): its own `system.campSupplies`, else 10 for a day's food; water and anything else none.
 */
export const campValue = ({system}) => system?.campSupplies ?? ((system?.supply === "food") ? 10 / Math.max(system.supplyPerDay ?? 1, 1) : 0);

/**
 * What the characters among `sleepers` need of camp supplies for a Long Rest at `each` a head, how much `carriers` have, and,
 * when it is enough, how many are left of each Item used (`Map`); `left` null when it is too little: then none is used. Whole
 * Items: the largest that fit first, then the smallest that covers the rest. Null when nobody needs any.
 */
export function campMeal(sleepers, each, carriers=sleepers) {
  const need = each * sleepers.filter(actor => actor.type === "character").length;
  if ( !(need > 0) ) return null;
  const stock = carriers.flatMap(actor => [...(actor.items ?? [])]).filter(item => (item.type === "gear") && (item.system?.quantity > 0) && (campValue(item) > 0))
    .sort((a, b) => campValue(b) - campValue(a));
  const have = stock.reduce((sum, item) => sum + (campValue(item) * item.system.quantity), 0);
  // The margin is for eighths and thirds that don't add up to a clean number.
  if ( have < need - 1e-6 ) return {need, have, left: null};
  const left = new Map();
  let open = need;
  for ( const item of stock ) {
    const count = Math.min(item.system.quantity, Math.floor((open + 1e-6) / campValue(item)));
    if ( count > 0 ) left.set(item, item.system.quantity - count);
    open -= count * campValue(item);
  }
  // What is still open is less than one of any Item that has some left: the smallest of those.
  const last = (open > 1e-6) ? stock.findLast(item => (left.get(item) ?? item.system.quantity) > 0) : null;
  if ( last ) left.set(last, (left.get(last) ?? last.system.quantity) - 1);
  return {need, have, left};
}
