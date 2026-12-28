# Foundry V14 Tactical Grid Adapter

This document records the first Foundry V14 tactical-grid adapter proof for WildPath.

Production wiring: `module/resolvers/foundry-multiplayer-runtime.mjs`'s
`foundryActionIntentToStagedOptions()` now instantiates this adapter on the authoritative client to
build source/target footprints from the real Actor's canvas Token(s) and the player's
`game.user.targets` selection, feeding `context.spatial` into the staged Action pipeline. Previously
this adapter had no production caller and was exercised only by Node tests against fake Scene/Grid
data; see `test/foundry-action-runtime.test.mjs` for the production-entry action regression proof.
Foundry Token movement also now uses this adapter from
`module/adapters/foundry-v14-movement-adapter.mjs` to convert finalized Foundry movement waypoints
into WildPath `GridField` anchors before MovementPath evaluation. Live Foundry V14 runtime QA is
still required.

## Ownership

On gridded scenes, WildPath spatial mechanics remain authoritative:

```text
Foundry Scene / Grid / Token
-> FoundryV14TacticalGridAdapter
-> GridField / GridVertex / TokenGridFootprint
-> WildPath Spatial
-> range / reach / Area / targeting
```

Foundry supplies scene configuration, public grid conversions, token placement, and optional
representation diagnostics. It does not become a second range, reach, area, footprint, or targeting
rules engine.

## Adapter

The implementation lives in:

```text
module/adapters/foundry-v14-tactical-grid-adapter.mjs
```

Its public factory is `createFoundryV14TacticalGridAdapter()`. The adapter may hold a live Foundry
`Scene`, `BaseGrid`, or `TokenDocument`, but returned tactical data is plain serializable data:
scene refs, token refs, actor refs, fields, vertices, diagnostics, and target candidate payloads.

The contract shapes TypeScript sources use live in `module/types/contracts.d.ts`:

- `GridField`
- `GridVertex`
- `TokenGridFootprint`

## Verified Foundry V14 APIs

The adapter was written against Foundry VTT V14.365 API documentation:

- `foundry.grid.BaseGrid` and its public grid type/accessor/mapping methods:
  `isSquare`, `isHexagonal`, `isGridless`, `getOffset`, `getCenterPoint`, `getVertices`,
  `getAdjacentOffsets`, `getSnappedPoint`.
- `foundry.grid.SquareGrid` for square grid offsets, centers, vertices, and adjacency.
- `foundry.grid.HexagonalGrid` for hex grid configuration and conversion, including `columns`,
  `even`, `offsetToCube`, `cubeToOffset`, `getOffset`, `getCenterPoint`, and
  `getAdjacentOffsets`.
- `foundry.grid.GridlessGrid` for explicit gridless capability detection.
- `CONST.GRID_TYPES`: `GRIDLESS`, `SQUARE`, `HEXODDR`, `HEXEVENR`, `HEXODDQ`, `HEXEVENQ`.
- `foundry.documents.Scene#grid` and `Scene#dimensions` for grid instance and scale metadata.
- `foundry.documents.TokenDocument#getOccupiedGridSpaceOffsets()` for represented occupied-space
  diagnostics.
- Token level/elevation-related APIs were inspected for compatibility: `TokenDocument#locatedInLevel`,
  `TokenDocument#includedInLevel`, `TokenDocument#measureMovementPath`, `TokenDocument#move`,
  `TokenDocument#startMovement`, `TokenDocument#stopMovement`, `RegionDocument`, `Level`, and
  region shape/elevation data.

The adapter currently uses Regions and planned movement only as documented future boundaries; it
does not call Region geometry or movement APIs for mechanical area/range resolution.

## Grid Mapping

Square Foundry offsets map directly:

```text
Foundry {i, j} <-> WildPath {x, y}
```

Hex Foundry offsets map through canonical WildPath axial fields:

```text
Foundry {i, j} <-> cube {q, r, s} <-> WildPath {q, r}
```

When `HexagonalGrid#offsetToCube()` and `#cubeToOffset()` are available, the adapter uses them.
For contract tests without a Foundry runtime it also supports the documented V14 `GRID_TYPES`
variants:

- `HEXODDR` -> `odd-r`
- `HEXEVENR` -> `even-r`
- `HEXODDQ` -> `odd-q`
- `HEXEVENQ` -> `even-q`

This keeps Foundry display orientation and offset parity inside the adapter. WildPath hex mechanics
continue to consume canonical axial fields.

## Field And Vertex Identity

`GridField` identity is tactical, not pixel-based. Pixels are presentation metadata only.

For vertices, the adapter converts Foundry grid-space vertices into stable WildPath `GridVertex`
records. Square vertices use stable `square-vertex:x,y` identities. Hex vertices use the existing
incident-field identity from `grid-footprints.mjs`, so adjacent fields normalize shared vertices to
the same logical id.

Clicked/snapped points can be translated to fields or vertices for battlefield presentation, but the
returned vertex id remains topology-derived. Pixel points are kept under `metadata.foundry.point`.

A vertex's pixel point is asked of the grid, never inferred from Foundry's corner order. A square
vertex `(x, y)` is the top-left corner of offset `{i: x, j: y}`. A hex vertex is the corner all of its
incident hexes share. Snapping uses `CONST.GRID_SNAPPING_MODES.VERTEX`, because V14 modes are bit flags.
Before 2026-10-14 two of a square's corners, and the hex corners, were swapped on real Foundry grids (V14
offsets are `{i: row, j: column}`; the Node fakes had `i` as the column). The Quench `wildpath.areas`
batch and a Foundry-convention Node fake now pin it.

## Token Footprints

Token footprint authority remains:

```text
effective creature size
+ topology
+ CreatureFootprintProvider
-> TokenFootprintDefinition
-> Token scene anchor
-> TokenGridFootprint
```

The adapter translates Foundry token placement into the anchor field, then calls
`createTokenGridFootprint()`. Foundry token `width`/`height` values greater than one grid unit may
select the matching broad creature-size category for the existing footprint provider, so a 2x2
Token resolves as Large. The adapter still does not use pixel bounds or art scale as the mechanical
footprint.

On squares, **the space follows the Token, the size does not** (2026-12-28). A Token whose `width` and
`height` are not its creature size's own square gets a definition of its own (`ownSpaceDefinition`): every
square of that rectangle, its sides rounded as Foundry's occupied spaces round them (to the nearest half,
then up). So a 20x4 ship is reached at its stern, a 1x2 horse fills 2 squares, a 6x6 colossus 36, and a Large creature on
a 1x1 Token one. `size` is still the creature size (that ship is Gargantuan, that horse Large), and size rules
read only that. The sides are the movement state's own when `position` gives them. A square field's `x` is
Foundry's row, so `x` runs along the height. On hexes the provider's footprint per size stays, whatever the
Token's sides.

The default size resolver reads multi-grid-unit Token dimensions first, then explicit
WildPath/token/actor size, and otherwise defaults to Medium. Small, Tiny, and other house-rule
effective-size logic belongs in that resolver (`defaultTokenSizeResolver`) or a domain provider.

Tiny shared-field semantics remain in `CreatureFootprintProvider` through `creaturesPerField`; the
adapter does not force Tiny tokens to be exclusive occupants.

Irregular/custom footprints remain possible in `createTokenGridFootprint()`, which takes a footprint
`definition` or provider.

## Foundry Occupied Spaces

`TokenDocument#getOccupiedGridSpaceOffsets()` is used only to compare Foundry's represented occupied
spaces against WildPath's expected tactical footprint.

By default, `tokenToFootprint(token)` queries the prepared/current Token state. Callers that are
inside a Foundry lifecycle seam where prepared position can lag source data may pass
`tokenToFootprint(token, {position})`. In that explicit-position mode the adapter uses the supplied
Foundry position as the primary anchor candidate and calls
`TokenDocument#getOccupiedGridSpaceOffsets(position)` so Foundry evaluates occupancy at that
position and dimensions. The adapter does not mutate the Token or update its source.

If the represented spaces match, the adapter can use them to choose the best anchor for the token's
actual scene placement. If they differ, the adapter returns a structured `FOOTPRINT_MISMATCH`
diagnostic and keeps the WildPath footprint definition intact. With `strictOccupancy: true`, the
result is marked not ok, but the expected WildPath footprint is still returned for debugging.

This prevents Foundry's walls and Token shapes from silently rewriting creature-size rules: a wall across a deck takes
spaces from Foundry's list, not from the ship's footprint.

## Range, Reach, Areas, And Targets

The adapter does not implement range, reach, lines, cones, radial areas, or target eligibility.

Existing WildPath helpers consume adapter output:

- `footprintDistance()` measures range from full footprint to full footprint, in fields; `fieldsToFeet()` turns it into feet.
- `createReachFootprint()` expands from the source footprint by tactical layers.
- `createRadialFootprint()`, `createLineFootprint()` and `createConeFootprint()` produce authoritative
  `GridFootprint` data.
- `resolveAreaTargetCandidates()` intersects that `GridFootprint` with adapted token footprints and
  deduplicates multi-field targets.
- Targeting/refinement decides logical eligibility and per-target overrides after physical
  inclusion.

Callers read the scene's configured grid distance and units from the tactical scene context instead of
hardcoding `5 ft`.

## Gridless

Gridless scenes are detected through `BaseGrid#isGridless` or `CONST.GRID_TYPES.GRIDLESS`.

The tactical scene context says so with `grid.gridless`.

Gridless field, vertex and token-footprint requests return `GRIDLESS_UNSUPPORTED`. The adapter does not fabricate gridded fields for a gridless scene. `tokenToSpace` and `tokenToTargetFootprint` give the box a Token fills there, without fields, to measure distances between creatures by (tactical-grid.md).

## Level And Elevation

A token footprint carries the cubes it fills above the ground (`levels`), from its elevation and depth.
Area candidate collection leaves out Tokens on another Foundry level than the source token; a missing
level counts as unknown, so that Token stays. A different elevation never leaves one out: the area's own
height decides.

## Serialization

No live `Scene`, `TokenDocument`, `Actor`, `PIXI`, `Application`, `Map`, `Set`, function, or DOM
object is returned for storage in `ResolutionState`. The adapter returns plain refs and plain
metadata. Live Foundry objects remain in the adapter boundary and are resolved again only when a
future commit/mutation port needs them.

## Future Regions

Foundry V14 Regions are suitable future infrastructure for persistent WildPath areas, hazards,
auras, emanations, and enter/exit/start/end triggers. The intended direction remains:

```text
WildPath persistent GridFootprint / Area state
-> Foundry Region representation
```

Region polygons must not become the mechanical authority for gridded WildPath areas.

## Foundry Movement

The Foundry movement adapter uses this TacticalGrid adapter as the only pixel-to-mechanical bridge:

```text
authoritative Token origin + TokenPreMovementOperation waypoints
-> TokenDocument#getCompleteMovementPath()
-> each waypoint merged with the invariant translation-origin dimensions
-> FoundryV14TacticalGridAdapter#tokenToFootprint(token, {position, size})
-> canonical full-footprint anchor
-> MovementPath anchors
```

Foundry expands complete movement between waypoints supplied to `getCompleteMovementPath()`. The
movement adapter therefore includes the authoritative Token origin in that input before conversion;
it does not call Foundry with only a destination and prepend the origin afterward.

The origin is read through `TokenDocument#toObject(true)`. Both client and authoritative origins
are reconstructed as complete footprints and compared before route expansion. Token placement
`x/y` is infrastructure state, not a tactical anchor: direct point conversion can disagree with
the anchor selected from a multi-field Token's occupied spaces. Translation, resize, and completion
share the movement adapter's `tokenFootprintAtMovementState()` helper. See
[`movement-paths.md`](movement-paths.md) for the state/footprint/anchor invariant and regression scope.

A Token measured without a `position` stands at its prepared `x` and `y`, except while its move is being animated: V14 writes
each frame onto the document, so `committedPosition` answers its `_source` then. Otherwise the GM's client, whose animation
ends later than the player's (and not at all in a background tab), refused an attack made on arrival as out of range. Read a
Token's own place anywhere else through `standingAt`, `centreOf` and `spacesOf`: cover, pushes, carrying, teleports and area
heights do.

Foundry remains responsible for token interaction, ruler/waypoint UI, canvas constraints, animation,
Scene/Token persistence, Regions, and movement history. WildPath validates the resulting mechanical
route with `MovementPath` and commits ordinary movement budget from the `moveToken` hook after the
Token update workflow has concluded and `TokenMovementOperation.finished` resolves true.

Live V14 QA showed that during `moveToken`, `document.x/y` and zero-argument
`document.getOccupiedGridSpaceOffsets()` may still reflect the prepared pre-move position even after
`movement.finished` resolves true, while `document.toObject(true)` exposes the updated underlying
source position. Completion verification therefore reads `TokenDocument#toObject(true)`, extracts
source `x`, `y`, `elevation`, `width`, `height`, `depth`, and `shape` when present, and asks the
TacticalGrid adapter to evaluate the full footprint at that explicit source position.
`movement.destination` remains correlation/diagnostic data, not the authority for actual completed
Token geometry.

Foundry also routes pure Token footprint changes through the Token movement lifecycle. The movement
adapter preserves those same dimension fields in plain intent/completion data and asks this adapter
to resolve the origin and destination footprint states. A Large hex resize therefore uses
WildPath's Large hex footprint definition, not a square 2x2 field rectangle.

Foundry's own movement cost, distance, spaces, terrain, and pathfinding data are not mechanical
authority for WildPath cost in this slice. A future terrain integration can feed Foundry terrain
data into `evaluateMovementPath()` through `stepCostPolicy`, but the adapter must keep that mapping
explicit.

Planned movement from `Token#planMovement()` / `TokenDocument#startMovement()` can reuse the same
waypoint-to-anchor translator. No separate planned-movement spatial representation is needed.

## Future Battlefield UI

The adapter is ready for a small future tactical selection boundary that can choose tokens, fields,
vertices, directions, and endpoints. Such a boundary should feed the existing
`ResolutionState.pendingRequests`/`ChoiceCoordinator` flow and return correlated plain responses.
It should not create a parallel prompt/resume framework, and visual previews should render the exact
`GridFootprint` that resolution will consume.
