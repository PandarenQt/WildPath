import {rollDetailsHtml, type RollDetails} from "../helpers/roll-details.mjs";
import {rollWords} from "./foundry-v14-chat-card-adapter.mjs";

interface CanvasToken {
  readonly visible?: boolean;
  readonly center?: {x: number; y: number};
  _onHoverIn?(event: Event, options?: {hoverOutOthers?: boolean}): unknown;
  _onHoverOut?(event: Event): unknown;
}

/** A TokenDocument (`object` is its placeable) or an Actor (its synthetic Token, or its active Tokens). */
interface TokenOrActor {
  readonly object?: CanvasToken | null;
  readonly token?: {object?: CanvasToken | null} | null;
  getActiveTokens?(): CanvasToken[];
}

type Hooks = {on(name: string, fn: (message: RollMessage | null, html: HTMLElement) => void): unknown};

/** A roll posted outside an Action (Actor#rollTest), Foundry's own card with its details as data. */
interface RollMessage {readonly isContentVisible?: boolean; readonly rolls?: readonly {total?: number}[]; readonly flags?: {wildpath?: {rollDetails?: RollDetails}}}

/**
 * A sheet roll's details below its total, as a resolution card has them in its content; not on one its reader sees no
 * roll of (a blind or whispered roll's "???").
 */
export function onRollCardRender(message: RollMessage | null, html: HTMLElement) {
  const details = message?.flags?.wildpath?.rollDetails;
  if ( !details || (message!.isContentVisible === false) ) return;
  const content = html.querySelector?.(".message-content") ?? html;
  content.insertAdjacentHTML("beforeend", rollDetailsHtml(details, rollWords((globalThis as {game?: {i18n: never}}).game?.i18n), message!.rolls?.[0]?.total ?? null));
}

/**
 * A GM-only card the GM makes public later (Foundry's "Reveal to Everyone") still has where a monster's rolls came from in
 * its content or flags: players see only what the roll was.
 */
export function hideGmParts(html: HTMLElement) {
  if ( (globalThis as {game?: {user?: {isGM?: boolean}}}).game?.user?.isGM ) return;
  for ( const details of html?.querySelectorAll?.(".wildpath-roll-details[data-gm-only]") ?? [] ) {
    const marks = document.createElement("p");
    marks.className = "wildpath-roll-details";
    marks.append(...details.querySelectorAll(".roll-mark"));
    details.replaceWith(...(marks.childElementCount ? [marks] : []));
  }
}

/**
 * A resolution card's named targets highlight their Token on hover and pan to it on click or Enter/Space
 * (structure inspired by Crucible's target links). Hidden targets are never linked by the card, and a Token
 * this client cannot see is ignored.
 */
export function registerChatCardInteractions(hooks: Hooks | undefined = (globalThis as {Hooks?: Hooks}).Hooks) {
  hooks?.on("renderChatMessageHTML", onRollCardRender);
  hooks?.on("renderChatMessageHTML", (_message, html) => hideGmParts(html));
  hooks?.on("renderChatMessageHTML", (_message, html) => {
    for ( const row of html?.querySelectorAll?.<HTMLElement>(".resolution-card [data-target-uuid]") ?? [] ) wireTargetRow(row);
  });
}

export function visibleTokenFor(uuid: string | undefined): CanvasToken | null {
  const resolve = (globalThis as {fromUuidSync?: (uuid: string) => unknown}).fromUuidSync;
  const document = uuid && resolve ? resolve(uuid) as TokenOrActor | null : null;
  const token = document?.object ?? document?.token?.object ?? document?.getActiveTokens?.()[0] ?? null;
  return token?.visible ? token : null;
}

function wireTargetRow(row: HTMLElement) {
  const token = () => visibleTokenFor(row.dataset.targetUuid);
  const pan = () => {
    const center = token()?.center;
    const canvas = (globalThis as {canvas?: {animatePan?(view: {x: number; y: number}): unknown}}).canvas;
    if ( center ) canvas?.animatePan?.({x: center.x, y: center.y});
  };
  row.addEventListener("mouseenter", event => token()?._onHoverIn?.(event, {hoverOutOthers: true}));
  row.addEventListener("mouseleave", event => token()?._onHoverOut?.(event));
  row.addEventListener("click", pan);
  row.addEventListener("keydown", event => {
    if ( (event.key === "Enter") || (event.key === " ") ) {
      event.preventDefault();
      pan();
    }
  });
}
