import {aimedRise, areaClickCount, areaPlacementHint, foundryAreaFootprint, foundryAreaTargetTokens, foundryPointInRange}
  from "../adapters/foundry-v14-area-placement.mjs";
import {createFoundryV14TacticalGridAdapter} from "../adapters/foundry-v14-tactical-grid-adapter.mjs";
import {teleportDestination, type TeleportToken} from "../adapters/foundry-v14-teleport.mjs";
import {pushLanding, type PushToken} from "../adapters/foundry-v14-forced-movement.mjs";
import {areaBarsLanding} from "../adapters/foundry-v14-persistent-areas.mjs";
import type {PushSpec} from "../helpers/forced-movement.mjs";
import {rangeBandForDistance} from "../resolvers/action-pipeline-resolver.mjs";
import {tokenDistance} from "../adapters/foundry-v14-auras.mjs";
import {glideLanding} from "../adapters/foundry-v14-falling.mjs";
import {noticeText} from "../helpers/gm-notice.mjs";
import {cardOver, hideTokenCard, showTokenCard, type CardLine} from "./token-card.mjs";

interface Point {x: number; y: number}
/** A placement's click: a cone's or line's direction may be kept `level` (aimedRise). */
interface PlacedPoint extends Point {level?: boolean}
/** A click, at `token` itself when it was made on that creature elsewhere (the party frame): others may lie over it. */
interface Click extends Point {token?: unknown}
/** A field to highlight (its top-left point), in `color` when it is a creature the area would hit. */
interface Highlight extends Point {color?: number}
interface CoveredToken {disposition?: number; hidden?: boolean; getOccupiedGridSpaceOffsets(): unknown[]}
/** Creatures an area would hit: allies (the caster's own disposition) in amber, the others in red. */
const ALLY = 0xffaa00;
const OTHER = 0xff3333;
type Definition = Parameters<typeof foundryAreaFootprint>[0]["definition"];
type SourceToken = Parameters<typeof foundryAreaFootprint>[0]["sourceToken"];
interface GridLayer {
  addHighlightLayer(name: string): unknown;
  clearHighlightLayer(name: string): void;
  destroyHighlightLayer(name: string): void;
  highlightPosition(name: string, options: {x: number; y: number; color?: number; border?: number; alpha?: number}): void;
}
interface Canvas {
  app: {view: HTMLCanvasElement};
  grid: {sizeX: number; sizeY: number};
  interface: {grid: GridLayer};
  canvasCoordinatesFromClient(point: Point): Point;
}
interface Globals {
  canvas: Canvas & {grid: {getOffset(point: Point): unknown; getTopLeftPoint(offset: unknown): Point}};
  game: {user: {color: number; isGM?: boolean}; i18n: {localize(key: string): string; format(key: string, data: Record<string, unknown>): string}};
  ui: {notifications: {info(message: string, options?: Record<string, unknown>): unknown; warn(message: string): unknown}};
}

const LAYER = "wildpath-area-placement";

/**
 * Place an area Action with WildPath's own clicks. A radial area takes one click on a field; a cone or line
 * takes a corner on the caster's Token edge, then a direction; a wall takes its start field in range, then a direction.
 * While the cursor moves, the highlight shows exactly the fields the authority will resolve (it runs the same `foundryAreaFootprint`). Clicks go to the
 * placement only, never to Foundry's Token selection. Escape or right-click cancels.
 * A cone or line goes to the height of the point it is aimed at: a notice says how far up or down that is, and the L key
 * keeps it level instead. shortcut: a touch screen has no L; add a button when asked for.
 * @returns the placement points, or null when cancelled.
 */
export async function placeFoundryArea({definition, sourceToken, marked=[], hint=areaPlacementHint(definition)}: {definition: Definition; sourceToken: SourceToken;
  /** What the GM or player is told to click; null when it was said for the area before (paint-surface.mjs). */
  hint?: string | null;
  /** Fields shown in amber: the area being moved (`moveArea.each`), or those this use already placed (`count`). */
  marked?: readonly unknown[]}): Promise<{points: PlacedPoint[]} | null> {
  const {canvas, game, ui} = globalThis as unknown as Globals;
  const adapter = createFoundryV14TacticalGridAdapter({scene: sourceToken.parent});
  const needed = areaClickCount(definition);
  const topLeft = (field: unknown): Highlight[] => {
    const center = adapter.fieldToCenterPoint(field as never) as {ok: boolean; point?: Point};
    return center.ok && center.point ? [{x: center.point.x - (canvas.grid.sizeX / 2), y: center.point.y - (canvas.grid.sizeY / 2)}] : [];
  };
  const moving = marked.flatMap(topLeft).map(point => ({...point, color: ALLY}));
  // Only the cursor's field and nearest corner decide what an area covers, but a hex Cube's from its caster (the exact point).
  // shortcut: a Token that moves while the cursor rests shows at the next field; the authority looks again anyway.
  const placeOf = (cursor: Point) => {
    const at = adapter.pointToField(cursor) as {field?: object};
    if ( at.field && ("q" in at.field) && (definition.area?.shape === "cube") && (definition.range?.type === "self") ) return null;
    return JSON.stringify([at.field, (adapter.pointToVertex(cursor) as {vertex?: {id: string}}).vertex?.id]);
  };
  let last: {key: string; cells: Highlight[]} | null = null;
  const slants = ["cone", "line"].includes(String(definition.area?.shape));
  let level = false;
  const aimed = (points: readonly Point[], point: Point): PlacedPoint[] => [...points, {...point, ...((level && points.length) ? {level} : {})}];
  // How far up or down it is aimed now, and how many it hits there, stay on screen until it is placed: it passes over or
  // under creatures on its fields, whose Tokens hide the color of those it hits.
  let notice: AimNotice | undefined;
  let told: string | null = null;
  const tell = (footprint: Parameters<typeof aimedRise>[0]["footprint"], hits: number) => {
    const {rise} = aimedRise({footprint, sourceToken});
    const message = level ? game.i18n.format("WILDPATH.AREA.AimLevel", {hits})
      : rise ? game.i18n.format((rise < 0) ? "WILDPATH.AREA.AimDown" : "WILDPATH.AREA.AimUp", {feet: Math.round(Math.abs(rise)), hits}) : null;
    if ( message === told ) return;
    told = message;
    if ( message && notice?.update ) return void notice.update({message});
    notice?.remove?.();
    notice = message ? ui.notifications.info(message, {permanent: true, console: false}) as AimNotice | undefined : undefined;
  };
  const placed = await pickPoints({
    needed,
    hint,
    highlight: (points, cursor) => {
      const place = placeOf(cursor);
      const key = place && `${points.length} ${level} ${place}`;
      if ( key && (last?.key === key) ) return last.cells;
      const result = foundryAreaFootprint({definition, sourceToken, points: aimed(points, cursor)});
      if ( !result.ok ) return moving;
      const fields: Highlight[] = [...moving, ...result.footprint.fields.flatMap(topLeft)];
      // Every creature the area would hit, as the authority will find them, allies included (Baldur's Gate 3).
      const source = (sourceToken as unknown as {disposition?: number}).disposition ?? 0;
      const creatures = (foundryAreaTargetTokens({sourceToken, footprint: result.footprint, definition}) as unknown as CoveredToken[])
        .filter(token => game.user.isGM || !token.hidden);
      if ( slants ) tell(result.footprint, creatures.length);
      const occupied = creatures.flatMap(token => token.getOccupiedGridSpaceOffsets().map(offset => ({...canvas.grid.getTopLeftPoint(offset),
          color: (token.disposition ?? 0) === source ? ALLY : OTHER})));
      const cells = [...fields, ...occupied];
      last = key ? {key, cells} : null;
      return cells;
    },
    // A click counts only when it advances placement: a valid origin first, then a valid whole area.
    accept: (points, point) => {
      const result = foundryAreaFootprint({definition, sourceToken, points: aimed(points, point)});
      return (result.ok || ((points.length === 0) && (needed === 2) && (result.needs === "direction"))) ? null : `WILDPATH.AREA.${result.code}`;
    },
    ...(slants ? {toggle: {key: "l", press: () => { level = !level; }}} : {})
  });
  notice?.remove?.();
  return placed && {points: aimed(placed.points.slice(0, -1), placed.points.at(-1)!)};
}

/** A Token on the canvas, as aiming reads it. */
export interface AimedToken {document: CoveredToken; actor?: unknown; visible?: boolean; bounds: {contains(x: number, y: number): boolean};
  setTarget?(targeted: boolean, options: {releaseOthers: boolean}): void}
interface AimNotice {update?(change: {message: string}): void; remove?(): void}

/**
 * Choose the creatures an Action is used on (with nothing targeted): a click on each Token in its range, up
 * to `count` (null: any number). Each is targeted as it is clicked, and none stays so when cancelled. Clicking a creature
 * again lets it go, or sends it another of a `repeatable` Action's hits (Magic Missile's darts). Enter finishes once `min`
 * are chosen. The authority checks the targets again.
 * With `untargeted`, a click where no creature is seen, before any is chosen, picks nobody (one that can't be seen may be there).
 * shortcut: a touch screen has no Enter, so there fewer than `count` are targeted before the button; add a button when asked for.
 * @returns each Token and how many times it was chosen, or null when cancelled.
 */
export async function pickFoundryTargets<Aimed extends AimedToken>({definition, sourceToken, tokens, count = 1, min = count ?? 1, repeatable = false,
  untargeted = false, noneHint = "WILDPATH.AIM.ChooseOrNone", card = null}: {
  definition: {range?: unknown; attack?: unknown}; sourceToken: unknown; tokens: () => Iterable<Aimed>; count?: number | null; min?: number;
  repeatable?: boolean; untargeted?: boolean;
  /** What an `untargeted` one asks for. */
  noneHint?: string;
  /** What the card over a creature in range says it would do to it with `count` of its hits (token-card.mts). */
  card?: ((token: Aimed, count: number) => readonly CardLine[]) | null}): Promise<Map<Aimed, number> | null> {
  const {canvas, game, ui} = globalThis as unknown as Globals;
  // The last drawn lies on top.
  const under = (point: Click) => [...tokens()].filter(token => token.actor && token.visible
    && (point.token ? (token === point.token) : token.bounds.contains(point.x, point.y))).at(-1) ?? null;
  const fieldsOf = (token: Aimed | null) => (token?.document.getOccupiedGridSpaceOffsets() ?? []).map(offset => canvas.grid.getTopLeftPoint(offset));
  const picked = new Map<Aimed, number>();
  const refused = (token: Aimed) => {
    const distance = (token.document === sourceToken) ? 0 : tokenDistance(sourceToken as never, token.document as never);
    return !((distance === null) || (rangeBandForDistance as (range: unknown, distance: number) => {ok: boolean})(definition.range, distance).ok);
  };
  const own = (token: Aimed) => Boolean(definition.attack) && (token.document === sourceToken);
  let told = 0;
  // Worked out once for each creature pointed at, not on every move of the pointer.
  const showOutcome = (token: Aimed | null) => {
    const hits = (token && repeatable) ? (picked.get(token) ?? 0) + 1 : 1;
    if ( !card || (token && (cardOver() === (token as unknown)) && (told === hits)) ) return;
    if ( !token || own(token) || refused(token) ) return hideTokenCard();
    told = hits;
    showTokenCard(token as never, card(token, hits));
  };
  const chosen = () => [...picked.values()].reduce((sum, times) => sum + times, 0);
  const several = count !== 1;
  const hint = () => (several ? game.i18n.format(repeatable ? "WILDPATH.AIM.Shares" : count ? "WILDPATH.AIM.Several" : "WILDPATH.AIM.Any",
    {chosen: chosen(), count: count ?? 0}) : game.i18n.localize(untargeted ? noneHint : "WILDPATH.AIM.Choose"));
  // It stays on screen until it is done: the bar is folded, and nothing else says what is waited for.
  const notice = ui.notifications.info(hint(), {permanent: true, console: false}) as AimNotice | undefined;
  const done = await pickPoints({
    needed: count ?? Infinity,
    hint: null,
    highlight: (_points, cursor) => {
      const token = under(cursor);
      showOutcome(token);
      return [...[...picked.keys()].filter(each => each.visible).flatMap(fieldsOf).map(point => ({...point, color: ALLY})),
        ...fieldsOf(token).map(point => ({...point, color: OTHER}))];
    },
    accept: (_points, point) => {
      const token = under(point);
      if ( !token && untargeted && !picked.size ) return null;
      // Nobody aims an attack at itself: a click on its own Token is a slip.
      if ( !token || own(token) ) return "WILDPATH.AIM.NoCreature";
      return refused(token) ? "WILDPATH.REFUSAL.OutOfRange" : null;
    },
    take: point => {
      const token = under(point);
      if ( !token ) return Infinity;
      if ( picked.has(token) && !repeatable ) picked.delete(token);
      else picked.set(token, (picked.get(token) ?? 0) + 1);
      token.setTarget?.(picked.has(token), {releaseOthers: false});
      if ( several ) notice?.update?.({message: hint()});
      return chosen();
    },
    enough: () => picked.size >= min,
    release: () => { for ( const token of picked.keys() ) token.setTarget?.(false, {releaseOthers: false}); }
  });
  if ( card ) hideTokenCard();
  notice?.remove?.();
  return done ? picked : null;
}

/**
 * Choose where a summon's creatures appear (2024: spaces the caster can see within range): one click per creature,
 * each on a field within the Action's range. The authority places each creature there, or on the nearest place it fits.
 * @returns the points, or null when cancelled.
 */
export function placeFoundrySummons({definition, sourceToken, count}: {definition: Definition; sourceToken: SourceToken; count: number}) {
  const {canvas} = globalThis as unknown as Globals;
  const field = (point: Point) => canvas.grid.getTopLeftPoint(canvas.grid.getOffset(point));
  return pickPoints({
    needed: count,
    hint: "WILDPATH.SUMMON.Place",
    highlight: (points, cursor) => [...points, cursor].map(field),
    accept: (points, point) => (foundryPointInRange({definition, sourceToken: sourceToken as never, point}) ? null : "WILDPATH.AREA.OutOfRange")
  });
}

/**
 * Choose where a teleport lands (Misty Step): one click on a free field within `distance` feet that no lasting area's
 * `bars` keep it from teleporting into or out of (areaBarsLanding). The authority checks the point again.
 * @returns the point, or null when cancelled.
 */
export function placeFoundryTeleport({sourceToken, distance}: {sourceToken: TeleportToken; distance: number}) {
  return placeLanding({token: sourceToken, hint: "WILDPATH.TELEPORT.Place", landingAt: point => {
    const landing = teleportDestination({token: sourceToken, point, distance});
    if ( !landing.ok ) return {ok: false, key: `WILDPATH.TELEPORT.${landing.code}`};
    return areaBarsLanding(sourceToken as never, landing.position, "teleport") ? {ok: false, key: "WILDPATH.TELEPORT.Barred"} : landing;
  }});
}

/**
 * Choose where an aimed push lands its creature (Telekinesis, `push.choose`): one click on a field `pushLanding` accepts.
 * The authority checks the point again.
 * @returns the point, or null when cancelled.
 */
export function placeFoundryPush({targetToken, sourceToken, definition, hint="WILDPATH.PUSH.Place"}: {targetToken: PushToken & TeleportToken;
  sourceToken: PushToken; definition: Definition & {push?: PushSpec}; hint?: string}) {
  return placeLanding({token: targetToken, hint,
    landingAt: point => pushLanding({token: targetToken, sourceToken, point, push: definition.push ?? {}, definition})});
}

/**
 * Choose where a reaction's aimed push lands (its offer's `aim`: the creature it moves, its push and range; Gathered
 * Swarm), on the viewed Scene, once its chooser picks it. The authority checks the point again.
 * @returns the point, or null when cancelled or either Token is not on the viewed Scene (which declines the reaction).
 */
export async function placeReactionAim(aim: {tokenId: string; push: PushSpec; range?: Definition["range"]}, reactor: {tokenId?: string | null}) {
  const {canvas, game, ui} = globalThis as unknown as Globals & {canvas: {scene?: {tokens: {get(id: string): unknown}} | null}};
  const targetToken = canvas.scene?.tokens.get(aim.tokenId) as (PushToken & TeleportToken) | undefined;
  const sourceToken = canvas.scene?.tokens.get(String(reactor?.tokenId ?? "")) as PushToken | undefined;
  if ( !targetToken || !sourceToken ) {
    ui.notifications.warn(game.i18n.localize("WILDPATH.PUSH.ReactionElsewhere"));
    return null;
  }
  const landing = await placeFoundryPush({targetToken, sourceToken, definition: {push: aim.push, range: aim.range} as Definition & {push: PushSpec},
    hint: "WILDPATH.PUSH.PlaceReaction"});
  return landing?.points[0] ?? null;
}

/** Asks the player of a falling creature where it glides to (foundry-v14-falling, `fall.glide`). */
export const GLIDE_QUERY = "wildpath.glide";
/** How long it is asked for (ms), then the creature falls straight down. */
export const GLIDE_WAIT = 60_000;
// Several that fall at once are asked for one after another, as a new placement ends the one under way.
let gliding: Promise<unknown> = Promise.resolve();

/**
 * Choose where a falling Token of the viewed Scene glides to, up to `feet` away (glideLanding). The authority checks the point again.
 * @returns the point, or null when cancelled or its Scene is not in view: it falls straight down.
 */
export async function placeFoundryGlide({sceneId, tokenId, feet}: {sceneId: string; tokenId: string; feet: number}): Promise<Point | null> {
  const {canvas, game, ui} = globalThis as unknown as Globals & {canvas: {scene?: {id: string; tokens: {get(id: string): unknown}} | null}};
  const token = (canvas.scene?.id === sceneId) ? canvas.scene.tokens.get(tokenId) as (TeleportToken & {name?: string}) | undefined : undefined;
  if ( !token ) return null;
  const asked = gliding.then(async () => {
    ui.notifications.info(noticeText(game.i18n.format("WILDPATH.FALLING.Glide", {name: token.name ?? "", feet})));
    const landing = placeLanding({token, hint: null, landingAt: point => glideLanding({token, point, feet})});
    // The authority waits no longer; left open, it would hold up the next fall's.
    const late = setTimeout(cancelPicking, GLIDE_WAIT);
    try { return await landing; } finally { clearTimeout(late); }
  });
  gliding = asked.catch(() => undefined);
  return (await asked)?.points[0] ?? null;
}

/** One click on where `token` lands, as `landingAt` judges it (a refusal is a lang key); the highlight is its footprint there. */
export function placeLanding({token, hint, landingAt}: {token: TeleportToken; hint: string | null;
  landingAt(point: Point): {ok: true; position: Point} | {ok: false; key: string}}) {
  const {canvas} = globalThis as unknown as Globals;
  return pickPoints({
    needed: 1,
    hint,
    highlight: (_points, cursor) => {
      const landing = landingAt(cursor);
      const at = landing.ok ? landing.position : canvas.grid.getTopLeftPoint(canvas.grid.getOffset(cursor));
      return (token.getOccupiedGridSpaceOffsets?.(at) ?? [canvas.grid.getOffset(cursor)])
        .map(offset => ({...canvas.grid.getTopLeftPoint(offset), ...(landing.ok ? {} : {color: OTHER})}));
    },
    accept: (_points, point) => {
      const landing = landingAt(point);
      return landing.ok ? null : landing.key;
    }
  });
}

/**
 * WildPath's own clicks on the board: `needed` clicks, each checked by `accept` (a lang key to warn with, or null),
 * with `highlight` showing the fields (top-left points) the next click would give. Clicks go to the placement
 * only, never to Foundry's Token selection. Escape or right-click cancels.
 */
const PICKING = "wildpath-picking";
let cancelPick: (() => void) | null = null;
let pressPick: ((point: Click) => void) | null = null;
/** Whether the user is choosing a place or a creature on the canvas now: clicks are that choice's. */
export const isPicking = () => cancelPick !== null;
/** End the aim or placement under way, if any, as Escape does: what it targeted is let go before this returns. */
export const cancelPicking = () => cancelPick?.();
/** Make the aim's or placement's next click on `token`, checked as one on the board is. */
export const pickAt = (token: {center: {x: number; y: number}}) => pressPick?.({x: token.center.x, y: token.center.y, token});

function pickPoints({needed, hint, highlight, accept, take, enough, release, toggle}: {needed: number; hint: string | null;
  highlight(points: Point[], cursor: Click): Highlight[]; accept(points: Point[], point: Click): string | null;
  /** What an accepted click does, and how many are chosen after it (default: one more). */
  take?(point: Click): number;
  /** Whether Enter may finish before `needed` are chosen; without it, Enter does nothing here. */
  enough?(): boolean;
  /** A key that changes what the next click does, once one was made; what it would give is drawn again. */
  toggle?: {key: string; press(): void};
  /** Undo what `take` did, when cancelled. */
  release?(): void}) {
  const {canvas, game, ui} = globalThis as unknown as Globals;
  const board = canvas.app.view;
  const grid = canvas.interface.grid;
  const points: Point[] = [];
  // One at a time: another button clicked while aiming is a change of mind.
  cancelPick?.();
  grid.addHighlightLayer(LAYER);
  const notice = hint ? ui.notifications.info(game.i18n.localize(hint), {permanent: true, console: false}) as AimNotice | undefined : undefined;
  // The action bar folds to its header meanwhile (wildpath.css), so it does not cover where to click.
  const page = globalThis.document;
  const focused = page?.activeElement as HTMLElement | null | undefined;
  page?.body.classList.add(PICKING);

  return new Promise<{points: Point[]} | null>(resolve => {
    const toCanvas = (event: PointerEvent) => canvas.canvasCoordinatesFromClient({x: event.clientX, y: event.clientY});
    let drawn: Highlight[] | null = null;
    let pointer: Click | null = null;
    const draw = (cursor: Click) => {
      pointer = cursor;
      const cells = highlight(points, cursor);
      if ( cells === drawn ) return;
      drawn = cells;
      grid.clearHighlightLayer(LAYER);
      for ( const {x, y, color} of cells ) {
        const tint = color ?? Number(game.user.color);
        grid.highlightPosition(LAYER, {x, y, color: tint, border: tint, alpha: color ? 0.55 : 0.35});
      }
    };
    const finish = (value: {points: Point[]} | null) => {
      board.removeEventListener("pointermove", onMove, true);
      globalThis.removeEventListener("pointerdown", onDown, true);
      board.removeEventListener("contextmenu", onContextMenu, true);
      globalThis.removeEventListener("keydown", onKey, true);
      grid.destroyHighlightLayer(LAYER);
      cancelPick = null;
      pressPick = null;
      notice?.remove?.();
      page?.body.classList.remove(PICKING);
      // The bar's button, which its folding took the focus from: the new one, once a target redrew the bar.
      const name = (focused as HTMLButtonElement | null | undefined)?.name;
      const back = (focused?.isConnected === false) && name ? page?.getElementsByName(name)[0] : focused;
      back?.focus?.({preventScroll: true});
      if ( !value ) release?.();
      resolve(value);
    };
    cancelPick = () => finish(null);
    const press = (point: Click) => {
      const refused = accept(points, point);
      if ( refused ) return void ui.notifications.warn(game.i18n.localize(refused));
      points.push({x: point.x, y: point.y});
      if ( (take?.(point) ?? points.length) >= needed ) return finish({points});
      draw(point);
    };
    pressPick = press;
    const onMove = (event: PointerEvent) => draw(toCanvas(event));
    const onDown = (event: PointerEvent) => {
      if ( event.target !== (board as unknown) ) return;
      event.stopImmediatePropagation();
      event.preventDefault();
      if ( event.button === 2 ) return finish(null);
      if ( event.button !== 0 ) return;
      press(toCanvas(event));
    };
    const onContextMenu = (event: Event) => {
      event.stopImmediatePropagation();
      event.preventDefault();
    };
    const onKey = (event: KeyboardEvent) => {
      // On a creature in the party frame Enter chooses it, until enough are.
      if ( enough && !enough() && (event.key === "Enter") && (event.target as HTMLElement | null)?.closest?.(".party-member") ) return;
      if ( enough && (event.key === "Enter") && !event.repeat && !(event.target as HTMLElement | null)?.closest?.("input, textarea, select, [contenteditable], dialog, .application.dialog") ) {
        // Kept from whatever has the focus.
        event.stopImmediatePropagation();
        event.preventDefault();
        return enough() ? finish({points}) : void ui.notifications.warn(game.i18n.localize("WILDPATH.AIM.NoCreature"));
      }
      if ( toggle && points.length && (event.key.toLowerCase() === toggle.key) && !event.repeat && !event.ctrlKey && !event.metaKey && !event.altKey
        && !(event.target as HTMLElement | null)?.closest?.("input, textarea, select, [contenteditable]") ) {
        event.stopImmediatePropagation();
        event.preventDefault();
        toggle.press();
        if ( pointer ) draw(pointer);
        return;
      }
      if ( event.key !== "Escape" ) return;
      event.stopImmediatePropagation();
      finish(null);
    };
    board.addEventListener("pointermove", onMove, true);
    // On the window: PIXI listens on the board itself, and first, so there the press would select the Token under it too.
    globalThis.addEventListener("pointerdown", onDown, true);
    board.addEventListener("contextmenu", onContextMenu, true);
    globalThis.addEventListener("keydown", onKey, true);
  });
}
