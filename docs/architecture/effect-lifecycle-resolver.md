# Effect Lifecycle Resolver

`module/resolvers/effect-lifecycle-resolver.mjs` is the pure bridge between committed condition
effect metadata and later removal plans.

`module/resolvers/effect-lifecycle-commit-resolver.mjs` is the Foundry-facing commit bridge that
accepts supplied Actors, lifecycle events, and explicit authority, then commits any resulting
condition removal plans through `TargetMutationCommitResolver` and `ResolutionTransaction`.

`module/resolvers/concentration-resolver.mjs` can feed this lifecycle path by turning
already-resolved failed concentration save decisions into `concentration.broken` events.

## Current Flow

```text
committed condition ActiveEffect snapshots
+ timeline events
+ concentration break refs/events
-> duration expiry checks
-> concentration break checks
-> EffectResolver condition removal plans
-> target mutation transaction path
```

## What It Does Now

`planEffectLifecycle()`:

- reads condition metadata from `flags.wildpath.conditionEffect`
- normalizes plain ActiveEffect snapshots or Foundry-like effect documents
- maps duration metadata into the existing combat-timeline duration helper
- supports source/target turn-start and turn-end expiry, round expiry, combat/rest units, and
  already-expired durations
- matches concentration breaks by source/origin refs or actor refs
- respects `breakRemovesEffect: false`
- returns condition removal mutation plans instead of mutating Actors or ActiveEffects
- de-duplicates duration expiry and concentration break into one removal plan per effect

The returned `conditionEffect` mutation plans can be committed by
`TargetMutationCommitResolver`/`ResolutionTransaction` when a Foundry adapter supplies target
Actors and explicit authority.

`executeEffectLifecycleCommit()`:

- runs `planEffectLifecycle()` for supplied target Actors
- builds a target Actor lookup from opaque `actor:` and `uuid:` refs
- refuses mutation commits without explicit GM/authority data
- batches committed condition removals through the existing transaction path

`WildPathCombat#_onStartTurn()` currently adapts Foundry's managed post-update turn-start
lifecycle into a semantic `turnStart` event, recovers turn resources on `combatant.actor`, and asks
`EffectLifecycleCommitResolver` to remove expired condition effects for that Actor. `wildpath.mjs`
continues to adapt combat-end events.

An effect with a V14 duration (`duration: {value, units, expiry}`) also ends by V14's own registry: WildPath sets
`CONFIG.ActiveEffect.expiryAction` to `"delete"`, so when it runs out the active GM deletes it once (with its
`effect.ended` Triggers) instead of leaving it on the creature marked `duration.expired`. The one remaining reader of
`duration.expired` is the turn-start lifecycle above: a condition effect stored already marked expired (from a world
saved before this setting) counts as ended, so its Actor's next turn start removes it. V14 marks the effect's own
`duration`, never the copy in `flags.wildpath.conditionEffect.duration` that WildPath's timed conditions carry, so the
lifecycle reads the mark from the effect itself, whatever that flag's duration says. What a fight's end or a removed
Combatant does to effects counted in rounds is in combat-timeline.md, "Rounds after a fight".

A drag shows a copy of the Token, and Foundry registers the effects of that copy's creature too when the Token is unlinked.
Such an effect was deleted twice in one batch as it ran out. The second deletion failed the batch: the effects after it never
ended, and the other clients were not told of those before it. `WildPathTokenDocument#_onDeltaMaterialized` takes a copy's
effects out of the registry again (2026-12-31).

## What It Does Not Do Yet

EffectLifecycleResolver does not:

- roll concentration saves
- decide whether a concentration check is required
- compute concentration DCs
- decrement and persist remaining duration counters
- create chat output or UI prompts
- apply generic non-condition ActiveEffects

Those remain future resolver slices. The pure planner only converts already-known
timeline/concentration events into explicit condition removal plans; the current Foundry Combat
adapter supplies managed turn-start events, and ConcentrationResolver supplies break events after a
concentration decision is already known.
