# Prompt And Choice Adapter Architecture

WildPath prompt coordination is the application/presentation bridge for external input that an
already-running `ResolutionState` is waiting on.

```text
ResolutionState.pendingRequests
-> ChoiceCoordinator
-> PromptPort
-> FoundryV14PromptAdapter or TestPromptAdapter
-> correlated plain-data response
-> existing resume/domain validation
```

This layer does not create a new pending-request system. The canonical envelope remains
`RESOLUTION_REQUEST_TYPES`, `createResolutionRequest()`, and `ResolutionState.pendingRequests` in
`module/helpers/resolution-state.mjs`.

## Ownership

`ChoiceCoordinator` lives in application orchestration. It may:

- choose a pending request from `ResolutionState`
- check local authority metadata
- choose a prompt/input port
- normalize prompt-port outcomes
- validate request id, resolution id, request type, and expected response type
- submit the response through the existing resume function

It must not calculate option legality, target eligibility, roll modifiers, spell-slot scaling,
damage-type substitutions, resource payment legality, or action availability.

## PromptPort

`PromptPort` is a small presentation/input port. A port collects local input and returns only plain
serializable data. It must not mutate Actors, Items, Active Effects, resources, targets, or UI-owned
state that becomes part of `ResolutionState`.

Current implementations:

- `module/adapters/foundry-v14-prompt-adapter.mjs`
- `module/adapters/test-prompt-adapter.mjs`

The deterministic test adapter makes staged prompt flows testable without Foundry.

## Foundry V14 Adapter Boundary

The Foundry adapter is infrastructure. It translates an existing request view model into Foundry UI
and translates the submitted form back into the existing response payload shape.

The verified V14 API used for this first slice is `foundry.applications.api.DialogV2.input()`.
`DialogV2` is ApplicationV2-based in Foundry V14, so new prompt UI stays on the current application
stack. The adapter also accepts an injected `DialogV2` implementation for tests.

Foundry Applications, DOM nodes, event listeners, callbacks, Promises, and Foundry Documents must
not enter `ResolutionState`.

## Reused Request Contracts

Action configuration prompts reuse `ActionChoiceRequest[]` discovered by
`discoverActionConfigurationChoices()`. Select-one, select-many, boolean, number, resource,
damage-type, and option requests are rendered from those records. The UI returns values in shapes
the configuration layer already validates, for example `{choices: {"mode": {optionId: "careful"}}}`
or `{choices: {"targets": {values: ["a", "b"]}}}` for select-many choices.

Manual and physical dice use the canonical `roll` pending request and the Roll domain's
`RollRequest`. The prompt adapter may collect a natural d20 result, but
`createRollResultFromManualInput()` validates it and constructs the normalized `RollResult`.
Under its field the prompt says what the roll adds and why it has Advantage or Disadvantage (`metadata.breakdown`,
`requestBreakdown`; see rolls.md) and the least and most its total can be. It never says a DC, which stays on the authority.
With several prompts open, the one on top takes the keyboard's focus when another closes (`focusOpenPrompt`): with the focus
nowhere, Foundry reads the next digit typed as a hotbar key.

Target selection and target refinement may be rendered as a list prompt when appropriate, but
targeting legality remains in the Targeting domain. Full canvas/battlefield interaction belongs to
the TacticalGrid/Target adapter milestone.

Reaction prompts keep the canonical `reaction-choice` options, including their plain semantic
`value`, in the view model. The Foundry adapter shows each option as a dialog button with
its cost (`optionButtons`, 2026-12-27), so one click answers; declining is last and focused, and
closing the prompt declines. A plain `choice` with an option to `keep` (a d20's offers, before the roll and after it) shows its
options the same way (2026-12-30) and answers as its list did. A button returns its option's ID, which the adapter looks up in the
offered control, cloning its value: `{decision: "use", candidateId}` or `{decision: "decline"}`.
When the slot is the only choice a reaction's Action asks, `reaction-resolver` offers an option for
each slot it can use, whose value also carries `configuration: {choices}` (`slotOptions`). The prompt puts them on one line: a
button for the reaction with the first slot, then the others by level (`slotRows`, 2026-12-30), as the action bar does. The child
resolution takes it as its Action's configuration and validates it like any answer. A response
without it (the Always setting) is still asked for the slot.
Missing, unknown, or ambiguous IDs fail at the prompt boundary and leave the request unconsumed.
The form cannot provide its own semantic JSON or derive candidate identity from a label.
Generic `choice` responses retain their existing shape. ReactionResolver's conservative handling
of malformed responses remains unchanged; it never needs to understand `choices.choice`.

Live QA on `69b4675` exposed the previous generic ID decoding of reaction choices, which made a
visible candidate resolve as Decline. Adapter and integration regressions now exercise the real
Foundry prompt decoder with both DialogV2's plain object output and FormData-like input. The
Decline/Accept/Terminate live gate passed on `ddb26f6`.

## Correlation And Staleness

Prompt responses must correlate with:

- resolution id
- request id
- request type
- expected response type

The coordinator rejects mismatched, duplicate, already-accepted, stale, or wrong-type responses
before they are stored. After storage, the owning domain still revalidates meaning. A payment option
selected while a prompt was open can become invalid before resume, and the configuration/resource
layers must catch that before mutation planning.

## Cancellation

Prompt outcomes distinguish:

- a normal response
- an optional choice declined
- a required request cancelled
- prompt failure
- unhandled or remote authority required

Cancelling a required request cancels the resolution before commit-like stages. Declining an optional
choice is a structured response and can allow the resolution to continue when the owning stage
accepts that semantics.

## Authority

`ChoiceCoordinator` still only collects local input. Remote ownership is handled one layer above it
by `module/resolvers/multiplayer-action-coordinator.mjs`.

The multiplayer coordinator routes the same pending request to the expected active chooser, then the
receiving client uses its local PromptPort or RollProvider to answer. The authority validates
resolution id, request id, request type, expected chooser user id, current pending status, and
duplicate/stale state before resuming. See `docs/architecture/multiplayer-authority.md`.

## Sequential And Concurrent Prompts

One resolution may produce several prompts in sequence. The adapter renders whichever existing
request is currently pending, then the coordinator resumes and lets the pipeline discover the next
request.

Multiple resolutions may have pending requests at the same time. The coordinator does not use a
global `currentPrompt`; it uses resolution/request identity.

## Serialization And Mutation

Requests and responses crossing this boundary must be plain serializable data. Non-plain values such
as `Map`, `Date`, class instances, DOM nodes, functions, callbacks, Foundry Documents, Applications,
and Promises are rejected or isolated at the adapter boundary.

Prompt interaction, preview refresh, and response collection must not perform persistent mutation.
Resource spending, damage application, condition/effect changes, and action economy changes remain
behind the transaction/commit boundary.

## Current And Future Consumers

The socket authority router now consumes the same request payloads. The future HUD and Foundry
battlefield target adapter should also consume them directly. They may render them differently, but
must not change their rule semantics or create parallel pending-request contracts.
