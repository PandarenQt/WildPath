# Topology-Aware Movement Paths

WildPath movement is ordered mechanical travel through the TacticalGrid, not endpoint distance.
This foundation is pure domain code and does not move Foundry Tokens.

## Scope

Implemented:

- `MovementPath` plain-data route contract.
- complete `TokenGridFootprint` reconstruction at every anchor.
- square and hex ordered adjacency validation.
- per-transition cost breakdown with a runtime policy seam.
- occupancy and transition legality policy seams.
- integration with the existing movement budget helpers.
- distinct route validity, route cost, and affordability results.
- Foundry Token movement vertical slice implemented through the V14 TokenDocument pre-movement
  lifecycle, `moveToken` observation, active-GM authority, and post-movement budget commit.
- Foundry Token footprint resize operations are distinguished from locomotion and validated as
  zero-spend footprint transitions.
- generic AutomationEvents for verified completed routes, with full-footprint transitions and
  a pure progress model that distinguishes actual prefixes from approved routes.
- production checkpoint/pause/stop observation, completed-prefix payment, same-subpath continuation
  correlation, and live-verified movement/reaction synchronization.
- an explicit [staged movement intent](staged-movement.md) with before-transition reaction windows,
  logical footprints for nested attacks, suffix revalidation, and final position/payment transaction.
  This entry point is live-confirmed (the six-case Quench gate and three two-browser cases; see
  [staged-movement.md](staged-movement.md)).
- [before-step reactions in native drags](#before-step-reactions-in-native-drags): each step's
  `movement.transition-proposed` reactions resolve inside that step's checkpoint approval, with Foundry's
  own ruler and per-step animation. Live-verified on 14.369 in two browsers.

Deferred:

- auras, hazards, and Regions.
- terrain, squeezing, ally/enemy occupancy, and mode-specific collision rules beyond supplied
  policy functions.
- new-subpath continuation, and durable handoff/reload recovery.

## Up and down (owner's Q185, 2026-12-31)

Height is a direction like the two across: a willing creature pays for it, and leaves a creature's reach by it.
- **Path.** The path of a voluntary move carries `levels`, the grid-high cubes the creature fills at each anchor
  (`footprintLevels`), so two anchors may lie over one field when their levels differ. Each reconstructed footprint has its
  own, so reach, spaces, Frightened and the areas' `bars` judge every step at its own height. A step goes up or down one grid
  space at most, alone or along with a step across: Foundry's `getCompleteMovementPath` gives them so. The paths of forced
  moves and teleports carry none: a fall, a push, a lift by a spell and a carried creature's rise are no steps, cost nothing
  and provoke nothing.
- **Cost.** `stepSpaces` prices a step by the Scene's own rule for diagonals (`grid.diagonals`), as Foundry's measuring does
  and so as its ruler shows: by default a step along and up is one space, 5 feet, not two. Steps across follow that rule too.
  A rule that alternates (5-10-5) counts on over the turn: a transition keeps its running count (`diagonals`), and a new move
  starts from the Token's `movementHistory`. The rest is as for any step: the movement mode chosen on the Token gives the Speed
  and its multiplier, and Difficult Terrain at the height the step ends at, a dragged creature and Dash count.
- **Whole feet.** Under a rule with fractions the whole move is rounded down, never each part of it
  (`movementPaymentFromEvaluation`).
- **Every way in is one.** The Token HUD's height, the elevation keys, a drag and a route all write a movement operation. The GM's
  changes in a fight cost feet as the GM's drags do. A Token left set to fly or burrow when its creature has lost that Speed is prepared
  as one that walks (`WildPathTokenDocument`, `lacksModeSpeed`); the authority still refuses a flight without a Fly Speed. Free: the Token's settings window (Foundry's displacement), Teleport (Blink),
  an Undo, a fall and a landing, and anything outside a fight. A change that stays within one grid space is no step.
- **Stairs.** A Region that changes the Level moves the creature on by its own movement mode, so the height it climbs costs feet as
  any climb. Foundry's Teleport Token Region is free.
- **A Region's edge inside a space.** Foundry stops a Token where it crosses the edge of a Region that acts on it. When that is
  still in the space the Token stands in, the operation passes no transition (`inPlace` on it): it is approved, costs nothing and
  opens no reaction, and the operation after it takes the step.
- **Checkpoints.** Each grid space up or down is one of its own (below), so a reaction can stop a rise halfway.
- **A Region's edge on a slant.** Foundry adds a waypoint where a move enters or leaves a Region that changes movement, midway in a
  step. Its height can round to the next space while its place does not; `withinStep` leaves it out, so the step stays one.

shortcut: Foundry's ruler counts such a waypoint as a step, so on a slant into Difficult Terrain it may show 5 feet more than is
charged.
shortcut: looking for a way (`plannedStepFeet`) counts each diagonal of an alternating rule as one and a half.

## Undoing a move

Foundry's Ctrl+Z sends the Token back as a `displace` waypoint with method `undo`, a teleport (2026-12-27). The authority
matches it to its records: the Token's last move, made by the same user, ending where the Token stands now, and starting
where the undo returns to. A Player's undo is approved only then, and is refused once something has answered the move:

- a reaction offered on one of its steps, used or declined;
- an area it entered, left, moved in, pressed or carried over a creature;
- another creature it dragged, carried or drove along (the carry adapter's `tookAlong`, which waits for a carry under way);
- in an encounter, any Action declared or started since, or a new turn in the mover's own encounter.

The refusal comes in the preparation, before Foundry's update, so nothing is written. The GM's undo is never refused.

Once the undo commits, what the move paid is taken off `movement.spent`, once, and only in an encounter and in the turn it
was paid in. Each operation keeps what it paid (`paidFeet`) and whether it is `undone`, so the move before can be undone next.

In an encounter most moves are held at a checkpoint each step, which Foundry keeps as one undo a step. The mover's client
joins them in its Token history (`joinMoveHistory`), so one Ctrl+Z takes back the whole move (not on a gridless Scene, below). Where another change
came between two steps, they stay apart: each Ctrl+Z then takes back, and gives back, its own steps. The Token layer runs one
undo at a time (`foundry-v14-undo-queue.mts`), so a second Ctrl+Z is judged once the first is done. The records are
session-local, so a Player's move made before the active GM reloaded or changed can't be undone. When the GM undoes
their own move, whoever it took along (a vehicle's riders, one dragged or carried) goes back with it: the carry adapter puts
their moves into the undo entry of the mover's (`undoneTogether`). Those another user's move took along are on no undo list. A
mount's rider goes back with it too (companions.md, Mounts).

## Canonical Path

`module/helpers/movement-paths.mjs` represents a route as serializable data:

```js
{
  type: "MovementPath",
  anchorConvention: "anchors-include-origin",
  topology: "square",
  size: "medium",
  origin: {x: 0, y: 0},
  anchors: [{x: 0, y: 0}, {x: 1, y: 0}, {x: 2, y: 0}],
  footprintDefinition: {size: "medium", topology: "square", offsets: [{x: 0, y: 0}]},
  movementKind: "voluntary",
  movementMode: "walk",
  metadata: {}
}
```

The anchor convention is explicit: `anchors` includes the origin. `[A, B, C]` means:

```text
A -> B -> C
```

with two transitions. `[A]` is a valid zero-cost route. Repeated consecutive anchors such as
`A -> A` are invalid.

The path stores anchors plus the footprint definition instead of storing every full footprint.
Callers receive all reconstructed footprints from `evaluateMovementPath()`.

## Full-Footprint Flow

Movement legality uses the complete moving creature footprint:

```text
anchor
-> footprintDefinition
-> TokenGridFootprint
-> occupancy policy
-> transition policy
-> next anchor
```

On squares a Token's anchor is the space nearest its corner, as Foundry reads it: Foundry stops a Large Token a pixel short
of a wall under its middle.

The anchor is only the compact coordinate needed to reconstruct the full footprint. A Large square
creature shifting one field still costs one anchor transition, but its full 2x2 footprint is checked
for blocked or occupied fields.

## Cost Flow

Movement cost is route-based:

```text
ordered transition
-> step-cost policy
-> transition breakdown
-> total route cost
-> existing movement budget
-> affordability
```

The evaluator does not use `fieldDistance(origin, destination)` or `footprintDistance(origin,
destination)` for cost. Those remain range/reach metrics. Detours therefore cost the actual ordered
route, not the direct endpoint metric.

Default costs:

- field measurement: one field per adjacent transition.
- distance measurement: one grid distance per adjacent transition.
- teleport: zero normal movement budget cost.

Callers may pass a `stepCostPolicy` to express terrain or mode costs. The policy is a runtime
dependency and is not stored in the path or result. Invalid policy costs such as negative, `NaN`, or
infinite values produce structured failures.

## Valid, Cost, Affordable

The result separates three questions:

- `valid`: can the ordered route mechanically be traversed?
- `cost`: how much the route costs under the current measurement mode.
- `affordable`: whether the supplied or derived movement budget can pay the cost.

A result can therefore say:

```text
valid = true
cost = 35 ft
affordable = false
budget = 30 ft
```

This allows preview and HUD layers to explain a valid but unaffordable route without recalculating
movement.

## Movement Kinds

`movementKind` stays separate from `movementMode`.

- `voluntary`: validates ordered adjacency and spends ordinary movement budget when affordable.
- `forced`: validates route topology and policy seams, but does not spend ordinary movement budget.
- `teleport`: permits non-adjacent destination anchors, does not spend ordinary movement budget, and
  still reconstructs/validates destination footprints.

A Foundry move is `voluntary` unless its operation says otherwise (`wildpath.movementKind`). A V14 movement action
that teleports (Displace, Blink: `CONFIG.Token.movement.actions.<action>.teleport`) is a `teleport`.

A Player's client may claim no `forced` or `teleport` move, with two exceptions: their undo (above), and Foundry's Teleport
Token Region behavior on one Scene, which V14 runs on the walking user's client (`isTeleportRegionMove`). The authority
approves it when every waypoint is `displace`, the Token's committed place is in a Region with that behavior enabled, and
the landing is in one of the behavior's destinations on that Scene.

`movementMode` remains an identity such as `walk`, `fly`, `swim`, `climb`, `burrow`, or `teleport`.
The generic path helper does not hardcode terrain or medium-specific rules for those modes.

Foundry Token operation semantics are separate from these domain movement kinds. A V14 Token update
can be a translation, a footprint resize, or a combined translation plus footprint transition. The
Foundry adapter records that infrastructure classification in MovementIntent metadata; it does not
add `resize` as a WildPath `movementKind`.

## Policy Seams

`evaluateMovementPath()` accepts pure runtime policies:

- `occupancyPolicy`: validates a reconstructed footprint at an anchor.
- `transitionPolicy`: validates a movement step from one footprint to the next.
- `stepCostPolicy`: returns the cost of a transition.

The Foundry movement authority supplies the runtime's own for voluntary movement: creatures' spaces
(`creatureOccupancyPolicy`), Frightened (`directedMovementPolicy`), a lasting area's bars (`areaBarPolicy`, areas.md;
composed with Frightened's, the first refusal winning, and judging the GM's drags too) and Difficult Terrain
(`difficultTerrainPolicy`, with `creatureSpaceTerrainPolicy`). They can later express walls, squeezing, or movement-mode restrictions. They are not persisted inside `MovementPath`, and the
returned result contains only plain data.

## Budget Integration

The existing movement budget helper remains authoritative:

```text
createMovementCapability()
-> deriveMovementBudget()
-> evaluateMovementPath()
-> measureMovementPath()
-> spendMovementBudget()
```

The path layer produces ordered route cost and delegates budget semantics to `movement.mjs`. It does
not introduce `movementUsed`, `remainingMovement`, `movementPoints`, or any duplicate mutable
movement state.

### Movement modes (2024)

Decided by the maintainer on 2026-10-14: 2024 rules.

- **Speeds.** A creature has a walking Speed, which is the movement maximum. Other Speeds come from
  `GrantMovement` on its active features, gear and effects (the fastest grant per mode). They are
  prepared as `system.speeds`, for example `{walk: 30, fly: 60}`.
- **The mode of a move.** It is Foundry's movement action of the move's last waypoint (V14 waypoints name
  the action that reached them).
- **One move across modes.** Movement is a counter that stores what was spent this turn. What remains in a
  mode is that mode's Speed minus what was spent, the 2024 rule for switching Speeds. After flying 35 ft
  with fly 60 and walk 30, 25 ft of flight remain and no walking.
- **Modes without a Speed** (`helpers/movement-modes.mts`):
  - Swimming or climbing without that Speed uses walking Speed, and each foot costs 2.
  - Crawling always costs 2 per foot.
  - Jumping moves at walking Speed, as far as the creature jumps ("Jumping", below).
  - A Prone creature can only crawl: its willing walk, jump, swim or climb is budgeted as a crawl (`willingMode`,
    2026-12-27), for the authority and the feet left of click to attack. In an encounter its flying or burrowing is refused
    (`MOVEMENT_PRONE`), with Stand Up named. Outside one it is as free as any move.
  - A mode's extra feet and Difficult Terrain's add up, they don't multiply (2026-12-27): a crawl through it costs 3 per
    foot. `voluntaryMovementPolicies` divides the terrain's extra by the mode's multiplier, which the payment applies to the
    whole step. The ruler adds the same extra feet through Foundry's `getCostFunction` of walk, jump, crawl, swim and climb.
  - Flying or burrowing without that Speed is refused (`MOVEMENT_MODE_NOT_SUPPORTED`).
  - An action WildPath does not know, such as Foundry's blink, moves at walking Speed.

**Jumping** (`adapters/foundry-v14-jump.mts`, 2026-12-28). In an encounter each run of `jump` steps is one jump, and one that
goes too far is refused (`MOVEMENT_JUMP_TOO_FAR`): as many feet as its Might score after 10 feet on foot right before it
this turn (`TokenDocument#movementHistory`, which Foundry clears as the turn starts), half as many without. A GM's drag jumps
as far as they like, so a stat block's own leap is theirs to judge. Modifiers change it: `jump.distance` (feet),
`jump.multiplier` (2: doubled), `jump.agility` (its Agility score when higher), `jump.standing` (no run-up), and `jump.leap`
(once a turn, a jump of up to that many feet spends at most 10 feet of movement: the 2024 Jump, Boots of Striding and
Springing). The ruler says when a jump is too far and counts what a leap saves.

A jump goes over the ground (2026-12-30): its steps pay no Difficult Terrain (`JumpCheck.jumping`), and a step that ends in the
air (`overGround`: the next waypoint is a jump too) is given to the lasting areas as `position.airborne`, so one that lies on
the ground (a band without height, or a pit: a `depth` or a trigger that makes it `fall`) is neither entered nor moved in until
the jump lands (`areaCovers`). An area with height (a cloud, a web) still acts on it. The ruler tells the same. A jump stopped in
the air (a reaction, a cloud) comes down where it stopped and enters what lies on the ground there (`landStoppedJump`). A Prone
creature's `jump` is a crawl: it goes over nothing.

**The Jump action** (`applications/jump.mts`) asks for a click on the landing place (`jumpLanding`): within the jump's length and
the movement left, free, and with no wall, creature or barred edge on the straight way (`straightWay`, over the same spaces the
authority judges: `getCompleteMovementPath`). A creature its player can't see is not told of; the authority refuses that move, as it
does a drag. A rider has no Jump: it goes where its mount goes. It then moves the Token by
`jump`, and the authority judges that move like a drag. Outside an encounter it goes the running distance. After landing in
Difficult Terrain it rolls Acrobatics, DC 10, or its creature falls Prone (2024).
With the `bonusActionJump` world setting (Baldur's Gate 3, off by default) the Action costs a Bonus Action and gives a `jump.leap`
of 15 feet and 1 m for every 2 points of Might above 10 (`bonusJumpDistance`) until the creature moves; its player's client waits
for that effect, then jumps. As a leap is once a turn, a second jump past 10 feet that turn goes only its 2024 length: the hint names that length (`JumpCheck.leapt`), and the click
says so before the Bonus Action is spent. A drag by `jump` keeps the 2024 length.
Grease, Spike Growth and other areas their text puts on the ground are converted lying flat (areas.md, "Elevation").
shortcut: high jumps are not judged, nor a drag's landing in Difficult Terrain.
Not checked live.

Live (two browsers, 14.369): Player1's flyer (a 60-ft fly Speed from a Wings feature) flew 35 ft and then
could not walk ("Movement exceeds the available movement budget"), but could fly 5 ft more (spent 40). A
walker's flight was refused ("This creature has no fly Speed"), and its 10-ft swim spent 20.

Not yet: a single drag that changes mode midway is measured in the mode of its last step.

## Foundry Token Movement Vertical Slice

Normal Foundry Token movement now enters WildPath at
`WildPathTokenDocument#_preUpdateMovement()`. Foundry has already determined the final movement
waypoints at that lifecycle point, so WildPath treats the operation as approve/reject only.

The runtime flow is:

```text
TokenDocument#_preUpdateMovement
-> build plain MovementIntent
-> active-GM authority over the disclosure-routed transport (intent on the bus, approval targeted)
-> authoritative Scene/Token/Actor reconstruction
-> TokenDocument#toObject(true) source state and full origin footprint validation
-> prepend the authoritative Token origin to the requested Foundry waypoints
-> TokenDocument#getCompleteMovementPath()
-> merge each Foundry waypoint with the translation origin dimensions
-> FoundryV14TacticalGridAdapter#tokenToFootprint(token, {position, size})
-> canonical TokenGridFootprint anchor
-> MovementPath anchors including origin
-> evaluateMovementPath()
-> approve or reject
-> Foundry applies the Token update
-> moveToken hook after the update workflow concludes
-> await TokenMovementOperation.finished === true
-> active-GM source footprint and observed route verification
-> reconcile started/transition/completed AutomationEvents
-> budget commit
```

`TokenDocument#getCompleteMovementPath()` expands the direct path between supplied waypoints; it
does not infer the Token's current position as an implicit first waypoint. The adapter therefore
supplies `[authoritative origin, ...requested waypoints]` to Foundry before conversion. Supplying only
`[destination]` would leave a multi-square segment unexpanded and correctly fail WildPath adjacency.
Explicit teleport operations skip this expansion: their supplied endpoints are discontinuous jumps,
and intermediate traversed fields must not be invented.

The MovementIntent may carry Foundry x/y waypoint data because that is the client proposal. That
data stops at `module/adapters/foundry-v14-movement-adapter.mjs`. The resulting `MovementPath`
contains only topology anchors, footprint definition, movement kind/mode, and plain metadata.
MovementIntent also preserves Token footprint state supplied by Foundry (`width`, `height`,
`depth`, and `shape`) on origins, destinations, and relevant waypoints. That state is used for
stale-state and completion verification; pixel coordinates still do not enter `MovementPath`.

These representations have distinct responsibilities:

| Representation | Responsibility |
| --- | --- |
| Foundry Token `x/y` | Infrastructure placement state |
| `TokenGridFootprint` | Tactical occupied-space state |
| `MovementPath` anchor | Canonical tactical route state |

Locomotion must never assume a multi-field Token is a point. Neither `pointToField(intent.origin)`
nor `pointToField(waypoint)` necessarily identifies its full-footprint anchor. One-field Tokens
previously hid this mismatch because the two fields coincided. Every Token now uses the same path:

```text
Foundry waypoint
-> complete Token spatial state
-> TokenGridFootprint
-> canonical anchor
-> MovementPath
```

`tokenFootprintAtMovementState()` is the shared adapter helper for translation origins, waypoints,
resize endpoints, and completion verification. Pure translation merges each waypoint with
the authoritative origin state, preserving `elevation`, `width`, `height`, `depth`, and `shape` when
omitted. An intermediate `{x, y}` waypoint cannot fall back to a Medium footprint. Explicit
dimension changes in completed translation waypoints are rejected as `UNSUPPORTED_TOKEN_OPERATION`;
mid-route resizing remains outside this contract. Size selection and occupied-space adaptation
reuse the existing provider and TacticalGrid adapter without orientation or size-specific movement
geometry.

Large square footprints remain four fields, Large hex footprints three, and Huge hex footprints
seven. Occupied field count affects spatial legality, never the locomotion cost multiplier. On a
5-ft grid, one adjacent anchor transition costs 5 ft (`30 -> 25`) and two cost 10 ft (`30 -> 20`).

Authority never trusts the client origin, route legality, affordability, or cost. The active GM
re-resolves the current Scene, Token, Token Actor, Token anchor/footprint, movement resource, and
grid scale before evaluating. It reconstructs the client origin and authoritative source origin as
full footprints, comparing topology, canonical anchor, canonical occupied-field sets, elevation,
width, height, depth, and shape. Missing client dimensions that are present in the source also fail
validation. Different pixel coordinates representing identical tactical state remain valid; stale
position or dimensions return `ORIGIN_MISMATCH` before route evaluation or spending. Rejections
carry plain client/authority states, anchors, field keys, and dimension mismatches through the
approval response for diagnostics. An unavailable source read fails explicitly instead of falling
back to prepared Token state.

Movement route adjacency is not the same primitive as footprint connectivity. Square footprint
connectivity and boundaries continue to use edge-adjacent fields, while square movement steps use
the existing distance-adjacent field set so a one-square diagonal is a valid 5 ft step under the
default distance model. Hex movement still uses the six neighboring hexes.

Budget is not spent during approval. `TokenDocument#_onUpdateMovement()` is Foundry's protected
movement update post-processing method and is too early for WildPath's authoritative final-position
budget check. Normal movement accounting therefore starts from Foundry's `moveToken` hook, which V14
documents as firing after conclusion of the update workflow on all connected clients. The hook
adapter snapshots the source position before yielding. A checkpoint with passed and pending
waypoints proves a partial observation immediately; final completion still requires
`TokenMovementOperation.finished === true`. Public `pauseToken` and `stopToken` hooks snapshot
`document.movement` and require the corresponding `paused` or `stopped` state.
A correlated stopped state already present at `moveToken` entry is captured there too. A later
false `finished` result cannot reconstruct a stop from a newer `document.movement`; the stop hook
owns that observation's synchronous snapshot.

Because `moveToken` fires on all clients, only the client that owns the approval record as the
selected authority commits. In normal active-GM play this is the active GM. The player observes the
same hook but ignores completion because the selected authority is remote. The active GM correlates
the observed completion to the approval record by movement id plus Scene/Token identity, uses the
hook's updated Token document as the local authoritative observation, reads the underlying source
state with `TokenDocument#toObject(true)`, evaluates the full Token footprint at that explicit source
position through `TokenDocument#getOccupiedGridSpaceOffsets(position)`, confirms that anchor matches
the verified prefix destination, and only then commits the newly completed
`economy.movement` spend through `ResourceResolver` and `DocumentPersistencePort`. Duplicate
observations for the same route are serialized and do not spend twice, including concurrent
increasing prefixes. The existing `MOVEMENT_COMMIT` socket path may retry locally verified unpaid
cost; it cannot establish progress or pay an approved but unobserved route. It retains sender
binding: client payload `sourceUserId` is treated as a claim and must
match the envelope sender and the approved movement initiator before any document resolution or
persistence work occurs.

Source-position reads are used for origin authority as well as completion verification. Live V14 QA
showed that during `moveToken`, prepared `document.x/y` and zero-argument occupied-space queries may still
describe the pre-move position, while `document.toObject(true)` contains the persisted destination.
Ordinary TacticalGrid calls continue to use prepared Token state unless a caller provides an
explicit position.

Pure Token footprint resize follows the same Foundry lifecycle, but it does not become a
MovementPath. The adapter classifies a zero-cost V14 footprint change, such as a `config`
`displace` operation from 1x1 to 2x2, as a Foundry `resize` operation. The active GM verifies that
the authoritative Token source state still matches the proposed origin state, resolves the proposed
destination through the TacticalGrid adapter (its size's footprint, or its own rectangle on squares), approves
with `consumesBudget: false`, and verifies the completed source state before marking the operation
committed. No `economy.movement` resource mutation is planned for pure resize, including when the
Actor has little or no movement remaining.

Combined translation plus footprint transition is represented distinctly as
`translation-resize`, but is not yet mechanically resolved. The current slice rejects that operation
with a structured unsupported-operation code rather than treating the resize as free movement or
charging the footprint change as travel.

Foundry's measured movement cost/distance/spaces are not used as WildPath mechanical cost in this
slice. They remain useful future diagnostics or terrain/cost inputs, but WildPath cost currently
comes from `evaluateMovementPath()` over the complete ordered anchors.

## Serialization And Boundaries

`MovementPath` and its evaluation result are JSON-round-trippable. They contain no Foundry
Documents, Tokens, Scenes, canvas coordinates, UI handles, sockets, or policy functions.

The Foundry movement adapter translates:

```text
Foundry Token movement proposal
-> complete Token spatial states
-> TacticalGrid TokenGridFootprints
-> canonical GridField anchors
-> MovementPath
-> authoritative WildPath validation/cost
-> active-GM approval
-> Foundry Token movement
-> active-GM movement-budget commit
```

The pure domain remains the mechanical authority for ordered path semantics.

## Movement Progress And Semantic Facts

`module/helpers/movement-events.mts` implements `MovementProgress`, `createMovementProgress()`,
`advanceMovementProgress()`, `completedMovementPrefix()`, `movementPaymentDelta()`, and
`diffMovementFootprints()` as pure TypeScript. Its tracked `.mjs`
output is emitted by `npm run build` for Foundry and Node; see [TypeScript migration](typescript-migration.md).
It uses `createAutomationEvent()` and the existing event/trigger contracts, with no separate event bus.

An approved evaluation creates pending progress and emits nothing. Progress stores the approved
path, ordered transitions and full footprints, completed transition count, actual footprint,
cumulative cost, source references, authority, and a status of `pending`, `moving`, `paused`,
`interrupted`, or `completed`. An observation explicitly identifies its completed prefix and must
supply that prefix's actual footprint. Only newly observed transitions generate facts. Stale or
duplicate prefixes do not replay events. Completion requires the entire approved route.

For approval `A -> B -> C -> D`, interruption after two steps yields only `A -> B` and `B -> C`
transition facts, then `movement.interrupted` with actual destination C, approved destination D,
completed cost, and suffix `C -> D`. It emits neither a C-to-D transition nor completion. Paused
progress may continue; interrupted/completed records are terminal. `resumable` is descriptive
interruption data for a future authorized continuation, not permission to rewrite a terminal record.
The pure model calculates the payment delta; the authority commits it through ResourceResolver.
It does not invoke Foundry pause/resume methods. A constrained stop at the last approved waypoint
may have an empty remaining suffix; without successful completion evidence it is still interrupted.

Each transition carries full before/after `TokenGridFootprint` endpoints and deterministic
`leftFields`, `enteredFields`, and `retainedFields`. Deltas use sorted unique topology-aware field
keys. Large square movement can leave two fields and enter two while costing one 5-ft transition;
Large hex movement retains its three-field footprint. Occupancy changes never multiply cost.

In production the GM reconstructs the observed operation's route using the same footprint-aware
adapter, compares its ordered anchors against approval, and verifies the saved destination's full
footprint. The approval retains `foundryOriginState` outside the domain path so completion uses the
same authoritative placement/dimensions even when the accepted client origin had different pixels
representing the same footprint. A matching destination alone cannot establish transition facts;
completion does not fall back to `movement.destination` when observed route waypoints are missing.
Route disagreement
returns `COMPLETION_ROUTE_MISMATCH`; no semantic batch or ordinary payment is generated by that
observation. Facts describe verified locomotion independently of payment success, so a later
payment retry does not emit them again. See [events and reactions](events-and-reactions.md) for
payloads and the public observer hook.

### Verified V14 Lifecycle And Production Interruption

Events are **retrospective** facts about a verified prefix. Checkpoint or pause observation emits
`movement.started` once and only newly completed `movement.transition` events. Pause is nonterminal
and emits no interrupted/completed event. Stop emits `movement.interrupted` once with the actual
destination, cost, and remaining suffix. A linked final completion emits only the remaining
transitions and `movement.completed`. Approval emits nothing. These informational events do not
open pre-step reaction windows or control Foundry movement.

Official V14 API references and the selected boundaries:

| API | Use / limitation |
| --- | --- |
| [TokenDocument](https://foundryvtt.com/api/v14/classes/foundry.documents.TokenDocument.html) | `_preUpdateMovement` approves/rejects the final route; `getCompleteMovementPath` expands explicit waypoints; `toObject(true)` and explicit occupied-space queries verify source footprints. |
| [moveToken](https://foundryvtt.com/api/v14/functions/hookEvents.moveToken.html) | Post-update observation on all clients; only selected authority reconciles facts. |
| [TokenMovementOperation](https://foundryvtt.com/api/v14/interfaces/foundry.documents.types.TokenMovementOperation.html) | `finished` confirms whole-chain completion. False/rejection/missing confirmation alone is ambiguous and proves no prefix. `chain` is an ordered array of prior IDs; `subpathId` and `split` identify continuation boundaries. |
| [TokenMovementSectionData](https://foundryvtt.com/api/v14/interfaces/foundry.documents.types.TokenMovementSectionData.html) | Ordered `passed` waypoints prove the current operation segment after update. `pending` waypoints remain plans. Foundry measured cost never replaces approved WildPath cost. |
| [pauseToken](https://foundryvtt.com/api/v14/functions/hookEvents.pauseToken.html), [stopToken](https://foundryvtt.com/api/v14/functions/hookEvents.stopToken.html), [TokenMovementData](https://foundryvtt.com/api/v14/interfaces/foundry.documents.types.TokenMovementData.html) | The document-only hooks obtain ID, chain, subpath, state, user, origin, and passed section from `document.movement`, then snapshot the source footprint synchronously. |
| [recordToken](https://foundryvtt.com/api/v14/functions/hookEvents.recordToken.html), [TokenMovementHistoryData](https://foundryvtt.com/api/v14/interfaces/foundry.documents.types.TokenMovementHistoryData.html) | History may be recorded or cleared; this notification alone is not proof of an individual completed tactical step. |

The official versioned API pages identify V14.365. Read-only inspection of the installed official
V14.367 `client/documents/token.mjs` resolved lifecycle ordering: each checkpoint commits its passed
section; pause retains pending; stop clears pending but retains the operation identity and passed
section; continuation submits a new update with a new ID and the prior ordered chain. This source
observation is not live WildPath QA. No private pause/stop/continuation implementation is invoked
or copied into WildPath. The public seams above remain the integration boundary.

The authority retains one root approval and a private operation-to-root index scoped by Scene and
Token. Each continuation must name the entire observed prior chain, retain the root subpath, and
have `split === false`. Its authoritative origin, full footprints, remaining route, Actor UUID,
movement kind/mode, and step costs must agree with the original suffix. The original measurement
mode remains fixed. Missing links, unobserved prior operations, changed subpaths, or a split fail
closed. Stopped/completed records cannot resume; a new independent move needs a new approval.

Each operation stores its starting transition index. The translated passed segment is matched at
that exact index, so loops such as `A -> B -> A -> B` retain all three transitions. Passed waypoint
movement/subpath IDs must agree with the operation. After validating identity and ordered route,
strictly older prefixes are ignored before comparing the observed source to that prefix's footprint:
a delayed historical callback may capture newer source data. No facts, payment, or debt retry occurs.
Same-count and advancing observations still require the actual full source footprint to equal
the approved footprint at that count; matching a final anchor or an unfiltered history entry is insufficient.
History recording/clearing is not observed: unrelated recorded or unrecorded history cannot prove
the current prefix. Malformed evidence returns a typed diagnostic without facts or payment.
Prefix mismatch diagnostics include lifecycle, operation/root IDs, chain/subpath, observed and
authoritative counts, observed anchors, and observed/expected/authoritative footprints as plain data.

Partial payment uses this invariant in the approved measurement mode:

```text
verified cumulative prefix budget cost - already committed prefix cost = new payment
```

The existing adapter converts that delta to the Actor resource amount (fields multiply by grid
distance). Forced movement/teleport have zero budget cost. A per-root serial queue coordinates
observations, continuation approval, and retries; increasing prefixes wait their turn rather than
being dropped as duplicates. Lower verified prefixes are ignored, with no refund or replay.
Progress and facts advance before observer delivery. Only successful persistence advances paid
cost/count. Failure retains the verified prefix and an explicit unpaid debt; a later observation or
sender-bound socket retry pays only that debt, without re-emitting facts. Observer exceptions do not
prevent payment. These records are session-local; authority handoff/reload does not reconstruct them.

`game.wildpath.movement.getMovementProgress({movementId, sceneRef, tokenRef})` returns a separate
plain snapshot: root movement ID, operation IDs, approved/completed/remaining transition counts,
actual destination/full footprint, status, cumulative movement cost, committed movement cost,
paid transition count, measurement mode, and payment failure. Scene/Token UUID strings may be used
as refs. Mutating this snapshot cannot change accounting. No new mutable record map is exposed.

Forced movement generates the same events with `movementKind: "forced"`, evaluated travel cost,
and zero ordinary budget cost. Teleport emits supplied jumps with `discontinuous: true` and endpoint
field deltas only. Pure resize retains `TokenFootprintTransition`, produces no movement progress or
locomotion events, and spends nothing. Combined translation/resize remains unsupported.

## Regression Coverage And Live QA

`test/foundry-token-movement-runtime.test.mjs` exercises the production Token lifecycle, serialized
player-to-active-GM intent, real movement/TacticalGrid adapters, source completion, and payment. The
hex contract fixture deliberately separates placement fields from occupied-space anchors and uses
odd-row offset/cube conversion. All six directions are covered from both row parities. It models
the documented occupied-space API contract, not Foundry's renderer or drag implementation.

Coverage includes Medium square/hex, Large square/hex, Huge hex, dimensionless intermediate
waypoints, stale origins/dimensions, source/prepared disagreement, duplicate completion, and
resize followed by movement on a synthetic Token Actor. Pure resize remains zero-cost and mixed
translation/resize remains unsupported.

The maintainer confirmed prerequisite Foundry V14 QA passed for Large hex one-step movement
(`30 -> 25`), Large hex two-step movement (`30 -> 20`), and Large square one-step movement
(`30 -> 25`) on baseline `17858525f060c097763bc782e95ecced08c88afc` before this milestone began.
The maintainer also confirmed the completed semantic observer on baseline `f47ef23034be2291d4ee25820041fb99891257da`:
Large hex two-step `30 -> 20`, started/transition 0/transition 1/completed, three-field footprints,
two left/two entered/one retained, unique IDs for new movement, and one player-to-GM event batch.
The maintainer also confirmed terminal interruption on `48b72f9ceacf9b1666bbd471c99a1fd3c53ae99c`:
Large hex stop after two of three transitions, movement `30 -> 20`, exactly started/transitions 0/1/
interrupted on the GM, no player events, and idempotent repeated stop. Pause/continuation accounting
also reached the correct `20 -> 15` and five-event history, but the player received a prefix warning
before resume. The diagnostic run on `a4c645e` subsequently captured matching moveToken/pauseToken
prefix-2 source footprints and a successful continuation to prefix 3 with no warning on either
client. Its event filter incorrectly compared normalized refs with raw UUIDs; its zero event count
was not valid evidence. The original failing observation was not captured.
Node regressions cover stopped prefixes, pause/linked
continuation, concurrent increasing observations, repeated anchors, field-mode conversion, invalid
evidence, payment/observer failure, synthetic Actors, and lost authority. Historical-prefix regressions
deterministically reproduced the exact warning before this repair, including delayed root delivery
after Large hex continuation. Same/new-prefix corruption, historical identity/route checks, unpaid
debt isolation, and normalized QA event filtering are covered. These regressions establish the
stale-validation defect; they do not identify the original uncaptured live callback.

The maintainer confirmed final live acceptance on `26e7161797059ff7ff5a7cf4419a3427adf9d1ce` using
the corrected normalized Token-ref observer. Large hex pause at prefix 2/3 retained movement 20,
paid cost 10, and exactly three unique GM events. Resume completed prefix 3/3 with movement 15,
paid cost 15, and exactly five unique GM events: started, transitions 0/1/2, completed. The root and
subpath remained stable across two operations, the first three event IDs were retained, the player
authored no events, neither client warned, and the unlinked Token's base world Actor stayed unchanged.
That result closed the movement-semantics live-QA gate. The subsequent milestone was MovementEvent -> Trigger/Predicate -> ReactionResolver
composition; that baseline handoff recorded acceptance before the live-verified composition described
below.

## Generic movement/reaction synchronization

Implemented with automated coverage and **live-verified in Foundry V14.367** on
`ddb26f6591c95db9b5dc21a856d3bfa5f15f90e4`.

The proven generic composition is:

```text
Foundry movement checkpoint
-> authoritative semantic movement event
-> reaction discovery
-> player reaction choice
-> ordinary nested staged Action
-> real Foundry transaction commit
-> parent directive
-> resume or terminate movement
```

The live proof covered active-GM authority, a player-owned synthetic Token Actor, a Large-hex
three-field footprint, real Foundry pause/resume/stop, the real prompt response, ActiveEffect commit,
reaction resource payment, `cancel-parent`, and completed-prefix accounting. Decline and Accept
completed two transitions for 10 ft; Terminate stopped after one transition for 5 ft and emitted
`movement.started -> movement.transition -> movement.interrupted`. The base world Actor remained
unchanged throughout.

The synchronization seam was checked against the official V14 documentation and installed
V14.367 `client/documents/token.mjs` (release build confirmed in the installed package.json):

1. WildPath's protected `_preUpdate` override runs before Foundry's private path construction.
   It asks the selected authority whether registered TriggerDefinitions can subscribe to
   informational `movement.transition`. This preparation reply authorizes only checkpoint
   preparation, never movement, eligibility, or payment. With no such subscriptions, the raw
   route is untouched. Otherwise the adapter uses public `getCompleteMovementPath` and public
   waypoint `checkpoint` flags. Teleport endpoints stay discontinuous.
2. Foundry constructs, constrains, and splits the route, then freezes its geometry before
   `_preUpdateMovement`. The existing approval gate evaluates that final MovementPath and full
   footprints. A reaction-capable operation must pass exactly one tactical transition. Missing
   checkpoints fail before movement. Its approval includes a plain `MovementReactionBoundary`
   for a nonfinal transition: root ID, operation ID, transition index, canonical event ID,
   window ID, and deterministic pause key. Trigger definitions are snapshotted per approval.
3. Foundry commits the passed segment. On the initiating client, the `moveToken` handler calls
   `pauseMovement(key)` synchronously, before any await. Installed V14.367 dispatches this hook
   before its continuation workflow tests `movement.state === "pending"`. The keyed pause
   changes that state to paused. Transition N+1 therefore cannot auto-continue while authority
   verification, sockets, prompts, or child Actions are pending. No animation duration, timer,
   public-hook return value, or GM-side pause is used for synchronization.
4. The GM's independent lifecycle snapshot proves the canonical transition and commits only the
   unpaid prefix delta. The authority marks the boundary pending within its serial queue and
   sends the exact stored AutomationEvent to the generic event host after successful payment.
   The host uses ReactionResolver and the multiplayer Action coordinator. Even an empty window
   passes through an explicit continuation decision. Payment retry can open the held window.
5. When the entire window closes, the authority reconstructs the current Token source footprint,
   Actor association, and original remaining route. It reuses `authorizeFoundryMovementIntent`
   and the continuation suffix checks: same ordered anchors, full footprints, costs, movement
   kind/mode, and current affordability. CONTINUE and REEVALUATE both pass this revalidation;
   CANCEL_PARENT or an invalid suffix terminates the remaining route. A displaced Token is not
   moved back. Existing completed-prefix costs and events remain intact.
6. The GM sends `MOVEMENT_CONTINUATION` to the initiator. Its adapter checks the current approved
   authority and all boundary identities, then calls `resumeMovement(operationId, pauseKey)`
   or `stopMovement()`. An early directive waits in plain local bookkeeping until the actual
   keyed pause exists. Duplicate messages cannot call the keyed primitive twice. Old operation
   or window identities cannot release a different hold; terminal movement cannot resume.

Foundry continuation creates another operation ID, while WildPath keeps the original semantic
root, prefix indices, and started/completed/interrupted identity. No continuation bypasses the
existing `_preUpdateMovement` authority gate. The completed transition cannot be retroactively
cancelled or refunded. Final-transition reactions have no remaining movement to pause.

The preparation capability deliberately over-approximates eligibility using trigger event type
and phase; it does not speculate about dynamic predicates or resource availability. All potential
subscribed boundaries are checkpoints, and false positives release without extra semantic events.
The provider must enumerate registrations independently of the event; registrations changed
during an operation take effect at its next approval, not retroactively. Full-footprint geometry
remains mechanically authoritative. No named reaction, reach predicate, terrain, or Region policy
is part of this milestone.

## Before-step reactions in native drags

An opportunity attack happens *before* the step that leaves reach. On a native drag this uses the
segment approval as the hold point. Foundry 14.369 calls `_preUpdateMovement` once per checkpoint
segment, before that segment plays, and holds the Token while the call is pending
([atlas](../development/foundry-integration-atlas.md)).

1. Preparation also checkpoints every step when any reaction trigger subscribes to
   `movement.transition-proposed` (`needsBeforeStepReactions`). Its reply tells the initiator that this
   root waits on reactions. The initiator then allows a step approval up to 10 minutes instead of 15 s.
   A reaction nobody answers in those 10 minutes ends the move there: the authority cancels the hosted window with
   `RESOLUTION_UNANSWERED`, so every prompt of it closes, and mover and reactor are each told why. The initiator waits
   15 s longer than the authority, so that answer comes before its own "no GM".
   Each grid space a willing creature goes straight up or down is a checkpoint too. A forced change of height crosses no field,
   so it is none: it goes with the step after it, or at the end of the route with the step before. The areas of such a segment are judged part by part
   (`areaCrossings`): Grease walked onto before rising is entered, and left once it has answered.
2. In each segment's approval the authority builds the step's `movement.transition-proposed` event.
   The event carries the approved `previous`/`proposed` footprints and the relations to every
   observer's reach (`foundryBeforeStepReaction`). The authority hosts the event through the Action
   coordinator (`resolveTriggeredEvent`) and awaits the whole window. Prompts and the reaction's own
   Actions commit as usual. Reactions target the mover where the step starts
   (`foundryMovementReactionServices`, shared with the staged host).
3. The step is approved only after the window closes. A window that does not complete, or a reaction
   that displaced the mover, refuses the step (`MOVEMENT_REACTION_STOPPED`). The movement stops
   before that step, and a continuing record is marked interrupted.
   While somebody is being asked, another voluntary step of the same Token that would ask too (the key pressed again)
   is refused without a window (`awaitingAnswer`); the waiting step goes on.
4. Used triggers are recorded on the movement record, so a used reaction is not offered again in
   the same movement. Before-step operations take no part in the after-step pause path.

The reaction services read the Scene and the moving Token as documents. Native intents carry entity
refs (`token:<scene>.<id>`), not UUIDs, so the authority resolves the documents and passes them to the
provider.

After a before-step reaction the mover's position is checked, and then the rest of the route is authorized again as
it now stands (2026-10-21): a reaction that left the mover with Speed 0 or no movement stops the step that was
approved before it.

Live (two browsers, 14.369, 2026-10-14): Player1 moved a mover three steps away from a hostile guard,
using `TokenDocument#move`, the call a drag ends in. The GM's prompt appeared before step 0. The
Token stayed at its start for 17 s, past the old 15 s timeout, until the GM confirmed. The attack then
hit for 6, the guard's reaction was spent, and the three steps played (15 ft paid, movement
completed). Steps 1 and 2 hosted empty windows with no prompt. A Decline let the move finish without
damage. The GM moving the Token itself (local authority, no socket) and accepting also worked. Foundry
started one movement animation per step. The test browsers render at about 1 fps, so the animation
could not be judged visually.

Public references: [TokenDocument lifecycle and movement methods](https://foundryvtt.com/api/v14/classes/foundry.documents.TokenDocument.html),
[checkpoint waypoint contract](https://foundryvtt.com/api/v14/interfaces/foundry.documents.types.TokenMovementWaypoint.html),
and [post-update moveToken hook](https://foundryvtt.com/api/v14/functions/hookEvents.moveToken.html).
The installed source was inspected only; no Foundry private method is called by this integration.

## Outside an encounter (2026-10-20)

Movement is tracked only in an encounter: a creature that is a combatant of a started combat (`movementTracked`,
`module/helpers/combat.mjs`), or that one controls (`companion.controllers`: a summon with no turn, whose movement comes
back on its controller's turn; companions.md, 2026-11-20). Outside one:
- a move is not limited by Speed (`movementBudgetForActor` gives a budget no move reaches); walls and terrain still
  apply;
- a move is not paid for (the movement authority skips its payment), and any write of `movement.spent` or `.value` keeps
  it full (the Actor data model's `_preUpdate`);
- ending a combat (`deleteCombat`) or leaving one (`deleteCombatant`) refills its creatures' movement (the active GM
  writes it), with their Actions and once-a-turn pools, which follow the same rule (action-economy.md, "Refresh");
- a move provokes nothing: no Opportunity Attack and no reaction to movement (reactions.md).

Steady Aim's "hasn't moved this turn" always holds outside combat. Without a Foundry world to tell (tests),
movement is tracked.

## Gridless Scenes (2026-12-27; in combat 2026-12-28)

A gridless Scene has no fields, so a move there has no path to judge (`authorizeGridlessMovement`): it is approved with
`path` and `evaluation` null (`approvedWithoutRoute`), and its completion is committed at once, with no movement events.
- One that isn't tracked (no encounter), a resize, and a forced move or teleport (Foundry's Blink) cost nothing: `payment` is null.
- In an encounter a creature's own move, a GM's drag too, costs what Foundry measures (`grid.measurePath`, straight from
  waypoint to waypoint, height included), each foot in Difficult Terrain at its difficulty (`gridlessMoveFeet` reads the
  Token's centre at every foot). `movement.spent` holds whole feet, so the sum is rounded down, as the ruler's "left" is. More than
  the mode's remaining movement is refused (`MOVEMENT_UNAFFORDABLE`); it is always counted in feet, never in fields.
- Of a route with waypoints each step is approved and paid by itself, once the whole of what remains is affordable.
- Feet straight up or down cost the same, as on a grid ("Up and down").
- A Player's own Ctrl+Z takes back the last step and its feet. The steps of a route keep an undo each, since each is a move of
  its own to the authority: the next Ctrl+Z takes back the step before.
- An Action at another creature is measured between their spaces (`feetApart`: tactical-grid.md); an area is refused (`NoGrid`).

shortcuts: directed movement (Frightened) and creatures' spaces are not judged there, nothing is carried or dragged, no move
provokes an Opportunity Attack, and `movement.free` counts for each step of a route; upgrade with gridless geometry.

## Frightened and Commands: directed movement (2026-10-20)

2024 Frightened: Disadvantage on ability checks and attack rolls "while the source of fear is within line of sight",
and it "can't willingly move closer to the source of its fear" (`adapters/foundry-v14-fear.mts`).
- **Its source.** Each Frightened effect names where it came from (effect-sources.mjs); its source's Tokens on the
  creature's Scene are the source of fear (`directedSources`).
- **Line of sight.** A creature's own rolls see `fearSourceOutOfSight` when every source of its fear is on the Scene and
  a wall gives it Total Cover (`fearContext`, beside `sunlightContext` in every roll context). Frightened's roll mode
  needs it not to be true, so an unknown source keeps the Disadvantage.
- **Moving.** The movement authority's transition policy (`directedMovementPolicy`, for voluntary movement) refuses a
  step that brings it closer to a source of its fear. Commanded Flee works the same way; Commanded Approach refuses a
  step away. Forced movement is not willing.
- **Compulsions (2026-11-29, gap-analysis framework 8).** What directs a creature is data, a `Compel` RuleElement on
  its effect (rule-elements.md), measured from that effect's giver, no longer a table of status ids. Frightened's is in
  its condition's rules (config.mjs), read live by status so a Frightened effect made before it still directs; Command's
  Approach and Flee carry theirs on the converted effect, and a Command effect written before (only its status) reads as
  the rule it now carries. Beside `away` and `toward`, `within` (a leash: no willing step farther while more than `feet`
  from the giver, Compelled Duel) and `outside` (a keep-out: no willing step closer while within `feet`, Abjure the
  Extraplanar), measured in feet between the nearest spaces. Each refusal names the effect (`WILDPATH.REFUSAL.Compel*`).
  An `anchor` measures from other creatures than the giver, and `forced` makes the move itself (rule-elements.md "Forced turns").

Live (GM browser, 14.369): QA Ally Frightened of the Bandit Captain could not step toward it, but stepped away. With a
wall between them its attacks had no Disadvantage.

## Difficult Terrain (2026-10-23)

2024: "every foot of movement in Difficult Terrain costs 1 extra foot" (`adapters/foundry-v14-terrain.mts`).
- **Where it is.** A Region with V14's core "Modify Movement Cost" behavior (`modifyMovementCost`, its `difficulties`
  by movement action). The GM paints one; a lasting area that makes Difficult Terrain gets one with difficulty 2 for
  each base action (walk, fly, swim, burrow; crawl, climb and jump derive theirs, teleports stay 1), so Foundry's ruler
  shows the same cost.
- **The cost.** The movement authority's step cost policy (`difficultTerrainPolicy`, for voluntary movement) makes a
  step whose destination fields' centers lie in such a Region, at the height the step ends at, cost its default times the
  highest difficulty there for its movement mode. Difficulties don't stack (5e), and below 1 counts as 1. Forced
  movement and teleports cost no movement anyway.
- **Ignoring it.** A `terrain.ignore` Modifier (value 1) ignores all of it: the converter writes one for dnd5e's
  `ignoredDifficultTerrain` "all" (Freedom of Movement, Ring of Free Action). `terrain.ignore.<kind>` ignores only a
  lasting area's terrain of that kind (`flags.wildpath.area.difficultTerrain.types`: Boots of the Winterlands' ice and
  snow against Sleet Storm's ice). Terrain the GM paints has no kind, so only "all" ignores it.
- **Another cost (2026-12-29).** `persistence.difficultTerrain: {types, cost: 4}` makes each foot in a lasting area cost 4 (a
  whole number above 1; 2 when absent). A `terrain.cost` Modifier adds to how many times as much every such space costs its
  creature, never below 1: -1 makes triple double and double normal, 1 makes double triple; `terrain.cost.<kind>` only
  terrain of that kind, `occupancy.difficult`'s creature spaces only the plain one (`terrainCost`).
- **One side only (2026-11-22).** A lasting area's terrain slows only the creatures its `persistence.affects` acts on
  (areas.md; `areaSpares` with the area's caster, `sourceTokenId`, found on the mover's Scene): `"enemies"` terrain
  (Conjure Minor Elementals) lets its caster's side walk, `"allies"` terrain slows only them. Foundry's core
  behavior has no Token filter, so the Token ruler puts this policy's cost in place of the core one (`token-ruler.mts`).
- **Not its own carrier (2026-11-28, wave E A15).** An attached area's terrain never slows the Token it is attached to
  (`anchorTokenId`, else `sourceTokenId`), which is not inside its own area unless it `includesAnchor`: a gibbering
  mouther crosses its own Aberrant Ground (a `CarriedArea`, areas.md) at single cost.
- **Which areas.** The converter reads dnd5e's `difficultTerrain` region behavior on an activity (Web's `web`, Entangle
  and Spike Growth's `plants`, Sleet Storm's `ice`), else 2024 text such as "its space is Difficult Terrain" (Grease,
  Blade Barrier, Earthquake), but not one its caster only may make ("you can turn": Speak with Plants). Such an area
  lasts for its duration even when nothing in it repeats (`persistence.difficultTerrain`). An instantaneous
  spell's terrain "until the end of your next turn" (Ice Storm) is a lasting area too, to that turn's end
  (`{unit: "turnEnd"}`), on the ground, with no trigger and no Concentration: its damage is the cast's alone.

Live (two browsers, 14.369): in combat, Player1's QA Caster walked two squares into a painted Region (walk 2) for 10 ft
each and one square out of it for 5. With a `terrain.ignore` effect, a square into it cost 5. A Web area's Region had
walk, fly, swim, burrow, crawl, climb and jump at 2 and blink and displace at 1.

## The Scene's edge

A player's own (voluntary) move whose destination centre is outside `scene.dimensions.sceneRect` is refused
(`WILDPATH.REFUSAL.OffScene`), in and out of combat and with or without a grid, before the route is split at its
checkpoints (or the Token would walk to the edge first): out there a creature sees nobody, and
everything counts as behind Total Cover. Teleports, forced movement and summons check the same rectangle. The GM's drags do not.

## Creatures' spaces (2026-11-01, owner's Q5)

2024 "Moving Around Other Creatures" (`adapters/foundry-v14-occupancy.mts`), supplied by the movement authority as the
`occupancyPolicy` of a voluntary move. Spaces and sizes are the tactical grid's TokenGridFootprints
(`tokenToFootprint`, `foundryTokenCreatureSize`).
- **Through.** A step into an ally's (or a neutral creature's) space is allowed; into a hostile one's (opposite
  dispositions) only if it is Tiny, they are two or more sizes apart, or it is Incapacitated (incapacitated, stunned,
  paralyzed, petrified, unconscious). A dead creature is not in the way, nor one on another plane than the mover's
  (`planeOf`, an Ethereal creature: rule-elements.md "Planes"). The origin is never checked.
- **Height.** A creature on another Scene Level (`TokenDocument#level`), or above or below the mover (their
  `footprint.levels` cubes don't overlap), is not in the way: a flyer passes over a hostile creature and may hover above
  it. The mover's cubes are those of each step ("Up and down").
- **Ending.** The last anchor of a move may not be in another creature's space, ally or not. A move split by a reaction
  pause is authorized as one route, so its pause is not its end.
- **Who is checked.** Only voluntary moves: forced movement and teleports already find a free space. The world setting
  "Creatures block movement" (`creaturesBlockMovement`, on by default) turns it off, and the GM's own drags (the intent's
  `sourceUserId` is a GM, bound to the socket sender) are never checked.
- **Exceptions** are Modifiers (value 1) on a creature, written by the converter: `occupancy.share` shares spaces both
  ways, ending in one too (a swarm's "can occupy another creature's space and vice versa": the 7 SRD swarms);
  `occupancy.pass` moves through any creature (Incorporeal Movement's "can move through other creatures": Ghost,
  Specter, Will-o'-Wisp, Wraith, Avatar of Death); `occupancy.pass.larger` through any larger one (dnd5e's
  `halflingNimbleness` flag: Halfling Nimbleness). None of them may stop in another's space except a swarm.
  `occupancy.enter` (wave E) moves into and ends its move in any creature's space, one way: another mover still reads
  only `occupancy.share`, so it may not end in the creature's own space (the 2024 Fire and Air Elementals' "can enter a
  creature's space and stop there"; a homebrew phasing creature). `occupancy.enter.hostile` does so in a hostile
  creature's space only (opposite-sign disposition), moving through it too, never ending in an ally's or a neutral
  one's (the 2024 Water Elemental's and Invisible Stalker's "can enter an enemy's space and stop there"; a homebrew
  shadow that hides inside its foes). Both are plain Modifier domains (value 1); no shipped content writes them until the
  converter reads them.
  `occupancy.ram` (2026-11-21, Q33) moves into any creature's space, ally or not, and its move ends in the first one it
  enters: a step on past it is refused ("A ram stops in the first creature's space it enters."). A creature it already
  shares a space with when it sets out is not entered again, so it moves on within or out of it. After such a move
  its creature moves no more that turn and the areas it carries answer `area.rammed` (areas.md). Flaming Sphere's Roll
  gives it until its caster's turn ends.
- **Difficult Terrain.** The world setting "Moving through another creature is Difficult Terrain"
  (`creatureSpaceDifficultTerrain`, off by default) makes a step into the space of a creature that isn't Tiny or the
  mover's ally (same-sign disposition) cost twice its default; `occupancy.difficult` (Incorporeal Movement's "as if they
  were Difficult Terrain") does so for its creature in every creature's space, whatever the setting. It wraps `difficultTerrainPolicy` and doesn't stack with it; `terrain.ignore` ignores it.

shortcuts: an Action's own movement through others' spaces (Centaur Trooper's Trampling Charge, Gelatinous Cube's
Engulf) is by hand; Foundry's ruler label doesn't show the extra cost of a creature's space; a hidden creature blocks
like any other.

## Carrying a creature (2026-10-31)

2024 Heightened Focus's Step of the Wind puts a `carried` effect, from the monk, on a willing creature. The active GM's
carry adapter (`module/adapters/foundry-v14-carry.mts`) is the first consumer of the informational movement events:
on the carrier's `movement.completed` or `movement.interrupted` (voluntary moves only), it walks each Token whose
creature has `carried` from the mover through the same steps. Both events carry `completedAnchors`, the route walked.
Each step is the carrier's anchor delta, applied to the carried Token. It stops at the Scene's edge, a wall, another
living creature's space or a lasting area's edge whose `bars` judge forced moves (forced movement's `forcedStepBlocker`; areas.md), passes through the carrier's spaces, but never stops on the
space the carrier ends in. The move is one `forced` update with the steps as waypoints. It spends no Speed, provokes
no Opportunity Attack, and starts no chain, because only voluntary moves carry. The authority sends each terminal
event once. Carries run one at a time, so a quick second move starts from where the first left the creature. Only a
creature still within 5 feet of the carrier's starting space (`origin`, which the interrupted event now carries too)
is moved: one left behind by a wall, a push or a teleport stays.

Willing: the Action's `targeting.notHostile` refuses a creature hostile to the monk. shortcuts: an ally's consent isn't
asked; out of combat Carried doesn't expire (the GM removes it); the carried
creature keeps its own elevation and stops at occupied spaces; nothing is carried without an active GM or on a gridless
Scene. Live (2026-10-31): the authority approved the walking forced update; the QA Fighter moved 2 squares and the
carried Bandit Captain followed, so the fallback (one forced `{x, y}` update to the last free position) is not needed.

### A creature attached to another (2026-12-29)

A hold with `metadata: {carriesGiver: true}` says the creature that gave it is attached to its bearer (a leech on its prey). The
same adapter takes that giver along when the bearer walks or is pushed: the same steps, as `forced` movement, and to the bearer's
height when it ended more than 5 feet above or below. Stopped on the way (a wall corner, a crowd), it is set on the nearest free
space beside the bearer. One no longer beside the space the bearer set out from is not fetched. A bearer that is attached to
another creature takes nobody along when it is itself carried, so no two follow each other for ever. A teleport leaves it behind.

### Dragging a Grappled creature (2026-12-27)

The same adapter moves each creature the mover Grapples. How far a hold reaches is its Grappled's own `sourceFar` ending
(a Roper's 60 feet); a Grappled without one is never dragged, as in Items made before this. The creature steps only when
its grappler's step would leave it beyond that reach, so walking around it moves nothing. It takes the same step, or, when
that is blocked, goes into the space its grappler just left. One that can't follow stays, and `endEffectsBeyondGiver`,
which waits until no carry is queued, ends the hold. It judges nobody while either Token has left the place its last finished
move was told to end at (`movingOn`): that move's own end judges it, so quick moves in a row keep the hold. A push, a teleport or a creature's own escape past the reach ends it the same way.

Each step ending beyond the reach costs its grappler 1 extra foot per foot (`dragPolicy`, added to the terrain's extra in
`voluntaryMovementPolicies`, and to the ruler's cost). It costs nothing extra for a Tiny creature or one two or more sizes
smaller, with a Modifier `grapple.drag` (a Bugbear) or `grapple.drag.smaller` (a creature of its size or smaller: the
Grappler feat), or with `metadata.dragsFree` on the hold (a Shambling Mound).

A vehicle that rises or comes down takes the creatures on its deck with it; one with room between it and the deck is not aboard. A
creature that gets Prone or loses its Speed over a vehicle's deck falls no farther than the deck (falling's `landingOf`). A
vehicle drags what it Grapples off its deck too (the Apparatus of the Crab); a Grappled creature on its deck rides along.
A swallowed creature is no longer Grappled, so it is not dragged: its Token stays where it was swallowed until it gets out.

A grappler that ends its move higher or lower than its hold reaches, straight up too, takes the creature to its own height, and
each step that ends so costs it the extra feet. The hold gets
`flags.wildpath.aloft`, and its end drops the creature unless it flies (foundry-v14-falling).

shortcuts: doubling back past where the creature stood is not charged; another living creature's space stops a dragged creature, as a
carried one. Not verified live.
