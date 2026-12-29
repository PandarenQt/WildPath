# Action Economy and Movement Foundation

Wild Path models action economy as an extensible collection of spendable capabilities, not as a
closed set of booleans or hardcoded Actor fields.

## Core Model

An economy resource has:

- stable `id`
- `category`
- `current` and `maximum`
- `unit` (`uses`, `points`, or `movement`)
- `paymentCapabilities`
- optional shared `Predicate`
- `refreshPolicies`
- optional `source`
- optional `metadata`

The built-in definitions cover Action, Bonus Action, Reaction, Movement, Legendary Action points,
and Lair Action use. Custom resources can use the same shape without changing the resolver.

**Temporary Hit Points as a cost (2026-12-29).** `{capability: "temporary-hit-points", amount: 5}` in an Action's `costs`
(or `amountExpression`, as any cost) is paid from `system.resources.health.temp`. `economyResourcesFromActorResources` gives
a creature that has any the resource `economy.temporary-hit-points`, so discovery, the check before anything rolls, the
Builder's cost list and a rollback are those of every cost; the action bar shows it with the Hit Points, not as a counter. A
creature in a 2014 form cannot pay so: those are the form's own Hit Points. The payment commits before the Action's damage
and healing, and its last point spent ends what lasts while it has them (`temporaryHealthGone`) once the whole
transaction has committed. Temporary Hit Points the same Action gives its user count against what is left once it has paid.
They are no part of the turn's economy: an Action another one uses still pays them, and turning a toggle off does not.

## Payment Flow

Actions declare what they require as activation costs:

```text
ActivationCost
-> resolvePaymentOptions()
-> selectDefaultPaymentOption() or user choice
-> commitPaymentPlan()
```

Payment discovery does not mutate resources. Only `commitPaymentPlan()` returns a new state with
the selected resources consumed. This prepares the system for a future `ResolutionTransaction`.

Option ids are what a prompt answer names. A single-branch cost numbers its combinations
`payment-1`, `payment-2`, …; an `anyOf` cost qualifies them by branch (`payment-2-1` is the first
combination of the second alternative), so alternatives never share an id.

## Refused Before Anything Rolls (2026-10-19)

The staged pipeline checks the Action's cost at the start of targeting, with the same payment resolver the payment
stage uses, and refuses it there (`PAYMENT_UNAVAILABLE`) when its creature cannot pay: its Action spent, or capped at
0 by Incapacitated or Command's Halt. Before, the attack was rolled and only the payment stage refused it. The payment
stage still pays at the end. Live: a Halted Bandit Captain's Scimitar was refused with "This creature can't pay what
this action costs right now."

## Normal, Alternative, and Restricted Payments

Normal payment is direct capability matching: a resource with `paymentCapabilities: ["action"]`
can pay an Action requirement.

Alternative payment is policy driven. The current foundation supports the Wild Path house rule
where a Bonus Action activity can be paid by an Action after all eligible Bonus Action resources
for that activity are depleted. This policy is enabled by default for Wild Path and can be disabled
with `allowActionForSpentBonusAction: false` for rules variants. A Bonus Action resource remains
preferred while any eligible one is available, and the fallback does not hide predicate failures or
the complete absence of a usable Bonus Action resource.

Restricted payment is predicate driven through the canonical evaluator described in
`docs/architecture/common-rules-primitives.md`. A Haste-style extra Action can advertise `action`
payment capability and also provide a predicate such as `tagsAny: ["weapon-attack"]`. The payment
resolver does not check feature names and does not accept arbitrary JavaScript predicate functions
as persisted rules data.

**Limited extra Actions from a creature's pools (2026-11-07).** A `GrantResource` with `pays` (capabilities its
pool pays besides its own id: `"action"`, `"bonus-action"`, any pool id) and `actions` (a predicate over the
Action's tags, the same vocabulary Forbid and Allow use: `actionTags`, such as `id:common:dash`, `attack`,
`spell`, `cost:bonus-action`) makes its pool such a resource. Actor preparation copies both onto the pool as
transient fields (nothing is stored); the authority snapshot carries them; `economyResourcesFromActorResources`
turns them into the resource's extra `paymentCapabilities` and its `predicate`. Every payment path (Action
configuration, the pipeline's affordability check and payment stage, and the action bar) gives the predicate
the Action's `actionTags`. Two fixed semantics:

- **Narrowest first.** A creature's other pools have priority 1 (each pays only itself: Extra Attack's, a
  Multiattack's attacks), such a pool 5, the built-in Action 10. So a sequence pool the Attack action or a
  Multiattack filled pays its attack before the extra action, and the extra action pays before the creature's own
  Action, which stays free for anything else. Choosing otherwise is the payment choice. A fixed order cannot know
  a plan: attacking before taking the Attack action spends the extra action on that attack.
- **One use, no refills of its own sequence.** A payment drawn from it skips each `restores` of a pool the
  Action's own costs could pay from (`withResourceRestores` with the Action's `costs`), so Extra Attack never
  starts from it: 2024 Haste's "Attack (one attack only)". Its other restores are the Action's effect and still
  happen (an extra Bonus Action for Flurry of Blows still fills its strikes). Haste's predicate never matches a
  Multiattack (no `attack` tag). An unrestricted extra Action that takes the whole Attack action (Action Surge)
  stays on `resources.action.max`; that it can't be a second Magic action is a Forbid (rule-elements.md).

```js
{type: "GrantResource", data: {resourceId: "haste-extra-action", label: "WILDPATH.RESOURCES.ExtraAction", maximum: 1,
  recovery: "turn", pays: ["action"], actions: {tagsAny: ["attack", "id:common:dash", "id:common:disengage",
  "id:common:hide", "id:common:utilize"], notTagsAny: ["spell", "cost:bonus-action"]}}}
```

**Whose turn it is (2026-12-28).** In a started combat a player's creature pays the Action, the Bonus Action and its own
movement only on its own turn, or on its controller's when it has no Combatant (`movementTurn`):

- `waitsForTurn` (`helpers/combat.mjs`) holds an Action when every way to pay it, or its `controllerCosts`, takes the Action or Bonus
  Action. The action bar (`Reason.OwnTurn`), `Item#use` and the authority (`REFUSAL.OwnTurn`) all ask it. It reads the
  definition as written, so attacks left in an Extra Attack pool wait too. A companion commanded for its controller's cost may
  act on that controller's turn.
- Not held: costs of anything else (Reactions, Legendary and Lair pools, free Actions), a readied Action, what the authority
  runs itself (Triggers, reactions, lasting areas), and any GM.
- A willing move on another creature's turn has only the feet an effect gives it (`movement.free`), else it is refused
  (`MOVEMENT_NOT_ON_ITS_TURN`; `movementBudgetForActor`'s `ownTurn`). Forced moves, teleports and a GM's drags are not judged.

**A readied Action (2026-12-27).** The common Ready costs the Action on its creature's own turn and gives the effect
Readied (status `readied`) until the start of its next turn. While it lasts and the running turn is another creature's
(`movementTurn`), `actionDefinitionFromItem` reads each Action of its creature that costs the Action as costing the
Reaction, tagged `readied` (`withReadiedCost`), so the bar, the prompts and the authority see the same cost:

- Its other ways to pay (a Multiattack's pool) are left out, and no Extra Attack pool is drawn on or filled: a readied
  weapon attack is one attack. A readied Multiattack still fills its own pool, so its attacks follow.
- Completing it ends Readied (`endsWhen` `acts` on the tags `readied` and `cost:reaction`). Ready itself, another
  reaction, or a free use of the Action by something else does not.
- The bar keeps it in its usual group. Without a Reaction it is refused as any Action that can't be paid.
- A creature's own reactions (`readied: false`: its Opportunity Attack, War Caster's spells) read their Actions at their
  own costs.
- Which Action was readied, and for what, is said at the table: nothing stores it but a held spell.

**A readied move (2026-12-28).** The common `readymove`, offered only while its creature is Readied on another's turn, costs
the Action, so the Reaction, and gives its Speed once as `movement.free` with `endsWhen: "moves"` until that turn ends; its
player drags the Token.

**A readied spell (2026-12-28).** The common `readyspell`, offered to a creature with a spell to hold, chooses a spell that
costs the Action (`optionsFrom: {type: "spells"}`) and pays its slot at once. Its Readied is a Concentration effect with
`storedCast: {action, level}` (action-definitions.md, "A stored cast"):

- A creature holding a spell may answer with that spell alone (`readiedFor`, `helpers/combat.mjs`), which then costs the
  Reaction (also outside an encounter, where no turn is another's) and is cast free at the held level (`atCastLevel`); its targets and other choices are picked at the release.
- Completing it ends Readied as any readied Action does. Losing Concentration, or its next turn starting, loses the spell
  and its slot. The GM's Release of a stored cast does not show on it (`storedCastOf`).
- shortcut: only a spell slot or a cantrip. A spell paid another way (a feature's free cast, a monster's daily use) is
  readied with Ready and paid as it is cast, without Concentration; Ready does not refuse a spell for that reason.

`WildPathActor#canUseAction` still passes raw tags.

## Refresh

Refresh policies are semantic identifiers, not Foundry hook names:

- `turnStart`
- `roundStart`
- `combatStart`
- `shortRest`
- `longRest`
- `manual`
- `none`

Turn recovery is a structured Combat lifecycle concept. In production,
`WildPathCombat#_onStartTurn()` consumes Foundry's managed post-update turn lifecycle, constructs a
semantic `turnStart` event, and recovers only the incoming Combatant's actual Actor when resources
or custom pools use `recovery: "turn"`. The Actor sheet and UI view models do not expose a manual
Start Turn command, and Wild Path does not model exploration as a player-controlled turn loop. If
turn-by-turn restrictions matter, play should be in Combat.

**Outside an encounter (2026-12-27)** no turn starts to give anything back, so nothing of a turn stays spent. "Outside" is
`movementTracked`: the creature, or one that controls it, is no combatant of a started combat.
- A write that spends the Action, Bonus Action, Reaction or movement stores it as full, and a once-a-turn pool
  (`recovery: "turn"`, or a grant's `atTurnStart`) goes back to what a turn's start sets it to (the Actor data model's
  `_preUpdate`). The Action must still be affordable: a creature with no Action (Stunned) has none here either.
- A Multiattack's or Extra Attack's pool is only spent, never refilled or emptied: its attacks follow as in a fight.
- Deleting a combat, or a combatant, gives its creatures a turn's refill (`refillAfterEncounter`, `Actor#refillTurn`), those
  they control without a combatant too, by the active GM. A creature still in another started combat waits for its turn.
- A Short or Long Rest gives the counters and once-a-turn pools back as well.

## Available and Spent Counters

Actions, Bonus Actions, Reactions and movement are counters (maintainer decisions, 2026-10-14). Each stores what
was **spent** (`system.resources.<id>.spent`). What is **available** is the prepared maximum: base, plus
bonus, plus every `Modifier` on `resources.<id>.max` from Items and effects, with its factors
(`resources.<id>.max.multiplier`, rule-elements.md "Resource maximum factors"). What **remains** is derived
as available − spent, never below zero.

So an effect that raises the available count, such as an extra Action this turn, is usable at once, and
one that lowers it never leaves a negative count. Turn recovery clears what was spent.

How the stored remaining `value` and `spent` stay in step:
- **Payments** write `spent`, and roll back to the previous spent count. Movement spent in a faster mode
  can then exceed walking Speed (see [movement-paths.md](movement-paths.md#movement-modes-2024)).
- **Turn recovery and the sheet** still set the remaining `value`.
- **The Actor model's `_preUpdate`** stores whichever one was written as the matching other, against the
  current maximum.
- **Actors stored before this change** are migrated once (`migrateData`: spent = base + bonus −
  remaining). Foundry also runs `migrateData` on partial update data, so only a full stored counter, one
  with `base`, is migrated.

## Movement Capability vs Movement Budget

Movement capability is canonical Actor data expressed as distance:

```text
walk = 30 ft
fly = 60 ft
```

The turn budget is derived from capability through the movement measurement policy:

```text
canonical speed -> movement policy -> derived budget -> movement cost -> remaining budget
```

Distance mode counts distance directly. Field mode divides canonical distance by the Scene grid
distance and produces a field budget. Field mode returns `FIELDS_REQUIRE_GRID` for gridless Scenes
instead of pretending fields have meaning there.

Additional movement is represented as an additional sourced budget, not by rewriting base speed.
Speed modifiers and additional spendable movement therefore remain distinct concepts.

## Movement Cost

Movement cost accepts path-like ordered route data instead of only start/end coordinates.
`module/helpers/movement-paths.mjs` now provides the pure topology-aware route layer:

```text
MovementPath
-> complete-footprint reconstruction
-> occupancy / transition policy checks
-> per-step route cost
-> measureMovementPath()
-> spendMovementBudget()
```

The anchor convention is `anchors-include-origin`; `[A, B, C]` means two transitions. Route cost is
computed from the ordered transitions, not from `fieldDistance(A, C)` or footprint endpoint range.
Large and hex creatures reconstruct complete `TokenGridFootprint` data at every anchor for legality,
but cost is still per anchor transition rather than multiplied by occupied fields.

Forced movement and teleportation are explicit movement kinds that do not consume normal movement
budget by default. Teleport may use a non-adjacent destination anchor while still validating the
destination footprint through the same policy seam. See `docs/architecture/movement-paths.md`.

Normal Foundry Token drag movement now reaches this budget model through the V14 TokenDocument
movement lifecycle. The active GM approves a `MovementPath` proposal against the current
`system.resources.movement.value`, but approval does not spend. After Foundry reports the movement
finished, the active GM commits the approved ordinary movement cost through `ResourceResolver` as an
`economy.movement` payment. Duplicate completion delivery is idempotent.

## Existing Data Compatibility

Apart from the counters above (one `migrateData` step), no schema migration is introduced by this foundation. `economyResourcesFromActorResources()`
adapts the current Actor `system.resources` and `system.pools` shape into generic economy
resources, so future resolvers can use the new payment model before persisted Actor data changes.

## Resource Resolver

`module/resolvers/resource-resolver.mjs` now wraps these primitives for Actor action payments. It
discovers payment options, selects a plan, maps economy resources back to Actor update paths, and
commits through `DocumentPersistencePort` when the resolution transaction reaches the persistence
boundary.

The staged Action pipeline delegates resource planning and Actor update paths to this resolver.
Representative staged actions
now compose targeting, rolls, damage, healing, effects, payment, transaction, and persistence
without embedding resource mutation in the UI.

## Deferred Work

- Non-Actor resource stores should join the same transaction/persistence boundary when introduced.
- `ReactionEngine` should decide when reaction windows exist.
- Paused/interrupted movement accounting needs explicit follow-up before production use of movement history/revert
  workflows. Undoing a move gives its movement back: [movement-paths.md](movement-paths.md#undoing-a-move).
