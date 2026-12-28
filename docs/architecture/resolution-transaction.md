# Resolution Transaction

`module/resolvers/resolution-transaction-resolver.mjs` is the current ordered transaction boundary
for action execution.

The staged `ResolutionState` pipeline treats this as the commit boundary. Stages before commit
produce plain mutation plans; they should not call `actor.update()` or ActiveEffect document
operations directly.

## Current Flow

```text
mutation plans
-> Actor update transaction operations
-> rollback preflight
-> DocumentPersistencePort commits
-> reverse-order rollback if a later commit fails
```

## What It Does Now

`createActorUpdateTransactionOperation()`:

- turns a mutation plan into a commit operation
- carries live Actors only in transient runtime operations, not in `ResolutionState`
- derives rollback updates from durability `path/from` data or resource-payment `payments`
- accepts custom commit/rollback callbacks for document operations such as condition effects
- accepts an `afterCommit` callback, run only once every operation has committed and never for a
  rolled-back transaction: a condition effect a target mutation ended runs its `effect.ended` Actions there
- accepts a `persistencePort` for typed document mutation
- marks non-noop operations unsafe when rollback data is missing

`executeResolutionTransaction()`:

- refuses unsafe operations before any Actor update is attempted
- commits operations in order
- treats no-op updates as successful
- rolls back already-committed updates or custom rollback operations in reverse order when a later
  commit fails
- reports commit and rollback failures separately

`ActionResolver` currently uses this transaction for:

- target durability damage
- target durability absorption
- target durability healing
- target condition effects
- source resource payment

`ActionPipelineResolver` now reaches the same boundary by committing the already-planned staged
`ActionResult` with `commitPlannedActionResult()` during `action.commit`, without replanning.

Target durability commits still require explicit authority before they become transaction
operations. Target condition-effect commits use the same authority gate.

## Taking A Completed Action Back

`module/adapters/foundry-v14-take-back.mts` is the coordinator's `takeBack` port, on the active GM's client. It keeps the
newest Action's committed operations in memory: `executeResolutionTransaction({onOperations})` hands them over just before
it writes, so the port can also snapshot each creature's effects. Nothing is stored; a reload loses it.

- **One group.** A reaction's commit joins the Action it answers. An Action the authority starts joins the newest one while
  that one's follow-ups still run, or when its id contains the newest one's id. What an effect sets off from an unawaited
  hook (a fall, its Triggers) runs through `follow`: when the effect came or went during the Action, the Action waits for it
  and it joins, also when a prompt holds it up. A user's own Action starts a new group and
  drops the old one. A reaction inside a move or an event (a host record, which has no card) is a group of its own.
- **Undo.** Payments and Hit Points run their own rollbacks in reverse (`rollbackOperations`). Effects go back from the
  snapshot with their ids kept, since Dead and Unconscious are given after the transaction; so do death saves, Hit Points a
  follow-up set, the turn notes that would refuse using the Action again, `mythicPhase` and the Combat's `turnedHostile`. The
  targets of an Action that `ends` spells, tags, statuses or contagions are snapshotted too, and get back what they lost. All writes carry `wildpath.rollback` or
  `wildpath.ended: false`, so no Trigger answers them.
- **Refusal.** Once the follow-ups are written, the values and conditions it would write over are recorded. Any difference
  since, or a creature that is gone, refuses it before the first write.
- **Left alone.** Areas, summons, ended concentration, forced movement, forms and Items with what was put on them
  (`leftInPlace`). A creature that took or left a form with that body's Hit Points (`transform.hitPoints: "form"`) keeps the
  Hit Points it has now. The card keeps the
  list in `flags.wildpath.takenBack`, an optional array of part names.

## What It Does Not Do Yet

ResolutionTransaction does not:

- discover Actors from canvas or world state
- decide who has authority
- own `ResolutionState` lifecycle or pause/resume requests
- reserve resources before reaction windows
- retry socket handoffs
- mutate Items, Combat, Scenes, or Regions
- guarantee database-level atomicity across Foundry documents

It is a best-effort ordered rollback layer over explicit mutation plans. Future Foundry adapter and
socket slices should keep those limits visible rather than treating it as a database transaction.

See `docs/architecture/foundry-persistence-ports.md` for the Foundry V14 adapter and deterministic
test adapter boundary.
