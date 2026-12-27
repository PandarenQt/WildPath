# WildPath — Current Project State

## Current state (verified 2026-12-25)

- Branch `port/live-proof-donor`, started from `origin/milestone/action-runtime-live-proof` at `1ee4c316`
  (Checkpoint 11, 2026-12-07) and tracking `origin/port/live-proof-donor`. The live-proof remote branch is the source
  of truth. Merged to `main` on 2026-12-26 (fast-forward).
- **A parallel line exists; it is used only as a source of pieces to port.** `milestone/action-runtime-representative-gates`
  (406 bot commits, local only, decisions 1-241 in its `nextPromptForCodex.md`) forked from `main` and shares no history
  with live-proof. The local branch named `milestone/action-runtime-live-proof` (`ca75741f`, 5 bot commits) is part of
  that line, **not** the remote branch of the same name: never push it under that name.
- Ported so far (commit `6ef2c164`, `docs/architecture/world-migrations.md`):
  - an Actor being created (pack import, paste, JSON import) takes migrations 1 and 3 in `WildPathActor#_preCreate`
    (`actorCreateFix`);
  - world migrations also walk the world's own unlocked compendium packs (`worldPackDocuments`; system and module
    packs are never written).
  The donor's id-based migration runner and its 10 steps were not ported: they repair data written under the donor
  line's own decisions, and switching to an id list would change the stored setting.
- Candidates left to compare before porting: ruleset policies (2014/2024), zero-hit-points resolver, dice and damage
  policy adapters, gridless areas, inventory repository. Compare each with live-proof's own version first.
- Tests (2026-12-23, after the speed fix below, every test file run): 3,397 tests, 3,394 passed, 1 failed, 2 skipped.
  `npm run typecheck` clean. The failure is `test/mts-sync.test.mjs`, on line endings only (`core.autocrlf=true` gives a
  CRLF checkout, `tsc` writes LF): all 91 built files match their sources otherwise. An earlier note here said 1,889
  passed; that run was incomplete.
- `npm install` is needed once per machine: without `@foundryvtt/foundryvtt-cli`, `content-packs`, `local-module` and one
  `dnd5e-converter` test fail on the missing package. Done on this machine.
- Speed fix (2026-12-23, `module/helpers/resolution-state.mjs`): every update of a ResolutionState checked and copied
  the whole state several times. It now checks and copies in one pass, and the pipeline copies only the changed fields of
  a state nobody else holds. The Hellish Rebuke test of `test/foundry-action-runtime.test.mjs` went from 18.5 s to under
  3 s; that file (392 tests) had not finished in ten minutes. Not yet timed in Foundry. What remains is mostly the size
  of the state (about 800 KB at its largest in that test, half of it `results`).
- SRD gap census (2026-12-23): 95 real gaps. The books' conversion notes are not on this machine; the last count with
  them was 1,040 at `f4a57619` (`gap-analysis-f4a57619.md`).
- Quench v0.10.0 is installed in this machine's Foundry and enabled in the disposable world `wildpath-action-qa`, and the
  compiled packs are built (2,447 documents). That world was last run by the donor line's code (system version 0.0.1),
  so its first launch on this branch runs this branch's migrations over donor data.
- Full Quench run (2026-12-24, Foundry 14.369, new disposable world `wildpath-live-qa`, one GM): **113/113**. The first
  pass was 109: two `action-results` cases and one `combat` case were out of date, and the 20-Token speed probe was over
  budget (rule reading is now about twice as fast). New characters' Tokens are now linked to their sheets.
- The lanes `lane/leftovers` and `lane/srd-gaps` were still running when Checkpoint 11 was cut (`session-handoff.md`).
  Their branches are not in this clone, so any later commits are only on the machine that ran them.
- Two-browser pass (2026-12-24, GM and Player1, same world): vehicles, shared Bastions and creature spaces, **24/24**
  cases (8 each). It found three bugs, fixed with regression tests: a player's action bar did not follow boarding, role
  changes and leaving a vehicle; a Bastion map window left open erased squares saved since; a Flaming Sphere rolled into
  a creature neither made it save nor stopped. Not covered: squeezing, vehicle Opportunity Attacks, a second GM client.
- Tests after these fixes: every Node test passes (3,401 tests, 2 skipped); `mts-sync` passes once `npm run build` has run.
- The Griffon's Saddlebag (2026-12-24): Books One and Two convert from the publisher's dnd5e modules, Three and Four from
  PDFs of their magic items (`content-packs.md`). All four are local modules on this machine. Checked live (14.369, one
  GM): all 6,477 documents load, none invalid, and five items were tried on a character. An on-hit extra damage offer has
  only unit tests. Still by hand: 291 / 400 / 418 / 345 Actions (Books One to Four), the two vehicles, damage over time.
- A weapon's lasting benefit was lost for every source, the SRD too; it is now gear (`content-packs.md`). The SRD
  packs come from dnd5e 6.0.2: never regenerate them from the installed dnd5e (`content-packs.md`).
- Item effects as homebrew building blocks (2026-12-24 and -25, the owner's request: abstract, never code for one named
  item). Everything a book item needs is data a GM can also write in the item sheet (`homebrew-content-builder.md`):
  - Rounds one and two: Triggers, bonuses, test offers, damage rerolls, long uses and `creature.dropped` can be made with
    the forms, and `scripts/content/item-text.mjs` reads the regular wordings of item texts into them. Checked live: a
    Trigger built with the form fired in combat, `creature.dropped` fired once per kill, a light toggles, and all 6,496
    documents of the four books load with none invalid. Test offers, damage rerolls and long uses have only unit tests.
  - Reading text by pattern stopped paying off (1,454 to 1,406 Actions by hand), so what is left is **authored**: agents
    write each item's rules as data in `<Data>/wildpath-authored/<source module id>/`, outside the repo, and the converter
    lays them over the item (`content-packs.md`, "Authored rules"; `authored-work.mjs`, `authored-check.mjs`).
  - The pilot (180 texts) showed shapes the engine took and ignored. It now reads them or says that they can't count, and
    knows damage dealt, causes of damage, proficiency from items, and pushes from an area's centre (`rule-elements.md`).
  - The full run over the other 1,631 texts, then two more passes over all of them as the engine learned new shapes
    (2026-12-25): 1,976 entries, 0 refused; 266 need nothing by hand, the rest name what is left (4,693 lines, from 5,659
    after the first run). Each batch was corrected by a second agent. The files are installed in
    `<Data>/wildpath-authored/` on this machine and exist nowhere else: back that folder up. Actions still "manual":
    21 / 15 / 0 / 3 (Books One to Four), from 1,406 together.
  - What the engine learned (each documented where it belongs in `docs/architecture/`): situational "only when" rules,
    d20 test events, dice faces, damage by type, bursts on a creature hit, reach, one attack replaced, attunement
    requirements, time of day, item sets, metal, breathing, death saves, plain ability escapes, endings by place,
    distance or lost item, summons that leave or turn hostile, free movement, pushes with impact, healing received, speed
    floors, critical hits undoubled or barred, areas replacing themselves, Triggers given to summons.
  - Rules that changed for everyone: attacks beyond normal range have Disadvantage (it was missing; `long-range` can be
    lifted by a rule); a revived creature's death saves and defeated mark are cleared; `targeting.eligible` is judged for
    reactions; rolled amounts are rounded down and never below 0; an enchanted weapon counts as magical; closing an "only
    when" question inside an Action ends that Action; a Trigger with `endsEffect` ends its effect even when it reaches
    nobody.
  - Live (14.369, one GM, 2026-12-25): all 8,239 documents of the four books load, none invalid; every one of the 8,176
    items was put, equipped and attuned, on a character without an error. Tried in play: ally heals sparing enemies,
    halved magical healing, an ending by place, a push into a wall, a night-only bonus, free movement, long range, the
    revival reset, "Attune anyway?", the Metal choice, `summon.ended`, bursts, test events and offers, long uses. With
    a second browser as Player1: attunement refused by name, the "only when" and test-offer questions of a save the GM's
    creature forces go to the player alone, a player's push into a wall deals its damage once, `replacesAttack` is paid
    with the Action, a summon turns hostile. Not tried live: a second GM, `replacesAttack` with Extra Attack, chained
    targets, random pushes, death-save Triggers, typed dice for the new questions.
  - Revival spells (`09dc1d52`, 2026-12-25): Revivify, Raise Dead, Resurrection and True Resurrection end Dead and heal;
    all but Revivify end Poisoned; Raise Dead and Resurrection give all four days of Resurrection Sickness (they asked for
    one, so -1 instead of -4); True Resurrection also ends curses and contagions (it only spent its slot). Revivify's
    1 Hit Point was stored as damage and harmed its target; the converter now reads damage typed "healing" as healing.
    - The same holds for the Rod of Resurrection, the Deva's, Planetar's and Solar's casts, and the copies in Books Two and
      Three. For Book Two, `book-2-05.json` in `<Data>/wildpath-authored/` changed: back that folder up again.
    - Live (one GM): the four spells on a dead character and a dead NPC, and the Solar's Resurrection on a character: Dead,
      the death saves and the defeated mark clear, Hit Points return. Not tried live: paying the spell slot, a player's
      client, the Rod, the Deva, the Planetar, the books' items.
    - Copies already on a character keep the old rules until the GM runs "Refresh items from compendiums".
    - By hand: Reincarnate, how long ago and how the creature died, the 1-hour casting times, and half the maximum Hit
      Points for Book Two's quick Raise Dead (it gives 1).
- Tests (2026-12-25, last run, at `09dc1d52`): 3,828 tests, 3,826 passed, 2 skipped, 0 failed; `npm run typecheck` clean.
  If `mts-sync` fails after a merge or checkout, run `npm run build` (line endings only). Totals noted
  on 2026-12-24 and in that day's commits may be higher: that split of the suite could run 262 tests twice.
- Live after the five lane commits (2026-12-26, at `cd8e11abc`, Foundry 14.369, a copy of `pathing-wild`): every document
  of the system's and the five installed book modules' packs loads (7,906, none invalid); full Quench run **113/113**
  (one GM). As Player1 with fixed dice: Sorcerous Burst at level 5 with Charisma +4 dealt 2d8 plus four extra dice (48);
  Forceful Hand (modifier +4) pushed 25 ft, and 5 ft when a creature stood in the way. Node: 3,851 tests, 3,849 passed,
  2 skipped. Not tried live: pool-paid cast options, Projected Ward, Battle Master maneuvers and Favored Foe (premium
  books, not reconverted).
- Second live pass (2026-12-26, same code, GM and Player1): vehicles **8/8** (coming aboard by drop, the bar following role
  and leaving, a crew Action paid by the crew member, refusals, riding along, Damage Threshold, immunities, destroyed at
  0), shared Bastions **8/8** (found, join, own squares only, a window left open, limits, the turn, covered losses and shutdown,
  leaving) and Wave E **18/18** (`wave-e-live-qa.md`). The creature-space cases of 2026-12-24 were not repeated.
- Fixed (2026-12-26): "Refresh items from compendiums" listed 84 Items again right after writing them, as it compared JSON
  text: field order, or `<br>` against `<br />`. `module/helpers/pack-refresh.mjs` now ignores both; live, the list empties.
  It also leaves summoned creatures alone now: it wiped their summoner's numbers (Steel Defender's Rend, +6 to +4).
- Fixed (2026-12-26): with several Tokens linked to one Actor on the canvas, an Action acts from the selected one (attacks,
  areas, teleports, pushes, summons). With none selected, every Action is refused with "Select the one that acts" before it
  asks for a choice or a place, instead of "a choice is missing" or a start from the first Token.
- Review fixes (2026-12-27): an Opportunity Attack names its target by its Token alone, so nothing its damage should set off
  ran (`plannedActor`, `damagedBy` in `foundry-v14-dying.mts`); live, an Ochre Jelly now splits during its own paused move.
  Attacks, pushes, carrying, teleports and area heights read where a Token was written to (`standingAt`), not the frame
  the GM's canvas is drawing. An extra-Reaction pool is
  capped with the Reaction (live: Stunned Marilith). A pit's falls start together (live: one Feather Fall for four).
- Click to attack (2026-12-26, owner-approved plan): on its own turn a player's plain click on a hostile Token targets it and uses
  the first usable plain weapon attack in range (`helpers/click-attack.mts` chooses, `applications/click-attack.mts` is the
  Token class, the hover card and the client setting `clickToAttack`), through `Item#use`. A single-target Action clicked on
  the bar with nothing targeted is aimed by the next click (`pickFoundryTarget`).
- Walk, then attack (2026-12-27, step 5b): a click on an enemy out of range, or behind Total Cover, draws the cheapest way within
  the movement left (`helpers/walk-path.mts`, A*; `adapters/foundry-v14-walk-path.mts` asks Foundry for each step's walls,
  takes terrain, spaces and the feet left from the authority's own `voluntaryMovementPolicies` and `movementLeft`, and never bends around a creature the player can't see). The second click moves with `TokenDocument#move`, through the
  staged movement authority, and attacks only where it arrived. Live with a player: on hexes, through mud, around a wall, through an Opportunity
  Attack, and stopped by Restrained. Limits: gridded Scenes only, at most 800 places tried, and a weapon that already reaches
  (a thrown Javelin) is used from where the creature stands.
- Landing page (2026-12-26, owner's request): a Scene with `flags.wildpath.landing` (`enabled`, `title`, `party`, `links`: UUIDs;
  all optional) shows one HTML element over its canvas (`helpers/landing-page.mts` is the view, `applications/landing-page.mts`
  the element, the drop target and the Scene sheet's fields). It places nothing on the canvas and stores no copy of a character.
- Wrong rules fixed (2026-12-26, SRD packs regenerated from dnd5e 6.0.2):
  - Thrown melee weapons have a melee and a thrown attack, on creatures too. Contagion and Bestow Curse are complete but for
    the two parts below. A longer duration from a higher slot is read (Hex, Hunter's Mark, Dominate, Geas and others). The
    Oathbow has its long-range lift.
  - "Until the end of your/its next turn" ends right on anyone's turn (`sourceTurn...`, `targetTurn...`). Custom effects with
    such a time never ended at all, and an effect applied again kept its first start: both fixed in
    `condition-effect-commit-resolver.mjs`. An effect stuck in a world before this must be removed by hand.
  - Two older notes were not found in any source here: ability-score curses ending after 1 round, and an extra action cost
    on reaction spells.
  - Live (14.369, one GM, `wildpath-live-qa`): Javelin both ways, Chill Touch, Contagion up to its third failure, Bestow
    Curse's lost turns; on 2026-12-27 also Contagion's three successes, Hex at level 3 and `targetTurnEnd` (Daze).
  - By hand: Contagion's save when something would end Poisoned, Bestow Curse's extra damage from the caster's spells.
  - Tests: 3,874, 3,872 passed, 2 skipped, 0 failed; typecheck clean.
- Display upgrades (2026-12-27, unreleased, for 0.11.0; `CHANGELOG.md` "Unreleased"): reaction prompts as buttons with one
  per slot (`reactionButtons`, `slotOptions`), End Turn's unspent list and question (`unspentOnTurn`, client setting
  `askEndTurn`), counters an Action would spend (`spends` in `action-bar-context`), odds with reasons
  (`rollModeReasons`, `contribution-names`), the sheet's number breakdowns (`breakdowns`). No rule changed. Each has
  tests of its helper and was checked live as a player in `wildpath-live-qa`.
- Aim several targets from the bar (2026-12-27, unreleased): `Item#use({aim: true})` aims after the slot is chosen
  (`aimTargets`, `pickFoundryTargets`), and Magic Missile's shares travel as `targetRefs[].count` (`action-definitions.md`,
  "Repeatable targets"). 3,887 Node tests pass, 2 skipped. Checked live as a player: Bless at slot 2 on two of four,
  Magic Missile two and one, Escape. A touch screen can't finish early (no Enter key).
- Gap batches 1 to 3 (2026-12-27, from a new search of the code: 21 batches, in the vault's `Planning/Gap Batches
  2026-12-27`): a click attacks with Extra Attack and Multiattack (`isPlainWeaponAttack`), `requires` is judged where the
  Token stands everywhere, the odds use the roll's own bonuses and the save the target would choose, and a flyer falls when
  its flight ends, when Incapacitated or dead (`onFlightEnded`). Checked live. Its review's fixes: `safeDescent`
  (Wind Walk, Winged Boots land unhurt), one fall where the creature is now, the spell DC bonus and natural floors in the odds.
- Gap batch 4 (2026-12-27): Vampiric Touch and Call Lightning have an "(Again)" Action without a slot (`repeatedUse`), Call
  Lightning strikes 5 feet around its point (`pointArea`) and asks about a storm (`stormChoice`). SRD packs reconverted.
  Checked live.
- Gap batch 5 (2026-12-27): "a creature you can see" is a target rule (`targetsSeen`, refusal `NotSeen`) and a creature's
  type passes or fails a save (`typedSaveOutcomes`); an automatic result offers no reroll. SRD packs reconverted. Checked
  live.
- Gap batch 6 (2026-12-27): the action bar and the turn order work from the keyboard (`hud-focus.mts`; Shift+B, Shift+N) and
  the turn order scrolls to a new turn only. Checked live.
- Independent review of batches 4 to 6 (2026-12-27): five bugs found, all fixed: a repeat lost its spell's upcast level
  (`recordCastLevel`), a follow-up of a spell counted as a casting (now `component:none`), a mouse click on a HUD button took
  the keys after a redraw, Escape on the bar closed windows, and the turn order reopened at its start.
- Gap batches 7 and 8 (2026-12-27): the census counts silent gear and inflected wording (`SILENT_NOTE`), and SRD gear goes
  through the passive item-text readers, with new sentence shapes and rows for five items. Live: Displacement, Warmth,
  Feather Falling, Brooch and Belt. Census: SRD's silent gaps now 14, honest ones.
- Gap batch 9 (2026-12-27): Sculpt Spells (an `always` cast option, `save.spared`), a Champion's Defy Death (critical range
  on `save.death`), Boon of the Night Spirit whole; a feat with Actions keeps its passive rules on its first Action. 
- Gap batch 10 (2026-12-27): Gust of Wind, Aura of Life, Wind Wall and Holy Nimbus last (`moveArea` with no `distance` is
  placed anywhere its shape may start), and a line's `width` is laid out. Checked live.
- Gap batch 11 (2026-12-27): feats and boons ask their ability increase (`featSteps`, `improvement` step's `max`). Checked live.
- Gap batch 12 (2026-12-27): an Immunity that `heals` (golems), `automatic-miss` on `attacked` and automatic saves (Rakshasa),
  Agile, an Invisible Stalker's own effect. With it the fixes of a review of batches 7-10: `push.from: "line"`, Sculpt Spells
  on a wand's spell and on a lasting area's later save, a boon's rules on its feature (an Action's own never count for its
  creature), the cause `ranged-weapon`. Checked live. By hand: a Marilith's Reaction every turn (with batch 21c).
- Gap batch 13 (2026-12-27): the GM deals damage or healing to any Tokens (`module/applications/gm-damage.mts`): one amount
  rolled for all, an authority Action per creature. Checked live.
- Gap batch 14 (2026-12-27): the GM asks for a check or save (`module/applications/roll-request.mts`, `rolls.md`). Checked
  live in two browsers, with a reroll and a physical die.
- Gap batch 15 (2026-12-27): the action bar's concentration chip with End (`adapters/foundry-v14-concentration.mts`, query
  `wildpath.endConcentration`), and a warning on what would end it. Checked live as a player.
- Gap batch 16 (2026-12-27): the sheet's defenses, time left on effects, Actions in the bar's groups (`actionGroupOf`) and a
  name filter. Checked live.
- Gap batch 17 (2026-12-27): the action bar's tooltips say what an Action does (`actionLines`, worked out when pointed at), and
  `metadata.materials` names a costly Material component (tooltip, choices, chat card; never charged). `component:costly-material`
  now follows the material's words, as dnd5e leaves most costs at 0.
- Gap batch 18 (2026-12-27): the bar's groups are `<details>`, folded ones kept in the client setting `foldedBarGroups`; the
  groups scroll past 30% of the window's height.
- Gap batch 19 (2026-12-27): the GM assigns a companion from the creature's sheet (`applications/companion-control.mts`).
- Gap batch 20 (2026-12-27): an Action with no area ends or burns a lasting area by its damage type where its hit creature
  stands (`areas.reach`); a check reads the `checked` roll modes of whoever its user targets (Inscrutable). Batch 21 (2026-12-27, in parts): extra Reactions, a Hydra's for
  its heads and a Marilith's on every turn (`GrantResource` `atTurnStart`, `atEveryTurn`). A review of batches 11 to 20 found 14 bugs,
  all fixed with tests (`rollTest.forced`, `metadata.sourceless`, `areas.reach` after a reaction). Feather Fall spares
  up to five falling at once (`rider.otherFalls`; falls are hurt one after another). A Black Pudding and an Ochre Jelly
  split by themselves (`summon.replacesSource`, the event `damage.subjected`), checked live.
- Combat sounds (2026-12-27, step 6a): the GM picks files per cue, heard with the floating text (`applications/combat-sounds.mts`).
  No files ship: the owner has not said where they would come from. Next: a review of batch 21, then Sequencer animations (6b).
- Release 0.10.0 (2026-12-27, owner-approved): `scripts/build-release.mjs` lists what ships, `.github/workflows/release.yml`
  tests and packages every push to `main` and publishes a `v*` tag (README, Install). Before it: full Quench run **113/113**
  (14.369, one GM); click to attack with an Unarmed Strike and a thrown Javelin, and Misty Step, live as well.
- Second gap round (2026-12-27, 19 batches, `d0533e687` to `59245fff2`; vault `Planning/Gap Batches 2 2026-12-27`), all but
  Adamantine Armor's binding and the Mummy Lord checked live:
  - Prone costs movement and Stand Up is a common Action (`movementTurn`, `walkingSpeed`), as is Stabilize; Ready costs an
    Action's Reaction on another's turn (`withReadiedCost`).
  - Effects end by what happened to them (`metadata.endsWhen`: `damaged`, `attacks`, `acts`, `incapacitated`, `sourceFar`)
    and saves repeat by themselves; Rage bars spells and ends when its creature is Incapacitated.
  - A Grapple ends by distance and drags its creature (`foundry-v14-carry.mts`, `dragPolicy`; one space an update, as
    Foundry may commit a longer move one checkpoint at a time). Effects that need a hold read `holding.<status>`.
  - Gear is handed over or bought from sheet to sheet; the level-up window offers cantrips and spells (optional class fields
    `cantrips` and `spellbook`); smites are offered on one's own hit.
- Never read `combatant.actor` while an Actor may be preparing (`combatantActorUuid`, `helpers/combat.mjs`, 2026-12-27): it
  makes a lazy Token's Actor, whose preparation asks again, so a world saved mid-combat overflowed as it loaded.
- Full Quench run at `7af7bf1f7` (2026-12-27, 14.369, one GM): **113/113**.
- Third gap round, first nine batches (2026-12-27, to `737b396c5`; vault `Planning/Gap Batches 3 2026-12-27`: A1-A5, B1-B4):
  a reaction ends what its attack, damage and use should (`endEffectsAfterAction`); a new character's Token is friendly and
  sees; closing the choices of a class, species, background or feat takes it off again; items handed over keep their charges
  (`ownPools`, `addPools`); once-a-round legendary Actions; Hit Point limits on Power Words and Divine Word (effect rows' and
  damage rows' `predicate`); `zeroHp.instantDeath` (Death Ward). 4,097 Node tests pass. Checked live: an Opportunity Attack
  freeing its target, Power Word Kill at 90 and 150, a Lich's Disrupt Life, potions under Rage, a spent wand handed over
  and back, a new character, a closed Fighter window, the Ability Scores before a background.
- Third gap round, seven more batches and one outside the plan (2026-12-27, to `d4243278d`): a weapon from a compendium
  brings all its attacks and spells (`wholeObject`); a reaction that drops a creature to 0 runs the whole dying path
  (`zeroHpAgainst`); tools have names and count in checks (`TOOLS`, `check.tool`); Supreme Healing (`maximum` on `healing`);
  corrected items (Boots of Speed, Bracers, Dwarven Thrower, Foresight, Freezing Sphere); level 20 Barbarian and Monk; the
  Lich's and Solar's teleports; the Vampire's bat form (a form's statistics are stored on the transformation flag, so they
  survive a reload); Flesh to Stone. 4,125 Node tests pass. Checked live, except the Solar, the level 20 classes, Foresight,
  the Dwarven Thrower and Bracers.
- Third gap round finished (2026-12-27, `957a64987`): an Action may place several areas (`area.count`); wands and the Ring
  of the Ram ask how many charges to spend, and healing features count only a spent slot (`spentSlotLevel`); a class at
  level 1 and a background offer starting equipment (advancement type `equipment`, an optional field). 4,137 Node tests pass.
  Checked live: a Fighter's equipment and gold, Meteor Swarm, Fire Storm, three charges of a Wand of Fireballs.
- Fourth gap round (vault `Planning/Gap Batches 4 2026-12-27`) is in, all but A11 (identical monsters share one
  initiative roll), which waits for the owner. `3337c7bfe`: 4,177 tests, 0 failures. Checked live except A4 (prompts open for
  the user who acted) and B8's Lair pool and spell save DC rows, which have tests only. Quench 113 of 113 at `3337c7bfe`. Refresh items keeps each of a monster's forms and repairs those an earlier refresh overwrote. Known limits: a
  subclass dropped later does not give the features of levels already taken; a trap already on a map stays visible. Next: the
  fifth round, 22 batches (vault `Planning/Gap Batches 5 2026-12-27`); four wait for the owner (Q163, Q164).
  Of it A1-A5, B1-B5 and B11 are in (`2c64c7eec`; 4,215 tests, 0 failures; mostly checked live). Refresh items no longer
  makes copies on creatures of 0.10.0, and offers missing parts. A6-A9 and B6-B10 followed (`a820d49d3`),
  and three flaws seen on screen (`f9b115205`; 4,240 tests, 0 failures; Quench 113 of 113). The rest followed (`d65498530`;
  4,251 tests, 0 failures; Quench 113 of 113): a one-round effect (Dodging, Shield) ends with the fight, and an Action for a
  spell's later turns waits for one, both checked live. The sixth
  round has 21 batches (vault `Planning/Gap Batches 6 2026-12-27`), all in but
  A10, which waits for the owner (Q165): 4,310 tests, 0 failures; Quench 113 of 113; mostly checked live. The owner's five
  answers of 2026-12-06 (`session-handoff.md`, marked in `questions-for-owner.md`) are in (`ecbd18cdf`; 4,314 tests, 0 failures):
  spells from items need no components, a repeated effect restarts its interval, a commanded summon always has its own turn.
  The seventh round has 14 batches (vault `Planning/Gap Batches 7 2026-12-27`), all in
  (`3f5ca9769`; 4,357 tests, 0 failures; Quench 113 of 113; mostly checked live). The eighth round (vault
  `Planning/Gap Batches 8 2026-12-27`: sheets that save what they show, creature and class conversion) is in but A7, B11 and B12
  (4,398 tests, 0 failures; mostly checked live). A ponytail audit and an impeccable run found 51 things (vault
  `Planning/Audit Batches 2026-12-27`, approved by the owner); its two broken screens are fixed, the rest is being built. 0.11.0 is not published yet.

## State as of 2026-10-31 (history)

- Branch `milestone/action-runtime-live-proof`, HEAD `103d4089` before this note's commit; local `main` is still
  `61d6268b` (the branch has not been merged).
- `npm test`: 1,610 tests, 1,608 passed, 0 failed, 2 skipped. `npm run typecheck` clean.
- Quench on Foundry V14 (system.json: minimum and verified 14), fresh packs: fourteen batches, **79/79**.
- Content: the SRD 5.2 packs in `packs/_source` (committed, CC-BY-4.0), and four premium books converted into the local
  world only (never committed). The gap census (`node scripts/content/gap-census.mjs`) counts 1,868 real gaps across
  the five sources; the SRD has no "silent" feature left, the books 13. Counts per source: `content-packs.md`.
- Since 2026-10-13 the work has been content automation and engine growth (rule elements, action configuration,
  lasting areas, senses and cover, reactions, spellcasting, level-up, Bastions), recorded in the commit log and the
  architecture documents under `docs/architecture/`. Open questions for the maintainer: `questions-for-owner.md`.
- Shared Bastions (plan 5.2, owner's Q6 and Q12; `docs/architecture/shared-bastions.md`), 2026-11-01: built and unit
  tested, not yet live-checked in two browsers. New optional fields, defaulted, no migration: on the character
  `system.bastion.shared` (`id` "", `squares` null, `cover` false), and on the facility Item `system.current.shutDown`
  (false; the zero-defender shutdown, owner's Q8). Open: whether V14 gives a player the data of member Actors they can't
  open (the live check settles it).
- Live checks use two Playwright browsers (GM and Player1) against a local headless Foundry; see
  `foundry-testing-strategy.md`.

Everything below this section is the handoff as of **2026-10-13**, kept as history. Its HEADs, counts and "next
step" are superseded by the section above.

Last verified: 2026-10-13.

- Branch: `milestone/action-runtime-live-proof`.
- Starting HEAD for Quench Q1: `85344524f75e2620c3bc1990e5c75cca7c463602`.
- Quench Q1 implementation commit: `75ef1fb738433367b549a2171d6665be894a24c4`.
- Starting HEAD for the custom-pool persistence repair: `5e8ec1453be842c00b39fb04a1099cdb38f0cb98`.
- Starting HEAD for Quench Q2: `5e8ec1453be842c00b39fb04a1099cdb38f0cb98` (Q1 repair and live-status documentation already uncommitted).
- Staged-movement QA commit: `7c12977`.
- Movement implementation commit: `87ed1fae93271b81b14432bb4312be9cd53285c5`.
- Original milestone starting HEAD: `ea484fd8b503697ddf1c2b7b0f6984ea594378e2`.
- Local main HEAD: `61d6268b838e286728c829924506c6c931174621`.
- Portable full suite (`FOUNDRY_V14_APP_PATH` unset): **931 tests, 929 passed, 0 failed, 2 intentionally skipped**.
- M3 slice 5 delta from 921/919/0/2: **10 new tests** (lasting areas: validation, turn-start burn once per
  turn, an emanation following its caster, an empty area still happening, expiry, concentration; movement:
  a voluntary move stopping on entry, a forced move continuing, and an aura sweeping a creature).
- M3 slice 4 delta from 918/916/0/2: **3 new tests** (an area recomputed by the authority from its clicks,
  an out-of-range or unplaced area refused with at most two points travelling, and square corners on a
  Foundry-convention grid). Quench **65/65** (new `wildpath.areas` batch, 3 cases).
- M3 slice 3 delta from 915/913/0/2: **3 new tests** (a counterattack offered after a hit, used and
  declined, and a bystander's `{self}` that does not match an attack on someone else). Quench **62/62**.
- M3 slice 2 delta from 913/911/0/2: **2 new tests** (a before-step reaction resolves inside the step's
  approval, then lets the step play or stops the movement). Quench **62/62** live on 14.369.
- M2 delta from 893/891/0/2: **6 new tests** (dice policy context and provider choice, re-prompt on a
  rejected answer, total bounds, prompt bounds, entered rolls on the card).
- Representative-gate delta from 889/887/0/2: **4 new tests** (save routed to the target's Player,
  distinct `anyOf` payment ids, two evidence-validation tests).
- M1 fixes delta from 886/884/0/2: **3 new tests** (configuration answer reads choices only, dotted
  resource keys in Foundry's persisted shape, ArrayField element-path folding).
- Visible-results delta from 879/877/0/2: **7 new tests** (Roll JSON guard, publish port, Token names,
  and four in `test/chat-card.test.mjs`).
- Authority-hardening delta from 863/861/0/2: **16 new tests** (including payment overflow, Action ownership,
  decisions-only refinement, the parameterized secret-sentinel suite, error allow-list, bounded
  coordinator/movement records, `pushBounded`).
- Review-fix delta from 864/862/0/2: **-1 test** (the User#query self-send path was unreachable behind the routed transport and was removed with its test).
- Confidentiality-hardening delta from 834/832/0/2: **30 new tests** (23 in `test/multiplayer-disclosure.test.mjs`,
  5 schema-2 evidence tests, 1 reaction-choice disclosure test in `test/staged-movement.test.mjs`, 1 nested-child
  disclosure test in `test/foundry-nested-reaction-commit.test.mjs`); batch inventory check extended to nine batches.
- Level-5 evidence-export delta from 825/823/0/2: **9 new tests** in `test/staged-movement-evidence.test.mjs` (commit `a009d3f`).
- Staged-movement position-verification repair delta from 821/819/0/2: **4 new tests** in `test/staged-movement.test.mjs` (commit `e30d752`; generated `.mjs` rebuilt).
- Quench staged-movement batch delta from 811/809/0/2: **10 new portable tests** (two fixture, eight orchestration; commit `b22e287`).
- Combat-slice delta from 808/806/0/2: **3 new portable tests** (Scene/Token/Combat fixture ownership, cleanup ordering across collections, read-only orphan listing); batch inventory check extended to seven batches.
- Q2 delta from 807/805/0/2: **1 new portable test** for scoped ActiveEffect fixtures; registration and GM-guard checks extended.
- Repair delta from 797/795/0/2: **10 new tests** (9 Actor resource persistence cases and 1 assertion-failure cleanup case); existing turn-recovery coverage strengthened.
- Prior installed-source check: `foundry-nested-reaction-commit.test.mjs` **11 passed, 0 failed, 0 skipped**, including both optional tests against V14.367; not rerun for Q1.
- Typecheck, changed-module syntax checks, and diff whitespace checks passed. No generated runtime sources changed; the prior implementation build remains the last build verification.

These figures cover the Combat-slice worktree on top of the committed Q2 implementation and the
live-confirmed Q1 custom-pool repair. Q2 and the repair were committed together as `0586485`; the
local scratch file `docs/development/nextPromptForCodex.md` was untracked and ignored in `33bb766`;
the Combat slice was implemented after `04ae4d1`. Verify actual HEAD, branch, worktree, and
subsequent changes before relying on them.

## Product and invariants

Build a composable automated Foundry V14 rules platform. Preserve plain ResolutionState,
existing staged Action/Reaction orchestration, full square/hex TacticalGrid footprints, generic
resource payment, exact synthetic Actor identity, and authoritative transaction-backed persistence.
Callbacks and Foundry Documents remain outside serialized rules state. Code defaults must not
turn configured reaction content into a second combat engine.

## Current milestone

**M1 — Stage D close: visible results and the representative gate (CLOSED 2026-10-13).** Every
completed Action posts one chat card from the public projection (`4d96df0` plus the `gm-only`
participant repair). Live smoke run on 14.369 through the real `Item.use()`: Hit in `public` mode
posted one card authored by Player1 with the `1d20 + 4` roll attached and rendered; Miss in `gm` mode
posted one card whispered to the GM with no rolls, visible to its author; both proofs passed on both
clients. That run found that the participant result dropped the player's own `gm-only` attack roll
(the player's proof failed); the participant now keeps `gm-only` rolls whose request names the source
controller as roller. The card layout (Action icon and name header, one row per target with an outcome
badge, hidden Tokens unnamed) takes its structure from Crucible's action card; no Crucible markup or
CSS is used (its licence grants no reuse). The outcome strings are WildPath's own (AGENTS §22 amended
2026-10-13: functional UI copy is written by the agent, kept in `lang/en.json`, reviewed by the
maintainer; `test/ui-copy.test.mjs` fails if code uses a `WILDPATH.*` key without copy). Quench: the new
`wildpath.action-results` batch (public, gm, blind) and the full ten-batch suite ran **53/53** live on
14.369, orphan check empty.

The representative set now runs live on one GM client (`wildpath.representative-actions`, 7/7; full
suite **60/60**). Its first runs exposed, and these changes fix: (1) Foundry expands dotted keys in
Document data, so `levelByResourceId: {"spell-slot.2": 2}` persisted as `{"spell-slot": {"2": 2}}` and
scaling failed; configuration lookups now read both shapes. (2) V14 silently drops ArrayField element
paths, so every staged pool payment (`system.pools.<i>.value`) committed "successfully" without
changing the pool; the Foundry persistence adapter now folds element paths into one whole-array write
from detached source. Separately, a client could put `configuration.effectiveDefinition` in an intent
or configuration answer and the authority used it; it now reads choices only.

**Decided 2026-10-13 (maintainer): every matching attack domain stacks.** Eligibility comes from
the modifier's source and predicate: an Action Item's own modifiers count only for that Action (a +2
sword), Features/Gear/effects are Actor-wide (proficiency, an archery feat on `attack.ranged`), and
predicates see the attack's tags. Defenses stack `defense.<key>` and `<key>`. See `attack-resolver.md`.

The two-browser gate (`representative-live-qa.md`) passed 5/5 on 14.369 with committed evidence:
Player-routed attack and damage rolls, a trip, a GM's save routed to the target's Player, healing, and a
configuration prompt answered by the Player in the real dialog. It found and fixed two more defects:
the save fell back to the GM because target controllers were keyed only by the synthetic Actor uuid
(`efe50de`), and `anyOf` payment alternatives all had the id `payment-1`, so the Player could not choose
Slot 2 (`765259f`).

Limits carried forward: no third client.

**M2 — request and roll gaps (CLOSED 2026-10-14).** Everything below is live-verified on 14.369, in two
browsers unless marked Quench.

- **Dice policy:** `wildpath.dicePolicy` chooses digital or physical dice (GM-controlled). Physical dice go
  through the roll prompt and keep `physical` provenance.
- **Roll bounds:** every roll whose formula is complete is bounded; before this, any damage total was
  accepted, including 999 or a negative number. A rejected typed answer is notified and asked again;
  a typo used to strand the Action at `awaiting-roll`.
- **Chat card:** entered rolls appear on the card with the authority's formula and the validated total.
- **Target refinement:** the prompt starts from the authority's default selection (`c9742c8`). Its live
  case found that unlinked Tokens of one base Actor shared target-Actor keys, so the kept goblin's hit
  landed on the dropped one (`d96dbcb`).
- **Per-target saves:** each creature's controller rolls its own save (`702e8d8`).
- **Per-roller message mode:** saves follow the roller's message mode (a Player's public save is on the
  card).
- **Concentration:** a new `action.concentration` stage checks each damaged, concentrating creature (a save
  by its controller, DC from the damage), and a failure ends the effects it sustains in the same
  transaction. Concentration is derived from effects' `concentration.sourceRef`, so there is no schema
  change (Quench).
- **Failure feedback:** a failed Action is reported by private notification, never a public card.
- **UI copy:** prompts, buttons, notifications and the dice setting have WildPath copy ("Enter your roll",
  "Die result (1d20 + 4)", "Confirm").

**M3 — Stage I: persistent spatial mechanics.** Slice 1 done: a production reaction
provider (`createFoundryReactionProvider`, installed as `game.wildpath.reactionServices`) derives
staged-movement reactors from the world. It reads `Trigger` RuleElements of kind `reaction` on active
Items, takes reach from the reaction Action's range and hostility from Token dispositions, and binds `{self}`
in predicate paths. Live in Quench: a hostile guard's authored opportunity attack hit a friendly mover
leaving reach, with no injected services. Slice 2 done: native drags resolve before-step reactions inside
each step's checkpoint approval. The step is held, the reaction resolves, then the step plays with
Foundry's ruler and animation. This was verified live in two browsers: accept (player move), decline,
and accept on the GM's own move ([movement-paths.md](../architecture/movement-paths.md#before-step-reactions-in-native-drags)).
A refused movement now shows one notification instead of two. Slice 3 done: ordinary Actions get
production reactions. Triggers on `action.declared`, `attack.hit` and `attack.miss` come from the world.
`match: {targetTokenId: "{self}"}` reads "an attack on me" per Token, and a reaction Action targets the
triggering creature (or itself). A completed reaction posts its own public card. Verified live: a
player's Strike was answered by a GM guard's Counterattack, with two cards
([rule-elements.md](../architecture/rule-elements.md#current-integration)). A reaction that cancels the
triggering Action (Counterspell-like) still needs an ActionDefinition field for the parent directive. That
is a data-format decision. Slice 4 done: area targeting. A player places a radial area with one click,
or a cone or line from a corner of their Token's edge plus a direction. The highlight shows exactly the
fields that resolve, and the authority recomputes the area and its targets from the clicks. Verified live
on square and hex grids for all three shapes
([areas.md](../architecture/areas.md#using-an-area-action-in-foundry)). This also fixed vertex mapping on
real Foundry grids. Slice 5 done: lasting areas, auras and hazards, per the maintainer's decisions of
2026-10-14 ([areas.md](../architecture/areas.md#persistent-areas)).
- A lasting area is a Foundry Region holding WildPath's rules in `flags.wildpath.area`.
- Its triggers (on entering, at turn start, at turn end) resolve as authority Actions, at most once per
  turn by default. Elevation bands let several areas share a field.
- A voluntary move stops on entering an area that affects the mover, and the rest of the move stays
  unspent.
- Auras move with their caster and enter the creatures they sweep over.
- Areas run out after their rounds, or when concentration breaks.
- All of it was verified live in two browsers.

**M3 — CLOSED on 2026-10-14.**

**M6 — product surfaces (started 2026-10-14).** The character sheet is complete for what exists
([ui-ux-layer.md](../architecture/ui-ux-layer.md#character-sheet-m6-2026-10-14)). It found and fixed a
nested `<form>` that had kept every actor and item sheet field edit from saving. The in-play action bar
shows the creature in focus and uses its Actions through `Item.use()`. The GM's Rules Inspector explains each
resolution from the authority's records. Transformations can be started from an Action (Wild Shape), with
Tokens taking the form's size, and Actions can summon creatures their caster controls. The Homebrew Builder's
first slice is on the item sheet. It edits an Action's definition and any Item's RuleElements as JSON, and the
engine's validators check each edit before it is saved
([homebrew-content-builder.md](../architecture/homebrew-content-builder.md#first-slice-json-editors-2026-10-14)).
Effects got the same RuleElements editor. Later the same day:
- Summons join their caster's combat right after it.
- A transformed creature can't cast spells.
- Actions can make the acting creature's own ability check, which decides what they do
  ([action-definitions.md](../architecture/action-definitions.md#ability-checks-2026-10-14)).
- An ally can stabilize a dying creature.
- Saves, checks and initiative add the ability modifier automatically (maintainer decision), and concentration
  saves add the Fortitude save bonus ([rolls.md](../architecture/rolls.md)).
- The sheets' remaining English moved to `lang/en.json`.
- An in-play combat carousel shows the running combat's turns
  ([ui-ux-layer.md](../architecture/ui-ux-layer.md#combat-carousel)).
- Attacks add their ability modifier (finesse is an attack property), and weapon damage adds it once
  ([attack-resolver.md](../architecture/attack-resolver.md)).
- The unused legacy `useAction` path and eight dead exports were removed.
- The GM can answer for a Player who leaves a request waiting, from the Rules Inspector (Shift+I)
  ([multiplayer-authority.md](../architecture/multiplayer-authority.md)).

**Homebrew Builder, Phase A: engine fixes and primitives (2026-10-14, done).** The builder's release examples
needed engine work first (plan: builder in the sheets, engine first). Each item is live-verified in two browsers on
14.369:
- A whole-definition save replaces nested objects.
- Damage and healing roll per component, so the Flaming Longsword works and dice healing works; formula bonuses
  are kept.
- RuleElement predicates see the roll's tags and the creature's conditions.
- Damage bonuses (`damage.*` Modifiers; Rage +2), and reaction attacks get their damage modifier.
- Custom effects (an Action's buffs and debuffs, V14-native durations, refreshed rather than stacked). `ref`
  effects are refused, and `self` and `none` targeting are enforced.
- Shield as a real reaction effect.
- `ExtraDamage` with once-per-turn.
- `Aura`.
- Long rests restore short-rest resources, and the unused `GrantActionEconomyResource` was removed.

**Homebrew Builder, Phase B: the Action Builder (2026-10-14, done).** An Action's item sheet opens on a Builder tab
of plain fields and formulas, with the JSON editors on an Advanced tab. It writes only what the user changed
([homebrew-content-builder.md](../architecture/homebrew-content-builder.md#second-slice-the-action-builder-2026-10-14)).
Live: Flame Burst was built with the Builder alone, and a Player cast it at two creatures (half on a success).


**Homebrew Builder, Phase C: rule rows (2026-10-14).** RuleElements are rows on every Item's Rules tab, in an
Action's custom effects, and on the effect sheet. The rows cover bonuses, advantage, resistance, immunity, Speeds,
resource pools, extra damage once per turn, and auras with their own rows, each optionally "while" a condition
([homebrew-content-builder.md](../architecture/homebrew-content-builder.md#third-slice-rule-rows-2026-10-14)).
Live: an aura feature and a Shield reaction were built through the UI alone and worked.
Then the Test tab dry-runs an Action through the real pipeline against a sample target and commits nothing; spells
can use a spell slot with upcast dice; and buff, debuff, aura, reaction and Legendary Action templates were added
([homebrew-content-builder.md](../architecture/homebrew-content-builder.md#fourth-slice-test-tab-spell-slots-and-more-templates-2026-10-14)).
Phase C is done; Phase D (duplicate, export and import, trigger and monster builders) is next in the plan, after
the smaller product gaps (Phase E).

**Phase E, smaller product gaps (2026-10-14, in progress).**
- **Equipment.** Gear rows can be equipped and unequipped, with quantity, weight and a carried total. The header
  shows the effective AC, and the base AC is editable
  ([ui-ux-layer.md](../architecture/ui-ux-layer.md#character-sheet-m6-2026-10-14)).
  Live, a Player equipping a +2 shield took the header from AC 10 to 12, and unequipping it brought it back.
  Encumbrance and InventorySpaces are deferred; attunement has been built since (2026-10-15, at most three).
- **Choices before use.** `Item.use()` asks an Action's choices first (a spell slot, a damage type), with a live
  preview of what they spend and roll, then sends them with the intent
  ([ui-ux-layer.md](../architecture/ui-ux-layer.md#action-configuration-and-preview)).
  Live: a Player picked a 2nd-level slot from the action bar and the spell rolled 3d6.
- **Rests (2024, world time).**
  - A long rest restores all health and removes a level of Exhaustion, but gives no benefit to a creature at 0
    health; its hours still pass.
  - A stable creature regains 1 health after 1d4 hours, counting world time and rests (1 or 8 hours)
    ([dying-and-death.md](../architecture/dying-and-death.md#the-rules)).
  - Live: Spare the Dying stabilized the caster, and an hour of world time later they woke with 1 health. A Player's
    long rest at 0 health gave no benefit, but its 8 hours woke the stable caster. The next long rest restored full
    health and took Exhaustion from 2 to 1.
  Phase E is done.

**Phase F, content: SRD 5.2 converter, representative slice (2026-10-14).** A converter maps dnd5e 6.0.2's 2024 SRD
(CC-BY-4.0 documents only) to WildPath. The first slice is one of each kind: Longsword, Fireball, Fire Bolt, Cure
Wounds, Second Wind and the Bandit Captain, in the new packs `srd-items` and `srd-creatures`
([content-packs.md](content-packs.md#srd-52-packs-2026-10-14)).
- What WildPath cannot express is listed per document, never approximated.
- Live: the converted Fireball and Scimitar resolved correctly.
- It also fixed an engine bug: a class caster's spell save DC (`8 + prof + spellmod`) failed on the authority.
- **Decided and done (2026-10-14):**
  - Proficiency applies only to a proficient attack or save, and is easy to change: the Builder checkbox, the
    sheet's save checkboxes, and Modifiers on `proficiency`.
  - The SRD's own descriptions are copied as placeholders.
  - The whole SRD is converted: 918 Items (209 automated, 464 manual, 245 features) and 375 creatures. Live, the
    Bandit Captain's stat block matched in play.
  - The maintainer's own books are local module packages (`convert-dnd5e-module.mjs`), never committed: Player's
    Handbook, Dungeon Master's Guide, Monster Manual and Tasha's
    ([content-packs.md](content-packs.md#your-own-books-as-local-packages-2026-10-14)).

**M4 — content pack (in progress, 2026-10-14).**
- **The pack.** `@foundryvtt/foundryvtt-cli` 3.0.4 was approved and added. The built-in **WildPath Actions**
  pack (nine Actions, one per proven mechanic) is built from JSON sources by `npm run build:packs`
  ([content-packs.md](content-packs.md)).
- **Advantage and disadvantage (2024).** `RollMode` RuleElements and the 2024 cancel rule cover attack
  rolls (the attacker's own and the target's "attacks against me") and each target's save. The
  conditions now carry their 2024 advantage and disadvantage:
  - Prone, including within 5 ft and beyond;
  - Blinded, Restrained (and its Agility saves), Poisoned, Stunned and Unconscious.

  Advantage and disadvantage cancel source for source (maintainer decision). Poisoned's old damage each
  turn is now Envenomed, a stacking poison condition built from a reusable damage-over-time structure.

  The 2024 conditions also have, verified in Node, Quench and two browsers:
  - incapacitation: Stunned and Unconscious have no actions, bonus actions or reactions;
  - Speed 0 on Restrained and Unconscious, including granted Speeds;
  - automatic failure of Might and Agility saves (Stunned, Unconscious), with no roll requested;
  - critical hits on an Unconscious creature from within 5 ft;
  - Exhaustion's −2 per level on d20 tests and −5 ft per level on every Speed.

  Alongside them: per-target save bonuses, and critical damage that rolls the dice twice.

  Dying and death follow 2024, with PF2e conventions where 2024 leaves room
  ([dying-and-death.md](../architecture/dying-and-death.md)). Dead is 0 health, Defeated and three failed
  death saves. That covers death saves at turn start, failures from damage at 0, massive damage, waking by
  healing, NPCs dying at 0, and Exhaustion 6.

  Who makes death saves is a per-creature setting: by default, characters and the companions and sidekicks
  Players control. Incapacitated ends concentration and gives disadvantage on initiative, rolled by
  `WildPathCombatant`. Unconscious brings Prone.

  **The rest of the 2024 conditions (G2, 2026-10-14):**
  - Incapacitated, Paralyzed, Petrified, Invisible, Deafened, Frightened, Grappled and Charmed;
  - Grappled's disadvantage spares attacks on the grappler, and a charmed creature's harmful Action against
    its charmer is refused. Both read where the condition came from: the Action, Actor or Token its effect
    names;
  - `ConditionImmunity` and `GrantVulnerability` RuleElements;
  - the `rulesVersion` world setting switches to the 2014 conditions: Exhaustion's six-level table, Grappled,
    Incapacitated, Invisible, Stunned and Petrified.

  Verified in Node, Quench (91/91) and two browsers. Shortcuts: Frightened applies whether or not its source
  is in sight, and Invisible ignores creatures that can see the invisible.

  The pack loads live after the relaunch.

**M5 — progression (in progress, 2026-10-14).** The missing-primitive test is
[progression-primitives.md](progression-primitives.md). Done, each verified in Quench and most in two
browsers:

- Damage grants (`GrantResistance`, `GrantImmunity`).
- A table ValueExpression.
- Action, Bonus Action and Reaction counters: spent is stored, and effects raise or lower the available
  count.
- Class records with multiclassing, and 2024 full- and half-caster slots
  ([classes-and-spellcasting.md](../architecture/classes-and-spellcasting.md)).
- Transformations that keep the creature's feats and gear.
- The general automation dispatcher for Items' and effects' automatic triggers (turns, initiative, rests).
- `GrantResource` pools, created full when the grant arrives.
- `area.exited`, for steps out of an area and for creatures an aura leaves behind.
- Companions, summons and sidekicks: shared control, and controller costs on their Actions
  ([companions.md](../architecture/companions.md)).
- Movement modes under 2024 rules, with Speeds from `GrantMovement`; movement became a spent counter.

Open:

- Nothing that needs a decision. Next candidates: moving the legacy condition ticks onto the automation
  dispatcher, `once` triggers, transformation follow-ups (Token size, starting one from an Action),
  summoning from an Action, and sheet controls.

**Authority and disclosure hardening (M0) — CLOSED on 2026-10-13.** A review found that the
authority trusted more than it could verify: any player could act through an Actor or Item they did
not own; a target answer replaced the candidates and selection policy; the chooser's roll request
still carried `attack`/`save`/`targets`/`targeting` (defenses and DCs) because the minimization was
a top-level denylist; the participant result was a full clone; `RESOLUTION_CANCEL` accepted any
sender; the broadcast adapter accepted an envelope with no attested sender; coordinator and movement
records grew without bound; and resource payment clamped to the maximum, so an over-maximum pool lost
more than the cost.

**Production code changed: YES.** `multiplayer-authority.mjs` (allow-list projections for intents,
chooser payloads, participant/public results and error data; bounded caches with `onEvict`;
`pushBounded`), `foundry-multiplayer-runtime.mjs` (sender must own Actor and source Token; Item must
belong to the Actor; no world-Item fallback), `action-pipeline-resolver.mjs` (target answers add
decisions only), `foundry-v14-resolution-socket-adapter.mjs` (fails closed without an attested
sender), `resource-resolver.mjs` (pays exactly the cost), both coordinators (bounded retention;
`RESOLUTION_CANCEL` removed), and the three disclosure modules converted to `.mts`. See
[multiplayer-authority.md](../architecture/multiplayer-authority.md) and
[multiplayer-confidentiality.md](../architecture/multiplayer-confidentiality.md).

Evidence on build `f41b077`, Foundry 14.369, agent-driven in two browsers: Node **879/877/0/2**,
typecheck PASS; Quench **50/50**, orphan check empty; Level-5 ordinary, decline and Large-hex decline
passed (schema-2 exports overwritten under `evidence/`); the Action Hit/Miss gate passed through the
real `Item.use()` with each player `PENDING_REQUEST` reduced to `{rollRequest}` and no
defense/DC keys; a non-owner probe failed with `WRONG_USER` and changed nothing. See the
[Action acceptance record](action-runtime-live-qa.md#acceptance-record).

Known and deferred: the refinement prompt's default selection makes count-limited refinement fail; unfinished abandoned
requests are not timed out; `resolveActorAttackStatistic` may stop at the first empty domain (verify
in M1).

### Previous: multiplayer confidentiality

**Multiplayer confidentiality hardening — CLOSED on 2026-10-13** (Node green, Quench 50/50 live,
Level-5 schema-2 sentinel 3/3 pairs). The `system.wildpath` custom socket is a broadcast bus:
the server relays every emission to every other client and never back to the sender, and
`recipientUserId` only decided who processed an envelope. The audit found private data on that bus:
pending requests (save DCs, reaction candidates, prompt options), answers (roll results, reaction
decisions), error diagnostics carrying the pending request, movement approvals with the mover's
budget and the armed `reactionBoundary`, movement results with resource plans, and the unprojected
`RESOLUTION_RESULT` with target defenses, DCs, the initiator's payment and post-damage HP through
committed mutations. It also found that a GM's self-addressed `ACTION_INTENT` was never processed
in real Foundry (no echo), which the new local delivery corrects.

**Production code changed: YES.** New `module/helpers/multiplayer-disclosure.mjs` (classifications,
audited per-type policy, fail-closed codes, transport selection), `module/adapters/disclosure-routed-transport.mjs`
(policy → broadcast | targeted | local), `module/adapters/foundry-v14-user-query-transport.mjs`
(`User#query` over `CONFIG.queries["wildpath.resolutionEnvelope"]`, attested-sender and recipient
checks, receipt acknowledgement, timeout and permission failure mapping). Changed:
`multiplayer-authority.mjs` (envelope `disclosure` field, chooser payload minimization, two explicit
result projections, scalar-only error data), `foundry-v14-resolution-socket-adapter.mjs` (refuses to
emit or dispatch non-`BROADCAST_SAFE` envelopes; verifies the attested sender), both coordinators
(classification comes from the audited per-type policy table, explicit only on the two result
projections; the result is sent targeted to the initiator and broadcast as a public projection), the Foundry runtime wiring, and the test hub (mirrors the
production topology). Authority, routing, idempotency, staged resolution, transactions, reactions
and movement semantics are unchanged. See
[multiplayer-confidentiality.md](../architecture/multiplayer-confidentiality.md).

Evidence: Node **863/861/0/2**, typecheck PASS, `git diff --check` PASS. Foundry moved from 14.367 to
**14.369** (maintainer update); the 369 source of `User#query`, the query handler, `QUERY_USER`, the
server query relay and the custom-socket relay was re-checked unchanged, and the QA build pin is now
the single `QA_FOUNDRY_BUILD` constant. Quench: **50/50 live** on 14.369 across nine batches,
including `wildpath.multiplayer-disclosure` 4/4; fixture orphan check empty for Combats, Scenes and
Actors. Level 5 (on 2026-10-13, Foundry **14.369**, served build `c1f0079`, run by the agent in two isolated Chrome profiles (GM and Player1) through the real Foundry server; the maintainer accepted automated two-browser runs as closure evidence): ordinary, square decline and Large-hex decline all passed with schema-2
exports committed under `evidence/`. In the reaction sentinels the GM moved and Player1 controlled
the reactor: the reaction-choice `PENDING_REQUEST` and the `REQUEST_RESPONSE` crossed between the two
browsers only on `User#query`, the bus carried only the public `RESOLUTION_RESULT` projection, and the
GM's own `ACTION_INTENT` was delivered locally. The live run found one QA-helper defect (a local
`observe` shadowed the new transport observer in `setupGM`), fixed in `c1f0079` before any evidence
was captured. Programmatic `quench.runBatches` needs the Quench results window rendered first; without
it Quench's reporter throws and the run stalls before any test (a Quench harness limit, not a
WildPath failure). The next milestone has not been chosen.

**The Quench staged-movement batch is live-confirmed; the six-case semantic movement gate is green
in real Foundry.** `wildpath.staged-movement` — **WILDPATH: Staged Movement** — runs the six cases of
[staged-movement-qa.md](staged-movement-qa.md) with the same proof assertions on a single active-GM
client. The maintainer's first V14.367 run passed five and failed `Large-hex reaction decline` at
`movement.commit` (`COMMIT_FAILED`): the commit adapter compared the hex-derived planned
`y = 260.00000000000006` against Foundry's integer-cleaned `260` with strict equality. Commit `e30d752`
repairs `module/adapters/foundry-v14-staged-movement-commit.mts` (rebuilt `.mjs`) so `x`/`y`/`elevation`
tolerate only IEEE-754 noise at all four verification and authorization sites; the maintainer then
reported **6/6 PASS**. **Production code changed: YES**, confined to that comparison boundary;
movement, reaction, tactical-grid, transaction, and authority semantics are unchanged. Standing:
**46 Quench cases live-confirmed** (Q1 17, Q2 17, Combat 6, staged movement 6) across eight batches; a
ninth batch (`wildpath.multiplayer-disclosure`, 4 cases) brought the suite to **50/50 live** on 14.369
on 2026-10-13.
This is Level-3 evidence: it proves the staged architecture in real Foundry on one client, not
GM/player socket delivery, remote prompts, or multiplayer timing.

**The Quench Combat slice is live-confirmed.** `wildpath.combat` — **WILDPATH: Real
Foundry Combat** — adds **6 cases** in `module/tests/quench/combat.mjs` proving, in real Foundry, the
chain real Scene → unlinked Token → synthetic Actor/ActorDelta → real Combat → Combatant →
`Combat#nextTurn` → `WildPathCombat#_onStartTurn` → `actor.startTurn()` → resource persistence →
turn-start Bleeding Trigger dispatch, plus the existing recovery-guard rejections. Fixtures now own
and clean Scenes, Tokens, Combats, and Combatants (Combats → Scenes → Actors), and expose a read-only
orphan listing. **Production semantics changed for the Combat slice: NO.** The maintainer ran the
batch on V14.367 and reported all six passing (Quench UI green, six PASS lines; maintainer-reported,
no exported report), which brought the standing at that time to **40 cases live-confirmed** (Q1 17,
Q2 17, Combat 6); the staged-movement batch has since raised it to 46. The run exposed
a core `CombatTracker._onRender` TypeError whenever a non-viewed Combat updates; it has no WildPath
frames, does not affect document state, and is recorded as a core defect, not a WildPath failure.
Exact case names, the completion-signal design, run instructions, and console interpretation are in
the [testing strategy](foundry-testing-strategy.md).

**Quench Q2 is live-confirmed.** Three batches in `module/tests/quench/` cover
`wildpath.effects` (4), `wildpath.conditions` (5), and `wildpath.rule-elements` (8): **17 Q2 cases**.
The optional `quenchReady` entry now registers nine batches (50 total cases, 46 live-confirmed), without changing
Q1's 17 or Q2's 17 cases. The maintainer ran the expanded suite against Foundry V14.367 and reported the 17 new
cases passing **17/17**; combined with Q1, **all 34 WildPath Quench cases are live-confirmed**. This is
maintainer-reported evidence without an exported Quench report, the same evidentiary standing as Q1.

Q2 covers real ActiveEffect lifecycle/disabled state/native expiration suppression, condition
apply/remove and status conversion, Exhaustion stacking, Prone idempotence, Item/ActiveEffect
Modifier RuleElements, clean source integrity, exact/wildcard domains, level predicates, priority,
definition flags, and repeated preparation/deletion. Bleeding's configured Trigger is verified
through status conversion, persisted payload, and registry collection/removal; Combat turn dispatch
is outside this milestone. The condition-removal modifier is authored on the disposable Prone
effect without changing the built-in condition definition.

Fixture additions are limited to `createEmbeddedQuenchEffect` / `fixtures.createEffect`, requiring
GM, ready state, a marked parent, and a valid run ID. Existing Actor teardown owns all embedded Item
and ActiveEffect cleanup, including condition effects created directly through production APIs.
**Production semantics changed for Q2: NO.** The preceding Q1 runtime repair is preserved. Exact
case names, boundaries, and live-run instructions are in the [testing strategy](foundry-testing-strategy.md).

### Q1 live evidence and preceding repair

Quench Phase Q1 implements an optional real-Foundry integration layer in `module/tests/quench/`:
one `quenchReady` registration entry, shared marked fixtures with per-test cleanup, and three batches:
`wildpath.runtime-smoke` (3 cases), `wildpath.documents` (6), and `wildpath.resources` (8).
The maintainer live-ran Q1 in Foundry V14.367 with Quench v0.10.0: smoke **3/3**, Documents **6/6**,
resources **7/8**; **16/17 initially passed**. The only failing case was the nonzero-index custom-pool
spend. The other sixteen cases, including Item-backed maxima across repeated preparation and Item
deletion, remain valid live evidence. On 2026-09-16 the maintainer confirmed all tests pass after the
repair: resources **8/8**, Q1 **17/17 PASS**. **Fix implemented and live-confirmed.** This records the
maintainer's rerun confirmation; no exported post-fix Quench report was supplied in this conversation.

Coverage includes actual Actor and Item models/lifecycles, source snapshots, built-in spending and
restore clamping, unaffordable and multi-resource spending, custom-pool persistence,
and Item-backed resource maxima across repeated Foundry preparation. Eight portable infrastructure tests now guard
optional registration, GM-only mutation, fixture marking/scoping, and cleanup on failure. They do
not emulate a pass of the real-Foundry cases.

Installed V14.367 source confirms ArrayFields are fully replaced: `system.pools.1.value` is not a
safe partial pool patch. The repair changes `spendResource`, `spendResources`, `startTurn`, and
`rest` to replace clean `toObject(true).system.pools` source arrays, changing only intended values.
Prepared modifiers/maxima remain transient; affordability, clamping, recovery, lifecycle behavior,
and built-in paths are unchanged. Mixed built-in/custom costs still use one Actor update. Production
impact is limited to this persistence correction. Nine new portable cases and strengthened turn
coverage reject the indexed update shape that permissive Node setters previously accepted.

Quench's V14 deprecated-global warnings, auto-run/UI ordering issue, and example-suite failures are
external tool debt; example results are excluded from WildPath's Q1 totals. Use `quench.exampleTests = false`,
`quench.autoRun = false`, `quench.autoShowQuenchWindow = true`; reload after changing example tests.
The existing scoped `afterEach` cleanup is unchanged and now explicitly tested after assertion
failure. Manually verify `game.actors.filter(a => a.getFlag("wildpath", "quenchFixture") === true)`
returns `[]`; the live world's leftovers were not inspected here. No vendor files, dependency
manifests, or client settings were changed. The only startup integration remains the single optional
test registration import. See the
[testing strategy and exact live run procedure](foundry-testing-strategy.md).

Deferred Quench phases: broader Rolls (real digital attack rolls are live-confirmed inside
`wildpath.staged-movement`; the Combat portion as `wildpath.combat`); broader Q4 persistence
rollback/Action entry (nested movement reaction commits are live-confirmed); future migrations.

## Staged movement status

Interruptible movement and reaction composition is implemented and automated-tested. The explicit
`game.wildpath.executeMovementIntent` entry point proposes each tactical transition, opens normal
reaction windows, runs accepted attacks as normal nested Actions at the last logical footprint,
revalidates the remaining route, and commits completed-prefix payment plus final Token position.

The movement implementation added 30 cases covering square/hex/Large traversal, entering/leaving reach,
decline, hit/miss, effect-driven stopping, multiple reactors, controller routing, replay/stale
responses, custom resources, synthetic identity, commit authority, and failure/rollback behavior.

The QA follow-up adds four coordinator-backed regression cases to that file (34 total): accepted
miss/hit/stop child footprint assertions and a Large hex decline variant. Live proof now requires
an explicit pending-choice snapshot, validates pre-transition discovery and `leavesReach`, and
compares child `targetFootprints` to the last-completed full logical footprint while the rendered
Token remains at origin. Missing or incorrect evidence fails. The hex variant checks three-field
footprints throughout, recorded decline without a child, resume, movement payment, and final
persisted position/footprint. Movement architecture and runtime semantics are unchanged.

The two portable-suite skips are installation-dependent nested condition-commit checks, not staged
movement gaps. Their exact names, covered behavior, Node VM limitations, and enablement command
are recorded in the [optional-test audit](nested-reaction-child-commit.md#optional-test-audit-2026-09-16).

Important boundaries and file map:

- `module/resolvers/movement-pipeline-resolver.mts`: movement host and lifecycle.
- `module/helpers/movement-transition.mts`: observer-relative tactical facts.
- `module/resolvers/document-update-transaction.mts`: generic position transaction operation.
- `module/adapters/foundry-v14-staged-movement-adapter.mts`: authoritative route, rules, child Action inputs.
- `module/adapters/foundry-v14-staged-movement-commit.mts`: scoped V14 position persistence.
- Existing coordinator/runtime/token hooks and result transport provide the integration.
- [Architecture contract](../architecture/staged-movement.md) and [live QA](staged-movement-qa.md).

Generated `.mjs` runtime counterparts are committed alongside new `.mts` code.

## Prior foundations and evidence

The existing native checkpoint movement / generic reaction composition is documented as
live-verified on V14.367, including a Large hex Token and synthetic Actor resource/effect commits.
The ordinary Action runtime evidence is tracked in `evidence/gm-hit.json`, `gm-miss.json`,
`player-hit.json`, and `player-miss.json`. These artifacts and prior live claims were not replaced
or rerun during this milestone.

Staged-movement live evidence exists at two levels.

```text
Level 3 (Quench):
  wildpath.staged-movement  6/6 live-confirmed, Foundry V14.367, after e30d752
  total Quench              46/46

Level 5 (two real browsers, staged-movement-qa.md; canonical exports committed 2026-09-20):
  ordinary square/Medium           GM + player JSON PASS   evidence/{gm,player}-movement-ordinary.json   build a009d3f
  square/Medium reaction decline   GM + player JSON PASS   evidence/{gm,player}-movement-decline.json    build d669a17
  Large-hex reaction decline       GM + player JSON PASS   evidence/{gm,player}-large-hex-decline.json   build d669a17

staged movement milestone CLOSED (schema-1 evidence)

Level 5, schema 2 (two isolated Chrome profiles driven by the agent; Foundry 14.369; build c1f0079; 2026-10-13):
  ordinary square/Medium           GM + player JSON PASS   evidence/{gm,player}-movement-ordinary.json
  square/Medium reaction decline   GM + player JSON PASS   evidence/{gm,player}-movement-decline.json
  Large-hex reaction decline       GM + player JSON PASS   evidence/{gm,player}-large-hex-decline.json
Quench 50/50 live on 14.369

confidentiality hardening milestone CLOSED
```

The schema-2 files replaced the schema-1 files at the same canonical paths; git history keeps the
schema-1 pairs described below.

Each pair shares its `runId`, `resolutionId`, `gitSha`, and `foundryVersion` 14.367; every GM export
carries a passed final proof on a completed resolution, and every player export carries the
completed terminal result for the same resolution. The ordinary pair was captured on build
`a009d3f`; decline and Large-hex on `d669a17`, which differs only in development QA tooling (the
Large hex mover is now created at its final size instead of resized, because a V14 resize is a
movement operation that WildPath's own approval rejected) — no runtime code changed between them.
The Large-hex pair committed its final position at a fractional hex coordinate (`y: 2165`), the
case that failed before `e30d752`. The reaction sentinels each record one before-transition window
at transition index 1 with the offered candidate declined and no child resolution, with the pending
proof captured before the answer.

`miss`, `hit`, and `stop` are deliberately not repeated manually; Quench owns their mechanics. The
canonical exports were produced only by `movementQA.exportEvidence({gitSha})` (GM, after `prove()`)
and `mq.exportPlayerEvidence({gitSha})` (player, after the completed terminal result), which wrap
the existing bounded dumps with schema/type, role, case, variant, Foundry version/generation/build,
system id/version, the exact served Git SHA, an ISO capture timestamp, run and resolution IDs, and
the canonical file name, and refuse non-sentinel cases, pre-proof state, missing terminal results,
missing SHAs, and any non-JSON value. The files committed in `302424f`
(`evidence/*-movement-{hit,miss,stop}.json`, and `gm-movement-ordinary.json`, which is a player
`prepared` snapshot under a GM name) are DevTools console transcripts, not exports; they remain
historical, supplementary evidence and are not closure evidence; the mislabeled snapshot formerly
at `gm-movement-ordinary.json` has been replaced by the canonical GM export. Native dragging
continues to use its existing **completed-event** workflow.

## Prerequisite repairs included

- Trusted intent resolution may provide a hosted state and commit implementation to the existing coordinator.
- Resolution IDs are reserved before asynchronous intent resolution, preventing replacement by another intent.
- Generic transaction preparation and result summaries retain Document references for position writes.
- Actor and Token UUID aliases retain distinct synthetic Actors that share base Actor IDs.
- A partial Foundry position update is restored before reporting failure; changed movement payment
  during the position write triggers existing transaction rollback.

## Deferred work and immediate next step

Q1, Q2, Combat, and staged movement are live-confirmed: **46 Quench cases**. No further Quench slice
has been chosen or started; broader Rolls and Q4 remain deferred. Two facts carry forward: `rest()` is now the one
repaired whole-array pool write still proven only in Node, and core 14.367 throws in
`CombatTracker._onRender` for updates to a non-viewed Combat (a core defect the Combat batch reliably
reproduces; not a WildPath failure). Whether the fixture orphan check returned empty arrays for
Combats, Scenes, and Actors after the live run was not reported; confirm it before the next run.

**The staged movement milestone is closed** on the maintainer's two-browser run of 2026-09-20: the
three paired Level-5 sentinel exports above exist, validate, and are committed (`f2c5223`, `a85fe80`).
**Confidentiality hardening** reopened that sentinel because it changed socket transport, request
routing, prompt delivery and disclosure; the schema-2 rerun of 2026-10-13 passed and closed it (see
above). Purely mechanical movement changes remain covered by Node plus the Quench six-case batch.

Current limits are explicit: active GM and voluntary translation at the Foundry entry point;
no intermediate Token persistence/rendering; no durable host reconstruction after reload/handoff;
footprint/source changes invalidate rather than replace a route. Independent child commits are
not rolled back with a later parent failure. Transactions compensate completed operations and do
not provide database atomicity against arbitrary concurrent writes from other systems.

Movement: connect native route submission to the proposed-transition host while preserving
checkpoint accounting. Later work can add Region/Area consumers, route replacement for changed
footprints, and representative reaction content through the established provider seams.
