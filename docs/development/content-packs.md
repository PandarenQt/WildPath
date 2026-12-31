# Built-in Content Packs

WildPath ships its own compendium packs. The first is **WildPath Actions** (`wildpath.actions`, Items), in
Foundry's Compendium Packs sidebar tab.

## Workflow

- **Sources.** Each pack is a folder of JSON Document sources in `packs/_source/<pack>/`, one file per
  Document. Every source carries `_key: "!items!<_id>"` and a stable 16-character `_id`.
- **Build.** `npm run build:packs` compiles every source folder into the LevelDB pack Foundry reads at
  `packs/<pack>/`, using `@foundryvtt/foundryvtt-cli` 3.0.4, pinned exactly (approved by the maintainer on
  2026-10-14).
- **Folders (2026-12-28).** The build sorts each pack into folders (`scripts/content/pack-folders.mjs`; a local book module's
  packs too): spells by level, class features by class, feats by kind, weapons, armor, tools, gear, magic items by rarity,
  creatures by type, and classes, subclasses, species and backgrounds apart. "Actions Items Bring" holds what an object
  brings with it, often under the object's own name; "Duplicates" the further copies of an object (a Tinderbox in each
  equipment pack), kept because worlds link to them. The sources have no folders, so ids, links, the content stamp and
  Refresh items are unaffected. A folder's id comes from its pack and path, the same on every build. A copy taken out of a
  compendium drops that folder (`clearForeignFolder`, in both documents' `_preCreate`). `system.json`'s `packFolders` puts the
  packs in one folder of the sidebar, except a pack the GM already keeps in a folder or took out of one.
- **Pictures (2026-12-28).** A stat block without art takes one of Foundry's own icons by its name's words and creature type,
  a class by its identifier (`scripts/content/default-icons.mjs`).
- **Versioning.** Only the sources are in git. Compiled packs are build output (`.gitignore`).
- **Manifest.** `system.json` declares each pack. Its label is a `lang/en.json` key, which Foundry
  localizes.
- **Close the world before rebuilding.** A running world holds a lock on every pack it loaded. A new pack
  appears only after the world is launched again.
- **Refreshing a world (2026-10-31).** Items copied into a world keep the version they were copied at. After a
  rebuild, a GM opens Settings, then **Refresh items** (`module/applications/refresh-items.mts`). It lists each
  world Item and world Actor's Item whose compendium copy (`_stats.compendiumSource`) now differs, then refreshes the
  checked ones on the GM's word (all are checked at first, and a cleared box stays cleared when the window redraws, 2026-12-27).
  - When a start finds another content stamp than the world's stored one, the active GM's client whispers the GMs a card
    with the count and a button that opens the window (`announceStale`); a new world, or one with nothing to list, gets none.
  - Taken from the pack: `system.definition`, `ruleElements`, `modifiers`, `description`, `cost`, `advancement`,
    and the pack's own `flags.wildpath` keys (helpers/pack-refresh.mjs); a class's `spellcasting.cantrips` and
    `spellcasting.spellbook`, and its `spellcasting.swaps`, only where its own are empty. Objects are replaced whole
    (ForcedReplacement).
  - Kept: name, image, active, prepared, quantity, identified, and the flags play writes (`KEPT_FLAGS`: reaction
    setting, training, Arcanum, replaced, grantedBy, build cost). An Item with no reaction setting takes the pack's: a
    table's own Ask or Never is always stored.
  - A pool the converter renamed keeps the uses it has left (2026-12-28, `renamedPools`): each new one starts with the old
    one's number, and the old one goes once no Item grants it. When an Item not refreshed with it (one of a
    book not converted again, homebrew) still spends the old pool and nothing would grant that any more, the creature's
    Items using it are left as they are (`heldEntries`), and a warning names what holds them back. A class feature added
    to that creature meanwhile spends the new pool, which it lacks until then.
  - Once its Items are refreshed, a creature loses the pools nothing names any more (a Lamp's old empty count), and a pool that
    was full stays full when its maximum rises (a Rod of Security's 1 to 10). The count of refreshed Items leaves out one
    whose update was refused.
  - An Item whose entry is now of another type (a Balor's Fire Aura, once an Action, now a feature) becomes that type in
    place: Foundry allows it when the whole `system` is replaced, and what play changes stays. If its id now belongs to
    another form (Adamantine Armor's new Action), it refreshes from the entry of its own type, source and name;
    renamed gear from the only one of its type and source. Gear without such an entry is left as it is, as another type
    would drop its quantity, slot and price.
  - An unlinked Token's own Items (those its ActorDelta manages) are walked too and written through its synthetic
    Actor, which Foundry routes to the delta; the Items it inherits are refreshed on its world Actor.
  - A stat block's Items carry no compendium link of their own (Foundry links only the imported Actor), so each is
    matched to the Item of its converted source id on its Actor's compendium copy (an imported summon's `summonSource`).
    One source can give several Items (Nimble Escape's Disengage and Hide), so among those it is matched by its document
    id and name, then its place among the same-named ones, then name and definition id (`packItemFor`, 2026-12-27). With
    more of its name on the creature than on the copy, its document id counts before the definition id: a creature's two
    Actions of one name at different costs are now named by the cost only one has ("Lesser Restoration (Bonus Action)" on a
    Planetar, 2026-12-28; `COST_NAMES` in the converter), and still share a definition id on an older import.
    Before that each took the first one's rules; the next refresh puts such a creature right. A form the copy no longer has
    (a Boar's "Gore (Moving Attack)" from 0.10.0) takes no other form's rules, and is listed for removal.
    A converted Item with no source id (a stat block's Traits) is matched to the copy's one of its name and type that has
    none either; one the copy lacks is not reported removed.
  - The Items a form lent a transformed creature (`flags.wildpath.transformedBy`) are left alone: they go when it ends.
  - Parts a rebuild added (2026-12-27, `missingParts`) are listed apart, and the GM adds the checked ones: what the copy of an
    imported stat block has of a source the creature has another Item of (a Stirge's Detach, a Mummy Lord's Teleport), and
    the same for a spell from a compendium (Vampiric Touch (Again)), and for a feat only its half of the same name (Boon of the
    Night Spirit's feature beside its Action). Each takes its sibling's `grantedBy` and prepared. Also
    an Action that the copy of an Item it has now brings (`flags.wildpath.grants`: Adamantine Armor's), granted by that Item. A
    character's weapon attacks are not offered. A part the GM deleted is offered again.
  - A summoned creature's Items are left alone (2026-12-26): summoning writes its summoner's attack bonus, save DC, costs and
    level into them, and a refresh undid that (a Steel Defender's Rend fell from +6 to +4). Summon it again for new rules.
  - An Item whose own compendium copy a rebuild removed, from a pack still installed, is listed apart (one that only
    failed to load is not); the GM may delete the checked ones after a confirmation. An Item from a pack no longer installed is neither
    refreshed nor listed. A stat block's Item whose source its Actor's copy has nothing of is not listed (it may have
    been dropped on from elsewhere without a link).
  - Found live: the QA Fighter's Improved Critical had no rules (no 19–20 critical range) until refreshed.

## Checks

- **Node** (`test/content-packs.test.mjs`):
  - every source folder is declared in `system.json`;
  - every entry is a valid Action Item (the ActionDefinition validator, a unique `_id` and definition id,
    and the `_key` format);
  - the CLI compiles the sources and reads them back unchanged.
- **Quench** (`wildpath.documents`): the loaded pack's Actions import onto an Actor with valid definitions.
  The case skips until the world has been launched with the pack.

Live (14.369, after the maintainer relaunched the world):
- Both clients list the localized "WildPath Actions" with its nine entries.
- The Quench import case passed.
- Player1 imported Melee Strike from the pack and hit with it through `Item.use()`.

## SRD 5.2 packs (2026-10-14)

dnd5e's compendiums carry some text that the published SRD 5.2.1 does not have. `scripts/content/srd-wording.mjs` puts the
document's own wording in its place as the packs are written, and leaves out what the document lacks (2026-12-31, compared
sentence by sentence).

**SRD 5.2: Spells, Equipment and Features** (`srd-items`, Items) and **SRD 5.2: Creatures** (`srd-creatures`,
Actors) are converted from dnd5e 6.0.2's 2024 compendiums by `scripts/content/convert-dnd5e-srd.mjs`. The mapping
itself is `dnd5e-to-wildpath.mjs`.

- **Only SRD.** A document is converted only if its own `system.source` says `license: "CC-BY-4.0"` and `rules:
  "2024"`.
  - The "Free Rules" documents (Unlicensed) and those with no license are skipped.
  - Each converted document keeps its origin and license in `flags.wildpath.source`.
  - Premium books (PHB, DMG, MM) are never written to `packs/_source`.
- **Tables (2026-10-21).** **SRD 5.2: Tables** (`srd-tables`, RollTables) holds the tables of SRD 5.2 magic items and
  spells (Wand of Wonder Effects, the Bags of Tricks, the Mysterious Deck, Confusion Behavior, Teleport Mishap: 27).
  RollTables carry no license, so a table is taken only when an SRD-licensed magic item or spell owns it (its id begins
  as the owner's, or its name does); a creature's lore table never is. A result naming a converted document names
  WildPath's (`Compendium.wildpath.srd-creatures.Actor.mmWeasel00000000`), any other is its text; links in their text
  are rewritten so or left as their label; only Foundry's own art is kept (`convertTable`). Foundry draws them as any
  table. An item whose table picks its creature (a Bag of Tricks: its description embeds the table) draws it when used
  (`definition.draw: {table, choiceId}`, `Item#use`): the result names the option its summon takes. A rolled option
  may run another Action of its creature (`useAction`: Eye Rays; a Wand of Wonder's Invisibility and burst, `tableDraw`,
  wave E C6b below). shortcut: a Wand of Wonder result placed at its chosen point (a Fireball, Heavy Rain) is still named
  for the GM; upgrade with follow-ups placed at the drawing Action's point. Live (14.369): the Gray Bag of Tricks table rolled 8, Giant Elk, the SRD creature; using the
  Gray Bag of Tricks drew it and summoned a Dire Wolf beside its holder.
- **Reading dnd5e's packs.** Copy them out of the dnd5e system folder, extract the copy with the Foundry CLI
  (`extractPack`), and point the script at the extracted folder. Opening a LevelDB pack writes to it.
- **Zero-diff check.** `npm run check:srd -- <extracted-dir>` (`scripts/content/check-srd-zero-diff.mjs`) runs the
  conversion into the checkout and fails, listing the files, when anything under `packs/_source`,
  `docs/content/srd-conversion.md`, `docs/content/srd-conversion-notes.json` or system.json's
  `flags.wildpath.contentStamp` differs from HEAD; line-ending-only differences are ignored. Run it on a clean tree
  for a converter refactor or a read that must change no SRD document; the converted files are left in place, so a
  failure is read with `git diff`.
- **Read fixtures.** Each new wording read in `scripts/content/dnd5e-to-wildpath.mjs` exports its reader (a function
  from the text to what it reads) and ships positive and negative wording fixtures through `assertReads(read, {reads,
  misses, none})` (`test/fixtures/converter-reads.mjs`): every `reads` case `{text, expected, name?}` must give its
  `expected`, every `misses` case `{text, name?}` must give nothing (null or undefined, or `none` when the read's empty
  answer is another value, such as `[]`), at least one of each is required, and a failure names its case. A negative
  fixture is the near-miss wording the read must not take, so a regex grown too wide fails there. Older reads are
  tested through `convertItem` and keep their tests; Multiattack's count, the Failure by 5 or More section and the
  healing block use the helper.
- **Icons (2026-12-27).** `readPack` (`scripts/content/packs.mjs`) reads every dnd5e pack and book, and replaces each
  `systems/dnd5e/icons/` path by one of Foundry's own (`CORE_ICONS`, by file or folder name; a die for any other), in
  texts too. `test/content-packs.test.mjs` refuses a pack Document that names a file of the dnd5e system.
- **The mapping.**
  - Abilities map one to one: str, dex, con, int, wis, cha become might, agility, fortitude, intellect, wits,
    presence.
  - Each activity becomes an Action Item: attack, save (with what a success does), damage, healing, and the
    conditions WildPath has.
  - A spell of level 1 or higher spends a slot of its level or higher, and its scaling dice grow per level above.
  - Item uses become a resource pool (`GrantResource`), with class scale values as tables on the class level.
  - A creature keeps its abilities, Hit Points, AC (natural, or worn armor and shield), Speeds and size.
    Resistances, immunities and Legendary Actions go on a Traits feature, and an ability-based save DC is fixed
    from its Challenge Rating.
- **Formulas and scaling (2026-10-14).** dnd5e roll data translates into WildPath formulas (`formulaExpression`):
  - ability modifiers, proficiency, class and character levels, `max`/`min`/`floor`/`ceil`, and spell save DCs;
  - class scale values as tables on the class level (Sneak Attack's dice, Martial Arts' die).
  - Cantrips are tables of dice on character level, which the engine resolves before rolling.
  - A higher slot adds damage and healing dice, targets and area size (`scaleDamage`, `scaleHealing`, `scaleTargets`,
    `scaleArea`). A self spell's `scaleTargets` makes it reach that many willing creatures, its user one of them, within
    its `range` (Etherealness: `perLevel: 3`, 10 feet).
  - A part's slot scaling is read as dnd5e's `DamageData#scaledFormula` does (`slotScaling`, 2026-11-08). Only mode
    `whole` grows; `""` is none, though dnd5e stores `number: 1` on every part. `number` more dice of the first die
    (a missing key is 1, `null` none); a constant `formula` is a flat `bonus` per level (False Life's 5, Heal's 10), a
    lone `NdM` formula is dice. Mode `half`, or any other formula, is noted `upcast: ... (by hand)`. Older data's
    "level" scaling formula is read the same way. Damage an effect carries (a retaliation, a start-of-turn Trigger:
    Armor of Agathys, Ensnaring Strike), which `scaleDamage` can't reach, grows as a table on the slot chosen
    (`slotGrowth`, bound by the spell-slot choice's `bindChoice`).
  - More targets per level come from the count formula (`2 + @item.level`), else from the text ("You can target one
    additional creature for each spell slot level above 1": Jump). More rays, darts or willing creatures the text
    gives that no count holds (Scorching Ray, Etherealness) are noted `upcast:` as by hand. A spell an item or
    creature casts at its own level drops those notes.
- **Older dnd5e data.** `upgradeLegacy` reads items stored before activities (dnd5e 3.x and earlier, as 2014
  modules are), so 2014 content converts like the rest. A save's damage is halved on a success there, as dnd5e's
  own migration assumes. An item with neither an action type nor an activation (a passive trait) gets no activity,
  as in dnd5e's own migration, so it converts like its 2024 form; the check for a rule named in its text (the silent
  note) reads 2014's lower-case words ("has advantage") as it reads 2024's capitalised ones.
  - 2026-11-14: a save's failure in 2014 words is read as its 2024 form is (`failedSaveOutcome`).
    - "saving throw against your spell save DC (against this magic) or be frightened of the spirit", and dnd5e's
      enricher labels (`&Reference[blinded]{blinded}`).
    - Its time: "until the end of the mummy's next turn" is a round to its source's turn end, "the creature's next
      turn" to its own (`nextTurnDuration`, shared with the effect-words reader, read from the condition on so a
      lead-in's "At the start of each of the hag's turns" is not its time), and "Otherwise, the effect lasts 24 hours".
    - "If the target fails the saving throw by 5 or more, it is also paralyzed" (`failureByMargin`): that condition on
      such a failure only, as long as the failure's. One helper (`marginEffects`) adds and settles a margin's
      conditions on both the dnd5e-effects path and the save fallback: an added one takes the plain failure's
      duration, size limit and concentration, and a 2024 "ends early if the target takes damage" holds on both.
    - "is Charmed or Frightened (your choice)": both, of which its user keeps one as it is used (the `effect-choice`
      configuration; owner question Q73). Only the save fallback offers it; a hit or a dnd5e effect with no status
      worded so reads nothing.
    - "for the duration" / "until the spell ends": its data duration, ended sooner by its concentration (as the SRD
      Hold Person's; an upcast's longer duration is not read, as the SRD Bestow Curse's is not). With neither (a
      legacy Dominate Monster whose data dropped concentration), nothing is applied, never an endless condition. Every
      reader of the failure's words (the save fallback, a dnd5e effect with no status, a hit) applies this rule.
    - A condition whose sentence gives it no time or end (2024 Earthquake: "has the Prone condition, and its
      Concentration is broken") is not held by its spell's concentration, so it stays when the spell ends; one its
      sentence times ("for 1 minute", "for the duration", "until it escapes", "while in the webs") keeps it
      (2026-11-22, wave D EQ1; failedSaveOutcome's `untimed`). Keyed on the wording, never on a condition; only the
      readers of the failure's words apply it, so a condition a dnd5e status effect gives keeps its spell's concentration.
    - "Each creature within 30 feet of it must" on an item with no target of its own but that range is a self
      emanation of that size (a Shadow Spirit's Dreadful Scream; Q74). One that qualifies its creatures first (a
      Vrock's "that can hear it and that isn't a demon") is that emanation with `targeting.eligible` from its words
      ("that can hear it": not Deafened; "that can see it": it sees its user; "that isn't a demon": neither its type nor
      its subtype; targeting.md); a qualifier it can't read stays a single chosen target.
    - Mummy Lord's Blinding Dust and Blasphemous Word and a Vrock's Stunning Screech had no duration (their conditions
      never ended); they now end with the turn their text names. A turn aura's 2014 ", other than you," is noted by
      hand as "(other than you)" is (Q76).
    - A legacy save's damage is halved on a success only when its text halves damage ("half as much damage", "half
      the damage"), so a legacy Wing Attack's "fly up to half its flying speed" no longer halves it. Its Prone and
      its flight are still silently dropped (any legacy save with damage reads no condition from its text): a
      follow-up.
- **Three kinds of Item.** Each converted Item is one of these:
  - **Automated:** an Action that resolves fully.
  - **Manual:** something the creature uses that WildPath cannot automate, such as Multiattack, Parry, or a spell
    whose condition WildPath lacks. Using it spends its cost (an Action, a Reaction, a spell slot), and its
    description says the rest.
  - **Feature:** a passive ability, carrying its text.
- **Never approximated.** What is not automated is listed in `flags.wildpath.conversion.notes` and in
  `docs/content/srd-conversion.md`. Examples:
  - cantrip damage growing with level, and more healing at higher levels;
  - versatile damage;
  - a cube area (the user picks the targets instead);
  - conditions WildPath lacks (Paralyzed, Grappled, Frightened...);
  - Recharge (the pool is refilled by hand).
- **Save DCs of stat blocks (2026-12-27).** A DC written as a formula ("8 + @mod + @prof") takes `@mod` from its save's
  ability (`saveModAbility`), in the Action and in its text. A check's DC is written there too (`@check.dc.value`: the
  Cloaker). A creature with spells gets `details.spellcastingAbility`: dnd5e's
  own ability, unless its text names only others (`spellcastingAbilities`: dnd5e keeps "str" on an Imp that casts with Charisma).
- **Numbers of stat blocks (2026-12-27).**
  - A flat attack with a number (Violet Fungus, Floating Whip) has it as `attack.fixedBonus`: no ability in its damage.
    One flat with no number (Spiritual Weapon) uses its caster's bonus.
  - A stat block's attack that overrides its range has that reach (Bugbear Stalker's 10 feet); a magic item's doesn't.
    A weapon that names no reach has 10 feet with the Reach property, in its text too (Centaur Trooper).
  - Speeds are read from `movement` and `movement.speeds` (`speedsOf`: the Steeds, Giant Insect).
  - A creature's own effects that are on: `invisible` only (Arcane Eye), and an AC set to "mage" or "mage + N" (Mage,
    Archmage). Its other statuses are not read: an Invisible Sensor's are the senses its caster picks between.
  - A versatile weapon whose two-handed dice are weaker than its own has no two-handed form (Ettin).
  - A push written as a lookup is read (Adult Silver Dragon). Spare the Dying's range grows by level.
- **Proficiency.** Converted attacks are proficient (`attack.proficient`), and a creature's proficient saves carry
  over (`saveProficient`). So a stat block's to-hit matches: the Bandit Captain's Scimitar is +5.
- **Descriptions** are the SRD's own text, copied as placeholders (maintainer decision; AGENTS §22 forbids only
  generated prose). dnd5e's enrichers are resolved against the document's own data:
  - links become their labels;
  - a stat block's `[[/attack]]` and `[[/damage]]` become "Melee Attack Roll: +5, reach 5 ft. Hit: 6 (1d6 + 3)
    Slashing damage";
  - saves, checks and lookups such as `@save.dc.value` become plain text.
- **Volume (2026-10-14).** All of the SRD's spells, weapons and features, and its creatures, from 1,110 documents:
  918 Items (209 automated, 464 manual, 245 features) and 375 creatures. Every Action validates.
  - Armor is not converted yet; worn armor counts toward a creature's AC.
  - Characters, vehicles and the "Free Rules" documents are skipped.

Live (14.369). First, the representative slice was created straight from the pack sources:
- A 5th-level wizard's Fireball, cast by Player1, asked for a slot and spent a 3rd-level one. It rolled 8d6
  (25): a failed save took 25 and a successful one 12.
- The Bandit Captain's Scimitar hit with Agility (finesse): 12 + 3 against AC 10, for 1d6 + 3 damage. That is
  without its +2 proficiency.
- After the relaunch, the full packs were filled through Foundry's own API, and all 1,293 documents passed its data
  validation. The Bandit Captain, imported from the pack, hit with its Scimitar at 15 + 5. It kept its Might,
  Agility and Wits save proficiencies, and its manual Multiattack spent its Action and showed its text.
- Converting these found an engine bug, fixed with them. The authority's source snapshot evaluated `prof` from the
  stored `details.level` rather than the class levels, and had no `spellmod` at all, so a class caster's spell
  save DC failed. Both now derive from the class records (value-expressions.mjs).

This work includes material from the System Reference Document 5.2 ("SRD 5.2") by Wizards of the Coast LLC, available at
https://www.dndbeyond.com/srd. The SRD 5.2 is licensed under the Creative Commons Attribution 4.0 International License,
available at https://creativecommons.org/licenses/by/4.0/legalcode.

## Your own books as local packages (2026-10-14)

The maintainer's own legitimately sourced books (the dnd5e premium modules) are converted into **local Foundry
module packages**. `scripts/content/convert-dnd5e-module.mjs <module-id> --srd <extracted SRD>` writes
`<Foundry Data>/modules/wildpath-<module-id>` with an Items pack and a Creatures pack.

- **Never in the repository.** The script refuses a target inside it, and the packages must never be committed or
  shared. Each package's manifest says "for personal use only". The script is committed; its output is not.
- **Read-only on the source.** The source module's packs are copied to a temporary folder and extracted there.
- **Same mapping as the SRD.** The only differences:
  - every document of the book is converted, whatever its license field says;
  - the book's art is kept (`modules/<module-id>/...`, served by Foundry from the installed module, with
    wildcard token art kept random);
  - the SRD's classes and journal provide scale values and link names (`--srd`).
- **No dependency on the source module.** It declares dnd5e as its system, so it cannot be enabled in a WildPath
  world. Its art is served anyway.
- **Checked before writing.** Every Action must validate and every id must be unique within its pack, or nothing
  is written. The notes of what is not automated go to the package's `conversion-notes.json`, one entry per dnd5e
  document (`"<name> [<dnd5e id>]"`), less what it repeats from a spell it casts (counted on that spell), copies and
  features a stat block holds (counted on it): the gap census reads it (gap-roadmap.md).
- **Enabling them.** Foundry lists a new module only after it scans packages again: return to setup, launch the
  world, and enable the packages under Manage Modules.

Reconverted on 2026-10-31 (plan 6.1; first converted 2026-10-14, dnd5e 6.0.2 data):

| Package | Items: automated / manual / features / gear | Creatures | Tables |
| --- | --- | --- | --- |
| Player's Handbook (2.1.0) | 752 / 202 / 385 / 185 | 127 | 27 |
| Dungeon Master's Guide (2.0.0) | 608 / 211 / 48 / 348 | 71 | 125 |
| Monster Manual (1.3.0) | 556 / 69 / 134 / 0 | 504 | 116 |
| Tasha's Cauldron of Everything (3.0.0, 2014 rules) | 200 / 152 / 182 / 84 | 124 | 71 |

The census across the SRD and the four books then counted 1,910 real gaps.

Reconverted again on 2026-10-31 (afternoon) with that day's converter: 1,868 real gaps across the five sources; the
SRD has no "silent" feature (a rule in its text, nothing converted), the books 13. The packages open in Foundry and
were read back live (level-up choices, Elemental Adept, Rune Knight).

Each package was read back with the Foundry CLI, and every art path resolves on disk. They have not been opened
in Foundry yet; that waits for the next world launch.

**The Griffon's Saddlebag, Books One and Two (2026-12-24).** The publisher's own dnd5e modules (3.0.1 and 3.0.2, 2014
rules), converted the same way; the books' own files name their install links.

| Package | Items: automated / manual / features / gear | Creatures |
| --- | --- | --- |
| Book One | 1197 / 291 / 37 / 220 | 12 |
| Book Two | 1265 / 400 / 41 / 383 | 24 |

- Their data uses activation types dnd5e doesn't have: an attack's "active" is read as an action and "bonus action" as a
  bonus action (`withKnownActivations`); any other "active" is noted for by hand.
- Their effects are written for midi-qol, ATL and Chris's Premades. A change that says exactly what a rule says becomes it
  (`helperModuleRules`: Speed, Advantage and Disadvantage, light); one its condition already does adds nothing; damage over
  time and optional damage stay by hand.
- Their module tools made passive effects of any trait an item's text names, whoever has it ("Immunity to Fire" from the
  ice a Chillspike makes). Only those the text gives the holder stay passive (`withOwnTraits`).
- Their summons link the 2014 SRD's creatures: extract dnd5e's `monsters` pack beside the others, and each becomes the
  2024 creature of its name (`legacyCreatureIds`). A cast with a dead link is the spell its own name casts.
- Their subclasses and species count as third-party in the level-up dialog's source settings.
- A link to an effect the document no longer has is none, and a summon of more than 20 is by hand.
- The vehicles are not converted.

**Weapons that give their holder something (2026-12-24).** A weapon became only its Actions, so what it gives while held (a
Staff of Fire's Fire Resistance, a Staff of Power's AC) was lost without a note. Such a weapon is now also gear: it is
equipped and attuned like a ring, and brings its Actions. One made from a base weapon still gives it by its enchantment
(Frost Brand). Six SRD weapons gained their gear Item, added by hand; the SRD packs were
regenerated from dnd5e 6.0.2 on 2026-12-26. That data is kept outside the repo, apart from the installed dnd5e (6.0.6, not
to be used for the SRD packs).

**The Griffon's Saddlebag, Books Three and Four (2026-12-24).** There are no modules of these here, only PDFs of each
book's Part One: its magic items. Three steps make a local dnd5e module of a PDF, which then converts like any other:

```
pip install pymupdf pillow        (once; in a virtual environment, no dependency of this repository)
python scripts/content/read-saddlebag-pdf.py <book.pdf> <read folder>
node scripts/content/build-saddlebag-module.mjs <read folder> --book Three --srd <extracted dnd5e packs>
node scripts/content/convert-dnd5e-module.mjs the-griffons-saddlebag-book-three-magic-items --srd <extracted dnd5e packs>
```

| Package | Items in the book | Items: automated / manual / features / gear |
| --- | --- | --- |
| Book Three | 479 | 635 / 418 / 2 / 340 |
| Book Four | 458 | 508 / 345 / 2 / 330 |

- `saddlebag-to-dnd5e.mjs` turns the books' set phrases into dnd5e activities: costs, charges and their recovery, uses
  until dawn, saves, areas, damage, spells cast, a weapon's bonus and extra damage. The whole text stays the description.
- A weapon or armor of several kinds ("any sword") is one Item for each.
- Extra damage is the attack's own only when no condition limits it. Otherwise it is offered on that weapon's hits
  (once a turn where the text says so), and its holder judges the condition.
- Passive effects are read only from sentences limited by nothing but wearing or holding the item.
- Every name was checked against the book's own index. 54 items have no picture (30 and 24). The creatures these items
  summon are not in Part One, so those summons are by hand.
- All four books load in Foundry with no invalid document (2026-12-24).

### Rules a text names (2026-12-28)

The SRD report says so when a document's own text states a rule its converted data lacks (`scripts/content/text-facts.mjs`,
run last by `convert-dnd5e-srd.mjs`): a table of facts (a creature type it targets, Difficult Terrain, a repeated save, an
escape DC, what happens each turn, a condition, light, Advantage and so on), each a pattern over the text and one over the
data. A mismatch writes an `unread:` note on the Item, so the report, the gap census, `check:srd` and the Item's sheet
("partly by hand") all have it; once the rule is converted the note goes by itself. A document that already has a by-hand
note gets none. A find that is no gap goes in that file's `REVIEWED` with its reason, and a test fails when one is no longer
found. shortcut: not run on the books, whose false finds can't be listed in the repository.

### Item text (2026-12-24)

What an item's own sentences say beyond its converted data is read by `readItemText` (`scripts/content/item-text.mjs`),
which `convert-dnd5e-module.mjs` runs on each item after `convertItem`. SRD gear goes through its passive readers only (`{passive: true}`,
2026-12-27), as `convertItem` reads the SRD's own uses; what stays unread is noted only where nothing else of the item
converted (`SILENT_NOTE`). Text in a `secret` section (dnd5e's "Foundry Note") is never read.

1. The text is cut into clauses by property (`clausesOf`): `passive` (had while worn or held), `triggered` (when
   something happens) or `activated` (a use, with its cost, charges and limit). Flavour, curses and sentience, and what the
   converted data tells already are not offered.
2. Each clause goes to its family's readers in order (`item-text/passive.mjs`, `triggered.mjs`, `activated.mjs`): objects
   `{id, read(clause, context)}` giving `null` or `{ruleElements?, attackRules?, trigger?, outcome?, scale?, rest?}`. Shared phrases
   (dice, durations, saves, areas, charges) are in `item-text/parse.mjs`.
3. What was read is folded in: rules on the gear (a weapon that gives its holder something becomes gear), triggers on the
   gear, the weapon or the by-hand Action, an outcome in the by-hand Action the clause belongs to. That Action keeps its id,
   costs and pools. Two that could be the one, or an invalid result, change nothing.
4. The "not automated" note goes; `text: ... (by hand)` notes say what is left.

What a clause says of itself, besides `property`, `kind`, `text`, `cost`, `charges` and `limit`:
- `outcome`: a use's words after its cost, also when they say no cost ("When you drink this potion, you ...": `uncosted`).
- `scaled: {min, max, per}`: its charges are chosen (`max` null: as many as it has; `per`: its words "for each charge you
  expend", or null). Only a reader that returns `scale: {componentIds, collection = "damage", faces | per}` is folded: those
  components, written for `min` charges, become that many dice of `faces` (or `per` points) for each charge through a
  `spendAmount` choice, in place of the Action's fixed charges. Refused when they are not exactly that at `min`. `all: true`
  is set when it must expend all its charges: no choice says that, so it is never folded, whatever a reader returns.
- `listed: {intro, option}`: one option of "use one of the following properties:", a use of its own at the intro's cost,
  folded only into an Action of the option's name. Not offered when the intro does more, or its charges vary and the option
  names none. `joined`: its text took in another list, so it is not offered.
- A passive under a property's name is offered only when that name is a title: nothing in the text speaks of a form, a
  state, a choice or the name itself. One held only in a form stays by hand.

**Which Action a clause belongs to** (`actionsFor`), surest first, each only where neither could be another's: its
property's name; the spell it casts; every word of the Action's name; its cost and charges alone; Actions of one name
numbered in the text's order; the item's only by-hand Action and only use. An Action with no activation cost, or no
charges, is given the ones its words say when they are read.
- Its words are its use's: the sentence the clause opens with and those that go on from it, not others taken in with it.
- By cost alone, an Action, converted ones too, must be named as the item, or have every word of its name in those words
  or its first one in the first sentence. One that costs as much but is named for something else blocks the match.
- An Action named for ending something ("Extinguish Light") takes only a use that says so, and a clause that casts a
  spell some Action casts is never matched by cost.

**Bookkeeping.** `bookkeeping: ...` in place of "not automated" (informational: conversion-notes.mjs) marks a by-hand
Action no clause belongs to that only shows its item's text in chat, only gives back charges, rolls for a last charge the
item rolls for itself, or is named as an item whose text names no use. Never one whose notes say its conversion left
something out. The note stays on its own Action (and the gear), and the item's unread text is still noted.

The triggered readers (2026-12-24) are a moment and what follows it, each read whole:
- `on-hit`: a hit, a 20 on the die or a Critical Hit, with the item's own or any attack, on a creature of a size, a type or
  missing Hit Points, once a turn or once on each of its own turns. Sure extra damage is the attack's `ExtraDamage`; what
  its user may choose, pays for or a size limits is a reaction Trigger on `attack.hit` with a `rider`.
- `on-struck`: a hit on its holder, or damage from a creature near it. `reduce-damage`: its own or a near creature's damage.
- `on-moment`: a rest, Initiative, its turn's start or end, damage taken or a spell cast, giving healing, Temporary Hit
  Points or charges.
- What follows: damage, a save (half on a success), conditions, a push away, a Speed reduced, halved or 0, no Reactions; on a
  failed save also a repeated save (`repeatSave`) and damage each turn (a turn Trigger in an effect that ends with its
  condition).
- Its own weapon is "it" or known weapon words; any other word there refuses. Damage once a turn on a weapon with several
  attacks is one Trigger, so all of them share the one use. A sentence left in `rest` must add to what was read ("When you
  do, ..."); any other may limit it and refuses the clause.
- A converted Action giving the same effect rule by hand gets a note that it is automatic now.

**A wrong rule is worse than none.** A reader accounts for every condition, limit, duration and target restriction of its
clause, names the words it leaves in `rest`, or refuses. It matches whole sentences and reads any item's text, never one
item by name.

The passive readers (2026-12-24) also take a sentence of several benefits apart: each part must be a benefit of its own, a
situation the engine has a fact for (no armor, no shield, not incapacitated, underwater) becomes the rules' predicate, a
rarity list gives the item's own rarity its number, and any other limit refuses the whole. A bonus the converted data holds
with another value or condition, or a Speed or sense it holds otherwise, is left by hand. "While holding the X" is left
out only when X is the item: a pronoun, its kind, its make or a word of its name; any other X may be a state or a second
thing. A later sentence that may take a benefit back ("However, ...", "in this way", "The cloak doesn't work ...") keeps the
whole by hand, and so do words after the last of several benefits that may be about them all. What a part leaves is noted. Not expressible yet: a critical range of one weapon only, a critical hit
turned into a normal one, resistance to nonmagical damage only, checks that rely on one sense, saves against poison.

```
node scripts/content/item-text-census.mjs <converted module | JSON list | extracted folder>... [--show <reader id>] [--unread <passive|triggered|activated>] [--limit <n>] [--clauses]
```

counts the by-hand Actions before and after and the commonest unread clause shapes; `--show` prints what a reader read
beside what it made of it. It works on a copy and writes nothing else. `test/item-text*.test.mjs` use made-up items.

**What a use's readers read (2026-12-24, `item-text/activated.mjs`).** Each takes the words after a use's cost. Between them they
take out the phrases they know (who, where, how much, how long); what is left must be plain description (`scenery`: no
number and none of the words a rule needs), else the reader refuses. Description after the outcome goes to `rest`, never dropped;
what follows a creature in its sentence ("wielding a sword"), and a place or time before the use, refuse.
- `teleport`; `self-benefit` and `benefit` (AC, rolls, senses, flight, Speed or light for its user or a creature it
  reaches; light alone may last until it is put out, with a by-hand note when no end is said, and
  only from the item or something on its user, not one thrown, planted or marked); `end-conditions` (one, chosen, or any).
- `saving-throw`: a creature, up to some number, or a cone, line, Cube, sphere or Emanation ("of your choice", "you can
  see", "that can hear you", "Medium or smaller"), against damage, conditions, a push or pull, a slowed Speed, with its
  repeated save. Not read: a placed area that spares its user, a hostile-only area, a push away from a point.
- `item-attack` (a spell attack, its own bonus as `attack.fixedBonus`), `healing` (Hit Points or Temporary Hit Points).
- `lasting-area`: a placed area with its obscurement, Difficult Terrain and what entering, starting or ending a turn there does.

Words that only concern the item or objects (its last charge, what it burns, a use limit) go to `rest`. Not read yet: extra
damage of the item's own weapon for a while, the choice of a damage type, sunlight, areas that move with their user.

### Authored rules (2026-12-24)

What the readers leave by hand, because each item says it in its own words, someone may read and write as data
(`scripts/content/authored.mjs`, `applyAuthored`: the last step of an item's conversion, after `readItemText`).

- **Files.** `<Data>/wildpath-authored/<source module id>/*.json`, or `--authored <folder>`; without the folder nothing
  happens. They hold rules made from licensed text, so a folder inside this repository is refused.
- **An entry** (`{"entries": [...]}`; the header of `authored.mjs` lists its keys) names the source ids of every item of one
  text and that text's hash: when the text has changed since, the entry is skipped and reported. It adds rules to the
  item's gear (a weapon without one gets it) or its weapon attacks, patches an Action's definition by whole top-level keys,
  adds Actions and pools, and lists what stays by hand. What the conversion made and the text does not say goes by name: a
  rule by its id (`converted`: null takes it away, a rule replaces it), a pool by its id (`pools`: other keys, or
  `remove: true`; refused while something still names it), an Action by its name, id or definition id (`actions`: null, or
  `{into: "<another>"}`, which adds its damage, healing, effects, choices, tags and rules to the other one, a self Action's
  healing and effects staying on its user; refused where
  both have a different attack, save or check). Of Actions sharing a name, "<name> #2" is the second, as the work list
  writes it. `@{name}` and `@{item}` stand for the item's name and slug, so that one entry serves a weapon's kinds. Ids and labels left out are filled in, the same on every run. A Trigger on gear that
  needs attunement gets that condition, as neither dispatcher reads it by itself. Gear and Actions made here have the item's
  own source identifier, also where all it converted to is a spell it casts. `AttunementRequirement` is refused on an item without
  gear (a potion), as the sheet attunes to gear alone.
- **Notes.** A patched Action loses its "not automated" note, `narrative` gives the informational "narrative: ..." one, and
  `byHand` replaces what the readers noted of the text.
- **Refused whole.** Everything an entry makes goes through the engine's validators (`problemsOf`, which also reads the
  Actions in Triggers, effects and lasting areas); one problem and the item stays as it was, reported by the run.
- **Tools.** `authored-work.mjs` writes the work list (one entry for each distinct text with something by hand, in
  batches, and the converted items); `authored-check.mjs <file> --items <dump> [--explain]` tells an author in seconds what
  would be refused, what no SRD rule uses there (a misspelt key, fact, tag or domain does nothing without a sound), what
  the item has twice, pools nobody grants (a branch of `costs.anyOf`, or of a choice's `cost.anyOf`, may pay from another item of the dump), names in
  `hasFeature`, `whileFeature`, `itemCount` and `item-count` that are no source identifier of the dump or the SRD, an item that
  needs attunement but converted to a feature, which nothing gates, and what the item sheet shows only as JSON. A custom
  status that only a predicate names is taken as given by hand or by another item, unless it is this item's own or nearly another word. A word the engine reads that no SRD
  rule has goes in its `ALSO_...` lists, from the code that reads it. Parts are read where they end up: what a choice's
  option adds as its Action's own rows, a carried or summoned area as an Action's, a granted Action as an Action. A save or
  damage is there twice only in two Actions or rules, not in the options or the area of one, nor in options of both, nor where each answers another event or asks something
  else first (`requires`, a Trigger's condition).
- **Chosen values.** A rule that holds a choice's `{{token}}` (`bindChoice`) is judged with a value that choice can give, as
  it is when it lands, so a chosen number may stand in an effect's rule; a token no choice writes there is refused, as is one
  where the engine writes none (an enchantment's rules, what the choice's own options add).
- **Shapes that do nothing.** `authored-lints.mjs` is the check's table of shapes the engine takes and ignores where they
  stand (a reaction's `data.predicate`, a Trigger on an event nothing answers, a RollMode domain nobody reads, dice as an area's
  duration, a Modifier asking for a fact of the roll, a healing row's `predicate`, a `match` key no event is matched by,
  `around.affects` "allies", an area in a reaction, a fact its event does not tell, a component no part of the Action is named by,
  keys the normalizer drops, a Modifier on `speed` without `resources.movement.max`, which leaves walking Speed as it is, `lostOnHit`
  on a choice that lists weapons and no ammunition, `id:`, `attack:`, `cost:` and `range:` tags on a reaction's event, a pool only
  gear grants asked for as that gear is put away) or that
  refuse more than their text says (`multiple` targets without `minSelections`, `notSelf` on an area). When a reader learns to read one, its row goes. The test holds the table against
  the SRD packs, where three Actions show one: two radial areas with range self (Bag of Beans, Whelm) and one that spends a
  chosen amount and is offered with an empty pool.

**The four books with their authored rules (2026-12-25).** These replace the by-hand counts in the tables above:

| Package | Items: automated / manual / features / gear |
| --- | --- |
| Book One | 1510 / 21 / 37 / 527 |
| Book Two | 1784 / 15 / 41 / 570 |
| Book Three | 1462 / 0 / 2 / 497 |
| Book Four | 1232 / 3 / 2 / 473 |

"Automated" does not mean complete: what an item's text says beyond it is in its `text: ... (by hand)` notes.

**Written again on 2026-12-29** with that day's general parts. No entry was refused or skipped, and items with something by
hand fell to about 21, 21, 0 and 10. All 8,381 documents of the four books open live with no error, and 38 items were played. An
entry may also set an Action's `flags` (`castOption`, `rollModeOffer`, `freeCast`, `slotRecall`, `damageTwice`, `trained`).
A wand or rod filed as a consumable becomes gear with its Actions, so it can be attuned to. A second reading of every entry
against its text is not done.

shortcut: features and creatures' items are not in the work list.
`convert-dnd5e-module.mjs` and the work list share `module-conversion.mjs`. Tests: `test/authored.test.mjs`.

### Common monster traits (G5)

A feature is matched by its dnd5e identifier (or its name) and gets the rules of that trait:
- **Magic Resistance:** Advantage on saves against magical effects: every spell, and any Action tagged `magical`. A
  magic item's Actions (dnd5e's `mgc` property) are tagged `magical`.
- **Pack Tactics:** Advantage on attacks while one of the creature's allies, not Incapacitated, is within 5 ft of the
  target.
- **Regeneration:** its healing at the start of each of its turns, on the terms its own text sets: "at least 1 Hit
  Point", the damage types that stop it for a turn (Acid or Fire for a Troll, Fire or Radiant for a Revenant), and
  "dies only if it starts its turn with 0 Hit Points and doesn't regenerate". Its healing activity is the trait's,
  however dnd5e activates it ("special" or "turnStart"). A Vampire's does not work in sunlight; running water is
  the GM's to track (maintainer, 2026-10-15).
- **Flyby:** no Opportunity Attacks when it flies out of reach (`AvoidOpportunityAttacks` for `fly`).
- **Daylight and Darkness** (spells): lasting areas for their duration that shed sunlight (bright over its area,
  dim 60 ft beyond) or darkness. Each ends the other kind it overlaps: Daylight ends Darkness of level 3 or lower,
  Darkness ends spell light of level 2 or lower. "Cast on an object" makes the area follow the Token at its center.
- **Evasion:** an Agility save that halves takes none on a success and half on a failure, unless Incapacitated.
- **Sneak Attack:** once per turn, its dice (by Rogue level, or a stat block's own) of the weapon's damage type, on a
  hit with a Finesse or ranged weapon, with Advantage or with an ally beside the target and no Disadvantage. Its
  damage activity is the trait's.
- **Extra Attack** (and Fighter's Two and Three Extra Attacks): one more weapon attack each time the creature pays
  for one with the Action. Natural weapons and Unarmed Strikes count.
- **Sunlight Sensitivity, Sunlight Weakness, Sunlight Hypersensitivity:** Disadvantage in sunlight on the rolls the
  text names: attack rolls and ability checks (2014: Perception checks), or all D20 Tests. Hypersensitivity also deals its
  damage when the creature starts its turn in sunlight. So does a 2024 Vampire Weakness (2026-10-23); its
  Running Water damage stays a note (no water on the map). A Vampire's Regeneration does not work in sunlight.
- **Legendary Resistance:** a pool of the creature's uses ("3/Day", from its stat block). A failed save may succeed
  instead, spending one; its controller is asked unless its setting says Always or Never.

Converted on 2026-10-14, the SRD has Legendary Resistance on 32 creatures, Magic Resistance on 34, Pack Tactics on 18,
Flyby on 6 and Regeneration on 4. The book packages convert the same way.

### The monster toolkit (G4)

- **Attack riders (2026-10-24):** an attack's own save on the creature it hits ("it is subjected to the following
  effect": a Ghoul's Claw) rolls on each hit, automatically (reactions.md).
- **Multiattack** (named attacks, 2026-10-15).
  - Its text names its attacks: "makes three Rend attacks", "one Bite attack and two Claw attacks", 2014's "three
    attacks: one with its bite and two with its claws".
  - Multiattack costs the Action and fills a pool per named attack, "Multiattack (Bite)" 1 and "Multiattack (Claw)"
    2. The pools start empty and empty at the start of each turn.
  - Each named attack costs a use of its own pool, or the Action. An attack it does not name costs the Action.
  - "Two attacks, using Scimitar or Shortbow in any combination" is one pool those two attacks share; so is
    "two Claw or Nightmare Ray attacks" (2026-12-27).
  - Each alternative ("two Greatclub attacks, or it makes two Javelin attacks") is a Multiattack Action of its own:
    "Multiattack (2 Greatclub)" and "Multiattack (2 Javelin)". "Three Radiant Sword attacks or uses Holy Burst twice" is
    two Actions as well, the second filling only that use.
  - "...and uses Constrict" (or "either A or B", "uses Antennae twice") gives that Action a use of its own for the turn.
    A Multiattack making no attacks ("uses Eye Rays three times", 2014 "uses Fire Ray twice") is that use alone; the
    results another Action draws (Eye Rays' rays, `useAction`) are that Action's, not its own. A Legendary Action whose
    whole text is "The <creature> uses <Action>." (a Beholder's Glare, a Kraken's Storm Bolt, a Mummy Lord's Glare)
    fills a one-use pool that Action, by its exact name, may be paid from.
  - "It can replace one attack with a use of (A) Sleep Breath or (B) Spellcasting to cast Scorching Ray" gives those
    Actions another way to pay: the replacement plus one of the attacks it may replace, besides their own costs (a
    spell's uses). "Replace the Claw attack" allows only the Claw's; "replace any attack" allows as many as it makes;
    "replace two attacks with a use of Sleep Breath" is one use that costs two of them.
  - When its text names no attacks, any of its attacks may be each of them, from one pool. What it names but the
    creature has no Action for ("and uses Frightful Presence") is used by hand.
- **Spellcasting.**
  - A cast activity becomes its spell's Action, converted with the creature's save DC and casting ability.
  - It costs the activity's activation and its own uses ("2/Day each"), or an item's charges, never a slot.
  - One cast above the spell's level (an Archmage's Lightning Bolt at 7th, 2026-10-22) is cast at that level: its slot
    choice becomes a single fixed level (`fromCast`, answered by the authority, never asked), so its scaling applies
    (12d6) and the cast's `castingLevel` is that level (an option's `metadata` now reaches its selection).
  - dnd5e's cached copies of those spells are left out.
  - A book's creatures and items may cast another installed book's spells (2026-10-22): the book converter reads the
    spells of every other dnd5e book module found in the Data folder too (a Monster Manual Death Knight's Player's
    Handbook spells). A spell from a book that is not installed stays a manual Action.
  - A creature's spell finds the tables its text links (2026-10-24): a Glabrezu's Confusion rolls its behavior each turn.
  - A cantrip's later activity (Dancing Lights' Move Lights) no longer says it sustains nothing (2026-10-24); it goes on with
    its first's concentration.
  - A cast keeps every Action of its spell (wave E CS, 2026-11-22; `castSpell`). Each of the spell's other Actions (Wall
    of Ice's Panels beside its Globe, Scrying's eight other forms, Gate's other portals)
    is another cast of it: `<item>: <spell Action>` on an item, the spell Action's name on a creature, with the first's
    costs (the same pool: "1/Day each", a staff's charges, a Helm of Brilliance's gem through `TEXT_POOLS`), DC,
    casting ability and level rules. On a creature only the first keeps the stat block's section; the others take the
    spell's own timing (the Green Hag's Bonus Action Move Lights). The pool's `GrantResource` rides on the first; the
    others only spend it. A later use is carried as the spell's own, at its own timing and cost with no pool (the
    "Caster-granted actions" decision): one that spends a pool the cast fills, one that requires the cast's marker,
    one dnd5e spends no slot on (`metadata.followUp`: Dispel Evil and Good's Dismissal, Hunter's Mark's Move Mark,
    Detect Thoughts' Probe Deeper, whose text gives it "on your next turn" though dnd5e spends a slot: `laterTurnUse`,
    requiring the marker its cast leaves on its caster, not begun this turn, as Telekinesis (Again) does, so a Potion of
    Mind Reading's drinker probes deeper too,
    Prismatic Spray's Indigo save, which spends no Helm gem), and one that moves an area one of the cast's Actions
    leaves (Moonbeam (Move), its `moveArea.of` re-pointed to that Action's cast). It keeps its own notes. A
    concentration spell's later use is offered only while the spell runs (`gateFollowUps`, below), here and on the spell
    itself. shortcut: a later use of a spell with no concentration (Create Undead's command, Faithful Hound's move) is
    offered without the cast; upgrade when its cast leaves a marker for its duration. One of those with no cost of its
    own would be free and unlimited, so it stays by hand (`cast: <it>, with no cost of its own, is by hand`). Where the text gives "the effect of" the spell (Potion of Mind Reading), the drinker gains
    the first Action only and the note `cast: only <first> is offered; <others> is (are) by hand` stays. An item whose
    cast is its only activity spends one of the item's uses on it though dnd5e's activity spends nothing (Cape of the
    Mountebank's 1/dawn Dimension Door, a Succubus's Recharge 5-6 Charm). Other uses of the same read: a homebrew
    wand of a spell with two shapes, a creature's 1/Day Wall of Fire cast as a ring.
- **Limits only the text gives (2026-12-27, `withLimitsInText`).** dnd5e leaves some items' limits to the table. A single use
  with no recovery comes back on a Long Rest when its text says "again for 24 hours" or "for 1d12 hours" (Ring of Djinni
  Summoning, Wings of Flying, Well of Many Worlds). "Until 10 days have passed" (Rod of Security) is 10 uses, all spent at once,
  one back on each Long Rest, as dnd5e counts an Onyx Dog's 7 days. "Once either spell is cast ..., that spell can't be cast from
  it again until the next dawn" (Helm of Telepathy) gives each spell a use of its own.
- **What only the text says about using an item (2026-12-28, `withUseInText`).** Where dnd5e's data says something else, the
  item follows its text: attunement its opening line asks (Crystal Ball of True Seeing); a consumable's one use spent
  (Potion of Longevity) and "Once the bands are used ... until the next dawn" as one use a day (Iron Bands); a magic potion
  drunk as a Bonus Action; "Applying the oil takes 10 minutes" as a `longUse` (Oils of Etherealness, Slipperiness, Sharpness);
  and how long its one effect lasts ("For 1 minute after you drink this potion", "have the Invisible condition for 2d4
  minutes", which is rolled as it lands). By hand: a Philter of Love's wait for the first creature seen,
  and the hour an Oil of Sharpness lasts (a binding has no time limit).
- **Items that bind a creature (2026-12-28, `bindingOf`, `withBinding`).** A Chain, Rope, Manacles and Dimensional Shackles take one
  creature within 5 feet with a condition and of a size their text asks (`targeting.eligible`). The hold carries its ways out:
  "Escaping the Chain requires ..." is `escapeDC`, "Bursting ..." a second skill with its own DC (`escapeSkillDCs`), so dnd5e's
  Escape and Burst checks, its user's, are no Actions. Rope has no activity for binding, so it gets "(Bind)" on its knot's
  check. "Once every 30 days, the bound creature can make ..." bars a failed try for 30 days and destroys the shackles on a success.
  `releaseOf` also reads "using a Bonus Action to repeat the command" (Rope of Entanglement) and "can take a Utilize action to
  remove them". By hand: legs bound or not, Manacles fixed to a wall, their key and lock, who else may remove the shackles.
- **Bonuses on some checks only (2026-12-28, `situationalCheckRules`).** "a +5 bonus to Strength (Athletics) checks made to climb or
  swim", "Advantage on Wisdom (Perception) checks that rely on sight": worn equipment gives them with `onlyWhen`
  (rule-elements.md), in place of dnd5e's bonus on every such check. Eyes of Minute Seeing's 1 foot of Darkvision is left out.
- **An unknown spell on a check (2026-12-28, `unknownSpellCheck`).** "expend a spell slot of the spell's level ..., make an
  Intelligence (Arcana) check (DC 10 plus the spell's level)", a success costing the property until a rest and a failure
  "rolling on the following table" (Hat of Many Spells), is one "(Unknown Spell)" Action. The spells its table names are no
  uses of the item. Its slot choice sets the check's DC (`effectsByResourceId`, `set-check`). It spends its one use, and a
  `test.resolved` Trigger gives that back on a failed check while it draws the table (`restores`, `draw`). A result giving a
  condition gives it; any other is named on the card, a nested "rolling 1d10" split into its own results where the totals
  share out evenly. By hand: the spell cast on a success, and those named results.
- **A spell's mishap to its caster (2026-12-28, `casterMishaps`).** Damage the text deals "to you", or to "you and any
  creature traveling with you each", is a follow-up with no slot and no cost, though dnd5e has it cast the spell. Dimension
  Door's hits its caster when nobody is targeted, else up to two creatures within 5 feet, never an enemy; also a Lich's, a
  Spirit Naga's and a Cape of the Mountebank's. Meld into Stone, which dnd5e gives only its damage, gains its Cast
  (`missingMeld`): it spends the slot and leaves a marker for 8 hours. Its two damage Actions, partial and complete
  destruction, need that marker, end it and give Prone; they keep the document ids they had before the Cast, which has a new
  one, so Refresh items updates them in place (their names stay). By hand: using the damage when it happens, a passenger taking it
  (target both), and what the melded caster can sense and do.
- **Areas that take sides (2026-12-28).** "Choose up to six creatures in a 30-foot-radius Sphere" (Mass Cure Wounds, a Staff of
  Healing's too) asks for at most that many (`chosenUpTo`). "ends its turn there, you can force that creature to make" (Conjure
  Woodland Beings) spares its caster's side later on and asks at the cast (`FORCES_IN_AREA`). Holy Aura's cast asks which
  creatures it protects. By hand: its Emanation going with its caster (one who comes in later gets nothing, one who leaves
  keeps it), and its caster's own protection.
- **Spell facts from the text (2026-12-28).** "You gain the Invisible condition at the same time that an illusory double of you
  appears" (Mislead) is that condition on the caster beside the summon, ending as Invisibility does (`summonerCondition`).
  "take 6d6 Psychic damage and have the Incapacitated condition until you finish a Long Rest" (Contact Other Plane) is a
  marker with `restsLeft: 1` and the condition, which ends with it (`failedUntilLongRest`); Greater Restoration ending it is
  by hand. "a willing creature you touch has Darkvision with a range of 150 feet" replaces dnd5e's 120 (`darkvisionRange`).
  Acid Arrow's later damage grows with the slot (`slotGrowth`), the black dragons' with the level they cast it at.
- **Effects only the text gives (2026-12-27).** A potion "under the effect of the Bless spell" whose only use leaves out its one
  effect gives it with that use (`withEffectInText`: Potion of Heroism). Gear that turns its wearer Invisible "until the ring is
  removed or until you take a Bonus Action to become visible again" gets both Actions (`turnsWearerInvisible`): the condition ends
  with its item (`itemGone`), and the second Action ends only the one that ring gave (`ends.tags`). shortcut: a Ring of Free Action
  keeps off every Paralyzed and Restrained, not magic's alone, as Freedom of Movement does.
- **Uses.**
  - Each activity with uses has a pool of its own.
  - "Day" and "dawn" recover on a long rest.
  - Recharge is rolled at the start of the creature's turn.
- **Item references** by name (`[[/item Rend]]`) keep their name in descriptions.
- **Summons** (2026-10-15). A summon activity summons its creature from the converted creature packs. Several
  creatures become a choice. It lasts the spell's duration in rounds, or while the caster concentrates.
  - What its creature gains with the spell's level comes too: Hit Points, AC, and attack and save damage
    (companions.md). Since 2026-10-22 those may use its caster's numbers: its spellcasting modifier (Arcane Sword's
    damage), its Hit Point maximum (Arcane Hand's Hit Points) and the levels above the spell's (`@scaling`: Conjure
    Elemental's 1d8 per level). A sum ("modifier + 2d12", Conjure Fey's) becomes a Modifier worked out with the caster's
    numbers and an ExtraDamage for its dice. A Dancing Sword's wielder modifier and Find Steed's Hit Dice and healing
    stay by hand.
  - The activity's own effects become `summon.rules` (`summonGrants`, 2026-12-27): the flying Find Steed, the Horns of
    Valhalla, the Onyx Dog, the Chain Master's familiar, and a Treant's trees, which "lack this action" by a Forbid on it.
    The swimming familiar's effect is the flying one's in dnd5e; its text's Swim Speed is used. A Treant still animates one
    tree of its "up to two" at each use, and that they can't speak is by hand.
  - A summoned creature's own damage may name the level it was summoned at and its summoner's spellcasting modifier
    (dnd5e's `@flags.dnd5e.summon.level` and `.mod`: an Animated Object's Slam, "(level − 3)d6 + Strength + the
    summoner's modifier"). They convert to `summon.level` and `summon.mod`, which the summons adapter writes in as
    numbers on its Actions when it appears (`withSummonNumbers`). Live: a Large Animated Object summoned at 6th by QA
    Wizard (+2) had a Slam of 3d6 + Strength + 2.
  - A weapon attack's `@mod` is its own ability's (dnd5e's blank: Strength in melee, Dexterity at range), never a
    spellcasting modifier (a Chimera's had read one it doesn't have). A non-spell save's is dnd5e's SaveActivityData
    ability: its DC's ability, else its first save's (a Vampire's Bite, 1d4 + Charisma), its text's average the same; a
    spellcasting DC's stays the spellcasting modifier, as a spell's always does. Known departures from the SRD 5.2 book,
    following dnd5e's data (a Constitution DC): the Horned Devil's Infernal Tail rolls and reads 9 (1d8 + 5), the book
    10 (1d8 + 6); the Wight's Life Drain 7 (1d8 + 3), the book 6 (1d8 + 2). The converter has no per-creature correction.
  - Left by hand:
    - a creature chosen by Challenge Rating (Find Familiar);
    - a count from a formula;
    - a creature not converted;
    - healing and Hit Dice by level, or formulas of anything but the level;
  - A summoned spirit's Multiattack, "a number of attacks equal to half this spell's level", is a pool of half the
    level it was summoned at (`flags.wildpath.summonLevel`, set on each summoned creature).
- **Pushes and pulls** (2026-10-15). An Action with an attack or a save whose text pushes "N feet (straight) away
  from" its source, or pulls "N feet toward itself" (or you), gets `push` (areas.md, "Forced Movement").
  - "If the target is a Large or smaller creature" becomes its `maxSize`. A push in "Success:" text is on a success.
  - Text with two distances, or a pull toward something else (Control Water's whirlpool), is left to the GM.
  - 15 SRD Actions push or pull, from Thunderwave to the Balor's Flame Whip.

### Classes and origins (G8, 2026-10-15)

dnd5e classes, subclasses, species (races) and backgrounds become WildPath class, subclass, species and background
Items (`convertProgression`), in **SRD 5.2: Classes and Origins** (`srd-classes`: 12 classes, 12 subclasses, 14
species, 4 backgrounds) and each book package's own `classes` pack.
- **Fields.** A class's identifier, Hit Die, primary abilities (for the multiclassing warning), prepared spells by
  level (its `max-prepared` scale) and spellcasting (an
  Artificer rounds up like a half caster; third casters and pact magic are not converted); a subclass's class; a
  species' size.
- **Feats** keep their dnd5e category in `flags.wildpath.source.feat` (`origin`, `general`, `fightingStyle`,
  `epicBoon`), so an Ability Score Improvement can offer the feats it allows.
- **What each level gives** (`advancement`, level 0 for a species or background at creation):
  - `grant`: the features it gives, as the converted Items' uuids (a magic item's gear, which brings its Actions);
  - `choice`: a choice of `count` features from `items`;
  - `trait`: skills, saves, armor, weapons, tools and Weapon Mastery to grant or choose (`skills:athletics`,
    `saves:might`, `armor:heavy`, `weapons:martial`, `masteries:martial:*`, `masteries:melee:*`), some only for the original class
    (`classRestriction: "primary"`) or when multiclassing (`"secondary"`);
  - `improvement`: ability increases (`points`, `cap`, the `abilities` allowed, `fixed` ones, `max` when above 20), or a feat
    for a class's with points;
  - `subclass`, and a species' `size`;
  - `equipment` (2026-12-27): a class's or background's starting equipment, from dnd5e's `startingEquipment` groups and
    `wealth` (`startingEquipment` in the converter). A tool or focus of its creature's choice lists the Items of that kind
    (`FOCUS_ITEMS` for the foci). A background's data leaves its option's gold out, so its text gives it (`equipmentGold`).
    A link by a retired id (the Soldier's Traveler's Clothes) is found by its label; one no Item matches is noted (a
    Wizard's Spellbook). A choice between single Items is one Item to pick; one with a set or a count in it (2014: chain
    mail, or leather armor, a longbow and 20 arrows) makes an option of each alternative. A book's link to an SRD Item gives
    the SRD pack's gear, as the SRD run does (`srdItemUuids`). By hand, noted: a rolled wealth, an Item that asks for proficiency, any
    weapon or armor of a category (2014 classes).
- Hit points (from the Hit Die) and scale values (the features' own tables) need no entry. Languages are trait keys
  (`languages:elvish`, pools `languages:standard:*`, `languages:rare:*`).

### Equipment and magic items (G7, 2026-10-15)

dnd5e equipment, consumables, tools, loot and containers become WildPath gear (`type: "gear"`), carried but not
equipped. Equipping it (`system.active`) turns its rules on.
- **Armor** gets an `ArmorClass` rule (rule-elements.md): its AC plus its magic bonus, with the whole Agility
  modifier for light armor, up to 2 for medium, none for heavy. A Shield is a `defense.ac` Modifier.
  - A Shield's bonus "against ranged attack rolls while you wield this Shield" is a second one with the predicate
    `{tagsAny: ["ranged"]}` (`rangedArmorBonus`: Arrow-Catching Shield).
  - Heavy armor's Strength requirement is a Speed Modifier: -10 feet below that Might score.
  - Armor that gives Disadvantage on Stealth has a `RollMode` on `check.stealth`.
  - Magic armor naming only its base (Dwarven Plate) gets that armor's kind. Armor of any kind ("Armor, +1, +2, or
    +3", Mithral Armor) is a template Action binding the creature's armor (inventory.md, Item enchantments); Mithral
    Armor's binding drops the armor's Strength and Stealth rules (`dropsRules`).
- **Worn magic items** carry their passive effects' rules (a Cloak of Protection's +1 AC and saves). Disabled
  effects, which dnd5e uses for variants, are left out. Features get their passive effects' rules the same way
  (Unarmored Defense, the Defense fighting style).
- **House text** (`houseText`): where WildPath's rule differs from the book, the text says what WildPath does. The
  Defense Fighting Style's +1 AC needs no armor (maintainer, 2026-10-15: too weak to need it), so its armor clause
  is dropped. dnd5e's own notes in any text ("Foundry Note": how its activities are set up) are dropped too
  (`withoutSystemNotes`); a curse's secret section stays.
- **AC calculations** in effects become `ArmorClass` rules: Mage Armor, Draconic Resilience, and the Barbarian's,
  Monk's and College of Dance's Unarmored Defense.
- **Hover (G6).** A creature's fly Speed keeps dnd5e's hover (`GrantMovement` `hover: true`), so it does not fall
  when knocked Prone (21 SRD creatures).
- **Area heights (G6).** A Cylinder keeps its height (`area.height`), as a wall does; a circle lies on the ground
  (height 0). See areas.md, "Elevation".
- **Spells cast from items** are the spell's Action, named after the item ("Wand of Fireballs: Fireball"). They
  spend the item's charges, and use its own save DC when it has one (DC 15), else the user's spell save DC.
  162 SRD Actions. One dnd5e scales by the charges spent (`chargeLevels`, 2026-12-27: the Wands of Fireballs, Lightning Bolts
  and Magic Missiles, the Necklace of Fireballs, Eyes of Charming, the Staff of Healing's Cure Wounds) asks its level: a
  `select-one` choice with an option for each charge above the first, which it adds to the Action's cost, `maxValue`
  leaving out what the pool can't pay.
- **An item's Actions come with it.** Its gear lists them (`flags.wildpath.grants`, ids in its own pack). Adding
  it to a creature from the compendium adds them too, marked `flags.wildpath.grantedBy`, and deleting it deletes
  them (`WildPathItem`).
- **Armor kind (G8).** Armor and Shields keep their kind in the gear's `armor` field (light, medium, heavy, shield),
  which armor training reads; magic armor "of any kind" has none.
- **Checks (2026-10-18).** An item's check activity (Thieves' Tools, escaping Manacles or a Chain, a Grappling Hook)
  becomes its user's own check (`definition.check`, `checkOf`): its ability, or the first skill it names, and its DC.
  The card shows success or failure. A spell's check stays by hand, because it is its target's (Maze's is its target's
  escape, read as a `banished` hold since wave E C7).
  - A tool Item's check names its tool (`check.tool`, from its `baseItem`, else its name; 2026-12-27), so its proficiency
    counts. A tool choice keeps its category (`tools:music:*`).
  - The census row fell from 179 to 10; automated SRD Items went from 522 to 607, and the Player's Handbook's from
    400 to 475.
- **Saves and attacks with nothing else converted (2026-10-18)** still roll: Command, Counterspell, Zone of Truth, a
  Net. The card shows who saved or was hit, and the description says what follows. They used to be left as a cost
  with no roll. The note "rolled (save); what it does is by hand" puts them in the census row "rolled, consequences by
  hand" (374 saves, 45 attacks). Automated SRD Items went from 607 to 690, and the Player's Handbook's from 475 to
  549.
- **Speed multipliers (2026-10-18).** dnd5e 2024 scales Speed with `movement.multiplier`:
  - Haste ×2, and Slow and Spirit Guardians ×0.5, change the walking Speed, as `movement.walk` multiply already did.
  - ×0 (Power Word Stun, Haste's Lethargy) caps movement at 0, which stops every Speed.
  - shortcut: other multipliers leave fly and swim Speeds alone.
- **Damage bonuses in dice (2026-10-18)** become `ExtraDamage` on each hit of that kind of attack: Divine Favor's
  1d4 Radiant, Enlarge's 1d4 (the weapon's own type). Penalties in dice (Reduce's −1d4) and Rage's level-scaled bonus
  are left to the GM.
- **Areas that keep acting (2026-10-18)** become lasting areas (`lastingArea`), by their 2024 wording: "a creature
  also makes this save when it enters the area or ends (starts) its turn there".
  - Covers Moonbeam, Web, Cloudkill, Wall of Fire, Insect Plague, Incendiary Cloud and Spirit Guardians, and the items
    that cast them: 26 SRD Actions.
  - The area lasts the spell's duration and ends with its concentration. Its trigger repeats the save, damage and
    effects on the creature, at most once per turn.
  - Spirit Guardians ("you can designate creatures to be unaffected") spares its caster's side.
  - One whose wording is "enters it for the first time on a turn or starts its turn there", with nothing when it
    appears (2024 Sleet Storm, Web, Zone of Truth), has no save of its own when cast: a creature already inside saves
    as its turn starts (2026-11-07). Its triggers carry what the cast ends; a cast that does nothing ends nothing.
  - "at the end (start) of each of your turns ..., each creature ... in the area makes a <ability> saving throw" (2024
    Earthquake and the Earth Ring's copy) repeats the cast's save and effects as its caster's turn ends (starts): a
    trigger with `turnOf: "source"`, beside the cast's own save (2026-11-22, wave D EQ1). "each creature on the ground
    in the area" gives the area a ground band (`elevation: {bottom: 0, top: 0}`), so a flyer is not reached. Its
    fissures and structures stay by hand.
  - "its Concentration is broken" or "lose(s) Concentration" (2024 Earthquake, Sleet Storm, the Tarrasque's
    World-Shaking Movement) breaks its targets' concentration: `ends: {concentration: true}`, with `on: "failure"` when
    it has a save (2026-11-22, wave D EQ2; `concentrationEnds`). Both lasting builders copy it into the area's trigger
    Action beside the save (a repeat activity's own, else the cast's); a cast that does nothing as it appears (Sleet
    Storm) and an unsaved repeat (Wall of Fire's) do not carry it, as `ends` without a save reaches every creature. A
    creature's turn aura and its own turn's Trigger carry it too. Not a sentence naming another save (the Thunderous
    Greatclub's Constitution save, by hand), nor one naming any save for an Action with none, "you lose", "can't
    (cannot, doesn't) lose" or "your Concentration", nor an attack's.
  - A higher slot's dice reach the repeat too, for the area's whole life: the slot's scaling applies to the triggers'
    damage (same ids), and the Region stores the configured definition (2026-10-18).
  - Live (2026-10-18): QA Caster's Moonbeam at 3rd level hit the Bandit Captain for 10 and left a lasting Moonbeam
    for 10 rounds, with the caster concentrating. At the end of the Captain's turn it saved again and took 8 (2d10), the
    base level's dice, which was the bug. Fixed: the stored repeat is 3d10, and the turn's end rolled 3d10 = 21.
  - An area its caster can move ("you can take a Magic action on later turns to move the Cylinder up to 60 feet") gets
    a second Action, "Moonbeam (Move)", costing that action, with `moveArea: {of, distance}` (`moveAreaDefinition`).
    Only Moonbeam has that wording in the SRD.
  - Something with no duration of its own (a flask of Oil) is not a lasting area.
- **Area reads (2026-11-28, wave E C1, srd-area-reads).** Twelve SRD documents and two item copies of the walls'
  Panels:
  - A creature's own areas (`ownCarriedArea`, feats only): a passive radius utility from itself on a feat whose text
    makes Difficult Terrain is a `CarriedArea` of that terrain (Aberrant Ground; areas.md); a 2014 radius save from itself
    on such terrain ("is doughlike difficult terrain. Each creature that starts its turn in that area must succeed on a DC
    10 Strength saving throw or have its speed reduced to 0 until the start of its next turn") is that `CarriedArea` with
    the save as its `turn.started` (`turn.ended`) trigger, the failure's words (after "or", and the sentences after it) read as
    `effectTextRules`' failure words when every one is read: "have its speed reduced to 0" is `ResourceCap movement 0`
    until the start of its next turn, else a marker noted by hand. It is tried before a turn aura (2026-12-06, leftover read-around-book); "The first time it enters a
    creature's space on a turn" is a 0-foot `CarriedArea` with `includesSpace` and a `mover: "anchor"` entering trigger,
    once a turn, holding that activity's damage (Fire Form). "can enter a creature's (an enemy's) space and stop there"
    is `occupancy.enter` (`occupancy.enter.hostile`: Water Form, the Invisible Stalker's Air Form; Q155 (c) default).
  - Behaviour rows (`textRowDraw`, in `convertActivity`): a save that does nothing itself but "rolls 1dN to determine
    what it does", followed by rows "a–b. text" tiling the dice, is a draw for each target (`draw {formula, choiceId:
    "behavior", perTarget: true}`), each row a custom effect for the current turn on a failure: "does nothing" caps
    Action, Bonus Action, Reaction and movement at 0, "takes no action or Bonus Action" those two, the rest is noted by
    hand (Gibbering; Q155 (a) default: its creature rolls). Any save Action or Trigger reads them; an aura's "Roll dN"
    utility is folded. A gap or an overlap leaves it passive. 2014 prose rows ("rolls a d8 to determine what it does
    during its turn. On a 1 to 4, the creature does nothing. On a 5 or 6, ...") are read the same, each row its first
    sentence, when no numbered row is found; what its failure says beside the roll ("can't take reactions until the
    start of its next turn and rolls") is noted by hand (2026-12-06, leftover read-around-book). Its tiling and choice (`rowsTile`, `drawnChoice`) are shared with `drawnOptions` and
    `numberedDraw` (S10); `textRows`, with its prose fallback, is `textRowDraw`'s alone.
  - A set trap (`gearTrap`): "As a(n) Utilize/Magic/Bonus action, you can set" and a passive save "A creature that steps
    on (moves onto, enters) ... must succeed on ... saving throw or ..." is `trapDefinition` at that action's cost and
    the trap's own use (one trap, one set trap), within 5 feet, springing once (`once: "area"`); its failure clause is
    what its effect reads, so "Speed reduced to 0" is `ResourceCap movement 0` until the start of its next turn (Hunting Trap (Set)). A DMG trap tier still
    re-arms. The chain tether, taking the trap up again (giving its use back) and a hidden trap's visible Region stay
    by hand (a "trap:" note).
  - A held zone (`heldEffects`): a utility spell's area whose text says creatures "have the X condition while
    (entirely) inside it", one "inside the Sphere has Immunity to X damage" or "Casting a spell that includes a Verbal
    component is impossible there" is placed from its template as a lasting area with one entering trigger, no save,
    holding the condition, `silenced` and a custom GrantImmunity effect while inside (`leavesArea`) (Silence).
  - Panel walls (`sectionedWall`): a utility spell's `wall` template whose text says "If the wall cuts through a
    creature's space when it appears, the creature is pushed to one side" is a lasting wall: "AC N and N Hit Points per
    inch of thickness" gives panel sections of the template's size and that many Hit Points per inch of its width
    (Wall of Stone: 180 and 90); "It is immune to all damage" none; "An Invisible wall" blocks movement only. "can't be
    dispelled by Dispel Magic" is `dispellable: false` on any lasting area (`lastingArea`; Wall of Force's Panels). Its Sphere or Globe
    is a 10-foot area that bars moves, attacks, spells and damage both ways (2026-12-30), without panels; Wall of Stone kept for
    its full duration is `permanent` (2026-12-30); enclosing a creature stays by hand (an "area:" note).
  - Census: SRD real gaps 167 to 167 (document-reason pairs; informational 321 to 319): the Hunting Trap's passive gap
    became its "trap:" note. An item's cast copy of a spell carries the whole spell's notes, so Staff of Power's and Cube of Force's Wall of Force gain the Panels' "area:" note beside the Globe's.
- **Area bars and sides (2026-11-28, wave E C2, area-eligibility-bars).** Eight SRD documents (areas.md, "What the
  converter reads"): Antilife Shell (bars both ways, its reach and its press; its marker gone), Hallow (the chosen types
  can't willingly enter; until dispelled), Forbiddance (Create Ward) (a 200-ft cube banded at 30 ft, no teleporting in,
  its passive damage the chosen types' entering and end-of-turn repeat with its Radiant or Necrotic choice; a day),
  Magic Circle (the chosen types can't willingly enter; its gating-nothing save dropped), Conjure Minor Elementals (Cast)
  (Difficult Terrain for enemies only), Nature's Sanctuary (Spectral Trees and Vines) and Rod of Alertness (Plant Rod)
  (held on "you and your allies" only) and Nature's Sanctuary (Move) (`moveArea` of its sibling). Unchanged: Holy Aura
  (no side read; since 2026-12-28 its cast asks which creatures, below), Pass without Trace, Guards and Wards, Flaming Sphere, Antipathy/Sympathy.
  - By hand ("area:" notes): Hallow's Extra Effect and charm suppression, Forbiddance's password, portals and
    permanence, Magic Circle's teleport save, Disadvantage, and charm protection, Conjure Minor
    Elementals' extra 2d8, Nature's Sanctuary's ending on Incapacitated or death and where its Move may take the Cube
    ("within 120 feet of yourself"), the planted Rod (an emanation that goes with its user, its planter inside it) and
    its sense of Invisible creatures; Magic Circle's longer duration at a higher slot ("upcast:"). Since 2026-11-29
    (gap-analysis fw-area-wards) Hallow's and Magic Circle's charm, fear and possession protection and Magic Circle's
    Disadvantage are read (areas.md), as is Protection from Evil and Good's charm and fear protection; the rest of
    Hallow and Magic Circle stays by hand.
  - Census: SRD real gaps 167 to 167 (informational 319 to 318): utility 26 to 22, passive 42 to 41, marker 6 to 5,
    rolled save 6 to 5, while "area:" went 2 to 8 and "upcast" 1 to 2; one concentration note gone.
- **Hit riders (2026-11-28, wave E C4, hit-riders).** A magic weapon's wording becomes existing parts: ExtraDamage, and
  reaction Triggers (`attack.hit` or the `damage.applied` interrupt) whose Action is always inline (`data.action`), so
  no rider is a free Action Item a player could use by hand, `policy: "always"` unless the text gives a choice. No
  engine code names an item. One carrier per document: a template's riders ride its enchantment's Action Item, a
  weapon's its first attack's, so no two Items answer one hit. A passive save activity the sentence names (DC and
  ability) is that inline rider and no Item (`textRiderSave`); a used one keeps its own Item as it was.
  - W1 (`typeExtraDamage`): "When you hit a <Type>( or a <Type>) with (this (magic) weapon|it), (that creature|that
    target|the <Type>) takes an extra NdM (<Type>) damage (of the weapon's type)" is ExtraDamage `<identifier>-<types>`
    on `attack.targetType` (`equals`, or `oneOf`): in the binding with `weapon:{{host}}` for a template (Giant Slayer,
    Holy Avenger), else on each attack's own rules (Sun Blade and its Two-Handed copy, Mace of Disruption, whose dnd5e
    "0" part of that type is dropped). Types come only from the creature-type list, so "a creature" (Sword of Wounding)
    reads nothing; Dragon Slayer's "if the target is a Dragon" keeps its `ENCHANT_TEXT_RULES` row.
  - W2: W1's sentence going on "and must succeed on a DC N <Ability> saving throw or have the <Condition> condition" is
    an `attack.hit` rider on `extra:<W1 id>` (Giant Slayer's Prone).
  - W3: "If (the target|a <Type>) has N Hit Points or fewer after taking this damage, (it is destroyed|it must succeed on
    a DC N <Ability> saving throw or be destroyed)" and "On a successful save, the creature has the <Condition> condition
    until the end of your next turn" is a `damage.applied` interrupt rider on W1's (else the 20's) `extra:` tag,
    `{atMost: {path: "event.data.health.to", value: N}}` and the type's `targetType`: Dead, on a failure when it saves,
    the condition on a success (Mace of Smiting, and Mace of Disruption with its passive save, inline on the first attack).
  - W4: the rest of a 20's sentence (naturalTwentyRule): "and gains N Exhaustion level(s)" is an Exhaustion rider, "you
    gain Temporary Hit Points equal to the amount of <Type> damage taken" a `rider.healing` entry (`appliesTo:
    "source"`, `amount: {damage: [<type>]}`, temporary), both on `extra:<the 20's id>` (Sword of Sharpness, Sword of
    Life Stealing).
  - W5: "When you (attack a creature that has fewer than N Hit Points with this weapon and) roll a 20 on the d20 for
    (an|the) attack roll (made with this weapon)( against a <Type>), the creature must succeed on a DC N <Ability>
    saving throw or (be slain|die)" copies its matching save activity's Action (only that one; `slainRider`) inline as an
    `attack.hit` rider (`hit-rider-slain`) on `enchanted:<binding key>` for a template, else `hit:<item>` (riderTag, on
    its attacks): the d20 (`event.data.attackResults.0.roll.die` at least 20), `targetHealth.value` at most N - 1, the
    type, "<Type>s and <Type>s succeed on the save automatically" as a `not oneOf`, and "wearing either a <Item> or
    <Item> to which you are also attuned" as `whileFeature: [slugs]` (noted: only those identifiers count). The copy
    drops the Action cost, `requires` and damage parts (Hammer of Thunderbolts' Giants' Bane, its 1000 untyped now Dead)
    and keeps its charge (Nine Lives Stealer's Life Stealing). The save makes no Item of its own (no save-or-die Action to use by hand); its GrantResource
    rules (the charges the rider spends) move to the carrier, and a first activity folded this way leaves the document's
    id to no other Item.
  - Vorpal Sword: "roll a 20 ... you cut off one of the creature's heads" with "Such a creature instead takes an extra N
    <Type> damage" is two offered options on `enchanted:<key>` sharing an `onceKey`, "(Cut Off a Head)" (Dead) and
    "(Extra N <Type>)" (`rider.damage`); whether it has a head, is too big or immune, and Legendary Resistance stay its
    chooser's (a "hit rider:" note), and dnd5e's Critical Hit bonus is no longer noted.
  - Homebrew writes the same: a Banebrand template saying "When you hit a Fiend with this weapon, the Fiend takes an
    extra 1d6 Radiant damage and must succeed on a DC 13 Charisma saving throw or have the Frightened condition" gets W1
    and W2.
  - Limits: a rider on `enchanted:<key>` answers every binding of that key (two copies of one template each answer
    either weapon), where rule-elements.md asks a binding's own rider for `weapon:{{host}}`; that waits on the reaction
    provider finding Triggers on an Item's enchantment effects. Nine Lives Stealer's charge is spent on any firing, not
    only a kill. The Hill belt's identifier (`hil-belt-of-giant-strength`) does not open Giants' Bane (noted). Vorpal
    Sword's options are read on a template only.
  - Census: SRD real gaps 164 to 161 (informational 315 to 315): Giant Slayer's, Mace of Smiting's and Life Stealing's
    notes and Mace of Disruption's passive save gone; Hammer of Thunderbolts gains the paired-identifier note; Sword of
    Sharpness's note narrowed to objects, Vorpal Sword's replaced. No document added or removed.
- **A reduction's answer and its zero outcome (2026-11-28, wave E C5, reduce-to-zero-redirect).** Two wording reads
  onto existing parts (reactions.md, "After a reduction"); no engine code names a feature.
  - `reductionAnswer`, after `REACTIONS` and `spellAnswer` (`reactionOf`): a reaction `heal` activity whose condition, else
    its text, says "reduces the damage (it|you) take(s)" is a `damage.applied` before-phase Trigger on itself, `hit`
    and the kind from "hit by a (ranged|melee) attack roll", `tagsAny` from "takes X, Y, or Z damage", and
    `rider.reduceDamage` with the heal's dice and bonus apart (`dice` a plain dice, `bonus` the formula), so the heal is
    gone (2024 Stone Giant's Deflect Missile: 1d10 + its Strength modifier off a ranged B/P/S hit).
  - `zeroOutcomeTriggers` (the passive chain): a passive `save` or `damage` activity, on a document whose own reaction
    reduces (`reactionOf(...).reduces`), saying "reduce the damage to 0" or "(that|the) damage is reduced to 0" in its
    condition or its text, is reaction Triggers on `damage.reduced` in the interrupt phase, on the reducing Item, bound
    by `triggerPredicate` to `event.data.reducers.{self}.to` at most 0 and `.actionId` that reaction's Action id. Its
    Action is the activity's own (cost, save, damage), at one creature picked (`targetChoice: {from: "creatures",
    range}`): "N feet for melee attacks or M feet for ranged attacks" in its range is one Trigger per kind
    (`tagsAll: [kind]`, `-melee`/`-ranged` ids), else its range for the one kind the reduction answers. "can see" or
    "isn't behind Total Cover" is `eligible: seenBySource`; "the same type dealt by the attack", or a damage part offering
    several types (dnd5e's pick in its roll dialog), is `damageTypeFrom: "event"` with no damage-type choice. A
    template with no size is no area. The gate is the activity and a reducing reaction, not the wording alone: Gloves of
    Missile Snaring say "If you reduce the damage to 0" with no such activity, the Ring of Warmth has no reaction.
  - SRD documents: Deflect Attacks (Reduce) and Deflect Energy (Reduce) (two Redirect Triggers each, a Focus Point,
    the Focus DC, 2 Martial Arts dice + Dexterity of the attack's type), Stone Giant (its Reduce Damage a reduction, its
    Save a ranged Trigger: DC 17, 1d10 + 6 Force, 60 ft, seen, free). Unchanged: Gloves of Missile Snaring (both), Ring
    of Warmth.
  - Homebrew writes the same: a Mirror Shield whose reaction "reduces the damage you take" and whose passive save says
    "if that damage is reduced to 0" gets both reads.
  - Limits: `seenBySource` misses a held Total Cover (a swallowed creature) and asks sight of Deflect Energy too (its
    Deflect Attacks' "can see"); several dealt types redirect the first (Q153 default); the premium PHB and MM copies
    keep their notes until reconverted.
  - Census: SRD real gaps 161 to 158 (informational 315 to 315): the three "passive or triggered" notes gone.
- **What an effect does after it lands (2026-11-28, wave E C6a, srd-effect-reads R1-R4, R6-R9).** Wording reads onto
  existing parts; no engine code names a feature.
  - R1: a spell whose activation condition says "immediately after hitting (a|the) (target|creature)" and that dnd5e
    leaves at `self` with no affected type is the creature hit (`range: special`, one target), beside the existing
    creature-type rule (Searing Smite, Ensnaring Strike; Divine Smite and Shining Smite were already).
  - R2 (`turnSaveRepeat`): "At the start of each of its turns until the spell ends, the target takes ... damage and then
    makes a <Ability> saving throw" with "On a successful save, the spell ends", and a save activity of that ability
    with damage, is the first custom effect's own: a `turn.started` Trigger dealing that activity's damage (a table on
    the slot, bound by `bindChoice`) and `metadata.repeatSave: {timing: "turnStart", ability, dc}` with the save's own
    DC (an expression frozen as it lands, B12). The save activity is no Action and the marker note goes.
  - R3: a damaging save with a lasting duration whose document deals damage at the start of each turn gets the wound
    marker beside its damage (`givesLastingSave` counts it; the Horned Devil's Infernal Tail, as the Bearded Devil's).
  - R4 (`restSave`, `restSaveEffects`): "Whenever the <Condition> target finishes a (Long|Short) Rest" with a drain
    ("Hit Point maximum decreases by <dice>") and "Success: The <Condition> condition ends" is a companion effect of
    that condition: a `rest.completed` Trigger on that rest while its creature has it, whose self Action is the save at
    its DC, a failure a drain whose Modifier holds only while the condition does, a success its removal (an Otyugh's
    Bite). shortcut (commented): the companion and drains stay, inert, after the condition ends. Gap F3 (`elapsedSave`):
    "While <Condition>, ... it repeats the save every <N> hours that elapse, ending the effect on itself on a success"
    with such a drain is the same companion on the save Action giving that condition, a `time.elapsed` Trigger every N
    hours rolling that Action's own save; "Hit Point maximum doesn't return to normal when finishing a Long Rest" makes
    the condition hold `resources.health.max` and each drain end on the first Long Rest after (`restsLeft: 1`), as a
    Mummy's curse. The utility rolling the drain's dice ("Max HP Decrease") is no Action (a Death Dog's Bite). A new failure of
    that Action while the condition already lasts drains by hand, noted (an effect has no gate on a condition held
    before its Action).
  - R6: "If the <name> dies, (a|the) swallowed (creature|target) is no longer Restrained" gives the Restrained row
    `metadata.endsWhen: "sourceDies"` (Giant Toad, Behir, Giant Frog); a swallower's damage activity the swallowed
    Trigger reads becomes that Trigger whatever its activation (the toad's was an Action). The frog's "next turn"
    damage is unchanged.
  - R7 (`restatedStatuses`): a passive utility whose dnd5e effects only give statuses another Item of its creature
    applies through a save or attack is a restatement, with no note (`creature.appliedStatuses`; Ooze Cube's Total
    Cover, which Engulf gives). shortcut (commented): the same status is taken to hold in the same circumstance.
  - R8a: a Cube or square dnd5e never places on an activity affecting one creature is that creature (the `path` rule,
    Phantasmal Force's cast; not Oil's Douse Space, a space). `turnFollowUp`: "On each of your turns, ... can deal ...
    damage to the target" on a passive damage activity beside a marker is a follow-up (`metadata.followUp`) at the
    marked creature only (the marker gets its name's `slug`; `targeting.sourceCondition`), on its user's turn
    (`requires` ownTurn), once a turn (its own GrantResource, `recovery: "turn"`); where the target must be is noted.
    A cast copy brings it.
  - R8b (`hitMark`): `hitOffer` also takes a passive utility giving an effect, from its feature's own text; its mark
    gets its name's `slug` and `replacesEarlier` for "only one creature under the effect of this feature at a time",
    and the document's "End <...>" Action gets `sourceCondition` and `ends: {statuses, fromSource: true}` (Quivering
    Palm's Instill and End Vibrations; targeting.md). Its duration in days and other endings are noted.
  - R9 (`bloodiedRoll`): "Whenever the <name> starts its turn Bloodied, roll 1dN. On a K, the <name> goes <state>"
    with "no longer Bloodied" is a `turn.started` Trigger while Bloodied and not in that state, drawing 1dN, K keeping
    the dnd5e effect as a marker (slug of the state) that ends itself at a turn start once not Bloodied (Flesh and Clay
    Golems' Berserk; noted as a draw's result text). A homebrew Cursed Idol's "roll 1d4; on a 1 the holder goes
    frenzied" writes the same.
  - SRD documents: Searing Smite (Damage) (Start of Turn Save removed), Ensnaring Strike (save), Horned Devil, Otyugh,
    Giant Toad (its swallowed damage no longer an Action), Behir, Giant Frog (Restrained row), Gelatinous Cube (note),
    Phantasmal Force (Cast), Phantasmal Force (Phantasm Damage)
    (new), Quivering Palm (Instill Vibrations, new; End Vibrations) and Warrior of the Open Hand's grant list, Flesh
    and Clay Golems. Not built here: the Robe of Eyes' Daylight (R5, its engine part cut) and the Wand of Wonder (R10, C6b).
  - Limits: the wound's and the swallowed creature's escapes, Phantasmal Force's Study check, the golem creator's calm
    and what a berserk golem attacks stay by hand; the premium books are not reconverted. (The wound's escape and the
    Study check are read since wave E C7, below.)
- **Holds on any effect, read from wording (2026-11-28, wave E C7, escape-any-effect reads 1-4 and 6-10).** Each read
  writes a hold key that already exists (action-definitions.md "Escape", areas.md "A hold's body"); no engine code
  names a feature. Read 5 (a spell healing ends a wound) is not here: it is wave E C8's (plan conflict 2).
  - Read 1 (`escapeCheckOf`, on the described text for its two new forms): "The target [or a creature within N feet of
    it] can take an action to try to (detach|escape|stanch|break|free|pull) ..., doing so (by succeeding on|with a
    successful) [DC N] <Ability> (<Skill>) check" (`ESCAPE_TRY`; "A creature ... from itself" only), and "The target can
    take a Study action to ..." with the check in that sentence or the next (`ESCAPE_STUDY`, "against your spell save
    DC" giving `"save"`). The existing form also takes "can try to escape by taking an action to make" (Engulf). A DC
    the text leaves out (a Cloaker's lookup) is its check activity's rolling that skill (`skillChecks`, `activityDC`).
  - Read 2 (`anyRow`): a hold read 1 reads lands on the first row its activity applies when no Grappled or Restrained
    holds (a Cloaker's and a Darkmantle's Blinded, the devils' wounds, Phantasmal Force's Seeing Illusions); "detach
    the <creature>" also gives `escapeEndsAll`.
  - Read 3 (`ENDS_ALL`): "If (it|the check) succeeds, ..., and the spell ends" and "On a successful check, the target
    escapes" give `escapeEndsAll` too.
  - Read 4 (`escapeConsumed`): a check activity rolling the read's skill that is an escape check, has its DC (or one
    not written as a number), or gives the DC the text left out, on a document with a save or attack, is that hold's
    escape and no Action or note: the Bearded Devil's Stanch Wound, the Darkmantle's Crush (check), Falling Net's four
    Escape Checks, the Cloaker's Detach Attempt, the Horned Devil's Stanch Wound Check. A tiered trap pairs each
    trigger with its own tier's Escape Check (`tierOf`), so Falling Net's escape DCs are 10, 12, 14 and 16.
  - Read 6 (`holderOf`): "Destroying the X (AC N; N HP; Immunity to ... damage) also frees" gives `metadata.holder`
    (its traits as `holder-immunity` and the like, `objectTraits`, shared with a wall's sections); "Reducing the X to 0
    Hit Points frees ... (see ... for the X's statistics)" reads them from that document through the name index
    (`holder:<name>`). The Net and Falling Net; their "destroying what holds it" note goes.
  - Read 7 (`ESCAPE_LOCKOUT`): "any further attempts made by that creature automatically fail until N hours have
    elapsed" gives `escapeAdds.escape` and `.free` a lockout row on a failed check (`appliesTo: "source"`, a Forbid on
    `escape:<the hold's Action id>`, for N hours; Q147 (b) default). Iron Bands' note narrows to its destruction.
  - Read 8 (`releaseOf`): "can detach itself by (spending|using) N feet of [its] movement" and "take a Bonus Action to
    issue a command that releases it" give a Detach or Release Action beside the one applying the hold, costing that
    movement or a Bonus Action, with `ends: {statuses: [<the hold's Action id>], fromSource: true}` (Cloaker, Darkmantle,
    Stirge, Iron Bands, Rope of Entanglement, Dimensional Shackles) and that id as `sourceCondition`: only that Action's
    hold, never another its user has on the creature.
  - Read 9 (`PULLER`, `pullers` after `moveThenAttack`): a stat block's "As an action, a creature within N ft. of the X
    can pull a creature ... out ... by succeeding on a DC N ... check, and the puller takes N (XdY) <Type> damage" gives
    its holds of that DC `escapeByOthers` and `escapeAdds.free.sourceDamage` (Q147 (a) default), and its passive check
    and damage activities are no notes (Gelatinous Cube; a Water Elemental's Whelm, with no damage, is unchanged).
  - Read 10 (`BANISHED_TO_DEMIPLANE`): "You banish ... into a ... demiplane" with read 1's Study escape makes the spell's
    check activity a one-creature cast of a `banished` hold on concentration (Maze).
  - Other plausible uses, as wording only: a homebrew Strangling Vine ("The target or a creature within 5 feet of it can
    take an action to try to break the vine, doing so by succeeding on a DC 13 Strength (Athletics) check") or a trap's
    cage with its own AC and HP.
  - SRD documents: Net, Falling Net (its trigger tiers; its four Escape Check documents removed), Cloaker (Detach new),
    Darkmantle (Detach new, Crush (check) removed), Gelatinous Cube, Bearded Devil (Stanch Wound removed), Horned Devil
    (plan conflict 6), Maze, Phantasmal Force (Cast), Iron Bands (Release new).
    Unchanged: Poisoned Needle, Bag of Devouring, the Flesh Golem's calm, the Stirge, the swallow escapes, Rolling Stone,
    the Fire-Casting Statue's Study check.
  - Census: SRD real gaps 159 to 154, informational 314 to 313. The Ooze Cube's two passive notes became one "silent"
    note: its text's Disadvantage on the save of a creature entering it and its capacity stay by hand.
  - Limits: a spell healing the wounds stays by hand (C8); the Gelatinous Cube escapee's landing space and the puller's
    reach from the cube's edge (Free measures from the held creature); the Darkmantle's own Speed 0 is by hand;
    Iron Bands' contracting and destruction; the premium books are not reconverted.
- **Effect endings, read from wording (2026-11-28, wave E C8, effect-end-conditions phase 5).** Each read appends to an
  effect row's `metadata.endsWhen` list (`withEndings`; action-definitions.md "Endings"), after any ending it already
  has; no engine code names a feature.
  - `ENDS_ON_ACTING`: "makes an attack roll, deals damage, or casts a spell" (a Potion's "make ... deal ... cast"), in
    its document's text or its dnd5e effect's own words (One with Shadows), gives every row that effect became
    `["attacks", "damages", {when: "acts", actions: {tagsAny: ["cast"]}}]`. Sanctuary's other order ("casts a spell, or
    deals damage") is its Warded effect's own data (`EFFECTS_BY_NAME`), the same list; its shortcut comment narrows to
    choosing a new target.
  - `ENDS_WITH_SOURCE_AWAY`: "until the <creature> dies or is on a different plane" gives a failed save's conditions
    `["sourceDies", "sourceAway"]`.
  - `ENDS_ON_SPELL_HEALING`: "after a spell restores Hit Points to the target" gives a lasting wound `{when: "healed",
    actions: {tagsAny: ["spell"]}}`; with its stanch read as its escape (C7's read 1), its "what ends its wound early"
    note goes.
  - Other plausible uses, as wording only: a homebrew Shroud spell "ends early if the target makes an attack roll, deals
    damage, or casts a spell"; a homebrew binding "until the warlock dies or is on a different plane"; a curse "until a
    spell restores Hit Points to the target".
  - SRD documents (24): Invisibility, Potion of Invisibility, Dust of Disappearance,
    Staff of the Magi: Invisibility, One with Shadows, Sanctuary (Cast); the Invisibility copies on the Adult and Ancient
    Blue Dragon (two copies), Archmage, Djinni, Efreeti, Green Hag, Imp, Lich, Mage, Oni, Planetar, Quasit, Rakshasa and
    Sprite; the Priest Acolyte's Sanctuary, the Aboleth's Dominate Mind, the Bearded Devil's Infernal Glaive and the
    Horned Devil's Infernal Tail (plan conflict 6). Unchanged: Greater Invisibility, Mislead (its own read since 2026-12-28: `summonerCondition`),
    the Ring and Cloak of Invisibility.
  - Census: SRD real gaps 152 to 150 (the two devils' wound notes), informational 313 unchanged.
  - Not read here (no SRD wording, the books stay frozen): the 2014 "attacks or casts a spell", Armor of Agathys' "ends
    early if you have no Temporary Hit Points" (`temporaryHealthGone`, its note stays), Vitality of the Tree's "when
    your Rage ends, they vanish" (`statusEnds` with `of: "source"`, its note stays), Booming Blade's "willingly moves 5
    feet or more" and Evasive Footwork's "until you stop moving" (`moves`). Limits: the Aboleth's control and telepathy
    stay by hand; nothing checked in live Foundry.
- **What ends an item (2026-11-29, wave E C9, item-lifecycle reads).** Wording reads onto the existing parts: the item
  row (`{type: "item", item: "granting", outcome: "destroy", appliesTo: "source", withPool: true}`: `destroysOwn`;
  `{item: "held", outcome: "drop"}`), `pool.changed` and `action.completed` Triggers with a `draw`, and a hold's
  `escapeItem` (action-definitions.md "Item rows", "Escape"; rule-elements.md `pool.changed`). No engine code names a
  feature; no persisted key is new.
  - Last charge (`lastChargeEnd`, `withItemEnds`): "last charge, roll 1d20. On a 1, ..." with "is destroyed",
    "destroys", "disappears", "vanishes" or "lost forever" is a `pool.changed` Trigger (`to` 0, its own pool) drawing
    1d20 whose 1 keeps the destroy row; "is destroyed when its last charge is expended" / "When you expend the last
    charge, ... is destroyed" the same Trigger with no draw. It goes beside every copy of the pool's GrantResource, as
    identical Triggers answer once (S11). An "On a 1" making it nonmagical ("becomes a nonmagical Quarterstaff", "loses
    all other properties", with `keepAttack` where it "retains its +N bonus to attack rolls and damage rolls") keeps a
    `nonmagical` row instead, and "On a 20, ... regains N charges" (a whole number or dice plus one) a `recharge` row
    (`amount: {formula}`), the draw's options then 1, 2-19 and 20 as the text has them (2026-12-06: Staff of Power, the
    Magi, Striking, the Woodlands); "becomes nonmagical when you use the last charge" (the Ring of Three Wishes) is the
    `nonmagical` row with no draw. A 20 whose charges are not read stays noted by hand.
    "If you spend 48 hours ... studying the book's contents and practicing its guidelines, your Constitution increases by 2, to
    a maximum of 30" (2026-12-27, `studiedScore`: the six Manuals and Tomes) is the Trigger too, with a lasting `AbilityScore`
    effect. Read asks for its hours (a `number` choice whose `spendAmount` names no component, so it is only a cost), and dnd5e's
    own effect is not used. By hand: the 6 days, starting over, and the magic's return in a century.
  - "The staff is destroyed" in a split Action's paragraph (dnd5e's "X" and "X: Save": Retributive Strike) adds the
    destroy row; its note narrows to what it does to its user. Explosive Emanation (`ACTIONS_BY_HAND`) gains it too, its
    d20 on Fire damage still by hand (Q92 (c)).
  - "explodes as if you activated its <Action>" (Spell Absorption: `spellAnswer`'s `overfillsAs`) is a `pool.changed`
    Trigger on that reaction (`past` at least 1, `around` the named Action's Emanation, `affects: "others"`) running a
    copy of the named Action's save, damage and destroy row. Without that Action it stays noted.
  - "N percent chance of causing the <item> to explode. The explosion deals XdY <type> damage to the user and destroys
    the <item>" (`explosionChance`) is an `action.completed` Trigger on each of its Actions drawing 1d100, its 1-N
    keeping the damage on its user and the destroy row; dnd5e's explosion damage and 1d100 chance activities are folded
    (the Horn's Explosion Damage document goes).
  - "On a successful check, the item is destroyed" (a word of the item's name, or "item") gives the hold
    `escapeItem: "destroy"` (`holdMetadata`); with its lockout read too, nothing of Iron Bands' check is noted.
  - "saving throw or drop whatever it is holding" (Fear) adds the held drop row on a failure (Q151 (a) default);
    Command's "drops whatever it is holding" stays its status.
  - "must succeed on a <Ability> saving throw or drop the object if it can. If it doesn't drop the object, it has
    Disadvantage on attack rolls and ability checks until the start of your next turn" (`heatedObject`) gives each damage
    Action that save at the spell save DC, its damage full, and a "Heated object" choice (Held first, Worn): a RollMode
    Disadvantage until the start of the caster's next turn on a held object's success, on any outcome for a worn one; the
    passive save is folded; the drop stays noted (Q151 (b) default).
  - Other plausible uses, as wording only: a homebrew Wand of Sparks crumbling at its last charge; a homebrew Battery
    Staff that "explodes as if you activated its Discharge"; a Bottle of Fizz with "a 10 percent chance of causing the
    bottle to explode"; a homebrew snare whose escape destroys "the item"; a Terror Cry "or drop whatever it is holding".
  - SRD documents (about 75): the pool documents of nine wands (Binding, Enemy Detection, Fear, Fireballs, Lightning
    Bolts, Magic Missiles, Paralysis, Polymorph, Web), of the Staves of Charming, Fire, Frost, Healing and Swarming
    Insects, the Rod of Resurrection, the Scarab of Protection's feature and both Talismans' Actions (Triggers); Striking,
    Woodlands, Power and the Magi's attacks and the Ring of Three Wishes (notes); both Retributive Strikes, Spell
    Absorption, Explosive Emanation and the Helm; the Horn (gear, Blow Horn; Explosion Damage removed); Iron Bands
    (gear, Throw Bands, Release); Heat Metal (2); Fear, Wand of Fear: Fear, Ring of Animal Influence: Fear, and the Fear
    casts of the Adult and Ancient Black and White Dragons and the Lich. The Wand of Wonder is left for C6b, whose draw
    makes its pool documents (C6b gave it its last-charge Trigger).
  - Census: SRD real gaps 150 to 153 (six honest last-charge notes for silent gaps, three closed), informational 313.
  - Limits: an overfill with nobody within its Emanation runs nothing, so the staff is kept (the dispatcher skips an
    `around` Trigger reaching no one); a reaction child's own item rows are not applied (B23), which the overfill's
    Trigger avoids; what Retributive Strike does to its user, becoming nonmagical, a 20 regaining charges, the Horn's
    glass objects and Heat Metal's drop stay by hand; the premium books are not reconverted; nothing checked in live
    Foundry.
- **A use rolling its table (2026-11-29, wave E C6b, srd-effect-reads R10).** `numberedDraw` (Eye Rays' "Roll 1d10" over
  numbered activities) also takes a table's rows (`tableDraw`): an item whose paragraph reads "take a Magic action (Bonus
  Action, action) to expend N charge(s) ... determined by rolling on the" and embeds that table (`rollTables`), with no
  "Roll <dice>" or numbered activity of its own, gets a "Roll <table formula>" use at that action and charge, converted
  last (so no result takes the document's id) and renamed the item; each row tiling the dice is an option over its
  range. A row's activity is the one named "<label> (<lo>-<hi>)", or a cast whose spell is the only one the row links
  and which rolls nothing more (a spell two rows cast maps to neither); dnd5e leaves those activities passive. A row's
  "on yourself" makes its Action self-only. An option `useAction`s its Action when the roll aims at one creature (Eye
  Rays, unchanged) or that Action needs no creature of its own: `self`, `none` or an instant Emanation from its user
  (`runsUnaimed` in action-definitions.mjs, shared with the dispatcher, wave E B30). Only such a row's activity becomes
  an Action, at the use's cost (Q26); any other row's is dropped, so a held wand never offers its holder a result of its
  choice (a Lightning Bolt at will), and a cast no row is alone in (the nested Fireball) stays passive. Those rows, and a
  row with no activity (labelled by its range), are named only, in one "draw: results ... are named only" note (its own
  census reason); a kept row's Action has "draw: what else its result's text says". No persisted key is new.
  - SRD reconverted: only the Wand of Wonder (the gear's notes and grants, 3 new Actions: the use, Invisibility and the
    Burst of Colorful Light), each carrying its charges and C9's last-charge Trigger. The Hat of Many Spells, Candle of
    Invocation, Deck of Illusions, Necklace of Prayer Beads, Bags of Tricks and Feather Token are unchanged (no charge
    sentence, or no row with an activity). Census: SRD real gaps 148 to 150 (the honest named-only and "what else" notes),
    informational 312.
  - Not built: the design's `castSpell` DC change (C15). dnd5e's wand casts now carry `challenge.save: 15` (only
    Darkness, which has no save, is null), so every wand save is DC 15 without it.
  - Limits: the chosen point of origin, row 1-20's nested d10, Enlarge (two rows), Polymorph's nested d4, the rows
    aimed elsewhere and the text-only rows are the GM's; shortcut: Invisibility and the burst are also on their holder's
    bar at a Magic action and a charge (Q26, as Eye Rays' rays), so a player may pick them, until a "follow-up only"
    Action exists; the burst's repeat save at the end of each turn is not in dnd5e's data (noted); the premium books are
    not reconverted; nothing checked in live Foundry.
- **An Action using another (2026-11-29, wave E C10, use-action-within).** Two wording reads onto the existing `uses`
  and `reaction.actionId` parts (action-definitions.md "An Action that uses another", reactions.md); no engine code and
  no persisted key is new, and nothing names a feature.
  - `weaponUse`: a spell's enchantment whose text says "make one attack with the weapon used in the spell's casting" is
    one attack with a weapon its user picks as it is cast (`each: "attack"`, `target: "pick"`), `proficient` when its
    material or text says "a weapon with which you have proficiency"; its `with` is what dnd5e's enchantment changes on
    the weapon (its attack ability, its added damage as a table by level that adds nothing below its first row, and an
    added damage type as a choice of the weapon's type or that one). The rider attacks its enchantments carry fold in.
    A sentence past what `with` reads (Booming Blade's later-move thunder) keeps the note "uses: the rest of its text is
    by hand". Other uses: a 2024 Booming Blade or Green-Flame Blade worded the same way would take the shape on a reconvert.
  - `reactionUses`: a stat block reaction whose whole text is "Trigger: An attack roll hits the <creature>. Response: The
    <creature> uses <Action>." gets a reaction Trigger naming that Action of its creature (`reaction.actionId`) on the
    attack hitting it, within that Action's reach or range of the attacker. A Response doing more, another trigger, or a
    name no other Action of the creature has keeps its note. Other uses: any stat block reaction worded that way.
  - SRD reconverted: True Strike (renamed from "True Strike (Enchant Weapon)", its document id and definition id kept)
    and the Rust Monster's Reflexive Antennae; both True Strike (Spellcasting Attack) documents are removed (nothing
    referenced their ids). Census: SRD real gaps 154 to 151, informational 313.
  - Limits: a used Action's own `uses` do not nest (a True Strike a Contingency releases does nothing past its casting);
    the premium books are not reconverted; nothing checked in live Foundry.
- **Hit Point Dice (2026-11-29, wave E C11, hit-dice-spend).** Three reads onto the existing `spendAmount` `pools` /
  `hitDie`, the number bounds reading earlier choices (action-configuration.md, "Several pools") and the `RollOutcome`
  outcomes on `healing.hitDie` (rule-elements.md, "Hit Point Dice outcomes"); no engine code and no persisted key is new,
  and nothing names a feature.
  - `hitDiceHealing`: dnd5e heal activities with no activation that spend `hitDice`, in a document whose text says "your
    (unexpended) Hit Point Dice", fold into the Action being converted as one healing entry (a placeholder die plus the
    healing's own flat part, dnd5e's `@attributes.hd.*` dice and `max(1, ...)` floor dropped) and a `hit-dice` number
    choice spending the dice from `hit-die.d12` down to `hit-die.d6` (largest first, Q154 (a) default). Its maximum is
    the activity's count, raised with the slot by a spell's "amount" scaling (`choices.spell-slot.metadata.castingLevel`),
    never by slot dice; "(minimum of N Hit Point)" gives `hitDie: {minimum: N}`. A self spell with no targets heals its
    caster (self range and targeting); otherwise it is own healing its target earns (`appliesTo: "source"`). At least one
    die when the healing is all it does, else none by default. Its activities' "passive or triggered" notes and a
    utility's "not automated" note go. Other uses: a homebrew weapon property worded as Lifedrinker, a feat spending
    Hit Point Dice to heal. shortcut: heal activities with their own activation (the PHB's Durable) are left as before;
    upgrade when that book is reconverted.
  - `hitDieOutcomeRules`: "regain the maximum number of Hit Points for any Hit Point Die you spend" is `maximum`, "roll a
    Hit Point Die to regain Hit Points, double the number of Hit Points it restores" is `double`, on an Action's empty
    effect (`textEffect`) or on the Item's own passive rules, skipped there when an Action's effect already carries the
    same rule (so a carried item never gives an effect's 24 hours for good). "Whenever you make a Death Saving Throw,
    you can change a roll" is noted by hand (`minimum-natural` reads checks only). Other use: a tonic or shrine worded the same way.
  - `magicalSaveRules` (gap cluster p-success-none): on an Action's empty effect (`textEffect`), its item's "Advantage
    on saving throws against spells and other magical effects" is a RollMode on `save` against `magical` Actions, and
    "a saving throw ... to take only half damage, it instead takes no damage if it succeeds" a `none-on-success`
    RollOutcome (that ability's save if one is named; against magic only when the sentence says "a spell or magical
    effect"). Evasion's "... and only half damage if you fail" is not read. Circle of Power's ward; book-only, no SRD
    document changes. The aura's own shape is the converter's existing emanation Action.
  - `focusSpellBonus` (gap cluster p-focus-tag): a feat's "cast a spell using your <tool> as the spellcasting focus"
    with "one roll of the spell" that restores Hit Points or "deals <types> damage", the bonus "your <Ability> modifier
    (minimum of +1)", is a focus cast option (`hasFeature` the tool, adding the tag `focus:<tool>`) and the healing and
    one-roll damage Modifiers that tag gates (classes-and-spellcasting.md, "Cast options"). Tasha's Alchemical Savant;
    book-only, no SRD document changes.
  - `consumedRemovals`: a consumable's "removes any Exhaustion levels" ends all six levels and "ends the <Condition>
    condition on you" one (a `condition` effect with negative `levels`), only where `REMOVALS` has no entry, and only on
    a consumable (a feature's "ends the Charmed condition on you" may mean something else).
  - SRD reconverted: only Arcane Vigor (Cast), Lifedrinker (damage), Potion of Vitality and Periapt of Wound Closure
    change; no cost changes. Census: SRD real gaps 151 to 148 (four closed, the Periapt's honest death-save note added),
    informational 313.
  - Limits: a doubled heal also doubles its flat part (Q154 (b) default); Supreme Healing was built on
    2026-12-27 (`highestHealingRule`); Lifedrinker still answers any weapon; the premium books are not reconverted; nothing checked in live
    Foundry.
- **Actions an effect gives (2026-11-29, wave E C12, effect-grants-action).** Two reads onto a custom effect's existing
  `grantedActions` (action-definitions.md, "Actions an effect gives"), in `withEffectGrants`, only on a spell whose cast
  is otherwise "not automated (utility)"; no engine code and no persisted key is new, and nothing names a feature.
  - `grantedFollowUp`: "(the target|it|that creature) can take a(n) (Magic action|Bonus Action|action) to <verb>", the
    verb not "make", "repeat", "collect" or "free" (Ensnaring Strike's check and Irresistible Dance's "collect itself"
    are that effect's way out), on a touch spell with a follow-up that spends no slot: the follow-up is folded out of its
    own document into the cast's concentration effect as Item data. It rolls at the cast's slot (slotGrowth's table on
    `{{spell-slot}}`, its cast-level choice dropped), saves against its caster's DC (`fromSource`), loses its component
    tags, and a damage type the cast's text has it "choose" moves to the cast (`bindChoice`; `{{damage-type-1}}` in the
    damage and its tag), else it is asked at each use. The cast touches one willing creature, maybe its caster (the
    potion's ADMINISTERED shape). Other uses: a 2014 Dragon's Breath or a homebrew "gift of flame" worded the same way;
    the DMG's Potion of Fire Breath needs a "you can take a Bonus Action to" read on its drink when that book is reconverted.
  - `conjuredConsumable`: "<number> <things> appear", "A creature can take a <cost> to <verb> one <thing>" and "<Verb>ing
    a <thing> restores N Hit Point(s)" make the cast a self effect for the spell's duration, `stack: "separate"` (each
    casting its own batch and clock), giving "<Spell> (<Verb>)" in a potion's shape: the read cost plus its own pool
    (`<spell>.{item}`, that many, never regained), touch at 5 feet, healing N. What its heal sentence goes on to say
    (", and the berry provides enough nourishment") is noted by hand, and so is who pays: its holder feeds itself or a
    creature within 5 feet with its own cost, where the text has the eater spend its own. Other use: a homebrew "healing
    mushrooms" spell.
  - SRD reconverted: Dragon's Breath (Cast) and Goodberry change; Dragon's Breath (Exhale) is removed (only Draconic
    Sorcery's grant list named it, and it drops the id; the Exhale's definition id lives on in the grant). Census: SRD
    real gaps unchanged (both utility notes closed; Goodberry's nourishment and who pays noted), informational one
    fewer (Dragon's Breath's concentration note).
  - Limits: only a cast at touch is read (shortcut); another creature eating from its caster's batch with its own
    Bonus Action is by hand (noted on the item), as for a potion; an Actor holding the old Exhale keeps it as it worked before; the premium
    books are not reconverted; nothing checked in live Foundry.
- **Wave E's closing census (2026-11-29, wave E C13).** No new read. The SRD was reconverted with the converter as it
  stands after C1-C12 and C6b: `srd-conversion.md`, the notes and the packs came out identical (the converter is at a
  fixed point). Census (`gap-census.mjs`, document-reason pairs), against the plan's baseline (9b44e8c7): SRD real gaps
  160 to 150 as printed, informational 323 to 312; with wave D Phase 3's seven documents left out on both sides, as
  the plan counted them (8 then, 7 now), real gaps 152 to 143. The books are frozen (PHB 269, DMG 163, MM 109, Tasha's
  347 real). The plan's estimate was about 95-105.
  - Why it missed: the reads closed 63 pairs (passive or triggered 47 to 24, utility 31 to 15, enchant 4 to 2, effect
    marker 6 to 3, the rolled-consequences, escape and one-off notes), above the estimate's 45-60, but 53 pairs were
    added: honest notes for what the reads left by hand (the "area:" rest-of-text note on 15 lasting areas, C1-C3;
    last charge's nonmagical and regaining notes on 6 items, C9; the draws' "what else" and "named only" on 5, C6a and
    C6b), the cast-keeps-every-Action slice's Control Weather note on 7 stat blocks, and one-off notes (wave D Phase 3's
    among them). A narrowed note is still one pair, so the metric falls only when a document's last reason of a kind
    goes.
  - Every removal the plan listed happened (True Strike's two Spellcasting Attacks, Dragon's Breath (Exhale), Searing
    Smite (Start of Turn Save), the Horn's Explosion Damage, Falling Net's four Escape Checks, the Darkmantle's Crush
    (check), the Bearded Devil's Stanch Wound, the folded area activities). Flame Tongue's attunement note is gone.
    Still open from the plan's findings, not built: Shield of the Cavalier's Protective
    Field as an area ward, the Giant Frog's Swallow aimed at itself, reaction Actions offered with an unmet `requires`.
  - Two-browser live check of one converted document per design: `docs/development/wave-e-live-qa.md` (plan section 5,
    Phase 4); not run yet.
- **Effects by hand (2026-10-18).** Three spell effects dnd5e leaves empty get their 2024 rules from a small table
  (`EFFECTS_BY_HAND`):
  - Faerie Fire: attacks against it have Advantage;
  - Blur: attacks against you have Disadvantage;
  - Vicious Mockery: Disadvantage on its next attack roll.
  The rest need rules the engine lacks: healing blocked, ongoing damage, no spellcasting.
- **Marks (2026-10-19).** Hunter's Mark (and the Ranger's Favored Enemy casting it) and Hex mark their target with
  an effect of their own slug, whose `ExtraDamage` adds 1d6 (Force, Necrotic) to its caster's attack hits
  (rule-elements.md, "On its target: a mark").
  - Their "Bonus Mark/Hex Damage" activities are that rule, not Actions.
  - Hex asks which ability: its six "Hexed" effects become an "Ability" choice that keeps the chosen one
    (a `keepEffect` configuration effect).
  - Live: Player1's QA Caster chose "Hexed Dexterity", and QA Saver got only that effect.
- **Scale values of species, subclasses and features (2026-10-19).** dnd5e scale values now follow the level their
  owner uses: a class's own, a subclass's class (Land's Aid by Druid level), a feature naming its class (Divine Spark by
  Cleric level), or the character's (Dragonborn's Breath Weapon, 1d10 to 4d10). "(@scale…)d8" is dice whose count is
  the scale. Before, all three were left by hand.
- **A choice of damage types (2026-10-19).** A damage part of several types asks which when used ("Damage type": a
  Breath Weapon's acid, cold, fire, lightning or poison; Chromatic Orb; Spirit Guardians' radiant or necrotic). The
  choice reaches a lasting area's repeat too. Before, the first type was always used. 17 SRD documents changed.
  - A type "determined by your ... Ancestry" gets `recorded: "dr"` (2026-12-28, `ANCESTRY_DAMAGE`): the ancestry its species
    recorded sets it, and it is asked only without one (action-configuration.md, "Damage Type Substitution").
  - The use dialog's preview shows the chosen type and a table's dice at the creature's own level ("2d10 fire").
  - Live: Player1's QA Fighter (level 6) used the SRD Breath Weapon (Cone) and chose Fire. The preview read "2d10
    fire"; the Bandit Captain failed its save and took 6 fire.
- **Ending conditions (2026-10-19).** An effect row with negative `levels` ends its condition on each target instead
  of applying it (an Exhaustion row of −1 removes one level). Planning cannot see the target's effects, so the plan
  is a "noop" there; the commit deletes or reduces the condition on the live creature, and does nothing when it lacks
  it. A small table (`REMOVALS`) gives the 2024 rules dnd5e leaves to the text:
  - Lesser Restoration: one of Blinded, Deafened, Paralyzed or Poisoned (a choice);
  - Greater Restoration: one level of Exhaustion, Charmed or Petrified, every curse, or every Hit Point drain (a choice;
    the last two by tag, `ends`). A lowered ability score and a cursed item's attunement are by hand;
  - Heal: Blinded, Deafened and Poisoned; Power Word Heal: Charmed, Frightened, Paralyzed, Poisoned and Stunned;
  - Protection from Poison and Lay on Hands' Remove Poison: Poisoned.
  SRD automated Items rose from 719 to 724, with the items and creatures that cast them. The Builder's condition rows
  have "Ends it instead". Live (two browsers, 2026-10-19): Player1's QA Caster cast the SRD Lesser Restoration on
  the Poisoned and Blinded QA Fighter and chose Poisoned. Poisoned ended, Blinded stayed, and the Action and a
  2nd-level slot were spent. From 10 ft away it was refused: the spell is a touch spell.
- **Saves with nothing else converted (2026-10-19).** The conditions their 2024 text gives on a failure ("On a failed
  save, a creature has the Prone condition", "Failure: The target has the Charmed condition", "must succeed on a Dexterity
  saving throw or have the Restrained condition") apply on a failure: Grease, Sleet Storm, Earthquake (Prone),
  Dominate Mind (Charmed). One that lasts (a duration, or concentration) without them marks the creatures that fail:
  Zone of Truth, Confusion, Bestow Curse. SRD saves left wholly by hand fell from 137 to 35 documents, and
  concentration effects not converted from 175 to 122.
- **Class features (2026-10-19).**
  - Improved and Superior Critical: a `RollOutcome` `critical-range` on weapon attacks, read into the attack's
    `criticalHitThreshold` (rule-elements.md). Since 2026-10-31 each is `widen: 1`, so they stack (18-20).
  - Advantage on Initiative (Feral Instinct, an Ioun Stone of Awareness) and on Concentration saves (Eldritch Mind):
    RollModes on `initiative` and `concentration`. A Concentration save now rolls with the creature's Advantage or
    Disadvantage on `save`, `save.fortitude` and `concentration`; before, it had none.
  - Draconic Resilience and Dwarven Toughness: Hit Points on `resources.health.max` (overall, or per level).
  - Action Surge (`FEATURE_ACTIONS`): an Action of its own, paid from its uses with no Action, giving one more Action
    this turn.
  - Archdruid's Nature Magician (2026-10-31, `FEATURE_ACTIONS` with a `configuration`): no action, once per Long Rest;
    a choice of slot level 2, 4, 6 or 8, each spending 1 to 4 Wild Shape uses and restoring one slot of that level.
  - Heightened Focus (2026-10-31): Flurry's third strike is the Flurry pool's level-10 row; Patient Defense with a Focus
    Point gives Temporary Hit Points of two Martial Arts dice from monk level 10 (a class-level table, 0 below).
  - Scimitar of Speed (2026-10-31): dnd5e's "Action or Bonus Action" attack is two Actions, one per cost.
  - Defensive Tactics (2026-10-31, Hunter 7): a "(Choose)" Action like Fiendish Resilience's, once per Short or Long Rest.
    Escape the Horde gives Opportunity Attacks against it Disadvantage (a reaction answering a move sets
    `attack.opportunity`); Multiattack Defense is a free reaction to a hit that marks the attacker, whose other attacks
    against it this turn have Disadvantage (`attack.fromTarget.multiattack-defended`).
  - The paladin auras' and Martial Arts' dnd5e activities are their converted rules, not "passive" notes.
  - Indomitable: a fighter's own failed save may be rerolled with a bonus of its fighter level, from its pool, offered
    with Heroic Inspiration (`withIndomitable`); a reroll option may carry a `bonus`.
  - Lay on Hands: a Bonus Action with a "Points" number chosen when used, spent from its pool and healed
    (`spendAmount`, action-configuration.md); touch, though dnd5e records self. Live: QA Caster with a 25-point copy
    healed QA Fighter for 7 (30 to 37, pool 25 to 18).
    Its Remove Poison touches a creature too. Restoring Touch adds a choice of six conditions to it, 5 points each
    (`choiceFor`, action-configuration.md); "Points" may be 0 to end conditions only.
  - Rage and Unarmored Movement: a dnd5e change on a class's scale reads its table (`effectRules` gets the scales;
    distance scales count). Rage adds +2 to +4 to Strength-based melee damage; Unarmored Movement +10 to +30 feet.
  - Bardic Inspiration: the Inspired effect carries its die (`metadata.addDie.faces`, a table on bard level). When its
    creature fails a d20 test, its reroll offer has "Add Inspired (d8)" (`withAddedDice`): the die is worked out from the
    creature that gave it, its roller rolls it and the total grows by it, and the effect ends (a condition removal plan).
    Live: QA Caster (a d8 copy) inspired QA Fighter; on a failed Grapple save (1, total 0) Player1 added the d8 (4): still
    a failure at 4, both rolls on the card, Inspired gone.
    Its die also carries `addDie.spell` (2026-12-06): while its bard has Magical Inspiration it is a cast choice on a spell
    that deals damage or heals, added for one creature the caster picks (classes-and-spellcasting.md "A held die on a spell").
  - An added die may be several (`addDie.number`, worked out from the giver too) and only for one kind of roll
    (`addDie.tests`: "attack", "check", "save"; unset is any). Inspiring Help (an Expert sidekick, 2026-11-01): the
    feature brings its own "Help" and "Assist" Actions (FEATURE_ACTIONS), each putting "Inspiring Help" on another
    creature it targets, never itself nor a hostile one (`targeting.notSelf`, `notHostile`): Advantage on its next
    attack or check, a d6 (2d6 from expert level 20) for that roll, and on the attack the same dice as an ExtraDamage
    rider on its hit (`fromSource`, rule-elements.md). The attack's Advantage, die and damage all need an ally of the
    attacker beside its target (`attack.allyNearTarget`; the die's `addDie.predicate`); shortcut: any ally, not only
    the sidekick. The attack or check ends it; adding the die drops the damage. A check rolled from the sheet has no DC
    to fail, so Assist's die is added to it outright. Not yet checked live.
  - Live (two browsers): QA Fighter (a Champion) used Action Surge with its Action spent (0/1 to 1/2); its Longsword
    attack carried a critical threshold of 19; and a failed Grapple save was offered "Reroll with Indomitable, +6",
    which rolled 1d20 + 5 (its -1 and +6).
- **Paladin auras (2026-10-19).** Aura of Protection, Courage and Devotion convert to `Aura` rules for the paladin and
  allies within 10 feet (30 at paladin level 18, Aura Expansion), inactive while it is Incapacitated: saves + its
  Charisma modifier (at least +1), immunity to Frightened, to Charmed. Before, Aura of Protection gave the paladin alone
  the bonus and the other two nothing. Live: an ally with Presence 16 and the aura stood 5 feet from QA Fighter, whose
  Grapple save against the Bandit Captain rolled 1d20 + 9 (its +6 and the aura's +3).
- **Dispel Magic, Remove Curse, curse tags (2026-10-19).** They end effects on their target (`ends`,
  action-definitions.md); every spell's definition carries its level (`metadata.spellLevel`). An effect whose only
  statuses WildPath lacks (dnd5e's `cursed`, `silenced`) is now a marker named after it rather than nothing; one that
  was `cursed` is tagged `curse`. SRD utility activities by hand fell from 581 to 408, saves by hand from 35 to 21.
- **Repeated saves (2026-10-19).** An effect its text lets the creature save against at the end (or start) of each of
  its turns carries `repeatSave` (rule-elements.md): 18 SRD Actions, Hold Person and Paralyzing Breath among them.
  Since 2026-12-27 also "makes another <ability> saving throw at the end of each of its turns, ending the effect" (Sunburst)
  and "each of the target's turns" or "the Frightened creature's turns" (Wand of Paralysis, Intimidating Presence, whose
  Frightened lasts its text's minute, not dnd5e's 1 round). Flesh to Stone counts its saves to three of a kind
  (`countedRepeat`), and an effect whose own words open "On a successful save," lands on a success only, so it asks no choice.
  - An activity named for its paragraph's save ("Second Roar: Save", `OWN_SAVE`) repeats it only as that paragraph says (the
    Sphinx of Valor), and an inline save's label is read as words (Dust of Sneezing and Choking).
  - "until the song ends and repeats the save at the end of each of its turns" (a Harpy) needs no "on a success". "lasts until
    the harpy's Concentration ends on it" makes its effects last as long as the Concentration, and "each Humanoid and Giant in a
    300-foot Emanation" is the area's `eligible`. Moving toward the harpy is by hand.
    Its "Success: The target is immune" holds for a repeated save too (`saveImmunity`): a marker beside the Charmed repeats
    that save, and its `effect.ended` Trigger gives the immunity when `endedBy` is `"repeatSave"`, not when the song ends.
  - "can take an action to collect itself and repeat the save" (Irresistible Dance, `REPEATS_BY_ACTION`) is an Action the
    effect grants (`grantedActions`), at its caster's DC, whose success ends all that save gave. It is `magical`, not a spell.
  - Compulsion's save follows the move its caster directs, which is by hand, so that save is too.
- **Command and Bestow Curse (2026-10-19).** Command's five commands are a choice when it is used (`CHOICES_BY_HAND`):
  Grovel is Prone; Halt caps movement, Action and Bonus Action at 0 until the end of the caster's next turn; Approach,
  Drop and Flee mark the creature ("Commanded: Flee").
  - **Command enforced (2026-10-20).** Each command is a status:
    - `commanded-approach`: no action; a step away from the commander is refused (movement-paths.md). Since 2026-12-30 it walks there as its turn starts (`forced`), once the GM agrees.
    - `commanded-flee`: it Dashes and runs as its turn starts, asked the same way; a step closer is refused; only Dash or Disengage may be its action.
    - `commanded-drop`: when its turn starts it lets go of what it holds (`WildPathActor#dropHeld`: equipped Shields and
      weapon gear; a stat block's manufactured weapons), and it can't move or act.
    - Grovel also ends its turn.
    - Live: Commanded to flee, QA Caster's Dagger was refused, and a step back toward the Bandit Captain was refused.
      Commanded to drop, the Captain put down its Scimitar when its turn started. Bestow Curse's Curse Attacks gives
  Disadvantage on the creature's attacks against its caster (`attack.fromTarget`), and Curse Resilience 1d8 Necrotic when
  its caster hits it (as Hunter's Mark), so none as it is cast (`extraWhenDamaged`, 2026-12-28); Curse Actions stays a marker. `EFFECTS_BY_HAND` can now be keyed by activity
  ("bestow-curse/Curse Attacks"). An effect dnd5e does not mark `onSave: true` applies on a failed save only (34 effects
  had no flag and applied on a success too: Fear Aura, Petrifying Gaze, Befuddlement).
  Live (two browsers): QA Caster cursed the Bandit Captain (Curse Attacks), which then rolled 2d20kl against the Caster
  and 1d20 against QA Fighter. Command (Halt) from a 3rd-level slot on the Captain alone: its next attack was refused.
- **Damage a cast deals later (2026-12-28).** "While <Condition>, the creature takes <dice> damage if it ..." (Geas) is no
  part of the failed save (`damageIfItActs`). It is the spell's follow-up "<name> (Damage)": no slot, no cost, only on a
  creature its caster has under that cast (`targeting.sourceCondition` naming the cast's Action, a stat block's cast its
  own; found by the cast's `originRef` once the casting Token is gone). It is tagged `spell-effect`: no casting, so a
  transformation, untrained armor or Rage lets it be. "no more than once each day" leaves that creature Unaffected by it for 24 hours. shortcut (commented): not through
  Total Cover or on another Scene.
- **Reactions (2026-10-19).** Shield, Parry (7 SRD creatures, their own +2 to +5 AC), Uncanny Dodge, Counterspell,
  Hellish Rebuke and Storm's Thunder are offered by the engine when they apply (reactions.md); before, they only spent a
  Reaction when used by hand.
- **Polymorph (2026-10-19).** A failed save transforms the creature into a Beast its caster chooses from the converted
  Beasts (classes-and-spellcasting.md); its text's rules on what it may do in its form are by hand. A magic item that
  casts a spell keeps the spell's choices except the slot (a Beast, a damage type, one of its effects), and a wand whose
  cast dnd5e gives no charge spends the one its text names ("expend 1 of its charges to cast"): Wands of Polymorph and Web.
- **Wild Shape and Divine Smite (2026-10-19, the maintainer's rules).** Wild Shape stays the 2024 Bonus Action, its
  transformation by the 2014 rules: two uses regained on a Short Rest, a Form choice of the converted Beasts up to CR 1
  limited by druid level (CR 1/4 with no Fly or Swim Speed, CR 1/2 with no Fly Speed from 4, CR 1 from 8), the Beast's
  Strength, Dexterity, Constitution, AC and Speed, and its Hit Points as Temporary Hit Points (it reverts when they are
  gone, excess damage carrying over); "Wild Shape (Revert)" is a Bonus Action. Divine Smite stays the 2024 spell (a
  Bonus Action), offered on its creature's own melee hit that is not a spell's, on the creature hit. Paladin's Smite
  brings two Actions that cast it by the 2014 rules: no action, a slot of 1st to 4th level (2d8 radiant, 1d8 more a
  level, 5d8 at most), as often as the paladin hits, while it has cast no other spell with a slot this combat turn. While
  those are offered the 2024 spell is not. Its free cast (once per Long Rest, no slot) is an option in every Divine
  Smite's slot choice. Each smite has an "Undead or Fiend" Action, 1d8 more, offered only on such a creature, and the plain
  one only on any other (`targetType`; Paladin's Smite's too since 2026-12-29). shortcuts: every eligible Beast is offered,
  the form lasts until reverted, healing in it heals the druid; another slot spell after a smite in the same turn is not refused.
- **Spending another feature's uses (2026-10-19).** A feature without uses of its own whose activity spends another's
  (`feat:<identifier>` or a uuid: Channel Divinity's options, Cutting Words, Land's Aid, Wild Companion, Stunning Strike)
  spends that feature's pool, which that feature grants. A feature two classes have under one name has a pool for each
  class (2026-12-28, Q166 (a); `classPool`): its dnd5e identifier, its name with the class its uses scale with
  (`channel-divinity-cleric`).
- **Stunning Strike (2026-10-19)** is offered once a turn on its monk's own melee hit (reactions.md).
- **"marked": Advantage on attacks against it (2026-10-19).** dnd5e's `marked` status (Guiding Bolt, Shining Smite, and
  the dragons and items casting them) becomes `RollMode {domains: ["attacked"], mode: "advantage"}` on its effect. When the
  text gives only "the next attack roll ... against it", the effect ends after that attack (`endsWhen: "attacked"`), and
  "before the end of your next turn" gives it one round from the caster's turn. Stunning Strike's success uses the same
  rule. Live: QA Caster's Guiding Bolt hit the Bandit Captain; its Dagger then rolled 2d20kh and the effect ended.
- **Weapon enchantments (2026-10-19).** dnd5e enchant activities of Magic Weapon (+1/+2/+3 by slot), Sacred Weapon
  (Charisma on attack rolls, at least +1, paid from Channel Divinity; no longer passive), Pact of the Blade and Shillelagh
  (Charisma or the spellcasting ability in place of Strength or Dexterity) pick one of the creature's weapons; an effect
  on it gives that weapon's attacks the rules (action-configuration.md). Their dnd5e "Spellcasting Attack" rider Actions
  are dropped: the weapon's own attack now uses the ability. Since 2026-12-28 the same table (`ENCHANTS`) gives Sacred Weapon's
  light and Radiant option, Pact of the Blade's proficiency (`weapon.{{weapon}}`) and damage types, and Shillelagh's die and
  Force option. shortcuts: the magical property; one such effect at a time.
- **Cunning Strike and Reckless Attack (2026-10-19).** Cunning Strike's Poison, Trip and Withdraw are own-hit reactions
  paid with a Sneak Attack die (reactions.md); its "Cunning Sneak Attack" bookkeeping activity stays text. Reckless Attack
  is a free Action with its "reckless" effect. Improved Cunning Strike is its options' `uses` (2 from rogue level 11).
  shortcuts: Poison's kit and 1-minute limit, Trip's size limit, and Reckless Attack's "first attack of your turn".
- **Brutal Strike (2026-10-19)** is its own three Actions (reactions.md), not its dnd5e damage activity. Improved
  Brutal Strike brings Staggering and Sundering Blow, and two blows a hit from level 17 (`uses`). shortcut: Forceful
  Blow's "toward the target".
- **Font of Magic (2026-10-19)** is two automated Actions (classes-and-spellcasting.md), not a manual one with its
  conversions by hand.
- **Consumption targets (2026-10-19)** are converted generically: costs on the pool each names, `restores` for what is
  given back, and slot choices by level (classes-and-spellcasting.md, "Trading one pool for another"). SRD automated
  Items rose from 843 to 852.
- **Initiative recharges (2026-10-19):** Persistent Rage, Uncanny Metabolism and Archdruid's Evergreen Wild Shape are
  automatic Triggers on `initiative.rolled` (classes-and-spellcasting.md).
- **Monk (2026-10-20):** Martial Arts brings its Unarmed Strikes, Flurry of Blows fills a strikes pool, and Open Hand
  Technique answers a Flurry hit (classes-and-spellcasting.md).
- **Weapon hit extras (2026-10-20):**
  - Divine Strike, Primal Strike and Lifedrinker are own-hit offers on any weapon hit.
  - Colossus Slayer and Frenzy are `ExtraDamage` traits.
  - Rage's effect has the `raging` slug.
- **Spell tags (2026-10-20):** every spell (and every creature's spell) is tagged `cantrip`, `school:<name>` and
  `damage:<type>`; that touched 646 pack files, tags only. Potent Spellcasting, Empowered Evocation and Disciple of Life
  are traits, and Elemental Affinity brings its choosing Action (classes-and-spellcasting.md).
- **Training (2026-10-20):** Divine Order: Protector and Primal Order: Warden carry `flags.wildpath.training`, which their
  creature has while the Item is there (classes-and-spellcasting.md). Expertise steps (Rogue, Bard, Ranger) are
  `expertise:*` choices, and weapon keys use the base names (`weapons:hand-crossbow`).
- **Cover (2026-10-20):** worked out from walls and creatures for every Action; no content change (senses-and-cover.md).
- **Senses (2026-10-20):** creatures', species' and effects' senses are `GrantSense` rules (senses-and-cover.md).
- **Spell components (2026-10-20):** spells carry `component:verbal|somatic|material|costly-material` tags, or
  `component:none`. Counterspell needs a component, a hostile caster it sees, and 60 ft; Cutting Words a hostile
  attacker it sees within 60 ft (reactions.md). 641 pack files.
- **Languages (2026-10-20):** backgrounds' and species' language steps are trait keys; creatures carry
  `system.training.languages`; gear that adds a language (or armor and weapon proficiency: Bracers of Archery) carries
  `flags.wildpath.training`. An effect a summon applies (the Onyx Dog's mastiff) no longer becomes its holder's rules.
  224 pack files (classes-and-spellcasting.md).
- **Stone's Endurance (2026-10-20):** its Trigger answers `damage.applied` before damage, from anything
  (reactions.md).
- **Offer limits (2026-10-20):** Retaliation's Trigger has a `triggerPredicate` (within 5 ft). Hill's Tumble, Trip and
  Repelling Blast are offered against a creature Large or smaller. Eldritch Smite asks whether to knock its creature
  Prone, and its Prone (like Trip's) has a `maxSize` (reactions.md).
- **Small rules (2026-10-20):** Alert, Innate Sorcery's +1 DC (and the Robe of the Archmagi's +2), Powerful Build (and
  a Mule's Beast of Burden), Disciplined Survivor's saves and reroll, and Halfling Luck convert from their dnd5e flags
  (classes-and-spellcasting.md). An effect's Telepathy change (a Myconid's 30 ft.) and a Proficiency Bonus change (an Ioun
  Stone of Mastery's +1) convert too (2026-10-24).
- **Effects known by name (2026-10-24):** Clouded, No Reactions, No Opportunity Attacks, Intelligence save Disadvantage,
  Regenerating, Climber, Flyer and the Broom of Flying's two (rule-elements.md).
  Healed by Prayer ends on a Long Rest; Masked, Psychic Whispers, Telepathically Linked and Universal Speech are
  narrative markers.
- **Charges from the text (2026-10-24):** an item whose dnd5e uses are empty though its activities spend them takes its
  charges from its text (a Dragon Orb's "has 7 charges and regains 1d4 + 3 expended charges daily at dawn").
- **Glibness (2026-10-24):** its "Glib" effect is a minimum d20 of 15 on Charisma checks (rule-elements.md).
- **Dice per use spent (2026-10-24):** "(@scaling)d6" on an activity whose uses scale by amount (Staff of Striking's
  Charge Damage, Healing Light) is a number choice of the uses spent, each a die (`spendAmount` with `faces`). So are an item's
  own dice that grow by the same dice for each use (`per`: a Ring of the Ram's 2d10), with "pushed 5 feet" for each charge as
  a `scalePush`, and `requires: {poolLeft}` greys the Action with an empty pool (2026-12-27). The Ring's Break Item is by hand past its first charge.
- **Enchantment damage dice (2026-10-24):** a weapon enchantment's added damage dice (Flame Tongue's 2d6 Fire, Frost Brand's
  1d6 Cold, a Vicious Weapon's 2d6) are an ExtraDamage on that weapon's hits (`weapon:{{host}}`); only literal dice convert.
- **Reactions (2026-10-20):** Retaliation's Trigger names a common Action; Stone's Endurance reduces the damage of the
  attack on it (`rider.reduceDamage`); Countercharm is a feature with a ranged `testOffer`; Indomitable is a feature
  with its pool, no Action (reactions.md).
- **On-hit features (2026-10-20):** Devious Strikes' three options, Eldritch Smite, Hurl Through Hell and the Goliath's
  Fire's Burn, Frost's Chill and Hill's Tumble are own-hit Actions (reactions.md).
- **Pact Magic (2026-10-20):** the Warlock's progression is `pact`; Magical Cunning restores its slots; Mystic Arcanum
  brings four pools, which the spell marked as each level's arcanum offers (classes-and-spellcasting.md).
- **Tireless (2026-10-20):** its Short Rest Exhaustion is a `rest.completed` Trigger. An Item with Actions now carries its
  automatic triggers on its first Action.
- **Cantrip invocations (2026-10-20):** Agonizing Blast and Repelling Blast apply to every cantrip (the cantrip house
  rule, classes-and-spellcasting.md). Paladin's Smite and the Divine Smite spell are both offered on a hit
  (reactions.md).
- **Dropping to 0 (2026-10-20):** Relentless Endurance, Relentless Rage, Undead Fortitude (Zombie, Ogre Zombie) and Dark
  One's Blessing carry `zero-hp` Triggers (rule-elements.md).
- **Test offers (2026-10-20):** Peerless Skill, Dark One's Own Luck and Stroke of Luck (`setNatural: 20`) carry `flags.wildpath.testOffer`, which the engine
  offers on a failed test (classes-and-spellcasting.md). A ranged offer may also answer a foe's success (2026-11-14:
  `side`, `rangeTo`, `uncritical`, `unseen`; Boon of Fate, Bend Luck, Cosmic Omen, Astromancy Archive, Runic Shield, Guardian
  Emblem).
- **Smaller features (2026-10-20):**
  - Steady Aim, Superior Defense and Survivor are automated.
  - Nature's Ward (its Resistance by the land chosen since 2026-12-30), Second-Story Work, Alter Self's swim Speed and Sear Undead's dice now convert
    (classes-and-spellcasting.md).
- **Metamagic (2026-10-19):** its options are features flagged `metamagic`, which a sorcerer's spells offer
  (classes-and-spellcasting.md). Since 2026-12-05 each also carries its `castOption` (the data the engine reads). Empowered Spell is a choice on the cast (2026-10-20: its Action is gone). The class lists only what brings its Actions
  with it (`convertedIds`: gear, or a feature with `grants`).
- **Effects as markers (2026-10-19).** A dnd5e effect with no status and nothing WildPath maps (Alter Self's Aquatic
  Adaptation, Acid Arrow's lingering acid, a dragon's Detect Magic) is no longer dropped. It is a custom effect with
  no rules: its name, icon, duration, save policy and concentration. Its creature shows it, it expires on time, and it
  ends with its caster's concentration; what it does stays by hand (note: "marks its creature only"). SRD "concentration
  effect not converted" fell from 247 to 175 documents, and 210 SRD effects are markers. SRD automated Items rose from
  730 to 802, markers included. Live: Player1's QA Caster cast the SRD Alter Self (Aquatic Adaptation), 1 hour, and
  casting Bless ended it.
- **Temporary Hit Points (2026-10-19).** A heal activity of dnd5e's `temphp` type is healing of type
  `temporary` (durability-resolution.md): False Life, Heroism, Fiendish Vigor, Tireless, Adrenaline Rush, a
  Potion of Heroism, and the creatures casting them. SRD automated Items rose from 725 to 730. The Builder's healing
  rows have "Temporary Hit Points".
- **Escape DCs (2026-10-19).** A Grappled or Restrained effect row gets `metadata: {escapeDC}`, so the common Escape
  action can be taken against it. The DC comes from the Item's "Escape Check" activity: a number, dnd5e's
  `@skills.ath.passive` (the creature's passive Athletics: 10 + its modifier and proficiency), or an ability's
  8 + proficiency + modifier. Without that activity, "escape DC 13" in its text is used. In the SRD: 38 creatures
  and the Rope of Entanglement. The DCs are dnd5e's data, not checked against the printed stat blocks.
- **Effects that last until a next turn (2026-12-27).** dnd5e times "until the start of your next turn" by an expiry with
  no value (`sourceStart`, `sourceEnd`, `targetStart`, `targetEnd`): one round to that turn (`effectDuration`: Shield, Ray
  of Frost). Blink's Ethereal ends so too.
- **What a creature rolls each turn (2026-12-27).** Both are the effect's own Trigger with a draw (`turnDrawRule`):
  - "must roll 1d10 at the start of each of its turns to determine its behavior for that turn" with an embedded table
    (`behaviorRows`: Confusion, a Glabrezu's too): each row caps what its text denies ("doesn't move", "doesn't take an action")
    for that turn. The random direction and target are by hand (noted). Rows that don't tile the dice leave the table drawn to
    chat only (`drawsAtTurnStart`).
  - "Roll 1d6 at the end of each of your turns for the duration. On a roll of 4–6, ..." (`turnEndRoll`: Blink): a spell on its
    caster giving one condition becomes an effect lasting as long as the spell, whose roll gives that condition. It is not
    rolled while its caster has the condition already. The space it returns to is by hand (noted).
- **What a successful save gives (2026-12-27).** An effect named in `EFFECTS_BY_NAME` with `saveOutcomePolicy: "success"`
  (Ray of Enfeeblement's Brief Enfeeblement, Irresistible Dance's Short Dance) lands on a success only, has no repeated save
  and no Concentration, and is not an option of the `effect-choice`: the save decides.
- **What a stat block's hit or failure gives (2026-12-27, `outcomesOf`).** Where dnd5e's data lacks what a creature's text
  says its hit or failed save gives, the text adds it: a condition with its size limit and its time (Wyvern, Water
  Elemental, Giant Ape, Gibbering Mouther), one ending with the grapple beside it (`statusEnds`: Roper), `burning`
  (Magmin), or Advantage on the next attack against the target (Worg). One already given but with no end takes the time its
  text says (Lion, Merrow, Oni, Quasit). Sentences with any other "if", "while" or "when" are not read, nor are spells.
  "The target rolls 1d8 whenever it makes an ability check or attack roll and subtracts the number rolled" is a die off both
  (the Copper Dragons' Giggling Magic, whose effect dnd5e attaches to nothing; the die is the text's).
  "Until the end of its next turn, the target can't take a Bonus Action or Reaction ... and it can move or take one action on its
  turn, not both" (2026-12-27, `barred` and `moveOrAct`: Ice Spear, thrown and in melee) is an effect capping both at 0, with
  Daze's caps for the rest. "The target can't take Reactions until the start of the balor's next turn" (Lightning Blade) caps
  Reactions alone, unless an effect of its own already does (Slowing Breath).
- **What a failed save does beyond its condition (2026-12-27).**
  - "Disadvantage on Strength-based D20 Tests and subtracts 3 (1d6) from its damage rolls" (`abilityTestRules`: Weakening
    Breath, Ray of Enfeeblement) is Disadvantage on that ability's attacks, checks and saves, and the die off damage. dnd5e's own
    change for the breath, a die off Strength checks, is left out. The repeated Strength save has the Disadvantage too.
  - "can't take Bonus Actions or Reactions" (Confusion) caps both at 0. "While Deafened, the target also has Disadvantage on ..."
    (Cacophony) is an effect beside the condition, holding only under it.
  - "While Frightened in this way, ... it can't make Opportunity Attacks" (`noOpportunityWhile`: Mace of Terror) is the
    `no-opportunity-attacks` effect, ending with Frightened. Fleeing with only the Dash action stays by hand (noted).
  - "While Frightened in this way, a target can do only one of the following on its turns: move, take an action, or take a Bonus
    Action" (`oneThingWhile`: Abjure Foes) is Daze's three caps on a second effect row, as a condition row carries no rules.
    Each holds only while the creature is Frightened, so one immune to it is not limited, and the row ends as Frightened does.
  - An Adult Gold Dragon's Weakening Breath has DC 13 in dnd5e's data and text, the wyrmling's number: likely a source
    error, kept as it is.
- **The size an ability stops at (2026-12-27).** "If the target is a Medium or smaller creature, ..." puts that `maxSize` on
  every row its Action gives from there on, the ones "until the grapple ends" too (`sizeStopOf`: a Wolf's Prone, a Roc's
  Grappled and Restrained); a condition named before it lands on any size. A save on "one Large or smaller creature", on
  "each Medium or smaller creature in" a space or on whoever it runs through has it as `targeting.maxSize`, and one on a
  creature "Grappled by" its user has `sourceCondition` (`targetLimitsOf`: Constrict, Swallow, a Glabrezu's Pummel). By hand
  still: an area whose text only implies a size (a Bulette's Deadly Leap), and a Kraken's Swallow needing a creature it has
  Grappled, whose text dnd5e leaves incomplete. A use dnd5e aims at its user whose effect has such a size (a Mimic's Adhesive)
  is aimed at one creature it touches instead.
- **Second saves and the save a hit brings (2026-12-27).** Two stages ("First Failure ... Second Failure", `stagedFailure`)
  are one repeated save also where dnd5e splits them over two activities; the second is no Action (`secondStageSave`:
  Basilisk, Medusa, Cockatrice). The save after "it is subjected to the following effect" is free and asked on the hit even
  where dnd5e gives it an Action (Ghast, Death Dog, the lycanthropes), only on the creature types its text names
  (`riddenTypes`); an elf a Ghoul's text spares is by hand. A hit that lowers an ability score by dice rolls them as it lands
  (`scoreDrain`: a Shadow, its target dying at 0 by hand). A Death Dog's second bite starts its Poisoned anew beside the
  drain (the owner, 2026-12-06).
- **Breaths of two stages (2026-12-27).** The Silver Dragons' Paralyzing Breath and the Brass Dragons' Sleep Breath are read
  by `stagedFailure` too: Incapacitated, its save repeated once at the end of the creature's next turn, then the second
  condition with its own duration. Paralyzed repeats the save itself, at the breath's ability and DC (written on the row, as
  no Action's save gives them then); Unconscious ends on damage or another creature's shake. The 2nd Save is no Action.
- **Teleport bursts and the bat form (2026-12-27).** `teleportBurst` reads a burst where its creature was or lands (the
  Lich's Deathly Teleport, the Solar's Radiant Teleport: areas.md, "Teleport"). `speedForm` turns the Vampire's summoned Bat
  into its own transformation (classes-and-spellcasting.md), its form as a cloud of mist noted by hand.
- **AC against a hit, then a teleport (2026-12-27, `hitTeleport`: the Mummy Lord's Whirlwind of Sand).** The AC is its own
  creature's, offered as it is hit, until that attack is over. A reaction has no landing to place, so its teleport and the
  condition around its landing are two free Actions, each paid from a pool the step before fills and its next turn empties.
- **Its own next attack after a hit (2026-12-27, `outcomesOf`'s `attacks`: the Pirate Captain's Rapier).** Advantage until
  that attack or the end of the turn, from an automatic Trigger on the hit: an effect on an attack's user lands on a miss too.
- **What a hit adds under a condition (2026-12-27, `conditionalHit`).** dnd5e gives it as a second attack to pick ("Moving
  Attack", "Attack with Advantage", "Bloodied Attack"); the converter reads the text into the one attack and leaves the second
  out (`restatedActivity`), its dice the text's (a Boar's charge is 2d8, dnd5e's 1d6). "plus ... if the attack roll had
  Advantage" and "or ... if" are `ExtraDamage` rules on `attack.rollMode`, `attack.targetBloodied`, `attack.movedToward`,
  `attack.fromAttacker.grappled` or its own `bloodied`: the difference for one kind of die, `replacesBase` for another. A swarm's
  Bloodied dice are its base and the rest is added while it is not. "(with Advantage if ...)" beside the reach is a `RollMode`
  (Ankheg, the Bugbears, Mimic, the sharks and piranhas, Doppelganger). A charge ("moved 20+ feet straight toward it") is an
  automatic `attack.hit` Trigger (`chargeRider`) with its damage and Prone, only on a creature small enough, and an
  Allosaurus's then fills a one-attack pool its Bite is paid from (`chargeAttacks`). `movedToward` is 0 outside its creature's
  own turn of a started combat, so a charge there adds nothing. By hand: a Darkmantle covering its target only when it had
  Advantage.
- **Damage as a creature's turn ends (2026-12-27).** dnd5e's `turnEnd` activation is read as `turnStart` is
  (`turnAreaTrigger`): a Fire Elemental's, a Salamander's and a Balor's Fire Aura run by themselves on the enemies around them.
  A stat block's text that opens with "At the end of each of the X's turns, each creature" is read so whatever activation dnd5e
  gives it (`OPENS_ON_OWN_TURNS`: a Remorhaz's Heat Aura, an "action" there), on everyone unless "of its choice".
  "Creatures ... in the Emanation start burning" gives `burning` on the same Trigger, so an ally the elemental spares does not
  burn either (a shortcut); flammable objects are by hand.
- **A creature attached to its target (2026-12-27, `withAttachment`).** "the X attaches to the target" with "The target or a
  creature within 5 feet of it can detach the X as an action" makes the attack's hit give a custom hold, status `attached`
  (`escapeDC: "none"`, `escapeByOthers: true`, `endsWhen: "sourceDies"`, `stack: "separate"` so each of several attached creatures keeps
  its own): the target's Escape or another's Free ends it with
  no check. The document's turn-start damage is a Trigger on `around: {condition: "attached", from: "it"}`, `releaseOf` gives
  the Detach, and "While attached, the X can't make <this> attacks" is `requires: {not: {equals: {path: "holding.attached",
  value: true}}}` on the attack (action-definitions.md). The Stirge. By hand: moving the attached creature with its target.
- **Effects that end on damage (2026-12-27, `endsOnDamageOf`).** "The spell ends on a target if it takes damage" puts
  `endsWhen: "damaged"` on every effect its Action's failure gives, a custom one too (Hypnotic Pattern's Speed 0); "for 1
  minute or until it takes any damage" and "wakes up if it takes damage" on that condition's row only (Abjure Foes, Eyebite's
  Asleep); "This indifference ends if" on the effect of that name. "Someone within 5 feet of it takes an action to shake it"
  is the common Free, with no check (`escapeDC: "none"`, `escapeByOthers: "only"`). The charm spells' "until you or your allies
  damage it" is `damagedByAllyOfSource`, only its caster's side's damage; other causes in the same sentence are noted.
- **Sleep's two stages (2026-12-27).** Its Incapacitated repeats the save once at the end of its creature's turn, and a
  failure gives Unconscious. That second row comes from the creature itself, so a marker effect named for the spell (status
  `sleep`) holds the duration, the caster's Concentration, the damage ending and the shake: each condition ends with the
  marker (`statusEnds`), and the marker with the last of them. Creatures immune to Exhaustion
  succeed on the save (`immuneSaveOutcomes`), elves by their Trance.
- **No damage on a success (2026-12-27, `textOnSave`).** dnd5e's `onSave: "half"` is read as none where the text gives the
  damage to a failure alone ("must succeed on ... or take", "On a failed save, it takes", "Failure: 5 (2d4) Poison
  damage"). Any halving word, `[[lookup @damage.onSave]]` or a table in the text keeps dnd5e's half (Prismatic Spray). A
  save's damage its text deals only at the start of each turn is left to that turn (Ensnaring Strike).
- **The creatures an ability names (2026-12-27).** A stat block's save "one creature" makes is that creature, not dnd5e's
  template (`oneCreatureSave`: Aboleth, Chuul, Bugbear Stalker), with its size limit, the condition it must have from its
  user, and its range (the template's size when none is said). A feature that turns creatures reaches those of its type its
  user chooses in its Emanation (`turnedCreatures`: Turn Undead, Sear Undead) and ends on damage or once its user is
  Incapacitated or dies.
  - What its text asks of that creature is checked too (`targetLimitsOf`): "that has the Prone condition" (Trample), "Grappled
    by the kraken" (Swallow), "each creature Grappled by the otyugh" (Tentacle Slam: up to all it holds), "Charmed or Grappled
    by the aboleth" (Consume Memories: `fromSource.<condition>`). The Vampires' Bite, "that is willing or that has the ..." conditions, asks
    the controller of a creature with none of them (`targeting.willingUnless`, 2026-12-28). "Charmed by the succubus" (Draining Kiss) and "one Frightened creature" (Death Glare) are checked
    likewise.
  - Whom an area takes (`areaCreaturesOf`): "each enemy in", "each creature that isn't an Undead in", "each Humanoid and Giant
    in", as `targeting.eligible` (targeting.md). shortcut: a text whose saves name different creatures is not read.
- **A saver's type or size (2026-12-27, `typedSaveModes`).** "A Construct has Disadvantage on the save" (Shatter), "If the target
  is a Fiend or an Undead, it has ..." (the Talismans) and "A Large or larger creature has Advantage" (Ensnaring Strike)
  are the save's `rollModes`, beside its fighting one, which also reads "If you are fighting the creature" (Modify Memory).
- **Until its user is Incapacitated (2026-12-27).** "until you ... have the Incapacitated condition" and "ends early if you ...
  have the Incapacitated condition" end what a self Action gives its user (`endsWhenIncapacitated`, the `incapacitated`
  ending: Rage, Superior Defense, Draconic Flight, Divine Sense, Animated Shield). "You can't maintain Concentration, and you
  can't cast spells" (`NO_CONCENTRATION_OR_SPELLS`: Rage) forbids spells while it lasts and ends its user's concentration as
  it starts (`ends.concentration`). A potion or oil that gives "the effect of" a spell is not cast: its Actions carry the tag
  `spell-effect` beside `spell`, which that rule lets through, as do untrained armor's and a transformation's. Persistent Rage's exception (only
  Unconscious ends the Rage) is a `where` on the Rage's own ending since 2026-12-30. Wild Shape's end, which nothing reads, is by hand.
- **Grapples (2026-12-27).** Each Grappled row ends with its grappler Incapacitated, or beyond the Action's own reach
  (`giveGrappleEndings`; no reach for one with no range in feet: Water Elemental's Whelm, Invisible Stalker's Vortex).
  In a text saying "until the grapple ends" or "While Grappled, the target has the", that Action's other effects end with the Grappled (`statusEnds`). "Needn't
  spend extra movement to move a creature it is grappling" is `grapple.drag`, "costing it no extra movement" the hold's
  `dragsFree`. A swallow (Total Cover) whose target "is no longer Grappled", "isn't Grappled" or whose "Grappled condition ends"
  takes every Grappled off whom it swallows (`levels: -1`, with the swallow's save and size). A Mimic's Pseudopod holds from 30 feet, as dnd5e 6.0.2's data gives its reach.
- **Attacks as the stat block says (2026-12-27).**
  - A natural weapon with a range beside its reach (or Thrown) and no attack type of its own is "Melee or Ranged Attack Roll"
    (`meleeOrRanged`): one melee Action at its reach, one "(Ranged)" or "(Thrown)" Action at its range, both with its melee
    ability, as the stat block's one attack bonus says (Arcane Burst, Eldritch Burst, Flying Sword). One with a long range,
    converted as ranged only before (Ice Spear, Flame Spear, Harpoon, Ocean Spear), keeps its Item at range and gets a
    "(Melee)" one, so a creature already in a world keeps its thrown spear when refreshed; Refresh items offers the other.
  - A Multiattack pays for every Action of a weapon it names: thrown, two-handed and at range. "Multiattack (Vampire Form
    Only)" is read as any Multiattack. What a Bite's victim rises as (its `summon`) is not one of the attacks.
  - A `recharge` with no number in dnd5e's data is Recharge 5-6, and `SOURCE_AREA` corrects six breaths dnd5e left at
    another creature's area. `SOURCE_DAMAGE_TYPE` gives eight creatures' attacks the damage type dnd5e left out (a Frost
    Giant's Frost Axe). All were read in the SRD 5.2.1 PDF for each of the creatures concerned.
  - A Recharge that an item's only activity spends nothing of in dnd5e's data (an Ape's Rock) is spent by that activity.
  - "The <creature> can't take this action again until the start of its next turn" (`oncePerRound`, 40 Legendary Actions, 18 of
    them cast) is a pool of 1, `once-<item name>`, back at the creature's turn start, spent beside `legendary-action`. The same
    spell cast through Spellcasting or a Multiattack does not spend it.
- **Follow-ups that were passive notes (2026-12-30, `ACTIONS_BY_HAND`).** An item's cast may be written there too, by its
  Action's whole name (`cloak-of-the-bat/Cloak of the Bat: Polymorph`).
  - What only a GM can judge is a button on the GM's card (`gmPick`): a Greatclub's structures and fissure, a Horn's glass, the
    water a Freezing Sphere freezes. Interposing Hand's space is Difficult Terrain its hand carries.
  - A save within a distance of a wall is that wall's `margin` (Prismatic Wall's blinding save). A golem gone berserk is
    compelled with `forced` and `multiattack`.
  - The Cloak of the Bat's Fly Speed is a free Action (Grip Edges) whose effect ends in Bright Light: a `GrantMovement` rule
    reads no light. A Sphere of Annihilation's movement, and another creature's loss of control over it, are by hand.
  - Conjure Elemental's spirit carries its save as its summon's area (`carries`: its creature's own passive saves are that
    one), its own space included. A save on entering its space is by hand.
  - Pale Tincture repeats its save by a `time.elapsed` Trigger, as Befuddlement does, on a marker that counts to seven.
- **What a target's Hit Points decide (2026-12-27).** "If the target has N Hit Points or fewer, it dies" or "it has the <X>
  condition", "Otherwise, its Speed is 0", and Divine Word's table are read by `hitPointBands`: each effect row gets a
  `predicate` on its target's current Hit Points, a Dead row is added where dnd5e has none, and the rows are no longer a choice
  (Power Word Kill and Stun, also the Lich's and the Glabrezu's, Divine Word, Slaying Bow, the Incubus's Nightmare).
  - "Otherwise, it takes" gives each damage part the `predicate` above that limit, so what dies or sleeps takes none. Its
    dice are still rolled.
  - By hand, noted: the Sea Hag's Death Glare dropping its target to 0. Divine Word's Celestial, Elemental, Fey or Fiend is
    Banished with no end since 2026-12-30: its GM brings it back, also one that was already at home.
  - Power Word Stun has no save before its repeated one: `saveOutOf` puts that save's ability and DC on the Stunned row
    (`metadata.repeatSave`).
  - "Each creature of your choice in range", or "that you can see within range" (Compulsion, both Seeming Actions), is
    several targets, not one.
- **Several areas from one use, and ranges in miles (2026-12-27).** dnd5e's template count becomes `area.count`
  (`severalAreas`, areas.md): Meteor Swarm's 4, and Fire Storm's number choice of 1 to 10, also on the Fire Ring of Elemental
  Command. A range in miles is written in feet: Meteor Swarm, Clairvoyance, Project Image, Storm of Vengeance, Tsunami.
- **Text over dnd5e's data (2026-12-27).**
  - An enabled transfer effect the Item's own Action applies is that Action's only, not had by wearing it (`passiveEffects`).
    A utility that applies one with no target or range is on its user, for a Bonus Action when the text says "you can take a
    Bonus Action to" (`switchingOn`: Boots of Speed, the only SRD Item). The Boots' Opportunity Attack Disadvantage is a RollMode on
    `attacked`; "for a total of 10 minutes" is by hand, noted.
  - An AC bonus "if you are wearing no armor and using no Shield" gets that `wearing` predicate (Bracers of Defense).
  - "When you hit with a ranged attack using this weapon" (`rangedHitDamage`, Dwarven Thrower): that damage is left off the
    melee Actions, and what a Giant takes more is an ExtraDamage on the ranged one.
  - "the target has Advantage on D20 Tests" adds `attack` and `save.death` to dnd5e's saves and checks (Foresight).
  - A damage part with no type takes the one the text gives beside the same dice, when it gives only one (`saidDamageType`:
    Freezing Sphere).
- **Spells a class learns (2026-12-27).** `spellcasting.cantrips` is the "Cantrips Known" scale (`preparedTable`), and
  `spellcasting.spellbook` is read from a granted feature's "It starts with six level 1 ... spells" and "Whenever you gain a ...
  level after 1, add two ... to your spellbook" (`spellbookTable`). Each is left out when the class has none.
  `spellcasting.swaps` is when it may replace a cantrip or its prepared spells, from "Whenever you gain a ... level" or "finish
  a Long Rest, you can replace one of your cantrips", "one spell on your list" or "change your list of prepared spells"
  (`spellSwapsOf`). A Savant's "whenever you gain access to a new level of spell slots" is a `spells` step of its subclass at
  each such level (`laterSpellSteps`).
- **Class and species features (2026-12-27).** A save its text puts in an attack's place ("When you take the Attack action, you
  can replace one of your attacks with ...") costing one Action gets `replacesAttack` (`replacesAnAttack`: Breath Weapon, and
  thrown Acid, Alchemist's Fire, Holy Water, Net and Oil; not Oil poured on the ground). A Dash that gives Temporary Hit Points
  has the common Dash's effect too (`dashesForTemporary`: Adrenaline Rush). Slow Fall is a reaction to its own fall's damage
  (`REACTIONS`). Bardic Inspiration's own pool comes back on a Short Rest from bard 5, which is Font of Inspiration's rule: a
  rest reads one grant for each pool, so a second grant on that feature would depend on the Items' order.
- **What a lasting area gives only while in it (2026-11-14, `areaEffects`).** A lasting area's trigger effect gets
  `metadata.endsWhen: "leavesArea"` when its text holds it only while in the area ("while in the radius", "while within
  the Emanation", "halved in the area"): a custom effect by its own dnd5e description, else the spell's text; a
  condition by a sentence naming it ("the Restrained condition while in the webs"). One its description times ("until the
  end of its next turn") is left alone. SRD: Spirit Guardians' Half Speed (and the Priest's), Zone of Truth's Cannot Lie
  (and the four dragons' and the Sphinx of Valor's), Web and its casts as before. One with no `saveOutcomePolicy` on an
  entering trigger is left off a cast that acts (Spirit Guardians' and the Priest's Half Speed): the area gives it to
  those it covers as it appears, stamped, so it ends when they leave.
- **A hold's escape from its text (2026-11-07, `holdMetadata`).** "can take an action to make a [DC N] Strength
  (Athletics) check [against your spell save DC]", written or inline (`[[/check ... skill=ath dc=@attributes.spell.dc]]`,
  `[[/skill ath 10]]`), gives the hold its DC (N; the save's number; else `"save"`) and `escapeSkills` (that skill
  only). "On a success, the spell ends" adds `escapeEndsAll`. Ending on leaving the webs is the lasting area's (below).
  A passive check activity at that DC (Iron Bands' Break Check) is that escape, not a note. "or a
  creature within ..." / "or another creature" / "a creature that can touch" adds `escapeByOthers` (the common Free).
  Destroying what holds it ("Destroying the Net ... frees", "until the net is destroyed") is noted ("escape:
  destroying what holds it is by hand"), and so is a check's outcome that does more ("the item is destroyed", "further attempts ... automatically fail": Iron Bands).
  Since wave E C7 a body with statistics is the hold's `holder` and the lockout its `escapeAdds` (above), so those
  notes stay only where nothing is read.
  Web keeps its "the rest is by hand" note (Lightly Obscured, anchoring, the first time on a turn). SRD: Entangle, Black Tentacles, Ensnaring Strike, Web and its casts (Cloak of Arachnida,
  Wand of Web, Staff of the Magi, the Drider), Iron Bands, the Net and the Falling Net; the Druid's, Dryad's and
  Unicorn's Entangle.
- **Common actions taken by a feature (2026-10-19).** A utility activity named Dash, Disengage, Dodge or Hide (the
  Rogue's Cunning Action, Conjure Woodland Beings' Disengage) is WildPath's own common action at the activity's cost,
  and an effect named Disengaged, Dashing or Dodging with nothing of its own (the Monk's Patient Defense and Step of
  the Wind) is that action's effect. SRD automated Items rose from 713 to 719. A small table (`COMMON_BY_TEXT`) adds
  the activities whose 2024 text names the actions: with a Focus Point, Patient Defense is Disengage and Dodge
  (dnd5e gave only its unmapped Dodging) and Step of the Wind is Disengage and Dash; a Shadow's Shadow Stealth is
  Hide (725 automated).
  - Live (two browsers): Player1's QA Fighter used Cunning Action (Dash): Bonus Action spent, Dashing, movement 30 to
    60. Monk's Focus (Step of the Wind) gave Disengaged and Dashing for the Bonus Action and a Focus Point. Patient
    Defense (Focus Point) gave Dodging, paid with the Action once the Bonus Action was spent (the WildPath house
    rule, action-economy.md).
  - A Clay Golem's Hasten is Dash and Disengage. One that takes one action of several is an Action each
    (`COMMON_CHOICES`): Nimble Escape (goblins, Panther, Tiger, Saber-Toothed Tiger) is "Nimble Escape (Disengage)"
    and "Nimble Escape (Hide)"; a Vampire Familiar's Deathless Agility is Dash or Disengage. Live: an SRD Goblin
    Warrior used both as Bonus Actions, Hide at 1d20 + 6.
  - Not yet: Step of the Wind without a Focus Point (Dash as a Bonus Action), which dnd5e has no activity for.
  - Read from its own text (2026-11-14, action-definitions.md "An Item's Action that takes common actions"): the SRD
    Spy's and Assassin's Cunning Action are Dash, Disengage or Hide (an Action each, a Bonus Action), Fast Hands' Use an
    Object is Utilize, and the SRD Shadow's Shadow Stealth requires not being in Bright Light. Premium: a 2014
    sidekick's Cunning Action and Helpful, the Shadow Stealth of Tasha's shadow spirits, Nature's Mantle and Rage of the
    Wilds' Eagle follow on their reconvert. World Items already embedding them keep their old definitions until
    re-imported.
- **Creature skills (2026-10-19).** A creature's dnd5e skills convert to `skills.<skill>.proficiency`: 1 proficient,
  2 expertise (dnd5e's half proficiency is none). Before, every converted creature rolled its skills on its ability
  alone: a Goblin Warrior's Stealth was +2, not +6. All 375 SRD creatures changed.
- **Creature initiative (2026-10-19).** dnd5e's initiative bonus (`@prof`, `@prof * 2` in 2024 stat blocks) is an
  `initiative` Modifier on the creature's Traits, kept as a formula on its proficiency. 104 SRD creatures. Live: an
  SRD Adult Red Dragon's initiative rolled `1d20 + 12` (Agility +0, twice its proficiency of 6).
- **Hovering (2026-10-19).** dnd5e's `movement.hover` goes on the fly Speed the same effect grants: Fly, Gaseous
  Form, Wind Walk, a Potion of Flying, the Air Ring, and the creatures casting them (16 SRD documents). A hovering
  flyer knocked Prone does not fall. Live: Player1's QA Caster cast the SRD Fly on itself: "Flight", a fly Speed of 60
  with hover.
- **Ability scores (2026-10-19).** dnd5e changes to `abilities.<x>.value` (`add`, `upgrade`, `downgrade`, `override`)
  become `AbilityScore` rules. An `add` with a `downgrade` (an Ioun Stone's "+2, to at most 20") or a raised `max` (a
  Tome's 30) is one capped add.
  - SRD Items automated rose from 696 to 708: the Belts and Potions of Giant Strength, Headband of Intellect, Amulet
    of Health, Gauntlets of Ogre Power, Ioun Stones and Tomes.
  - A rolled change (a Shadow's "−1d4 Strength") is a choice of its −1 to −4 effects (below).
- **One of several effects (2026-10-19).** dnd5e lists an activity's effects as options its user applies. When an
  activity names more than one, the converted Action asks which ("Effect"). Each option keeps every condition its
  dnd5e effect brings (a "Blinded, Deafened, Stunned").
  - 38 SRD Actions asked then: Blindness/Deafness, Enlarge/Reduce, Bestow Curse, Contagion, Enhance Ability, Protection from
    Energy, Guidance, Unarmed Strike's Grapple or Prone, a Shadow's drain.
    Before, all of them applied at once.
  - A staged effect (a Gorgon's Restrained, then Petrified) is chosen at its first stage.
  - shortcut: an effect dnd5e names for its user ("Self: ...", a Darkmantle's Crush) is an option that applies nothing,
    with a note (2026-12-27): on the target it would be wrong, and an `appliesTo: "source"` row lands on a miss too.
    Upgrade when such a row can ask for a hit and end with the hold.
  - Live: Player1's QA Caster cast Blindness/Deafness at QA Failer, chose Deafness, and only Deafened was applied.
- **A follow-up spends no slot (2026-10-19).** An activity dnd5e marks as spending no spell slot
  (`consumption.spellSlot: false`) has no slot choice. Before, 26 SRD follow-ups spent a slot each time:
  - Hunter's Mark's Move Mark and Hex's Curse New Creature;
  - Flame Blade's attack, Heat Metal's reheat, Sunbeam's new beam, and more (Dragon's Breath's exhale was one until
    wave E C12 made it an Action its effect gives the creature touched, above).
  - shortcut: such a follow-up rolls its base level's dice.
- **A later use needs its spell running (2026-12-27, `gateFollowUps`).** A concentration spell's later use that nothing
  else gates requires a marker its cast leaves on its caster, held by the same concentration: Hunter's Mark and its
  Favored Enemy copy, Hex, Flame Blade, Heat Metal, Sunbeam, Eyebite, Alter Self, Dispel Evil and Good, Conjure Woodland
  Beings, Control Weather, and since 2026-12-30 a cantrip's at a cost of its own (Dancing Lights' Move Lights; Produce
  Flame's Hurl Fire, whose flame is its caster's timed effect with no concentration).
  - The marker is the spell's identifier, or `<identifier>-caster` where the mark on the target has that one (Hunter's
    Mark, Hex). A cast whose own effect is on its caster (Flame Blade) is marked by that effect.
  - Of several casts, the ones whose paragraph names the later use's thing leave it: Alter Self's claws need Natural
    Weapons.
  - "On a later turn" (Hex) and "on each of your later turns" (Heat Metal) also wait for the turn after the cast.
  - A later use giving the mark its cast gave moves it (`replacesEarlier`), so the first creature is no longer marked.
  - The marker stays with nobody in the spell's area, so Sunbeam and Call Lightning can be used again after a miss.
  - Not read: that using one of Dispel Evil and Good's two functions ends the spell.
- **Weapon kind (G8).** A weapon's attack carries `attack.weapon`: its base weapon (`longsword`, `light-crossbow`),
  `simple` or `martial`, and its 2024 mastery (`sap`), which weapon training and Weapon Mastery read. 93 SRD weapon
  Actions have one.
- **Weapons.** A Versatile weapon also has a two-handed Action rolling its larger die ("Longsword (Two-Handed)",
  1d10; a Spear's d6 becomes a d8). A magic weapon's bonus is a Modifier on its own attack and damage rolls, and an
  attack's own bonus one on its attack roll.
- A potion or scroll is only its Actions; using one spends its single use.
- **Drinking or administering a potion (2024).** A magic potion its text says is drunk (26 SRD Actions, the spell
  "effect" of a Potion of Speed, Growth, Diminution or Gaseous Form among them) targets its user or one creature within
  5 feet not hostile to it (`range: touch 5 ft`, `targeting: single, notHostile, selfIfNone`): with no creature
  targeted its user drinks it; its effects, healing and save land on the creature given it, its user is their source
  and pays the potion's use once. An oil (applied), a spell its drinker casts ("you can cast Animal Friendship") and an
  Action it lets its drinker take later at range (Potion of Fire Breath's exhale) keep their own targeting. shortcut:
  forcing a potion on a hostile creature is by hand.
- **A willing creature.** An Action whose text says "willing creature" (Haste, Fly, Mage Armor, Water Breathing, and
  the items and creatures casting them) never targets one hostile to its user (`targeting.notHostile`), unless its
  text also allows "an unwilling creature" or it attacks, saves or deals damage (Dream, Dimension Door's damage).
- **Attunement (2024).** A magic item that needs it (`system.attunement: "required"`, 125 SRD Items) gives its
  rules only once attuned from the sheet, and while equipped. A creature can be attuned to three at most. Its Actions
  (a wand's Fireball) are unavailable on the bar, and refused by the authority, until it is equipped and attuned.
- **Charges and uses regained in part** (`regain`, rule-elements.md): a wand's "1d6 + 1 charges at dawn" on a long
  rest, a feature's "one use on a Short Rest". Dawn, dusk and "per day" are a long rest. 174 SRD Items.
- Left by hand:
  - only an item added from a compendium brings its Actions;
  - armor training (proficiency) is not checked.

Live (two browsers, 14.369): Player1 equipped Chain Mail and a Shield (AC 13 to 18), cast Mage Armor, hit the
Bandit Captain with Longsword (Two-Handed) for 1d10, and cast the Wand of Fireballs' Fireball: one charge spent, QA
Saver saved and QA Failer failed. Dropping the Wand of Fireballs on QA Caster's sheet added its Fireball with 7
charges; deleting the wand from the sheet removed it. A character with the wand at 1 charge kept 1 after a short
rest; a long rest rolled 1d6 + 1 (4 + 1) and it had 6, with "Wand of Fireballs regains 5" whispered to the GM.
A character's equipped Cloak of Protection gave nothing until Player1 attuned it (AC 10 to 11). With the Ring of
Protection and Bracers of Defense also attuned (AC 14), attuning a fourth item was refused. With the Wand of
Fireballs carried but not equipped, its Fireball was greyed out on Player1's bar, and using it anyway was refused
("Wand of Fireballs must be equipped and attuned to use this."), with no card and no charge spent.

### Effects with their own changes (G3)

An activity's effect that changes the creature becomes a custom effect (`effectRules`, dnd5e-to-wildpath.mjs). It
keeps its name and icon, its dnd5e duration, the spell's concentration, and "only on a failed save". Its changes map
to rules:

| dnd5e change | Rule |
| --- | --- |
| `bonuses.mwak/rwak/msak/rsak.attack` | Modifier on `attack` (all four alike), else `attack.weapon`/`attack.spell` for melee or ranged |
| `bonuses.mwak/rwak/msak/rsak.damage` (a number) | Modifier on `damage.weapon`/`damage.spell` |
| `bonuses.abilities.save/check`, `abilities.<a>.bonuses.save/check`, `skills.<s>.bonuses.check` | Modifier on `save`, `check`, `save.<a>`, `check.<a>`, `check.<skill>` |
| `abilities.<a>.save/check.roll.mode`, `skills.<s>.roll.mode` | RollMode: advantage or disadvantage |
| `attributes.ac.bonus`, `attributes.init.bonus`, `attributes.hp.tempmax` | Modifier on `defense.ac`, `initiative`, `resources.health.max` |
| `traits.dr/di/dv/ci.value` | GrantResistance, GrantImmunity, GrantVulnerability, ConditionImmunity |
| `attributes.movement.walk`: add, multiply, override or downgrade | Modifier (Haste doubles), or a ResourceCap |
| `attributes.movement.fly/swim/climb/burrow` | GrantMovement |

A dice value ("1d4", "-1d4") becomes a dice Modifier rolled with the d20 ([rolls.md](../architecture/rolls.md)).
Every other change is noted, never approximated.

## Books on paper as local modules (2026-10-20)

A book the maintainer owns only on paper becomes a local module too. Maintainer (2026-10-20): "make modules for bought
content including what i have in paper".
- **Its sources.** They are WildPath documents, authored on this computer in
  `<Foundry Data>/wildpath-sources/<book>/`, outside this repository:
  - `book.json`: `{title, version?, rules?, thirdParty?}`;
  - `items/`, `creatures/` and `classes/`: one JSON file each. A document exported from a world (Export Data) will do: the
    build gives it, and the Items and effects in it, the `_key` the Foundry CLI needs (`withKeys`, 2026-12-27).
- **Building it.** `node scripts/content/build-local-module.mjs <book>` writes `<Foundry Data>/modules/wildpath-<book>`.
  - Each document gets a stable id from its name.
  - Its source is that book: `system: "wildpath-paper"`, its rules, an identifier from its name, and `thirdParty` for
    a third-party book. The source gates read it.
  - It is never committed or shared.
- **Writing a package** is shared with the book converter (`local-module.mjs`):
  - Every Action is validated first and ids must be unique, or nothing is written.
  - The new package is built beside the old one and swapped in. The old one is renamed aside first, which fails
    without changing anything while Foundry holds its packs open.
- **Enabling it.** Return to the setup screen and launch the world so Foundry finds the module, then enable it in
  the world.
- **First module, Xanathar's**, with three feats:
  - Infernal Constitution: Tiefling; resistance to cold and poison.
  - Squat Nimbleness: walking speed +5; its "Dwarf or a Small species" is shown as text.
  - Bountiful Luck: Halfling; an ally's natural 1 on a check or save within 30 ft may be rerolled for its Reaction,
    never its own roll (`testOffer.others`, `natural`).

- **Text not carried out (2026-12-27, gap batch 15).** Pass without Trace's +10 is one `Aura` on allies within its 30 feet
  (`sharedBonusAura`), its caster among them (also the Dryad's, the Unicorn's and a Staff of the Woodlands' casts). shortcut:
  "each creature you choose" is every ally. A caster with no Token still has it (`ownersFor`). Banishment and a gold dragon's Banish also give Banished (rule-elements.md).
  Adamantine Armor is an Action that makes a Medium or Heavy armor never critically hit.

- **Lamps and Lanterns are lit again (2026-12-27).** A `LIGHT_SOURCES` entry marked `refilled` (Lamp, Hooded and Bullseye
  Lantern) drops dnd5e's one use with no recovery: its lighting costs its action only. The Oil it burns is by hand until
  Q151 (c). An item whose text says it "burns for N hours on 1 pint of oil" (`burnsOil`, the Lantern of Revealing) does
  the same. Torch, Candle and Oil are unchanged. SRD reconverted: the four Lamps and three Lanterns, nothing else. A creature that already carries one needs Refresh items.
- **Why Hide and Steady Aim are refused (2026-12-27).** Their Actions carry `metadata.requiresReason` (action-definitions.md
  "Requires"): Cunning Action's Hide, eight monsters' and Steady Aim, nothing else.
- **Ritual Adept (2026-12-27).** `unpreparedRituals` reads "cast any spell as a Ritual if that spell has the Ritual tag and
  the spell is in your spellbook. You needn't have the spell prepared" (and the 2014 wizard's wording) into its cast option
  (classes-and-spellcasting.md "Casting unprepared"). Only Ritual Adept changed.

## Source gating (2026-10-20)

The level-up dialog offers feats and subclasses only from the sources the world allows. There are five world settings,
all on by default; `sourceGate` in `helpers/level-up.mts` decides which one an entry falls under, from its
`flags.wildpath.source` and the package holding it:

| Gate | What falls under it |
| --- | --- |
| `core2014`, `core2024` | The SRD (`wildpath`) and the local PHB, DMG and MM modules, by `source.rules`. |
| `supplement` | Any other local `wildpath-…` module (Tasha's, the paper books). |
| `ua` | A book whose name says Unearthed Arcana. |
| `thirdParty` | `source.thirdParty` (Humblewood), and anything WildPath did not convert (homebrew compendiums). |

The filter runs before entries are merged by name, so a PHB "Alert" never hides the SRD one. Browsing compendiums
isn't gated; Foundry's own compendium visibility covers whole books.

Live (14.369): QA Fighter's level 8 offered five feats. With "Offer 2024 core content" off, it offered only the
ability increase.

## WildPath Actions

Mechanical data only, with no descriptions (AGENTS §22). Item names are functional labels, for the
maintainer to review.

| Action | Mechanic it represents |
| --- | --- |
| Melee Strike | melee weapon attack, 1d8 slashing |
| Ranged Shot | ranged attack with normal and long range (80/320 ft), 1d6 piercing |
| Quick Jab | a Bonus Action attack, 1d4 bludgeoning |
| Trip | a hit applies Prone |
| Venom Burst | Fortitude save DC 13: 2d6 poison, half on a success, Poisoned on a failure |
| Mending Touch | healing, 1d8 |
| Scaling Bolt | 2d6 fire, cast with a level 1 or 2 slot, +1d6 per level above 1 |
| Burning Ground | 10-ft lasting area: 2 fire on casting, then 4 fire on entering or starting a turn there |
| Guardian Aura | 5-ft concentration aura: 3 radiant to creatures it enters or that start a turn in it |

Each mechanic was first proven live in the representative gate (M1–M3).
