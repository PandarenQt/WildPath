# Reactions And Interruptible Child Resolution

WildPath reactions are normal triggered Actions, not a second action engine.

Current implementation lives in `module/resolvers/reaction-resolver.mjs` and builds on:

- semantic automation events from `module/helpers/automation-events.mjs`
- Trigger RuleElement contributions
- Predicate evaluation inside trigger matching
- Action Economy payment discovery for Reaction/custom resources
- `reaction-choice` pending requests in `ResolutionState`
- `createChildResolutionState()` ancestry and loop protection
- normal staged child Actions for reaction execution and resource commit
- existing multiplayer pending-request routing

## Concepts

The resolver keeps three concepts separate:

- Semantic event: a factual occurrence such as `attack.hit` or `action.declared`.
- Reaction window: an addressable interrupt point opened by a parent resolution.
- Reaction action: an ordinary `ActionDefinition` made available by a matching Trigger.

Events are facts, not UI commands. The engine should not emit events such as
`PromptDefenderForReaction`; it should emit facts like an interrupt-phase attack hit and then let
Triggers and Predicates decide whether a reaction is eligible.

**The events an Action opens a window on** are `action.declared`, `attack.hit` or `attack.miss`, `check.succeeded` or `check.failed`,
`damage.applied` (its `before` and `interrupt` phases), `damage.reduced` and `push.applied`
(`REACTION_STAGE_BY_TIMING`); movement opens its own (`movement.transition-proposed`). `attack.roll`, `save.roll`,
`save.success` and `save.failure` are only recorded in the Action's result: a Trigger on one, of either kind, never runs
(authored-lints.mjs says so; the item sheet's Trigger row does not offer them).

## Discovery

`discoverReactionCandidates()` wraps the existing trigger/reaction-window helper and returns ordered
`ReactionCandidate` data. A candidate preserves:

- reactor Actor/Token refs
- reaction Action ref and optional ActionDefinition snapshot
- trigger id and source/provenance
- triggering event snapshot
- chooser metadata
- available payment options and selected default payment

Discovery is non-mutating. Spent reaction resources are rejected by Action Economy; the
ReactionResolver does not maintain its own `reactedThisRound` flag.

Ordering is deterministic:

1. trigger priority
2. explicit initiative/combat actor order when supplied
3. stable reactor actor id
4. stable action ref/id
5. stable trigger id

This is intentionally simple until the combat/timeline layer provides richer ordering policy.

## Windows And Requests

`planReactionWindow()` stores a plain `ReactionWindowState` under
`ResolutionState.metadata.reactionWindows` and either:

- closes immediately when no candidates are eligible, or
- creates one `reaction-choice` pending request for the next reactor's candidate group.

Multiple options for the same reactor are presented in one request with a Decline option ("No reaction", or "Don't use" when
none of them costs a Reaction: Divine Smite) (one option for each
slot of a reaction spell whose only choice is its slot: `slotOptions`, see `prompts.md`). Multiple
reactors are offered in deterministic order; declining the current group advances to the next group.

**What happened, in one line (2026-11-16).** The request's question (`payload.label`, `labelData`, lang
`REACTIONS.Event.*`) is the event it answers, built from the window's event alone (`reactionEventLine`): on
`action.declared` the source "is about to cast" a spell by name (at its target, for an attack roll; Q171 (d)), "is about to
attack" (any other Action with an attack roll, `data.attacks`; Q50, and an unnamed caster's) or "is about to use" its Action; on a hit or miss, and on a hit's damage about to land (Q48: Arrow-Catching Shield), its attack "hit" or
"missed"; damage coming or dealt, a successful check, a push or pull, a move. Names are each entity ref's public `name`
(`normalizeEntityRef` keeps one when given: the runtime's Action source and targets, a reaction's own source and target,
a moving Token on a drag or staged move), from one part, `publicName(token)` in `entity-refs.mjs`, never a hidden Token's: an unnamed source is "A creature", and a target is named only when it is the event's one target.
Any other event asks "Use a reaction?". The prompt shows it above the options, full width, as an offer's question.

**Opportunity Attacks for every creature (2026-10-14, after Baldur's Gate 3).** The production reaction provider
gives each creature on the Scene a common Opportunity Attack, unless an Item of its own reacts to movement (even
one switched off or set to Never):
- **The attack.** Its first melee attack Action with a weapon (`attack.statistic` `weapon`, the default), else its
  Unarmed Strike, costs its Reaction. The weapon's definition id is kept, so the weapon's own modifiers count. A spell
  attack is passed over (2026-12-27; 2024: "a weapon or an Unarmed Strike"): casting one instead needs War Caster (below).
  - A creature other than a character whose melee attacks are all spell attacks, at least one of them no spell it casts
    (no `spell` tag: Spiritual Weapon, Arcane Hand, Arcane Sword, Conjured Fey, Floating Whip), makes none.
  - Alter Self's claws, fangs and hooves are stored as spell attacks, so they give way to the plain Unarmed Strike.
- **When it triggers.** A hostile creature it can see (`toSource.{self}.sees`) leaves its reach
  (`relations.{self}.leavesReach` and `hostile`). Sight is judged where the mover's step starts. The token ruler leaves
  out a creature that can't perceive the mover (Blinded, Invisible); it doesn't judge light and walls along the way.
- **Disengage.** A mover with the `disengaged` status provokes none.
- **Only in an encounter (2026-10-20, maintainer).** A mover that is not a combatant of a started combat
  (`movementTracked`) provokes nothing: no Opportunity Attack, and no Item reaction to movement. The token ruler's
  threat labels follow, since they ask the same provider.
- **The setting.** Its When it matters, Ask, Always or Never setting is the creature's own:
  `flags.wildpath.commonPolicies.opportunity`, set from the Common group on the action bar.

A reaction's attack now rolls with the same advantage, disadvantage and forced critical hits as any attack:
`attackRollModeSources` and `attackForcedOutcome` (combat-statistics.mjs) serve the Action runtime and reaction children
alike. Predicates see `attack.adjacent` from the two footprints.

**A reaction's own d20 has a declared Action's offers (2026-12-30).** The runtime's `ownRollInput` prepares both: an
attack roll's or a check's Heroic Inspiration (the GM's pick of a player's for a monster), added dice, own and allies'
test offers, Portent, and a change of its mode before the d20. A reaction's check gets its creature's numbers there too,
a DC read from its target, and its contest's other side. The reactor's controller is asked (an ally for its own),
whatever the reaction's Ask/Always setting, which only answers whether to react. Payers are registered on the child's
`targetActors`; what the Action it answers used up is not offered again (`metadata.spent`). Offers open no reaction
window, so they never chain. shortcuts: a reaction's check asks no situational rules; one that picks its creature as it
runs (`targetChoice.from: "creatures"`) gets no offer measured to its target. Tests: `test/counter-chain.test.mjs`.

Live (two browsers): the GM set the Bandit Captain's Opportunity Attack to Always. When Player1's Prone caster left
its reach, the Captain struck with its Scimitar, rolling 2d20kh + 5, with no prompt. Moving towards it provoked
nothing. After Disengage, leaving provoked nothing.

**When it matters, Ask, Always or Never (2026-10-14, after Baldur's Gate 3; the first since 2026-12-30).** Each reaction's Action Item may store
`flags.wildpath.reactionPolicy`:
- `matters`, the default (nothing stored): the reactor's controller is prompted, as above, but only when the reaction could
  change what it answers;
- `ask`: prompted each time. A stored `ask` (also a Trigger's or a rider's own `policy: "ask"` in rule data) keeps this;
- `always`: when its reactor's group is offered, the first such reaction is used at once. The stage answers
  its own request, so no one is prompted. This also applies after an earlier reactor declines;
- `never`: the production reaction provider leaves it out, so its creature does not even watch movement for it.

A feature that adds Advantage or Disadvantage before a d20 (`asksBeforeRolls`: Lucky) has two more, chosen in a window
(applications/roll-ask.mts) instead of by clicking through: `disadvantage` asks only while the roll has the opposite mode
(the option's `counters`), and `saves` only on saving throws. An Item without such an offer reads them as `matters`. `disadvantage` is
the default (owner, 2026-12-30) when each of its offers is for its own rolls (`side: "self"`) or attacks on it (`targeted`); one for
others' rolls starts on `matters`.

`always` is never held back by the test below: it uses the reaction as told, useful or not.

**When it matters (2026-12-30).** `reactionMatters` (resolvers/reaction-relevance.mjs, after Baldur's Gate 3's
`Is*InterruptInteresting`) reads the reaction's Action and the event, never a name, and says no only when nothing can
change. `planReactionWindow` asks it for each `matters` candidate. One held back stays in the window's `candidates`, unoffered:
nothing is paid, no once-key is used, no log is written, and it is judged again on the new numbers each time the window
is offered again (`siblingReoffer`). Its rules:
- **A mode added before a d20** (`rollModeOffer`) isn't judged by the test below, as no roll exists yet; it keeps quiet only on
  a sheet roll nothing hangs on (classes-and-spellcasting.md, "Its setting").
- **Only parts it knows.** Every part of the Action must be on its lists: a `defense.*` Modifier, `GrantResistance`,
  `Unaffected` for other Actions, the riders `attackPenalty`, `damagePenalty`, `reduceDamage`, `protects`, and a `uses`
  entry `when: "missed"`. Any other part (damage, a condition, a push, a new kind of rider or rule) is worth asking about by itself.
  A new rider is therefore asked about until it is added there.
- **`attack.hit`.** Each hit is resolved again (`resolveAttackAgainstDefense`, the event's `attackPolicy`) with the bonus on
  the helped creature's defense and the penalty off the roll. Offered when any outcome changes. A margin equal to
  the bonus still hits; a natural 20 hits. A penalty counts on the first hit's roll, the one the pipeline lowers.
- **`check.succeeded`.** The penalty must bring the total under the DC, or to a tie in a contest (`contest`). A total that is
  kept (`keepsTotal`: Hide's) always counts; a success that isn't the roll's (`settled`) never does.
- **`damage.applied`, before.** Damage of a type it lowers must be coming to the creature, after its defenses
  (`relations.<token>.takes`, what a ward takes for it counted), so an immune creature isn't asked, nor one
  dropped to 0 or dealt other damage nothing lowers (`unreducible`). Damage not told counts as
  coming.
- **Dice and tables** count at their highest (`largestValue`), at the most any payable slot gives. An amount that can't be
  worked out here, or that this may read as less than it is (a table whose key can't be read, an ability its gear raises), is asked
  about. The slot choices in the prompt are not filtered.
- **Two that only together do** (`reactionsMatterTogether`). When nothing else is offered, reactions that each change nothing
  alone are asked about if together they could: one of each creature, on one hit or one check. Those taking a die off are
  asked first; the window then judges the rest on what was rolled.
- Every other event (Counterspell, Opportunity Attacks, Hellish Rebuke) is asked about as before.

The test offers after a d20 (`inspirationReroll`, `portentReplace`) use the same idea, with no setting of their own: an
option that adds a number (`addDice`, `addFlat`) or sets the d20 (`setNatural`) is left out when the outcome with its highest number
is the outcome already there (`optionsThatMatter`); failing a save by less than an effect's or a push's `failedBy` is another outcome. A reroll, or a success instead, always stays. Options of one `group`
(charges to spend, a Diviner's dice) stay or go together. Portent's feature set to Ask asks on every d20.

shortcuts: an offer after a d20 is judged without the reactions that may follow it; a homebrew
Trigger on another reaction's result is not looked ahead to; a creature already resistant to the damage is still
offered a resistance. Tests: `test/reaction-relevance.test.mjs`.

**Answered at once at no cost (2026-11-07).** An `always` reaction that pays nothing (`automaticReaction`: a stat
block attack's own save such as a Ghoul's Claw, a retaliation such as Fire Shield's or a Black Pudding's) is no
Reaction its creature chooses. It is ordered after every reaction that is asked about and never offered in the
same group as one, so a Shield or Cutting Words may turn the hit into a miss first. Once any reaction of the
window resolves, the window still runs every such response not yet used (`siblingReoffer`), its stage answering
them with no prompt, while the event it answers is unchanged: a hit made a miss ends it.

**Every creature may react (2026-11-07).** Once a reaction of an Action's window resolves and the event it answers is
unchanged, the window goes on to every creature that has not reacted in it yet, in the window's order: a bard's
Cutting Words that leaves a hit a hit, then the target's own reaction; a second Counterspell after the first failed.
A creature that has reacted is offered only its once-key siblings and its responses used at once, as above.

Players switch it from the action bar. The authority reads it from the Item when it gathers reactions.

The request payload is presentation-safe. It includes candidate summaries, cost/payment metadata,
source/provenance, and the event snapshot, but not mutation plans, live documents, functions, or a
full parent `ResolutionState`.

## Stage Boundary

`createReactionWindowStage()` is a thin ResolutionState stage helper. It can be inserted at explicit
pipeline boundaries and will:

```text
semantic event
-> discovery
-> no candidates: continue
-> candidates: wait on reaction-choice
-> decline: continue/advance to next reactor
-> use: create child state and pause parent
```

The staged action pipeline now opts into two addressable reaction stages when the parent state or
runtime services expose reaction discovery options:

- `action.reaction.after-action-declared`, after configuration and before target/roll resolution
- `action.reaction.after-attack-outcome`, after attack outcome and before damage planning

These stages use the same generic window/request helper. Additional timings should be added as
semantic events prove they are needed, not as named-feature branches.

## Parent And Child

Selecting a reaction creates a child `ResolutionState` with:

- `relationship: "reaction"`
- parent resolution id
- triggering event/window metadata
- candidate/source provenance
- incremented depth
- inherited trigger identity history

The parent moves to `paused` with no pending prompt while the child is active. The child can be run
through the normal staged action pipeline, which means reaction costs, rolls, effects, and commits
use the same ActionDefinition, RollProvider, transaction, and persistence boundaries as any other
Action.

The selected child state is also copied as plain data into
`metadata.activeChildResolution` on the parent so the authority/runtime layer has a serializable
handle while the parent is paused. `completeReactionChildResolution()` clears that handle when the
window completes.

Parent and child transactions remain separate. This lets a reaction commit before the parent
re-evaluates downstream consequences that the reaction may have changed.

A completed child gets its own follow-ups on the authority before its parent goes on (the coordinator's
`afterChildCompleted`, once per child, with the child's state, its creature and its reactor's user): its own `push`,
its Exhaustion 6, what its attack, save, damage, healing and use end (`endEffectsAfterAction`, as a declared Action's:
Turn Undead's turned creature hurt by an Opportunity Attack, a Mirror Image duplicate it hits), its item rows and its
pools' `pool.changed`. Its `push`, aimed or not, the
forced-movement adapter moves as it moves an Action's (2026-11-21, Q56). Before this a reaction's own push did nothing,
so a plain one (the SRD's Open Hand Technique (Push): a failed Strength save, 15 feet away) now moves its creature
mid-attack, before its parent goes on.

**A reaction completes as an Action (2026-12-06, gap cluster reaction-child).** Once its parent has resumed, its outcome
judged again (`completeReactionChildResolution`), and its window has closed (another creature's reaction the window offers
again, `siblingReoffer`, may change the outcome once more: a Shield after a Glorious Defense), before that parent goes on,
the coordinator's `afterChildResumed` (once per child, held in `record.resumedFollowUps` until then, with the child's
state, the parent as it then stands, its creature and its reactor's user) runs
`reportReactionCompleted`, not awaited: the Actions its definition uses (`uses`, action-definitions.md) and its creature's
`action.cast` (a spell: Shield) and `action.completed` Triggers, through the same `reportActionCompleted` an Action a
user used runs, keyed by the child's resolution, on behalf of its reactor's user. A declined one does nothing. So
"immediately after you cast" (Beguiling Magic) now reaches a spell cast as a Reaction, and a reaction can make an attack
as part of itself. A use with `when: "missed"` runs only when the Action it answers, once its window closed, lists the
creature the reaction's event names first among its attack's misses and not its hits, only the roll its event showed when
several rolls are at it (`answeredMissed`): Glorious Defense's
"If the attack misses, you can make one attack ... against the attacker" is `uses: [{action: "common:opportunity",
target: "same", when: "missed"}]`, its targets being the attacker; the used attack's own range still refuses an attacker
out of its reach.
- shortcut: the attack is made, not offered ("you can"), as every use runs; its weapon is its first melee attack or
  Unarmed Strike (`common:opportunity`), not one its user picks. Used so, it is neither tagged nor named an Opportunity
  Attack (the dispatcher's useActions drops the `opportunity` tag and names it its weapon), so Sentinel's Halt does not
  answer it.
- A reaction child's other after-completion steps (areas, summons, teleports) are still not run; they reach its parent
  only through a rider. Shadowy Dodge's teleport after it stays by hand: a reaction has no landing to place yet (its
  prompt places only an aimed push's).

**An aimed landing chosen with the offer (2026-11-21, Q56).** A candidate whose Action aims its push (`push.choose`)
carries `aim: {tokenId, push, range}` in the request-safe candidate: the creature it moves, by the one rule its child
state's target follows too (`reactionTargetTokenId`: itself when it targets itself, else its `targetChoice`, else the
creature its own hit struck, else the creature whose Action it answers). A creature picked later (`targetChoice.from`
"creatures" or "around") cannot be aimed, so validation refuses `push.choose` beside it. The client's prompt (foundry-v14-prompt-adapter, its `placeAim` port:
`placeReactionAim`, the same `pushLanding` check as an Item's aimed push) asks for the landing once that option is
picked, and sends it as the response's `point`; cancelling the placement, or not viewing the Scene with both
creatures, declines the reaction (its hint and warning say so). Accepting the offer
is its declaration, so the landing is chosen before its roll (Q39). `resolveReactionChoiceResponse` puts it in the
child's `input.pushTo`; the forced-movement adapter checks it again with `pushLanding` on the active GM (a refused one
moves nobody, with a GM notice) and moves the creature only as its push allows (a failed save, a hit). A candidate the
policy uses without asking (`always`) has no prompt, so no landing, and moves nobody.

## Re-Evaluation And Cancellation

`completeReactionChildResolution()` resumes the parent after the child finishes. It accepts a runtime
re-evaluation callback so the owning domain can recalculate the relevant downstream result. For
example, AttackResolver can recalculate an attack outcome after a defensive child Action changes the
observed defense value. ReactionResolver coordinates the timing; it does not decide attack rules.

Child results may carry an explicit parent directive. The first supported directive is
`cancel-parent`, which cancels the parent with structured state instead of throwing an exception for
normal gameplay interruption.

If a child fails or is cancelled, the current default policy resumes the parent safely and records
the failure. Callers can request parent cancellation for stricter mechanics.

## Multiplayer

No reaction-specific socket engine was added. `multiplayer-action-coordinator.mjs` now accepts
injectable resolution runners while defaulting to the staged action runner. This lets reaction
windows reuse the existing `PENDING_REQUEST` / `REQUEST_RESPONSE` protocol, chooser validation,
wrong-user rejection, duplicate/stale handling, and active-GM authority policy.

The authoritative client owns the parent and child resolution state. Remote players only answer
plain pending requests.

When a parent `ResolutionState` is paused with `metadata.activeChildResolution`, the default
multiplayer coordinator advances that nested child through the same staged action pipeline before
resuming the parent. Child pending requests use the child `resolutionId` in the existing socket
envelope and still route through ordinary chooser policies. The parent initiator is not inherited as
the chooser for nested source-controller child requests; ownership is derived from the child state
source/controller maps, with normal GM fallback policy if no controller is available.

Terminal child completion is idempotent. Replayed completion or request-response messages do not
re-run child commits, re-apply child effects, or resume the parent a second time.

Failed/cancelled child completion retains a bounded plain `results.reactions[].childOutcome`
before clearing the active child. It contains the child ID/status, failed stage, error and trace
projections, action-result code, target-preparation failures, and transaction/rollback operation
provenance. Lists are bounded to eight entries and strings to 1,024 characters; document objects
and arbitrary payloads are never retained. The summary applies to all reaction Action children and
does not alter either parent failure policy. See the [commit reproduction record](../development/nested-reaction-child-commit.md).

**A chosen reaction that can't be made is told to whoever chose it (2026-12-30).** Its child FAILED before paying: its target
is out of reach by then, or `createChildState` threw an error marked `impossible` because a creature it needs is gone (the one whose space it is made
from, `ORIGIN_GONE`; its target, `TARGET_GONE`), which fails the child alone. Any other error is a fault: it stops the Action
or move too, as before, and the chooser hears of it beside that one's user. The coordinator remembers who sent the
choice and sends that user, wherever they play, one resolution error with the reaction's label (`tellFailedReaction`,
`WILDPATH.NOTIFY.ReactionFailed`); a player reads a known reason in words or a general one, never the raw one. A declined
reaction, and a CANCELLED child (countered, its prompt closed, cancelled by the GM), are not told here.

## Loop Protection

Reaction child creation uses `createChildResolutionState()`, so existing depth limits and repeated
trigger identity checks apply to reaction chains. Nested reactions are possible, but repeated
candidate/event/action identities are rejected structurally instead of recursing forever.

**What a chain has yet to pay (2026-12-28).** An Action pays when it commits, after its reactions. Each window's discovery
therefore takes off a creature's resources what the Action it opens on, and every Action above that one, will pay
(`unpaidCosts`, `afterUnpaidCosts`); a reaction's state keeps the list as `metadata.unpaid` (`[{actorId, resources}]`), and
its own `actorSystem` starts without that part. So a creature in the middle of a Counterspell isn't offered another
Reaction, and the slot a spell is being cast with isn't offered for a Counterspell. It holds for every cost: a Bonus Action
attack's hit no longer offers its creature a reaction that costs a Bonus Action. The options taken on the Action's rolls
count too, each for its payer (`takenOptionCosts`): a creature that spent its Reaction to succeed on a save (Ring of Evasion)
isn't offered Hellish Rebuke for the damage, unless it has a second Reaction. The commit works out each payment on the
live Actor as before. shortcuts: a companion's `controllerCosts` are not counted; a slot Boon of Spell Recall may keep counts as spent.

A caster may answer a reaction to its own spell: `ownActionReactions` keeps its triggers with `notSourceTokenId: "{self}"`,
which its own Action never matches (Counterspell on the Counterspell, or on an enemy's Shield). A reaction another one
counters runs the coordinator's `afterCancelled` on its own state: its Reaction is wasted, its slot kept, a chat line says so.
A reaction to an Opportunity Attack, or another reaction to a move's step, gets the same prepared state as one to an
ordinary Action (`foundryMovementReactionServices`), its save included (`prepareSave`, native moves). Before 2026-12-28 it was
offered (the mover's Shield) and then failed without a payment. Tests: `test/counter-chain.test.mjs`.

## Current Tests

`test/reaction-resolver.test.mjs` covers:

- Trigger/Predicate-based candidate discovery
- unavailable reactions through spent Action Economy resources
- serializable `reaction-choice` requests
- zero-candidate windows closing without prompts
- deterministic multi-reactor ordering and decline advancement
- reaction-window stage pause/resume behavior
- normal child staged Action execution and Reaction resource commit
- generic outcome re-evaluation that can turn a preliminary hit into a miss
- explicit interrupt/cancel parent directives
- repeated-trigger loop protection
- multiplayer chooser routing and wrong-user rejection through the existing coordinator

`test/reaction-pipeline-integration.test.mjs` covers the first staged integration proof:

- action-declared and after-attack-outcome reaction windows inside the normal action pipeline
- a defensive child Action that commits a condition effect and Reaction payment before the parent
  attack re-evaluates from hit to miss
- decline and still-hit paths that continue into parent damage/payment without duplicate mutation
- a disruptive child Action that can cancel the parent through an explicit parent directive
- default multiplayer child orchestration with the defender as chooser and the active GM as
  authority
- a nested child attack roll routed by child `resolutionId` through the existing physical
  RollProvider/request-response flow
- duplicate response handling after parent/child completion without duplicate mutation

## Reactions From Content (2026-10-19)

Converted reactions carry a reaction `Trigger` on their own Action, so the engine offers them (`REACTIONS` in the
converter, by dnd5e identifier):
- **Shield, Parry:** `attack.hit` with `match: {targetTokenId: "{self}"}`, an attack on the reactor that hits. Parry also
  needs `tagsAny: ["melee"]`: an attack's hit and miss events now carry the attack's type (`melee`, `ranged`) among their
  tags. Parry's bonus (dnd5e keeps it in the activity's roll) is an effect on itself, `+N` to `defense.ac`, that ends once
  that attack is over (`endsWhen: "attacked"`). The attack is then checked again with the new AC.
- **Counterspell:** `action.declared` with `tagsAll: ["spell"]`, `notTagsAny: ["component:none"]` and
  `notSourceTokenId: "{self}"`: another creature's spell, never the reactor's own (without it, Counterspell answered
  itself), and not one with no Verbal, Somatic or Material component. What goes on with a spell already cast (`isFollowUp`, a
  repeated save, a lasting area's trigger) is declared without the `spell` tag: it is no cast to counter or absorb. A converted spell's components are tags
  (`component:verbal`, `somatic`, `material`, `costly-material`; `component:none` when it has none). A
  spell cast from an item needs none (the owner, 2026-12-06), so it is `component:none` too: a magic item's (the converter's `castSpell`; a potion's effect as well), a scroll's, one
  gear holds and one an Item's binding gives (`castFromItem`, spell-scrolls.mjs). Counterspell isn't offered against it, and Silenced and an engulf let it
  be. A feature's and a stat block's cast keep their spell's, and
  so does one an item's text gives the creature itself (`castsAsOwn`: "You gain the ability to cast Wish", the Moon card). A homebrew spell
  without them can still be countered. Its predicate is "a hostile creature it sees within 60 feet" (`toSource`, below). Its Action has `counters: true`: when its
  target (the caster) fails the save, the child sets `results.parentDirective` to `cancel-parent` (code `COUNTERED`), and
  the spell is cancelled before anything of it resolves. The coordinator's new `afterCancelled` hook then spends the
  caster's Action, Bonus Action or Reaction (2024: wasted), never its slot, and posts "Fire Bolt fails. Counterspell
  stopped it." A creature's Spellcasting that casts these (a Mage's Protective Magic) keeps the spell's Trigger.
- **A spell cancelled as it is cast, paid by its level (2026-11-16):** the same part without a save. An Action with
  `counters: true` and no `save` sets the `cancel-parent` directive at its payment stage, once paid (it wins over any
  rider). `wastes: true` ("any resources used to cast it are wasted") rides as the directive's `data`, which the reaction
  resolver keeps on the cancelled Action's warning; `afterCountered` then pays that Action's whole effective cost (its
  slot, or a monster's per-day use) instead of its economy alone, and falls back to its economy when nothing is left to
  pay with. Boon of Spell Recall does not roll for a wasted slot (Q129's default). `action.declared` carries
  `castLevel` (the slot's level, else the spell's own, 0 for a cantrip, null for no spell), `area`
  (`targeting.type === "area"`) and `targetCount` (each creature once: three darts at one creature are one). A cost or
  restore may be worked out from that event (action-definitions.md, "Costs worked out from the event"). The converter
  reads "cancel a spell", "absorb a spell" or "absorbs the magic of the spell" from the paragraph its activity's words
  are in (`spellAnswer`): "of level N or lower" (`castLevel`), "cast by a creature you can see" and "targeting only you"
  (`targetTokenId: "{self}"`, at most one creature, no area); always `wastes`, always a hostile caster (Q46, Q128). Its own
  pool scaled by amount is spent (Ioun Stones of Absorption, the Rod's 50 lifetime levels) or filled (the Staff of the
  Magi's charges, clamped at 50; its explosion is by hand) by the cast level. "The spell's energy ... is stored in" it
  adds an energy pool, empty when found (Q83), filled by the cast level; its slots given back by level (the Rod's Restore
  Slots, Q81) cost that many levels of it. A Ring of Spell Turning's "deflect the spell back" is not read (by hand).
  "Targeting only you" is known only when the caster picked targets before declaring, as for Sanctuary. A cancelled
  spell completes nothing, so its "after you cast" riders (`action.completed`) never fire, but its "when you cast" ones
  do: a countered cast reports `action.cast` tagged `countered` (Q24, rule-elements.md "Automatic triggers"), for
  these counters and Counterspell alike. A cancelled spell's
  resources are always spent (`wastes`, the Staff's absorbed spell too): only Counterspell keeps the slot. A save-gated
  counter carries `wastes` the same way, and a counter with a `check` but no save cancels only on a successful check.
- **A spell cast inside a creature's space (2026-12-06, gap read-trigger).** The converter's `spellInSpaceAnswer` reads a
  save on "any creature that casts a spell while inside the <creature>'s space" whose failure is "The spell fails" (2024
  Haunting Revenant's Haunted Zone; its affected creature may be dnd5e's lookups, read as their words) as its own free
  Action at the caster, dnd5e's Magic action and area dropped: a save-gated `counters` (`wastes` for "and is wasted"), on
  `action.declared` tagged `spell` from another creature whose space shares a grid field with it
  (`toSource.{self}.distance` at most 0), friend or foe, set to Always.

Live (two browsers, 2026-10-19):
- Player1's QA Fighter hit the Bandit Captain (22). The GM was offered Parry and used it: the attack was checked again
  against AC 17 (15 + 2), still hit, and the Captain's Reaction was spent.
- Player1's QA Caster cast Fire Bolt with an SRD Mage 20 feet away. The GM was offered Counterspell; the Caster failed
  its save (6), Fire Bolt did nothing, its Action was spent, and both clients read "Fire Bolt fails. Counterspell stopped
  it." The Mage's Reaction and a Protective Magic use were spent.

- **Uncanny Dodge:** an attack on itself hits; it gains resistance to all damage (`GrantResistance` with no types and `wholeHit: true`)
  until that attack is over, which halves the hit's total, before and apart from its own Resistances. The Damage stage reads its targets' resistances as they are then
  (`services.damageProfileOf`), not as declared, so a reaction's resistance counts.
- **Hellish Rebuke, Storm's Thunder:** a third window, `action.reaction.after-damage`, opens once an Action's damage is
  planned. Its `damage.applied` event lists the creatures that take some (Temporary Hit Points included) and the creature
  dealing it, whom the reaction targets (`match: {targetTokenId: "{self}", notSourceTokenId: "{self}"}`). The reaction
  resolves before the Action's damage is committed; a slot spell asks its caster for the slot first.

Live (two browsers, 2026-10-19):
- The Bandit Captain's Scimitar hit QA Fighter for 5; Player1 used Uncanny Dodge and the Fighter lost 2.
- The Captain's Scimitar hit QA Caster; Player1 was offered Hellish Rebuke, chose its 3rd-level slot, and the Captain
  failed its save and took 4d10 = 15 fire. Then the Scimitar's 4 damage landed.

- **Its own hit (2014 Divine Smite, 2026-10-19):** a Trigger with `match: {sourceTokenId: "{self}"}` answers its own
  creature's Action, which is otherwise never offered to its own creature. It acts on the creature that Action hit
  (`event.targets[0]`), comes after the targets' own reactions (priority 200: a Parry may turn the hit into a miss
  first), and a critical hit doubles its dice too (`damage.critical` on its child state). A Trigger is now offered only
  when its Action's own costs can be paid (a Reaction for most; a Bonus Action for the 2024 Divine Smite; none for
  Paladin's Smite's), not always a Reaction. The converter writes `ownTurn` on every own-hit offer that costs a Bonus
  Action (2026-12-27): in combat it is not offered on an Opportunity Attack's hit. Paladin's Smite costs none, so it is.
- **Only without another slot spell (Paladin's Smite):** an own-hit Trigger with `onlyWithoutOtherSlotSpell: true` is
  offered only while its creature has cast no spell with a slot this combat turn other than one tagged `smite`
  (`recordSlotSpell` keeps the turn in `flags.wildpath.slotSpellTurn`; outside combat there is no turn, so nothing
  blocks it). Its creature's other `smite` reactions (the 2024 spell) are offered beside it, as options (2026-10-20,
  the maintainer's choice). It is a cast of Divine Smite too, tagged `spell:divine-smite` (2026-12-27), so what answers
  that cast (Smite of Protection) answers it.
- **Searing, Shining and Ensnaring Strike (2026-12-27):** the converter reads a spell's activation condition "immediately
  after hitting a creature with a Melee weapon or an Unarmed Strike" or "with a weapon" (`castOnHit`) into the same own-hit
  Trigger, the second for a ranged weapon's hit too and not an Unarmed Strike's. The slot, the Bonus Action, the save,
  the effects and their Concentration are the spell's own; a critical hit doubles its damage on the hit, not its later turn
  damage. They carry no `smite` tag, so Paladin's Smite's free cast is not theirs, and casting one with a slot takes the
  2014 smite away for that turn. A magic item that casts one is offered the same way (Necklace of Prayer Beads).

Live (two browsers, 2026-10-19, in combat): QA Caster with Paladin's Smite hit the Bandit Captain and was offered only
Paladin's Smite; Player1 spent its free cast for 2d8 = 13, no slot and no Bonus Action. It then cast Cure Wounds with a
3rd-level slot; its next hit offered the 2024 Divine Smite, which took the Bonus Action and the slot for 4d8 = 14.

Live (two browsers, 2026-10-19): Player1's QA Caster hit the Bandit Captain with a Dagger (15 against AC 15). The GM was
offered Parry first and declined; then Player1 was offered Divine Smite, chose a 3rd-level slot, and the Captain took
4d8 = 20 radiant and the Dagger's 2. The slot was spent; the Reaction was not.

- **The used Item (2026-11-14):** an attack event's `data.action` carries `identifier`, the used Item's
  `flags.wildpath.source.identifier` (`actionRef`, kept on the staged state's action, and on an attack made as a
  reaction from its Action Item's flags), so a hit Trigger can answer one Item's hits:
  `triggerPredicate: {oneOf: {path: "event.data.action.identifier", values: [...]}}` (Rend Mind).
- **Its condition (2026-12-25):** `data.triggerPredicate`, else `eventPredicate`, else `predicate` (the key an automation Trigger
  uses). It is judged on the event; a part only its creature can answer (`hasCondition`, `missingCondition`, `wearing`,
  `hasFeature`, `bloodied`, a pool) is judged on that creature as the reaction is gathered (`bindOwn`).
- **Who is asked at all (wave F):** a reaction's Action is offered only while its own `requires` holds (the provider
  reads it for every reaction, as the action bar does; an Item answering with another Action, `reaction.actionId`,
  needs its own too). The common Opportunity Attack and a `commonAction: "opportunity"` Trigger (Retaliation) take the
  first melee weapon Action whose `requires` holds, else the Unarmed Strike (a Martial Arts strike while armored is passed over).
  A creature the same Action's planned damage leaves at 0 Hit Points pays, in the windows after that damage
  (after-damage, damage reduced, before a push: `actionReactionDiscoveryOptions` in the action pipeline), as its
  Incapacitated will once committed: no Action, Bonus Action or Reaction, so a reaction costing one is not offered and a
  free Trigger of its own still is. One a rule keeps up (Relentless Endurance) has its kept Hit Points in its plan and
  is asked. Before, both were offered.
- **Once a turn (Stunning Strike, 2026-10-19):** a Trigger with `once: "turn"` is not offered again in the same combat
  turn once used. The provider passes its record key and the turn on the trigger's `payload.once`; the reaction's child
  state carries it as `metadata.once`, and the child's payment writes `flags.wildpath.onceUsed.<key>` on its creature (as
  a once-a-turn ExtraDamage does). Outside combat it is never used up.
- **Stunning Strike:** dnd5e leaves it passive; the converter makes it an own-hit reaction (`OWN_HIT`): 1 Focus Point, a
  Constitution save, and on a failure Stunned with `duration: {value: 1, units: "rounds", expiry: "sourceTurnStart"}`.
  The effect's V14 duration is `turnStart` started on the monk's Combatant, and V14 deletes it once it
  expires, at the start of the monk's next turn. On a success, its Speed is halved (a `speed.multiplier` of 0.5) and the
  next attack roll against it has Advantage (an effect ending when it is attacked), both until then. shortcut: any melee
  hit counts (not only a Monk weapon or an Unarmed Strike).

Live (two browsers, 2026-10-19, in combat): QA Caster as a level-2 monk hit the Bandit Captain and used Stunning Strike
(1 Focus Point); the Captain failed (2) and was Stunned through its own turn, which ended at the start of QA Caster's
next turn. A second hit in the same turn was not offered it, and with no Focus Points left it was not offered at all.

- **A rider on the Action it answers (2026-10-19).** A reaction's definition may carry `rider`; once the reaction is
  paid for, its `parentDirective` is `{type: "augment", data: rider}`, and the parent's re-evaluation turns it into an
  input patch (`riderPatch`, at any window):
  - `forgoDamage: true` (2026-12-30): the hit deals no damage and rolls none ("instead of dealing damage": an Energy Bow's
    Arrow of Restraint, offered on `attack.hit`); its save and effects follow.
  - `forgoDice: {ruleId, dice}`: that many dice of the planned extra damage from that rule (`metadata.ruleId`:
    "sneak-attack") go unrolled; a component with none left rolls nothing. It is applied once, to the planned component;
    later planning keeps a component's planned dice.
  - `damage`: more components, planned the same way (a table of dice by level is its row), of the Action's damage type
    unless named.
  - `forgoRollMode`: every source of that mode leaves its attack roll, each hit's own too (Brutal Strike: "advantage",
    2026-11-20, Q51 and Q112); another source's Disadvantage stays (a Warding Flare's). An item converted before says
    `rollMode: "normal"`, read as `forgoRollMode: "advantage"`; an item written with another `rollMode` keeps its old
    meaning, that mode replacing every source. The roll-mode parts apply in turn (old `rollMode`, `forgoRollMode`,
    `addRollMode`), so one rider can combine them. `tags`: on its later events; `push`: the creatures it
    hits are pushed (forced movement reads `input.riderPush`).
  - `rerollDamage: {count, damageTypes?}` (2026-12-24): that many of the Action's lowest damage dice below their average
    are rolled again (only those of `damageTypes`, when given), joining `damage.rerollDice`, which Empowered Spell's
    reroll reads. It answers `attack.hit` (before the damage is rolled) or `damage.applied` in its `before` phase (rolled,
    not dealt); after that phase there is nothing left to reroll, so a `damage.applied` Trigger whose Action has this
    rider is always offered in the `before` phase, whatever its `match.phase` says. `count` is a whole number, a value expression of the
    reacting creature, or the `{{token}}` of a choice with a `bindChoice` effect, which now binds `rider` too: with the
    Builder's choice of charges, `"{{charges}}"` is as many dice as charges spent. A total typed in shows no single die,
    so whoever typed it is asked what each die shows (`rolledDamageDice`: a `shares` choice, asked again until the faces
    add up to the total) unless only one answer is possible or none can be below average; this holds for Empowered Spell
    and Piercer's reroll too. As with those, charges spent when no die is below its average reroll nothing.
  - `healing` (wave E B8, additive): healing entries in the Action healing contract (action-definitions.md, "Healing for
    its user"), each `appliesTo: "source"`: they heal the user of the Action the rider rides, never its targets, and are
    earned as that Action's own `appliesTo` entries are (on an attack, by a hit; `saveOutcomePolicy` by its targets'
    saves). An entry is a fixed or rolled amount, or a share of the damage that Action dealt (`amount: {damage: [types]}` or
    `"all"`, with an optional `expression` over `amount`). Sword of Life Stealing: `rider: {healing: [{id: "drain",
    appliesTo: "source", amount: {damage: ["necrotic"]}, healingType: "temporary"}]}` on its natural-20 hit rider. Other
    uses: a homebrew Leeching Dagger (half the damage dealt, `expression: floor(amount / 2)`), an ally's "when you hit,
    you gain 1d6 Temporary Hit Points" boon. `riderPatch` plans them as own-healing components (ids
    `rider:<child id>:healing:<n>`) into the carried `input.riderOwnHealing`, and `preparedResolverInput` appends them
    after the definition's own `ownHealing` at every rebuild, each as rolled (as rider damage rides
    `damage.extraComponents`); without that carried key a later stage's rebuild would drop them. Validation refuses an
    entry without `appliesTo: "source"`. shortcut: no pick (`appliesTo.from`), since an Action asks one healing pick and
    its own entry may ask it; and "source" is the ridden Action's user, so a rider on another creature's attack heals
    that attacker, not the reactor (whose snapshot the parent does not hold); upgrade either when a feature needs it.
  - Attack-outcome events now carry `extra:<ruleId>` for its planned extra damage and the rider's tags; the declared
    event's data carries `attackRollMode`, `attackDisadvantaged` (any source of Disadvantage, though Advantage outweighs
    it) and `attackAbility`.
- **`whileStatus`** (Trigger data): offered only while its creature has that status (Brutal Strike: "reckless").
- **`whileFeature`** (Trigger data): offered only while its creature has an active Item with that source identifier
  (`flags.wildpath.source.identifier`, as the `hasFeature` predicate reads it), or any one of a list of them (wave E B7,
  2026-11-23: `whileFeature: ["belt-of-giant-strength", "gauntlets-of-ogre-power"]`, Hammer of Thunderbolts' Giants'
  Bane). An Item that needs attunement counts only when attuned (`system.attunement !== "required"`), as its own rules
  do and as `hasFeature` reads it too; an Action an Item brought (`grantedBy`) counts only while that Item does
  (2026-12-24). Another use: a homebrew ring's reaction that works only while its wearer also wears its matching amulet.
- **`targetHealth`** (reaction context, wave E B7): `{value, max, temp}` of the event's first creature
  (`system.resources.health`, `temp` 0 when it has none), as it stands when the predicate is read, so on `attack.hit`
  before the hit's damage (Nine Lives Stealer's "fewer than 100 Hit Points": `{atMost: {path: "targetHealth.value", value:
  99}}`). Null with no creature or none with Hit Points, so a number check on it fails. Another use: a homebrew
  finishing blow offered only on a creature at 10 Hit Points or fewer. After the damage, the interrupt
  `damage.applied` event's `health` (`{from, to, max}`) is the reading instead.
- **`sourceTurn`** (in a reaction's predicate, 2026-12-29): whether it is the turn of the event's source, in the started
  combat it is in; null outside one, so `{equals: {path: "sourceTurn", value: false}}` is an attack out of turn.
- **`ownTurn`** (Trigger data, 2026-11-14): offered only on its creature's own turn in a started combat (the combat's
  current Combatant is its Token), any time outside combat. The converter sets it from "on each of your turns" (Divine
  Fury, Psionic Strike), so such a rider is not offered on an Opportunity Attack's hit on another creature's turn.
- **Reckless Attack** is a free Action; its effect (slug `reckless`) gives Advantage on `attack.might` rolls and on
  attacks against it, until its next turn. Live: QA Caster's Strength attacks had Advantage, its Agility ones did not,
  and the Bandit Captain's attacks against it had Advantage.
  - **Before its first attack roll on its turn (2026-10-20).** Its `requires` is `not attackedThisTurn`.
    `recordAttackTurn` sets `flags.wildpath.attackTurn` to the combat turn after any attack roll. The authority and the
    action bar both read it through `requiresContext` (`helpers/combat.mjs`). Live: QA Caster's Reckless Attack greyed
    ("can't be used now") after its Dagger attack.
  - **After a Magic action (2026-10-31).** `recordMagicTurn` sets `flags.wildpath.magicTurn` when a spell is cast with
    the Action (not a Bonus Action, nor a Quickened one), read as `magicActionThisTurn`. Boon of Dimensional Travel's
    Blink Steps (a 30-foot teleport, once a turn) requires it or `attackedThisTurn`; "immediately after" is not enforced.
    Its Epic Boon feature grants the Action (`flags.wildpath.grants`), as a feat is taken alone.

- **Cunning Strike (2026-10-19):** three own-hit reactions (Poison, Trip, Withdraw) matching `extra:sneak-attack` (the
  hit's planned Sneak Attack), each with `rider: {forgoDice: {ruleId: "sneak-attack", dice: 1}}`, once a turn between them
  (`onceKey: "cunning-strike"`). Poison and Trip are saves on the creature hit; Withdraw is a self effect (Disengaged, and
  half its Speed more this turn). Live: QA Caster as a level-5 rogue hit the Bandit Captain with a Dagger; it chose Trip,
  the Captain saved (15), and its damage rolled 1d4 and 2d6, not 3d6.

- **Brutal Strike (2026-10-19):** its feature brings three Actions. Brutal Strike answers its barbarian's own declared
  attack (`action.declared`, `whileStatus: "reckless"`, a predicate requiring `attackRollMode` "advantage",
  `attackDisadvantaged` false and `attackAbility` "might"), once a turn; its rider forgoes every Advantage source, adds 1d10 (2d10 from level 17) of
  the weapon's type, and tags it `brutal-strike`. Forceful Blow (a rider push of 15 ft, and a Disengaged half-Speed self
  effect) and Hamstring Blow (-15 ft Speed on the target until the barbarian's next turn) answer that tagged hit, once a
  turn between them. Live: QA Caster as a level-9 barbarian used Reckless Attack, then Brutal Strike on a Longsword
  attack: it rolled 1d20 + 5 (no Advantage), hit, dealt 1d8 + 1d10, and Forceful Blow pushed the Bandit Captain 15 ft;
  QA Caster was Disengaged with 15 ft more movement.

- **Several options in one window (2026-10-19).** A once-a-turn Trigger's `uses` (a number, or a ValueExpression such as
  a table by class level; default 1) is how many options sharing its `onceKey` its creature may take in one reaction
  window. Once one resolves, the window offers that reactor's remaining siblings again (`siblingReoffer`), until `uses`
  are spent. Improved Cunning Strike: `uses` 2 from rogue level 11; Improved Brutal Strike: 2 blows from barbarian
  level 17. A Trigger with an `onceKey` and no `once` shares that key within the window only: its options may be taken
  one after another up to `uses`, and nothing is recorded for the turn (2026-11-20, Q53: Rend Mind's free use and its
  Psionic Energy use on one hit, `uses` 2, each paid its own way). Automatic ones (`policy: "always"`) sharing a key obey it
  too: of two rules that exclude each other, only the first whose predicate holds runs. An own-hit reaction without damage (Trip) resolves on a
  critical hit too: only a reaction with its own damage rolls it as critical. Live: QA Caster as a level-11 rogue critically hit the Paralyzed Bandit Captain with a
  Dagger, chose Trip (it fell Prone), was offered the rest again, chose Withdraw, and Sneak Attack rolled 8d6, not 12d6.
- **Improved Brutal Strike (2026-10-19):** two more blows answering a Brutal Strike's hit, on the creature hit until the
  barbarian's next turn. Staggering Blow: Disadvantage on its next saving throw (`endsWhen: "saves"`, ended after an
  Action's save by `endEffectsWhenSaved`) and the `no-opportunity-attacks` status, under which the provider offers it
  no movement reaction or Opportunity Attack. Sundering Blow: a Modifier on `attacked` of +5 whose predicate excludes
  attacks tagged `from:sundered` (the barbarian's own), added to attacks against it through `foundryAttackBonuses`, and
  ended by the next other creature's attack (`endsWhen: "attackedByOther"`). shortcuts: a save outside an Action does not
  end Staggering Blow; Sundering Blows of two barbarians stack.

- **Repelling Blast (2026-10-20):** an own-hit offer marked `spell` drops the `notTagsAny: ["spell"]` of its match, so it
  answers a spell's hit. It answers any cantrip (`tagsAll: ["cantrip"]`, the cantrip house rule), and its rider pushes
  the creature hit 10 ft (`rider.push`, as Forceful Blow's), offered and pushing only one Large or smaller. Live: QA Caster's Eldritch Blast hit the Bandit Captain for 1d10 + 3 (Agonizing Blast), and
  Repelling Blast pushed it 10 ft away.
- **Weapon hit extras (2026-10-20):** an attack's hit event also carries its statistic (`weapon` or `spell`). An own-hit
  offer can answer any weapon's hit (`tagsAll: ["weapon"]`), melee or ranged, once a turn by its `onceKey`:
  - Divine Strike: one offer with a Necrotic or Radiant choice (its two dnd5e activities merged, Q116's default);
  - Primal Strike: one offer with a damage type choice;
  - Lifedrinker: one offer with a damage type choice.

  Each deals its own damage to the creature hit, doubled on a critical hit. shortcuts: Lifedrinker answers any
  weapon, not only its pact weapon, and its Hit Die heal is by hand; an Unarmed Strike counts as a weapon. Live: QA
  Caster as a level-7 cleric hit the Bandit Captain with a Dagger (3). Both Divine Strikes were offered, and Radiant
  dealt 1d8 (7).
- **More own-hit offers (2026-10-20):**
  - **Devious Strikes** (rogue 14): Daze, Knock Out and Obscure are Cunning Strike options (`extra:sneak-attack`, the
    `cunning-strike` once-key and uses) giving up 2, 6 and 3 Sneak Attack dice. Daze and Obscure last until the end of
    the target's next turn; only Knock Out (Unconscious, 1 minute) repeats its save.
    - **Daze (2026-10-20):** three `ResourceCap`s with the new predicate `atLeast` on what its creature has spent. Once
      it moves, takes an action or a Bonus Action, the other two are capped at 0. Turn recovery now also zeroes
      `spent`, so a refill doesn't depend on last turn's caps.
    - **Knock Out (2026-10-20):** its Unconscious has `metadata.endsWhen: "damaged"` and remembers the resolutions
      that applied it (`resolutionIds`). `endEffectsWhenDamaged` ends it when its creature takes damage, except from
      that hit.
    - Live: Dazed QA Ally moved 10 ft and had no Action or Bonus Action left; its next turn was full again. Knocked out,
      it stayed down through a miss and woke (still Prone) when the Bandit Captain's Scimitar hit it for 13.
  - **Eldritch Smite**: a weapon hit, once a turn; its required choice spends a Pact Magic slot and deals
    (1 + the slot's level)d8 Force; a second choice knocks the creature Prone or leaves it standing, and Prone lands
    only on one Huge or smaller (`maxSize`). It is offered only while a Pact Magic slot is left. shortcut: any weapon,
    not only its pact weapon.
  - **Hurl Through Hell** (Fiend Patron 14): any attack hit, once a turn, from its pool: a Charisma save; on a failure
    8d10 Psychic and Incapacitated until the end of the warlock's next turn. Its Regain Use is an Action spending a
    Pact Magic slot (classes-and-spellcasting.md, "Trading one pool for another"). shortcut: a Fiend's immunity to the
    damage is by hand.
  - **Giant Ancestry** (Goliath): Fire's Burn (+1d10 Fire), Frost's Chill (+1d6 Cold, Speed -10 until the start of the
    goliath's next turn) and Hill's Tumble (Prone, offered only against a creature Large or smaller) answer any attack
    hit, each paid from its pool.

  Live (two browsers, 14.369): as a Rogue 14, QA Caster's Dagger hits offered Daze; its Sneak Attack rolled 5d6 (7d6
  less 2) and a failed save left the Bandit Captain Dazed. As a Warlock 5, Eldritch Smite spent a pact slot for 4d8
  Force (8d8 on a critical hit) and knocked the Captain Prone; Fire's Burn added 1d10 Fire and spent a use.
- **Sanctuary (2026-10-23):** its "Warded" effect carries a reaction Trigger on `action.declared` against its creature,
  for an attack roll or a damaging spell (`event.data.harmsTarget`). Its Action is the attacker's Wisdom save at the
  DC of the creature that gave the effect: `save.dc.fromSource` is worked out with that creature's numbers as the effect
  lands (since 2026-12-27, `withSourceDC`; before, when the reaction was offered). `policy: "always"` makes it no choice, and `counters` makes a failure
  lose the attack ("Scimitar fails. Sanctuary stopped it."). The ward ends when its creature attacks. shortcut:
  choosing a new target is losing the attack, and casting a spell or dealing damage don't end it. Live (14.369): QA
  Ally warded by QA Wizard (DC 12); the Bandit Captain saved and hit, and with an unreachable DC failed and lost it.
- **What hitting a creature costs the attacker (2026-10-22):** a stat block's "a creature that hits it with a melee
  attack takes 4 (1d8) Acid damage" (a Black Pudding's Corrosive Form, an Azer's Heated Body) is an Action with no cost
  and a reaction Trigger on `attack.hit` against its own creature (`tagsAny: ["melee"]`), set to Always: whenever such
  an attack hits, its damage lands on the attacker, even when the hit itself does nothing (the pudding is immune to
  Slashing). shortcut: "while within 5 feet" is not measured, and touching it is the GM's. Live (14.369): each
  Longsword hit on a Black Pudding cost the attacking Token 4 Acid.
- **What hitting the creature an effect is on costs the attacker (2026-11-07):** the same Trigger and Action, carried by a
  spell's effect for as long as it lasts (rule-elements.md, *Reactions an effect carries*): Fire Shield's Warm and Chill
  Shield (2d8 Fire or Cold on a melee hit from within 5 feet), Holy Aura's Holy Protection (a Fiend or Undead hitting
  saves or is Blinded). Not yet checked in live Foundry.
- **A stat block attack's save (2026-10-24):** a 2024 attack whose hit "is subjected to the following effect" or "must
  make the following saving throw" (a Ghoul's Claw, a Cockatrice's Petrifying Bite) keeps that save in an activity with
  no activation. It is an Action with no cost and a reaction Trigger on `attack.hit` by its own creature, matching the
  tag `hit:<item>` its attack's Action carries, set to Always: each hit with that attack rolls the save. A save with a
  condition of its own or with no ability stays passive; an Otyugh's after a Long Rest is a `rest.completed` Trigger
  beside the Poisoned its hit gives (wave E C6a). A clause on whom it is
  on ("a creature that isn't an Undead or elf", `riddenTypes`) is the Trigger's predicate on `targetType` and, for a word
  that is no creature type, `targetSpecies.<word>`. shortcut: a Homunculus's two outcomes are still an effect choice.
- **Superior Hunter's Defense (2026-12-27, `resistsDamageTaken`).** "Resistance to that damage and any other damage of the
  same type until the end of the current turn": one Trigger per damage type on `damage.applied`'s `before` phase, each
  carrying its own Action (the Reaction, that type's `GrantResistance` for `{value: 0, units: "turns", expiry: "turnEnd"}`).
  - It is offered only for a type its creature is about to take (`atLeast` on
    `event.data.relations.{self}.damageByType.<type>`), so two types are two options and a static tag is none.
  - Durability reads resistances after that window, so the grant halves the triggering damage: no reduction beside it.
  - A Trigger's carried Action without a `policy` of its own follows its Item's setting.
- **Retaliation, Stone's Endurance, Countercharm (2026-10-20):**
  - **Retaliation** (barbarian): `damage.applied` on itself from another creature. Its Trigger names a common Action
    (`commonAction: "opportunity"`), so the provider reacts with its creature's first melee attack or Unarmed Strike at
    the damage source, for its Reaction, offered under the Item's name ("Retaliation (Dagger)") and at the Item's own
    setting, only when the damager is within 5 ft (`atMost` on `event.data.relations.{self}.distance`).
  - **Stone's Endurance** (Goliath): "when you take damage", from anything. It answers `damage.applied` in its
    `before` phase on itself (the before-damage window below). Its rider `reduceDamage: {dice, bonus}` (1d12 + its
    Fortitude modifier) is one roll when it is paid (`riderRoll`, as Cutting Words' die; the card shows its total, the modifier included), and that much comes off the
    damage its own creature takes (`durability.reductionsByTarget`, by its Token), no one else's.
    `reduceDamage.types: ["fire"]` takes it off the damage of those types only, no more than there is of them, and
    `reduceDamage: {all: true}` takes all of it (with `types`, all of those types) without a roll, of one hit of the Action it answers, or with `every: true` of
    each (2026-12-28: every dart of a Magic Missile, for Shield). `all` beside `dice` or
    `bonus`, a `types` that is no list of damage types, or one with neither `dice` nor `all` is refused
    (`rider.reduceDamage.<key>`). Without either field it takes from the whole hit, as before. `dice` may also be an
    amount without dice, rounded down (`afterResistance: true`: off what is left after Resistance and Vulnerability, not before): half its fire is a `divide` of `event.data.damageByType.fire` by 2 with `types: ["fire"]`.
  - **Countercharm** (bard): a test offer with a `range` (30 ft), the conditions it answers (`against`: Charmed,
    Frightened), its `pool` (its Reaction) and a `rollMode` (Advantage). When a creature fails a save against an effect
    giving one of them, it or an ally within range that has it may reroll that save (`withAllyTestOffers`): the reroll
    has Advantage, and the ally pays. Who decides (owner's decision, 2026-10-30): the ally's controller for the ally's
    options (`option.authority`, from `controllerAuthority`: its active players and the active GM, else the GM), and
    the saver's controller for the saver's own. `inspirationReroll` asks each decider in turn, the saver first, and
    stops at the first option taken (`offerDeciders`). That Advantage is one more source: it cancels one
    source of Disadvantage on the save, source for source (the runtime keeps each target's sources,
    `save.rollModeSourcesByTarget`). 2024 Countercharm has no sight clause.
    A GM creature's save (2026-10-31): the players' monster offer (their Heroic Inspiration on its roll, offered
    whatever it rolls) no longer hides an ally's Countercharm. The ally's options join it marked `failedOnly`, so they
    are asked only after a failure, and in their own words (`offerLabel`: "QA Ally's save failed.").
    The creature's own options (its Indomitable, its own Countercharm) stay off a monster offer, as before. Live: the
    Bandit Captain frightened QA Ally (GM's); the GM kept the roll, then Player1 was asked about QA Wizard's
    Countercharm, took it, and rerolled 2d20kh. Before this, a player's Inspiration point silently removed the offer.
  - **Indomitable**'s converted Action, which spent a use and did nothing, is gone: the feature keeps the pool the
    engine's reroll pays from (`OFFERED_BY_ENGINE`).

  Live (two browsers, 14.369): the Bandit Captain's Scimitar hit QA Caster for 9; Stone's Endurance took 5 off it. Its
  next hit offered "Retaliation (Dagger)", which attacked the Captain for QA Caster's Reaction. A Wits save against a
  charm failed on a 10; Player1 took "QA Ally's Countercharm", rerolled 2d20kh (20), and saved, with QA Ally's Reaction
  spent.
- **Offered only when it can be paid, and only where it applies (2026-10-20):**
  - **Required choices.** An offer is made only when its Action's costs and every required resource choice can be
    paid (`collectReactionWindows` → `unpaidRequiredChoice`). This covers Eldritch Smite's Pact Magic slot and the slot
    of Shield, Hellish Rebuke, Counterspell and both Divine Smites. The action bar greys such an Action the same way and
    says what ran out ("no 1st-level slot, Pact Magic slots, ...").
  - **Size and distance on events.** `attack.hit`/`attack.miss` and `damage.applied` events carry each target's size
    and distance from the source (`data.relations.<tokenId>: {size, distance}`) and the first target's size
    (`data.targetSize`), so a Trigger's `triggerPredicate` can read them.
  - **Hit offers by size.** Hill's Tumble, Cunning Strike's Trip and Repelling Blast are offered only against a
    creature Large or smaller.
  - **Effects by size.** An Action's effect may name a `maxSize`: a bigger creature is skipped (Eldritch Smite's Prone,
    Huge or smaller; Trip's, Large or smaller), as a push's `maxSize` is. (2026-10-20: the definition's `maxSize` now
    reaches the resolver; before, only a request built by hand carried it.)

  Live (two browsers, 14.369):
  - As a Warlock 5 with no pact slot left, QA Caster's Dagger hit offered Hill's Tumble alone; with one, Eldritch Smite
    too, asking for the slot and whether to knock the creature Prone.
  - Against an SRD Hill Giant (Huge), Hill's Tumble was not offered, and Eldritch Smite was.
  - The giant's Tree Club from 10 ft offered no Retaliation; from 5 ft it did, and the Dagger struck back.
  - With no slots, Hex was greyed with "no 1st-level slot, Pact Magic slots, ..."; one pact slot enabled it.
- **Before damage (2026-10-20).** Every damaging Action has a reaction window after its damage is rolled and before it
  is planned (`action.reaction.before-damage`, timing `before-damage`): a `damage.applied` event in its `before` phase,
  its targets the creatures it will damage (an attack, a save, an area, a fall, a condition's damage at turn start), with
  their sizes and distances. Hellish Rebuke and Retaliation keep answering the `interrupt` phase, after damage. A
  creature's own Action that damages itself (a fall, its Bleeding) offers its own reactions on itself.
  - **What the damage will do (2026-12-29).** The event also tells, for its first creature (`event.data.<fact>`) and for each
    in its relation (`event.data.relations.{self}.<fact>`): `healthComing` (`{from, to, max}`, after its Resistances and what
    earlier reactions changed), `wouldDrop` (it would fall to 0 Hit Points, and nothing sure to keep it up does; a save
    against dropping counts as a drop, not yet rolled) and `saveSuccess` when it saved against the Action. They are planned
    and written nowhere (`comingOutcomes`). A creature about to drop still has its Reaction here; after the damage it has
    not (`actionReactionDiscoveryOptions`).
  - **`rider.leaveAt`**: Hit Points from 1, a number or a value expression of the reacting creature. Damage that would drop
    the reactor (with `protects: "target"` the first creature damaged) leaves it at that many, massive damage too, before
    any rule of its own is spent (`durability.leftAtByTarget`, `zeroHpOutcomes`). Homebrew: an oath that holds an ally up.

  Live (two browsers, 14.369): the Bandit Captain with Stone's Endurance saved against Player1's Hellish Rebuke (10,
  halved) and took 4; fell 20 ft for 7 and took 1; and at the start of its turn absorbed all of its Bleeding.
- **Before a push (2026-10-31).** An Action that pushes or pulls (`push`, or a reaction's `riderPush`: Forceful Blow) has
  a reaction window after its damage and before the active GM moves its Tokens (`action.reaction.before-push`, timing
  `before-push`): a `push.applied` event in its `before` phase, tagged `push` or `pull`, with its `distance`. Its targets
  are the creatures the push will move, by the same rule as the forced-movement adapter (`helpers/forced-movement.mts`):
  its failed saves or hits, not its source, none above its `maxSize`. Not named `movement.*`, which Action reaction
  services drop.
  - **Dwarven Plate** (SRD): its rider `reducePush: 10` takes 10 feet off the push on its own creature
    (`input.pushReduction`, feet by Token id). It may be a value expression of the reactor. shortcut: always the full 10
    feet, and "along the ground" isn't checked.
  - A magic item's reaction is offered only while its item is equipped and, when it needs attunement, attuned (as using
    it is), so an unattuned Cube of Force or Helm of Brilliance no longer offers its reaction.
- **After a reduction (wave E B10).** Once an Action's damage is planned, after the after-damage window, a fourth
  damage window opens when a reaction's reduction (`rider.reduceDamage`) took some of it off a creature
  (`action.reaction.after-damage-reduced`, timing `after-damage-reduced`): a `damage.reduced` event in its `interrupt`
  phase. Its targets are the creatures reduced, its source the creature dealing the damage, its tags the damage events'
  (`attackEventTags`: kind, `hit`, `critical`, `weapon:<id>`, ...) and the reduced damage's `damage:<type>`, those types
  also as `data.damageTypes` in component order. `data.reducers` is keyed by each reducer's Token id: `{target, to, amount, actionId}`, the creature it reduced, the
  damage that creature still takes from it (Hit Points plus Temporary Hit Points lost, after any Resistance that
  follows: 2024 order, so Temporary Hit Points absorbing the rest never make it 0) and the reducing Action's id. A
  Trigger reads its own as `event.data.reducers.{self}`; `atMost` on a missing path fails, so a creature that reduced
  nothing is never offered. `amount` is what its reaction took off, over every hit, never more than there was to take: its
  Action reads it as a value (`{type: "context", path: "event.data.reducers.{self}.amount"}`: "deal the damage reduced to
  the attacker"). The window does not open when no reaction reduced anything (an Immunity leaves a reduction
  nothing to take), and a creature brought to 0 is still not one of `damage.applied`'s targets (Hellish Rebuke is not
  offered to it). The reduction entry carries `by` and `actionId` in memory only (`riderDurability`); planning ignores
  them.
  - **Deflect Attacks' Redirect** (the shape the converter writes, wave E C5, from the wording: Deflect Attacks, Deflect
    Energy, a Stone Giant's Deflect Missile; content-packs.md): a Trigger on `damage.reduced`,
    `match: {phase: "interrupt", tagsAll: ["melee"]}` (another for `ranged` with its own range),
    `triggerPredicate: {all: [{atMost: {path: "event.data.reducers.{self}.to", value: 0}}, {equals: {path:
    "event.data.reducers.{self}.actionId", value: "<its Reduce's Action id>"}}]}`, its inline Action paying the Focus
    Point and picking a creature (`targetChoice`). No `targetTokenId`: `reducers.{self}` binds the reactor, so an
    Interception-style reducer (`protects: "target"`) reads its own entry too.
  - **`damageTypeFrom: "event"`** on an Action's own damage component: its type is the first of `data.damageTypes`, the
    types the event its reaction answers dealt (`damage.reduced`, either `damage.applied` phase of an Action; the after
    phase has them in data only, its tags unchanged), else its own `damageType`. Never the event's tags, which list the
    Action's static ones first (a converted Chromatic Orb's `damage:acid` cast as fire). Worked out
    in `preparedResolverInput` at every rebuild so resistances, the card and hooks see it. Validation refuses another
    value, or the key on `repeatDamage`. shortcut: the first type only when the event dealt several (Q153 default).
    Another use: a homebrew Elemental Rebuke, Hellish Rebuke's shape on `damage.applied` `interrupt`, striking back with
    the type it was dealt (`damageType` its fallback for untyped damage); a Mirror Shield whose Redirect returns radiant as
    radiant.
  - Homebrew on the same part: a Thorned Ward dealing 1d4 piercing to the attacker on any reduction it makes (its
    predicate reads only `reducers.{self}.actionId`); a Bulwark Guardian gaining Temporary Hit Points when an ally's
    damage it reduced reaches 0.
  - Limits: a passive reduction (Heavy Armor Master, a profile's) emits no `damage.reduced`; the reduction prompt does
    not preview whether it will reach 0; a picked creature's save preparation in a reaction child is B11's.
- **Damage for another creature (2026-10-20).** These use the before-damage window.
  - **The event.** Its `damage.applied` event carries `hit` when an attack roll hit, and `damage:<type>` for each type it
    deals. Both `damage.applied` phases (before and after the damage) carry the attack's type and statistic (`melee`,
    `ranged`, `weapon`, `spell`), as `attack.hit` does, through the one `attackKindTags` helper (2026-11-14): a converted
    weapon's Action tags name neither, so Arrow-Catching Shield's `tagsAll: ["hit", "ranged"]` and Gloves of Missile
    Snaring's `["hit", "ranged", "weapon"]` had never matched one. `action.declared` still carries only the Action's tags
    (an innate spell attack is not a spell to Counterspell).
  - **Attack facts on every attack event (wave E B5).** `attack.hit`, `attack.miss` and both `damage.applied` phases
    take their attack tags from one helper, `attackEventTags` (pipeline), so a rider keyed on a fact reads it the same on
    each: the attack's kind (`attackKindTags`), `hit` (any hit), `critical` (any hit a Critical Hit), `extra:<rule id>`
    for each extra damage rule riding the Action (one gated on the d20, `natural`, only when a hit showed it), the
    tags a rider added (`riderTags`: `brutal-strike`), its weapon (`weapon:<id>`), the piece of ammunition it fires
    (`weapon:<piece id>`, `input.attack.ammunitionId`: inventory.md "Magic ammunition") and `enchanted:<key>` for each
    working binding on them (wave E B6: `input.attack.weaponId` and `input.attack.enchantments`, which the authority's
    `actionCombatStatistics` gives a declared attack and a reaction's alike; rule-elements.md), and `item:<id>` for each
    Item the attack is with, a weapon or not (2026-12-27: its own, what brought it, its other forms and its ammunition;
    `input.attack.itemIds`; on events only, as rolls read `weapon:<id>` as a real weapon), so a binding's rider
    answers "a hit with this weapon" whether or not it adds extra damage (`{tagsAll: ["hit", "weapon:{{host}}"]}`; not
    `enchanted:<key>`, which every binding sharing the key answers). The hit and miss events add their
    outcome, and the `before` phase its `damage:<type>` tags. Before, the after-damage (`interrupt`) phase carried only the kind, the `before` phase no
    `extra:` or rider tags, and `attack.hit` no `critical`; a `notTagsAny` there could newly fail, and no shipped Trigger
    on those events has one naming these tags.
  - **Hit Points after the damage.** The `interrupt` phase gives each damaged creature's Hit Points across this damage,
    `{from, to, max}` (its first damage plan's `from` and its last plan's `to`, as a second hit on it builds on the
    first), in its relation, `data.relations.<tokenId>.health`, and the first creature's (`event.targets[0]`) also as
    `data.health`, as `targetSize` is. A creature's own Reaction reads its own (`event.data.relations.{self}.health.to`:
    a homebrew "when damage leaves you at 10 Hit Points or fewer"), whichever creature of an area it is; a slaying rider
    on a one-target attack reads the top one (`{atMost: {path: "event.data.health.to", value: 25}}`: Mace of Smiting's
    "25 Hit Points or fewer after taking this damage"; a homebrew Executioner's Axe on `tagsAll: ["critical"]` and 30).
    The `before` phase has none, nothing being planned yet.
  - **Paths an attack event already carries** (no new keys): `event.data.attackResults.0.roll.die` is the first
    result's kept d20 (a natural 20: Nine Lives Stealer, Vorpal Sword), `event.data.attackResults.0.outcome` its outcome
    (`"criticalHit"`), and `event.data.attackResolution.hits.length` / `.misses.length` count the Action's hits and misses
    (a homebrew Flurry Finisher: three hits and no miss).
  - **Where the creature stands.** Reactions also see `toTarget`: each creature's relation to the first creature
    damaged, that creature itself included as `self`.
  - **Rider fields.**
    - `protects: "target"` keys a reduction to that creature instead of the reactor.
    - `absorbFromPool: {pool}` (2026-12-06, gap leftover ward-pool-reaction) sends the damage to its reactor's own
      `pool` (a stored pool), with `protects: "target"` the damage the creature it protects takes: an absorption, after
      Resistance and Vulnerability and before Temporary Hit Points (as `DamageAbsorption`, rule-elements.md), of up to
      what the pool holds, the rest reaching that creature. The child finds its reactor as a damage target at payment
      (`redirectChoice` with `to: "self"`, its `payer`), and the durability resolver spends the pool on the reactor by
      what it took (`absorptionsByTarget`, the absorption's `metadata.payer`), in the Action's transaction, so it never
      goes below 0; its reactor not found then (gone from the scene), it fails before it is paid for, its Reaction kept. A
      payer that is the creature damaged is that creature's own pool, shared with its own ward of that id. Like a
      reduction it takes only the first damage result on that creature (one Reaction, one hit). A
      reactor whose pool is empty is never offered it (`collectReactionWindows`). Two creatures' pools of one id are two
      pools. The converter's `wardAnswer` reads "When a creature you can see within N feet of you takes damage, you can
      take a Reaction to cause your <Name> to absorb that damage" (Projected Ward) to it, on a creature it sees within N
      feet other than itself, its pool `slugify(<Name>)` (the pool that feature's uses make). Homebrew: a Spirit Shell
      guarding an ally; a familiar's pool soaking its master's hits.
    - `redirectDamage: {to: "self" | "chosen", range, sameRoll?, notHostile?, eligible?}` moves the damage. With
      `chosen`, the reactor's controller picks from the creatures within `range` of it, other than the attacker and the
      target (`redirectChoice`; the runtime lists them with `redirectCandidates`, which reads `redirectTokens` in
      `adapters/foundry-v14-reaction-provider.mts`), none hostile to it with `notHostile`, and only those its `eligible`
      predicate admits (Q47, additive): `ineligibleTarget`'s facts with the reactor as source, `size` (the Token's
      creature size, as a push judges it), `actor.system.details` (type, subtype), `conditions` and the sight facts. The
      2024 Goblin Boss's "a Small or Medium ally" is `{oneOf: {path: "size", values: ["small", "medium"]}}`; the same
      key fits any redirect with a size, type or sight limit, and so do `retarget.eligible` and `targetChoice.eligible`,
      which go through the same pick (`redirectChoice`).
      `share` (above 0, below 1) moves only that part of the hit, rounded down over its total and split over its types, the
      rest staying where it was; `damageType` is the type the moved damage is dealt as. The Resistances of each creature
      then apply to its own part.
    - `critical: true` (on `attack.hit`) makes the hit a Critical Hit before its damage is rolled, beside the rest of the
      rider; a hit made a normal one, or a creature no attack is critical on, stays so. shortcut: each of several hits on
      that creature.
    - **Offered only while someone qualifies (Q47).** A reaction that picks a creature around it gets one more term on
      its Trigger's predicate, `redirectable.<key>`, which the reaction services work out when read with
      `redirectTokens` and the exclusions `redirectChoice` uses, so the prompt and the pick agree: a redirect to a
      creature it chooses (no `tokenIds`, no `includeSelf`), a `retarget` (around the creature its child acts on: the
      one it hit, for a reaction to its own Action), and a `targetChoice: {from: "creatures"}` without `includeSelf`. shortcut: the gate does not judge cover from the attacker (a `sameRoll` redirect leaves out a creature
      with Total cover only at the pick); such a reaction is then taken and fails as below; upgrade by moving
      `actionCover` into an adapter.
    - **Nobody to take it spends nothing (Q47).** When the pick finds nobody (the one creature moved or fell since the
      offer), the reaction fails in its PAYMENT stage before anything is paid (`TARGETING_FAILED`, as `retarget`), so
      its Reaction and its item's use are kept and the Action it answers goes on unchanged.
    - The damage step then moves that result onto the creature taking it (`redirectedDamage`). Its resistances,
      snapshot and 0-HP rescue apply.
    - The attack's own card says so on the first creature's row (live 2026-11-14: Arrow-Catching Shield's card still
      showed its ward hit for the damage): the public projection's `outcomes.redirected` (`{target, to}`, from each
      damage result's `redirectedFrom`, never the amount) becomes "Redirected to {name}"
      (`WILDPATH.CHAT.Outcome.Redirected`). Every redirect (Cloud Rune, Protective Bond, Goblin Boss's Redirect Attack,
      Superior Hunter's Prey's `retarget`) shows the same way; a redirect with no name shows nothing.
  - **Two results on one creature.** A creature taking two damage results plans each on the snapshot the first left.
  - **Deflect Attacks** (SRD): a hit with bludgeoning, piercing or slashing damage. 1d10 + its Dexterity modifier + its
    monk level comes off the damage it takes, where before it was a manual heal. **Deflect Energy:** any damage type.
    Its Redirect is converted (wave E C5) as Triggers on `damage.reduced` (below, "After a reduction").
  - **Interception** (PHB): a creature it sees hits another creature within 5 ft of it. 1d10 + its Proficiency Bonus
    comes off that creature's damage. shortcut: its "holding a Shield or a weapon" isn't checked.
  - **Cloud Rune** (Tasha's): it or a creature it sees within 30 ft is hit. The attack becomes another creature's within
    30 ft of it, with the same roll (`sameRoll`, 2026-10-21): against that creature's AC with its cover from the
    attacker (`redirectCandidates`' `coverFrom`, Q114 default; one with Total cover from it is not offered), so a roll
    below it misses and nobody takes the damage; the roll leaves the first target's own bonuses (its cover, high ground)
    behind; a natural 20 (the attack's critical range) always lands (Q48). shortcut: the new creature's own attack
    bonuses other than its cover (high ground, its `attacked` Modifiers) are not added. shortcut: a critical from an override (an Unconscious
    first target within 5 ft) keeps its doubled dice on the new creature, its damage being rolled before the move. The new creature makes a concentration check like a target (every concentrating creature
    on the Scene but the attacker is in the concentration input; only one that takes damage is checked). Protective
    Bond's damage is taken, not rolled against. shortcut: the attack's other effects stay with the first target.

  - **Superior Hunter's Prey** (SRD, 2026-10-31): once a turn, after its ranger's own damage lands on a creature carrying
    its own Hunter's Mark (`damage.applied` interrupt, `sourceTokenId: "{self}"`), the mark's die (1d6 Force, 1d10 from
    ranger level 20) goes to another creature within 30 ft of that one. Its predicate reads `targetFrom.{self}.<status>`:
    the statuses the first damaged creature has from each reactor (`conditionsFrom`), not from anyone as `targetEffects`
    says. Its Action's `retarget: {range}` moves its own damage off its target: at the start of its damage roll, before
    anything is rolled, its controller picks a creature within `range` of the target other than it and the attacker
    (`redirectChoice` from the target, `redirectCandidates`), and the damage step moves the result there
    (`redirectedDamage`). Hidden Tokens and dead creatures aren't candidates. With nobody in range the reaction fails
    and rolls nothing (it is not offered then, Q47, unless that creature moved or fell since); used from the sheet, with
    no event to answer, it fails too. Its before-damage window names that
    creature, so its own "when you take damage" reactions are offered. A Critical Hit on the target doesn't double it.
    shortcut: "that you can see" isn't checked (upgrade: the converter writing `retarget.eligible: {equals: {path:
    "seenBySource", value: true}}`); only the first creature an Action damages is checked for the mark; and once a
    turn is checked per Action.

  - **Protective Bond** (Tasha's): Emboldening Bond's "Bonded" effect carries a Trigger with its own Action
    (`data.action`). The provider offers it as an Item of its creature (`effectReactionItems`), only while the cleric
    who gave the effect has Protective Bond (`giverItem`, read as a `related` predicate on the giver: rule-elements.md
    "Related creatures").
    - **Offered to:** a bonded creature within 30 ft (60 ft while that cleric has Expansive Bond) of another bonded
      creature that is about to take damage
      (`targetEffects.bonded`: the first damaged creature's effects by name).
    - **What it does:** it takes the damage (`redirectDamage: {to: "self"}`) and teleports to the nearest free space
      beside that creature (`teleportNextTo` → `riderTeleport`, `spaceBeside`).
    - shortcut: Expansive Bond's 60 ft and resistance aren't applied.

  - **A reaction's target chosen as it is used (2026-11-01, the owner's Q8 answer, plan 7.5).** A reaction's Action may
    say whom it acts on: `targetChoice: {from, range, includeSelf?}` (an optional ActionDefinition field; `range` only with `"creatures"`).
    - **Fixed: `"self"`, `"trigger-source"`, `"trigger-target"`.** Its creature; the creature whose event it answers
      (`event.source`); the first creature that event names (`event.targets[0]`). The runtime builds the child on that
      Token (`foundryActionReactionServices`). Without `targetChoice` the old rule stands: `targeting.type: "self"` acts on
      itself, a reaction to its own Action on the creature it hit, any other on the event's source.
    - **Chosen: `"creatures"`.** At the start of its targeting stage (`chosenTarget`), before anything is rolled, its
      controller picks any creature within `range` feet of its creature, itself too with `includeSelf` (itself first), none
      of its allies with `notAllied` (by disposition, `alliedTokens`; a used Action's `pick`, action-definitions.md). It
      reuses the redirect prompt (`redirectChoice`, `services.redirectCandidates`) with its own request id
      (`target-choice`) and text (`WILDPATH.TARGET_CHOICE`). Hidden Tokens and dead creatures aren't candidates. One
      candidate is taken unasked; none fails the reaction, as does a pick that is no longer a candidate when the answer is
      resumed (moved out of range, hidden, dead): nobody else takes its place. `range` is required (a positive number of
      feet), and an unknown `from` is refused (`validateActionDefinition`). The pick replaces the child's targets, its
      footprint (each candidate now carries one, so the range stage can measure it) and the snapshot planning needs
      (`withCandidateDurability`, shared with `withRedirect`).
    - **Several at once: `count` (2026-12-29).** With `"creatures"` or `"around"`, `count: 3` (2 or more) lets its controller
      pick one to three of them, for its one cost: one roll of its damage or healing for all, a save each. Its `targeting` is
      `{type: "multiple", required: true, count: 3}` beside it. A pick no longer a candidate fails the whole reaction.
    - **A reaction child's save (wave E B11, 2026-11-23).** A reaction to an Action with a `save` has it prepared as an
      Action's targets' are: its saver's own bonus (with its bonus dice and total floor), Advantage and Disadvantage with
      their sources, forced outcomes (automatic failure or success, Evasion), Legendary Resistance, its cover from the
      reactor on a Dexterity save (`actionCover`, never `noCover`), and the reactor's spell save DC bonus (`dc.spell`).
      One part does it for both: the runtime's `prepareTargetSave(save, key, ...)`
      writes one saver into an Action's save input by Token (`rollModesByTarget`, `modifiersByTarget`, ...), and
      `preparedSaveInput({definition, actor, item, sourceToken, savers})` builds a whole save input from any savers; the
      runtime passes it to `foundryActionReactionServices` as `prepareSave`, and `reactionChildState` calls it for its
      fixed target (Hellish Rebuke's attacker) or, with `targetChoice.from: "creatures"`, for every creature on its Scene,
      so the pick (which offers only those prepared) rolls the picked creature's own save. Before this a reaction's save
      rolled a bare d20 with no bonus or modes. Any other reaction with a save reads it with no data change (Gathered
      Swarm's push, Open Hand Technique, Deflect Attacks' Redirect picking its creature). Its savers' controllers join
      the reaction's (`controllerUserIdsByActor`, each Token keyed by its Scene token ref too), and the coordinator's
      `targetControllerUserIdsForRequest` asks a saving throw's roller (its roll's `source`) or any other request's
      target (a Legendary Resistance choice's saver) first, in the Action's target map and then the reaction's, so a
      reactor that was the Action's target never rolls another's save or spends its Legendary Resistance. Its
      savers have the offers any save has (Heroic Inspiration, test offers, Portent, a roll-mode offer: `addSaveOffers`),
      each payer added to the child's `targetActors`; what the Action it answers used up is not offered in it, nor what it
      used up in that Action afterwards (`metadata.spent`: `usedUp`), as each commits by itself. A movement reaction's save
      (`foundryMovementReactionServices`) is prepared the same way. shortcut: no cover chip on its card; upgrade when a
      reaction needs it. Its save is prepared again once its own options are answered
      (`configuredSave`, 2026-12-25: action-configuration.md, "Choices Opened by an Answer").
    - **What a reaction starts (2026-12-25).** An Action it draws (`useAction`) or its `action.completed` Triggers start
      carries its `ancestry`, so an effect they give is spared by `endsWhen: "damaged"` from the damage being answered.
    - **A reaction child's Concentration checks (wave F, 2026-11-28).** A reaction's damage (an Opportunity Attack,
      Hellish Rebuke, a Riposte) makes a concentrating creature's Concentration check as an Action's does:
      `reactionChildState` builds the child's `concentration` input with the runtime's `foundryConcentrationContext`
      (its target, and every other concentrating creature on the Scene but the reactor), in every path (an Action's
      reactions, staged and native movement). The holders of what a broken concentration ends are added to the child's
      `services.targetActors` (`addConcentrationHolders`, shared with the main path), so its commit reaches them; for
      that a reaction's child factory now receives its services (`createActionReactionChildState` and the reaction
      window pass them, a discovery-supplied factory included), and staged movement commits with the services' own
      `targetActors` map.
    - Also on an automatic Trigger's Action (2026-11-14, `action.completed`: Beguiling Magic; `action.cast`: Protective Verses): the
      dispatcher passes the event it answers as the Action's top-level `sourceEvent`, and prepares every creature
      within `range` of its creature (itself too with `includeSelf`) as a target, so the one picked rolls its own save
      with its own bonus and controller (the intent translator's per-target data); the pick then narrows the targets to
      it. Not a hidden Token or a dead creature, which the pick never offers either; and an Action with a save offers
      only a creature prepared with its save (`input.save.rollModesByTarget`), so one met since, or left out as
      Unaffected, never rolls without its bonus and roll modes. `trigger-target` on such an Action is the first target
      of the Action whose completion it answers. Its controller is the user whose Action it follows
      (`initiatorUserId`). The other `sourceEvent` readers (`retargeted`, `protectedTokenId`, the reaction services'
      child readers) act only on a `retarget`, a rider or a reaction child, so a top-level `sourceEvent` changes
      nothing else.
    - **Chosen: `"around"` (2026-11-14), on an automatic Trigger with `around` only.** One of the creatures its Trigger's
      `around` reaches (its Emanation, or those a condition binds to it), no `range`: the dispatcher prepares them as
      targets (not a hidden or dead one) and the pick offers only those (`redirectChoice`'s `tokenIds`), a save's prepared
      ones as above (a Faithful Hound's bite, Unarmed Fighting, Life-Giving Force: rule-elements.md "Around its
      creature"). On an event the GM raises (a turn), its controller is its creature's first active non-GM owner.
    - Only on a reaction (a `sourceEvent`); the same Action used from the sheet targets as usual. Which paths read it:
      a reaction to an Action (`foundryActionReactionServices`) all four; a movement reaction
      (`foundryMovementReactionServices`) `"self"` (itself, where it stands) and `"trigger-source"` (the mover where its
      step starts, also the default). A step names no other creature and its services carry no `redirectCandidates`, so
      `"trigger-target"` or `"creatures"` on a movement reaction fails the movement's resolution explicitly.
    - shortcut: "a creature you can see" isn't checked for the chosen creature; upgrade by filtering `redirectCandidates`
      by `attackSight`, as Superior Hunter's Prey also needs.
  - **Potent Spellcasting** (SRD, 2024 Improved Blessed Strikes, cleric 14): after its cleric's cantrip damages a creature
    (`damage.applied` interrupt, `sourceTokenId: "{self}"`, `tagsAll: ["cantrip"]`), Temporary Hit Points of twice its
    Wisdom modifier to itself or any creature within 60 ft (`targetChoice: {from: "creatures", range: 60, includeSelf:
    true}`). Free and asked: its feature's own Trigger carrying the Action, so nothing to use by hand. Offered only while
    the cleric has the Potent Spellcasting option of Blessed Strikes: a Trigger's `whileFeature` (an identifier, as the
    `hasFeature` predicate, or a list of them) gates it, as `whileStatus` does a status. shortcut: any cantrip, not only a cleric one (spells
    carry no class), as Potent Spellcasting's damage.
  - **A reaction that uses another Action (wave E B28, 2026-11-23).** An Action Item's own reaction Trigger may name
    another Action of its creature in `data.reaction.actionId`; it then answers with that Action instead of itself, where
    before the carrying Action Item always won. The offer is `usedDefinition(own, {})` (action-definitions.md, "Uses
    another Action": its economy and `controllerCosts` dropped, a limited pool's charge kept), paid with the carrying
    Item's own `costs` (a Reaction) beside that charge (a recharge breath still spends and waits on its pool),
    read at the carrying Item's setting (Never, Always), labelled "<Item> (<Action>)", and offered only while the named
    Action's Item is usable (active, its gear equipped and attuned). Its target is the reaction default, the creature whose
    Action it answers; its `once`, Forbid (judged on the used Action), `match` and `triggerPredicate` read as for any
    reaction, and its child finds the named Action's Item by definition id, so that Item's modifiers count. A Trigger with
    `eachAction`, `commonAction` or an inline `action`, a feature's `reaction.actionId` and one naming its own Item are
    unchanged. Uses: the Rust Monster's Reflexive Antennae (its Antennae attack when hit within 5 ft, the Response
    "uses Antennae"; the converter's `reactionUses` writes it from a whole text "Trigger: An attack roll hits the
    <creature>. Response: The <creature> uses <Action>.", within that Action's reach or range, wave E C10); a homebrew Retort (a reaction on `damage.applied` that bites back with the Bite).
  - **War Caster's reaction spell (2014 and 2024 feat, 2026-11-21).** When a creature provokes its Opportunity Attack by
    leaving its reach, it may cast a spell at that creature instead: casting time one action, targeting only that creature.
    Three additive keys on a reaction Trigger, each usable alone:
    - `asOpportunity: true` (event `movement.transition-proposed` only, validated): offered exactly when its creature's
      common Opportunity Attack could be: the Opportunity Attack's predicate (a hostile creature it sees moving out of its
      reach by itself, not pushed or teleported), not against a mover that Disengaged or moves in a mode it avoids them in (Flyby),
      not while its creature can't make them (Staggering Blow) nor outside a started encounter; its own `triggerPredicate`
      is added beside that, and the mover must start the step within its Action's own range (a touch spell is not offered
      at a creature leaving a glaive's 10-ft reach from 10 ft away; touch, reach and ranged measured as the range stage
      does). Its creature watches with its Opportunity Attack's reach, not its Action's range. It does not
      count as its creature's own movement reaction (`ownsMovementReaction`), so the common Opportunity Attack is offered
      beside it, and one Reaction between them is Action Economy's.
    - `eachAction`: a predicate over each of its creature's usable Action Items (`tags`: `actionTags`; `action`: the
      definition itself, `action.targeting.count`, a level-scaled count read at its creature's level), one option per
      match (its trigger id ends with the Action Item's id),
      labelled "<feature> (<Action>)", at its feature's own setting; each still passes the per-option
      gates (`Forbid`: a Silenced caster's verbal spells, `whileStatus`, `once`...). An Action from a magic item needs it
      equipped and attuned, as using it does, and a spell its creature has not prepared (`isUnprepared`) is offered as no
      reaction at all, this one or its own (an unprepared Shield).
    - `replaceCost: {from, to}`: its Action's `from` capability paid as `to` (the `replace-cost` configuration effect's
      `replacedCosts`); the spell's slot stays its own configuration's, asked as any reaction spell's.
    The converter's `war-caster` row: `asOpportunity`, `eachAction: {all: [{tagsAll: ["spell", "cost:action"]},
    {equals: {path: "action.targeting.count", value: 1}}]}` (any targeting type: Eldritch Blast's one beam below 5th level
    is `multiple`), `replaceCost: {from: "action", to: "reaction"}`, with a by-hand note: a spell of several rays or darts
    all aimed at the provoking creature (Magic Missile, Scorching Ray, Eldritch Blast from 5th level) is not offered. Its target is the mover (a movement reaction's `trigger-source`
    default); an upcast spell that could take more creatures (Hold Person) still takes only it. Other uses: any "instead of
    an Opportunity Attack" option (a shove, a cantrip), and `eachAction` with `replaceCost` for any "cast one of your spells
    as a Reaction" reaction.
    shortcut: a spell attack made this way counts as an Opportunity Attack for rules about them (Escape the Horde's
    Disadvantage), as any movement reaction's attack does (`opportunity` in its child's attack context); upgrade by
    reading the Trigger's own `asOpportunity`/`opportunity` there. A spell cast from a magic item counts. War Caster is
    premium-only (PHB), so the SRD packs do not change; the premium PHB gets it on its next reconvert. Not checked in live
    Foundry.
  - **A reaction beside the Opportunity Attack (2026-12-06, gap read-trigger).** `besideOpportunity: true` (event
    `movement.transition-proposed` only, validated) keeps a movement reaction from counting as its creature's own
    (`ownsMovementReaction`), so the common Opportunity Attack is still offered, and offers it when the mover enters its
    own Action's reach (the step's `before` past it, `after` within it), leaving the creature's shared observer reach
    (its Opportunity Attack's) alone, so a 5-ft dagger Opportunity Attack and a 10-ft glaive option each keep theirs. The
    converter's `entersReachAnswer` reads 2024 Polearm Master's Reactive Strike ("While you're holding a Quarterstaff, a
    Spear, or a weapon that has the Heavy and Reach properties, you can take a Reaction to make one melee attack against a
    creature that enters the reach you have with that weapon") on its utility activity as `besideOpportunity`,
    `triggerPredicate` `relations.{self}.context.hostile` (hostile only, as Baldur's Gate 3's, though the text says "a
    creature"), `eachAction: {all: [{tagsAll:
    ["attack:melee"]}, {oneOf: {path: "action.attack.weapon.base", values: [...]}}]}` (each weapon named, and glaive,
    halberd, lance and pike for "Heavy and Reach"; a two-word name through WEAPON_BASES) and `replaceCost: {from:
    "action", to: "reaction"}`. Each weapon is offered on entering its own reach. shortcut: its attack counts as an
    Opportunity Attack for rules about them, as War Caster's does. Premium-only
    (PHB): the SRD packs do not change. Not checked in live Foundry.

  - **Creature types (2026-10-21).** An NPC carries its creature type (`details.type`, `details.subtype`, converted from
    dnd5e; a custom one is its label), a character `humanoid`. A reaction's predicates see the first target's
    (`targetType`), as an attack's do (`attack.targetType`), and the event source's (`sourceType`: Holy Aura's Fiend or
    Undead attacker). Divine Smite's Undead or Fiend version, and Paladin's Smite's, is offered only on
    such a creature, the plain one only on any other: live, on a Zombie only the first, on a Bandit Captain only the
    second. World migration 4 gives an NPC converted earlier the type of its compendium creature.

  Live (two browsers, 14.369):
  - **Protective Bond.** QA Caster with Emboldening Bond and Protective Bond bonded QA Ally and QA Fighter, the
    Fighter 20 ft from the Ally. The Captain's hit on QA Ally (8) offered Protective Bond. QA Fighter teleported beside
    QA Ally and took the 8, and its Reaction was spent.
  - **Interception.** The Bandit Captain's Scimitar hit QA Ally for 7. Player1 declined Cloud Rune and took
    Interception for QA Fighter, whose Reaction was spent; QA Ally stayed at 10.
  - **Cloud Rune.** The next hit (8) offered Cloud Rune, then a choice of QA Saver, QA Wizard or QA Fighter. QA Wizard
    went from 10 to 2, and QA Ally took nothing.
- **Cutting Words (2026-10-19):** `attack.hit` with `notSourceTokenId: "{self}"`, so any creature's hit within 60 ft;
  the bard's reaction targets the attacker. Its rider `attackPenalty: {dice}` is its Bardic Inspiration die, a table by
  bard level. The child rolls it when it pays (`riderAttackPenalty`, reusing `addedDie`) and sends the total. The
  parent lowers its attack roll by that much and checks it again against its targets, as a Parry's AC is. It answers
  only a hostile creature it sees within 60 feet (`toSource`).
  - **On an ability check (2026-10-20):** a second Trigger on `check.succeeded`, a new event in a new window after an
    Action's check succeeds (`after-check-outcome`), or the opponent's holds in a contest. The same `attackPenalty` lowers that check, which is judged again
    against its DC or the other side's roll (`recheckAfterPenalty`).
  - **On a failed check (2026-12-29):** the same window tells `check.failed` when the Action's own check failed, with its
    `total`, `dc` and `margin` (below 0), after every offer on it. A contest whose other side held tells only that side's
    `check.succeeded`, and a check a reaction just lowered opens no second window. To raise a failed check, use a
    `TestOffer`; a sheet check opens no window.
  - **On a damage roll (2026-10-20):** "Cutting Words (Damage)", an Action the main one grants. It reacts to
    `damage.applied` before the damage is planned. Its rider `damagePenalty` takes its die off the rolled damage
    components in order, before any target's share (half on a save) is worked out.
  - A rider's die may also be a flat amount (`{type: "constant"}`), for homebrew. `multiply` beside `dice` (on
    `attackPenalty`, `reduceDamage`, `damagePenalty`, `missChance`; a number above 0 or a value expression) multiplies the
    dice and `bonus` together, rounded down.
  - Live (two browsers, 14.369): the Bandit Captain's Scimitar rolled 5 against QA Ally. Player1's QA Caster (bard 10)
    used Cutting Words (Damage), rolled a 1 on its d10, and QA Ally took 4. Live: the Bandit Captain's Scimitar (16)
  hit QA Caster as a level-10 bard; Player1 used Cutting Words, and the attack missed. A Reaction and a Bardic
  Inspiration were spent.
- **Reactions that change an attack aimed at a creature (2026-11-14).** Four existing parts and one new rider field,
  composed by `REACTIONS` rows; no identifier check in the engine.
  - **`rider.addRollMode: "advantage" | "disadvantage"`** (new, additive): one more source of the attack's roll mode,
    balanced against its own (`combineRollModes`, `withAddedRollMode`), so an attack with Advantage becomes a straight
    roll. `forgoRollMode` (Brutal Strike) removes every source of its mode instead. Of several hits each with its own sources (Scorching
    Ray's rays), only the reactor's own creature's key gains it, else the key of the creature the event names first.
    Rows answer `action.declared` (an attack roll is declared: `event.data.attackRollMode` is not null), so the mode is
    in place before the d20 is rolled: Warding Flare (a hostile creature it sees within 30 ft, Q46), Shadowy Dodge and
    Limited Foresight (an attack on itself), the Steel Defender's Deflect Attack (a hostile creature it sees within 5 ft,
    not at itself). Without effects or damage the reaction acts on itself; with either it acts on the attacker, the
    trigger's source: Limited Foresight's row carries a Studied Attacks style mark (`foreseen`, a `RollMode` on
    `attacked` reading `attack.fromAttacker.foreseen`), and Tasha's Improved Steel Defender keeps its activity's force
    damage (`summon.mod`, its artificer's Intelligence modifier written in when summoned).
    - shortcut: several rays at that one creature all gain it; upgrade with a per-instance source.
    - A roll's Advantage or Disadvantage cancelled before its d20 (Restore Balance) is not a reaction window but a step
      of each d20 roll stage, for attacks, checks and every saver alike (`rollModeOffer`, classes-and-spellcasting.md
      "A roll's mode cancelled before its d20"); it runs after `action.declared`, so it sees a Warding Flare's
      Disadvantage.
    - shortcut: Limited Foresight's mark lasts a round from when it is placed (Studied Attacks' expiry), not exactly to
      the end of the cyclops's next turn.
    - A reaction to its own Action comes after its target's (priority 200), and once one resolves the window offers
      again on the attack as it now stands, so a Brutal Strike is withdrawn after a Warding Flare's Disadvantage (Q112
      default); one taken anyway keeps that Disadvantage (Q51).
  - **The attack moved to its own creature** (Arrow-Catching Shield): `redirectDamage: {to: "self", sameRoll: true}`
    with `protects: "target"`, on a hostile creature's ranged hit on a creature within 5 ft of it (Q46), checked
    against its own AC.
  - **`redirectDamage.notHostile`** (new, additive): the chosen creature is never hostile to the reactor
    (`redirectCandidates`, `targeting.notHostile`'s rule; a neutral one counts as not hostile until it turns hostile,
    below). Goblin Boss's Redirect Attack (the same roll) and the Golden Goblin Bicuspid ("to be hit instead": no new
    roll) use it. The converter reads the sizes a "chosen" redirect's text allows ("a Small or Medium ally") into
    `eligible`; "another goblin" (the 2014 Goblin Boss, the Bicuspid) stays the GM's pick, noted (Q111's default).
  - **`rider.swap`** (new, additive, Q49): the reactor and the creature its redirect picked (the creature it protects
    when it picked itself) swap places once the Action it answers resolves (`riderSwap`, the teleport adapter's `swapTokens`: areas.md, "Swapping places"). The
    converter sets it where a chosen redirect's text says "swap places" (the Goblin Boss).
  - **A fixed attack penalty** (Glorious Defense): `attackPenalty: {dice: {type: "constant", value: 0}, bonus}`. "+N AC
    against that attack" is "-N on that roll" for the creature hit. `riderRoll` works its bonus out on the reactor's own
    system, so it is the paladin's Charisma modifier, not the ally's (an AC effect on the ally would read the ally's).
    The row's object penalty acts on the attacker wherever it is (`range: special`) and adds no check Trigger or Damage
    Action (those stay with Cutting Words' `attackPenalty: true`). Only a hostile creature's hit asks (Q46). Its attack
    after a miss is a use with `when: "missed"` (2026-12-06, "A reaction completes as an Action" above).
    - shortcut: one roll shared by several targets is lowered for all of them.
  - **A certain miss** (Illusory Self): Mirror Image's `missChance` with a constant 1 at least 1. A decoy now names the
    reaction that made it (`missChance.from`, an object outcome `{type: "decoy", from}`, the result's `decoyFrom`), and
    `spendDecoys` spends a level only from the effect whose Trigger's Action is that one, so Illusory Self never costs a
    Mirror Image duplicate. A decoy with no `from` spends as before.
  - **`rider.saveOutcomePolicy`** (new, additive, gap cluster p-certain-miss; the same `"failure" | "success"` vocabulary
    effects and own healing use): on an Action with a `save` it makes its whole rider wait on that save. The payment
    stage runs after the save, and unless some creature the Action targeted had that outcome (`"failure"`: failed), it
    rolls none of the rider's dice and sends no directive, so the Action it answers goes on unchanged (its Reaction is
    still spent). Otherwise the rider applies as usual. Validation refuses any other value, and the key without a
    `save`. The 2024 Goblin Hexer's Jinx ("hits it with an attack roll ... Saving Throw: ..., the triggering creature.
    Failure: The attack misses instead.") is the certain decoy above with `saveOutcomePolicy: "failure"`, on the attacker (no
    `targetChoice`: the event's source) wherever it is (`range: special`). The converter's `missOnFailedSave` reads that
    wording on a reaction save activity. Its "can see" adds `toSource.{self}.sees`. The same gate fits any rider that a
    save decides (a homebrew attack penalty or damage reduction that applies only when the attacker fails).
  - **Legacy Parry** text "adds N to its AC against one melee attack that would hit it" now gives its AC bonus (it spent
    the Reaction and did nothing before); its "must see the attacker" adds `toSource.{self}.sees` to its Trigger.
    "Wielding a melee weapon" is not checked, as the 2024 Parry's "holding a weapon" is not.
  - **A creature it protects hit near it (2026-12-06):** a reaction whose condition is an attack roll hitting "the
    wearer" (of its amulet), "an ally" or "a creature other than" it within N feet, and whose text gives that creature
    the benefit ("The wearer gains a +5 bonus to AC"), answers `attack.hit` (interrupt) by another creature, hostile to
    it (Q46), on a creature other than itself within N feet (`toTarget.{self}.distance`), and acts on that creature
    (`targetChoice: {from: "trigger-target"}`): its effect lands there, and the attack is judged again against that
    creature's AC as it now stands, so "+5 AC, including against the triggering attack" can turn the hit into a miss
    and lasts as its effect's duration says. "The wearer" is a creature controlling it (`toTarget.{self}.controlledBy`,
    below: the amulet's wearer commands the guardian, set as its controller in `system.companion.controllers`,
    companions.md), "an ally" one not hostile to it. The converter's `protectedHitAnswer` writes it (a Shield
    Guardian's Protection). The GM ticks the wearer in the guardian's Companion window (companions.md "Not yet"), or the
    reaction is never offered. Being controlled makes the guardian its wearer's
    companion in every other way too: the wearer's Player owns it, under `dyingMode: "auto"` it makes death saves at 0
    as a Player-controlled companion does (dying-and-death.md; set its `dyingMode` to `dies` for it to be destroyed),
    and a target rule refusing a creature "under another creature's control" refuses it.
  - A part its text adds that none of these does is noted `reaction: <what> is by hand` (census reason "reaction: what
    else its text adds (by hand)").

**Relation to the source (2026-10-20).** Each event's predicates see every reactor's relation to its source,
`toSource.<tokenId>` (`relationsToSource`, `adapters/foundry-v14-reaction-provider.mts`):
- `hostile`: opposed Token dispositions, or a neutral creature turned hostile to the reactor's side (below);
- `distance`: feet between their spaces;
- `sees`: it perceives the source (Blinded, Invisible, light: `attackSight`) and no wall gives the source Total Cover
  from it;
- `controlledBy` (2026-12-06): the source's creature is one of its creature's controllers (`system.companion.controllers`
  lists its uuid), so `toTarget.{self}.controlledBy` is "the creature hit commands it" (a Shield Guardian's amulet
  wearer) and `toSource.{self}.controlledBy` "the creature acting commands it";
- `largerBy` (lane "economy"): how many sizes the source is larger than it, negative when smaller, so "a creature no more
  than one size larger than you" is `{atMost: {path: "toTarget.{self}.largerBy", value: 1}}`;
- `movedToward` (lane "economy"): the feet it has moved straight toward the source this turn (rule-elements.md), so
  `toTarget.{self}.movedToward` at least 20 is a charge on the creature it hit.

A `damage.applied` of a `sourceless` Action (a condition's damage, a fall) has no `toSource`: it is no creature's damage roll, so
Cutting Words is not offered for a Burning creature's turn. Reactions on the hurt creature itself still are.

Beside `targetType` and `sourceType` stand `targetSubtype` and `sourceSubtype` (`system.details.subtype`), and `round`, the
round of the source's started combat (null outside one). `targetSpecies` (2026-12-28, `speciesFacts`) is the target's species as
`{<word>: true}`: its species Items' identifiers and names, the sheet's ancestry text and a stat block's subtype, whole and
word by word, so `targetSpecies.elf` holds for a High Elf and a Drow (a half-elf is `half-elf` alone).

`toArea.<tokenId>.distance` (2026-11-29, wave E B14, `relationsToArea`) is the feet from each Token's space to the
origin of the area the event's Action placed (`action.declared`'s `event.data.areaPoints`, from the runtime's
`context.areaPoints`): a Robe of Eyes' "Daylight spell cast within 5 feet of the robe" (targeting.md "Anchors").

Each value is worked out only when a predicate reads it. An event without a source Token on the Scene has none, so
"a creature you can see" fails. The reaction services supply them as a function of the event (`reactions.context`),
which the pipeline resolves for each event, nested reactions included.

**A neutral creature turns hostile (Q47, 2026-11-16).** One hostility check, `tokensHostile`
(`adapters/foundry-v14-hostility.mts`), serves `toSource.hostile`, Opportunity Attacks, `notHostile` (redirects and
`targeting.notHostile`) and the runtime's other hostility reads (a test offer's foe, a save's `fighting`, `onReduce`'s
hostile targets). A friendly and a hostile (or secret) Token are hostile to each other; a neutral one is hostile to no
one until it attacks a creature on a side or a creature on that side attacks it, for the rest of that combat. The
record is `flags.wildpath.turnedHostile: {<tokenId>: [side, ...]}` (1 friendly, -1 hostile) on the Combat holding
either Token, written by the GM once an Action with an attack roll completes (`recordAttackHostility` in the runtime's
afterCompleted, for each creature its attack resolution names), so an attack refused for range or payment, or stopped,
records nothing. Until then the Action's own reads see its turns already (`hostileTurns`: the reaction services'
`toSource`, `toTarget` and pick gates through `turned`, its redirect candidates, its ally test offers' foe and
`onReduce`'s hostile targets), so a neutral creature's very first attack is a hostile creature's for its own reactions
(Q110 (b) default). Token dispositions are never changed, and the record goes with its Combat; outside combat, or with
no GM to write it, a neutral creature stays neutral. Auras' allies and enemies, movement through a creature's space and
the area preview still read dispositions only (Q110 (a) default). shortcut: a reaction's own attack (an Opportunity
Attack, a Riposte) is not an Action the runtime completes and records nothing, and an attack's own save's `fighting`
reads the record only; upgrade by recording from the reaction child's attack too.

The maintainer's choice: Counterspell and Cutting Words answer only a hostile creature (no prompt on an ally's spell or
hit). Live (two browsers, 14.369): QA Wizard (hostile, 15 ft) was offered Counterspell on Player1's Fire Bolt. Through
the same discovery, it was not offered as an ally, at 75 ft, or behind a wall.

Shortcut: a Parry's "while holding a weapon" is the reactor's to judge (its Ask setting).

**Falls at once (2026-12-27).** Falling damage is a `damage.applied` event tagged `fall`, which Feather Fall answers for one
creature. Creatures that fall at once all come down, then are hurt one after another (`foundry-v14-falling`), so a reaction
with `rider.otherFalls: {count, range}` spares up to `count` of those still to come: each not hostile to its creature, that
it sees within `range` feet. What is left of it goes when the last of them has landed. A feature of your own that catches
falling allies uses the same rider.

## Current Limits

Built since this list was first written (2026-10-21): reaction windows after an action is declared, after an attack's
and a check's outcome, and before and after damage, with staged movement's before-transition windows
([staged-movement.md](staged-movement.md)); production reaction content (Counterspell, Shield, Parry, Cutting Words,
Protective Bond); Opportunity Attacks for every creature (above); and each reaction's setting (When it matters, Ask, Always, Never) on the
action bar.

Not yet implemented:

- full simultaneous reaction ordering

Automated verification was 729/729 at repair commit
`ddb26f6591c95db9b5dc21a856d3bfa5f15f90e4`. The generic movement-event path also passed the full
real Foundry V14.367 multiplayer Decline/Accept/Terminate gate. Broader
semantic timings remain driven by actual gameplay consumers.
