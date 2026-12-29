# World migrations

`module/helpers/migrations.mjs` updates data a world stored under earlier rules of the system.

## How it runs

- The world setting `wildpath.migrationVersion` (hidden, default 0) records the last migration done.
- At `ready`, the active GM's client runs every migration newer than that, oldest first, and records each one as it
  ends. The GM sees a notice at the start and at the end. No other client migrates.
- A new world (`isNewWorld`: no version noted, no Actor and no Item) shows neither notice. Its active GM gets one
  whispered card instead, with links into the guide (`welcome`, module/applications/welcome.mjs). The noted version is
  what keeps the card to the first start, so it has no setting of its own.
- A migration that throws stops the run. The GM is told which one (`WILDPATH.MIGRATION.Failed`), the console has the
  error, and the run starts again from that migration at the next start.
- A migration goes through every world Actor, then each unlinked Token's own Actor on every Scene (after its base
  Actor, so a fix on the base is already seen), then the Actors of the world's own unlocked compendium packs; World
  Items likewise come before the world packs' Items (`worldPackDocuments`). A world pack a GM locked, and every system
  or module pack (even unlocked), is skipped: the system's packs are regenerated, and a module's next install replaces
  its packs. Unlinked Tokens inside world Scene packs are not reached.
- An Actor being created (a pack import, a paste, a JSON import) takes migrations 1 and 3 before it is stored
  (`actorCreateFix`, in `WildPathActor#_preCreate`), since the world migrations only reach what existed when they ran.
  Migrations 2, 4, 5 and 6 are not applied on creation: 2 could drop a pool whose granting Item is added after the
  Actor, and 4, 5 and 6 would need compendium lookups on every creation.
- A character being created links its Tokens to its sheet (`prototypeToken.actorLink`, the owner, 2026-12-24), and they
  start friendly and with vision on (`disposition`, `sight.enabled`, 2026-12-27), each unless its creation data says
  either way. Characters made before, and Tokens already placed, are not changed.
- A new migration takes the next version in `MIGRATIONS`. One that finds nothing to change changes nothing, so a new
  world runs them all harmlessly.

## The migrations

| Version | What it does |
|---|---|
| 1 | An NPC converted before Challenge Rating kept fractions (`threat` stored as 0 for 1/4) gets its converted rating back from `flags.wildpath.source.challenge`. |
| 2 | Pools left by deleted Items are removed (see below). |
| 3 | A character built by level-up records the Fortitude modifier its Hit Points count for each level (`perLevelFortitude`), its stored Fortitude's, so a later change counts for every level. |
| 4 | An NPC with no creature type takes its compendium creature's: by its converted source's id, the compendium entry Foundry recorded, its own id, or a name only one compendium creature has. |
| 5 | Features that used to be engine code keyed on their identifier get their data shapes from their compendium copy (`featureShapeFix`, see below). |
| 6 | An NPC with a blank spellcasting ability takes its compendium creature's, found as in 4 among the creatures that name one (Q164). It runs once: a field a GM blanks later stays blank, and a book reconverted later fills nothing. |
| 7 | A creature transformed into a compendium creature before 0.11.0 gets what that form gives stored (`statistics` on the transformation), so it keeps the form's scores, Armor Class and speed after a reload. |
| 8 | Migration 2 again: a Refresh items before 0.11.1 left the pools its Items no longer granted (a Lamp's 0/0). |
| 9 | The ownership -1 (inherit) that the end of a creature's control once stored goes from world documents and unlinked Tokens' own creatures, where it means no access or, on such a Token, a check without end (`ownershipFix`). Where the default would then let the player in, it becomes 0 (none) instead, so nobody's access rises; the GM sets it to Default if they want that. Embedded documents (a journal's pages), where -1 is Foundry's own default, are left alone. |

## Feature shapes (migration 5)

Some features were once found by their identifier in engine code (Life Bond, Potent Cantrip, Elemental Adept, Mystic
Arcanum, Spell Mastery, Signature Spells); they are now data any feature can carry. A stored copy of one has only its
identifier, so migration 5 adds from its compendium copy, by shape and never by feature:

- the copy's rules whose id the Item lacks, when they are a `half-on-success` or `ignore-resistance` RollOutcome, a
  `shared-healing` Trigger, a rule naming a recorded choice (`{training:<kind>}`), or a `cover.ignored` Modifier (an
  Action's own, Sacred Flame's: revision 4); nothing it has is replaced;
- the copy's `flags.wildpath.spellChoice`, when the Item has none;
- the copy's `flags.wildpath.testOffer`, when the Item has none, with the copy's rules (by id, as above) that give a
  status (an effect's `slug`) its `whileStatus` needs, so a gated offer never arrives without what opens it (Cosmic
  Omen's Long Rest roll, 2026-11-21; the book's stamp changing reruns it, so no revision was needed).

The copy is the Item's own `_stats.compendiumSource`, or else, on an Actor, the Item of the same converted source id
(`flags.wildpath.source.id`) on the Actor's compendium copy: a summon's `flags.wildpath.summonSource` (a summoned steed's
world Actor carries nothing else, and Refresh Items cannot reach its Items), or the Actor's own
`_stats.compendiumSource`. World Items, world Actors and unlinked Tokens' Actors are walked.

It cannot reach an Item with no compendium copy, by link or by source id (homebrew, or a pack no longer installed); such a feature does nothing
until its rule or flag is added by hand.

**Re-runnable (owner's decision, 2026-10-31).** Migration 5 only adds, so it is marked `rerun`: besides its first run,
it runs again whenever the converted content changes. Each converter writes a hash of what it produced
(`scripts/content/content-stamp.mjs`): the SRD converter into `system.json` `flags.wildpath.contentStamp`, the book
converter into each book module's manifest. At `ready` the active GM compares the system's and the active `wildpath-`
books' stamps (`contentStampOf`) with the world setting `wildpath.contentStamp`; when they differ, each re-runnable
migration already done runs again, and the setting is updated only after all succeed. So a world started before its
books were reconverted (Elemental Adept is only in the locally converted PHB) gets their shapes at its next start, and
a later converter improvement reaches stored characters too. A re-runnable migration also carries a `revision`, part of the stamp: improving one
(revision 2 of migration 5 finds an Item copied without its compendium link by its converted source id, the system's
pack copy before a book's; revision 3 also copies a feature's `flags.wildpath.testOffer`; revision 4 a `cover.ignored` Modifier) makes it run again on worlds
that already ran it. Refresh Items afterwards also copies the rules and
`spellChoice` for Items that carry a `_stats.compendiumSource` (a feat taken at level-up).

## Stale pools

A pool stays when the Item granting it is switched off or unequipped, so a wand keeps its charges. When nothing on the
creature names it any more, it is stale (`stalePoolIds`):

- it is not a system pool (spell slots, Pact Magic, Hit Dice, Mystic Arcanum, Heroic Inspiration);
- it has no base or bonus of its own;
- no Item or effect, on or off, mentions its id (a grant, a `pools.<id>.max` Modifier, a cost). Where an Item came from (`flags.wildpath.source`) does not count: a Lamp's
  identifier is "lamp", as its old pool's id was.

Deleting an Item or effect, or refreshing Items (0.11.1), drops the stale pools in the same record sync (`WildPathActor#syncItemRecords({prune})`).
Migration 2 does the same once for pools left before that.

## Pool names

A system pool's name is worked out from its id when the creature is prepared, in the reader's language (`Level 1
spell slots`, `Hit Dice (d8)`). Its stored label is whatever language it was made in and is kept only as a fallback.
Any other pool shows its stored label, localized when it is a lang key. No migration is needed for names.
