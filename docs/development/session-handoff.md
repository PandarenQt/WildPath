# WildPath session handoff (latest: 2026-12-01; read the FINAL HANDOFF section first)

For the next Claude session continuing the autonomous gap runs. The owner's standing request of 2026-11-07: "get as
far as you can implementing the gaps; use ponytail and impeccable to ensure quality; quality progress over
quantity". This file is local and uncommitted, like `autonomous-gap-runs-plan.md`. The owner has said **no recurring
task yet**.

Read in this order:

1. this file;
2. `docs/development/autonomous-gap-runs-plan.md`, section "Gap batches queued", for waves A–D;
3. `docs/development/questions-for-owner.md`: Q1–Q76 are answered, and Q77–Q155 are open with defaults;
4. the vault hub `C:\Users\cheat\Documents\AI Brain\Projects\WildPath\WildPath Development.md`.

Verify every fact below against the repository before relying on it.

## Scratchpads

- `<old>` = `C:\Users\cheat\AppData\Local\Temp\claude\8c98d6c8db3c2cff\391278a1-5143-473b-bbae-8a2d25d2b890\scratchpad`.
  It holds the worktrees, censuses, packets (`split\`) and `make-*.mjs`.
- `<new>` = `C:\Users\cheat\AppData\Local\Temp\claude\8c98d6c8db3c2cff\dddf3309-644b-4e3a-866a-97878db3d1d3\scratchpad`.
  It holds this session's scripts `wildpath-gap-run-13b.js` and `wildpath-lane-live-fixes-10b.js`, and their
  generator `make-13b.mjs`.

## UPDATE (2026-12-27, session 453bfcdb): read this first

**Remote:** `main` and `port/live-proof-donor` are the same commit (`git log -1 origin/main`). The committed handoff is
`docs/development/project-state.md`; trust it and `git log` over this file. Release 0.11.0 is NOT published (not asked for).

**In hand (2026-12-27):** gap rounds five to seven and the owner's answers of 2026-12-06 are merged (`3f5ca9769`: 4,357 tests, 0
failures; Quench 113 of 113) but the batches that wait for the owner (Q163-Q165). Round eight (vault
`Planning/Gap Batches 8 2026-12-27.md`) and the audit (vault `Planning/Audit Batches 2026-12-27.md`, 51 findings) are in:
`d57365dc3`, 4,363 tests, 0 failures (Quench 113 of 113 on `6dbb1bcd0`), pushed; the small copied helpers are merged too.
Ninth gap round (vault `Planning/Gap Batches 9 2026-12-27.md`, evidence `gaps9.json`): A1 to A9 and B1 to B6 are in (`4f6470d87`,
4,395 tests, 0 failures, Quench 113 of 113), pushed. Left: A10, A11, A13, B7 to B12, then A12 and B13 (they cross lanes); build them
after the ponytail pass, as both change the same large files. Questions: Q167.
**Ponytail pass over the whole code (asked by the owner 2026-12-27, "you may swarm it"),** all in
`C:/Users/cheat/AppData/Local/Temp/claude/s/696073276351/scratchpad`:
- `lean1.js` (run `wf_b1cfc2f5-2f9`): `lane/lean1-c` (`wt-c`, helpers, resolvers) and `lane/lean1-d` (`wt-d`, adapters, windows, scripts,
  tests), base `d57365dc3`.
- `lean2.js` (run `wf_7dbb1359-018`): `lane/lean2-a` (`wt-a`, converter), `lane/lean2-b` (`wt-b`, action pipeline), `lane/lean2-e` (`wt-e`,
  multiplayer runtime, coordinator, concentration), base `4f6470d87`.
- Findings: `lean-swarm.json` (251 checked). Not started: slices areas, movement, documents, windows, look, and tests 0 to 7 (last).
- `wt-*/node_modules` are links to the real folder: never delete a worktree with a recursive delete.
Merge a lane after its review, run the suite and `check:srd`, stop the test server, run `build:packs`, start it again, check live.

**Done:** the second gap round, 19 batches (`59245fff2`), and two bugs its live checks found (`7af7bf1f7`).

**Done:** aiming several targets, all 21 gap batches (vault `Planning/Gap Batches 2026-12-27.md`), combat sounds the GM
picks, click an enemy out of reach to walk there and attack, HUD follows Foundry's Interface Scale, and the fixes of two
multi-agent reviews. Full suite at `85b9e5652`: 0 failures. Quench was not run on it.

**Not checked in a live game:** teleport, carry or area right
after a move with a lagging GM; Enlarge on a Small half of a split ooze; an ally's
reroll; GM damage on an enfeebled creature; Hellish Rebuke or Flame Tongue burning webs; a second GM client.

**Known open:** a dying flying summon's fall may race its removal; a conditional Fly Speed that ends drops nobody;
cantrip follow-ups are read as casts. Sequencer animations (step 6b) skipped: neither it nor an effect pack is installed.

## UPDATE (2026-12-26, session a9b9e4d4): what changed since the 12-07 stop, and what is left

**Remote now.** `origin/milestone/action-runtime-live-proof` is still `1ee4c3165` (checkpoint 11). Newer work is on
`origin/port/live-proof-donor` = `d34db15c2` (2026-12-25): it starts at `1ee4c3165` and adds 106 commits made by another
session, which keeps ITS handoff in `docs/development/project-state.md` ("Current state (verified 2026-12-25)"). Read
that first. The main checkout is now on local `port/live-proof-donor`, tracking that branch; the milestone branch was
fast-forwarded to `1ee4c3165`.

**What the donor line did** (summary of project-state.md; it is the authority):
- Ported migrations 1 and 3 into `WildPathActor#_preCreate` and world-pack walking (`world-migrations.md`); other
  donor-line pieces (ruleset policies, zero-HP resolver, dice/damage adapters, gridless areas, inventory) wait to be
  compared before porting.
- Speed fix in `resolution-state.mjs` (one check and copy per update).
- The Griffon's Saddlebag Books One to Four converted as local modules (never committed), plus "authored rules": per-item
  rule data in `<Data>/wildpath-authored/`, outside the repo and backed up nowhere else (back it up).
- Many new engine building blocks, and rule changes for everyone: long-range Disadvantage (`long-range`), revival clears
  death saves and the defeated mark, `targeting.eligible` judged for reactions, revival spells end Dead and heal.
- Live: a full Quench run 113/113 and a two-browser pass 24/24 (vehicles, shared Bastions, creature spaces), with three
  bugs fixed. Tests at `d34db15c2`: 3,828, 0 fail, 2 skipped; typecheck clean.
- Its next step: Q17's condition for merging to `main` and releasing 0.10.0 is met; the merge and release are the
  owner's to start.

**DONE 2026-12-26: the five lane commits below are integrated and pushed** onto `port/live-proof-donor`
(`d34db15c2..cd8e11abc`: ee245cd4f, de992e9ac, 639b0a064, 441c10062, cd8e11abc; 3,851 tests, 0 fail, typecheck and
diff --check clean). Merge notes: Forceful Hand's `distanceExpression` is halved on a success with the donor's `half`;
`withoutComponents(tags, components)` now takes Tome of the Stilled Tongue's list; the Battle Master scale change moved
into the donor's `scripts/content/module-conversion.mjs`; Projected Ward's absorptions sit beside the donor's damage
multipliers. Not done: `contentStamp` was left at the donor's value (as the donor did for its hand-edited packs), and
`check:srd` was not run (needs dnd5e 6.0.2; this machine's Foundry has 6.0.6). Live check: see project-state.md.

**Was waiting from this session (now integrated, see above):**
- `lane/srd-gaps` (worktree `<s5>\wt-f3`): b60c43a48 Sorcerous Burst exploding dice, 2612d7aa6 Forceful Hand push by
  modifier. The donor line has neither (it has no damage-part `explode`).
- `lane/leftovers`: 5897cd386 slot cast option paid from a scaled pool, bdfe9e8dc 2014 Battle Master superiority die,
  09b2492c5 Projected Ward damage to the reactor's pool. These are based on old origins (20ddec6aa); expect converter
  conflicts with the donor's 106 commits, and re-check them against its superiority-die code (converter ~2187-2263).
- LOST: wt-gap's uncommitted partial of the next leftovers item. Its folder
  (`...\27e7ccc7-...\scratchpad\wt-gap`) was emptied by a temp cleanup; the commits are safe in the branch refs. Run
  `git worktree prune` (also clears 7 old prunable worktrees under `...\391278a1-...`).
- If these lanes are not wanted, at least push them as backup branches; today they exist on this machine only.

**Owner questions from this session, NOT yet in questions-for-owner.md** (add them when next committing docs):
1. A GM-hidden enemy within 5 ft imposes ranged Disadvantage on the authority's roll (RAW); players' odds omit it. Keep?
2. Item spells (Wand of Fireballs) keep the spell's component tags, so Silenced or an engulf bars them; DMG says an
   item's spell needs no components. Change it for all item spells?
3. Death Dog: a repeat failure also refreshes Poisoned beside the HP-maximum drain. Fine?
Older ones still open: Q32 (Primal Companion's Dodge), whether a granted move provokes Opportunity Attacks, the mount
model, improvised weapons, and the Shield Guardian's controller.

**Known faults the donor lists** (not fixed): the converter makes thrown melee weapons ranged only, ends
ability-score curses after 1 round, gives reaction spells an extra action-cost Action; SRD Chill Touch and Guiding Bolt
end a turn wrong, Contagion's and Bestow Curse's choices are incomplete, the Oathbow lacks its long-range lift. The SRD
packs must be regenerated from dnd5e 6.0.2, not this machine's 5.3.0; `npm run check:srd` was not run on the donor
line's hand-edited SRD files.

**Foundry on this machine (done 2026-12-26):** the `systems/wildpath` junction points at the main checkout, built with fresh
packs. Live results are in project-state.md. World `wildpath-live-qa` is a disposable copy of `pathing-wild`, which has
not itself been launched on this branch yet.

## FINAL HANDOFF (2026-12-07 ~00:30, session a9b9e4d4): stop time reached, loop stopped

Cron 23434fe2 deleted; nothing of this session is running. Origin `milestone/action-runtime-live-proof` =
`1ee4c3165` = checkpoint 11 merged with the owner's 22:45 "iteration commit" (docs only: Foundry v14.369 reference, gap analysis, this file
now tracked). This session pushed checkpoints 5 to 11: 3,056 -> 3,425 tests, 0 fail, SRD zero-diff at each.

**Waiting, committed but not integrated** (cherry-pick onto origin, gate, review, fix, push; script pattern
`<s5>\cp11.js`, generator `<s5>\mkcp11.cjs`):
- lane/srd-gaps (`<s5>\wt-f3`, done): b60c43a48 Sorcerous Burst exploding dice, 2612d7aa6 Forceful Hand push by
  modifier (after e64fe8f90).
- lane/leftovers (`<s4>\wt-gap`, stopped 00:25 mid-item; based on 20ddec6aa): 3 commits after bc6bdc654
  (5897cd386 slot cast option paid from a scaled pool, bdfe9e8dc 2014 Battle Master superiority die, 09b2492c5
  Projected Ward-style damage sent to the reactor's pool). wt-gap also holds an UNCOMMITTED, unreviewed partial of
  the next item (5 files, runtime + runtime test): finish and review it, or discard it.
  Its planned items not built are in wf_6b06a305-462's journal (plan agent result).
- The undone rows of each lane are in the journals of wf_556c7236-7c9 (srd-gaps) and wf_6b06a305-462.

**Owner questions raised this session** (also add to questions-for-owner.md when integrating):
1. A GM-hidden enemy within 5 ft now imposes ranged-attack Disadvantage on the authority's roll (RAW); a player's
   odds leave it out. Live QA's fix had excluded hidden enemies. Keep?
   A: The owner confirmed 2026-12-06 that the live QA fix is correct: a GM-hidden enemy within 5 ft imposes Disadvantage on the authority's roll, but not on a player's odds.
2. Item spells (Wand of Fireballs) keep their spell's component tags, so Silenced or an engulf bars them; DMG says
   an item's spell needs no components. Change the converter for all item spells?
   A: The owner confirmed 2026-12-06 that the DMG is correct: an item's spell needs no components, so the converter should be changed for all item spells.
3. Death Dog: a repeat failure re-applies (refreshes) Poisoned beside the HP-max drain (srd-gaps' mechanism kept
   over leftovers' drain-only gate).
   A: The owner confirmed 2026-12-06 that the repeat failure should refresh Poisoned beside the HP-max drain.
4. Q32: does Primal Companion's Dodge count as acting? F5e: does a granted move provoke Opportunity Attacks?
   The mount model and improvised weapons are still blocked on the owner.
   A: The owner confirmed 2026-12-06 that Primal Companion's Dodge counts as acting, and that a granted move does provoke Opportunity Attacks. The mount model and improvised weapons remain blocked on the owner.
5. Shield Guardian: its amulet wearer becomes its companion controller, so it makes death saves at 0 HP unless the
   GM sets dyingMode "dies"; no sheet control sets a controller yet.
   A: The owner confirmed 2026-12-06 that the Shield Guardian's amulet wearer should become its companion controller, and that it should make death saves at 0 HP unless the GM sets dyingMode "dies". No sheet control sets a controller yet.

**Known limits**: premium-book Sharpshooter / Spell Sniper / Crossbow Expert holders roll with Disadvantage
beside a foe until the books are reconverted (the owner rule: framework before books). Nothing from checkpoints
10b and 11 was checked in live Foundry; a live QA round 2 is the natural next step.

**Foundry**: the user's desktop app was stopped at 12:35 on 2026-12-06; a headless server (node main.mjs,
world pathing-wild, :30000) serves `<s5>\wt-int` through the systems/wildpath junction. Stop it and point the
junction back before using the desktop app.

## State (2026-12-05, session a9b9e4d4): resumed until 2026-12-07 01:00

Owner: "continue ... until you are done with the gaps or you hit the weekly limit. restart on every 5 hour reset.
stop the loop latest 01:00 December 7th" and "do use ultracode where needed". Heartbeat cron 23434fe2 (hourly :17,
session-only) resumes when idle and deletes itself at the stop time.

- **SRD source** re-extracted (the old temp copy was gone):
  `C:\Users\cheat\AppData\Local\Temp\claude\s\928016707355\scratchpad\dnd5e-json` (`<s5>` = that scratchpad).
- **Checkpoint 5 PUSHED**: origin = `32a644e3a` (lane/wave-f-8's 11 + lane/wave-f-10's 10 commits; 3,056 tests,
  0 fail; SRD zero-diff). Known: commits 98610fbf8..438934eec lack an assertReads import in
  test/dnd5e-converter-srd-gaps.test.mjs (fixed by 1188eabbc; only bisect is affected).
- **Running**: workflow `<s5>\wave-g1.js` (run wf_868a5c09-869), two lanes from 32a644e3a:
  - lane A: wt-gap (`<s4>\wt-gap`), branch lane/wave-g1: frameworks 4 cast options, 3 enchantments, 6 zero HP,
    10 related creatures, 11 damage wards, one local commit each.
  - lane B: `<s5>\wt-f3`, branch lane/wave-f3: read-housekeeping (from `<s5>\housekeeping.patch` plus the Wand of
    Fear id fix), then the 14 F3 read clusters (read-area ... read-choice), one local commit each.
  Next: integrate both lanes (cherry-pick onto origin, gate, cross-lane review, fix) as checkpoint 6 and push.
- **Checkpoint 6a PUSHED** (2026-12-05 evening): lane A's five frameworks plus a cross-framework review fix
  (22f8f4c2d; 3,103 tests, 0 fail; SRD zero-diff). Lane B (lane/wave-f3) is still running in wf_868a5c09-869 and
  must be cherry-picked onto 22f8f4c2d (checkpoint 6b).
- **Running**: `<s5>\wave-g1b.js` (wf_c1748320-b9b), lane A in wt-gap on lane/wave-g1b from 22f8f4c2d: framework 10
  slice 2, then G1 clusters p-death-for-giver, summon-mod, fw-ammo, fw-transform, fw-companion, fw-duplicity, then
  the G3 parts (pred-facts ... p-starry; fw-mount and fw-improvised left for the owner). G2 book reads come after
  lane B (both are converter work).
- **Lane B done** (12 commits on lane/wave-f3; read-item-cast changed nothing; the book-only Warp Step read is in
  wt-f3's stash@{0}, unfinished). **Running**: `<s5>\cp6b.js` (wf_1f71361f-e5b) integrates lane/wave-f3 onto
  22f8f4c2d in wt-f3 on branch integ/wave-f3b; push it after a green gate.
- **Checkpoint 6b PUSHED** (2026-12-05 ~23:20): origin = `ce7cb9581` (lane B's 12 commits; 3,128 tests, 0 fail;
  SRD zero-diff; three cross-lane reviewers found nothing). Lane A (wave-g1b, from 22f8f4c2d) must later be
  cherry-picked onto the newest origin.
- **Running**: `<s5>\wave-g2.js` (wf_d514abdd-d23), lane B in wt-f3 on lane/wave-g2 from ce7cb9581: read-movement
  (applies the Warp Step stash) then the 21 G2 book read clusters (fixtures only; no premium reconvert).
- **Running** (2026-12-06 06:20): `<s5>\cp7.js` (wf_6b9ec330-27f) in `<s5>\wt-int`, branch integ/cp7 from
  ce7cb9581: cherry-picks lane A 22f8f4c2d..4d25ef83a (11) and lane B ce7cb9581..d007e8b78 (9), gate, review,
  fix; push after green. Both lanes keep building; the next integration takes only their commits after those two.
- **Checkpoint 7 PUSHED** (2026-12-06 07:17): origin = `549f6e2dd` (19 commits; 3,225 tests, 0 fail; SRD
  zero-diff; three reviewers found nothing). Checkpoint 8 takes lane A after 4d25ef83a and lane B after d007e8b78.
  For cp8's fix step: add a test that a commanded summon (controllerCosts) and an activated Eldritch Cannon feature
  never both charge one Action (judged by reading only).
- **Running** (2026-12-06 11:25): `<s5>\cp8.js` (wf_1104d439-752) in wt-int on integ/cp8 from 549f6e2dd: lane A
  4d25ef83a..d8c8fccfa (9) and lane B d007e8b78..830b26cda (9), plus the commanded/activated test and the ritual
  owner-decision note. Checkpoint 9 takes lane A after d8c8fccfa and lane B after 830b26cda.
- **Checkpoint 8 PUSHED** (12:02): origin = `20ddec6aa` (18 commits + integration fix: a forgone Advantage is not
  re-added by a pre-d20 offer; commanded-summon guard tested; ritual decision in questions-for-owner.md; 3,287
  tests, 0 fail; SRD zero-diff). The tests lens reported reviewedOk=false (did not read the whole diff): cp9's
  review should re-read cp8's lane A parts for authority (knowing defenses vs GM-hidden creatures). The merge
  dropped lane B's re-added "trigger after a spell cast as a Reaction is by hand" note (cp7 automated it).
- **Lane B (wave-g2) DONE** (12:30): 21 of 22 items committed; its 4 commits after 830b26cda (04f24341e coating,
  11fa1a282 feature-weapon, 5a011ea7a drawn-clauses, 9c6b22fb9 fw-hazard) wait for checkpoint 9. Leftover rows
  are in each item's notes in wf_d514abdd-d23's journal (e.g. Martial Arts' Dex DC on the common Grapple/Shove).
- **Running** (12:35): `<s5>\live-qa1.js` (wf_74a8e7b2-034): live QA round 1 in two browsers on origin 20ddec6aa
  in `<s5>\wt-int` (branch live/qa1). It stops the user's Foundry desktop app, links systems/wildpath to wt-int
  (it pointed at the old wt-live), runs a headless server, plays wave-e-live-qa.md's 12 cases plus 6 cp6-8 parts,
  then fixes failures and rechecks. Cp9 must integrate live/qa1's commits too, in wt-f3 (wt-int is busy).
  Afterwards: Foundry keeps serving wt-int headless; the user may want the desktop app back.
- **Lane A (wave-g1b) DONE** (13:30): 24 of 25 items committed; 4 after d8c8fccfa wait for cp9.
- **Running** (13:40): `<s5>\cp9.js` (wf_9d2e02b0-4e7) in wt-f3 on integ/cp9 from 20ddec6aa: lane A
  d8c8fccfa..8b70f3f46 (4) + lane B 830b26cda..9c6b22fb9 (4), plus the cp8 knowing-defenses authority re-check.
- **Running**: `<s5>\leftovers.js` (wf_6b06a305-462) in wt-gap on lane/leftovers from 20ddec6aa: a planner reads
  the three lane journals' undone rows, then up to 20 items build/review/fix. Integrate it (and live/qa1) next.
- **Live QA round 1 DONE** (14:50): 17/18 pass on 20ddec6aa (results committed on live/qa1 as ac7ec3222). Case 16
  fails: a Player's summoned Steel Defender Token cannot be moved (server-stored ActorDelta lacks ownership and
  companion fields; a GM rewrite of ownership fixes it). Side observations: no Disadvantage on a ranged attack
  within 5 ft of a hostile; Magic Missile at one target sends 1 of 3 darts; SRD Detect Magic puts an empty effect on
  everyone within 30 ft and none on the caster; Forcecage click half a cube off; off-axis cone snap; Arcane Vigor
  input max="[object Object]"; AreaPressed notice GM-only; "filters" console errors on preview Tokens.
- **Running** (14:55): `<s5>\livefix.js` (wf_6f1c6cff-d95) in wt-int on live/qa1: six fix items for the above,
  then a live recheck. Foundry: the user's desktop app was stopped; a headless server serves wt-int.
- **Checkpoint 9 PUSHED** (15:07): origin = `147f07fe0` (8 lane commits + fixes: known defenses and action odds
  skip GM-hidden/unseen targets for players; a held die is not offered twice nor on the wrong drawn ray; 3,321
  tests, 0 fail; SRD zero-diff).
- **Running** (15:10): session audit (wf_df8876eb-bfc) in wt-f3 on audit/session from 147f07fe0: 7 lenses over
  32a644e3a..147f07fe0, 2-skeptic verify, fixes. Then integrate audit/session, live/qa1 and lane/leftovers
  (all based on 20ddec6aa or 147f07fe0) as checkpoint 10.
- **Session audit DONE** (15:40): 10 found, 7 confirmed by both skeptics, fixed in 3 local commits on audit/session
  (06f4ab5b6, bf3679560, 41fda9a52; 16 SRD documents reconverted: Engulf half on a success, Pale Tincture,
  Caltrops, worded durations (Sea Hag, Color Spray, Sunbeam, ...), Shield Guardian Protection's target, Decanter
  Geyser). Its independent review found 7 more (over-broad textOnSave, ONE_IN_AREA and ally-retarget heuristics;
  Simulacrum's initiative now "own" per Q32), fixed in e2542b196. **PUSHED** (15:50): origin = `e2542b196`
  (3,329 tests, 0 fail; SRD zero-diff). Checkpoint 10 = live/qa1 + lane/leftovers onto e2542b196.
- **Running** (16:25): `<s5>\audparts.js` (wf_64ca1657-300) in wt-f3 on lane/audit-parts from e2542b196: the three
  by-hand engine parts above (held source-turn damage, Verbal-spell bar, Protection reaction). The leftovers
  planner queued 19 items (wf_6b06a305-462 journal); its engulf-half item duplicates the audit's fix (based on
  20ddec6aa): take origin's version at integration.
- **Live fixes DONE** (17:40): all six pass the live recheck (live/qa1 20ddec6aa..f0f2682f7, 8 commits): Steel
  Defender ownership (unlinked Tokens created with an empty ActorDelta), Ranged Attacks in Close Combat
  (CLOSE_COMBAT on every creature; NOTE: premium-book Sharpshooter/Spell Sniper/Crossbow Expert holders roll with
  Disadvantage beside a foe until the books are reconverted), Magic Missile chip, self-only Detect spells (~46
  SRD files), Cube/Cone placement, small UI. **Running** (17:45): `<s5>\cp10a.js` (wf_ab660229-bc2) integrates
  live/qa1 onto e2542b196 in wt-int (integ/cp10a); the headless Foundry still serves wt-int.
- **Lane C audit parts DONE** (18:00): lane/audit-parts = e2542b196 + 00c94c1c5 (holder-turn damage: Gelatinous
  Cube, Water Elemental, Invisible Stalker), e7cf14632 (Verbal-spell Forbid), 4d941b074 (Shield Guardian
  Protection reaction; the guardian's wearer becomes its controller, so it makes death saves at 0 HP unless the GM
  sets dyingMode "dies"). Integrate after cp10a. Open check: an Engulf applied via the Ooze Cube's carried-area
  entry must record the cube as its source, or holder-turn damage won't reach that creature.
- **Running** (18:05): `<s5>\srdgaps.js` (wf_556c7236-7c9) in wt-f3 on lane/srd-gaps (from lane/audit-parts): a
  planner reads the census's remaining SRD real gaps (about 70 notes; skips the leftovers lane's items), then up
  to 15 items build/review/fix.
  Owner questions raised: (1) Q32: Primal Companion ("acts during your turn") now rolls its own initiative so its
  commanded Actions have a Combatant; does the beast's Dodge on its own turn count as acting? (2) still by hand,
  needing engine work: damage at the start of the SOURCE's turn to an engulfed/held creature, a bar on Verbal
  spells, Shield Guardian Protection as an automatic reaction.
- **Checkpoint 10a PUSHED** (18:55): origin = `0df81bcfc` (live/qa1's 8 commits + content stamp + review fix:
  close combat in a movement reaction measures the mover at its step; a GM-hidden enemy now DOES impose close
  combat's Disadvantage on the authority's roll while a player's odds leave it out (RAW "an enemy who can see you";
  the merge agent had flagged reversing live/qa1's tested exclusion as an owner call, so tell the owner); a forged
  pressedAreas result shows no notice; 3,345 tests, 0 fail; SRD zero-diff).
- **Running** (18:57): `<s5>\cp10b.js` (wf_38854c83-020) in wt-int on integ/cp10b from 0df81bcfc: lane/audit-parts'
  3 commits (e2542b196..4d941b074) plus the Ooze Cube Engulf source check. Push after green. Then lane/srd-gaps
  (take only its commits after 4d941b074) and lane/leftovers (from 20ddec6aa; drop its engulf-half duplicate).
- **Checkpoint 10b PUSHED** (19:30): origin = `b3909b069` (audit parts + fix: a Subtle cast is not refused by a
  component Forbid, authority and action bar; Ooze Cube carried Engulf records the cube as source, traced, holds;
  3,352 tests, 0 fail; SRD zero-diff). OWNER QUESTION raised: item spells (Wand of Fireballs) keep their spell's
  component tags, so Silenced or an engulf bars them; DMG says an item's spell needs no components. Not changed.
  Next: lane/srd-gaps' commits after 4d941b074 and lane/leftovers (20ddec6aa..; 8 of 19 done at 19:30; its
  7967eff34 engulf-half duplicates the audit: take origin's) as checkpoint 11 when both lanes finish.
- **Running** (22:25): `<s5>\cp11.js` (wf_be11b28b-0bf) in wt-int on integ/cp11 from b3909b069: lane/leftovers
  20ddec6aa..bc6bdc654 (13) + lane/srd-gaps 4d941b074..e64fe8f90 (9); started early so it lands before 01:00. Both
  lanes keep building: the next integration takes only commits after bc6bdc654 and e64fe8f90. Death Dog is in both
  lanes; 7967eff34 duplicates the audit's engulf half.
- **Lane srd-gaps DONE** (23:14, wf_556c7236-7c9): 2 commits after cp11's range wait: b60c43a48 (Sorcerous
  Burst exploding dice), 2612d7aa6 (Forceful Hand push by modifier). Undone rows are in that journal.
- **Owner CONFIRMED 2026-12-06**: rituals without a slot outside combat are fine. The owner also asked for a
  handoff before the iteration ends (write the final section before 2026-12-07 01:00 or before usage runs out).
- (Was: owner to confirm) framework 4 offers a ritual spell without a slot outside combat (2024 rules), which is an
  unlimited free cast out of combat by design.
- The old wt-lane housekeeping partial and wt-convert's cast-options partial are superseded; leave them.
- Still blocked: F5e granted movement (owner: does a granted move provoke Opportunity Attacks?).

## FINAL HANDOFF (2026-12-01, session 27e7ccc7): weekly reset reached, loop stopped

The weekly usage limit cut the last runs on 2026-11-29 evening; the weekly reset (the owner's stop point) has
passed. Heartbeat cron `210b3780` is DELETED. No workflow is running. Nothing beyond checkpoint 4 is pushed.

- **origin** `milestone/action-runtime-live-proof` = `1042d2095` (checkpoint 4: all wave E C slices, F0 tooling,
  F4 small parts; 2,946 tests, 0 fail; `npm run check:srd` zero diff).
- **Local lane branches, committed and each gated green, NOT yet merged or pushed** (checkpoint 5's input):
  - lane/wave-f-7 (wt-convert history): F4 medium parts fa79d3dc, 935ad332, ab6f6c98, e0c43cc3, 9a2ca82e.
  - lane/wave-f-8 (wt-lane): 11 commits 06f5ab8b..a2bc6a66 (wave E A20, A21, B21; F2 converter fixes).
  - lane/wave-f-9 (from wave-f-7): frameworks 9, 8, 7, 5 first slices b8a7277d, faa84871, d26014cf, 04a762e8.
  - lane/wave-f-10 (from wave-f-9): framework 1 held spells first slice f9a4e563.
  Since wave-f-10 contains wave-f-7 and wave-f-9, checkpoint 5 = cherry-pick lane/wave-f-8 and lane/wave-f-10
  onto 1042d2095 (copy `<s4>\wildpath-wave-e-cp4.js`, branch integ/wave-e5, base 1042d2095), gate, review, push.
- **Uncommitted partials (unreviewed or ungated; do not commit as they are):**
  - wt-lane (lane/wave-f-8): the read-housekeeping recovery applied from `<s4>\hk\full-before-split.patch`, with
    untracked test/dnd5e-converter-housekeeping.test.mjs. Its build and three reviews finished (2 findings in run
    wf_9922fda1-867's journal); the fix step was cut. Next: apply the 2 findings, gate, commit (the run can be
    resumed only in the same session; otherwise a fresh fix agent reading that journal).
  - wt-convert (lane/wave-f-10): a half-built framework 4 (cast options) builder, 107 files incl. untracked
    test/cast-options.test.mjs, cut mid-build. Stash it (`git stash push -u -m "fw-cast-options partial"`) and
    rebuild from the framework section rather than trusting it.
- **Not started:** G1 frameworks 3 enchantments, 6 zero HP, 10 related creatures, 11 damage wards (the rest of
  `<s4>\wildpath-wave-f-10.js`); F3 SRD-bearing reads; F5e granted movement (needs the owner's answer: does a
  granted move provoke Opportunity Attacks?); the wave E live-QA list docs/development/wave-e-live-qa.md (two
  browsers, never run).
- **Owner decisions surfaced this session (all built on defaults):** a deletion carrying endedBy passes a
  condition lock; a curse's drain hold freezes every drain of that domain; Battering Roots (two masteries) and the
  Ring of Spell Turning's deflect-on-save stay by hand; Book of Shadows changes type (world copies keep the old
  Action); two Indigo follow-up and two True Strike (Spellcasting Attack) pack documents removed; storing a spell
  costs an Action and is not a cast.
- **Incident:** the main checkout's node_modules was emptied on 2026-11-29 08:09 by an npm ci through a worktree
  junction; restored with npm ci. Both worktrees now have real node_modules. Keep "never run npm ci/install" in
  every workflow prompt.

## State (2026-11-28, session 27e7ccc7): resumed by the owner, integrating

`<s4>` = `C:\Users\cheat\AppData\Local\Temp\claude\8c98d6c8db3c2cff\27e7ccc7-978a-4e50-a815-40172222fc95\scratchpad`.
- Owner: "spend all the remaining weekly usage iterating or until done; write a handoff before you run out", then
  "just start again every 5h refresh until we hit the weekly reset". Heartbeat cron `210b3780` (hourly at :17,
  session-only) resumes work when idle; delete it at the weekly reset.
- Step 1 DONE (all green, committed locally): A13 `a149546a` (lane/wave-e-a), B12 `db9c05a2` + B13 `3defc8bb`
  (lane/wave-e-b), B18 `8d57d08d` (lane/wave-e-c).
- Step 2 DONE: Checkpoint 2 (all six lanes + review fixes) PUSHED, origin = `43de8246a` (2,680 tests, 0 fail).
  Lanes 15/16 still have unstarted items: gmcard, spelllevel (lane 15), probe (stashed in wt-f), flametongue.
- Step 3 running (both lanes reset to `43de8246a`; wt-convert got a node_modules junction):
  - `wf_058d51ef-1e0`: `wildpath-wave-e.js {phase:"1b", lane:"a", skip:[A7..A13]}` → A14, A15, A16 in wt-lane.
  - `wf_fc32a337-510` DONE: B19 `7854f25f`, B20 `99acc5e5`, B22 `57904a05`, B23 `e1ea1390`, B24 `60ef3d15`
    (local, lane/wave-e-b). Notes for the integrator: B20 trusts `endedBy` from any deleter (owner-only delete),
    reversing the builder's GM-only guard; B22's kin deletion is opt-in `withPool: true`, so C9 must write it on
    rows that destroy a staff (Retributive Strike); B19's watcher hook lines sit in lane B's runtime block.
  - `wf_7ab21100-98a` DONE: B30 `5781c4cd`, B31 `0ea89aae`, B32 `7a107de4`, B33 `50a12108`, B34 `f8484b3a`
    (local, lane/wave-e-b). B35 waits for A14 (lane A) to be merged: run it after checkpoint 3.
  - Wave F lane 2 DONE on lane/wave-e-b: endedcommit `fc88c8e2`, replan `9db621e7`.
  - Wave F lane 3 DONE on lane/wave-e-b: reactcast `f94a1405`, swapone `a58c875d` (blinkAll part).
    New features wait for the gap analysis. Only lane A (A17, C7) is still running before checkpoint 3.
  - Small lanes, both reset to `43de8246a` (old heads kept as `backup/live-fixes-15-pre-cp2` and
    `backup/converter-cleanup-16-pre-cp2`; their work is already in origin):
    - `wf_d3c039e7-59c` DONE: gmcard `233e8bf9`, spelllevel `2ec3af29` (local, lane/live-fixes-15, wt-g).
    - Lane 17 DONE on the same branch: scrying `10a958eb` (converter + SRD reconvert), magicjar `5ac89066`,
      cape `8531f962`, wallhint `94c78d0c`, gmcards `81ebad5d`. Leftovers: the Cape's converted damage Action
      still targets two creatures at 500 ft (converter fix needed); Magic Jar moves an ally's Bless and
      Charmed/Frightened to the body too; a one-click cube still shows the radial hint.
    - `wf_3d3ece63-7fe` DONE: probe `cea7cf29`, flametongue `6361a891` (local, lane/converter-cleanup-16).
      Owner-visible tradeoff: Flame Tongue's attunement is now enforced per binding, so a player must tick Attuned
      again after each ignition or the 2d6 fire is not dealt (shortcut, needs a persisted field to fix).
    - wt-f `lane/wave-f-1` DONE: reactconc `35bd086d`, reactelig `4a1404e0` (behaviour change: some reactions
      withheld), modegated `714da86e`.
  - Checkpoint 3 then merges lane/wave-e-a, lane/wave-e-b, lane/live-fixes-15 (incl. lane 17),
    lane/converter-cleanup-16, lane/wave-f-1. Script ready: `<s4>\wildpath-wave-e-cp3.js` (runs in wt-lane;
    launch only when ALL five lane workflows are done). Push `integ/wave-e3` if green.
- **Owner request (2026-11-28), right after checkpoint 3 is pushed:** a read-only gap analysis at the pushed head.
  Script ready: `<s4>\wildpath-gap-analysis.js`, launched with `args: {head: "<short pushed sha>"}`. Before
  launching: `git worktree add --detach <s4>\wt-gap origin/milestone/action-runtime-live-proof` and a
  `node_modules` junction to the main checkout's. It writes `<s4>\gap\*` and the report
  `docs/development/gap-analysis-<head>.md` (local, NEVER commit). It does: SRD census vs `census-7118cc35`
  (books from their existing conversion-notes.json, no reconvert); every gap into READ / PART / FRAMEWORK /
  UNIQUE / BY-DESIGN by two independent passes plus an adjudicator; clusters by score (2 x SRD + book) per size;
  converter-table and engine framework evaluations; a wave F/G plan respecting framework-before-books; an
  independent recount. Wave E Phase 4 and B35 can continue in the lanes meanwhile (the analysis is read-only).
  - lane A DONE: A14 `64600a2c`, A15 `2c1d0a1a`, A16 `2f35a216` (local, lane/wave-e-a).
  - `wf_b71d2b14-415` DONE: C1 `822155b8`, C2 `a28b375d`, C3 `bbc76d43`, C4 `9d6ba147`, C5 `62f24c4e`,
    C6a `aaf73d65` (local, lane/wave-e-a). C1 open question for the owner: the Staff of Power and Cube of Force
    Wall of Force (Panels) copies and four note-only documents changed beyond the plan's list (committed).
  - Lane A Phase 3 part DONE: A17 `12ccf110`, C7 `8eed6906` (C8/C9 need lane B's B19-B24: after cp3).
- **Checkpoint 3 PUSHED:** origin = `f4a576198` (2,836 tests, 0 fail). Its review fix wired areaBarsReach into
  the authority (most of B35: a reach across an attacks bar is refused; a reaction attack is not checked yet).
- All three hit the 5-hour limit at ~20:30 and were relaunched at 23:12 after the reset (from `f4a576198`):
  - gap analysis resumed (run `wf_57b7b8ca-c94`, args `{head: "f4a57619"}`, census cached in `<s4>\gap\`:
    1,040 real gaps vs 1,117; SRD 229 → 152, books unchanged since they are not reconverted);
  - lane A `wf_105f3e10-f26` `{phase:"3", lane:"a", skip:[A17,C7]}` → C8, C9 in wt-lane;
  - lane B: B35 DONE `fac06b1c` (local, lane/wave-e-b; the old cut partial stays stashed, superseded). Then
    `<s4>\wildpath-wave-f-4.js` on lane/wave-e-b: bars on reaction attacks (reach) and reaction riders
    (landing) — running.
  - If the limit cuts runs again: stash any partial, then relaunch the same scripts (gap analysis with
    `resumeFromRunId` so the census and finished chunks are reused).
- **Gap analysis DONE (2026-11-29):** `docs/development/gap-analysis-f4a57619.md` (local, never commit); data in
  `<s4>\gap\`. 1,040 real gaps: READ 616 (101 close on a book reconvert alone), PART 157, FRAMEWORK 120, UNIQUE 65,
  BY-DESIGN 82. Converter wording-table framework NOT recommended (covers a subset of what separate reads do; high
  drift risk); do F0 instead (SRD zero-diff script + per-read fixture helper). 11 engine frameworks recommended.
  Plan order: F0 tooling → F1 finish wave E → F2 converter fixes → F3 SRD-bearing reads → F4 small SRD parts →
  F5a repeated saves, F5b compulsions, F5c areas acted on, F5d anchors, F5e granted movement (needs an owner answer on
  Opportunity Attacks), F5f held spells → G1–G3 book-weighted → G4 premium reconvert (owner approval).
- 2026-11-29 04:21, after the second 5-hour cut (reset 04:10):
  - gap analysis resumed again: all 11 chunks classified and adjudicated (cached in the journal and in
    `<s4>\gap\class-*.json`); now running clusters, framework evaluations, report, audit.
  - lane A: C8 `b2458abe`, C9 `a58f678d` DONE (local, lane/wave-e-a; SRD real gaps now 154). Then Phase 4
    `{phase:"4", lane:"a"}` → C6b, C10, C11, C12, C13 DONE 2026-11-29 09:3x: C10 `0016e129`, C11 `cb27732a`, C12 `5ada7e09`,
    C13+C6b `32031645` (2,870 tests, 0 fail; SRD real gaps 150; wave E C slices complete; live-QA list in
    docs/development/wave-e-live-qa.md not yet run). Q152 is not yet marked built in the owner
    ledger (C8 note): fix at checkpoint 4.
  - lane B F4 DONE 2026-11-29 ~12:30: duration-expr 9fa20f97, half-miss 0bb3ae92, cond-lock de083c9a,
    escape-move 6560b817, wear cf4043a4, p-own-emanation b0486835, p-area-status-end 3ffd40f1, cast-tag 0bafc5a3,
    area-pick 17259549 (lane/wave-e-b).
  - INCIDENT: the main checkout's node_modules was emptied at 08:09 on 2026-11-29, probably by an npm ci run
    through a worktree junction. Restored with npm ci (no lockfile change). Both worktrees now have real
    node_modules. Workflow prompts now say: never run npm ci or npm install in a worktree.
  - Checkpoint 4 PUSHED 2026-11-29: origin = `1042d2095` (2,946 tests, 0 fail; check:srd zero diff). Review
    fixes: a reaction child applies its own item rows (Rust Monster antennae wear), a granted exhale keeps its
    slot level (castLevel), Q152 "Built meanwhile". Owner-visible: a deletion carrying endedBy passes a
    condition lock (needed for endsWhen endings that run on a player client).
  - F1 leftovers + F2 RUNNING: `<s4>\wildpath-wave-f-8.js`, run wf_9fc37eed-fdb (task w0kak87vq), wt-lane on
    branch lane/wave-f-8 from 1042d2095: dismissed, area-scale, effect-applied, read-housekeeping,
    read-flat-ac, cond-map, read-restated, read-effectchange, read-marker, read-narrative, fix-existing (36
    rows), hygiene (wave F #10). DONE 2026-11-29 ~21:45: 11 commits 06f5ab8b..a2bc6a66 (dismissed, area-scale,
    effect-applied, flat-ac, cond-map, restated, effectchange, marker, narrative, fix-existing, hygiene).
    read-housekeeping was NOT committed (its gate timed out, then the marker item split it out). Saved at
    `<s4>\hk\` (full-before-split.patch + test). RECOVERY RUNNING: `<s4>\wildpath-wave-f-8b.js`, run
    wf_9922fda1-867 (task wvb28is61), same worktree and branch. Then checkpoint 5.
  - lane/wave-f-7 DONE 2026-11-29 ~16:30 (local, wt-convert): mastery-sub fa79d3dc, spell-reflect 935ad332,
    fw-objects ab6f6c98, multi-area e0c43cc3, fw-area-wards 9a2ca82e. Owner-visible: Battering Roots (two
    masteries at once) stays by hand; Ring of Spell Turning's deflect-on-save still by hand.
  - F5a-F5d DONE 2026-11-29 ~20:30 (lane/wave-f-9, first slices): repeat saves b8a7277d, compulsions faa84871,
    areas acted on d26014cf, anchors 04a762e8. Owner-visible defaults: a curse's drain hold freezes every drain of
    that domain (any source); two Indigo follow-up pack documents deleted. Remaining slices listed in each commit.
  - F5f + G1 frameworks RUNNING: `<s4>\wildpath-wave-f-10.js`, run wf_806014ba-196 (task wyzpqikw0),
    wt-convert on branch lane/wave-f-10 (from lane/wave-f-9 04a762e8): held spells, cast options,
    enchantments, zero HP, related creatures, damage wards.
    F5e (granted movement) waits on the owner's Opportunity Attack answer. Checkpoint 5 merges lane/wave-f-7 and lane/wave-f-8 (copy cp4's script,
    base 1042d2095).
  - F4 M-size parts RUNNING in parallel: `<s4>\wildpath-wave-f-7.js`, run wf_4fa81992-167 (task w8t2koma1),
    wt-convert on NEW branch lane/wave-f-7 (from lane/wave-e-b 17259549, so cp4 does not pick it up mid-run):
    mastery-sub, spell-reflect, fw-objects, multi-area, fw-area-wards. Merge it at checkpoint 5. Then F2, F3, F5.
  - lane B: wave F lane 4 DONE: riderbars `ff61aff7`, reachreaction `29c89be7` (I ran its gate myself: 2,843
    tests, 0 fail). Its two cut partials stay stashed on wave-e-b, superseded. F0 DONE: zerodiff `3618b2f8`
    (`npm run check:srd`), fixtures `563837d5` (`test/fixtures/converter-reads.mjs`).
    Then `<s4>\wildpath-wave-f-6.js`: F4 small SRD parts, nine S clusters, each engine part + converter read +
    SRD reconvert (running): duration-expr, half-miss, cond-lock, escape-move, wear, p-own-emanation,
    p-area-status-end, cast-tag, area-pick. Remaining F4 (M size): mastery-sub, spell-reflect, fw-objects,
    multi-area, fw-area-wards.
  - Next: checkpoint 4 (copy cp3), push; then Phase 4 (C6b needs B30: landed; C10–C13) and the wave F/G plan
    from the gap analysis.
  - Next: checkpoint 3 (copy cp2 script, merge lane/wave-e-a + lane/wave-e-b onto origin),
    push; then Phase 3 (skip B26–B28) and Phase 4.
- The probe partial in wt-f is stashed (`stash@{0}` "cleanup-16 probe partial"), not dropped.
- Step 2 is ready: `<s4>\wildpath-wave-e-cp2.js` integrates all six lanes into `integ/wave-e2` in wt-lane, then
  reviews and fixes. Push it after a green gate.

## HANDOFF (2026-11-28): everything stopped; seven local lanes waiting to be integrated

**Start here.** Nothing is running:
- every workflow ended around 05:00 on 2026-11-23, at the 5-hour limit;
- Foundry is down (port 30000 closed);
- no cron jobs exist (the hourly heartbeat expired).

**Pushed:** origin `milestone/action-runtime-live-proof` = `f5c027c1` (2,574 tests, 0 fail). It holds:
- waves A–D, all done, the SRD converter reads for the seven wave D features included;
- wave E Phase 1a (`a937cad3`);
- the wave F debt lane: pack refresh now reaches placed stat blocks and unlinked Tokens; the intent-key allow-list is
  pinned by a test.

`<s3>` = `C:\Users\cheat\AppData\Local\Temp\claude\8c98d6c8db3c2cff\eac8bb65-bf3e-457d-a589-147d49726709\scratchpad`
(scripts, plans, patches); `<old>` = the folder holding the worktrees (see Scratchpads above).

### Local lanes: committed, not pushed

All seven are worktrees under `<old>`. The patches are in `<s3>\patches-2026-11-23\`, each with a `.files.txt`.

1. **Wave E Phase 1b lane A** — `wt-lane`, `lane/wave-e-a`, base `a937cad3`.
   - Committed: A7 `4eb2b913`, A8 `2d5ea133`, A9 `8371e6b5`, A10 `7a2d7fab`, A11 `77405d05`, A12 `e3855725`.
   - Uncommitted: A13 (trigger refinement), built and reviewed; its fix step never ran. Patch `wave-e-a-A13.patch`,
     and the diff is still in the tree.
   - Not started: A14, A15, A16.
2. **Wave E Phase 1b lane B** — `wt-convert`, `lane/wave-e-b`, base `a937cad3`.
   - Committed: B5 `4ce4c154`, B6 `fac56cf4`, B7 `5ba9fc94`, B8 `b82c975a`, B10 `a105d4e3`, B11 `fe2cf36f`.
   - Uncommitted: B12 (`repeatSave.dc` per entry) and B13 (`ownTurn` in `requires`), both built and reviewed, mixed
     in one tree; their fix steps failed. Patch `wave-e-b-B12-B13.patch`.
3. **Wide lane C** — `wt-left`, `lane/wave-e-c`, base `a937cad3`.
   - Committed: B15 `17018518`, B16 `6cc44d89`, B17 `0895257a`.
   - Uncommitted: B18 (effect-ending filters), built; one review timed out and the fix never ran. Patch
     `wave-e-c-B18.patch`.
   - Not started: B19, B20.
4. **Wide lane D** — `wt-e4` (a new worktree with a `node_modules` junction), `lane/wave-e-d`, base `a937cad3`.
   - Committed: B26 `50b7863e`, B27 `50d4038c`, B28 `dd8889f0`.
   - Not started: B31–B34.
5. **Fix lane 15** — `wt-g` (new, junction), `lane/live-fixes-15`, base `a937cad3`.
   - Committed: area height kept through normalization `6d78aef8` (with an SRD reconvert: circles, Cylinder heights,
     Sleet Storm's band); a Prone flyer falls once `9d598a90`.
   - Not started: gmcard (a GM card entry hangs behind a wall), spelllevel (action-bar grouping).
6. **Converter cleanup lane 16** — `wt-f` (new, junction), `lane/converter-cleanup-16`, base `f5c027c1`.
   - Committed: description rendering `b6c9b661` (233 SRD descriptions); token light and GrantLight on lit creatures
     `84abb016`.
   - Uncommitted: a partial build of "probe" (Probe Deeper as a follow-up), cut by the limit mid-build. It includes
     14 pack files from a reconvert. Patch `cleanup-16-probe-partial.patch`. Treat it as a draft: reset the tree and
     rebuild.
   - Not started: flametongue.
7. **wt-live** (`lane/live11` = `a937cad3`, packs built) is only Foundry's serving tree. It has no work in it.

### Integrate (do this first, in a new session)

1. **Finish or drop the partials.** For A13, B12–B13 and B18, run one fix agent per partial on its tree, with that
   slice's review findings. The findings are in the journals:
   - lane A and lane B: `wf_a47041e9-c4b`;
   - lane C: `wf_b593cf28-273`.

   The journals are in this session's `subagents\workflows\<id>\journal.jsonl` under
   `C:\Users\cheat\.claude\projects\c--Users-cheat-Documents-GitHub-WildPath\eac8bb65-bf3e-457d-a589-147d49726709\`.
   Commit each if its gate is green. Otherwise save it and reset the tree (`git checkout -- .` after `npm run build`).
   For the probe partial in `wt-f`: reset and rebuild.
2. **One wave E checkpoint.** Base it on origin `f5c027c1`, which is `a937cad3` plus the debt lane, so it
   cherry-picks cleanly. Cherry-pick, in order: lane A, then lanes B, C and D.
   - Use the checkpoint script pattern `<s3>\wildpath-wave-e-cp1.js`: copy it, then update the context, the commit
     lists and the interaction lens.
   - Lanes C and D were built without Phase 1b: expect conflicts in the runtime, `action-definitions.mjs`, the
     dispatcher and `rule-elements.md`.
   - Then gate, cross-lane review, fix, and push.
   - Never put an apostrophe inside a single-quoted string in these scripts: that has caused three parse failures.
3. **Then lanes 15 and 16.** Cherry-pick both onto the pushed checkpoint, then reconvert the SRD. Both changed the
   converter: lane 15's heights and lane 16's descriptions and light. Expect `system.json` and pack overlaps, so
   reconvert after the picks rather than merging pack files by hand. Gate, review, push.
4. **Re-create the lanes and continue wave E.** Use `<s3>\wildpath-wave-e.js` with `{phase, skip: [done ids]}`:
   - Phase 1b leftovers: A14–A16, plus B12–B13 if they were dropped.
   - Phase 2: C1–C6a and B15–B24. Skip B15–B17, done in lane C. Skip B18 if it was committed.
   - Phase 3: A17, C7–C9, B26–B35. Skip B26–B28, done in lane D.
   - Phase 4: C6b, C10–C13.
   - Workflow resume does not cross sessions, so always relaunch with `skip`.
   - The wide-lane script is `<s3>\wildpath-wave-e-wide.js`.

### Live round 11 (`a937cad3`): 60 of 74 PASS

The journal and failures are saved as `<s3>\live11-journal.jsonl` and `<s3>\live11-fails.json`.

- **Fixed locally:** area heights (lane 15), double fall (lane 15), descriptions (lane 16), Continual Flame's light
  (lane 16).
- **Still open:**
  - GM card entries hanging behind a wall (lane 15, gmcard);
  - spell-level grouping on the bar (CO1-6, CS-7);
  - Probe Deeper as a follow-up (CS-2);
  - Green Hag Scrying's save landing on the caster (CS-3b);
  - conditions on a Magic Jar host body during possession (MJ1);
  - the wall placement hint copy (WI1-7);
  - GM decision card and fissure UI copy;
  - the Cape (damage) empty "Choose targets" dialog.
- **Deferred to B35** (wave E Phase 3): the authority does not refuse a client-sent teleport across a teleport bar.
  No shipped pack uses bars yet.

### Planning material

- **Wave E plan:** `<s3>\wave-e\wave-e-plan.md` and the 12 `*-design.md` files. The CS slice was added; Opt slices are
  cut.
- **Wave F scout,** in `<s3>\wave-f\`:
  - `debt-ledger.md`: 326 items; its top 15 are authority and correctness debt;
  - `book-readiness.md`: a reconvert of the premium books at HEAD would only cut their gaps 888 → about 860;
  - `wave-f-candidates.md`: the ranked next items.
- **Census at `7118cc35`:** 1,117 real gaps, saved as `<s3>\census-7118cc35.txt`. Lane A's CS has since cut about 70
  "cast: only" notes; re-take the census after integrating.

### Owner questions open

Q130, Q131, Q132–Q145 (wave D) and Q146–Q155 (wave E), each with a "Default until answered", which is what got built.
Also flagged for the owner:
- a Contingency inside an Antimagic Field waits rather than being wasted;
- Sleet Storm's cast carries no `ends` (EQ2);
- `inspirationMonsterRerolls` lets a PC's Heroic Inspiration reroll an NPC's successful save (by design).

### Rules (unchanged)

- No premium book reconverts until the owner says the framework is done; the SRD reconvert in the gate is fine.
- Abstract, data-driven parts.
- Never stage `README.md`, `docs/development/foundry-integration-atlas.md` or `docs/development/foundry-v14.369-reference/`.
- `session-handoff.md` and `autonomous-gap-runs-plan.md` stay local.

## State (2026-11-23, ~02:00): running wide until 05:00, then paused until the weekend

- **Owner, 2026-11-23:** "go as wide as you can ... from 5:00 we are stopping this run until the weekend. make a
  handoff before you stop".
- **Five streams are running.** All four wave E lanes are based on `a937cad3`:
  1. Phase 1b lane A, `wt-lane` on `lane/wave-e-a`: A7–A16 (`wf_a47041e9-c4b`).
  2. Phase 1b lane B, `wt-convert` on `lane/wave-e-b`: B5–B8, B10–B13 (same workflow).
  3. Wide lane C, `wt-left` on `lane/wave-e-c`: B15–B20, the ESC and EEC engine. Script
     `<s3>\wildpath-wave-e-wide.js` `{phase: "wide"}` (`wf_b593cf28-273`).
  4. Wide lane D, new worktree `<old>\wt-e4` on `lane/wave-e-d`, with a `node_modules` junction: B26–B28, B31–B34,
     the UAW, HDS and EGA engine (same workflow).
  5. Live round 11 (`wf_10a293b1-440`, `<s3>\wildpath-live-11.js`): `wt-live` on `lane/live11` = `a937cad3`, packs
     rebuilt, Foundry restarted as task `b6ksje9xa`. It checks the converted SRD wave D documents and the Phase 1a
     parts.
  - Plus the wave F scout (`wf_4dfed5ea-f99`), read-only, writing to `<s3>\wave-f\` (debt ledger, book readiness,
    wave F candidates).
- **A one-shot cron at 04:43** (`6d5b4614`) stops every run, saves patches, stops Foundry, deletes the heartbeat
  `0c4ecb1c`, and writes the weekend handoff.
- **Integration later:** lanes C and D were built without Phase 1b. Integrate all four lanes at one checkpoint (A,
  then B, C, D cherry-picked), then gate and review.

## State (2026-11-23, ~00:30): wave E Checkpoint 1 pushed; Phase 1b running

- **Pushed** `a937cad3`: Phase 1a's 12 slices with no merge conflicts, plus one review test (the player-sent forced
  movementKind refusal). 2,569 tests, 0 fail. No content stamp was needed.
- **Deferred to B35**, the plan's Phase 3 lane B: the authority does not yet refuse a teleport across a teleport bar
  (client check only). No shipped pack uses bars.
- **Phase 1b** is running from `<s3>\wildpath-wave-e.js` `{phase: "1b"}`, both lanes based on `a937cad3`:
  - lane A: A7–A16;
  - lane B: B5–B8, B10–B13.
- **Next:**
  1. Checkpoint 2: copy `wildpath-wave-e-cp1.js` to `cp2` and update the context and interaction lens. Avoid
     apostrophes inside single-quoted strings: two parse failures so far.
  2. The wave E script already holds Phases 2–4 (dry-run checked). Run `{phase: "2"}`, then Checkpoint 3,
     `{phase: "3"}`, Checkpoint 4, `{phase: "4"}` (lane A only). Re-create both lanes from the pushed head before each
     phase.

## State (2026-11-22, ~23:30): wave E Phase 1a built; Checkpoint 1 integrating

- **Phase 1a is committed:**
  - lane A `lane/wave-e-a`: CS `7f0028cb`, A1 `43d2055f`, A2 `a57e3fd6`, A3 `fcc30973`, A4 `ad803c8f`, A5 `751e7344`,
    A6 `abb43a94`. CS cut the "cast: only" notes from 70 to 1, with 7 "no cost of its own" by-hand notes.
  - lane B `lane/wave-e-b`: Q `6eba47e1` (Q146–Q155), B1 `61db82dd`, B2 `50e87194`, B3 `65e089f2`, B4 `65feb7ae`.
- **Checkpoint 1:** `<s3>\wildpath-wave-e-cp1.js`, branch `integ/wave-e1` in `wt-lane`. It does not push. After it:
  verify the fast-forward, push, update the vault, re-create both lanes from the pushed head, then run Phase 1b
  (`{phase: "1b"}`).

## State (2026-11-22, ~19:30): wave D done and pushed; wave E Phase 1a running

- **Pushed** `7118cc35`: Phase 3's nine converter reads, the leftovers lane, and the integration fixes. 2,525 tests,
  0 fail.
  - The integration fixes: inline damage in descriptions (44 SRD descriptions), the Tarrasque's Prone limited to Medium
    or smaller, the Ghost's Humanoid limit, the Q126 (b) docs, and two authority tests.
- **Census** at `7118cc35`: 1,117 real gaps, saved as `<s3>\census-7118cc35.txt`. The rise from 1,048 is the honest
  "cast: only X is offered" notes, about 70 SRD documents, added by WI1's review. Wave E slice **CS** (`castSpell`
  keeps every Action) is added to lane A at the head of Phase 1a.
- **Wave E Phase 1a** runs from `<s3>\wildpath-wave-e.js`, args `{phase: "1a"}`:
  - lane A in `wt-lane` on `lane/wave-e-a`: CS, A1–A6;
  - lane B in `wt-convert` on `lane/wave-e-b`: Q, B1–B4;
  - both are based on `7118cc35`.
- **Then:** Checkpoint 1 (copy `wildpath-wave-d-cp2.js`), then Phase 1b.
- **Open:** live-check the converted SRD wave D documents. Rebuild the packs in `wt-live` first; that needs Foundry
  stopped (task `b3fmhdadv`).

## State (2026-11-22, ~17:30): wave E planned; Phase 3 finishing (resumed after the 15:40 reset)

- **Wave E plan:** `<s3>\wave-e\wave-e-plan.md`, read it first.
  - 12 designs in `<s3>\wave-e\*-design.md` (ignore the older `design-*.md` drafts).
  - Census at `9b44e8c7`: 1,048 real gaps (`census.md`, `gaps.json`). The estimated SRD fall from wave E is 152 → about
    95–105.
  - Owner questions Q146–Q155 are reserved; lane B records them in its first slice, "Q".
- **Wave E script:** `<s3>\wildpath-wave-e.js`, args `{phase: "1a"|"1b", lane?, skip?}`.
  - Phase 1a: lane A runs A1–A6, lane B runs Q and B1–B4.
  - Phase 1b: lane A runs A7–A16, lane B runs B5–B8 and B10–B13.
  - The Opt slices (B9, B14, B21, B25, B29, A18–A21) are not built.
  - Phases 2–4 (the C converter slices, ESC, EEC, IL, UAW, HDS, EGA) are still to be added to the script's
    S/PHASES tables, from plan sections 4 and 5.
  - Lanes: A in `wt-lane` on `lane/wave-e-a`, B in `wt-convert` on `lane/wave-e-b`. Create both from the pushed head
    after Phase 3 is integrated.
- Phase 3 (`wf_e7b33185-a8e`) was resumed; it is at MJ1's review, with MI1 and CO1 still to build. Leftovers-14 is
  done in `wt-convert`. Integrate both (cp-script pattern), then push.
- Checkpoints between wave E phases: copy `<s3>\wildpath-wave-d-cp2.js` and update its context, lane commit lists and
  interaction lens.

## State (2026-11-22, ~14:30): Phase 3 at SI1; wave E planning (read-only)

- **Owner, 2026-11-22:** "continue until there is no more usage or we hit the weekly reset".
- **Wave E planning** is workflow `wf_118cae4e-313`, read-only, in `wt-left` on `design/wave-e` = `9b44e8c7`. Its
  steps:
  1. a census, written to `<s3>\wave-e\census.md` and `gaps.json`;
  2. mechanic clusters per bucket;
  3. 8–12 picked clusters, each designed then critiqued, written to `<s3>\wave-e\<key>-design.md`;
  4. `<s3>\wave-e\wave-e-plan.md`: two lanes, with one owner for the converter file.
- **Next:**
  1. Integrate Phase 3 and leftovers-14, then push.
  2. Build wave E from its plan, as the same build, review and fix lanes.
  3. Live-check the converted SRD wave D documents.

## State (2026-11-22, ~11:30): live recheck all PASS; wave D Phase 3 running

- **Live recheck** `wf_e948429b-490`: all 8 fixes PASS at `9b44e8c7`. Screenshots are in `<s3>\qa10b\`.
- **Phase 3 is under Q132's default:** the framework has landed and been live-checked, so the SRD converter reads ship
  now. The premium books are still untouched, per the owner's 2026-11-21 hold.
- **Workflow** `wf_e7b33185-a8e`, script `<s3>\wildpath-wave-d3.js`:
  - lane A in `wt-lane` on `lane/wave-d3`, one after another: EQ1, EQ2, EQ3, WI1, AM1, SI1, MJ1, MI1, CO1. Each slice
    reconverts the SRD and reviews the pack diff.
  - lane B in `wt-convert` on `lane/leftovers-14`, engine only:
    - leftovers: the "level 0" sheet tooltip for a stored cantrip, a custom effect's missing card chip, and a test for
      Portent's Search-card guard;
    - rolloutcomes: Q126 (b) `save.rollOutcomes`.
  - Both lanes start from `9b44e8c7`.
- **Then:**
  1. Integrate: cherry-pick B onto A (B touches no converter file), stamp, cross-lane review (cp script pattern), push.
  2. Run the gap census.
  3. Live-check the converted SRD Earthquake, Wall of Ice, Antimagic Field, Simulacrum, Magic Jar, the Mirror and
     Contingency from the compendium (rebuild the packs in `wt-live`, which needs Foundry stopped, then restart it).

## State (2026-11-22, ~11:00): fix lane 13 pushed; live recheck running

- **Pushed** `9b44e8c7`: fix lane 13, four items:
  - release `004d8f0c`: the effect row stays on one line, the release prompt names the spell and level, and a
    declined configuration posts no card;
  - plane `9ffb334f`: an area leaves out a creature on another plane than its caster;
  - canvas `c63b13d8`: a section image, distinct opening colours, and the chat buttons get the theme tokens;
  - cards `9b44e8c7`: target names wrap, and the "or" reason reads correctly.
  - 2,509 tests, 0 fail; the SRD reconvert changed nothing.
- `wt-live` is at `9b44e8c7` (code built; the packs are unchanged since `fc0a5f42`). Foundry keeps running (task
  `b3fmhdadv`).
- **Live recheck** `wf_e948429b-490` (`live:10b`) is running.
- **Then:** any recheck FAILs go to a small fix; then Phase 3 if Q132 is answered, else the census buckets (passive,
  utility, ...) as abstract parts.

## State (2026-11-22, ~10:00): live round 10 done; fix lane 13 running

- **Live round 10** (`wf_1e6cdd7d-03e`, journal saved as `<s3>\live10-journal.jsonl`): every mechanical check of the
  seven wave D features and the wave B/C spot checks PASSED.
  - The 11 FAILs are in `<s3>\live10-fails.json`; screenshots are in the main checkout's `.playwright-mcp\qa10-*.png`.
  - The FAILs are UI, except two: Mirror 1b (a prisoner's empty "Choose targets" prompt) and a "Not now" release that
    posts a card.
- **Fix lane 13** is `wf_dbcdd95a-fbb`, script `<s3>\wildpath-live-fixes-13.js`, in `wt-lane` on
  `lane/live-fixes-13` from `fc0a5f42`. Its items: release, plane, canvas, cards.
- **After it:** gate, push, vault. Then recheck the UI fixes live (Foundry is still running, task `b3fmhdadv`; rebuild
  `wt-live` first, which needs Foundry stopped for packs, though code-only changes need just `npm run build` and a
  browser reload). Then Phase 3 once Q132 is answered, else the census buckets.

## State (2026-11-22, ~08:00): wave D Phase 2 pushed; live round 10 running

- **Pushed** `fc0a5f42`: 23 slices plus the Checkpoint 2 fixes `fc0a5f42`. 2,508 tests, 0 fail.
  - One deviation from the plan, recorded in action-definitions.md: a Contingency inside an Antimagic Field waits,
    unsuppressed only once its creature leaves, rather than being wasted. Report it to the owner as a rules call.
- **Foundry:** the old headless server (pid 43920, from 2026-11-20) was stopped. `wt-live` is now on `lane/live10` =
  `fc0a5f42`, with code and packs built. The server was restarted headless as this session's background task
  `b3fmhdadv`; stop it with TaskStop.
- **Live round 10** runs from `<s3>\wildpath-live-10.js`, one agent at a time: contingency, mirror, simulacrum,
  antimagic, magicjar, wallofice, earthquake, then the wave B/C checks. Its fixtures are world-only and named "QA10".
- **After it:** triage the FAILs into a fix lane (the `wildpath-lane-live-fixes-12.js` pattern, in `wt-lane` from
  origin), then gate, review and push. Then Phase 3, once Q132 is answered, or the census buckets.

## State (2026-11-22, ~07:00): Phase 2 built; Checkpoint 2 integrating

- **All 23 Phase 2 slices are committed:** lane A A10–A19 (10 commits on `lane/wave-d-a`), lane B B6–B18 (13 on
  `lane/wave-d-b`). Two more 5-hour cuts were resumed in-session. `<s3>\b9-partial.patch` is obsolete: B9 was rebuilt
  and committed.
- **Checkpoint 2** is script `<s3>\wildpath-wave-d-cp2.js`, branch `integ/wave-d2` in `wt-lane`. It does not push:
  verify the fast-forward, push, then update the vault.
- **Then:**
  - a two-browser fixture check per feature (plan section 4; fixtures in the local world only, never committed);
  - Phase 3 waits on Q132.
  - Meanwhile, leftovers: the census buckets, or a live round 10 on waves A–D.

## State (2026-11-22, later): Phase 2 resumed

- The owner spent a reset ("you can absolutely go on"). `wf_3c84b603-920` has been resumed in-session as task
  `wg40myrx9`. After it finishes: Checkpoint 2 (a copy of the cp1 script), push, vault.

## State (2026-11-22, 00:45): WEEKLY LIMIT hit mid Phase 2; resets 2026-11-23 05:00

- The weekly limit stopped Phase 2 (`wf_3c84b603-920`) at about 00:30. Until 2026-11-23 05:00 (Europe/Copenhagen)
  no agent or workflow can run. A heartbeat before then does nothing.
- **Committed locally, not pushed:**
  - lane A `lane/wave-d-a` (`wt-lane`): A10 `512441f7`, A11 `c08e2b7b`, A12 `d4fb2e03`;
  - lane B `lane/wave-d-b` (`wt-convert`): B6 `99cba412`, B7 `b5b87dca`, B8 `c363f52d`.
- **A13** (Antimagic `includesAnchor`) is built and **uncommitted in `wt-lane`**; its reviews never ran. Leave the
  diff in place: resuming replays its cached build and runs the reviews and the fix on it.
- **B9** (Simulacrum `copyTarget`) was cut mid-build. Its partial diff is saved as `<s3>\b9-partial.patch` (18 files;
  the list is in `b9-partial-files.txt`). `wt-convert` was cleaned, so the resumed B9 build starts fresh.
- **To continue after the reset, in this session:**
  `Workflow({scriptPath: "<s3>\wildpath-wave-d2.js", resumeFromRunId: "wf_3c84b603-920"})`. It replays A10–A12,
  B6–B8 and A13's build from cache, then runs A13's review, A14–A19 and B9–B18.
- **In a new session**, relaunch with
  `args {skip: ["A10","A11","A12","B6","B7","B8"]}`. A13's diff is still in `wt-lane`, so tell that builder to finish
  and verify it rather than start over.

## State (2026-11-21, late): Checkpoint 1 pushed; wave D Phase 2 running

- **Pushed** `26dd7523`: Phase 1 plus the Checkpoint 1 wiring `fbc17422` plus the review fixes `26dd7523`. 2,385
  tests, 0 fail. No stamp commit was needed: the content did not change.
- **Phase 2** is workflow `wf_3c84b603-920`, script `<s3>\wildpath-wave-d2.js`:
  - lane A `lane/wave-d-a` in `wt-lane`: A10–A19;
  - lane B `lane/wave-d-b` in `wt-convert`: B6–B18;
  - both are based on `26dd7523`.
  - After a limit cut, resume in-session (`resumeFromRunId`); in a new session, relaunch with `skip: [committed ids]`.
- **Then, Checkpoint 2:**
  1. Copy `<s3>\wildpath-wave-d-cp1.js` to a `cp2` version, with the lane commit lists and lenses updated.
  2. Push.
  3. Run a two-browser fixture check per feature (plan section 4), with fixtures in the local world only.
  4. Phase 3 waits on Q132.

## State (2026-11-21, ~21:00): wave D Phase 1 built; Checkpoint 1 integrating

- **Phase 1 is all committed** (resumed once after the 19:10 limit):
  - lane A `lane/wave-d-a`: Q `4c09f95a`, A1 `7645e7dc`, A2 `3c7a0cbd`, A3 `df74fde1`, A4 `11e48140`, A5 `11cae379`,
    A6 `a183145d`, A7 `cd130bc0`, A8 `c307bc09`, A9 `278d7bcb`;
  - lane B `lane/wave-d-b`: B1 `1375f256`, B2 `f2009645`, B3 `9b1c9931`, B4 `66e2def7`, B5 `44932938`.
- **Checkpoint 1** is workflow `wf_2b3b2b31-4b2`, script `<s3>\wildpath-wave-d-cp1.js`, in `wt-lane` on
  `integ/wave-d1`. It merges, then wires `settleDeaths` to `endWithSource`, gates and stamps. A cross-lane review and a
  fixer follow. It does not push: verify the fast-forward, push, then update the vault.
- **Phase 2 is ready:** `<s3>\wildpath-wave-d2.js`, args `{lane?, skip?}`; lane A runs A10–A19, lane B runs B6–B18.
  Before launching, re-create `lane/wave-d-a` (in `wt-lane`) and `lane/wave-d-b` (in `wt-convert`) from the pushed
  Checkpoint 1 head (`git checkout -q -f -B ...`, then `npm run build`).

## State (2026-11-21, ~15:30): wave D Phase 1 building

- **Wave D designs are done:** `<s3>\wave-d\<feature>-design.md` and the synthesis `<s3>\wave-d\wave-d-plan.md` (read
  it first). The plan has:
  - shared parts S1–S10;
  - Phase 1, the shared parts plus existing bugs, in lanes A and B;
  - Checkpoint 1, integration plus wiring B4's area port to A7's `endWithSource`;
  - Phase 2, the feature slices: A10–A19 and B6–B18;
  - Checkpoint 2, integration plus a two-browser fixture check per feature;
  - Phase 3, converter reads and SRD reconverts, one lane, gated on Q132;
  - owner questions Q132–Q145.
- **Phase 1** is workflow `wf_4de66b29-b35`, script `<s3>\wildpath-wave-d1.js`, args `{lane?: "a"|"b", skip?: [ids]}`:
  - lane A in `wt-lane` on `lane/wave-d-a`: Q (records Q132–Q145), then A1–A9;
  - lane B in `wt-convert` on `lane/wave-d-b`: B1–B5;
  - both are based on `d709605e`.
- **Behaviour changes the plan names** (each goes in its commit): A1 (Magic Weapon and Confusion's table now work),
  A2 (a declined Trigger clears its parts), B1 (`REFUSAL.Ethereal` renamed), B3 (an applied Dead kills).
- **Next:** Checkpoint 1: integrate (cherry-pick B onto A), stamp, cross-lane review, push, vault. Then write
  `wildpath-wave-d2.js` for Phase 2 the same way.

## State (2026-11-21, evening): wave C pushed; wave D designing

- **Pushed** `d709605e`: wave C's nine items, the content stamp `1ed35da2`, and the cross-lane fix `d709605e` (Sway Rats
  through `Item#use`; no reroll offers on a Search card). 2,319 tests, 0 fail.
- The 5-hour limit cut both workflows at about 13:40. Both were resumed in-session at 14:18.
- **Wave D design** `wf_c9dd5bd5-961` is still running (read-only, `wt-left`). When it is done, read
  `<s3>\wave-d\wave-d-plan.md` and the seven `*-design.md`.
- **Then:**
  1. Write a wave D build script that runs the plan's slices in two lanes. Base both on `d709605e`: `wt-lane` and
     `wt-convert`, branches `lane/wave-d-x` and `lane/wave-d-y`.
  2. Run the same build, review and fix loop as `<s3>\wildpath-wave-c.js`, with each slice's brief pointing at its
     design file.
- Leftovers noted:
  - a Search card's changed total does not search again;
  - Portent's Search-card guard has no test of its own.

## State (2026-11-21, afternoon): wave C built, integrating; wave D designing

- **Wave C is built**, every item committed with a green gate:
  - lane X `lane/wave-c-x` (`wt-lane`): condinst `20c40c4b`, hide `c08d4fb3`, pools `dbc0933d`, pipes `5b522ea7`;
  - lane Y `lane/wave-c-y` (`wt-convert`): preroll `0254956d` (adds Q131), sheetoffers `adfa4560`, assist `6e6b998a`,
    aimedpush `6b3285d9`, areachoice `0117f54a`.
- **Integration workflow `wf_b522b84c-ae3`** (`wt-lane`, branch `integ/wave-c`): a merge agent cherry-picks lane Y onto
  lane X and gates; three cross-lane reviewers follow, then a fixer. Nothing is pushed by it: after it, verify the
  fast-forward, push, and update the vault.
- **Wave D design workflow `wf_c9dd5bd5-961`** (read-only, `wt-left` on `design/wave-d` = origin `9616912c`):
  - for each of contingency, mirror, simulacrum, antimagic, magicjar, earthquake and wallofice: a design, an
    adversarial critique, then the final design, written to `<s3>\wave-d\<label>-design.md`;
  - then a synthesis of shared parts, build order and two lanes, written to `<s3>\wave-d\wave-d-plan.md`;
  - the packets come from `<s3>\make-wave-d.mjs`.
- **Next:** build wave D from `wave-d-plan.md`, one slice at a time, through reviewed workflows. Both lanes start from
  the pushed wave C head.

## State (2026-11-21, ~11:00): wave B pushed, wave C running

- **Pushed** `9616912c`: wave B's 16 items on top of lanes 11 and 12, the content stamp `b66e6137`, and the
  cross-lane fix `9616912c` (War Caster checks a spell's `requires`; the gate-key test). 2,245 tests, 0 fail.
- **Wave C, lane Y** `wf_57f97448-44b`, in `wt-convert` on `lane/wave-c-y`. Its base is `b66e6137`, so it lacks
  `9616912c`; cherry-pick onto origin to integrate. Items: preroll, sheetoffers, assist, aimedpush, areachoice.
- **Wave C, lane X** `wf_438b097f-70e`, in `wt-lane` on `lane/wave-c-x`, based on `9616912c`. Items: condinst, hide,
  pools, pipes.
- Same script `<s3>\wildpath-wave-c.js`. After a limit cut, relaunch with `{lane, skip: [the committed labels]}`.
  Workflow resume works only within this session.
- **Integrate:**
  1. Cherry-pick both lanes onto origin in `wt-lane` (branch `integ/wave-c`).
  2. Stamp commit.
  3. Cross-lane review: reuse that workflow's script from this session's `workflows\scripts\`.
  4. Push.
  5. Update the vault.
- **Vault updated for wave B** (the Development Log and the hub's Current state).

## State (2026-11-21, ~10:00): wave B built in both lanes, integrating

- Both wave B workflows finished, and every item committed with a green gate:
  - lane X `lane/wave-b-x-done`: sight `d26b5e26`, omen `d7daaecd`, resist `5483cc05`, cast `08f05f0c`, redirect
    `f9f088a6`, swap `52008b40`, oneattack `9fb38618`, obscurity `7d2471a7`;
  - lane Y `lane/wave-b-y` in `wt-convert`: summonturns `9fe3e144`, dispel `151449c9`, replaces `eeb48e36`, wildshape
    `fcf1445d`, keepsactions `be97333e`, warcaster `7022fe83`, enchant `d709637c`, sphere `5f6c4768`.
- **Integration** is in `wt-lane` on branch `integ/wave-b`, on top of origin `733cb914`:
  - lane X is picked and gated green (2,209 tests, 0 fail).
  - Conflicts were merged by hand: sight vs lane 11's `deadCreature`, omen's migration vs lane 12's revision 4,
    redirect's `redirectTokens` (now uses `deadCreature`), and summonturns vs obscurity's bar refresh. Another
    summon's Token now refreshes the bar too: Hide's cover.
  - keepsactions' converter merge keeps `ownCoverIgnored`.
  - An agent is merging warcaster's reaction-provider conflict, picking enchant and sphere, gating, and making the stamp
    commit.
  - Then: a cross-lane review, push, vault.
- **Wave C is ready:**
  - packets in `<s3>\wave-c\*.md`, from `<s3>\make-wave-c.mjs`;
  - script `<s3>\wildpath-wave-c.js`, args `{lane?: "x"|"y", skip?: [labels]}`;
  - lane X in `wt-lane`, branch `lane/wave-c-x`: condinst, hide, pools, pipes;
  - lane Y in `wt-convert`, branch `lane/wave-c-y`: preroll, sheetoffers, assist, aimedpush, areachoice;
  - create both branches from the pushed wave B head before launching.
  - Q17 (release plumbing) is left for the owner: it ends in a merge to `main`.

## State (2026-11-21, later): wave B continuing in two workflows

- **Owner, 2026-11-21:**
  - "wait with rebuilding anything from the books until we are done with building the framework ... abstractize as
    much as possible": no premium book reconverts; the SRD reconvert in the gate is fine.
  - "repeat every 5-hour limit reset until we hit the weekly limit": an hourly heartbeat cron, session-only, expires
    2026-11-28. Ultracode is on again.
- **sight** is committed locally in `wt-lane` as `d26b5e26` (`lane/wave-b-x`). It is reviewed and fixed, but not
  pushed.
- **Lane Y** (`wf_f2c34e66-7d3`, `wt-convert`): it first fixes summonturns. The high finding there is that a summon
  with no turn gets no Combatant and so moves freely; Q99(c) says Speed 0. Then it builds dispel, replaces, wildshape,
  keepsactions, warcaster, enchant and sphere.
- **Lane X** (`wf_fe4bbd43-221`, `wt-lane`): omen, resist, cast, redirect, swap, oneattack, obscurity.
- **The script is `<s3>\wildpath-wave-b2.js`, with args `{lane: "x" | "y"}`.** After a limit cut, write a new script
  that skips the committed items. A fixOnly step finishes a built item from `<s3>\waveb-<label>-build.md` and
  `-findings.json`.
- **To integrate:** cherry-pick X's commits onto Y in `wt-convert` (both are based on `079cc9cc`) on top of origin
  (`733cb914`). Then run the gate, have one cross-lane reviewer check the combined result, and push.

## State (2026-11-21): lane 12 pushed; wave B finishing by hand-driven subagents

- **Pushed:** `733cb914`: lane 12 (Sacred Flame ignores Half and Three-Quarters cover through a `cover.ignored` Modifier
  on the Action; migration 5 revision 4 copies it, under Q14's "re-run when packs change") and Q130.
- **The wave B workflow `wf_5c08ba23-4a2` hit the 5-hour limit.** Two items were built; the rest never started.
  - **sight** is uncommitted in `wt-lane`. Its fix step never ran. Its report and findings are in
    `<s3>\waveb-sight-build.md` and `-findings.json`.
  - **summonturns** is uncommitted in `wt-convert`. Only its parts review ran. Its files are
    `<s3>\waveb-summonturns-*`.
  - The journal is copied to `<s3>\waveb-journal.jsonl`.
- **Ultracode is now off**, so new workflows need the owner's explicit opt-in. The same build, review (correctness,
  ponytail, parts) and fix steps now run as single Agent calls.
- **Not yet built from wave B:** omen, resist, cast, redirect, swap, oneattack, obscurity, dispel, replaces, wildshape,
  keepsactions, warcaster, enchant, sphere.
- **Foundry is stopped** (its process ended with the old session).

## State (2026-11-20, evening): lane 11 pushed; wave B and lane 12 building

- **Pushed:** `e612f55a`, which is lane 11 replayed onto wave A, plus a follow-up that pins redirected-attack cover.
  2,176 tests, 0 fail.
  - Lane 11 makes cover a defense bonus (`defenseBonusByTarget`), so the target's AC rises and the roll is unchanged.
  - A cross-lane review traced that change through wave A's redirects and Q37 and found nothing.
- **Lane 12** (`wf_b087f38f-2b5`, `wt-left`, branch `lane/live-fixes-12`): ignoring Half and Three-Quarters cover as
  one reusable part (Sacred Flame, Sharpshooter, Spell Sniper).
  - It sits on top of a local, unpushed commit `1428de6e` that adds owner question **Q130** (the attack total on
    reaction prompts).
  - If wave B adds questions, renumber at integration with `<old>\merge-questions.mjs`.
- **Wave B** is still building (see below). Its lanes branch from `079cc9cc`, so integrate them on top of `e612f55a`
  plus lane 12.

## State (2026-11-20, later): wave A pushed, wave B and lane 11 building

- **Pushed:** `079cc9cc` (wave A, nine items; 2,168 tests, 0 fail). It was integrated in `wt-convert` on
  `integrate/wave-a`.
- **The main checkout is behind:** it sits at `57fdd66c` (wave A's main-lane commits), with line-ending noise plus the
  other session's README and atlas edits. The permission check refuses to discard the noise there, so lanes now run in
  worktrees only.
- **Wave B:** workflow `wf_5c08ba23-4a2`, script `<s3>\wildpath-wave-b.js`, packets `<s3>\wave-b\*.md`.
  - Lane X in `wt-lane` (`lane/wave-b-x`): sight, omen, resist, cast, redirect, swap, oneattack, obscurity.
  - Lane Y in `wt-convert` (`lane/wave-b-y`): summonturns, dispel, replaces, wildshape, keepsactions, warcaster, enchant,
    sphere.
  - To integrate: cherry-pick X onto Y in `wt-convert`, together with lane 11's commits from `wt-left`
    (`lane/live-fixes-11`, based on `12d55ec3`), then run the gate and push.
- **Next:** reconvert the books, then live round 10 on wave A, wave B and lane 11. Then Sacred Flame's cover (reuse
  Q37's `noCover`), then wave C.

## State (2026-11-20): wave A building, live round 9 running

- Third scratchpad: `<s3>` = `C:\Users\cheat\AppData\Local\Temp\claude\8c98d6c8db3c2cff\eac8bb65-bf3e-457d-a589-147d49726709\scratchpad`.
  Wave A packets are in `<s3>\wave-a\*.md`, made by `<s3>\make-wave-a.mjs` from the reconcile JSON.
- Books reconverted at `12d55ec3`; census **1,065** (`<old>\census-run13.txt`). `wt-live` is at `12d55ec3` (branch
  `lane/live9`, now with a `node_modules` junction) with its packs built; Foundry is running from it.
- Wave A, workflow `wf_e6f96b69-c1d`, in two lanes. Each item commits locally; nothing is pushed yet:
  - main checkout: q37, offers (Q36, Q22), riders (Q51, Q48), raydamage (Q21), norepeat (Q25);
  - `wt-lane`, branch `lane/wave-a-convert`: convert (Q53, Q66, Q65, Q46, Q30-2014, Q18.1), fury (Q52), targeting (Q41,
    Q45), effects (Q68, Q76, Q38).
  - To integrate: cherry-pick `wt-lane`'s commits onto main, then run the gate and push.
- Live round 9 (`wf_0b48c567-2f3`) is done; its journal is saved as `<s3>\live9-journal.jsonl`.
  - All of lane 10 passes, and run 13's mechanics pass.
  - Its failures go to lane 11 (`wf_be5bc2fb-eaf`, `wt-left`, branch `lane/live-fixes-11`):
    - the "Healing: floor" preview;
    - the constant extra damage missing from the card;
    - a save activity's `@mod` (the Vampire Bite's 1d4 instead of 1d4+4) and the Javelin's reach;
    - a dead creature saving in an area;
    - the Inspiration prompt's total disagreeing with the card on cover.
  - Left for after wave A:
    - Sacred Flame ignoring cover: reuse Q37's `ignoreCover`.
    - Reaction prompts on `attack.hit` and foe offers show no roll total. This touches roll visibility, so it is a
      possible owner question.
- `wt-lane` holds six stale untracked `.mjs` files from 14 Nov in `module/adapters/`. They are harmless; delete them
  when convenient.

## State (2026-11-16, evening): run 13 and lane 10 are done and pushed

- **Pushed:** `origin/milestone/action-runtime-live-proof` = `12d55ec3` (2,143 pass, 0 fail, typecheck clean).
  - Run 13: passive `db64b9b1`, utility `6c4fd3cd`, enchant `0a5b6a7c` + review `7f24b393` (d20-gated extra damage,
    `natural`; Q43a free bindings).
  - Lane 10 (cherry-picked from `wt-lane`): thrown `54098fed`, prompt copy `c0dd663c`, card rows `3b650398` (a
    player's GM-only card shows only what that player may see), small fixes `e1c20a70` (bar follows Token light,
    text-read pool recovery, legacy `uses.per` reader shared); stamp `12d55ec3`.
  - Not done: books reconvert, census, live round 9. Another lit Token's *move* still does not refresh the bar
    (shortcut comment). `wt-convert` now has a `node_modules` junction to main's.
  - Lesson: a background workflow with an empty output file and an old last-agent timestamp may still be running;
    check its journal for a `started` without a `result` before treating it as dead. Two runs raced in `wt-lane`
    and main today; the fixers converged, but stop the old run first next time.

## State (2026-11-16, afternoon; superseded above)

- **Pushed:** `origin/milestone/action-runtime-live-proof` = `a8b629ca`.
  - `f3b3f59a`: the owner's answers to Q17–Q76, the "Caster-granted actions" rule, and five scope decisions:
    - every acting summon rolls its own initiative, except a controlled mount;
    - the Q72 pre-roll stage is approved;
    - "neutral until attacked" is decided (either side attacks; lasts the combat; a record on the Combat);
    - Q18's large features follow the deltas.
  - `a8b629ca`: the follow-ups Q77–Q129. Q75 gains a correction note: the clause is the Robe of Scintillating
    Colors'.
  - No code has changed since `dac46d0f` (2,109 tests, clean typecheck there).
- **The reconcile:** workflow `wf_e7c65784-1c9` compared every answer with the code. Its output is
  `<old>\split\reconcile-2026-11-16.json`: per group, `recon.items` with file:line evidence, `design.corrections` and
  `design.batches`. Waves A–D in the plan file come from it.
- **Building now:**
  - Run 13b (`wf_3a36bbea-9f7`) is in the main checkout. It is build-only, reusing the three packets in
    `<old>\split\batch13-*.md`, each now ending in an "Owner-answer amendments" section (the originals are `*.pre-amend`).
    The packets' questions are already recorded:
    - passive Q-A..Q-D as Q77–Q80;
    - utility Q77–Q79 as Q81–Q83;
    - enchant Q-E1..E3 as Q84–Q86.
  - Lane 10b (`wf_0a07d812-814`) is in `<old>\wt-lane`, on branch `lane/live-fixes-10`, fast-forwarded to `a8b629ca`,
    with the answers folded into each brief. The dead thrown build is kept as `git stash` "lane10 dead build:thrown
    half-built" in `wt-lane`, for reference only.
- **Worktrees:** `wt-convert` is clean at `a8b629ca` on `convert/base`. LICENSE and fonts were restored; nothing
  deleted them again this session. `wt-live` is at `dac46d0f`. Foundry is not running.
- **Census:** still run 12's 1,084 (`<old>\census-run12.txt`).
- **Never touch:** `README.md`, `docs/development/foundry-integration-atlas.md` and
  `docs/development/foundry-v14.369-reference/` belong to another session.

## Next, in order

1. Run 13 and lane 10 are integrated and pushed (`12d55ec3`). Still to do for them: reconvert the books, save
   `census-run13.txt`, rebuild the packs in `wt-live`, restart Foundry and run live round 9.
2. Build wave A, then B, C and D (see the plan file). Each batch starts from its reconcile design **and** its
   corrections.
3. Update the vault after each push.

**Workflow resume works only within the session that started the run.** A new session cannot replay an old run's
cached agents. Write a build-only script that reuses on-disk packets instead, as `make-13b.mjs` does.

## Recipes

- **Worktrees** (each has a `node_modules` junction and CRLF `.mjs` files, so run `npm run build` before `npm test`, or `mts-sync` fails on line endings):
  - `<old>\wt-lane`: fix lanes;
  - `<old>\wt-convert`: integration and book conversion;
  - `<old>\wt-live`: served by Foundry;
  - `<old>\wt-left`: spare, idle at `lane/live-fixes-8` `307fea38`.
  - **`wt-convert` shows `LICENSE` and 7 `fonts/*.woff2` files deleted in its working tree.** The cause is unknown; it was noticed 2026-11-16. Restore them with `git checkout -- LICENSE fonts` before using it, and find out what deletes them if it happens again.
  - Before any `git checkout -f`, check that `git diff --ignore-cr-at-eol --stat` is empty.
- **Workflow scripts:** `C:\Users\cheat\.claude\projects\c--Users-cheat-Documents-GitHub-WildPath\391278a1-5143-473b-bbae-8a2d25d2b890\workflows\scripts\`.
  - Gap runs: `wildpath-gap-run-N.js`, generated by `<old>\make-runN.mjs` from the previous run's script by swapping the census file and figures, Q ranges, parts list, packet prefix and ITEMS.
  - Fix lanes: `wildpath-lane-live-fixes-N.js`, generated by `make-laneN.mjs` from lane 6's shared header (lines 6–107, branch renamed) plus a `laneN-body.js` of `buildReviewFix(...)` items.
  - Live checks: `wildpath-live-checks-8.js`, made from round 7's by swapping in `liveN-groups.js`.
  - Writing JS with backticks through a bash heredoc breaks; use the Write tool.
- **Integrating a run or lane:**
  1. In `wt-convert`: `git checkout -q -f -B lane/<name> origin/milestone/action-runtime-live-proof`, then cherry-pick the commits one at a time.
  2. Resolve conflicts:
     - `system.json` contentStamp: take theirs, then reconvert the SRD.
     - `questions-for-owner.md` numbering: `<old>\merge-questions.mjs`.
     - Code: a node script per merge, like `merge-run12.mjs`, which normalizes CRLF. Keep both sides' intent, then have one adversarial agent review the merged hunk.
  3. Run the gate (below) and push. Then, in main, restore the files that differ only in line endings and run `git reset -q --keep origin/...`.
- **Gate:**
  1. `npm run build`
  2. the SRD reconvert: `node scripts/content/convert-dnd5e-srd.mjs "C:/Users/cheat/AppData/Local/Temp/claude/c--Users-cheat-Documents-GitHub-WildPath/31f93548-8f8d-4570-bee7-4c9488fe703d/scratchpad/dnd5e-json"`. `git diff --ignore-cr-at-eol --stat` must be empty, or amend the stamp.
  3. `npm run typecheck`
  4. `npm test`, which must end with `# fail 0`
  5. `git -c core.safecrlf=false diff --check origin/...HEAD`
  6. `git diff origin/...HEAD | LC_ALL=C grep -c $'\x08'`, which must print 0
  7. an identifier-check scan of added `module/` lines
- **Books** (only with Foundry stopped; `--srd` is required):
  - `node scripts/content/convert-dnd5e-module.mjs <dnd-players-handbook|dnd-dungeon-masters-guide|dnd-monster-manual|dnd-tashas-cauldron> --srd "<that dnd5e-json path>"`;
  - then `node scripts/content/gap-census.mjs > <old>\census-runN.txt`;
  - the per-source sums come from an awk over the "### Real gaps" table.
- **Foundry:**
  - Start it in the background with the sandbox disabled: `cd "C:/Program Files/Foundry Virtual Tabletop/resources/app" && "C:/Users/cheat/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/bin/node.exe" main.mjs --dataPath="C:/Users/cheat/AppData/Local/FoundryVTT" --world=pathing-wild --noupnp`.
  - `npm run build:packs` (in `wt-live`) needs Foundry stopped.
  - Two Playwright browsers (`mcp__foundry-gm__*` for the Gamemaster, `mcp__foundry-player__*` for Player1) drive the live checks.
  - Test casters need WildPath ability keys (`wits`, `intellect`, `presence`, `might`, `agility`), never dnd5e's `wis`, `int` or `cha`.
- **Cron:** the 5-hourly prompt was a session-only CronCreate job from 2026-11-07. Such jobs expire after 7 days, so it has probably lapsed. Check with CronList, and recreate it only if the owner wants it.
- **Stashes:** two old ones (`lane4 scenes builder partial`, `run5 others builder partial`) are stale. Inspect them before dropping.

## Standing rules (from memory and AGENTS.md)

- Commit and push validated work without asking.
- Never commit premium book content, and never copy its text.
- No identifier checks in engine code: build reusable, data-driven parts.
- Additive, defaulted fields only; migrations or format changes need the owner.
- User-visible strings go in `lang/en.json`.
- Record new rules choices as owner questions.
- Update the vault after each push: the Development Log, Current state, and this file or the plan.
