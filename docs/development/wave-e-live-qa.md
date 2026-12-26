# Wave E live check (two browsers)

Wave E (2026-11-28 to 11-29) built twelve designs as engine parts and SRD converter reads, each tested in Node only:
every commit says "nothing checked in live Foundry". This list is the plan's Phase 4 live check (wave E plan section 5,
C13): one converted SRD document per design, played on a GM client and a Player client, so a reviewer sees the part
work end to end (who rolls, who answers, what persists). It proves no new rule; each case names the Node tests that
already cover its rules.

## Preconditions

- Foundry 14.369; the GM in one browser, one Player in the other (the `foundry-gm` and `foundry-player` Playwright
  sessions), both on one square Scene with 5-ft fields and walls off unless a case says otherwise.
- The served build is the committed HEAD (record its SHA). Refresh the SRD compendium copies first (`pack-refresh`):
  several wave E documents were renamed, removed or reshaped (wave E plan section 6), and a world copy made earlier is
  not refreshed (True Strike, Dragon's Breath (Exhale), Falling Net's escape checks, Searing Smite's start-of-turn save).
- A Player character of level 5 (`QA Caster` or any level 5 PC) owned by the Player; GM creatures from the SRD
  compendium. Combat started where a case needs turns. Where a case needs one die value (a natural 20, a 1), set the
  dice policy to manual/physical dice for that roll and enter it.

## Cases

| # | Design | Document | Initiator | Answers | Proves |
| --- | --- | --- | --- | --- | --- |
| 1 | hit-riders | Giant Slayer | Player | GM | ExtraDamage on a creature type and an `attack.hit` save rider |
| 2 | escape-any-effect | Net | Player | GM | a hold with a body (`metadata.holder`), escape and destruction |
| 3 | use-action-within | True Strike | Player | GM | `uses` with a weapon picked at the cast, the level table, the type choice |
| 4 | area-eligibility-bars | Antilife Shell | Player | GM | `bars` on moves, reach and `pressed: "ends"` |
| 5 | area-lifecycle | Delayed Blast Fireball | Player | GM | `clock` ticks and an `area.ended` trigger |
| 6 | item-lifecycle | Wand of Magic Missiles | Player | - | a `pool.changed` Trigger: the last charge's d20 and destroy row |
| 7 | effect-end-conditions | Invisibility | Player | - | `endsWhen` (attacks, damages, a cast) |
| 8 | reduce-to-zero-redirect | Deflect Attacks (Reduce) | GM | Player | `damage.reduced` zero-outcome Redirect |
| 9 | hit-dice-spend | Arcane Vigor | Player | - | `spendAmount` Hit Die pools at a higher slot |
| 10 | effect-grants-action | Dragon's Breath | Player | Player | an effect's `grantedActions` on an ally |
| 11 | srd-area-reads | Gibbering Mouther | GM | Player | an own `CarriedArea` of Difficult Terrain and a per-target behaviour draw |
| 12 | srd-effect-reads | Searing Smite | Player | GM | a hit target, a `turn.started` damage Trigger and `repeatSave` |

For each case record: the SHA, the chat card(s) on both clients, the Actor/effect state after (HP, conditions, pool
values, Tokens), any console error on either client, and a pass/fail line under "Results" below.

### 1. Giant Slayer hit

Setup: give the PC a Longsword and the Giant Slayer template (enchant it onto the Longsword). GM places an Ogre (a
Giant) and a Goblin adjacent. Act: the Player attacks the Ogre with the Longsword until it hits, then the Goblin.
Expect: +1 attack and damage on both; against the Ogre only, an extra 2d6 of the weapon's type and a DC 15 Strength
save the GM rolls for the Ogre, Prone on a failure; the Goblin takes no extra dice and makes no save. Node:
`test/dnd5e-converter-hit-riders.test.mjs`.

### 2. A Net and its holder

Setup: the PC holds a Net; GM places a Bandit within 15 feet. Act: the Player throws the Net. Expect: on a failed
Dexterity save the Bandit is Restrained and an object Token "Net" (AC 10, 5 HP) appears over it on both clients.
Then (a) the GM uses the Bandit's Escape (DC 10 Strength (Athletics)): success ends Restrained and deletes the Net Token;
(b) repeat, and the Player attacks the Net Token with a slashing weapon for 5: the Net is destroyed and Restrained
ends; (c) bludgeoning damage to the Net does nothing (Immunity). The Net Token never gives cover and never blocks a
step. Node: `test/dnd5e-converter-escapes.test.mjs`, `test/holders.test.mjs`.

### 3. True Strike at level 5 with a +1 weapon

Setup: the PC (level 5, proficient) holds a +1 Longsword. Act: cast True Strike, pick the Longsword and pick Radiant
as the damage type. Expect: one attack with the spellcasting ability modifier (not Strength) plus 1 and proficiency,
the weapon's damage plus 1 and an extra 1d6 Radiant (the level 5 row), all of the weapon's damage Radiant when picked;
a weapon the PC is not proficient with is not offered. No separate "True Strike (Spellcasting Attack)" Item exists.
Node: `test/dnd5e-converter-uses.test.mjs`.

### 4. Antilife Shell

Setup: the PC casts Antilife Shell; a second PC (or any creature of the Player's) stands inside the 10-ft Emanation
at its edge; GM places a Goblin outside the Emanation adjacent to that creature, and a Zombie (Undead) beside it.
Expect: the Goblin cannot be dragged or moved into the Emanation (refused on the GM's drag too); a GM Scimitar attack
from the Goblin on the creature at the edge (within its 5-ft reach) is refused with the barred-reach notice
(`WILDPATH.NOTICE.AreaBarredReach`), while a ranged attack or a spell on it is allowed; the Zombie walks in freely. Then the Player moves the PC toward the Goblin so the edge would cross it: the spell ends
(`WILDPATH.NOTICE.AreaPressed`). Node: `test/area-bars.test.mjs`, `test/dnd5e-converter-area-bars.test.mjs`.

### 5. Delayed Blast Fireball's end

Setup: combat with the PC and two GM creatures within 20 feet of a point. Act: cast Delayed Blast Fireball (Create
Bead) at that point and end the PC's turn twice. Expect: no damage while it lasts; ending concentration (or the
duration) explodes it once on the GM's client, a Dexterity save per creature in the 20-ft Sphere for 12d6 + 2d6 Fire
(one die per caster turn end), half on a success; the Region is gone after. Node: `test/area-clock.test.mjs`,
`test/dnd5e-converter-area-life.test.mjs`.

### 6. An emptied wand's d20

Setup: the PC attuned to a Wand of Magic Missiles with its charges set to 1. Act: use Magic Missile from it.
Expect: the cast resolves, the pool reaches 0, and a 1d20 is drawn; on a 1 (manual dice) the wand Item and its Actions
are removed from the PC, on 2-20 the wand stays at 0 charges. Node: `test/dnd5e-converter-item-ends.test.mjs`.

### 7. Invisibility ending

Setup: the PC casts Invisibility on itself; a GM creature nearby. Expect: Invisible on the PC. Act in turn on three
separate casts: (a) the PC attacks: Invisible ends after that attack (the attack still has Advantage); (b) the PC
deals damage another way (a damage-only Action): it ends; (c) the PC casts a spell: it ends. Moving or using an
object does not end it. Node: `test/dnd5e-converter-effect-endings.test.mjs`.

### 8. Deflect Attacks' Redirect

Setup: a level 5 Monk owned by the Player with Focus Points; GM places a Bandit and a second Bandit within 5 feet of
the Monk. Act: the GM attacks the Monk with a melee weapon that hits. Expect: the Player is offered Deflect Attacks
(Reduce); taking it reduces the damage by 1d10 + Dexterity + Monk level; if that brings it to 0, the Player is offered
the Redirect (1 Focus Point), picks the other Bandit within 5 feet (60 feet for a ranged attack), who makes a
Dexterity save against the Focus DC for 2 Martial Arts dice + Dexterity of the attack's damage type. A reduction that
leaves damage offers no Redirect. Node: `test/dnd5e-converter-reduce-zero.test.mjs`.

### 9. Arcane Vigor at slot 3

Setup: a PC with Arcane Vigor, a level 3 slot and at least 3 unspent Hit Point Dice, below its maximum HP. Act: cast
it at slot 3 and choose 3 dice. Expect: the Hit Dice prompt (`WILDPATH.PROMPT.HitPointDice`) allows 1 to 3 (3 is
refused at slot 2, 0 always), spends the largest dice first, and heals their roll plus the spellcasting modifier; the
slot and the dice are spent once. Node: `test/dnd5e-converter-hit-dice.test.mjs`.

### 10. Dragon's Breath on an ally

Setup: two PCs, both owned by the Player (or a second Player). Act: cast Dragon's Breath at slot 3 on the other PC
(touch, willing) and pick Fire. Expect: the ally's Actor gains "Dragon's Breath (Exhale)" on its action bar while the
caster concentrates; the ally uses it (a Magic action): a 15-ft Cone, a Dexterity save at the caster's DC, 4d6 Fire,
half on a success. Ending concentration removes the granted Action. Node: `test/effect-granted-actions.test.mjs`,
`test/dnd5e-converter-effect-grants.test.mjs`.

### 11. A Gibbering Mouther

Setup: combat; the GM places a Gibbering Mouther and the PC 15 feet away. Expect: the 10-ft Emanation around the
Mouther is Difficult Terrain for the PC's movement and moves with it. At the start of the PC's own turn within 20 feet
of the Mouther (Gibbering: `around` with `on: "others"`; nothing happens on the Mouther's turn) the PC (Player rolls)
makes a Wisdom save; on a failure a 1d8 is drawn for the PC alone and its row applies for that
turn ("does nothing": no Action, Bonus Action, Reaction or movement; "takes no action or Bonus Action": those two);
other rows are named for the GM. Node: `test/dnd5e-converter-area-reads.test.mjs`.

### 12. Searing Smite

Setup: combat; the PC has Searing Smite and a melee weapon; a GM Ogre adjacent. Act: hit the Ogre, then cast Searing
Smite (Bonus Action) at the creature hit. Expect: +1d6 Fire on that hit; at the start of each of the Ogre's turns 1d6
Fire, then a Constitution save at the PC's spell DC (the GM rolls), the effect ending on a success. No separate
"Searing Smite (Start of Turn Save)" Item. Node: `test/dnd5e-converter-effect-reads.test.mjs`.

## Known limits (not failures)

Each commit lists its limits; the ones a tester meets here: Giant Slayer's rider on `enchanted:<key>` answers every
binding of that template; a Net Token's landing space when it is destroyed is not judged; True Strike's own `uses`
do not nest; a Delayed Blast Fireball dropped by hand before the end is by hand; Gibbering rows other than the two
read are named only; the Wand of Wonder's chosen-point results are the GM's.

## Results

2026-12-06, SHA 20ddec6aa, agent-automated two-browser run (GM and Player clients, headless Foundry 14.369, scene
"qa1"). Setup: build and build:packs succeeded, the content stamp matched (da8b0ad430c885fa), 53 world Items were refreshed. Evidence is the live
documents and chat cards; nothing was filed. Cases 13 to 18 were added during this run.

1. Giant Slayer: PASS. On the Ogre: +7 to hit, 1d8+4 and 2d6 slashing, a DC 15 Strength save rolled by the GM, and Prone on a failure. On the
   Goblin: no extra dice and no save. The save card is posted before the attack card.
2. Net: PASS. The Bandit was Restrained and a Net Token appeared on both clients. Escape (DC 10) failed, then succeeded, and the Net was removed.
   Bludgeoning 6 did nothing (immune). Slashing 10 destroyed the Net and ended Restrained. Cover and step blocking were not checked.
3. True Strike: PASS. Sorcerer 5 with a +1 Longsword: +8 to hit, 1d8+5 radiant and 1d6 radiant. A Dagger it is not proficient with was not
   offered.
4. Antilife Shell: PASS. The Goblin's move in was refused, its Scimitar was refused as out of reach, a Shortbow hit, and the Zombie walked in.
   Moving the druid into the creature ended the spell, but the notice showed on the GM client only. A ranged attack within 5 ft of a hostile
   creature rolled 1d20, without Disadvantage (not investigated).
5. Delayed Blast Fireball: PASS. No damage across two of the caster's turn ends. Ending concentration made it explode once: 12d6+2d6 = 51 fire,
   three DC 17 saves failed, the region was removed, and both clients got the card.
6. Wand of Magic Missiles: PASS. A d20 of 7 at 0 charges left the wand intact, and using it again was refused. A d20 of 1 destroyed the wand and
   its Action. A single target got 1 dart, with no prompt for the other 2 darts.
7. Invisibility: PASS. Moving did not end it. An attack (at Advantage), damage and casting Mage Hand each ended it. The GM console logged 9 errors:
   "Failed data preparation ... reading 'filters'". They come from core Token._configureFilterEffect on preview Tokens at the Wizard's old
   position. Their source was not found.
8. Deflect Attacks: PASS. The Player got the Reaction prompt. Reduce 8+3+5 took the damage to 0. Redirect hit Bandit8b: the Dexterity save
   failed and 2d8+3 = 11. Focus 5 went to 4. With physical dice, 20 damage reduced by 1+3+5 took HP 38 to 27, and no Redirect was offered.
9. Arcane Vigor: PASS. 0, 3 and 4 dice at slot 2 were refused. 3 dice at slot 3 healed 14, spent the slot, 3 Hit Dice and the Bonus Action.
   The number input renders max="[object Object]": prompt-adapter prints an expression's object. "Largest dice first" was not checked (only d6s
   were present).
10. Dragon's Breath: PASS. The ally gained the Exhale Action. An exhale due east dealt 4d6 fire to Bandit10. Incapacitating the caster removed the
    Action and the effect. An off-axis click snapped the cone in another direction.
11. Gibbering Mouther: PASS. Nothing happened on its own turn. At the PC's turn start, the Player rolled the save, then 4 (no economy) and 6
    (no Action or Bonus Action). Its aura costs double movement and moved with the Mouther.
12. Searing Smite: PASS. +1d6 fire and Seared. At the Ogre's turn start, 1d6 fire and a DC 14 Constitution save rolled by the GM: failed once, then
    passed (17) and the effect ended.
13. Quickened Spell and ritual casting: PASS. Fire Bolt spent the Bonus Action and 2 Sorcery Points and kept the Action. Detect Magic outside
    combat offered the free ritual and spent no slot; in combat the ritual option was not offered. The SRD Detect Magic put an empty effect on
    every creature within 30 ft and none on the caster.
14. Forcecage: PASS. The GM's move out of the cube was refused. A click on a grid vertex placed the cube half a cube off from the click.
15. Relentless Endurance: PASS. 20 damage left the Orc at 1 HP and spent its use. Disintegrate (86 force, the save rolled by the Player) left it
    Dead and did not spend the use.
16. Steel Defender: FAIL. The summon worked, and Force-Empowered Rend spent the Bonus Action, then the Action, then was refused. But the Player
    cannot move the summoned token: "User Player1 lacks permission to update Token". The token gives the Player ownership 3, and a Mage Hand
    summon with the same ownership moves fine. The difference: the Steel Defender's token carries embedded Items (commandedActions).
    Recheck 2026-12-06, SHA 20ddec6aa (no commit after it touches this; Foundry restarted on a fresh build and build:packs): still FAIL.
    Rend now passes: in combat on the Artificer's turn it hit Bandit16 (13 to hit, 8 force) and spent the defender's Action and the
    Artificer's Bonus Action; the next two uses were refused ("No Action left") and the Artificer's Action stayed 1. The token still fails:
    a new summon refused the Player's rotation and move with "User Player1 lacks permission to update Token". Both clients hold delta
    ownership {Player1: 3} and system.companion, but the server's stored Token delta has ownership null and no system.companion, so the
    summon's setControllers update never reached the database (the old token's delta ownership was also null after the restart). Once
    the GM wrote the ownership again by hand, the server kept it and the Player could rotate and move the defender.
17. Lucky and Brutal Strike: PASS. The world Lucky had to be given rollModeOffer by hand, because the premium copy predates it. Lucky offered before
    the roll: 2d20kh, points 4 to 3. Reckless Attack, then Brutal Strike: Lucky not offered, 1d20, Hamstring Blow 1d10.
18. Hunter's Lore known defenses: PASS. Once Zombie18 was marked, the Longbow tooltip read "Zombie18: immune to Poison, Exhaustion, Poisoned". The
    Hidden Zombie stayed invisible to the Player and appears nowhere in the Player's DOM.

### Round 1 recheck

2026-12-06, SHA 1b58de126 (branch live/qa1, the six round 1 fix commits after 20ddec6aa), agent-automated two-browser run
(GM and Player clients, headless Foundry 14.369 restarted on the new build, scene "qa1"). Setup: build and build:packs
succeeded, the systems/wildpath link points at the worktree, and the pack refresh updated 5 world Items (among them
Detect Magic on QA13 Sorcerer and Force-Empowered Rend on Steel Defender). Neither client logged a console error,
only expected refusal warnings.

- live-16-ownership (Steel Defender): PASS. The Player summoned a fresh defender as QA16 Artificer. The Player rotated
  it (0 to 90 to 45) and moved it twice through `TokenDocument#move`, with no permission error. The server's stored
  Token (read with `DatabaseBackend.get`) kept delta ownership {Player1: 3}, system.companion and the 5 embedded
  Items. In combat on the Artificer's turn the Player commanded Force-Empowered Rend at Bandit16: it hit (10) for 12
  force, spent the defender's Action and the Artificer's Bonus Action, and the Artificer's Action stayed 1.
- live-ranged-adjacent: PASS. Bandit17's Light Crossbow at QA17 Barbarian (adjacent and hostile) rolled
  `2d20kl + 3` (3, with 8 dropped). An earlier try rolled 1d20 because the Barbarian was still Reckless (Advantage
  against it cancels the Disadvantage), which is correct. The Reckless status was then removed for the clean roll.
- live-magic-missile-darts: PASS. QA13 Sorcerer cast Magic Missile at a level 1 slot at Bandit5a alone. There was no
  share prompt. The card shows "x3" with the hint "Targeted 3 times" on both clients, and HP went from 118 to 109
  (one 1d4+1 roll of 3, times three darts).
- live-detect-magic-effect: PASS. With a hostile bandit 5 ft away and QA14/QA6 Wizards within 30 ft, the free
  ritual Detect Magic put its effect on QA13 Sorcerer only. No other Token on the scene got it. The effects left
  from round 1 were deleted first.
- live-area-placement-offset: PASS. A click on vertex (1500,1100) placed Forcecage on columns 13-16 and rows 9-12,
  which is x 1300-1700 and y 900-1300, centered on the click. Dragon's Breath (Exhale) from QA10 Ally, started at
  the edge vertex (1400,2300) and aimed 9 east and 1 south, previewed an east cone (1, 3 and 5 fields across
  columns 14-16). Bandit10 failed its save and took 12 fire.
- live-small-ui: PASS. Arcane Vigor's Hit Point Dice input renders `type="number" min="1" value="1"` with no max.
  The authority still refused 3 dice at slot 2 ("That can't be done right now. The GM can see why."), and nothing
  was spent. After the Player moved QA4 Druid's Antilife Shell onto a bandit, the Player got the AreaPressed notice
  once ("Antilife Shell ended: a move carried its edge across a creature it keeps out or in."). The GM also got it
  once, the region was removed and concentration ended.

Notes: a real mouse click on the board landed on an overlay section, so canvas clicks were sent as pointer events
to the board instead. Several setup resets were made by hand on the GM client: Actions spent outside combat, a level 7
slot for Forcecage and a level 5 slot for Antilife Shell. The test Tokens BanditDM and BanditAS were made for this run
and then deleted.

### Rerun after the donor merge

2026-12-26, code SHA cd8e11abc (branch port/live-proof-donor), agent-automated two-browser run (GM and Player1, Foundry
14.369, a fresh copy of `pathing-wild`, scene "qa1"), dice fixed through `CONFIG.Dice.randomUniform`. **18/18 PASS**, and
neither client logged a console error. What differs from the first run, or adds to it:

- 2: Escape failed on a 2 and succeeded on a 19 (the Net Token went); the Net ignored a Club and fell to a Longsword.
- 4: the notice that the spell ended now shows on both clients.
- 6: the wand must be equipped. On a d20 of 1 the wand and its Action both go. Items created by script without the
  drop's `grants` link lose only the Action.
- 8: 5 damage was reduced to 0, Redirect asked which creature, and Focus went from 5 to 4.
- 10: ended by incapacitating the caster. The caster itself carries no "Concentrating" effect to delete.
- 11: both read rows (1-4 and 5-6) applied. The aura cost 10 feet a square and moved with the Mouther.
- 16: the Player rotated and moved the fresh defender. Rend took its Action and the Artificer's Bonus Action, and a second
  Rend was refused.
- 17: Lucky's offer needed no hand edit this time.
- Not repeated: the Hit Dice order in 9, and what the Net does to cover and steps in 2.
