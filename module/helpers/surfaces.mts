import {WILDPATH} from "../config.mjs";

/**
 * Surfaces (Baldur's Gate 3, the `surfaces` world setting, off by default): a lasting area with a kind
 * (`area.persistence.surface`), which other Actions change where they reach it. What each kind does and what changes it are
 * data (`WILDPATH.SURFACES`, `WILDPATH.SURFACE_CHANGES`); the area itself is an ordinary one of the areas adapter.
 */

type Data = Record<string, unknown>;
interface SurfaceKind {name: string; color?: string; persistence: Data & {triggers?: Array<Data & {action: Data}>}}
interface SurfaceChange {from: string[]; by: Data; to?: string | null; keeps?: boolean; over?: boolean}
/** What an Action that reaches a surface makes of it, as an area's own `endsWhenReached` entry says it (reach). */
export interface SurfaceEnding {actions: Data; fields: "reached"; surface: {to: string | null; keeps: boolean; over: boolean}}

const kinds = () => (WILDPATH as unknown as {SURFACES: Record<string, SurfaceKind | undefined>}).SURFACES;
const changes = () => (WILDPATH as unknown as {SURFACE_CHANGES: SurfaceChange[]}).SURFACE_CHANGES;
const localize = (key: string) => (globalThis as {game?: {i18n?: {localize?(key: string): string}}}).game?.i18n?.localize?.(key) ?? key;

/** Whether the world uses surfaces. */
export const surfacesOn = () =>
  (globalThis as {game?: {settings?: {get?(scope: string, key: string): unknown}}}).game?.settings?.get?.("wildpath", "surfaces") === true;

/** The surface an area's persistence names, while the world uses them: its kind, name and colour; else null. */
export function surfaceOf(persistence: {surface?: string | null} | null | undefined) {
  const kind = persistence?.surface ?? "";
  const data = (kind && surfacesOn()) ? kinds()[kind] : null;
  return data ? {kind, name: localize(data.name), color: data.color} : null;
}

/** The name of the surface an area's persistence says it is, whether or not the world uses surfaces' rules; else null. */
export function surfaceName(persistence: {surface?: string | null} | null | undefined): string | null {
  const data = kinds()[persistence?.surface ?? ""];
  return data ? localize(data.name) : null;
}

/** What an area may say besides its kind without having rules of its own: how long it lasts, and what ends it. */
const PLAIN = ["surface", "duration", "concentration", "elevation", "endsWhen", "endsBeyond", "replacesEarlier", "dispellable", "metadata", "oncePerTurn"];
const plain = (persistence: Data) => Object.entries(persistence)
  .every(([key, value]) => PLAIN.includes(key) || (value == null) || (Array.isArray(value) && !value.length));

/**
 * An area's persistence as it is laid: one that names a surface and has no rules of its own gets its kind's, one with its own
 * (a spell's) keeps those alone. Null for a surface without rules in a world without surfaces: it would only be a colour.
 */
export function laidPersistence<P extends Data>(persistence: P): P | null {
  if ( !persistence.surface || !plain(persistence) ) return persistence;
  const surface = surfaceOf(persistence);
  if ( !surface ) return null;
  const {triggers=[], ...rules} = structuredClone(kinds()[surface.kind]!.persistence ?? {});
  return {...rules, ...persistence, triggers: triggers.map(trigger => ({...trigger,
    action: {schemaVersion: 1, label: surface.name, costs: {allOf: []}, ...trigger.action,
      id: [`surface:${surface.kind}`, ...(trigger.action.id ? [trigger.action.id] : [])].join(":")}}))};
}

/** Whether a trigger is its surface's kind's (laidPersistence), the same in every surface of that kind, not a spell's own. */
export const isKindTrigger = (persistence: {surface?: string | null} | null | undefined, trigger: {action?: Data | null}) =>
  Boolean(persistence?.surface) && `${trigger.action?.id}:`.startsWith(`surface:${persistence!.surface}:`);

/** What changes an area by its surface, after what its own `endsWhenReached` says. */
export function surfaceEndings(persistence: {surface?: string | null} | null | undefined): SurfaceEnding[] {
  const kind = surfaceOf(persistence)?.kind;
  return kind ? changes().filter(({from}) => from.includes(kind)).map(({by, to=null, keeps=false, over=false}) =>
    ({actions: by, fields: "reached", surface: {to, keeps, over}})) : [];
}

/** The kinds of surface, by id, to choose from. */
export const surfaceChoices = (): Record<string, string> =>
  Object.fromEntries(Object.entries(kinds()).map(([kind, data]) => [kind, data!.name]));
