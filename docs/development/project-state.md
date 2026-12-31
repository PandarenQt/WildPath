# WildPath — Current Project State

## PAUSED 2026-12-31: pick up here

The owner paused the work. Start again only when asked. Check branches and commits with git before relying on this.

**Where it stands**

| Part | Branch | State |
|---|---|---|
| Release 1.1.0 | `main` = `port/live-proof-donor` = local `integ/v1` | Not released: `system.json` still says 1.0.0. 5,745 tests pass, typecheck clean |
| The version after it | local `lane/v45` (`24ed19be5`), NOT on GitHub | Wild Path's own combat effects, the owner's answers to Q156 to Q161 (all recommendations), Divine Intervention and Wish. 5,852 tests pass, typecheck clean. Never tried in Foundry. Lacks the last two repairs of 1.1.0 |

Live passes over 1.1.0: fifteen are done, 47 faults repaired; the last eight found 6, 2, 3, 4, 5, 3, 2 and 3. Pass 16 was stopped on the way, without a
report. Its two repairs are in: those aboard a vehicle destroyed or deleted in the air fall; a Nightmare strides alone, and an Imp or Quasit trades
one form for another. The owner's rule for the release: passes go on until two in a row find nothing.

**To finish 1.1.0**

1. Put the test world back (pass 16 did not), build the system and its packs from `integ/v1`, copy them into the stopped test Foundry, start it.
2. Pass 16 again, then on until two in a row find nothing. It begins with what was repaired in the packs but not tried from freshly built ones:
   Troll, Imp, Quasit, Phase Spider, Nightmare, Broom of Flying, Winged Boots and the other worn items, Stinking Cloud, Martial Arts, a Goliath, and
   Refresh items on older copies. Then: Arcane Recovery asks and is used up with no slot spent; three console errors "reading '_id'" during Quench.
3. Set version 1.1.0 and the `download` address in `system.json`, give the changelog's "Unreleased" its number and date, commit.
4. Run the update test on that build: worlds made with 1.0.0 and older (`update-test/REPEAT.md` in the kit).
5. If it passes, publish: push `main`, then the annotated tag `v1.1.0`. The owner has approved this release on that condition; GitHub only.

**After 1.1.0:** merge `integ/v1` into `lane/v45` (generated files clash: keep ours, then build, `build:guide` and `check:srd`), try it live with two
clients (the reports list the live checks), passes until clean, push. Its release needs the owner's word. Characters already in a world need Refresh items.

**Questions the owner has not answered**

- Should the arrows, thrown weapons, traps and objects of the combat effects be drawn more realistically, to match the fire?
- Should the 1.0.0 download be removed from GitHub once 1.1.0 is out? Its packs hold some wording that is not in the SRD (corrected since). Do nothing without a yes.

**Local kit:** `Documents/WildPath handoff kit 2026-12-31` on the owner's computer, never to be committed. It holds the reports of all passes
(`reports/`), the pass scripts (`workflows/`), the helper scripts, the test world with the backup to restore it from (`live-v47-16.json`), the update
test and the effects page. Its scripts name the temporary folder they ran in; change that path if the folder is gone. The test Foundry's licence copy
is deleted: copy it again to start, and delete it at the end.

**Leave alone:** the untracked `animations/` folder in the main checkout belongs to someone else, and `docs/development/session-handoff.md` is an older,
local handoff with uncommitted changes; this file replaces it.

## Current state (verified 2026-12-30)

- **Release 1.0.0 (2026-12-29, owner-approved; GitHub only).** The 62 findings of the release review, two audits and three
  playtests, the answers to Q170 and Q171, three small fixes, and 96 general rule and converter parts that the item books
  needed (`CHANGELOG.md` 1.0.0; none names a book or an item).
  - Tests: 5,020 passed, 0 failed; typecheck clean; the SRD conversion matches the committed packs.
  - Checked live (Foundry 14.369, a GM and one player): the three fixes, a fight, level up and undo, rests, about 40 of the new
    parts, homebrew rules made on the item sheet, and 38 items of the converted books. The faults found are fixed.
  - Not checked live: a tied contest, the Armor Class facts for light, the companion Challenge Rating rule, a third client,
    2014 rules, Quench on this build, Firefox, a real tablet, the premium books (not converted again).
  - Known and left: the save against falling off comes after the mount moved; a Find Steed steed leaves a body (Q137 d); a
    facility sheet has no field for its space; a cost larger than what is left reads "No ... left"; a card shows damage dice
    as rolled, before halving, maximums or rerolls; an aura carried by a character reaches Tokens on another Scene where that
    character also has one; magic ammunition works only while its stack is equipped, and nothing says so.
  - `test/foundry-token-movement-runtime.test.mjs` ("a GM's reload lets go of a move held for a reaction") failed once under
    load and passed on every repeat; its fixture has a real 50 ms timeout.
- **After 1.0: general parts for the owner's other books (from 2026-12-29).** Q172 to Q174 are answered (all as recommended). Round one
  is in: marked teleports, locks, round, hour and other-creature Triggers, rolled summon time, damage and healing ceilings, lowered
  Immunity, worked-out limits, creature counts, attunement groups, gear that can't be taken off, group checks and journeys over
  terrain (`CHANGELOG.md` "Unreleased"; 5,080 tests, 0 failed). To know: `summon.rounds` written as text such as "1d4" is now
  refused; before it meant no end. Round one was tried live (14.369, two clients). Round two is in, also tried live (5,150 tests, 0 failed):
  unreducible damage, range penalties, shared subclasses, scroll and rest settings, a rest as an outcome, food and water, falls and
  held-up creatures, attached creatures, rules of a place, hidden Ethereal creatures, checks in a save's place, targets' pools,
  afflictions as data, two creature types and alignment. Round three is in, also tried live (5,265 tests, 0 failed):
  Actions used from another creature's space, temporary gear and spells, take and give, being reached by an Action, size as a step,
  several concentrations, casting levels raised or capped, traded Initiative, senses and hiding limited to some creatures, forced
  turns, more related creatures, auras with Speeds and Triggers, gear that controls a creature, a companion limit, items that grow,
  recipes and harvesting. The owner's own answers to Q172 and Q175 (2026-12-30) are in with it: Opportunity Attacks from another
  creature's space, a place's rules for one side, Exhaustion at 0 on by default, the turn order without creatures a player can't see
  for their plane, and an enemy's roll decided by a rule that names enemies. The item books' authored rules
  (local data) were read a second time and 41 items played. Not tried live: a place's rules for one side on a whole Scene or a
  fight, a decided ability check, walls and cover from another creature's space, a third client. Four small faults left then are fixed and tried live
  (5,281 tests, 0 failed): a reaction's own roll gets the offers of a normal one (Heroic Inspiration), a chosen reaction that can't be
  made says why, the GM is told of an automatic rule whose Action fails, and a dead or Unconscious creature starts no Action of its
  own. Known and left: "begun this turn" goes by place in the turn order, so mounting mid-turn can miss it; Hit Points typed on a
  sheet wake nobody, so the creature stays Unconscious and its Actions grey until the GM ends that or heals it another way;
  Astral Projection's targets, Unconscious, can use no Action as the astral form on the same sheet.
- **Reactions asked about only when they can change the result** ("When it matters", the new default beside Ask, Always and Never;
  `docs/architecture/reactions.md`) are in and tried live (5,298 tests, 0 failed). Not tried live: a real Homunculus, Parry, Protection,
  Deflect Attacks, Boon of Fate, the 2014 rules. Left: Portent's setting has no button on the bar.
- **Allies next to each other in the turn order can act together** (world setting `sharedTurns`, off by default;
  `docs/architecture/combat-timeline.md`) is in and tried live with a GM and two players (5,330 tests and 115 Quench cases, 0 failed).
  One change applies with the setting off too: a Combatant write that moves nobody no longer sends the turn's place. Left: an End
  Turn that lands just before a takeover gives the first creature its turn back; an Initiative changed by hand after a takeover can
  pass over those still waiting. Not tried live: touch, two GMs, no GM, lasting areas and forced turns while waiting.
- **Fights that start themselves** (world settings `suggestSurprise`, `joinFights` and `offerFights`, on; `joinAlliesRadius`, 0;
  `docs/architecture/combat-timeline.md`) are in and tried live with a GM and two players (5,363 tests and 115 Quench cases, 0 failed).
  Left: a creature that joins from round two on has no first turn for first-round rules; creatures added after the surprise window
  are not judged; an Action used while the offer is open adds nobody to it; a player who rolls Initiative by hand for their own summoned
  creature is probably refused by the server (read, not tried; older). Not tried live: 2014 rules, vehicles, two GMs, no GM, touch.
- **Damage for each target and "could kill" before the click** (`docs/architecture/ui-ux-layer.md`) is in and tried live with a GM and
  a player (5,392 tests and 115 Quench cases, 0 failed); with it a first round of SRD rules that were done by hand (forced flight,
  Antipathy/Sympathy, the Alert swap, light, a feat's save ability). Left: areas, critical damage and damage on a miss are not
  told; a fleeing creature goes at most about 120 feet over open ground; Flame Tongue's and Frost Brand's lists also offer bows; a card for
  several rays says only "Hit" when one missed. Not tried live: Boon of Irresistible Offense in the level-up dialog, a player's card
  after the GM reveals a creature's defenses.
- **The action bar tells what blocks, what it costs and what is left; faults in auras, turns, effect lengths, several targets and
  throws are fixed; a second round of SRD rules** (5,445 tests and 115 Quench cases, 0 failed; tried live with two clients, compendiums
  freshly built). To know: worlds need "Refresh items" for changed Triggers and weapon lists. Left: a high-level Paladin's bar has a
  button for each slot of each smite; targets stay chosen after an Action (Q177); the GM isn't told whose reaction is waited for.
  Not tried live: the when-to-ask setting on a companion's or vehicle's Action, whether the folded bar stays folded after a reload.
- **Rolls show where they came from on the card and in the prompt; the turn order, level-up window and small sheet gaps** (5,483 tests
  and 115 Quench cases, 0 failed; tried live with two players). To know: with "When it matters", Lucky and the like are not offered on sheet
  rolls outside a fight unless the GM asked for the roll. Left: "Ammunition, +1, +2, or +3" can be used on any item and destroys a
  wrong one; an attack lowered after the roll keeps its old total beside "Miss"; "Before the roll" is a list, not a button for each option.
  Not tried live: a real screen reader, pointing at a turn order tile of a creature on another Scene.
- **Optional rules from Baldur's Gate 3** (world settings `helpRevives`, `bonusActionJump`, `dipWeapons`, `campSupplies`; all off by default), a
  Jump action for everybody, and a notice for the GM of whose reaction is waited for (5,501 tests and 115 Quench cases, 0 failed; tried
  live). To know: an ally or oneself is let go as a target after an Action, an enemy stays (Q177). Left: a single-use feature does not come
  back in a partial rest; the SRD's Torch has no Dip value yet. Not tried live: Jump on hex or gridless Scenes or mounted.
- **When Lucky asks, a party frame, SRD second round** (5,526 tests and 115 Quench cases, 0 failed; tried live). Six settings for a feature
  used before a roll, chosen in a window from its toggle on the action bar (`ROLL_ASK_POLICIES`, automation-events.mjs); a party
  frame (Shift+P); one button for each option of an offer and for each smite; berserk golems, Conjure Elemental's own space, Cloak of
  the Bat, Prismatic Wall's blinding zone, Interposing Hand. To know: "When it matters" asked 16 times in a fight of 4 rounds (Q179); at
  1366x768 with Interface Scale 1.5 an open action bar covers the party frame. Lucky was tried with a stand-in, as the SRD has none.
- **Area leftovers and tooltips with two levels of detail** (5,562 tests and 115 Quench cases, 0 failed; tried live). Areas as targets,
  Prismatic Wall's layers, stages by round, solid barriers, effects that stay for good after their full time; tooltips
  (`helpers/tooltips.mts`, hold X for everything). To know: a timed effect now counts a fight's rounds (ten to a minute); before, it never ran out in
  a fight. About 76 pack documents gained a range, so worlds are offered a refresh. Not tried: a flying or jumping creature over Grease and Spike
  Growth, touch, a screen reader.
- **Done (2026-12-30): surfaces, weapon actions, the Builder's editors, a faster reaction lookup; tried live.** Surfaces and Wet, and
  weapon actions, are world settings, off by default; the GM paints and removes surfaces. Lucky starts on "Only to cancel". Concentration
  whose effects are only on its targets shows in the turn order. The Homebrew Builder makes transformations, summons, choices and follow-ups.
  Every timed effect counts ten rounds to a minute and ends on its caster's turn (`combat-timeline.md`), also when cast before the fight.
  A step of a move in a fight of 30 Tokens takes about 13 ms instead of 33. An area Action meets only the lasting areas at its heights
  and on its Level. 5,657 tests pass, Quench 115 of 115. To know: Actors converted before surfaces existed need Refresh items before their
  own spells make one; no GM connected means no End Turn; fights of 60 Tokens take 25 to 30 ms a step.
- **Done (2026-12-31): the small repairs of that check, tried live.** Moves of height alone enter and leave areas; a reaction prompt nobody
  answers in 10 minutes ends the move in plain words, the GM's own too; a suppressed effect ends in time; a turn start stops when its fight
  is deleted. 5,671 tests pass, Quench 115 of 115. Known: a fight deleted while its lair round is being written still logs an error.
- **Done (2026-12-31): the owner's answers Q176 to Q185, tried live.** Height costs movement and provokes; cones and lines aim down or up
  (L makes them level); an Action lets go of its targets (a personal setting keeps them); players see each other's Hit Points and death saves in
  the party frame; Wet ends magical sleep and invisibility; a form's action bar leaves out weapons it can't use; Bleeding Cut deals 1d4 for three
  turns. A world made with 1.0.0 was updated without loss. 5,702 tests pass, Quench 115 of 115. Known: the ruler may
  show 5 ft more on a slant into Difficult Terrain.
- **Done (2026-12-31): fifteen live passes over the 1.1.0 build**, 47 faults repaired, each with a test and most tried again live: lasting areas have
  a top, dead creatures' turns, closed prompts, vehicles and those aboard, magical Darkness was a wall, the Troll's Regeneration, locked chests and
  doors, worn magic items taken off, a reaction that kills the attacker. The SRD packs' wording was compared with the official SRD 5.2.1 and corrected.
  5,743 tests pass, Quench 115 of 115. The last pass still found three, so more follow until two in a row find nothing.
- **Next: release 1.1.0** (owner's word given 2026-12-31 if the last update test passes), after live passes that find nothing new. Built beside it,
  joined after it: the owner's answers Q156 to Q161 ("use the recommendations"), and Wild Path's own combat effects, drawn by code on the canvas
  without modules or media files (owner, 2026-12-31). The premium books still wait for the owner's word.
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
  `npm run typecheck` clean. The failure was `test/mts-sync.test.mjs`, on line endings only. An earlier note here said 1,889
  passed; that run was incomplete.
- `npm install` is needed once per machine: without `@foundryvtt/foundryvtt-cli`, `content-packs`, `local-module` and one
  `dnd5e-converter` test fail on the missing package. Done on this machine.
- Speed fix (2026-12-23, `module/helpers/resolution-state.mjs`): every update of a ResolutionState checked and copied
  the whole state several times. It now checks and copies in one pass, and the pipeline copies only the changed fields of
  a state nobody else holds. The Hellish Rebuke test of `test/foundry-action-triggers.test.mjs` went from 18.5 s to under
  3 s; that file (392 tests) had not finished in ten minutes. Not yet timed in Foundry. What remains is mostly the size
  of the state (about 800 KB at its largest in that test, half of it `results`).
- SRD gap census (2026-12-23): 95 real gaps. The books' conversion notes are not on this machine; the last count with
  them was 1,040 at `f4a57619` (its report, `gap-analysis-f4a57619.md`, is in git history).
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
- Tests after these fixes: every Node test passes (3,401 tests, 2 skipped).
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
  `mts-sync` ignores line endings since 2026-12-27, so a failure means a real difference. Totals noted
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
  `Planning/Gap Batches 8 2026-12-27`: sheets that save what they show, creature and class conversion) is in
  (4,398 tests, 0 failures; mostly checked live), and later its last three batches. A ponytail audit and an impeccable run
  found 51 things (vault `Planning/Audit Batches 2026-12-27`, approved by the owner). All are in but the merges of small
  copied helpers (lean-tests-9): `6dbb1bcd0`, 4,362 tests (fewer, as unused code went with its tests), 0 failures; Quench
  113 of 113; mostly checked live. Of the ninth round (vault `Planning/Gap Batches 9 2026-12-27`, 26 batches) A1-A9 and
  B1-B6 are in (`4f6470d87`; 4,395 tests, 0 failures; Quench 113 of 113; mostly checked live). A ponytail pass over the
  whole code, asked by the owner, is in (`f773677a4`; 4,403 tests, 0 failures; Quench 113 of 113): hand-written source went from
  91,348 to 85,047 lines, and a save spell on 20 targets from 7.2 to 0.3 seconds (outside Foundry). A resolution's parts are
  now frozen and shared (`docs/architecture/resolution-state.md`). The owner's answers to Q162-Q167 are in (vault
  `Planning/Owner Answers 2026-12-28`, with B12 and B13 of the ninth round; `6e7f2abb8`; 4,455 tests, 0 failures; Quench 113 of
  113; mostly checked live). They bring world migration 6 and two world settings. The rest of the
  ninth round and a batch of magic item texts are in (`3a29ea370`; 4,522 tests, 0 failures; Quench 113 of 113; mostly checked
  live). The tenth round (21 batches) and the owner's answers to Q168 are in (4,589 tests, 0 failures; Quench 113 of 113; the
  last five batches mostly checked live, some of the first 16 with tests only: Counterspell countered, Meld into Stone, the
  Rogue's kit). No gap round is running.
- Release 0.11.0 (2026-12-28, owner-approved): everything since 0.10.0, tagged `v0.11.0`. 10-foot grids stay supported, and a
  push is rounded up to one square there (the owner settled Q168 (c) so).
- Release 0.11.1 (2026-12-28, owner-approved): what the update test on a copy of a 0.10.0 world found (Refresh items on a
  shield, lent forms, Traits, feat halves and old pools; summons after an update; world migrations 7 and 8 for old
  transformations and counters), and corrected upgrade steps for 0.11.0. 4,597 tests, 0 failures.

Older states (M0 to M6, the Quench phases, staged movement) are in this file's git history, up to 2026-12-27; what they
decided is in `docs/architecture/`.

## Product and invariants

Build a composable automated Foundry V14 rules platform. Preserve plain ResolutionState,
existing staged Action/Reaction orchestration, full square/hex TacticalGrid footprints, generic
resource payment, exact synthetic Actor identity, and authoritative transaction-backed persistence.
Callbacks and Foundry Documents remain outside serialized rules state. Code defaults must not
turn configured reaction content into a second combat engine.

## Limits that still hold

- Staged movement needs an active GM, takes voluntary translation only at its Foundry entry point, and neither saves nor
  draws the Token between steps. A changed footprint or source invalidates its route instead of replacing it.
- A Resolution in progress does not survive a reload of the authority's page or a handoff to another GM.
- A child Action that is committed (a reaction) is not rolled back when its parent fails later.
- Transactions undo their own finished operations. They are not atomic against writes other systems make meanwhile.
