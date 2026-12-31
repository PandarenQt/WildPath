# Areas and Grid-Native Footprints

Wild Path areas should resolve from structured area definitions into tactical grid footprints.
This document complements `docs/architecture/tactical-grid.md`.

## Area Definition vs Footprint

An `AreaDefinition` describes rule semantics:

- shape
- size/range
- placement policy
- target rules
- duration/persistence
- triggers, where applicable

**A size that grows with its creature (2026-11-29, wave E A20).** `area.size.value` may be a ValueExpression instead of
a number: an Emanation sized by a subclass scale on its class level is `{type: "table", key: {type: "class-level", class:
"druid"}, rows: {3: 5, 6: 10}}`. `actionDefinitionFromItem` works it out for the Item's creature whenever the Action is
read (`withAreaSize`), so the client's placement and preview and the authority's targets all see the same number of
feet. Without a creature, or with a key its creature can't read and no `default`, it stays as written and the area has no
size. Validation checks its shape as any ValueExpression's. The Builder shows no number for it and keeps it until a
number replaces it. The converter writes one for a dnd5e template size that is a formula of its creature's numbers
(`@scale...`, `@details.level`), never with dice and never for a wall, and only for its creature's own Emanation whose
text has its user choose creatures in it; a placed one, or one whose text names no choice, keeps the by-hand note
rather than hitting every creature in it. It reads "choose another creature (you can see)
in the Emanation" as `targeting.count: 1` with a selection. shortcut: only the top-level `area` is read this way, not a
summon's carried area or a lasting area's `sections.leaves`; upgrade when one needs it.

A `GridFootprint` is the resolved set of tactical fields affected on a specific scene/grid.

The footprint is authoritative for targeting.

## Shapes

The initial area foundation should support:

- line
- cone
- radial area
- wall
- future emanation/aura/persistent hazard forms

Shapes should not own source eligibility or placement rules. A cone can originate from a creature
boundary, from a free vertex, or from another future policy without duplicating cone geometry.

The current pure helper is `module/helpers/tactical-areas.mjs`. It implements grid-native radial,
line, cone, and simple wall footprints using tactical fields rather than Euclidean overlap tests.
It is a domain helper; Foundry Scene/Grid adapters should feed it snapped fields and vertices later.

**Cube (2026-10-15, G6).** A Cube (or a square) is a block of fields on a square grid, its side its size
(`createCubeFootprint`). It takes one click:
- Cast at a point, it is centered on the clicked field when its side is odd, and on the grid corner nearest the click
  when even (a 10- or 20-ft Cube has no center field), and in range when any of its fields is.
- "Originating from you" (a `self` range: Thunderwave), it is the block touching the caster's Token, not covering
  it, whose center is nearest the click (`cubeCornersAgainst`).

**On hexes (2026-12-28, B12, Q167 (b)).** An odd Cube is counted from the clicked hex (15 feet: 7 hexes), an even one from
the grid corner nearest the click, as on squares: the three hexes that share it and `side / 2 - 1` rows around them (10
feet: 3 hexes, 20 feet: 12), so it is never wider than its side and no size needs rounding. "Originating from you" works as
on squares, with `hexCubeCoresAgainst`.

**Wall (2026-10-15, G6).** A wall takes two clicks. It starts on the first field, which must be in
range, and runs toward the second for its whole length (`createWallFootprint`), a field a step at any angle. A panel
wall (Wall of Stone, ten 10-ft panels) is its panels end to end. Shortcut: in one straight line.
On hexes it is the straight line of hexes through both clicks, each beside the last; a thick one has slanted ends.

**Width: lines, rings and thick walls (2026-11-23, wave E A12).** `area.width: {value, unit: "ft"}` shapes three areas:
- **Line (2026-12-27).** `round(width / grid distance)` lanes of fields side by side (`createLineFootprint`'s
  `widthDistance`), the second on the other side of the corner it starts from, so a 10-foot-wide Line is centred on that
  corner; on a square grid's diagonal about 1.4 times as many, each being narrower. Never on its source's own fields.
  A line starts on the field a cone from the same corner would, on hexes too (2026-12-28).
- **Radial: hollow.** Only the fields farther than `size - width` from its center (`createRadialFootprint`'s
  `widthDistance`): a radial `size: 30, width: 5` is Blade Barrier's ring, a radial 15 with width 5 Prismatic Wall's globe, a radial 10 with width 5 Wall of Fire's ring,
  and a homebrew ring of thorns or a moat of fire is the same data with its own triggers. It works on hex grids too.
  At least its outer row of fields is kept, also where its size and inside floor to one field (15 and 10 feet on a
  10-ft grid). shortcut: a 1-inch shell is drawn as one ring of fields; upgrade with gridless shells.
- **Wall: thick.** Each field of the wall grows across its main axis (the one it steps a field a time on) only,
  `floor((n - 1) / 2)` fields to one side and the rest to the other, `n = round(width / grid distance)`, at least 1
  (`createWallFootprint`'s `thickness`), so Tsunami's 300-by-50-ft wall stays 300 ft long; a homebrew rampart or a
  50-ft-deep river of lava is the same. shortcut: a diagonal wall grows along y, about 0.7 of its width across.

Validation (`validateAreaWidth`): on a radial area `0 < width < size`; on a wall `width > 0`; a line's is not checked,
as before; any other shape, or an area carried on an object (`onObject`, laid out again filled around it), is refused
one, as it would be ignored. A thick wall's sections cut across its whole thickness (`wallSections`). A lasting area
keeps its width in `flags.wildpath.area.width` (feet), so an Action that moves it (`moveArea`) lays it out at its new
place as hollow or thick as it was made: the client's preview and the runtime's `foundryAreaMove` both read the area
back with `areaOfFlag`. The homebrew Action Builder
shows the width field only for a line; a radial area's or a wall's width stays as long as its shape does.

Live (GM, 14.369): a 9th-level wizard's SRD Wall of Fire, started at QA Saver and run east, covered 12 fields. QA Saver
saved (9 of 19 fire) and QA Failer failed (19). Afterwards it is a lasting area (lastingArea): entering it or ending a
turn in it deals 5d8 Fire with no save (2026-10-23; its unnamed dnd5e damage activity, which before repeated the Dexterity
save). shortcut: only the wall itself, not the 10 feet beside its burning side.

**Range and areas.** An area Action's range limits its placement (its point, its Cube), not the creatures it covers.
The pipeline's range check skips area Actions. Before this, every area with a `self` range (a cone, a Cube, an
emanation from its caster) refused the creatures it reached.

Live (two browsers, 14.369): Player1's SRD Thunderwave, clicked east of QA Caster, covered the 3x3 block against its
east side. It caught QA Ally (failed) and the Bandit Captain (saved, half of 10).

## Placement

Creature-originated lines and cones normally use:

```text
eligible source token boundary + direction
```

Radial areas may be self-centered, target-centered, token-centered, or placed at a chosen scene
origin according to the action definition.

Walls may use endpoint semantics rather than direction-only semantics.

For source-boundary lines and cones, the first click selects an eligible source Token boundary
vertex. The second click determines direction: the grid direction (eight on a square grid, six on hex) nearest by
angle to the line from the first vertex to the second (`resolveTacticalDirection`), so a click a little off an axis
keeps that axis. Fixed-length effects use configured range for
length; the second click does not shorten them.

## Static Targeting

Static area targeting should use:

```text
GridFootprint fields
intersect TokenGridFootprint fields
-> affected targets
```

This preserves large-token behavior and avoids center-point targeting bugs.

The current pure bridge in `module/helpers/area-targeting.mjs` already consumes full
`TokenGridFootprint`-style occupied fields. Large, Huge, and Gargantuan targets must appear once in
the TargetSet when any occupied field overlaps an Area under the default any-overlap policy.

The `GridFootprint` produced for preview must be the same field set committed and later consumed by
targeting. Rendering should follow that field set rather than becoming a separate mechanical input.

## Placement To Targeting Bridge

`resolveAreaTargetCandidates` of `module/adapters/foundry-v14-tactical-grid-adapter.mjs` passes the placed area's exact
`GridFootprint` into `area-targeting.mjs`, so the previewed, committed and resolved fields are the same set.

## Using an Area Action in Foundry

An Action with `targeting: {type: "area"}` and an `area: {shape, size}` is placed on the canvas by
WildPath's own clicks, before its intent is declared (`module/applications/area-placement.mts`, called
from `Item.use()`):

- **Radial:** one click on a field. The field must be within the Action's `range` of the caster.
- **Cone and line:** one click on a corner of the caster's Token edge, then one click for the direction.

While the cursor moves, Foundry's grid highlight shows the fields the area would cover. A click that does
not advance the placement (off the Token's edge, out of range) only warns. Escape or right-click cancels,
and the Action is not used. Clicks go to the placement only, never to Foundry's Token selection.
The preview works its result out again only when the cursor's field, its nearest corner or the number of placed points
changes, as nothing else decides what an area covers. A Cube originating from its caster on hexes follows the exact
cursor, so it is worked out on every move. A new use of the exact click in an area's rules must keep to this.

The intent carries only the click points (`area.points`, at most two finite canvas points). The authority
recomputes the footprint from those points and the caster's own Token. It uses the same function as the
preview, `foundryAreaFootprint` (`module/adapters/foundry-v14-area-placement.mts`). Every Token whose
footprint touches a covered field is a target, the caster included. The client's targets are not
consulted. The pipeline then resolves those targets as usual. With several targets, each rolls its own
save.

**Creatures of its user's choice** (`targeting: {type: "area", refinementPolicy: {requiresSelection: true}}`,
2026-11-21, Q105 (b)): "each creature of your choice in" the area is the general target refinement
([targeting.md](targeting.md#refinement)) over the creatures the authority found in it. The targeting stage asks the
Action's source controller (a `target-refinement` request, on every path that runs the Action: a click, a Trigger, a
drawn option's `useAction`) with every creature ticked, and its user unticks those it spares; `refineTargetSet` takes
only decisions about the authority's own candidates, so a forged id is refused. An area that caught no one asks no
one. A GM-hidden creature in the area of a player-owned creature's Action is not offered (`undisclosed` on its
candidate, which the chooser's payload leaves out) and so stays chosen. With `targeting.count` its user keeps at most
that many ("up to six creatures of your choice in": Slow); a hidden creature then stays chosen only while those its user
kept leave room for it, and is spared otherwise, so no refusal tells of it (2026-12-28). An area that covers only hidden
creatures asks its player nothing, as an empty one does. An `appliesTo: {from: "area"}` healing entry with no save
outcome or `share` may go to any creature the area covered, chosen or not, and comes even when none was chosen (Land's
Aid, Q77): only the healing stages run with no chosen target; attacks, saves, damage and effects do not. The converter
writes it on "each creature of your choice in a/an/the/that ..." and "... within N feet of" (Land's Aid, Sleep, Weird,
Intimidating Presence, Wave of Terror, Pipes of Haunting), with the count on "up to <n> creatures of your choice in"
and "Choose up to <n> creatures in a" (Mass Cure Wounds); also on "While in the aura, creatures of your choice" (Holy Aura) and on a
cast whose text says "you can force that creature to" save (Conjure Woodland Beings, its later triggers `affects: "enemies"`);
a plain "each creature" stays every creature (Q74). Other uses: any homebrew blast or blessing that spares or picks
creatures in its area. Shortcut: a lasting area's later triggers (entering, a turn in it) affect every creature (or
`persistence.affects`), not asked again, unless a trigger's own Action opts in with its own
`targeting.refinementPolicy` (below, "Its caster's turn": wave E A13).

A dead creature (Foundry's Defeated status, `deadCreature` in `foundry-v14-creature-tokens.mts`) is an
object, not a creature, so no area takes it (live 9, 2026-11-20): not an instant area or its preview
(`foundryAreaTargetTokens`), a lasting area's trigger (`apply`), an Emanation's turn Trigger
(`tokensAround`), nor a turn Trigger's swallowed or condition-held creatures (`around.swallowed`,
`around.condition`). The same check keeps it from a reaction's pick (`redirectCandidates`) and out of the
way (occupancy). An Action aimed at it alone still reaches it (Revivify is single-target). Shortcut: no
area Action targets the dead, so there is no data key for one that would.

Foundry 14.369 offset conventions matter here. Square offsets are `{i: row, j: column}`, and a square
vertex `(x, y)` is the top-left corner of offset `{i: x, j: y}`. A hex vertex is the one corner its
incident hexes share. Both are asked of the grid rather than assumed from a corner order (see
[foundry-tactical-grid-adapter.md](foundry-tactical-grid-adapter.md#field-and-vertex-identity)).

Live (two browsers, 14.369, 2026-10-14): Player1 placed each shape with real mouse clicks on a square
Scene and on a hex (odd-r) Scene. The layout was a caster, two goblins and a bystander.

- On both grids a 5-ft burst hit both goblins, and a 15-ft cone and a 30-ft line from the caster's edge
  hit only the goblin in their path.
- The preview showed exactly the fields that resolved: 9 squares or 7 hexes for the burst, 9 for the
  cone, and 6 for the line.
- An off-edge click only warned, and Escape cancelled without a card.
- The `wildpath.areas` Quench batch pins the same layout on Foundry's own grids.

Not yet: gridless Scenes (refused: "Areas need a square or hex grid").

## Persistent Areas

An area Action with `area.persistence` leaves a lasting area behind once it completes. The decisions
were made by the maintainer on 2026-10-14.

```js
area: {shape: "radial", size: {value: 10, unit: "ft"},
  persistence: {duration: {unit: "round", value: 10}, concentration: false, oncePerTurn: true,
    elevation: {bottom: 0, top: 0},
    triggers: [{on: ["area.entered", "turn.started"], action: { /* an ordinary ActionDefinition */ }}]}}
```

- **A duration by expression (2026-11-29).** `duration.value` may be a ValueExpression of rounds instead of a number
  (Magic Circle's hour more for each slot level above 3). The areas adapter works it out once as the area is placed
  (workDuration: `create`, and `deriveArea` for what an opened section or a spent budget leaves), with its caster (`actorSystem`) and the level it was cast at (`{type: "context", path: "castLevel"}`: its
  slot's, else the spell's own), and writes the number into the Region's flag, so `areaExpired` and everything after it
  read a number. One that can't be read or is not above 0 is told to the GM (`AreaDurationUnread`) and the area lasts
  until ended. Its dice (`1d4` rounds) are rolled once then by the dice policy (2026-12-25); a roll closed unrolled counts as unread. The Homebrew Builder shows no number for it and keeps it
  while its rounds field is left empty.
- **Storage.** A lasting area is a Foundry Region, V14's successor to templates. The rules live in
  `flags.wildpath.area` (schema 1): the covered fields, the caster, the vertical band, the triggers and
  the per-turn record. Foundry draws exactly those fields as a `grid` shape, visible to everyone.
  WildPath's fields, not Foundry's drawing, decide who is inside (`foundry-v14-persistent-areas.mts`).
- **Triggers.** Each trigger's `action` resolves through the authority, with the caster as source and
  the affected creature as its only target. Saves route to that creature's controller, and the result
  posts its own card. Triggers answer `area.created`, `area.entered`, `area.exited`, `area.moved`, `area.rammed`,
  `area.ended`, `turn.started` or `turn.ended`. Every trigger's run carries its area as the Action's `parentArea` (below).
- **As it comes into effect (2026-11-22, wave D A19).** A trigger on `area.created` acts once, as the area comes into
  effect (made by `create`, or a pending opening at its Open), as one Action on every creature it covers then (one per
  creature when it gives a `leavesArea` effect; a Token removed from the scene is not in it), with no cover against it
  (Q37): a fissure's save as it opens, a pit's fall as its floor gives way, a burst of flame as a ward is raised.
- **As it ends (2026-11-23, wave E A8).** A trigger on `area.ended` acts once, as the area ends for any reason, as one
  Action on every creature it covered then, through the same path as `area.created` (`answerOnce`), with no cover (Q37,
  Q150 (f) default) and `area.ticks` written in. Every end reaches the active GM's `onRegionDeleted`: concentration, its
  duration, a spent budget, Dispel Magic or an opposite light, its caster's death (`endsWhen`), its clock's `ends` or a
  resize to nothing, a parent's end and a GM's delete (Q150 (a) default). It runs **last**, after the walls, sections, children, opened walls, light, release
  and the concentration marker have gone, because its saves may wait on players and nothing of the area should stand
  while they do. Its Region is gone, so the authority reads no `parentArea` for it (`parentAreaOf` returns null).
  ```js
  {on: ["area.ended"], action: {save: {/* … */}, damage: [{expression: {type: "add", terms: [
    {type: "dice", number: 12, faces: 6}, {type: "dice", number: {type: "context", path: "area.ticks"}, faces: 6}]}}]}}
  ```
  - A spent budget's end still answers it (the budget gate in `dueRuns` passes `area.ended`), and the run spends no
    budget. A pending opening (never in effect), a Region whose Scene is no longer in `game.scenes` (a guard: whether
    V14 fires `deleteRegion` on a Scene's deletion is unverified) and an attached area whose Token is already gone
    (it covers nobody) answer nothing. An end while no GM is active runs nothing, as for the rest of the cleanup.
  - Validation refuses on an `area.ended` trigger `once`, `per` and `turnOf` (it acts once, on no caster's turn),
    `push.out`, a `fall` without `feet` and `opens` (there is no area left to step out of, fall into or open across),
    and a `leavesArea` effect (nothing is held while in a gone area). A `ticks` gate is allowed (an end that does
    something only once the area is old enough).
  - Uses: Delayed Blast Fireball's explosion (12d6 + `area.ticks`d6 with `clock: {at: "turn.ended"}`); a homebrew fused
    bomb or a rune that bursts when dispelled; a homebrew collapsing cave-in that knocks everyone still in it prone.
- **The area that ran an Action: `parentArea` (2026-11-22, wave D A19).** Every lasting area trigger's run (`apply`'s,
  a caster-turn group's, `area.created`'s) passes `parentArea: {sceneId, regionId}` to `runAuthorityAction`, beside the
  intent like `noCover` (never from a client). The authority reads that Region as the Action starts (`parentAreaOf`)
  into `options.parentArea: {sceneId, regionId, topology, fields, castLevel, depth?}` (an emanation's fields where it
  stands then), so the Action's follow-ups find it though it ended since: `push.out` steps out of it when the Action has
  no area of its own, a `fall` with no `feet` drops as deep as its `depth`, and `opens` lays its openings across it. An
  area's `depth` is its `persistence.depth` (a positive number of feet: a pit's, a trapdoor's), or an opening's rolled
  depth in its place.
- **A ram (2026-11-21, Q33).** A carried area's `area.rammed` acts on each creature whose space its carrier ends a
  voluntary move in, and did not start it in, while the carrier has `occupancy.ram` (movement-paths.md "Creatures' spaces"): Flaming Sphere
  rolled into a creature makes that creature save against its spell, at its caster's DC and slot dice. The active GM
  runs it once, on `movement.completed` (`rammed`), and spends the carrier's movement, so it moves no more that turn.
  It reads where the move ended from the event (the Token document can still read the square before), and spends the
  movement once the move is paid for (the event's `settled`, 2026-12-24).
  The rammed creature shares the sphere's space afterwards and still saves as its own turn ends beside it (Q99 (d)
  default). The converter reads "If you move the sphere into a creature's space, that creature makes the save"
  (and 2014's "ram the sphere into a creature") into the carried area's `area.rammed` trigger and the Roll's ram.
- **Enemies only (2026-10-18), allies only (2026-11-22).** `persistence.affects` picks the one side a lasting area
  acts on, judged by Token disposition against its caster's Token (`areaSpares`, the hostility adapter):
  - absent: everyone in it;
  - `"enemies"`: skips the caster and every creature of its disposition, so a neutral creature is still affected
    (Spirit Guardians);
  - `"allies"`: acts only on the caster and creatures of its own non-neutral disposition (Q110 (a)); a neutral caster's
    allies are itself ("you and your allies": Nature's Sanctuary's Half Cover, a homebrew turn-start blessing); a secret
    Token is on the hostile side.

  The cast that makes the area aims at the same side (`foundryAreaTargetTokens`, 2026-12-30), so Spirit Guardians' cast hurts no ally.

  With no caster Token both spare everyone. It is deliberately not the auras' `affects` (an aura's "enemies" leaves
  neutral creatures out) nor the turned-hostile record (Q47): an area's side is fixed by dispositions. One meaning holds
  for the whole area: its triggers, what they hold on a creature (a spared creature takes over nothing in `release`),
  and its Difficult Terrain (movement-paths.md: a homebrew briar patch with `affects: "enemies"` slows only foes).
  A spared creature spends none of its once-per-turn use. It is copied to `flags.wildpath.area.persistence.affects`;
  an older Region without it acts on everyone, as before.
- **Bars on its edge (2026-11-22, wave E A2).** `persistence.bars: {who?, moves?, way?, pressed?, attacks?, unaffected?}` keeps some creatures from
  crossing the area's edge, on any lasting area (an emanation too, unlike `blocks`, since it judges creatures rather
  than raising walls):
  - `who` (a predicate, targeting.md's facts): the creatures barred, judged with the caster as source as a trigger's
    `eligible` is (Q30, `ineligibleTarget`); absent, every creature. Never barred: a creature the area's `affects`
    spares, one on another plane than its caster (`planeOf`), one its rules leave untouched by the area's Action
    (`Unaffected`, its caster's own excepted, as for a trigger: Antimagic Field's held effect lets its creature through
    a spell's bars), and the Token an attached area surrounds (it carries the edge). For that test an area with `bars`
    keeps its Action's `actionTags` on the flag (`flags.wildpath.area.tags`);
  - `moves` (a non-empty list of `"voluntary"`, `"forced"` and `"teleport"`, default `["voluntary"]`, empty only beside `attacks`): the moves judged
    (see the forced and teleport paragraph below);
  - `way` (default `"in"`): `"in"` refuses a step from outside to inside, `"out"` the reverse, `"both"` either; a step
    that stays inside or outside is never refused, so a creature already inside when the area is made stays there and
    may cross only where `way` allows.

  `barredCrossing(flag, token, {from, to, feet}, kind)` (the areas adapter) is the one test: the way a step between two
  footprints' fields crosses a barred edge, or null, with each footprint's height against the band as `areaCovers`
  judges it (both use `footprintCovered`). `areaBarPolicy(token, {elevation})` is the movement authority's transition
  policy for a voluntary move (movement-paths.md), composed with Frightened's: a refused step is `AREA_BARRED` ("<label>
  bars it from entering." or "... leaving.", told to a player as `WILDPATH.REFUSAL.AreaBarred` or `AreaBarredOut`). It
  judges the GM's drags too, as Frightened does, since the GM moves the monsters a ward keeps out; each step is
  judged at the heights it goes from and to (`feet`), and a change of height within one grid space (no step) as one step in
  place, so a flier cannot drop through a banded area's top nor rise out of it; only moves that are no walk (V14 displacement, a Teleport
  Token Region's, and Token configuration edits) pass. A pending opening bars nothing. It is
  copied to `flags.wildpath.area.persistence.bars`; an older Region without it bars nothing. Uses: Hallow's "can't
  willingly enter" for the chosen types (`who` with `oneOf` on `actor.system.details.type`), a homebrew binding circle
  that keeps a summoned fiend in (`way: "out"`), a beast-warding hedge.

  **Forced and teleport moves (wave E A3).** `areaBarsLanding(token, position, kind, {from, along}?)` (the areas adapter) is
  `barredCrossing` for a move between two places rather than a walked path: from where the Token stands (or `from`, a
  top left) to `position` (a top left, at its `elevation`, else the Token's), it returns the first barring area's
  `{label, way}`, or null. Its callers are the moves WildPath judges as an Action's own:
  - `"forced"`: `forcedStepBlocker` (foundry-v14-forced-movement.mts) stops a push, a pull or an aimed push's walk at the
    edge as it stops at a wall, so `pushLanding` refuses an aimed landing past it (`WILDPATH.PUSH.Blocked`) and a
    creature carried along (foundry-v14-carry.mts) stops there too, except at an area attached to its carrier (`along`:
    its edge moves with them); a throw (`push.thrown`) landing across it, on its
    floor, is refused (`WILDPATH.TELEPORT.Barred`), and the space beside an occupied landing is never one across it.
    Both the client's placement and the authority judge a landing through `pushLanding`;
  - `"teleport"`: the client's teleport placement (`placeFoundryTeleport`) refuses a landing across it
    (`WILDPATH.TELEPORT.Barred`), and the authority (the runtime's `foundryActionIntentToStagedOptions`) judges the
    landing again, never trusting the client's point: a teleport Action's (`teleport`), and a swap's (`swap`) for both
    creatures, each landing where the other stood (`along` the other, so an area attached to it is skipped: it moves too).
    It refuses before anything is spent, an Action the authority runs included (unlike `bars.attacks`). A creature a
    teleport brings along (`teleport.withTargets`) takes the free space beside the landing nearest it that no bar keeps
    it from (`along` the teleporter), staying put when none is. When the swap or teleport is made (the teleport
    adapter's `afterResolution`), a reaction rider's is judged too: a swap (`rider.swap`), and an Action's swap again
    so a ward placed since the authority's check still counts, moves neither creature when `swapBarred` finds either
    landing across a bar (each `along` the other); a creature teleporting beside the one it protects
    (`rider.teleportNextTo`: Protective Bond) takes the nearest free space beside it no bar keeps it from (an area it
    carries goes with it), staying put when none is. A form trading places with its creature (`swapTokens` without
    `teleport`) is not a teleport and is never barred.

  `spaceBeside` itself never calls it, so a creature stepping out of a new wall (`stepOut`) or reappearing from
  Banishment is never barred. Uses: Antilife Shell's "passing through" against a Shove (`moves:
  ["voluntary", "forced"]`, `way: "both"`), Forbiddance's "can't teleport into" (`moves: ["teleport"]`), a homebrew
  dimensional lock (an emanation with `moves: ["teleport"], way: "both"`).

  **Pressed (wave E A4).** `bars.pressed: "ends"` (validated: only on an area that surrounds a creature or object, an
  emanation or one cast on an object) ends the area when its anchor's move carries its edge across a creature it bars,
  in a way it bars: the creature newly inside under `"in"`, newly outside under `"out"` (one already inside left
  behind), either under `"both"`. Who is barred is `barredCrossing`'s test (`who`, `affects`, plane, `Unaffected`); the
  bars' `moves` do not apply, since the creature itself does not move and `pressed` is the opt-in, so any move of the
  anchor counts, forced and teleport included (the design's default; a creature removed from the scene is not pressed, nor a dead one or an actor-less Token, which
  are objects).
  `pressedAreas(owner, {previous, position})` (the areas adapter) returns those Regions for a step; a Scene with a
  pressed attached area checkpoints every step (`hasCrossingAreas`), the movement authority records the step's presses on its
  operation (`areaPresses`) and, once the step commits, ends each (`press`: `end` and the GM notice
  `WILDPATH.NOTICE.AreaPressed`) before the step's aura sweeps. It neither refuses nor holds the move. Without it the edge
  simply passes over creatures, as before; a barred creature already inside when the area is made stays there. Uses:
  Antilife Shell's "If you move so that an affected creature is forced to pass through the barrier, the spell ends"
  (`way: "both"`), a homebrew binding emanation (`way: "out"`, `pressed: "ends"`) that breaks if its bearer walks off
  the fiend it holds.

  **Reaching across (wave E A14).** `bars.attacks` (a predicate over the Action's `actionTags`, validated as one) names
  the Actions a creature the bars hold may not aim across the edge in a barred way: under `"in"` from outside at a
  creature inside, under `"out"` the reverse, under `"both"` either; both inside or both outside is never refused, and
  `moves` do not apply. Who is held is `barredCrossing`'s test (`who`, `affects`, plane, `Unaffected`, never the area's
  own anchor). The creature an attached area surrounds counts as inside it whatever its `includesAnchor`, since the
  edge lies around it, so a goblin outside Antilife Shell cannot reach its caster. `areaBarsReach(sourceToken,
  targetToken, definition)` (the areas adapter) returns the first barring area's `{label, way}`, or null; without
  `attacks` an area bars no reach. The tags come from rule-elements' `actionTags`, so a predicate can tell a 5-ft reach
  (`range:reach`) from a longer one (`range:reach-long`), a spell (`spell`) and an attack's type (`attack:ranged`). The
  authority checks it for each chosen target (`foundryActionIntentToStagedOptions`, refusal
  `WILDPATH.REFUSAL.AreaBarredReach`); authority Actions are exempt as for `Forbid`, and an area Action is not judged
  per creature it covers (shortcut). A reaction is judged the same way where it is offered (the reaction provider adds a `reachBarred.<trigger id>` gate to each trigger while its Scene has an area with `attacks`): one whose creature the event fixes (`reactionTargetTokenId`: an Opportunity Attack's mover, judged where its step starts, `event.data.previous`, as is a ward it carries itself; a Riposte's attacker) is not offered while the bar holds; one that picks its creature as it runs (`targetChoice` `creatures` or `around`) is not judged (shortcut). The movement hosts (staged and the native before-step window) pass the provider's `context` to their triggers' predicates, as an Action's reaction windows do. The in-play bar does not grey such an Action out beforehand. A bar is copied with the rest of `bars` into the Region flag, and a cast-time choice bound into
  it (`bindChoice`, action-configuration.md) reaches the Region already bound. Uses: Antilife Shell's "can't reach
  through it" except with spells, Ranged or Reach attacks (`{all: [{tagsAny: ["range:reach"]}, {notTagsAny:
  ["range:reach-long", "spell"]}]}`, `way: "both"`), a homebrew bramble hedge creatures walk through but no one melees
  across (`attacks: {tagsAny: ["range:reach"]}`, `way: "both"`, `moves: []`: an empty `moves` is valid only beside
  `attacks`, and judges no move), a homebrew ward that keeps ranged attacks from leaving it (`attacks: {tagsAny:
  ["attack:ranged"]}`, `way: "out"`).

  **Untouched across (wave E, cast-tag).** `bars.unaffected` (a predicate too, validated as one; empty `moves` are valid
  beside it as beside `attacks`) names the Actions that a creature the bars hold may aim across the edge in a barred way,
  but which leave the creature on the far side untouched, as its own `Unaffected` would: the authority checks it for each
  target (`areaBarsReach(sourceToken, targetToken, definition, {bar: "unaffected", castLevel})` beside the target's
  `unaffectingRule`), so an area Action leaves that creature out and a targeted one still targets it, spent on it for
  nothing, its card naming it. Both bars' predicates see `actionFacts` (rule-elements.md): the tags and the level a spell
  is cast at (`castLevel`). A cast-time token standing alone in such a predicate (`"{{spell-slot}}"`, bound by the
  Action's spell-slot choice) is validated as a number only when one of the Action's choices binds it (`bindChoice`);
  an unbound one is refused. Use: Globe of Invulnerability, `{moves: [], way: "in", unaffected:
  {all: [{tagsAny: ["spell"]}, {not: {atLeast: {path: "castLevel", value: "{{spell-slot}}"}}}]}}`, a spell below its own
  slot's level cast from outside (its caster counts as inside its emanation, as for `attacks`). Shortcuts: the emanation
  follows its caster although the Globe is immobile (an emanation always does); a lasting area's own trigger (a Cloudkill
  drifting in) carries no cast level or `spell` tag, so it is not judged; objects are not protected.

  **What the converter reads (wave E C2).** Wording, never names (`dnd5e-to-wildpath.mjs`, `lastingArea` and its
  helpers):
  - "Choose (one or more | any) of (these | the following)[ creature types | types of creatures]: <list>", every word of
    the list a creature type (singular or plural; any other word and nothing is read), is a required select-many
    choice `creature-types` (`WILDPATH.PROMPT.CreatureTypes`, its options `WILDPATH.CREATURE_TYPES.<Type>`) with
    `bindChoice`, added only when the area uses `{{creature-types}}` as `{oneOf: {path: "actor.system.details.type",
    values: ["{{creature-types}}"]}}`: as `bars.who`, or as each trigger Action's `targeting.eligible` when the
    trigger's sentence says "of a chosen type" (Hallow, Magic Circle; Forbiddance).
  - "prevents creatures other than <types> from passing or reaching through (into) it" is `bars {who: not those types,
    moves: ["voluntary", "forced"], way: "both" ("in"), attacks: <the short-reach predicate above>}`, with `pressed:
    "ends"` for "If you move so that an affected creature is forced to pass through" (Antilife Shell); "can't willingly
    enter the area (Cylinder)" is `bars {moves: ["voluntary"], way: "in"}`, `who` the chosen types when there are any
    (a text naming "the chosen type(s)" whose list was not read bars nothing, by hand, rather than everyone);
    "creatures can't teleport into the area" is `bars {moves: ["teleport"], way: "in"}` (Forbiddance); "A creature inside
    the <cage> can't leave it" is `bars {moves: ["voluntary", "forced"], way: "both"}` (Forcecage, gap F3: its bars keep others
    out too; its teleport save is by hand), and in its solid form (`solidForm`: an activity named "Solid ..." or "... Globe",
    also Wall of Force's globe by "Nothing can physically pass through the wall") `attacks` and `unaffected`
    `{tagsAny: ["attack", "spell", "damage:<each type>"]}` as well, so that nothing is aimed across it either, a dragon's breath
    included (bars read an Action's damage types whether it is tagged so or not). As such an area appears, a creature only partly in it
    steps out (`clearEdge`: a placed area whose bars stop `forced` moves both ways; shortcut: always out, though Wall of Force lets its
    caster pick the side); "Any spell of
    level N or lower cast from outside the <barrier> can't affect anything within it" is `bars {moves: [], way: "in",
    unaffected}` (`spellWardOf`): with "blocks spells of 1 level higher for each spell slot level above N+1" and a
    spell-slot choice, a spell below `{{spell-slot}}` (the choice gets `bindChoice`; an item's cast at a fixed level,
    which drops the choice, writes that level in), else `castLevel` at most N (Globe of Invulnerability). A utility spell
    with bars is placed at dnd5e's template, else at "up to N square feet of floor space to a height of H feet" (a cube
    of side √N snapped to 5 ft, `elevation {bottom: 0, top: H}`; Q149 (c) default, the GM redraws it).
  - Sides: a `WHILE_IN` sentence naming "you and your allies" makes the area's effects held (`area.entered`, ending on
    leaving) and `affects: "allies"` (Nature's Sanctuary, Rod of Alertness' Plant Rod), with `includesAnchor` on an
    emanation so "you" is inside it; its cover conditions are named in words ("Half Cover"); the rest of its text is an
    "area:" note. Difficult Terrain "for your enemies" is `affects: "enemies"` (Conjure Minor Elementals).
  - Its caster's hits in it (2026-11-29, gap-analysis p-own-emanation): "any attack you make deals an extra 2d8 damage when
    you hit a creature in the Emanation" (`ownAreaHitRules`) is the emanation's `sourceRules` (below): an ExtraDamage on
    `damage` with the predicate `{atMost: {path: "attack.distance", value: <its size>}}`, "This damage is Acid, Cold, Fire,
    or Lightning (your choice when you make the attack)" its `damageTypes` (one type its `damageType`; none the attack's
    own), and "The damage increases by 1d8 for each spell slot level above 4" its dice count
    `N + 1 × (castLevel - 4)`. Its passive damage activity of those dice ("Bonus Attack Damage") is folded, and the side's
    "area:" note goes only when every sentence of its text is one it reads (`ownAreaHitAllRead`).
  - A ward against its chosen types (2026-11-29, gap-analysis fw-area-wards, `areaWardTrigger`): beside its bars, "isn't
    possessed, Charmed, or Frightened by them while in the area" (Hallow) and "Targets within the Cylinder can't be
    possessed by or gain the Charmed or Frightened condition from the creature" (Magic Circle) are a held
    `ConditionImmunity` to the conditions named `from` the chosen types (rule-elements.md, "Immune only to some givers";
    Hallow's "while in the area" makes it `suppressOnly`, so such a charm is still given and held off while inside) with
    the `unpossessed` Unaffected, and "The creature has Disadvantage on attack rolls against targets within the Cylinder" a held `RollMode` on
    `attacked` whose predicate is `attack.attackerType` among the chosen types. Both ride one `area.entered` trigger's
    custom effect (`ward`, `endsWhen: "leavesArea"`), so a creature has it while inside, as the area appears and on
    entering, and loses it on leaving; the conditions are its creature's again once it leaves. Nothing is read without a
    chosen-types list or with a word that is no condition. shortcut: the Unaffected wards against any creature's
    possession (as Protection from Evil and Good's); Magic Circle's teleport save and whom it wards outside when
    reversed, and Hallow's Extra Effect stay by hand ("area:" note); Magic Circle's "can't gain" also suppresses a condition gained before its
    creature entered.
  - **A choice at casting (2026-12-30).** `bars.way` may be a `{{choice}}` like any other text of the area. "You can cause its
    magic to operate in the reverse direction" (Magic Circle) is a `direction` choice bound there (`in` or `out`), whose `out`
    has a `keepEffect` on the ward trigger's id, so a reversed circle keeps them in and wards nobody inside. An option that
    drops a trigger this way is how one cast selects among an area's effects.
  - An area lasting for its bars alone drops what its cast only marked or gated (Antilife Shell's marker, Magic Circle's
    teleport save, which stays by hand). Such a ward or side may last "Until dispelled" (no duration: Hallow), a day
    (14400 rounds: Forbiddance), its activity's duration (a feature's minute) or a formula of its cast level (Magic
    Circle's "@item.level - 2" hours: `{type: "multiply", terms: [600, <castLevel - 2>]}` rounds, a duration by
    expression, below; at its own level the formula must give some time). A passive damage activity whose
    condition names entering or a turn boundary is the area's repeat (Forbiddance's), its damage-type choice joining the
    cast's configuration.
  - A utility activity named Move whose text says "you can move the <Shape> up to N feet", beside the activity placing
    that shape as a lasting area, is `moveArea {of: <that Action's id>, distance: N}` (Nature's Sanctuary (Move)).

  The same parts serve homebrew written by hand: a beast-warding circle (`who` on `["beast"]`, `moves: ["voluntary",
  "forced"]`), a binding circle (the chosen types with `way: "out"`), a dimensional lock (`moves: ["teleport"], way:
  "both"`) on an emanation.
- **Eligible creatures (2026-11-20, Q30).** A trigger's Action may carry `targeting.eligible` (targeting.md), judged
  with the area's caster as its source (`ineligibleTarget`): a creature it leaves out is skipped by that trigger, on every
  event, and spends none of its once per turn. The converter writes `seenBySource` on a carried area's triggers whose
  sentence says "a creature you can see" (2024 Conjure Animals, beside `affects: "enemies"` for "you can force": its
  enemies are asked directly, none spared).
- **A stat block's area held by Concentration (2026-12-27, `concentrationArea`: the Djinni's Create Whirlwind).** "Whenever
  the whirlwind enters a creature's space or a creature enters the whirlwind", lasting "until [its] Concentration on it
  ends": the save is the area's own trigger on `area.created` and `area.entered`, sharing the area's once per turn; "the
  djinni is unaffected" is `targeting.notSelf`; what a failure gives "while in" it ends on leaving. "At the start of each of
  its turns, the Restrained target takes" is a second trigger, `turn.started` with `once: "turn"`, for whoever is
  `fromSource.restrained`; dnd5e's activity with that damage is no Action. An area with no duration of its own lasts as
  long as the Concentration. Carrying the held creatures along is by hand.
- **Once per turn.** By default a creature is affected by one area at most once per combat turn, even if
  it both enters and starts its turn there. `oncePerTurn: false` turns this off. Outside combat there
  is no limit. The record is one per area and creature, shared by all its triggers.
  - A turn boundary counts in the turn it belongs to (2026-11-14). Foundry runs `_onEndTurn` after the Combat has
    advanced, so `turn.ended` takes the ended turn from Foundry's turn `context` ({round, turn}), which
    `WildPathCombat` passes to `onTurn`. A creature that enters Spirit Guardians or Moonbeam on its own turn is not
    hit again as that turn ends, and one moved back in on the next creature's turn is. Every record is keyed on the
    creature's own combat (`combatOf`), for a move as for a turn, not the one the GM's tracker shows.
  - Converted areas (2026-11-14). One repeat on entering and a turn boundary shares the area's record only when its
    text says "only once per turn" (Spirit Guardians, Moonbeam, Cloudkill, Wall of Thorns). Otherwise the converter makes
    them two triggers with `oncePerTurn: false`, the entering one `once: "turn"` when it says "the first time ... on a
    turn": a creature that enters Wall of Fire on its turn and ends it there takes the damage twice (Wall of Fire, Control
    Water's whirlpool, Web, Sleet Storm, Zone of Truth), and an entering with no such words comes every time (Grease).
  - A trigger of its own (2026-11-14). A trigger with `once: "turn"` keeps its own record (`applied.<tokenId>-<index>`,
    its index in `triggers`). It comes at most once a combat turn across its own events, whatever `oncePerTurn` says,
    and neither spends nor is spent by the area's shared record (Q28). Absent, a trigger shares the area's record.
    Outside combat it comes once while its creature stays in the area (the record `stay`, freed as it leaves), so a
    trigger answering entering and leaving gives one save for a crossing, and each new entering gives another
    (2026-11-22, wave D A16 review).
    ```js
    persistence: {oncePerTurn: false, triggers: [
      {on: ["area.entered", "turn.started"], once: "turn", action: {/* … */}}, // once a turn, entering or starting there
      {on: ["turn.ended"], action: {/* … */}}]}                                 // its turn end, every turn
    ```
  - Once in the area's life (2026-11-21). A trigger with `once: "area"` comes once while the area lasts, on whichever
    creatures its first run reaches, in or out of combat (`applied.area-<index>`).
  - Several turn boundaries (2026-11-13). A converted area whose two or more triggers answer only `turn.started` and
    `turn.ended` (Hunger of Hadar: Cold as a turn starts, an Acid save as it ends) gets `oncePerTurn: false`. Each
    boundary comes once a turn anyway, and sharing the record would let the start of a turn cancel its end. The
    converter's `areaRepeats` reads each passive save or damage from the sentence naming its save ability or damage
    type. Each repeat has its own damage ids, so a higher slot reaches only the repeat it scales. "The Cold or Acid
    damage (your choice) increases" becomes an option choice (`upcast-damage`), one option per damage type, the first
    preselected. A repeat that answers entering ("enters the area for the first time on a turn") gets `once: "turn"`,
    so it neither repeats nor cancels another boundary's repeat.
- **Its caster's turn (2026-11-21, wave D).** A trigger with `turnOf: "source"` answers `turn.started` and
  `turn.ended` of the area's caster (its `sourceTokenId`), not of the creatures in it, whose own turns it ignores; its
  other events are unchanged. Earthquake's save "at the end of each of your turns" is one, and a homebrew pulse ward
  ("at the end of each of your turns, every enemy in the zone takes 1d6 Radiant") another. The converter reads that
  wording (`lastingArea`, 2026-11-22), and "each creature on the ground in the area" as the band `{bottom: 0, top: 0}`.
  ```js
  {on: ["turn.ended"], turnOf: "source", action: {/* … */}}                                   // every creature in it
  {on: ["turn.ended"], turnOf: "source", once: "area", action: {targeting: {type: "self"} /* … */}} // the area's own act, once
  ```
  - `onTurn` runs the areas the combatant stands in first, then each area it is the caster of (`runSourceTriggers`),
    trigger by trigger in their order. An area an earlier trigger ended answers no more, nor any later area of
    that caster's it ended: one deleted, or a concentration area once a trigger's Action broke its caster's
    concentration (read from that Action's own result, as its follow-ups delete the Region only after it returns).
  - A self-targeted trigger (`targeting: {type: "self"}`) acts once, on its caster, wherever it stands; it keeps its own
    once-a-turn record (`<caster token id>-<index>`). Any other is one Action for every creature the area covers (its band
    and filters as for any trigger, one damage roll), with no cover (Q37). One whose effects end on leaving
    (`leavesArea`) is one Action per creature, as its effects are stamped per creature.
  - **Its caster's pick (2026-11-23, wave E A13, AL P10).** A trigger whose Action carries
    `targeting: {type: "multiple", count?, refinementPolicy}` is refined like any target set (targeting.md): the
    creatures the trigger reaches are its candidates, `count` the most kept, and the caster's player answers
    (`playerOf`, the first active non-GM owner; the GM when there is none or its Token is gone). `runGroup` (one Action
    for every creature) and `runOne` (a creature entering or starting its turn in it) both pass it as
    `initiatorUserId`; a trigger without a policy has no initiator and hits everyone it reaches, as before.
    `runAuthorityAction` keeps the policy and caps its minimum at the creatures given (multiplayer-authority.md), so a
    lone creature (`runOne`) is asked only when its pick may spare it (`minSelections: 0`) and is otherwise affected
    unasked. Shortcut: a trigger whose Action gives a `leavesArea` effect runs once per creature, so it cannot also
    refine (validation refuses it) until a pick is made once for the group and then split.
    Storm of Vengeance's third round is `{count: 6, refinementPolicy: {requiresSelection: true, minSelections: 6}}`
    behind a `ticks: {from: 2, to: 2}` gate; other uses: a homebrew ward that each round smites one intruder of its
    caster's choice, a healing spring that mends up to two creatures in it. A GM-hidden creature stays chosen
    while the count has room for it (`undisclosed`).
    ```js
    {on: ["turn.started"], turnOf: "source", ticks: {from: 2, to: 2},
      action: {targeting: {type: "multiple", count: 6, refinementPolicy: {requiresSelection: true, minSelections: 6}} /* … */}}
    ```
  - **What each creature gets, its caster's pick (2026-11-29, gap-analysis area-pick).** A trigger's Action with a
    picked draw (`draw: {pick: true, choiceId, perTarget: true}`, action-definitions.md "Drawn choices") asks its caster's
    player, for each creature it acts on, which of its options reaches it; the areas adapter needs nothing more, since
    `runOne` (one creature entering or ending its turn) and `runGroup` (all of them, one Action) both run it as any
    Action, and the draw stage asks once per creature after its targets are known. Its options' parts, the save among them
    (`save.id`), reach only the creatures picked for them. Conjure Celestial: the cast and its Cylinder's
    `{on: ["turn.ended", "area.entered"]}` trigger are the same Action, Healing Light or Searing Light per creature, once a
    turn. The converter reads "For each creature [you can see] in the <area>, choose which of these <options> shines on it"
    (`PICKS_EACH`, `pickedArea`) on a utility spell: each passive activity named in its text is an option (its parts take
    the option's id, its cast-level dice the spell slot's), the sentence naming "one of the <options>" gives the trigger's
    events (BOUNDARIES), and "you can see" a sight `eligible`. Moving the Cylinder with its caster and its Bright Light stay
    by hand ("area:" note). shortcut: a pick is never declined ("you can bathe it"), as each option is one its caster may
    want on any creature; upgrade with an option keeping nothing if content needs it.
  - **Kept by its `id` (wave E B2, A13).** A trigger may carry an `id` (a non-empty string, validated) that an option
    choice's `keepEffect` lists, so a cast keeps one of several triggers (Symbol's glyph effects, a homebrew rune whose
    caster picks fire or frost); an id-less trigger is never dropped. The configured definition is what the area is made
    from (`create` reads `effectiveDefinition`), so the Region holds and runs only the kept triggers, and its
    index-keyed once records index that stored list; the Item keeps them all (action-configuration.md).
  - The creatures it covers share the area's once-per-turn record as for any trigger, keyed on its caster's turn.
  - With no combat turn to wait for (outside combat, or a caster that is no Combatant), a `once: "area"` caster-turn
    trigger runs as the area is created; a repeating one waits for combat, as other turn triggers do.
  - One filter, `dueRuns`, decides every trigger's runs, `apply`'s and these: a spent budget, Unaffected, `eligible`, a creature on
    another plane than the caster (`planeOf`: a Trapped prisoner's turn start asks nothing, live round 10),
    the dead, `affects` (a self-targeted caster-turn trigger excepted), its clock's `ticks` gate, a budget's springs
    (below) and the once records, which it writes with the springs count in one update before anything resolves.
- **Until its user's next turn (2026-12-25).** `persistence.duration: {unit: "turnStart"}` lasts until the start of its
  caster's next turn, `{unit: "turnEnd"}` until the end of it; `value` (a whole number, 1 without one) counts further
  turns. It becomes a `clock` with `ends` as the area is placed (`persistentAreaRegionData`), so one placed on another
  creature's turn is right too, and one placed on its caster's own turn outlives that turn's end. Refused beside a
  `clock`. Outside its caster's combat world time ends it, 6 seconds a turn (below). The Builder: "Counted in". A homebrew ring of
  sparks lasting "until the end of your next turn" is `{"duration": {"unit": "turnEnd"}, "triggers": [...]}`.
- **An area's clock (2026-11-22, wave E A7).** `persistence.clock: {at?, every?}` gives an area an age that its
  triggers can read and be gated on, so one area changes over its life without a definition per stage.
  ```js
  clock: {at: "turn.ended", every: {value: 1, units: "rounds"}}           // both optional: {} ticks at each caster turn start
  {on: ["turn.started"], turnOf: "source", ticks: {from: 1, to: 1}, action} // only at the first tick (its second round)
  {type: "dice", number: {type: "context", path: "area.ticks"}, faces: 6}  // as many d6 as it has ticked
  ```
  - **Ticking.** On its caster's turn at `at` (`turn.started` by default; `onTurn`'s `tickClock`, on the GM running the
    turn), after the expiry pass and before that turn's triggers, so they read the new age. It counts 6 seconds a turn
    into `flags.wildpath.area.clock: {seconds, last}` with the turn key in `last`, so a repeated hook never ticks
    twice. Its age, `areaTicks`, is `floor(seconds / every)` (`every` a `time.elapsed` interval of a round or more, a
    round by default, so the age never skips a number; a minute clock ticks every 10 caster turns). It never ticks on
    another creature's turn, nor while it is a pending opening. An area without a clock is 0 ticks old.
  - **World time (wave E A10).** A clock whose `every` is a minute or more also counts the world time the GM moves on
    (`updateWorldTime`, `areas.onWorldTime(dt)` on the active GM, one change after another) while its caster is in no
    started combat (`combatOf`), at most 24 ticks a change (the rest dropped, as for a `time.elapsed` Trigger): 10
    of its caster's turns make a minute in combat, world time outside (Q150 (e) default). A round clock (the default)
    never ticks on world time, so a storm cast before a fight waits for it, unless its ticks end it (`ends`, or a duration to
    its user's next turn): then world time counts them too, and no 24-tick cap keeps such a clock from its end (2026-12-29).
  - **`ends: N`** (a positive whole number): at its Nth tick the area ends (`end`, so its `area.ended` triggers answer),
    before that tick's triggers; a `turn.ended` clock's last tick ends it once that turn's end has been answered. Uses: Eversmoking Bottle's smoke dispersing 10 minutes after it is closed, a homebrew
    fuse of 3 turn ends (`at: "turn.ended", ends: 3`) with an `area.ended` blast.
  - **`resize: {size?, top?, min?, max?}`** (feet a tick, at least one of `size` and `top`, neither 0): each tick
    changes an attached area's size (an emanation, an `onObject` area or a summon's carried area), or since 2026-12-29 a placed
    full radial area's, by `size`, kept within `min` (0 by default) and `max`, its Region redrawn around its anchor (`resizeArea`); and its band's top by
    `top`, the Region's `elevation.top` with it. A change that brings its size to 0, or its top to or below its bottom,
    ends it; otherwise each creature it now covers is entered and what each it left held while in it ends (`rehome`,
    shared with a moved area's `relocate`). Validation wants `size` only on an area that surrounds a Token or a full
    radial one without `blocks`, and `top` only under an `elevation.top`. A placed one is a row of fields wider or narrower all
    round for each grid distance (`grown`), so it needs no center, and one moved or burnt in part grows from what it covers;
    so does an `onObject` area cast without its object. Uses: Eversmoking Bottle's smoke (`{size: 10, max: 120}` with a
    minute clock), Tsunami's falling wall (`{top: -50}`), a homebrew Gathering Storm (`{size: 5, max: 30}` and a
    caster-turn trigger of 1d6 + `area.ticks`d6).
  - **`drift: {distance, carries?}`** (wave E A11; feet a tick above 0): after any resize, each tick moves a placed
    area `distance` feet in a straight line from its caster's center through its own (`driftArea`), snapped to fields
    (measured from the center of the field its center is in, so an even-width area drifts alike for casters mirrored
    either side of its line; on a square grid the longer axis moves whole fields, as a push does: `lineFields` in the
    forced-movement adapter),
    passing walls as a cloud does; with its caster on its center, or its caster's Token gone, it stays. Several ticks
    at once (world time) move it that many times as far in one move. It moves through `relocate`, its walls re-cut if
    it opens them: each creature it now covers that it did not is entered (once a turn), and each it no longer covers
    loses what it held only while in it. With **`carries: true`** each creature it covered (on its caster's plane, not
    removed from the scene, never another wall's section Token) first moves by the same displacement as forced
    movement (`forcedDestination` aimed at its own spot moved by it, `forcedStepBlocker`), the farthest along it first
    so that none blocks another, one field an awaited update (on a Scene with a crossing area Foundry commits a longer
    move one checkpoint at a time, the rest after its update returns); a wall, a creature or the Scene's edge stops it
    short, and the area then leaves it behind (released as above). Its carried steps neither enter, leave nor move in
    that area (the adapter's in-memory `carrying`, read by `crossed` and `moved` while the movement authority approves
    each step on the same GM), though any other area it is carried into or out of sees it as any forced move. Validation refuses drift on an
    area that surrounds a Token (an emanation, `onObject`), on a wall that blocks (it stays where it was made), in a
    wall's `sections.leaves`, and `carries` beside `bars` (its own edge would stop the creatures it carries). Uses:
    Cloudkill and Incendiary Cloud (`{distance: 10}` at each caster turn start), Tsunami (`{distance: 50, carries:
    true}`, its damage a caster-turn trigger that runs after the move on everyone covered then), a homebrew rolling
    boulder (`{distance: 30, carries: true}` and a bludgeoning `turn.started` trigger) or a slow fog bank on a minute
    clock. shortcut: the direction is always straight away from the caster (Q150 (b) default: the GM drags the Region
    for Incendiary Cloud's "a direction you choose"); upgrade with a chosen direction when one is wanted.
  - Every clock update (its count, a resize, a drift) passes `{wildpath: {areaMove: true}}`, so `onRegionUpdated` never reads it
    as a GM drag (which would move the fields again or snap a blocking area back).
  - **`ticks: {from?, to?}`** on a trigger: `dueRuns` passes it only while the age is in that range (whole numbers
    from 0, both inclusive, either open; validation wants a clock beside it). Storm of Vengeance's stages are triggers
    on its caster's turn start gated 1 to 1, 2 to 2, 3 to 3 and 4 onward. A trigger that holds something on whoever is
    in the area (`endsWhen: "leavesArea"`) reaches those inside as its `from` is reached, not only who enters later.
  - **`stages: [{from, difficultTerrain?, obscures?}]`** (2026-12-30): what the area becomes from a tick of its clock on, in place of
    what it was. `enterStages` writes it on the Region's flag and swaps its movement cost, so everything that reads a lasting
    area needs no more. Storm of Vengeance's rain and wind from its fifth turn are `{from: 4, difficultTerrain: {types: []},
    obscures: "heavily"}`, with a trigger gated from 4 that holds a Forbid on ranged weapon attacks. shortcut: only these two change;
    add light or bars when an area needs them.
  - **`area.ticks`.** A context path any expression in a trigger's Action may read. `runOne` and `runGroup` write the
    area's age in (`fillContextPaths` in value-expressions.mjs, shared with the summons adapter's `summon.level` and
    `summon.mod` and its cast level), working out a dice count it sits in and flooring it at 0 (a count that also reads
    a number known only at resolution, a castLevel or a modifier, is left for resolution). A lasting area nested in the
    trigger's Action (an `opens`, an `area.persistence`, a `leaves`) keeps `area.*` in its own triggers, for its own age. Delayed Blast Fireball's bead is
    12d6 + `area.ticks`d6 with `at: "turn.ended"`; a homebrew rising flood deals 1 + `area.ticks` cold on each of its
    caster's turn starts. Validation refuses an `area.*` path anywhere but in a lasting area's triggers
    (`refuseAreaPathsOutsideTriggers`; wherever a persistence sits: `area`, `summon.area`, `opens`, `sections.leaves`),
    as nothing else writes it in and an unfilled one rolls 1 die or fails resolution. An upcast's added dice reach it
    (action-configuration's `addDiceToExpression`).
  - The Region's flag keeps the clock (`persistentAreaRegionData`); triggers are copied whole, `ticks` with them.
    Only `at`, `every`, `ends`, `resize` and `drift` are read: validation refuses any other clock key rather than
    ignore it.
  - **What the converter reads (wave E C3).** Wording and dnd5e's activity data, never names (`dnd5e-to-wildpath.mjs`:
    `lastingArea`, `sheddingArea`, `targetingOf` and the helpers named here); each read fires only on the sentence quoted:
    - *Stages* (`turnStages`): "At the start of each of your later turns" makes each passive save or damage named
      "Turn N", "Turns N-M" or "Turn N+" a `turn.started` trigger with `turnOf: "source"` and `ticks: {from: N - 1, to:
      M - 1}` (open for "+") under `clock: {}`; "strike six different creatures" in its paragraph gives its Action
      `targeting: {type: "multiple", count: 6, refinementPolicy: {requiresSelection: true, minSelections: 6}}` (Storm of
      Vengeance).
    - *An end* (`endsExploding`): "When the spell ends, the <it> explodes" makes the passive save or damage whose own
      condition is "when the spell ends" an `area.ended` trigger, the area placed at that activity's template (Delayed
      Blast Fireball's 20-ft sphere); "the damage increases by XdY whenever your turn ends (starts)" is `clock: {at:
      "turn.ended"}` (or the default) and its first damage part's dice plus `X × area.ticks` dY. Its damage keeps its slot
      scaling (`ownedRepeat`), its other passive activities fold away, and the rest is an "area:" note.
    - *Drift* (`areaDrift`): one sentence with "moves N feet away from you" and "at the start of each of your turns" is
      `clock.drift: {distance: N}`, with `carries: true` for "along with any creatures in it" (Cloudkill, Incendiary Cloud,
      Tsunami), and an "area:" note for the rest of its text (what the creatures in it must do, "in a direction you
      choose": Q150 (b) default, straight away). A spell's lasting area on a clock drops dnd5e's itemUses note
      (its uses counted the rounds its clock now counts); an item's stays. A drifting area
      also lasts for that alone. On one, "height is reduced by N feet" is `resize.top: -N` with the band `{bottom: 0,
      top: <its height>}`, "N feet thick" a wall's `width`, and its passive repeat whose condition names "start of each of
      your turns" its caster-turn trigger (`driftTurnTrigger`): the dice of the sentence after the drift's ("or take 5d10")
      less one die a tick ("damage ... is reduced by 1d10": `(5 + 1) - area.ticks`, so its first tick deals 5d10), only on
      creatures that sentence allows ("Huge or smaller": `eligible` on `size`).
    - *Growth* (`sheddingArea`): "Each minute ..., the size of the Emanation increases by N feet until it reaches its
      maximum size of M feet" is `clock: {every: {value: 1, units: "minutes"}, resize: {size: N, max: M}}` in place of
      dnd5e's size step (Eversmoking Bottle; closing it is an Action of its own, `moveArea.detach`; a wind clearing it a minute later is by hand).
    - *A glyph* (`springingArea`): "Once triggered, the <glyph> ... filling a N-foot-radius Sphere with Dim Light for M
      minutes" is a radial area at its template (at least 5 ft) with `budget: {springs: 1, leaves: {radial N, duration,
      light: {dim: N}, triggers}}` and one action-less `area.entered` trigger (Q150 (c) default: stepping on it); each
      passive save with that Sphere's template is a leaves trigger with its option's id on `area.created` and the events
      of the sentence naming its activation, kept by a select-one choice's `keepEffect` (Symbol).
    - *Layers* (`layeredArea`): "one layer at a time through all the layers" makes each row of the table its text embeds
      (the table-row reader `tableOptions`, shared with a drawn table) an `area.entered` trigger with the save of the
      passive save whose parts every row names, `oncePerTurn: false`; "You and creatures you designate" is `affects:
      "enemies"` (Q150 (d) default), "sheds Bright Light within N feet and Dim Light for an additional M feet" its light
      (Prismatic Wall). Its 20-ft blinding zone is its `margin`; its layers end one by one ("Layers" below).
    - *Rings and globes* (`targetingOf`): a dnd5e `ring` template is radial with its width (else 5 ft), a `sphere` with a
      width below its size hollow with at least 5 ft (Blade Barrier's Blade Ring; Prismatic Wall's globe).
    - *Ended by* (`areaEndings`, 2026-11-29): "until a strong wind ... disperses it" is `endsWhenReached` a `wind` Action, and
      "exposed to <type> burns away in N round(s), dealing XdY <Type> damage to any creature that starts its turn in the
      <type>" is that damage type taking the fields reached, leaving them burning (below, "Ended by what reaches it");
      a spell whose text "disperses gas" is tagged `wind`.
    - *A repeat's typo*: "ends it turn there" reads as "ends its turn" (`LASTING_WORDING`, `BOUNDARIES`), so Blade
      Barrier's and Black Tentacles' saves repeat on entering or ending a turn there.

    The same data serves homebrew written by hand: a fused bomb (`clock: {at: "turn.ended", ends: 3}` with an `area.ended`
    blast of 2d6 + `area.ticks`d6), a rune trap that springs three times and leaves burning ground, a rolling boulder
    (`drift: {distance: 30, carries: true}`), a ring of thorns (radial `size: 20, width: 5`).
- **Entering.** Being moved into an area counts as entering, and so does an aura moving over a creature.
- **A move into an area stops there.** If an area affects a creature during its own (voluntary) move, the
  move stops after the step that entered, and the rest of the move stays unspent (WildPath pays only the
  steps taken). The player is told why. This stops a player who forgot the hazard from being dragged
  through it. Forced movement is affected but not cut short. Entering an area that has already affected
  the creature this turn does not stop it.
  - A Scene with an entry hazard checkpoints every step of a drag.
  - Each step's approval records the areas that step enters (fields and band). The step ends at the last
    waypoint Foundry passed: it puts an intermediate one where a Token crosses a Region with behaviours
    (Difficult Terrain), so the first one can still be outside the area (live, 2026-11-14, DMG Webs).
  - The after-step pause holds the Token while the area acts.
  - The stop is an ordinary interruption (`reason: "entered-area"`).
- **Leaving.** A step out of an area answers `area.exited`, and so does a creature an aura stops
  covering because its caster moved on. Leaving never holds or stops the mover: the creature is already
  on its way out. It applies before any area the same step enters. Once per turn is shared with the
  area's other triggers (those without a record of their own), so a creature the area already affected this turn is not affected again on
  leaving.
  - What a trigger gives only while in the area (a `leavesArea` ending, read with `endsOn` in either place and any
    form since wave E A16: 2024 Web's Restrained `metadata.endsWhen: "leavesArea"`, 2026-11-07; a homebrew bog's
    Restrained `metadata.endsWhen: ["damaged", "leavesArea"]`; a custom effect's own `endsWhen`) carries the Region's id (`metadata.regionId`), stamped as the trigger applies it. Leaving the
    area deletes those effects first, whatever once per turn says. So does the area moving off the creature (an
    Action's move or the GM dragging its Region), and the area ending, for every creature on its Scene. An area with
    such an effect notices exits even with no `area.exited` trigger. A condition is one instance per source (Q19), so
    the webs' Restrained is stamped beside a Net's and leaving the webs ends only theirs. A custom effect (Spirit
    Guardians' Half Speed, 2026-11-14) is still one effect (Q93 (d)): it is not stamped when its creature already has
    it from elsewhere, matched by its status, its custom id, never by its missing condition type, so another spell's
    custom effect on the creature does not stop the stamp.
  - Overlapping areas holding one custom effect (wave D A13): two Antimagic Fields, two Spirit Guardians' Half Speed.
    An area entered while its creature holds that custom effect stamped by another area refreshes it with that area's
    stamp (given unstamped, it would overwrite the stamp and never be released); it still acts, so entering it stops a
    mover as entering any area does (Q139 (b) default). Leaving the area that stamped it, the
    area moving off it or ending hands it over instead of deleting it when another area covers the creature and has an
    entering trigger whose `heldOnly` part gives that custom effect and acts on the creature (`affects`, Unaffected and
    `eligible` as for its own runs, the rules of what the area it leaves gave it left out, as they are going: Winked Out's
    own `Unaffected {}` would bar every heir; never a removed Token or a dead creature, which enter or are passed by no area):
    one update renames `metadata.regionId`, so nothing goes off and on again. A step's
    exit is judged where the step ended: the movement authority keeps that position beside the step's `areaExits`
    (`areaExitPosition`, in memory) and passes it to `apply` for `area.exited`, as exits may resolve after the Token
    has moved on; every other release judges where the Token stands. Conditions are untouched: each area stamps its
    own instance (Q19). Limits: a save-gated custom effect is never handed over (the other area's save decides it), so
    leaving the first area ends it even inside the second; a step that leaves one area and enters another holding the
    same effect hands it over, then the entering gives it again (refreshed, with a card), as entering any field does.
  - One with no outcome policy (no `saveOutcomePolicy` or `checkOutcomePolicy`: Spirit Guardians' Half Speed, whatever
    the save) is on every creature in the area (`heldOnly`, 2026-11-14). An entering trigger gives it again on each
    entering, even when once per turn has already spent that trigger's save and damage (stepping out and back in on one
    turn), and the area gives it, alone, to each creature it covers as it is created (and as a summon's carried area
    appears), so a creature caught by the cast is stamped too. The converter then leaves it off the cast's own effects.
    A save-gated one (Web's Restrained) waits for its trigger as before.
- **Moving in it (2026-11-14).** A step answers `area.moved` for each area it moves the creature in, with the feet it
  moved there (`moved`): one grid distance for each space of the step that ends in the area. A step in from outside
  counts only its part inside, a step out counts nothing, and a teleport moves in none. Distance is what movement
  measures (any step to an adjacent space is one grid distance, diagonals and straight up or down too); Difficult Terrain's doubled cost is not
  distance. A trigger with `per: N` deals its damage once for every N feet of the step, rounded down, in one
  resolution and one roll (2d4 three times is 6d4, through the ordinary RollRequest, so physical dice too): Spike
  Growth's `{on: ["area.moved"], per: 5, action}`. Without `per` it acts once per step. Moving in an area never holds
  or stops the mover, comes after leaving and before entering on the same step, and neither checks nor spends once
  per turn: every step hurts. Any movement counts, forced included ("when a creature moves into or within the area";
  the text names no kind).
  - A Scene with such an area checkpoints every step (`hasCrossingAreas`), so a drag is one space a step and each
    space resolves on its own, with its own card: a 15-foot walk through Spike Growth posts three 2d4 cards, not one
    6d4 card (live, 2026-11-14; the total is the same). This is kept on purpose: each space is its own resolution, so
    a later rule can stop a creature dropped to 0 Hit Points partway (not done yet: moving in an area never holds the
    mover).
  - The one-roll merge applies only to a step of several spaces that Foundry does not split into checkpoints. Such a
    step is cut along a straight line into equal parts, and each part that ends in the area counts (shortcut).
  - Converter: "moves into or within the area ... for every N feet it travels" (`DISTANCE_WORDING`) becomes that
    trigger, and the cast itself only makes the area, so a creature already in it takes nothing as it appears (live,
    2026-11-14: SRD Spike Growth had no trigger and its 2d4 at the cast). Other "for every 5 feet traveled" wording
    (Etherealness' shunting out of an object) stays by hand.
- **Removed from the scene (wave D, plan S1's crossing guard).** A Token carrying `flags.wildpath.removed` (the
  marker the removed adapter keeps on a Token it hid for a `removes` status, until its release has placed it) enters
  and moves in nothing: `entered`, `moved` and the entering half of `swept` (a creature it carries the aura over, or
  any creature while its aura's caster is marked) leave it out. So a released prisoner reappearing in an area, or a
  GM dragging a hidden one, calls for no save. Leaving is still processed (`exited`, the exiting half of `swept`), so
  an effect held only while in an area (`leavesArea`: Spirit Guardians' half Speed) is released when it reappears
  elsewhere. Areas appearing or moved onto a creature (`create`, `relocate`), an area rammed into its space (`rammed`)
  and turn triggers do not read the marker: separation there is left to the removing status's plane, its creature's own
  (`planeOf`: `<plane>:<its uuid>`), which an authority Action's target loop leaves out (targeting.md). The marker is
  any truthy value; the removed adapter writes `{hidden}` and clears it with null after the release's Blink.
- **Auras.** An `emanation` surrounds its caster with no placement clicks, and its Region is attached to
  the caster's Token, so Foundry carries the drawn cells along. Who is inside is recomputed around the
  caster's current footprint. When the caster's step carries the aura over a creature, the aura has
  entered that creature. The caster's own move is never held by its own aura.
  - To another Scene (2026-12-27). A portal or a cut and paste makes the Token there and deletes the old one, naming it in
    `replacements`; V14 deletes the old Token's attached Regions all the same. `onTokenMoved`, from the active GM's
    `deleteToken` hook, notes those Regions and makes each again around the new Token (`remake`): the same flag, so its
    rounds, budget and records go on, with the new Token's and caster's ids, that Scene's grid and Level floor. The caster's marker
    names the new Region and Token. The noted Region's own deletion (`onRegionDeleted`) only lets go whom it held on the
    old Scene: the marker stays. Who came along is held by the new Region, and who stands around it there gets what it holds
    (`holdCovered`), as when an area appears. A summon's area follows its summon the same way, its caster staying behind or not. A
    creature's own carried area is left to `ownAreas`. On a Scene without a grid no area can stand, so it ends. Read in V14's
    source and run on a stand-in for it, not yet checked live.
  - Its own Token inside (wave D A13, Q138 (a) default). `persistence.includesAnchor: true` (a boolean, default false;
    validated only on an emanation or an area cast on an object) puts the Token an attached area surrounds, its caster
    or object, inside it wherever it stands (`areaCovers`), copied into the Region flag. So the area gives its held
    effects to its caster as it appears, the caster's turn triggers in it apply to it, and it never enters, leaves or
    moves in the area it carries (`crossed`, `moved`, `swept`). Antimagic Field's caster: it cannot cast through the
    field but keeps concentrating. Other uses: 2024 Aura of Life's "you and your allies", a homebrew lantern whose calm
    covers its bearer.
    ```js
    area: {shape: "emanation", size: {value: 10, unit: "ft"}, persistence: {includesAnchor: true, triggers: [/* … */]}}
    ```
  - Its own space (wave E A5). `persistence.includesSpace: true` (a boolean, default false; validated only on an
    emanation or an area cast on an object) adds the cells its anchor Token stands on to the area (`areaFields` passes
    `includeOccupied` to `createReachFootprint`), so another creature sharing that space is in it, while the anchor
    itself still is not (`areaCovers` is unchanged; that is `includesAnchor`). It is copied into the Region flag; a
    carried area (`summon.area`) is worked out and drawn with it, and a cast emanation is placed with it
    (`foundryAreaFootprint`), so the caster's space is drawn and a creature sharing it is caught by the cast, never the
    caster (`foundryAreaTargetTokens` leaves an emanation's caster out). A lasting emanation of size 0 without it covers
    nobody, which stays valid: it still sheds its light and holds concentration from its creature.
  - Its anchor's step only (wave E A5). A trigger's `mover: "anchor"` (only on a trigger whose `on` is
    `area.entered` and/or `area.exited`, only on an emanation or an area cast on an object) answers only when its anchor's
    step carries the area onto or off a creature: the movement authority's `resolveAuraSweeps` calls `apply` with
    `{swept: true}`, and `dueRuns` drops such a trigger otherwise. So a creature stepping in or out, or the area appearing
    around it (`appear`), never runs it. A Region flag without the key behaves as before. Fire Form (a size-0 area with
    `includesSpace` and `{on: ["area.entered"], once: "turn", mover: "anchor", action}`) burns a creature whose space the
    elemental enters, once a turn, and never one walking into the elemental. Other uses: a Tar Ooze that Restrains what it
    flows over, a homebrew trampling charge whose aura acts only on those it runs over; `includesSpace` without `mover` is a
    rolling boulder whose space hurts whoever enters it, either way. `mover: "creature"` (same limits, gap F3) is the
    reverse: only a creature's own step in or out runs it, never its anchor's sweep nor the area appearing. An Ooze Cube
    (a size-0 area with `includesSpace` and `{on: ["area.entered"], mover: "creature", action}`, beside `occupancy.share`)
    engulfs a creature walking into the cube, while the cube moving over creatures stays its own Engulf Action; its
    action's `targeting.eligible` leaves out a creature already under all of Engulf's conditions (one dragged back in).
    ```js
    area: {shape: "emanation", size: {value: 0, unit: "ft"}, persistence: {includesSpace: true,
      triggers: [{on: ["area.entered"], once: "turn", mover: "anchor", action: /* 1d10 Fire */}]}}
    ```
- **Empty areas.** An area that catches nobody still happens: it is paid and leaves its lasting area.
  `targeting.required` now defaults to false for `area`, and the target-dependent stages pass through
  when nobody was targeted.
- **Height alone.** A willing move straight up or down has steps like any other (movement-paths.md, "Up and down"). A fall, or a
  change within one grid space, has none and tells no movement event, but the authority still works out what it enters, leaves, moves in, sweeps and presses
  (`areaCrossings`), and those areas answer once it is done.
- **Elevation.** The `elevation` band is relative to the floor of the caster's Level. A missing bound is
  open, so a ground hazard is `{bottom: 0, top: 0}`. A creature is inside only if its height overlaps
  the band. A floor between the area and a creature stops it too (Q168, 2026-12-28: `shutByFloor`): the area's own height
  and Level are `flags.wildpath.area.floor: {height, level}`, an attached area's are its Token's. Every
  Level's floors count, so a step up the stairs is judged before its Token changes Level. What an area leaves lies where it lay
  (`floorOf`); one its caster moves from another Level takes that Level's floor, `band` and Region `levels`; a GM's drag keeps
  its height. An area placed before that field goes by heights alone. Without its own band, a placed area (not an emanation) keeps its `area.height` from the floor (Sleet
  Storm's 40-foot Cylinder; shortcut: not the cast's point height). A Cube or Sphere without a height reaches its size up (2026-12-31: a flier
  60 feet over a Web is not in it), from the highest of its Level's floor, its point and its caster, and is open below; `elevation: {}` keeps it open. One around a creature or object (attached) without a band reaches its size
  above and below that Token, wherever it goes (`reachedHeights`, 2026-12-31: a flier 60 feet over Spirit Guardians is not in it, on
  areas already placed too); its Region's own heights say the same and Foundry moves them along, for terrain. One left where it is (`fixed`, `detach`) keeps the
  heights it had there as its band. Several areas can share a field, for example one on the ground and one in the air, and each
  one acts independently.
- **Duration.** It is counted in rounds. An area runs out N rounds after the turn it was created on, and
  is deleted at that turn's start, before anyone in it is affected. Its rounds pass in its own combat: the one
  holding its caster's Combatant (a started one first), whatever combat the GM's tracker shows; a caster that is
  no Combatant takes the tracker's. That turn is the Combatant whose turn it was (`createdAt.combatantId`, 2026-11-20),
  wherever it now stands in the order, so a Combatant joining ahead of it (a summon rolling its own Initiative) does not
  end the area a turn early; an area made before that field keeps its recorded index.
- **World time (2026-12-29, owner's answer to Q170).** A round is 6 seconds of world time, so an area cast outside a fight ends
  once its time has passed, and is gone after a Long Rest. `onWorldTime` (the `updateWorldTime` hook, active GM) deletes the
  Regions whose time is up, on every Scene, as the turn does, so all that hangs on them ends the same way
  (`onRegionDeleted`). An area with no duration stays, and one another area left (`parentRegionId`) lasts as its parent does.
  - **After the summons.** The runtime lets summons whose time is up leave first: V14 writes each Token an ended Region held,
    and the server refuses that write for a Token deleted meanwhile, with an error on the GM's screen.
  - **Stored.** `flags.wildpath.area.lasted: {at, seconds}` (optional): the seconds it had lasted at world time `at`.
    `areaExpired` adds the world time since, and the rounds of the fight that counts it (`createdAt`). Nothing is written
    as time passes. The clock itself (`timeUp`, `joinedClock`, `carriedClock`, `clockAfter`, foundry-v14-creature-tokens) is
    shared with summons (companions.md "Ending").
  - **Into a fight and out of it.** At the first turn of a fight on its Scene that finds it counted by none (or its caster
    fighting in it, though another counts it), the fight counts it (`joinFight`). Once the combat is deleted, `onCombatEnded` puts the rounds passed
    into `lasted`, a round not full left out. So it never ends early at either step.
  - **Not twice.** Turns move no world time (`CONFIG.time.roundTime` and `turnTime` are 0), so time the GM moves on in a fight
    counts beside the rounds. shortcut: in a world that sets either, none counts during the fight.
  - **Time set back** counts again only once it has passed again; set back to before the cast, the count starts there.
  - **Older areas** have no `lasted`. They stood through the first world time that passes after the update, so they are
    counted from the start of it: they may last longer than they should, never shorter.
  - The promise `areas.onWorldTime` returns resolves once every area due by then has ended, for a caller that moves the clock.
- **Concentration.** A `concentration: true` area puts a "Concentrating: …" marker on its caster. The
  marker names the caster as its concentration source, so the existing concentration checks see the
  caster concentrating. A broken check ends every concentration area that caster sustains, through its marker
  (`endFailedConcentration`), also after the Token it was cast from is gone (concentration-resolver.md). The Region and
  its marker end together: removing either one removes the other (active GM).
- **Its caster's rules while it lasts: `sourceRules` (2026-11-29, gap-analysis p-own-emanation).**
  `persistence.sourceRules: [RuleElement...]` (additive; absent means none) are rules its caster has for exactly as long
  as the area: the areas adapter (`markSource`, on the active GM as it comes into effect) writes them on the caster's
  marker (`system.ruleElements`), the same marker a concentration area makes, so one area has one marker. An area with
  sourceRules and no concentration gets a marker too, named by the area's label and without the concentration flag; its
  uuid is kept in `concentrationEffect` all the same, so the marker and the Region still end together. Each
  `{type: "context", path: "castLevel"}` in them is written in once, with the level the area was cast at (else its
  spell's own level): an upcast's dice. Validation checks each is a RuleElement the engine knows.
  - Uses: Conjure Minor Elementals' extra damage on a hit against a creature in its Emanation (an ExtraDamage whose
    predicate reads `attack.distance`, rule-elements.md); a homebrew aura that gives its caster Advantage while it lasts;
    a zone that lowers its caster's speed while it holds it.
  - shortcut: what the rules read about the area itself is its size only (`attack.distance` against its feet), not its
    fields, so a creature in it on another plane or past its band still counts; upgrade with an "in this area" fact if
    content needs it.

Live (two browsers, 14.369, 2026-10-14): Player1 cast Burning Ground (2 fire on casting, then 4 fire on
`area.entered` or `turn.started`) on a goblin in combat.

- The goblin took 2, and a 9-field Region appeared for both clients.
- When the goblin's turn started it took 4, and a "Flames" card posted.
- Player1 then moved the caster on a four-step route through the fire. Flames hit on the second step
  (30→26), and the Token stopped there. Only those two steps were paid (30→20 ft), and the player saw "You
  stopped on entering Burning Ground. Your remaining movement is kept."
- Stepping out and back in on the same turn did nothing more.
- Shortened to 1 round, Burning Ground vanished at the start of round 2, before the caster standing in it
  was affected.
- A goblin's 50-damage blow broke the caster's concentration on Holy Ground: the check rolled 2 against
  DC 25. The Region and the caster's marker were removed, and the unrelated aura stayed.
- The caster backed off and cast a 5-ft Guardian Aura where nobody stood. It still completed, leaving the
  8 cells around the caster. The caster then stepped next to the goblin. Foundry moved the aura's cells
  with the caster, and the aura entering the goblin hit it for 3 ("Radiance"). The caster's move was not
  held.

Live (two browsers, 14.369): Player1's creature stood in a one-field Clinging Mire (3 acid on
`area.exited`) and made a two-field native move out. The mire hit on the first step (10→7, with a card),
and the move went on to its end (30→20 ft) without stopping.

Not yet: the staged (programmatic) movement path, falling when a creature walks into an opening (an Action's
`fall` drops only the creatures it acts on: Falling, below).

**Light (2026-10-15).** `persistence.light: {bright, dim, sunlight, darkness, dispels, spellLevel}` (radii in the
Scene's units):
- **Placement:** the area sheds light from its center as an ambient light, `flags.wildpath.areaRegion` naming its
  Region. The Region keeps the light's id (`flags.wildpath.area.lightId`), and deleting the Region deletes the light.
- **Darkness:** `darkness: true` makes it a darkness source (`negative`).
- **Attached areas:** an attached area (an emanation, or one cast on an object) uses its Token's own light instead,
  so the light moves with the Token. The Token's own light is kept in `flags.wildpath.area.lightToken.previous` and
  restored when the area ends. With several areas on one Token (Darkness from two casters, Daylight cast again), each
  keeps the light from before the first of them, the Token shows the last made (`lightToken.order`), and its own light
  comes back when none is left, whichever ends first.
- **Cast on an object:** `persistence.onObject: <choice id>` names a yes/no configuration choice. When it is chosen,
  the area surrounds the Token at its center and follows it (`anchorTokenId`, and the Region's attachment).
- **Dispelling:** `dispels: N` ends each overlapping area of the opposite kind, light against darkness, cast at level N
  or lower. The cast level is `flags.wildpath.area.castLevel`, from the spell slot chosen, else `spellLevel`.
- **Converted spells:**
  - The 2024 Daylight is a 60-ft radial area for 600 rounds: `{bright: 60, dim: 120, sunlight: true, dispels: 3}`
    (rule-elements.md, "Sunlight").
  - Darkness is a 15-ft radial area for 100 rounds, with concentration: `{bright: 15, darkness: true, dispels: 2}`.
  - Both have the "Cast on an object" choice.

Live (two browsers, 14.369):
- Player1 cast Darkness (2nd level), then Daylight "on an object" at a Lantern Token inside it.
- The Darkness, its darkness light and its concentration marker were gone. The Daylight Region was attached to the
  Lantern, and the Lantern carried 60/120 sunlight.
- When the GM moved the Lantern, the Region moved with it. Deleting the Daylight gave the Lantern its own light back.

Live (two browsers, 14.369): Player1 cast the SRD Daylight beside a Kobold Warrior, and its Region and sunlight light
appeared at the chosen point. The Kobold's Dagger showed 56% with Disadvantage. When the Region was deleted, the light
went with it, and the Dagger was back to 75%.

### Carried by a summon, and a damage budget (2026-11-14)

- **Carried by a summon.** `summon.area` (companions.md "Carried areas and matched saves") makes each summoned Token
  carry a lasting area of its caster's: `create` with an `anchor` attaches it to that Token (`anchorTokenId`, the
  Region's attachment), as the onObject branch does. Its triggers resolve with the caster as source, so its spell
  save DC and its slot's dice (the configured definition) are the caster's. The area never covers the Token itself,
  sweeps when the Token moves (`swept`), and sheds its light as the Token's own light. Its `castLevel` is its spell's
  (`carry` passes only the slot to `create`, else `metadata.spellLevel`), so Dispel Magic lists it and 2024 Darkness of
  that level over its light ends it; either way the spell ends (`end`, below; Q31, Q99 (f)). Foundry 14.369
  deletes a Token's attached Regions with it (`TokenDocument._onDeleteOperation`, from the designated user), so the
  area ends when the summon goes (read in the source, not yet checked live). Its triggers' once per turn is read as a
  placed area's is (the converter's `repeatTriggers`): one shared record only when its text says "only once per
  turn" (Conjure Animals), otherwise one trigger per event, entering "for the first time on a turn" once a turn on its
  own record (Guardian of Faith).
- **Drawn as worked out.** The carried Region's grid shape is `areaFields` around the Token at creation, never the
  Token's own space, so what is drawn is what is resolved.
- **No cover (Q37, 2026-11-16).** A lasting area's own trigger, placed, carried or attached, gives no cover: the areas
  adapter passes `noCover: true` through `runAuthorityAction` (beside the intent, given only by the authority's own
  callers) to `actionCover`, so no wall or creature between adds to a save or leaves a creature out, the creature carrying
  it and a caster far behind a wall alike (before, a placed area measured from its caster and skipped a creature its
  caster saw only through a wall). A creature's own Total Cover status (swallowed) still leaves it out (Q103 default).
  See [senses-and-cover.md](senses-and-cover.md#cover-2026-10-20).
- **Budget.** `persistence.budget: {damage: N}` ends an area once its triggers have dealt N damage in all
  (`flags.wildpath.area.dealt`, counted as `damage.applied` counts it: Temporary Hit Points and overkill included,
  Q29; only completed runs count, a failed or cancelled one changed no Hit Points). An area's spends run one after
  another, so two creatures resolved at once never read its `dealt` before the other's update is back. The strike that reaches N deals its full damage; then the area ends (`end`). `apply` reads the live Region first, so a creature a sweep
  listed after the end is spared. Guardian of Faith's 60; a homebrew ward or a spent trap reuse it.
- **Springs, and what a spent area leaves (2026-11-23, wave E A9).** `persistence.budget` is
  `{damage?, springs?, leaves?}`, with `damage` or `springs` (positive whole numbers) or both, and `leaves` only with
  `springs`. `springs: N` ends the area once its triggers have sprung N times (`flags.wildpath.area.sprung`): each due
  trigger on a creature springs it once, whatever its Action does, and a trigger may have **no `action`** (allowed only
  on an area with `springs`), so that it only springs it (a glyph stepped on). The count is read and written on the
  same per-area queue as the damage spends, so two creatures stepping on a one-spring glyph from two clients spring it
  once; in one call (a caster's turn over several creatures) the creatures after the last spring are passed by. Once
  the runs that used the springs have run (`springOut`), the area ends through `end` (its `area.ended` triggers answer,
  as any end's), then `leaves: {shape: "radial", size: {value, unit}, persistence}` comes into effect: a standalone
  radial area of that size around the spent area's center field, of the same caster, band, Level and cast level, with
  no `parentRegionId`, its rounds counted in its caster's combat (`createdAt`, so its own `duration` runs out), its
  `area.created` triggers acting on everyone in it. Their states join the springing step's results, so leavings that act
  on a creature stop its voluntary move as the area's own Action would. The last spring's runs spend no damage budget
  (the area is ending), so a damage cap reached on that spring still leaves its area. An area already gone (Dispel Magic first) leaves nothing; with its
  caster's Token gone nothing is left and the GM is told. `leaves.persistence` is any lasting area's, but with no
  concentration, elevation, endsWhen, dispellable, budget, blocks, walls, sections or onObject of its own.
  ```js
  budget: {springs: 1, leaves: {shape: "radial", size: {value: 60, unit: "ft"}, persistence: {
    duration: {unit: "round", value: 100}, light: {dim: 60}, triggers: [{on: ["area.created", "area.entered"], action: {/* … */}}]}}},
  triggers: [{on: ["area.entered"]}]
  ```
  Uses: Symbol's glyph and its 60-ft sphere (read by the converter since wave E C3, "An area's clock" above), a 2024 trap that springs only once
  (`springs: 1`: the Collapsing Roof), a homebrew rune trap that bursts three times and leaves burning
  ground, Cordon of Arrows' pieces (by hand until converted) and each of the Ring of Shooting Stars' spheres (converted:
  "Several from one use" below).
  shortcut: `springs` is a whole number, not the design's ValueExpression of the cast level (Cordon of Arrows' extra
  pieces per slot); upgrade when that read is built.
- **Several from one use (`count`, 2026-11-29, gap-analysis multi-area).** `persistence.count` (a whole number above 0,
  or a `{{choice}}` token its Action binds: the number its user chose) makes one use leave that many of its lasting area,
  each placed by its own clicks and each a Region of its own with the same persistence (its own springs, budget,
  concentration marker and light), as if cast once each. Only an Action's own placed area takes it (validation refuses it
  on an emanation, one cast on an object, and what an area leaves or opens), and at most `MAX_AREA_PLACEMENTS` (21; a
  bound choice's own `max` too), as many as the sanitizer passes on.
  - The client (`Item#use`) places the first as any area, then each other in turn (`areaPlacementCount`), and sends
    their clicks as `intent.area.more` (a list of placements, at most 20 of two points each; `sanitizeActionIntentPayload`).
    The authority (`foundryActionArea`) refuses a use whose placements are not exactly `count`, works out each footprint
    as the first's (range, shape), and gives the Action every creature any of them covers, once, each judged for cover
    from the origin of the area it is in (its target ref's `areaPoints`); `persistentArea.more` carries the other
    footprints, the areas adapter's `create` makes a Region of each after the first, and a `push.out` steps a creature
    out of whichever of them it stands in.
  - A count chosen as it is used is a `number` choice with `bindChoice` (`{id: "pieces", type: "number", min: 1, max: 4,
    effects: [{type: "bindChoice"}]}`): `"{{pieces}}"` becomes the number in `count` and wherever else the persistence
    names it, so a trigger's damage keyed on it is `{type: "table", key: {type: "constant", value: "{{pieces}}"}, rows}`
    (validation reads such a bound token standing alone as a number in a trigger's Action, as in a predicate).
  - Moved each in turn by one Action: `moveArea.each` ("Moving a lasting area" below).
  - Converted: the converter's `piecesArea` reads a utility whose dnd5e template count is its scaling (`@scaling` up to
    its `max`) beside "The first time the <piece> comes within <n> feet of a creature [other than you] ..., the <piece>
    ... disappears" (`piecesOf`): a radial area of that reach with `count: "{{pieces}}"`, `budget.springs: 1`, one
    `area.entered` trigger running the one passive save beside it (sparing its user, `targeting.notSelf`, where "other than you"),
    its activity's duration and concentration, "Each <piece> sheds Dim Light in a <n>-foot radius" as its light, and
    damage "based on the number of <pieces> you created" as the table its description holds, keyed on the count; and
    "As a Bonus Action, you can move each <piece> up to <n> feet" as a Move Action with `moveArea.each`
    (`moveAreaDefinition`). The SRD Ring of Shooting Stars' Lightning Spheres carry it.
  - shortcut: a piece placed beside a creature does not discharge until it or the creature moves (entering is a change),
    one moved past a creature springs only where it stops, "isn't behind Total Cover" is not judged (Q37: a lasting
    area's trigger gives no cover), "in an unoccupied space" is not checked, and the Move's "no farther than 120 feet away
    from yourself" is not; each is by hand (the Action's `area` note). Upgrade with a path-swept move or a leash range when
    one is wanted.
  - **Areas that don't last (`area.count`, 2026-12-27).** An instant area takes the same count on the area itself
    (`area: {shape, size, count: 4}`: Meteor Swarm's four spheres), a whole number or a `{{choice}}` token, with the same
    limits, placement and authority check; a creature in more than one is affected once. On a lasting area it means what
    `persistence.count` does, and wins over it. While the next one is placed, those already placed show in amber.
    Converted (`severalAreas`): dnd5e's template count on any shape but a wall (whose panels are its length) or an
    emanation; "up to ten 10-foot Cubes" (Fire Storm; 2014's "cubes" too) is a number choice from 1 to that count. Cubes that must touch each
    other are by hand.
- **Ending its spell (`end`, Q31, 2026-11-21).** The areas adapter's `end(region)` is how an area's spell ends, used by a
  spent budget, Dispel Magic choosing the area (`endEffectsOnTargets`' `endArea`) and an opposite `dispels` light: a summon
  carrying it is dismissed with its whole cast (`dismissSummon`, the summons adapter's `dismissCast`; its Region goes with
  its Token, and its caster's concentration marker with its last creature, companions.md), any other area's Region is
  deleted. Carried means summoned by the area's own Action (the summon's `actionId` is the area's `actionDefinitionId`):
  Darkness cast on an object Token, even a summoned one (a Spiritual Weapon, a Folding Boat), ends alone. An opposite
  light overlaps a carried area where its Token's light reaches (its dim radius: Flaming Sphere's 40 feet), not only
  its own ring; a placed area's light past its fields (Daylight's dim 60 feet) is not counted (shortcut).
- **For good (2026-12-30).** `persistence.permanent: true` (with a `duration`): once its whole duration has passed, the area stays
  instead of ending (`runOut`): no duration, no concentration (its caster's marker goes), no cast level, so Dispel Magic is not
  offered it. Concentration that broke earlier ended it, so nothing more is asked. Wall of Stone; a homebrew grove that takes root.
- **Not dispellable (2026-11-21, wave D S7).** `persistence.dispellable: false` (a boolean; default true, as before)
  makes `create` keep `flags.wildpath.area.castLevel` null whatever its slot or `spellLevel`. Every path that ends a
  spell area needs a cast level, so Dispel Magic never lists it (`spellAreasWithin`) and no `dispels` light ends it
  (`dispelOpposed` reads null as above every level); `endEffectsOnTargets` also reads a null level as none, not as
  level 0, should a `dispelArea` ever name one (the authority builds it only from `spellAreasWithin`). It is read only
  at creation, so it is not copied into the flag. On a summon's carried area (`summon.area.persistence`) it keeps only
  the area from Dispel Magic: aimed at the summoned Token, Dispel Magic still dismisses it, and its area with it.
  A summon's own `summon.dispellable: false` (companions.md) sets it on the area it carries too (`carry`).
  Uses: Antimagic Field, Earthquake's fissures, Wall of Force once lasting, a homebrew ward.
- **One at a time, and too far away (2026-12-25).** `persistence.replacesEarlier: true` ends the areas an earlier use of the
  same Action by the same creature left, on any Scene, once the new use's stands (`create`, by the `id:<action id>` tag, as
  `ends.ownAreas` finds them); all the areas of one use (`count`) stay, as do its other Actions' and another creature's.
  A use that places nothing ends nothing. `persistence.endsBeyond: <feet>` ends an area once the Token that made it stands
  farther than that from its nearest field, measured where movement was written to, when any movement ends and when the
  area itself is moved (`endBeyond`, the active GM only). A caster gone from the Scene ends nothing. It is refused on an
  emanation its user carries, and both are on a `CarriedArea`; on a summon's area it dismisses the summon.
- **Surfaces (2026-12-30, the `surfaces` world setting, off by default).** `persistence.surface: "<kind>"` (optional, copied into
  the flag) says what kind of ground a lasting area is: `fire`, `water`, `ice`, `electrified`, `steam`, `grease`, `oil` or `web`. A
  surface is an ordinary lasting area; `helpers/surfaces.mts` only adds data to it, and does nothing with the setting off.
  - **What a kind does** is `WILDPATH.SURFACES` (`config.mjs`): a name, its Region's colour and a `persistence`. An area that says
    only its kind (and how long it lasts) gets that persistence when it is laid (`laidPersistence`, its own keys winning); one with
    any rule of its own, as every spell's with one, keeps those alone. With the setting off an area that says only its kind is not laid.
  - **What changes it** is `WILDPATH.SURFACE_CHANGES`, rows `{from: [kinds], by: <Predicate>, to?, keeps?, over?}` read after the
    area's own `endsWhenReached` (`endingsOf`), so everything below about reaching holds: the active GM, the squares reached only
    (an attached area whole), a hit creature's squares by damage type, aiming at the area itself. An Action's facts also have
    `surface:<kind>` for the surface its own area makes. Without `to` it is gone. `over`: the new kind lies on top and the old one stays
    (electrified water). `keeps`: it lasts as long as the old one had left. The tag `water` puts fire out, `wind` clears steam.
  - **Whose it is.** What a surface becomes (`laySurface`) is still the caster's of the spell that made it, not of who changed it, and
    of the level it was cast at, as everything an area `leaves`: its damage and its Burning count for that caster. One the GM
    painted, or whose caster's Token is gone, is nobody's (`sourceActorRef` empty): each creature it acts on is the source of that Action,
    `metadata.sourceless` as the GM's own damage is.
  - **How long.** Its kind's own time (fire, steam and electricity 2 rounds) unless `keeps`; one only Concentration held also gets its
    kind's time, as the caster's Concentration does not hold the new one.
  - **Stacking.** A change or the GM's paint never lays a second surface of one kind on one square (`withoutSurface`; one an Action
    itself lays may overlap another's). Surfaces of one kind that act by their kind's rules (`isKindTrigger`) are one to a creature (`sameSurfaces`),
    in a fight or not: all of them together act on it once a turn, their appearing included, and stepping from one into the next is no
    entering. Different kinds may overlap, each acting for itself. Changes are all judged first and laid afterwards, so one Action never sets off a second
    change, and an area's own triggers reach nothing. Where an Action's own area, or the paint, is the kind the old one would become, that one
    alone is laid, with its own duration.
  - **In the air.** A creature struck over a surface it does not stand in changes nothing there, and an Action's area only what lies at the
    heights it reaches (below). Paint changes only surfaces of its own Level, at any height there.
  - **Taken back.** An Action taken back leaves the changed surfaces as they are and lists them (`reach` returns the changes told).
  - **Switched off** while surfaces lie there: they keep acting as they are until they end or are deleted, and nothing changes them any more.
  - **Told once.** One chat message for each Action, a line for each change. A surface that runs out says nothing, as any area.
  - `trigger.passes: true` (any lasting area): what it does to a creature walking in does not stop its move. Water wets whoever wades in.
  - **Wet ends magic** (owner, 2026-12-31): a condition's `endsMagic: [{status, endsWhen?}]` (`WILDPATH.CONDITIONS`, only Wet's: Invisible, and an
    Unconscious that damage ends) names the statuses whose magic it ends as it is given or given again (`endMagicBy`, active GM; `magicEndedBy`). Magic is an effect
    whose source tags (`sourceTags`, what an Antimagic Field reads) are `spell` or `magical`, or that ends with such an effect (Sleep's Unconscious
    with its marker). Hiding, a feature's effect, one the GM toggled and a creature at 0 Hit Points stay as they are, as does all of it with the setting
    off, whoever gives Wet. The chat says what ended. One given while Wet lasts stays until Wet is given again (the next turn's start in the water).
  - **Painted by the GM**: `game.wildpath.areas.paint({sceneId, surface, fields, topology, level?, elevation?, rounds?})`, on the active GM's
    client, which the Paint a surface tool (`applications/paint-surface.mjs`) calls with the fields of an area Action's own clicks.
    It first changes what it lies on, as a spell making that surface would. The tool's Remove surfaces calls `areas.unpaint({sceneId, fields,
    topology, level?})`: every surface of that Level loses those fields (`relocate`), or ends with its last one, an attached one whole (`end`; what another area
    laid beside it goes alone), so
    a spell's ends as when its Region is deleted.
  - Converted: ice and web Difficult Terrain (Ice Storm, Sleet Storm, Web), Web's burning, Create Water's rain (`water`) and Oil's Douse
    Space (`oil`, which now burns only once lit). The SRD's Grease says it is nonflammable, so it has no kind.
  - Homebrew: a module adds a kind to `CONFIG.WILDPATH.SURFACES` and its rows to `CONFIG.WILDPATH.SURFACE_CHANGES`. A trigger's Action id is kept behind the
    kind's (`surface:<kind>:<id>`).
  - shortcut: Baldur's Gate 3 checks a surface at half the distance walked into it; here entering it is enough, as for any area.
- **Ended by what reaches it (2026-11-29, gap-analysis framework 7, first slice).** `persistence.endsWhenReached: [{actions,
  fields?, leaves?}]` (copied into the flag) names the Actions whose area ends it. `actions` is a Predicate judged on the
  reaching Action's facts (`actionFacts` at its cast level: its tags, plus `damage:<type>` for each damage part it deals,
  tagged so or not, a chosen type as chosen, and a drawn part only when a creature drew it: Prismatic Spray's Red burns
  Web only when it was drawn). An Action reaches it when one of its placements' fields (the authority's
  `areaFootprints` option: `{sceneId, level, footprints}`, every area Action's, instant or lasting, each of several) overlaps
  the area's fields at a height it reaches there. Each placement says so (`heights`, `foundryAreaHeights`), and `reach` judges a
  lasting area by it as `foundryAreaTargetTokens` judges a creature: its `band` overlaps those heights (an open band always does), no
  floor lies between, and it is on the Action's Level. A Fireball 60 feet up leaves the grease below alone. The areas adapter's `reach`, on the active GM, runs once the Action completes and before its own
  lasting area is made, so an area never ends itself; each area takes its first matching entry.
  - Without `fields`, the whole area ends through `end` (a carried summon's cast dismissed, concentration ending with
    its marker): Fog Cloud, Stinking Cloud, Cloudkill and Incendiary Cloud, "until a strong wind ... disperses it",
    are `{actions: {tagsAny: ["wind"]}}`, and an Action that "disperses gas" (Gust of Wind) is tagged `wind`.
  - `fields: "reached"` takes only the fields reached; the rest stays (`relocate`, which releases whoever is no longer
    in it, so a webbed creature in a burnt cube is free), and an area losing every field ends. Validation allows it
    only on a placed area without walls: not an emanation, one cast on an object or a wall that blocks (its walls stand
    on its whole outline); an attached area that has it anyway ends whole.
  - `leaves`, a lasting area's persistence (validated as one; no concentration, elevation, endsWhen, dispellable,
    budget, blocks, walls, sections, onObject or endsWhenReached of its own), then stands over the fields lost (every field when it ended whole), alone, as its
    caster's (`deriveArea`, as a spent budget's), its rounds counted in its caster's combat; with its caster's Token gone
    nothing is left and the GM is told. Web: "Any 5-foot Cube of webs exposed to fire burns away in 1 round, dealing
    2d4 Fire damage to any creature that starts its turn in the fire" is `{actions: {tagsAny: ["damage:fire"]}, fields:
    "reached", leaves: {duration: {unit: "round", value: 1}, triggers: [{on: ["turn.started"], action: <2d4 Fire>}]}}`.
  - Homebrew: a bramble wall cut away by slashing, an ice floor melted by fire leaving water, a mist cleared by thunder.
  - An Action with no area (2026-12-27) reaches the fields under each creature it hits, or that rolled its save: a Fire Bolt
    that hits a webbed creature burns the webs it stands in. Only an ending by damage type (`damage:<type>`) is met so; a
    `wind` needs an area. A miss burns nothing. What its user's rules added to the damage counts (a sword dipped in fire), and
    so it does for an attack with an area (a weapon's sweep), over all of that area once it hits someone.
  - **Aimed at (2026-12-30).** An Action with no area of its own, used with no creature targeted, can be aimed at a lasting
    area in range that it ends (`areasEndedBy`: `endingFor` on its facts): Disintegrate at a Wall of Force
    (`{actions: {tagsAny: ["spell:disintegrate"]}}`, read by the converter from "A <Name> spell destroys the wall"), a Fire Bolt at
    webs. The client offers each by name in the question asked with no target (`askUntargeted`), Dispel Magic beside the spells it can
    dispel. The intent carries it as Dispel Magic's area (`dispelArea: {regionId}`); the authority works it out again (range, not
    one only the GM sees, no creature targeted) into `options.aimedArea`, and `reach` then judges that area alone, by
    anything the entry names. With `fields: "reached"` it loses the field nearest its user. shortcut: an attack roll at an area
    always hits, and an Action whose definition has no range reaches any distance; one with a `special` range (a smite's
    damage) none. Without a GM connected it is refused, as only the active GM's client ends the area.
    Areas that share a name are offered with how far off and which way each lies (`areaChoiceNames`). The card says
    "Aimed at <area>" (`outcomes.untargeted.area`), unless only the GM sees it.
  - **Enough damage.** `damage: N` on an entry: only when the Action rolled at least N of the damage types that meet its
    `actions`, before saves and Resistances; rolled for the wall when it caught no creature.
  - **Layers (2026-12-30).** `layer: "<a trigger's id>"`: the entry ends that trigger alone (its `on` emptied, so the others keep their
    place), and only while it is the first listed layer still standing; the area ends with its last. Everyone is told which layer
    went. Prismatic Wall: Red by 25 Cold damage, Orange by `wind`, Yellow by 60 Force, Green by `spell:passwall`, Blue by 25 Fire, Indigo
    by `spell:daylight`, Violet by `spell:dispel-magic`, with `dispellable: false`, so Dispel Magic is offered the wall only once
    Violet is the first left (the converter's `layerEnding`, from each row). By hand: "another spell of equal or greater level that can
    open a portal", and what a layer stops from passing through.
  - **Growing.** `grows: <feet>`: it spreads that far all round instead of ending (a mold fed by fire); a placed area without walls
    only. A hazard that is doused is an entry with the tag that douses it (`damage:cold`). An entry does one of these: `fields`/`leaves`,
    `layer` or `grows`.
- **What is near an area, or on one side of it (2026-12-29).** `persistence.margin: {distance: feet, side?: "caster" | "other",
  persistence: <lasting area>}` on a placed area: every space within `distance` feet of it, its own among them, holds the
  lasting area `persistence` (its own triggers, Difficult Terrain, obscuring), laid as the area appears (`layMargin`) as a child
  area (`parentRegionId`, as a section's leftover), so everything reads it as any area; laid again where the area moves; either
  one's end ends both, and a GM's drag of the margin alone is put back. `side`, for a wall or a ring (a radial area with a
  `width`) only: the side its caster stands on as it is laid, or the other; or a `{{choice}}` of the two (`onSideOf`, by field
  centers: a wall's line, a ring's inside and outside; a caster standing in line with the wall has both). Refused: an emanation
  or one cast on an object (make it larger), a hidden area (its margin would show where it is), and in its own persistence what would end or move it alone. What a creature in the
  wall and near it takes once goes in the margin's triggers alone, as the margin covers the wall too. Shortcut: a wall that sinks
  (`clock.resize.top`) does not take its margin's height along.
- **Ending with its caster (2026-11-21, wave D S2).** `persistence.endsWhen: "sourceDies"` (or `"sourceIncapacitated"`, below; absent, the
  area outlives its caster, as before) is copied into `flags.wildpath.area.persistence.endsWhen`. The areas adapter's
  `endWithSource(actor)` ends, through `end`, every Region on every Scene whose flag has that key and whose
  `sourceActorRef` is that creature's uuid (a Token's synthetic Actor and the world Actor are different creatures, as
  the flag records them); another creature's areas and its own areas without the key stay. It runs on the active GM
  only. The death settle step (`settleDeaths`, plan S2, dying-and-death.md) calls it for each creature that died, before
  deleting the effects it gave whose `metadata.endsWhen` is `"sourceDies"`, so nobody is saved against again. Uses: the Mirror of Life Trapping's capture area, a totem or ward that ends with its object, a
  homebrew hag's curse ending with the hag. On a carried area (`summon.area.persistence`), `end` dismisses its summon too,
  with its whole cast; `end` then leaves alone an attached area whose Token is already gone (another wolf of that cast),
  since V14 deletes a deleted Token's attached Regions itself without awaiting, and deleting it again would throw.
- **Ending when its caster is Incapacitated (2026-11-29, gap-analysis p-area-status-end).** `persistence.endsWhen:
  "sourceIncapacitated"`, the second value (`AREA_ENDS_WHEN` in action-definitions.mjs), ends the area when its caster
  gets any condition that ends concentration (`WILDPATH.CONDITIONS[id].endsConcentration`: Incapacitated, Stunned,
  Paralyzed, Petrified, Unconscious, Dead), concentration area or not. The runtime's `endConcentrationOnIncapacitation`
  (the `createActiveEffect` hook, active GM only) calls `endWithSource(actor, "sourceIncapacitated")` before it ends what
  the creature sustains; `endWithSource(actor)` alone still ends only `"sourceDies"` areas, so a death ends a
  `"sourceIncapacitated"` area through its Dead condition and never twice. Validation refuses it on a concentration area,
  whose marker already ends it then (the two endings would race to delete one Region). The converter reads "until you have
  the Incapacitated condition (or die)" on a non-concentration lasting area (`sourceIncapacitatedEnding`): SRD Nature's
  Sanctuary; Wrath of the Sea (PHB) on the book reconvert if its wording matches.
- **Ending with its gear, or as its caster falls Unconscious (2026-12-29).** `persistence.endsWhen` also takes
  `"sourceUnconscious"` (its caster gets Unconscious or Dead), `"itemGone"` (the gear its Action came from is put away or
  gone) and `"itemLost"` (unattuned or gone), or a list of these with one of its caster's at most (two would race). The gear
  is named as an effect's is (`withCarrier`), kept as the flag's `fromItem`; the Item hooks call `endWithItem`.
- **Walls from an area (2026-11-21, wave D S3).** `persistence.blocks: ["move", "sight", "light", "sound"]` (a non-empty
  list of those Wall senses) raises Wall documents on the area's outline that stop exactly those senses: Wall of Ice
  `["move", "sight"]`, Wall of Force `["move"]`, a homebrew portcullis. It is copied into
  `flags.wildpath.area.persistence.blocks`. Validation refuses it on an `emanation`, beside `onObject` and on a summon's
  carried area (`summon.area.persistence`): walls stay where they are raised and do not follow a Token.
  - **A wall that only hides (Q168, 2026-12-28).** Without `move` in `blocks` (Wall of Fire and Wall of Thorns: `["sight"]`,
    from "opaque" or "blocks line of sight") it moves nobody out and gives no cover (`foundrySightCollision` leaves such
    walls, `isCurtain`, out). An attack through it has Disadvantage, its target being unseen (`curtainBetween`); that the
    target doesn't see its attacker gives no Advantage to cancel it, but an attacker that sees past it has that Advantage. "Can see", fear and Hide's cover read it as any wall
    blocking sight. Blindsight reaching past it perceives. Its own cells are seen from outside (its walls face out, below),
    so a creature standing in it is attacked from outside without that Disadvantage; from inside it, nothing outside is seen.
  - On creation (active GM, `create`, after the Region), when it blocks `move`: each creature on the caster's Level and plane (`planeOf`:
    an Ethereal creature, or a Trapped one's hidden Token, is left where it is) over the fields
    (`areaCovers` without the band: a V14 Wall has no elevation bounds, only `levels`, so it stands the Level's whole
    height and a flier above the band is walled in too) first steps out to the nearest free space beside its own space
    whose footprint lies outside the fields and that no existing wall cuts off (a Blink passes walls) (`stepOut`, the
    forced-movement adapter: `spaceBeside` with that `accept`, then a Blink as `movementKind: "forced"`);
    with none it stays and the GM is told (`WILDPATH.NOTICE.AreaNoRoom`). Then the walls go up, after the moves, so no
    wall stands in a creature's way out.
  - The walls (`foundry-v14-walls.mts`): `cellPolygons` gives each field's cell corners (V14 `grid.getVertices`, in
    perimeter order on square and hex grids), and `outlineWallData` takes the cell edges no two fields share (bastion-map's
    rule) as whole-pixel `c` and writes up to two documents per edge: `move`, when listed, two-way (`dir`
    `EDGE_DIRECTIONS.BOTH`), and every other listed sense one-way, facing out (`dir` the side away from the edge's cell). So a
    line of sight from outside passes the near edge and stops at the far one: players see the area itself, as V14 masks a
    Region's highlight by their vision (`RegionLayer#_highlights`, `VisionMaskFilter`), and nothing behind it. An area that
    lists `move` flags its walls `solid: true`, as its sight walls alone would read as a curtain's (`isCurtain`). Each
    listed sense is NORMAL and every other one NONE (`EDGE_SENSE_TYPES`, `WALL_MOVEMENT_TYPES` for `move`), since a
    WallDocument starts every sense at NORMAL; `levels: [the caster's Level]` when it has one, and
    `flags.wildpath.areaRegion: <Region id>`. One `createEmbeddedDocuments("Wall")` call. Foundry's movement and vision,
    and WildPath's cover, pushes, summon placement and sunlight, read them as any wall.
  - `onRegionDeleted` deletes the Wall documents whose `areaRegion` is that Region's (concentration, duration, Dispel
    Magic, the GM); a hand-drawn wall or another area's stays.
  - It stays where it was made: an Action's `moveArea` is refused before anything is spent
    (`WILDPATH.REFUSAL.AreaFixed`), and a GM drag of its Region is drawn back on its own fields (the update carries
    `{wildpath: {areaMove: true}}`) with `WILDPATH.NOTICE.AreaFixed`. The GM ends it and casts it again to move it.
  - `segmentOutside(c, polygons)` is the other half of the module, for an area that opens the walls under it
    (`walls: "open"`, below): the pieces of a wall outside convex cells (Cyrus-Beck, whole pixels), `[c]` itself when
    no cell cuts it (its crossing test), none when they cover it. A wall only touching a cell, or along the cells'
    outline, is not cut; one on a grid line between two of the cells (as walls snap) is (2026-11-22, wave D A19
    review): each side of it is clipped half a pixel off it, and what is inside on both sides is cut.
  - shortcut: `stepOut` searches one ring around the creature's space, so a creature deeper than one field inside an
    area stays put (the GM is told); upgrade to a wider search if play needs it. The caster's choice of side ("you
    choose which side") is the nearest free space (Q142's default), upgrading to an aimed `push.choose`. `blocks` always
    pushes its creatures out (every planned wall's fields are the solid wall); an area that walls creatures in (a
    Forcecage-style cage) needs the push split into its own part, with A17's `push.out`.
  - **Sections (2026-11-22, wave D A14).** `persistence.sections: {size, ac, hp, ruleElements?, img?}` makes a blocking wall
    into object sections: Wall of Ice's `{size: 10, ac: 12, hp: 30, ruleElements: [GrantImmunity cold, poison and
    psychic; GrantVulnerability fire]}`, Wall of Stone's panels, a homebrew palisade or breakable door. `size` is feet
    per section (a positive number), `ac` and `hp` positive whole numbers, `ruleElements` any rule elements, `img` an
    image path for the Actor and its Tokens (default `OBJECT_IMG`, Foundry's obelisk icon, so a section never shows the
    creature silhouette; live round 10).
    Validation accepts it only on `shape: "wall"`, or a ring (2026-12-29: `shape: "radial"` with a `width`), whose `blocks`
    lists `move`. A ring's fields go in order round its middle into arcs of about that size (`ringSections`). It is copied into
    `flags.wildpath.area.persistence.sections`.
    - On creation, after the creatures step out (`raiseSections`): the fields, put in order along the wall's longer
      axis (a footprint's are sorted by string key), split into sections of `ceil(size / grid distance)` steps (every
      field of a step, across a thick wall), the
      last perhaps shorter and at the high-coordinate end, as the wall's start is not kept (`wallSections`,
      `helpers/tactical-areas.mjs`). One world Actor stands for them (`objectActorData`: an `npc` of threat 0 and type
      `object` (an attack's `attack.targetType`: Sword of Sharpness's maximum dice), its
      AC typed, its Hit Points as `health.base` and `value`, a neutral unlinked prototype Token, and one feature whose
      rules are the object rule, `OBJECT_RULE`, then `ruleElements`; the GM's Place an Object tool,
      `applications/place-object.mjs`, makes doors and chests the same way); its id is the flag's `sectionActorId`. Each
      section is an unlinked Token of it, so it keeps its own Hit Points: over its fields when they fill a rectangle
      (a straight 10-foot section on a 5-foot grid is 2x1 or 1x2), else 1x1 on its first field
      (`sectionTokenPlacement`); on the caster's Level, named `WILDPATH.AREA.Section`, flagged
      `flags.wildpath.section: {regionId, index}` and `flags.wildpath.leavesAtDeath: true`, so at 0 Hit Points it
      dies as any npc and the death settle step removes it (dying-and-death.md).
    - Its walls are each section's own outline instead of the area's (`outlineWallData`, as above). The Token is seen and attacked without
      cover from its walls, nothing behind it is seen, and nothing enters it. Each wall is flagged
      `{areaRegion, section: <index>}`, a shared edge getting one pair per section, so each section can open alone.
    - The object rule (rule-elements.md, Unaffected; Q141's default) passes a section by for every Action but an attack
      and one tagged `affects:objects`: an area, an aura, a lasting area's trigger or a single-target save spell
      leaves it out, a Fire Bolt hits it. A later blocking area does not push a section out (no Token its rules leave
      untouched by the area's Action is pushed), so it stays by its own walls.
    - `onRegionDeleted` deletes, after its walls, the section Tokens still standing and then their Actor.
    - shortcut: the object rule always comes first on a section's Actor; a definition cannot drop it (the GM can, on
      the Actor). Upgrade with Q141's answer if a section ever must be affected by areas.
  - **Opening a section (2026-11-22, wave D A15).** A section's Token deleted opens that section: the areas adapter's
    `onTokenDeleted`, on the runtime's `deleteToken` hook (active GM only), deletes the walls flagged
    `{areaRegion: <its section's regionId>, section: <its index>}`; its neighbours' walls and every other wall stay.
    It is one path for a section at 0 Hit Points (the death settle step removes its `leavesAtDeath` Token) and for a
    GM deleting the Token by hand, and it reads only the Token's `flags.wildpath.section`, so any sectioned area opens
    this way (a homebrew palisade or Bastion gate broken down, a breakable door). A Token the Region's end removes
    finds its walls already gone, and a section another Token still carries (a GM's pasted copy) stays closed. shortcut: undoing a section Token's deletion brings the Token back but not its walls;
    raise them again from the flag if a GM ever needs that.
  - **What an opened section leaves (2026-11-22, wave D A16).** `persistence.sections.leaves` is a lasting area's
    persistence (triggers, `oncePerTurn`, `difficultTerrain`, `obscures`, `light`, `affects`) that each opened section
    leaves in its space: Wall of Ice's Frigid Air
    (`{triggers: [{on: ["area.entered", "area.exited"], once: "turn", action: <a Constitution save against 5d6 Cold>}]}`),
    and as plain data Wall of Stone's rubble (`{difficultTerrain: {}}`), a homebrew wall's embers or lightly obscuring
    shards (`{obscures: "lightly"}`). Validation checks it as any persistence on a wall, and refuses its own
    `duration`, `concentration`, `elevation`, `endsWhen`, `dispellable`, `budget`, `blocks`, `walls`, `sections`,
    `onObject` and a clock's `ends` (its end climbs to the wall and would end it all): it lasts as long as the wall and
    stands where it stood.
    - `onTokenDeleted`, once a section opens, makes the child (`leaveBehind`, active GM): a Region built by
      `persistentAreaRegionData` over that section's fields (`wallSections` again, as at creation), of the wall's
      caster, with the definition `{id: "<wall's id>:leaves", label: <the name of the `surface` it is, else its first trigger's Action's label>, area: {shape:
      "wall", persistence: leaves}}`, the wall's band, Levels and cast level, its Region drawn in the fixed
      `DERIVED_AREA_COLORS.derived` instead of the caster's user colour (so it never looks like its wall), and `flags.wildpath.area.parentRegionId`,
      made as `create` makes any area (`createRegion`: its `light` shed, an opposite light it `dispels` ended, what it
      holds given to the creatures it appears around, its once-only caster-turn triggers outside combat). `leaves` is copied from the configured definition with the rest of
      `sections`, and `configuredComponents` reaches `area.persistence.sections.leaves.triggers`, so the slot's dice
      reach it (Frigid Air's +1d6 a level above 6th) and a chosen damage type does.
    - It is an ordinary lasting area. Its triggers give no cover (Q37). With `on: ["area.entered", "area.exited"]` and
      `once: "turn"`, crossing it on one turn is one save (outside combat, one a crossing), and a creature that stops in
      it and leaves on a later turn saves on each (Q144's default: two). Each opened section leaves its own sheet, as
      the owner's Frigid Air answer reads ("a sheet of frigid air in its space", Q18), so a crossing of two neighbouring
      opened sections on one turn is a save in each.
    - It never ends alone: its parent's `onRegionDeleted` deletes every Region naming it (concentration, duration, the
      GM), and `end` on the child (Dispel Magic choosing the sheet, a light dispelling it) ends the parent instead. A GM
      deleting the child's Region by hand removes only that sheet. A Token the parent's end removes finds no parent
      Region and leaves nothing.
    - shortcut: with the caster's Token gone from the Scene nothing is left (`WILDPATH.NOTICE.AreaLeavesNoCaster`), as
      an area resolves with its caster's Token; and a creature already standing in the opened space is not asked to save
      as the child appears (only what it holds whatever the save reaches it, as for any area appearing).
  - **Converted (2026-11-22, wave D WI1).** The converter's `sectionedWall` (in `lastingArea`) reads a wall-shaped
    spell's "It has AC <n> and <n> Hit Points per <n>-foot section" as a lasting area (its duration and concentration)
    with `blocks: ["move", "sight"]` and `sections: {size, ac, hp}`, and the rest of that sentence's "Resistance
    (Immunity, Vulnerability) to <types> damage" lists as `GrantResistance` (`GrantImmunity`, `GrantVulnerability`) in
    `sections.ruleElements`. "leaves behind <a thing> in the space" makes `leaves` from the area's one passive save
    (`areaRepeat`: dnd5e's Frigid Air), labelled by that activity, on the events of the sentence naming the thing
    ("moving through": `area.entered` and `area.exited`; else a turn boundary or entering), `once: "turn"` for "the first
    time on a turn"; its damage ids are its own (`leaves-<id>`) and dnd5e's scaling of it joins the slot choice (Frigid
    Air's +1d6 a level above 6th), as `areaRepeats` does. The passive save is folded, and the spell's identity tags
    reach the trigger. Wall of Ice (Create Panels) carries it in the SRD, and so do the casts of it by the Staff of
    Frost, the Water Ring and the Ice Devil (since wave E CS, 2026-11-22: a cast keeps every Action of its spell,
    content-packs.md "Spellcasting"); its Globe, a radial area, has no sections (Q143's default). shortcut: every such
    wall blocks sight (an object); a transparent one is edited by hand.
  - A cast's Action that moves the area one of the cast's Actions leaves (a Druid's Moonbeam (Move): `moveArea`) is
    that cast's later use: its `moveArea.of` names that Action's cast definition id, so `areasLeftBy` finds the area that
    cast placed, and it costs only its Action (no area, nothing to move).
  - Not verified in live
    Foundry: walls created on a Scene the canvas does not show, whether a GM can drag a Token through them, and a 2x1
    section Token's sampling behind one-way walls.
- **Opening the walls under an area (2026-11-21, wave D S3).** `persistence.walls: "open"` (the only value) hides the
  existing walls the area's cells cut while it lasts, leaving them standing outside it: Earthquake's fissures, a
  Passwall, a homebrew breach charge. It is copied into `flags.wildpath.area.persistence.walls`. Validation refuses it
  beside `blocks` (an area opens walls or raises its own), on an `emanation`, beside `onObject` and on a summon's
  carried area: only a placed area's walls are re-cut when it moves.
  - The persistent-areas adapter's `syncOpenedWalls(region)` (active GM) runs on `create`, after `relocate` (its
    Action's `moveArea` or a GM drag; an opening area moves, unlike a blocking one) and in `onRegionDeleted`. An
    original wall is one with neither `flags.wildpath.areaRegion` (an area raised it) nor `flags.wildpath.pieceOf`, so
    a fissure across a Wall of Ice never opens the ice. Each original on the area's Level (the Region's `levels` against
    the Wall's; an empty set is every Level, as `wallsBlock` reads it) that its cells cut (`segmentOutside` on
    `cellPolygons`), and each it opened before, is written again in one batch:
    - while any live opening area cuts it, every sense NONE (`wallSenses([])`, the same CONST values `areaWallData`
      writes), `flags.wildpath.openedBy: [Region ids]` and `flags.wildpath.senses: {move, sight, light, sound}` (its
      own, kept from the first opening); its pieces (`flags.wildpath.pieceOf: <its id>`) are deleted and made again as
      copies of it (Level, direction, threshold) with its own senses, `c` from `segmentOutside` against the cells of
      every area opening it on that Level: a wall on several Levels (or on every Level) gets its pieces Level by Level,
      each listing its Levels, and a whole copy on any Level no area opens it;
    - once none does, its own senses come back and `openedBy` and `senses` are written null.
    The pieces are derived data, so areas made, moved and ended in any order give the same walls; the original is
    hidden, never deleted or moved. Runs are queued per Scene, since Regions ended in one batch fire their delete
    hooks unawaited.
  - shortcut: a door is opened whole (no door pieces), and an original the GM deletes while opened leaves its pieces;
    upgrade if a door half across an area or a deleted original matters. A pending opening (`opens`, below) opens no
    walls until its Open. Not verified in live Foundry: Wall updates and pieces made on a
    Scene the canvas does not show, and whether the pieces' edges refresh at once.

### A creature's own carried area: `CarriedArea` (2026-11-28, wave E A15)

A creature can carry a lasting area of its own for as long as an Item or effect of its gives it, not because an Action
left one: the `CarriedArea` rule element (rule-elements.md, "CarriedArea"), `{label?, area: {shape: "emanation", size,
persistence}}`, `area` in `summon.area`'s shape. Uses: a gibbering mouther's Aberrant Ground (10-foot Difficult
Terrain), a Fire Elemental's Fire Form (size 0, `includesSpace`, a `mover: "anchor"` entering trigger), a cloak of
moving silence, a briar golem's Spike Growth ring, a rage that carries an enemies-only aura. The SRD converter writes
the first two from their wording (wave E C1, `ownCarriedArea`; content-packs.md, "Area reads").

- **Reconcile (`ownAreas(token)`).** The areas adapter keeps a Token's own areas to what its creature carries, on the
  active GM only, one run at a time per Token (two runs at once make one Region).
  - Wanted: each enabled, unsuppressed `CarriedArea` rule of an Item that counts (`itemCounts`: equipped gear, not
    suppressed; and attuned when it needs attunement) or of an enabled, unsuppressed effect, while its creature is not
    dead. Rules are read as the creature reads them: an Item's recorded choices filled in (`withRecordedChoices`), an
    effect's `{{host}}` its Item's id (`hostedRules`). A rule with no id is told apart by its place (`#<index>`). Each
    rule is checked in full first (`validateCarriedArea`, action-definitions.mjs); an invalid one makes nothing, and the
    GM is told once per rule.
  - Present: the Regions attached to this Token whose flag's `carriedBy: {owner: <Item or effect uuid>, rule: <rule
    id>, stamp}` names it; `stamp` is the label and area it was made from.
  - One present and not wanted as it was made ends (through Region deletion, as any area's end), so an edited rule's
    size or label is made again; one wanted and missing is made with
    `create(..., {anchor: token, carriedBy})` around the Token, the same `attach` step a summon's carried area uses: the
    creature's own (`sourceTokenId`, `sourceActorRef`, so its triggers use its DCs), `actionDefinitionId`
    `carried:<owner id>:<rule id>`, named by the rule's `label`, else its owner's name, with no cast level (Dispel Magic
    ends it only by ending its owner effect).
  - Once made, it is any lasting area: it moves with its Token, sweeps, enters and exits, keeps its once records, gives
    no cover (Q37), and filters by plane.
- **When it runs.** The runtime's hook block calls it for a Token placed (`createToken`), a Token hidden or revealed
  (`updateToken` changing `hidden`), every Token of a creature whose Item or ActiveEffect is created, updated or
  deleted (`creatureTokens`: a synthetic Actor's own Token, a world Actor's linked ones), and on `canvasReady`,
  `combatStart` and start-up for the viewed Scene and each combat's Scene. A deleted Token's attached Regions go with
  it (V14). A reload finds the Regions already there, so nothing is made twice.
- **Hidden (GM-only).** Any attached area's Region (its own, a summon's, a caster's aura) is seen by the GM only
  (`REGION_VISIBILITY.GAMEMASTER`) while its Token is hidden, and by everyone (`ALWAYS`) otherwise, so a hidden
  mouther's ring never gives its ambush away: `create` sets it, and `ownAreas` corrects it on every attached Region of
  the Token as it is hidden or revealed.
- **Terrain one way (2026-12-30).** `difficultTerrain.toward: "source"` costs more only for a step that ends nearer the center of
  the caster's Token than it began (Gust of Wind: "when moving closer to you"). The caster gone, it costs in every direction.
- **Its own terrain.** `difficultTerrainPolicy` (terrain.mts) never slows the creature an area is attached to
  (`anchorTokenId`, else `sourceTokenId`), as the anchor is not inside its own area (`areaCovers`): the mouther crosses
  its Aberrant Ground at single cost, any other creature at double. This holds for every attached area with Difficult
  Terrain, except one that `includesAnchor` (its anchor is inside it, so it slows its bearer too). A placed area (a
  Web) still slows its own caster. Foundry's own ruler may still show the doubled cost (the
  shared terrain shortcut).
- **Persistence.** Additive: the optional `carriedBy` key on the Region flag. A Region without it is never touched by
  the reconcile.
- shortcut: a transformed creature's form keeps all of its own Items' rules here (rules reads drop some through the
  transformation policy), and a change to a world Actor's Items reaches its unlinked Tokens only at the next
  `canvasReady` or `combatStart`; upgrade if a form must drop one, or with a hook on Token delta changes.

### Openings across an area: `opens` (2026-11-22, wave D A19, Q140 defaults)

An Action run by a lasting area's trigger (`parentArea`) can open lanes across that area, each a lasting area of its own
that the GM confirms: Earthquake's fissures, the Thunderous Greatclub's one fissure (once an instant area can be a
parent), a homebrew "the ice cracks: 1d4 lines of thin ice", a lava hazard opening damaging lines across a cavern.

`opens` rides a self-targeted trigger of the parent area on its caster's turn (`turnOf: "source"`, turn events only),
so it runs once, on the caster, whoever stands in the area; validation refuses it on any other trigger, which would lay
nothing while the area is empty and a set for each creature it runs on alone.

```json
{"on": ["turn.ended"], "turnOf": "source", "once": "area", "action": {"targeting": {"type": "self"},
  "opens": {"label": "Fissure", "count": {"type": "dice", "number": 1, "faces": 6},
    "depth": {"type": "multiply", "terms": [{"type": "dice", "number": 1, "faces": 10}, {"type": "constant", "value": 10}]},
    "width": {"value": 10, "unit": "ft"},
    "persistence": {"walls": "open", "dispellable": false, "elevation": {"bottom": 0, "top": 0},
      "triggers": [{"on": ["area.created"], "action": {"save": {"ability": "agility"}, "push": {"out": true, "on": "success"},
        "gmPrompt": [{"for": "failed", "action": {"fall": {}}}]}}]}}}}
```

- `count` and `depth` are value expressions (dice included), `width` a positive distance, `persistence` the lasting area
  each opening is (validated as a line's: `dispellable: false` keeps it out of Dispel Magic and lights, plan S7, as any
  area), `label` its name. Validation refuses anything else; the data model keeps `opens`.
- Once the Action completes, its GM card (action-definitions.md, "The GM's decision card") gets a `roll` entry, pressed
  at once by the active GM, unawaited. Its run (the areas adapter's `rollOpenings`) rolls `count`, then one `depth` per
  opening placed, with the shared `rollAmount` (the dice policy on the active GM: the GM rolls them, Q140 (3) default).
  A die closed unrolled writes nothing and releases the entry, so the GM presses it again.
- `suggestLanes({fields, topology, gridDistance, width, count, cost})` (pure, helpers/tactical-areas.mjs) lays up to
  `count` bands of `round(width / grid)` adjacent lanes across the parent's fields along one of the topology's own lines
  (square: two axes and two diagonals; hex: three axes), spaced evenly with a lane between bands, so each runs edge to
  edge and no field is in two; the evenly spaced set may slide whole across the area. Of every direction and slide, the
  one placing the most bands wins, then the lowest summed `cost`, then the smallest slide, then the first; fewer bands
  when `count` do not fit. `rollOpenings` scores each field by the original walls touching its cell, its edges included
  (a wall on a grid line counts for both cells beside it; walls stand in for the structures the openings keep off).
  shortcut: every original wall on the Scene is scored whatever its Level, and a diagonal band is `width` lanes, about
  0.7 of it wide.
- Each band becomes a pending area of the Action's caster through `create(..., {pending: {depth}})` (a creation that
  fails partway deletes the ones it made, so a second press lays one set): shape `line`, the
  parent's cast level unless `dispellable: false`, Region `visibility` GAMEMASTER and colour `DERIVED_AREA_COLORS.pending`
  (a fixed yellow, not the caster's user colour, so the GM tells it from its parent and from an opened one), flags `pending: true` and `depth`. A
  pending area answers nothing (`dueRuns` returns none) and opens no walls, and its concentration, light, walls and held
  effects wait (`appear`). The GM may drag, redraw or delete it (Q92 (b): the GM's placement wins).
- The roll adds an `open` entry naming how many of the count were placed and their depths (its tooltip says the GM may
  drag or delete them first); none placed (a count of 0, or no band fits), it adds none, stays used, and the GM is told
  (`OpensNone`). The `open` entry's press (`openOpenings`)
  brings each pending area still standing into effect: `visibility` ALWAYS, colour `DERIVED_AREA_COLORS.derived`, `pending: false`, then `appear` (the walls
  under it opened, its `area.created` triggers answered, one Action over the creatures in it). Without the caster's
  Token nothing opens and the GM is told (`OpensNoCaster`); an Action with `opens` that no area ran posts no roll
  (`OpensNoArea`). The pending set and the card survive a reload with their buttons.
- Converted (2026-11-22, wave D EQ3): the converter's `openingsTrigger` reads a lasting spell's "A total of <count>
  <things> open in the spell's area at the end (start) of the turn you cast it. Each <thing> is <depth> feet deep and
  <width> feet wide ... must succeed on a <ability> saving throw or fall in. A creature that successfully saves moves
  with the <thing>'s edge" as the first trigger of its area: `turnOf: "source"`, `once: "area"`, self-targeted, its
  `opens` labelled by the word ("Fissure"), `walls: "open"`, `dispellable: false`, the ground band when its text says
  "on the ground in the area", and one `area.created` trigger: the save at the cast's DC, `push: {out: true, on:
  "success"}` when it "moves with the edge", and a `failed` GM card entry with `fall: {}` (as deep as its opening). It
  needs the cast's save for the DC, else nothing is read. Earthquake and the Earth Ring's copy carry it; dnd5e's passive
  "End of Turn Fissures" is folded into it. The openings trigger and the structures one keep records of their own
  (`once: "area"`, self-targeted on its caster's turn), so they do not count toward the converter's `oncePerTurn:
  false`, and Earthquake's save keeps the area's once per turn. The Thunderous Greatclub's one fissure is not read: its Earthquake is an
  instant area, no parent for `opens`.
- Q140 defaults: a creature that walks into an open fissure later does not fall (1); Buried is held (2); the GM rolls
  (3); outside combat the opening trigger (`turnOf: "source"`, `once: "area"`) runs as the area is made, with no
  repeated saves (4). shortcut: a pending opening's Difficult Terrain and obscuring already hold before its Open, and
  the slot's dice do not reach an opening's own triggers (`configuredComponents` reaches one level of triggers). Not
  verified in live Foundry: whether players' canvases draw a Region whose only change is its `visibility`.

### Moving a lasting area (2026-10-18)

- **By its Action.** An Action with `moveArea: {of, distance}` moves its creature's lasting area left by the Action
  `of` (its definition id), as Moonbeam's Magic action does.
  - The player places the new spot with the area's own shape and size. The authority refuses one more than `distance`
    feet from the old center (without `distance`, anywhere its shape may start: Gust of Wind's Line, from its caster), an attached area (it moves with its creature), a blocking area (`persistence.blocks`), or
    no area at all.
  - After the Action, the Region's grid cells and `flags.wildpath.area.fields` become the new footprint.
  - `each: true` (2026-11-29, a use placing several: `persistence.count`) moves every area its creature left with `of`
    (`areasLeftBy`), each up to `distance`: the player places each in turn, the one moving shown in amber where it is,
    and the client sends `intent.area.moves: [{regionId, points}]`. The authority refuses a Region sent twice, one not
    its creature's, none at all, or any one refused as above, so nothing moves unless all may; one not sent stays where
    it is. `options.areaMove` is then a list, moved one after another, so a piece an earlier move sprang out is passed by.
  - `detach: {duration?}` (2026-12-30) leaves an area around its creature where it is, with nothing to place: a placed radial area
    from then on over the creature's own space too, growing no more (its clock goes), for `duration` rounds from now, else as
    long as it would have lasted (Eversmoking Bottle's Close: 100 rounds). Everyone sees it from then on, even if its creature was hidden.
- **Fixed from the start (2026-12-30).** `persistence.fixed: true` on an emanation makes it so as it is placed: around its caster
  and over its space, and it stays there (Globe of Invulnerability, "An immobile ... Emanation around you").
- **A free move (2026-12-27, `freeAreaMove`).** "can move the whirlwind up to 20 feet at the start of each of its turns"
  (the Djinni's Create Whirlwind) is a Move Action paid from its own pool, one use a turn, with `requires` `ownTurn`.
  shortcut: later in that turn works too, the turn it is made included.
- **By the GM.** Dragging or redrawing a lasting area's Region (its grid shape changes) rebuilds its fields from the
  new cells, on the active GM's client; a blocking area's is drawn back instead (Walls from an area, above).
- **Either way:** each creature newly inside is entered ("when the Cylinder moves into its space"), once per turn.
  The triggers go with the area unchanged, so an upcast Moonbeam keeps its 3d10.

Live (two browsers, 14.369): QA Caster's 3rd-level Moonbeam, moved by "Moonbeam (Move)" onto QA Wizard and QA
Fighter: each saved against 3d10 (the Fighter failed and took 14). A GM update of the Region's cells moved it onto
three more creatures, and each saved against 3d10.

## Traps (2026-10-21)

A 2024 trap's tiers ("Trigger (1-4)" to "Trigger (17-20)", by the characters' levels; in the Item's name only, as players
read its label on the area) each convert to an Action
(`trapDefinition` in the converter) the GM uses to set it:
- a lasting 5-foot square (`area.persistence` with no duration), placed anywhere (`range: {type: "special"}`) from the
  Token of the creature holding the trap;
- setting it does nothing else; its one trigger, `area.entered`, springs the trap's save or attack, damage and effects
  on each creature that enters it;
- it is `persistence.hidden: true` (2026-12-27; optional, no migration): its Region is made with GAMEMASTER visibility, the
  card of the Action that set it goes to GMs only (chat card adapter), and the update that records its first spring makes the
  Region visible to everyone, before the save or attack is rolled. Only an Action's own placed area may be hidden. A hazard
  and a player's Hunting Trap are not. A trap set before this stays visible;
- a pit's Bludgeoning damage "from the fall" is `fall: {feet}` in its place, 10 feet for each d6 (`withPitFall`): the
  creature drops that deep, and the falling adapter's own Action (Falling, below) deals the damage, gives Prone and is
  what Feather Fall and Slow Fall answer. A Spiked Pit's Piercing damage stays the sprung Action's.
  shortcut: the spikes are dealt before the fall, as an Action of their own, so a character they drop to 0 Hit Points also
  fails a death save from the fall; upgrade with damage a fall deals where it lands. Climbing out in the pit's own square
  enters the area again, and nobody falls once the Token that set the pit is gone.

**Finding and disarming one (2026-12-28).** Optional keys of the same `persistence`, which the converter reads from the trap's
text (`trapFinding`); a trap set before this has none.
- `foundDC`, with `foundBy` a skill (Perception when absent): the Search or Study check that meets it shows the Region to
  everyone, within 30 feet and with no wall blocking sight to its center (`hiddenAreasWithin`, foundry-v14-search.mts).
  Study's Investigation finds areas only (`test.findsAreas`).
- A character whose Passive Perception meets the DC as it ends a move near one: the GMs are told, once per area
  (`flags.wildpath.noticed` on the Region), with a button that shows it to everyone.
- `disarmDC`: the common Disarm, offered beside a seen one, ends the area when its Sleight of Hand check meets it; 0 when the
  text asks for no check once it is found. shortcut: a failed check never springs the trap; its GM does.

**Dipping a weapon in one (2026-12-30).** `persistence.dip` is the damage type a weapon dipped in the area adds, or false for
none; without it, an area whose triggers deal fire or poison damage counts (`adapters/foundry-v14-dip.mts`; action-definitions.md, "Dip").

A Collapsing Roof springs once (2026-12-30, `budget.springs: 1`, "Springs" above): what it leaves deals its save and damage to
everyone within 5 feet of its middle and stays, Difficult Terrain. That needs the Token that set it on the Scene, else its GM is
told and nothing falls. shortcut: any other trap that springs only once is by hand (delete its Region).

Hazards (2026-11-13) take the same shape. A hazard is a 2024 DMG document whose activities all lack an activation (but a
check others make against it, which stays their Action: Rolling Stone's Slow the Stone, gap F3), with
one sentence saying what befalls a creature that "enters ... for the first time on a turn" and naming its save ability
or damage type (Brown Mold, Poisonous Gas, Inferno, Webs). `trapDefinition` takes the hazard's own `on`, area and
Difficult Terrain (`hazardOf`):
- `on` is `area.entered`, plus `turn.started` when the sentence says "or starts its turn there".
- The area is its placing utility's template (Brown Mold's 10-Foot Square, which folds in), else a "10-foot Cube" its
  text names (Webs), else a "5-foot-radius" its text names (radial: Rolling Stone), else 5 feet. It is widened by a "within 5 feet of" the sentence reaches, on both sides of a Cube
  (Brown Mold: 20 feet) and once on a radius.
- On a Hazard Actor, whose item is named "Description/Effects", the Action and its area take the Actor's name.
- Each of its passive saves or damage is a tier (Poisonous Gas's "Level 5-10 Save").
- A condition its save's sentence gives with its damage ("or take ... damage and have the Prone condition", any damaging
  save's read in `failedSaveOutcome`, with any time the sentence gives) comes with the save; "treating it as Difficult
  Terrain" is its Difficult Terrain (Rolling Stone).

The GM reshapes the Region to the hazard's extent; its fields follow (`onRegionUpdated`). What else its text says (growth,
its AC and HP, Disadvantage while in it) is noted by hand. These Actions are free and GM-set like a trap's: only the
ownership of the Item or the Hazard Actor holding them keeps them from players.

Live (14.369): a Collapsing Roof (1-4) set on the GM's client made one Region; a creature walking into it took 10 (2d10).

### Capture: an object that traps creatures (2026-11-21, wave D B6)

A Mirror of Life Trapping is a trap of the same shape, built only from existing parts and written as data (a
the converter's reading of the SRD item below, which test/foundry-action-areas.test.mjs runs). The GM puts
it on its own object Token (AC 11, 10 Hit Points) and uses its free, GM-set Actions:
- **Activate**: a 30-foot self `emanation` on the mirror's Token with no duration and
  `persistence.endsWhen: "sourceDies"`. Its one trigger, on `area.entered` and `turn.started` (once per turn), is a
  DC 15 Charisma save whose `targeting.eligible` admits only a creature that sees the mirror (`seesSource`) and is not a
  Construct, so a Blinded creature or a Construct is never asked and spends none of its once per turn. On a failure it
  gives `trapped` with `metadata: {returns: "source", endsWhen: "sourceDies"}`: the creature's Token and Combatant are
  hidden and it is on a plane of its own (rule-elements.md, "Trapped"), so its own turn start in the area asks nothing.
  The area appearing around a creature asks no save (as for any lasting area); entering or a turn start does.
- **Free Trapped Creature**: `targeting.sourceCondition: "trapped"` and a removal row (`levels: -1`). The GM targets
  the hidden prisoner; only the mirror's own prisoner is reached. It reappears in the free space beside the mirror
  nearest it, on the mirror's side of a wall, and enters no area as it does (the removed marker), so it is saved against
  again only at its next turn start there (Q135 default).
- **Shattered**: the mirror's death (its 10 Hit Points gone) settles through `settleDeaths`: its area ends first, then
  every `trapped` it gave ends, and each prisoner lands beside it in a space of its own.

Other uses, as data only: an Iron Flask (`returns: "source"`), or a
homebrew soul gem whose area ends with its holder.

**Converted (2026-11-22, wave D MI1).** The converter's `captureRole` and `captureDefinition` read any item whose text
says, in one sentence, "Any creature [other than you] [that sees it] within <n> feet of the <object> [that ...] must
succeed on a DC <dc> <Ability> saving throw or be trapped", and whose save dnd5e leaves passive. Other words in the
sentence leave it unread (its passive note stays):
- the save becomes Activate, the lasting emanation of that reach with the trigger above. "that sees it" (or "sees its
  reflection", "can see it") gives `seesSource`; qualifiers after the reach are a 2014 aura's (`aroundEligible`: "that
  can see it", "that can hear it", "that isn't a <type>"); "<Types> succeed on the save automatically" leaves those creature types out
  (`{not: {oneOf: {path: "actor.system.details.type", values}}}`; the same outcome as a success where a success does
  nothing, until the converter reads Q126 (b)'s `save.rollOutcomes`, which the engine has); "freed creature appears ... nearest to the <object>" gives `returns: "source"`;
  "If the <object> is shattered (or destroyed), all creatures it contains are freed" gives `endsWhen: "sourceDies"` on
  the Trapped row and the area;
- a use only giving back one of its uses, where its text says "free one creature trapped in" it, becomes Free;
- any other use only spending its uses (dnd5e's Add Trapped Creature) is dropped, and so is its 12-use pool: the
  prisoners' Trapped effects count them.

Both Actions are free, as the design above has them: the GM uses them from the object's own Token, as a trap's, and the
gear does not bring them (`grants`), so a creature carrying the mirror gets no trapping aura around itself. Costing the
Magic action its text names was tried and rejected: the object's Token, no Combatant, would never get its Action back,
so Free could not follow Activate.
shortcut: where its user must be (hanging, within 5 feet) and its user's Magic action are by hand; upgrade with a
creature beside an object paying its Action (`controllerCosts`, as a vehicle's crew) when one is wanted.

shortcut, by hand: Deactivate (the GM deletes the Region, as for a trap); Advantage for a
creature that knows the mirror's nature; the user is not exempt (Q138 (b)); a thirteenth prisoner freeing one at
random (Q136 default); talking to a prisoner. A trapped creature's turn still comes and the GM passes it (Q134).

### A hold's body: the holder Token (2026-11-28, wave E A17)

A hold whose row carries `metadata.holder: {name?, ac, hp, img?, ruleElements?}` (validated with the other hold keys,
action-definitions.md "A hold's body") has a body on the map: a Net (`{name: "Net", ac: 10, hp: 5, ruleElements:
[GrantImmunity bludgeoning, poison, psychic]}`) is attacked and destroyed to free its creature. The holders adapter
(`adapters/foundry-v14-holders.mts`), on the runtime's `createActiveEffect`, `updateActiveEffect`, `deleteActiveEffect`
and `deleteToken` hooks and on the active GM only:
- **The hold lands** (an enabled effect with a `holder`, from any Action: an attack, an area's trigger, a trap): as it is
  created or updated, since a status condition's first instance is made bare by `Actor#toggleStatusEffect` and gets its
  WildPath flags in an update after (and a hold enabled later gets its body then), and once only (none while one is made
  or there already): one
  world Actor from `objectActorData` (as a wall's sections: an `npc` of threat 0, the object rule, then its own
  `ruleElements`; named `name`, else the effect's name), and an unlinked Token of it over the held creature's Token (one
  on an active Scene first), its size, Level and elevation, flagged `flags.wildpath.holds: {effectUuid, tokenId}` (the
  hold, and the held creature's Token) and `leavesAtDeath: true`. The Token flag is the only link; the hold stores nothing.
- **The Token goes** (at 0 Hit Points through the death settle step, or deleted by hand): the hold ends, and with
  `escapeEndsAll` every other effect of its group (`endsWithHold`, as Escape and Free end it); then its
  Actor is deleted unless another Token on the Scene still stands for it.
- **The hold ends** (Escape, Free, a release, a duration, Dispel Magic): its flagged Tokens on its creature's Scenes are
  deleted, and their deletion deletes the Actor. Each side finds the other already gone, so each runs once.
- **It lies on its creature** (`liesOnCreature`, beside `deadCreature` and `planeOf`; so does a rider on its mount). Such a Token is never
  a creature between for cover (`coverBetween`), and its creature gives no cover to it as a target; it is in no
  creature's way and holds no space for movement (`occupantsAround`), a push's walk (`forcedStepBlocker`), a throw's
  landing (`pushLanding`: never one of its occupants), a teleport's landing (`freeLanding`) or a summon's placement.

The converter writes it from "Destroying the Net (AC 10; 5 HP; Immunity to ...) also frees" and from a text pointing to
those statistics (wave E C7, content-packs.md): the SRD Net and Falling Net's four trigger tiers carry it. Other uses,
as data only: a homebrew bola or animated chain, a vine that holds until it is cut.

shortcut: the body does not follow its creature through a forced move, and stays when the held creature's Token is
deleted (the GM deletes it). Upgrade when play needs one.

## Teleport (2026-10-19)

`teleport: {distance}` moves the Action's own creature up to `distance` feet to a space it chooses (Misty Step's 30,
Dimension Door's 500).
- **Choosing.** The player clicks where the Token lands (`placeFoundryTeleport`); the highlight is its footprint
  there, red when the space is refused.
- **Checked twice.** The client and the authority run the same `teleportDestination`. A destination is refused when:
  - it is farther than `distance`, center to center;
  - it is off the Scene;
  - another Token is on it, unless that Token's creature is on another plane than the teleporting one's (`planeOf`,
    rule-elements.md "Planes"; 2026-11-21).
- **Without a grid (2026-12-28)** the Token is centered on the click, and refused where its box would overlap another Token's
  (`boxesOverlap`, tactical-grid.md). A swap reads the same test. `spaceBeside` tries the eight places touching the
  creature's box: each side's middle and each corner.
- **Moving.** Once the Action completes, the active GM moves the Token with V14's Blink (`movementKind: "teleport"`):
  no movement spent, no path walked, no Opportunity Attack.
- **Converted:** dnd5e teleport activities with a distance in feet. SRD: Misty Step, Dimension Door, Tree Stride, the
  Cape of the Mountebank, and the Archmage's, Mage's, Cloud Giant's, Lich's and Spirit Naga's casts. Teleport, Plane
  Shift and Word of Recall have no distance and stay by hand. A spell with no teleport activity whose text says "You
  teleport ... to a location / any other spot / an unoccupied space ... within range", with a range in feet, gets one
  first (`missingTeleport`): the Player's Handbook module's Dimension Door, whose older data holds only its damage.
- **With a burst (2026-12-27, `teleportBurst`).** An Action may have both an area and a `teleport`: its area is judged from
  where its creature stands, and the creature moves once the Action completes. "Each creature within 10 ft. of the space
  it left" (a Lich's Deathly Teleport) is so one Action with a 10-foot Emanation. "At its destination space" (a Solar's
  Radiant Teleport) is the teleport alone, and an `action.completed` Trigger on the same Item (`match` its own `id:` tag,
  `around: {radius: 10}`) runs the save around where it landed.
- **Bringing creatures along.** With `teleport: {distance, withTargets: true}` the Action's targets go too, each
  Blinked to the free space beside the landing nearest it (`spaceBeside`) that no teleport bar keeps it from. The converter gives Dimension Door and a
  Fey Steed's or Otherworldly Steed's Fey Step one optional, non-hostile target other than itself within 5 feet; with
  none chosen the creature goes alone. So does a stat block's teleport "along with one willing creature of its choice
  within 5 feet of it" (a Dire Worg's Warp Step); one taking more creatures, or from farther, stays by hand. Distant Spell is not offered on a teleport, since its 5-foot range is the reach
  to that creature.
- **To a marked place (2026-12-29).** `teleport: {to: {marks: ["cell"], random?}, who?: "self" | "targets", withTargets?}` in
  place of `distance`: nobody clicks, and the creatures land on a free place in a Region whose "Teleport Destination" (Region
  settings, Appearance: `flags.wildpath.mark`) is one of `marks`, whatever its case. The marks are tried in order, `random`
  in any order; a mark no Region of this Scene has is looked for in the others. `who: "targets"` sends those the Action acts
  on (`rolledTargets`: failed saves, hits, no lost check), each to its own draw; otherwise its user goes, unless its check
  failed, and with `withTargets` those it acts on go along, one draw for all. A marked place with no free space across no
  teleport bar is passed by; with none left the creature stays and the GM is told. An Action whose marks no Region has is refused before it is
  paid. It works in an Action, a trap's or any lasting area's trigger, and an automatic Trigger; a reaction moves nobody by it.
  - Built from what exists: who may pass is the Action's `requires` or the trigger's `targeting.eligible` (or the area's
    `affects`); a way open for a time is a lasting area with a `duration` whose `area.entered` trigger teleports; a place the
    user picks is a `select-one` choice bound into `marks` (`["{{gate}}"]`, `bindChoice`).
  - V14 places the Token (`Region#spawnTokens` with `create: false`, `Region#teleportToken` to another Scene, where it is a
    new Token: combat, mounts and areas follow it by the delete's `replacements`), as the last thing the Action does
    (`toMarks`). The move is a Displace, as V14's own Teleport Token behavior's, so no gate where it lands takes it on, nor
    does a lasting area it arrived in until it has moved. A player who views the Scene it leaves and owns nothing else
    there is shown the new one (`followers`), a rider's player with its mount.
  - A plain gate between two Regions stays V14's own Teleport Token behavior.
- shortcut: a target with no free space beside the landing stays where it is; a steed's
  rider goes with it as with any move (companions.md, Mounts), targeted or not; Tree Stride's trees are not checked.
- The Builder edits it ("Does it teleport its user?").

### Swapping places (2026-11-21, Q49)

Two creatures trade places as one shared part, `swapTokens` in the teleport adapter: each is Blinked (no movement
spent, no Opportunity Attack) to the other's top-left, after the Action resolves (Q113 (a) default). The landing is
each Token's own x/y, not snapped through the grid again (on a hex grid a hex's top-left corner lies in its neighbour).
- **Who swaps.** `swap: true` on an Action (an additive BooleanField): its creature and its one target, so it needs
  `targeting: {type: "single"}` with one target (Bait and Switch, Benign Transposition's swap, a homebrew "trade
  places"). Its outcome gates it as a push's (`pushedTargets`): a failed check, a made save or a miss keeps both put.
  `rider.swap: true` on a reaction: its creature and the creature its `redirectDamage` picked (Redirect Attack), or,
  when it picked itself (`to: "self"`, a bodyguard), the creature it protects; `state.input.riderSwap` maps each
  reactor's Token to its partner's, so two redirects in one Action both swap. Validation refuses a swap without one
  target and a rider's swap without a redirect.
- **Refused** (`swapLandings`, Q113 (a) default) when a landing is off the Scene, would overlap a third creature, or the
  two would overlap each other (creatures of different sizes), or either would land across a teleport bar
  (`swapBarred`, above): an Action with `swap` is refused by the authority before anything is spent
  (`WILDPATH.TELEPORT.*`); a reaction's swap (or an Action's whose spaces filled or were warded meanwhile) moves neither.
- **Written as data** for Bait and Switch: `swap: true`, `targeting: {type: "single", count: 1, notHostile: true,
  eligible: {missingCondition: "incapacitated"}}`, a 5-foot range and a `movement` cost of 5.
- **Converted:** a chosen redirect whose text says "swap places" gets `rider.swap` (the Goblin Boss, both books). No
  converter path writes an Action's `swap` yet: no SRD document has it to read, so the premium Bait and Switch needs
  its own converter read, built against its document, when the books are next converted.
- **One update for the pair:** both Tokens move through `blinkAll` (the teleport adapter's part for moving several
  Tokens at once) in one Scene `updateEmbeddedDocuments("Token", ...)`, its `movement`
  keyed by each Token's id (each a Blink) and `wildpath.movementKind: "teleport"`, as V14's keyboard move of several
  Tokens batches them. Region and movement hooks run once both have landed, so the two never share a space and neither
  enters an area through a moment where only one has moved.
- Not yet converted: the premium Bait and Switch (its AC bonus "you or the other creature" by hand) and Trickster's
  Transposition, whose partner is Invoke Duplicity's illusion, not yet a summoned Token (Q113 (b)).

Live (two browsers, 14.369): Player1's QA Caster, beside the Bandit Captain with no movement left, cast the SRD Misty
Step. A click 35 feet away was refused ("That space is too far"); one 25 feet away moved the Token there. The Bonus
Action and a 2nd-level slot were spent, movement was untouched, and the Captain was offered no Opportunity Attack.

## Locks (2026-12-29)

A placed object (a door, a chest) can carry a lock, `flags.wildpath.lock` on its Actor, set in the GM's Place an Object
tool (`applications/place-object.mjs`); the rules are `adapters/foundry-v14-locks.mts`:

`{pickDC: 15, forceDC: 20, key: "Rusty Key", seal: {bonus: 10}}`, every part optional.

- **Ways in.** A creature within 5 feet has the common Actions whose way is open now (`lockBeside`: the nearest lock, no
  hidden, dead or open object): `picklock` against `pickDC`, `forcelock` against `forceDC`, and `openlock`, free, while it
  carries an item named `key`. The authority builds the Action again from the lock, so a client can't name a DC.
- **The seal.** While it holds, both DCs are `bonus` higher, or without a bonus nothing opens the lock, and the key never
  does. An effect on the object with `metadata.silencesSeal: true` silences it for as long as the effect lasts; the Action
  that gives it needs the tag `affects:objects`. A lock with only a seal then opens freely.
- **Opened.** After the Action completes, the active GM (`openLock`) judges the lock again, writes `open: true`, opens
  each drawn door (a Wall with a door) whose middle lies in the object's space, and posts who opened what. An object that
  opened a drawn door also gets `doorway: true`: while `open`, its space is in nobody's way (`foundry-v14-occupancy`).
- **Not built.** A lock on a drawn door without an object, and locking again: the GM sets `open` or the door by hand.
  Breaking the object is its AC and Hit Points and leaves the drawn door as it is.

## Forced Movement (2026-10-15)

An Action with `push: {distance, toward?, maxSize?, on?, half?, self?, from?, random?, impact?, choose?, inRange?, thrown?, teleport?, seen?}` (or `{out: true, maxSize?, on?}`) moves creatures when it completes
(`module/adapters/foundry-v14-forced-movement.mts`). Thunderwave is `{distance: 10}`, and the Merrow's Harpoon is
`{distance: 15, toward: true, maxSize: "large"}`.

- **Who moves.** The creatures that fail its save, or with `on: "success"` those that succeed (the Bulette's Deadly
  Leap), read by `outcomeTargets` as `ends.on` is (action-definitions.md). An Action with no save moves the creatures its attack hits. One with neither (2026-11-14) moves its targets:
  a Roper's Reel pulls the creatures it targets, each refused unless Grappled by it (`targeting.sourceCondition`,
  [targeting.md](targeting.md)). The converter writes a push with no roll only with that hold, so it never moves a foe
  unasked; a push built by hand with no roll moves whoever it targets, as its data says.
  - `maxSize` skips bigger creatures. The size is the Token's TokenGridFootprint size, as the before-push reaction
    window reads it: a Token of 2 or more fields gives its size (2 Large, 3 Huge), and a 1x1 Token its actor's size.
  - A Legendary Resistance that turns a failure into a success stops the push.
- **Where.** The active GM moves each creature a field at a time along the line from the source's center through
  the creature's: away from it, or toward it for a pull. On a square grid each step is one field on the longer axis,
  so a diagonal push crosses diagonals. On squares over 5 feet, a push of 5 feet or more goes one square at least (Q168:
  `pushFields`).
  - The creature stops before a wall, another living creature's field, or the Scene's edge. A dead one's is free, as for a walk.
  - On a gridless Scene it goes a foot at a time and stops before its Token's box would overlap another creature's, height
    aside (`overlapping`), so a pull ends against its source. A `choose: "line"` push takes the point on the line nearest
    the click, within half a field's width.
  - When several are pushed, the farthest moves first; when pulled, the nearest.
- **From an area's centre (2026-12-25).** `from: "area"` measures the way from the centre of the Action's area (of several
  placements, the one nearest the creature), else of the lasting area whose trigger runs it (`parentArea`), not from its
  source; with `toward` it draws the creature in. A creature right on the centre stays. With no area at all nobody moves and
  the GM is told (`WILDPATH.NOTICE.PushNoArea`). Refused beside `choose` and `out`.
- **From the nearest part of an area (2026-12-25).** `from: "nearest"` measures from the part of that area nearest the
  creature (the middle of several as near), so a wall or a line pushes straight off its face. A creature standing in the
  area itself stays: `out: true` brings those out. Refused as `"area"` is.
- **Along a Line (2026-12-27).** `from: "line"` moves every creature the way the Action's Line runs, or the Line of the lasting
  area whose trigger runs it (`flags.wildpath.area.direction`, kept as the Line is aimed again), wherever it stands across a
  wide one (Gust of Wind). An area that is no Line moves nobody and the GM is told; so does a Line placed before this.
- **A random direction (2026-12-25).** `random: true` rolls a direction for each creature on the GM's client, by the dice
  policy (`rollAmount`, so typed dice count): a d8 on squares, 1 up and then clockwise, else a d6. Closed unrolled, the
  creature stays. Refused beside `toward`, `from`, `choose` and `out`.
- **Stopped short (2026-12-25).** `impact: {expression, damageType, per?, struck?}` hurts a creature that a wall or another
  creature stops: `expression` once for each `per` feet of its push left (`per: 5`), or once in all without `per`. The
  Scene's edge and a lasting area's bars are nothing to run into. `struck: true` deals it to the creature in the way too, on
  the same roll; `struck: {save: {ability, dc}}` only on its failed save, an Action of its own. They are authority Actions
  (`runAuthorityAction`) of the pushing creature, tagged `impact`, run once everyone it pushed has moved; a `damage.applied`
  Trigger whose push brought one never answers it. They know no cast level or choice of the Action that pushed. Refused beside
  `toward`, `choose` and `out`. A homebrew hammer is `{distance: 20, impact: {expression: {type: "dice", number: 1, faces:
  6}, damageType: "bludgeoning", per: 5, struck: true}}`.
- **Its own user (2026-12-25).** `self: true` moves the Action's user instead of the creatures it would push: straight away
  from the nearest of them, or toward it with `toward`, stopping as any push does (toward: beside it). It moves only once
  one would be pushed (a hit, a failed save, or `on: "success"`), as forced movement: no Speed spent, no Opportunity
  Attack, and no before-push window. Refused beside `maxSize`, `half`, `from`, `choose`, `out`, `thrown`, `seen` and
  `inRange`. A homebrew recoiling cannon is `{distance: 10, self: true}`.
- **Half as far on a success (2026-12-25).** `half: true` also moves the creatures that succeed on its save, half the
  distance down to a whole field (15 feet: 5). The before-push window asks them too. Refused beside `on`, `choose` and `out`.
- **A distance bought (2026-12-25).** A choice's effect `{type: "scalePush", levelChoiceId, baseLevel, perLevel}` adds
  `perLevel` feet for each charge (or slot level) chosen above `baseLevel`.
- **As forced movement.** The Token update carries `movementKind: "forced"`. It spends no Speed and provokes no
  Opportunity Attack (2024). A lasting area the creature is pushed into still sees it enter.
- **Shortened by a reaction.** A `push.applied` `before` window lets each creature pushed shorten its own push
  (Dwarven Plate: `input.pushReduction`, feet by Token id; [reactions.md](reactions.md)).
- **Resisted by a rule (2026-12-29).** `Modifier {domains: ["pushed"], value: -10}` on a creature takes 10 feet off every push
  and pull of it (a positive one adds; `-1000` holds it still); `pushed.away` and `pushed.toward` count one way only. A throw
  and a step out of an area are not shortened, nor its own move of itself. A Modifier on `all` is not read.
- **Aimed by its user (2026-11-14).** `push.choose` makes the user pick where its one target lands (validated: single
  targeting, `choose` is `"space"` or `"line"`, `inRange` a boolean):
  - `"space"`: any free field within `distance` feet of the creature (centre to centre, as a teleport's landing);
    with `inRange: true` also within the Action's range of its source ("within the spell's range": Telekinesis is
    `{distance: 30, choose: "space", inRange: true, maxSize: "huge"}`).
  - `"line"`: a field on the straight line through the source, toward or away, at most `distance` feet ("5 feet
    toward or away from you": the Telekinetic feat, a Hook); toward ends before the source's own space, never past it.
  - One check, `pushLanding` (forced-movement adapter), serves the client's click (`placeFoundryPush`, red when
    refused: `WILDPATH.PUSH.*`, and `WILDPATH.TELEPORT.Occupied`/`OffScene`) and the authority, which re-checks the
    sanitized `intent.push.point` and passes `options.pushTo` (the Token and its landing's top-left).
  - The creature then walks there as any push does, a field at a time toward the landing, stopped by walls, creatures,
    the Scene's edge and a lasting area's `bars` judging forced moves (above), and stops on the landing (`forcedDestination`'s opt-in `until`; every other push is
    unchanged). A push away held back or cut short, and a creature stepped out of an area (`stepOut`), are told in chat (`tellMoved`), as its
    card is written before anybody moves. A reaction's `pushReduction` still shortens it. Only the aimed creature moves, and only when it
    failed (or was hit); without a landing nobody moves.
  - `pushLanding` walks that same way first (`forcedDestination` with `forcedStepBlocker`), so a landing a creature or
    wall on the straight way would stop it short of is refused (`WILDPATH.PUSH.Blocked`) instead of accepted and then
    not reached (the suspected cause of a live 2026-11-14 report where one held creature did not move; the Tokens'
    positions were not checked). A
    reaction's `pushReduction`, or a Token that moves in between, can still stop it short.
  - The landing is picked before the roll, as for a teleport or an area (owner question Q39).
  - Its one target may be its user itself, on a self-targeted Action (2026-11-21, Q56: Gathered Swarm's "you are
    moved 5 feet horizontally to an unoccupied space of your choice", `{distance: 5, choose: "space"}`): it walks there
    as forced movement (no Opportunity Attack). Every other push still never moves its source.
  - A reaction's aimed push takes the landing its chooser clicks as they accept the offer (`input.pushTo`, checked
    again on the active GM: [reactions.md](reactions.md#parent-and-child)); Gathered Swarm's save is
    `{distance: 15, choose: "space"}` on the creature hit.
- **Thrown (2026-11-21, Q42).** `push.thrown: true` (with `choose: "space"`) flies the creature to its landing: a
  Kraken's Fling is `{distance: 60, choose: "space", thrown: true, seen: true}` beside `targeting.sourceCondition:
  "grappled"` and `targeting.maxSize: "large"`.
  - `pushLanding` measures `distance` from its source's space (footprint distance, as an Action's range:
    `foundryPointInRange`), not from the creature, and nothing on the way refuses it; off the Scene, out of range or on
    its source is refused. With `push.on` (2026-12-25) only a creature whose save had that outcome is set down ("on a failed
    save it appears in a space you choose within 10 feet of you": `{distance: 10, choose: "space", thrown: true, on:
    "failure"}`); the landing, picked before the save, must then be free, as who is there is no target. `seen: true` also needs a landing
    its source sees (`WILDPATH.PUSH.NotSeen`): no sight-blocking wall between the two centres, and the space seen as a creature there
    would be (`seesPlace`: darkness, fog, the thrower's senses, Blinded). shortcut: walls from centre to centre, not for each field the
    creature covers; upgrade with `coverBetween`.
  - `teleport: true` (2026-12-30) sends the creature there instead (an Energy Bow's Arrow of Transport): the space must be
    free, and the lasting areas that bar teleporting judge the arrival, not those that bar a forced move.
  - A landing with living creatures on the ground of its Level and plane (`occupants`; one in the air above, on another
    Level, dead or on the other plane is not there, Q106 (d) default) puts the thrown creature in the nearest free space
    beside it (`spaceBeside`, Q106 (a) default) that the throw also reaches (within `distance`, seen with `seen`, no wall
    from the landing), refused when none is; those creatures become its targets too ([targeting.md](targeting.md)).
  - Without `on` it moves whatever its roll (`pushedTargets`: its one target), as forced movement in one Blink waypoint (no walk,
    no Opportunity Attack) onto its Level's floor ("not in the air"), so only an area at its landing sees it arrive
    (Q106 (c) default). No before-push window opens for it (Dwarven Plate works along the ground).
  - The thrower's Grappled ends once the creature lands beyond its reach, and the Restrained "until the grapple ends" with
    it (Q106 (b) default, 2026-12-27: `sourceFar` and `statusEnds`).
- **Stepping out of fields (2026-11-21, wave D S4).** `stepOut(token, fields, movementKind)` moves a creature to the
  nearest free space beside its space whose footprint lies outside an area's fields and that no wall cuts off from it,
  as a Blink of that kind, or leaves
  it and tells the GM (`WILDPATH.NOTICE.AreaNoRoom`); a creature already outside the fields stays, untold. A blocking area
  uses it at creation (Walls from an area, above).
- **Out of its area (2026-11-22, wave D A17, Q142 default).** `push: {out: true, on?, maxSize?}` steps each creature its
  push gates (`pushedTargets`: with a save, those that fail it, or with `on: "success"` those that succeed) out of the
  Action's own lasting area (`options.persistentArea`'s fields), else the area whose trigger ran it (`parentArea`, a
  fissure's edge), through `stepOut`, as forced movement: to the nearest
  free space beside it (Q142 default; "you choose which side" would upgrade to `push.choose`, not a new prompt). Its
  caster steps out too (any other push never moves its source). An Earthquake fissure's edge is
  `{"save": {"ability": "agility"}, "push": {"out": true, "on": "success"}}`; 2024 Wall of Force's and Wall of Stone's
  "pushed to one side" are `{"push": {"out": true}}` with no save. Validation refuses `out` beside `distance`, `toward`,
  `choose` or `thrown`, and an `out` that is not a boolean; no before-push window opens for it (it has no distance).
- **By how the save went, and up (2026-12-29).** With a save, `push: {distance: 10, success: 5, failedBy: {by: 5, distance: 20}}`
  moves a creature that succeeds 5 feet and one that fails by 5 or more 20 (`pushFeet`, read by the before-push window
  and the adapter); `distance` may be absent, so only a success or a bad failure moves anyone. `up: 10` lifts each creature it
  acts on (not one that succeeded) 10 feet once it is pushed, or where it stands with no `distance`; one with no Fly
  Speed it can use falls from there and takes the fall (`falling.fall`); a rider goes up only with its mount. In a fight
  the push is walked field by field to its end first (a move there returns at its first field), then the lift is one update. None goes with `choose`, `out` or `self`.
  An `impact` may carry `effects`, beside its damage or alone: an Action's effects on the creatures it hurts, on a failed
  save for one struck that saves. shortcut: no ceiling stops a lift.
  Toward a creature it hit (a grapnel) is `{self: true, toward: true}`; from a burst's centre `{from: "area"}`; sideways
  `{choose: "space"}`. `{self: true, out: true}` steps its user out of the space it shares with the creature it acts on (it
  fell on it), to the nearest free space beside (`stepOut`); not without a grid.
- **Worked-out distance (2026-12-06, SRD gap push-distance-expression).** `push.distanceExpression` (a ValueExpression)
  gives the feet for its user in place of `distance`, never below 0 (`pushDistance` in `module/helpers/forced-movement.mts`),
  read alike by the before-push window (its event's `distance`) and the adapter; `distance` stays required, the fallback when
  the expression cannot be read. Arcane Hand's Forceful Hand is `{distance: 5, distanceExpression: 5 + 5 x summon.mod,
  maxSize: "huge"}`: a summon's `summon.mod` is its summoner's spellcasting modifier, written in as it appears
  (withSummonNumbers), and a character's own text reads `spellcasting-modifier`. Only a straight push has one (validation
  refuses it beside `choose` or `out`: an aimed landing is judged on its client by `distance`). The hand moving with its
  target is by hand (a `follow-up:` note).
- Shortcuts:
  - "up to N feet" always pushes the whole distance, unless its user aims it (`choose`);
  - (walls stop it on any Scene since 2026-10-21: [senses-and-cover.md](senses-and-cover.md#walls-on-any-scene));
  - "Small or smaller" cannot be told from Medium by Token size;
  - a creature inside its source's own space (an Air Elemental's Whirlwind) has no direction and stays.

Live (two browsers, 14.369): Player1 cast the SRD Thunderwave (a Cube against QA Caster's east side) over QA Failer,
QA Ally and the Bandit Captain. QA Failer failed and went 10 feet diagonally away. The Bandit Captain failed and
stopped after 5 feet at a wall. QA Ally saved and stayed. Neither push offered QA Caster an Opportunity Attack.
Player1's "Shove: Push" on QA Failer moved it 5 feet on a failed save; on a success it stayed.

## Elevation (2026-10-15)

On a grid, distance is 3D (2024): a creature fills grid-sized cubes, from its Token's elevation up its `depth` (in
grid units). Each Token footprint carries them (`levels: {bottom, top}`, `footprintLevels`), and `footprintDistance`
is the larger of the fields across and the cubes between. A creature flying 10 feet up beside you is 10 feet away.
- **What counts it.** Range, reach, "within 5 feet" (Prone, Pack Tactics, Sneak Attack's ally), and auras. A
  footprint without levels (a forced move's path) measures flat.
- **Areas** (`areaHeights`, foundry-v14-area-placement.mts) reach a band of heights, and cover the creatures in it:
  - a Sphere its radius above and below its point; a Cylinder its `area.height` up from it (down from it when
    negative: Control Water's whirlpool); one of height 0, a circle or a square, the creatures on that ground, wherever it is aimed; a Cube its side up from its base;
    normalization keeps `area.height` (0 included), so the cast's own definition reaches the same band. The converter
    writes a dnd5e circle as height 0 only for "creatures on the ground in the area" (Earthquake), else it is a
    Sphere; any area its text puts on the ground (Grease, Entangle, Black Tentacles, Spike Growth: `LIES_ON_GROUND`) and a
    trap sprung by a step or a low wire (`SPRUNG_UNDERFOOT`) are height 0 too, so a flier and a jump pass over them; and a Cylinder with no dnd5e height takes its text's ("40-foot-tall ... Cylinder");
  - from the caster, level with it: a cone half its length above and below, a line the caster's own height, an
    emanation its size around the caster, a Cube "originating from you" up from the caster's feet;
  - a point is as high as the creature standing on it, else the ground. Aiming a Fireball at a flying creature's
    field centers it on that creature. Where the Scene has floors (Define Surface, senses-and-cover.md "Floors"), the
    ground is the floor under the caster's height at that field, on whichever Level it is drawn (`groundHeight`; in a
    cellar, the caster's own height), and a creature a floor hides from the caster is not the one aimed at. One it sees
    is, however low it stands: in a pit, or under a gallery's floor. A circle lies on the ground beneath it. Shortcut: an empty platform above the
    caster's feet counts as the ground beneath it;
  - Creatures at other elevations are no longer left out of every area (`strictElevation: false`).
- **Aimed up or down (2026-10-21; at empty ground, owner's Q182, 2026-12-31).** A cone or line goes to the height of the place
  it is aimed at (`aimedRise`): that of the creature standing there (not one the GM hid: the notice would give it away), else of the ground. Its band rises (or falls) by the slope
  from the caster's height to that one, times each creature's distance across, measured to the center of the field clicked,
  wherever on it the click is. It reaches no farther up or down than it is long (`tilt.reach`). The fields where it has gone into
  the ground are left out of the footprint, except one a creature stands in below that ground (`aboveGround`), so the highlight, a surface it
  lights and a lasting area end there too.
  - **Kept level.** The L key, once the first corner is clicked, keeps it level (and lets go again); the second point then
    carries `level: true` to the authority. A notice says while aiming how many feet up or down it goes, or that it is kept
    level, and how many creatures it hits: it passes over or under some on the fields shown, and a Token hides the color under it.
  - The ground is `groundHeight`. In a Scene Level without defined floors it is that Level's bottom, so upstairs and in a cellar
    a creature on its feet aims level.
  - Shortcuts: an empty ledge above the caster can't be aimed at; past the edge of a balcony that is a Level of its own the aim
    stays level; a touch screen has no L.
- Shortcut: lasting areas keep their own elevation band (else their height or size, else open: a cone, a line).
- **High ground (Baldur's Gate 3, 2026-10-15).** With the `highGround` world setting on (off by default), an attack
  from 8 feet or more above its target gets +2, and from 8 feet or more below −2 (`highGroundBonus`). The runtime
  sends it per target (`attack.bonusByTarget`, by Token); the attack stage makes it an `attack-bonus` override, added
  to that target's total only, never to the natural die. The bar's odds include it. Shortcut: reaction attacks
  (Opportunity Attacks) do not get it, and the card shows the roll without it.
  Live (GM browser): Fire Bolt's odds against the Bandit Captain were +4 level, +6 from 10 feet above and +2 from 20
  feet below.

**Falling (2024).** A creature above the floor of its Level that gets Prone, Grappled, Restrained, Paralyzed,
Petrified, Stunned or Unconscious falls, and so does one with a Fly Speed that gets Incapacitated or dies, or whose last
Fly Speed ends with the effect that gave it (`onFlightEnded`: the Fly spell; also when the effect is disabled), unless it can hover (`GrantMovement` `hover: true`; converted from dnd5e's
hover). A Speed with `safeDescent: true` (Wind Walk, Winged Boots) lands its creature at once, unhurt. A linked creature
falls only where it is now (`creatureToken`), not from Tokens it left in the air on other Scenes. The active GM drops its Token to the floor as forced movement and resolves "Falling" as an authority Action:
1d6 Bludgeoning per full 10 feet (20d6 at most), and Prone unless it took no damage (`foundry-v14-falling.mts`; the effect's
`whenDamaged`, read in the effect stage from the Action's planned damage). Live (2026-10-20): QA Ally, Grappled 30 ft up,
fell; with Bludgeoning immunity it took nothing and stayed standing, without it took 9 and landed Prone.
- A creature falls once (live round 11): the adapter keeps the Tokens on their way down, by id, from the forced move
  until their fall is resolved and its Action's follow-ups are written (the coordinator record's `followingUp`; both a
  condition's fall and an Action's `fall`, each drop counted), and a condition arriving meanwhile (the fall's own Prone,
  created before the Token's new elevation lands, a second condition at once, or the Unconscious the dying step gives at
  0 HP after a fall that paused for a prompt) does not drop it again.
- A flying form that ends drops its creature too: its Fly Speed is on the Items the form lent, deleted with `formEnded` in their
  options, false when another form follows or the use is taken back.
- **Off a deck (2026-12-31).** One that an Action's push or pull takes off the deck of a vehicle in the air falls (`standsOnDeck`, asked before
  and after by the forced-movement adapter). No push or throw takes the vehicle itself for a creature in the way. shortcut: one that walks,
  teleports or is dragged off keeps its height, as the deck may lie against a roof or a cliff no Level describes.
  A vehicle destroyed in the air falls with those on its deck (`aboardOf`, not one that flies), and those on the deck of one whose Token is
  deleted fall without it (`onDeckGone`).
- Shortcuts: a Fly Speed lost with an Item of its own or
  suppressed drops nobody.
- **Held up (2026-12-29).** An effect whose fly Speed has `aloft: <feet>` (Levitate) raises its Token to that height above its
  Level's floor as it comes (`onLifted`; one higher already stays, a rider stays with its mount), and it hovers there until the effect
  ends, when it falls, or with `safeDescent` comes down unhurt, as it does when the Action that raised it is taken back. Changing its height meanwhile is by hand.
- **Fewer feet, a glide, a landing (2026-12-29).** `fall.ignored` takes feet off what hurts, in openings too. With `fall.glide` a
  creature that falls to its Level's floor and is not Incapacitated may land aside: its player (else the GM) clicks a free field within
  that many feet for each foot fallen, with no wall between (`glideLanding`, judged again by the authority); Escape, no answer within a
  minute, or another Scene in view drops it straight down. shortcut: a creature with riders does not glide. Then its `fall.landed`
  Triggers run (rule-elements.md).
- **Into an opening (2026-11-22, wave D A17).** An Action with `fall: {feet}` drops each creature it acts on
  (`rolledTargets`, a push's gate: with a save, each that fails it; else with an attack, each it hit; else every target)
  into an opening `feet` deep in its Level's floor, as forced movement: one above the floor falls through the air into
  it too (from 50 feet up, 90 feet into a 40-foot fissure), and one already below the floor (in a pit) drops `feet` from
  where it stands. It then resolves that fall through `resolveFall(actor, token, height)` (the falling adapter's
  damage-and-Prone half of `fall`, split out): 1d6 per full 10 feet, 20d6 at most, and Prone unless it took no damage.
  It runs on the active GM after the Action's pushes (`falling.afterResolution` in `afterCompleted`). Its Token is then
  below its Level's floor, so the Prone it lands with, or a later condition, does not drop it again, and a
  `{bottom: 0, top: 0}` ground band leaves it out of later saves. A creature that can hover falls in too (it was standing on the ground the opening took). Without its
  source's Token on a Scene nobody falls and the GM is told (`WILDPATH.NOTICE.FallNoToken`). Validation needs a
  positive `feet`, or none: then the opening is as deep as the area that ran the Action (`parentArea`'s `depth`, a
  fissure's own; filled in on a GM card's entry as the card is posted), and nothing falls when that area has none. Uses: an Earthquake fissure's "falls in" (`{"fall": {"feet": 40}}`), a DMG pit trap (`{feet: 10}`),
  the Thunderous Greatclub's 30-foot fissure, a homebrew trapdoor.

Live (GM browser, 14.369): QA Failer 30 feet up, knocked Prone, dropped to the floor with a "Falling" card of 3d6 (7).
The SRD Air Elemental (fly 90, hover) knocked Prone 30 feet up stayed there unharmed.

Live (two browsers, 14.369): the Bandit Captain 10 feet up beside QA Caster was out of Player1's Unarmed Strike reach
("out of range (15 ft away)" at 15 feet up), and in reach at 5 feet up. Player1's Fireball at the ground hit QA Saver
and not QA Failer flying 30 feet up; aimed at QA Failer's field, it covered only QA Failer.

## Environment Regions (2026-11-13)

A Region (or a whole Scene) tagged `flags.wildpath.environment` (`water`, `underwater`, `runningWater`, any homebrew key) tells rules
what place a creature in it stands in: a river, a lake, an underwater Scene. The GM paints it and ticks its boxes on the
Region sheet. `environmentContext` tests only tagged Regions, by the Token's center and elevation, and rules read the
tags as `environment.<tag>` (rule-elements.md, "Water and other environment tags"). A lasting area's own Region is not
tagged and is never tested.

## Rules of a place or a fight (2026-12-29)

A Scene, a Region or a combat may carry rule elements and Triggers of its own, which count for every creature there:

```json
"flags.wildpath.rules": {
  "name": "Holy ground",
  "ruleElements": [{"schemaVersion": 1, "id": "font", "type": "Modifier", "data": {"domains": ["save"], "value": 2}}],
  "except": {"equals": {"path": "actor.system.details.type", "value": "undead"}}
}
```

`side` ("friendly" or "hostile", 2026-12-30) keeps them to one side: a player's creature is friendly, any other goes by its
Token's disposition, and a neutral one is on neither. `except` is a Predicate over the creature; one it holds for is left out. Only the GM edits the flag, from the Region or Scene
configuration ("Edit Rules") or the combat tracker's menu ("Rules of This Fight"); `readPlaceRules` checks what is typed and
`placeRuleProblem` (rule-elements.mjs) refuses parts that need an owning Item, effect or creature (a pool too: it is stored as one comes).
A Trigger's own Action is checked like any Action (2026-12-30), and an Item dropped while the box holds broken JSON is refused with a notice.
`placeRules(actor)` finds the
places a creature is in: its Token's Scene, the Regions its center and elevation are in, and its combat (also with no map).
Each is one more owner in `grantOwners`, `getStatistic` and the automation dispatcher, never stored on the creature.
The runtime prepares a creature again on every client when it enters or leaves, or when the rules or their place change.
A Trigger runs for each creature there, on the active GM like any other; its Action is written in it, as a place owns no Actions.

## Auras and Emanations

Future auras and emanations should derive from token footprints and grid-native radial expansion.
They should not use independent Euclidean circle targeting.

## Gridless Limitation

Gridless scenes need a separate `GridlessGeometry` strategy. Until continuous geometry is designed,
area code should return structured limitations rather than faking tactical fields.

The pure helper currently returns `GRIDLESS_UNSUPPORTED` for gridded source-border operations on
gridless scenes.

## Implementation Gate

Implement this area foundation after:

- basic action definitions
- source Actor/Token references
- target resolution context
- attack/save/damage/effect foundations
- action economy resource foundation
- tactical grid geometry

Do not build polished area authoring UI before resolved footprints can execute mechanically.
