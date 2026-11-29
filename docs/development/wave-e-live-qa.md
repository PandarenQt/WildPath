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

Not run yet. Add one line per case: date, SHA, pass/fail, evidence path, and any issue filed.
