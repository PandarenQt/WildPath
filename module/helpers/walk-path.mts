/**
 * The cheapest way over a grid from `start` to the first place that `arrives`, at most `most` feet (A*). Foundry's own
 * path finding follows a straight line and stops at the first wall. Pure: the caller tells a place's neighbours, what a
 * step costs (null: it can't be taken) and how far there is at least left to go. Null when there is no such way.
 */
export function findWalk<Place>({start, key, neighbours, stepCost, arrives, toGo, most, tries=800}: {
  start: Place; key: (place: Place) => string; neighbours: (place: Place) => Place[];
  stepCost: (from: Place, to: Place) => number | null; arrives: (place: Place) => boolean; toGo: (place: Place) => number;
  most: number; tries?: number}): {places: Place[]; cost: number} | null {
  interface Step {place: Place; cost: number; total: number; from: Step | null}
  const open: Step[] = [{place: start, cost: 0, total: toGo(start), from: null}];
  const best = new Map<string, number>([[key(start), 0]]);
  // shortcut: `tries` places at most, so a fast flyer shut in by walls does not freeze the page; a way beyond is not found.
  for ( let tried = 0; open.length && (tried < tries); tried++ ) {
    let at = 0;
    for ( let index = 1; index < open.length; index++ ) if ( open[index]!.total < open[at]!.total ) at = index;
    const step = open.splice(at, 1)[0]!;
    if ( step.cost > (best.get(key(step.place)) ?? Infinity) ) continue;
    if ( step.from && arrives(step.place) ) {
      const places: Place[] = [];
      for ( let each: Step | null = step; each; each = each.from ) places.unshift(each.place);
      return {places, cost: step.cost};
    }
    for ( const place of neighbours(step.place) ) {
      const paid = stepCost(step.place, place);
      if ( paid === null ) continue;
      const cost = step.cost + paid;
      const total = cost + toGo(place);
      if ( (total > most) || (cost >= (best.get(key(place)) ?? Infinity)) ) continue;
      best.set(key(place), cost);
      open.push({place, cost, total, from: step});
    }
  }
  return null;
}
