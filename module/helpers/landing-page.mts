import {activeEffectViews} from "./effect-views.mjs";

/**
 * The landing page: what a Scene marked `flags.wildpath.landing.enabled` shows over its canvas. The Scene's background and
 * map pins stay Foundry's; the party is read from its Actors as they are now, and each link is a document's UUID.
 */

type User = {isGM?: boolean};
interface Permitted {testUserPermission(user: unknown, level: string): boolean}
export interface LandingFlags {enabled?: boolean; party?: boolean; title?: string; links?: string[]}
export interface LandingScene {name: string; navName?: string; flags?: {wildpath?: {landing?: LandingFlags}}}
interface LandingItem {type: string; name: string; system?: {levels?: number}}
export interface LandingActor extends Permitted {uuid: string; name: string; img?: string | null; sort?: number; items: Iterable<LandingItem>;
  effects?: Iterable<unknown>; system?: {resources?: {health?: {value?: number; max?: number}}}}
/** A document as `fromUuidSync` gives it; a compendium's is its index entry, which has no permissions of its own. */
export interface LinkedDocument extends Partial<Permitted> {documentName?: string; name: string; parent?: LinkedDocument | null; pack?: string | null; visible?: boolean}

export const LINK_TYPES: readonly string[] = ["JournalEntry", "JournalEntryPage", "Scene", "Actor", "Item", "RollTable", "Macro"];

export const landingOf = (scene: LandingScene | null | undefined): LandingFlags | null => {
  const landing = scene?.flags?.wildpath?.landing;
  return landing?.enabled ? landing : null;
};

/**
 * What marking a Scene as a landing page also changes: token vision goes off, as a player without a Token there would see
 * only black. Turning it back on later stays the GM's choice.
 */
export function landingSceneChanges(scene: LandingScene | null, changes: Pick<LandingScene, "flags">) {
  return (changes.flags?.wildpath?.landing?.enabled === true) && !landingOf(scene) ? {tokenVision: false} : {};
}

const opens = (document: LinkedDocument, user: User): boolean => !document.testUserPermission
  || (document.testUserPermission(user, "LIMITED") && (!document.parent || opens(document.parent, user)));

export function landingPageContext({scene, party, user, players=[], resolve, packVisible=() => false, icon=() => "", conditions=[], concentrationsOf=() => []}: {
  scene: LandingScene; party: LandingActor[]; user: User; players?: User[]; resolve(uuid: string): LinkedDocument | null;
  packVisible?(pack: string): boolean; icon?(type: string): string; conditions?: Array<{id: string; name: string; img: string}>;
  concentrationsOf?(actor: LandingActor): ReadonlyArray<{markers: readonly string[]}>}) {
  const landing = landingOf(scene) ?? {};
  const isGM = user.isGM === true;
  return {
    isGM,
    title: landing.title?.trim() || scene.navName || scene.name,
    // In the order the GM keeps them in the Actors sidebar.
    party: (landing.party === false) ? [] : [...party].sort((a, b) => (a.sort ?? 0) - (b.sort ?? 0)).map(actor => {
      const health = actor.system?.resources?.health;
      const max = Number(health?.max) || 0;
      const value = Number(health?.value) || 0;
      // Hit Points are the owner's and the GM's to see, as in the combat carousel.
      const owned = isGM || actor.testUserPermission(user, "OWNER");
      return {uuid: actor.uuid, name: actor.name, img: actor.img ?? null, opens: isGM || actor.testUserPermission(user, "LIMITED"),
        classes: [...actor.items].filter(item => item.type === "class").map(item => `${item.name} ${item.system?.levels ?? 1}`).join(" / "),
        health: (owned && (max > 0)) ? {value, max, percent: Math.round(Math.min(Math.max(value / max, 0), 1) * 100)} : null,
        // What an ally concentrates on shows in the turn order alone, not here or in the party frame (owner, 2026-12-30).
        conditions: (activeEffectViews as (effects: Iterable<unknown>, conditions: unknown[], options: object) => unknown[])(actor.effects ?? [], conditions,
          {without: owned ? [] : concentrationsOf(actor).flatMap(({markers}) => markers)})};
    }),
    links: (landing.links ?? []).flatMap(uuid => {
      const document = resolve(uuid);
      // Gone, or not theirs to open: a player gets no button; the GM sees why.
      if ( !document ) return isGM ? [{uuid, name: "", icon: "", missing: true, closed: false}] : [];
      if ( !isGM && !(document.pack ? packVisible(document.pack) : opens(document, user)) ) return [];
      return [{uuid, name: document.name, icon: icon(document.documentName ?? ""), missing: false,
        closed: isGM && !document.pack && players.some(player => !opens(document, player))}];
    })
  };
}

/** The links with `uuid` added at the end; one already there moves to the end, so the GM reorders by dropping again. */
export const withLink = (links: readonly string[] | undefined, uuid: string) => [...(links ?? []).filter(link => link !== uuid), uuid];
