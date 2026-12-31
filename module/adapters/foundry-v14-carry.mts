import {AUTOMATION_EVENT_TYPES} from "../helpers/automation-events.mjs";
import {collectionContents} from "../helpers/collections.mjs";
import {effectEndings, effectsFrom} from "../helpers/effect-sources.mjs";
import {parseEntityRef} from "../helpers/entity-refs.mjs";
import {createBoundedIdCache} from "../helpers/multiplayer-authority.mjs";
import {createFoundryV14TacticalGridAdapter, foundryTokenCreatureSize, standingAt} from "./foundry-v14-tactical-grid-adapter.mjs";
import {CREATURE_SIZE_ORDER, fieldDistance, fieldsToFeet, footprintDistance, offsetGridField} from "../helpers/grid-footprints.mjs";
import {forcedStepBlocker, walk, type PushScene, type PushToken} from "./foundry-v14-forced-movement.mjs";
import {blink, spaceBeside} from "./foundry-v14-teleport.mjs";
import {sceneCollision} from "./foundry-v14-walls.mjs";
import {mountOf, planeOf} from "./foundry-v14-creature-tokens.mjs";
/**
 * Carrying a creature along (2024 Heightened Focus' Step of the Wind: a `carried` effect from the mover). When a creature
 * finishes a voluntary move, or is interrupted in one, the active GM walks each creature carrying its `carried` effect
 * through the same steps, as forced movement: it spends none of that creature's Speed and provokes no Opportunity Attack,
 * and a lasting area it is carried into still sees it enter. It is the first consumer of the informational movement events
 * (`movement.completed`/`interrupted`, fired once, on the authority that committed the move).
 * shortcut: the carried creature stops at a wall, the Scene's edge or another living creature's space (forced movement's rules,
 * stricter than 5e's moving through an ally) and keeps its own elevation; upgrade with a route evaluation of its own.
 * shortcut: without an active GM, nothing is carried (as pushes and teleports).
 *
 * Dragging (2024 Grappled): the same for each creature the mover Grapples, whose Grappled says how far it holds (its
 * `sourceFar` ending's feet). It steps only when its grappler's step would leave it farther away than that: by the same
 * step, or, when that is blocked, into the space its grappler just left. One that can't follow stays, and the hold ends by
 * its own `sourceFar`. A grappler that ends its move higher or lower than its hold reaches takes the creature to its own
 * height; the hold is flagged `aloft`, so its end drops the creature (foundry-v14-falling's onFlightEnded).
 * Attached (a hold with `metadata.carriesGiver`: the creature that gave it clings to its bearer): the giver goes along with
 * its bearer's walks and pushes the same way, whatever its elevation; stopped on the way, it is set beside its bearer. A bearer
 * that is attached to another itself is moved by that one, so its own forced moves take nobody along (no two follow each other for ever).
 * shortcut: a bearer that teleports leaves it behind; give the hold a `sourceFar` ending when that should end it.
 *
 * Riding along (vehicles-and-mythic.md, owner's Q6): when a vehicle (an Actor with an `aboard` list) finishes a voluntary
 * move, every other Token standing wholly on the spaces it set out from moves with it by the same offset, at once, as a
 * forced move: no Speed spent, no Opportunity Attack. Its deck shares spaces (`occupancy.share`), so nothing blocks it.
 * What it Grapples off its deck (the Apparatus of the Crab's claws) it drags as any grappler does.
 * One that rises or comes down takes them up or down as far; a creature with room between it and the deck isn't aboard.
 * shortcut: the riders jump to the end (no walls or edges checked on the way); upgrade with the
 * carried creatures' step-by-step route when a vehicle's walls matter.
 */

type Data = Record<string, unknown>;
interface Point {x: number; y: number}
interface CarryActor {uuid?: string; effects?: object | null; statuses?: Set<string>; system?: {aboard?: unknown};
  getStatistic?(domains: string[]): {totalModifier?: number} | null}
interface CarryToken extends PushToken {actor?: CarryActor | null}
interface Hold {statuses?: Set<string>; flags?: {wildpath?: {conditionEffect?: {metadata?: {dragsFree?: boolean; carriesGiver?: boolean}}}}; update?(data: Data): Promise<unknown>}
interface Levels {bottom: number; top: number}
interface Footprint {fields: Data[]; anchor: Data; topology: string; levels?: Levels}
interface CarryEvent {type?: string; data?: {movementId?: string; movementKind?: string; tokenRef?: string; completedAnchors?: Data[];
  origin?: {footprint?: {fields?: Data[]; levels?: Levels}}; actualDestination?: {footprint?: {fields?: Data[]; levels?: Levels}}}}
interface GridAdapter {
  fieldToCenterPoint(field: Data): {ok: boolean; point?: Point};
  fieldToOffset(field: Data): {ok: boolean; offset?: {i: number; j: number}};
  tokenToFootprint(token: unknown): {ok: boolean; footprint?: Footprint};
}

const ENDS = new Set<string>([AUTOMATION_EVENT_TYPES.MOVEMENT_COMPLETED, AUTOMATION_EVENT_TYPES.MOVEMENT_INTERRUPTED]);
const key = (offset: {i: number; j: number}) => `${offset.i}.${offset.j}`;
const feetPerField = (scene: unknown) => Number((scene as {grid?: {distance?: number}} | null)?.grid?.distance) || 5;
/** How many spaces lie between two heights, 0 when they meet: a creature of `a` stands so far above or below one of `b`. */
const gap = (a: Levels | undefined, b: Levels | undefined) => ((a && b) ? Math.max(a.bottom - b.top, b.bottom - a.top, 0) : 0);
const apart = (a: Data[], b: Data[], topology: string) => footprintDistance({topology, fields: a} as never, {topology, fields: b} as never);

/** The creatures `mover` Grapples with a hold that says its reach, on its Scene and plane: `{token, feet, holds}`. */
function grappledBy(mover: CarryToken | null | undefined, game: unknown) {
  if ( !mover?.actor || !mover.parent?.tokens ) return [];
  return (collectionContents(mover.parent.tokens) as CarryToken[]).flatMap(token => {
    const grappled = (effect: Hold) => effect.statuses?.has("grappled");
    if ( (token === mover) || !token.actor || !(collectionContents(token.actor.effects) as Hold[]).some(grappled)
      || (planeOf(token.actor) !== planeOf(mover.actor)) ) return [];
    const holds = (effectsFrom(token.actor, mover.actor, game as never) as Hold[]).filter(grappled);
    const feet = Math.max(...holds.flatMap(effect => effectEndings(effect)).filter(ending => ending.when === "sourceFar").map(ending => Number(ending.feet)));
    return Number.isFinite(feet) ? [{token, feet, holds}] : [];
  });
}

/** Whether `giver`'s creature is attached to `bearer`'s: a hold it gave that takes it along. */
const attachedTo = (giver: CarryToken, bearer: CarryToken, game: unknown) => (giver !== bearer) && (effectsFrom(bearer.actor, giver.actor, game as never) as Hold[])
  .some(hold => hold.flags?.wildpath?.conditionEffect?.metadata?.carriesGiver === true);

/**
 * Whether a step of `mover` ending on `fields`, at `levels`, drags a creature it Grapples at a cost (2024: each foot costs 1 extra foot,
 * unless the creature is Tiny or two or more sizes smaller), for the authority and the ruler; null when no step can. A
 * Modifier on the mover spares it: `grapple.drag` (a Bugbear), or `grapple.drag.smaller` for a creature its size or
 * smaller (Fast Wrestler). So does the hold's own `metadata.dragsFree` (a Shambling Mound's Engulf).
 * shortcut: judged from where the creature stands as the move starts, so doubling back past it costs nothing extra; upgrade
 * when a step cost policy may remember the steps before it.
 */
export function dragPolicy(mover: CarryToken | null | undefined, {game=(globalThis as {game?: unknown}).game}: {game?: unknown} = {}):
  ((fields: Data[], levels?: Levels) => boolean) | null {
  const sizeOf = (token: unknown) => CREATURE_SIZE_ORDER.indexOf((foundryTokenCreatureSize as (token: unknown) => string)(token) as never);
  const has = (domain: string) => (Number(mover?.actor?.getStatistic?.([domain])?.totalModifier) || 0) > 0;
  const held = grappledBy(mover, game).filter(({token, holds}) => {
    const [own, size] = [sizeOf(mover), sizeOf(token)];
    return (size !== 0) && (own - size < 2) && !holds.some(hold => hold.flags?.wildpath?.conditionEffect?.metadata?.dragsFree)
      && !has("grapple.drag") && !((size <= own) && has("grapple.drag.smaller"));
  });
  if ( !held.length ) return null;
  const scene = mover!.parent;
  const adapter = createFoundryV14TacticalGridAdapter({scene} as never) as unknown as GridAdapter;
  const places = held.flatMap(({token, feet}) => {
    const footprint = adapter.tokenToFootprint(token).footprint;
    return footprint ? [{footprint, feet}] : [];
  });
  return (fields, levels) => places.some(({footprint, feet}) => fieldsToFeet(Math.max(apart(fields, footprint.fields, footprint.topology),
    gap(levels, footprint.levels)), feetPerField(scene)) > feet);
}

export function createFoundryCarry({game}: {game: {user?: {id?: string}; users?: {activeGM?: {id?: string} | null};
  scenes?: {get(id: string): PushScene | undefined}}}) {
  const isActiveGM = () => Boolean(game.user?.id) && (game.users?.activeGM?.id === game.user?.id);

  // One carry at a time: each reads its creatures where the one before left them (a monk's quick second move).
  let queue: Promise<unknown> = Promise.resolve();
  /** Whether each of the last moves took a creature along; one that failed midway may have. */
  const taken = createBoundedIdCache();
  function onMovementEvent(event: CarryEvent) {
    const run = queue.then(() => carry(event), () => carry(event));
    queue = run.catch(() => undefined);
    if ( ENDS.has(String(event?.type)) ) taken.add(`${event.data?.tokenRef}:${event.data?.movementId}`,
      run.then(moved => moved.length > 0, () => true) as never);
    return run;
  }

  /** Whether this move of a Token carried, dragged or drove another along, once its carry has run. */
  async function tookAlong(tokenRef: string, movementId: string): Promise<boolean> {
    return Boolean(await taken.get(`${tokenRef}:${movementId}`));
  }

  /** Once every carry has run, those queued meanwhile too: whoever is carried or dragged stands beside its carrier. */
  async function settled() {
    for ( let last; last !== queue; ) await (last = queue);
  }

  async function carry(event: CarryEvent) {
    const data = event?.data;
    // Only its own walking carries anyone, but a push takes along those attached to it.
    if ( !ENDS.has(String(event?.type)) || !["voluntary", "forced"].includes(String(data?.movementKind)) || !data || !isActiveGM() ) return [];
    const pushed = data.movementKind === "forced";
    const ref = parseEntityRef(data.tokenRef);
    const scene = ref.ok ? game.scenes?.get(String(ref.scope)) : undefined;
    const carrier = scene?.tokens.get(String(ref.id)) as CarryToken | undefined;
    const anchors = data.completedAnchors ?? [];
    if ( !scene || !carrier?.actor || (anchors.length < 2) ) return [];
    const others = [...scene.tokens as Iterable<CarryToken>].filter(token => token !== carrier);
    if ( pushed && others.some(other => attachedTo(carrier, other, game)) ) return [];
    const attached = others.filter(token => attachedTo(token, carrier, game));
    if ( pushed && !attached.length ) return [];
    const moved: CarryToken[] = !pushed && Array.isArray(carrier.actor.system?.aboard) ? await rideAlong(scene, carrier, data) : [];
    const carried = pushed ? [] : others.filter(token => !moved.includes(token) && !attached.includes(token) && effectsFrom(token.actor, carrier.actor, game)
      .some((effect: {statuses?: Set<string>}) => effect.statuses?.has("carried")));
    const held = pushed ? [] : grappledBy(carrier, game).filter(({token}) => !carried.includes(token) && !attached.includes(token) && !moved.includes(token));
    if ( !carried.length && !held.length && !attached.some(token => !moved.includes(token)) ) return moved;
    // A gridless Scene has no tactical anchors to follow: nothing is carried there.
    const adapter = createFoundryV14TacticalGridAdapter({scene}) as GridAdapter;
    const points = anchors.map(anchor => adapter.fieldToCenterPoint(anchor).point);
    const carrierSpace = (data.actualDestination?.footprint?.fields ?? []).map(field => adapter.fieldToOffset(field).offset);
    if ( points.some(point => !point) || carrierSpace.some(offset => !offset) ) return moved;
    const [start] = points as Point[];
    const origin = data.origin?.footprint;
    const occupied = new Set(carrierSpace.map(offset => key(offset!)));
    const onCarrier = (token: CarryToken, position: Point) =>
      (token.getOccupiedGridSpaceOffsets?.(position) ?? []).some(offset => occupied.has(key(offset)));
    /** Whether the carrier ended its move more than `feet` above or below a creature at `levels`. */
    const outOfHeight = (levels: Levels | undefined, feet: number) => {
      const own = data.actualDestination?.footprint?.levels;
      return Boolean(own && levels) && (fieldsToFeet(gap(own, levels), feetPerField(scene)) > feet);
    };
    const itsElevation = () => data.actualDestination!.footprint!.levels!.bottom * feetPerField(scene);
    // Only a creature still beside its carrier where the move began: one left behind (a wall stopped it, its carrier was
    // pushed or teleported) is no longer moved with it. Its height says nothing: one carried keeps its own, one attached is held on.
    const besideFields = (token: CarryToken, fields: Data[] | undefined) => {
      const footprint = adapter.tokenToFootprint(token).footprint;
      return Boolean(fields?.length && footprint) && (fieldsToFeet(apart(fields!, footprint!.fields, footprint!.topology), feetPerField(scene)) <= 5);
    };
    for ( const token of [...carried, ...attached.filter(token => !moved.includes(token))].filter(token => besideFields(token, origin?.fields)) ) {
      // It passes through its carrier's spaces on the way, but never stops on the one the carrier ends in.
      const blocked = forcedStepBlocker(scene, token, {except: [carrier]});
      const waypoints: (Point & {elevation?: number})[] = [];
      const from = standingAt(token);
      let at: Point = {x: from.x, y: from.y};
      for ( const point of (points as Point[]).slice(1) ) {
        const next = {x: from.x + point.x - start!.x, y: from.y + point.y - start!.y};
        // Its carrier went straight up or down.
        if ( (next.x === at.x) && (next.y === at.y) ) continue;
        if ( blocked(token.getCenterPoint(at), token.getCenterPoint(next), next, at) ) break;
        waypoints.push(next);
        at = next;
      }
      while ( waypoints.length && onCarrier(token, waypoints.at(-1)!) ) waypoints.pop();
      const clings = attached.includes(token);
      const height = (clings && outOfHeight(adapter.tokenToFootprint(token).footprint?.levels, 5)) ? {elevation: itsElevation()} : {};
      if ( waypoints.length ) {
        waypoints.push({...waypoints.pop()!, ...height});
        await walk(token, waypoints);
      }
      const left = clings && !besideFields(token, data.actualDestination?.footprint?.fields);
      if ( left ) {
        const collides = sceneCollision(scene as never, {token: token as never});
        const centre = carrier.getCenterPoint(standingAt(carrier));
        const beside = spaceBeside(token as never, carrier as never, position => !collides(centre, token.getCenterPoint(position), {type: "move"}));
        if ( beside ) await blink(token, {...beside, ...height}, "forced");
      } else if ( !waypoints.length && ("elevation" in height) ) await blink(token, {x: from.x, y: from.y, ...height}, "forced");
      else if ( !waypoints.length ) continue;
      moved.push(token);
    }

    for ( const {token, feet, holds} of held ) {
      const footprint = adapter.tokenToFootprint(token).footprint;
      if ( !footprint || !origin?.fields ) continue;
      const {topology} = footprint;
      const beyond = (a: Data[], b: Data[]) => fieldsToFeet(apart(a, b, topology), feetPerField(scene)) > feet;
      const axes = ("q" in footprint.anchor) ? ["q", "r"] : ["x", "y"];
      const shifted = (fields: Data[], from: Data, to: Data) => fields.map(field => offsetGridField(field as never,
        Object.fromEntries(axes.map(axis => [axis, Number(to[axis]) - Number(from[axis])])) as never, topology as never) as unknown as Data);
      let [mover, fields, anchor] = [origin.fields, footprint.fields, footprint.anchor];
      // Left behind before this move: the hold's own ending judges it.
      if ( beyond(mover, fields) ) continue;
      const blocked = forcedStepBlocker(scene, token, {except: [carrier]});
      const waypoints: (Point & {elevation?: number})[] = [];
      let at: Point = {x: standingAt(token).x, y: standingAt(token).y};
      let follows = true;
      for ( const [index, to] of anchors.entries() ) {
        if ( !index ) continue;
        const from = anchors[index - 1]!;
        mover = shifted(mover, from, to);
        if ( !beyond(mover, fields) ) continue;
        const ways = [[from, to], ...((fieldDistance(anchor as never, from as never, topology as never) === 1) ? [[anchor, from]] : [])] as [Data, Data][];
        const step = ways.map(([start, end]) => {
          const [a, b] = [start, end].map(field => adapter.fieldToCenterPoint(field).point);
          return {start, end, next: (a && b) ? {x: at.x + b.x - a.x, y: at.y + b.y - a.y} : null};
        }).find(({next}) => next && !blocked(token.getCenterPoint(at), token.getCenterPoint(next), next, at));
        if ( !step ) {
          follows = false;
          break;
        }
        [anchor] = shifted([anchor], step.start, step.end) as [Data];
        fields = shifted(fields, step.start, step.end);
        at = step.next!;
        waypoints.push(at);
      }
      while ( waypoints.length && onCarrier(token, waypoints.at(-1)!) ) waypoints.pop();
      const lifted = follows && outOfHeight(footprint.levels, feet);
      if ( !waypoints.length && !lifted ) continue;
      if ( lifted ) {
        for ( const hold of holds ) await hold.update?.({"flags.wildpath.aloft": true});
        waypoints.push({...(waypoints.pop() ?? at), elevation: itsElevation()});
      }
      await walk(token, waypoints);
      moved.push(token);
    }
    return moved;
  }

  /** A vehicle's riders: each Token standing wholly on its starting spaces, moved by the vehicle's own offset. */
  async function rideAlong(scene: PushScene, vehicle: CarryToken, data: NonNullable<CarryEvent["data"]>) {
    const adapter = createFoundryV14TacticalGridAdapter({scene}) as GridAdapter;
    const anchors = data.completedAnchors ?? [];
    const [start, end] = [anchors[0], anchors.at(-1)].map(anchor => adapter.fieldToCenterPoint(anchor!).point);
    const deck = new Set((data.origin?.footprint?.fields ?? []).map(field => `${field.x}.${field.y}`));
    if ( !start || !end || !deck.size ) return [];
    const [before, after] = [data.origin?.footprint?.levels, data.actualDestination?.footprint?.levels];
    const climbed = (before && after) ? (after.bottom - before.bottom) * feetPerField(scene) : 0;
    const riders = [...scene.tokens as Iterable<CarryToken>].filter(token => {
      // A rider goes with its mount (foundry-v14-mounts).
      if ( (token === vehicle) || mountOf(token) ) return false;
      const {fields = [], levels} = adapter.tokenToFootprint(token).footprint ?? {};
      return fields.length > 0 && (gap(levels, before) <= 1) && fields.every(field => deck.has(`${field.x}.${field.y}`));
    });
    // The one furthest along the way first, so none lands where another still stands.
    const ahead = (token: CarryToken) => (standingAt(token).x * (end.x - start.x)) + (standingAt(token).y * (end.y - start.y));
    const moved = [];
    for ( const token of riders.sort((a, b) => ahead(b) - ahead(a)) ) {
      const from = standingAt(token);
      const to = {x: from.x + end.x - start.x, y: from.y + end.y - start.y, ...(climbed ? {elevation: (Number(from.elevation) || 0) + climbed} : {})};
      // One jump, so a teleport's kind: a forced move must walk adjacent steps (found live: the jump was refused).
      await blink(token, to);
      moved.push(token);
    }
    return moved;
  }

  return {onMovementEvent, settled, tookAlong};
}
