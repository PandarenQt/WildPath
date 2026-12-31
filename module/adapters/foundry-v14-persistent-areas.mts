import {createFoundryV14TacticalGridAdapter, foundryOffsetToGridField, gridFieldToFoundryCenterPoint, gridFieldToFoundryOffset, standingAt}
  from "./foundry-v14-tactical-grid-adapter.mjs";
import {createReachFootprint, fieldDistance, fieldKey, fieldsToFeet, footprintDistance, offsetGridField} from "../helpers/grid-footprints.mjs";
import {AREA_SHAPES, createRadialFootprint, onSideOf, ringSections, suggestLanes, wallSections} from "../helpers/tactical-areas.mjs";
import {areaPointHeight, withinHeights} from "./foundry-v14-area-placement.mjs";
import type {PlacedHeights} from "./foundry-v14-area-placement.mjs";
import {foundryFloorCollision} from "./foundry-v14-cover.mjs";
import {rollAmount} from "./foundry-digital-roll-provider.mjs";
import {AREA_ENDS_WHEN, AREA_TURN_UNITS, customEffectId, damageExpressionOf, validateCarriedArea} from "../helpers/action-definitions.mjs";
import {MAX_INTERVAL_RUNS, playerOf, runAuthorityAction} from "./foundry-v14-automation-dispatcher.mjs";
import {difficultTerrainBehavior} from "./foundry-v14-terrain.mjs";
import {carriedClock, clockAfter, combatOf, combatStart, countingFight, deadCreature, joinedClock, planeOf, timeUp, worldTimeOf} from "./foundry-v14-creature-tokens.mjs";
import type {CombatStart, LastingClock} from "./foundry-v14-creature-tokens.mjs";
import {damageTaken} from "../resolvers/action-pipeline-resolver.mjs";
import {ineligibleTarget} from "./foundry-v14-senses.mjs";
import {AUTOMATION_EVENT_TYPES} from "../helpers/automation-events.mjs";
import {parseEntityRef} from "../helpers/entity-refs.mjs";
import {sharingSpace} from "./foundry-v14-occupancy.mjs";
import {brokenConcentrationTargets, outcomeTargets, rolledTargets} from "../helpers/forced-movement.mjs";
import {cellPolygons, outlineWallData, sceneCollision, segmentOutside, wallSenses} from "./foundry-v14-walls.mjs";
import type {WallSense} from "./foundry-v14-walls.mjs";
import {forcedDestination, forcedStepBlocker, lineFields, stepOut, type PushToken} from "./foundry-v14-forced-movement.mjs";
import {areaSpares} from "./foundry-v14-hostility.mjs";
import {gmNotice} from "../helpers/gm-notice.mjs";
import {OBJECT_RULE, RULE_ELEMENT_TYPES, actionFacts, actionTags, normalizeRuleElementType} from "../helpers/rule-elements.mjs";
import {attunementLets, endsOn, hostedRules, itemCounts, itemEndings} from "../helpers/effect-sources.mjs";
import {withRecordedChoices} from "../helpers/level-up.mjs";
import {evaluatePredicate} from "../helpers/predicates.mjs";
import {durationSeconds} from "../helpers/combat-timeline.mjs";
import {turnKeyOf} from "../helpers/combat.mjs";
import {isKindTrigger, laidPersistence, surfaceEndings, surfaceName, surfaceOf} from "../helpers/surfaces.mjs";
import type {SurfaceEnding} from "../helpers/surfaces.mjs";
import {evaluateValueExpression, fillContextPaths, selectTableRows} from "../helpers/value-expressions.mjs";

type Data = Record<string, unknown>;
interface Field {[key: string]: unknown}
interface Grid {distance: number}
interface Level {elevation?: {bottom?: number | null}}
interface Effect {uuid: string; flags?: {wildpath?: {areaRegion?: {sceneId: string; regionId: string}}}; update(data: Data): Promise<unknown>; delete(): Promise<unknown>}
interface Actor {uuid: string; id: string; statuses?: Iterable<string>; createEmbeddedDocuments?(type: string, data: Data[]): Promise<unknown[]>;
  unaffectingRule?(definition: Data, options?: {except?: string[]}): unknown;
  effects?: Iterable<{id: string; system?: {type?: string}; statuses?: Iterable<string>;
    flags?: {wildpath?: {conditionEffect?: {metadata?: {regionId?: string}}}}}>;
  deleteEmbeddedDocuments?(type: string, ids: string[]): Promise<unknown>;
  updateEmbeddedDocuments?(type: string, updates: Data[]): Promise<unknown>}
export interface AreaToken {
  id: string; uuid: string; name?: string; actor: Actor | null; elevation?: number; depth?: number; level?: string | null;
  parent: AreaScene; x?: number; y?: number; width?: number; height?: number; disposition?: number; hidden?: boolean;
  flags?: {wildpath?: {sunlight?: boolean; removed?: unknown; section?: {regionId: string; index: number}}};
  toObject?(): Data;
  update?(data: Data): Promise<unknown>;
}
export interface AreaRegion {
  id: string; flags?: {wildpath?: {area?: AreaFlag}}; parent?: AreaScene | null; levels?: Iterable<string> | null; visibility?: number;
  shapes?: Array<{type?: string; offsets?: Data[]}>;
  behaviors?: Iterable<{id?: string | null; type?: string}>;
  toObject?(): Data;
  update(data: Data, operation?: Data): Promise<unknown>;
  createEmbeddedDocuments?(type: string, data: Data[]): Promise<unknown>;
  deleteEmbeddedDocuments?(type: string, ids: string[]): Promise<unknown>;
  delete(): Promise<unknown>;
}
export interface AreaScene {
  id: string; grid: Grid;
  tokens: {get(id: string): AreaToken | undefined} & Iterable<AreaToken>;
  regions?: Iterable<AreaRegion>;
  lights?: {get(id: string): {delete(): Promise<unknown>} | undefined};
  walls?: Iterable<AreaWall>;
  deleteEmbeddedDocuments?(type: string, ids: string[]): Promise<unknown>;
  updateEmbeddedDocuments?(type: string, updates: Data[]): Promise<unknown>;
  levels?: {get(id: string): Level | undefined; keys?(): Iterable<string>};
  createEmbeddedDocuments(type: string, data: Data[]): Promise<unknown[]>;
}
/**
 * A Wall document as the areas read it. `areaRegion`: an area raised it (blocks). An original an opening area hides keeps
 * the Regions opening it (`openedBy`) and its own senses (`senses`); a `pieceOf` wall is part of one, outside those areas.
 */
interface AreaWall {id: string; c?: number[]; door?: number; levels?: Iterable<string> | null; move?: number; sight?: number;
  light?: number; sound?: number; toObject?(): Data;
  flags?: {wildpath?: {areaRegion?: string; section?: number; openedBy?: string[] | null; senses?: Record<WallSense, number> | null;
    pieceOf?: string}}}
/** What a ram reads of its creature: its `occupancy.ram` Modifier and its movement, which the ram spends. */
interface RamActor {getStatistic?(domains: string[]): {totalModifier?: number} | null;
  system?: {resources?: {movement?: {spent?: number; max?: number}}}; update?(data: Data): Promise<unknown>}
interface Combat {id: string; round: number; turn: number | null; scene?: AreaScene | null; started?: boolean;
  combatant?: {id?: string; tokenId?: string | null} | null; turns?: Array<{id?: string}> | null;
  combatants?: Iterable<{tokenId?: string | null; sceneId?: string | null}>}
/**
 * `once: "turn"`: once a combat turn on a record of its own, whatever the area's `oncePerTurn` (areas.md "Once per turn");
 * outside combat once while its creature stays in the area (dueRuns).
 * `once: "area"`: once in the area's life, for whichever creatures it first runs on (`applied.area-<index>`).
 * `per`: on `area.moved`, its damage once for every `per` feet moved in the area (Spike Growth's 2d4 per 5 feet).
 * `turnOf: "source"`: its `turn.started` and `turn.ended` are its caster's turn, not the turn of a creature in it (runSourceTriggers).
 * `ticks`: it acts only while its area's clock has ticked `from` to `to` times, both inclusive and either open (areaTicks).
 */
interface Trigger {id?: string; on: string[]; once?: "turn" | "area" | null; per?: number; turnOf?: "source" | null;
  /** It acts on a creature walking in without stopping it (apply): water wets whoever wades through. */
  passes?: true;
  /** None: it only springs its area (`budget.springs`: Symbol's glyph stepped on), running nothing. */
  action?: Data;
  ticks?: {from?: number; to?: number} | null;
  /** `"anchor"`: an attached area's entering or leaving answers only its anchor's step onto (or off) the creature (swept);
   * `"creature"`: only the creature's own step in (or out), never its anchor's nor the area appearing around it. */
  mover?: "anchor" | "creature" | null}
/** An Item or effect a `CarriedArea` rule is read from (ownAreas). */
type OwnRule = Data & {id?: string; type?: string; enabled?: boolean; suppressed?: boolean; data?: Data};
interface OwnRuleOwner {id: string; uuid: string; name?: string; type?: string; disabled?: boolean; isSuppressed?: boolean;
  flags?: {wildpath?: {training?: string[]}};
  system?: {ruleElements?: OwnRule[]; attunement?: string; active?: boolean}}
/** A trigger due to act on a creature (dueRuns): its Action (or only what it holds), `count` times. */
interface Run {token: AreaToken & {actor: Actor}; trigger: Trigger; index: number; action: Data; count: number}
interface DueOptions {feet?: number; key?: string | null; appearing?: boolean; sourceTurn?: boolean; creating?: boolean; swept?: boolean}
export interface AreaFlag extends LastingClock {
  schemaVersion: 1;
  actionDefinitionId: string | null; label: string;
  sourceActorRef: string; sourceTokenId: string | null;
  topology: string; fields: Field[]; shape: string; size: number; attached: boolean;
  /** The way a Line runs, one field's step (`push.from: "line"`). */
  direction?: Field;
  /** Its `area.width` in feet: a hollow radial area's or a thick wall's (createRadialFootprint, createWallFootprint), so a moved area keeps it. */
  width?: number;
  band: {bottom: number | null; top: number | null};
  /** How high a placed area lies and on which Level, for the floors that stop it (shutByFloor). None on one made before 2026-12-28. */
  floor?: {height: number; level: string | null} | null;
  persistence: {oncePerTurn: boolean; concentration: boolean; duration: {unit: string; value: number} | null; triggers: Trigger[];
    light?: AreaLight | null; affects?: "enemies" | "allies" | null; obscures?: Obscurity | null;
    /**
     * It ends once its triggers have dealt `damage` in all (Guardian of Faith's 60), or once they have sprung `springs`
     * times (springOut), leaving a radial area of `leaves.size` with `leaves.persistence` at its center (Symbol's sphere).
     */
    budget?: {damage: number; springs?: number; leaves?: {shape: "radial"; size: {value: number; unit?: string}; persistence: Data}} | null;
    /** What ends it (AREA_ENDS_WHEN), one or a list: its caster's fate (endWithSource), or its `fromItem` put away or gone (endWithItem). */
    endsWhen?: string | string[] | null;
    /** It ends once its caster is farther from it than these feet (endBeyond). */
    endsBeyond?: number;
    /** Seen by GMs only until it first springs (a set trap; collectRuns shows it). */
    hidden?: true;
    /** A hidden one is found by a check of `foundBy` (Perception when absent) that meets this DC (foundry-v14-search.mts). */
    foundDC?: number;
    foundBy?: string;
    /** The common Disarm ends it, once it is seen, by a check that meets this DC; 0: any. */
    disarmDC?: number;
    /** The damage a weapon dipped in it adds, false for none (foundry-v14-dip.mts). */
    dip?: string | false;
    /** The kind of surface it is (WILDPATH.SURFACES), which other Actions change (surfaceEndings). */
    surface?: string;
    /** The senses the walls raised on its outline stop (`move`, `sight`, `light`, `sound`): it stays where it was made. */
    blocks?: string[] | null;
    /** Its fields as object sections, `size` feet each, each a Token of one Actor with this AC, HP and rules (raiseSections). */
    sections?: Sections | null;
    /** `"open"`: the walls under it are hidden while it lasts, standing only outside it (syncOpenedWalls). */
    walls?: "open" | null;
    /** An attached area also covers the Token it surrounds (Antimagic Field's caster), wherever it steps (areaCovers). */
    includesAnchor?: boolean | null;
    /** An attached area also covers its anchor's own cells, so a creature sharing that space is in it; the anchor is not (areaFields). */
    includesSpace?: boolean | null;
    /** Creatures it keeps from crossing its edge (barredCrossing). */
    bars?: AreaBars | null;
    /** It ticks once every `every` (a round by default) of its caster's turns, at `at` (turn.started by default; tickClock). */
    clock?: AreaClock | null;
    /** What it is from a tick of its clock on (enterStages): a storm whose rain comes on its fifth turn. */
    stages?: AreaStage[] | null;
    /** Once its whole duration has passed it stays for good (runOut): Wall of Stone. */
    permanent?: boolean | null;
    /** The rules its caster has while it lasts, on its marker (markSource): Conjure Minor Elementals' extra damage. */
    sourceRules?: Data[] | null;
    /** The Actions whose area ends it, or the fields they reach (reach): fire burning Web, a strong wind dispersing Fog Cloud. */
    endsWhenReached?: AreaEnding[] | null;
    /** The spaces near it, on one side of it or all round, that act by themselves (layMargin). */
    margin?: AreaMargin | null};
  /** Its clock so far: the seconds counted (6 a caster turn) and the turn key it last ticked on (tickClock). */
  clock?: {seconds: number; last: string | null} | null;
  /** The tags of its Action (actionTags), when it has any of its own: `ends.ownAreas` picks an area by them (endOwn). */
  actionTags?: string[];
  /** With `bars`: the tags an `Unaffected` rule tests its Action by (actionTags), so one leaving a creature untouched lets it by. */
  tags?: string[] | null;
  /** The damage its triggers have dealt so far, for a `budget`. */
  dealt?: number;
  /** How many times its triggers have sprung so far, for a budget's `springs` (dueRuns). */
  sprung?: number;
  /** Its space is Difficult Terrain (Web, Spike Growth), of these kinds (`web`, `ice`): its Region's movement cost, `cost` times (2). */
  difficultTerrain?: {types: string[]; cost?: number | null; toward?: "source" | null} | null;
  /** The uuid of the gear it lasts with (`endsWhen` `itemGone` or `itemLost`: withCarrier). */
  fromItem?: string;
  /** It is its parent's margin (layMargin), which goes where the parent goes. */
  margin?: true;
  /** Its duration counts from here (LastingClock). */
  createdAt: CombatStart | null;
  applied: Record<string, string>;
  /** The caster's marker, for a concentration area or one with `sourceRules` (its uuid; markSource). */
  concentrationEffect?: string | null;
  /** Which of several casts its caster keeps it is of (`concentration.max`; none for a caster that keeps one). */
  concentrationCast?: string;
  /** The ambient light the area sheds (its id on the Scene). */
  lightId?: string | null;
  /**
   * The Token whose own light the area sheds while it lasts, and that light as it was before any area shed one; `order`
   * counts up among the areas on one Token, the last made being the one it shows (an older world's has none: 0).
   */
  lightToken?: {id: string; previous: {light: Data | null; sunlight: boolean}; order?: number} | null;
  /** The Token an attached area surrounds and follows, when not its caster's (Daylight cast on an object). */
  anchorTokenId?: string | null;
  /**
   * A Token's own area: the `CarriedArea` rule (its id, else `#<its index>`) of the Item or effect (its uuid) it is carried
   * for (ownAreas), and `stamp`, the label and area it was made from, so an edited rule is made again.
   */
  carriedBy?: {owner: string; rule: string; stamp?: string} | null;
  /** The level the spell was cast at, for spells that end it (Daylight ends Darkness of level 3 or lower). */
  castLevel?: number | null;
  /** The world Actor its sections' Tokens stand for (`persistence.sections`), deleted with it. */
  sectionActorId?: string | null;
  /** The area an opened section of it left this one in (`sections.leaves`): each ends with the other (leaveBehind). */
  parentRegionId?: string | null;
  /** An opening laid out for the GM to confirm (`opens`): seen by the GM only, answering nothing and opening no walls. */
  pending?: boolean | null;
  /** Its depth in feet (`persistence.depth`, or an opening's rolled `opens.depth`): how far a `fall` with no feet drops into it. */
  depth?: number | null;
}
/** A GM card's roll entry for an Action's `opens` (gm-prompts): the openings, the area that ran it, and the Action's own. */
interface OpeningsEntry {opens: {label?: string; count: unknown; depth: unknown; width?: {value?: number}; persistence: Data};
  parentArea: ParentArea; actionId: string; name: string; tags?: string[] | null}
/** The lasting area whose trigger ran an Action, as it stood then (parentAreaOf). */
export interface ParentArea {sceneId: string; regionId: string; topology: string; fields: Field[]; castLevel: number | null; depth?: number; direction?: Field}
/**
 * `persistence.bars`: the creatures `who` holds for (every creature when absent), judged with the caster as source, may not
 * cross the area's edge by the `moves` listed (default voluntary) in the `way` barred: "in" (the default), "out" or "both".
 * `pressed: "ends"` (an attached area): it ends when its anchor's move carries its edge across such a creature (pressedAreas).
 * `attacks` (a predicate over actionFacts): the Actions such a creature may not aim across the edge in that way (areaBarsReach).
 * `unaffected` (one too): the Actions such a creature may aim across it, but which leave the creature on the far side untouched.
 */
interface AreaBars {who?: unknown; moves?: string[] | null; way?: "in" | "out" | "both" | null; pressed?: "ends" | null; attacks?: unknown;
  unaffected?: unknown}
/** `leaves`: a lasting area's persistence each opened section leaves in its space (Wall of Ice's Frigid Air; leaveBehind). */
interface Sections {size: number; ac: number; hp: number; ruleElements?: Data[]; leaves?: Data | null; img?: string}
/**
 * What ends a lasting area when an Action's area reaches it (`persistence.endsWhenReached`, reach): an Action its `actions`
 * predicate matches (by its tags and the damage types it deals), ending the whole area or with `fields: "reached"` only
 * the fields it reached, which then hold what it `leaves` (Web's burning cubes). `damage`: only when it rolled at least that
 * much of the types that meet `actions`. `layer`: only the trigger with that id goes (Prismatic Wall's Red),
 * the layers in the order they are listed, and the area once none is left. `grows`: it spreads that many feet all round instead.
 */
interface AreaEnding {actions: Data; fields?: "reached"; leaves?: Data; damage?: number; layer?: string; grows?: number;
  /** What a surface becomes there (surfaceEndings), never written on an area. */
  surface?: SurfaceEnding["surface"]}
/**
 * A lasting area's margin (`persistence.margin`): every space within `distance` feet of the area, its own among them, holding
 * the lasting area `persistence`. `side`, of a wall or a ring: only its caster's side, or only the `"other"`.
 */
interface AreaMargin {distance: number; side?: "caster" | "other"; persistence: Data}
/** A section Token's image when its `sections` names none: a standing object, not Foundry's creature silhouette. */
export const OBJECT_IMG = "icons/svg/obelisk.svg";
/**
 * The Region colours of an area made from another (an `opens` opening, a `sections.leaves` child), fixed rather than the
 * casting user's, so it never looks like its parent: `pending` while laid out for the GM's Open, `derived` once in effect.
 */
export const DERIVED_AREA_COLORS = Object.freeze({pending: "#ffd21f", derived: "#e0561b"});
interface SectionActor {id: string; getTokenDocument(data: Data, options: {parent: unknown}): Promise<{toObject(): Data}>}

/**
 * An object's world Actor (an area's sections, a statue, a crate): an `npc` of threat 0 with its AC and Hit Points typed,
 * and one feature carrying the object rule (`OBJECT_RULE`) and its own rules (Wall of Ice's Immunity to Cold, Vulnerability
 * to Fire). Its type is `object`, which an attack's rules read as `attack.targetType` (Sword of Sharpness). An unlinked
 * Token of it keeps its own Hit Points; at 0 it dies, as any npc does.
 */
export function objectActorData(object: {ac: number; hp: number; ruleElements?: Data[]; img?: string}, label: string) {
  // shortcut: a definition cannot drop the object rule (the GM can, on the Actor); upgrade if Q141's answer wants that.
  const img = object.img || OBJECT_IMG;
  return {name: label, type: "npc", img,
    system: {details: {threat: 0, type: "object"}, defenses: {ac: {value: object.ac}},
      resources: {health: {base: object.hp, value: object.hp}}},
    prototypeToken: {actorLink: false, disposition: (globalThis as {CONST?: {TOKEN_DISPOSITIONS?: {NEUTRAL: number}}}).CONST
      ?.TOKEN_DISPOSITIONS?.NEUTRAL ?? 0, texture: {src: img}},
    items: [{type: "feature", name: label, system: {active: true, ruleElements: [structuredClone(OBJECT_RULE),
      ...structuredClone(object.ruleElements ?? [])]}}]};
}

/**
 * Where a section's Token stands and its size in squares: over the whole section when its fields fill a rectangle (a
 * straight 10-foot section on a 5-foot grid is 2x1 or 1x2), else 1x1 on its first field (a diagonal one).
 */
export function sectionTokenPlacement(scene: {grid: {getTopLeftPoint(offset: unknown): {x: number; y: number}}}, fields: readonly Field[]) {
  const points = fields.map(field => scene.grid.getTopLeftPoint(toOffset(field, {grid: scene.grid}).offset));
  const xs = [...new Set(points.map(point => point.x))];
  const ys = [...new Set(points.map(point => point.y))];
  return (xs.length * ys.length === points.length)
    ? {x: Math.min(...xs), y: Math.min(...ys), width: xs.length, height: ys.length}
    : {...points[0]!, width: 1, height: 1};
}
/** A sectioned area's fields, section by section (`ceil(size / grid distance)` fields each: wallSections, a ring's ringSections). */
const sectionFields = (flag: AreaFlag, sections: Sections, scene: AreaScene) => {
  const distance = Number(scene.grid.distance) || 5;
  const size = Math.ceil(Number(sections.size) / distance);
  return ((flag.shape === AREA_SHAPES.RADIAL) ? ringSections(flag.fields, size, Number(flag.width) / distance)
    : wallSections(flag.fields, size)) as Field[][];
};
/**
 * The light a lasting area sheds from its center, in the Scene's units: Daylight's is bright 60, dim 120, sunlight;
 * Darkness's is darkness. `dispels` ends overlapping areas of the opposite kind cast at that level or lower;
 * `spellLevel` is the spell's own level, when the cast level is not known.
 */
interface AreaLight {bright?: number; dim?: number; sunlight?: boolean; darkness?: boolean; dispels?: number; spellLevel?: number}
/**
 * `ends`: it ends at that many ticks (a fuse, a bottle's smoke dispersing). `resize`: each tick changes an attached area's
 * size by `size` feet, kept within `min` (0 by default) and `max`, and its band's top by `top` feet (resizeArea). `drift`:
 * each tick a placed area moves `distance` feet away from its caster, with `carries` taking the creatures in it along
 * (driftArea).
 */
interface AreaClock {at?: string; every?: {value: number; units: string}; ends?: number;
  resize?: {size?: number; top?: number; min?: number; max?: number}; drift?: {distance: number; carries?: boolean}}
/** From its clock's tick `from` on, an area is this Difficult Terrain and this obscured, whatever it was (`persistence.stages`). */
interface AreaStage {from: number; difficultTerrain?: {types?: string[]; cost?: number; toward?: "source"}; obscures?: Obscurity}
const ROUND = Object.freeze({value: 1, units: "rounds"});
/** A clock's tick length in seconds (a round by default). */
const tickSeconds = (clock: AreaClock) => durationSeconds(clock.every ?? ROUND) || 6;

/**
 * How many times an area's clock has ticked, its age (`area.ticks` in its triggers' expressions, their `ticks` gates): the
 * seconds it counted over its `every` (a round by default); 0 with no clock.
 */
export function areaTicks(flag: AreaFlag) {
  const clock = flag.persistence.clock;
  if ( !clock ) return 0;
  return Math.floor((Number(flag.clock?.seconds) || 0) / tickSeconds(clock));
}
/** A trigger's Action with its area's age written in wherever it reads `area.ticks` (a bead's growing damage). */
const aged = (action: Data, flag: AreaFlag) => fillContextPaths(action, {"area.ticks": areaTicks(flag)}) as Data;

/** The Token an attached area surrounds and follows: the object it was cast on, else its caster. */
const anchorOf = (flag: AreaFlag) => flag.anchorTokenId ?? flag.sourceTokenId;
/** Whether an attached area's Token is gone: V14 is already deleting its Region, unawaited, and a second deletion would fail. */
const goesWithToken = (region: AreaRegion) => {
  const flag = region.flags?.wildpath?.area;
  return Boolean(flag?.attached && region.parent && !region.parent.tokens.get(anchorOf(flag) ?? ""));
};
/** `more`: the other areas of a use placing several (`persistence.count`), each its own Region as the first. */
interface Placement {footprint: {topology: string; fields: Field[]; direction?: Field | null}; definition: Data; sourceTokenId: string; sceneId: string; originTokenId?: string;
  more?: Array<{topology: string; fields: Field[]}>}
/** A lasting area an Action moves (`moveArea`): its Region and its new fields; with `detach`, it is left where it is instead, for that long. */
interface AreaMove {sceneId: string; regionId: string; fields: Field[]; direction?: Field; detach?: {duration?: {unit: string; value: number}}}

export const AREA_EVENTS = Object.freeze({CREATED: "area.created", ENTERED: "area.entered", EXITED: "area.exited", MOVED: "area.moved",
  RAMMED: "area.rammed", ENDED: "area.ended", TURN_STARTED: "turn.started", TURN_ENDED: "turn.ended"});
const TURN_EVENTS: readonly string[] = [AREA_EVENTS.TURN_STARTED, AREA_EVENTS.TURN_ENDED];
const selfTargeted = (action: Data) => (action.targeting as Data | undefined)?.type === "self";
/**
 * A trigger's action with its damage `count` times over, in one roll: 2d4 three times is 6d4. Any other expression
 * (dice counted or bonused by an expression, a constant, a sum) is added to itself.
 */
const repeatedDamage = (action: Data, count: number) => ((count === 1) ? action : {...action,
  damage: ((action.damage ?? []) as Data[]).map(part => {
    const expression = damageExpressionOf(part) as Data | null;
    const dice = expression?.number ?? expression?.count ?? 1;
    const plain = (expression?.type === "dice") && (typeof dice === "number")
      && ((expression.bonus == null) || (typeof expression.bonus === "number"));
    return {...part, expression: plain
      ? {...expression, number: count * dice, ...((expression.bonus == null) ? {} : {bonus: count * (expression.bonus as number)})}
      : {type: "add", terms: Array.from({length: count}, () => expression)}};
  })});
/**
 * An effect its trigger gives only while its creature is in the area (a `leavesArea` ending in either place, any form:
 * Web's Restrained `metadata.endsWhen: "leavesArea"`, a homebrew hex `endsWhen: ["leavesArea", "damaged"]`).
 */
const leavesArea = (effect: Data) => Boolean(endsOn(effect, "leavesArea"));
/**
 * Its Action with only what it gives while in the area whatever a save does (Spirit Guardians' Half Speed: `leavesArea`, no
 * outcome policy), else null. That is on every creature in the area: given again on each entering, though once a turn has
 * spent the save and damage, and as the area appears around it.
 */
const heldOnly = (action: Data | undefined) => {
  if ( !action ) return null;
  const gated = (effect: Data) => (effect.saveOutcomePolicy ?? effect.savePolicy ?? effect.checkOutcomePolicy
    ?? (effect.application as Data | undefined)?.saveOutcomePolicy) != null;
  const effects = ((action.effects ?? []) as Data[]).filter(effect => leavesArea(effect) && !gated(effect));
  return (effects.length && !action.attack) ? {schemaVersion: action.schemaVersion, id: action.id, label: action.label,
    costs: {allOf: []}, ...(action.tags ? {tags: action.tags} : {}), effects} : null;
};
/** An area acting on one side (Spirit Guardians' enemies, a sanctuary's allies) leaves the other alone (areaSpares). */
function spares(flag: AreaFlag, token: AreaToken) {
  const caster = flag.sourceTokenId ? token.parent.tokens.get(flag.sourceTokenId) : null;
  return areaSpares(flag.persistence.affects, caster, token);
}
/**
 * Whether an area's trigger may act on a creature, on every event: not one its rules leave untouched by the area's spell
 * (`Unaffected`; its caster's own excepted), nor one the trigger's `targeting.eligible` leaves out, judged with the caster
 * as source (2024 Conjure Animals' "a creature you can see": `seenBySource`, Q30), nor one on another plane than its
 * caster (an Ethereal one, a Trapped prisoner's hidden Token; planeOf), which the authority would leave out of the run
 * anyway, leaving it an empty target prompt. `except`: ids of the creature's effects whose rules count for nothing here
 * (release: what the area it leaves gave it, which is going).
 */
function reaches(flag: AreaFlag, trigger: Trigger, token: AreaToken, except: string[] = []) {
  const caster = flag.sourceTokenId ? token.parent.tokens.get(flag.sourceTokenId) : null;
  // shortcut: no exception for a creature its caster holds there (`targeting.sourceCondition`, the runtime's heldThere): an
  // area trigger never carries one to the authority (runAuthorityAction sets its own targeting); add both when one must.
  return (planeOf(token.actor) === planeOf(caster?.actor))
    && !((token.actor?.uuid !== flag.sourceActorRef) && token.actor?.unaffectingRule?.(trigger.action ?? {}, {except}))
    // Another creature only (`targeting.notSelf`: "a creature other than you", a Ring of Shooting Stars' sphere).
    && !((trigger.action?.targeting as Data | undefined)?.notSelf && (token.id === flag.sourceTokenId))
    && !ineligibleTarget((trigger.action?.targeting as Data | undefined)?.eligible, token as never, caster as never);
}
const releases = (flag: AreaFlag) => flag.persistence.triggers.some(trigger => ((trigger.action?.effects ?? []) as Data[]).some(leavesArea));
/** Whether an area answers `event`: a trigger on it, or for leaving, effects that end on leaving (release). */
const answers = (flag: AreaFlag, event: string) => flag.persistence.triggers.some(trigger => trigger.on.includes(event))
  || ((event === AREA_EVENTS.EXITED) && releases(flag));
/**
 * Its trigger's Action, each effect that ends on leaving naming its Region (`metadata.regionId`), so release finds it.
 * A condition is its own instance per source (Q19), so the webs' Restrained is stamped beside a Net's and leaving ends only
 * the webs'. A custom effect is still one effect (Q93 (d)): applied again it refreshes the one its creature holds, known
 * by its status, its custom id (it has no condition type, so any other custom effect would otherwise look like it), and
 * keeps that one's stamp: none when given from elsewhere, another area's when held from it (two Antimagic Fields
 * overlapping), which hands it over on leaving (release).
 */
const stamped = (action: Data, region: AreaRegion, actor: Actor) => {
  const regionOf = (effect: Data) => {
    const held = (effect.type === "effect") ? [...(actor.effects ?? [])].find(held =>
      [...(held.statuses ?? [])].includes(customEffectId(String(action.id), effect))) : undefined;
    return held ? held.flags?.wildpath?.conditionEffect?.metadata?.regionId : region.id;
  };
  return ((action.effects ?? []) as Data[]).some(leavesArea) ? {...action, effects: (action.effects as Data[]).map(effect => {
    const regionId = leavesArea(effect) ? regionOf(effect) : null;
    return regionId ? {...effect, metadata: {...(effect.metadata as Data), regionId}} : effect;
  })} : action;
};
const reachFootprint = createReachFootprint as unknown as (options: Data) => {fields: Field[]};
const radialFootprint = createRadialFootprint as unknown as (options: Data) => {fields: Field[]};
const keyOf = fieldKey as unknown as (field: Field, topology?: string) => string;
const distanceOf = fieldDistance as unknown as (a: Field, b: Field, topology?: string) => number;
const toOffset = gridFieldToFoundryOffset as unknown as (field: Field, options: {grid: unknown}) => {offset?: Data};
/** The Region shape that draws an area's fields. */
const gridShapes = (fields: Field[], scene: {grid: unknown}) => [{type: "grid", offsets: fields.map(field => toOffset(field, {grid: scene.grid}).offset)
  .filter(Boolean)}];
const laneFields = suggestLanes as unknown as (options: {fields: Field[]; topology: string; gridDistance: number; width: number;
  count: number; cost(field: Field): number}) => Field[][];
const toCenter = gridFieldToFoundryCenterPoint as unknown as (field: Field, options: {scene: unknown; grid: unknown}) => {point?: {x: number; y: number}};

/**
 * A lasting area is a Foundry Region (V14's template successor) whose `flags.wildpath.area` holds the rules:
 * the covered fields, the caster, the vertical band and the triggers. Foundry draws the exact fields as a
 * `grid` shape and keeps an emanation's Region attached to its caster's Token; WildPath decides who is inside.
 */
export function persistentAreaRegionData({placement, sourceToken, origin=sourceToken, combat, color}: {
  placement: Placement; sourceToken: AreaToken; combat: Combat | null; color?: unknown;
  /** The Token whose space it was placed from, whose Level and height it is on (`actsFrom`). */
  origin?: AreaToken;
}) {
  const definition = placement.definition as {id?: string; label?: string; area?: {shape?: string; size?: {value?: number};
    width?: {value?: number}; height?: {value?: number}; persistence?: Data}};
  const area = definition.area ?? {};
  const persistence = (area.persistence ?? {}) as {oncePerTurn?: boolean; concentration?: boolean;
    duration?: {unit: string; value?: number}; elevation?: {bottom?: number | null; top?: number | null}; triggers?: Trigger[];
    light?: AreaLight; affects?: string; difficultTerrain?: {types?: string[]; cost?: number; toward?: string}; obscures?: string;
    budget?: {damage?: number; springs?: number; leaves?: NonNullable<AreaFlag["persistence"]["budget"]>["leaves"]};
    endsWhen?: string | string[]; metadata?: {fromItem?: string}; endsBeyond?: number; blocks?: string[]; sections?: Sections; walls?: string; includesAnchor?: boolean; includesSpace?: boolean; depth?: number; hidden?: boolean; foundDC?: number; foundBy?: string; disarmDC?: number;
    bars?: AreaBars; clock?: AreaClock; sourceRules?: Data[]; endsWhenReached?: AreaEnding[]; margin?: AreaMargin};
  const scene = sourceToken.parent;
  // Bands are authored relative to the floor of the caster's Level; a missing bound is open.
  const floor = Number(scene.levels?.get(String(origin.level))?.elevation?.bottom) || 0;
  const bound = (value: number | null | undefined) => (value === null) || (value === undefined) ? null : floor + Number(value);
  // One that stands where it was made (`fixed`: Globe of Invulnerability's "immobile") covers its caster's space too.
  const fixed = (area.shape === AREA_SHAPES.EMANATION) && ((persistence as {fixed?: boolean}).fixed === true);
  const attached = (area.shape === AREA_SHAPES.EMANATION) && !fixed;
  // Without its own band, a placed area keeps its cast's height (areaHeights): Sleet Storm's 40-foot Cylinder, a Wall of
  // Fire's 20 feet. shortcut: from the floor, not the cast's point height; upgrade by carrying that height in the placement.
  const height = Number(area.height?.value ?? NaN);
  const elevation = persistence.elevation
    ?? ((!attached && Number.isFinite(height)) ? {bottom: Math.min(0, height), top: Math.max(0, height)} : undefined);
  // Placed from no Token (laySurface), whoever lays it says where it lies.
  const placedAt = (attached || !origin.id) ? null : placedFloor(origin, placement.footprint);
  // A Cube or Sphere without a height reaches its size up, as its cast does, so a flier far over a Web is not in it.
  // shortcut: from the highest of its floor, its point and its caster, and open below; upgrade with the cast's own heights.
  const size = Number(area.size?.value) || 0;
  const over = origin.id && !attached && !elevation && size && ([AREA_SHAPES.CUBE, AREA_SHAPES.RADIAL] as unknown[]).includes(area.shape);
  const band = {bottom: bound(elevation?.bottom),
    top: over ? Math.max(floor, placedAt?.height ?? floor, standingAt(origin).elevation) + size : bound(elevation?.top)};
  // To its caster's next turn (`turnStart`, `turnEnd`): a clock of that many ticks, which counts its caster's turns alone.
  // One made on its caster's turn sees that turn's end first. Outside combat world time counts it (onWorldTime).
  const lasting = persistence.duration;
  const turnBound = AREA_TURN_UNITS.includes(String(lasting?.unit));
  const clock: AreaClock | undefined = !turnBound ? persistence.clock : {at: (lasting!.unit === "turnEnd") ? AREA_EVENTS.TURN_ENDED : AREA_EVENTS.TURN_STARTED,
    ends: (Number(lasting!.value) || 1) + (((lasting!.unit === "turnEnd") && (combat?.combatant?.tokenId === sourceToken.id)) ? 1 : 0)};
  const flag: AreaFlag = {
    schemaVersion: 1,
    actionDefinitionId: definition.id ?? null, label: definition.label ?? "Area",
    sourceActorRef: sourceToken.actor?.uuid ?? "", sourceTokenId: sourceToken.id,
    topology: placement.footprint.topology, fields: placement.footprint.fields, shape: String(area.shape),
    size, attached, band,
    ...(placedAt ? {floor: placedAt} : {}),
    ...((area.shape === "line") && placement.footprint.direction ? {direction: placement.footprint.direction} : {}),
    ...((Number(area.width?.value) > 0) ? {width: Number(area.width?.value)} : {}),
    persistence: {oncePerTurn: persistence.oncePerTurn !== false, concentration: persistence.concentration === true,
      duration: turnBound ? null : (lasting as {unit: string; value: number} | undefined) ?? null, triggers: persistence.triggers ?? [], light: persistence.light ?? null,
      ...((persistence.affects === "enemies") || (persistence.affects === "allies") ? {affects: persistence.affects} : {}),
      ...(OBSCURITIES.includes(persistence.obscures as Obscurity) ? {obscures: persistence.obscures as Obscurity} : {}),
      ...(persistence.budget ? {budget: {damage: Number(persistence.budget.damage) || 0,
        ...((Number(persistence.budget.springs) > 0) ? {springs: Number(persistence.budget.springs)} : {}),
        ...(persistence.budget.leaves ? {leaves: structuredClone(persistence.budget.leaves)} : {})}} : {}),
      ...([persistence.endsWhen ?? []].flat().some(ending => AREA_ENDS_WHEN.includes(ending)) ? {endsWhen: persistence.endsWhen} : {}),
      ...((Number(persistence.endsBeyond) > 0) ? {endsBeyond: Number(persistence.endsBeyond)} : {}),
      ...((persistence.hidden === true) ? {hidden: true as const} : {}),
      ...(Number.isFinite(persistence.foundDC) ? {foundDC: Number(persistence.foundDC)} : {}),
      ...(persistence.foundBy ? {foundBy: String(persistence.foundBy)} : {}),
      ...(Number.isFinite(persistence.disarmDC) ? {disarmDC: Number(persistence.disarmDC)} : {}),
      ...(((persistence as {dip?: string | false | null}).dip != null) ? {dip: (persistence as {dip: string | false}).dip} : {}),
      ...((persistence as {surface?: string}).surface ? {surface: String((persistence as {surface?: string}).surface)} : {}),
      ...(persistence.blocks?.length ? {blocks: [...persistence.blocks]} : {}),
      ...(persistence.sections ? {sections: structuredClone(persistence.sections)} : {}),
      ...(persistence.walls === "open" ? {walls: "open" as const} : {}),
      ...(persistence.includesAnchor === true ? {includesAnchor: true} : {}),
      ...(persistence.includesSpace === true ? {includesSpace: true} : {}),
      ...(persistence.bars ? {bars: structuredClone(persistence.bars)} : {}),
      ...(clock ? {clock: structuredClone(clock)} : {}),
      ...((persistence as {permanent?: boolean}).permanent ? {permanent: true} : {}),
      ...((persistence as {stages?: AreaStage[]}).stages?.length ? {stages: structuredClone((persistence as {stages?: AreaStage[]}).stages)} : {}),
      ...(persistence.sourceRules?.length ? {sourceRules: structuredClone(persistence.sourceRules)} : {}),
      ...(persistence.endsWhenReached?.length ? {endsWhenReached: structuredClone(persistence.endsWhenReached)} : {}),
      ...((persistence.margin && !attached) ? {margin: structuredClone(persistence.margin)} : {})},
    ...(persistence.metadata?.fromItem ? {fromItem: persistence.metadata.fromItem} : {}),
    ...(persistence.bars ? {tags: actionTags(definition)} : {}),
    ...((definition as {tags?: string[]}).tags?.length ? {actionTags: actionTags(definition)} : {}),
    // A fight not begun yet counts nothing: it takes the area up at its first turn (joinFight).
    createdAt: combat?.round ? combatStart(combat) : null,
    applied: {},
    // How deep it is (a pit's floor), for a `fall` with no feet that its trigger runs; an opening's rolled depth replaces it.
    ...((Number(persistence.depth) > 0) ? {depth: Number(persistence.depth)} : {}),
    ...(persistence.difficultTerrain ? {difficultTerrain: {types: [...(persistence.difficultTerrain.types ?? [])],
      ...(persistence.difficultTerrain.cost ? {cost: Number(persistence.difficultTerrain.cost)} : {}),
      ...((persistence.difficultTerrain.toward === "source") ? {toward: "source" as const} : {})}} : {})
  };
  if ( fixed ) Object.assign(flag, standingFrom(flag, scene));
  return {
    name: flag.label,
    ...(color === undefined ? {} : {color}),
    shapes: gridShapes(flag.fields, scene),
    // Difficult Terrain costs its movement twice over, or its `cost` times (foundry-v14-terrain.mts); Foundry's ruler shows that too.
    ...(flag.difficultTerrain ? {behaviors: [difficultTerrainBehavior(flag.difficultTerrain.cost ?? undefined)]} : {}),
    // One around its creature rises and sinks with it: Foundry moves an attached Region's heights along.
    elevation: {...reachedHeights(flag, attached ? bodyOf(sourceToken) : null)},
    ...(origin.level ? {levels: [origin.level]} : {}),
    attachment: {token: attached ? sourceToken.id : null},
    // Everyone sees a known hazard; V14's default would show it only on the Regions layer.
    visibility: regionVisibility(flag.persistence),
    highlightMode: "coverage",
    flags: {wildpath: {area: flag}}
  };
}

/** Where an attached area's fields are centred, by the fields worked out from there (areaFields). */
interface Origin {x?: number; y?: number; elevation: number; level: string | null; body?: Heights}
const ORIGINS = new WeakMap<Field[], Origin>();

interface Heights {bottom: number | null; top: number | null}
/** The heights a Token's body stands between, its feet at `feet`. */
const bodyOf = (token: AreaToken, feet = standingAt(token).elevation) =>
  ({bottom: feet, top: feet + ((Number(token.depth) || 1) * token.parent.grid.distance)});
/**
 * The heights an area reaches: its band, or for one around a creature (its `body`) that has none, its size above and below that
 * creature, as its cast does (areaHeights). So a flier far over Spirit Guardians is not in it.
 */
function reachedHeights({attached, band, size}: Pick<AreaFlag, "attached" | "band" | "size">, body: Heights | null | undefined): Heights {
  return (attached && body && (band.bottom === null) && (band.top === null)) ? {bottom: body.bottom! - size, top: body.top! + size} : band;
}

/** The height and Level of an area its caster placed: its point's (areaPointHeight), an aimed one's (a cone, a line) its caster's. */
function placedFloor(sourceToken: AreaToken, footprint: unknown): NonNullable<AreaFlag["floor"]> | null {
  const {origin, point, aim, fields} = footprint as {origin?: Field; point?: Field; aim?: unknown; fields: Field[]};
  const scene = sourceToken.parent;
  if ( !foundryFloorCollision(scene) ) return null;
  const at = aim ? null : areaFieldsCenter((point ?? origin) ? [(point ?? origin)!] : fields, scene);
  return {height: at ? areaPointHeight(sourceToken as never, at) : standingAt(sourceToken).elevation, level: sourceToken.level ?? null};
}

/** Where an area lies now, for one it leaves: a placed one's `floor`, an attached one's the Token's it surrounds. */
function floorOf(flag: AreaFlag, scene: AreaScene | null | undefined): AreaFlag["floor"] {
  const anchor = flag.attached ? scene?.tokens.get(anchorOf(flag) ?? "") : null;
  return anchor ? {height: standingAt(anchor).elevation, level: anchor.level ?? null} : (flag.attached ? null : (flag.floor ?? null));
}

/**
 * Whether a floor (foundryFloorCollision) shuts a creature with its feet at `feet` off from an area covering its `fields`
 * (Q168): from the creature an attached area surrounds, else straight up or down from the height it was placed at.
 */
function shutByFloor(flag: AreaFlag, covered: Field[], fields: Field[], token: AreaToken, feet: number) {
  const scene = token.parent;
  const origin: Origin | null = ORIGINS.get(covered) ?? ((!flag.attached && flag.floor) ? {elevation: flag.floor.height, level: flag.floor.level} : null);
  const floors = origin ? foundryFloorCollision(scene) : null;
  if ( !origin || !floors ) return false;
  const elevation = feet + ((Number(token.depth) || 1) * scene.grid.distance / 2);
  // Every Level's floors, as the two heights decide: a step up the stairs is judged before its Token is on the new Level.
  return fields.every(field => {
    const {point} = toCenter(field, {scene, grid: scene.grid});
    return !!point && Boolean(floors({x: origin.x ?? point.x, y: origin.y ?? point.y, elevation: origin.elevation}, {...point, elevation}, {levels: [undefined]}));
  });
}

/**
 * The fields an area covers: an emanation is recomputed around its caster's footprint, now or at `position`
 * (where a step takes it) or around `anchorFields` (the fields its caster stands on at a step start).
 */
export function areaFields(flag: AreaFlag, scene: AreaScene, {position=null, anchorFields=null}:
  {position?: Data | null; anchorFields?: Field[] | null}={}): Field[] {
  if ( !flag.attached ) return flag.fields;
  const anchor = anchorOf(flag);
  const caster = anchor ? scene.tokens.get(anchor) : null;
  if ( !caster ) return [];
  const footprint = anchorFields ? {ok: true, footprint: {topology: flag.topology, fields: anchorFields}}
    : createFoundryV14TacticalGridAdapter({scene}).tokenToFootprint(caster, position ? {position} : {}) as {ok: boolean; footprint?: Data};
  if ( !footprint.ok || !footprint.footprint ) return [];
  const fields = reachFootprint({source: footprint.footprint, reachDistance: flag.size, gridDistance: scene.grid.distance,
    includeOccupied: flag.persistence?.includesSpace === true}).fields;
  const center = areaFieldsCenter((footprint.footprint as {fields: Field[]}).fields, scene);
  const body = bodyOf(caster, Number((position as {elevation?: number} | null)?.elevation ?? standingAt(caster).elevation));
  if ( center ) ORIGINS.set(fields, {...center, level: caster.level ?? null, elevation: (body.bottom + body.top) / 2, body});
  return fields;
}

/** An area around a Token as one that stands where that Token is now, its own space covered too (`fixed`, `moveArea.detach`). */
function standingFrom(flag: AreaFlag, scene: AreaScene) {
  const anchor = scene.tokens.get(anchorOf(flag) ?? "");
  return {attached: false, shape: AREA_SHAPES.RADIAL as string, floor: floorOf({...flag, attached: true}, scene) ?? null,
    band: reachedHeights({...flag, attached: true}, anchor ? bodyOf(anchor) : null),
    fields: areaFields({...flag, attached: true, persistence: {...flag.persistence, includesSpace: true}}, scene)};
}

/** Whether an area lies on the ground, where a jump goes over it: one without height (Burning Ground), or a pit to `fall` in. */
const onTheGround = (flag: AreaFlag) => ((flag.band.bottom !== null) && (flag.band.bottom === flag.band.top)) || (flag.depth != null)
  || (flag.persistence?.triggers ?? []).some(({action}) => Boolean((action as {fall?: unknown} | undefined)?.fall));

/**
 * Whether a Token stands in an area: any of its fields is covered, its height overlaps the area's band and no floor shuts it off.
 * With `position.airborne` (a jump going on there, overGround) it is over one that lies on the ground, not in it.
 */
export function areaCovers(flag: AreaFlag, token: AreaToken, {fields=null, position=null}: {fields?: Field[] | null; position?: Data | null}={}) {
  // An emanation surrounds its caster (or object), outside it unless it `includesAnchor`: then inside wherever it steps.
  if ( (token.id === anchorOf(flag)) && flag.attached ) return flag.persistence?.includesAnchor === true;
  if ( position?.airborne && onTheGround(flag) ) return false;
  const scene = token.parent;
  const covered = fields ?? areaFields(flag, scene);
  if ( !covered.length ) return false;
  const adapter = createFoundryV14TacticalGridAdapter({scene});
  const footprint = adapter.tokenToFootprint(token, position ? {position} : {}) as {ok: boolean; footprint?: {fields: Field[]}};
  if ( !footprint.ok ) return false;
  return footprintCovered(flag, covered, footprint.footprint?.fields, token,
    Number((position as {elevation?: number} | null)?.elevation ?? standingAt(token).elevation));
}

/** Which of its Scene's Tokens stand in an area (areaCovers): an emanation's fields are worked out once for all of them. */
function coveredTokens(flag: AreaFlag, scene: AreaScene, tokens: Iterable<AreaToken> = scene.tokens) {
  const fields = areaFields(flag, scene);
  return [...tokens].filter(token => areaCovers(flag, token, {fields}));
}

/** A placed area's fields `rows` rows wider all round, or narrower when below 0 (none left once it is too narrow). */
function grown({topology, fields}: AreaFlag, rows: number): Field[] {
  const near = (around: Field[]) => reachFootprint({source: {topology, fields: around}, reachDistance: Math.abs(rows), gridDistance: 1,
    includeOccupied: true}).fields;
  if ( rows >= 0 ) return near(fields);
  const own = coveredKeys(fields, topology);
  const lost = coveredKeys(near(near(fields).filter(field => !own.has(keyOf(field, topology)))), topology);
  return fields.filter(field => !lost.has(keyOf(field, topology)));
}

/** The keys of an area's covered fields: every Token and step of a path asks the same array, which is replaced, never changed. */
const COVERED_KEYS = new WeakMap<Field[], Set<string>>();
function coveredKeys(covered: Field[], topology: AreaFlag["topology"]) {
  let keys = COVERED_KEYS.get(covered);
  if ( !keys ) COVERED_KEYS.set(covered, keys = new Set(covered.map(field => keyOf(field, topology))));
  return keys;
}

/** Whether a footprint's fields, `token` standing in them with its feet at `feet`, are in an area's `covered` fields and band. */
function footprintCovered(flag: AreaFlag, covered: Field[], footprint: Field[] | undefined, token: AreaToken, feet: number) {
  const keys = coveredKeys(covered, flag.topology);
  const within = (footprint ?? []).filter(field => keys.has(keyOf(field, flag.topology)));
  if ( !within.length ) return false;
  const head = feet + ((Number(token.depth) || 0) * token.parent.grid.distance);
  const {bottom, top} = reachedHeights(flag, ORIGINS.get(covered)?.body);
  return ((bottom === null) || (head >= bottom)) && ((top === null) || (feet <= top))
    && !shutByFloor(flag, covered, within, token, feet);
}

/**
 * The way ("in" or "out") a step from the fields `from` to `to` would cross an area's edge that its `bars` keep `token`
 * from crossing by a `kind` of move, else null. Never barred: the Token an attached area surrounds (it carries the edge),
 * a creature the area's `affects` spares, one on another plane than its caster (planeOf), one its rules leave untouched by
 * the area's Action (`Unaffected` against its flag's `tags`, its caster's own excepted, as reaches judges a trigger), one
 * `bars.who` leaves out (judged with the caster as source, as a trigger's `eligible` is: Q30), and a step that stays
 * inside or outside.
 * `feet`: its elevation before and after the step.
 */
export function barredCrossing(flag: AreaFlag, token: AreaToken, {from, to, feet}: {from: Field[] | undefined; to: Field[] | undefined;
  feet: [number, number]}, kind: string) {
  if ( !(flag.persistence?.bars?.moves ?? ["voluntary"]).includes(kind) || !barsHold(flag, token) ) return null;
  const covered = areaFields(flag, token.parent);
  return barredWay(flag.persistence.bars!, footprintCovered(flag, covered, from, token, feet[0]),
    footprintCovered(flag, covered, to, token, feet[1]));
}

/** Whether an area's `bars` judge `token` at all (barredCrossing lists who they never judge). */
function barsHold(flag: AreaFlag, token: AreaToken) {
  const bars = flag.persistence?.bars;
  if ( !bars || flag.pending || (flag.attached && (token.id === anchorOf(flag))) ) return false;
  const caster = flag.sourceTokenId ? token.parent.tokens.get(flag.sourceTokenId) : null;
  return !(areaSpares(flag.persistence.affects, caster, token) || (planeOf(token.actor) !== planeOf(caster?.actor))
    || ((token.actor?.uuid !== flag.sourceActorRef) && token.actor?.unaffectingRule?.({tags: flag.tags ?? []}))
    || ineligibleTarget(bars.who, token as never, caster as never));
}

/** The way ("in" or "out") a creature inside `before` and `after` a move crosses the edge, when `bars` bar that way; else null. */
function barredWay(bars: AreaBars, before: boolean, after: boolean) {
  if ( before === after ) return null;
  const way = after ? "in" : "out";
  return ((bars.way ?? "in") === way) || (bars.way === "both") ? way : null;
}

/**
 * The Regions of `owner`'s attached areas with `bars.pressed: "ends"` that its step from `previous` to `position` carries
 * across a creature they bar, in a way they bar: newly inside under "in", newly outside under "out", either under "both"
 * (Antilife Shell: "If you move so that an affected creature is forced to pass through the barrier, the spell ends"). The
 * creature does not move, so the bars' `moves` do not apply: `pressed` is the opt-in, and any move of the anchor counts. A
 * creature removed from the scene (removedMarker), a dead one and a Token with no actor are not pressed.
 */
export function pressedAreas(owner: AreaToken, {previous, position}: {previous: Data; position: Data}) {
  // shortcut: the anchor's forced moves and teleports press too (the design's "its anchor's move"); pass the step's
  // movement kind and skip them if the owner rules that only "you move" (its own movement) counts.
  const scene = owner?.parent;
  if ( !scene ) return [];
  return sceneAreas(scene).filter(({flag}) => flag.attached && (anchorOf(flag) === owner.id) && (flag.persistence?.bars?.pressed === "ends"))
    .filter(({flag}) => {
      const [before, after] = [areaFields(flag, scene, {position: previous}), areaFields(flag, scene, {position})];
      // A dead creature or an actor-less Token is an object (as apply judges): pressing it ends nothing.
      return [...scene.tokens].some(token => token.actor && !deadCreature(token.actor) && !removedMarker(token) && barsHold(flag, token)
        && barredWay(flag.persistence.bars!, areaCovers(flag, token, {fields: before}), areaCovers(flag, token, {fields: after})));
    }).map(({region}) => region);
}

/**
 * The transition policy (movement-paths.mjs) of `token`'s voluntary move: a step crossing a lasting area's edge its `bars`
 * keep it from crossing is refused (Hallow's "can't willingly enter"), for the GM's drags too, as Frightened is. Null
 * when no area on its Scene bars. A step's own `feet` are the heights it goes from and to; without them it is judged at the
 * Token's elevation, and at `elevation` (where the move ends) after the last one.
 */
export function areaBarPolicy(token: AreaToken | null | undefined, {elevation}: {elevation?: number | null} = {}) {
  const barring = token?.parent ? sceneAreas(token.parent).filter(({flag}) => flag.persistence?.bars) : [];
  if ( !barring.length ) return null;
  const start = Number(token!.elevation) || 0;
  const end = ((elevation != null) && Number.isFinite(Number(elevation))) ? Number(elevation) : start;
  return ({fromFootprint, toFootprint, movementKind, transitionIndex, path, feet}: {fromFootprint?: {fields?: Field[]}; feet?: [number, number];
    toFootprint?: {fields?: Field[]}; movementKind?: string; transitionIndex?: number; path?: {anchors?: unknown[]}}) => {
    if ( (movementKind && (movementKind !== "voluntary")) || !fromFootprint || !toFootprint ) return {ok: true};
    const last = transitionIndex === ((path?.anchors?.length ?? 0) - 2);
    for ( const {flag} of barring ) {
      const way = barredCrossing(flag, token!, {from: fromFootprint.fields, to: toFootprint.fields, feet: feet ?? [start, last ? end : start]},
        "voluntary");
      if ( way ) return {ok: false, code: "AREA_BARRED", reason: `${flag.label} bars it from ${way === "in" ? "entering" : "leaving"}.`};
    }
    return {ok: true};
  };
}

interface Landing {x: number; y: number; elevation?: number | null}
/**
 * The first lasting area whose `bars` keep `token` from a `kind` of move ("forced": a push's step or a throw's landing;
 * "teleport") from where it stands (or `from`, a top left) to `position` (a top left, at its `elevation`, else the Token's),
 * as its label and the way it would cross; null when none. Only the moves WildPath judges as an Action's or a rider's own call it
 * (forcedStepBlocker, pushLanding, a teleport's or swap's landing), never spaceBeside, so a creature stepping out of a new
 * wall or reappearing from Banishment is not barred. An area attached to one of the `along` Tokens (a carrier the creature
 * moves with) is skipped: its edge moves with them, so the creature never crosses it.
 */
export function areaBarsLanding(token: AreaToken, position: Landing, kind: string, {from, along=[]}:
  {from?: Landing; along?: readonly {id?: string | null}[]} = {}) {
  const scene = token?.parent;
  const barring = scene ? sceneAreas(scene).filter(({flag}) => flag.persistence?.bars
    && !(flag.attached && along.some(other => other.id === anchorOf(flag)))) : [];
  if ( !barring.length ) return null;
  const adapter = createFoundryV14TacticalGridAdapter({scene});
  const fieldsAt = (at: Landing) => (adapter.tokenToFootprint(token, {position: at}) as {footprint?: {fields?: Field[]}}).footprint?.fields;
  const feet = (at: Landing) => Number(at.elevation ?? token.elevation) || 0;
  const start = from ?? {x: Number(token.x), y: Number(token.y)};
  const step = {from: fieldsAt(start), to: fieldsAt(position), feet: [feet(start), feet(position)] as [number, number]};
  for ( const {flag} of barring ) {
    const way = barredCrossing(flag, token, step, kind);
    if ( way ) return {label: flag.label, way};
  }
  return null;
}

/**
 * The first lasting area whose `bars.attacks` (or another of its bars' predicates: `bar`, Globe of Invulnerability's
 * `unaffected`) keep `sourceToken` from aiming an Action (`definition`, matched by its reachingFacts at `castLevel`) at
 * `targetToken` across its edge in a way its bars bar ("in": from outside at a creature inside; "out": the
 * reverse; "both": either), as its label and that way; null when none. The attacker is judged as barredCrossing judges a
 * mover (who, affects, plane, Unaffected; an area's own anchor never). The creature an attached area surrounds counts as
 * inside it whatever its includesAnchor, as its edge lies around it: a goblin outside Antilife Shell cannot reach its caster.
 * `targetFields`: the fields the target stands on instead of its Token's (a mover's step start, for a reaction to the step).
 */
export function areaBarsReach(sourceToken: AreaToken, targetToken: AreaToken, definition: Data,
  {targetFields=null, bar="attacks", castLevel=null}: {targetFields?: Field[] | null; bar?: "attacks" | "unaffected"; castLevel?: number | null} = {}) {
  const scene = sourceToken?.parent;
  if ( !scene || !targetToken || (targetToken === sourceToken) ) return null;
  // An area the moving target carries is judged around its step start too, not around its Token (still at its origin
  // while a staged move runs).
  const covered = (flag: AreaFlag) => areaFields(flag, scene,
    {anchorFields: (flag.attached && targetFields && (targetToken.id === anchorOf(flag))) ? targetFields : null});
  const inside = (flag: AreaFlag, token: AreaToken) => (flag.attached && (token.id === anchorOf(flag)))
    || (((token === targetToken) && targetFields) ? footprintCovered(flag, covered(flag), targetFields, token,
      Number(token.elevation) || 0) : areaCovers(flag, token, {fields: covered(flag)}));
  let facts: Data | null = null;
  for ( const {flag} of sceneAreas(scene) ) {
    const actions = flag.persistence?.bars?.[bar];
    if ( (actions == null) || !barsHold(flag, sourceToken) ) continue;
    facts ??= reachingFacts(definition, castLevel);
    if ( !evaluatePredicate(actions, facts).ok ) continue;
    const way = barredWay(flag.persistence.bars!, inside(flag, sourceToken), inside(flag, targetToken));
    if ( way ) return {label: flag.label, way};
  }
  return null;
}

/** The Token standing on a point (its rectangle holds it), or null. */
function tokenAt(scene: AreaScene, point: {x: number; y: number} | null) {
  const size = Number((scene.grid as {size?: number}).size) || 100;
  if ( !point ) return null;
  return [...scene.tokens].find(token => {
    const [x, y] = [Number(token.x) || 0, Number(token.y) || 0];
    return (point.x >= x) && (point.x < x + ((Number(token.width) || 1) * size)) && (point.y >= y) && (point.y < y + ((Number(token.height) || 1) * size));
  }) ?? null;
}

/** How obscured a place is, the strongest first. */
export type Obscurity = "heavily" | "lightly";
export const OBSCURITIES: readonly Obscurity[] = Object.freeze(["heavily", "lightly"]);

/** The most a lasting area a Token stands in obscures it (Fog Cloud "heavily", Web "lightly"), or null; `exceptOf`: not one this creature made. */
export function areaObscurityAt(token: AreaToken | null | undefined, {exceptOf=null}: {exceptOf?: string | null}={}): Obscurity | null {
  if ( !token?.parent ) return null;
  const levels = new Set(sceneAreas(token.parent).filter(({flag}) => flag.persistence?.obscures && !(exceptOf && (flag.sourceActorRef === exceptOf)) && areaCovers(flag, token))
    .map(({flag}) => flag.persistence.obscures));
  return OBSCURITIES.find(level => levels.has(level)) ?? null;
}

/**
 * Whether a Token carries `flags.wildpath.removed`: the removed adapter hid it while a `removes` status held its
 * creature, and keeps the marker until its release has placed it. It enters and moves in no area meanwhile (nor does
 * a dragged hidden prisoner), so reappearing calls for no save; leaving is still processed, so an effect held only
 * while in an area (`leavesArea`) is released.
 */
function removedMarker(token: AreaToken) {
  return Boolean(token.flags?.wildpath?.removed);
}

/** A lasting area's Region visibility: the GM's only while it, or the Token it is attached to (create, ownAreas), is hidden; else everyone's. */
function regionVisibility(token: {hidden?: boolean} | null) {
  const visibility = (globalThis as {CONST?: {REGION_VISIBILITY?: {GAMEMASTER?: number; ALWAYS?: number}}}).CONST?.REGION_VISIBILITY;
  return token?.hidden ? (visibility?.GAMEMASTER ?? 1) : (visibility?.ALWAYS ?? 2);
}

/** Whether only the GM sees a lasting area: one set to lie in wait and not yet found, or one around a hidden creature. */
export const areaHiddenFromPlayers = ({region}: {region: AreaRegion}) =>
  (region as {visibility?: number}).visibility === regionVisibility({hidden: true});

/** Every lasting area on a Scene, with its Region. */
export function sceneAreas(scene: AreaScene) {
  return [...(scene.regions ?? [])].flatMap(region => region.flags?.wildpath?.area ? [{region, flag: region.flags.wildpath.area}] : []);
}

/**
 * Every lasting area a creature (`actorRef`) left with the Action `of` (its definition id), on `scene`: one, or each of a
 * use placing several (`persistence.count`).
 */
export function areasLeftBy(scene: AreaScene, {of, actorRef}: {of: string; actorRef: string}) {
  return sceneAreas(scene).filter(({flag}) => (flag.actionDefinitionId === of) && (flag.sourceActorRef === actorRef));
}

/**
 * The area a lasting area was made with (its shape, size and width), to lay it out again where it moves (`moveArea`): the
 * client's preview and the authority's placement both read it, so they place the same fields.
 */
export function areaOfFlag(flag: AreaFlag) {
  return {shape: flag.shape, size: {value: flag.size, unit: "ft"}, ...(flag.width ? {width: {value: flag.width, unit: "ft"}} : {})};
}

/** The feet between a Token's space and a lasting area's nearest field, as targets are measured; null when either has none.
 * `committed`: from where each Token was written to (`_source`), not where its movement animation has it. */
function feetToArea(token: AreaToken, flag: AreaFlag, {committed=false}: {committed?: boolean}={}) {
  const at = (each: AreaToken | null | undefined) => (committed ? (each as {_source?: Data} | null | undefined)?._source ?? null : null);
  const scene = token.parent;
  const fields = areaFields(flag, scene, {position: flag.attached ? at(scene.tokens.get(anchorOf(flag) ?? "")) : null});
  const position = at(token);
  const footprint = createFoundryV14TacticalGridAdapter({scene}).tokenToFootprint(token, position ? {position} : {}) as {ok: boolean;
    footprint?: {topology: string; fields: Field[]}};
  if ( !footprint.ok || !footprint.footprint || !fields.length ) return null;
  return fieldsToFeet(footprintDistance(footprint.footprint, {topology: flag.topology, fields}), scene.grid.distance);
}

/**
 * The lasting areas of spells (their cast level known) that reach within `feet` of a Token's space: what Dispel Magic
 * can choose as its "magical effect". Measured as targets are, between the nearest spaces.
 */
export function spellAreasWithin(token: AreaToken, feet: number) {
  return areasWithin(token, feet).filter(({flag}) => Number.isFinite(flag.castLevel ?? NaN));
}

/** What ends or changes an area another Action reaches: its own `endsWhenReached`, then what its surface does (not of one that lasts as its parent does). */
const endingsOf = ({persistence, parentRegionId}: AreaFlag): AreaEnding[] =>
  [...(persistence?.endsWhenReached ?? []), ...(parentRegionId ? [] : surfaceEndings(persistence))];

/** What of an area an Action of these facts ends (endingsOf): its first match, of its layers only the first still standing. */
function endingFor(flag: AreaFlag, met: (actions: Data) => boolean) {
  const {persistence} = flag;
  const entries = endingsOf(flag);
  const standing = entries.find(({layer}) => layer && persistence.triggers.some(({id, on}) => (id === layer) && on.length));
  return entries.find(entry => (!entry.layer || (entry === standing)) && met(entry.actions));
}

/**
 * An Action's facts for `endsWhenReached`: its tags, `damage:<type>` for each of its damage types whether tagged so or not,
 * and `surface:<kind>` for the surface its area makes.
 */
function reachingFacts(definition: Data, castLevel: number | null, types=((definition.damage ?? []) as Array<{damageType?: string}>).map(part => part.damageType)) {
  const own = actionFacts(definition, castLevel) as {tags: string[]};
  const surface = ((definition.area as Data | undefined)?.persistence as {surface?: string} | undefined)?.surface;
  return {...own, tags: [...new Set([...own.tags, ...types.filter(Boolean).map(type => `damage:${type}`), ...(surface ? [`surface:${surface}`] : [])])]};
}

/**
 * The lasting areas an Action with no area of its own ends when aimed at one in place of a creature (Disintegrate at a Wall
 * of Force): within its range of the Token it is used from; with `hidden` those only the GM sees too.
 * One whose range is a special one (a smite's damage on whom its weapon hit) is aimed at none.
 * A definition with no range reaches any distance.
 */
export function areasEndedBy(token: AreaToken | null | undefined, definition: Data, {hidden=false}: {hidden?: boolean}={}) {
  const range = definition.range as {normal?: {value?: number}; distance?: {value?: number}} | undefined;
  if ( !token?.parent || ["area", "self"].includes(String((definition.targeting as Data | undefined)?.type)) ) return [];
  const facts = reachingFacts(definition, null);
  return areasWithin(token, range ? Number(range.normal?.value ?? range.distance?.value ?? NaN) : Infinity)
    .filter(area => (hidden || !areaHiddenFromPlayers(area)) && !area.flag.pending && endingFor(area.flag, actions => evaluatePredicate(actions, facts).ok));
}

/** Every lasting area that reaches within `feet` of a Token's space. */
export function areasWithin(token: AreaToken, feet: number) {
  return sceneAreas(token.parent).filter(({flag}) => (feetToArea(token, flag) ?? Infinity) <= feet);
}

const HEADINGS = Object.freeze(["east", "southeast", "south", "southwest", "west", "northwest", "north", "northeast"]);

/**
 * What to call each of these areas in a choice made from a Token, by Region id: its name, and where two share one, how far
 * off and which way each lies too, numbered when that is the same as well.
 */
export function areaChoiceNames(token: AreaToken & PushToken, areas: ReturnType<typeof sceneAreas>) {
  const i18n = (globalThis as {game?: {i18n?: {localize(key: string): string; format(key: string, data: Data): string}}}).game?.i18n;
  const alike = (names: readonly string[], name: string) => names.filter(other => other === name).length;
  const labels = areas.map(({flag}) => flag.label);
  const placed = areas.map(({flag}) => {
    if ( !i18n || (alike(labels, flag.label) < 2) ) return flag.label;
    const from = token.getCenterPoint();
    const to = areaFieldsCenter(areaFields(flag, token.parent), token.parent);
    const distance = Math.round(feetToArea(token, flag) ?? 0);
    // One it stands in lies in no direction.
    if ( !to || !distance ) return flag.label;
    const eighth = Math.round(Math.atan2(to.y - from.y, to.x - from.x) / (Math.PI / 4));
    return i18n.format("WILDPATH.AREA.ChoiceName", {label: flag.label, distance,
      heading: i18n.localize(`WILDPATH.AREA.Heading.${HEADINGS[(eighth + 8) % 8]}`)});
  });
  return new Map(placed.map((name, index) => [areas[index]?.region.id ?? "",
    (alike(placed, name) > 1) ? `${name} (${alike(placed.slice(0, index + 1), name)})` : name]));
}

/** Whether it was set to lie in wait or stays for good (a trap, a glyph, a mold): nothing of its own ends it, and it goes with no creature. */
export const isLaid = ({attached, persistence: {hidden, duration, concentration, clock}}: Pick<AreaFlag, "attached"> & {persistence: Partial<AreaFlag["persistence"]>}) =>
  hidden === true || !(attached || duration || concentration || clock?.ends);

/** Whether a lasting area is still the GM's only: hidden, and neither found nor sprung. */
const unseen = ({region, flag}: {region: AreaRegion; flag: AreaFlag}) => (flag.persistence.hidden === true)
  && areaHiddenFromPlayers({region});

/** The unseen areas with a DC to find them within `feet` of a Token, no wall between it and their center. */
export function hiddenAreasWithin(token: AreaToken, feet: number) {
  const scene = token.parent;
  const collides = sceneCollision(scene as never, {token: token as never});
  const {size=100} = scene.grid as {size?: number};
  const at = ((token as {_source?: Data})._source ?? token) as {x?: number; y?: number};
  const from = {x: (at.x ?? 0) + ((token.width ?? 1) * size / 2), y: (at.y ?? 0) + ((token.height ?? 1) * size / 2)};
  return sceneAreas(scene).filter(area => {
    if ( !unseen(area) || !Number.isFinite(area.flag.persistence.foundDC ?? NaN) || ((feetToArea(token, area.flag, {committed: true}) ?? Infinity) > feet) ) return false;
    const center = areaFieldsCenter(areaFields(area.flag, scene), scene);
    return Boolean(center) && !collides(from, center!, {type: "sight"});
  });
}

/** Shows a hidden area to everyone. */
export async function revealArea(region: AreaRegion) {
  await region.update({visibility: regionVisibility(null)});
}

/** The nearest seen area within 5 feet of a Token that can be disarmed (`persistence.disarmDC`); null without one. */
export function disarmableArea(token: AreaToken | null | undefined) {
  if ( !token?.parent ) return null;
  return sceneAreas(token.parent).filter(area => Number.isFinite(area.flag.persistence.disarmDC ?? NaN) && !unseen(area))
    .map(area => ({...area, feet: feetToArea(token, area.flag) ?? Infinity})).filter(({feet}) => feet <= 5)
    .sort((a, b) => a.feet - b.feet)[0] ?? null;
}

/** One field's step along a Line, in canvas coordinates; null for an area that runs no way. */
export function areaHeading(area: {fields?: Field[]; topology?: string; direction?: Field | null} | null | undefined, scene: AreaScene) {
  const field = area?.fields?.[0];
  if ( !field || !area?.direction ) return null;
  const [from, to] = [field, offsetGridField(field, area.direction, area.topology) as Field].map(at => areaFieldsCenter([at], scene));
  return (from && to) ? {x: to.x - from.x, y: to.y - from.y} : null;
}

/** Where a placed area's fields are centered, in canvas coordinates; null when none resolve. */
export function areaFieldsCenter(fields: Field[], scene: AreaScene) {
  const points = fields.map(field => toCenter(field, {scene, grid: scene.grid}).point).filter(Boolean) as Array<{x: number; y: number}>;
  if ( !points.length ) return null;
  return {x: points.reduce((sum, point) => sum + point.x, 0) / points.length, y: points.reduce((sum, point) => sum + point.y, 0) / points.length};
}

/** Whether an area runs out by itself: it has a duration, and is not one that lasts as its parent does (deriveArea). */
const runsOut = (flag: AreaFlag) => (Number(flag.persistence.duration?.value) > 0) && !flag.parentRegionId;

/** Whether an area's duration has run out at this turn of `combat` and world time `now` (timeUp). */
export function areaExpired(flag: AreaFlag, combat: Combat | null | undefined, now=worldTimeOf((globalThis as {game?: object}).game)) {
  return runsOut(flag) && timeUp(flag, Number(flag.persistence.duration!.value), combat, now);
}

/**
 * The lasting area whose trigger runs an Action (`parentArea`), as the authority reads it when the Action starts, so the
 * Action's follow-ups find it though it has ended since: its fields (an emanation's where it stands now), the level it was
 * cast at and, for an opening, its depth. Null when it is gone.
 */
export function parentAreaOf(scene: AreaScene | null | undefined, regionId: string): ParentArea | null {
  const flag = [...(scene?.regions ?? [])].find(region => region.id === regionId)?.flags?.wildpath?.area;
  if ( !scene || !flag ) return null;
  return {sceneId: scene.id, regionId, topology: flag.topology, fields: areaFields(flag, scene), castLevel: flag.castLevel ?? null,
    ...(flag.direction ? {direction: flag.direction} : {}), ...((Number(flag.depth) > 0) ? {depth: Number(flag.depth)} : {})};
}

/** A once-per-turn key: the current combat turn, or null outside combat (no limit). */
export function turnKey(combat: Pick<Combat, "id" | "round" | "turn" | "combatant"> | null | undefined) {
  return combat ? turnKeyOf(combat) : null;
}

/**
 * Applies a lasting area's triggers to a creature. Each trigger's Action resolves through the authority with
 * the caster as source and the creature as its only target (saves route to the creature's controller, as for
 * any Action). Once per turn by default: the area remembers whom it affected in the current combat turn.
 */
export function createFoundryPersistentAreas({game, coordinator, resolveAction, logger=globalThis.console, fromUuid=null,
  dismissSummon=null}: {
  game: {user: {id: string; color?: unknown}; combat?: Combat | null; combats?: Iterable<Combat>; time?: {worldTime?: number};
    scenes?: {get(id: string): AreaScene | undefined} & Iterable<AreaScene>;
    i18n?: {format(key: string, data: Data): string};
    users?: {activeGM?: {id: string} | null; values?(): Iterable<{id: string; active?: boolean; isGM?: boolean}>};
    actors?: {get(id: string): {delete(): Promise<unknown>} | undefined}};
  fromUuid?: ((uuid: string) => unknown) | null;
  coordinator: {resolveAuthorityAction(options: Data): Promise<{ok: boolean; state?: {status?: string}}>};
  resolveAction(options: Data): Promise<Data & {ok: boolean; reason?: string}>;
  logger?: {warn(...args: unknown[]): void};
  /** Dismisses a summon's cast (the summons adapter's), for a carried area whose spell ends (end). */
  dismissSummon?: ((scene: AreaScene, tokenIds: string[]) => Promise<unknown>) | null;
}) {
  let sequence = 0;
  // Each budget area's spend or springs count in flight (queued), so two never read its dealt damage or springs at once.
  const spending = new Map<string, Promise<unknown>>();
  // Each Scene's wall opening in flight (syncOpenedWalls): Regions ended in one batch fire their delete hooks unawaited,
  // and two runs at once would delete the same pieces twice.
  const opening = new Map<string, Promise<unknown>>();
  // The creatures a drifting area is carrying right now, by Token id to its Region id (driftArea): their carried step neither
  // enters, leaves nor moves in that area (crossed, moved), as they stay where they are in it.
  const carrying = new Map<string, string>();
  // Each Token's own-area reconcile in flight (ownAreas), by Scene and Token id, so two never make the same area twice.
  const owning = new Map<string, Promise<unknown>>();
  // The invalid CarriedArea rules (owner uuid|rule id) the GM has been told of once (ownAreas).
  const refused = new Set<string>();

  type CreateEvent = {options: {persistentArea?: Placement; source?: {tokenId?: string | null}; actor?: unknown};
    state?: {configuration?: {castingLevel?: number | null; choices?: Array<{id?: string; value?: unknown}>;
      effectiveDefinition?: Placement["definition"] | null} | null}};
  type CreateExtra = {anchor?: AreaToken | null; pending?: {depth: number} | null; carriedBy?: AreaFlag["carriedBy"]};

  /** The lasting area an Action leaves (the first one's Region), and each other one of a use placing several (`more`). */
  async function create(event: CreateEvent, extra: CreateExtra={}) {
    const placement = event.options.persistentArea;
    // `replacesEarlier`: the areas an earlier use of this Action left, read before this use's own and ended once it stands.
    const definition = event.state?.configuration?.effectiveDefinition ?? placement?.definition;
    const caster = game.scenes?.get(placement?.sceneId ?? "")?.tokens.get(placement?.sourceTokenId ?? "")?.actor as {uuid?: string | null} | null | undefined;
    const earlier = ((definition?.area as Data | undefined)?.persistence as Data | undefined)?.replacesEarlier === true
      ? ownAreasOf(caster, [`id:${definition!.id}`]) : [];
    const region = await createOne(event, extra);
    for ( const footprint of placement?.more ?? [] ) {
      await createOne({...event, options: {...event.options, persistentArea: {...placement!, footprint, more: []}}}, extra);
    }
    if ( region ) await endAreas(earlier);
    return region;
  }

  async function createOne({options, state}: CreateEvent, {anchor=null, pending=null, carriedBy=null}: CreateExtra={}) {
    // The area as cast: its configured definition, so an upcast's dice stay in its triggers for its whole life.
    const cast = options.persistentArea && state?.configuration?.effectiveDefinition
      ? {...options.persistentArea, definition: state.configuration.effectiveDefinition} : options.persistentArea;
    const area = cast?.definition.area as Data | undefined;
    const laid = laidPersistence((area?.persistence ?? {}) as Data & {surface?: string});
    // A surface with no rules of its own, in a world without them, is only its Action's.
    if ( !cast || !laid ) return null;
    const placement = laid.surface ? {...cast, definition: {...cast.definition, area: {...area, persistence: laid}}} : cast;
    const token = game.scenes?.get(placement.sceneId)?.tokens.get(placement.sourceTokenId) ?? null;
    if ( !token ) return null;
    // Its caster's combat, not the one the GM's tracker shows: its rounds pass there (onTurn).
    // shortcut: a caster that is no Combatant counts rounds in the tracker's combat; upgrade with the turn-clock question.
    const data = persistentAreaRegionData({placement, sourceToken: token, origin: token.parent.tokens.get(placement.originTokenId ?? "") ?? token,
      combat: combatOf(token, game) ?? game.combat ?? null,
      color: pending ? DERIVED_AREA_COLORS.pending : surfaceOf(laid)?.color ?? game.user.color});
    const flag = data.flags.wildpath.area;
    const persistence = ((placement.definition.area as Data | undefined)?.persistence ?? {}) as {onObject?: string; dispellable?: boolean};
    // A spell's, so Dispel Magic can end it: the level it was cast at, else its own. `dispellable: false` keeps no level,
    // so Dispel Magic never lists it and no light dispels it (Antimagic Field, a fissure).
    const spellLevel = Number((placement.definition.metadata as {spellLevel?: unknown} | undefined)?.spellLevel);
    flag.castLevel = (persistence.dispellable === false) ? null : state?.configuration?.castingLevel ?? flag.persistence.light?.spellLevel
      ?? (Number.isFinite(spellLevel) ? spellLevel : null);
    const concentrationCast = (state as {input?: {concentrationCast?: string}} | null | undefined)?.input?.concentrationCast;
    if ( concentrationCast && flag.persistence.concentration ) flag.concentrationCast = concentrationCast;
    await workDuration(flag, token, state?.configuration?.castingLevel ?? (Number.isFinite(spellLevel) ? spellLevel : null));
    // Cast on an object (Daylight, Darkness): the area surrounds the Token at its center and goes where it goes.
    const chosen = persistence.onObject && (state?.configuration?.choices ?? []).some(choice => (choice.id === persistence.onObject)
      && (choice.value === true));
    const object = anchor ?? (chosen ? tokenAt(token.parent, areaFieldsCenter(flag.fields, token.parent)) : null);
    if ( object ) {
      Object.assign(flag, {attached: true, anchorTokenId: object.id});
      data.attachment = {token: object.id};
      // Its heights are around that Token, wherever it goes, not around where it was cast.
      if ( !(area?.persistence as Data | undefined)?.elevation ) flag.band = {bottom: null, top: null};
      data.elevation = {...reachedHeights(flag, bodyOf(object))};
    }
    if ( carriedBy ) flag.carriedBy = carriedBy;
    // An attached area (a creature's own, an aura, a summon's): seen by the GM only while its Token is hidden, so it never
    // gives an ambush away (ownAreas keeps it so as the Token is hidden or revealed).
    if ( flag.attached ) data.visibility = regionVisibility(object ?? token);
    // An opening laid out for the GM to confirm or drag (rollOpenings): seen by the GM only and nothing more until Open.
    if ( pending ) {
      Object.assign(flag, {pending: true, depth: pending.depth});
      data.visibility = regionVisibility({hidden: true});
    }
    return createRegion(token, data, placement.definition);
  }

  /**
   * A duration that is a ValueExpression of rounds (Magic Circle's hour more for each slot level above 3), worked out once
   * as the area is placed (create, deriveArea) with its caster and the level it was cast at, its dice (1d4 rounds) rolled by
   * the dice policy; one that can't be read, or whose roll is closed, is told
   * to the GM and lasts until ended. Its caster's rules (`sourceRules`) and its triggers get that level written in here too (an upcast's dice),
   * the level it was cast at rather than `flag.castLevel`, which an undispellable area keeps none of.
   */
  async function workDuration(flag: AreaFlag, caster: AreaToken, castLevel: number | null) {
    if ( castLevel !== null ) {
      if ( flag.persistence.sourceRules?.length ) flag.persistence.sourceRules = fillContextPaths(flag.persistence.sourceRules, {castLevel}) as Data[];
      flag.persistence.triggers = fillContextPaths(flag.persistence.triggers, {castLevel}) as Trigger[];
    }
    const lasting = flag.persistence.duration?.value as unknown;
    if ( !lasting || (typeof lasting !== "object") ) return;
    const context = {actor: caster.actor, actorSystem: (caster.actor as {system?: unknown} | null)?.system ?? null, castLevel};
    const worked = evaluateValueExpression(lasting, context) as {ok: boolean; value: number};
    const rounds = worked.ok ? worked.value : (await rollAmount(selectTableRows(lasting, context) as never, context as never,
      game.i18n?.format("WILDPATH.ROLL.AreaDuration", {label: flag.label}) ?? flag.label, {game} as never))?.total ?? 0;
    flag.persistence.duration = (rounds > 0) ? {...flag.persistence.duration!, value: Math.trunc(rounds)} : null;
    if ( !flag.persistence.duration ) gmNotice("WILDPATH.NOTICE.AreaDurationUnread", {name: flag.label}, lasting, {game, logger});
  }

  /**
   * A lasting area's Region made from its data (create; leaveBehind for what an opened section leaves), coming into effect
   * at once (appear) unless it is a pending opening, which comes into effect at its Open (openOpenings).
   */
  async function createRegion(token: AreaToken, data: ReturnType<typeof persistentAreaRegionData>, definition: Placement["definition"],
    created: unknown[]=[]) {
    const flag = data.flags.wildpath.area;
    // One that lasts as long as what it was would have (laySurface) has its count already.
    if ( runsOut(flag) ) flag.lasted ??= {at: worldTimeOf(game), seconds: 0};
    if ( !flag.pending ) await dispelOpposed(token.parent, flag);
    const [region] = await token.parent.createEmbeddedDocuments("Region", [data]) as AreaRegion[];
    if ( !region ) return null;
    return flag.pending ? region : appear(region, token, flag, definition, created);
  }

  /**
   * What a lasting area brings as it comes into effect: its concentration, light, walls, held effects on the creatures it
   * appears around, its `area.created` triggers (answerOnce), and its once-only caster-turn triggers outside combat.
   * shortcut: a pending opening's Difficult Terrain and obscuring already hold before its Open; upgrade if an opening that
   * slows or hides must wait for it. `created`: gathers its `area.created` triggers' states (springOut's mover).
   */
  async function appear(region: AreaRegion, token: AreaToken, flag: AreaFlag, definition: Data, created: unknown[]=[]) {
    if ( flag.persistence.concentration || flag.persistence.sourceRules?.length ) await markSource(region, token, flag);
    const light = flag.persistence.light;
    if ( light ) await shedLight(region, token.parent, flag, light);
    if ( flag.persistence.blocks ) await raiseWalls(region, token, flag, definition);
    if ( flag.persistence.walls === "open" ) await syncOpenedWalls(region);
    await clearEdge(flag, token.parent);
    // What it holds while in it whatever the save is on each creature it appears around (heldOnly: Spirit Guardians' Half Speed).
    await holdCovered(region, token.parent, flag);
    created.push(...(await answerOnce(region, AREA_EVENTS.CREATED)).filter(Boolean));
    await layMargin(region, created);
    // A caster with no combat turn to wait for (outside combat, or no Combatant): what its area does once on that turn
    // (`once: "area"`) it does now; a repeating caster-turn trigger waits for combat, as other turn triggers do.
    if ( !combatOf(token, game) && flag.persistence.triggers.some(trigger => (trigger.turnOf === "source") && (trigger.once === "area")) ) {
      for ( const event of TURN_EVENTS ) await runSourceTriggers(event, token, null, {region, creating: true});
    }
    return region;
  }

  /**
   * A placed area whose edge nothing crosses either way (Forcecage, a globe of force) is left with nobody standing across it:
   * each creature it bars that is only partly in it steps out, as from a new wall (raiseWalls).
   * shortcut: always out, though Wall of Force's caster may pick the side; upgrade when a table needs it.
   */
  async function clearEdge(flag: AreaFlag, scene: AreaScene) {
    const bars = flag.persistence.bars;
    if ( flag.attached || (bars?.way !== "both") || !bars.moves?.includes("forced") ) return;
    const keys = coveredKeys(flag.fields, flag.topology);
    const adapter = createFoundryV14TacticalGridAdapter({scene});
    for ( const token of coveredTokens(flag, scene) ) {
      const {footprint} = adapter.tokenToFootprint(token) as {footprint?: {fields: Field[]}};
      if ( barsHold(flag, token) && footprint?.fields.some(field => !keys.has(keyOf(field, flag.topology))) ) await stepOut(token as never, flag.fields, "forced");
    }
  }

  /** Each creature an area appears around gets what the area holds on whoever is in it (heldOnly). */
  async function holdCovered(region: AreaRegion, scene: AreaScene, flag: AreaFlag) {
    if ( !flag.persistence.triggers.some(trigger => trigger.on.includes(AREA_EVENTS.ENTERED) && heldOnly(trigger.action)) ) return;
    for ( const covered of coveredTokens(flag, scene) ) {
      await apply(region, region.flags?.wildpath?.area ?? flag, covered, AREA_EVENTS.ENTERED, {key: null, appearing: true});
    }
  }

  /**
   * An area coming into effect answers `area.created` (a fissure's save as it opens), and an area that has ended answers
   * `area.ended` (a bead's explosion; onRegionDeleted): each such trigger once, as one Action on the creatures it covers
   * then (runGroup), with no cover against it (Q37) and itself as the Action's `parentArea` (an ended one's Region is gone,
   * so the authority reads none: parentAreaOf). A creature removed from the scene is not in it. An ended area spends no
   * budget, as it has nothing left to end.
   */
  async function answerOnce(region: AreaRegion, event: string) {
    const flag = region.flags?.wildpath?.area;
    const scene = region.parent;
    if ( !flag || !scene || !answers(flag, event) ) return [];
    const covered = coveredTokens(flag, scene).filter(token => !removedMarker(token));
    // What its surface's kind does as it appears is that turn's once (collectRuns); a spell's own trigger spends none of it.
    const key = flag.persistence.triggers.some(trigger => isKindTrigger(flag.persistence, trigger))
      ? turnKey((covered[0] ? combatOf(covered[0], game) : null) ?? game.combat) : null;
    const {runs, spent} = await dueRuns(region, flag, covered, event, {key});
    const states: unknown[] = [];
    for ( const [index, trigger] of flag.persistence.triggers.entries() ) {
      const group = runs.filter(run => run.index === index);
      if ( group.length ) states.push(...await runGroup(region, flag, trigger, index, group, event.replace("area.", "")));
    }
    // Its last spring ends it (springOut), so it spends no budget: an end by its damage first would leave nothing.
    if ( spent ) states.push(...await springOut(region));
    else if ( runs.length && (event !== AREA_EVENTS.ENDED) ) await charge(region, flag, states.filter(Boolean));
    return states;
  }

  /**
   * A GM card's roll entry for an Action's `opens` (gm-prompts): the count, then each opening's depth, rolled by the dice
   * policy on the active GM (the GM rolls them, Q140 (3) default); the openings laid across the area that ran the Action
   * (`parentArea`, as it stood then) in lanes (suggestLanes), each field scored by the original walls crossing it (walls
   * stand in for the structures the openings keep off, as far as the map shows them); and each made a pending area of the
   * Action's caster (create): seen by the GM only, answering nothing and opening no walls, which the GM may drag or redraw
   * until Open (Q92 (b)). Null, with nothing written, when a die is closed unrolled or the caster's Token is gone (a
   * failed creation deletes what it made). None laid (no band fits, or a count of 0): the GM is told.
   * shortcut: every original wall on the Scene is scored, whatever its Level; upgrade if a multi-Level Scene's walls skew it.
   */
  async function rollOpenings(entry: OpeningsEntry, card: {sceneId: string; sourceTokenId: string}) {
    const scene = game.scenes?.get(card.sceneId);
    const caster = scene?.tokens.get(card.sourceTokenId);
    if ( !scene || !caster?.actor ) {
      gmNotice("WILDPATH.NOTICE.OpensNoCaster", {name: entry.name}, undefined, {game, logger});
      return null;
    }
    const {opens, parentArea} = entry;
    const title = (key: string) => game.i18n?.format(key, {label: entry.name}) ?? entry.name;
    const context = {actor: caster.actor, actorSystem: (caster.actor as {system?: unknown}).system};
    const count = await rollAmount(opens.count as never, context, title("WILDPATH.OPENS.Count"), {game});
    if ( !count ) return null;
    const originals = [...(scene.walls ?? [])].filter(wall => Array.isArray(wall.c) && !wall.flags?.wildpath?.areaRegion
      && !wall.flags?.wildpath?.pieceOf);
    // Each cell grown a pixel, so a wall drawn on its grid line (as walls snap) counts for the cells on both sides of it.
    const cost = (field: Field) => {
      const cell = cellPolygons(scene as never, [field]).map(polygon => {
        const [cx, cy] = ["x", "y"].map(axis => polygon.reduce((sum, point) => sum + point[axis as "x" | "y"], 0) / polygon.length) as [number, number];
        return polygon.map(({x, y}) => {
          const away = Math.hypot(x - cx, y - cy) || 1;
          return {x: x + ((x - cx) / away), y: y + ((y - cy) / away)};
        });
      });
      return originals.filter(wall => segmentOutside(wall.c!, cell)[0] !== wall.c).length;
    };
    const lanes = laneFields({fields: parentArea.fields, topology: parentArea.topology, gridDistance: scene.grid.distance,
      width: Number(opens.width?.value), count: count.total, cost});
    const depths: number[] = [];
    for ( const _lane of lanes ) {
      const depth = await rollAmount(opens.depth as never, context, title("WILDPATH.OPENS.Depth"), {game});
      if ( !depth ) return null;
      depths.push(depth.total);
    }
    const definition = {id: `${entry.actionId}:opens`, label: entry.name, ...(entry.tags?.length ? {tags: [...entry.tags]} : {}),
      area: {shape: AREA_SHAPES.LINE, persistence: opens.persistence}};
    const made: AreaRegion[] = [];
    try {
      for ( const [index, fields] of lanes.entries() ) {
        const region = await create({options: {persistentArea: {footprint: {topology: parentArea.topology, fields}, definition,
          sourceTokenId: caster.id, sceneId: scene.id}}, state: {configuration: {castingLevel: parentArea.castLevel ?? null}}},
          {pending: {depth: depths[index]!}});
        if ( region ) made.push(region);
      }
    } catch (error) {
      // Released, the roll lays a whole set again: the part already made, which no Open entry names, goes.
      for ( const region of made ) await region.delete();
      throw error;
    }
    if ( !made.length ) gmNotice("WILDPATH.NOTICE.OpensNone", {name: entry.name}, undefined, {game, logger});
    return {regionIds: made.map(region => region.id), definition, count: count.total, depths};
  }

  /**
   * A GM card's Open entry: each pending area its roll laid out that still stands (the GM may have deleted one) comes into
   * effect as any lasting area does (appear): seen by everyone, the walls under it opened, its `area.created` triggers
   * answered (a fissure's save, one Action over the creatures in it then). Null when the caster's Token is gone.
   */
  async function openOpenings(entry: {regionIds?: string[]; definition?: Data}, card: {sceneId: string; sourceTokenId: string}) {
    const scene = game.scenes?.get(card.sceneId);
    const caster = scene?.tokens.get(card.sourceTokenId);
    if ( !scene || !caster ) {
      gmNotice("WILDPATH.NOTICE.OpensNoCaster", {name: String(entry.definition?.label ?? "")}, undefined, {game, logger});
      return null;
    }
    const regions = [...(scene.regions ?? [])].filter(region => (entry.regionIds ?? []).includes(region.id)
      && region.flags?.wildpath?.area?.pending);
    for ( const region of regions ) {
      await dispelOpposed(scene, region.flags!.wildpath!.area!);
      await region.update({visibility: regionVisibility(null), color: DERIVED_AREA_COLORS.derived, "flags.wildpath.area.pending": false});
      await appear(region, caster, region.flags!.wildpath!.area!, entry.definition ?? {});
    }
    return {regionIds: regions.map(region => region.id)};
  }

  /**
   * After an Action that summons (`summon.area`: Flaming Sphere, Guardian of Faith, Conjure Animals): each summoned Token
   * carries a lasting area of its caster's, attached to it, so it goes where the Token goes and ends with it (V14 deletes
   * a Token's attached Regions). Its triggers resolve with the caster as source: its spell save DC, its slot's dice. It
   * has its spell's cast level (none with `persistence.dispellable: false`, or its summon's `dispellable: false`, as
   * ending it ends the summon), so Dispel Magic (or 2024 Darkness over its light) ends it, and with it the spell (end,
   * Q31); Dispel Magic on the summoned Token still dismisses it and its area.
   */
  async function carry({state}: {state?: Data | null}, tokens: AreaToken[] = []) {
    const configured = (state?.configuration as {effectiveDefinition?: Data | null} | undefined)?.effectiveDefinition;
    const definition = (configured ?? state?.actionDefinition ?? null) as Data | null;
    const summon = definition?.summon as {area?: Data; dispellable?: boolean} | undefined;
    const area = (summon?.dispellable === false) && summon.area
      ? {...summon.area, persistence: {...((summon.area.persistence as Data | undefined) ?? {}), dispellable: false}} : summon?.area;
    const casterId = String((state?.source as {tokenId?: string} | undefined)?.tokenId ?? "");
    if ( !area || !casterId || !isActiveGM() ) return [];
    const regions = [];
    // Only the slot: the whole configuration would swap in its effective definition, which has no top-level area.
    const castingLevel = (state?.configuration as {castingLevel?: number | null} | undefined)?.castingLevel ?? null;
    for ( const token of tokens ) {
      if ( !token.parent?.tokens.get(casterId) ) continue;
      const region = await attach(token, {...definition, area}, {sourceTokenId: casterId, castingLevel});
      if ( region ) regions.push(region);
    }
    return regions;
  }

  /**
   * `definition`'s emanation (its `area`) made a lasting area attached to `token` (carry, ownAreas), of the creature on
   * `sourceTokenId`. Null when the Token has no footprint.
   */
  async function attach(token: AreaToken, definition: Data & {area: Data}, {sourceTokenId, castingLevel=null, carriedBy=null}:
    {sourceTokenId: string; castingLevel?: number | null; carriedBy?: AreaFlag["carriedBy"]}) {
    const scene = token.parent;
    const footprint = createFoundryV14TacticalGridAdapter({scene}).tokenToFootprint(token) as {ok: boolean; footprint?: {topology: string}};
    if ( !footprint.ok || !footprint.footprint ) return null;
    // Drawn as it is worked out: the fields within its size around the Token (areaFields), its own only with `includesSpace`.
    const fields = areaFields({attached: true, anchorTokenId: token.id, size: Number((definition.area.size as Data | undefined)?.value) || 0,
      persistence: definition.area.persistence ?? {}} as AreaFlag, scene);
    return create({options: {persistentArea: {footprint: {topology: footprint.footprint.topology, fields},
      definition: definition as Placement["definition"], sourceTokenId, sceneId: scene.id}}, state: {configuration: {castingLevel}}},
      {anchor: token, carriedBy});
  }

  /**
   * A creature's own carried areas (each `CarriedArea` rule its counted Items and effects carry: a gibbering mouther's
   * Aberrant Ground, a cloak's moving silence) made, kept and ended on `token`, on the active GM, one run at a time for
   * each Token. Wanted: each enabled rule of an Item that counts (itemCounts, and attuned when it needs it) or an enabled,
   * unsuppressed effect, while its creature is not dead; each a valid rule (validateCarriedArea; an invalid one makes
   * nothing, and the GM is told once). Present: the Regions attached to this Token whose flag's `carriedBy` names the
   * owner's uuid and the rule's id (else `#<its index>`). One present and not wanted as it was made (its `stamp`) ends;
   * one wanted and missing is made around the Token as its creature's own (its DCs, no cast level: Dispel Magic ends it
   * only by ending its owner), labelled by the rule's `label`, else its owner's name. Rules are read as the creature reads
   * them (recorded choices, `{{host}}`); a disabled or suppressed one is not wanted. Every area attached to the Token, its
   * own or not, is seen by the GM only while the Token is hidden (regionVisibility).
   * shortcut: a transformed creature's form keeps all its own Items' rules here, and a change to a world Actor reaches
   * its unlinked Tokens only at the next canvasReady or combatStart; upgrade if a form must drop one, or with a delta hook.
   */
  function ownAreas(token: AreaToken) {
    if ( !isActiveGM() || !token?.parent ) return Promise.resolve([]);
    const key = `${token.parent.id}.${token.id}`;
    const run = (owning.get(key) ?? Promise.resolve()).catch(() => null).then(() => reconcileOwnAreas(token));
    owning.set(key, run);
    return run.finally(() => {
      if ( owning.get(key) === run ) owning.delete(key);
    });
  }

  async function reconcileOwnAreas(token: AreaToken) {
    const scene = token.parent;
    const actor = token.actor as (Actor & {items?: Iterable<OwnRuleOwner>; allApplicableEffects?(): Iterable<OwnRuleOwner>}) | null;
    // A Token deleted meanwhile takes its attached Regions with it (V14).
    if ( !scene?.tokens.get(token.id) ) return [];
    const wanted = new Map<string, {owner: OwnRuleOwner; id: string; label: string; area: Data; stamp: string}>();
    if ( actor && !deadCreature(actor) ) {
      const items = [...(actor.items ?? [])].filter(item => (item.type !== "action") && itemCounts(item, actor));
      const effects = [...(actor.allApplicableEffects?.() ?? (actor.effects ?? []) as Iterable<OwnRuleOwner>)].filter(effect => !effect.disabled && !effect.isSuppressed);
      // Read as the creature reads them (actor.mjs): an Item's recorded choices filled in, `{{host}}` an effect's Item.
      const owners: Array<[OwnRuleOwner, OwnRule[]]> = [
        ...items.map(item => [item, withRecordedChoices((item.system?.ruleElements ?? []).map(rule => (attunementLets(item, rule.data?.attunement as string) ? rule : {type: ""})), item.flags?.wildpath?.training ?? [])] as [OwnRuleOwner, OwnRule[]]),
        ...effects.map(effect => [effect, hostedRules(effect)] as [OwnRuleOwner, OwnRule[]])];
      for ( const [owner, rules] of owners ) {
        rules.forEach((rule, index) => {
          if ( (normalizeRuleElementType(rule?.type) !== RULE_ELEMENT_TYPES.CARRIED_AREA) || (rule.enabled === false)
            || (rule.suppressed === true) ) return;
          // A rule with no id (the sheet's default) is told apart by its place, so two of them on one owner are two areas.
          const id = rule.id || `#${index}`;
          const key = `${owner.uuid}|${id}`;
          const checked = validateCarriedArea(rule);
          if ( !checked.ok ) {
            if ( !refused.has(key) ) gmNotice("WILDPATH.NOTICE.CarriedAreaInvalid", {name: owner.name ?? "", rule: id}, checked.errors, {game, logger});
            refused.add(key);
            return;
          }
          const data = rule.data as {label?: string; area: Data};
          const label = data.label ?? owner.name ?? "Area";
          wanted.set(key, {owner, id, label, area: data.area, stamp: JSON.stringify({label, area: data.area})});
        });
      }
    }
    const visibility = regionVisibility(token);
    for ( const {region, flag} of sceneAreas(scene).filter(({flag}) => flag.attached && !flag.pending && (anchorOf(flag) === token.id)) ) {
      // Any area attached to it follows its hidden state; its own ends unless its rule is wanted as it was made (an edited
      // size or label is made again from the rule as it now stands).
      const key = flag.carriedBy ? `${flag.carriedBy.owner}|${flag.carriedBy.rule}` : null;
      if ( key && (wanted.get(key)?.stamp !== flag.carriedBy!.stamp) ) {
        await region.delete();
        continue;
      }
      if ( key ) wanted.delete(key);
      if ( region.visibility !== visibility ) await region.update({visibility});
    }
    const made: AreaRegion[] = [];
    for ( const {owner, id, label, area, stamp} of wanted.values() ) {
      const region = await attach(token, {id: `carried:${owner.id}:${id}`, label, area},
        {sourceTokenId: token.id, carriedBy: {owner: owner.uuid, rule: id, stamp}});
      if ( region ) made.push(region);
    }
    return made;
  }

  /** The radii a light or darkness is shed with, on a Token or as an ambient light. */
  const lightConfig = (light: AreaLight) => ({bright: Number(light.bright) || 0,
    dim: Math.max(Number(light.dim) || 0, Number(light.bright) || 0), negative: light.darkness === true});

  /** The areas shedding light through the Token of this id, in the order made. */
  const lightsOn = (scene: AreaScene, tokenId: string) => sceneAreas(scene).filter(({flag}) => flag.lightToken?.id === tokenId)
    .sort((a, b) => (a.flag.lightToken!.order ?? 0) - (b.flag.lightToken!.order ?? 0));

  /**
   * A lasting area that sheds light (Daylight) or darkness (Darkness) gets it at its center, tagged as sunlight when its
   * light is; it goes when the area goes. An attached area's light is its Token's own, so it moves with the Token; the
   * Token's own light comes back after the last such area on it (onRegionDeleted).
   */
  async function shedLight(region: AreaRegion, scene: AreaScene, flag: AreaFlag, light: AreaLight) {
    const config = lightConfig(light);
    const anchor = flag.attached ? scene.tokens.get(anchorOf(flag) ?? "") : null;
    if ( anchor?.update ) {
      // Another area's light on it is not its own: what it had before that one is.
      const others = lightsOn(scene, anchor.id).filter(other => other.region.id !== region.id);
      const previous = others[0]?.flag.lightToken?.previous
        ?? {light: (anchor.toObject?.().light as Data | undefined) ?? null, sunlight: anchor.flags?.wildpath?.sunlight === true};
      // Kept before the Token is lit, so an older area ending meanwhile sees this one.
      await region.update({"flags.wildpath.area.lightToken": {id: anchor.id, previous: structuredClone(previous),
        order: (others.at(-1)?.flag.lightToken?.order ?? 0) + 1}});
      await anchor.update({light: config, "flags.wildpath.sunlight": light.sunlight === true});
      return;
    }
    const center = areaFieldsCenter(flag.fields, scene);
    if ( !center ) return;
    const [created] = await scene.createEmbeddedDocuments("AmbientLight", [{...center, elevation: flag.band.bottom ?? 0, config,
      flags: {wildpath: {sunlight: light.sunlight === true, areaRegion: region.id}}}]) as Array<{id: string}>;
    if ( created ) await region.update({"flags.wildpath.area.lightId": created.id});
  }

  /**
   * An area that walls off its fields (`persistence.blocks`: Wall of Ice's `["move", "sight"]`): each creature in them first
   * steps out to the nearest free space beside them, as forced movement (before any wall could stop it), then its outline
   * becomes Wall documents (`outlineWallData`) on its caster's Level, flagged with its Region (`areaRegion`), which
   * onRegionDeleted removes; one that also stops movement marks them `solid`, or its sight walls would read as a curtain's. Foundry's movement, vision and WildPath's cover, pushes and sight read them as any wall.
   */
  async function raiseWalls(region: AreaRegion, caster: AreaToken, flag: AreaFlag, definition: Data) {
    const scene = caster.parent;
    // A V14 Wall has no elevation bounds (only `levels`): it stands the whole height of the caster's Level, so every
    // creature on that Level over the fields steps out, whatever the area's band.
    const open = {...flag, band: {bottom: null, top: null}, floor: null};
    // A creature on another plane than the caster (an Ethereal one, a Trapped one's hidden Token; planeOf) is not caught, nor
    // one its rules leave untouched by the area's Action (an object: another wall's section stays by its own walls).
    const caught = [...scene.tokens].filter(token => ((token.level ?? null) === (caster.level ?? null))
      && (planeOf(token.actor) === planeOf(caster.actor)) && areaCovers(open, token)
      && !((token.actor?.uuid !== flag.sourceActorRef) && token.actor?.unaffectingRule?.(definition)));
    // Walls that stop only sight (Wall of Fire) leave everyone where they stand.
    if ( flag.persistence.blocks?.includes("move") ) for ( const covered of caught ) await stepOut(covered as never, flag.fields, "forced");
    if ( flag.persistence.sections ) return raiseSections(region, caster, flag, flag.persistence.sections);
    const walls = outlineWallData(cellPolygons(scene as never, flag.fields), {blocks: flag.persistence.blocks ?? [], level: caster.level ?? null,
      flags: {wildpath: {areaRegion: region.id, ...(flag.persistence.blocks?.includes("move") ? {solid: true} : {})}}});
    if ( walls.length ) await scene.createEmbeddedDocuments("Wall", walls);
  }

  /**
   * A blocking area in object sections (`persistence.sections`: Wall of Ice's 10-foot sections of AC 12 and 30 HP): its
   * fields split in order along it (`sectionFields`), one world Actor for them (`objectActorData`, its id in
   * the flag's `sectionActorId`), and per section an unlinked Token over its fields, neutral, flagged with its section
   * (`section: {regionId, index}`) and `leavesAtDeath` (so it leaves when brought to 0), and its own walls
   * (`outlineWallData`, flagged `{areaRegion, section: index}`), so each section can open alone. onRegionDeleted removes
   * them all. Walls stand even if the Actor could not be made.
   */
  async function raiseSections(region: AreaRegion, caster: AreaToken, flag: AreaFlag, sections: Sections) {
    const scene = caster.parent;
    const groups = sectionFields(flag, sections, scene);
    const {CONFIG} = globalThis as {CONFIG?: {Actor?: {documentClass?: {create(data: Data): Promise<SectionActor | null | undefined>}}}};
    const actor = await CONFIG?.Actor?.documentClass?.create(objectActorData(sections, flag.label));
    if ( actor ) {
      await region.update({"flags.wildpath.area.sectionActorId": actor.id});
      const tokens = await Promise.all(groups.map(async (fields, index) => (await actor.getTokenDocument({
        ...sectionTokenPlacement(scene as never, fields),
        name: game.i18n?.format("WILDPATH.AREA.Section", {area: flag.label, number: String(index + 1)}) ?? `${flag.label} ${index + 1}`,
        ...(caster.level ? {level: caster.level} : {}),
        flags: {wildpath: {section: {regionId: region.id, index}, leavesAtDeath: true}}}, {parent: scene})).toObject()));
      await scene.createEmbeddedDocuments("Token", tokens);
    } else logger.warn("Wild Path | An area's sections could not be made", flag.label);
    const walls = groups.flatMap((fields, index) => outlineWallData(cellPolygons(scene as never, fields), {blocks: flag.persistence.blocks ?? [],
      level: caster.level ?? null, flags: {wildpath: {areaRegion: region.id, section: index}}}));
    if ( walls.length ) await scene.createEmbeddedDocuments("Wall", walls);
  }

  /**
   * An area that opens the walls under it (`persistence.walls: "open"`: Earthquake's fissures, a Passwall): each original
   * wall on its Level that its cells cut is hidden (every sense NONE, its own kept in `flags.wildpath.senses`) and stands
   * again as pieces (`pieceOf`) outside the cells of every area opening it (`openedBy`); once none does, its senses come
   * back. Walls an area raised (`areaRegion`) and pieces are never originals, so a fissure never opens a Wall of Ice. The
   * pieces are derived, so areas made, moved and ended in any order give the same walls. Run on create, after a move
   * (relocate) and on its Region's deletion (`ended`: it opens nothing more).
   * shortcut: a door is opened whole, with no pieces, and an original the GM deletes while opened leaves its pieces;
   * upgrade if a door half across an area or a deleted original matters.
   */
  async function syncOpenedWalls(region: AreaRegion, options: {ended?: boolean}={}) {
    const key = region.parent?.id ?? "";
    const queued = (opening.get(key) ?? Promise.resolve()).then(() => openWalls(region, options));
    opening.set(key, queued.catch(() => undefined));
    await queued;
  }

  async function openWalls(region: AreaRegion, {ended=false}: {ended?: boolean}) {
    const scene = region.parent;
    if ( !scene?.walls ) return;
    const regions = [...(scene.regions ?? [])];
    const opens = (id: string) => ((id === region.id) ? !ended
      : regions.some(other => (other.id === id) && (other.flags?.wildpath?.area?.persistence.walls === "open")));
    const sceneLevels = [...(scene.levels?.keys?.() ?? [])];
    // The Levels a Region or wall stands on: those it names, or every Level of the Scene when it names none (an empty list
    // still meaning every Level, as wallsBlock reads it, on a Scene listing none).
    const span = (named?: Iterable<string> | null) => {
      const own = [...(named ?? [])];
      return own.length ? own : sceneLevels;
    };
    const meets = (a: string[], b: string[]) => !a.length || !b.length || a.some(level => b.includes(level));
    const areaOf = (id: string) => ((id === region.id) ? region : regions.find(other => other.id === id));
    const cellsOf = (id: string) => cellPolygons(scene as never, areaOf(id)?.flags?.wildpath?.area?.fields ?? []);
    // A pending opening opens nothing yet (rollOpenings); its Open does.
    const own = (ended || region.flags?.wildpath?.area?.pending) ? [] : cellsOf(region.id);
    const crosses = (wall: AreaWall) => meets(span(wall.levels), span(region.levels))
      && (segmentOutside(wall.c!, own)[0] !== wall.c);
    const walls = [...scene.walls];
    const changed = walls.filter(wall => {
      const marks = wall.flags?.wildpath;
      if ( marks?.areaRegion || marks?.pieceOf || !Array.isArray(wall.c) ) return false;
      return marks?.openedBy?.includes(region.id) || crosses(wall);
    });
    const updates: Data[] = [];
    const pieces: Data[] = [];
    for ( const wall of changed ) {
      const crossed = crosses(wall);
      const openedBy = [...(wall.flags?.wildpath?.openedBy ?? []).filter(id => (id !== region.id) && opens(id)),
        ...(crossed ? [region.id] : [])];
      const senses = wall.flags?.wildpath?.senses ?? {move: wall.move!, sight: wall.sight!, light: wall.light!, sound: wall.sound!};
      if ( !openedBy.length ) {
        updates.push({_id: wall.id, ...senses, "flags.wildpath.openedBy": null, "flags.wildpath.senses": null});
        continue;
      }
      updates.push({_id: wall.id, ...wallSenses([]), "flags.wildpath.openedBy": openedBy, "flags.wildpath.senses": senses});
      if ( Number(wall.door) ) continue;
      // A piece is the original as drawn (its Level, direction, threshold), with its own senses. A wall standing on several
      // Levels is cut on each only by the areas opening it there, and stands whole on a Level none opens it.
      const {_id, id, flags, ...source} = (wall.toObject?.() ?? {...wall}) as Data;
      const byOpeners = new Map<string, {on: string[]; ids: string[]}>();
      const standing = span(wall.levels);
      for ( const level of standing.length ? standing : [""] ) {
        const ids = openedBy.filter(opener => meets(span(areaOf(opener)?.levels), level ? [level] : []));
        if ( !byOpeners.has(ids.join()) ) byOpeners.set(ids.join(), {on: [], ids});
        byOpeners.get(ids.join())!.on.push(level);
      }
      for ( const {on, ids} of byOpeners.values() ) {
        for ( const c of ids.length ? segmentOutside(wall.c!, ids.flatMap(cellsOf)) : [wall.c!] ) {
          pieces.push({...source, ...senses, c, ...((byOpeners.size > 1) ? {levels: on} : {}), flags: {wildpath: {pieceOf: wall.id}}});
        }
      }
    }
    const ids = new Set(changed.map(wall => wall.id));
    const stale = walls.filter(wall => ids.has(wall.flags?.wildpath?.pieceOf ?? "")).map(wall => wall.id);
    if ( stale.length ) await scene.deleteEmbeddedDocuments?.("Wall", stale);
    if ( updates.length ) await scene.updateEmbeddedDocuments?.("Wall", updates);
    if ( pieces.length ) await scene.createEmbeddedDocuments("Wall", pieces);
  }

  /**
   * 2024 Daylight and Darkness: an area whose light `dispels` ends each overlapping area of the opposite kind (darkness
   * for light, light for darkness) whose spell was cast at that level or lower. An attached area's light is its Token's,
   * reaching as far as its dim light (Flaming Sphere's 40 feet), so it overlaps there, not only within its own size.
   * shortcut: a placed area's light past its own fields (Daylight's dim) is not counted; upgrade with a light-reach part.
   */
  async function dispelOpposed(scene: AreaScene, flag: AreaFlag) {
    const light = flag.persistence.light;
    if ( !light?.dispels ) return;
    const covered = new Set(areaFields(flag, scene).map(field => keyOf(field, flag.topology)));
    for ( const other of sceneAreas(scene) ) {
      const theirs = other.flag.persistence.light;
      if ( !theirs || ((theirs.darkness === true) === (light.darkness === true)) ) continue;
      if ( !((other.flag.castLevel ?? Infinity) <= light.dispels) ) continue;
      const lit = other.flag.attached ? {...other.flag, size: Math.max(Number(other.flag.size) || 0, Number(theirs.dim) || 0,
        Number(theirs.bright) || 0)} : other.flag;
      if ( areaFields(lit, scene).some(field => covered.has(keyOf(field, other.flag.topology))) ) await end(other.region);
    }
  }

  /**
   * An Action whose area (`options.areaFootprints`: each placement's fields, instant or lasting) reaches a lasting area
   * that names it in `persistence.endsWhenReached` (`actions`, judged on its actionFacts at its cast level, its damage types as
   * `damage:<type>` tags whether or not it is tagged so) ends that area, or with `fields: "reached"` takes only the fields
   * it reached, the rest staying (relocate releases whoever is no longer in it); `leaves` then stands alone over those
   * fields as its caster's, as a spent budget's does (Web's burning cubes). Run before the Action's own area is made, so
   * an area never ends itself. Each area takes its first matching ending.
   * An Action with no area reaches the fields of each creature it hits, or that saves against it (a Fire Bolt at a webbed
   * creature), but only by a damage type it deals: a `wind` needs an area. Aimed at an area itself (`options.aimedArea`,
   * areasEndedBy), it meets that one alone, by anything it names, and reaches the field nearest its user.
   * A surface (`persistence.surface`) changes there by its kind's rows too (surfaceEndings): everyone is told once of each
   * change, then what it became is laid (laySurface), after every area has been judged, so no change sets off another. A creature
   * struck changes only a surface it stands in, not one it flies over. An area meets only those at the heights it reaches
   * (`footprints[].heights`) with no floor between, on its own Level (`areaFootprints.level`), as it does creatures.
   * Returns the changes told, as an Action taken back leaves them.
   * shortcut: a lasting area's own later triggers do not reach, and an attack roll at an area always hits; upgrade each when
   * a table needs it.
   */
  async function reach({options, state}: {options?: {areaFootprints?: {sceneId: string; footprints: Array<{fields: Field[]; heights?: PlacedHeights}>; level?: string | null}; parentArea?: unknown;
    aimedArea?: {sceneId: string; regionId: string}} | null;
    state?: {input?: {damage?: {components?: Array<{amount?: unknown; damageType?: string}>}} | null; source?: {tokenRef?: string | null} | null; actionDefinition?: Data | null; configuration?: {castingLevel?: number | null; effectiveDefinition?: Data | null} | null;
      results?: {drawResolution?: {parts?: Record<string, unknown>} | null;
        damageResolution?: {results?: Array<{byDamageType?: Record<string, unknown>}>} | null} | null} | null}) {
    const definition = state?.configuration?.effectiveDefinition ?? state?.actionDefinition;
    const placed = options?.areaFootprints;
    const aimed = options?.aimedArea;
    const scene = game.scenes?.get(aimed?.sceneId ?? placed?.sceneId ?? /^Scene\.([^.]+)\./u.exec(state?.source?.tokenRef ?? "")?.[1] ?? "");
    if ( !scene || !definition || !isActiveGM() || (!placed && !aimed && options?.parentArea) ) return [];
    if ( !sceneAreas(scene).some(({flag}) => endingsOf(flag).length) ) return [];
    const struck = placed ? [] : definition.attack ? rolledTargets(state as Data, {attack: definition.attack}) : outcomeTargets(state as Data, {});
    const reached: Array<{fields: Field[]; token?: AreaToken | undefined; heights?: PlacedHeights | undefined}> = placed?.footprints ?? struck.flatMap(target => {
      const token = scene.tokens.get(String(target?.tokenId ?? ""));
      const {footprint} = (token ? createFoundryV14TacticalGridAdapter({scene}).tokenToFootprint(token) : {}) as {footprint?: {fields: Field[]}};
      return footprint ? [{...footprint, token}] : [];
    });
    // The surface its own area lays there by its kind's rules (create, paint) is what is left of one that would turn into it.
    const own = ((definition.area as Data | undefined)?.persistence ?? {}) as Data & {surface?: string};
    const lays = (placed && (laidPersistence(own) !== own)) ? own.surface : null;
    const castLevel = state?.configuration?.castingLevel ?? null;
    // A drawn part nobody drew (Prismatic Spray's Red when every creature drew Blue) was never dealt (the draw stage's parts).
    const drawn = state?.results?.drawResolution?.parts ?? {};
    const types = ((definition.damage ?? []) as Array<{id?: string; damageType?: string}>)
      .filter(part => !(Array.isArray(drawn[part.id ?? ""]) && !(drawn[part.id ?? ""] as unknown[]).length))
      .map(part => part.damageType).filter(Boolean);
    // What its user's rules added to it (a Flame Tongue's fire), before the target's own defenses; by its area too when that is
    // a weapon's (a sweep with a sword dipped in fire).
    if ( !placed || definition.attack ) types.push(...(state?.results?.damageResolution?.results ?? []).flatMap(result => Object.keys(result?.byDamageType ?? {})));
    const facts = reachingFacts(definition, castLevel, types);
    // What it is without its damage: an ending that matches this too is not one by damage.
    const undamaging = {...facts, tags: facts.tags.filter(tag => !tag.startsWith("damage:"))};
    const told = new Set<string>();
    const laying: Array<() => Promise<unknown>> = [];
    for ( const {region, flag} of sceneAreas(scene) ) {
      if ( !endingsOf(flag).length || (aimed && (aimed.regionId !== region.id)) || ![...(scene.regions ?? [])].includes(region) ) continue;
      const ending = endingFor(flag, actions => evaluatePredicate(actions, facts).ok
        && Boolean(placed || aimed || !evaluatePredicate(actions, undamaging).ok));
      if ( !ending ) continue;
      const fields = areaFields(flag, scene);
      const near = aimed ? nearestField(fields, String(state?.source?.tokenRef ?? "").split(".").at(-1)!, scene) : null;
      const level = [...(region.levels ?? [])][0] ?? null;
      const floor = floorOf(flag, scene);
      const on = floor?.level ?? level;
      if ( placed?.level && on && (placed.level !== on) ) continue;
      const touching = ending.surface ? reached.filter(({token}) => !token || areaCovers(flag, token, {fields})) : reached;
      const keys = new Set((near ? [{fields: [near], heights: undefined}] : touching).flatMap(({fields, heights}) => fields
        .filter(field => !heights || meets(heights, flag, field, floor, scene))
        .map(field => keyOf(field, flag.topology))));
      const lost = fields.filter(field => keys.has(keyOf(field, flag.topology)));
      if ( !lost.length ) continue;
      if ( ending.damage ) {
        const counted = types.filter(type => evaluatePredicate(ending.actions, {...undamaging, tags: [...undamaging.tags, `damage:${type}`]}).ok);
        if ( await rolledDamage(state as Data, definition, counted as string[], castLevel) < ending.damage ) continue;
      }
      if ( ending.grows ) {
        if ( !flag.attached ) await relocate(region, grown(flag, Math.floor(ending.grows / scene.grid.distance)));
        continue;
      }
      if ( ending.layer ) {
        await endLayer(region, flag, ending.layer);
        continue;
      }
      const caster = scene.tokens.get(flag.sourceTokenId ?? "");
      const surface = surfaceOf(flag.persistence);
      const tell = (kind: unknown, part=false) => {
        const next = surfaceOf({surface: kind as string});
        told.add((next ? game.i18n?.format("WILDPATH.SURFACE.Turns", {from: surface!.name, to: next.name})
          : game.i18n?.format(`WILDPATH.SURFACE.${part ? "GonePart" : "Gone"}`, {name: surface!.name})) ?? "");
      };
      const {to, over, keeps} = ending.surface ?? {};
      const lay = (fields: Field[]) => {
        if ( to !== lays ) laying.push(() => laySurface(scene, {surface: to!, fields, topology: flag.topology, level, floor,
          caster: caster ?? null, from: flag, keeps: keeps === true}));
      };
      // On top of what stays below it (electrified water), once.
      if ( over && to ) {
        if ( !withoutSurface(scene, to, lost, flag.topology, level).length ) continue;
        tell(to);
        lay(lost);
        continue;
      }
      // An attached area's fields go where its Token goes, so it ends whole.
      const kept = ((ending.fields === "reached") && !flag.attached) ? fields.filter(field => !keys.has(keyOf(field, flag.topology))) : [];
      if ( kept.length ) await relocate(region, kept);
      else await end(region);
      if ( surface ) tell(to ?? (caster ? ending.leaves?.surface : null), kept.length > 0);
      if ( to ) lay(kept.length ? lost : fields);
      if ( !ending.leaves ) continue;
      if ( !caster ) {
        gmNotice("WILDPATH.NOTICE.AreaLeavesNoCaster", {name: flag.label}, undefined, {game, logger});
        continue;
      }
      // Ended whole, it lost every field, not only those reached.
      const left = kept.length ? lost : fields;
      const burnt = ending.leaves.surface && surfaceOf(ending.leaves as {surface?: string}) ? withoutSurface(scene, String(ending.leaves.surface), left, flag.topology, level) : left;
      if ( burnt.length ) await deriveArea(region, flag, caster, burnt, {shape: flag.attached ? AREA_SHAPES.RADIAL : flag.shape, persistence: ending.leaves},
        {combat: combatOf(caster, game) ?? game.combat ?? null, floor});
    }
    await say([...told]);
    for ( const lay of laying ) await lay();
    return [...told];
  }

  /** Whether a placed area of these `heights` meets a lasting one on a `field`: their heights overlap and no floor lies between, as for a creature. */
  function meets(heights: PlacedHeights, flag: AreaFlag, field: Field, floor: AreaFlag["floor"], scene: AreaScene) {
    const {point} = toCenter(field, {scene, grid: scene.grid});
    if ( !point || !withinHeights(heights, point, flag.band, scene) ) return !point;
    // From half a cube up, as a creature is looked for: what lies on a floor is not shut off by that floor.
    const half = scene.grid.distance / 2;
    const lies = floor?.height ?? flag.band.bottom;
    return (lies === null) || (lies === heights.from)
      || !foundryFloorCollision(scene)?.({...point, elevation: heights.from + half}, {...point, elevation: lies + half}, {levels: [undefined]});
  }

  /** The other surfaces of an area's kind on its Scene that act by that kind's rules, as it does; none for any other area. */
  function sameSurfaces(region: AreaRegion, flag: AreaFlag) {
    const byKind = (each: AreaFlag) => (each.persistence?.surface === flag.persistence?.surface)
      && (each.persistence?.triggers ?? []).some(trigger => isKindTrigger(each.persistence, trigger));
    return (region.parent && byKind(flag)) ? sceneAreas(region.parent).filter(other => (other.region.id !== region.id) && byKind(other.flag)) : [];
  }

  /** Lines everyone reads in chat, as one message. */
  async function say(lines: string[]) {
    const {ChatMessage, foundry} = globalThis as unknown as {ChatMessage?: {create?(data: Data): Promise<unknown>};
      foundry: {utils: {escapeHTML(text: string): string}}};
    const content = lines.filter(Boolean).map(line => `<p>${foundry.utils.escapeHTML(line)}</p>`).join("");
    if ( content ) await ChatMessage?.create?.({content});
  }

  /** Which of `fields` no surface of this kind covers on that Level: two of one kind never lie on one space. */
  function withoutSurface(scene: AreaScene, surface: string, fields: Field[], topology: string, level: string | null) {
    const covered = new Set(sceneAreas(scene).filter(({region, flag}) => (flag.persistence.surface === surface)
      && (([...(region.levels ?? [])][0] ?? null) === level)).flatMap(({flag}) => areaFields(flag, scene).map(field => keyOf(field, topology))));
    return fields.filter(field => !covered.has(keyOf(field, topology)));
  }

  /**
   * Lays a surface with its kind's rules over those of `fields` that have none of its kind: what another surface (`from`)
   * became, its caster's still and of the level it was cast at, or what the GM painted. With no caster (painted, or the caster's
   * Token is gone) it is nobody's: each creature it acts on is that Action's own source (runArea).
   * `keeps`: it lasts as long as `from` would have, for good when that would; else, or once only Concentration held
   * `from`, as long as its kind does.
   */
  async function laySurface(scene: AreaScene, {surface, fields, topology, level, floor=null, caster=null, from=null, keeps=false, duration}: {
    surface: string; fields: Field[]; topology: string; level: string | null; floor?: AreaFlag["floor"]; caster?: AreaToken | null;
    from?: AreaFlag | null; keeps?: boolean; duration?: {unit: string; value: number} | null}) {
    const free = withoutSurface(scene, surface, fields, topology, level);
    const {ends, ...clock} = from?.persistence.clock ?? {};
    const lasts = !(keeps && from) ? duration : from.persistence.duration ?? (ends
      ? {unit: "round", value: Math.max(1, Math.ceil(((ends - areaTicks(from)) * tickSeconds(clock)) / 6))}
      : from.persistence.concentration ? undefined : null);
    const persistence = laidPersistence({surface, ...((lasts === undefined) ? {} : {duration: lasts})});
    const named = surfaceOf(persistence);
    if ( !free.length || !persistence || !named ) return null;
    const ground = {id: null, uuid: "", actor: null, parent: scene, level, elevation: floor?.height ?? 0} as unknown as AreaToken;
    const definition = {id: `surface:${surface}`, label: named.name, area: {shape: (from && !from.attached) ? from.shape : AREA_SHAPES.RADIAL,
      size: {value: from?.size ?? 0}, persistence}};
    const data = persistentAreaRegionData({placement: {footprint: {topology, fields: free}, sceneId: scene.id, sourceTokenId: caster?.id ?? "", definition},
      sourceToken: caster ?? ground, origin: ground, combat: (caster ? combatOf(caster, game) : null) ?? game.combat ?? null, color: named.color ?? DERIVED_AREA_COLORS.derived});
    Object.assign(data.flags.wildpath.area, {floor, castLevel: from?.castLevel ?? null,
      ...((keeps && from?.persistence.duration) ? {createdAt: from.createdAt, ...(from.lasted ? {lasted: from.lasted} : {})} : {})});
    return createRegion(caster ?? ground, data, definition);
  }

  /**
   * The GM paints a surface on the map (paint-surface.mts), on the active GM: it changes the surfaces it lies on as an
   * Action making it would (reach: water puts a fire out), then lies there, nobody's, for `rounds` or until removed.
   */
  async function paint({sceneId, surface, fields, topology, level=null, elevation=0, rounds=null}: {sceneId: string; surface: string; fields: Field[];
    topology: string; level?: string | null; elevation?: number; rounds?: number | null}) {
    const scene = game.scenes?.get(sceneId);
    const named = surfaceOf({surface});
    if ( !scene || !named || !isActiveGM() ) return null;
    await reach({options: {areaFootprints: {sceneId, footprints: [{fields}], level}},
      state: {actionDefinition: {id: `surface:${surface}`, label: named.name, area: {persistence: {surface}}}}});
    const region = await laySurface(scene, {surface, fields, topology, level, floor: {height: elevation, level},
      duration: rounds ? {unit: "round", value: rounds} : null});
    if ( region ) await say([game.i18n?.format("WILDPATH.SURFACE.Painted", {name: named.name}) ?? ""]);
    return region;
  }

  /** The GM takes every surface off `fields` of a Level (paint-surface.mjs), on the active GM: a part of it, or all of an attached one. */
  async function unpaint({sceneId, fields, topology, level=null}: {sceneId: string; fields: Field[]; topology: string; level?: string | null}) {
    const scene = game.scenes?.get(sceneId);
    if ( !scene || !isActiveGM() ) return;
    const keys = coveredKeys(fields, topology as AreaFlag["topology"]);
    const gone = new Set<string>();
    for ( const {region, flag} of sceneAreas(scene) ) {
      const surface = surfaceOf(flag.persistence);
      const on = [...(region.levels ?? [])][0] ?? null;
      // One may have ended with another (end).
      if ( !surface || (level && on && (level !== on)) || ![...(scene.regions ?? [])].includes(region) ) continue;
      const covered = areaFields(flag, scene);
      const kept = covered.filter(field => !keys.has(keyOf(field, flag.topology)));
      if ( kept.length === covered.length ) continue;
      const part = (kept.length > 0) && !flag.attached;
      if ( part ) await relocate(region, kept);
      // One another area laid beside it (layMargin, leaveBehind) goes alone: ending it would end that area.
      else await (flag.parentRegionId ? region.delete() : end(region));
      gone.add(game.i18n?.format(`WILDPATH.SURFACE.${part ? "GonePart" : "Gone"}`, {name: surface.name}) ?? "");
    }
    await say([...gone]);
  }

  /** The field of `fields` nearest a Token's centre, the first of several; null without the Token. */
  function nearestField(fields: Field[], tokenId: string, scene: AreaScene) {
    const from = (scene.tokens.get(tokenId) as (AreaToken & PushToken) | undefined)?.getCenterPoint();
    const away = (field: Field) => {
      const {point} = toCenter(field, {scene, grid: scene.grid});
      return (point && from) ? Math.hypot(point.x - from.x, point.y - from.y) : Infinity;
    };
    return from ? fields.reduce<Field | null>((near, field) => ((near && (away(near) <= away(field))) ? near : field), null) : null;
  }

  /**
   * How much damage of these types an Action rolled, whoever's Resistance or save lessened it; rolled now, by the dice
   * policy, for one whose area caught nobody, as then no die was.
   */
  async function rolledDamage(state: Data, definition: Data, types: string[], castLevel: number | null) {
    const rolled = ((state.input as {damage?: {components?: Array<{amount?: unknown; damageType?: string}>}} | null)?.damage?.components ?? [])
      .filter(part => part.amount != null);
    if ( rolled.length ) return rolled.filter(part => types.includes(part.damageType ?? "")).reduce((sum, part) => sum + (Number(part.amount) || 0), 0);
    let total = 0;
    for ( const part of (definition.damage ?? []) as Data[] ) {
      if ( !types.includes(String(part.damageType)) ) continue;
      total += (await rollAmount(damageExpressionOf(part) as never, {castLevel} as never, String(definition.label ?? ""), {game} as never))?.total ?? 0;
    }
    return total;
  }

  /** A layer of an area is gone (`endsWhenReached[].layer`): its triggers answer nothing more, everyone is told, and the area ends with its last one. */
  async function endLayer(region: AreaRegion, flag: AreaFlag, layer: string) {
    const gone = flag.persistence.triggers.find(({id}) => id === layer);
    // Kept in its place, answering nothing: the once-a-turn records name triggers by their place (collectRuns).
    const triggers = flag.persistence.triggers.map(trigger => ((trigger.id === layer) ? {...trigger, on: []} : trigger));
    const layers = new Set((flag.persistence.endsWhenReached ?? []).map(entry => entry.layer).filter(Boolean));
    const last = !triggers.some(({id, on}) => on.length && layers.has(id));
    if ( last ) await end(region);
    else await region.update({"flags.wildpath.area.persistence.triggers": triggers});
    const content = game.i18n?.format(last ? "WILDPATH.AREA.LastLayerGone" : "WILDPATH.AREA.LayerGone",
      {name: flag.label, layer: String(gone?.action?.label ?? "")});
    await say([content ?? ""]);
  }

  /**
   * An area's spell ends (dispelled, or its budget spent): a summon carrying it is dismissed with its cast, its Region going
   * with its Token (Flaming Sphere, Guardian of Faith, the 2024 pack); any other area's Region is deleted, one only cast on
   * a summon (Darkness on a Spiritual Weapon) too: carried means summoned by this area's own Action.
   */
  async function end(region: AreaRegion): Promise<void> {
    const flag = region.flags?.wildpath?.area;
    const scene = region.parent;
    // What an opened section left (leaveBehind) is the wall's spell: ending it (Dispel Magic on the sheet) ends the wall,
    // whose Region's end takes it along.
    const parent = flag?.parentRegionId ? [...(scene?.regions ?? [])].find(entry => entry.id === flag.parentRegionId) : null;
    if ( parent ) return end(parent);
    const carrier = (flag?.anchorTokenId && scene) ? scene.tokens.get(flag.anchorTokenId) as (AreaToken & {flags?: {wildpath?: {summon?:
      {actionId?: string | null}}}}) | undefined : undefined;
    if ( goesWithToken(region) ) return;
    const summon = carrier?.flags?.wildpath?.summon;
    if ( scene && summon && (summon.actionId === flag?.actionDefinitionId) && dismissSummon ) await dismissSummon(scene, [carrier.id]);
    else await region.delete();
  }

  /**
   * A creature died (`endings` `"sourceDies"`, or none), was Incapacitated (`"sourceIncapacitated"`) or fell Unconscious or died
   * (`"sourceUnconscious"`): each lasting area of its own
   * on any Scene whose `persistence.endsWhen` is one of them ends through `end`. Called by the death settle step (plan S2),
   * before its effects go, so nobody is saved against again, and by the runtime's endConcentrationOnIncapacitation; Dead
   * ends concentration, so a death ends a `sourceIncapacitated` area there.
   */
  async function endWithSource(actor: {uuid?: string | null} | null | undefined, ...endings: string[]) {
    if ( actor?.uuid ) await endWhere(flag => (flag.sourceActorRef === actor.uuid)
      && (endings.length ? endings : ["sourceDies"]).some(ending => endsOn(flag.persistence, ending)));
  }

  /** Gear put away, unattuned or `gone` ends each lasting area made with it that lasts only with it (`itemGone`, `itemLost`). */
  async function endWithItem(item: {uuid?: string | null}, {gone=false}: {gone?: boolean}={}) {
    const endings = itemEndings(item, gone);
    if ( item.uuid && endings.length ) await endWhere(flag => (flag.fromItem === item.uuid) && endings.some(ending => endsOn(flag.persistence, ending)));
  }

  /** Ends, on the active GM, each lasting area on any Scene whose flag is `ending`. */
  async function endWhere(ending: (flag: AreaFlag) => boolean) {
    if ( !isActiveGM() ) return;
    for ( const scene of game.scenes ?? [] ) for ( const {region, flag} of sceneAreas(scene) ) if ( ending(flag) ) await end(region);
  }

  /**
   * `ends.ownAreas`: each lasting area `actor` left with an Action ends (`end`), on any Scene, or with `tags` only those
   * whose Action has one of them (`id:<action id>` for any, what its spent area leaves and its openings too). Not one it carries (its `carriedBy` rule keeps it), a pending
   * opening, nor what an opened section left, which goes with its wall. The names of those ended.
   */
  async function endOwn(actor: {uuid?: string | null} | null | undefined, tags: readonly string[] | null = null) {
    return endAreas(ownAreasOf(actor, tags));
  }

  /** The lasting areas endOwn ends. */
  function ownAreasOf(actor: {uuid?: string | null} | null | undefined, tags: readonly string[] | null = null) {
    return [...(game.scenes ?? [])].flatMap(scene => sceneAreas(scene)).filter(({flag}) => Boolean(actor?.uuid)
      && (flag.sourceActorRef === actor!.uuid) && !flag.carriedBy && !flag.pending && !flag.parentRegionId
      && (!tags || tags.some(tag => (tag === `id:${String(flag.actionDefinitionId).replace(/(:(leaves|opens))+$/, "")}`) || (flag.actionTags ?? []).includes(tag))));
  }

  /** End each of `own` that still stands; the names of those ended. */
  async function endAreas(own: ReturnType<typeof sceneAreas>) {
    const names: string[] = [];
    for ( const {region, flag} of own ) {
      // Gone meanwhile: another area's end took it along (a summon's whole cast).
      if ( ![...(region.parent?.regions ?? [])].some(entry => entry.id === region.id) ) continue;
      await end(region);
      names.push(flag.label);
    }
    return names;
  }

  /** The Regions endBeyond is ending now. */
  const endingBeyond = new Set<string>();

  /**
   * `persistence.endsBeyond`: each lasting area on `scene` farther than that many feet from its caster ends, measured from
   * its nearest field as either has moved (a move's end, relocate). One whose caster has no Token there is not judged.
   */
  async function endBeyond(scene: AreaScene | null | undefined) {
    if ( !scene || !isActiveGM() ) return [];
    const far = sceneAreas(scene).filter(({region, flag}) => {
      const caster = flag.persistence.endsBeyond && !flag.pending && !endingBeyond.has(region.id) ? scene.tokens.get(flag.sourceTokenId ?? "") : null;
      const feet = caster ? feetToArea(caster, flag, {committed: true}) : null;
      return (feet !== null) && (feet > flag.persistence.endsBeyond!);
    });
    // Two moves ending together (a rider's and its mount's) must not delete one Region twice.
    for ( const {region} of far ) endingBeyond.add(region.id);
    try {
      return await endAreas(far);
    } finally {
      for ( const {region} of far ) endingBeyond.delete(region.id);
    }
  }

  /**
   * A concentration area is sustained like any concentration effect: a marker on the caster names the caster
   * as its concentration source, so a failed concentration check ends it, and with it the Region. The marker also holds
   * the rules its caster has while the area lasts (`persistence.sourceRules`, their cast level written in by workDuration),
   * so an area with such rules has one without concentration too. Either ending ends the other (onEffectDeleted,
   * onRegionDeleted); its uuid is kept under `concentrationEffect`.
   */
  async function markSource(region: AreaRegion, caster: AreaToken, flag: AreaFlag) {
    const name = flag.persistence.concentration ? game.i18n?.format("WILDPATH.AREA.Concentrating", {area: flag.label}) ?? flag.label
      : flag.label;
    const rules = flag.persistence.sourceRules ?? [];
    const [effect] = await caster.actor?.createEmbeddedDocuments?.("ActiveEffect", [{name, type: "effect",
      system: rules.length ? {ruleElements: structuredClone(rules)} : {},
      flags: {wildpath: {areaRegion: {sceneId: caster.parent.id, regionId: region.id},
        ...(flag.persistence.concentration ? {conditionEffect: {concentration: {sourceRef: `token:${caster.id}`,
          ...(flag.concentrationCast ? {cast: flag.concentrationCast} : {})}}} : {})}}}]) as Effect[] ?? [];
    if ( effect ) await region.update({"flags.wildpath.area.concentrationEffect": effect.uuid});
  }

  /** The concentrations a resolved Action's checks broke: `token:<id>`, or `token:<id>|<cast>` for one of several kept. */
  function brokenConcentration(state: unknown) {
    const checks = (state as {results?: {concentrationResolution?: {checks?: {
      breakEvents?: Array<{sourceRef?: string; ref?: string; cast?: string}>}}}} | null)?.results?.concentrationResolution?.checks;
    return new Set((checks?.breakEvents ?? []).filter(event => event.sourceRef ?? event.ref)
      .map(event => `${event.sourceRef ?? event.ref}${(event.cast != null) ? `|${event.cast}` : ""}`));
  }

  /** The active GM keeps a concentration area and its marker together: either one ending ends the other. */
  async function onEffectDeleted(effect: Effect) {
    const link = effect.flags?.wildpath?.areaRegion;
    if ( !link || !isActiveGM() ) return;
    const region = [...(game.scenes?.get(link.sceneId)?.regions ?? [])].find(entry => entry.id === link.regionId);
    // One that stays for good let its marker go itself (runOut).
    const stays = region?.flags?.wildpath?.area?.persistence.permanent && !region.flags.wildpath.area.concentrationEffect;
    if ( region && !stays && !goesWithToken(region) ) await region.delete();
  }

  /** The Regions whose Token went to another Scene, made again there (onTokenMoved): their deletion is no ending. */
  const followed = new Set<string>();

  /**
   * A Token taken to another Scene (a portal, cut and paste; `replacements`: the new uuid of each Token taken along, by its
   * old id). V14 deletes the areas attached to it, so each is made again around its new Token (remake). Not one its own Items
   * or effects carry (`carriedBy`: ownAreas makes it there), and none on a Scene without a grid, where it ends.
   */
  async function onTokenMoved(token: AreaToken, replacements: Record<string, string>) {
    if ( !isActiveGM() ) return;
    const there = (id: string | null) => {
      const [, sceneId="", , tokenId=""] = (replacements[id ?? ""] ?? "").split(".");
      return game.scenes?.get(sceneId)?.tokens.get(tokenId) ?? null;
    };
    const anchor = there(token.id);
    const footprint = anchor ? createFoundryV14TacticalGridAdapter({scene: anchor.parent}).tokenToFootprint(anchor) as {ok: boolean; footprint?: {topology: string}} : null;
    if ( !anchor ) return;
    const own = sceneAreas(token.parent).filter(({flag}) => flag.attached && !flag.carriedBy && !flag.pending && (anchorOf(flag) === token.id));
    const topology = footprint?.ok ? footprint.footprint?.topology : null;
    if ( !topology ) {
      // onRegionDeleted ends the marker it finds; an unlinked caster's went with its Token, leaving its copy.
      for ( const {flag} of own ) if ( flag.concentrationEffect && !await fromUuid?.(flag.concentrationEffect) ) await copiedMarker(flag, anchor)?.delete();
      return;
    }
    // Before any await: V14 deletes them as soon as this hook returns.
    for ( const {region} of own ) followed.add(region.id);
    const made = await Promise.allSettled(own.map(({region, flag}) => remake(region, {...structuredClone(flag), topology}, token, anchor,
      there(flag.sourceTokenId) ?? [...anchor.parent.tokens].find(entry => entry.actor?.uuid === flag.sourceActorRef) ?? null)));
    const failed = made.find(result => result.status === "rejected");
    if ( failed ) throw (failed as PromiseRejectedResult).reason;
  }

  /** The copy an unlinked `caster`'s new Token carries of its area's marker: the same id on a new Actor. */
  const copiedMarker = (flag: AreaFlag, caster: AreaToken | null) => ([...(caster?.actor?.effects ?? [])]
    .find(effect => flag.concentrationEffect?.endsWith(`.${effect.id}`)) ?? null) as Effect | null;

  /**
   * The area of `region` (its `flag`, on the new Scene's grid), whose Token `from` went to another Scene, made again around
   * its new Token `anchor`: the same area, its rounds, budget and records going on, so nothing is created or ended. Its
   * marker names the new Region, and what it held on a creature that came along is this one's.
   * shortcut: a summon that goes ahead of its `caster` (null) keeps the old caster's Token id, so its area acts again once
   * the caster follows under that id, as V14 keeps it unless the Scene has it already.
   */
  async function remake(region: AreaRegion, flag: AreaFlag, from: AreaToken, anchor: AreaToken, caster: AreaToken | null) {
    const scene = anchor.parent;
    const uuid = flag.concentrationEffect;
    const marker = uuid ? (await fromUuid?.(uuid) ?? copiedMarker(flag, caster)) as Effect | null : null;
    // Its concentration ended meanwhile.
    if ( uuid && !marker ) return;
    const floor = (token: AreaToken) => Number(token.parent.levels?.get(String(token.level))?.elevation?.bottom) || 0;
    const rise = (height: number | null) => (height === null) ? null : height + floor(anchor) - floor(from);
    Object.assign(flag, {band: {bottom: rise(flag.band.bottom), top: rise(flag.band.top)},
      ...(caster ? {sourceTokenId: caster.id, sourceActorRef: caster.actor?.uuid ?? flag.sourceActorRef} : {}),
      ...(flag.anchorTokenId ? {anchorTokenId: anchor.id} : {}),
      // Its light went with the Token.
      ...(flag.lightToken ? {lightToken: {...flag.lightToken, id: anchor.id}} : {}),
      ...(marker ? {concentrationEffect: marker.uuid} : {})});
    flag.fields = areaFields(flag, scene);
    const {_id, ...data} = region.toObject?.() ?? {};
    let made: AreaRegion | undefined;
    try {
      [made] = await scene.createEmbeddedDocuments("Region", [{...data, attachment: {token: anchor.id}, elevation: {...reachedHeights(flag, bodyOf(anchor))},
        shapes: gridShapes(flag.fields, scene),
        levels: anchor.level ? [anchor.level] : [], flags: {...(data.flags as Data | undefined), wildpath: {area: flag}}}]) as AreaRegion[];
      await marker?.update({"flags.wildpath.areaRegion": {sceneId: scene.id, regionId: made?.id},
        ...((flag.persistence.concentration && caster) ? {"flags.wildpath.conditionEffect.concentration.sourceRef": `token:${caster.id}`} : {})});
    } catch (error) {
      await (made ?? marker)?.delete();
      throw error;
    }
    if ( !made ) return;
    for ( const token of scene.tokens ) await release(region, token);
    await holdCovered(made, scene, flag);
  }

  async function onRegionDeleted(region: AreaRegion) {
    const area = region.flags?.wildpath?.area;
    if ( !area || !isActiveGM() ) return;
    const scene = region.parent;
    // The walls it raised go with it (raiseWalls); a wall drawn by hand or another area's stays.
    const walls = [...(scene?.walls ?? [])].filter(wall => wall.flags?.wildpath?.areaRegion === region.id).map(wall => wall.id);
    if ( walls.length ) await scene?.deleteEmbeddedDocuments?.("Wall", walls);
    // Its sections' Tokens still standing, then the Actor they stood for (raiseSections).
    const sectionTokens = [...(scene?.tokens ?? [])].filter(token => token.flags?.wildpath?.section?.regionId === region.id).map(token => token.id);
    if ( sectionTokens.length ) await scene?.deleteEmbeddedDocuments?.("Token", sectionTokens);
    if ( area.sectionActorId ) await game.actors?.get(area.sectionActorId)?.delete();
    // What its opened sections left (leaveBehind) goes with it; each child's own deletion hook releases what it held.
    const children = [...(scene?.regions ?? [])].filter(child => child.flags?.wildpath?.area?.parentRegionId === region.id).map(child => child.id);
    if ( children.length ) await scene?.deleteEmbeddedDocuments?.("Region", children);
    // The walls it opened stand again, but where another opening area still lies (syncOpenedWalls).
    if ( area.persistence.walls === "open" ) await syncOpenedWalls(region, {ended: true});
    // Its light goes with it; a Token whose light it was shows the last made area's still on it, or gets its own back.
    if ( area.lightId ) await scene?.lights?.get(area.lightId)?.delete();
    const {lightToken} = area;
    const holder = lightToken ? scene?.tokens.get(lightToken.id) : null;
    if ( lightToken && holder?.update ) {
      const left = lightsOn(scene!, lightToken.id).at(-1)?.flag.persistence.light;
      await holder.update({light: left ? lightConfig(left) : lightToken.previous.light ?? {bright: 0, dim: 0, negative: false},
        "flags.wildpath.sunlight": left ? left.sunlight === true : lightToken.previous.sunlight});
    }
    // What it held only while in it ends with it (Web's Restrained once the webs are gone).
    if ( releases(area) ) {
      for ( const token of scene?.tokens ?? [] ) await release(region, token);
    }
    // It goes on around its Token on another Scene.
    if ( followed.delete(region.id) ) return;
    const effect = area.concentrationEffect ? await fromUuid?.(area.concentrationEffect) as Effect | null : null;
    await effect?.delete();
    // Last, once nothing of it stands, its `area.ended` triggers (a bead's explosion), whatever ended it: concentration, its
    // duration, a spent budget, Dispel Magic or a light, its caster's death, a parent's end or a GM's delete (Q150 (a)
    // default). Their saves may wait on players, so nothing above waits with them. Not for a Region whose Scene is going
    // (guard: whether V14 fires this hook on a Scene's deletion is unverified).
    if ( game.scenes?.get?.(String(scene?.id)) ) await answerOnce(region, AREA_EVENTS.ENDED);
  }

  /**
   * A section's Token gone (brought to 0 and removed by the death settle step, or deleted by hand) opens that section:
   * its own walls go (raiseSections flags them `{areaRegion, section: index}`), its neighbours' stay. Its Region's end
   * deletes the walls before the Tokens, so a Token it removes finds none. A section still standing in another Token
   * (a GM's pasted copy of it, or the original once the copy is gone) keeps its walls.
   */
  async function onTokenDeleted(token: Pick<AreaToken, "id" | "flags" | "parent">) {
    const section = token.flags?.wildpath?.section;
    if ( !section || !isActiveGM() ) return;
    if ( [...(token.parent?.tokens ?? [])].some(other => (other.id !== token.id)
      && (other.flags?.wildpath?.section?.regionId === section.regionId) && (other.flags.wildpath.section.index === section.index)) ) return;
    const walls = [...(token.parent?.walls ?? [])].filter(wall => (wall.flags?.wildpath?.areaRegion === section.regionId)
      && (wall.flags.wildpath.section === section.index)).map(wall => wall.id);
    if ( walls.length ) await token.parent?.deleteEmbeddedDocuments?.("Wall", walls);
    if ( token.parent ) await leaveBehind(token.parent, section);
  }

  /**
   * An opened section's space keeps what its area leaves there (`persistence.sections.leaves`: Wall of Ice's Frigid Air,
   * rubble's Difficult Terrain): a child area over that section's fields, an ordinary placed area of the same caster with
   * the parent's band, Level and cast level, named after its first trigger's Action. It names its parent
   * (`parentRegionId`), so the parent's end deletes it (onRegionDeleted) and ending it ends the parent (end). A Region
   * already gone (the parent's own end removing its Tokens) leaves nothing.
   * shortcut: with its caster's Token gone nothing is left (the GM is told), as an area needs its caster's Token to
   * resolve; upgrade if a wall outliving its caster's Token must still leave its child.
   */
  async function leaveBehind(scene: AreaScene, section: {regionId: string; index: number}) {
    const parent = [...(scene.regions ?? [])].find(region => region.id === section.regionId);
    const flag = parent?.flags?.wildpath?.area;
    const sections = flag?.persistence.sections;
    if ( !parent || !flag || !sections?.leaves ) return;
    const fields = sectionFields(flag, sections, scene)[section.index];
    if ( !fields?.length ) return;
    const caster = scene.tokens.get(flag.sourceTokenId ?? "");
    if ( !caster ) return void gmNotice("WILDPATH.NOTICE.AreaLeavesNoCaster", {name: flag.label}, undefined, {game, logger});
    await deriveArea(parent, flag, caster, fields, {shape: AREA_SHAPES.WALL, persistence: sections.leaves}, {parentRegionId: parent.id});
  }

  /**
   * The spaces near an area (`persistence.margin`), laid as it appears and again where it is moved: a child area of its own
   * over them, as an opened section's is (leaveBehind), so it ends with the area and ending it ends the area. Its side is
   * its caster's as it is laid. Gone already (the area's own `area.created` ended it), or with no caster's Token left: nothing.
   * shortcut: a sinking area (`clock.resize`) does not take its margin's height along; upgrade when one needs it.
   */
  async function layMargin(region: AreaRegion, created: unknown[]=[]) {
    const flag = region.flags?.wildpath?.area;
    const scene = region.parent;
    const margin = flag?.persistence.margin;
    const caster = scene?.tokens.get(flag?.sourceTokenId ?? "") as (AreaToken & PushToken) | undefined;
    if ( !flag || !margin || flag.attached || !scene || !caster || ![...(scene.regions ?? [])].some(entry => entry.id === region.id) ) return;
    const near = reachFootprint({source: {topology: flag.topology, fields: flag.fields}, reachDistance: Number(margin.distance),
      gridDistance: scene.grid.distance, includeOccupied: true}).fields;
    const own = coveredKeys(flag.fields, flag.topology);
    const centers = (fields: Field[]) => fields.map(field => toCenter(field, {scene, grid: scene.grid}).point!);
    const fields = margin.side ? near.filter(field => own.has(keyOf(field, flag.topology))
      || onSideOf({area: centers(flag.fields), ring: flag.shape === AREA_SHAPES.RADIAL, of: caster.getCenterPoint(),
        other: margin.side === "other"}, centers([field])[0]!)) : near;
    const laid = [...(scene.regions ?? [])].find(({flags}) => flags?.wildpath?.area?.margin && (flags.wildpath.area.parentRegionId === region.id));
    if ( laid ) created.push(...await relocate(laid, fields));
    else await deriveArea(region, flag, caster, fields, {shape: AREA_SHAPES.WALL, persistence: margin.persistence},
      {parentRegionId: region.id, created, margin: true});
  }

  /**
   * Its springs used up (dueRuns), after the runs that used them: the area ends as any end does (its `area.ended`
   * triggers answer), then what its budget leaves (`budget.leaves`: Symbol's sphere) comes into effect, a radial area of
   * `leaves.size` around its center field, standing alone (no parent), its rounds counted in its caster's combat as a
   * cast area's are, so its duration runs out; its `area.created` triggers act on everyone in it. An area already gone
   * (Dispel Magic first) leaves nothing; with its caster's Token gone nothing is left and the GM is told (as leaveBehind).
   * The states of what it leaves acting as it appears.
   */
  async function springOut(region: AreaRegion): Promise<unknown[]> {
    const flag = region.flags?.wildpath?.area;
    const scene = region.parent;
    if ( !flag || !scene || ![...(scene.regions ?? [])].some(entry => entry.id === region.id) ) return [];
    // Where it stood, read before its end takes an emanation's carrier along.
    const center = areaFieldsCenter(areaFields(flag, scene), scene);
    const floor = floorOf(flag, scene);
    await end(region);
    const leaves = flag.persistence.budget?.leaves;
    if ( !leaves ) return [];
    const caster = scene.tokens.get(flag.sourceTokenId ?? "");
    if ( !caster ) {
      gmNotice("WILDPATH.NOTICE.AreaSpentNoCaster", {name: flag.label}, undefined, {game, logger});
      return [];
    }
    const origin = center ? createFoundryV14TacticalGridAdapter({scene}).pointToField(center) as {ok: boolean; field?: Field} : null;
    if ( !origin?.ok ) return [];
    const {fields} = radialFootprint({topology: flag.topology, origin: origin.field, radiusDistance: Number(leaves.size.value),
      gridDistance: scene.grid.distance});
    const created: unknown[] = [];
    await deriveArea(region, flag, caster, fields, {shape: AREA_SHAPES.RADIAL, size: leaves.size, persistence: leaves.persistence},
      {combat: combatOf(caster, game) ?? game.combat ?? null, created, floor});
    return created;
  }

  /**
   * An area another leaves (leaveBehind: an opened section's; springOut: a spent budget's): an ordinary placed area of the
   * same caster over `fields`, with the other's band, Level and cast level, named after the surface it is
   * (Web's burning part: "Burning ground"), else its first trigger's Action.
   * `combat`: where its rounds count (null: they never pass, for one that lasts as its parent does).
   */
  async function deriveArea(other: AreaRegion, flag: AreaFlag, caster: AreaToken, fields: Field[], area: Data,
    {combat=null, parentRegionId=null, created=[], floor=floorOf(flag, other.parent), margin=false}: {combat?: Combat | null; parentRegionId?: string | null;
      created?: unknown[]; floor?: AreaFlag["floor"]; margin?: boolean}) {
    const persistence = laidPersistence((area.persistence ?? {}) as Data & {surface?: string});
    if ( !persistence ) return null;
    area = {...area, persistence};
    const triggers = persistence.triggers as Trigger[] | undefined;
    const definition = {id: `${flag.actionDefinitionId}:leaves`, label: surfaceName(persistence)
      ?? (triggers?.[0]?.action?.label as string | undefined) ?? flag.label, area};
    const data = persistentAreaRegionData({placement: {footprint: {topology: flag.topology, fields}, sceneId: caster.parent.id,
      sourceTokenId: caster.id, definition}, sourceToken: caster, combat, color: DERIVED_AREA_COLORS.derived});
    // Where the other lay, not where its caster stands by now.
    Object.assign(data.flags.wildpath.area, {band: flag.band, floor: floor ?? null, castLevel: flag.castLevel ?? null,
      ...(flag.actionTags ? {actionTags: flag.actionTags} : {}), ...(parentRegionId ? {parentRegionId} : {}), ...(margin ? {margin: true} : {})});
    await workDuration(data.flags.wildpath.area, caster, flag.castLevel ?? null);
    Object.assign(data, {elevation: {...flag.band}, ...(other.levels ? {levels: [...other.levels]} : {})});
    return createRegion(caster, data, definition, created);
  }

  function isActiveGM() {
    return game.users?.activeGM?.id === game.user.id;
  }

  /**
   * What the area gave `token`'s creature only while in it (stamped with its Region) ends: it left, or the area ended.
   * A custom effect that another area covering the creature at `position` (where its step ended; else where it stands)
   * also holds on everyone in it (an entering trigger's heldOnly, acting on it: a second Antimagic Field, another Spirit
   * Guardians' Half Speed) is handed over instead: one update names that area, so nothing goes off and on again.
   */
  async function release(region: AreaRegion, token: AreaToken, {position=null}: {position?: Data | null}={}) {
    const actor = token.actor;
    const held = [...(actor?.effects ?? [])].filter(effect => effect.flags?.wildpath?.conditionEffect?.metadata?.regionId === region.id);
    // A removed Token enters no area, and a dead creature is passed by (crossed, dueRuns): none takes its effect over.
    const others = (held.length && !removedMarker(token) && !(actor && deadCreature(actor))) ? sceneAreas(token.parent).filter(({region: other, flag}) => (other.id !== region.id)
      && !spares(flag, token) && areaCovers(flag, token, {position})) : [];
    // What this area gave it is going, so its rules bar no heir (Winked Out's own Unaffected {} would bar every one).
    const going = held.map(effect => effect.id);
    const heir = (statuses: string[]) => others.find(({flag}) => flag.persistence.triggers.some(trigger => trigger.on.includes(AREA_EVENTS.ENTERED)
      && reaches(flag, trigger, token, going) && (((heldOnly(trigger.action)?.effects ?? []) as Data[])).some(effect => (effect.type === "effect")
        && statuses.includes(customEffectId(String(trigger.action?.id), effect)))))?.region ?? null;
    const heirs = held.map(effect => ({effect, heir: heir([...(effect.statuses ?? [])])}));
    const updates = heirs.filter(({heir}) => heir)
      .map(({effect, heir}) => ({_id: effect.id, "flags.wildpath.conditionEffect.metadata.regionId": heir?.id}));
    const ids = heirs.filter(({heir}) => !heir).map(({effect}) => effect.id);
    if ( updates.length ) await actor?.updateEmbeddedDocuments?.("ActiveEffect", updates);
    if ( ids.length ) await actor?.deleteEmbeddedDocuments?.("ActiveEffect", ids);
    return ids;
  }

  // Keyed on the creature's own combat, as onTurn is, not the one the GM's tracker shows. `feet`: for `area.moved`, how
  // far the creature moved in the area on that step (moved). `position`: where the step that left it ended (release).
  // `swept`: its anchor's step moved the area onto (or off) the creature (swept), which a `mover: "anchor"` trigger waits for.
  async function apply(region: AreaRegion, flag: AreaFlag, token: AreaToken, event: string,
    {feet=0, key=turnKey(combatOf(token, game) ?? game.combat), appearing=false, position=null, swept=false}: {feet?: number;
      key?: string | null; appearing?: boolean; position?: Data | null; swept?: boolean}={}) {
    if ( event === AREA_EVENTS.EXITED ) await release(region, token, {position});
    const {runs, spent} = await dueRuns(region, flag, [token], event, {feet, key, appearing, swept});
    const results: unknown[] = [];
    // What stops a creature walking (resolveAreaCrossings): all it did but what `passes`.
    const stopping: unknown[] = [];
    for ( const run of runs ) {
      const state = await runOne(region, flag, run);
      if ( !state ) continue;
      results.push(state);
      if ( !run.trigger.passes ) stopping.push(state);
    }
    // What its spent area leaves acting on the mover affects it too, so its move stops there (resolveAreaCrossings).
    if ( spent ) stopping.push(...await springOut(region));
    else if ( runs.length ) await charge(region, flag, results);
    return stopping;
  }

  /**
   * The runs `event` makes in an area for each of `tokens`, after the area's creature filters and once records; the
   * records are written (one update) before anything resolves, as an effect that moves a creature must not re-enter the
   * same area this turn. `sourceTurn`: its caster's turn (runSourceTriggers), so only its `turnOf: "source"` triggers
   * answer a turn event, a self-targeted one on its caster and any other on each creature the area covers; on any other
   * turn only the rest do. `creating`: only its `once: "area"` triggers (create). `swept`: its anchor moved it onto (or off)
   * the creature; a `mover: "anchor"` trigger answers only that, never a creature stepping in or an area appearing, and a
   * `mover: "creature"` one only the creature stepping in or out (an Ooze Cube's Engulf).
   * `spent`: these runs used up its budget's `springs`, so once they have run it ends (springOut).
   */
  function dueRuns(region: AreaRegion, flag: AreaFlag, tokens: AreaToken[], event: string, options: DueOptions={}) {
    // Springs are counted one call at a time on the area's queue: two creatures stepping in at once from two clients read
    // its count in turn, so a glyph of one spring is spent once. Its end is never counted, nor waits on the queue.
    return ((Number(flag.persistence.budget?.springs) > 0) && (event !== AREA_EVENTS.ENDED))
      ? queued(region, () => collectRuns(region, flag, tokens, event, options)) : collectRuns(region, flag, tokens, event, options);
  }

  async function collectRuns(region: AreaRegion, flag: AreaFlag, tokens: AreaToken[], event: string,
    {feet=0, key=null, appearing=false, sourceTurn=false, creating=false, swept=false}: DueOptions): Promise<{runs: Run[]; spent: boolean}> {
    const none = {runs: [], spent: false};
    // A pending opening answers nothing until its Open (rollOpenings).
    if ( flag.pending ) return none;
    // Spent (a budget dealt in all, or its springs used up): nothing more, though a sweep listed more creatures before it
    // ended (its live flag); but its end, as any end, still answers `area.ended`.
    const live = region.flags?.wildpath?.area;
    const budget = Number(flag.persistence.budget?.damage) || 0;
    if ( budget && (event !== AREA_EVENTS.ENDED) && ((Number(live?.dealt) || 0) >= budget) ) return none;
    const springs = (event === AREA_EVENTS.ENDED) ? 0 : (Number(flag.persistence.budget?.springs) || 0);
    const sprung = Number(live?.sprung) || 0;
    if ( springs && (sprung >= springs) ) return none;
    let springing = 0;
    // Moving in an area acts on every step, whatever once per turn says, and spends none of it (Spike Growth).
    if ( event === AREA_EVENTS.MOVED ) key = null;
    const runs: Run[] = [];
    const records: Record<string, string | null> = {};
    // Outside combat (no turn to key on) a `once: "turn"` trigger acts once while its creature stays in the area (`stay`),
    // its leaving freeing it: a crossing is one save though the trigger answers entering and leaving (Frigid Air), and
    // each new entering is another, as outside combat there is no limit.
    const mark = (trigger: Trigger) => key ?? (((trigger.once === "turn") && (event !== AREA_EVENTS.MOVED)) ? "stay" : null);
    // A stage of the area's life (`ticks`: a storm's second round); `flag` is read after this turn's tick (tickClock).
    const ticks = areaTicks(flag);
    const staged = ({ticks: stage}: Trigger) => !stage || ((ticks >= (stage.from ?? 0)) && (ticks <= (stage.to ?? Infinity)));
    // Whose step it answers (`mover`): its anchor's only, the creature's own only, or either.
    const stepped = ({mover}: Trigger) => ((mover === "anchor") ? swept : ((mover !== "creature") || !(swept || appearing)));
    let fields: Field[] | null = null;
    // Surfaces side by side are one to who stands in them: what their kind does is done once a turn by all of them together,
    // and one appearing passes by whoever stands in another already.
    const same = sameSurfaces(region, flag);
    for ( const token of tokens ) {
      const standing = (event === AREA_EVENTS.CREATED) && same.some(other => areaCovers(other.flag, token));
      if ( !key && (event === AREA_EVENTS.EXITED) ) for ( const [slot, value] of Object.entries(flag.applied) ) {
        if ( (value === "stay") && slot.startsWith(`${token.id}-`) ) records[slot] = null;
      }
      // How many times a trigger acts: once, or on a move once for every `per` feet of it (none for less).
      const times = (trigger: Trigger) => (((event === AREA_EVENTS.MOVED) && trigger.per) ? Math.floor(feet / trigger.per) : 1);
      // On its caster's turn a self-targeted trigger acts on its caster, wherever it stands, as the area's own act.
      const self = (trigger: Trigger) => sourceTurn && selfTargeted(trigger.action ?? {});
      const whose = (trigger: Trigger) => !TURN_EVENTS.includes(event) || ((trigger.turnOf === "source") === sourceTurn);
      const here = (trigger: Trigger) => !sourceTurn || (self(trigger) ? (token.id === flag.sourceTokenId)
        : areaCovers(flag, token, {fields: fields ??= areaFields(flag, token.parent)}));
      const triggers = flag.persistence.triggers.map((trigger, index) => ({trigger, index}))
        .filter(({trigger}) => trigger.on.includes(event) && whose(trigger) && (!creating || (trigger.once === "area"))
          && (self(trigger) || !spares(flag, token)) && reaches(flag, trigger, token) && staged(trigger) && stepped(trigger)
          && (times(trigger) > 0) && here(trigger) && !(standing && isKindTrigger(flag.persistence, trigger)));
      // A dead creature is an object: its area passes it by (an exit still releases it).
      if ( !triggers.length || !token.actor || deadCreature(token.actor) ) continue;
      // A trigger with `once: "turn"` (or a self-targeted one on its caster's turn) keeps its own record
      // (`<token id>-<index>`), spending and spent by no other trigger; `once: "area"` keeps one for the whole area
      // (`area-<index>`), spent at its first run even outside combat; the rest share the area's (2026-11-14).
      const slot = ({trigger, index}: {trigger: Trigger; index: number}) => ((trigger.once === "area") ? `area-${index}`
        : ((trigger.once === "turn") || self(trigger)) ? `${token.id}-${index}` : token.id);
      const spent = (entry: {trigger: Trigger; index: number}) => ((entry.trigger.once === "area") ? !!flag.applied[slot(entry)]
        : !!(mark(entry.trigger) && ((entry.trigger.once === "turn") || self(entry.trigger) || flag.persistence.oncePerTurn)
          && ((flag.applied[slot(entry)] === mark(entry.trigger)) || (key && isKindTrigger(flag.persistence, entry.trigger)
            && same.some(other => other.flag.applied[slot(entry)] === key)))));
      const due = triggers.filter(entry => !spent(entry));
      // Each due trigger on a creature springs it once, one with no Action too (a glyph stepped on); once its springs are
      // used up the creatures after it are passed by.
      if ( springs && !appearing ) {
        if ( sprung + springing >= springs ) break;
        springing += due.length;
      }
      // Spent this turn, an entering still gives what it holds while in it whatever the save (heldOnly); `appearing`, only that.
      const held = triggers.map(entry => ({...entry, token: token as Run["token"], count: times(entry.trigger),
        action: (due.includes(entry) && !appearing) ? entry.trigger.action : ((event === AREA_EVENTS.ENTERED) ? heldOnly(entry.trigger.action) : null)}))
        .filter((run): run is Run => !!run.action);
      runs.push(...held);
      if ( !appearing ) for ( const entry of due ) {
        const value = (entry.trigger.once === "area") ? (key ?? "area") : mark(entry.trigger);
        if ( value && !((value === "stay") && (event === AREA_EVENTS.EXITED)) ) records[slot(entry)] = value;
      }
    }
    const update: Data = Object.fromEntries(Object.entries(records).map(([slot, value]) => [`flags.wildpath.area.applied.${slot}`, value]));
    if ( springing ) update["flags.wildpath.area.sprung"] = sprung + springing;
    // A hidden area is seen by everyone once it springs, before its save or attack is rolled.
    if ( flag.persistence.hidden && (runs.length || springing) ) update.visibility = regionVisibility(null);
    if ( Object.keys(update).length ) await region.update(update);
    return {runs, spent: springing > 0 && (sprung + springing >= springs)};
  }

  /**
   * Who answers a trigger's Action that refines its targets (`targeting.refinementPolicy`: "six creatures of your choice
   * beneath it"): its caster's player (playerOf), else the authority, as for any trigger Action without one (unchanged).
   */
  function refiner(flag: AreaFlag, scene: AreaScene, action: Data) {
    const caster = flag.sourceTokenId ? scene.tokens.get(flag.sourceTokenId)?.actor : null;
    return (caster && (action.targeting as {refinementPolicy?: unknown} | undefined)?.refinementPolicy)
      // Widened to what playerOf reads (its testUserPermission); this file types an Actor's effects narrower than it does.
      ? playerOf(game, caster as {id: string; uuid: string}) : null;
  }

  /**
   * A trigger's `definition` run on its runs' creatures, with the caster as source; `name` tells its resolution from others.
   * `metadata.laid`: a trap, a glyph or a mold, there for good and nobody's hostile act as it springs (foundry-v14-fights).
   * An area that is nobody's (laySurface) has each creature as the source of what it does to it, `sourceless` as the GM's
   * damage is, so none of that creature's own bonuses count (runGroup runs them one by one).
   */
  function runArea(region: AreaRegion, flag: AreaFlag, runs: Run[], name: string, action: Data, definition: Data) {
    const scene = runs[0]!.token.parent;
    const nobodys = !flag.sourceActorRef;
    const metadata = {...(isLaid(flag) ? {laid: true} : {}), ...(nobodys ? {sourceless: true} : {})};
    const sourceTokenId = nobodys ? runs[0]!.token.id : flag.sourceTokenId;
    return runAuthorityAction({coordinator, resolveAction, logger, senderUserId: game.user.id,
      resolutionId: `area:${region.id}:${name}:${++sequence}`, label: flag.label,
      definition: Object.keys(metadata).length ? {...definition, metadata: {...(definition.metadata as Data | undefined), ...metadata}} : definition,
      actorRef: nobodys ? runs[0]!.token.actor.uuid : flag.sourceActorRef, source: sourceTokenId ? {tokenId: sourceTokenId, sceneId: scene.id} : {},
      // A lasting area's own trigger (placed, carried or an emanation): no cover against it (Q37); the area is its parent.
      targets: runs.map(({token}) => ({actorRef: token.actor.uuid, tokenId: token.id, sceneId: scene.id})), noCover: true,
      parentArea: {sceneId: scene.id, regionId: region.id}, initiatorUserId: refiner(flag, scene, action)});
  }

  /** One trigger's Action on one creature. */
  function runOne(region: AreaRegion, flag: AreaFlag, run: Run) {
    return runArea(region, flag, [run], run.token.id, run.action,
      repeatedDamage(stamped(aged(run.action, flag), region, run.token.actor), run.count));
  }

  /**
   * One trigger's runs on several creatures: one Action for all of them (an aura's: one damage roll), or one per creature
   * when it gives what it holds only while in the area (`stamped` is per creature) or is nobody's (runArea). Their states.
   */
  async function runGroup(region: AreaRegion, flag: AreaFlag, trigger: Trigger, index: number, group: Run[], kind: string) {
    // A group is made only of runs of a trigger with an Action (dueRuns).
    const action = trigger.action ?? {};
    if ( !flag.sourceActorRef || ((action.effects ?? []) as Data[]).some(leavesArea) ) {
      const states = [];
      for ( const run of group ) states.push(await runOne(region, flag, run));
      return states;
    }
    return [await runArea(region, flag, group, `${kind}-${index}`, action, aged(action, flag))];
  }

  /** A budget's area adds what its runs dealt (spend). */
  async function charge(region: AreaRegion, flag: AreaFlag, results: unknown[]) {
    if ( !(Number(flag.persistence.budget?.damage) || 0) ) return;
    await queued(region, () => spend(region, results));
  }

  /**
   * `work` once the area's earlier queued work is done (a spend, a springs count): one after another per area, so an update
   * still on its way to the server is never read stale by the next.
   */
  function queued<T>(region: AreaRegion, work: () => Promise<T>): Promise<T> {
    const next = (spending.get(region.id) ?? Promise.resolve()).then(work);
    spending.set(region.id, next.catch(() => undefined));
    return next;
  }

  /**
   * Its caster's turn starts or ends (`caster`, its Token): each of its areas on the Scene answers with its
   * `turnOf: "source"` triggers, in their order. A self-targeted one acts once, on its caster; any other is one Action for
   * every creature the area covers (runGroup). An area an earlier trigger ended (its caster's concentration broken)
   * answers no more. `region`: that area alone (create).
   */
  async function runSourceTriggers(event: string, caster: AreaToken, key: string | null,
    {region: only=null, creating=false}: {region?: AreaRegion | null; creating?: boolean}={}) {
    const scene = caster.parent;
    const results: unknown[] = [];
    const areas = sceneAreas(scene).filter(({region, flag}) => (flag.sourceTokenId === caster.id) && (!only || (region.id === only.id))
      && flag.persistence.triggers.some(trigger => (trigger.turnOf === "source") && trigger.on.includes(event)));
    // Ended: deleted, or a concentration area whose caster's concentration a trigger here broke. A resolved Action returns
    // before its follow-ups (endFailedConcentration) delete the area, so its Region is still on the Scene then.
    const own = `token:${caster.id}`;
    const broken = new Set<string>();
    const ended = (region: AreaRegion, flag: AreaFlag) => (flag.persistence.concentration
      && (broken.has(own) || broken.has(`${own}|${flag.concentrationCast ?? ""}`)))
      || ![...(scene.regions ?? [])].some(entry => entry.id === region.id);
    for ( const {region, flag} of areas ) {
      if ( ended(region, flag) ) continue;
      const {runs, spent} = await dueRuns(region, flag, [...scene.tokens], event, {key, sourceTurn: true, creating});
      const states: unknown[] = [];
      for ( const [index, trigger] of flag.persistence.triggers.entries() ) {
        const group = runs.filter(run => run.index === index);
        if ( !group.length ) continue;
        if ( ended(region, flag) ) break;
        states.push(...await runGroup(region, flag, trigger, index, group, "source"));
        // Only a completed Action's follow-ups end anything (afterCompleted); a failed or cancelled one broke nothing.
        for ( const state of states ) if ( (state as {status?: string} | null)?.status === "completed" ) {
          for ( const lost of brokenConcentration(state) ) broken.add(lost);
          if ( brokenConcentrationTargets(state as Data).some(target => target?.tokenId === caster.id) ) broken.add(own);
        }
      }
      const done = states.filter(Boolean);
      if ( spent && !ended(region, flag) ) done.push(...await springOut(region));
      else if ( runs.length && !ended(region, flag) ) await charge(region, flag, done);
      results.push(...done);
    }
    return results;
  }

  /**
   * A budget's area adds the damage its completed runs dealt (Temporary Hit Points and overkill included, Q29; a failed or
   * cancelled run changed no Hit Points), queued per area (apply); at its budget it ends (end). One already ended by an
   * earlier spend is left alone.
   */
  async function spend(region: AreaRegion, results: unknown[]) {
    const flag = region.flags!.wildpath!.area!;
    const budget = Number(flag.persistence.budget?.damage) || 0;
    if ( (Number(flag.dealt) || 0) >= budget ) return;
    const dealt = (Number(flag.dealt) || 0) + results.filter(state => (state as {status?: string} | null)?.status === "completed")
      .reduce((sum: number, state) => sum + damageTaken(state), 0);
    await region.update({"flags.wildpath.area.dealt": dealt});
    if ( dealt < budget ) return;
    await end(region);
  }

  /**
   * Its caster's turn at its clock's `at` (`turn.started` by default): the area counts 6 seconds more, once per turn key
   * (a repeated hook never ticks twice); its flag as it stands after, or null once that tick ended it. Its clock never
   * ticks on another creature's turn, and a pending opening, not yet in effect, does not age. A last tick at the turn's end
   * leaves the area to `closing`, which its caller ends once that turn's end has been answered (onTurn).
   */
  async function tickClock(region: AreaRegion, flag: AreaFlag, event: string, key: string | null, closing: AreaRegion[]) {
    const clock = flag.persistence.clock;
    if ( !clock || flag.pending || ((clock.at ?? AREA_EVENTS.TURN_STARTED) !== event) || (key && (flag.clock?.last === key)) ) return flag;
    return advanceClock(region, flag, 6, key, (event === AREA_EVENTS.TURN_ENDED) ? closing : null);
  }

  /**
   * An area's clock counts `seconds` more (`last`: the turn key it ticked on), in an update no GM drag is read from
   * (`areaMove`, onRegionUpdated). Once it has ticked `ends` times it ends (end); else each tick it gained resizes it
   * (resizeArea), then moves it (driftArea). Its flag as it stands after, or null once it has ended; with `closing`, one due
   * to end is put there instead, as it stands.
   */
  async function advanceClock(region: AreaRegion, flag: AreaFlag, seconds: number, last: string | null, closing: AreaRegion[] | null = null) {
    const before = areaTicks(flag);
    await region.update({"flags.wildpath.area.clock": {seconds: (Number(flag.clock?.seconds) || 0) + seconds, last}},
      {wildpath: {areaMove: true}});
    const live = region.flags?.wildpath?.area ?? flag;
    const ticks = areaTicks(live);
    if ( ticks <= before ) return live;
    const ends = Number(live.persistence.clock?.ends) || 0;
    if ( ends && (ticks >= ends) ) {
      if ( closing ) {
        closing.push(region);
        return live;
      }
      await end(region);
      return null;
    }
    const staged = await enterStages(region, live, before, ticks);
    const resized = await resizeArea(region, staged, ticks - before);
    return resized && driftArea(region, resized, ticks - before);
  }

  /**
   * The stages an area comes to between its clock's ticks `before` and `ticks`, one after another: its Region gets that Difficult
   * Terrain and obscuring, and what its triggers of that age hold on whoever is in it (holdCovered) begins. Its flag after.
   */
  async function enterStages(region: AreaRegion, flag: AreaFlag, before: number, ticks: number) {
    const stages = (flag.persistence.stages ?? []).filter(({from}) => (from > before) && (from <= ticks));
    for ( const {difficultTerrain, obscures} of stages ) {
      // Its cost and way are written even when it has none: an update merges into what the area was before.
      await region.update({...(difficultTerrain ? {"flags.wildpath.area.difficultTerrain": {types: [], cost: null, toward: null, ...difficultTerrain}} : {}),
        ...(obscures ? {"flags.wildpath.area.persistence.obscures": obscures} : {})}, {wildpath: {areaMove: true}});
      const costs = [...(region.behaviors ?? [])].filter(behavior => behavior.type === "modifyMovementCost").map(behavior => String(behavior.id));
      if ( difficultTerrain && costs.length ) await region.deleteEmbeddedDocuments?.("RegionBehavior", costs);
      if ( difficultTerrain ) await region.createEmbeddedDocuments?.("RegionBehavior", [difficultTerrainBehavior(difficultTerrain.cost)]);
    }
    if ( region.parent && flag.persistence.triggers.some(({ticks: at}) => at?.from && (at.from > before) && (at.from <= ticks)) ) {
      await holdCovered(region, region.parent, region.flags?.wildpath?.area ?? flag);
    }
    return region.flags?.wildpath?.area ?? flag;
  }

  /**
   * `gained` ticks of its clock's `resize`: an attached or placed radial area's size changes by `size` a tick, kept within `min` (0 by
   * default) and `max`, its Region redrawn around its anchor (Eversmoking Bottle's smoke growing to 120 feet) or a row
   * of fields wider or narrower all round for each grid distance (grown), and its
   * band's top by `top` a tick, its Region's with it (Tsunami's falling wall). At a size of 0, or a top at or below its
   * bottom, it ends (end); else each creature it now covers is entered and what each it left held while in it ends
   * (rehome). Its flag as it stands after, or null once it has ended.
   */
  async function resizeArea(region: AreaRegion, flag: AreaFlag, gained: number) {
    const resize = flag.persistence.clock?.resize;
    const scene = region.parent;
    if ( !resize || !scene ) return flag;
    const size = (resize.size && (flag.attached || (flag.shape === AREA_SHAPES.RADIAL)))
      ? Math.min(Math.max(flag.size + (resize.size * gained), Number(resize.min) || 0), resize.max ?? Infinity) : flag.size;
    const top = (resize.top && (flag.band.top !== null)) ? flag.band.top + (resize.top * gained) : flag.band.top;
    if ( (size === flag.size) && (top === flag.band.top) ) return flag;
    // Only what changed ends it: an area cast as a flat band (top at its bottom) that only grows stays.
    if ( ((size !== flag.size) && (size <= 0))
      || ((top !== flag.band.top) && (top !== null) && (flag.band.bottom !== null) && (top <= flag.band.bottom)) ) {
      await end(region);
      return null;
    }
    const fields = (flag.attached || (size === flag.size)) ? flag.fields
      : grown(flag, Math.floor(size / scene.grid.distance) - Math.floor(flag.size / scene.grid.distance));
    if ( !fields.length ) {
      await end(region);
      return null;
    }
    const resized = {...flag, size, fields, band: {...flag.band, top}};
    const before = new Set(coveredTokens(flag, scene).map(token => token.id));
    const anchor = flag.attached ? scene.tokens.get(anchorOf(flag) ?? "") : null;
    await region.update({"flags.wildpath.area.size": size, "flags.wildpath.area.band.top": top, elevation: {...reachedHeights(resized, anchor ? bodyOf(anchor) : null)},
      ...((fields === flag.fields) ? {} : {"flags.wildpath.area.fields": fields}),
      ...((size === flag.size) ? {} : {shapes: gridShapes(areaFields(resized, scene), scene)})}, {wildpath: {areaMove: true}});
    const live = region.flags?.wildpath?.area ?? resized;
    await rehome(region, before, live);
    if ( fields !== flag.fields ) {
      if ( live.persistence.walls === "open" ) await syncOpenedWalls(region);
      await layMargin(region);
    }
    return live;
  }

  /**
   * `gained` ticks of its clock's `drift`: a placed area moves `distance` feet a tick in a straight line from its caster's
   * center through its own (Cloudkill rolling away), snapped to fields, passing walls as a cloud does; with its caster on its
   * center, or gone, it stays. With `carries` (Tsunami: "along with any creatures in it") each creature it covered on its
   * caster's plane first moves by the same displacement as forced movement, the farthest along it first so that none blocks
   * another, and no step of it enters, leaves or moves in this area (carrying); a wall, a creature or the Scene's edge that
   * stops one leaves it behind. Then the area moves (relocate): each creature it now covers that it did not before is
   * entered, and each it covered before and no longer does (one stopped, one it drifted off) loses what it held only while
   * in it. Another wall's section Tokens are objects, never carried. Its flag as it stands after.
   */
  async function driftArea(region: AreaRegion, flag: AreaFlag, gained: number) {
    const drift = flag.persistence.clock?.drift;
    const scene = region.parent;
    const caster = scene?.tokens.get(flag.sourceTokenId ?? "") as (AreaToken & PushToken) | undefined;
    const center = scene ? areaFieldsCenter(flag.fields, scene) : null;
    if ( !drift || !scene || flag.attached || !caster || !center ) return flag;
    const from = caster.getCenterPoint();
    // shortcut: always straight away from its caster (Q150 (b) default: the GM drags the Region for Incendiary Cloud's "a
    // direction you choose"); upgrade with a chosen direction when one is wanted.
    const [dx, dy] = [center.x - from.x, center.y - from.y];
    const scale = lineFields(scene.grid, dx, dy);
    const steps = Math.floor((Number(drift.distance) * gained) / (Number(scene.grid.distance) || 5));
    if ( !scale || !(steps > 0) ) return flag;
    const adapter = createFoundryV14TacticalGridAdapter({scene});
    const fieldAt = (point: {x: number; y: number}) => adapter.pointToField(point) as {ok: boolean; field?: Field};
    const at = fieldAt(center);
    // From the center of the field its center is in, not its own (an even-width area's is a vertex, which snaps one way), so
    // casters mirrored either side of its line drift it alike.
    const start = at.field ? toCenter(at.field, {scene, grid: scene.grid}).point : null;
    const to = start ? fieldAt({x: start.x + ((dx / scale) * steps), y: start.y + ((dy / scale) * steps)}) : null;
    const finish = to?.field ? toCenter(to.field, {scene, grid: scene.grid}).point : null;
    if ( !at.field || !to?.field || !start || !finish ) return flag;
    const offset = Object.fromEntries(Object.keys(to.field).map(key => [key, Number(to.field![key]) - Number(at.field![key])]));
    const fields = flag.fields.map(field => offsetGridField(field, offset, flag.topology) as Field);
    const before = new Set(coveredTokens(flag, scene).map(token => token.id));
    if ( drift.carries ) {
      const shift = {x: finish.x - start.x, y: finish.y - start.y};
      const along = (token: PushToken) => (token.getCenterPoint().x * shift.x) + (token.getCenterPoint().y * shift.y);
      const carried = ([...scene.tokens] as Array<AreaToken & PushToken>).filter(token => before.has(token.id) && !removedMarker(token)
        && !token.flags?.wildpath?.section && (planeOf(token.actor) === planeOf(caster.actor)));
      for ( const token of carried.sort((a, b) => along(b) - along(a)) ) {
        const until = {x: token.x + shift.x, y: token.y + shift.y};
        const aim = token.getCenterPoint(until);
        carrying.set(token.id, region.id);
        try {
          // One field an update: on a Scene with a crossing area Foundry commits a longer move one checkpoint at a time, the
          // rest after its update returns (prepareFoundryReactionCheckpoints), past this guard and the front-first order.
          for ( let step = 0; step < steps; step++ ) {
            const next = forcedDestination(token, aim, 1, {toward: true, until, blocked: forcedStepBlocker(scene as never, token)});
            if ( !next ) break;
            await token.update({...next}, {wildpath: {movementKind: "forced"}});
          }
        } finally {
          carrying.delete(token.id);
        }
      }
    }
    await relocate(region, fields, {before});
    return region.flags?.wildpath?.area ?? {...flag, fields};
  }

  /** An area's count carried on from here, in an update no GM drag is read from (onRegionUpdated). */
  const recount = (region: AreaRegion, {createdAt, lasted}: LastingClock) =>
    region.update({"flags.wildpath.area.createdAt": createdAt, "flags.wildpath.area.lasted": lasted}, {wildpath: {areaMove: true}});

  /**
   * At a turn of `combat` on its Scene, an area it takes up is counted by it from here on (joinedClock). Its flag as it stands.
   */
  async function joinFight(region: AreaRegion, flag: AreaFlag, combat: Combat | null | undefined) {
    const joined = runsOut(flag) ? joinedClock(flag, combat, combatOf(region.parent?.tokens.get(flag.sourceTokenId ?? ""), game), game) : null;
    if ( !joined ) return flag;
    await recount(region, joined);
    return region.flags?.wildpath?.area ?? flag;
  }

  /**
   * An area's whole duration has passed: it is gone, or, `permanent` (Wall of Stone, whose caster's Concentration never broke or
   * it would have ended by now), it stays for good, no Concentration nor Dispel Magic ending it.
   */
  async function runOut(region: AreaRegion) {
    const area = region.flags?.wildpath?.area;
    if ( !area?.persistence.permanent ) return region.delete();
    const marker = area.concentrationEffect ? await fromUuid?.(area.concentrationEffect) as Effect | null : null;
    await region.update({"flags.wildpath.area.persistence.duration": null, "flags.wildpath.area.persistence.concentration": false,
      "flags.wildpath.area.castLevel": null, "flags.wildpath.area.concentrationEffect": null}, {wildpath: {areaMove: true}});
    return marker?.delete();
  }

  /**
   * World time moved on by `seconds` to `now` (the updateWorldTime hook's), on the active GM, one change after another, on
   * every Scene. An area whose duration is up ends as at a turn's start (onTurn). Of the others, each whose clock ticks every
   * minute or longer (`every`), or ends it (`ends`: a fuse, "until the end of your next turn"), and whose caster is in no
   * started combat counts it, at most MAX_INTERVAL_RUNS ticks a change or as many as end it (the rest is dropped, as for a
   * `time.elapsed` Trigger). Any other round clock never ticks on world time; in combat a clock counts its caster's turns
   * (tickClock). An area made before `lasted`, or time set back: clockAfter.
   */
  function onWorldTime(seconds: number, now=worldTimeOf(game)) {
    if ( !isActiveGM() || !seconds ) return Promise.resolve();
    return eachArea(async (region, read) => {
      const clock = runsOut(read) ? clockAfter(read, seconds, now) : null;
      if ( clock ) await recount(region, clock);
      const flag = region.flags?.wildpath?.area ?? read;
      if ( areaExpired(flag, countingFight(flag, game), now) ) await runOut(region);
      else if ( seconds > 0 ) await passClock(region, flag, seconds);
    });
  }

  let worldTimeQueue: Promise<unknown> = Promise.resolve();
  /** `run` on every Scene's lasting areas, one after another, after what world time still has to do; it resolves once all of that is done. */
  function eachArea(run: (region: AreaRegion, flag: AreaFlag) => Promise<unknown>) {
    worldTimeQueue = worldTimeQueue.then(async () => {
      for ( const scene of game.scenes ?? [] ) {
        for ( const {region, flag} of sceneAreas(scene) ) {
          // Gone meanwhile: another area's end took it along (a parent's child). One deleted while it is counted (its deletion
          // was still on its way) takes no other area with it.
          if ( ![...(scene.regions ?? [])].includes(region) ) continue;
          try {
            await run(region, flag);
          } catch (error) {
            logger.warn("Wild Path | A lasting area failed as world time moved on", error);
          }
        }
      }
    });
    return worldTimeQueue;
  }

  /** World time an area's clock counts (onWorldTime). */
  async function passClock(region: AreaRegion, flag: AreaFlag, seconds: number) {
    const clock = flag.persistence.clock;
    if ( !clock || flag.pending || ((tickSeconds(clock) < 60) && !clock.ends) ) return;
    if ( combatOf(region.parent?.tokens.get(flag.sourceTokenId ?? ""), game)?.started ) return;
    await advanceClock(region, flag, Math.min(seconds, Math.max(MAX_INTERVAL_RUNS, clock.ends ?? 0) * tickSeconds(clock)), flag.clock?.last ?? null);
  }

  /**
   * A combat ended (the deleteCombat hook), on the active GM: each area whose rounds it counted keeps the time it has lasted
   * and goes on by world time, or in the next fight that reaches it (joinFight).
   * shortcut: V14 clears an ended combat's turn, so a round not full by the first turn is dropped; upgrade by reading it before.
   */
  function onCombatEnded(combat: Combat) {
    if ( !isActiveGM() ) return Promise.resolve();
    const now = worldTimeOf(game);
    return eachArea(async (region, flag) => {
      if ( !runsOut(flag) || (flag.createdAt?.combatId !== combat.id) ) return;
      await recount(region, carriedClock(flag, combat, null, now));
    });
  }

  /**
   * A combatant's turn starts or ends: every area it stands in answers that event, once per turn counted in that turn,
   * and then every area it is the caster of answers with its `turnOf: "source"` triggers (runSourceTriggers).
   * Foundry runs `_onEndTurn` after the Combat has advanced, so the ended turn is its `context`'s ({round, turn}).
   */
  async function onTurn(event: string, {combatant, context=null}: {combatant: {id?: string; token?: AreaToken | null; combat?: Combat | null} | null;
    context?: {round: number; turn: number | null} | null}) {
    const token = combatant?.token ?? null;
    if ( !token?.parent?.regions ) return [];
    const combat = combatant?.combat;
    const key = (combat && (context?.round != null)) ? turnKey({id: combat.id, round: context.round, turn: context.turn, combatant})
      : turnKey(combat ?? game.combat);
    const applied = [];
    const closing: AreaRegion[] = [];
    for ( const {region, flag: stored} of sceneAreas(token.parent) ) {
      // Gone meanwhile: an earlier area here broke the concentration that held it.
      if ( ![...(token.parent.regions ?? [])].includes(region) ) continue;
      // One deleted while it answers (its deletion was still on its way) takes no other area with it.
      try {
        const read = (event === AREA_EVENTS.TURN_STARTED) ? await joinFight(region, stored, combat) : stored;
        // An area whose rounds have run out is gone before anyone starts a turn in it.
        // The turn's own combat, not the one the GM's tracker shows.
        if ( (event === AREA_EVENTS.TURN_STARTED) && areaExpired(read, combat, worldTimeOf(game)) ) {
          await runOut(region);
          continue;
        }
        // Its caster's turn moves its clock on first, so this turn's triggers see the new age (and size); a tick may end it.
        const flag = (read.sourceTokenId === token.id) ? await tickClock(region, read, event, key, closing) : read;
        if ( flag && areaCovers(flag, token) ) applied.push(...await apply(region, flag, token, event, {key}));
      } catch (error) {
        logger.warn(`Wild Path | A lasting area failed on ${event}`, error);
      }
    }
    applied.push(...await runSourceTriggers(event, token, key));
    // One lasting to the end of this turn, unless what it did has ended it already (its budget, its concentration).
    for ( const region of closing ) if ( [...(token.parent.regions ?? [])].includes(region) ) await end(region);
    return applied;
  }

  /**
   * Areas a Token enters by stepping from `previous` to `position` (covered after, not before), or with
   * `area.exited` leaves (covered before, not after). Only areas that answer that event count.
   * A Token removed from the scene (removedMarker) enters nothing, but still leaves; one a drifting area carries neither
   * enters nor leaves it (carrying).
   */
  function crossed(token: AreaToken, {previous, position}: {previous: Data; position: Data}, event: string) {
    if ( (event !== AREA_EVENTS.EXITED) && removedMarker(token) ) return [];
    const [inside, outside] = event === AREA_EVENTS.EXITED ? [previous, position] : [position, previous];
    const areas = sceneAreas(token.parent).filter(({region, flag}) => (carrying.get(token.id) !== region.id) && answers(flag, event)
      && areaCovers(flag, token, {position: inside}) && !areaCovers(flag, token, {position: outside}));
    // From one surface into another of its kind, or into two at once, is entering it once (sameSurfaces).
    return (event !== AREA_EVENTS.ENTERED) ? areas : areas.filter(({region, flag}, index) => {
      const same = sameSurfaces(region, flag);
      return !same.some(other => areaCovers(other.flag, token, {position: outside}) || areas.slice(0, index).some(area => area.region.id === other.region.id));
    });
  }
  const entered = (token: AreaToken, step: {previous: Data; position: Data}) => crossed(token, step, AREA_EVENTS.ENTERED);
  const exited = (token: AreaToken, step: {previous: Data; position: Data}) => crossed(token, step, AREA_EVENTS.EXITED);

  /**
   * Areas answering `area.moved` that a Token's step from `previous` to `position` moves it in, each with the feet moved
   * there: one grid distance for each space of the step that ends in the area, so a step in from outside counts only
   * its part inside and a step out counts nothing. Distance as movement measures it (any step to an adjacent space is
   * one grid distance, diagonals too), straight up or down as well; Difficult Terrain's extra cost is not distance moved. A Token removed from the
   * scene (removedMarker) moves in none, nor one in the drifting area carrying it (carrying).
   */
  function moved(token: AreaToken, {previous, position}: {previous: Data; position: Data}) {
    if ( removedMarker(token) ) return [];
    const scene = token.parent;
    // An area its Token carries goes with it: the Token moves in it no more than out of it (includesAnchor).
    const areas = sceneAreas(scene).filter(({region, flag}) => answers(flag, AREA_EVENTS.MOVED) && (carrying.get(token.id) !== region.id)
      && !(flag.attached && (anchorOf(flag) === token.id)));
    if ( !areas.length ) return [];
    const adapter = createFoundryV14TacticalGridAdapter({scene});
    const anchor = (at: Data) => adapter.tokenToFootprint(token, {position: at}) as {ok: boolean; anchor?: Field; topology?: string};
    const [from, to] = [anchor(previous), anchor(position)];
    const climbed = Math.ceil(Math.abs((Number(position.elevation) || 0) - (Number(previous.elevation) || 0)) / scene.grid.distance);
    const spaces = (from.ok && to.ok && from.anchor && to.anchor) ? Math.max(distanceOf(from.anchor, to.anchor, to.topology), climbed) : 0;
    // shortcut: a step of several spaces is cut into equal parts along a straight line; a checkpointed drag moves one
    // space a step (one resolution and card per space), so this, and the one-roll merge, only matter for a step
    // Foundry did not split.
    const along = Array.from({length: spaces}, (_, index) => ({...position, ...Object.fromEntries(["x", "y", "elevation"]
      .filter(key => Number.isFinite(Number(position[key])) && Number.isFinite(Number(previous[key])))
      .map(key => [key, Number(previous[key]) + ((Number(position[key]) - Number(previous[key])) * (index + 1) / spaces)]))}));
    return areas.map(({region, flag}) => ({region, flag,
      feet: along.filter(at => areaCovers(flag, token, {position: at})).length * scene.grid.distance}))
      .filter(entry => entry.feet > 0);
  }

  /**
   * Creatures an aura newly covers as its caster steps from `previous` to `position` (the aura enters them),
   * and creatures it stops covering (they exit it), each with that event. While either the caster or a creature is
   * removed from the scene (removedMarker), the aura enters nothing of it, but still exits.
   */
  function swept(owner: AreaToken, {previous, position}: {previous: Data; position: Data}) {
    const scene = owner.parent;
    return sceneAreas(scene).filter(({flag}) => flag.attached && (anchorOf(flag) === owner.id))
      .flatMap(({region, flag}) => {
        const before = areaFields(flag, scene, {position: previous});
        const after = areaFields(flag, scene, {position});
        return [AREA_EVENTS.ENTERED, AREA_EVENTS.EXITED].filter(event => answers(flag, event)).map(event => {
          const [inside, outside] = event === AREA_EVENTS.EXITED ? [before, after] : [after, before];
          const entering = event !== AREA_EVENTS.EXITED;
          const tokens = (entering && removedMarker(owner)) ? [] : [...scene.tokens].filter(token => (token.id !== owner.id)
            && !(entering && removedMarker(token))
            && areaCovers(flag, token, {fields: inside}) && !areaCovers(flag, token, {fields: outside}));
          return {region, flag, tokens, event};
        });
      }).filter(entry => entry.tokens.length);
  }

  /**
   * A creature that rams (`occupancy.ram`: a Flaming Sphere its Roll moves) ended a voluntary move in other creatures'
   * spaces (foundry-v14-occupancy lets it end in the first it enters): it moves no more this turn (its movement spent), and
   * each area it carries answers `area.rammed` for each of them (the sphere's save, at its caster's DC and slot). Runs once,
   * on the active GM, on `movement.completed`. That event comes before the move is paid for, and the payment writes what it
   * worked out before: its movement is spent once the move has `settled`.
   */
  async function rammed(event: {type?: string; data?: {movementKind?: string; tokenRef?: string; origin?: {footprint?: Data};
    actualDestination?: {footprint?: Data}}} | null,
    {settled}: {settled?: () => Promise<unknown>}={}) {
    const data = event?.data;
    if ( (event?.type !== AUTOMATION_EVENT_TYPES.MOVEMENT_COMPLETED) || (data?.movementKind !== "voluntary") || !isActiveGM() ) return [];
    const ref = parseEntityRef(data.tokenRef) as {ok: boolean; scope?: unknown; id?: unknown};
    const scene = ref.ok ? game.scenes?.get(String(ref.scope)) : undefined;
    const mover = scene?.tokens.get(String(ref.id)) as (AreaToken & {actor: Actor & RamActor | null}) | undefined;
    if ( !scene || !mover?.actor || !((Number(mover.actor.getStatistic?.(["occupancy.ram"])?.totalModifier) || 0) > 0) ) return [];
    // Only those it entered: a creature it was already in when it set out was rammed then.
    const origin = data.origin?.footprint;
    const before = new Set(origin ? sharingSpace(mover as never, origin as never).map(token => token.id) : []);
    // Where the move ended is the event's to say: the Token document can still read its last checkpoint's square here.
    const struck = (sharingSpace(mover as never, data.actualDestination?.footprint as never) as unknown as AreaToken[])
      .filter(token => !before.has(token.id));
    if ( !struck.length ) return [];
    await settled?.();
    const movement = mover.actor.system?.resources?.movement;
    if ( movement && (Number(movement.spent) < Number(movement.max)) ) {
      await mover.actor.update?.({"system.resources.movement.spent": movement.max});
    }
    const applied = [];
    for ( const {region, flag} of sceneAreas(scene).filter(({flag}) => flag.attached && (anchorOf(flag) === mover.id)
      && answers(flag, AREA_EVENTS.RAMMED)) ) {
      for ( const token of struck ) applied.push(...await apply(region, flag, token, AREA_EVENTS.RAMMED));
    }
    return applied;
  }

  /**
   * Whether any lasting area on the Scene answers entering, leaving or moving in it, or ends when pressed (pressedAreas);
   * moves there are then checkpointed per step.
   */
  function hasCrossingAreas(scene: AreaScene) {
    return sceneAreas(scene).some(({flag}) => (flag.attached && (flag.persistence?.bars?.pressed === "ends"))
      || [AREA_EVENTS.ENTERED, AREA_EVENTS.EXITED, AREA_EVENTS.MOVED].some(event => answers(flag, event)));
  }

  /**
   * Its anchor's committed step pressed an area's edge across a creature it bars (pressedAreas): it ends, and the GM is told
   * (its moving Player through the movement result: multiplayer-movement-authority's pressedAreas).
   */
  async function press(region: AreaRegion) {
    const flag = region.flags?.wildpath?.area;
    if ( !flag ) return;
    await end(region);
    gmNotice("WILDPATH.NOTICE.AreaPressed", {name: flag.label}, undefined, {game, logger});
  }

  /**
   * A placed lasting area now covers `fields` (moved by its caster's Action, or dragged by the GM). They become its
   * fields, and each creature newly inside it is entered ("when the Cylinder moves into its space"), once per turn.
   * Its triggers, cast level included, go with it. `floor`: how high it lies now, when its caster moved it; else as it did
   * (a GM's drag, a drift or a resize goes along its floor).
   */
  async function relocate(region: AreaRegion, fields: Field[], {drawn=false, before=null, direction=null, floor=null}: {drawn?: boolean;
    before?: Set<string> | null; direction?: Field | null; floor?: AreaFlag["floor"]}={}) {
    const flag = region.flags?.wildpath?.area;
    const scene = region.parent;
    if ( !flag || flag.attached || !scene ) return [];
    // `before`: whom it covered before its creatures moved along with it (driftArea), else whom it covers now.
    before ??= new Set(coveredTokens(flag, scene).map(token => token.id));
    // Moved by its caster on another Level, its heights go along to that Level's floor.
    const from = flag.floor?.level ?? [...(region.levels ?? [])][0] ?? null;
    const bottom = (level: unknown) => Number(scene.levels?.get(String(level))?.elevation?.bottom) || 0;
    const rise = (floor?.level && from && (floor.level !== from)) ? bottom(floor.level) - bottom(from) : null;
    const raised = (height: number | null) => (height === null) ? null : height + (rise ?? 0);
    const band = {bottom: raised(flag.band.bottom), top: raised(flag.band.top)};
    await region.update({...(drawn ? {} : {shapes: gridShapes(fields, scene)}), "flags.wildpath.area.fields": fields,
      ...(direction ? {"flags.wildpath.area.direction": direction} : {}),
      ...(floor ? {"flags.wildpath.area.floor": floor} : {}),
      ...((rise === null) ? {} : {"flags.wildpath.area.band": band, elevation: {...band}, levels: [floor!.level]})}, {wildpath: {areaMove: true}});
    if ( flag.persistence.walls === "open" ) await syncOpenedWalls(region);
    const states = await rehome(region, before, {...flag, fields, band, ...(floor ? {floor} : {})});
    await layMargin(region, states);
    await endBeyond(scene);
    return states;
  }

  /**
   * An area now covering what `flag` covers (moved, or resized by its clock): each creature newly inside (not among
   * `before`, the ids it covered) is entered, once per turn, unless removed from the scene (removedMarker, as a move into
   * it); a creature it no longer covers loses what it held only while in it. The entering states.
   */
  async function rehome(region: AreaRegion, before: Set<string>, flag: AreaFlag) {
    const applied: unknown[] = [];
    const scene = region.parent;
    if ( !scene ) return applied;
    const tokens = [...scene.tokens];
    for ( const token of coveredTokens(flag, scene, tokens).filter(token => !before.has(token.id) && !removedMarker(token)) ) {
      if ( answers(flag, AREA_EVENTS.ENTERED) ) applied.push(...await apply(region, flag, token, AREA_EVENTS.ENTERED));
    }
    if ( releases(flag) ) {
      // Read again: an entering Action may have moved a creature, or the Token an emanation surrounds.
      const covered = new Set(coveredTokens(flag, scene, tokens));
      for ( const token of tokens.filter(token => before.has(token.id) && !covered.has(token)) ) await release(region, token);
    }
    return applied;
  }

  /**
   * An area around a Token is left where it is now (`moveArea.detach`: an Eversmoking Bottle closed), growing no more, for
   * `duration` from now, or as long as it would have lasted. The creature it surrounded is in it from here on.
   */
  async function detach(region: AreaRegion, flag: AreaFlag, duration: {unit: string; value: number} | null) {
    const scene = region.parent;
    if ( !scene ) return [];
    const before = new Set(coveredTokens(flag, scene).map(token => token.id));
    const combat = combatOf(scene.tokens.get(flag.sourceTokenId ?? ""), game) ?? game.combat ?? null;
    const {fields, floor, shape, band} = standingFrom(flag, scene);
    await region.update({"flags.wildpath.area.fields": fields, "flags.wildpath.area.band": band, elevation: {...band}, "flags.wildpath.area.floor": floor, "flags.wildpath.area.shape": shape,
      "flags.wildpath.area.attached": false, "flags.wildpath.area.anchorTokenId": null, "flags.wildpath.area.persistence.clock": null,
      ...(duration ? {"flags.wildpath.area.persistence.duration": duration, "flags.wildpath.area.createdAt": combat?.round ? combatStart(combat) : null,
        "flags.wildpath.area.lasted": {at: worldTimeOf(game), seconds: 0}} : {}),
      // Seen by everyone, as a placed area is: it no longer goes hidden with its creature (ownAreas, and
      // Foundry itself, which marks the Region of a hidden Token `hidden` and leaves it so).
      "attachment.token": null, hidden: false, visibility: regionVisibility(null), shapes: gridShapes(fields, scene)}, {wildpath: {areaMove: true}});
    return rehome(region, before, {...flag, fields, floor, shape, band, attached: false, anchorTokenId: null});
  }

  /**
   * After an Action that moves its caster's lasting area (`options.areaMove`: its Region and new fields), or each of several
   * in turn (a list, `moveArea.each`); one an earlier move sprang out is gone and passed by.
   */
  async function move({options}: {options?: {areaMove?: AreaMove | AreaMove[]}}) {
    const moves = [options?.areaMove ?? []].flat();
    if ( !moves.length || !isActiveGM() ) return [];
    const states: unknown[] = [];
    for ( const moving of moves ) {
      const region = [...(game.scenes?.get(moving.sceneId)?.regions ?? [])].find(entry => entry.id === moving.regionId);
      if ( !region ) continue;
      const flag = region.flags?.wildpath?.area;
      const caster = region.parent?.tokens.get(flag?.sourceTokenId ?? "");
      if ( moving.detach ) {
        if ( flag?.attached ) states.push(...await detach(region, flag, moving.detach.duration ?? null));
        continue;
      }
      const direction = moving.direction ?? null;
      states.push(...await relocate(region, moving.fields, {direction,
        floor: caster ? placedFloor(caster, {fields: moving.fields, aim: direction}) : null}));
    }
    return states;
  }

  /**
   * The GM dragged a lasting area's Region: its fields follow the cells now drawn. A blocking area (`persistence.blocks`),
   * or a margin, which goes with its area (layMargin), is drawn back where it was instead, so its walls never drift from its fields, and the GM is told.
   */
  async function onRegionUpdated(region: AreaRegion, changed: Data, operation: {wildpath?: {areaMove?: boolean}} = {}) {
    if ( !isActiveGM() || operation?.wildpath?.areaMove || !changed?.shapes || !region.parent ) return [];
    const flag = region.flags?.wildpath?.area;
    if ( flag && (flag.persistence.blocks || flag.margin) ) {
      await region.update({shapes: gridShapes(flag.fields, region.parent)}, {wildpath: {areaMove: true}});
      gmNotice("WILDPATH.NOTICE.AreaFixed", {name: flag.label}, undefined, {game, logger});
      return [];
    }
    const offsets = region.shapes?.find(shape => shape.type === "grid")?.offsets ?? [];
    const fields = offsets.map(offset => (foundryOffsetToGridField as (offset: Data, options: Data) => {ok: boolean; field?: Field})(offset,
      {scene: region.parent}).field).filter((field): field is Field => !!field);
    return fields.length ? relocate(region, fields, {drawn: true}) : [];
  }

  return {create, carry, paint, unpaint, end, endOwn, endWithSource, endWithItem, reach, apply, onTurn, entered, exited, moved, swept, pressed: pressedAreas, press, rammed,
    hasCrossingAreas, onEffectDeleted,
    onRegionDeleted, onTokenDeleted, onTokenMoved, move, onRegionUpdated, rollOpenings, openOpenings, onWorldTime, onCombatEnded, ownAreas, endBeyond};
}
