# Gap analysis at f4a57619

Local working report. Do not stage or commit it.

Scope: the gap census at the pushed head f4a57619, the two-pass classification of every real gap, the clusters built
from it, and two framework evaluations (converter and engine). Analysis only: nothing was edited, built or reconverted.
No premium book text is quoted. Documents are named and their wording is described.

Note: the local checkout (milestone/action-runtime-live-proof at 57fdd66c5) is 181 commits behind f4a57619. This report
describes f4a57619.

Every total in sections 2, 3 and 8 was recomputed with node scripts from `class-0.json` to `class-10.json`,
`classA-*.json`, `classB-*.json`, `gaps.json` (for each row's source) and the cluster id lists in `clusters.json`. The
scripts are `totals.cjs`, `clrecalc.cjs` and `plan.cjs` in the scratchpad `gap` folder. Pattern counts (section 4) and
framework row counts (section 6) come from the cluster and engine passes. They are noted where used.

---

## 1. Census: f4a57619 against 7118cc35

A census row is one (document, reason) pair. "Real gaps" are rows a player or GM must handle by hand.
"Informational" rows are notes that need no action.

| Section | SRD | PHB | DMG | MM | Tasha's | Total |
|---|---:|---:|---:|---:|---:|---:|
| Real gaps at 7118cc35 | 229 | 269 | 163 | 109 | 347 | 1117 |
| Real gaps at f4a57619 | 152 | 269 | 163 | 109 | 347 | 1040 |
| Change | -77 | 0 | 0 | 0 | 0 | -77 |
| Informational at 7118cc35 | 321 | 232 | 115 | 89 | 155 | 912 |
| Informational at f4a57619 | 313 | 232 | 115 | 89 | 155 | 904 |
| Change | -8 | 0 | 0 | 0 | 0 | -8 |

- Only the SRD moved. The books are frozen, so their notes come from an older converter and did not change.
- The SRD fell by a third (229 to 152). Wave E's plan estimated about 95 to 105 after all C slices. C8 to C13 have not
  landed yet, so the estimate is still open.
- Biggest drops: passive or triggered abilities (-17), utility activities (-9), and the narrowed spell-cast notes
  (Detect Thoughts, Scrying, Control Weather, Wall of Fire, Dispel Evil and Good) that are now read (about -45 together).
- Some notes moved instead of closing. "Area: what else its text says" rose by 15 and "Control Weather (Change
  Conditions)" by 7. These are narrower notes on documents whose main rule is now automated.

## 2. Totals per class

Classes:
- **READ**: every engine part exists; only a converter read is missing.
- **PART**: one engine part is missing, with a second user.
- **FRAMEWORK**: several missing parts that share one design.
- **UNIQUE**: a rule only this document has.
- **BY-DESIGN**: left to the GM on purpose.

Adjudicated result (1040 rows, every census row classed once):

| Class | SRD | PHB | DMG | MM | Tasha's | Total |
|---|---:|---:|---:|---:|---:|---:|
| READ | 52 | 167 | 98 | 69 | 230 | 616 |
| PART | 26 | 51 | 8 | 21 | 51 | 157 |
| FRAMEWORK | 22 | 27 | 36 | 10 | 25 | 120 |
| UNIQUE | 20 | 11 | 11 | 4 | 19 | 65 |
| BY-DESIGN | 32 | 13 | 10 | 5 | 22 | 82 |
| **Total** | **152** | **269** | **163** | **109** | **347** | **1040** |

**closesOnReconvert** (the HEAD converter already reads the row; a book reconvert would close it with no code):

| | SRD | PHB | DMG | MM | Tasha's | Total |
|---|---:|---:|---:|---:|---:|---:|
| closesOnReconvert true | 0 | 51 | 16 | 15 | 19 | 101 |

- All 101 are READ rows. No PART, FRAMEWORK, UNIQUE or BY-DESIGN row closes on reconvert.
- The SRD has 0 by definition: it is always converted at HEAD.
- How they were shown: 76 by reading the text and the HEAD converter, 24 by the code alone, and 1 PHB row whose record
  names a probe. A probe means the HEAD converter was run in memory on the book document. Chunk 3's PHB rows were all
  checked against such a run.
- The converter evaluation counts 102. It also counts one row whose reason says it closes but whose flag is false.
  This report uses the flag: 101.

Open READ rows (need a new converter read): SRD 52, PHB 116, DMG 82, MM 54, Tasha's 211. Total 515.

## 3. Clusters, ranked by score per size

893 rows are clustered (all READ, PART and FRAMEWORK rows). UNIQUE (65) and BY-DESIGN (82) are left out. Every
clustered row sits in exactly one cluster.

- **Score** = 2 x distinct SRD documents + distinct book documents.
- **Open** = the same score without rows that already close on reconvert.
- **Per size** = score / size weight (S = 1 commit = 1, M = 2 or 3 slices = 2.5, L = a lane's phase = 6).
- All 110 cluster scores, open scores and reconvert counts were recomputed from the ids. All match `clusters.md`.
- 80 READ rows that close on reconvert and fit no narrower cluster are held apart (74 book documents). The other 21
  closing rows sit in their pattern's cluster.

### Top 40

| # | Cluster | Size | Score | Open | Per size | Rows | SRD docs | Depends on |
|---|---|---|---:|---:|---:|---:|---:|---|
| 1 | Multiattack wording (pools, alternatives, replacements, "uses") | S | 21 | 19 | 21 | 21 | 0 | - |
| 2 | Converter housekeeping (empty default attack, failure-text allowlist, duplicates) | S | 20 | 20 | 20 | 16 | 4 | - |
| 3 | Item-lifecycle reads (destroy or drop rows, pool.changed, escapeItem, last charge) | S | 18 | 18 | 18 | 15 | 5 | C6b, C9 |
| 4 | Effect-ending reads (healed, source dies or leaves, temporary HP, moves) | S | 18 | 18 | 18 | 16 | 3 | C8 |
| 5 | Holds and escapes (escape DCs, holder statistics) | S | 16 | 15 | 16 | 15 | 3 | - |
| 6 | 2014 save-then-immune emanations (Frightful Presence family) | S | 16 | 16 | 16 | 23 | 1 | - |
| 7 | dnd5e effect-change keys not mapped | S | 16 | 16 | 16 | 18 | 2 | - |
| 8 | Effect rows with Modifiers, RollModes and conditions | M | 39 | 39 | 15.6 | 38 | 3 | - |
| 9 | Class-scale and expression values | S | 15 | 15 | 15 | 16 | 0 | - |
| 10 | Narrative and cost-only uses | S | 14 | 14 | 14 | 14 | 1 | - |
| 11 | Movement, sense and language grants | M | 33 | 33 | 13.2 | 32 | 1 | - |
| 12 | Lasting-area reads (placed areas, springs, clocks, bars, walls) | M | 33 | 32 | 13.2 | 27 | 7 | - |
| 13 | Summoned creature command costs | S | 12 | 7 | 12 | 12 | 0 | - |
| 14 | Summon reads (choice, rolled count, own stat block) | S | 12 | 12 | 12 | 12 | 2 | - |
| 15 | Silent monster traits (Keen Senses, Sure-Footed, weaknesses) | S | 12 | 12 | 12 | 12 | 0 | - |
| 16 | Move-then-attack reads | S | 11 | 11 | 11 | 11 | 0 | - |
| 17 | Aura and around-Trigger reads | M | 26 | 26 | 10.4 | 27 | 1 | - |
| 18 | Use-an-Action-within-an-Action reads | S | 10 | 10 | 10 | 9 | 2 | B29, C10 |
| 19 | Targets that must see (or be seen by) their source | S | 10 | 7 | 10 | 9 | 1 | - |
| 20 | Effects lasting to the start or end of a next turn | S | 10 | 10 | 10 | 10 | 0 | - |
| 21 | Hit Point Dice spend reads | S | 10 | 10 | 10 | 11 | 3 | C11 |
| 22 | Free-cast pools from feats and features | S | 10 | 10 | 10 | 10 | 0 | - |
| 23 | Test offers and roll-mode offers | S | 9 | 9 | 9 | 8 | 1 | - |
| 24 | Hit offers on a named strike | S | 9 | 9 | 9 | 8 | 1 | - |
| 25 | Resource pools and restores | M | 22 | 22 | 8.8 | 23 | 0 | - |
| 26 | Effect duration from an expression or a roll (PART) | S | 8 | 8 | 8 | 5 | 3 | - |
| 27 | Item casts with their own duration or no Concentration | S | 8 | 8 | 8 | 6 | 2 | - |
| 28 | Effect-granted Action reads | S | 8 | 8 | 8 | 7 | 2 | C12 |
| 29 | Hit riders with an inline save, and HP drains | S | 7 | 7 | 7 | 6 | 1 | - |
| 30 | Cast activity spell lookup | S | 7 | 7 | 7 | 10 | 0 | - |
| 31 | Valueless flat AC on hazards, stat-block AC formulas | S | 7 | 7 | 7 | 7 | 0 | - |
| 32 | Named feature effects still by hand (marker only) | S | 7 | 7 | 7 | 7 | 0 | - |
| 33 | Lair Action reads | S | 7 | 7 | 7 | 10 | 0 | - |
| 34 | New predicate facts (round, has acted, moved straight toward, light) | M | 16 | 16 | 6.4 | 16 | 0 | - |
| 35 | Cast and cost options beyond Metamagic | M | 16 | 16 | 6.4 | 15 | 1 | - |
| 36 | Choices and options on features | M | 15 | 15 | 6 | 14 | 1 | - |
| 37 | Summoned spirit auras that spare their summoner | S | 6 | 2 | 6 | 8 | 0 | - |
| 38 | After-a-cast Triggers | S | 6 | 6 | 6 | 6 | 0 | - |
| 39 | Siege weapon loaded and aimed pools | S | 6 | 6 | 6 | 6 | 0 | - |
| 40 | Summon-ended Trigger (creature.dismissed) | S | 5 | 5 | 5 | 5 | 0 | A21 |

Clusters 41 to 110 score 5 or less per size. The SRD-bearing ones among them:
- area destroyed by damage or spells (44, M, 3 SRD docs, needs A18);
- teleport landings (45, M, 2);
- repeated saves with counted outcomes (55, M, 2) and curse drains (66, M, 2);
- compelled behaviour (59, M, 3);
- spell reflection (67, M, 2), objects as targets (71, M, 2);
- granted moves and ally Reactions (68, L, 2);
- item-held spells (86, L, 2);
- area wards for Hallow and Magic Circle (90, M, 2);
- one-SRD parts: wear, area on an attack's target, escape by movement, area pick per creature, condition lock, half on
  a miss, own-emanation damage, area ending on a status, cast tags, mastery riders, multi-area.

### Dependencies

- Not-landed wave E slices gate 9 clusters (75 rows): C8 (16 rows), C9 (16), C11 (11), C10 (9), C12 (7), A21 (5),
  C6b (3), A18 (3), A20 (3), B21 (2), A19 (2), B29 and B14 (1 each).
- Framework 5 (anchors) comes before framework 2's teleport landings, which measure from an anchor.
- Framework 6 (zero HP) shares wave F candidate 4's commit-time re-plan. Candidate 4 landed (3119fea47).
- Framework 2 (granted movement) waits for an owner answer: does a granted move provoke when its text is silent?
  Wave F candidate 12 raised it. It is not yet in questions-for-owner.md (the last entry is Q155).
- The mount model needs an owner decision first. areas.md says there is no mount model.

## 4. Recurring wording patterns

Described in my own words. Counts are distinct documents per source among clustered rows, from the cluster pass. A
document can show several patterns.

| Pattern | SRD | PHB | DMG | MM | Tasha's | Total |
|---|---:|---:|---:|---:|---:|---:|
| A utility activity that spends its cost while the description carries the rule | 6 | 40 | 22 | 5 | 43 | 116 |
| A turn-start aura: a creature starting its turn within N feet is affected | 2 | 15 | 3 | 4 | 22 | 46 |
| An effect lasting to the start or end of a creature's (or its source's) next turn | 1 | 0 | 1 | 7 | 16 | 25 |
| A free cast once per day or per rest, granted by a feat or feature | 1 | 8 | 1 | 0 | 15 | 25 |
| A duration or size from a level, a scale or a roll | 3 | 6 | 1 | 0 | 13 | 23 |
| A Multiattack line with named attacks, an "or" plan, a replaced attack, or another ability used | 0 | 1 | 1 | 9 | 10 | 21 |
| A "when you hit" rider forcing a save after the hit, drains included | 4 | 5 | 1 | 3 | 6 | 19 |
| A hold: restrain or grapple with an escape DC, a holder with its own AC and HP | 4 | 5 | 2 | 3 | 2 | 16 |
| An item casting a spell with a narrowed scope, its own duration, or no Concentration | 3 | 0 | 6 | 0 | 7 | 16 |
| An ally may use its Reaction to move or attack | 2 | 8 | 0 | 5 | 1 | 16 |
| Fixed facts in conditions: first round, has not acted, moved straight toward, dim light | 0 | 4 | 2 | 1 | 9 | 16 |
| A 2014 fear or charm emanation: chosen creatures that see it save, repeat, then 24-hour immunity | 1 | 0 | 0 | 1 | 13 | 15 |
| A summoned spirit's aura sparing its summoner, or acting only on creatures that see it | 1 | 7 | 0 | 1 | 6 | 15 |
| dnd5e effect changes on keys the converter does not map | 2 | 3 | 2 | 1 | 6 | 14 |
| An item casting a spell fixed when made, stored in it, or chosen at use | 2 | 1 | 6 | 0 | 5 | 14 |
| An enchantment, infusion or bond changing another Item's data and Actions | 1 | 1 | 1 | 0 | 10 | 13 |
| A hazard: touching it, a DC by level tier, scraping it off, sinking deeper | 0 | 0 | 12 | 1 | 0 | 13 |
| A summon that acts on its summoner's turn and spends the summoner's Bonus Action | 0 | 6 | 0 | 0 | 6 | 12 |
| A plain monster trait sentence with no activity | 0 | 0 | 0 | 1 | 11 | 12 |
| A repeated save ending after N successes, or a next stage after N failures, or every 24 hours | 4 | 1 | 1 | 6 | 0 | 12 |
| Move up to its Speed (or teleport), then one attack | 0 | 0 | 0 | 10 | 1 | 11 |
| An area destroyed, doused or burned away by a damage type or spell | 3 | 2 | 6 | 0 | 0 | 11 |

What the patterns say:
- The largest pattern (116 documents) is cost-only utilities. Most are book rows needing an ordinary read per
  sub-pattern, not one fix.
- 2014 wording (fear auras, save-after-hit riders, Multiattack alternatives, next-turn durations) is mostly Tasha's and
  MM. The 2024 SRD never shows it, so SRD tests cannot cover it.
- The SRD-heavy patterns are repeated saves, holds, compelled movement, areas acted on, and level-scaled durations.
  These are the ones that also need engine work.

## 5. Converter framework evaluation

Question: should the converter's reads move into a declarative wording table?

**Verdict: no.** Source: framework-converter.md. Its buckets were recounted from `fw/classified.json` and match.

- **Coverage is the same.** A table entry closes about 1.2 gaps. So does a separate read. 191 table-shaped rows share
  155 signatures.
- **A table covers only a subset.** About 17 to 30 of 52 SRD READs (33-58%) and 174 to 280 of 564 book READs
  (31-50%).
- **The rest cannot go in a table.** 168 rows need context: another activity (Multiattack, summons, free casts), dnd5e
  structure (effect changes, consumption, AC calculation), or ordering ("instead", which read wins).
- **The converter is large and tightly connected.** 12,274 lines, 826 regex reads, 649 of them inside 185 functions.
  About 15% are pure text-to-part reads that could move. About 85% depend on structure, other reads, order, or partial
  by-hand notes. The census depends on those partial notes.
- **The risk is high.** A rewrite of about 9,000 lines of reader code. A zero SRD diff does not prove the books
  unchanged, because the SRD never uses the 2014 wording. Proving the books unchanged needs a book reconvert, and the
  books are frozen. A drift could silently reopen some of the 101 closing rows.

Three smaller steps are worth doing:
1. **A fixture helper**: each new read exports its reader. One shared test helper runs positive and negative text
   cases against it. This formalises the C-slice convention without moving any read.
2. **Batch the 36 fix-existing-read rows** (3 SRD, 33 book): narrow regexes, an identifier alias, a `.value` suffix,
   a number guard, a uses capture that stops at the comma, HOLDER_STATS and ESCAPE_TRY wording.
3. **A repeatable SRD zero-diff check**: convert into the worktree and fail on any change to `packs/_source`,
   srd-conversion.md or the contentStamp. Every later converter refactor needs it.

## 6. Engine framework evaluation

Question: which missing engine parts share one design?

Source: framework-engine.md, over the 157 PART and 120 FRAMEWORK rows. A family is recommended only when one design
covers clearly more than its parts built one by one. Row and document counts are from that pass. The family labels in
the class files are finer and agree in direction.

Recommended (149 rows, 26 SRD documents, 111 book documents):

| # | Framework | Rows | SRD docs | Book docs | Size | What it generalises |
|---|---|---:|---:|---:|---|---|
| 1 | Spells held by Items and effects (stored, bound, chosen, swapped) | 21 | 2 | 12 | M-L | `storedCast` becomes a list of spell references with a capacity; pays two storedCast shortcuts |
| 2 | Movement an Action grants (granted moves, ally Reactions, teleport landings) | 22 | 4 | 18 | L | `teleport` and the staged movement entry become one movement grant |
| 3 | Enchantments that give their Item Actions, uses and data | 13 | 1 | 12 | M | `grantedActions` on Item-hosted effects that follow the holder; pays the template-Actions shortcut |
| 4 | Cast options as data | 13 | 1 | 12 | M | metamagic.mts's hard-coded ids and pool become data; removes identifier checks |
| 5 | Anchors and derived target sets | 15 | 1 | 13 | M | one anchor reference for targetChoice, `uses.target`, area origins and teleports; folds in B14 |
| 6 | Zero-HP replacements | 9 | 1 | 8 | M | `zeroHpFor` gains action, kill and form modes, "for another", and a max-HP-zero event |
| 7 | Areas acted on by damage, spells and wind | 12 | 3 | 8 | M-L | wall-only object rules become a persistence key on any lasting area; A18 and A19 for 4 rows |
| 8 | Compulsions: directed movement and forced turns | 12 | 4 | 5 | M | replaces the `DIRECTED_STATUSES` table |
| 9 | Repeated-save lifecycle | 12 | 4 | 8 | M | a tally and schedule on the effect; contagions become data |
| 10 | Related-creature facts (giver, summoner, summon) | 11 | 0 | 10 | M | one context instead of eight lookups |
| 11 | Damage wards: reductions and absorption pools | 9 | 0 | 5 | S-M | the resolver already applies them; only the rule-element feed is missing |

Not recommended as frameworks (build as parts or converter work): magic ammunition (one slice, wave F #13), spell facts
and reflection (two parts, wave F #11), transformation (three unrelated additions), DMG hazard reads (converter),
drawn-result clauses (converter), the mount model (L for 3 documents, needs an owner decision), duration from an
expression (one part, the best single part: 3 SRD documents for S work), turn-history facts, pre-d20 offers,
creature.dismissed (A21), and the Hallow and Magic Circle area wards.

Three frameworks remove bespoke identifier tables (4, 8, 9). That matches the abstract-effects guidance.

## 7. Recommended wave F and G plan

Rules followed:
- **Framework before books.** No premium reconvert until the framework is done. Book-only work is ranked last.
- **SRD first.** SRD rows count double in every score.
- **Engine before converter** within a slice, then the converter read with its SRD reconvert.
- Wave F candidates already landed at f4a57619: 1, 2, 3, 4, 7 and 9. Still open: 5, 6, 8, 10 to 15.

Row and document counts per step were recomputed from the cluster ids (`plan.cjs`). "Book docs" are documents that
will close only on the later book reconvert.

| Step | What | Rows | SRD docs | Book docs | Size |
|---|---|---:|---:|---:|---|
| F0 | Tooling: the SRD zero-diff script and the fixture helper (section 5) | 0 | 0 | 0 | S |
| F1 | Finish wave E: C8, C9 (with C6b), C10 (with B29), C11, C12, A20, A21, B21 | 71 | 16 | 44 | M each lane |
| F2 | Converter fixes: housekeeping, valueless flat AC, condition map, restated keys, effect-change keys, marker names, narrative uses; wave F #10 hygiene; the 36 fix-existing-read rows | 71 | 7 | 55 | S-M |
| F3 | SRD-bearing reads: lasting areas, effect rows, holds, summons, item casts, "(X Only)" casts, save-after-hit, sees-its-source, fear emanations, auras, movement grants, offers, choices; wave F #5 | 229 | 26 | 179 | L (several S passes) |
| F4 | Small SRD engine parts: duration from an expression, half on a miss, condition lock, escape by movement, wear, own-emanation damage, area ending on a status, cast tags, area pick, mastery riders, spell reflection, objects as targets, multi-area, area wards; wave F #6 and #11 | 40 | 18 | 21 | M |
| F5a | Framework 9, repeated saves | 13 | 4 | 8 | M |
| F5b | Framework 8, compulsions | 12 | 4 | 5 | M |
| F5c | Framework 7, areas acted on (lands A18 and A19) | 12 | 3 | 8 | M-L |
| F5d | Framework 5, anchors (folds in B14) | 12 | 1 | 11 | M |
| F5e | Framework 2, granted movement, after the owner's Opportunity Attack answer (wave F #12) | 22 | 4 | 18 | L |
| F5f | Framework 1, held spells (wave F #14) | 21 | 2 | 12 | M-L |
| G1 | Book-weighted frameworks: 4 cast options (with rituals), 3 enchantments, 6 zero HP, 10 related creatures, 11 wards; magic ammunition (wave F #13); transformation; companions; Invoke Duplicity | 70 | 6 | 56 | L |
| G2 | Book reads: Multiattack (wave F #8), class scales, summon costs, monster traits, move-then-attack, next-turn durations, free casts, pools, cast lookup, lair actions, spirit auras, after-cast Triggers, siege pools, retaliation, starting rolls, hazards, drawn clauses; wave F #15 | 187 | 0 | 165 | L |
| G3 | Remaining book parts: predicate facts, healing modifiers, Concentration offers, reaction child follow-ups, divided amounts, pre-d20 offers, minimum natural, singletons; mount model and improvised weapons if the owner wants them | 53 | 1 | 48 | M-L |
| G4 | **Premium reconvert**, only with the owner's approval once G1 to G3 are done | - | - | - | S per book |

Order notes:
- F0 comes first because F2 and F3 each need the zero-diff proof and the fixture helper.
- F1 is planned work with designs and negative fixtures already written.
- F5d (anchors) goes before F5e (granted movement), whose teleport landing reads the anchor.
- F5a and F5b come first among the frameworks: 4 SRD documents each, M size, and each deletes a bespoke table.
- Steps F1 to F5 hold 503 rows, 85 SRD document slots and 361 book document slots. A document can appear in more
  than one step.
- 147 rows stay outside the plan on purpose: 82 BY-DESIGN and 65 UNIQUE.

What a premium reconvert would close:
- **Today:** 101 rows (PHB 51, DMG 16, MM 15, Tasha's 19). No code is needed for them. The books stay frozen, so they
  stay open until G4.
- **At G4, if F1 to G3 land:** the 101 rows, plus every book row in a cluster whose read or part has landed by then.
  The open book READ rows alone are 463 (PHB 116, DMG 82, MM 54, Tasha's 211). The book PART and FRAMEWORK rows add
  229 (PHB 78, DMG 44, MM 31, Tasha's 76). Each closes only when its read lands and is proven by the reconvert diff.
- **Never by a reconvert:** book UNIQUE (45) and BY-DESIGN (50) rows.
- **Before G4:** check that F2 and F3 did not drift any of the 101 rows. Use the fixture helper and a scratch book
  conversion, compared before and after. Writing that scratch conversion into the modules is the reconvert itself and
  needs the owner's approval.

## 8. Method and the two-pass agreement

Method:
- The census rows (`gaps.json`, 1040 rows) were split into 11 chunks.
- **Pass A** (builder) and **pass B** (skeptic) classed every row on their own, citing parts, a second user,
  closesOnReconvert, wave E dependencies and evidence.
- An adjudicator read the SRD or book text and the code at f4a57619 for every disagreement, and spot-checked agreed
  rows. Results are in `class-N.json`, reasons in `disagree-N.md`.
- Verification of the adjudicated rows: 947 text and code, 74 code only, 11 from the note alone, 3 text only, 5 with an
  in-memory HEAD converter probe.

Per-class counts:

| Class | Pass A | Pass B | Adjudicated |
|---|---:|---:|---:|
| READ | 545 | 612 | 616 |
| PART | 149 | 188 | 157 |
| FRAMEWORK | 172 | 72 | 120 |
| UNIQUE | 63 | 80 | 65 |
| BY-DESIGN | 111 | 88 | 82 |
| Total | 1040 | 1040 | 1040 |

closesOnReconvert true: pass A 108, pass B 102, adjudicated 101. The passes disagreed on it for 29 rows.

Agreement:
- **Class disagreement: 324 of 1040 rows (31.2%).** Classes agreed on 716 rows (68.8%).
- Counting parts and fields too: 649 rows were agreed in full (62.4%).
- On class disagreements the adjudicator sided with B 189 times and with A 116 times. 19 times it chose neither.
- Over all rows, including same-class rows whose parts were corrected: agreed 649, B 221, A 141, neither 29.

Main kinds of disagreement (A to B, rows):
1. **FRAMEWORK to READ (73) and FRAMEWORK to PART (40).** Pass A grouped 2014 stat-block and spell wording, and spell
   copies on charged items, into "legacy reads" families. B showed that every named part exists (a READ) or that only
   one part is missing (a PART). B mostly won. This is why A's FRAMEWORK count (172) is well above the result (120).
2. **READ and PART both ways (31 and 27).** Does a part exist? For example: `setNatural` already takes any natural,
   so a READ; `summon.copyTarget` refuses a count, so a part is missing. Settled by reading the validator.
3. **BY-DESIGN to READ (27).** Pass A treated converter slips as GM calls. Examples: hazards with a valueless flat AC,
   or a narrative marker missed because of case or a missing name. These are converter fixes, so B won.
4. **To or from UNIQUE (about 71 in all).** Is the named second user really another document, or the same document's
   copy in another book? A copy does not count, so several PARTs became UNIQUE. Some UNIQUEs became PART or FRAMEWORK
   when another real user was found (rituals, for example).
5. **closesOnReconvert (29).** Settled by reading the HEAD converter. The PHB rows of chunk 3 were settled by probing.
   DMG and MM rows were not probed.

Limits:
- Book counts come from the older converter's notes. No conversion-notes.json was regenerated.
- DMG, MM and Tasha's closesOnReconvert rows rest on reading the code, not on a probe. Treat 101 as a floor that a
  probe could raise or lower slightly.
- Cluster sizes are judgments. The broad read clusters (effect rows, movement grants, lasting areas, auras, pools) are
  one pass per sub-pattern, so their S or M size is optimistic.
- Pattern counts (section 4) and framework row counts (section 6) were not recomputed here. They come from the
  cluster and engine passes.
- Nothing was checked in live Foundry.

## 9. Independent check

A second agent recounted from the raw files with its own scripts, `ic/check.cjs` and `ic/sample.cjs` in the scratchpad
`gap` folder. It did not reuse `totals.cjs`, `clrecalc.cjs` or `plan.cjs`, except to run `plan.cjs` once for section 7.
Nothing was edited, built or reconverted. No premium text is quoted here.

### What matches

- **Row ids.** `gaps.json` has 1040 unique ids. Each appears exactly once across `class-0.json` to `class-10.json`:
  no duplicates, none missing, no extras. Pass A and pass B each have 1040 unique ids too.
- **Census.** `census-f4a57619.txt` sums to 152/269/163/109/347 = 1040 real gaps and 313/232/115/89/155 = 904
  informational notes. `census-7118cc35.txt` sums to 229/269/163/109/347 = 1117 and 321/232/115/89/155 = 912. Every
  number in section 1's table is right, and so are the -17, -9, +15 and +7 reason changes.
- **Section 2.** Every class-by-source cell matches. So do closesOnReconvert (0/51/16/15/19 = 101, all READ), its
  verification split (76 text and code, 24 code only, 1 probe), the open READ rows (52/116/82/54/211 = 515), the book
  PART and FRAMEWORK rows (78/44/31/76 = 229), book UNIQUE 45 and book BY-DESIGN 50.
- **Section 8.** The pass A and B class counts match, as do closesOnReconvert (108 and 102), the verification split
  (947/74/11/3/5), the 324 class disagreements (sided with B 189, A 116, neither 19) and the agreement field
  (649/221/141/29).
- **Clusters.** The 110 ranked clusters plus `reconvert-only` hold 893 ids. These are exactly the READ, PART and
  FRAMEWORK rows, each once. Every cluster has a size and a dependsOn list, and the ranking is sorted by per-size.
  Rows, classMix and closesOnReconvert match the ids in every cluster. 80 rows sit in `reconvert-only` (74 book
  documents) and 21 closing rows sit in other clusters.
- **Section 7.** `plan.cjs` reproduces every step row. F1 to F5 add up to 503 rows, 85 SRD document slots and 361 book
  document slots. With G1 to G3 and the 80 reconvert-only rows, the total is 893.
- **Other facts.** The converter has 12,274 lines. 3119fea47 is an ancestor of f4a57619. questions-for-owner.md ends at
  Q155 and has no question about a granted move provoking an Opportunity Attack. The local checkout is 181 commits
  behind.

### What does not match

1. **One cluster score.** `read-pools` (#25) has 23 distinct book documents, not 22. Tasha's has two different
   "Psionic Power" documents (tcoepsiPsionicPo and tcoesouPsionicPo). `clrecalc.cjs` keys documents by name with the id
   removed, so it merges them, and `clusters.json` has the same count. Counted by document id, score and open are 23
   and per size is 9.2. That would rank it #23, above the two offer clusters (9). Section 3's claim that all 110 scores
   match is true only for name-keyed counting. No other cluster changes.
2. **The dependency summary.** "Gate 9 clusters (75 rows)" cannot be reproduced. 11 ranked clusters carry a dependsOn
   (83 rows): dep-C8, dep-C9, dep-C10, dep-C11, dep-C12, dismissed, area-destroy, draw-numbered, area-elements,
   area-scale and effect-applied. 77 rows carry a row-level dependsOn: 74 inside those clusters plus 3 outside any
   cluster (g0070 BY-DESIGN on C9, g0116 UNIQUE on B14, g0046 UNIQUE on A19). The per-slice numbers in the list are
   these row-level counts, with "wave E A19" merged into A19. They do not match the cluster-level dependsOn: for example,
   area-destroy has 9 rows on A18, against 3 rows that name A18 themselves. B14's only row is a UNIQUE row outside every
   cluster, so it gates no cluster.
3. **closesOnReconvert disagreements.** Section 8 says 29. Only 20 rows disagree on true against not true. The other 9
   differ only in a missing field against false or null. Pass A omits the field on 152 rows, pass B on 143, and the
   adjudicated rows have 116 missing and 9 null. The adjudicated 101 is unaffected.

### Sample re-check (15 rows, 3 per class)

Method: mulberry32 with seed 20261129 over the rows of each class, sorted by id. Each row was checked against the source
text (the SRD JSON, or the book dumps without quoting them) and against the code at f4a57619.

| Row | Class | Source | Document | Check |
|---|---|---|---|---|
| g0598 | READ (closes) | MM | Beholder Zombie | Confirmed. The Eye Rays roll item's description matches the `noRepeat` regex in `numberedDraw` (converter line 2639). |
| g0835 | READ | Tasha's | Trance of Order | Confirmed. `minimum-natural` exists (rule-elements.mjs 1039-1081). The converter has no `roll.min` key mapping. |
| g0954 | READ | Tasha's | Flamethrower | Confirmed. A cone save on the cannon creature. The cannon's id is not in the converter's `COMMANDED` set, which is a read to add. |
| g0277 | PART | PHB | Chef | Plausible. Only `maximum` and `double` exist on `healing.hitDie`, with no additive die. The PHB Chef has no entry in the book dump, so the PHB text was not read; the Tasha's copy's wording agrees. |
| g0570 | PART | DMG | Death Jinx | Confirmed. No random target choice exists in the engine. |
| g0889 | PART | Tasha's | Planecaller's Codex | Confirmed. No part puts an effect on the creature a cast summoned. |
| g0011 | FRAMEWORK | SRD | Antipathy/Sympathy | Confirmed. Away or toward movement, a 120-foot trigger and an end-of-turn save fit framework 8. It replaces `DIRECTED_STATUSES` (foundry-v14-fear.mjs). |
| g0568 | FRAMEWORK | DMG | Webs | Confirmed. Per-cube AC, HP and damage traits belong to framework 7 (area-destroy, A18). |
| g0842 | FRAMEWORK | Tasha's | Unstable Backlash | Class confirmed. But its cluster draw-numbered (F1, gated on C6b) holds it, and C6b (Wand of Wonder's draw) does not build a Wild Surge table. F1's 71 rows therefore include a row F1 will not close. |
| g0049 | UNIQUE | SRD | Flesh Golem | Plausible. The calm check needs a "creator" relation. Framework 10 (related creatures) could take it, but no second document uses it. |
| g0116 | UNIQUE | SRD | Robe of Eyes | Confirmed. The Daylight-within-5-feet half needs B14 `toArea`, which has not landed. |
| g0807 | UNIQUE | Tasha's | Runic Juggernaut | Confirmed. No reach Modifier was found in rule-elements. |
| g0290 | BY-DESIGN | PHB | Poisoner | Confirmed. The note is the downtime brewing (1 hour, gold cost). |
| g0853 | BY-DESIGN | Tasha's | All-Purpose Tool +3 | Plausible, but only from the note. The chosen 8-hour cantrip is the "spell chosen at use" pattern of framework 1. Whether the "check" note covers it was not proven. |
| g0866 | BY-DESIGN | Tasha's | Demonomicon of Iggwilv | Plausible. Possession by the artifact is GM-run. Verified from the note only. |

None of the 15 classes needs to change. Four rows are plausible rather than shown (g0277, g0049, g0853, g0866). One row
(g0842) exposes a cluster-gate problem.

### Missing or inconsistent

- Every class and every source is reported. All 110 clusters have a size and a dependsOn in `clusters.json`. The report
  prints them only for the top 40 and for the SRD-bearing clusters below 40.
- Sections 6 and 7 count framework 5 differently: 15 rows in section 6 (the engine pass) and 12 in F5d (cluster ids).
  Framework 9 is likewise 12 rows in section 6 and 13 in F5a. Section 8 says where the numbers come from, but the
  tables do not.
- Framework before books holds. Book-only work is last (G1 to G3) and the premium reconvert (G4) needs the owner's
  approval. The pre-G4 scratch book conversion stays in memory and outside the modules, which is consistent with the
  licensing rule.
- No premium text is quoted. The only quoted strings are census reason labels and SRD-style names.
