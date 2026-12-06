# Autonomous gap runs: plan

Checked 2026-11-13. Covers the owner's standing request of 2026-11-07: "get as far as you can implementing the gaps; use ponytail and impeccable to ensure quality; quality progress over quantity", later widened to "use it all" (run batches back to back until the usage limit or the project is finished).

## Where things stand

- **Pushed:** `origin/milestone/action-runtime-live-proof` is at `b086b0f6`. It holds batches 1–5, three side lanes (engine fixes, hunt fixes, live fixes 1 and 2) and owner questions Q19 and Q20.
- **Local main checkout:** 3 commits ahead of origin and 9 behind. These are the run 6 commits, not yet rebased or pushed:
  - `39d5b3d4`: upcast growth read from dnd5e's scaling modes (Magic Missile and about 15 SRD spells).
  - `a4d84cbe`: several attack-roll beams or rays at one target (Scorching Ray, Eldritch Blast).
  - `354e1d76`: a repeated save whose failure deals damage (`repeatDamage`), and "Disadvantage on ability checks / attack rolls".
- **Uncommitted in the main checkout:** run 6 cluster B, "immune for a time after a successful save", as a reusable Unaffected effect. It is built and reviewed, but its fix step never finished because the session ended. Its files are the automation dispatcher, the converter, 19 SRD creature/item sources, two test files and `rule-elements.md`.
- **Not ours. Never stage, edit, stash or revert these:**
  - `README.md` and `docs/development/foundry-integration-atlas.md`, changed;
  - `docs/development/foundry-v14.369-reference/`, untracked.

  All three appeared on 2026-11-10 from another session.
- **Census:** 1,330 real gaps after books were reconverted at `7f8ea249`. The run 6 analyst counted 1,339 on a tree with local changes. The earlier trend was 1,643 → 1,383 → 1,348 → 1,327 → 1,344 → 1,330. The rise at 1,344 came from new honest notes, not regressions.
- **Tests at last push:** 1,901 tests, 1,899 pass, 0 fail, 2 skipped. Typecheck clean.

**Update 2026-11-16:** the owner answered Q17–Q76 and set the caster-granted actions rule. Both are committed (`f3b3f59a`), with the follow-ups Q77–Q129 (`a8b629ca`). The reconcile turned the answers into waves A–D (below). Run 13 (rerun as build-only `wf_3a36bbea-9f7` from its amended packets) and lane 10 (`wf_0a07d812-814`, `wt-lane`) are building.

**Update 2026-11-14 late night:** lane 9 (live round 7's findings) and run 12 (turn-start Triggers on bound or chosen creatures, foe-side test offers, save failures in 2014 wording) are pushed as `dac46d0f`. There are 2,109 tests, the census is 1,084 and the owner questions run to Q76. Live round 8 and run 13 (next passive and utility clusters, enchant activities) are running.

**Update 2026-11-14 night:** lanes 7 and 8 (the live round 6 failures) and run 11 (passive hit riders, common actions from utility text, Advantage/Disadvantage words) are pushed as `008520de`. There are 2,091 tests, the census is 1,099 and the owner questions run to Q66. Live round 7 and run 12 are running.

**Update 2026-11-14 evening:** lane 6 (the five run 9 live-check findings) is pushed as `0af27204`, and run 10 as `7e8c9d66`. Run 10 covers Telekinesis and Reel, base-item magic templates, and reactions that change an attack. There are 2,067 tests, the census is 1,121, and the owner questions run to Q51. The books are reconverted and the packs rebuilt. Live round 6 and run 11 (the next passive, utility and effect-marker clusters) are running. Still queued: Spike Growth's siblings, and the items waiting on Q32 and Q37.

**Update 2026-11-14 later:** live round 4's three failures are fixed and pushed (`eec29933`) and pass a live recheck: per-Token identity, entering Difficult Terrain areas, and recharge costs. Run 9 is pushed as `f3231110`: Eye Rays `useAction`, per-trigger `once: "turn"` with the turn-end key, spell summons that carry areas, and failed-d20 offers. The census is 1,136 and the owner questions run to Q37. The Spike Growth lane (a distance-moved area event) is building in `wt-lane`, and the live check of run 9 is running. Still queued: Telekinesis, Reel, Spike Growth's siblings, and the summon Bonus Action question (Q32), whose creatures give a free Bonus Action meanwhile.

**Update 2026-11-14:** run 8 is pushed as `b685afc3`, cherry-picked onto the leftovers lane, with 2,003 tests and 0 failures. It holds census truth, succeed instead, turn boundaries and hazards, the HP drain and `action.completed`. Owner questions Q22–Q24 are new. `wt-live` is at `b685afc3` with its packs built, ready for live round 4. Still queued: Eye Rays and Wand of Wonder, Telekinesis, Reel, summoned spell creatures, and the per-trigger once-per-turn record (several repeats where one answers entering).

**Update 2026-11-13 22:30:** runs 6 and 7 and the live round 3 fixes are pushed as `aad1c9f6`, and the census is 1,309. Live round 3 and its recheck pass. The bucket split is done; its verified designs drive run 8 (`wf_3fc1b9e3-cb8`): census truth, succeed instead, turn boundaries and hazards, HP drain, `action.completed`. The leftovers lane is building in `wt-left`. Q21 (Prismatic Spray's double colour) is new. Still queued: Eye Rays and Wand of Wonder (an option using another Action), Telekinesis, Reel, summoned spell creatures.

**Update 2026-11-13 19:30:** steps 1–3 below are done. Run 6 is pushed as `c24a8b5c`, which also fixes a ray-critical defect found in the merge. The books are reconverted, and the census is 1,340. Run 7 (`wf_cab98608-729`) is building four items: the array-write race, the census's 2014 classification, random options, and one analysed cluster.

## Next steps, in order

1. **Finish run 6.** Resume workflow `wf_5a39d36b-55e` (script `wildpath-gap-run-6.js`). Its cached agents replay, and only cluster B's fix step runs. The fix agent stages only cluster B's files.
2. **Integrate.**
   1. Rebase the four run 6 commits onto `origin`. `system.json`'s `contentStamp` will conflict: take either side, reconvert the SRD, then amend.
   2. Run `npm run build`, because the checkout gets CRLF `.mjs` files after a rebase. Then run `npm test`, `npm run typecheck`, `git diff --check`, a `\x08` scan and an identifier-check scan.
   3. Push.
3. **Rebuild content.** Stop Foundry. Point `Data/systems/wildpath` back at the repo. Reconvert the four books from the clean worktree `wt-convert` at the pushed HEAD, with `convert-dnd5e-module.mjs <book> --srd "<extracted dnd5e JSON folder>"`. `--srd` needs its path: without it, about 110 summons lose their SRD creatures and the census jumps by 300. Run `npm run build:packs`. Save the full census table, `gap-census.mjs` > `census-runN.txt`, and diff it against the last run's.
4. **Live checks, round 3** (two browsers, Foundry served from a worktree at the pushed HEAD). Items not yet seen live:
   - the hunt fixes: Scenes per creature, level-up base scores, the Inspiration spend order, per-target criticals, the concentration DC cap, sheet availability;
   - the live-fixes-2 items: the Potion of Speed extra action, typed dice on cards, the concentration label;
   - run 6: upcast scaling, beams at one target, `repeatDamage`, immunity after a save.

   Feed failures into a fix lane; don't fix inside the check.
5. **Update the vault.** Update the Development Log, Current state, and Content Conversion and Live Testing notes if anything new was learned.

## Gap batches queued: the owner's answers, in waves (reconciled 2026-11-16)

A read-only reconcile (workflow `wf_e7c65784-1c9`: an Explore reader and a Plan skeptic for each answer group) compared
every answer with the code at `dac46d0f`. Its designs, file:line evidence and skeptic corrections are in
`<old scratchpad>\split\reconcile-2026-11-16.json`, one entry per group: `recon.items`, then `design.corrections`
and `design.batches`. **A builder starts from its batch's design and follows the corrections.**

- **No work needed (pin in tests only):** Q1–Q7, Q9–Q16, Q23, Q26, Q28, Q29, Q39, Q40, Q50, Q54, Q55, Q57, Q60, Q67,
  Q70, Q73.
- **Follow-up questions:** Q77–Q129, each with the default its batch builds.
- **Order:** wave A, then B, C and D. Run up to three batches at once, in main, `wt-lane` and `wt-left`. The runtime
  and the converter are shared hot spots: integrate one batch at a time.

**Wave A: small deltas (each S unless marked)**
- **Q37:** a `noCover` flag from lasting-area triggers **and** aura Triggers (dispatcher); a creature's own Total
  Cover status still counts.
- **Test offers:** Q36 `nonhostile`; Q22 `unlessStatus` (Unconscious).
- **Attack riders:** Q51 rider `forgoRollMode`; Q48 a redirect keeps a natural 20.
- **Targeting and choices:** Q41 `targeting.maxSize`; Q45 `optionsFrom.magical: false`.
- **Effects and Triggers:** Q68 `ends.statuses`; Q76 `around.notSummoner` (Festering Aura, both books).
- **Q38:** Telekinesis's repeat on later turns (`startedThisTurn`).
- **Converter reads:**
  - Q53: Rend Mind's Long Rest recovery and both uses on one hit;
  - Q66: Watcher's Will copies to its user;
  - Q65: Sap or Maneuver, with no row keyed on "greatsword";
  - Q52 (M): automatic first-hit Divine Fury;
  - Q46: the 2014 Warding Flare shape;
  - Q30: 2014 deterministic beast counts;
  - Q18.1: Ice Knife for the silver dragons.
- **Q25 (M):** `draw.noRepeat: "turn"`.
- **Q21 (M):** a repeated ray rolls its own damage.

**Wave B: medium shared parts**
- **Sight and eligibility:** one `tokenSees` part.
  - Q75: `targeting.eligible` (Dreadful Glare, Robe of Scintillating Colors).
  - Q74: the 2014 area filter (Vrock: can hear, not a demon).
  - Q71: sight on both offer sides.
  - Q30-2024: `seenByCaster`.
- **Q69:** Cosmic Omen `sideStatus` with a Long Rest omen draw.
- **Q20:** Resistance, then Vulnerability, per damage type within a hit.
- **Q24:** an `action.cast` event that also fires on a counter, with the cancelled-cast riders.
- **Redirects:**
  - Q47: recipient filters (size, creature type, sight); an empty list spends nothing and offers nothing.
  - The neutral-hostile record on the Combat (owner decision of 2026-11-16).
  - Q49: a `swapTokens` part for Redirect Attack, Bait and Switch and Transposition.
- **Enchantments:** Q43 the binding needs attunement, and Actions riding a template need its binding; Q44 rarity
  fixes the tier.
- **Summons:**
  - Every acting summon rolls its own initiative; a controlled mount does not (owner decision of 2026-11-16).
  - Summoner-paid Actions appear on the caster's bar.
  - Q31: Dispel Magic ends a carried area's spell.
  - Q33: the 2024 pack's free move; Flaming Sphere's caster-paid move with its ram (L).
- **Other parts:**
  - Q34: the talisman goes to its current wearer (`givenStatus`);
  - Q64: `replacesEarlier`;
  - Q58: a Wild Shape status and Lunar Form;
  - Q27: one attack at a time;
  - Q59: `obscurityAt`;
  - Q62 and Q63: CHOICES_FOR `keepsActions`, then Rage of the Wilds and Fast Hands;
  - Q8: War Caster.

**Wave C: large parts**
- **Q19:** condition instances per source.
- **Q35:** offers on sheet checks and Initiative.
- **Destinations:**
  - Q56: aimed pushes from reaction offers (Gathered Swarm);
  - Q42: `push.thrown` (Kraken's Fling);
  - an area's chosen creatures (Land's Aid, Q105).
- **Q61:** the sidekick's turn-end Assist.
- **Q72:** Restore Balance's pre-roll stage, an architecture the owner approved 2026-11-16.
- **Q18 features:**
  - Q18.2: Hide and Search;
  - Q18.5: rolled-once pools (Helm of Brilliance, Rod of Absorption);
  - Q18.6: the Pipes of the Sewers.
- **Q17:** release plumbing. Merge to `main` only after a full Quench run and a two-browser pass.

**Wave D: Q18's large features, one at a time.** Design each with its Q92 part first: Contingency, Mirror of Life
Trapping, Simulacrum, Antimagic Field, Magic Jar, Earthquake, Wall of Ice's sections.

**Then** the census buckets, largest first: passive 308, utility 214, effect marker 44, enchant 33, silent rules 33,
save conditions 28. The older items are still queued:
- Spike Growth's siblings;
- Hunger of Hadar;
- narrative notes reclassified as informational;
- reviewer leftovers:
  - the Actor's whole-array pool writes;
  - the Potion of Speed's willing target;
  - the preview's raw damage types and the inspector's raw ids;
  - expired Incapacitated documents.

## Waiting on the owner

- **New UI copy awaiting review:** refusal reasons, the share prompt, Metamagic labels, inspector words.

Q1–Q76 have owner decisions in [the decision log](questions-for-owner.md); Q77–Q129 are open follow-ups, each with the default its batch builds.

## How the runs work

- **Lanes:** the main checkout runs one batch at a time. Extra lanes run in their own git worktrees under the session scratchpad: `wt-lane`, `wt-live` and `wt-convert`, each with `node_modules` as a junction to the repo's. Lanes take files the main batch doesn't touch. Rebase each lane onto `origin` and push it as a fast-forward once its own gate is green.
- **Merge pitfalls seen:**
  - `system.json` `contentStamp` conflicts: reconvert the SRD and amend.
  - Two test blocks added at one spot: keep both, and `node --check` before continuing.
  - Never chain a check with `;` before `git add` or `git rebase --continue`.
- **Limits:** the 5-hour limit and the weekly limit both cut workflows mid-step. Resume with `resumeFromRunId`. Stash a dead builder's half-built changes first; a dead fix step can resume on the built tree as it is.
- **Standing rules:**
  - Commit and push validated work without asking.
  - Never commit premium book content.
  - No identifier checks in engine code; every mechanic is a reusable part.
  - Additive defaulted fields only; no migrations without the owner.
  - User-visible strings go in `lang/en.json`.
  - Record rules choices as owner questions rather than guessing.
