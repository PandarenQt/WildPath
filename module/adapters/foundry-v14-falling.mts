import {runAuthorityAction} from "./foundry-v14-automation-dispatcher.mjs";
import {creatureToken, deadCreature, goesWithDeath, mountOf, ridersOf} from "./foundry-v14-creature-tokens.mjs";
import {creaturesUnder} from "./foundry-v14-forced-movement.mjs";
import {areaBarsLanding} from "./foundry-v14-persistent-areas.mjs";
import {centreOf, standingAt} from "./foundry-v14-tactical-grid-adapter.mjs";
import {blink, teleportDestination} from "./foundry-v14-teleport.mjs";
import {sceneCollision} from "./foundry-v14-walls.mjs";
import {relationsToSource} from "./foundry-v14-reaction-provider.mjs";
import {rolledTargets} from "../helpers/forced-movement.mjs";
import {gmNotice} from "../helpers/gm-notice.mjs";
import {collectionContents} from "../helpers/collections.mjs";

/**
 * Falling (2024, G6): a creature above the floor of its Level, or above the deck of a vehicle under it (landingOf), that gets Prone, or a condition that takes its Speed to
 * 0, falls unless it can hover (a `GrantMovement` with `hover`). So does a flyer that gets Incapacitated or dies, or whose
 * last Fly Speed ends with its effect (onFlightEnded), one that a push takes off a vehicle's deck, and those aboard a vehicle
 * destroyed (it falls with them) or deleted (onDeckGone). The active GM drops its Token to the floor as forced
 * movement, then resolves the fall as an authority Action: 1d6 Bludgeoning per 10 feet fallen (20d6 at most), and Prone.
 * Creatures falling at once come down together and are hurt one after another, so a reaction to one fall
 * (`rider.otherFalls`: Feather Fall, up to five creatures) spares those still to come.
 * An Action with `fall: {feet}` drops the creatures it acts on into an opening below them (an Earthquake's fissure, a
 * pit) the same way (afterResolution).
 * A creature's own rules change its fall: feet that do not count (`fall.ignored`) and how far it glides (`fall.glide`: feet for each
 * foot it falls, to a space its player picks). `fall.landed` tells its Triggers how far it fell and whom it landed on.
 * An effect may hold a creature up (a flying `GrantMovement` with `aloft`): raised as the effect comes (onLifted), kept up while it
 * lasts, dropped as it ends, unhurt with `safeDescent` (onFlightEnded).
 */

type Data = Record<string, unknown>;
interface Point {x: number; y: number}
interface FlightRule {type?: string; data?: {mode?: string; safeDescent?: boolean; aloft?: number}}
interface FallToken {
  id: string; name?: string; flags?: unknown; elevation?: number; _source?: {elevation?: number}; level?: string | null;
  parent?: {id: string; levels?: {get(id: string): {elevation?: {bottom?: number | null}} | undefined}} | null;
  update(data: Data, operation?: Data): Promise<unknown>;
}
interface FallActor {
  uuid: string; type?: string; isToken?: boolean; statuses?: Iterable<string>; token?: FallToken | null;
  getDependentTokens?(options: {linked?: boolean; concreteOnly?: boolean}): FallToken[];
  getGrantedMovement?(): Array<{mode?: string; hover?: boolean}>;
  getStatistic?(domains: string[], options?: Data): {totalModifier?: number} | null;
}
type Faller = Pick<FallActor, "uuid" | "isToken" | "statuses" | "getStatistic">;

/** Conditions that make a flying creature fall: Prone, and those that take its Speed to 0. */
export const FALLING_CONDITIONS = Object.freeze(["prone", "grappled", "restrained", "paralyzed", "petrified", "stunned", "unconscious"]);
/** Those that drop only a creature flying by its own Fly Speed: one without it stands on something up there. */
const FLYER_CONDITIONS = ["incapacitated", "dead"];
const flies = (actor: FallActor) => (actor.getGrantedMovement?.() ?? []).some(movement => movement.mode === "fly");

/** Whether a creature in the air stays there by its own Fly Speed: none of the conditions that drop a flyer hold it. */
export function keepsFlying(actor: FallActor) {
  return flies(actor) && ![...(actor.statuses ?? [])].some(status => [...FALLING_CONDITIONS, ...FLYER_CONDITIONS].includes(status));
}

/** The elevation of the floor of `token`'s Level (0 without Levels): the ground it falls to. */
function floorOf(token: FallToken) {
  return Number(token.parent?.levels?.get(String(token.level))?.elevation?.bottom) || 0;
}

type SceneToken = FallToken & {actor?: FallActor | null; getCenterPoint(at: Point): Point};
const tokensBeside = (token: FallToken) => collectionContents((token.parent as {tokens?: object} | null | undefined)?.tokens) as SceneToken[];

/** Whether `token`'s centre is over the deck of `vehicle`, at its height or above. */
function overDeck(token: FallToken, vehicle: SceneToken) {
  if ( (vehicle.id === token.id) || (vehicle.actor?.type !== "vehicle") || ((vehicle.level ?? null) !== (token.level ?? null)) || (elevationOf(vehicle) > elevationOf(token)) ) return false;
  const [at, half, centre] = [standingAt(vehicle as never), vehicle.getCenterPoint({x: 0, y: 0}), centreOf(token as never)];
  return (centre.x > at.x) && (centre.x < at.x + (2 * half.x)) && (centre.y > at.y) && (centre.y < at.y + (2 * half.y));
}

/** The heights of the vehicles' decks at or beneath `token` that its centre is over. */
const decksUnder = (token: FallToken) => tokensBeside(token).filter(other => overDeck(token, other)).map(elevationOf);

/** Who goes down with `vehicle`: those standing on its deck that do not fly; a rider goes with its mount. */
const aboardOf = (vehicle: FallToken) => tokensBeside(vehicle).filter(token => token.actor && !mountOf(token)
  && (elevationOf(token) === elevationOf(vehicle)) && overDeck(token, vehicle as SceneToken) && !keepsFlying(token.actor));

/** What `token` falls onto: the highest deck under it, else its Level's floor. */
const landingOf = (token: FallToken) => Math.max(floorOf(token), ...decksUnder(token));

/** Whether `token` stands on a vehicle's deck: pushed off it (foundry-v14-forced-movement), it falls. */
export const standsOnDeck = (token: FallToken) => decksUnder(token).includes(elevationOf(token));

/** Where `token` is, not where its movement animation shows it (Foundry writes that on the document while it plays). */
const elevationOf = (token: FallToken) => Number(token._source?.elevation ?? token.elevation) || 0;

/** How a fall from `height` feet hurts: `{dice}` d6s (one per full 10 feet, 20 at most). */
export function fallDamageDice(height: number) {
  return Math.min(20, Math.floor(Math.max(Number(height) || 0, 0) / 10));
}

/** The flying Speeds an effect's rules give. */
const flightsOf = (effect: {system?: {ruleElements?: Iterable<FlightRule>}}) => [...(effect.system?.ruleElements ?? [])]
  .filter(rule => (rule.type === "GrantMovement") && (rule.data?.mode === "fly"));

/** What `actor`'s rules (its auras' too) add up to on a fall's statistic `domain`, their predicates seeing the fall (`fall.feet`, `fall.landedOn`). */
const fallStatistic = (actor: Pick<FallActor, "getStatistic">, domain: string, fall: Data) =>
  Math.max(Number(actor.getStatistic?.([domain], {auras: true, context: {fall}})?.totalModifier) || 0, 0);

/**
 * Whether `token` may glide to the field at `point`, up to `feet` away from where it falls, as its player's placement and the
 * authority both judge it: a free field, no wall on the straight way, across no lasting area's edge that bars forced moves. A
 * refusal is a lang key.
 */
export function glideLanding({token, point, feet}: {token: unknown; point: Point; feet: number}):
  {ok: true; position: Point} | {ok: false; key: string} {
  const glider = token as NonNullable<Parameters<typeof teleportDestination>[0]["token"]>;
  const landing = teleportDestination({token: glider, point, distance: feet});
  if ( !landing.ok ) return {ok: false, key: `WILDPATH.TELEPORT.${landing.code}`};
  if ( sceneCollision(glider.parent as never, {token: token as never})(centreOf(token as never), glider.getCenterPoint(landing.position), {type: "move"}) ) {
    return {ok: false, key: "WILDPATH.PUSH.Blocked"};
  }
  if ( areaBarsLanding(token as never, {...landing.position, elevation: floorOf(token as FallToken)}, "forced") ) return {ok: false, key: "WILDPATH.TELEPORT.Barred"};
  return landing;
}

export function createFoundryFalling({game, coordinator, resolveAction, logger=console, fromUuid=() => null, raise=null, damageOf=() => 0, chooseGlide=null}: {
  game: {users?: {activeGM?: {id?: string} | null}; user?: {id?: string}; i18n?: {localize?(key: string): string; format?(key: string, data: Data): string};
    combats?: NonNullable<Parameters<typeof creatureToken>[1]>["combats"]};
  coordinator: unknown; resolveAction: unknown; logger?: Pick<Console, "warn">;
  fromUuid?: (uuid: string) => Promise<unknown> | unknown;
  /** Runs a creature's automatic Triggers on an event (the automation dispatcher's `dispatch`). */
  raise?: ((type: string, options: Data) => Promise<unknown>) | null;
  /** The damage a completed Action's state dealt. */
  damageOf?: (state: unknown) => number;
  /** Where the creature's player glides to, up to `feet` away; null falls straight down. */
  chooseGlide?: ((token: FallToken, feet: number) => Promise<Point | null>) | null;
}) {
  const isActiveGM = () => Boolean(game.user?.id) && (game.users?.activeGM?.id === game.user?.id);
  let sequence = 0;
  // The Tokens on their way down, by id: how many drops of each are under way, and the fall Action each one last
  // started. The Prone their own fall gives them (or a second condition arriving at once) is created before the forced
  // move's elevation lands on the Token, so its stale elevation would drop it again; so is the Unconscious its fall's
  // damage gives it (the dying step of that Action's follow-ups, which a fall that paused for a prompt has already
  // returned before). Drops of one Token are counted, so one ending does not lift another's guard.
  const dropping = new Map<string, number>();
  const fallOf = new Map<string, string>();
  // The height writes under way. A Token's move writes its whole position, so one made meanwhile would lift it again.
  let landing: Promise<unknown> = Promise.resolve();
  // The falls under way, hurt one at a time, and what a reaction to one of them spares of the others until all have landed.
  let last: Promise<unknown> = Promise.resolve();
  let falls = 0;
  let spares: Array<{tokenId: string; name: string; left: number; range: number}> = [];
  const records = coordinator as {getRecord?(resolutionId: string): {followingUp?: boolean} | null};

  /** Whether `token` is still on its way down: dropping, or its fall Action's follow-ups are still being written. */
  function isFalling(token: FallToken) {
    if ( dropping.get(token.id) ) return true;
    const resolutionId = fallOf.get(token.id);
    if ( resolutionId && records.getRecord?.(resolutionId)?.followingUp ) return true;
    fallOf.delete(token.id);
    return false;
  }

  /**
   * Move `token` down to `elevation` as forced movement and resolve its fall of `height` feet (resolveFall), its riders, and with
   * `deck` those on its deck, with it: on their way down too, as whatever dropped it may take them off it before it lands (its death: foundry-v14-mounts).
   */
  async function drop(actor: Faller, token: FallToken, elevation: number, height: number,
    {glides=false, deck=false}: {glides?: boolean; deck?: boolean} = {}) {
    const riders = [token, ...(deck ? aboardOf(token) : [])].flatMap(each => [each, ...ridersOf(each)]).slice(1) as (FallToken & {actor?: Faller | null})[];
    const falling = [token, ...riders];
    for ( const {id} of falling ) dropping.set(id, (dropping.get(id) ?? 0) + 1);
    try {
      const to = (glides && !riders.length) ? glideOf(actor, token, height) : null;
      const at = to && await to;
      // Aside at once, as a creature thrown there: a forced move's steps would each be judged on the ground.
      const writes = falling.map(each => at ? blink(each as never, {...at, elevation}, "forced") : each.update({elevation},
        {wildpath: {movementKind: "forced", ...((each === token) ? {} : {ofRide: true})}}));
      const down = Promise.allSettled(writes);
      landing = Promise.all([landing, down]);
      await down;
      // Each hurt once its own write is done: a mount dismissed as it dies (its Token gone) spares its rider nothing.
      const hurts = [actor, ...riders.map(rider => rider.actor)].map(async (each, index) => {
        await writes[index];
        // One that leaves as it dies is gone before it lands.
        if ( each && !goesWithDeath(falling[index], each) ) await land(each, falling[index]!, height);
      });
      await Promise.allSettled(hurts);
      await Promise.all(hurts);
    } finally {
      for ( const {id} of falling ) {
        const left = (dropping.get(id) ?? 1) - 1;
        if ( left ) dropping.set(id, left);
        else dropping.delete(id);
      }
    }
  }

  /**
   * Where `actor` glides to as it falls `height` feet (`fall.glide`), or null for straight down. Nobody Incapacitated steers.
   * shortcut: a creature carrying riders does not glide; upgrade when content needs a gliding mount.
   */
  function glideOf(actor: Faller, token: FallToken, height: number): Promise<Point | null> | null {
    const feet = height * fallStatistic(actor, "fall.glide", {feet: height});
    if ( !(feet > 0) || !chooseGlide || [...(actor.statuses ?? [])].some(status => FLYER_CONDITIONS.includes(status)) ) return null;
    return chooseGlide(token, feet).then(point => {
      if ( !point ) return null;
      const landing = glideLanding({token, point: {x: Number(point.x), y: Number(point.y)}, feet});
      return landing.ok ? landing.position : null;
    }, error => {
      logger.warn("Wild Path | A glide could not be asked for", error);
      return null;
    });
  }

  /** `actor`, down after `height` feet: hurt for those that count (`fall.ignored`), then its `fall.landed` Triggers. */
  async function land(actor: Faller, token: FallToken, height: number) {
    if ( !(height > 0) ) return;
    const under = creaturesUnder(token as never) as unknown as (FallToken & {actor?: FallActor | null})[];
    const fall = {feet: height, landedOn: under.length};
    const state = await resolveFall(actor, token, height - fallStatistic(actor, "fall.ignored", fall));
    if ( !raise || deadCreature(actor) ) return;
    // Not waited for: what dropped it may still be going on.
    void raise("fall.landed", {actor, token, data: {...fall, damage: damageOf(state)}, targets: under.map(other => ({actorRef: other.actor?.uuid ?? null,
      tokenId: other.id, sceneId: other.parent?.id ?? null}))}).catch(error => logger.warn("Wild Path | A landing trigger failed", error));
  }

  /** An effect that holds its creature up (`aloft`) came: its Token goes up to that many feet above its Level's floor, unless it is higher. */
  async function onLifted(effect: {parent?: unknown; disabled?: boolean; system?: {ruleElements?: Iterable<FlightRule>}}) {
    const actor = effect.parent as FallActor | null;
    const feet = Math.max(0, ...flightsOf(effect).map(rule => Number(rule.data?.aloft) || 0));
    if ( !feet || effect.disabled || !actor?.uuid || !isActiveGM() ) return [];
    const token = creatureToken(actor, {combats: game.combats ?? null}) as FallToken | null;
    const elevation = token ? floorOf(token) + feet : 0;
    // A rider is where its mount is.
    if ( !token || mountOf(token) || (elevationOf(token) >= elevation) ) return [];
    const {x, y} = standingAt(token as never);
    await blink(token as never, {x, y, elevation}, "forced");
    return [token];
  }

  /** A condition (an ActiveEffect with statuses) arrived on a creature: in the air, it may fall. */
  async function onEffectCreated(effect: {parent?: unknown; statuses?: Iterable<string>}) {
    const statuses = [...(effect.statuses ?? [])];
    const actor = effect.parent as FallActor | null;
    if ( !isActiveGM() || !actor?.uuid || !(statuses.some(status => FALLING_CONDITIONS.includes(status))
      || (statuses.some(status => FLYER_CONDITIONS.includes(status)) && ((actor.type === "vehicle") || flies(actor)))) ) return [];
    return fallOnce(actor);
  }

  /** A Token was deleted: those who stood on its deck, if it was a vehicle, fall to what is under them. */
  async function onDeckGone(vehicle: unknown) {
    if ( !isActiveGM() ) return [];
    const aboard = aboardOf(vehicle as FallToken);
    await Promise.all(aboard.map(token => fall(token.actor!, token)));
    return aboard;
  }

  /**
   * An effect that gave a Fly Speed ended or was disabled (the Fly spell): its creature falls when no other is left, or
   * with `safeDescent` on that Speed (Wind Walk, Winged Boots) comes down unhurt. So does one its grappler lifted fall
   * as that hold ends (`aloft`: foundry-v14-carry.mts), and one whose flying form ends: `effect` is then the Item that
   * form lent it.
   * shortcut: a safe descent lands at once, not at its feet per round; upgrade with a descent each round. A deletion that is no ending (its replacement, a rollback) drops nobody, but one that
   * raised its creature (`aloft`) sets it down unhurt, as taking the raising back does; a recast's new effect is already there.
   * shortcut: a Fly Speed lost with an Item of its own (unequipped, deleted) or suppressed (an antimagic area) drops nobody; watch
   * those changes when content needs it.
   */
  async function onFlightEnded(effect: {parent?: unknown; flags?: {wildpath?: {aloft?: boolean}}; system?: {ruleElements?: Iterable<FlightRule>}},
    options: {wildpath?: {ended?: boolean; rollback?: boolean}} = {}) {
    const actor = effect.parent as FallActor | null;
    const flights = flightsOf(effect);
    const undone = (options.wildpath?.ended === false) || Boolean(options.wildpath?.rollback);
    if ( !isActiveGM() || !actor?.uuid || (undone && !flights.some(rule => rule.data?.aloft))
      || !(flights.length || effect.flags?.wildpath?.aloft) || flies(actor) ) return [];
    return fallOnce(actor, {safely: undone || flights.some(rule => rule.data?.safeDescent)});
  }

  /** `actor` falls (`fall`) where it is now (creatureToken): a Token it left in the air on another Scene hurts it no more. */
  async function fallOnce(actor: FallActor, options: {safely?: boolean} = {}) {
    const token = creatureToken(actor, {combats: game.combats ?? null}) as FallToken | null;
    return (token && await fall(actor, token, options)) ? [token] : [];
  }

  /** Drop `token` to what is under it (landingOf) and resolve the fall (none when it lands `safely`); false when it is on it already, can hover or is falling. */
  async function fall(actor: FallActor, token: FallToken, {safely=false}: {safely?: boolean} = {}) {
    const floor = landingOf(token);
    const height = elevationOf(token) - floor;
    // A rider falls with its mount, or once it is off it (foundry-v14-mounts).
    if ( mountOf(token) ) return false;
    if ( isFalling(token) || (height <= 0) || (actor.getGrantedMovement?.() ?? []).some(movement => movement.hover) ) return false;
    await drop(actor, token, floor, safely ? 0 : height, {glides: !safely, deck: true});
    return true;
  }

  /**
   * A reaction completed: one whose rider has `otherFalls: {count, range}` spares that many more of the falls going on,
   * each of a creature not hostile to it that it sees within `range` feet (spared).
   */
  function onReaction({state}: {state?: Data | null}) {
    const definition = state?.actionDefinition as {label?: string; rider?: {otherFalls?: {count: number; range: number}}} | undefined;
    const others = definition?.rider?.otherFalls;
    const tokenId = (state?.source as {tokenId?: string} | undefined)?.tokenId;
    if ( falls && others && tokenId ) spares.push({tokenId, name: definition?.label ?? "", left: others.count, range: others.range});
  }

  /** Whether a reaction spares `token` its fall: told in chat, and one fewer left for it. */
  async function spared(token: FallToken) {
    if ( !spares.length ) return false;
    const relations = relationsToSource(token.parent as never, {source: {tokenId: token.id}}, {includeSource: true});
    const spare = spares.find(({tokenId, left, range}) => {
      const relation = relations[tokenId];
      return (left > 0) && relation?.sees && !relation.hostile && (relation.distance != null) && (relation.distance <= range);
    });
    if ( !spare ) return false;
    spare.left -= 1;
    const {ChatMessage, foundry} = globalThis as unknown as {ChatMessage?: {create(data: Data): Promise<unknown>; getSpeaker?(data: Data): unknown};
      foundry: {utils: {escapeHTML(text: string): string}}};
    await ChatMessage?.create({speaker: ChatMessage.getSpeaker?.({token}), content: foundry.utils.escapeHTML(game.i18n?.format?.("WILDPATH.FALLING.Spared",
      {name: token.name ?? "", by: spare.name}) ?? "")});
    return true;
  }

  /**
   * What a fall of `height` feet does to `actor`, whose Token has already come down: its damage and Prone, as an
   * authority Action (none under 10 feet), once the falls before it are done. The Action's state, or null when nothing
   * was rolled.
   */
  async function resolveFall(actor: Pick<FallActor, "uuid">, token: FallToken, height: number) {
    if ( !fallDamageDice(height) || !token.parent ) return null;
    const before = last;
    let done: () => void = () => {};
    last = new Promise<void>(resolve => { done = resolve; });
    falls += 1;
    try {
      await before;
      return (await spared(token)) ? null : await hurt(actor, token, height);
    } finally {
      falls -= 1;
      if ( !falls ) spares = [];
      done();
    }
  }

  async function hurt(actor: Pick<FallActor, "uuid">, token: FallToken, height: number) {
    const dice = fallDamageDice(height);
    if ( !token.parent ) return null;
    const label = game.i18n?.localize?.("WILDPATH.FALLING.Fall") ?? "Falling";
    const self = {actorRef: actor.uuid, tokenId: token.id, sceneId: token.parent.id};
    const resolutionId = `fall:${actor.uuid}:${++sequence}`;
    fallOf.set(token.id, resolutionId);
    // 2024: Prone, "unless it avoids taking damage from the fall" (immunity, a reaction that cancels it).
    return runAuthorityAction({coordinator: coordinator as never, resolveAction: resolveAction as never, logger,
      senderUserId: String(game.user?.id), resolutionId, label, actorRef: actor.uuid,
      source: {tokenId: token.id, sceneId: token.parent.id}, target: self,
      definition: {schemaVersion: 1, id: "action:fall", label, costs: {allOf: []}, tags: ["fall"], metadata: {sourceless: true},
        damage: [{id: "fall", expression: {type: "dice", number: dice, faces: 6}, damageType: "bludgeoning"}],
        effects: [{id: "fall-prone", type: "condition", conditionId: "prone", whenDamaged: true}]}});
  }

  /**
   * An Action with `fall: {feet}` completed: each creature it acts on (`rolledTargets`: with a save, each that failed it;
   * with an attack, each it hit) drops into an opening `feet` deep in its Level's floor (or below where it stands, when
   * that is lower: one already in a pit), as forced movement, and takes that fall (resolveFall). One above the floor
   * falls through the air into it too, so it lands below the floor once, and the Prone it lands with does not drop it
   * again (onEffectCreated). With no `feet`, the opening is as deep as the area that ran the Action (`parentArea`'s
   * `depth`: a fissure's own trigger), and nothing falls when that area has none. The Tokens that fell.
   */
  async function afterResolution({state, options}: {state?: Data; options?: {parentArea?: {depth?: number} | null}}) {
    const definition = state?.actionDefinition as {fall?: {feet?: unknown}; save?: unknown; attack?: unknown} | undefined;
    const feet = Number(definition?.fall?.feet ?? options?.parentArea?.depth) || 0;
    if ( !state || !definition?.fall || (feet <= 0) || !isActiveGM() ) return [];
    const source = await fromUuid(String((state.source as Data | undefined)?.tokenRef ?? "")) as FallToken | null;
    // The creatures it acts on are on its source's Scene, as a push's are.
    const scene = source?.parent as unknown as {tokens: {get(id: string): (FallToken & {actor?: FallActor | null}) | undefined}} | null | undefined;
    if ( !scene ) {
      gmNotice("WILDPATH.NOTICE.FallNoToken", {}, undefined, {logger});
      return [];
    }
    const fallen = [];
    // All at once, so one Feather Fall catches them together; resolveFall hurts them one after another.
    const drops: Array<Promise<unknown>> = [];
    for ( const target of rolledTargets(state, definition) ) {
      const token = scene.tokens.get(String(target?.tokenId ?? ""));
      // A rider falls in with its mount.
      if ( !token?.actor?.uuid || mountOf(token) ) continue;
      const elevation = elevationOf(token);
      const bottom = Math.min(elevation, floorOf(token)) - feet;
      drops.push(drop(token.actor, token, bottom, elevation - bottom));
      fallen.push(token);
    }
    await Promise.all(drops);
    return fallen;
  }

  return {onEffectCreated, onDeckGone, onLifted, onFlightEnded, onReaction, fall, landed: () => landing, resolveFall, afterResolution};
}
