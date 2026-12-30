import {gmNotice} from "./gm-notice.mjs";
import {packItemFor} from "./pack-refresh.mjs";
import {formOverrides} from "./transformations.mjs";

/**
 * World migrations: each runs once, in order, on the active GM's client at `ready`, and the world setting
 * `wildpath.migrationVersion` records the last one done. A failed one stops the run (the GM is told), and runs again at
 * the next start. Each migration takes `game` and changes what it finds; one finding nothing changes nothing.
 * One that reads converted content and only adds (`rerun`: migration 5, feature shapes) also runs again whenever that
 * content changes: the system's and the converted books' `flags.wildpath.contentStamp`, against the world setting
 * `wildpath.contentStamp`. So a world started before its packs were reconverted still gets their shapes later.
 */

/** Pools the system keeps itself (spell slots, Hit Dice, Mystic Arcanum, Heroic Inspiration): never stale. */
const SYSTEM_POOL = /^(?:spell-slot\.|hit-die\.|mystic-arcanum\.)|^heroic-inspiration$/;

/**
 * The ids of `pools` (stored source) nothing names any more: not a system pool, no base or bonus of its own, and no
 * Item or effect in `documents` (stored sources, on or off) grants, modifies or spends it. An Item granting it was
 * deleted; while that Item is only off (an unequipped wand) it still names it, and the pool keeps its value.
 * @param {Array<{id: string, base?: number, bonus?: number}>} pools
 * @param {object[]} documents
 * @returns {string[]}
 */
export function stalePoolIds(pools=[], documents=[]) {
  // Where an Item came from (its `source.identifier`: a Lamp's "lamp") is no use of a pool of that name.
  const used = (key, value) => (((key === "source") && value?.identifier) ? undefined : value);
  // A grant's `{item}` is its Item's id (Magic Initiate's per-copy pool), so its pool is that document's.
  const texts = documents.map(document => JSON.stringify(document ?? {}, used).replaceAll("{item}", String(document?._id ?? document?.id ?? "")));
  return pools.filter(pool => !SYSTEM_POOL.test(pool.id) && !pool.base && !pool.bonus
    && !texts.some(text => text.includes(`"${pool.id}"`) || text.includes(`pools.${pool.id}.`))).map(pool => pool.id);
}

/**
 * An NPC's Challenge Rating as converted (`flags.wildpath.source.challenge`), when its stored `threat` lost the fraction
 * (converted before Challenge Rating kept fractions: 1/4 stored as 0); else null.
 * @param {{type?: string, system?: {details?: {threat?: number}}, flags?: object}} source
 * @returns {number|null}
 */
export function threatFix(source) {
  const challenge = Number(source?.flags?.wildpath?.source?.challenge);
  // A lost fraction was stored as 0; any other threat is a rating the GM set, kept as it is.
  if ( (source?.type !== "npc") || !Number.isFinite(challenge) || !(challenge < 1) || (Number(source.system?.details?.threat ?? 0) !== 0) ) return null;
  return source.system?.details?.threat === challenge ? null : challenge;
}

/**
 * The Fortitude modifier a character's Hit Point base counts for each level (`perLevelFortitude`), for one built by
 * level-up before the base recorded it (it has class records): its stored Fortitude's, as it most likely was. Else null.
 * @param {{type?: string, system?: {classes?: unknown[], abilities?: {fortitude?: {value?: number}},
 *   resources?: {health?: {perLevelFortitude?: number|null}}}}} source
 * @returns {number|null}
 */
export function fortitudeFix(source) {
  const system = source?.system;
  if ( (source?.type !== "character") || !system?.classes?.length || Number.isInteger(system.resources?.health?.perLevelFortitude) ) return null;
  return Math.floor(((Number(system.abilities?.fortitude?.value) || 10) - 10) / 2);
}

/**
 * The creature type an NPC converted before creatures carried one takes from the compendium creature it came from: by
 * its converted source's id, the compendium entry Foundry recorded, its own id, or else its name when exactly one
 * compendium creature has it (`types` holds them by id and by `name:<name>`, a shared name as null). Null when it has one.
 * @param {{type?: string, _id?: string, name?: string, system?: {details?: {type?: string}}, flags?: object,
 *   _stats?: {compendiumSource?: string|null}}} source
 * @param {Map<string, {type?: string, subtype?: string}|null>} types
 */
export function creatureTypeFix(source, types) {
  if ( (source?.type !== "npc") || source.system?.details?.type ) return null;
  const found = compendiumDetails(source, types);
  return found?.type ? {"system.details.type": found.type, "system.details.subtype": found.subtype ?? ""} : null;
}

/** The `details` in `known` (`knownDetails`) of the compendium creature `source` came from. */
function compendiumDetails(source, known) {
  const ids = [source.flags?.wildpath?.source?.id, String(source._stats?.compendiumSource ?? "").split(".").pop(), source._id];
  return ids.map(id => (id ? known.get(id) : null)).find(Boolean) ?? known.get(`name:${source.name}`);
}

/**
 * The spellcasting ability an NPC converted before creatures carried one takes from the compendium creature it came from,
 * found as for `creatureTypeFix` among the creatures that name one (`casters`). Null when it has one.
 * @param {{type?: string, _id?: string, name?: string, system?: {details?: {spellcastingAbility?: string}}, flags?: object,
 *   _stats?: {compendiumSource?: string|null}}} source
 * @param {Map<string, {spellcastingAbility?: string}|null>} casters
 */
export function spellcastingAbilityFix(source, casters) {
  if ( (source?.type !== "npc") || source.system?.details?.spellcastingAbility ) return null;
  const ability = compendiumDetails(source, casters)?.spellcastingAbility;
  return ability ? {"system.details.spellcastingAbility": ability} : null;
}

/**
 * Whether a rule is one of the shapes a feature used to have as engine code keyed on its identifier (2026-10-31): a
 * `half-on-success` or `ignore-resistance` RollOutcome, a `shared-healing` Trigger, or a rule naming a recorded choice
 * (`{training:<kind>}`); and a `cover.ignored` Modifier (an Action's own: Sacred Flame's save, 2026-11-20). Named by shape,
 * never by feature.
 */
const generalizedShape = rule => ((rule?.type === "RollOutcome") && ["half-on-success", "ignore-resistance"].includes(rule.data?.outcome))
  || ((rule?.type === "Trigger") && (rule.data?.kind === "shared-healing"))
  || ((rule?.type === "Modifier") && (rule.data?.domains ?? []).includes("cover.ignored"))
  || JSON.stringify(rule?.data ?? null).includes("{training:");

/**
 * What an Item (stored source) takes from its compendium copy (`packSource`) of those shapes: the pack's rules of them
 * whose id it lacks, appended, and the pack's `flags.wildpath.spellChoice` and `testOffer` when it has none of each (an
 * offer taken also bringing the pack's rules that give a status its `whileStatus` needs).
 * Additive only: nothing it has is replaced. Null when it needs nothing.
 * @param {object} source
 * @param {object|null} packSource
 * @returns {object|null}
 */
export function featureShapeFix(source, packSource) {
  if ( !source || !packSource || (source.type !== packSource.type) ) return null;
  const rules = source.system?.ruleElements ?? [];
  const ids = new Set(rules.map(rule => rule?.id));
  const flag = key => (source.flags?.wildpath?.[key] ? null : (packSource.flags?.wildpath?.[key] ?? null));
  const choice = flag("spellChoice");
  const offer = flag("testOffer");
  // An offer it takes brings the pack's rules giving a status its `whileStatus` needs (Cosmic Omen's Long Rest roll keeps
  // Weal or Woe), or its gate could never open.
  const needs = [offer?.whileStatus].flatMap(status => (((typeof status === "object") && status) ? Object.values(status) : [status]))
    .filter(Boolean).map(status => `"slug":${JSON.stringify(status)}`);
  const missing = (packSource.system?.ruleElements ?? []).filter(rule => !ids.has(rule?.id)
    && (generalizedShape(rule) || needs.some(slug => JSON.stringify(rule).includes(slug))));
  if ( !missing.length && !choice && !offer ) return null;
  return {...(missing.length ? {"system.ruleElements": structuredClone([...rules, ...missing])} : {}),
    ...(choice ? {"flags.wildpath.spellChoice": structuredClone(choice)} : {}),
    ...(offer ? {"flags.wildpath.testOffer": structuredClone(offer)} : {})};
}

/**
 * The fix an Actor being created (pack import, paste, JSON import) takes at once: the migrations decided by its own
 * source alone (1 and 3), so content older than the world's migrations is not stored stale. Null when it needs none.
 * shortcut: migrations 2, 4, 5, 6 and 7 are not applied on create (2 could drop a pool whose granting Item is added after the
 * Actor; 4 to 7 need compendium lookups on every creation); add them here if stale imports of those turn up.
 * @param {object} source
 * @returns {object|null}
 */
export function actorCreateFix(source) {
  const threat = threatFix(source);
  const fortitude = fortitudeFix(source);
  const fix = {...((threat !== null) ? {"system.details.threat": threat} : {}),
    ...((fortitude !== null) ? {"system.resources.health.perLevelFortitude": fortitude} : {})};
  return Object.keys(fix).length ? fix : null;
}

/** Every world Actor, then the unlinked Tokens' own Actors on every Scene (after their base, so they see its fix). */
export function* everyActor(game) {
  yield* game.actors ?? [];
  for ( const scene of game.scenes ?? [] ) {
    for ( const token of scene.tokens ?? [] ) if ( !token.actorLink && token.actor ) yield token.actor;
  }
}

/**
 * The documents of a world's own compendium packs a GM may write (`CompendiumCollection#locked` is false only for a
 * world pack, or one unlocked by hand). System and module packs are skipped even when unlocked: their next install
 * replaces them, and their content is migrated on import instead.
 * shortcut: unlinked Tokens inside world Scene packs are not reached; add Scene packs if one needs migrating.
 * @param {object} game
 * @param {"Actor"|"Item"} documentName
 */
export async function* worldPackDocuments(game, documentName) {
  for ( const pack of game.packs ?? [] ) {
    if ( (pack?.documentName !== documentName) || pack.locked || (pack.metadata?.packageType !== "world") ) continue;
    yield* await pack.getDocuments();
  }
}

/** `everyActor`, then the Actors of the world's own unlocked compendium packs. */
async function* migratableActors(game) {
  yield* everyActor(game);
  yield* worldPackDocuments(game, "Actor");
}

/** World Items, then the Items of the world's own unlocked compendium packs. */
async function* migratableItems(game) {
  yield* game.items ?? [];
  yield* worldPackDocuments(game, "Item");
}

async function migrateThreat(game) {
  for await ( const actor of migratableActors(game) ) {
    const threat = threatFix(actor.toObject(true));
    if ( threat !== null ) await actor.update({"system.details.threat": threat});
  }
}

async function recordFortitude(game) {
  for await ( const actor of migratableActors(game) ) {
    const fortitude = fortitudeFix(actor.toObject(true));
    if ( fortitude !== null ) await actor.update({"system.resources.health.perLevelFortitude": fortitude});
  }
}

/** The `details` of every compendium creature with a `key`, by id and by `name:<name>`: null where a name has several. */
async function knownDetails(game, key) {
  const known = new Map();
  for ( const pack of game.packs ?? [] ) {
    if ( pack.documentName !== "Actor" ) continue;
    for ( const entry of await pack.getIndex({fields: ["system.details.type", "system.details.subtype", "system.details.spellcastingAbility"]}) ) {
      if ( !entry.system?.details?.[key] ) continue;
      known.set(entry._id, entry.system.details);
      const name = `name:${entry.name}`;
      known.set(name, known.has(name) && (known.get(name)?.[key] !== entry.system.details[key]) ? null : entry.system.details);
    }
  }
  return known;
}

async function recordCreatureTypes(game) {
  const types = await knownDetails(game, "type");
  for await ( const actor of migratableActors(game) ) {
    const fix = creatureTypeFix(actor.toObject(true), types);
    if ( fix ) await actor.update(fix);
  }
}

async function recordSpellcastingAbilities(game) {
  const casters = await knownDetails(game, "spellcastingAbility");
  for await ( const actor of migratableActors(game) ) {
    const fix = spellcastingAbilityFix(actor.toObject(true), casters);
    if ( fix ) await actor.update(fix);
  }
}

/**
 * Store what the form of a transformation from before it was stored gave (`statistics`): a compendium form is not loaded when
 * the world is prepared, so its creature had its own scores, Armor Class and speed back after a reload. A form that can't
 * be found is left as it is.
 */
export async function recordFormStatistics(game, fromUuid=globalThis.fromUuid) {
  for await ( const actor of migratableActors(game) ) {
    for ( const effect of actor.effects ?? [] ) {
      const {formRef, takes, statistics} = effect.flags?.wildpath?.transformation ?? {};
      if ( statistics || !String(formRef ?? "").startsWith("Compendium.") ) continue;
      const form = await Promise.resolve().then(() => fromUuid(formRef)).catch(() => null);
      if ( form ) await effect.update({"flags.wildpath.transformation.statistics": formOverrides(form.toObject(true).system, takes)});
    }
  }
}

async function pruneStalePools(game) {
  for await ( const actor of migratableActors(game) ) await pruneActorPools(actor);
}

/** Remove `actor`'s stale pools (see `stalePoolIds`); used by the migration and when an Item or effect is deleted. */
export async function pruneActorPools(actor) {
  const pools = actor.toObject(true).system?.pools ?? [];
  // What the system itself grants (a weapon action's use) no document names.
  const granted = new Set((actor.getGrantedResources?.() ?? []).map(grant => grant.id));
  const stale = new Set(stalePoolIds(pools, [...(actor.items ?? []), ...(actor.effects ?? [])].map(document => document.toObject(true)))
    .filter(id => !granted.has(id)));
  if ( stale.size ) await actor.update({"system.pools": pools.filter(pool => !stale.has(pool.id))});
}

/**
 * Fill the generalized feature shapes in (`featureShapeFix`) from each Item's compendium copy: its own
 * `_stats.compendiumSource`, or else, on an Actor, the Item of the same converted source id on the Actor's compendium
 * copy (a summon's `flags.wildpath.summonSource`, which is all a summoned steed carries; or the Actor's own
 * `_stats.compendiumSource`); else the first WildPath pack Item with its converted source id (`flags.wildpath.source.id`:
 * one copied without its compendium link, the system's own packs before a book's). An Item with no copy found (homebrew, a
 * pack no longer installed) is left as it is.
 * @param {object} game
 * @param {(uuid: string) => Promise<object|null>} [fromUuid]
 */
export async function fillFeatureShapes(game, fromUuid=globalThis.fromUuid) {
  const copies = new Map();
  const copy = uuid => {
    if ( (typeof uuid !== "string") || !uuid.startsWith("Compendium.") ) return null;
    // A pack no longer installed (a book module turned off) gives nothing.
    if ( !copies.has(uuid) ) copies.set(uuid, Promise.resolve().then(() => fromUuid(uuid)).then(document => document?.toObject?.(true) ?? null,
      () => null));
    return copies.get(uuid);
  };
  const bySource = await packItemsBySourceId(game);
  const sourceCopy = id => ((id && bySource.has(id)) ? copy(bySource.get(id)) : null);
  for await ( const item of migratableItems(game) ) {
    const fix = featureShapeFix(item.toObject(true), (await copy(item._stats?.compendiumSource))
      ?? (await sourceCopy(item.flags?.wildpath?.source?.id)));
    if ( fix ) await item.update(fix);
  }
  for await ( const actor of migratableActors(game) ) {
    const packActor = await copy(actor.flags?.wildpath?.summonSource ?? actor._stats?.compendiumSource);
    const updates = [];
    for ( const item of actor.items ?? [] ) {
      const source = item.toObject(true);
      const id = source.flags?.wildpath?.source?.id;
      const packItem = (await copy(source._stats?.compendiumSource))
        ?? packItemFor(source, actor.items, packActor?.items) ?? (await sourceCopy(id)) ?? null;
      const fix = featureShapeFix(source, packItem);
      if ( fix ) updates.push({_id: item.id, ...fix});
    }
    if ( updates.length ) await actor.updateEmbeddedDocuments("Item", updates);
  }
}

/**
 * Each converted source id to the uuid of its first Item in a WildPath pack: the system's (`wildpath`) before a converted
 * book's (`wildpath-` modules), as the level-up dialog prefers the SRD's copy.
 * @param {object} game
 * @returns {Promise<Map<string, string>>}
 */
async function packItemsBySourceId(game) {
  const packs = [...(game.packs ?? [])].filter(pack => (pack?.documentName === "Item")
    && ((pack.metadata?.packageName === "wildpath") || String(pack.metadata?.packageName ?? "").startsWith("wildpath-")))
    .sort((a, b) => Number(b.metadata?.packageName === "wildpath") - Number(a.metadata?.packageName === "wildpath"));
  const found = new Map();
  for ( const pack of packs ) {
    for ( const entry of await pack.getIndex({fields: ["flags.wildpath.source.id"]}) ) {
      const id = entry?.flags?.wildpath?.source?.id;
      if ( id && !found.has(id) ) found.set(id, entry.uuid);
    }
  }
  return found;
}

/**
 * `ownership` without its stored -1 (INHERIT), which only an embedded document may have; null when it has none. On a
 * world document -1 is no access, so an entry goes only where what stands in for it gives none either, and else becomes
 * 0 (NONE): no one's access rises. `base`: the ownership an unlinked Token's own lies over.
 * @param {Record<string, number>|null|undefined} ownership
 * @param {Record<string, number>} [base]
 * @returns {Record<string, number>|null}
 */
export function ownershipFix(ownership, base={}) {
  const inherits = Object.keys(ownership ?? {}).filter(id => ownership[id] === -1);
  if ( !inherits.length ) return null;
  const kept = Object.fromEntries(Object.entries(ownership).filter(([id]) => !inherits.includes(id)));
  if ( inherits.includes("default") ) kept.default = 0;
  for ( const id of inherits ) if ( (base[id] ?? kept.default ?? base.default ?? 0) > 0 ) kept[id] = 0;
  return kept;
}

/**
 * Take the -1 an ended control stored until 2026-12-28 out of the world's documents and unlinked Tokens' own creatures. Not
 * out of embedded documents (a journal's pages), where it is Foundry's own default.
 */
export async function removeInheritedOwnership(game, replace=value => globalThis.foundry.data.operators.ForcedReplacement.create(value)) {
  // Whole: V14 deletes no single key of it.
  const fix = async (document, stored, base) => {
    const ownership = ownershipFix(stored, base);
    if ( ownership ) await document.update({ownership: replace(ownership)});
  };
  for ( const collection of game.collections?.values() ?? [] ) for ( const document of collection ) await fix(document, document.ownership);
  for ( const scene of game.scenes ?? [] ) for ( const token of scene.tokens ?? [] ) {
    if ( !token.actorLink && token.actor ) await fix(token.actor, token.delta?.ownership, token.baseActor?.ownership);
  }
}

/** The migrations, oldest first. A new one takes the next version. */
export const MIGRATIONS = Object.freeze([
  {version: 1, name: "WILDPATH.MIGRATION.Threat", run: migrateThreat},
  {version: 2, name: "WILDPATH.MIGRATION.StalePools", run: pruneStalePools},
  {version: 3, name: "WILDPATH.MIGRATION.Fortitude", run: recordFortitude},
  {version: 4, name: "WILDPATH.MIGRATION.CreatureTypes", run: recordCreatureTypes},
  // Revision 2: an Item copied without its compendium link is found by its source id. Revision 3: a feature's test
  // offer (Indomitable's reroll, Tactical Mind's die: once engine code keyed on the fighter class). Revision 4: a
  // `cover.ignored` Modifier (Sacred Flame's own), so a copy already on a creature stops giving its target cover.
  {version: 5, name: "WILDPATH.MIGRATION.FeatureShapes", run: game => fillFeatureShapes(game), rerun: true, revision: 4},
  {version: 6, name: "WILDPATH.MIGRATION.SpellcastingAbilities", run: recordSpellcastingAbilities},
  {version: 7, name: "WILDPATH.MIGRATION.FormStatistics", run: game => recordFormStatistics(game)},
  // Again: a Refresh items before 0.11.1 left the pools its Items no longer granted.
  {version: 8, name: "WILDPATH.MIGRATION.StalePools", run: pruneStalePools},
  {version: 9, name: "WILDPATH.MIGRATION.Ownership", run: game => removeInheritedOwnership(game)}
]);

/** Whether nothing has been made or migrated in this world yet: its first start. True until `runMigrations` notes a version. */
export const isNewWorld = game => !(Number(game.settings.get("wildpath", "migrationVersion")) > 0)
  && ![...(game.actors ?? []), ...(game.items ?? [])].length;

/**
 * Run the migrations this world has not had, on the active GM's client only.
 * @param {{game?: any, ui?: any, migrations?: ReadonlyArray<{version: number, name: string, run(game: any): Promise<void>}>}} [options]
 * @returns {Promise<number>} the version the world is at afterwards
 */
export async function runMigrations({game=globalThis.game, ui=globalThis.ui, migrations=MIGRATIONS}={}) {
  const done = Number(game.settings.get("wildpath", "migrationVersion")) || 0;
  if ( !game.user?.isGM || (game.users?.activeGM && (game.users.activeGM !== game.user)) ) return done;
  const ordered = [...migrations].sort((a, b) => a.version - b.version);
  const pending = ordered.filter(migration => migration.version > done);
  // Converted content changed since the re-runnable ones last ran, or one of them was improved (its `revision`): they run
  // again (once each, not twice this start).
  const stamp = [contentStampOf(game), ...ordered.filter(migration => migration.rerun)
    .map(migration => `migration-${migration.version}:${migration.revision ?? 1}`)].join("|");
  const changed = stamp !== String(game.settings.get("wildpath", "contentStamp") ?? "");
  const again = changed ? ordered.filter(migration => migration.rerun && (migration.version <= done)) : [];
  if ( !pending.length && !again.length ) {
    if ( changed ) await game.settings.set("wildpath", "contentStamp", stamp);
    return done;
  }
  // A new world has nothing to update, so its GM is not told to wait: the migrations run through it and note their version.
  const quiet = isNewWorld(game);
  if ( !quiet ) ui?.notifications?.info?.(game.i18n.localize("WILDPATH.MIGRATION.Start"));
  let version = done;
  for ( const migration of [...again, ...pending] ) {
    try {
      await migration.run(game);
    } catch ( error ) {
      gmNotice("WILDPATH.MIGRATION.Failed", {name: game.i18n.localize(migration.name)}, error, {game, ui});
      return version;
    }
    if ( migration.version > version ) {
      version = migration.version;
      await game.settings.set("wildpath", "migrationVersion", version);
    }
  }
  // Only once all ran: a failure leaves the old stamp, so they run again at the next start.
  if ( changed ) await game.settings.set("wildpath", "contentStamp", stamp);
  if ( !quiet ) ui?.notifications?.info?.(game.i18n.localize("WILDPATH.MIGRATION.Done"));
  return version;
}

/**
 * The converted content a world runs on: the system's stamp and each active converted book's (`wildpath-` modules), as
 * one string. A package converted before stamps counts with an empty one, so stamping it changes the string.
 * @param {object} game
 * @returns {string}
 */
export function contentStampOf(game) {
  const books = [...(game.modules ?? [])].filter(module => module?.active && String(module.id ?? "").startsWith("wildpath-"))
    .map(module => `${module.id}:${module.flags?.wildpath?.contentStamp ?? ""}`).sort();
  return [`system:${game.system?.flags?.wildpath?.contentStamp ?? ""}`, ...books].join("|");
}
