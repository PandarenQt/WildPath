# Roll Architecture

WildPath separates the rules meaning of a roll from the mechanism used to obtain its result.

```text
Rules / Resolution Stage
        ↓
RollRequest
        ↓
RollProvider selection
        ↓
provider implementation
        ↓
RollResult
        ↓
Resolution interprets the result
```

## Responsibility Split

- Rules determine **what** must be rolled and which modifiers/mode apply.
- `RollProvider` determines **how** the result is obtained.
- Resolution determines **what the result means**.
- Transaction/commit determines **what persistent state changes**.
- Presentation explains the request/result to users.

Attack, save, check, damage, healing, concentration, and other rules domains must not branch on
whether dice were digital, manual, or physical unless a future explicit rule requires it.

## Current Contracts

`module/helpers/rolls.mjs` owns the plain-data contracts and validation for:

- `RollRequest`
- semantic roll types
- roll modes
- visibility policy
- authority metadata
- manual input mode
- roll provenance
- `RollResult`
- natural die versus modified total
- dice/term preservation where available
- request/result correlation
- cancellation/failure codes
- plain-data serialization validation

D20 requests preserve the natural die separately from the total so natural 1/20 and later die-face
mechanics remain possible. Known modifiers belong in the request; physical/manual users should not
need to recalculate rules-owned modifiers.

## Provider Selection

`module/resolvers/roll-provider-resolver.mjs` owns application-level provider selection and execution.
It currently supports provider registration/selection and includes factories for:

- manual roll provider
- physical dice provider
- deterministic test provider

Provider selection may consider request metadata, policy, authority, and available providers. Rules
domains do not choose providers directly.

**Dice policy.** The world setting `wildpath.dicePolicy` (GM-controlled; `digital` or `physical`)
names the provider on the rolling client: the Foundry runtime registers the digital and physical
providers and passes `dicePolicyRollContext(game)`, whose `providerId` getter is read per roll. Under
`physical` the roller types the dice into the roll prompt (natural d20, or the total for damage and
healing). The prompt's title names the roll as the chat card does (`rollLabel`: "Concentration save",
"Fire damage"); a save asked of one creature names whose save it is, and a roll with no label reads "Enter your roll".

**The GM's roll request (2026-12-27).** `applications/roll-request.mts`: a public card (`flags.wildpath.rollRequest`) with a
Roll button per creature. Each press is a sheet roll with `request`, the card's id, kept with its total on
`flags.wildpath.rollTest`; the active GM reads every roll card made and writes the total on the request. What changes a
roll afterwards (a reroll, Portent, a test offer) posts a card with the new total, or `succeeded`, so it replaces the first.
The DC and who succeeds are on a second card, whispered to the GMs.

**Group checks (2026-12-29).** The request also takes `tests` (each creature picks one per roll), `rounds` (a creature's later
rolls name the request `<id>:<round>` and are kept under `<entry>-<round>`), and `help` (a helper posts `flags.wildpath.rollHelp`
in place of a roll and adds `help` to that round's others). How it is judged is on the GMs' card alone: `group`
(`{mode: "majority"|"average"|"running", successes?, failures?}`; none: each creature alone) and `outcomes`
(`[{min, uuid?, to: "failed"|"succeeded"|"all"}]`, the highest row reached). `judgeRequest` and `outcomesDue` are pure. With
every roll in, the active GM's button runs the row's Action through `dealDamage({actionUuid, tokenUuids})`
(`applications/gm-damage.mts`): an authority Action on each creature, without cost, area or source (`gmActionDefinition`: a spell at its own level, without their slots or their concentration).

**Rolls outside an Action (2026-11-07).** A sheet roll (`Actor#rollTest`), initiative, spent Hit Dice, level-up Hit
Points, 4d6 ability scores, a rest's partial refill (a wand's charges), Recharge and Portent's foretelling rolls are each
one RollRequest answered on the rolling client by the same policy (`game.wildpath.requestRoll`, through
`requestShownRoll`/`requestShownDice` in `adapters/foundry-digital-roll-provider.mjs`). Digital dice are posted as rolled,
typed dice as their total. Initiative is a d20 test (`Combatant#rollInitiativeDice`, used by `Combat#rollInitiative`
and `Combatant#rollInitiative`), so a physical roller types the d20. The GM rolls Recharge at the turn start under the
same policy, as the GM's monster saves are, after the turn's refills are written. Each Portent d20 is its own request,
so a physical roller types each die. Spent Hit Dice floor each die (`hitDiceSpend`: `2d8min4` at Fortitude -3), so the
total alone gives the healing. A creature's refill, Recharge and Portent prompts name it (`WILDPATH.ROLL.Whose`), since a
GM's Party Rest asks the GM for every character's dice. Closing the prompt rolls nothing: Hit Dice stay unspent (no
further size is asked for), initiative stays unrolled and the rest of the set waits, Recharge stays spent, level-up keeps
the fixed Hit Points, a refill gives nothing back, the ability-score button rolls the rest on the next click, and
Portent's unrolled dice are lost with the old ones. A creature whose rules give `maximum` on `healing.hitDie` spends
its Hit Dice unrolled (each die its largest face), so no prompt is asked; `double` doubles the rolled healing
(rule-elements.md, Hit Point Dice outcomes).

**Identical monsters share one initiative roll (Q163 (a), 2026-12-28).** The world setting `sharedInitiative`, on by
default, in `Combat#rollInitiative`, so Roll All, Roll NPCs, one Combatant's die and a reroll all follow it.
- Identical (`Combatant#initiativeLikeness`): `npc` Actors no player owns, that are Tokens of one Actor, or of Actors of
  one name with one compendium source (each drop from a compendium makes a new Actor). Summons only within one cast.
- One roll, prompt and card for the group; the card's `flags.wildpath.initiativeGroup` lists its Combatants. A visible
  one speaks for it and the card counts only the visible ones. Portent on that card replaces the roll of all that still
  have its total; a test offer's die counts only for the creature that pays for it.
- A creature whose roll mode, modifier, dice or situations differ now rolls apart from the others.
- One not rolled yet takes, without a roll or a card, the number most of its kind have, a number set by hand included.
- A reroll counts for those that had the same number as the one rerolled, so one the GM changed by hand keeps its own. A
  macro's own `formula` always rolls. `Combatant#rollInitiative` (one Combatant, no card) rolls for itself.

The rule for what stays on Foundry dice: a roll the rules give a creature (its test, its initiative, its Hit Dice, its
feature's dice) follows the policy, whoever's client rolls it; a timer or event table the system rolls for the GM's
bookkeeping, of no creature's own, still uses Foundry dice directly: a stable creature's 1d4 hours, contagion
incubation, chase complications and Bastion events.

**Several saves at once (2026-10-18).** When one client rolls two or more saves for an Action (the GM's
monsters in a Fireball), its client setting `wildpath.batchSaves` decides (`answerSaveBatchLocally`):
- `physical` (the default): one window under physical dice; otherwise each is rolled digitally as before.
- `always`: one window, whatever the dice.
- `never`: every save is rolled digitally, even under physical dice.

The window (`requestBatch` on the Foundry prompt port) has a row per creature: its name, a die input, and the
formula below it. A typed row is taken as rolled (with physical provenance under physical dice), and an empty
row is rolled digitally ("Roll the rest"). A row the rules reject is asked again on its own. A single save is
asked for alone. Heroic Inspiration's questions stay one per creature. Other users' saves are separate prompts,
each titled with its creature's name (`saver`, the only part of the target sent to its roller), the save's ability and the
Action it is against (`cause`: "Goblin: Agility saving throw against Fireball"). A cause whose chat card is whispered (a GM's
private roll) is not sent (`postsPrivately`). The batch window's title names both when every row makes the same save.
An attack roll against one creature is titled with that creature's name (`attacked`), unless the GM keeps it hidden.

Live (two browsers, 14.369, physical dice):
- QA Caster's 3rd-level Fireball caught four GM creatures and two of Player1's characters.
- Player1 got their two saves while the GM's window listed QA Saver, QA Failer, QA Ally and the Bandit Captain.
- The GM typed 10 and 4 and pressed "Roll the rest". The one card showed six saves (typed 10 → 60 saved, typed
  4 → 9 failed, two rolled) and 28 fire, halved for each success.
- With `never`, the GM got no window, and the four monster saves were rolled.

**Total bounds.** `validateRollResult` rejects a total the requested dice cannot produce
(`simpleFormulaBounds` over the authority's own request formula: `NdF` and integer terms only) for
total-mode requests and for d20 requests with a known modifier, whoever rolled it. The roll prompt
carries the same min/max. Foundry's `DialogV2.input` does not enforce them, so a rejected answer
makes the chooser's client notify the user and prompt again, up to three times. Each single request a
client answers goes through that one loop (`answerAskingAgain` in the multiplayer coordinator): one routed to
a Player, the authority's own (the GM's Action, and every run the GM starts itself: a `useAction` follow-up, an
`action.completed` follow-up, an area or Trigger Action) and a sheet roll. Saves rolled together in the
batch-saves window keep their own per-row loop (`answerSaveBatchLocally`), also three tries. For a rejected
entry, only the third one, a closed prompt, or the GM cancelling the Action meanwhile ends the resolution, so a
follow-up whose parent has already paid (a drawn Eye Ray) is not lost to one typo. The third comes back as `ROLL_NOT_ENTERED`:
the GM's own cancels the Action, for everyone asked, with the reason; a Player's goes to the GM as a prompt that failed
does, and the Player is told (`ROLL_LEFT_TO_GM`). Any other failure (a prompt that throws) still ends it at once.

## Foundry Digital Adapter

`module/adapters/foundry-digital-roll-provider.mjs` translates a WildPath `RollRequest` into the
Foundry V14 Roll implementation and normalizes the evaluated roll back into a WildPath `RollResult`.
Foundry Roll instances do not become the domain representation and must not be stored directly in
ResolutionState.

## Manual / Physical Dice

Manual and physical providers can return a structured input requirement when user input is missing.
The pending interaction must be surfaced through the canonical ResolutionState `roll` request and a
generic application/presentation adapter. Domain code must not call browser prompts or Foundry UI
directly.

The intended flow is:

```text
RollRequest
→ manual/physical provider
→ input required
→ ResolutionState pending `roll` request
→ ChoiceCoordinator / PromptPort
→ correlated manual response
→ RollResult validation
→ Resolution resumes
```

## Damage and healing rolls (2026-10-14)

Each damage or healing component without a fixed amount is its own roll request: `damage-roll`,
`damage-roll:1`, … and `healing-roll`, `healing-roll:1`, …
- **Why one per component.** Every damage type has its own total, so resistance lands on the right part, and a
  Player with physical dice types one total per type.
- **Flat parts.** A component's flat part rolls with it: "1d8 + 3", or "2d8 + mod(wits)" for Cure Wounds
  (`rolledBonus` in `action-definitions.mjs`).
- **The creature's damage modifier** (`damage.modifierTotal`) goes on one component, the first weapon component
  or else the first. If that component has a fixed amount, the modifier is added to the amount once instead.
- **Criticals.** A critical hit doubles each component's dice and none of the flat parts. It doubles them for the
  creature it hit only: when only some of an Action's hits are critical (one target Paralyzed within 5 ft), the shared
  roll is not doubled and each component's dice are rolled once more as extra damage kept for those creatures
  (`metadata.targetRefs`: only the refs no other hit creature shares, so unlinked copies of one Actor stay apart).
- **Misses.** When every attack misses, nothing rolls, unless a part has a `missOutcomePolicy` (rule-elements.md).
- **Compound rolls.** A component whose expression multiplies, divides, rounds, bounds (`min`, `max`) or subtracts dice
  rolls as its whole formula ("2 * 1d4", "max(1, 1d6 - 2)", `compoundFormula`), healing too; a division without a
  rounding of its own rounds down. A total outside what the formula can come to is refused (`rollBounds`), typed or
  digital, as for a plain sum. A component's rolled amount is whole and never below 0, so "1d4 - 2" deals nothing on a 1.
  On a critical hit each die count doubles; of dice multiplied by dice only the last.
  shortcut: such a roll's dice are never rolled again (Empowered Spell's kind), as one die's change is not the total's.

Before this, a second rolled component failed with `MISSING_AMOUNT`, a bonus written into a damage formula was
dropped, and dice healing (the pack's Mending Touch) failed the same way.

Live (two browsers, 14.369):
- Player1's fighter (Might 16) hit with a Flaming Longsword: "1d8 + 3" and "1d6" fire. Against a goblin that
  resists fire, a critical rolled "2d8 + 3" = 17 and "2d6" = 6, and the goblin lost 17 + 3.
- Mending Touch healed "1d8" = 4.

## Bonus dice on d20 rolls (2026-10-14)

A Modifier whose value is dice is rolled with the d20, not added as a number: Bless (+1d4), Bane (−1d4, written
`0 - 1d4` or `-1 * 1d4`), Guidance, Resistance.
- **The statistic.** `WildPathStatistic#dice` lists the applied dice Modifiers; they add nothing to
  `totalModifier`.
- **The snapshots.** The attack, save and check snapshots (combat-statistics.mjs) carry them as `dice`. The runtime
  passes them on: an attack's `attack.dice`, each target's save dice as `save.diceByTarget`, a check's
  `check.dice`, and a reaction's attack.
- **The roll request.** It adds them after the d20 as `purpose: "bonus"` terms, signed: "2d20kl + 1d4 + 4". Advantage
  applies to the d20 alone.
  - The total is no longer the natural d20 plus a known modifier, so only the formula's bounds check it.
  - A physical roller enters the d20, for critical hits, and the total of every die.
- **Odds.** They average over each bonus die's outcomes.

`simpleFormulaBounds` now also bounds keep-highest and keep-lowest dice (`2d20kh` keeps one d20), so an advantage
roll's total is checked too.

## Drawn choices (2026-11-13)

A choice its dice fill (`draw.formula`, action-definitions.md "Drawn choices": Prismatic Spray's d8 for each creature)
is rolled by the pipeline's `action.draw` stage, after `action.range`, as ordinary RollRequests: type `custom`, its
formula, chooser and authority its user's (`source-controller`), `rollKind: "draw"`.
- **One per roll.** `draw:<token>` for a creature's first roll, `draw:<token>:<n>` for the extra rolls an option's
  `again` asks for, `draw:all` for one roll shared by every target. They are asked one at a time, since an extra roll
  depends on the one before.
- **Dice policy.** The RollProvider answers each like any other roll, so a physical roller types one total per
  creature, checked against the formula's bounds; the prompt names the creature ("Prismatic Rays: Goblin",
  `WILDPATH.PROMPT.Title.Draw`). There is no batch prompt for a whole cone yet.
- **Resuming.** The totals are kept in the transient `input.drawn`, so a resumed stage never asks for one again.
- **An effect's rolled amount (2026-11-13).** The `action.effects` stage asks the same kind of roll (`rollForTargets`)
  for an effect whose `amount` is a formula (a Demilich's 4d6 Hit Point drain): `amount:<effect id>:<token>`, one for
  each creature the effect reaches, named for it, kept in `input.drawn` beside the draws.

A RollTable draw (`draw.table`: a Bag of Tricks) and an effect's `drawsAtTurnStart` still draw the table
through Foundry's `RollTable#draw`, not the RollProvider.

## ResolutionState Integration

Roll requests/results in a staged resolution are plain serializable data and correlate using stable
resolution/request identities. Stale, duplicated, mismatched, or invalid results must be rejected.
A waiting roll may pause resolution without rerunning already completed stages.

Do not store:

- Foundry Roll instances
- `Map` / `Date` / arbitrary class instances
- Applications / DOM nodes
- functions / callbacks / Promises

in the serializable roll or ResolutionState contracts.

## Advantage / Disadvantage and Modifiers

The provider executes the already-resolved roll mechanics. It does not decide whether the Actor has
advantage/disadvantage, proficiency, an ability modifier, or another rules contribution. Those are
resolved by the owning rules domains before the `RollRequest` is created.

**Ability modifiers (maintainer decision, 2026-10-14).** Saves, checks and initiative add the creature's ability
modifier automatically: floor((score − 10) / 2) of its prepared score, so a transformation's form score counts.
The authority adds it to the Modifiers it reads (`resolveActorSaveStatistic`, `resolveActorCheckStatistic`,
`actorAbilityModifier` in `helpers/combat-statistics.mjs`).
- **Saves** add the save's ability (a Fortitude save adds Fortitude), and so do concentration saves.
- **Checks** add the check's `ability`. A check that names only a skill adds no ability modifier, as no skill table
  exists yet.
- **Initiative** is an Agility check, so it adds Agility, and Modifiers on `check.agility` reach it.
- **Proficient saves** also add the proficiency bonus (attack-resolver.md, "Proficiency").
- **Death saves** name no ability, so they add only Modifiers on `save`.
- **Attacks** add their attack's ability, and weapon damage adds the same once (attack-resolver.md).

**Where advantage comes from (2024 rules, 2026-10-14):**

- **Sources.** `RollMode` RuleElements on a creature's features, gear and effects (see rule-elements.md).
- **Attack rolls.** The authority combines the attacker's own modes (`attack`, `attack.<type>`, the
  Action's own included) with the first target's modes on attacks against it (`attacked`,
  `attacked.<type>`).
- **Saving throws.** Each target uses its own modes for the save it makes (`save`, `save.<ability>`), keyed
  by Token.
- **Ability checks.** An Action's own check uses the acting creature's modes (`check`, `check.<ability>`,
  `check.<skill>`).
- **Combining.** Advantage and disadvantage cancel source for source (maintainer decision, 2026-10-14,
  in place of the 2024 rule that any one of each cancels). More sources of advantage than of disadvantage
  give advantage, more of disadvantage give disadvantage, and an equal count gives a normal roll
  (`combineRollModes`).
- **Rerolls (2026-10-20).** An attack, check or save keeps the sources it combined (`rollModeSources`; a save's
  `rollModeSourcesByTarget`). A reroll's own mode (Countercharm's Advantage, a test offer's `rollMode`) is one more
  source, and its own `bonus` (Indomitable; a test offer's `bonus`) is added to the new roll.
- **Rolling.** The `RollRequest` carries the result as `rollMode`, so a digital roll is `2d20kh`/`2d20kl`
  and the kept die is the natural result.
- **Physical dice.** The prompt tells a physical roller to roll two d20s and enter the higher or the lower.
- **Save bonuses.** Each target adds its own save bonus: its Modifiers on `save.<ability>` and `save`,
  the same way attacks read their domains (`resolveActorSaveStatistic`). Before this, live saves rolled a
  bare d20.
- **Critical hits (2024).** A critical hit rolls the attack's damage dice twice and adds flat modifiers
  once. This covers a natural 20 and a forced critical alike. A damage component written as a formula
  string is not doubled yet.

Live (two browsers, 14.369):
- Player1's Melee Strike on a Prone goblin standing next to them rolled `2d20kh` (2 discarded, 10 kept),
  hit AC 5, and dealt 2.
- Player1 struck an Unconscious goblin standing next to them. The roll was `2d20kh` (18 kept), the card read
  "Critical hit", and the damage was `2d8` = 8.
- A GM's Might-save Slam on Player1's Stunned hero requested no roll: an automatic failure for 4 damage.
  The Stunned hero's own strike was refused, because no Action was left to pay.
- A Blinded and Poisoned attacker struck a Blinded goblin: two disadvantages against one advantage. The
  roll was `2d20kl` (11 kept, 12 discarded). The strike was imported from the WildPath Actions
  compendium.

## What a card tells of a roll

A d20 request carries where its number comes from, `metadata.breakdown` (`RollRecord`, `helpers/roll-details.mts`): the
parts of its bonus, worked out by the sheet's own functions (`helpers/breakdowns.mts`), and what gives it Advantage or
Disadvantage. The client that resolves the roll writes it once (`rollRecord`,
`adapters/foundry-v14-roll-breakdown.mts`), with names the roller's own player may know: an unidentified Item by what it is
called to them, an aura of a creature they don't see and an unseen enemy near a ranged attack as "Something unseen", another
side's own feature as "Another creature". `open` marks a roll of a player's creature.

`rollDetails` reads the record with the request and the result, so the rows always add up to the rolled total (what no part
names is "Other rules"). `rollDetailsHtml` draws them as one closed `<details>` below the roll: on the resolution card as part
of its static content, on a sheet roll's card from `flags.wildpath.rollDetails` as the message is drawn. Above them stand its marks, which its dice show
every reader anyway: Advantage or Disadvantage, a natural 1 or 20 that counts as one (typed dice too), and for a reroll the
total it took the place of with what caused it (`was`). `replacedD20` (`helpers/multiplayer-authority.mjs`) finds that
earlier d20, and `foldReplaced` leaves its own row off a card only where the same readers see both; a hidden first roll
leaves no trace. Of several rays only the first is ever rolled again, whatever the others did, so its row is the one replaced. What rolled it again is
named as players may read it (`rerolledTold`: another side's feature by no name) except on a card GMs alone read. A GM-only card that the
GM makes public later loses its rows for players as it is drawn (`data-gm-only`, `hideGmParts`). A sheet roll's reroll is told by its caller (`rollTest`'s `replaces`). A card that others
than GMs read has the rows only for an `open` record; the sheet roll of any other creature writes none unless the GMs alone get it.
Damage and healing dice are told as they counted (`damageDetails`): each face with what it counts as (a minimum, a die
rolled again, one made its highest), the ones left out, dice taken at their highest unrolled, and the half a creature that
saved takes. Damage whose dice changed after its roll is shown at the total it counts at, as a floored d20 is, and the
separate roll of the new dice is left off. Resistance, Immunity and a failure halved by the creature's own Evasion are never told. The parts
of its modifier are its attack's `damageStatistic` (`actionCombatStatistics`).
A public sheet roll of a Token the GM hid is spoken by "A creature" (`hiddenSpeaker`), as its Actions are.
Damage worked out by an effect or a feature is named by it (`WILDPATH.CHAT.Roll.Effect`), damage that brings a creature to 0 is
"Damage down to 0 Hit Points", and a fixed amount a save spared everyone is left off. Beside a creature some of several attacks
hit stands how many did (`hits`); an attack or a check a reaction took something off after its roll (Cutting Words) says
"Lowered to 13" (`lowered`, `withPenalties`), and its rows count what was taken off, so its total agrees with its outcome; a check that stops an Action (`check.counters`) says whether it did. An effect whose Action
only repeats its save (`ends.instead.repeatSave`) posts no card without a roll, as the save posts its own.
Messages from before have no details and look as they did.

## Future Compatibility

Preserve enough structured result information for future mechanics such as:

- rerolling a die
- replacing a die
- adding/subtracting a die after seeing a result
- critical-hit policies
- Empowered-style damage rerolls
- Bardic-Inspiration-style post-roll additions

Do not implement these in the provider unless the owning mechanic requires them.

## Near-Term Integration

Manual/physical roll input routes through the generic ChoiceCoordinator/PromptPort bridge and
through the multiplayer authority coordinator when the expected roller is remote. Live on 14.369
(2026-10-13): under the physical policy a Player typed natural 12 (→ 16) and 1d8 = 4 through the real
prompts; a mistyped 9 was refused, the Player was re-asked, and the chat card showed the authority's
formulas with the validated totals. Typed dice keep the deferring provider's provenance (`physical`).

**Who decides a roll's visibility.** A request's own visibility wins (attack and damage take the
initiator's message mode). Where the rules leave it to the roller (`system`, as for saves), the roller's
client stamps its own `core.messageMode` into `rollResult.metadata.visibility`, and the authority
normalizes it to the allowed set. Live: a Player's public save appears on the card next to the GM's
damage roll.

**Failure feedback.** A failed or rejected Action is reported to the initiator as a private notification,
never a public card, because a failure reason can name things the table should not see.
