# Dying and Death

Decided by the maintainer on 2026-10-14: **dead is 0 health, Defeated, and three failed death saves.** The
dying rules follow D&D 2024, with Pathfinder 2e's conventions where 2024 leaves the choice to the table.
The rules are in `module/adapters/foundry-v14-dying.mts`: a pure core (`dyingAfterChange`,
`deathSaveResult`) and the Foundry glue, which runs on the active GM.

## The rules

- **Who makes death saves** is a per-creature setting, `system.dyingMode` (maintainer decision, 2026-10-14):
  - `auto` (the default): characters do, and so do companions and sidekicks a Player controls, which follow
    their character. Other NPCs die at 0.
  - `deathSaves` or `dies` sets it for that creature, for example an important NPC who makes death saves.
- **Dropping to 0.**
  - A creature that makes death saves falls **Unconscious**, and its death saves reset.
  - Any other creature dies at once. This is the usual 2024 table practice and also PF2e's default for most
    foes.
  - **Massive damage** kills either one: the damage left over after reaching 0 is at least the creature's
    maximum health. A Death Ward still keeps its creature at 1 (`zeroHp.instantDeath`, 2026-12-28); Relentless
    Endurance does not. A ward one hit of an Action used answers none of its other hits (another ray), though its effect
    is deleted only after the Action.
- **Death saves.** At the start of each of its turns, a character at 0 health that is neither stable nor
  dead rolls a d20 against DC 10 (or the world setting Death save DC, `deathSaveDC`, 2026-12-29).
  - A creature lying Unconscious at 0 that no longer makes death saves (a companion no Player controls any more, such as
    a swayed swarm its piper lost: companions.md) dies instead as its turn starts (2026-11-21, Q18.6).
  - The save is an ordinary Action save, so the character's controller rolls it, and Modifiers on `save`
    (such as Exhaustion's −2) apply.
  - **10 or higher** is a success. Three successes make the character **stable**, and it rolls no more.
    Becoming stable resets its failures (2024).
  - **A natural 1** is two failures.
  - **A natural 20** brings it back with 1 health, conscious.
  - **Three failures** are death. A chat line after the save's card says so ("Orin has died."); a creature whose Token is
    hidden is "A creature" in it.
- **Hurt at 0.**
  - Damage at 0 health is one failed death save.
  - A **critical hit** is two. A hit on an Unconscious creature from within 5 ft is a critical hit, so a
    finishing blow counts double.
  - A stable creature that takes damage stops being stable, and its death saves start over from that failure.
- **Stabilizing (2024).** An Action with `stabilize: true` makes each dying target stable. Spare the Dying (15 feet)
  and a Healer's Kit (touch, a use) do it outright; the converter gives them `stabilize` (`STABILIZES`, 2026-10-23;
  before, Spare the Dying only left a marker). Every creature has the common Action Stabilize (2026-12-27): touch, a DC 10
  Wits (Medicine) `check` (action-definitions.md), offered while its user targets another creature that is dying
  (`isDying`, helpers/death-saves.mts). A failed check stabilizes no one.
    Nor one with a `ResourceCap` of 0 on `stabilizing` (2014: out of breath, rule-elements.md "Suffocating").
  - Damage of at least the maximum health kills outright.
- **Killed outright at 0 (2026-12-05, gap framework 6).** An Action with `killsAtZero` kills each creature its damage
  leaves at 0 health: `true` any creature (Disintegrate), `{types: [...]}` only creatures of those types
  (`system.details.type`: a Shadow Dragon's breath and a Humanoid). It counts as if the creature made no death saves,
  already at 0 too, and no Regeneration puts it off; it counts among the Action's killed (`summon.fromKilled`). A
  zero-HP rule that keeps the creature up (Death Ward) acts first, so it is not at 0 and lives; one written "not
  killed outright" (`notOn: ["killed"]`: Relentless Endurance, Relentless Rage, Gift of the Protectors) does not.
  The converter reads "If this damage reduces it to 0 Hit Points, it ... dies / is disintegrated" and "A <type>
  reduced to 0 Hit Points by this damage dies" (`killedAtZero`). Outside an Action (a condition's damage at turn
  start) and for a possessed body's form it is not read. Disintegrate's gear turning to dust and its revival limit
  are by hand.
- **Stable at 0 (2026-12-06, leftover effect-row-gates).** An Action with `stableAtZero: true` leaves each creature
  its damage drops from above 0 to 0 Unconscious and stable there (three successes; it starts waiting 1d4 hours for 1
  health), any creature, one that makes no death saves too. Its `stableSince` flag records `atZero: true`, and only
  that spares one that makes no death saves (a Regeneration that puts off death included) as its turn starts; one
  stable by its own death saves before it stopped making them still dies then. Massive damage still kills, and
  `killsAtZero` wins over it. A drop only the commit's rebase made (`zeroHpUnchecked`) is not counted, as its
  `whenDropped` rows do not count it. Its effects that come with the drop are rows with
  `whenDropped` (action-definitions.md). A Phase Spider's Bite and a Vampire Familiar's Umbral Dagger have it.
  The converter reads "... the target becomes Stable" (`droppedStable`).
- **Knocked out by choice (2026-12-27).** The action bar's Knock out toggle (per creature, kept in memory on that client:
  `knocksOut`, helpers/action-bar-context.mts) makes `Item#use` send `intent.knockOut` with a melee attack, spell or weapon. The authority
  refuses it on any other Action and records it as `state.input.context.knockOut`, so no definition changes. An Action that
  uses others (`uses`, a draw: `canKnockOut`) takes it too: `useDrawnActions` passes it on to each (`runAuthorityAction`'s `knockOut`),
  where it counts for a melee attack and is ignored otherwise; `context.knockOutUses` holds it when the using Action has no melee attack itself.
  A creature its damage drops from above 0 is, in 2014, left as `stableAtZero` leaves it. In 2024 `knockedOut` puts it at 1 health and
  runs an authority Action on it, giving Unconscious for 1 hour (a Short Rest) with `endsWhen: "healed"` and a DC 10 Medicine
  Free by others. Any rest ends it as well (`restHours`: world time need not move), and so do Hit Points regained without an
  Action (Hit Dice, a sheet edit: `endHealedEffects` on the Actor). As with `stableAtZero`, massive damage and `killsAtZero` still kill; an Action with its own `stableAtZero` keeps
  that result. What its own creature adds on the hit as a reaction child without an attack (Divine Smite) inherits the flag
  (`createReactionChildResolution`), and a creature already knocked out is not hurt by the rest of that attack. Reaction
  attacks do not offer it.
- **Death saves changed by an Action (2026-12-25).** `deathSaves: {failures?, successes?, on?}`, each `{add: -3..3}` or
  `{set: 0..3}`, on each target at 0 Hit Points that makes death saves: those that failed the Action's save (`on:
  "success"`: that made it), those its attack hit, else all its targets; a failed check withholds it. A third failure
  kills and a third success makes stable, as a rolled one does; `{successes: {set: 3}}` stabilizes. A creature above 0 is left
  alone. `changeDeathSaves` applies it when the Action completes, after its damage (so a hit that drops a creature may add a
  failure too), once a creature however often it was hit. `ResourceCap` 0 on `deathSaves` skips the save at the
  start of a turn, while damage at 0 still gives failures. A Trigger answers a save by `deathSave.resolved`
  (rule-elements.md). Before this date the Item's data model had no field for `killsAtZero`, `stableAtZero` and
  `grantItems`, so Foundry pruned them from stored Items; it has now, and no stored value changes.
- **Healing at 0** wakes the creature, and its death saves reset. Hit Points raised from 0 by hand (the sheet, a Token's bar) reset them too,
  in the same write, but wake nobody.
- **Exhaustion 6** is death.
- **Exhaustion at 0 (2026-12-29).** With the world setting `exhaustionAtZero` (on by default since 2026-12-30, the owner) a creature that drops to 0 Hit
  Points without dying gains a level of Exhaustion as it falls Unconscious, unless it is immune (`apply`, foundry-v14-dying).
- **A borrowed body at 0 (2026-11-22, wave D B15).** A creature whose Hit Points are its form's (`transform.hitPoints:
  "form"`, a possession: classes-and-spellcasting.md) is not put through its own dying rule when damage drops it to
  0. It reverts, getting its own Hit Points back and leaving the form the 0; the form records the hit's damage that
  stops its own Regeneration, then takes the drop under its own rule (`apply`, with the change as it was: an NPC dies, one that makes death saves falls Unconscious, massive damage
  against the maximum it lent kills either); then the creature's `form.dropped` Triggers run with
  `event.data: {formRef, died, distance}` (`distance`: its `form.distance` before the revert, absent without one). A form that died is among the Action's killed (settled with them), or settles at once
  after a condition's damage at turn start. A host that makes death saves falling Unconscious instead of dying is Q145
  (d)'s default.
- **A committed Dead is death (2026-11-21, wave D).** A `dead` condition an Action gave (a `conditionEffect` plan
  with `conditionId: "dead"` and levels above 0: Divine Word's Death, the Will-o'-Wisp's Consume Life) runs `die()`
  once the Action has committed, unless the creature already had three failed death saves; it counts among the
  creatures the Action killed (`summon.fromKilled`). A rolled-back Action kills no one. A Dead the GM toggles from the
  Token HUD is no Action's and stays a status only: health, death saves and Combatants are left as they are, and
  `creature.died` is not raised. A row that kills by Hit Points has a `predicate` on
  `actorSystem.resources.health.value`, read before the Action's own damage: Divine Word at 20 or fewer, Power Word Kill and
  the Solar's Slaying Bow at 100 or fewer (the converter's `hitPointBands`, 2026-12-27). A Death Ward drops the row and ends
  (`zeroHp.instantDeath`, rule-elements.md), except where the GM's HUD or Exhaustion 6 gives the death. Consume Life
  takes only a living creature at 0 Hit Points as its target (`targeting.eligible`), so any other is refused.
- **Regaining 1 health while stable (2024, 2026-10-14).** Becoming stable stores
  `flags.wildpath.stableSince {worldTime, hours}`; the hours are 1d4, rolled then. This happens on the third success
  or from a `stabilize` Action.
  - The creature regains 1 health, wakes, and its death saves reset once enough time has passed. World time moving
    on counts (the active GM's `updateWorldTime` hook). So do its rests: a short rest is 1 hour and a long rest 8
    (`restHours`, added to the flag). Tables that never advance world time still recover. Party Rest moves the world's
    time on itself, so its rests add no hours (`rest(kind, {hours: 0})`).
  - Damage while stable starts the death saves over and ends the wait. So do healing, waking and death.

- **Regeneration that puts off death (2026-10-14).** A creature whose Regeneration says it "dies only if it starts
  its turn with 0 Hit Points and doesn't regenerate" (`deferDeath`, rule-elements.md) falls Unconscious at 0 instead
  of dying. At the start of its turn, after its Regeneration has run, it dies if it is still at 0. Healing wakes it as
  it wakes anyone. Exhaustion 6 still kills it.

## Dead

`die(actor)` sets health to 0 and three failed death saves. It applies the **Dead** condition, which is
Foundry's Defeated status (`CONFIG.specialStatusEffects.DEFEATED`, shown as the Token's overlay). The dead
creature cannot act or move. Every Combatant of that creature is marked defeated. The dead are past the
dying rules: further damage or failures change nothing.

When its last Dead condition ends (a revival's Action, or the GM removing it), `onDeadEnded` starts its death saves over
and its Combatants are defeated no longer. Three failures count as death only at 0 health, so a creature healed by the
Action that ends its Dead wakes and can drop again. When that Action is rolled back, the restored Dead marks its Combatants
defeated again.

The dead keep their place in the turn order (Foundry's Skip Defeated is off by default), so their turns still start and end.
On them `Actor#startTurn` rolls no recharge and runs no condition damage, and the automation dispatcher runs no Trigger that
deals damage, no turn table and no repeated save. A Trigger that heals (a Troll's Regeneration) still runs.

## What ends with a death (2026-11-21, wave D, S2)

`settleDeaths(actorUuids)` on the dying adapter (active GM only) settles each dead creature once the steps that run on
it are done, in this order:

1. its lasting areas that end with it: the `endWithSource(actor)` port, which the runtime wires to the areas adapter's
   `endWithSource` (wave D Checkpoint 1). First, so nobody is saved against again.
2. on every creature in the world, the effects it gave whose row says `metadata.endsWhen: "sourceDies"` (a mirror's
   prisoners, a hag's curse), alone or in a list (`endsOn`, action-definitions.md "One list of endings"); an effect
   without it, or another giver's, stays. Before its Tokens go, as the giver is known by them (`effectsFrom`).
3. each of its Tokens whose flags carry `flags.wildpath.leavesAtDeath: true` (a summon with `summon.leavesAtDeath`, a
   Simulacrum copy among them; a Wall of Ice section), through the `removeTokens` port, which the runtime wires to the
   summons adapter's `dismiss`: the Token leaves with its Combatants, and a summon's caster's marker with it; a copy's
   other Tokens and its world Actor go too (companions.md "A copy of its target"). Its other Tokens stay. A section
   Token's deletion opens its section (areas.md, Sections). A broken object (`details.type: "object"`: a chest from Place an
   Object) that still holds gear (`isObject`) keeps its Token, as an unlinked Token's Items go with it; players search it
   as they do a dead creature.

A summon whose flag says `endsWithSummoner` (a Homunculus Servant) is a separate, older path: the summons adapter
dismisses it as soon as its caster's Dead status is created (companions.md), not here.

When it runs:

- **An Action's deaths** (the creatures `afterResolution` returned as killed) settle at the end of the runtime's
  `afterCompleted`, after `endLostConcentration`, so the pushes, masteries and effect endings that run before still
  find the dead creature's Tokens. It is before the follow-ups `afterCompleted` starts and does not await (they may
  wait on a prompt), so an `action.completed` Trigger aimed at a killed creature whose Token leaves finds none.
- **A reaction's deaths** settle in `afterChildCompleted`, once its pushes and effect endings have run: its parent may never
  complete. The leaving Tokens of a creature in the event it answers (the attacker, the creature hit, the mover) wait for
  the next Action to settle, normally that parent, as it still writes to them.
- **A death in a turn start** settles last in it, from the dying adapter's `onTurnStart` (Combat's last turn-start
  step): a condition's damage at turn start (`afterPlans` returns it, and Combat passes it on as `died`), Regeneration
  that did not save it, a released swarm, a third failed death save. Removing a leaving Token and its Combatant starts
  the next turn in Foundry, so it must not happen while the turn start's own steps (its `turn.started` Triggers and
  areas, Regeneration's record) still run on the creature. Its lasting areas that end with it do not wait: when
  `afterPlans` reports the death, Combat calls the dying adapter's `endAreas` (the same `endWithSource` port) before
  the turn's `turn.started` step, so none of them answers the turn start its creature died in; `onTurnStart`'s
  settle then finds them gone.
- **Exhaustion 6** settles as it is given. Exhaustion 6 an Action gives dies among that Action's killed and settles
  with them: the Action's effect writes carry `{wildpath: {byAction: true}}` (executeActionMutationTransaction), so the
  effect hook on the client that made them leaves the creature to `afterResolution`. One no `afterResolution` took dies
  and settles at the next `settleDeaths`, if it still has Exhaustion 6 (a rolled-back Action's does not).

## Data and hooks

- `system.deathSaves: {successes, failures}`, 0–3 each, on every Actor.
- **After an Action** (the coordinator's `afterCompleted`): each damage or healing plan the Action
  committed, with its target found the way the commit found it. A critical hit on that target counts. Each Dead it
  gave a target too, and each it gave Exhaustion 6.
- **After a reaction** (`afterChildCompleted`, 2026-12-27): the same `afterResolution`, on the reaction's own state, before
  its parent goes on. Its targets are found by their refs, and their `damage.taken` and `damage.subjected` Triggers are not
  awaited, as they run Actions its parent would wait for. shortcut: extra damage given as a reaction to its creature's own
  hit counts as damage of its own, so a character it drops takes the hit itself at 0, a failed death save; upgrade by
  joining it to the hit's damage.
- **At turn start** (`WildPathCombat#_onStartTurn`): first a condition's damage that turn, then the death
  save.
- **Effect hooks** (`createActiveEffect`, `updateActiveEffect`): Exhaustion reaching level 6, except an Action's own
  write on this client (its `options.wildpath.byAction` and `userId`), which waits for the Action.

## Evidence

- **Node:** the 2024 rule table; the Foundry glue with fake documents (Unconscious, two failures from a
  critical, death and Defeated, and the dead past further rules); Exhaustion 6; a committed Dead killing once and a
  toggled one not; a death settled in order (areas, `sourceDies` effects, leaving Tokens), an Action's only when
  `settleDeaths` runs, a turn start's last in it (after Regeneration's write), Exhaustion 6 at once, an Action's
  Exhaustion 6 among its killed.
- **Quench:**
  - real dropping to 0, failures, and the Dead condition with no actions;
  - Exhaustion 6 killing through the live hook;
  - a turn-start death save on an unlinked Token.
- **Two browsers, 14.369:**
  - A GM goblin's club dropped Player1's hero to 0: Unconscious.
  - When the hero's turn started, the death save was routed to Player1 and rolled 12: a success, with a
    public card.
  - The goblin hit the downed hero again from 5 ft. It was a critical, so two failures.
  - Healing for 3 woke the hero and cleared its death saves.

## Incapacitated (2024)

Stunned, Unconscious and Dead are Incapacitated:
- **No actions.** A `ResourceCap` caps Actions, Bonus Actions and Reactions at 0.
- **Nothing of its own while dead or Unconscious (2026-12-30).** Those caps refuse only what costs an Action, Bonus Action
  or Reaction, so a free Action, a Legendary Action or one paid from a pool alone still passed. `tooFarGone` (helpers/combat)
  refuses them all to a creature with `dead` or `unconscious`, in or out of a fight, for its player and the GM alike: the
  bar greys the button and the authority refuses it (`WILDPATH.REFUSAL.Down`). Exempt: an Action whose `requires` asks for
  that state (`hasCondition` of either, or 0 Hit Points; no SRD Action does), a vehicle, and all the authority runs by
  itself (Triggers, lasting areas, used Actions). Death saves, rests and ending an effect are no Actions. Stunned or
  Incapacitated alone still allow a free Action.
- **Concentration ends.** The condition's `endsConcentration` makes the active GM end every effect the
  creature sustains, on any creature (`sustainedEffects`: matched by its Actor or Token ref, or an Item of it).
  Its lasting concentration areas end with their marker (`endConcentrationOnIncapacitation`).
- **Disadvantage on initiative.** A `RollMode` on `initiative`. Initiative is an Agility check, so
  `WildPathCombatant` rolls it with the creature's Agility modifier, and with its modes and Modifiers on
  `initiative`, `check` and `check.agility`.
  Poisoned's disadvantage and Exhaustion's −2 reach it too.

Unconscious also makes the creature **Prone** (the condition's `implies`), and the creature is still Prone
when it wakes.

Live (two browsers, 14.369): Player1 rolled initiative for their Stunned hero: `2d20kl`, 3 kept and 16
discarded. Quench checked the rest on real Documents:
- the initiative formula;
- a sustained effect on another creature ending when its caster was Stunned;
- Prone arriving with Unconscious and staying after waking.

Live (two browsers, 14.369, 2026-10-14): Player1's medic used a stabilize Action on a dying ally. With −20 on
Medicine, the card said "Check failed", the ally stayed dying and the Action was spent. With +20, the card said
"Check succeeded", and the ally's Token became stable (three successes, no failures).

## Not yet

- PF2e's dying values, wounded and doomed: WildPath uses 2024 death saves instead.
