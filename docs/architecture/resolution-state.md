# ResolutionState And Staged Pipeline

`module/helpers/resolution-state.mjs` is the pure, serializable state and stage-runner foundation
for addressable action resolution.

It is an application/orchestration contract. Domains still own their rules. A stage may call
`TargetResolver`, `AttackResolver`, `SaveResolver`, `DamageResolver`, `HealingResolver`,
`EffectResolver`, or `ResourceResolver`, but it should not reimplement those domain rules.

## State Contract

The parts of a state are frozen and shared: a value is checked and copied once, and later states hold the same copy
(`copyPlainData`). A save spell on 20 targets once copied about 1 GB this way. Code that must write into a part clones it
first; the steps after an Action or a reaction get one writable copy, as Foundry writes into the data a document is made from.

`ResolutionState` is plain JSON-serializable data with:

- a stable execution id
- lifecycle status
- parent/child provenance
- action definition and source/origin data
- resolved configuration
- targets, target sets, and target refinement
- roll requests and roll results
- domain outcomes/results
- pending typed requests
- mutation plans
- semantic events
- current stage id
- completed stage ids
- per-stage statuses
- trace entries
- validation, errors, warnings, input, and metadata

Runtime-only values such as Foundry documents, DOM nodes, Applications, closures, and stage
functions do not belong in `ResolutionState`. Stage descriptors are runtime objects; the state
stores only their stable ids and trace/results.

### Foundry Actor system snapshots

Foundry Actor documents and their `system` DataModels are runtime handles. Before current Actor
system state enters `ResolutionState.input.actorSystem`, the Foundry boundary calls
`foundryActorSystemSnapshot(actor)` from `module/adapters/foundry-v14-actor-system-adapter.mts`.
It explicitly obtains `actor.toObject(true).system`, then validates and detaches that plain source
object with the existing `clonePlainData` helper. This source snapshot preserves synthetic deltas,
authored fields, and unknown/homebrew data, but source serialization alone is not the effective
mechanical state: resource `max` can still contain its schema initial value even after preparation
has computed a different maximum.

The same canonical adapter therefore overlays only prepared `value` and `max` for source-defined
`resources` and custom `pools`, read from the exact supplied Actor's `system`. Built-ins are matched
by key; pools are matched by ID while retaining source order and thus persisted index update paths.
Each copied output must be a finite, non-negative number; invalid/missing effective outputs and
ambiguous prepared pool IDs fail at this boundary rather than falling back to stale source values.
A field absent from both source and prepared data remains absent. Source `base`, `bonus`, recovery,
pool IDs/labels, and unknown fields remain detached and unchanged. Transient `modifierBonus` and
runtime modifier objects are not copied; their contribution is already included in effective `max`.

This is an explicit projection of canonical mechanical outputs needed by pure staged rules, not
permission to serialize arbitrary prepared DataModel state. No DataModel prototype or runtime handle
enters the snapshot. Combat statistics continue through their existing explicit authority path.

`foundryActionIntentToStagedOptions()` supplies both `actorSystem` (plain snapshot) and `actor`
(runtime document for commit). For an unlinked Token, pass its actual `token.actor`; the helper
never substitutes the base world Actor. Missing serialization or invalid source data fails at
the Foundry boundary rather than falling back to a live DataModel.

Ordinary Action reconstruction also retains `targetActors` as live documents for identity,
ownership, and persistence while supplying `durability.targetSystems` as detached plain snapshots.
The Foundry boundary snapshots each resolved target Actor once with the same helper and associates
its UUID, Actor ID, canonical `actor:<id>`, and original reference aliases with that snapshot.
Synthetic targets use the resolved Token Actor's source state, including its delta, and that same
Actor's prepared resource outputs, never the base world Actor. Invalid target serialization or
resource projection rejects the intent with the target reference before a
staged state is created. Damage and Healing both consume this explicit durability lookup; the
generic fallback for callers with plain `system`/`actorSystem` inputs is unchanged.

The Damage and Healing stages re-snapshot those targets when they plan (2026-10-19): the runtime
gives the pipeline `services.snapshotActor` (the same helper), and each `durability.targetSystems`
entry whose key names a live `targetActors` document is replaced by its fresh snapshot. A
resolution that waited on a prompt or a reaction therefore plans on the health its targets have
then. Before, four attacks paused on the GM's questions each planned on the health declared at the
start, and each commit undid the one before. Live: four queued Bandit Captain hits on QA Caster
(30 health, 9 temporary) took it to 30 + 4, 26, 19 and 12, in order.

When an authoritative stage fails and its runner returns only a code, the existing multiplayer
error envelope includes the first recorded string reason, limited to 1,024 characters, for the
initiating Player. This projection does not include the state or arbitrary error data; full stage
provenance remains in the GM record.

Reaction services keep separate inputs:

- `targetActors` / `reactions.actorDocumentsByActor`: live document handles for runtime lookups
  and commits.
- `reactions.actorSystemsByActor`: plain system snapshots for child state construction. A
  lookup function may obtain a fresh snapshot at child creation; it must return plain data.

Foundry providers use the same snapshot helper when populating the system service. Pure-domain
callers supply plain objects directly, without a Foundry adapter. A live DataModel supplied to
the system service remains invalid and is rejected by the unchanged ResolutionState validator.
Child planning failure still fails closed; movement keeps its completed, paid prefix and
interrupts the remaining suffix without committing a reaction resource or effect.

### Nearby resource consumers

Action economy discovery/payment (`economyResourcesFromActorResources`, `ResourceResolver`) and
`resource-current` / `resource-max` value expressions consume these corrected effective inputs in
the staged Action path. Damage, Healing, and absorption share the corrected target snapshot lookup.
Reaction providers using the canonical helper receive the same contract; pure callers remain
responsible for supplying effective plain data.

Foundry movement budget projection, Actor spend/refresh helpers, and sheet view models already
read prepared `actor.system` resources directly at their own boundaries; they do not reconstruct
resource maxima from raw source. The live QA base-Actor source snapshots deliberately remain source
snapshots because they audit persisted isolation, not rules inputs. Direct plain-data payment callers
can still supply inconsistent over-max state; `ResourceResolver` payment plans now subtract exactly
the paid amount (`to = from - amount`) instead of clamping to the snapshot maximum, so such input can
no longer remove more than the cost. The insufficient-resource check keeps the result non-negative.

## Lifecycle

The current lifecycle statuses are:

- `created`
- `running`
- `awaiting-configuration`
- `awaiting-targets`
- `awaiting-roll`
- `awaiting-choice`
- `paused`
- `ready-to-commit`
- `committing`
- `completed`
- `failed`
- `cancelled`

Callers should inspect `status` and `pendingRequests`; they should not infer lifecycle from
missing fields.

## Stage Contract

A runtime stage has:

- `id`
- optional `canRun(state, services)`
- `run(state, services)`
- serializable metadata

`run` returns a `StageResult`:

- `continue`
- `wait`
- `fail`
- `complete`

The stage runner records a structured trace entry for every stage result. Completed stage ids are
preserved so a resumed resolution does not rerun earlier completed work.

## Pause And Resume

When a stage needs external input, it returns `wait` with one or more pending requests. Requests
carry:

- request id
- resolution id
- stage id
- request type
- expected response type
- validation details
- chooser/authority metadata
- payload
- metadata

`resumeResolutionPipeline()` rejects stale or mismatched responses unless all of these match:

- resolution id
- request id
- request type

Accepted responses are stored in `requestResponses` and `responses`, then the runner resumes from
the waiting stage.

Current request types include:

- `action-configuration`
- `target-selection`
- `target-refinement`
- `roll`
- `reaction-choice`
- `choice`

The pipeline exposes requests only. `docs/architecture/prompts.md` describes the
ChoiceCoordinator/PromptPort bridge for local Foundry prompts and deterministic test prompts.
`docs/architecture/multiplayer-authority.md` describes the application/socket layer that routes
those same pending requests to the expected active chooser without broadcasting full
`ResolutionState`.

## Child Resolutions

`createChildResolutionState()` creates a child state with:

- parent execution id
- relationship
- source event
- incremented depth
- ancestry
- trigger identity history

It enforces a configurable depth limit and rejects repeated trigger identities already present in
the ancestry. This is not a complete ReactionEngine; it is the guard rail needed before reactions,
triggered actions, and interrupt windows can safely resume parent resolutions.

## Mutation Boundary

Stages before commit must not perform irreversible Foundry document mutation. They may produce
mutation plans and semantic events.

The commit boundary remains `module/resolvers/resolution-transaction-resolver.mjs`, which performs
ordered commits and rollback. Staged action execution now reaches that boundary with the
already-planned `ActionResult`, then commits through `DocumentPersistencePort` instead of
replanning through the compatibility resolver.

## Current Action Wrapper

`module/resolvers/action-pipeline-resolver.mjs` is now the staged action orchestration path for
representative execution slices. `ActionResolver` remains the compatibility facade and shared
planning/helper module for direct callers.

It currently provides:

- `createActionResolutionState()`
- `createActionResolutionPipeline()`
- `planStagedActionResolution()`
- `resumeStagedActionResolution()`
- `executeStagedActionResolution()`

The current stage sequence is:

```text
action.configuration
-> action.targeting
-> action.range
-> action.willing
-> action.draw
-> action.attack-roll
-> action.attack-outcome
-> action.save-roll
-> action.save-outcome
-> action.damage-roll
-> action.damage
-> action.healing
-> action.effects
-> action.payment
-> action.ready-to-commit
```

Planning stops at `ready-to-commit`. Execution then marks `action.commit`, commits the staged
result through `commitPlannedActionResult()` and the transaction/persistence boundary, and records
`action.finalization` on success.

This wrapper can:

- pause for required Action Configuration and resume with responses
- revalidate supplied `ResolvedActionConfiguration`
- pause for target refinement of offered candidates (a required target with none targeted or offered fails with `NO_TARGETS`)
- pause for attack, save, or damage roll results
- preserve completed stage ids across resume
- resolve target, range, attack, save, damage, healing, effect, and payment stages through existing
  domain resolvers
- plan without mutating Actors
- commit through the existing transaction path and `DocumentPersistencePort`
- preserve rollback behavior when a later commit operation fails

## Current Limitations

The staged path intentionally covers representative persisted action slices rather than every future
mechanic. Direct `ActionResolver` callers can still use the compatibility planning/execution API,
and some presentation, document-lifecycle, and generic ActiveEffect responsibilities remain outside
the staged resolver.

The default action pipeline no longer includes an `action.legacy-resolution` stage.

The Roll abstraction is now implemented. `module/helpers/rolls.mjs` defines the serializable
RollRequest/RollResult contracts, `module/resolvers/roll-provider-resolver.mjs` provides provider
selection plus manual/physical/test providers, and
`module/adapters/foundry-digital-roll-provider.mjs` provides the Foundry digital adapter. Digital,
manual, and physical sources feed the same typed `roll` request/result path.

Manual/physical input can now route through the generic Foundry-facing prompt/choice adapter or the
multiplayer authority coordinator. The remaining integration gap is live Foundry runtime QA and
richer UI presentation over the same request payloads. ResolutionState must continue to store plain
request/result data rather than Foundry Roll objects, Applications, callbacks, or pending Promises.

Generic reaction-window execution is now provided by `module/resolvers/reaction-resolver.mjs`.
Reaction state remains plain data under `metadata.reactionWindows`, and chosen reactions create
child `ResolutionState` objects through the existing ancestry/depth guard. The staged action
pipeline now inserts opt-in windows at action declaration and after attack outcome/before damage.
Additional timings should be added as semantic events require them. See
`docs/architecture/reactions.md`.
