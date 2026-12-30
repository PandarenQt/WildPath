# Companions, Summons and Sidekicks

Decided by the maintainer on 2026-10-14:

- Control of a companion or summon can be shared.
- A companion's Action may cost its controller an Action, a Bonus Action and/or movement.
- Sidekicks progress through ordinary, multiclass class records.

## Data

Every Actor has `system.companion`:

```js
{kind: "companion" | "summon" | "sidekick", controllers: ["Actor.abc", "Actor.def"]}
```

A creature with no controllers is no one's companion. The kind is a label for sheets and content; the rules
treat all three alike.

**Its controller's numbers (2026-10-31).** `actor.controllerProficiencyBonus` is its first controller's proficiency
bonus (null with none), which the `controller-proficiency-bonus` ValueExpression reads (0 with none): 2024 Primal Bond
adds it to a Beast Master's beast's checks and saves.

## Shared control

Every Player who owns one of the controllers owns the companion too. A large summoning can therefore be split
between Players: a summoner adds a friend's character as a controller, and that Player commands the summons as
well.

- **Setting it.** `actor.setCompanion({controllers, kind})` takes Actors or uuids. An empty list frees the
  creature. The GM does it with the **Companion** button on a creature's sheet (`applications/companion-control.mts`).
- **Who applies it.** Only a GM may change ownership in Foundry. A GM applies the change directly. A Player
  who owns the companion asks the active GM through the V14 user query `wildpath.companionControl`; Foundry's
  server names the sender, and the GM accepts only an owner of the companion.
- **Ownership.** Each Player who owns a new controller becomes an owner of the companion. The companion notes what
  each had before (`flags.wildpath.ownershipBefore`, by user id; -1 is the default), and a Player who no longer owns any
  controller has that back: an owner the GM set by hand stays one, an Observer is an Observer again. The flag is optional:
  a Player who gained control before it existed returns to the default. An ownership the GM lowers meanwhile stays. GMs are
  not touched (`companionOwnershipChanges`, `module/adapters/foundry-v14-companions.mts`).

## Control by an effect (2026-11-21, Q18.6)

An effect row's `metadata.control: true` (a custom effect or a condition) makes its creature its giver's companion while
the effect lasts. When such an effect lands, the active GM adds its giver (`effectGiverActor`) to the creature's
`controllers`, so the giver's Player owns and commands it. Each such effect notes the controller it holds
(`flags.wildpath.controlRef`). When the last effect holding that controller goes, the GM takes it off again
(`onEffectCreated` and `onEffectDeleted` in `foundry-v14-companions.mts`, on `createActiveEffect` and
`deleteActiveEffect`), even when its giver can no longer be found (a slain piper's deleted Token). A controller the
creature had before (a summon's caster) is not noted, so the effect's end never takes it. Whatever ends the effect ends
the control: its duration, concentration, a Trigger's `ends`, or the GM deleting it. While controlled, a creature under
`dyingMode: "auto"` makes death saves as any Player-controlled companion does (dying-and-death.md); one left Unconscious at
0 once the control ends dies as its turn starts.

- **Pipes of the Sewers** (Q18.6, Q92 (d) default) puts three parts together, each usable alone:
  - Play the Pipes is a Magic action. It gives its piper "Playing the Pipes" until the start of its next turn.
  - Call Swarm of Rats (`summon.uncontrolled`) and Sway Rats each require that marker.
  - Sway Rats is the separate, free Action the owner asked for. It targets one creature within 30 feet that
    `targeting.eligible` admits (targeting.md): its stat block is named "Swarm of Rats" and nothing controls it
    (`actor.system.companion.controllers` empty). It is available only while such a swarm stands in its range
    (`requires` reads `eligibleTargetInRange`, action-definitions.md), as the owner's application of Q18 asks.
  - A failed DC 15 Wisdom save gives "Swayed" (`metadata.control`). A success gives 24 hours of being Unaffected by
    Sway Rats.
  - Swayed carries two `turn.started` Triggers that read its giver (`related`: rule-elements.md, "Related creatures"). If its piper
    is more than 30 feet away (or off the Scene), the swarm's turn start ends Swayed (`ends.statuses`) and gives the
    24-hour immunity. If its piper is near but no longer playing, it ends Swayed alone.
- **Other uses:** a domination's Charmed with `metadata.control` and concentration (the controller drives the creature
  until the spell ends), a bound or tamed creature, or a homebrew "command" effect.
- **Limits.**
  - shortcut: disabling a control effect by hand leaves the control in place. Upgrade by also answering
    `updateActiveEffect`.
  - Outside combat no turn starts, so Swayed lasts until the GM ends it.
  - Swayed sets no disposition, so the swarm keeps its own, though the text makes it Friendly to its piper's allies.
  - "Called swarms move toward the music" is the GM's.
  - The swarm is matched by its stat block's name, so a renamed Actor no longer matches.

## Control by worn gear (2026-12-29)

`{type: "ControlCreature", data: {link: "iron-guardian"}}` on gear (or a feature or effect) makes its bearer a controller of
every creature with the same link while the rule applies: worn, attuned when the gear needs it, its `predicate` met. The GM
writes the creature's link in its Companion window ("Gear link", `flags.wildpath.controlLink`), so an Item names no creature by
its uuid and works from a compendium and for unlinked Tokens.

- The active GM follows the bearer's Items and effects, and a creature given another link (`onGearChanged`, `onLinkChanged` in
  `foundry-v14-companions.mts`). The creatures the gear gave are noted on its bearer (`flags.wildpath.gearControls`), so putting
  it away takes only that control: never one the bearer had before, nor one an effect of its own holds (`metadata.control`).
- Gear put on or taken off while no GM was connected is followed as the active GM's client starts. A stat block in a compendium takes no control.
- One the GM frees while the gear is worn stays free until it is put on again.
- Death saves are any Player companion's (dying-and-death.md; the owner, 2026-12-06).
- shortcut: a bearer that is an unlinked Token follows a changed link only with its next change of gear or effects. A
  `predicate` on something else (its Hit Points) is looked at on those changes too, not by itself.

## A limit on companions (2026-12-29)

A `CompanionLimit` on a feature says what companions its creature may have. A creature without one has any its GM gives it.

```js
{type: "CompanionLimit", data: {
  challenge: {type: "table", key: {type: "character-level"}, rows: {3: 1, 5: 2, 9: 3, 13: 4, 17: 5}},   // or a number
  creatureTypes: ["beast"],         // optional: any of these types
  sizeAbove: 1,                     // optional: at most this many sizes larger than its master
  levels: {free: 1, per: 0.25}}}    // optional: levels in classes
```

- **One limit for all.** The Challenge Ratings of all its companions together stay at or below `challenge` (0 below the
  first row of a table, also one inside a longer formula). Several such rules do not add up: the highest counts, and each companion fits the types and size of one.
- **Levels.** Each companion may have `free` levels in classes. They share one more for each `per` of Challenge Rating the
  limit has left. A rule without `levels` says nothing of them.
- **What counts** (`countedCompanions`, `foundry-v14-companion-limits.mts`): what `companionsOf` finds, a dead one too, but no summon,
  and none held only by an effect or worn gear. The unlinked Tokens of one creature on several Scenes are one companion.
- **Who is held to it.** A player's change of control is refused by the GM's client when it newly gives a companion that goes
  over (`handleQuery`), and so is a class level a player takes for a companion (`levelUp`). The GM is told and may go on, both
  there and in the Companion window, which shows each limited character's use.
- A later change (a companion's stat block edited, a rule lost) takes nothing away.
- The arithmetic is `helpers/companion-limits.mts`, with no Foundry in it.

## Controller costs

An ActionDefinition may carry `controllerCosts`, in the same shape as `costs`:

```js
{costs: {allOf: [{capability: "action", amount: 1}]},
 controllerCosts: {allOf: [{capability: "bonus-action", amount: 1}, {capability: "movement", amount: 10}]}}
```

- **Who pays.** When the companion uses the Action, one controller pays this too: the one the intent names
  (`controllerRef`), else the first listed controller the sender owns. A GM owns every controller.
- **Refusals.** A sender who owns none of the controllers is refused (`WRONG_USER`), and so is a sender who
  names a controller they do not own. A controller who cannot pay stops the Action before anything happens.
- **Committing.** The controller's payment is a second payment plan naming its payer (`payerRef`). It
  commits in the same transaction as the companion's own payment and the Action's effects.
- **Payment rules.** The ordinary payment rules apply to the controller's share. For example,
  `allowActionForSpentBonusAction` lets a controller whose Bonus Action is spent pay with its Action.
- **Free, but the controller's (2026-11-21, Q33).** `byController: true` makes an Action its controller's to take
  though it costs nothing (`controllerPaid`): it is on the controller's bar, not its own creature's, needs a controller
  the sender owns, and does not make its creature act on a turn of its own. Its `requires` reads that controller
  through `requiresContext`'s `controller`: `controller.actorSystem` and `controller.ownTurn` (the running turn is the
  controller's). 2024 Conjure Animals' pack has one, a free Move.

## Sidekicks

A sidekick is a creature with `kind: "sidekick"`. It levels up through class records (`system.classes`, see
[classes-and-spellcasting.md](classes-and-spellcasting.md)), multiclassing included. It is controlled like
any companion.

## Summoning (2026-10-14)

An ActionDefinition's `summon` brings creatures when the Action completes:

```js
{summon: {actorRef: "Actor.wolf", count: 2, rounds: 10, concentration: true}}   // or choiceId: a choice of creatures
```

- **Choosing the place (2024).** Using the Action, the caster's Player clicks once for each creature, on fields
  within the Action's range; a field out of range is refused. The intent carries at most 20 points. The authority
  checks each point again: a creature appears on its point, or on the nearest allowed place to it.
- **Placement.** The active GM places unlinked Tokens of the creature where the caster clicked, and any without a
  click on the nearest places around the caster's Token where it fits. The search is breadth-first over the grid's own adjacency, so square and hex
  grids work alike.
  - A place fits when every field of the summon's footprint is free, including of summons placed before it, so a
    Large summon needs all four of its fields.
  - It must be on the Scene (not in its padding) and within the Action's range of the caster.
  - Under the 2024 rules it must also be a space the caster can see. The summon's centre and every field must
    be in the caster's sight, so it never straddles a wall. Walls count on any Scene
    ([senses-and-cover.md](senses-and-cover.md#walls-on-any-scene)).
  - On a gridless Scene (2026-12-28) the creature's centre goes where the caster clicked and the places searched lie its own
    width apart. A place fits when its Token's box overlaps no other's (`boxesOverlap`), and its caster must see its centre
    and the points halfway to its corners.
  - When fewer fit than the Action brings, the GM is told how many came (`WILDPATH.NOTICE.SummonNoRoom`). When none fits,
    nothing is written: no Concentration, and an older summon its `limit` would dismiss stays. The Action's costs stay spent.
- **Compendium creatures** are imported into the world (`flags.wildpath.summonSource`) while a summon of them is
  out, and later summons reuse the import while the converted content is the same (`flags.wildpath.summonStamp`, 2026-12-28):
  after an update a new summon imports the creature afresh beside it, unless a GM gave the old import to a Player. When a summon's last Token goes (dismissed, or deleted by hand) the
  active GM deletes the import, and the next summon imports it again (2026-11-14); so does a cast that placed
  none. An import is kept while any Token on any Scene stands for it, while a summon is being placed, or when a GM
  has given it to a Player or to everyone by hand; a Token the GM placed of it by hand, or any other Action, never
  removes it, and one being deleted is never reused. A summon's Token names its creature
  (`flags.wildpath.summon.sourceUuid`), so one brought back by undo after its import went is given a new import.
  A GM's edits to an import are lost with it; a summon's own changes live on its unlinked Token.
  An import names its own id (`flags.wildpath.summonImport`, written at creation through `keepId`), and only an Actor
  whose flag equals its id counts as one. A GM's copy of an import (the sidebar's Duplicate, or
  `Actor.create(import.toObject())`) gets a new id, so it is never reused or deleted (2026-11-14). Imports made before
  that flag existed are left alone as well: they stay in the Actors directory and the next summon imports afresh.
- **Control.** Each Token is a `summon` whose controller is the caster, so the caster's Player owns and
  commands it, through the same shared control as companions. `summon.uncontrolled: true` (2026-11-21, Q18.6) makes it
  no one's: no controller is set and its Token keeps its creature's own disposition, so the GM runs it until something
  takes control of it (Pipes of the Sewers' called swarms, "aren't under your control otherwise": "Control by an effect",
  below).
- **Ending.**
  - With `concentration`, the caster gets a concentration marker, and the summons go when it ends. That
    happens when concentration breaks, including when the caster becomes Incapacitated, or when the marker
    is removed.
  - With `rounds`, they leave at the start of the turn they arrived on, that many rounds later, as lasting
    areas do. `rounds` may be a ValueExpression instead of a number (2026-12-29: `{type: "dice", number: 1, faces: 4}`, or
    `{type: "context", path: "castLevel"}` times ten), worked out once for all of them as they appear, with their caster, its dice
    by the dice policy (`workRounds`); their Tokens carry the number. One that can't be read, is not above 0, or whose roll is
    closed is told to the GM (`SummonRoundsUnread`), and they stay until dismissed. The Builder's field takes a formula too.
  - **World time (2026-12-29).** A round is 6 seconds of world time, so one summoned outside a fight leaves once its time has
    passed and is gone after a Long Rest. `onWorldTime` (the `updateWorldTime` hook, active GM, queued; a Party Rest waits for
    it) dismisses those whose time is up on every Scene, through `dismiss`. The clock is the areas' own (areas.md "World
    time"): `flags.wildpath.summon.lasted: {at, seconds}` (optional), taken up by a fight on its Scene at its first turn there
    (`onTurnStart`), handed back when that fight is deleted (`onCombatEnded`), never counted twice, and counted from the first
    time change for a summon that has none. One with no `rounds` (Find Familiar, Find Steed) never leaves by time.
  - Summons leave the combat with their Tokens.
  - As it leaves (2026-11-29): `dismiss` raises `creature.dismissed` on each living summon it removes, its Token still
    on the Scene, before any of them goes, so its automatic Triggers on that event reach those around it (a spirit's
    Death Throes, "drops to 0 Hit Points or the spell ends": the converter's twin of its `creature.died` Trigger,
    `spellEndsToo`). A dead one is skipped whatever later removes it (its death's settle with `leavesAtDeath`, or a later
    ending): it had `creature.died`, so a burst on both runs once. A copy pushed out by its limit leaves through a
    standing Token's dismissal, so it raises the event too. A Token a trigger's own consequences dismiss again (its
    burst breaking the caster's concentration) is left to the dismissal under way, so it raises once; Tokens are read
    again after the triggers, so one removed meanwhile is not deleted twice. A Token deleted by hand raises nothing on
    itself. A failing trigger is logged and the summon still leaves. Its summoner is told apart, by `summon.ended`
    (rule-elements.md), whether it dropped to 0 Hit Points or left, a Token deleted by hand too.
  - A concentration summon's spell ends with its last creature (2026-11-21): its caster's marker goes once none of the
    Tokens it names is left (`endEmptySpells`), whatever took them: dispelled, a carried area's budget, rounds, or a GM
    deleting the Tokens by hand (2026-12-27, `onTokenDeleted`). Known limit: undoing that deletion brings the creature
    back without its concentration.
  - Taken to another Scene (a portal, cut and paste), V14 makes its Token there and deletes the old one with
    `replacements`: that deletion ends nothing (nor a hold's body, nor its Items' effects), and the marker ending
    dismisses it there (`standing`). The marker keeps where each went as `summonTokens.moved.<its first Token id>`, the uuid
    of the new Token (`onTokenMoved`; optional, absent until one moves). A duplicated Scene's copies keep the ids but are
    not the summons, so they count for nothing.
  - Dispel Magic (Q31, Q99 (f)): a lasting spell's summon (`rounds` or `concentration`, with `summon.spellLevel` or its
    Action's `metadata.spellLevel`, a cantrip's 0 included: Mage Hand, Dancing Lights) keeps
    the level it was cast at as `flags.wildpath.summon.castLevel`, so Dispel Magic targeting the creature judges it as a
    spell of that level (within the slot it ends, above it on its caster's check) and `dismissCast` dismisses its whole
    cast (the Tokens with its caster, Action and `at`: one dispelled wolf takes the other seven). An instantaneous
    spell's creature (Find Familiar, Animate Dead, Find Steed) and a feature's (no spell level) have none and stay. Choosing
    the area it carries ends it the same way (areas.md `end`). A spell lasting "until dispelled" has no rounds in
    the data, so Dispel Magic does not end its summon unless the data says `dispellable` (below). The converter writes
    it for a spell whose dnd5e duration is `disp` (2026-11-22, wave D SI1): the SRD Continual Flame, Programmed
    Illusion and Simulacrum; not an activity with its own instantaneous duration (Secret Chest's recalled chest).
  - `summon.dispellable` (2026-11-22, wave D S7; a boolean, unset by default): whether Dispel Magic ends it, in place
    of "lasting". `true` keeps the cast level of a spell's summon with no rounds or concentration (a Simulacrum, Continual
    Flame's flame); `false` keeps none on a lasting one, nor on the area it carries (`summon.area` gets
    `persistence.dispellable: false`, as dispelling that area would end the summon). A summon with no spell level (a
    feature's) never has one. The same key as an area's `persistence.dispellable` (areas.md).
  - The same cast level is a `targeting.eligible` fact, `summon.castLevel` (2026-11-22, wave D B12; targeting.md), so a
    predicate can pick out the creatures Dispel Magic could end: the SRD Antimagic Field's Winked Out (converted, wave D
    AM1) reaches a conjured creature and a Simulacrum's copy, not a familiar.
  - `summon.leavesAtDeath: true` (2026-11-22, wave D B10; a boolean, unset by default): its Tokens carry
    `flags.wildpath.leavesAtDeath`, so its death's settle dismisses them (dying-and-death.md "What ends with a death"); without
    it its corpse stays. Any summon may carry it: a Simulacrum's copy, and later the 2024 summons that "disappear when
    reduced to 0 Hit Points" (Q137 (d), held for the converter). A copy's prototype Token carries it too.
  - `summon.replacesSource: true | {sizeSteps: -1}` (2026-12-27, unset by default): the creatures take their source's place
    (an ooze's Split). They may stand in its space, are `sizeSteps` sizes from it, and have its disposition, elevation, Scene Level,
    hidden state and controllers. They are not its summons (no `summon` flag but one the source had itself). The source's
    Token leaves last, with its Combatant; with `initiative: "summoner"` they stand where it stood in the turn order.
    They stand in its space or right beside it; those with no free place there share its space (2026-12-28, Q162). A Small creature fills one square as a Medium one
    does, so its Token says so in `flags.wildpath.size`, which `foundryTokenCreatureSize` reads. `flags.wildpath.replaced`
    marks them, so their world import goes with the last of them, as a summon's does.
    What lies on the source comes along (2026-12-28, Q162; `carryConditions`): each condition, and each custom effect another
    creature gave it, with its giver, DC, concentration and time left, as no new application (no `effect.applied`). Left out:
    an effect it gave itself, and one held by an area (`metadata.regionId`) or a giver's reach (`sourceFar`, a Grapple) the
    new creature stands outside of. Its Combatant takes the source's `roundJoined`, from which V14 counts one given before
    the fight. A source under a change of size (`ownSize`) gives each its own size too, for when that ends.
    shortcut: they come fresh from `actorRef`, so a GM's edits to the source are not carried over.
- **What it gains with the spell's level (2026-10-15).** `summon.bonuses: {hp, ac, attackDamage, saveDamage}` are
  ValueExpressions of `castLevel`, the slot it was cast with (else `summon.spellLevel`, else its
  Action's `metadata.spellLevel`).
  - Each summoned Token's own Actor gains the Hit Points and the AC.
  - The context also carries `summon.hp`, the placed creature's own current Hit Points, and a bonus may read its
    summoner's current ones (`resource-current` of `health`). The `hp` bonus is added to both its maximum and current Hit
    Points, so `X - summon.hp` sets them to X (2026-12-05): the SRD Black Pudding's and Ochre Jelly's Split give each copy
    half the original's current Hit Points, rounded down.
  - Its damage bonuses become a feature, "Summoned at level N": a Modifier for a number, or an ExtraDamage for dice.
    `attackDamage` is on its attacks (`melee`, `ranged`), `saveDamage` on its other damage.
  - `healing` (2026-11-01) is a Modifier on its healing (`healing` domain): a Find Steed steed's Healing Touch heals the
    spell's level more. dnd5e's `hd` (Hit Dice by level) is not added: they are spent only on a rest (noted).
  - Live (two browsers): Player1 cast the SRD Find Steed with a 2nd-level slot and chose the Celestial Steed. It
    arrived where Player1 clicked, owned by Player1, with 25 Hit Points (5 + 20) and AC 13 (11 + 2). Its Otherworldly
    Slam added +2 damage.
- **What its summoning gives it, whatever the level (2026-12-27).** `summon.rules` is a list of rule elements each summoned
  creature gains, in one feature with its damage bonuses when it has any, else named after the Action: a flying steed's Fly
  Speed, a Horn of Valhalla's Immunities. The converter writes them from the summon activity's own effects
  (`summonGrants`), leaving out one dnd5e has switched off (a Troll's Exhaustion).
- **What its summoner's features give it (2026-12-05).** A `SummonRules` rule on its caster whose predicate holds for
  the summoning Action's tags (kept on its summon link, `flags.wildpath.summon.tags`) gives each summoned creature its
  `rules`, read live while it stays (Bestial Fury's extra damage on a Primal Companion beast; rule-elements.md "What a
  summoner's features give its summons"). A copy (`copyTarget`) reads them too.
- **The level it was summoned at** is `flags.wildpath.summonLevel` on each summoned creature, which its own rules may
  read (a spirit's Multiattack: half of it). Live (GM): a 9th-level wizard's Summon Dragon at 5th level brought a
  Draconic Spirit with 50 Hit Points, AC 19 and a Multiattack of 2 attacks and its Breath Weapon.
- **Combat (2024).** If the caster is a Combatant, its summons join its combat (a started one first, else one not
  yet begun), whatever combat the GM's tracker shows, and their rounds count there.
  - **Whose turn (2026-11-20, Q32's scope, Q99 (a) and (b) defaults).** `summon.initiative` (`summonInitiative`):
    - `"own"`: the active GM rolls one Initiative for the cast through `Combat#rollInitiative` (the dice policy: a
      physical roll asks the GM), and every creature of that cast shares it (the `sharedInitiative` setting, rolls.md, does not matter). One that rolls above the current turn first
      acts next round. Closing the prompt leaves them unrolled.
    - `"summoner"`: a controlled mount (Find Steed: the converter reads "functions as a controlled mount") keeps its
      rider's turn, at the caster's Initiative less a thousandth for each one. A creature tied with the caster but sorted
      after it still goes before it.
    - `"none"`: no Combatant (Mage Hand, Arcane Eye, a sensor, an illusion, Flaming Sphere, Guardian of Faith).
    - Unset: `"own"` when its creature acts (an Action it pays for itself, or a Trigger on its own turn's start or end,
      a Faithful Hound's bite), else `"none"`. An Action its summoner pays (`controllerCosts`) is not its own, but a
      commanded creature (`summon.controllerCosts`) Dodges unless told otherwise, and its Dodge is acting, commanded or
      not (the owner, 2026-12-06): `"own"`.
  - **Rounds** count from the turn it arrived on by the Combatant whose turn it was (`createdAt.combatantId`,
    `roundsPassed`, shared with lasting areas), so a summon rolling above that turn, or any Combatant joining or leaving
    ahead of it, does not end it a turn early. One created before `combatantId` existed keeps its recorded index.

Live (two browsers, 14.369): Player1's summoner used Call Wolves. Two wolves appeared beside it, owned by
Player1 and controllable, each listing the summoner as its controller. Stunning the summoner broke its
concentration and both wolves left.

Live (GM browser, 14.369, 2026-10-14): in a combat, two wolves summoned for one round joined at 9.999 and 9.998
behind their summoner's 10. At the start of the summoner's next turn they left the Scene and the combat, and the
turn stayed on the summoner.

Live (GM browser, 14.369): three 2×2 wolves summoned in a corridor three fields wide, with a wall on each side,
all stayed inside it. None overlapped another or the caster.

Live (two browsers, 14.369): Player1 used a 30 ft summon of two wolves and clicked 15 ft away, then 50 ft away,
then 10 ft away. The 50 ft click was refused as out of range. The wolves appeared on the other two fields, owned
by Player1.

## Evidence

- **Two browsers, 14.369.** The GM made a wolf the summon of Player1's summoner, and Player1 then owned the
  wolf. Player1 used the wolf's Bite through the real `Item.use()`: the goblin took 6, the wolf spent its
  Action, and the summoner paid its Bonus Action and 10 ft (30 → 20). Player1 then shared control with a
  GM-owned keeper through the GM. A forged request to take control of a goblin Player1 does not own was
  refused.
- **Node.** Ownership changes, controller-cost validation, the end-to-end payment, and the refusals.
- **Quench.** Ownership follows the controllers on real Documents, and an Action Item stores its
  controller costs.

## Not yet

- No prompt asks which controller pays when a Player owns several. From the action bar the creature whose bar is open pays
  (`controllerRef`); from anywhere else, the first.
- Sheet controls for controller costs.
- A companion's movement paid from its controller's.

## Carried areas and matched saves (2026-11-14)

- **`summon.area`**: `{shape: "emanation", size, persistence: {affects?, oncePerTurn?, light?, budget?, triggers}}`, the
  lasting area each summoned creature carries (areas.md "Carried by a summon"). It is the caster's: its triggers use
  the caster's spell save DC and the slot the summon was cast with. It lasts as the summon does, so it takes no
  `concentration`, `duration` or `onObject` of its own (validated). The runtime hands the summoned Tokens to
  `areas.carry` once they are placed.
- **`summon.match.saves`**: as `match.attacks` does for attacks, every save DC and grapple escape DC of the
  creature's Actions and of its features' Trigger Actions becomes its summoner's spell save DC as it appears
  (`matchedSaves`): 8 + Proficiency Bonus + spellcasting modifier (the ability a granting feature gives the summoning
  spell, as its own DC reads it) + its summoner's `dc.spell` statistic for the summoning Action (Innate Sorcery, a Robe
  of the Archmagi), so its creature's saves and its spell's own (its carried area's) use one DC. It is frozen then,
  like `match.attacks`.
- **Fixed matched numbers (2026-11-29).** `match.attacks` and `match.saves` may be numbers, and `match.modifier` a
  number: the attack bonus, save DC and spellcasting modifier (its damage's `summon.mod`) its creature gets, in place of
  its caster's. A spell gear holds writes its storer's there (action-definitions.md "Spells gear holds").
- **Converter.** A spell whose summon has one save (or damage) of the same activation beside it, and whose text says
  its creature does it "within N feet of the <it>" on a turn boundary or entering (Flaming Sphere, Guardian of Faith,
  Conjure Animals), converts that save into `summon.area` instead of a second cast (`carriedArea`): its reach, events
  ("moves to a space within" is entering), "enemy" or "you can force" (its caster's enemies, Q30), "a creature you can
  see" (only those its caster sees: its triggers' `targeting.eligible`, areas.md, Q30), "half as much" in
  that sentence or the next, its light, and "vanishes when it has dealt a total of N damage" as a budget. The spell's
  creature reads its own feature with the same sentence reader (its biography embeds the spell: `madeBy`), so Flames,
  Guarded Area and Pack Damage are the spell's area and Guarded Area's pool is its budget. dnd5e's `match.saves`
  converts for spells and class features (Arcane Hand, Summon Dragon, Investment of the Chain Master).
- **Summons act on their own turn (Q32, 2026-11-20).** A spell-made creature its caster commands "as a Bonus Action on
  your later turns" (Spiritual Weapon, Arcane Sword, Arcane Hand, Conjure Fey's spirit) acts on its own turn at its own
  Initiative with its own Bonus Action, its first turn included, and its caster keeps theirs. Conjure Fey's caster-side
  "Teleport and Attack" is not converted: it is the spirit's own Command (Q99 (i) default; the converter drops a spell's
  Bonus Action utility beside a summon whose text says so). Faithful Hound's bite is an automatic `turn.started`
  Trigger on the hound, on one enemy within 5 feet its controller picks, at its caster's DC (`match.saves`), at the
  start of the hound's own turn at its own Initiative (Q67).
- **Moves on the caster's turn (2026-11-21, Q33, Q99 (c), (d) and (e)'s first half defaults).** A creature moved only at its
  caster's word (an Action its controller takes whose effect has the `moved` Modifier: an Arcane Eye, a Flaming Sphere,
  the spectral pack) has Speed 0 of its own (the converter's `commandedMove`), so it moves only what that Move gives:
  30 feet of movement until its caster's turn ends. That turn is its caster's: a creature with no Combatant that a
  combatant controls starts what it gives itself on its controller's Combatant (`sourceCombatant`), so "until the end
  of the turn" ends as its caster's turn does. The sphere's Roll costs the caster's Bonus Action and rams
  (`occupancy.ram`, areas.md "A ram"); its old DC 5 save is gone. The pack's Move (`byController`, read from "when
  you move on your turn, you can also move the pack up to 30 feet") is enabled once its caster has moved on its own
  turn (`controller.ownTurn`, `controller.actorSystem.resources.movement.spent` at least 1) and once a turn (its own
  effect's status; "in one go" is not enforced: its 30 feet may be dragged in several steps that turn); its saves
  stay its carried area's (Q30). Conjure Animals' Advantage on Strength saves near the pack is by hand. Faithful Hound's "Move Hound" stays a caster-side Action by hand: its hound has no move of its own to
  host it (Q99 (i)'s second half).
- **Movement without a turn (Q99 (c), 2026-11-20).** A creature with no Combatant that a combatant of a started combat
  controls (`companion.controllers`: an Arcane Eye, a Flaming Sphere, the pack) is in that encounter: its movement is
  tracked (`movementTracked`) and comes back at the start of its controller's turn (`Combat#_onStartTurn`), so it moves
  its own Speed once a round, plus what a caster-paid Move grants. The converted Arcane Eye, Flaming Sphere and pack have
  Speed 0 (Q33, above), so they move only by their caster's Move.
- **On the controller's bar (2026-11-20, Q99 (h) default).** A controlled creature's Actions its controller pays
  (`controllerCosts`: an Arcane Eye's Move, a Flaming Sphere's Roll, a Steel Defender's commanded Rend) show on the bar of
  each creature in its `companion.controllers` (its caster, and a friend the caster shares it with), in a group named for
  it, used with that creature as the controller (greyed once it can't pay), as a vehicle's crew Actions are
  (vehicles-and-mythic.md). They are left off the controlled creature's own bar. Only creatures on the viewed Scene.

## Chosen by Challenge Rating, counted by formula (2026-10-19)

- **By Challenge Rating:** a dnd5e summon chosen by Challenge Rating (`mode: "cr"`) converts to the usual creature choice.
  Its options are every converted Beast of its profile's CR or lower: Find Familiar's CR 0 Beasts, and Pact of the
  Chain, Investment of the Chain Master and Wild Companion the same way. A Beast several profiles allow takes the
  lowest-CR profile's count, the most creatures, whatever order dnd5e lists them in (2014 Conjure Animals: a CR 1/4 Wolf
  comes eight at a time, Q30); each option is one kind of Beast (Q99's default). shortcut: Celestial, Fey and Fiend forms.
- **Counts:** `summon.counts: [{actorRef, count}]` gives each creature its own count. It is a list because a uuid's dots
  would be read as nested keys when stored.
  - A count is a whole number (Dancing Lights: 4 small lights or 1 medium) or a ValueExpression worked out when cast,
    at the cast level and with its caster's statistics. Animate Dead: 1 + 2 per slot level above 3rd. Animate Objects:
    its spellcasting modifier, divided for the larger objects.
  - A count below 1 summons nothing and warns the GM. Without `counts`, `count` is used.
  - A count the cast level alone makes 0 is refused before anything is paid (`summonsNothing` in action-configuration.mjs;
    Q171 (b)): a slot at which no creature of the Action comes is not among the slot options (Summon Flying Steed below
    level 4; its button is greyed out while only such slots are left), and a creature the chosen slot is too low for
    (Create Undead's Mummy below level 9) is refused as `SUMMONS_NOTHING`, by its user's client too before a scroll is read. A count that reads its caster (Animate Objects)
    is only known as it is summoned: the configuration has source ability scores, not prepared ones.
- **Live (two browsers, 14.369):** Player1's QA Caster cast Find Familiar, chose an Owl from 26 CR 0 Beasts and
  clicked where it appeared. Dancing Lights with the small lights gave four.

## Risen from the killed (2026-11-07)

- `summon.fromKilled: {types: ["humanoid"]}`: each target of a listed creature type the Action killed rises as the
  summon, one each, in its corpse's space (the corpse no obstacle, its caster's range and sight not checked). Killed
  by it: the dying adapter's `afterResolution` returns the uuids of the creatures the Action's damage or Dead condition
  killed (its `die`), which the runtime hands to the summons adapter. One already dead, even one healed since, is never killed
  again, so a corpse does not rise twice; a dying creature finished off at 0 is killed and rises. None killed:
  nothing, and no notice. Nothing to click when used. Control, combat order and the world import are the usual summon's.
- The converter folds a summon activity with no activation into its document's damaging Action when its text says
  "<Type> killed by this ... rises" or "<Type> reduced to 0 Hit Points by this ... dies ... rises": Finger of Death and
  its casts (a Lich's), a Shadow Dragon's Shadow Breath.
- `fromKilled.inArea: true` (additive, gap cluster corpses): every corpse of those types its area covers rises too, not
  only those it killed. The summons adapter reads the Action's `areaFootprints` (each placement's fields, the runtime's)
  through `foundryAreaTokens`, the same grid geometry an area's targets come from, and keeps the dead ones
  (`deadCreature`) of the listed types, its own kills among them once. A corpse any `fromKilled` raises (with
  or without `inArea`) is marked `flags.wildpath.risen` on its Token, which stays, and never rises again; a corpse the GM clears that flag from can. Shape:

  ```js
  {targeting: {type: "area"}, area: {shape: "cone", size: {value: 150, unit: "ft"}},
    summon: {actorRef: "<Zombie>", fromKilled: {types: ["humanoid"], inArea: true}},
    effects: [{id: "effect-1", type: "effect", name: "Can't Regain Hit Points", duration: {value: 1, units: "rounds", expiry: "sourceTurnStart"},
      ruleElements: [{schemaVersion: 1, id: "no-healing", type: "ResourceCap", data: {resources: ["healing"], maximum: 0}}]}]}
  ```

  The converter (`corpsesRise`) builds this from a utility activity with an area whose text says "<Type> corpse there
  (or in that area) ... rises" and a summon activity with no activation (a Death Tyrant's Negative Energy Cone), with
  "in that area can't regain Hit Points until the start of <its> next turn" as the healing cap beside it, and a risen creature that "takes its turn immediately after" its creature rolls its own Initiative (Q32's scope: only a controlled mount keeps its summoner's turn).
- shortcut: it rises at once, not "at the start of your next turn" (Finger of Death); a character "reduced to 0 Hit Points dies" (Shadow Breath) is dying, so none rises from one (noted
  by hand). `inArea` raises the corpses there when the Action resolves, not one dying in the area later before its effect
  ends; its height band is not compared. A Wight's "24 hours later" stays by hand.

## Dismissing one's own summon (2026-12-06, gap cluster p-dismiss-own)

An Action with `ends: {summons: true, fromSource: true}` targeting a creature its user summoned dismisses that Token
through `dismiss` (action-definitions.md "`summons: true`"): a summon that lasts "until you render it inanimate" or
"revert it to its figurine form" ends when its user says so, at whatever cost the Action carries. The converter's
`dismissesOwnSummon` reads "render(s) it inanimate" or "revert(s) to <its> ... form" in a document with a summon activity,
and gives that document's activated utility single targeting with these `ends` (range `special` when dnd5e left it
`self`), dropping its "not automated (utility)" note (Baba Yaga's Dancing Broom's Bonus Action). A condition its text sets
on the dismissal (a boat with no creatures aboard) is not read; it stays by hand.

A summon whose text dismisses it with no activity of its own ("when you dismiss it as a Bonus Action": the SRD's elemental
bowl, brazier, censer, stone and Elemental Gems) is read by `dismissedAsBonusAction` (2026-12-06, leftover
dismiss-summon-bonus): beside the document's first summon Action the converter adds `<name> (Dismiss)`, a Bonus Action
with single targeting, range `special` and these `ends` (its id derived from the summon Action's, which keeps its own).
Gear grants it with its other Actions; a consumable has no gear, so each of its summon Actions grants it (the generic Elemental Gem's four). A document with a utility
activity of its own gets none (it dismisses through that, as the broom does). shortcut: `fromSource` lets it dismiss any
summon of its user's, not only the one this item called; upgrade when a summon flag records the Action that made it.

## Leaving early and turning (2026-12-25)

`summon.endsWhen` sends a summon away early, read as an effect's `endsWhen` with its summoner as giver: `"itemGone"`,
`"itemLost"`, `{when: "sourceFar", feet: 120}`, `{when: "placeFar", feet: 60}` (2026-12-29: too far from where it appeared,
kept as the flag's `placed`), `"damaged"`, or a list of them. One that leaves at half its Hit Points needs no ending of its
own: a rule it is given, `rules: [{type: "Trigger", data: {kind: "automation", event: "damage.subjected", predicate: {equals:
{path: "event.data.becameBloodied", value: true}}, action: {costs: {allOf: []}, targeting: {type: "single"}, ends: {summons: true}}}}]`. It is kept on the summon's flag, as is the gear that made it. The
distance is judged as either ends a move, to the nearest of the summoner's Tokens on that Scene; with none there it is not
judged. `ends: {control: "hostile"}` turns a summon on its summoner: its controllers are cleared and its Token's
disposition set against the summoner's side (`turnHostile`, active GM), while its rounds, concentration and `endsWhen`
still end it. `"damaged"` (2026-12-29) ends its spell when any Action or reaction deals it damage, as an effect's does
(`onDamaged`; Hit Points typed on the sheet are no damage). `summon.fades` (additive, optional, a number of rounds) keeps
its creatures that long after their spell ended by damage, its time or Dispel Magic (`spellEnds`), told in the chat; a dead
one, and any outside a fight, leaves at once, as does one still fading when its fight ends (`onCombatEnded`). When world time
ends its spell it fades only in the fight that counts it (never one on another Scene), and not when the time that passed covers the fading too (a Long Rest). Phantom Steed has both, read from its text by the
converter: "The spell ends early if the steed takes any damage", "gradually fades, giving the rider 1 minute to dismount"
(2014's wording too).
A Trigger on its summoner runs such an Action on every summon of theirs (or those of `summonedBy`), and a
drawn result does so by using an Action that has it (`uses`). Limit: a lost concentration still dismisses a summon.

## A stat block's kind (2026-12-06, gap cluster p-variant)

One stat block printed for several kinds of creature (the SRD Giant Insect's centipede, spider or wasp; a stat block whose
kind the GM picks) marks some rows "(Spider Only)". The creature's kind is a word in `flags.wildpath.variant`
(`helpers/variants.mjs`), and such a row's Action `requires` it (action-definitions.md "Requires"):
`{equals: {path: "actor.flags.wildpath.variant", value: "spider"}}`, or `{oneOf: {path, values: ["hunter", "sage"]}}` for
"(Hunter or Sage Only)". A summon's `variantChoiceId` names a select-one configuration choice whose chosen option id is
written as each summoned creature's variant as it appears (not on a `copyTarget` copy, which keeps its original's); the
creature's sheet shows a Kind select (`flags.wildpath.variant`) whenever its Items' `requires` name variants
(`creatureVariants`), so the GM picks one for a placed stat block or changes it later; only the GM's sheet can change it, a
summon's kind being fixed as it is cast. With no variant ("None chosen"), every kind's row is greyed. Any homebrew stat block can mark its rows the same way, by data.

The converter's `variantOnly` reads the kinds from a row's name ("(Spider Only)", "(Beetle or Hornet Only)"; not
"(Self Only)" nor a form, "(Bat or Vampire Form Only)", which is a transformation), and `variantRows` gives each Action of a
stat block naming two or more kinds that `requires`; a passive row limited so (a trait), or one beside them whose kind it
cannot read (two words, "(Star Spawn Only)", or an "and" list), is noted by hand, and one kind named alone is not read. A summon of one stat block in several forms (`summonDefinition`'s single stat block) gets the
"summon-variant" choice of its forms by their names, each option's id the name's last word ("Giant Spider": spider).
shortcut: a passive row, a Speed ("Fly 40 ft. (Wasp Only)") and an Animal Lord's turn-aura rows by kind are not gated.

## A copy of its target (2026-11-22, wave D B9)

`summon.copyTarget` makes the summoned creature a copy of the Action's target, as its own world Actor:

```js
{summon: {copyTarget: {pools: {"spell-slot": "full", "heroic-inspiration": "empty"}}, limit: 1, initiative: "summoner",
  system: {details: {type: "construct"}, dyingMode: "dies"},
  rules: [{schemaVersion: 1, id: "half", type: "Modifier",
    data: {domains: ["resources.health.max.multiplier"], modifierType: "untyped", value: 0.5}}]}}
```

- **Its own numbers (2026-12-29).** `copyTarget.hitPoints` and `copyTarget.temporaryHitPoints` are value expressions of
  its summoner's numbers (`{type: "class-level", class: "wizard"}`), its Hit Points in place of the original's, its maximum
  too; `count` makes that many copies, each a world Actor of its own that ends as one does: `{copyTarget: {hitPoints:
  {type: "constant", value: 1}}, count: 3}`. Use `hitPoints` or a rule multiplying the maximum, not both.
- **Shape.** `copyTarget: true | {pools?: {<pool family>: "full" | "empty"}, hitPoints?, temporaryHitPoints?}`, in place of `actorRef` or `choiceId`
  (validation wants exactly one). A family names a pool id equal to it or starting with `<family>.`, so `spell-slot`
  covers `spell-slot.1` to `.9` and `spell-slot.pact`. A pool not named keeps the original's value (Q137 (b)). A copy is
  changed by its rules and system: `counts`, `fromKilled`, `bonuses` and `match` are
  refused beside it rather than ignored. The Action Builder shows it as Advanced only.
- **What it becomes.** `summon.system` (system data merged into the copy, never `companion`) is read for a copy only, and
  validation refuses it on any other summon. `summon.rules` are rule elements, made into one active feature named after the
  Action, which the GM can turn off; since 2026-12-27 any summon may have them.
- **Made by the active GM** (`copyActor` in `foundry-v14-summons.mts`), from the first target's Token on its caster's
  Scene. Its Actor's data as that Token shows it (`token.actor.toObject()`: an unlinked Token's own) goes through
  `copiedActorData`:
  - a new Actor (no `_id` or `_stats`), owned by no Player until its controllers are set, in no folder;
  - named "{the Token's name} ({the Action})" (`WILDPATH.SUMMON.CopyName`), on the Actor and its prototype Token, with
    the Token's art, so a disguised creature's real name and art never reach the table;
  - its gear as it is (Q137 (a)); without its ActiveEffects, the Items a transformation gave it, its biography, its
    controllers (`companion` becomes `{kind: "summon", controllers: []}`), its turn's spending, its death saves and its
    temporary Hit Points, and with only the WildPath flags `source`, `conversion` and `summonLevel` (Q137 (c));
  - its prototype Token linked, on its caster's side (unless `uncontrolled`), carrying the summon flag with
    `of: <the target's Actor uuid>`, which marks a copy; a Token dragged from the sidebar is its summon too.
- **Its own maxima.** The data is first built into an unsaved Actor (Foundry prepares a Document as it is constructed
  once the game is ready, `ClientDocumentMixin#_initialize`), and `filledCopyData` sets its Hit Points to that
  prepared maximum (after its rules: a Simulacrum's halving) and each pool `pools` names to its prepared maximum or 0.
  Then one `create`, after `limit` has dismissed the oldest.
- **Placed** as any summon, as one linked Token of the copy; its caster becomes its controller and it joins its
  caster's combat as `initiative` says. The spell-level writes are skipped, so a copied Giant Insect keeps its own
  `summonLevel`. A copy is never an import, so a summon Token's deletion never removes it. Should its Token not be
  placed (the create refused), its Actor is deleted at once and the failure raised.
- **No target** on the caster's Scene (gone since it was chosen): the GM is told (`WILDPATH.NOTICE.SummonNoTarget`) and
  nothing is made.
- **Not a party member.** `partyMembers` (party-rest.mjs) leaves out every creature whose `companion.kind` is `summon`,
  and the party rest, journeys, encounter difficulty and XP split, Bastion turns, crafting and Heroic Inspiration payers
  (the chat card's and the runtime's `monsterRerollPayers`) all read it, so a copy of a player character never joins the party (Q137 (f)). Today's summons are `npc` imports, so no
  existing creature changes.
- **Other uses.** The 2024 Clone's inert body (`copyTarget: true` with a blanket Forbid, `{type: "Forbid", data:
  {actions: {}}}`, in `rules`); a homebrew "shadow twin" boss phase (`copyTarget`, `uncontrolled`, and a damage Modifier
  in `rules`, keeping its original's side).
- shortcut: only the first target is copied; upgrade with a footprint per copy when an Action copies several creatures.
- **Its end (2026-11-22, wave D B10).** A copy is its own world Actor, so it ends whole. Only the system's own copy is
  ever deleted: it is created with its id chosen (keepId) and `flags.wildpath.summonCopy` naming that id, as an import's
  `summonImport` does. A GM's sidebar Duplicate of it (its flags copied under a new id), or a copy made before the mark,
  is the GM's Actor: its Tokens are dismissed like any summon's (and counted by `limit` as such), never the Actor.
  - `dismiss` of any Token whose summon flag has `of` also runs `dismissCopy`: the copy's Tokens on every Scene go
    (with their Combatants and its caster's marker), then its Actor. So every ending destroys it: its `limit`, its
    death (`leavesAtDeath`), Dispel Magic (`dispellable`, through `dismissCast`), rounds and concentration. `dismiss`
    skips a Token already gone (a copy's other Tokens, which its first one's dismissal took).
  - A Token the GM deletes by hand never goes through `dismiss`, so the copy stays: it can move between Scenes.
  - `limit` counts a copy once, by its Actor's prototype Token flag (caster, Action and `at`), with any number of
    Tokens or none, so a recast ends a copy left on no Scene too. Its placed Tokens are not counted again.
  - The Simulacrum's data (the converter's `ACTIONS_BY_HAND` row, wave D SI1; its repair stays by hand, in its note):
    `{copyTarget: {...}, limit: 1, initiative: "own", leavesAtDeath: true, dispellable: true, system: {dyingMode:
    "dies"}, ...}`, so a copy at 0 Hit Points dies, and its death settles it away. Though its text says it "acts on
    your turn", it rolls its own Initiative (Q32's scope: only a controlled mount keeps its summoner's turn).
  - Repair stays by hand (Q137 (e)).

## An artificer's summons (2026-10-20)

Tasha's Steel Defender, Homunculus Servant and Eldritch Cannon, through the local book module.
- **The creature by level.** A class feature's creature options carry `level {min?, max?, class?}`
  (`summon.identifier`'s class: the Steel Defender from artificer level 3, the improved one from 15). `withSummonLevels`
  offers only those at its creature's level. A spell's profile levels are its slot's (Find Steed) and are left alone.
- **Bonuses from the summoner.** A class feature's bonuses read its summoner: the Steel Defender's Hit Points are its
  Intelligence modifier + 5 per artificer level (`summonBonusesAt(…, {actor: caster})`). A feature's summons get them
  without a spell level.
- **The summoner's attack bonus** (`match.attacks`, for spells and class features). Each attack gets a Modifier, on
  that Action only, making its bonus the summoner's spell attack modifier (`matchedAttacks`). 2024 spirits read it too ("Bonus equals your
  spell attack modifier"). A magic item's creature (the Dancing Sword) keeps its own.
- **Limits.**
  - `limit`: one Steel Defender, one Homunculus, the Cannons by their uses. The summoner's oldest from that Action are
    dismissed first.
  - `endsWithSummoner`: the Homunculus is dismissed when its summoner has the Dead condition.
- **Commanded.** The Steel Defender's and Homunculus's Actions that cost its Action also cost its summoner's Bonus
  Action (`controllerCosts`). Its reactions and its free Dodge stay its own.
- **Activated.** An Eldritch Cannon's features (`ACTIVATED`, dnd5e leaves them with no activation) cost its summoner's
  Bonus Action and the cannon nothing, read as "Bonus Action used by summoner" (`summonerPaid`). Its 60-foot activation
  distance, the 15-foot move, a Protector's minimum of +1 and a Flamethrower's igniting stay by hand (its note).
- **The converter** now takes an activity's own activation over an Item's leftover "none" (the Steel Defender's Rend
  became an attack).

Live (two browsers, 14.369): QA Caster as a level-5 artificer (Intelligence 18) summoned the converted Steel Defender.
It had 31 Hit Points, attacked at +7 (spell +4, Proficiency +3), and its Rend cost QA Caster's Bonus Action. A second
summon dismissed the first.

## Commanded summons (2026-12-06, gap cluster fw-companion, first slice)

- **`summon.controllerCosts`** (a cost shape, as an Action's `controllerCosts`; additive): as each creature appears, every
  Action of its own that costs its Action also costs its controller this (`commandedActions`, the summons adapter), as the
  Steel Defender's converted Actions do. Its reactions, its movement and the common actions (Dodge) stay its own; an
  Action already its controller's keeps its terms. An attack its Multiattack also makes (`costs.anyOf`, an Action way
  beside the Multiattack's) loses its Action ways instead, so it is made only through the Multiattack its controller pays
  for (shortcut: a single attack with the Attack action when commanded is its Multiattack's). So its commanded Actions are on its summoner's bar and spend its
  summoner's Bonus Action with its own Action (Controller costs, above). Validated as a cost shape.
- **Converter.** A summoning document whose text says "the only action it takes is the Dodge action unless you take a
  Bonus Action to command it" (2024 Primal Companion; Tasha's Steel Defender's wording too) gets `controllerCosts:
  {allOf: [{capability: "bonus-action", amount: 1}]}`, and its Bonus Action utility beside the summon (dnd5e's "Command")
  is no Action of its own, as a spell's later-turn Command is (Q99 (i)). "Acts during your turn" still rolls its own
  Initiative (`initiative: "own"`, Q32's scope), set outright so it never depends on the Actions of the world Actor
  `summonInitiative` reads (`controllerCosts` marks only its placed Tokens' copies, so a beast with an Action of its own
  would get "own" without it too).
- **Exceptional Training** is data on the feature: "whenever it hits with an attack roll and deals damage, it can deal
  your choice of Force damage or its normal damage type" is a `SummonRules` naming Primal Companion's summoning Action
  (`SUMMONING_FEATURES`) with a `damage-types` RollOutcome on its attacks' damage (rule-elements.md), and dnd5e's
  enchantment for it is dropped (`summonDamageTypes`). Its further Dash, Disengage, Dodge or Help with the beast's own
  Bonus Action when commanded is by hand (its Bonus Action use is dropped, noted): nothing records that a creature was
  commanded this turn.
- By hand (noted on the summoning Action): the common actions need no command (the Steel Defender's shortcut too);
  commanding the beast's Strike by giving up one of its summoner's attacks; its acting freely while its summoner is
  Incapacitated. Primal Companion's revival within an hour stays its converted healing use.

## Mounts (2026-12-28, Q161 (c))

2024 Mounted Combat, the basic rules (`module/adapters/foundry-v14-mounts.mts`, run by the active GM's client).

- **Who rides whom** is the rider's Token flag `flags.wildpath.mount`, its mount's Token id (`mountOf`, `ridersOf`). The mount
  carries a `ridden` effect its rider gave it. Both are new and optional: no migration.
- **Getting on and off.** Any Action with `mount: "on"` puts its creature on its target when that target got a `ridden` effect
  from it; `mount: "off"` takes its creature off, or with a save those who failed it. The common actions Mount and Dismount use
  them (action-definitions.md). Needs an active GM, as a teleport does. The controller of a creature its rider's user doesn't
  own is asked (`willingUnless`), as control lends that creature to them. A creature that rides is no mount.
- **Controlled.** The effect's `metadata.control` makes the rider its controller while it lasts (as any such effect),
  `metadata.controllerTurn` lets it move and act on that controller's turn although it has a Combatant of its own
  (`movementTurn`), and a `Forbid` leaves its Action Dash, Disengage and Dodge. Its Combatant is kept 0.0005 above its rider's
  initiative, so its own turn, and its refill, come first, and names its rider's (`flags.wildpath.before`, optional): the turn
  order (`WildPathCombat#_sortCombatants`) gives it that rider's place, so one tied with the rider keeps its own; it joins its rider's fight if it isn't in it, and has its turn's
  resources back as it is mounted, when that changed its place (not for getting off and on again). One rider controls it: a
  second is a passenger. An independent mount has none of this.
- **Moving.** Whatever moves the mount's Token (its own steps, a push, a teleport, a fall, the GM), the rider's is displaced to
  the field at its centre after it (`displace`, the one way of moving that a portal or stairs there does not act on: V14
  would take the rider away alone). A player's own move of a rider is refused (`MOVEMENT_RIDING`). A rider holds no space
  (`liesOnCreature`) and for distances, reach and an Action's area stands where its mount does (`foundryTokenToSpace`);
  a lasting area counts its own Token's space. The mount provokes
  Opportunity Attacks as any mover; its rider, moved without its own movement, provokes none (2024).
  A Player may move a mount while no GM is connected: the active GM's client seats every rider of the viewed Scene and each
  combat's again as it is ready, shows a Scene, a fight starts, or it takes over (`catchUp`).
- **Undo.** What a ride writes on its rider's Token (its flag, its move after its mount) is marked `options.wildpath.ofRide`,
  and the active GM's client takes it off its own undo list (`canvas.tokens.history`) as it lands (`forgetUndo`). Ctrl+Z
  then reaches the GM's own changes: undoing the mount's move takes its rider back with it, and the ride goes on.
- **Falling off.** A forced move of the mount, or Prone on either, has the rider save (DC 10, `falling-off` authority Action).
  When the mount falls from a height its rider falls as far with it: falling writes both heights and counts both as falling,
  so a rider its mount's death takes off meanwhile falls once, and is set beside it once both are down (`falling.landed`).
- **The end.** Deleting the effect, either Token, a death, or moving the rider's Token off the mount ends the ride, and
  so does taking a rider alone to another Scene. Off a flying
  mount, a rider that fell or can't fly drops.
  What lasts only while a creature rides (`endsWhen: "dismounts"`) ends as its Token forgets its mount, or goes, or its Scene
  does, unless another Token of it still rides; on the active Scene only its Tokens there count.
- **To another Scene** (2026-12-28). A mount taken there (a portal, cut and paste) leaves its riders; as its old Token's
  deletion names the new one (`replacements`), the active GM's client takes them after it, onto it, as V14 takes a Token
  through a portal (one batch: made there with `keepId`, deleted here, neither on the GM's undo list). The ride, its effect and its control go on, an unlinked
  rider's renamed to its new Actor. When that fails, the ride ends. shortcut: V14 shows a player the new Scene when they moved
  the mount; a passenger's player is not taken along (the GM pulls them).
- **Tokens made** (`onTokenCreated`: placed, pasted, a deletion undone). One that names a mount its creature doesn't ride
  forgets it, and a mount's `ridden` effects go when no Token of its creature carries a rider. Neither is a dismount: nothing
  moves or falls. On the active Scene only riders there count, and a Scene that becomes active is gone through the same way
  (`onSceneActivated`): a linked mount whose ride was left on the last map is free on the next, and the riders left behind forget
  it where they are. Placing Tokens on a map that isn't active yet ends no ride. A Token on its way from another Scene (V14 makes it with `keepId`) is left to the deletion of the old one,
  after which a rider that came without its mount forgets it (the mount would keep its id if it followed).
- **A whole Scene** duplicated or deleted (`onSceneCreated`, `onSceneDeleted`) calls no hook for its Tokens. A duplicate's keep
  their ids, so its riders would ride there too (and the first one's dismount would set them down): they forget it, and an
  unlinked mount's copy its `ridden` effects. Deleting one frees a linked mount no Token of which is ridden on another. Neither
  moves anyone, nor ends a ride that goes on elsewhere.
- shortcut: the save is asked after the mount has moved; nobody checks that a controlled mount is trained; a pasted linked rider sits on its original's mount.
