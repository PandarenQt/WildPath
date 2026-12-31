# Classes and Spellcasting

Decided by the maintainer on 2026-10-14: class records with full multiclass support, and 2024
spellcasting rules with full and half casters only. Subclasses are planned to start at level 2.

## Class records

Every Actor stores one record per class in `system.classes`. Multiclassing is the normal case.

```js
{id: "paladin", name: "Paladin", level: 3, original: false,
 subclasses: ["oath-a"],                                  // a class may hold several subclasses
 spellcasting: {progression: "half", ability: "presence"}} // progression: none | full | half | half-down | third | pact
```

Derived on preparation (`helpers/spellcasting.mts`, `WildPathBaseActor#deriveClasses`):

- **Total level.** The sum of class levels. With class records present, a character's `details.level` is
  derived from them; without any, it stays the stored value.
- **`originalClass`.** The record marked `original` (the level-1 class), else the first.
- **`spellcasting`.** `{casterLevel, ability, slots}`. The ability is the original class's when it casts,
  else the first casting class's. A `spellcasting-modifier` ValueExpression may name a class
  (`{type: "spellcasting-modifier", class: "paladin"}`) to use that class's own ability.

## Character foundation (G8, 2026-10-15)

The maintainer approved the G8 design on 2026-10-15 (gap-roadmap.md, "G8"). The first step adds what a character
is made of, beside its class records:
- **Skills.** `system.skills.<skill>.proficiency`: 0 none, 1 proficient, 2 expertise. The 18 skills and the
  ability each uses are `CONFIG.WILDPATH.SKILLS` (ids are the check domains': `stealth`, `sleight-of-hand`). A
  skill check adds the proficiency bonus once or twice, and uses the skill's own ability unless the check names
  another (`resolveActorCheckStatistic`).
- **Tools (2026-12-27).** A check may name a tool (`check: {ability, tool, dc}`, a key or a name): `toolProficiency` reads the
  creature's `training.tools` and its rules' `tool.<name>`, and the check adds the bonus once, at the higher of its skill's
  and its tool's level (`checkProficiency`), which also opens `check.proficient`. The tools are `TOOLS` in
  helpers/level-up.mts (key, category, English name; `toolKey` reads either), shown as `WILDPATH.TOOLS.<key>`; a tool not in it
  is its own name. A choice is `tools:*`, `tools:art:*`, `tools:game:*` or `tools:music:*` (`poolOptions`). The sheet stores a tool
  typed by name as its key. The converter writes `check.tool` from the tool Item. shortcut: Advantage for proficiency in both
  the skill and the tool is not given; add it when an Action's check names both.
- **Training.** `system.training`: `armor`, `weapons`, `tools`, `masteries` (the weapons whose mastery it uses) and
  `languages` (below),
  lists of names typed on the sheet. Weapon training decides weapon proficiency (`attackProficient`): a weapon
  attack (`attack.weapon`) adds the proficiency bonus only when the training names its category or the weapon
  itself; a creature with no weapon training (a stat block) keeps the attack's own `proficient`. Armor training
  (2024) is checked against a gear Item's `armor` kind (light, medium, heavy, shield): armor worn without it gives
  Disadvantage on attack rolls, saves and checks with Might or Agility (`attack.<ability>` joins an attack's roll-mode
  domains, and a skill check its skill's ability) and blocks casting spells; a Shield worn without it gives no AC.
  A creature with no armor training at all keeps what it wears. Live (GM browser): the QA Fighter in Chain Mail and a
  Shield went from AC 19 to 17 with only light armor training, had Disadvantage on Agility saves and Athletics, rolled
  its Longsword with `2d20kl` (a plain `1d20` once trained again), and its Fire Bolt was refused "while wearing Chain
  Mail without training in it".
- **Heroic Inspiration, as Baldur's Gate 3 keeps it (maintainer, 2026-10-18).** A player character keeps up to 4
  points in its `heroic-inspiration` pool. The sheet and action bar show it, and the GM awards points by editing it.
  It replaced a checkbox, which `WildPathCharacter.migrateData` turns into 1 point; NPCs have none. Human
  Resourceful gives +1 on each Long Rest (a regain-only `GrantResource`). A point rerolls a d20:
  - **A player's character, its own failure:** a missed attack, a failed save or a failed check. Its controller is
    asked, and it pays.
  - **A monster's roll, any outcome:** the GM is asked, and spends the point of a player character with a Token on
    the roll's Scene (the table's). The world setting `inspirationMonsterRerolls` (on by default) turns this off.
  - **How it runs:** in an Action the reroll comes right after the roll, before anything is committed
    (`inspirationReroll` in the pipeline's attack, check and save outcome stages). The question is a choice
    request, and the new d20 has its own roll request. The point is paid in the Action's own transaction, so a
    cancelled Action spends nothing. A rerolled failed save can still use Legendary Resistance. The card shows both
    d20s; the second is the one used.
  - **Sheet rolls:** a check or save rolled from the sheet commits nothing, so its chat card has a "Reroll (Heroic
    Inspiration)" button instead (`applications/inspiration-reroll.mts`). For a monster's roll, the GM picks the
    paying character from those on the viewed Scene. Only the active GM claims a card (the `wildpath.inspirationReroll`
    query, carrying the GM's pick as `payerUuid`; with no GM connected, the card's author on its own client): it
    refuses a card already rerolled or being claimed by any spender (`claimCard`, shared with Portent), marks it, then
    spends the point from what the payer holds then (`serializeActorWrite`). So a player and the GM clicking at once
    reroll once and spend one point (live, 2026-11-13, both rerolled and 2 points went to 1). The query has no timeout:
    a late answer may follow a point already spent, and only that answer lets the clicking client roll.
  - **Live (two browsers, 2026-10-18):**
    - The QA characters' pools appeared at 0/4.
    - Player1's QA Fighter missed the Bandit Captain. Player1 was asked in their own browser and rerolled; the card
      shows both d20s, and the points went 2 → 1.
    - The Captain hit the QA Fighter (24). The GM spent QA Wizard's point, and the reroll (13) missed.
    - A Might save of 7, rolled from Player1's sheet, was rerolled from its card to 15. The old card's button went
      away.
    - Resourceful gave +1 on each long rest, stopping at 4.
    - In a Moonbeam, each monster save asked the GM first.
    - Fixed on the way: the acting creature's own point could not be paid (the commit did not know it), and a
      GM-only question was refused on the GM's own client.
- **Hit Dice.** A class record's `hitDie` (its faces) gives one Hit Die per level, held in a pool per size
  (`hit-die.d10`), created full and recovered on a long rest, like slot pools. A multiclass creature holds several.
  The sheet's Short Rest first asks how many of each to spend (`Actor#spendHitDice`): each heals its roll plus the
  Fortitude modifier, at least 1 (0 under the 2014 rules), rolled in chat; closing the dialog cancels the rest. The sheet's
  Spend Hit Dice asks the same without resting, for a Short Rest already taken (Party Rest). At 0 Hit Points a rest gives
  nothing and no Hit Dice are asked for (`Actor#restBenefits`; the 2014 Short Rest is allowed there). Live
  (two browsers): the GM spent 2d10 (10, 8) for 22 at Fortitude +2, and Player1 1d10 for 7 on their own character.
  **A limit on Short Rests (2026-12-29).** The world setting `shortRestLimit` (0, the default: none) is how many Short Rests a
  creature benefits from between two Long Rests, counted in `flags.wildpath.shortRests` while it is set (`shortRestsSpent`).
  One past it warns, gives nothing and bars Spend Hit Dice; benefits an Action gives (`rest`) neither count nor are limited.

- **An NPC's own ability (2026-12-27).** `details.spellcastingAbility` (blank; the NPC sheet's select) is its spellcasting
  ability while no class of its names one: in the prepared `spellcasting.ability`, and for a source snapshot in
  `evaluateSpellcastingModifier`. It gives no caster level and no slots.

**Class, subclass, species and background Items (G8, 2026-10-15).** Four new Item types (`progression.mjs`), each with
an `identifier` and `advancement`, its by-level entries for the level-up dialog. A class also has its `levels`,
`hitDie`, `original` and `spellcasting`; a subclass its `classIdentifier`; a species its `size`. A creature's class
records are rebuilt from its class and subclass Items whenever one is added, changed or removed
(`syncClassRecords`, `classRecordsFromItems`), so levels, slots and Hit Dice follow them. A creature with no such
Items keeps the records it was given. Their sheet shows their fields and what each level gives.
A subclass several classes may take (2026-12-29) lists them in `classIdentifiers: ["bard", "wizard"]`, an optional field
beside the single one, which stays valid alone; the sheet's header has it as "Classes that may take it". The level-up dialog
offers it to each of them, once per creature. On its creature it follows one class: `classIdentifier` of that copy is the
class it was taken with (`subclassFollowing`), or, dropped or copied there, the first of its creature's with no subclass yet
(`classToFollow`, in `WildPathItem#_preCreate`). Everything else reads that single field. Its rules that count a class's
levels name each class (`level(bard) + level(wizard)`, which counts both on a creature with both).
A GM edits `advancement` as JSON on the Advanced tab (2026-12-27), a feature's too: `advancementProblems`
(`helpers/level-up.mts`) checks the levels, the types the dialog has a step for (`ADVANCEMENT_TYPES`), the lists it
reads, what each type needs (`ADVANCEMENT_NEEDS`) and the ability and trait keys, and a list with problems stays on the
sheet as a draft. A trait kind of the Item's own passes when its rules read it (`{training:<kind>}`). With no subclass to
offer, the dialog's step is a note and the level can be taken. A subclass has the class's spellcasting choices. A casting
class's sheet header has its `prepared`, `cantrips` and `spellbook` tables as numbers with commas (index 0 is level 1); one
that can't be read stays there as a draft with its error. A subclass has `prepared` alone, as nothing reads its other two.
A 2014 limit (class level plus an ability modifier) can't be stated: the tables hold fixed numbers.
Live (GM browser, after relaunching the world, which is how Foundry learns new Item types and packs): the SRD Fighter
added at level 3 gave level 3 and Hit Dice d10 3/3; level 4 raised both; adding the Champion listed it as its
subclass; deleting the Fighter cleared the records.

**Prepared spells (G8, 2026-10-15).** A spell of 1st level or higher (one that spends a slot) is cast only while
prepared (`system.prepared`, true by default; `preparesSpell`, `isUnprepared` in `helpers/spellcasting.mts`). A spell a
feature or item gave (a subclass's, a wand's) is always prepared, and cantrips need none. The sheet has a Prepared
toggle on each, and counts them against the classes' limit (each class's 2024 table at its level, from dnd5e's
`max-prepared` scale, `spellcasting.prepared`); more than the limit warns, in red, and does not block.
A `spells.prepared` Modifier adds to that limit (2026-12-29). An unprepared
spell is not on the action bar (Baldur's Gate 3), and is refused before its slot or area is asked, and by the
authority, unless a cast option lets its creature cast it unprepared ("Cast options": Ritual Adept). Live (Player1's browser): a Wizard 1 with five 1st-level spells showed "Prepared 5 / 4" in red;
unpreparing Sleep made it 4 / 4, took Sleep off the bar and disabled its Use; preparing it again warned. Unprepared,
Sleep was refused at once, and Magic Missile sent straight to the authority was refused with no slot spent.

**Ability scores at creation (G8, 2026-10-15).** A character below level 2 without a background has an "Ability
Scores" button (`applications/ability-scores.mts`): the standard array (15, 14, 13, 12, 10, 8, each placed once), point
buy (27 points, each score 8 to 15, costs from 2024), or six rolls of 4d6 keeping the highest three, rolled in chat
and each placed once. Confirm waits for a legal set. Typing scores on the sheet still works. The background's +2/+1
(or +1/+1/+1) comes after, when it is dropped. A background dropped while the button shows and all six stored scores are
10 opens this dialog first (2026-12-27); closed, the background is added all the same. Live (Player1's browser): point buy refused 29 points and a 16 and
took 27; the rolls 14, 15, 10, 6, 10, 16 were placed; the array was valid as dealt, refused a duplicate, and took a
swap; the Acolyte then added Intellect +2 and Wits +1, and the button went away.

**Weapon Mastery (G8, 2026-10-15).** A weapon attack by a creature whose `training.masteries` lists that weapon uses
its mastery (`helpers/weapon-mastery.mts`), applied automatically:
- **Push:** a hit Large or smaller creature is pushed 10 feet away (forced movement).
- **Slow:** a hit creature's Speed is 10 feet lower until the start of your next turn; more hits do not stack.
- **Sap:** a hit creature has Disadvantage on its next attack roll before the start of your next turn.
- **Vex:** your next attack roll against a creature you hit has Advantage, before the end of your next turn; it is
  yours alone (`attack.fromAttacker`), and spent by that attack, hit or miss.
- **Topple:** a hit creature makes a Fortitude save (DC 8 + the attack's ability modifier + Proficiency Bonus) or
  has the Prone condition, as its own Action after the attack (`foundry-v14-weapon-mastery.mts`).
- **Graze:** a missed creature takes damage equal to the attack's ability modifier, of the weapon's type, as its
  own Action.
- **Nick** (2026-12-28): the Light property's extra attack, made with the Nick weapon, costs no Bonus Action, once a turn
  (`AttackOpening`, rule-elements.md).
- **Cleave** (2026-12-28): a melee hit opens one attack with the same weapon at a second creature within 5 feet of the first, free,
  once a turn, without a positive ability modifier in its damage (`AttackOpening`). Extra Attack's attacks come first.
- **Another mastery for one attack (2026-11-29, gap-analysis mastery-sub).** The `{type: "weapon-mastery", mastery}`
  configuration effect (action-configuration.md) swaps the attack's mastery rider for another's and sets
  `attack.mastery`, so a Topple or Graze chosen still follows the attack. 2024 Tactical Master is a `choiceFor` whose
  `actions` predicate requires the `mastery` fact (`{not: {equals: {path: "mastery", value: null}}}`: an attack whose
  mastery its creature uses), a required `select-one` of the weapon's own (the default) or Push, Sap or Slow, read by
  the converter from "replace that property with the ... property" (`masterySwapsOf`, `masteryChoiceFor`). A mastery
  used in addition to the weapon's own (Battering Roots) is not built: `attack.mastery` names one mastery, so two
  follow-ups would need it to name several; its dnd5e bonus-mastery note stays.
- The attack's chat card now comes before its follow-ups' cards (a Topple, a Graze, a fall, a death save).
- Topple and Graze follow a reaction's attack too (an Opportunity Attack; 2026-12-30, `afterReactionCompleted`). The move
  or Action it answers does not wait for them.

Live (two browsers): the QA Fighter (Might 16, level 6) Sapped the Bandit Captain with a Longsword, and the
Captain's Scimitar then rolled `2d20kl` and Sapped ended. A Rapier hit Vexed it; the Fighter's next attack rolled
`2d20kh` and spent it, while the QA Caster's Fire Bolt neither had the Advantage nor spent it. A Greatsword miss
grazed it for 3, a Maul hit toppled it (DC 14, 13 failed), a Club hit slowed it from 30 to 20 feet (twice: still 20),
and a Warhammer pushed it 10 feet. Player1's Rapier, clicked on the action bar, Vexed it from their own browser.

**Level up (G8, 2026-10-15).** A BG3-style dialog (`applications/level-up.mts`, rules in `helpers/level-up.mts`) asks
only what one level asks, and adds what it grants:
- **When.** Dropping a class, species or background on a character's sheet opens it (a class at its first level); a
  "Level up <class>" button per class (below level 20) opens the next level. Closing it changes nothing: the class,
  species, background or feat just dropped is deleted again, with a notice (2026-12-27), unless it was moved here from
  another creature. shortcut: a feature a level gives that asks its own choices (Eldritch Adept) stays without them when
  its window is closed; delete it and drop it again.
- **What it tells.** The Hit Point maximum before and after a class level (`hitPointsLine`) comes from two prepared copies of the creature
  (V14's `Actor#clone`, stored nowhere), so rules that count levels (Dwarven Toughness) are in it; what this level's own steps add is not, and a
  line says so. Each step says how many of its choices are made (`watchForm`, `data-chosen`).
- **An empty sheet (2026-12-28).** While a character lacks a class, species or background, its sheet lists what is missing, with its
  ability scores while they are untouched (`creationSteps`). Each button lists the compendiums' Items of that type, within the
  world's source settings (`pickFromCompendiums`), and the one chosen goes through `_onDropItem` as a dropped one does.
- **A second species or background (2026-12-27, 2026-12-28).** Dropped on a creature that has one of its type, it asks whether to replace it; no adds nothing. The
  old one is deleted after the new one's choices are confirmed (`levelUp`'s `replacing`), and a closed window leaves it. What
  only the old one and the Items it gave hold (skills, feats, spells) is offered again. The new one's increases are worked
  out from the scores without the old one's. Starting equipment and coins stay, and the question says so.
- **Increases given back (2026-12-28).** A level-up records on the Item a step comes from (background, species, class,
  subclass, feat) what it really added to each stored score, after its maximum: `flags.wildpath.increases` `{ability: points}`
  (additive, optional, no migration; a class's levels add up). When that Item is deleted, the deleting client takes it off
  in the record-sync queue (`syncItemRecords`' `deleted`), so a class and the feats it gave never write over each other. An
  Item created on a creature starts without the record (`WildPathItem#_preCreate`): a copied feat, or a form's, never
  raised this creature's scores. The Ability Scores dialog adds the recorded increases to the scores it sets. An Item from
  before the record takes nothing off; replaced, the question says that its increases stay. shortcut: a score typed on the
  sheet counts as holding the increases, as nothing says whether it does.
- **What an option does (2026-12-28).** Each spell, feat, feature and mastery, and each feature a level gives, has a button beside it
  (`infoButton`) that shows under it the compendium Item's facts (`optionFacts`: a spell's school, a weapon's
  mastery property; then `itemActionLines`, as its own sheet says them) and its description, read when it is pressed. A feat's or a subclass's list has one for its choice. The
  window after a Long Rest has the same.
- **New uses arrive to spend.** What a class level adds to the maximum of a pool the creature had (a Hit Die, spell slots,
  Second Wind) is added to its value too, once everything the level gave is stored (`raisedPools`); what was spent stays spent.
  Not a pool nothing refills, nor one that starts below its maximum. Kept in the level's record (`pools`), so Undo takes it back.
- **A level undone (2026-12-28).** A class level records on its class what it changed: `flags.wildpath.levelUps`, a list of
  `LevelRecord` (`helpers/level-up.mts`; additive, optional, no migration). It is written with the level itself, again before each batch of
  Items (their ids are chosen first, `keepId`), once the Hit Points are stored, before each window of what the level gave, and last when all is done (`keepRecord`), so a
  level cut off by a reload can be undone. Its Hit Points and scores are another document's, so the record tells them first
  (`pending`, 2026-12-29) with an id the creature gets in the same write (`flags.wildpath.levelWrite`, by the record's `order`, so a level taken after the cut keeps it): cut off between the two, Undo
  takes them back only when the creature has that id. While its windows are open, Undo is refused on that client; undone on
  another, the level gives nothing more (`classWith`), with a notice. It
  holds the ids of the Items it made (also through its subclass, species and feats), the picked spells it took over and the
  Items it replaced, the training and increases each Item had before it, the Hit Points it added and the Fortitude modifier
  they count. The class's own sheet has an "Undo" button (`undoLevel`) while its present level has a record and is its
  creature's last one (`undoableLevel`: no other class has a later record, by `order`), so levels are undone newest first,
  whatever class was deleted since.
  - It asks first, then deletes what the level made, gives back what it replaced or took over, restores training and
    scores, and takes off the Hit Points and what the level added to its pools (one Hit Die for a record without `pools`). A Weapon Mastery changed at a rest since goes back too. A spell
    list chosen by class level (Circle of the Land) loses the rows above the new level.
  - The level a class was dropped with takes the class along. Starting equipment and coins stay. The coins are the
    level's last write (2026-12-28), so a level cut off, undone and taken again adds them once.
  - Full Hit Points stay full; others lose what the level added, down to 1. A base that counts another Fortitude modifier by
    now is brought to the one before the level, for the levels left, so the maximum falls by this level's alone.
  - A spell picked at a level that something dropped since (a species, background or feat) gives too became that Item's: the
    records forget it (`addItems`), so undoing the level leaves it.
  - A class copied to another creature starts without records (`WildPathItem#_preCreate`).
  - shortcut: a species dropped after a level gives what it gives up to that level as its own, so undoing the level leaves it.
- **Two windows, closed windows, missing content (2026-12-27).** A window for a class's next level applies nothing, with a
  notice, when the class's `levels` changed while it was open (a second click, or the GM and the player at once). The new
  level is stored before the Hit Points are rolled, so this holds during the roll too. A subclass just chosen that asks
  its own choices (College of Lore) still gives the rest of its level when its window is closed, and a notice says so: its class
  has the level by then. Whatever a level gives that the compendiums don't have (a book turned off) is named in a notice.
- **Spells the subclass gives (2026-12-28).** While a subclass is chosen in the dialog, a spell it always gives at that level can't
  be picked: its box is cleared and disabled, and a line under the spells names it (`givenBy`, `data-gives`). A book's subclass
  counts the SRD's copy of its spell too, by source id (`copiesOf`), and so does what the level itself grants.
- **What it shows.** That level's entries from the class and its subclass, or the species' or background's: features
  granted (listed), choices of features, skills, training and Weapon Mastery (checkboxes; what the creature already
  has is not offered; Expertise in a skill not yet proficient waits until this dialog grants or picks the skill), an Ability Score Improvement (points to spend, or a feat from the compendiums' origin and
  general feats, Epic Boons from level 19), the subclass (from every Item compendium, by class identifier) and a
  species' size. Confirm stays disabled until every count and every point is met. Only
  points a score has room for below its maximum count (`improvementUpdates` spends no others); once no more fit, Confirm opens.
- **A species' or background's later levels (2026-10-31).** Their levels are the character level, not a class's
  (`stepsForLevel`, `ORIGIN_TYPES`): a class level that makes the character Nth level also asks and grants the
  species' and background's Nth-level steps (an Abyssal Tiefling's Poison Spray at 1st, Ray of Sickness at 3rd, Hold
  Person at 5th; a Dragonborn's flight at 5th). A species added to a character that already has levels brings every
  level of it up to theirs. What those steps grant is the species' (`grantedBy`), so it goes when the species goes.
  Until then only their level-0 steps ran. Live (14.369): a new character took Tiefling, Abyssal, then Fighter 1, and
  received Poison Spray from the species. Characters made before this keep what they had; drop the species again
  to add what it missed.
- **What it does.** The class's `levels` goes up; hit points rise by the Hit Die's maximum at a character's first
  level, else its average rounded up, plus the Fortitude modifier (the `rollHitPoints` world setting rolls the die
  instead, with the roll in chat); one more Hit Die is available. Skills, saves and training are recorded on the class,
  subclass, species or background that gave them (see "Training from its sources" below), ability
  scores raised (20 at most), the features created from their compendium as given by the class (so they go when it
  goes), and a chosen subclass is added with its own features for that level.
- **Multiclassing** (a class beside another) uses the class's multiclass proficiencies and the average hit points,
  and warns, without blocking, when either class's primary abilities are below 13.
- **Hit points follow Fortitude (2026-10-21).** The health base records the Fortitude modifier it counts for each level
  (`resources.health.perLevelFortitude`); the maximum counts the current one instead, times the character's level. So a
  later increase (an ability score step, a feat, an Amulet of Health while worn) raises every level's hit points, and a
  decrease lowers them. A form's Fortitude does not count: a transformed creature "retains its Hit Points". A level gained after a change first brings the base to the new modifier. Characters built
  before this record their stored Fortitude's (world migration 3); hit points typed by hand count nothing.
  Live: a Fighter at Fortitude 14 had 12, then 20; Fortitude 16 made it 22; level 3 made it 31; an Amulet of Health
  (Fortitude 19) made it 34, and taking it off 31.
- **Full Hit Points stay full (2026-12-27).** What a drop, a level or the Ability Scores dialog adds to the maximum
  (Fortitude, Dwarven Toughness) is also added to a creature that was at full Hit Points, or that got its first class
  (`keepingFull`, `applications/actor-sheet.mjs`, read after `recordsSettled`, written as no healing). A hurt one gains its level's
  Hit Points only, and so does one hurt while its window was open. shortcut: damage no larger than the level's own Hit
  Points is filled anyway.
- **Masteries offered (2026-12-27).** A mastery choice leaves out weapons its creature is not proficient with
  (`canMaster`, by `attackProficient`), counting the weapon training the same level grants: a new Rogue's comes in the
  same window. `masteries:melee:*` is every Melee weapon, which the converter gives a class whose Weapon Mastery text says
  so (the Barbarian; `restSwapOf`).
- **Changed after a Long Rest (2026-12-27).** A feature's `flags.wildpath.restSwap` `{pool, count?}` (additive, optional; any
  trait keys, `{pool: ["masteries:melee:*"], count: 1}`) lets its creature change `count` of its picks (all without one)
  after a Long Rest that gave a benefit. The picks are those of the pool's kind in the training of the feature itself or
  else of the Item that gave it (`grantedBy`: a class; `restSwapsOf`), so the change is written there. The window
  (`changeRestPicks`) offers what the level-up window would, the present picks ticked; Keep them is the default.
  A creature has one such window on a client: pressing the button again closes the earlier one. An answer whose picks were changed
  elsewhere meanwhile (the GM's window and the player's) is not used, with a warning.
  - The window opens from the sheet's "Change spells and masteries" button, shown when the creature has something of the kind;
    it no longer opens by itself after a Long Rest (Q170, 2026-12-29). That a Long Rest was taken is not checked.
  - A character made before this needs Refresh items for its feature's flag. Masteries typed on the sheet are not on a
    class, so they are changed there.
- Shortcuts: deleting a class does not take back its hit points (undoing its levels does); a subclass dropped directly gets no dialog.
- **Cantrips and spells (2026-12-27).** A class with a spellcasting progression brings up to two more steps
  (`spellSteps`): `cantrips`, the rise of `spellcasting.cantrips` at that level, and `spells`, the rise of
  `spellcasting.spellbook`, or of `spellcasting.prepared` for a class without a spellbook. The tables are optional
  arrays by class level (index 0 is level 1), empty by default: an older class Item asks its prepared spells only, until
  Refresh items fills its empty tables from the compendium (one filled in by hand stays, as does its ability). The converter reads the first from the "Cantrips Known" scale and the second from the granted feature's text ("It starts
  with six ...", `spellbookTable`).
  - The options are the spells whose `metadata.spellLists` name the class's `identifier`, up to the highest slot the
    class's levels alone give (`pool.maxSpellLevel`), without what the creature has or this level grants. A spell's Items
    are one option, its Item by hand (Moonbeam's Move) among them. A homebrew spell has no source id, so its uuid
    stands for it; the Builder writes its `metadata.spellLists`, and its `metadata.spellLevel` from Cantrip or its slot level.
    A renamed copy of a compendium spell keeps its source id, so in one of the world's own compendiums it is a spell of
    its own when no other package has that id under its name (without trailing parentheses). shortcut: a renamed copy in a
    module's compendium still counts as the spell it was copied from, as a book may rename the SRD's (the PHB's names).
  - A feature's own choice takes the same pool, with `minSpellLevel` (0: cantrips too, up to `maxSpellLevel`) and
    `tagsAll` (only spells with every one of these tags: `school:evocation`, `ritual`). Changing a feature's own pick later (Blessed Warrior,
    Magic Initiate, a High Elf's cantrip) is by hand.
  - **Replacing one (2026-12-28).** `spellcasting.swaps` `{cantrips, spells}` (additive, "" by default) says when a class lets one
    be replaced (`SPELL_SWAPS`: `level`, `longRest`, `longRestAll`). At a `level` the steps get the Replace list of a choice
    step (`replacement`), of the class's own picks (`ownSpells`: not one something gave), also where the class learns
    none. The replaced one goes inactive before the new ones come, so its place among the prepared spells is free, and Undo
    brings it back. The window of `changeRestPicks` has a section for each class (`spellSwapsOf`): its
    prepared spells ticked, with those its table still leaves open to fill; a class with a spellbook prepares only what it
    has. A spell put away stays on the sheet, unprepared, and is prepared again, not added again. A spell on the
    lists of two of its classes counts for one that can cast its level, up to that class's table. shortcut: which one is a
    guess; upgrade when a spell keeps its class.
  - Both steps may be left open (`data-optional`): a Cleric changes its list on a rest anyway.
  - The picks are not `grantedBy` the class, since a granted spell is always prepared. So they stay when the class goes.
    Those past what the creature can prepare arrive with `system.prepared` false. Prepared spells are counted one per
    spell, not per Item (`preparedSpellCount`, the sheet's count too).
  - A picked spell that a class, subclass, species or feature gives later (Paladin's Smite at 2, Life Domain at 3) is not
    added again (`addItems`): that Item becomes the given one (`grantedBy`, prepared), so it no longer counts against the
    prepared spells, and it goes when its giver goes. The pick it frees is not offered again.
  - Shortcuts: a Bard's Magical Secrets lists and a third caster's
    spells (its subclass is no spell list) are not offered. A class dropped at a higher level asks that level only. Not
    yet seen live.

Live (two browsers, SRD 5.2): the Fighter dropped on a new character gave 12 hit points (d10 + 2), Might and
Fortitude saves, the two chosen skills, armor and weapon training, three chosen masteries, Fighting Style (Defense
chosen), Second Wind with its pool, and Weapon Mastery. Levels 2 to 4 from the button gave +8 each, Hit Dice 4/4,
Action Surge, the Champion with Improved Critical and Remarkable Athlete without a second dialog, Might and Fortitude
+1, and a fourth mastery (Longsword, already taken, not offered). The Human (Medium; Stealth; Alert) and the Acolyte
(Wits +2, Presence +1; Insight, Religion, calligrapher's tools; Magic Initiate) followed. A Wizard beside it warned
"short for Wizard", gave +6 and a d6 Hit Die and two 1st-level slots, and took its features with it when deleted.
Player1 leveled to 5 from their own browser (Extra Attack, Hit Dice 5/5); with `rollHitPoints` on, level 6 rolled
6 + 2 in chat and took Grappler instead of an increase.

Live (two browsers): a Fighter 3 had "Hit Dice (d10) 3/3". Player1 set its Stealth to Expertise on the sheet (+2 to
+6) and typed its armor training.

## Replacing a choice at level-up (2026-10-20)

Some classes let a later level swap an earlier pick: a Fighter's Fighting Style, a Warlock's Invocations, Tasha's
infusions (any artificer level from 3rd). The converter keeps those levels (`count: 0, replacement: true`), where it
used to drop every level without a new pick.
- **The dialog.** A choice step lists only options its creature doesn't have (`choiceOptions`). It also offers to
  replace one it has, an active Item from that pool by compendium source. Replacing one allows one more pick, and an
  option checked in one step is greyed in the others. A creature with none to replace (left open earlier, or from before
  the choice was offered) may pick one there instead, or leave it.
- **Applying it.** The replaced Item stays, set inactive, with `flags.wildpath.replaced {atLevel, by}`. Its rules,
  training and granted Actions stop; the authority refuses an inactive Action, and an inactive Metamagic option is no
  longer known. Switching it back on restores it.

Live (14.369): QA Fighter (Champion) at level 7 replaced Defense with Archery and took Great Weapon Fighting as its
Additional Fighting Style; Archery was greyed in that second step. Defense was then inactive, with AC 18 instead
of 19. Turning it back on gave 19.

## Prerequisites (2026-10-20)

Feats, Invocations, Maneuvers, Metamagic options and infusions carry `flags.wildpath.prerequisites`, from dnd5e's
`prerequisites` and its `requirements` text (`prerequisitesOf`).

| Field | Example |
| --- | --- |
| `level` | A feat's character level, or a class option's class level. |
| `items` | All of these, an option chosen earlier among them: identifiers ("fighting-style", "pact-of-the-blade") or, since 2026-12-29, a pick recorded on an Item it has ("adept:fire"). A list inside is any one of its own: `[["storm-mark", "giant-mark"]]`. |
| `abilities` | Any of them at their minimum: "Strength or Dexterity 13+". |
| `training` | "Heavy Armor Training", a martial weapon. |
| `spellcasting` | "Spellcasting or Pact Magic". |
| `classLevel` | "Warlock 5". |
| `repeatable` | It may be taken again. |
| `text` | Anything else. It isn't checked; the option shows it beside its name. |

The level-up dialog offers a feat, or a choice's option, only when its creature meets them (`unmetPrerequisites`), and
not one it already has unless repeatable. It knows what the creature has by identifier, or by name as a slug for Items
converted before identifiers were kept. What the level itself grants counts as held, since the choice and the feature it
needs often come together (a Fighter's Fighting Style). A choice with a count that nothing fits is shown with a reason
(`noOptions`), never dropped.

Live (14.369): with its own Grappler switched off, QA Fighter's level 8 offered Grappler at Strength 16 and Dexterity
13; at 10 and 10 it didn't. With Grappler on, it isn't offered again.

## Starting equipment (2026-12-27)

An `equipment` entry of a class (level 1, `classRestriction: "primary"`: a multiclass is not asked) or a background (level
0) is one choice: `options: [{items: [{uuids, count?}], coins: {gp}}]`, or none of them. Several `uuids` are one Item to pick
(a Bard's instrument), in a list open only while its option is chosen. The field is additive; an Item without it asks nothing.
- Its Items come through `giveItem` (helpers/crafting.mjs's `wholeObject`), last of all: a weapon with all its attacks, gear
  with the Actions it grants. They are not `grantedBy` the class, so they stay when it goes and can be handed over. Coins are
  added to `system.currency` after them.
- `count` is a gear's quantity. A weapon is an Action with no quantity, so 8 Javelins are one Javelin and its throw.
  Two or more of a Light weapon (2 Daggers, 4 Handaxes) are given twice, each with its own throw: the extra Light attack
  needs a second weapon.
- Armor and a Shield are worn as they are given (2026-12-28, `wearsAtOnce`) when the creature is trained with them, wears none
  of that kind yet and is in no encounter. Other gear arrives unequipped, as bought gear does.
- The converter's reads are in content-packs.md, "Classes and origins".

## Feats that give another class's options (2026-10-20)

A feature may carry `advancement` (`WildPathFeature`, additive), choices at level 0 that the level-up dialog asks once
the feat is added. A choice may name a pool by kind (`pool: {subtype}`): any option whose source subtype matches,
gated by sources and prerequisites, and at class level 0. Tasha's feats, through the converter's `FEAT_ADVANCEMENT`:
- **Eldritch Adept:** one Invocation, among those with no Warlock-level prerequisite.
- **Fighting Initiate:** one Fighting Style.
- **Metamagic Adept:** two Metamagic options, and `GrantResource` +2 Sorcery Points. Grants on one pool add up, so a
  sorcerer's points grow by 2.
- **Magic Initiate (2024, 2026-10-31):** two cantrips and one level 1 spell (`pool: {spellLists, spellLevel}`: any spell
  of that level on the Cleric, Druid or Wizard list, as dnd5e offers them; one option per spell, its Items together, by
  `metadata.spellLists`). The spells it gives are always prepared (`grantedBy`) and cast with the best of Intelligence,
  Wisdom and Charisma (`flags.wildpath.castingAbilities` on the feat; `withGrantedCastingAbility` pins the spell attack,
  every unnamed spellcasting modifier and every `ability: "spellcasting"`, such as a used weapon attack's: True Strike). Its level 1 spell is cast once per Long Rest from `free-cast.magic-initiate`
  (`freeCast.granted`), each copy of the feat its own (`free-cast.magic-initiate.{item}`: a GrantResource id may name its
  Item). shortcut: the same-list rule is not enforced.
- **Blessed Warrior, Druidic Warrior and Lessons of the First Ones (2026-12-27):** two Cleric cantrips cast with Presence,
  two Druid cantrips cast with Wits, and one Origin feat (`pool: {subtype: "origin"}`), whose own choices are then asked.
  One already on a sheet asks nothing afterwards. shortcut: swapping a cantrip at a later level is by hand.
- **Magical Discoveries, Pact of the Tome and the Savants (2026-12-27):** two Cleric, Druid or Wizard spells, cantrips to
  level 3; three cantrips and two level 1 rituals of any class; both always prepared and cast with Presence. A Savant's
  two Wizard spells of its school, to level 2, are a `spells` step: they join the spellbook, prepared like any other, and
  stay when the feature goes. shortcut: each is asked once, as it is taken; a later swap and another Book of
  Shadows after a rest are by hand. The Savant's spell at each new slot level is a `spells` step of its subclass (2026-12-28).
- **Other free casts (FREE_CASTS, 2026-12-06):** Misty Wanderer, Telepathic and Star Map cast their spells from a pool of
  their own (`maximum` a value expression: Wisdom modifier, proficiency bonus; a row's `maximum2014` for a document not
  marked 2024, Tasha's Star Map's proficiency bonus); Shadow Arts and War God's Blessing from a
  pool their class has (`freeCast.resourceId` `monk-s-focus`, `channel-divinity-cleric`, no pool of their own); Fey Touched and
  Shadow Touched cast their named spell from one pool and the level 1 spell of two schools their creature marks from
  another (`spellChoice` with `tagsAny`, `free-cast.<feat>.chosen`). dnd5e's utility or enchant uses tracking these are
  dropped. shortcut: components, Concentration dropped, a creature brought along are by hand.
- **A species' Speed (2026-12-31):** where its text gives another than a character's own 30 feet (`Speed: 35 feet`, the Goliath), the species
  Item changes the walking Speed by the difference (a `Modifier` on `resources.movement.max`). A Wood Elf's comes from its lineage feature.
- **A species' spells (2026-12-27, gap batch 13):** an elf's or gnome's lineage and a tiefling's legacy. The species Item,
  which its spells are `grantedBy`, carries `castingAbilities` (Intelligence, Wisdom, Charisma) and `freeCast: {spells,
  resourceId: "free-cast.<species>.{spell}"}`: `{spell}` is the spell's identifier, so each spell has its own pool, once per
  Long Rest (Speak with Animals: its Proficiency Bonus of times). The converter reads both from dnd5e's grants
  (`speciesSpells`). Each pool's rule has the character level that gives the spell as its predicate, not a maximum of 0
  below it: a pool first stored at 0 would stay empty until the next Long Rest. shortcut: the best of the three abilities is
  used instead of asking which one. A character made before this gets it with Refresh items.
- **Resilient and Elemental Adept (2024, 2026-10-31):** a trait choice at level 0. Resilient's is a saving throw
  proficiency (`saves:<ability>`). Elemental Adept's is its Energy Mastery type, recorded as `adept:<type>`, a plain
  recorded choice its own rules read (`{training:adept}`, rule-elements.md "Recorded choices in rules"): its spells' dice
  of that type count a 1 as a 2 (`DamageDieMinimum`) and ignore Resistance to it (an `ignore-resistance` RollOutcome).
- **A feat's proficiencies (2026-12-27):** a dnd5e Trait advancement of a feat with no `FEAT_ADVANCEMENT` row is its own
  `trait` step at level 0 (`featSteps`): Skilled asks for three skills or tools (`skills:*`, `tools:*`). One already on a
  sheet asks nothing afterwards.
- **A feat's ability increase (2026-12-27):** its own `improvement` step at level 0 (`featSteps`), beside its other steps:
  `{type: "improvement", points, cap, abilities, fixed, max?}`, `max` the score it may reach (20, an Epic Boon's 30). A
  feat of Actions alone gets a feature of its own to carry the step. shortcut: Resilient's ability and its save are picked
  apart; a feat already taken is not raised afterwards. A class feature may carry one too (Primal Champion's fixed 4 and
  4, `max` 25), applied without a window as the class gives it. The Monk's level 20 step is its class's, with the maximum
  its feature's text names. A step with no `points` shows its `fixed` increases and offers neither points nor a feat.
- shortcut: Artificer Initiate's cantrip, spell and tool are taken by hand.

Live (14.369): the converted Eldritch Adept on QA Caster offered Armor of Shadows, Eldritch Mind and the Pacts. None
needing Warlock levels was offered. Armor of Shadows was added.

## Spellcasting progression (2024)

- **Caster level.** Every level in a full-caster class, plus half the levels in each half-caster class,
  rounded up per class. A level-1 Paladin is caster level 1, and Wizard 3 + Paladin 3 is caster level 5. The Artificer
  is a half caster (it rounds up).
- **2014 half casters (`half-down`, 2026-12-27).** Alone, no slots at level 1, then half the class level rounded up (the
  2014 class table); beside another casting class, half rounded down. A homebrew class chooses it; the converter writes
  `half` for every dnd5e half caster, and stored classes keep theirs.
- **Third casters (2026-10-21).** The Eldritch Knight and Arcane Trickster cast through their subclass: the subclass
  Item carries `spellcasting` (`third`, Intellect, its prepared table), and a class with none of its own takes its
  subclass's (`effectiveSpellcasting`), in its class record and its prepared limit. A third of its levels count,
  rounded down, beside another casting class; alone it uses its own table, a third rounded up from 3rd level. Live: a
  Fighter 7 with the Eldritch Knight had caster level 3, four 1st- and two 2nd-level slots.
- **Slots.** Spell slots per spell level come from the 2024 multiclass spellcaster table at that caster
  level. They are held in the existing `spell-slot.<n>` pools, which Actions already pay with.
- **Pool maxima.** A slot pool's maximum adds the table's count to its own base, bonus and modifiers.
- **New pools.** When an Actor is created with class records, or its classes change, any slot pool a
  newly reached spell level needs is created full, with long-rest recovery.
- **One writer (2026-10-20).** An Actor stores what its Items and effects make of it itself, once per batch of changes
  (`WildPathActor#syncItemRecords`, from its descendant-document hooks): its class records when a class or subclass
  changed (with their pools), then the pools its grants newly need, sized at the new level and full. Syncs run one after
  another, so adding a class and a pool-granting feature in one call keeps every pool, and a level-up reads the pools
  only once they are stored (`recordsSettled`). The Actor's own pool writes (rests, Hit Dice, turn start, Recharge, the
  Lair Action refill, `spendResource(s)`), and an Action's payments through the persistence adapter, go through
  `WildPathActor#updatePools`, which joins the same queue and reads the
  stored pools only when its turn comes: it lands after every sync already started on the same client and before any
  started meanwhile, so a pool a just-created effect grants survives a rest or turn start begun on that client before its
  sync landed. The queue is per client and per Actor object: a turn start on the GM's client does not wait for a sync a
  player's client is still writing, nor a Token Actor's for its base Actor's. Live: Player1 added a Warlock 5 and Fire's Burn in one call; QA Caster
  had Pact Magic slots 2/2, Hit Dice (d8) 5/5 and Fire's Burn 3/3. A Wizard levelled from 1 to 2 had Hit Dice 2/2.
- **Pact Magic (2026-10-20).** A class with the `pact` progression (the Warlock) has its own slots, apart from the
  caster level: one `spell-slot.pact` pool (1 slot, 2 from level 2, 3 from 11, 4 from 17) recovered on a Short Rest,
  all of one level, half its class levels rounded up and at most 5 (`pactMagic`). The pool pays for a slot of any level
  up to its own (`paymentCapabilities` `spell-slot.1` to `spell-slot.<level>`), so every spell's slot choice offers it
  once, and the spell is cast at the pool's level (its `castingLevel`), upcast like any slot.
  - **Magical Cunning** restores `spell-slot.pact` by half its maximum rounded up, all of it at Warlock level 20
    (Eldritch Master); it is refused while none is spent, and in a started
    combat (its 1-minute rite is a `longUse`).
  - **Spell choices (`flags.wildpath.spellChoice`, 2026-10-31).** A feature that lets its creature mark spells carries
    `{flag, levels, count?, costs?, tagsAny?, resourceId?}` (spellcasting.mts `spellChoices`). A spell is marked by its own
    `flags.wildpath.<flag>`: `true` with `count` 1 (the default; one spell a level), or its number 1 to `count`. It fits
    when its level is in `levels`, it costs every capability in `costs` and, with `tagsAny`, has one of those tags (its
    school: Fey Touched's `school:divination` or `school:enchantment`). A marked spell that fits gains a branch on its
    slot choice at its own level (`withSpellChoices`, as the authority builds its definition): paid from `resourceId`
    (`{n}` the mark's number, `{level}` the spell's level) while its creature has that pool, or, without a `resourceId`,
    free (`metadata.freeCastLevel`). While its feature is active a marked spell is never counted as prepared
    (`preparesSpell`); without the feature the mark does nothing. The sheet shows a toggle named after the feature on
    each spell that fits (a pool-backed one only while that pool has a maximum above 0); count 1 unmarks the other spell
    of that level, a higher count takes the lowest free number or warns that all are taken (`spellChoiceToggle`).
    `flag` may not be one the system writes or reads on Items (`RESERVED_SPELL_FLAGS`: `grantedBy`, `source`,
    `training`, `freeCast`, `conversion`, `replaced`, `reactionPolicy`, `buildCost`, `spellChoice`, and the flags read
    from any active Item, such as `damageTwice`, `ignoresResistance`, `slotRecall`, `choiceFor`, so a marked spell never
    becomes that feature). Such a choice, or one with no levels or a bad count, fails explicitly at the boundary: an edit
    storing it is refused with its problem in words (`refuseBrokenSpellChoice`, Item `_preUpdate`), and on a stored or
    imported Item it is skipped where spells are read (`spellChoices`) and its feature is named on the actor sheet's
    broken-rules line (`spellChoiceProblem`), so the sheet still opens to fix it. The spells' marks are play data (pack-refresh KEPT_FLAGS keeps `arcanum`,
    `mastered`, `signature`; a homebrew flag is not refreshed onto a spell, which no pack copy carries anyway).
    - **Mystic Arcanum** gives a pool per spell level 6 to 9 (Warlock levels 11, 13, 15 and 17), recovered on a Long
      Rest: `{flag: "arcanum", levels: [6, 7, 8, 9], resourceId: "mystic-arcanum.{level}"}`. Live (before the shape was
      data): a Warlock 11 marked Disintegrate (then Eyebite, which unmarked it, then Disintegrate again) and cast it from
      the arcanum (1/1 to 0/1); Eyebite stayed unavailable, its pact slots being level 5.
    - **Spell Mastery (wizard 18)**: `{flag: "mastered", levels: [1, 2], costs: ["action"]}`, free at the spell's level.
    - **Signature Spells (wizard 20)**: `{flag: "signature", levels: [3], count: 2, resourceId: "signature-spell.{n}"}`,
      each from its own pool (1, Short or Long Rest; GrantResource rules on the feature).
  - **A feature's free cast (2026-10-31).** A feature with `flags.wildpath.freeCast: {spells, resourceId}` and that pool
    (a GrantResource on it) gives the named spells' slot choice one more branch, paid from the pool at the spell's own
    level (`withFreeCasts`). Faithful Steed: Find Steed once per Long Rest (`free-cast.faithful-steed`); its paladin class
    grants the spell, so it is always prepared.
    `fromFeatures: [<identifier>]` names the spells the features with those identifiers gave instead (the spell's
    `grantedBy` Item's identifier).
  - **A choice at each Long Rest that gives Items (2026-11-01, Q9).** An Action's `grantItems: {choiceId, class?,
    options: {<value>: {<level>: [uuid, ...]}}}` (action-definitions; runtime `grantChosenItems`, once it completes):
    the creature gets the rows of the option its `choiceId` choice picked up to its `class` level (every row without
    one), as compendium copies granted by the feature whose Trigger the Action is (or the Action Item), so they go with
    it and its spells are always prepared. What the other options gave before goes; what the chosen one gives already
    stays. 2024 Circle of the Land Spells: a `rest.completed` Trigger on `longRest` asks the land (Arid, Polar,
    Temperate, Tropical Land); the converter reads each land's table from the feature's description (its linked spells,
    by druid level), and the drivers map them to the Items they became (`mapGrantItems`). A druid 5 choosing Polar has
    Fog Cloud, Hold Person, Ray of Frost and Sleet Storm; Arid at the next Long Rest swaps them for Blur, Burning Hands,
    Fire Bolt and Fireball. 2024 Natural Recovery: `freeCast: {fromFeatures: ["circle-of-the-land-spells"]}` with
    `free-cast.natural-recovery` (1, Long Rest), so one level 1+ Circle Spell casts once without a slot, at its own
    level; another spell does not. The feature keeps the land chosen (`flags.wildpath.grantChoice.<choiceId>`), so the
    level-up dialog adds a new druid level's row at once (`grantItemsFor`), and asks the land when the feature first comes
    (a druid made at level 3 or higher, or one just taking the Circle).
  - **Items for a while (2026-12-29).** The same `grantItems` gives a batch each time its Action is used when it has any of
    `items: [uuid, ...]` (fixed Items, no choice), `quantity` (a whole number or a ValueExpression, its dice rolled),
    `lasts: {until: "shortRest" | "longRest"}` or `{value, units}` (rounds, minutes, hours, days), and `replaces: true`
    (a newer batch of this Action ends the earlier one): `grantItems: {items: ["Compendium..."], quantity: {type: "dice",
    number: 1, faces: 4}, lasts: {value: 1, units: "hours"}}`. Its choice may also be of compendium spells
    (`optionsFrom: {type: "compendiumSpells"}`, [action-configuration.md](action-configuration.md)), then with `choiceId`
    alone. `grantBatch` (foundry-v14-temporary-items) makes them: gear as one stack, another object as that many copies
    (at most 20), a spell or a creature's own Action once. An object is not `grantedBy` its feature, so it can be handed
    over; a spell is, so it is always prepared and stays. Items with an end carry it themselves
    (`flags.wildpath.temporary: {batch, of, until?, expires?}`), so a stack with an end joins no other, and one given
    away, stowed or dropped into the world still ends: the active GM looks for them in the whole world as world time
    passes and as their maker rests (a Long Rest ends "shortRest" too; the holder's rest counts once the maker is gone),
    before the rest's own Triggers give anew. The level-up dialog leaves such a grant alone.
    shortcut: the clock set back brings none back, and one moved into a compendium does not end.
- **The pool chosen pays.** A resource choice's option is paid from the pool it named (`resourceId` on the requirement),
  not from another pool with the same capability: Pact Magic slots chosen are not swapped for a level-1 slot.
- **One spell slot per turn (2026-12-28, Q163 (b)).** The `oneSpellSlotPerTurn` world setting, off by default.
  `slotTurnOf(actor)` gives the combat turn and whether a slot was cast with on it (`flags.wildpath.onceUsed.spell-slot`);
  `foundryActorSystemSnapshot` carries it as `slotTurn`, and `economyResourcesFromActorResources` then lets no slot pool
  pay for an Action tagged `spell` or `smite` (`SLOT_CAST_TAGS`). The bar, its tooltip, the dialog, the reaction offers
  and the commit all read those resources, so they agree. Sorcery Points made from a slot, and a branch that costs no
  slot (a free cast, a free smite), are not touched.
  - The slot is recorded with its payment, in the same transaction (`castsWithSlot`), and by a counter that wastes it. A
    slot not expended (Counterspell, Boon of Spell Recall) does not count.
  - A spell being cast is paid for at its end, so until then its caster's reactions see its slot as used (`casting`,
    foundryActionReactionServices).
  - `flags.wildpath.slotSpellTurn` is another record: spells other than a smite, which the 2014 smite reads.

The ruleset lives in one module (`helpers/spellcasting.mts`), so another ruleset replaces that module
rather than branching inside callers (AGENTS §10).

Live (Quench, 14.369): a Wizard 3 / Paladin 3 is level 6 with the Wizard as its original class. It is
caster level 5, with slot pools of 4, 3 and 2 created full. Adding Paladin levels and a Cleric level
raised it to caster level 7 and added the level-4 slot pool.

Live (two browsers, 14.369): QA Caster as a Warlock 5 had "Pact Magic slots" 2/2 (Short Rest). Player1's Hex offered a
level-1 slot, a level-2 slot and Pact Magic slots once; the pact slot paid (2 to 1). Magical Cunning brought it back to
2/2 and spent its use; with both spent, a Short Rest refilled them and left the level-1 slot and Magical Cunning spent.
A Wizard 3 beside it was caster level 3 with its own slots, the pact slots unchanged.

## Transformations

Approved by the maintainer on 2026-10-14. The creature keeps its feats, the properties of the items that
still apply, and similar.

`WildPathActor#transform(form, {takes, keepItemTypes})` takes a form, which is another Actor's stat
block:

- **Statistics from the form.** The form provides the statistics listed in `takes`. The default is Wild
  Shape's: the physical abilities (Might, Agility, Fortitude), Armor Class and speed. Each is read from
  the form's own data in preparation, so modifiers still apply on top.
- **What the creature keeps.** Its own Items of the kept types (features and gear by default) keep
  contributing: its feats and the properties of its gear. A policy can narrow this, for example
  `keepItemTypes: ["feature"]` when gear melds into the form.
- **Its own weapons** (2026-12-31, `weaponLostToForm`, helpers/transformations.mts). A weapon attack is an Action Item, so a form keeps its creature's own
  only with `action` in `keepItemTypes` (the Vampire's bat); an Unarmed Strike (tagged `unarmed`: Martial Arts) comes from a feature and stays with a form that keeps
  features. One lost to the form is off the action bar, with its weapon actions (their uses are kept, so a form gives none back), and is
  no Opportunity Attack, no click's or compelled attack and no weapon to choose (Dip). The sheet lists it and can still use it. Nothing is written: all of
  it is back as the form ends. Actions that are no weapon attack stay.
- **What the form adds.** Copies of the form's features and Actions are added while transformed, so its
  attacks are usable through the normal Action runtime.
- **The effect.** It is an ordinary effect, "Transformed: <form>", whose `flags.wildpath.transformation`
  holds the policy.
- **Ending it.** `revertTransformation()` removes the effect and the copies. Deleting the effect directly
  removes the copies too.
- **What does not change.** Health is not replaced, except with `hitPoints: "form"` (below). 2024 Wild Shape and
  Polymorph grant temporary hit points instead, which is a separate effect.

- **Token size.** The creature's Tokens on every Scene take the form's size (its prototype Token's width and
  height), and reverting restores each one's own. A resize is a V14 `displace` movement, which the movement
  authority approves as a pure resize without cost.
- **From an Action** (2026-10-14). An ActionDefinition's `transform` names exactly one of:
  - `formRef`, a fixed form;
  - `choiceId`, a configuration choice whose options are the forms. Wild Shape is a `select-one` choice of
    form uuids, and the authority holds the answer to those options.
  - `formFrom: "target"` (wave D B13), its target's body: the Action's user takes the form of the first target that
    failed its save (`outcomeTargets(state, definition, "failure")[0]`; with no save, its first target), that Token's
    own Actor, synthetic or not, on its user's Scene. If every target made its save (or its rules left it Unaffected),
    nothing happens; if a target failed but its body cannot be found, the GM is told (`FormMissing`). The Action must
    be `targeting.type: "single"` with one target and no `attack` (a miss would not stop it), and `targets` (it is not
    a Polymorph of its targets) and `limits` (the authority's limits check reads a fixed or chosen form, not a
    declared target; a shortcut) are refused beside it. Everything else on a user's own form composes as it does for
    `formRef` (`takes`, `keepItemTypes`, `keepsSpellcasting`, `status`, `duration`, `concentration`,
    `temporaryHealth`). Polymorph's Challenge Rating and `transformed` immunity checks do not apply, since the target's
    shape does not change. Users: Magic Jar's Possess Humanoid (wave D MJ1, `copies: []`, below); planned: the SRD
    Ghost's Possession (still a save giving Incapacitated, tagged `possession`); a homebrew "Steal Shape" with no save and
    the default copies.
  - `revert: true`.

  When the Action completes, the GM applies it to the Action's creature (`applyActionTransformation`). The card is posted
  before that, so a chat line of its own names the form (`noteForms`), read by whoever may read the card; that of a creature
  players can't see goes to the GMs. A body taken (`formFrom`) is the target the card already names.

  `copies` (any form source) lists the form's Item types the creature gets copies of; the default is
  `["feature", "action"]`, as before. `copies: []` copies nothing, for a possession where "you otherwise keep your game
  statistics". It is read once, when the form is taken, and is not stored on the transformation.

  A form that changes only size and Speed (2026-12-27, the converter's `speedForm`: the SRD Vampire's Shape-Shift into a
  bat) is a fixed form with `takes: ["resources.movement.base"]`, `copies: []`, `keepItemTypes: ["feature", "gear",
  "action"]`, `keepsSpellcasting: true` and a `status`. The creature's Traits feature, while that status is on, gives the form's
  Fly Speed and makes its Climb, Swim and Burrow Speeds 0 (standing rules on an Action Item are never read). An Action named "(Vampire Form Only)" `requires` the
  status to be off. A Revert Action ends it. The mist form, sunlight and running water, and not speaking are by hand.

  `hitPoints: "fresh"` (2026-12-29) gives a creature in a fixed or chosen form a pool of its own, as large as the form's
  maximum: its own Hit Points come back when the form ends or that pool is empty (damage past 0 is lost), and the form, a
  stat block, is never written to: `{formRef: "Actor.x", hitPoints: "fresh"}`.

  `hitPoints: "form"` (wave D B14) makes the body's Hit Points its creature's, for a possession whose "Hit Points are
  replaced by the creature's". It needs `formFrom: "target"` and no `temporaryHealth`: the Hit Points left are written
  back to the body when it ends, so a fixed or chosen form, a stat block many creatures share, is refused (a shortcut; a
  Wild Shape that uses the beast's own Hit Points would take a fresh pool each time instead).
  - **Taking the body.** `transform` stores on the transformation `hitPoints: {own: {value, temp}, max}`: the
    creature's own current and Temporary Hit Points, and the body's prepared maximum. It then writes the body's current
    and Temporary Hit Points onto the creature with `{wildpath: {notHealing: true}}`, so a `healing` cap of 0 (Chill
    Touch on the caster) does not stop it.
  - **While it lasts.** Preparation (`#finalizeResources`) uses the stored `max` as the creature's Hit Point maximum,
    under its resource caps; it reads no form, so it holds after a reload. Damage and healing change the creature's own
    stored Hit Points, which are the body's. Shortcut: the creature's own Modifiers and factors on its health maximum
    (Aid cast on the possessed body) do not reach it.
  - **The release, once per ending, before the deletion.** `WildPathActiveEffect._preDeleteOperation` runs on the client
    deleting the effect, however it is deleted (a revert, the sheet, V14 expiry, its concentration ending, a new
    transform), and V14 awaits it before the deletion is sent. There `WildPathActor#releaseForm(effect)` reads the Hit
    Points left (the creature's `_source`) and writes `own` back onto the creature as no healing, so whoever deleted it
    goes on with the creature restored (a transform right after stores the creature's own, not the body's). The body
    gets what is left, as no healing, from the same client when it owns the body (`giveFormBack`). Otherwise the Hit
    Points left ride in the deletion's operation (`wildpath.formLeft.<effect id>`, as V14's own Combatant adds
    `combatTurn`), and the active GM's `deleteActiveEffect` hook gives them to the body. A body that is gone is told to
    the GM (`FormGone`). The body is given them only while it names this possession: `transform`, run by the GM from an
    Action's `afterCompleted`, writes `flags.wildpath.possessedBy` (the effect's uuid) on the body for `hitPoints: "form"`
    or `inPlace`, so an effect a player writes on its own creature naming another Actor gets nothing from the GM's hook
    (the mark is left on the body after it ends, replaced by the next possession). With no active GM connected, a body the deleting client does not own is not given its Hit
    Points back, and the GM sets them by hand.
  - **Conditions laid on the body (live round 11, MJ1).** With its Hit Points, the body is given what its creature
    gained while riding it, told by V14's `_stats.createdTime` later than the transformation's: every condition
    (`type: "condition"`: a bite's Prone, a Hold Person's Paralyzed) and every custom effect another creature gave it (its
    `conditionEffect.sourceRef`/`originRef` naming no creature of its own, `effectsFrom`: a Slow's Slowed, a Ray of
    Enfeeblement). `giveFormConditions`, from `giveFormBack` on the same client and path, copies each onto the body as it
    is (its source, escape DC and concentration kept, so the concentration still ends it there) and deletes it from the
    creature with `{wildpath: {ended: false}}`, no ending (so a moved Blinded is no cure for Sight Rot either). The
    creature's own effects from before it took the body stay with it, as do the custom effects it gave itself (its own
    Bless) and a source-less one. Shortcuts: an effect updated in place during the ride (a level added to an Exhaustion
    from before, a same-source condition refreshed) stays with the creature; a stacking condition the body already has
    gets a second effect, not added levels.
  - **The body drops at 0 (wave D B15).** Damage that brings a creature in a `hitPoints: "form"` form to 0 is not put
    through its own dying rule (dying-and-death.md): the active GM's dying adapter (`afterPlans`, `dropForm`) reverts
    it, so it has its own Hit Points back and the body is given the 0 (the damage past 0 stays with the body); the body
    then takes the drop under its own rule (an NPC dies, raising `creature.died`; one that makes death saves falls
    Unconscious; massive damage against the maximum it lent kills either); last, the creature's `form.dropped` Triggers
    run (rule-elements.md). The creature makes no death save. A body that died counts among the Action's killed and
    settles with them (`settleDeaths`); from a condition's damage at turn start it settles at once.
  - **Limits.** Damage or healing dealt to the body's own Token while it is ridden is overwritten by the release; a
    possession whose body stands aside (`inPlace`, below, with a status that `removes` it) puts that Token on its own
    plane, out of reach. Taking the body's Temporary Hit Points is still stopped by a `temporaryHealth` cap of 0 on the creature (a swarm).
    Once the body has dropped, further damage the same Action planned for the creature (a second ray) is not carried to
    the body (a shortcut: a body that makes death saves misses that failed save). Only the dropping hit's damage is
    recorded against the body's own Regeneration, and the body's own `damage.taken` Triggers and drop-to-0 rescues do
    not run.
  - Users: Magic Jar's Possess Humanoid (wave D MJ1). Planned: the SRD Ghost's Possession (its possession lasts until the
    body drops to 0, and damage hits the target's Hit Points), and the premium Intellect Devourer's Body Thief.

  `inPlace: true` (wave D B16) is a possession whose creature stands in its body's place while it rides it, and puts both
  back when it ends. It needs `formFrom: "target"` on an Action with `swap: true`: the Action's own swap trades the two
  Tokens once it resolves (after the transform), so the creature's Token stands where the body was and the body's Token
  holds the space the creature left.
  - **Recorded.** `applyActionTransformation` passes `inPlace: {tokenUuid, formTokenUuid, formEffectGroup, from}` to
    `transform`, stored on the transformation as it is: the user's acting Token, the body's Token, the
    `effectGroupKey` (`<Action id>|<giver ref>`) of the effects that use gave the body, read from the body's own effects
    by the Action's id and its giver, so they are found again without naming them (null with none), and where the acting
    Token stood before the swap (`{x, y}`), where the body's Token stands once the swap has run.
  - **Hidden by data, not by it.** The body is hidden and kept out of targeting, areas, occupancy and cover by an effect
    the same Action gives it whose status `removes` it (`trapped`, or another; rule-elements.md "Removed from the scene"), in
    that group. `inPlace` keeps no record of its own of the hide.
  - **Ending it** (`WildPathActor#releasePlace`, on the active GM only, however it ends; only for a body that names this
    possession, `possessedBy` above, and only the creature's own Tokens, as the effect's flags are its owner's to edit):
    the creature's Tokens get their own size back first (so a Large body's footprint does not refuse the swap), then, if the body's Token still
    stands at `from` (a forward swap refused, or never run after a failed check, leaves both where they are), the two
    Tokens trade back (`swapTokens`, each a Blink), so the creature returns to the space the body's Token held and the body stands where
    the creature last was; then the group's effects are deleted as an ordinary ending, so their own `effect.ended`
    Triggers run and the status that hid the body ends, which brings it back there. The active GM's own deletion does it
    in `_preDeleteOperation`, awaited before the deletion is sent, so a revert it awaits (the body dropping at 0) goes on
    with both back; another client's deletion leaves it to the active GM's `deleteActiveEffect` hook (only for another
    user's deletion, so it never runs twice). A swap back refused (a creature now stands in the space the creature left,
    since the hidden body holds none) moves neither and tells the GM (`FormPlaceTaken`); the group still ends. Two
    swapping Tokens on different planes never refuse each other (`swapLandings`), so a creature ending its ride on the
    hidden body's square trades back; the body, shown there, is moved beside it by the removed adapter.
  - **How far (wave D B18).** `WildPathActor#formDistance` reads the record's two Tokens and measures between their
    footprints (`tokenDistance`, in feet): the Token riding the body and the body's own, which holds the space the
    creature left. Null without the record, or with either Token gone or on another Scene
    (shortcut: null is not "far", so a "more than 100 feet" `atLeast` never fires then). `requires` and automatic
    Triggers read it as `form.distance`, and `form.dropped` carries it as `distance`, measured before the revert
    (action-definitions.md, rule-elements.md). Users: Magic Jar's three 100-foot checks (Return from Host, the host-died
    save, the spell ending; wave D MJ1); a homebrew puppet body that must stay near its master.
  - **Limits.** A refused forward swap tells no one. The group ends only with `inPlace` (a possession that does not
    trade places ends nothing it gave the body). Ending a concentration whose effects an earlier holder's ending already
    ended skips them (`endSustained` reads each holder's effects again).
  - Users: Magic Jar's Possess Humanoid (wave D MJ1: dnd5e's Incapacitated and Trapped Soul with `trapped`). Planned:
    the premium Body Thief, and a homebrew body-riding curse. Not the SRD Ghost's Possession: its body stays in sight and the ghost
    reappears within 5 ft of the body, not in the space it left.

  **Magic Jar, as converted (2026-11-22, wave D MJ1; the converter's ACTIONS_BY_HAND rows).**
  - Cast and Transfer Soul binds a gear Item of the caster's (`optionsFrom: {type: "gear", kinds: ["other"]}`,
    `enchant` key `magic-jar`, no `limit`: an older binding passing one would end as a real ending, its Trigger
    ending the new cast's state), whose binding's `effect.ended` Trigger ends the caster's state
    (`ends: {statuses: ["magic-jar-vessel"]}`), and gives the caster that state, "Magic Jar" (`magic-jar-vessel`):
    movement and Reaction capped at 0 and a Forbid on every Action but `spell:magic-jar`, both while it is not in a
    host. Its own `requires` bars a second cast meanwhile.
  - Possess Humanoid needs that state, no possession and a seen Humanoid in range (`eligibleTargetInRange`); it is the
    possession above (`formFrom`, `copies: []`, `hitPoints: "form"`, `inPlace` with `swap`, status
    `magic-jar-possessing`, keeping spellcasting and every Item type but gear; the body's Might, Agility, Fortitude and
    Speed), gives the body Trapped beside dnd5e's Incapacitated and still body, and on a success 24 hours Unaffected by
    `spell:magic-jar` (Q145 (e)). Return from Host reverts, in a host within 100 feet of the container.
  - The state's Triggers, each gated by its Trigger's predicate (a Trigger's Action skips `requires`): ending it reverts
    a possession (Dead too past 100 feet of the body) and ends the container's binding (`ends: {enchantments:
    ["magic-jar"]}`), so a container kept after the spell (Q145 (c)) is none: losing it later, or a recast into another,
    ends nothing; `form.dropped` with `died` asks the host-died save (Dead past 100 feet). A host that fell Unconscious
    (`died: false`) only sends the soul back to the container.
  - By hand (its conversion note, Q145 defaults): the empty body, the host's senses and Hit Point Dice, a host soul's
    death when the container is destroyed, Magic Circle's ward, returning from the container to the caster's body (the
    GM or its player ends its "Magic Jar" effect), and destroying the container when the spell ends.

  **After a reload.** `transform` stores what the form gives on the transformation (`statistics`, optional: `[path,
  value]` pairs, the form's own stored values for each of `takes`), and preparation reads those. So a compendium form
  needs no cached document, and a later edit of the form reaches the creature when it takes it again. A transformation
  from before 2026-12-27 has none and still reads its form with `fromUuidSync`. For those, Foundry prepares world documents while a lazy Token delta's Actor cannot be read
  (`TokenDocument._preventActorDeltaAccess`, released at the end of `Game#initializeDocuments`), so a world creature
  whose form is a Token's Actor misses its form's statistics at load. The `ready` hook calls `reset()` once, on every
  client, on each world creature whose `formRef` names a Token's Actor (`tokenFormCreatures`). A synthetic creature is
  prepared lazily after that guard is released and needs no reset.

```js
{transform: {choiceId: "form"}, costs: {allOf: [{capability: "bonus-action", amount: 1}]},
 configuration: [{id: "form", type: "select-one", label: "Form", required: true,
   options: [{id: "Actor.bear", label: "Bear"}, {id: "Actor.wolf", label: "Wolf"}]}]}
```

Live (two browsers, 14.369): Player1's druid used Wild Shape and picked Bear in the configuration dialog. The
druid took Might 19, its Token became 2×2 and the Bonus Action was spent. A Revert Action restored Might 8 and
the 1×1 Token.

- **No spellcasting (2024 Wild Shape and Polymorph).** While transformed, the creature can't use an Action
  tagged `spell`, and the authority refuses it. Spells it cast before go on: their lasting areas run as
  authority Actions, which are not refused. Live (GM browser, 14.369): a transformed druid's spell was
  refused with "A transformed creature can't cast spells.", and its other Action and the same spell after
  reverting went through.

- **Within its level's limits (2026-10-19, Wild Shape's transformation by the 2014 rules, the maintainer's choice).** `limits: {class, rows:
  {level: {cr, fly, swim}}}` caps the form by that class's level: the row at or below it gives the highest Challenge
  Rating and whether a Fly or Swim Speed (a `GrantMovement` rule on the form) is allowed; a row without `swim` allows it.
  A form beyond them is refused when the Action is used, before anything is paid (`formBeyondLimits`). With
  `temporaryHealth: "form"` the creature gains the form's Hit Points as Temporary Hit Points and reverts once they are
  gone; damage beyond them reaches its own Hit Points, which is the 2014 carry-over. Reverting clears what is left.
  Live (two browsers, 14.369): Player1's level-2 druid was refused a Constrictor Snake ("has a Swim Speed, not allowed at
  druid level 2") with nothing spent; a Wolf (then an Action; Wild Shape is a Bonus Action again since) took a use, gave 11 Temporary Hit Points and
  Might 14 while its Intellect 16 stayed, a Short Rest refilled both uses, and Wild Shape (Revert) restored Might 10.
- **Its hours and its own Hit Points (2026-10-21).** `duration: {class, perLevel, units}` gives the form a duration,
  a share of that class's level rounded down (Wild Shape: half the druid level, in hours); V14 expires it and the
  creature reverts. Healing in a `temporaryHealth: "form"` form heals the form (its Temporary Hit Points) up to the
  form's Hit Points (`formHealth` on the transformation, in the creature's snapshot), not the druid's own. Live: a
  Wolf form lasted 2 hours with 11 Hit Points, and its expiry reverted it, its copies and its Hit Points gone. The
  maintainer's rules choice stays: every eligible Beast is offered; that the druid has seen it is the player's to keep.

- **On its targets (2026-10-19, 2024 Polymorph).** A `transform` with `targets: true` transforms each creature that
  failed the Action's save, not its user. The form must not have a Challenge Rating above the creature's own (or its
  level); otherwise the GM is told and nothing changes. With `temporaryHealth: "form"` the creature gains the form's
  Hit Points as Temporary Hit Points, and the transformation ends once they are gone (any left vanish when it ends).
  With `concentration: true` the transformation effect names its caster's Token, so it ends with that concentration
  (`sustainedEffects`), and casting it starts concentration. Polymorph takes all six abilities, AC and Speed, and keeps
  none of the creature's own Items.
  Live (two browsers): Player1's QA Caster used the Wand of Polymorph on the Bandit Captain and chose Brown Bear (CR 1)
  from 92 SRD Beasts. On a failed save the Captain became 2×2 with Might 17, Wits 13, AC 11, 22 Temporary Hit Points
  and the Bear's Multiattack, Bite and Claw. Its Temporary Hit Points reaching 0 reverted it; so did the caster's
  next concentration spell (Bless), which also cleared the Temporary Hit Points left. The wand's charge went 7 to 6.

- **Its user's own form, keeping its spellcasting (2026-11-07, 2024 Shapechange).** `keepsSpellcasting: true` is kept on the
  transformation and lifts the "transformed can't cast spells" refusal. A feature the creature keeps in its form can lift
  that refusal for some spells instead (an `Allow` rule, rule-elements.md: 2024 Beast Spells, but for costly Material
  components). `limits: {challenge: "self"}` refuses, before
  anything is paid, a form whose Challenge Rating is above its user's level (else its Challenge Rating). On its user
  (no `targets`), `concentration: true` names the user's Token, so the form ends with that concentration, and
  `duration: {value, units}` without a `class` is a fixed duration (Shapechange's hour). With `temporaryHealth: "form"`
  and `untilTemporaryHealthLost: false` the form's Hit Points come as Temporary Hit Points that vanish when it ends
  (`temporaryHealthVanishes` on the transformation, the amount given; a larger pool, kept or gained in the form, is
  another source's and stays) but whose loss does not end it. The converter's `SELF_TRANSFORM`
  table offers every converted creature but a Construct or an Undead (a stat block without a creature type of its own,
  an Arcane Eye, is no form). A stat block's copy reads its limit: "Beast or Humanoid form only" keeps those types,
  "no Temporary Hit Points" and "no Concentration" drop them (the metallic dragons, the Couatl, the Deva). By hand:
  shape-shifting into another form with a Magic action is a recast (a slot for a caster with slots); having seen the
  creature and whether equipment falls or melds are the player's to keep, as with Wild Shape. Nothing checked in live
  Foundry yet.

- **A form's status (2026-11-21, Q58).** An optional `status` on a `transform` (a status id) goes on its
  transformation effect's `statuses`, on its user or each creature it transforms, so the creature has that status while
  the form lasts and loses it when the form ends or another replaces it. Anything gated on a status reads it: a Trigger's
  `whileStatus`, a rule's predicate on its creature's conditions. The converter gives Wild Shape `status: "wild-shape"`
  (`featureStatus` of its name) and nothing else, so Lunar Form's "a target you hit with a Wild Shape form's attack"
  (rule-elements.md) is offered in Wild Shape and never in Polymorph. Other uses: a homebrew form's own riders or
  Armor Class while it lasts, a "polymorphed" marker on a spell's targets.

- **Willing targets, a fixed cap, True Polymorph (2026-12-06, gap cluster fw-transform).** Three additions to `targets: true`,
  each optional:
  - **No save: every target.** The creatures it transforms are `rolledTargets(state, definition, "failure")`: those that
    failed its save, an attack's those it hit, or with neither every target it resolved. A target left out of the save
    (`TARGET_SKIPPED`) is not one that failed, which the loop counted before.
  - **`limits: {challenge: <number>}`** caps the form's Challenge Rating at that number (`formBeyondLimits`, refused before
    anything is paid, beside `"self"`), and for its targets replaces Polymorph's cap of each creature's own Challenge
    Rating or level, so a level 1 creature may take a CR 4 form. Validation takes `"self"` or a number of 0 or more.
  - **`duration` (`{value, units}` or `{class, perLevel}`, its user's class level) and `untilTemporaryHealthLost: false`**
    reach its targets as they reach its user's own form: the form expires, and its Temporary Hit Points vanish when it
    ends rather than ending it.
  - **A willing creature's save.** The save context carries `save.allied`: the saver's Token is the user's own or of its
    disposition (`alliedTokens`; a neutral one is not). An Action's `save.rollOutcomes` reads it, so "An unwilling creature
    can make a Wisdom saving throw" is `{type: "RollOutcome", data: {domains: ["save"], outcome: "automatic-failure"},
    predicate: {equals: {path: "save.allied", value: true}}}` (the converter's `unwillingSaveOutcomes`, on any save whose
    text says so: True Polymorph, Enlarge/Reduce, Levitate, Resilient Sphere, Plane Shift). shortcut: an ally is not asked
    whether it is willing, as `targeting.notHostile` does not ask; a neutral creature makes the save (its willingness is
    unknown), though `notHostile` lets a no-save spell such as Animal Shapes target it.
  - **As converted.** 2024 True Polymorph is a `TRANSFORM_ON_FAILURE` row over every converted creature (`forms: "any"`,
    the choice labelled Creature): all six abilities, AC and Speed, none of its Items, the form's Hit Points as Temporary
    Hit Points that vanish when it ends, its concentration, and the willing save above. 2024 Animal Shapes is a
    `TARGETS_TRANSFORM` row: any number of willing targets within range (`notHostile`, its "willing creatures"), no save,
    the Beasts of CR 4 or lower and Large or smaller (`creatureFormsOf` now keeps each form's `size`), `limits:
    {challenge: 4}`, 24 hours, its Temporary Hit Points not ending it, keeping its Intelligence, Wisdom, Charisma and
    features. By hand (their notes): True Polymorph's object forms and its lasting until dispelled after a full hour's
    Concentration (that concentration ending at the hour ends it); Animal Shapes' different form for each target, the
    later Magic action reshaping them, and ending it as a Bonus Action. Nothing checked in live Foundry.

Not yet:

- True Polymorph's object forms (an object into a creature, a creature into an object) and its permanence, a choice of
  form per target, and what a creature may do in its form (speech).

Live (two browsers, 14.369): Player1 turned their Shifter into a Bear, which gave Might 18 and AC 13, and
used the copied Bite through the GM's authority. The goblin went from 20 to 15, the Action was spent and a
card posted. Reverting restored Might 8 and removed the Bite. In Quench, the creature's own +1 AC feat kept
counting on the form's AC, and its own Intellect stayed.

## Trading one pool for another (2026-10-19)

The converter reads dnd5e's consumption targets generically (`consumptionDefinition`):
- **What it spends** is a cost on the pool each target names: the item's own, or another feature's by its name. Dragon
  Wings' Restore Use costs 3 Sorcery Points, not 3 of its own uses.
- **What it gives back** becomes `restores`, refused while full. A formula is worked out for the creature
  (`amountExpression`).
- **Its own uses**, when no activity of it spends them, are one more cost on an activity spending another feature's
  pool (Hand of Ultimate Mercy), never on the one giving them back (Beguiling Magic's Recharge with Inspiration). That
  other pool, spent by a use beside a sibling that spends it to give the own uses back (dnd5e's 2024 Beguiling Magic
  save), is only what refills them: the use costs its own use alone (2026-11-14).
- **A spell slot it spends** is a slot choice from that level up. A target scaled with it gives back the slot's level
  (Regain Sorcery Points).
- **A spell slot it gives back by level** is a choice of level, each option costing what its scaled targets say at that
  level. Font of Magic's 2/3/5/6/7 comes from dnd5e's own formula, which replaces the hand-written table.

An activity that trades one pool for another, all of it converted, is an Action even though dnd5e leaves it passive.
This covers:
- Font of Inspiration's Recharge with Spell Slot;
- Wild Resurgence, both ways;
- Recharge with Rage;
- Restore Use for Dragon Wings and Holy Nimbus;
- Regain Use for Hurl Through Hell and Clairvoyant Combatant, spending a Pact Magic slot;
- Sorcery Incarnate;
- Sorcerous Restoration;
- Pearl of Power;
- Font of Magic.

A Pact Magic slot target (`attribute` `spells.pact.value`) is the `spell-slot.pact` pool: spent as a cost, or given back
as a restore (a Rod of the Pact Keeper's Regain Spell Slot). Its text's "without expending a spell slot" (Pact of the
Chain) still spends nothing, and Magical Cunning's half of its slots back stays its own restore. Rolled give-backs (Bag of Beans), amounts chosen when used (Ioun Stone of Reserve) and a spell's own
bookkeeping uses stay notes. Arcane Recovery and Natural Recovery stay manual. Live (two browsers, 14.369): QA Caster
with Wild Resurgence and 0 of 2 Wild Shape used Regain Wild Shape twice, each spending a level-1 slot. The third use, with
Wild Shape full, was refused (`RESOURCE_FULL`).

## Recharges when Initiative is rolled (2026-10-19)

An activity used "when you roll Initiative" that gives a pool back converts to an automatic `Trigger` on its feature
(`initiativeTrigger`): kind `automation`, event `initiative.rolled`, with an inline Action of its costs and restores.
Its predicate requires a pool it gives back below its maximum (`poolBelowMax`) and its own uses not spent
(`not: {poolEmpty}`). It covers:
- **Persistent Rage:** all Rage, once per Long Rest;
- **Uncanny Metabolism:** all Focus Points and a heal of Martial Arts die + monk level, once per Long Rest;
- **Archdruid:** one Wild Shape use.

Persistent Rage's "@scale.barbarian.rage" names the class's `rages` table (`SCALE_ALIASES`).

**"You can" (2026-10-20).** Its Action has a required choice `use`: "Use it" or "Not now" (the configuration effect
`decline`: the Action does nothing and costs nothing; action-configuration.md lists what it keeps). The dispatcher reads
its Item's reaction setting:
- Never: not used.
- Always: used without asking (`configuration: {choices: {use: "use"}}`).
- Ask (the default): the authority asks its controller.

Live (two browsers, 14.369): QA Caster with Persistent Rage and 0 Rage rolled initiative. Player1 was asked; "Not now"
spent nothing, and "Use it" spent Persistent Rage's use.

Live (two browsers, 14.369): QA Caster as a level-15 barbarian with 0 of 5 Rage rolled initiative, and Rage went to 5
while Persistent Rage's use was spent. In a second combat, with Rage at 0 again, nothing happened.

## Monk: Martial Arts, Flurry of Blows, Open Hand Technique (2026-10-20)

- **Martial Arts** brings three Unarmed Strikes (`flags.wildpath.grants`; the class grants the feature alone). Each is
  the common Unarmed Strike with the `finesse` property (the better of Might and Agility) and the Martial Arts die (a
  table by monk level). They differ in cost:
  - "Unarmed Strike": the Action, payable from Extra Attack;
  - "Bonus Unarmed Strike": a Bonus Action;
  - "Flurry of Blows Strike": one use of the `flurry-of-blows` pool, tagged `unarmed` and `flurry` (an Unarmed Strike
    to Hand of Harm; Grappler's Punch and Grab skips `flurry`, which is no Attack action).
- **Flurry of Blows** costs a Bonus Action and 1 Focus Point, and restores that pool: 2 strikes, 3 from monk level 10.
  The pool starts empty and empties at the start of each turn.
- **Open Hand Technique:** a hit of a strike tagged `flurry` offers Addle, Push or Topple (`OWN_HIT`), one per hit:
  - Addle: the `no-opportunity-attacks` status;
  - Push: a Strength save, or pushed 15 ft;
  - Topple: a Dexterity save, or Prone.
- **Converter:** the Barbarian's and Monk's unlicensed Unarmed Strike grants are dropped without a note; every creature
  has the common Unarmed Strike.
- **Heightened Focus (monk 10).** Flurry's third strike and Patient Defense's Temporary Hit Points are rows of Monk's
  Focus's Actions. Its carrying Step of the Wind is an Action of its own, "Heightened Focus (Step of the Wind)" (a Bonus
  Action and a Focus Point): the monk is Disengaged and Dashing (`appliesTo: "source"`), and one creature within 5 ft,
  Large or smaller, is Carried until the end of the monk's turn. The active GM walks a Carried creature along its
  carrier's moves ([movement paths](movement-paths.md#carrying-a-creature-2026-10-31)).
- **shortcuts:** Step of the Wind's doubled jump distance is by hand, as
  is Push's Size limit.
- **Live (two browsers, 14.369):** QA Caster as monk 5 used Flurry of Blows (Bonus Action, Focus 5 to 4, 2 strikes).
  A Flurry strike hit the Bandit Captain for 1d8. Open Hand offered Addle, Push and Topple, and Player1 chose Topple;
  the Captain saved.

## Extra weapon damage (2026-10-20)

- **Colossus Slayer (Hunter's Prey):** an `ExtraDamage` of 1d8 on `damage.weapon`, once a turn, while
  `attack.targetDamaged` (a new attack fact: the target is missing Hit Points). The
  Hunter keeps it until it uses Hunter's Prey (Choose), once a Short or Long Rest, which keeps Colossus Slayer or Horde
  Breaker as an effect on it. Horde Breaker is an `AttackOpening` (rule-elements.md, "An attack that opens another").
- **Frenzy:** an `ExtraDamage` of its Rage Damage in d6s on `damage.weapon`, once a turn, for a Might attack while
  `raging` and `reckless`. Rage's effect is now the `raging` status.
- Divine Strike, Primal Strike and Lifedrinker are own-hit offers (reactions.md).

## Spell damage and healing riders (2026-10-20)

A converted spell's tags say what it is:
- `cantrip` at level 0;
- `school:<name>` (dnd5e's `evo` becomes `school:evocation`);
- `damage:<type>` for each damage type it deals.

Its creature's rules read these tags:
- **Potent Spellcasting** (cleric, druid): Wisdom on `damage.spell` for `cantrip`. shortcut: any cantrip, not only its
  class's.
- **Improved Blessed Strikes** (cleric 14) with Potent Spellcasting: after a cantrip's damage, Temporary Hit Points of
  twice its Wisdom modifier to itself or a creature within 60 ft, picked as it is used (reactions.md, "A reaction's
  target chosen as it is used").
- **Empowered Evocation:** Intelligence on `damage.spell` for `school:evocation`, on one damage roll of the spell
  (`metadata.oneRoll`: the first hit's of Scorching Ray's rays, action-definitions.md "Repeatable targets").
- **Elemental Affinity:** an Action, used once, chooses Acid, Cold, Fire, Lightning or Poison. That type is a lasting
  effect: Resistance to it, and Charisma on `damage.spell` for `damage:<type>`, on one damage roll (`metadata.oneRoll`).
  shortcut: the choice is not tied to the
  Draconic ancestry.
- **Disciple of Life:** 2 + the slot's level on `healing.spell`, only when a slot was spent (rule-elements.md, "Healing
  and context"). Blessed Healer's self-heal is a Trigger on its own feature.
- **Overchannel (2026-11-01):** a choice on its wizard's spells of level 1+ that deal damage (`choiceFor.spell`), cast
  with a slot of level 1 to 5: the spell deals its maximum damage, and a use of its `overchannel` pool (20, back on a
  Long Rest) is spent. The first use since a Long Rest is free; each later one deals the wizard Necrotic damage that
  ignores Resistance and Immunity: 2d12 a slot level on the second use, 3d12 on the third, and so on
  (action-configuration.md, "Overchannel's effects"; action-resolution.md, "Damage to its own source").

Live (two browsers, 14.369): QA Caster with Wisdom 16, Potent Spellcasting and Disciple of Life. Player1's level-2 Cure
Wounds rolled "2d8 + 2d8 + 7": its Intelligence +3, plus 2 + 2. Sacred Flame on the Bandit Captain rolled "2d8 + 3".
With Empowered Evocation, Fire Bolt rolled "2d10 + 3" (Intelligence 16). After Elemental Affinity (Fire), with Presence
14, QA Caster had fire Resistance and Fire Bolt rolled "2d10 + 5".

## Training from its sources (2026-10-20)

A creature loses a skill, save, training or Weapon Mastery when it loses what gave it (the maintainer's rule). Each
source Item lists what it gives in `flags.wildpath.training`, as trait keys (`skills:x`, `expertise:x`, `saves:x`,
`armor:x`, `weapons:x`, `tools:x`, `masteries:x`):
- **Level-up** writes a step's grants and picks on the Item the step comes from (the class, its subclass, the species or
  the background), not on the creature.
- **Features and gear** carry them from conversion: dnd5e passive effects that add armor or weapon proficiency or a
  language (Divine Order: Protector `["weapons:martial", "armor:heavy"]`; Bracers of Archery `["weapons:longbow",
  "weapons:shortbow"]`; Helm of Telepathy `["languages:Telepathy (30 feet)"]`). Gear's count while it is equipped and,
  when it needs attunement, attuned. An effect a summon applies is the summoned creature's, not its holder's (the Onyx
  Dog's mastiff).
- **Derived.** The creature's prepared data (`data/actor/base.mjs`, before the scores are read) starts from its own
  values and merges every active Item's keys (`mergeTraining`): a skill proficient (Expertise for `expertise:`), a save
  proficient, a name added to a training list. Nothing is written, so deleting the Item takes it away.
- **Kept.** A source that expressly leaves its training with the creature lists it in `flags.wildpath.trainingPermanent`
  instead; it is written into the creature's own values when the Item is added. No SRD source uses it.
- **Sheet.** Skills, saves and training lists edit the creature's own values; what its Items give shows beside them
  ("from its features"), so saving the sheet never copies it in.
- No migration: what earlier level-ups wrote stays the creature's own.
- The extra cantrip (Thaumaturge, Magician) is a choice of the feature's own at level up.

Live (two browsers, 14.369): Player1 added Divine Order: Protector to QA Caster: heavy armor and martial weapons while
it was there, none once deleted, its own training untouched. The Acolyte background gave Insight, Religion and
calligrapher's tools (shown "from its features"; its own skills stayed untrained) and took them away when deleted. A
level-1 Rogue offered Expertise only once Stealth and Perception were picked in the same dialog; both became Expertise
(proficiency 2) on the Rogue, and deleting it removed them.

## Languages (2026-10-20)

A creature's languages are its `training.languages` (an optional list): dnd5e's keys (`common`, `elvish`, `deep`),
free text ("understands Common but can't speak"), and `telepathy`. `WILDPATH.LANGUAGES` lists the 2024 standard and
rare languages (dnd5e's "exotic" is WildPath's "rare"; Primordial's four dialects are their own).
- **Trait keys.** `languages:<key>` gives one; a choice pool `languages:standard:*`, `languages:rare:*` or
  `languages:*` offers the standard ones, the rare ones, or all. A step's grants are not offered again in its choices
  (the Acolyte's Common).
- **Sources.** Level-up writes them on the background, species or class that gives them, like other training; gear
  gives its own (above). A creature's stat block languages are its own.
- **Sheet.** A "Languages" training list, by their names (2026-10-20): a typed name is stored as its key ("Elvish" →
  `elvish`), free text as typed. What its rules give shows beside it ("Telepathy 30 ft.").
- **`GrantLanguage` (2026-10-20).** A RuleElement `{language, range?, spokenOnly?, writtenOnly?, understood?, bond?}`:
  - `language`: a language's key, `any` (Comprehend Languages, Tongues), `beasts` (Speak with Animals) or
    `telepathy`.
  - `range`: Telepathy's, in feet.
  - `spokenOnly`: only what is spoken. `writtenOnly` (2026-11-29, additive): only what is written (The Third Eye's
    Greater Comprehension, "read any language", which the converter reads from an effect's words). `understood`: what it says is understood by anyone with a language (Tongues).
    `bond`: only among creatures sharing the bond (Telepathic Bond).
  - It is read by `getGrantedLanguages`, and the rule builder has "A language".
  - Live: QA Caster with Elvish and Dwarvish, and a feature with Telepathy 30, showed "Elvish, Dwarvish" and "Telepathy
    30 ft."; typing "Elvish, Deep Speech, understands Common" stored `elvish`, `deep` and the text.
- **Conversion.** dnd5e's `languages:standard:elvish` is `languages:elvish`; creatures' `traits.languages` (value,
  custom text split at semicolons); gear's `system.traits.languages.*` adds.
  - **Telepathy (2026-10-20)** is a `GrantLanguage telepathy` rule with its range: a creature's (its communication
    range, or "telepathy 120 ft." text) and the Helm of Telepathy's (30 ft). "Telepathy 1 mile (works only with you)"
    stays text.
  - **Language spells (2026-10-20)**, by their effect's name (`LANGUAGE_EFFECTS`): Comprehend Languages `any`;
    Tongues `any`, spoken, understood by others; Speak with Animals `beasts`, spoken; Telepathic Bond `telepathy`,
    bonded. A spell or feature effect that adds a plain language gives it (Alter Self's Aquan).
  - 43 pack files.

Live (two browsers, 14.369): Player1 added the Acolyte to QA Caster: the dialog granted Common and offered the other
nine standard languages; Draconic and Elvish were recorded on the background, not the creature, and left with it. A
Helm of Telepathy gave "Telepathy (30 feet)" only once attuned. The Aboleth reads Deep Speech and Telepathy 120 ft.;
the Adult Red Dragon Common and Draconic.

## Small rules (2026-10-20)

- **Alert:** `flags.dnd5e.initiativeAlert` is a Modifier on `initiative` of the Proficiency Bonus. Its Initiative Swap is an
  Action with `swapInitiative` (action-definitions.md): free, on a creature not hostile to it, neither Incapacitated. Its pool
  of one use comes back when it rolls Initiative (`initiative.rolled`), and it is open until its first turn (`requires`
  `acted: false`), so an ally has time to roll too. shortcut: the ally's owner isn't asked.
- **Innate Sorcery:** its effect's +1 (`system.bonuses.spell.dc`) is a Modifier on `dc.spell`: the runtime adds its
  creature's `dc.spell` to the save DC of each spell it uses (`save.dcBonus`). Its Advantage on spell attack rolls is a
  RollMode added by hand (`tagsAny: ["spell"]`); an attack's roll mode now sees the Action's tags. Its effect's status is `innate-sorcery`, which Sorcery Incarnate and Arcane Apotheosis read ("Cast options"). shortcuts: any spell,
  not only Sorcerer spells; the odds on the action bar leave out the DC bonus. A Robe of the Archmagi's +2 uses the same.
- **Disciplined Survivor:** proficiency in every save, as training keys on the feature (`saves:*`, derived while it is
  there), and a reroll of a failed save for 1 Focus Point (test offers above).
- **Luck (halfling):** a free reroll of a natural 1 (test offers above).
- **Powerful Build:** Advantage on a check to end Grappled: the escape action's check names what it escapes
  (`check.escapes`), which a predicate reads. It also counts as one size larger for carrying (2026-10-22): a
  `carrying.size` Modifier doubles the size factor per step (helpers/carrying.mjs). Live: Might 16, 240 lb became 480.
- **Enlarge/Reduce (2026-10-23):** dnd5e's `system.traits.size` change is a `size` Modifier (+1, -1). A creature's size
  is its Token's squares, so the active GM resizes its Tokens while the Modifiers' total is not 0, keeping their own size
  in `flags.wildpath.ownSize`, and gives it back when they end (adapters/foundry-v14-token-size.mts). The resize is an
  unmeasured `displace` waypoint, which the movement authority approves as a resize. It never grows into another creature's
  space (2026-12-28, `roomToGrow`): it moves over, its own square still within it and never off the Scene (no shove: its rider stays on), or stays the largest size that fits. Its species' size counts: a Small
  creature enlarged is Medium, still 1 square. Live: QA Fighter grew to 2×2 and was 1×1 again when Enlarged ended;
  Reduced left it 1 square (Small). Reduced's 1d4 less weapon damage stays a note.

Live (two browsers, 14.369): QA Caster with Alert went from +0 to +2 Initiative, and with Disciplined Survivor had all
six saves proficient. Using Innate Sorcery, its Fire Bolt rolled 2d20kh, and as a Sorcerer 5 its Hold Person had DC 12
(8 + 3 + 0, plus 1). With Powerful Build, an Acrobatics check escaping Grappled had Advantage; escaping Restrained, or an
ordinary one, did not.

## Tireless (2026-10-20)

Tireless' "Decrease Exhaustion" is a `rest.completed` Trigger on its Item (`restTrigger`): a Short Rest
(`event.data.restType: "shortRest"`) takes one Exhaustion level off. Live (two browsers, 14.369): QA Caster with
Tireless and 2 Exhaustion took a Short Rest from Player1's client and had 1. This was the first live run of
`rest.completed`.

## Cantrip invocations, and the cantrip house rule (2026-10-20)

**House rule (the maintainer's):** a feature that changes a chosen cantrip applies to all of its creature's cantrips.
It matches the `cantrip` tag, never one spell.
- **Agonizing Blast:** its Charisma modifier on `damage.spell` for `cantrip`.
- **Repelling Blast:** an offer on any cantrip's attack hit that pushes the creature 10 ft (reactions.md).

Eldritch Spear is a `Modifier` on `range.spell`. Live (two browsers, 14.369): QA Caster's Fire Bolt with Agonizing Blast rolled
"2d10 + 3" (Presence 16), and Repelling Blast was offered on its hit.

## Dropping to 0 Hit Points (2026-10-20)

Relentless Endurance, Relentless Rage, Undead Fortitude (zombies) and Dark One's Blessing (rule-elements.md, "Dropping
to 0 Hit Points").

Live (two browsers, 14.369):
- **Relentless Endurance:** QA Caster at 3 HP took a 7 from the Bandit Captain's Scimitar and stayed at 1 HP, its use
  spent. The next hit dropped it.
- **Relentless Rage:** with physical dice, QA Caster as a raging level-11 barbarian took 11 force at 10 HP. Player1 was
  prompted "Die result (1d20)", entered 14 against DC 10, and QA Caster stayed up with a Relentless Rage use spent.
- **Undead Fortitude:** a Zombie at 3 HP took 11 force with digital dice. Saves of 8, 6 and 4 dropped it; a 16 against
  DC 16 kept it at 1 HP ("Undead Fortitude: stays up").
- **Dark One's Blessing:** QA Caster as a level-5 warlock dropped the hostile Captain with Fire Bolt and gained 5
  Temporary Hit Points.
- **Damage over time (2026-10-20):** QA Caster at 1 HP with Relentless Endurance and Bleeding started its round. It
  stayed at 1 HP, and the use was spent. With no use left, the next tick dropped it Unconscious.

## Dice on a failed d20 test (2026-10-20)

A feature flagged `flags.wildpath.testOffer: {pool, faces, tests, refundOnFail?}` adds its die to its creature's own
offer on a failed test of a listed kind (`check`, `attack`, `save`), paid with a use of `pool` (`withTestOffers`), or
`amount` uses (2014 Seeking Spell's 2 Sorcery Points; 2026-11-07):
- **Peerless Skill:** its Bardic Inspiration die (a table by bard level) on a check or attack roll, kept if the roll
  still fails;
- **Dark One's Own Luck:** a d10 on a check or save, from its own uses.

- **Stroke of Luck (2026-10-20):** `testOffer.setNatural: 20` on a check, save or attack. The failed roll becomes a
  natural 20, so an attack's is a critical hit; its use is spent (1 per Short Rest). shortcut: the card still shows the
  d20 as rolled. Live: QA Caster's Dagger missed with a 3; Stroke of Luck made it a critical hit (2d4), and the use was
  spent.

- **The same offer as a rule (2026-12-24):** a `TestOffer` RuleElement holds these keys, plus `spend` for an amount
  chosen when used (rule-elements.md, "TestOffer"). A creature's own offer can now also add a number (`add`,
  `addAbility`) or several dice (`number`), an ally's can set the d20 or make the attack hit, and a foe's can subtract a
  number.

- **Rerolls (2026-10-20):** `testOffer.reroll` offers a plain reroll of the d20. Disciplined Survivor's is a save, for 1
  Focus Point (its activity's pool). Halfling Luck's names no pool (free) and `natural: 1`: it is offered only when the
  d20 shows a 1 (`inspirationReroll` filters by natural). A reroll may carry its own `rollMode` and `bonus`
  (rolls.md). shortcut: like every test offer, only when the roll failed.
- **While a status (2026-10-31):** `testOffer.whileStatus` offers it only while its creature has that status. Fanatical
  Focus: `{tests: ["save"], reroll: true, pool: "fanatical-focus", whileStatus: "raging", bonus: <Rage Damage table>}`.
  Its pool of 1 is refilled by a free reaction to its creature's own Rage Action (a FEATURE_ACTIONS row whose definition
  `restores` it), so it is once per Rage. shortcut: a Rage begun without the Rage Action refills nothing.
- **Unless a status (2026-11-20):** `testOffer.unlessStatus`, a status id or a list of them, is never offered while its
  creature (its own roller, or an ally offer's bearer) has one of them. `whileStatus` asks the same creature (an ally
  offer's bearer too, since 2026-11-20). On a two-sided offer `whileStatus` may instead be `{allies, foes}` (2026-11-21,
  Q69): the side the roll falls on (its bearer's own or an ally's failure, or a foe's success) needs its own status, and a
  side left out needs none. The "succeed instead" rows carry
  `unlessStatus: "unconscious"` (Q22). Legendary Resistance and the other offers are unchanged (Q96 default).
- **Requires (2026-12-05):** `testOffer.requires`, a predicate over what an Action's `requires` sees of its bearer
  (requiresContext), offers it only while that holds (`offerItemCounts`, for its own and its allies' offers). The converter
  gives what a magic item made from a base item carries `{equals: {path: "enchantments.<key>", value: true}}`, so Luck
  Blade's Luck (a reroll of a failed D20 Test once per dawn, its activity's own pool) is offered only while its binding
  gives its benefits, as its Wish is used (Q43 (c)). Other plausible uses: an offer only while wearing no armor, or while
  a creature has a resource left.
- **A status its bearer gives (2026-11-21):** `testOffer.givenStatus: "<status id>"` makes the offer a thing its bearer
  hands out. A creature with an enabled effect giving that status from the bearer (its `sourceRef`) is offered it on its
  own failed roll, decides itself, and the bearer pays from its own pool (registered as a paying ally, so the commit
  writes to it). The bearer has it itself while it has such an effect from itself, and with `heldUntilGiven: true` (the
  talisman, Q100 (a) default) also while no creature has one from it. The giver is read from the effect (its `sourceRef`,
  else the giving Action's `originRef` once that Token is deleted), not from Tokens on the canvas, so it works when the
  bearer is on another Scene (Q100 (b) default). `withTestOffers` (option value `given-offer:<bearer uuid>:<item id>`). Other plausible uses: a lent charm, a
  blessing token, a companion's mark that a feature pays for.

- **Flash of Genius (Tasha's, 2026-10-20):** a ranged test offer with no `against`: any failed check or save, its own
  or an ally's within 30 ft (`withAllyTestOffers`, now on checks too). `addAbility: "intellect"` adds its modifier
  (`addFlat` in `inspirationReroll`), paid with a use and its Reaction (`reaction`). shortcut: "a creature you can see"
  is any ally in range. `add` (2026-11-01) adds a number or a value expression instead: a Sphinx of Wonder's Burst of
  Ingenuity (`add: 2`, 30 ft, a use and its Reaction).
- **Boon of Fate (2026-10-31):** a ranged test offer adding dice (`faces`, `number`: 2d4) to a failed D20 Test of its
  bearer or an ally within 60 feet, paid with its use, which a Short Rest or rolling Initiative restores (an automation
  Trigger on `initiative.rolled`). Its 2d4 penalty on a foe's success is its offer's foe side (`side: "both"`, below),
  seen or not (`unseen: true`: its text has no "you can see").
- **Succeed instead (2026-11-13):** `testOffer.succeed: true` on a save (since 2026-12-25 also a check with a known DC). The failed save becomes a success with no roll,
  through the save stage's `succeed-instead` override, the one Legendary Resistance uses. So it holds when the stage
  works the saves out again, it turns even an automatic failure (Stunned) into a success (Q22), and Legendary Resistance
  is not asked after it, but never while its creature is Unconscious (`unlessStatus`, above). The override names the Item (`succeededBy`), and the card says "Saved: <name>". It floats as
  Saved.
  - Three keys, each usable on any test offer, its own or an ally's (`range`: withAllyTestOffers, whose `succeed`
    option its bearer pays and decides as it does its other help):
    - `reaction: true` adds the creature's Reaction to its pool.
    - `predicate` limits which rolls get the offer. On a save it reads saveContext: `save.ability`, the Action's tags
      and `save.sourceType`, the type of the Action's user. On an attack it reads the attack's context (`attack.*`:
      `targetType`, `adjacent`, ...) and the Action's tags. On a check it reads the Action's tags and `check.ability`,
      `check.skill` and `check.proficient` (a skill it is proficient in), the same on an Action's check and a sheet roll's
      (the runtime's `checkContext`), and `check.initiative` on an initiative roll.
    - `pool` names the uses it spends.
  - A magic item's offer is a feature the gear grants, with the document's id, or a stable id of its own when an Action
    of the gear already has that id.
  - Rows using it:
    - Ring of Evasion: an Agility save, a charge and its Reaction.
    - Scarab of Protection: `{any: [{tagsAll: ["school:necromancy"]}, {equals: {path: "save.sourceType", value:
      "undead"}}]}`, a charge and its Reaction. Its crumbling at the last charge is by hand (noted).
    - Mage Slayer's Guarded Mind: Intellect, Wits or Presence, once per Short Rest.
    - Tasha's Mind Sharpener (2026-12-06): a failed Concentration save (`save.concentration`), a charge and its Reaction.
  - A magic item's offer is a feature the gear grants (`grantedBy`), carrying the offer and the charges it spends, as a
    wand's Actions do. A pool on the gear would empty while the gear is unequipped.
  - Every own or ally test offer now counts only while its Item is active and attuned when it needs it, and while the gear
    that granted it is equipped and attuned, as reactions and Actions are.
  - A Concentration save gets these offers too (2026-12-06, concentration-resolver.md). Its context has
    `save.ability` "fortitude" and `save.concentration: true`, and no Action's tags.
- **A Psychic Blade's miss, a proficient check, help at a Reaction's cost (2026-11-14):**
  - An own attack or check Action's offer `predicate` also reads `identifier`, the source identifier of the Item the
    Action came from (`flags.wildpath.source.identifier`), and, on a check, `check: {ability, skill, tool?, proficient}`.
    `proficient` is true when the skill's proficiency is above 0, as `resolveActorCheckStatistic` counts it.
  - `reaction: "others"`, on an offer with a `range` (`withAllyTestOffers`), costs its bearer's Reaction only on another
    creature's roll. Its own roll costs only its pool. `true` costs it on every roll, as before.
  - Converter: a row may be keyed `<identifier>/<activity name>`, so only that activity becomes the offer and the
    document's other activities stay Actions. An offer beside other Actions is now a feature of its own for any
    document, not only gear (the `${id}:offer` id rule). A row's `note` is added to the document's notes. A scale die
    written with its die named (`@scale.battle-master.superiority.die`) gives its faces too. An `add` row takes its pool
    from its activity.
  - Rows:
    - Precision Attack: a Superiority Die on a missed attack. shortcut: one Maneuver per attack is not enforced.
    - Guided Strike: +10 on its own or a nonhostile creature's miss within 30 feet, for a Channel Divinity, plus its
      Reaction on another's. `nonhostile: true` (2026-11-20, Q36) measures a creature neither allied nor hostile (a
      neutral Token) by its footprint distance, as a foe is, where allyDistance counts allies only, and never a GM-hidden
      one's for a player's creature (as a foe's). A hostile
      creature's miss is never offered (left to the GM). The other "a creature" offers keep allies only (Q102 default).
    - Homing Strikes (Soul Blades' activity in the PHB and Tasha's, and Tasha's own feature): a Psionic Energy Die on a
      missed attack whose Item is `psychic-blade` or `psychic-blades`, kept unless it hits (`refundOnFail`).
    - Psi-Bolstered Knack (the Soulknife's Psionic Power activity, and Tasha's feature): the die on a failed check with
      a proficient skill or tool, kept unless it succeeds.
    - Magical Guidance: a reroll of a failed check for a Sorcery Point.
    - Pact and Protection of the Talisman: 1d4 on a failed check or save of the talisman's wearer, from its warlock's
      uses (`givenStatus: "talisman"` with `heldUntilGiven`, above; Q34). Pact of the Talisman's Give Talisman Action,
      free at touch range (Q100 (a) default), gives the `talisman` effect to one creature, the warlock included; a new
      gift ends the last (`replacesEarlier`, action-definitions.md). One talisman serves both (Q100 (c) default).
  - Limits:
    - On an Action, check offers come only on check Actions with a DC (Hide, an escape, a converted check), as Tactical
      Mind's do. Sheet rolls and Initiative get them on their card (below, "Offers on a sheet roll's or initiative's card").
    - Guided Strike needs its attacker's Token on a Scene, as every ally offer does.
    - Embedded copies of Soul Blades, Psionic Power and Guided Strike get their new offer feature only when re-imported.
      Guided Strike's old do-nothing Action had an id of its own, which leaves the pack on reconvert (the War Domain's
      grant now names the feature under the document's id), so the world migration finds the new feature by source id
      instead, a different type, and leaves the old Action as it is (`featureShapeFix`).
- **A foe's success (2026-11-14):** the same ranged offer can also answer a hostile roller's successful d20 test, the
  mirror of an ally's failure. Three additive keys on `testOffer`, each defaulting to the ally-only behaviour above:
  - `side`: unset answers its own and its allies' failures; `"both"` also a hostile roller's success; `"foes"` only a
    hostile roller's success. With `side`, `range` may be left out (any distance), and the offer goes through
    `withAllyTestOffers` even without a `range`.
  - `rangeTo: "target"`: on an attack, `range`, `others` and sight are measured to the attack's one target instead of its
    attacker. shortcut: an attack against several targets gets none.
  - `uncritical: true`: on a foe's critical hit only, the hit becomes a normal hit (`notCritical` on the roll; the
    attack resolver keeps the hit and drops both a natural 20's critical and a target's `critical-on-hit`). Never offered
    on an ally's roll.
  - A foe's option is offered only to a bearer that sees the creature its range is measured to (`relationsToSource`,
    built on `tokenSees`: sight, light, walls), unless `unseen: true` (a feature with no "you can see"), and never for a
    GM-hidden roller to a player's creature, as Portent. An ally's option on a row with `side` is sight-checked alike
    ("another creature you can see" means either side: Bend Luck, Q71, 2026-11-20), and so is one on an ally-only row
    with `seen: true` (Flash of Genius, Q125 default); an ally-only row without it (Countercharm, Guided Strike, a Sphinx
    of Wonder's Burst of Ingenuity: no "you can see") is not. Embedded Flash of Genius gets `seen` when re-imported; the
    side rows need nothing new. Its existing kinds mean
    their mirror: `faces`/`number` take the dice off (`addDice.subtract`; the card's row says "subtracted",
    `WILDPATH.CHAT.Roll.Subtracted`), and `reroll` makes the roller roll its d20 again and keep the new roll. `add`,
    `addAbility`, `rollMode`, `succeed` and `setNatural` are not offered to a foe.
  - In the pipeline a foe's option (`succeededOnly`) is asked of its bearer in its own words (`FoeTest`, `FoeSave`,
    naming the roller) on a rolled success only: never on a failure, never on an automatic success (nothing was rolled).
    Dice are not offered against a natural 20's hit (it hits anyway), but are against a hit a target's state made
    critical, which still needs the attack to hit. Beside the players' monster offer it keeps its own words.
  - One pool or Reaction is spent once per save stage: each option's payment is planned from one snapshot, so an option
    spending a path its payer already spent for an earlier target's save is not asked again (`paid`, keyed by payer and
    each path its plan updates). The same payer's options paid from elsewhere (its own Heroic Inspiration) or free are
    still asked. shortcut: a pool with uses for two is asked once.
  - Rows: Boon of Fate (`side: "both"`); Bend Luck (its 1d4 for a Sorcery Point and its Reaction, any distance, `others`);
    Cosmic Omen (2024's Weal and Woe activities and Tasha's one: 1d6 within 30 feet from its own uses; Q69, 2026-11-21:
    `whileStatus: {allies: "cosmic-omen-weal", foes: "cosmic-omen-woe"}`, and a `rest.completed` automation Trigger on the
    feature rolls a 1d6 draw after each Long Rest that keeps Weal on an even number or Woe on an odd one, a custom effect
    with `restsLeft: 1`, which the next Long Rest ends before it reports, so the new roll replaces it; the roll is
    automatic, its d6 follows the dice policy, and neither side is offered before the first roll, Q124 default);
    Astromancy Archive's Reaction
    (gear: 1d4 within 30 feet for a charge); Runic Shield (a foe's hit on another creature within 60 feet rerolled,
    `rangeTo: "target"`); Guardian Emblem (gear: a foe's critical hit on its bearer or a creature within 30 feet made
    normal, `rangeTo: "target"`; shortcut: it counts while equipped, attaching it to armor or a shield is not tracked).
  - Why not a reaction: Cutting Words already takes a die off a foe's attack or check as a reaction (`attack.hit`,
    `check.succeeded`, reactions.md), and stays one because it also answers a damage roll. No reaction window follows a
    save's outcome, and no reaction rider rerolls a d20 or makes a critical hit normal, so these use the test offer.
  - Limits: offered after the roll, knowing its outcome (Cosmic Omen says "about to make"); the foe's dice are rolled by
    the roller's controller, as an ally's dice are; a foe's option is not offered on a sheet roll's card (Q101 (d)
    default); embedded copies of
    Boon of Fate keep the ally-only offer, and embedded Bend Luck, Cosmic Omen, Runic Shield and the emblem stay manual
    Actions, until re-imported; an embedded Cosmic Omen that already has the 2026-11-14 offer keeps both sides offered and
    gets no roll until re-imported, while one with no offer takes the gated offer and its Long Rest roll together from the
    reconverted book (the feature-shapes migration brings the pack rules giving a status an added offer's `whileStatus`
    needs); the omen roll does not check that the druid has its Star Map; a Long Rest with no active GM ends the old omen
    and rolls no new one (every `rest.completed` Trigger needs the GM), so neither side is offered until the next.
- **The prompt and the card name the offer (live 2026-11-14):**
  - An offer with a `range` asked of its own creature names the roll it answers: "roll failed" on an attack or check
    (`OwnTest`), "save failed" only on a save (`OwnSave`), as its own offers already did. Each option names itself, so
    the question stops there (it no longer repeats the title's "Change the result").
  - The roller's own question has the roll's numbers (live 2026-11-14: a Battle Master chose blind). Every offer the
    runtime builds names its roller (`rollerName`: `inspirationOffer`, `withTestOffers`, `withAddedDice`,
    `withAllyTestOffers`), and `inspirationReroll` asks the offer's own decider what the roll came to
    (`testOutcome`, `WILDPATH.INSPIRATION.Outcome.<attack|check|save>.<Passed|Failed>[Against]` with `labelData`
    `{name, total, against?}`): "Battle Master's attack roll of 17 missed." The total is the one it was judged at
    (`judgedTest`: one target's own, with its attack bonus or save floor). The AC or DC (`against`, one target only) is
    added only when the decider is the GM, as players never see a creature's AC or a DC (the "Players see the odds"
    setting does not change this yet); a blind roll asked of its player keeps the offer's own words. A hit a decoy
    took (Mirror Image) names no AC. An ally's decider is asked in the roll's own words (`withAllyTestOffers` puts
    `offerLabel` on every ally option, beside a player's own Heroic Inspiration as beside a monster offer), without
    numbers, as its player may not see a GM creature's roll. Without a roller
    name (Portent, a hand-built offer) the offer's `label` stays the question; the creature's own options beside the
    players' monster offer then ask in their own words (`offerLabel`, the first one's) whatever else is offered with
    them, not the players' Heroic Inspiration question (`offerDeciders`). The chooser projection carries `labelData`.
  - A choice prompt's question sits above its options, full width (`.form-group.stacked`), so a sentence no longer
    wraps in the narrow label column of a 400 px dialog.
  - Each option that adds a die or a number (own, ally or effect: `withTestOffers`, `withAllyTestOffers`,
    `withAddedDice`) carries its offer's `name`. The roll entry it makes keeps it as `addedBy` (and `added`, a
    number's value), and the card labels that row with it and the test's new total ("Precision Attack (new total
    12)": `WILDPATH.CHAT.Roll.Added`). A number added rolls nothing, so its row shows the number as a bonus ("+10"),
    not the d20. A rider's die (Cutting Words) has no name and is unlabelled, as before.
  - The prompt's title (live 2026-11-14): an offer's own `title` (Portent), else the `title` every option asked shares
    (each Heroic Inspiration option carries `WILDPATH.INSPIRATION.Title`), else the neutral "Change the result"
    (`WILDPATH.INSPIRATION.OfferTitle`), so Precision Attack beside Guided Strike is no longer titled Heroic Inspiration.

## A roll's mode cancelled before its d20 (Q72, 2026-11-21)

A test offer comes after the roll, its outcome known. 2024 Restore Balance ("a creature you can see within 60 feet of you
is about to roll a d20 with Advantage or Disadvantage") acts before it, so it is its own part, asked as a step of each d20
roll stage before the d20 is requested (architecture approved, Q72):

- **Data:** `flags.wildpath.rollModeOffer: {tests, range?, pool?, amount?, reaction?, side?, whileStatus?, unlessStatus?,
  add?, others?, targeted?}` (or a list of them; `add`, `others` and `targeted` below)
  on a feature, a key of its own so the test-offer scans never see it. `tests` lists `attack`, `check`, `save`; `range` in
  feet (none: any distance); `pool`/`amount`/`reaction` are paid as a test offer's (`reaction: "others"` only on another
  creature's roll); `side` reads as a test offer's: unset
  answers its own and its allies' rolls, `"both"` a hostile roller's too, `"foes"` only those; `whileStatus` and
  `unlessStatus` gate its bearer as on a test offer (`statusBarsOffer`). Other plausible uses: any homebrew "the roll is
  made normally" feature, a magic item's charge doing the same, a monster's aura-like reaction.
- **Runtime (`withRollModeOffers`):** for an Action's attack or check (its creature) and for each saver, every Token on the
  roller's Scene with such a feature whose bearer sees the roller (its own roll counts: "a creature you can see"), within
  `range` (footprint distance, `relationsToSource`), not a GM-hidden roller to a player's creature, and able to pay;
  `side` is judged by tokensHostile (the attack's own turn to hostility counted). Another creature's bearer decides (its
  controller, else the GM), its own roll's chooser for its own; each payer is registered and committed on. The prompt
  names the roller by its Token's name. Input: `attack.rollModeOffer`, `check.rollModeOffer` (each built for its own
  test), `save.rollModeOfferByTarget[<token>]`.
- **Pipeline (`rollModeCancel`):** asked when the roll has Advantage or Disadvantage, either, whoever rolls (the owner's
  answer), one decider at a time (`roll-mode-offer:<attack|check|save:<token>>` choice requests,
  `WILDPATH.ROLLMODEOFFER.*`), each saver's before any save is requested, and never an option spending what its payer
  already spent (`paid`, seeded from the check's and the attack's cancel), so one Reaction answers one saver of a
  Fireball, and once in an Action with both an attack and a save. Taken, that one d20 is requested normal (`mode`); a reroll of it (Heroic Inspiration, a test
  offer's) keeps the roll's own mode, as the owner's answer says. Its record (`rollModeCancelled`,
  `save.rollModeCancelledByTarget`) carries its payment, which the payment stage commits with the Action, and seeds the
  outcome stages' `paid`, so a later offer from the same Reaction or pool (Flash of Genius) is not asked.
- **Converter:** `ROLL_MODE_OFFERS["restore-balance"]` (2024 Clockwork Sorcery, Tasha's Clockwork Soul): attacks, checks
  and saves, 60 feet, its Reaction, `side: "both"` (any creature it sees), paid from its own uses (Proficiency Bonus per Long Rest); it is no
  longer an Action with a by-hand note.
- **A mode added before the d20 (gap cluster pre-d20, 2026-12-06):** the same flag with `add` (`"advantage"`,
  `"disadvantage"`, or both in a list) gives the roll that mode instead of cancelling, one option per mode
  (`roll-mode-offer:<bearer>:<item>[:<index>]:<mode>`, `WILDPATH.ROLLMODEOFFER.UseAdvantage`/`UseDisadvantage`). It is
  one more source beside the roll's own (`rollModeSources`, combined source for source), offered on any roll whose mode it
  would change, so a normal roll is asked too (`WILDPATH.ROLLMODEOFFER.Normal`), Advantage is never added to a roll that
  has it, and one Advantage against two Disadvantages is not offered. Taken, that d20 is requested with the combined
  mode (the record's `rolled`, firstRollMode); a reroll keeps the roll's own mode, as a cancel's does (Q72's "that roll
  only", read for the whole part). Each later decider is still asked while one of its options would change the mode as
  the earlier answers left it, so a foe's Lucky answers its attacker's own Lucky (the roll then normal) and both are paid
  (the record's `more`). `side: "self"` answers its own roll only; `others: true` only another creature's, as on a test
  offer (with `side: "both"` a foe's too); `targeted: true` only an attack roll whose one target is its bearer. The flag may be a list of specs, each its own option (old single-object
  flags read as before).
  - Converter (`rollModeAdds`, whole sentences, synthetic fixtures in `dnd5e-converter-roll-mode-adds.test.mjs`): "When
    you roll a d20 for a D20 Test, you can spend 1 <point> to give yourself Advantage on the roll" (`side: "self"`) and
    "When a creature rolls a d20 for an attack roll against you, ... impose Disadvantage on that roll" (`targeted`) on a
    passive use spending a pool become one feature's flag from that pool (2024 Lucky, both its uses: `side: "both",
    targeted: true` for the second); "Until the state
    ends, when another creature you can see within 60 feet of you makes an attack roll, a saving throw, or an ability
    check, you can use your reaction to cause the roll to have advantage or disadvantage" gives the marker its own
    self-targeted Action applies the document's slug, and the flag `whileStatus` on it (`side: "both", others: true`), so
    the offer lasts as that state does (Tasha's Storm Rune). Without such a marker it stays by hand.
  - Limits: the bearer must see the roller, as for every roll-mode offer, though Lucky's Disadvantage does not say so;
    `targeted` reads an attack with one target only; each decider is asked once, in order, so the roller's own decider
    does not answer a mode a later one added (a Lucky attacker whose target imposed Disadvantage after it declined), though a
    later decider's cancel is offered on a mode an earlier one added; an own Advantage offer (Lucky) is asked before every d20 its creature
    rolls through an Action while it has points, unless its setting says otherwise (below); a pool spent once in an Action is not offered again in it; an ungated
    reaction-cost sentence and a gated one paid from a pool are not read; Storm Rune's "or until you're incapacitated"
    end is by hand; the premium books are not reconverted.
- **Sheet rolls (2026-12-30, `adapters/foundry-v14-roll-mode-offers.mts`):** `Actor#rollTest` asks before its d20
  (`game.wildpath.offerRollMode`), as the owner's answer includes them. The options are `withRollModeOffers`' and the step
  is `rollModeCancel` (run by `decideRollModeOffer`), so both paths offer the same things. The rolling client asks the active
  GM's (user query `wildpath.rollModeOffer {tokenUuid, ability, skill, save, modes}`, refused unless the sender owns the creature); it
  finds the options, asks each decider on its own client (the same query with `request`, taken only from a GM), pays at
  once from what the payer holds then, and answers `{mode, changed}`. The rolling client is told only that, never what was
  offered or declined; what `changed` it names no other side's feature. Not asked: a reroll (it keeps the roll's own mode), a roll its
  caller judges at once unless it `asks`, a creature with no Token on a Scene, and any roll while no GM is active. Another
  user's answer, the GM's too, is waited for 2 minutes (then its question closes, where it was asked of another's roll), and the roll goes on when the GM's client disconnects. A roll whose prompt is closed after an offer was taken gives nothing back.
- **Its setting (2026-12-30).** Such a feature has the reaction toggle on the action bar (`holdsReactionPolicy`; reactions.md
  "When it matters, Ask, Always or Never"), in an Action and on a sheet roll: Never leaves it out, Always uses it without asking
  (`always` on the option, `payload.automatic` on the request; it still asks when its creature has more than one thing to choose), and Ask always asks. When it
  matters asks too, but does not offer to *add* a mode to an `idle` roll: a sheet roll by a creature not in a started combat that
  no GM roll request asked for (`asked`). Nothing the rules know of hangs on such a roll, so only Ask or Always spends a point on
  it; a cancel is still offered, since it is rare. One for its creature's own rolls starts on `disadvantage` (reactions.md). A test offer made before the roll has no setting and is always asked.
- **Limits:** Initiative is excluded (the owner's answer); an attack whose hits each roll their own d20 (Scorching Ray's
  rays) gets none; a concentration save and a death save get none; the payment commits with the Action, so a reaction
  window later in that Action still sees the bearer's Reaction; a cancelled Action (Counterspell) pays nothing; the
  premium books are not reconverted, so Restore Balance stays a by-hand Action until they are, and embedded copies until
  re-imported.

## Portent (2026-10-20)

2024 Diviner: after a Long Rest it rolls two d20s (three from level 14, Greater Portent). It may replace a D20 Test by
itself or a creature it can see with one of them, once per turn. By the maintainer's ruling (2026-10-20) it replaces
the d20 after the roll, like Stroke of Luck.

How it works (`adapters/foundry-v14-portent.mts`):
- **The feature.** The converted feature carries `flags.wildpath.portentDice`, a table by wizard level (local PHB
  conversion; the SRD has no Diviner).
- **The dice.** `Actor#rest` rolls them on a Long Rest, in a message to its owner and the GM. They are kept as
  `flags.wildpath.portent` (`{"1": 14, "2": 3}`, where 0 means used), and the sheet header shows the unused ones. The
  turn of the last use is `portentTurn`.
- **Who may use one.** `portentHolders`: every Diviner on the Scene that
  - has an unused die;
  - hasn't used one this turn;
  - isn't set to Never (its feature's reaction policy);
  - is the roller, or sees it (`relationsToSource`: sight, light, walls).

  A GM-hidden roller isn't offered to a player's Diviner. The Diviner's active players answer, otherwise the GM.
- **An Action's d20.** The runtime offers `attack.portent`, `check.portent` and `save.portentByTarget`.
  - After the roll, `portentReplace` (pipeline) asks each holder before Heroic Inspiration. A die used sets the natural
    (`setNatural`), so a 20 is a critical hit. A Diviner uses at most one die per resolution, even across several saves.
  - The die is a payment by the Diviner (`portentPayment`): its slot becomes 0 and its turn is marked in the Action's
    own transaction, so a failed commit leaves it unspent.
- **A sheet roll's or initiative's card.** A Diviner's owner gets a Portent button. The active GM checks the request
  (the user owns the Diviner, which may use it now), one claim of the card at a time with a Heroic Inspiration reroll
  (`claimCard`). It then posts the new total, marks the old card, sets the combatant's initiative, and spends the die.

An attack's added die is kept when the attack still misses (`refundOnFail`), as a check's is. shortcut: offered only on
a failed roll. Live (two browsers, 14.369): QA Caster as a level-10 bard with Peerless Skill missed with Dagger attacks
four times even after the d10, and Bardic Inspiration stayed at 4; an 8 plus a d10 of 7 hit (AC 15), and it went to 3.

## Offers on a sheet roll's or initiative's card (Q35, 2026-11-21)

A check or save rolled from the sheet (`Actor#rollTest`) and an initiative roll (`WildPathCombat#rollInitiative`) commit
nothing, so their chat card offers what an Action's d20 is offered after its roll: the roller's own test offers
(`withTestOffers`, a given offer's too), its effects' added dice (`withAddedDice`) and its allies' ranged offers
(`withAllyTestOffers`), a button each (`applications/test-offer-card.mts`), as Portent and Heroic Inspiration do.

- **Who sees a button:** the option's decider, as Portent's: the roller's owner for its own options, an ally offer's
  bearer's owner for its; the GM for a creature no player owns.
- **Failure (Q35's answer):** a sheet roll has no DC, so an option needing a failure asks "Did the roll fail?" first; a
  no uses nothing. The new additive `testOffer` key `anyResult: true` marks an option needing no failure: never asked,
  and offered on an Action's d20 whatever it shows too (the pipeline's `inspirationReroll` filter), so Ambush adds its die
  to a Hide check that succeeded (2024 Hide's total is the DC to find it). An effect's added die takes it too
  (`metadata.addDie.anyResult: true`, read by `withAddedDice`), so the two parts giving a die keep one rule.
- **A kept added die (2026-12-05):** an effect's `metadata.addDie.refundOnFail` (true, or a predicate judged with the
  roller as `actor` and the effect as `owner`, so `related` reads its giver) keeps the effect when the test still fails,
  as a test offer's `refundOnFail` does: on a sheet roll's card ("Does the roll succeed now?") and on an Action's check,
  attack and save (the save stage keeps it for each target whose save with it still fails, even when Legendary
  Resistance then succeeds instead). Bardic Inspiration's die is kept
  while its bard has Unfailing Inspiration (rule-elements.md "Related creatures").
- **A held die on a spell (2026-12-06, gap cluster p-insp-spell).** An effect's `metadata.addDie.spell` (additive; true,
  or a predicate judged with the caster as `actor` and the effect as `owner`, so `related` reads its giver) lets its
  creature add the die (its `faces` and `number`, worked out from its giver as on a d20 test; `tests` does not narrow it)
  to one creature's damage or healing from a spell it casts (`effectSpellDice`, effect-sources.mjs):
  - **Offered** as a cast choice of its own (`held-die:<effect id>`, "Add a die to one creature": None or "Add Inspired
    (d8)"; `heldDiceChoices`, cast-options.mts) on a spell with damage, else with healing for its targets that is not
    Temporary Hit Points; none on a spell with neither, nor on a follow-up of one already cast (Flame Blade's attack).
  - **Chosen**, it adds the die as one more part (`add-damage` with its first damage part's type as configured, a
    chosen type included, else `add-healing`; action-configuration.md) carrying `metadata.oneTarget`: once rolled, the damage or healing stage asks its user which
    of its targets gets it (the GM when one has no public name; one target takes it unasked) and keeps it for that
    creature alone (`metadata.targetRefs`, `oneTargetParts`). The part is a component of the spell's own damage, so it is
    halved with it on a save and doubled on a Critical Hit.
    It is dealt once, whatever its darts or rays (action-resolution.md "A part one creature gets"), and the spell's own
    attack roll is not offered the same die (`withAddedDice` skips an effect its Action's tags spend).
  - **Spent:** its tag `spent-effect:<effect id>` ends that effect as the cast completes (`endEffectsOnActing`, ended by
    `"spent"`), not when a counter stopped the cast, nor when the cast fails.
  - Bardic Inspiration's die has `spell: {related: {creature: "giver", predicate: {hasFeature: "magical-inspiration"}}}`
    (Tasha's Magical Inspiration; the converter's MAGICAL_INSPIRATION, and the feature is no by-hand note).
  - shortcut: a target its attack missed is offered too, the part then landing nowhere; a spell both damaging and healing
    offers the die on its damage only. Combat Inspiration (the die on a weapon's damage roll after the hit) is not built.
    Not checked in live Foundry.
- **Judged rolls:** a roll its caller judges at once (Dispel Magic's caster check, a scroll's, a contagion's or forced
  march's save, a chase's Dash) is `Actor#rollTest` with `judged: true`. Its card has no `rollTest` flag, so nothing that
  could no longer count (a test offer, Portent, Heroic Inspiration) is offered on it. A Search card keeps its flag (the
  GM's search reads it) with `search: true`, and none of them is offered on it either.
- **Initiative** is an Agility check: its context is `{check: {ability: "agility", skill: null, initiative: true}}`, and
  it is offered only `anyResult` options (it cannot fail: Q101 (b) default), never a reroll or "succeed instead".
- **Saves** rolled from the sheet get offers too (Q101 (a) default): Indomitable's reroll, Ring of Evasion's success
  instead (its `predicate` reads `saveContext` with no Action: an Agility save matches, an Undead-sourced one never).
- **A die** is rolled on the clicking client by the dice policy (`requestShownDice`). A die spent only if the roll then
  succeeds (`refundOnFail`: Peerless Skill, Tactical Mind, Psi-Bolstered Knack) asks "Does the roll succeed now?" once
  rolled, and a no posts the total and spends nothing (Q101 (c) default).
- **Applying it:** the active GM claims the card (the `wildpath.testOffer` query; `claimCard`, shared with Portent and
  Heroic Inspiration), finds the option again from what the creatures hold now, checks the user decides it and that a die's
  total is one its dice can show, marks the card (`testOfferUsed`, and `rollTest.rerolled` on a sheet roll, so Portent and
  Heroic Inspiration offer nothing more on it), then pays (`serializeActorWrite`: a pool's plan, or the effect a die
  came from deleted), the card given back (both marks written false) if the payment fails. It posts the new total (a die or a number added,
  at least the card's `totalMinimum`; a set natural through `replacedTotal`; a save succeeding instead) and sets the
  Combatant's initiative. A reroll is then rolled by the clicking client: `Actor#rollTest` with `rerolledWith` (its name
  on the card), the option's `bonus` and `rollMode`.
- **Not offered:** a foe's option (Q101 (d) default), an attack's hit (`forceHit`), an option for a natural the
  card's d20 does not show, and an effect's die the sheet check already rolled in (Inspiring Help's Assist: `rollTest.folded`
  on the card).
- **Converter rows** (`anyResult`, Q101 (e) default): Ambush (a Stealth check or an initiative roll, unless
  Incapacitated, or Stunned, Paralyzed, Petrified or Unconscious: statuses are not implied, so `unlessStatus` lists
  them), Commanding Presence (Intimidation, Performance, Persuasion), Tactical Assessment (History,
  Investigation, Insight), each a Superiority Die from its activity.
- **Limits:** the premium books are not reconverted, so the three maneuvers stay notes until then; Tandem Footwork (its
  die on the bard's and each ally's initiative) stays by hand; `Combatant#rollInitiative` (no card) gets no offers; an ally's reroll on a sheet roll is rolled by the ally's client; Restore
  Balance before a sheet roll's d20 (Q72) is a hook before the roll and is not built; nothing checked in live Foundry.

## Smaller features (2026-10-20)

- **Steady Aim** (Bonus Action): Advantage on its next attack roll this turn (`endsWhen: "attacks"`), and Speed 0 until
  the turn ends (`SELF_EFFECTS`). Only while it hasn't moved this turn (`requires`, action-definitions.md).
- **Superior Defense:** a free Action, 3 Focus Points, Resistance to every type but Force for 1 minute
  (`USED_AT_TURN_START`). shortcut: its "start of your turn" is by hand.
- **Survivor (Heroic Rally):** a `turn.started` Trigger healing 5 + its Constitution modifier while Bloodied and above
  0 Hit Points (the `bloodied` predicate, rule-elements.md).
- **Converter fixes:**
  - Nature's Ward's dnd5e "poison" condition immunity is Poisoned; its Resistance is the chosen land's (rule-elements.md,
    `hasFeature`).
  - A climb or swim Speed of `@attributes.movement.speed` equals its walking Speed (Second-Story Work, Alter Self's
    Aquatic Adaptation).
  - `(@abilities.wis.mod)d8` is dice as many as that modifier (Sear Undead).
- **Live (two browsers, 14.369):** QA Caster at 4 of 10 HP with Survivor started its turn at 9 HP. Steady Aim set its
  Speed to 0, its Dagger attack rolled 2d20kh, and the Advantage effect ended after that attack.

## Font of Magic (2026-10-19)

2024 Font of Magic converts to two Actions from its `font-of-magic` pool (Sorcery Points). The sorcerer class grants both.
- **Regain Spell Slot** (a Bonus Action): a slot level from 1 to 5. Each option costs its points (2, 3, 5, 6, 7) and
  restores one slot of that level (action-configuration.md: an option's effects, `restore`). It is converted generically
  since 2026-10-19 (above).
- **Regain Sorcery Points** (no action): spends a slot of any level and restores that many points.
- **Refusal:** either is refused when what it restores is full or missing. A slot level a sorcerer has no slots of is
  refused, which matches the table's minimum Sorcerer level for a single-class sorcerer.
- **shortcuts:** a created slot stays within the slot maximum and does not vanish on a Long Rest; multiclass slot levels
  follow the slot pools.
- **Live (two browsers, 14.369):** QA Caster, as wizard 5 and sorcerer 2, had 2 points. Player1 created a level-1 slot
  (points 2 to 0, slot 0 to 1), then spent it for 1 point.

## Cast options (2026-12-05, gap framework 4)

What a feature or Item lets its creature do to a spell it casts is data on it: `flags.wildpath.castOption`, read on
every spell Action whenever it is read (`withCastOptions`, module/helpers/cast-options.mts), and on any Action for an
option marked `anyAction: true` (2026-12-06). No engine code names an option or a pool. An Item counts while its rules
do (`itemCounts`: active, gear equipped, not suppressed), and the gear that granted it (`grantedBy`) is equipped and
attuned when it needs it.

An authored entry (scripts/content/authored.mjs) sets a cast option, and the other rules read from an Item's flags alone (`rollModeOffer`,
`freeCast`, `slotRecall`, `damageTwice`, `trained`), with `flags: {castOption: {...}}`: checked by its shape (authored-flags.mjs).

    {choice?: "<id>" | {id, label?, none?}, value?, order?, name?, label?, labelFrom?, anyAction?: true,
     cost?: {capability, amount}, when?: <predicate>, slot?: true, effects?: [<configuration effect>, ...]}

- **Offered when** `when` holds on the spell's cast facts (`castFacts`: actionFacts' `tags` and `castLevel`, the level
  a granted cast is bound to or else the spell's own, as options are offered before the slot is picked; `rangeType` for its range (`touch`, `ranged`, `self`), `lastsSeconds` for its longest effect or concentration, `inCombat`, `slotSpellThisTurn`,
  `ownTurn` (any time outside a started combat), `conditions` (its creature's statuses, so `hasCondition` can name an
  effect's own, such as Rage's `raging`), and `grantedBy`
  (`grantFacts`, which action-definitions' actionFacts shares: `type`, the type of the Item its `flags.wildpath.grantedBy`
  names, and `step`, the title of the `grant` advancement step of one of its creature's Items listing the spell's
  compendium source, a subclass's "Psionic Spells", each null without one); and its creature as `actor`, so
  `hasFeature` can name an Item it holds), its creature has `cost.amount` (a number, or a value
  expression over the cast facts: `{type: "context", path: "castLevel"}`) in the `cost.capability` pool, and each effect
  can change the spell: `act-from` (`{type: "act-from", actsFrom: {...}}`, "Acting from another creature's space" in
  targeting.md) needs a creature standing there to use it from, `replace-cost` needs its `from` cost (and, when its `to` is one of its creature's pools, that
  pool holding what it replaces), `set-save` a
  save, `empower-damage` damage dice, `set-duration` something sustained by Concentration, `scale-targets` without
  `perLevel` the spell's own `scale-targets` (Twinned Spell takes its `perLevel`).
- **Worked out when offered:** a value expression `count` or `value` is evaluated with its creature (Careful Spell's
  max(1, Presence modifier); left out when it can't be, so the effect's own default applies); `{type: "scale-range",
  factor, touch?}` becomes a `set-range` (Distant Spell: x2, touch to 30 ft; no range to scale and it is not offered); a
  `replace-damage-type` with `damageTypes` and no `damageType` is one option per listed type the spell deals and other
  listed type (Transmuted Spell; `labelFrom` names those of a spell dealing several).
- **The choice:** options with the same `choice` (default `cast-option`) form one select-one choice, None first
  (`choice.label`, `choice.none`; defaults `WILDPATH.CASTOPTION.Choice`, `.None`), sorted by `order`; an option two Items
  give (the same `value`, else the same data) is offered once, and a choice the Action already has is left alone. Each
  option adds its `cost` (`add-cost`) and its effects. Its id and value are `value`, else its Item's id. Its label is
  the lang key `label` (default `WILDPATH.CASTOPTION.Cost`, or `.Free` without a cost), `<label>One` when its count
  (else its cost) is 1, with `{name, cost, count}`; the default keys go by the cost only.
- **What it tells later rules** is its effects too: `{type: "add-tags", tags}` (action-configuration.md) puts tags on
  the use, which action.completed Triggers match (a Metamagic option's `metamagic` and `metamagic:<option>`), and the
  tag `no-leveled-spell-after` (`NO_LEVELED_SPELL_AFTER`, Quickened's) makes the runtime record
  `flags.wildpath.quickenedTurn`, barring its creature's spells of level 1+ for the rest of that turn. No engine code
  names an option's id or value.
- **A slot option** (`slot: true`) is no choice: its spell's slot choice gets a branch spending nothing, once, cast at
  the spell's own level (`metadata.freeCastLevel`, `freeSlotBranch`, which Spell Mastery's free branch shares). One with
  a `label` (a Ritual's, 2026-12-27) names that branch: `metadata.freeCastAs: {name, label}`, `name` the text of its
  button on the action bar and `label` (with `{level}`) its tooltip and its choice in the dialog; not when another
  feature casts the spell free, or it is released from storage (`atCastLevel`), which read "Free, at level N". With a
  `cost` (2026-12-06) the branch pays `cost.amount` (worked out) of that pool instead, cast at `castLevel`
  (`levelByResourceId[<pool>]`, as withSpellChoices' pools), so the pool is spent at commit like any payment; its
  effects, worked out as above, go to `effectsByResourceId[<pool>]` (action-configuration.md), applied only when that
  branch is picked. shortcut: a slot option with `effects` and no `cost` is not offered (a free branch carries no
  effects); upgrade when one is wanted.
- **Psionic Sorcery (PHB, Tasha's):** "cast it by expending a spell slot as normal or by spending a number of Sorcery
  Points equal to the spell's level" (`paidCastOption`) on the spells "from your Psionic Spells feature": `{slot: true,
  cost: {capability: "font-of-magic", amount: {type: "context", path: "castLevel"}}, when: {equals: {path:
  "grantedBy.step", value: "Psionic Spells"}}, effects: [{type: "remove-components"}]}`. A level 3 spell spends 3
  points and no slot, cast at level 3.
- **Tome of the Stilled Tongue (DMG):** "cast a spell written in this tome without expending a spell slot" is a slot
  option paying one of the tome's own uses, "Bonus Action" in that sentence a `replace-cost` from `action` to
  `bonus-action`, "or using any Verbal or Somatic components" `{type: "remove-components", components: ["verbal",
  "somatic"]}`. Which spells are written in it is by hand (a note says so).
- **Amulet of the Devout (Tasha's):** "you can use your Channel Divinity feature without expending one of the feature's
  uses" is an `anyAction` option, choice `pay-with` ("Pay with", None "Its usual cost"), with `{type: "replace-cost",
  from: ["channel-divinity-cleric", "channel-divinity-paladin"], to: <the amulet's own pool>}` (a list: the one the Action
  costs): offered on an Action costing a Channel Divinity while the
  amulet's use is left. A magic item's cast option is a feature it grants with its pool, as its test offer is.
- **Always on (`always: true`, 2026-12-27):** no choice and no cost: its `set-save` effects are written on every spell it
  applies to. Sculpt Spells is `{always: true, when: {tagsAll: ["school:evocation"]}, effects: [{type: "set-save", key:
  "spared", value: <1 + castLevel>}]}`: at the save its caster picks that many of the creatures caught that are neither
  itself nor its enemies (allies ticked), and they succeed and take no damage; with none caught, nothing is asked.
  A save its lasting area asks for later (Delayed Blast Fireball's explosion, Gust of Wind's turn end) has it too, asked
  again each time. A spell with no slot to choose (a wand's) counts its own level.
  Neither it nor Heightened or Careful Spell offers a player a GM-hidden creature (`undisclosed`: targeting.md,
  Refinement), and each asks as if that creature were not there.
  shortcut: whether its caster sees the others is not checked.
- **Without concentration (2026-12-29).** `{always: true, when: {tagsAll: ["school:illusion"]}, effects: [{type: "set-duration",
  concentration: false}]}` casts every matching spell its creature would concentrate on without concentration, for its own
  length or a `duration` given: it ends nothing concentrated on, and no damage ends it. As a named option (no `always`, a
  `name` and perhaps a `cost`) it is asked with each cast; with `slot: true` and a `cost`, only that branch does it.
- **The level a spell counts as cast at (2026-12-29)** is no option but a `Modifier` on `castingLevel` (any cast) or
  `castingLevel.slot` (a cast a spell slot pays for), added to the level of the slot, or of the free or paid branch, and on
  `castingLevel.ceiling`, the lowest of which holds it down (`withCountedLevels`): `{domains: ["castingLevel.slot"], value: 1}`,
  `predicate: {tagsAll: ["school:evocation"]}`. Its predicate and value see the cast facts, `castLevel` being the level before:
  A `valueExpression` of max(0, 5 - `castLevel`) counts every lower cast as level 5. Never below the spell's own level nor above 9; a cantrip and a
  cast at a level of its own (an item's, a follow-up's `fromCast`) stay as they are. The slot spent does not change: the
  choice's `metadata.countsAs` maps each level, `configuration.castingLevel` is what the spell counts as (its dice, targets,
  dispelling, the record for its follow-ups), `configuration.slotLevel` (`spentSlotLevel`) the slot's own.
- **A second pick (`again: "<choice id>"`, 2026-12-27).** No option itself: while its `when` holds, that choice is asked
  twice (`<choice id>:again`, named by its `label`), with the same options. The same option twice is refused, Transmuted
  Spell's types being one option (`metadata.once`, action-configuration.md), and the pool must pay for both. Not asked
  when no other option could be picked. 2024 Sorcery Incarnate is `{again: "metamagic", label:
  "WILDPATH.METAMAGIC.Second", when: {hasCondition: "innate-sorcery"}}`. Empowered Spell, a choice of its own,
  comes on top.
- **One at no cost (`free: "<tag>"`, 2026-12-27).** While its `when` holds, each option with a cost whose `add-tags` hold
  that tag is offered at no cost too (`<value>:free`, label `<label>Free`), even with too little in its pool. A use takes
  one of these at most. It carries the tag `free-option:<tag>` (`FREE_OPTION`), which the runtime records as
  `flags.wildpath.onceUsed["free-option:<tag>"]` (`recordFreeOption`), so none is offered for the rest of that combat turn.
  Outside combat it is never used up, as for every once-a-turn rule. 2024 Arcane Apotheosis is `{free: "metamagic",
  when: {all: [{hasCondition: "innate-sorcery"}, {equals: {path: "ownTurn", value: true}}]}}`. shortcut: Seeking
  Spell is a test offer, not a cast option, so it is never the free one; upgrade when test offers read `free`.
  The converter reads both from "While your <feature> feature is active, you can use ..." (`metamagicWhileActive`), gated on
  the status that feature's effect gives (`featureStatus`; Innate Sorcery's is its slug `innate-sorcery`). A feature with an
  Action of its own (Sorcery Incarnate) carries its cast option on that Action.
- **Ritual (2024 Rules Glossary).** A spell whose dnd5e properties hold `ritual` is tagged `ritual`. Every creature has
  the slot option `RITUAL_CAST` (helpers/spellcasting.mts, the ruleset module): `{slot: true, when: {all: [{tagsAll:
  ["ritual"]}, {equals: {path: "inCombat", value: false}}]}}`. An unprepared spell can't be cast at all, so "prepared" is
  kept. shortcut: no casting time is modelled, so a Ritual is offered only outside combat and its 10 minutes are by
  hand.
- **Casting unprepared (`unprepared: true`, 2026-12-27).** No choice either: its creature casts the unprepared spells its
  `when` holds for, only while their slot choice has a branch that spends nothing, and by that branch alone
  (`castsUnprepared`, `withUnpreparedCast`). Ritual Adept is `{unprepared: true, when: <RITUAL_CAST's>}`, read by the
  converter's `unpreparedRituals`. The bar, the sheet's Use, `Item#use` and the authority ask `barredUnprepared`;
  `isUnprepared` still says what is prepared, for the count, reactions and stored spells. shortcut: "in your spellbook"
  is any unprepared Ritual spell the creature holds, another class's too.
- **Dragon Companion (SRD):** the converter reads "modify it so that it doesn't require Concentration. If you do so, the
  spell's duration becomes N minutes" (`concentrationFreeCast`) into a castOption on the spells its text links, with no
  cost: `{name, label: "WILDPATH.CASTOPTION.NoConcentration", when: {tagsAny: ["spell:summon-dragon"]}, effects:
  [{type: "set-duration", duration: {value: 1, units: "minutes"}, concentration: false}]}`. Its free cast stays its
  `freeCast`. Its "without a Material component" is not built: a by-hand note says so.
- **A spell cast through a chosen focus (2026-12-06, gap cluster p-focus-tag).** The focus is a cast option, no new
  part: `{choice: {id: "focus", label: "WILDPATH.CASTOPTION.Focus"}, value: "focus:<tool>", name, when: {hasFeature:
  "<tool identifier>"}, effects: [{type: "add-tags", tags: ["focus:<tool>"]}]}`, offered while its creature holds that
  tool (an active Item with that source identifier: equipped gear; the Action a tool brings shares its identifier, so
  `hasFeature` counts an Item another brought, `grantedBy`, only while that one counts), each tool once however many
  features name it. A bonus "when you cast a spell through it" is an ordinary Modifier gated on `{tagsAll:
  ["focus:<tool>"]}`. The runtime reads its creature's attack, damage and healing statistics with the tags its chosen
  options add (the configured definition's tags, resolved once with its cast level), as its completion already did, so a
  cast option's tag reaches a Modifier. Healing that gives Temporary Hit Points is read with the tag `healing:temporary`
  (combat statistics), so a bonus to Hit Points restored leaves it out with `{not: {tagsAny: ["healing:temporary"]}}`.
  The converter's `focusSpellBonus` reads "cast a spell using your <tool> as the spellcasting focus ... one roll of the
  spell ... restore Hit Points or ... deals <types> damage ... your <Ability> modifier (minimum of +1)" (Tasha's
  Alchemical Savant) into that option and a `healing.spell` Modifier (not on Temporary Hit Points) and a one-roll
  (`metadata.oneRoll`) `damage.spell` Modifier gated on the tag and the listed types. shortcut: a spell both healing and dealing a listed type gets both bonuses, and the damage
  bonus lands on its first damage roll whatever that roll's type; no class limit (an Artificer's spells only). Arcane
  Firearm (a focus chosen by an enchantment, not a tool) is not built. Not checked in live Foundry.
- **Not built yet** (framework 4's book rows): the Disadvantage riders of Duplicitous Manuscript and Heart Weaver's
  Primer, and Ritual Caster. The books are not reconverted.

## Metamagic (2026-10-19)

A Metamagic option converts to a feature flagged `flags.wildpath.metamagic` (`quickened`, `twinned`, ...) and, since
2026-12-05, its `castOption` ("Cast options" above): `LEGACY_METAMAGIC` in cast-options.mts is that data, which the
converter writes and which an Item carrying only the old `metamagic` id is read as. Its choice is "Metamagic"
(`choice.id: "metamagic"`), paid from Sorcery Points (`cost.capability: "font-of-magic"`). Its first option is None. The
others are those that apply and that it has the points for (a second pick and a free one: "Cast options" above):

| Option | Offered when | Effect |
|---|---|---|
| Quickened (2) | it costs an Action, and no spell slot was spent this turn | its Action is paid as a Bonus Action |
| Twinned (1) | its slot adds targets | one more target |
| Transmuted (1) | it deals acid, cold, fire, lightning, poison or thunder | one option per other type; with several of those types (Prismatic Spray), one per type and other type, changing that type only |
| Distant (1) | ranged or touch | range x2; touch becomes 30 ft |
| Extended (1) | its effects or concentration last 1 minute or more | durations x2, 24 hours at most; Advantage on its Concentration saves |
| Subtle (1) | always | its Verbal, Somatic and Material component tags go (a costly material stays); none left is `component:none`, which Counterspell can't answer |
| Heightened (2) | it forces a save | when the save is rolled, its caster picks one target (asked when there are several), which saves with Disadvantage: one more roll-mode source |
| Careful (1) | it forces a save | its caster ticks up to max(1, Presence modifier) creatures, its allies ticked already; they succeed without rolling (`automatic-success`) and take no damage where a success halves it (evasion) |

- **Seeking Spell** is a reroll on a missed spell attack, beside Heroic Inspiration (`withSeekingSpell`), for 1 point.
- **Empowered Spell (2026-10-20)** is a choice of its own on a spell that rolls damage dice, beside the one option
  (2024: "even if you've already used a different Metamagic option"). For 1 point (`empower-damage`:
  `metadata.empowered`), once its damage is rolled, up to max(1, Presence modifier) of its dice below their average,
  lowest first, are rolled again and the new rolls are used (`empoweredReroll`, one roll per die size). Its old Action
  is gone. Live: QA Caster's Empowered Fire Bolt rolled 1 and 7; the 1 became a 3 (1d10), the Bandit Captain took 10,
  and 1 point was spent.
- **Payments that share a pool:** two payments of one payer from the same pool, both planned before the Action, are
  committed one after the other (`chainPayments`). Seeking's point comes after Quickened's two, not over them.
- **Quickened afterwards (2026-10-20):** a Quickened cast (since 2026-12-05, any use tagged `no-leveled-spell-after`)
  records `flags.wildpath.quickenedTurn`. A spell of level 1+
  is then refused by the authority and greyed on the action bar for the rest of that turn (`requiresContext`).
- **Extended's Advantage:** its effective definition has `concentration.advantage`; the caster's concentration marker
  then carries a RollMode on `concentration`.
- **Heightened and Careful (2026-10-20).** The configuration effect `set-save` marks the spell's save
  (`save.heightened`, `save.careful: <count>`), and the save roll stage asks its caster (`metamagicSaves`). A CHOICE
  prompt now carries its `type`, `max` and ticked defaults to the chooser. The Action's source carries its disposition,
  so its allies can be told apart.
- **Live (2026-10-20), Heightened and Careful:** a two-target save spell (8 fire, half on a success) from sorcerer 5 QA
  Caster at QA Ally and the Bandit Captain.
  - Careful: QA Ally came ticked; it saved without rolling and took nothing, and the Captain failed and took 8.
  - Heightened: the Captain was picked and saved with 2d20kl + 7.
- **Live (2026-10-20):** as a sorcerer 5, QA Caster's Quickened Fire Bolt spent its Bonus Action and 2 points. Magic
  Missile was then greyed and refused ("no other spell of level 1 or higher").
- **Live (two browsers, 14.369):** QA Caster, as wizard 5 and sorcerer 3 with 3 points, spent its Action. The action bar
  kept Fire Bolt usable. Player1 cast a Quickened Fire Bolt, which spent the Bonus Action and 2 points. It missed with a
  10, Seeking Spell rerolled it to 25, and it hit for 2d10. Points went from 3 to 0.

## Tactical Mind (2026-10-19)

2024 Tactical Mind (fighter level 2): when the fighter fails an ability check made through an Action (`definition.check`),
its own offer adds "Tactical Mind: add 1d10" (beside Heroic Inspiration and Bardic Inspiration). Since 2026-10-31 it is a
plain test offer (`flags.wildpath.testOffer`: `{tests: ["check"], faces: 10, pool: "second-wind", refundOnFail: true}`),
like Indomitable's reroll (`bonus`: its fighter level as a class-level expression); no engine code names the fighter.
- **Paying:** it is paid from its Second Wind pool, and the use is kept when the check still fails (`refundOnFail`: the
  check stage leaves the payment out).
- **shortcut:** a check rolled from the sheet gets no offer.
- **Live (two browsers, 14.369, physical dice):** QA Caster as a level-2 fighter failed Hide (DC 15) with a 5. A 1d10 of 9
  still failed, and Second Wind stayed at 2. A 1d10 of 10 succeeded, and Second Wind went to 1.
