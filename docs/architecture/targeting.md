# Target Sets and Target Refinement

Wild Path targeting must keep geometry, eligibility, refinement, and per-target resolution separate.

```text
Area Geometry
-> Physical Candidates
-> Base Target Eligibility
-> Target Refinement
-> Final Resolution Targets
-> Per-Target Resolution Rules
```

The current implementation begins this foundation in `module/helpers/targeting.mjs`. It is a pure
domain helper and does not depend on Foundry or the tactical grid runtime.

## Physical Candidates

Area geometry answers only physical inclusion:

```text
Which tokens occupy fields intersecting this GridFootprint?
```

It does not decide ally/enemy status, protection choices, intentional exclusions, or target-specific
save/damage handling.

`TargetCandidate` preserves:

- stable target identity
- target and actor references
- occupied fields
- intersecting fields
- disposition/kind/tags/conditions
- eligibility result

A large token that intersects several fields remains one candidate target. Its field data is kept
for debugging and trace output.

## Target Sets

`TargetSet` is reusable beyond AoE:

- areas
- multi-target spells
- chain effects
- reactions
- healing
- buffs
- future mass actions

The helper de-duplicates candidates by stable target id and merges field intersections.

## Eligibility

Base eligibility is applied after physical inclusion. The current helper supports ordinary
restrictions through a shared structured predicate evaluator:

- target kind
- disposition
- willing targets
- tags
- conditions
- structured predicate equality/one-of logic

`ActionResolver` now adapts persisted ActionDefinition target rules into this policy shape before
calling `TargetResolver`.

## Refinement

Refinement decisions are explicit operations:

- select
- deselect
- include
- exclude
- mark
- override

This distinction matters because a creature can remain inside an AoE footprint while receiving
special resolution handling. Protective mechanics should not always be modeled as target removal.

`refinementPolicy.requiresSelection: true` asks the source controller to refine whenever there is any candidate, every
one ticked by default ("each creature of your choice in" an area, 2026-11-21: [areas.md](areas.md)); with none, or when
`minSelections` keeps every one shown, it asks nothing. A candidate marked `undisclosed` (the authority's: a GM-hidden
creature in a player-owned creature's area) is left out of the chooser's payload and keeps its default selection, up to `maxSelections`: past it the undisclosed ones
are spared, the last first (`spareUndisclosed`). Whether its user is asked, and whether enough are kept
(`minSelections`), count only the candidates shown, so neither tells of the others. An Action the authority runs itself (a Trigger's, a
lasting area's trigger) refines the creatures it was given the same way when its own `targeting` carries a
`refinementPolicy`, its `count` the most kept, asked of its creature's or caster's player (`playerOf`; areas.md "Its
caster's pick", wave E A13).

An ActionDefinition's `targeting` also carries defaulted flags the authority
(`foundry-multiplayer-runtime.mjs`) checks against the declared targets, separate from `eligibilityPolicy.willing`
above:

- `notHostile: true`: "a willing creature". A target hostile to the source (Token disposition, or a neutral creature
  turned hostile this combat: `tokensHostile`, reactions.md) is refused with
  `WILDPATH.COMMON.NotWilling`. The converter writes it on a buff whose text says "willing creature" (Haste, Fly, Water
  Breathing; not one that may take "an unwilling creature", nor one with an attack, save or damage), on drunk potions,
  Heightened Focus and Dimension Door. Its owner is not asked.
- `willingUnless: <predicate>` (2026-12-28, Q163 (d)): "one creature that is willing or that has the Grappled, Incapacitated, or
  Restrained condition" (a Vampire's Bite). A target that fails this predicate (the facts `eligible` reads) is not refused: the
  pipeline's `action.willing` stage, after the range check, asks its controller whether it is willing. "Not willing" refuses the
  Action with `WILDPATH.REFUSAL.NotWilling` before anything is rolled or paid. The converter writes it from a stat block's
  save, naming the conditions that include Incapacitated too. The Action Builder keeps it on edit but does not show it.
- `minSizeAboveSource: <n>` (2026-12-28): each target must be at least that many sizes larger than the source (Mount: 1), else
  it is refused with `WILDPATH.COMMON.TooSmall`; `maxSizeAboveSource`'s other side.
- `notSelf: true`: another creature only (Help); the source itself is refused with `WILDPATH.COMMON.NotSelf`. A lasting
  area's trigger with it never acts on its caster (areas.md: "a creature other than you", a Ring of Shooting Stars'
  sphere neither discharges at nor is spent on its own user).
- `selfIfNone: true`: with no creature chosen the source is the target, as `type: "self"` (a potion drunk unless
  given to another creature).
- `sourceCondition: "<condition id>"` (2026-11-14): each target must have that condition from the source
  (`conditionsFrom`: an effect the source's Actor, Token or one of its Items applied), else it is refused with
  `WILDPATH.COMMON.NotHeld`. The converter writes it on a Reel ("pulls each creature Grappled by it": `"grappled"`;
  "Restrained by its Web Strand": `"restrained"`). The Action Builder keeps it on edit but does not show it. When the
  condition's config names a `plane` (Trapped's `"removed"`; [rule-elements.md](rule-elements.md)), a target holding
  it from the source is not refused as being on another plane (2026-11-21, wave D) and has no cover from walls around
  where it was caught: a mirror's Free reaches its own prisoner; another's stays out of reach, refused for its plane.
  It may be an Action's id (2026-12-28): the creature must bear an effect that Action gave (`effectMarks`), so a rope's
  Release reaches only what the rope holds. Its refusal is that of a mark.
  A mark (wave E C6a): the condition may be a custom effect's `slug`, the marker an earlier Action of the same source
  left; its refusal is `WILDPATH.COMMON.NotMarked`, a slug being no name to show. The converter composes two shapes from it, data only. A mark and its ending: a hit offer leaves the mark
  (Quivering Palm's Instill Vibrations, `slug: "lethal-vibrations"`, `replacesEarlier` when one creature at a time),
  and the document's "End <...>" Action has `sourceCondition` of that slug and `ends: {statuses: [slug], fromSource:
  true}`. A follow-up at the marked creature: a later Action of the spell (`metadata.followUp`) with `sourceCondition`
  of the cast's marker, `requires: {equals: {path: "ownTurn", value: true}}` and a cost from its own GrantResource
  `{maximum: 1, recovery: "turn"}`, its pool named after its document (`<identifier>-follow-up`) (Phantasmal Force's Phantasm Damage, once on each of its caster's turns),
  beside its own action cost when it has one (Witch Bolt's Bonus Action "on each of your subsequent turns", 2026-11-29; a missed attack marks no one, so its "even if the first attack missed" is noted by hand). A homebrew
  Hunter's Death Mark writes the same: a hit offer marks the creature, and a Bonus Action "Collect" reaches only it,
  deals 3d10 and ends the mark.
  An automatic Action carries no `sourceCondition` (`runAuthorityAction` sets its own targeting), so a lasting area's
  trigger or an aura leaves out every creature on another plane, a held one too (`reaches` in the areas adapter).
- `maxSize: "<size>"` (2026-11-20, Q41): no target larger than that creature size (`CREATURE_SIZE_ORDER`), judged as a
  push's `maxSize` is (`pushable` on the Token's size), else it is refused with `WILDPATH.COMMON.TargetTooLarge` (naming
  the size) before anything is rolled or spent. The converter writes it beside the push where the text says "you can try to move a Huge
  or smaller creature" (Telekinesis, and its cast copies and later Action); "if the target is Large or smaller" (Chain,
  a Merrow's Harpoon) keeps a larger creature a target that is only not moved (`push.maxSize`). The Action Builder keeps
  it on edit but does not show it.
- A throw's landing creatures (`push.thrown`, 2026-11-21, Q42; [areas.md](areas.md#forced-movement-2026-10-15)): the
  authority adds the creatures on the ground where its one target lands to its targets, after that target, each making
  its own save. Its user did not choose them, so they get no cover (Q106 (d) default) and none of the limits above
  (`maxSize`, `sourceCondition`, `notHostile`, `eligible`, `notSelf`) nor the other-plane refusal (one on another
  plane, `planeOf`, on another Level or dead is not on the landing at all), and its count is all
  of them (the authority's `refinementPolicy`), with nothing to refine.
- `eligible` also reads (2026-12-25) `largerBy`, how many sizes larger than its user the creature is (`{atLeast: {path:
  "largerBy", value: 1}}`: at least one size larger), `actor.system.abilities.<ability>.value`, and (2026-12-27)
  `fromSource.<condition>`, a condition the creature has from the Action's user ("Charmed or Grappled by the aboleth"), where
  `sourceCondition` names only one. And (2026-12-27) `hostile`, true for an enemy of the Action's user (`tokensHostile`:
  opposite sides, a neutral creature only once it has turned hostile). shortcut: a lasting area's `persistence.affects:
  "enemies"` still takes neutral creatures (areas.md).
- `eligible: <predicate>` (2026-11-20, Q75, Q74): each target must pass this predicate (helpers/predicates.mjs) over
  what the Scene says of it: `seesSource` (it sees the Action's source), `seesLitSource` (the same, the source counted
  in its own light: one that lights itself as it acts) and `seenBySource` (the source sees it), all `tokenSees`
  (senses-and-cover.md: Blinded, Invisible, light, Heavily Obscured, a wall blocking sight), worked out only when read;
  `ridesSource` (2026-12-28: it rides the source, "a rider while it is on the nightmare");
  `conditions` (its statuses: `missingCondition: "deafened"` for "that can hear it", Q126 default); and
  `actor.system.details` (`type`, `subtype`, and 2026-12-29 `alignment`, whole or one word of it: rule-elements.md); and `size` (its Token's creature size, as `maxSize` judges it; 2026-11-21,
  Q47, first read by a redirect's `eligible`, reactions.md); and (2026-11-21, Q18.6) `actor.name`, its stat block's name,
  and `actor.system.companion.controllers`, who controls it; and (2026-12-06) `actor.system.resources.health`, so
  `{bloodied: true}` admits only a Bloodied creature (Preserve Life's "Choose Bloodied creatures"); and `speeds.<mode>`
  (`fly`, `swim`, `climb`, `burrow`), the feet its rules grant that mode before anything slows it, so a Restrained flier
  still has its Fly Speed: `{atLeast: {path: "speeds.fly", value: 1}}` is "a creature with a Fly Speed", and `{not: ...}` of
  it one without (a mode it lacks is absent; `speeds.walk` is its walking Speed as it is now). Pipes of the Sewers' "a Swarm of Rats that isn't under
  another creature's control" is `{equals: {path: "actor.name", value: "Swarm of Rats"}}` with `{atMost: {path:
  "actor.system.companion.controllers.length", value: 0}}`. shortcut: a name is matched as written, so a renamed Actor
  is no longer that stat block. And (lane "economy") `damaged`, true while it is missing any Hit Points: `{equals: {path: "damaged", value: true}}`. And (2026-11-22, wave D B12) `summon.castLevel`, the level a dispellable summon was cast
  at, from its Token's `flags.wildpath.summon.castLevel` (companions.md: a lasting spell's creature, a cantrip's at 0,
  and one with `summon.dispellable: true`, a Simulacrum's copy), null for any other creature (Find Familiar's, a
  feature's, one no spell summoned). Antimagic Field's "creatures summoned by ongoing spells wink out" is (the SRD
  spell, converted in wave D AM1) a second lasting area trigger with `{atLeast: {path: "summon.castLevel", value: 0}}` giving a custom effect held while inside (Winked Out:
  `Unaffected {}`, `Forbid {}`, `ResourceCap` movement 0; no condition, so its spell's concentration stays); a homebrew
  ward that harms or bars only summons of a given level or lower uses `atMost` on the same path. A single or several targets failing it are refused with
  the rule of the first part they fail, never a fact about the creature ("Only these creature types: Beast or Humanoid.":
  `eligibilityRefusal`; `WILDPATH.COMMON.NotEligible` for a part with no plain words) before anything is rolled or spent (Q127 default); an area (`foundryActionArea`) leaves
  such a creature out instead, and so do a lasting area's trigger (areas.md; its `bars.who` reads the same facts, with the
  caster as source, to choose whom it bars) and an automatic Trigger's aura or pick (the
  automation dispatcher, before `runAuthorityAction`, which rebuilds the targeting without it). A reaction is not offered
  while the creature its event fixes as its target fails it (the reaction provider's `eligible.<trigger id>` gate), and one
  that picks its creature offers only those passing both this and `targetChoice.eligible` (`pickEligible`; its own creature,
  with `includeSelf`, this one alone). All read it through
  `ineligibleTarget` (`adapters/foundry-v14-senses.mts`); the pipeline's `eligibilityPolicy.predicate` is judged on
  candidates that carry none of these facts. The converter writes it, by wording only:
  - 2014 "If the target can see the mummy" (Dreadful Glare): `{equals: {path: "seesSource", value: true}}`, and with
    "The mummy targets one creature it can see" both directions (`all`).
  - A 2024 stat block's "Saving Throw: DC 11, one creature the mummy can see within 60 feet" (Dreadful Glare, a Giant
    Spider's Web, a dragon's Banish): `seenBySource`; not "a point the dragon can see", which names no target.
  - A 2024 stat block's area "each enemy in" (Holy Burst, Baleful Command, the Sphinxes' Roars): `hostile`; "each creature
    that isn't an Undead in" (Disrupt Life) and "that can see the ghost and isn't an Undead" (Horrific Visage): the type
    and sight they say (`areaCreaturesOf`). "Each creature" is everyone in it, allies too (Q74).
  - "one Frightened creature the sea hag can see" (Death Glare): `hasCondition` beside `seenBySource`. "one creature Charmed by
    the succubus" (Draining Kiss) is `sourceCondition: "charmed"`.
  - The Robe of Scintillating Colors' "each creature in the Bright Light that can see you": `seesLitSource` on its
    area, as its own light is not on the Scene yet when its targets are judged.
  - A 2014 "Each creature within 10 feet of it that can hear it and that isn't a demon must" (a Vrock's Stunning
    Screech): its self emanation with each qualifier read (content-packs.md).
  - A 2024 carried area's "a creature you can see" (Conjure Animals): `seenBySource` on its triggers' Actions.
  - A spell's or an item's "a creature (of your choice) that you can see within range" (Hold Person, Healing Word, Acid;
    `targetsSeen`): `seenBySource`, refused as "Only a creature you can see." (`WILDPATH.COMMON.NotSeen`). Only a chosen
    target at range: a Reaction's Trigger reads its own sight. Not "you can see or hear" (Vicious Mockery), one the user may
    have detected instead (Detect Thoughts), nor a chain's targets, whose later ones need not be seen (Chain Lightning).
  Not yet read: a turn aura's "that can hear it" (Whispering Aura), which its Trigger's Action could carry but the
  converter does not write yet.
  The Action Builder keeps it on edit but does not show it.
  Since 2026-12-28 it also sees `tokenId` (the creature's Token) and `feetTo.<Token id>` (its distance to another Token of
  its Scene).
  Since 2026-12-25 it also sees `immune.<condition>` (what the user can't give it: `{not: {equals: {path: "immune.charmed",
  value: true}}}` is "a creature that can be charmed"), `place` (`light`, `inSunlight`, `inBrightLight`, `environment.<tag>`:
  where it stands), `{proficientTool: "<name>"}` and its Items (`wearing`, `itemCount`, `hasFeature`).

A definition's `targeting.count` may be a `table` ValueExpression (Eldritch Blast's beams by character level): the
ActionDefinition adapter turns it into the creature's row before refinement, so `maxSelections` and a repeatable
Action's `instances` are numbers.

## Selection Policies

Selection policies describe:

- default selection (`all`, `none`, or predicate-selected)
- allowed operations
- chooser
- min/max selections
- min/max choices
- selection predicate
- reason for the request

Limits use safe `ValueExpression` evaluation, so "choose up to proficiency bonus" does not require
JavaScript.

## Overrides

Per-target overrides are carried into `targetContexts`:

- automatic success
- automatic failure
- advantage/disadvantage
- ignore/halve/zero/modify damage
- skip consequence
- future custom override types

The helper does not implement save/damage semantics. It preserves structured override data for the
future resolution layer.

## Selection Requests

`createTargetSelectionRequest()` produces structured future UI state:

- physically in area
- selected
- excluded
- protected/overridden
- selectable
- deselectable
- excludable
- overridable
- cannot change
- ineligible
- predicate rejection reason
- chooser
- required/allowed counts
- validation when preview decisions are supplied

Battlefield highlights should be derived from this state, not stored as UI-only color decisions.

## AoE Integration

When the tactical grid foundation exists, the adapter flow is:

```text
GridFootprint
-> AreaCandidateResolver
-> TargetSet
-> TargetEligibilityResolver
-> TargetRefinementResolver
-> per-target resolution contexts
```

Refinement must not mutate the `GridFootprint`; preview and resolution footprints remain the same.

`module/helpers/area-targeting.mjs` implements the current pure bridge from an already-computed
`GridFootprint` and token footprints into physical `TargetCandidate` objects. It intentionally does
not calculate area geometry. Static bursts, lines, cones, emanations, and source-border placement
belong to the tactical grid/area layer; this bridge only asks which token footprints intersect the
field set that layer produced.

## Anchors (2026-11-29, gap-analysis framework 5, first slice)

Some rules measure from somewhere other than the acting creature: an explosion on the creature a shard was flung at,
bolts leaping on from the first target, a reaction to a spell placed near its creature. An **anchor** names that place
with one word, the same words a reaction's `targetChoice.from` already uses for creatures (reactions.md), and each part
that measures from a creature reads it. Every part keeps measuring from its own creature when it has none, so nothing
already written changes.

| Anchor | What it is | Read by |
|---|---|---|
| `self` (default) | the acting creature | every part, as before (a Trigger's `around.anchor` takes it written too) |
| `trigger-target` | the first creature the Trigger's event names (an `action.completed` Action's first target, hit or miss) | a Trigger's `around.anchor` |
| `previous-target` | another of the Action's own targets, linked so to one in its range (a chain) | `targeting.within` |
| `first-target` | one of the Action's own targets, in its range, that every other target lies near | `targeting.within` |

- **`around.anchor: "trigger-target"`** on an automatic Trigger (rule-elements.md): its Emanation of `around.radius` is
  centred on its event's first target instead of its own creature, and that creature is in it too (Ice Knife: "the
  target and each creature within 5 feet of it", whoever cast it, its caster as well when it stands within 5 feet). One
  whose target is gone from the scene runs nothing. Its cover is judged from that centre (`runAuthorityAction`'s
  `coverFrom`, multiplayer-authority.md), so a wall between the caster and a creature beside the target is no cover,
  one between that creature and the target is, and the centre has none against itself. Validation: `self` or
  `trigger-target`, with a positive `radius`. The dispatcher's `anchorToken` turns an anchor word into its Token, and
  `targetChoice.from: "trigger-target"` reads it there too. `includeAnchor: false`
  leaves the centre's creature out. `affects: "enemies"` would read the centre's enemies; nothing writes it with an anchor.
- **`targeting.within: {anchor: "first-target", feet}`** on an Action with several targets (action-definitions.md):
  one target, its first, is in the Action's range and every other is within `feet` of it, however far from the user
  (Chain Lightning's three bolts "within 30 feet of the first target"). The range stage takes as first any target that
  makes this so, since the order Foundry keeps targets in is its user's clicks, not the bolts'; the others' range checks
  are marked `band: "anchor"` with their distance from it. None: the range checks' own failures, else
  `TARGET_OUT_OF_RANGE` for the first target farther than `feet` from the first one. Its cover: each target's is the least
  from its user or from another target (a bolt leaping round a corner from the first), and the Action is refused only
  when every target has Total Cover from its user. Validation: `first-target`, a positive `feet`,
  `targeting.type: "multiple"`.
- **`toArea.<token id>.distance`** in a reaction's predicate context (wave E B14, reactions.md): the feet from each
  Token's space to the field holding the origin of the area the event's Action placed (`event.data.areaPoints` on
  `action.declared`, its first point; the nearest field meeting there when it is a grid corner). Absent for an Action
  with no area. A Robe of Eyes' Daylight "cast within 5 feet of the robe" is `{atMost: {path: "toArea.{self}.distance",
  value: 5}}`.

Converter reads: `aroundTargetFeet` ("the target and each creature within N feet of it", "each creature within N feet
of the target") turns a passive save or damage activity of a document that also has an attack into the anchored
`action.completed` Trigger, matched by its spell's tag (else its attack's definition id), its dice per level above a
`fromCast` `cast-level` choice: the level its Trigger's Item's spell was last cast at (castLevelChoices reads the
caster's `castLevels` record under that Item's spell, since the Action the authority builds names none), which a stat
block's cast narrows to its own level (an Ancient Silver Dragon's level 2 Ice Knife: 3d6); tagged `component:none`, as it
is part of a cast, not one of its own to counter. A burst only a hit sets off ("On a hit", "if the attack hits", without
"hit or miss") is not read, as its Trigger would burst on a miss too. `firstTargetWithin`
("within N feet of the first target") gives a multiple-target Action `targeting.within`.

Limits (first slice): a `targeting.within` target's cover is the least from any other target, not from the first alone
(the first is chosen only at the range stage); the other anchors the gap analysis names (a trigger's source, the damaged
set, a summon, a teleport's departure point, a random creature) and the consumers still measuring from their own
creature (`targetChoice`, `uses.target: "pick"`, area origins, `teleport`) are not built; granted movement
(framework 2) will read the anchor words for teleport landings. A Robe of Eyes answers its own wearer's Daylight through a
second Trigger matched `sourceTokenId: "{self}"` with the same `toArea` predicate (a creature reacts to its own Action
only through that binding).

## Acting from another creature's space (2026-12-29)

An Action with `actsFrom` (helpers/acting-origin.mjs) is used from the space of a creature its user has a bond with:

    actsFrom: {bond: "summon" | "companion" | "marked", status?: "<id>", within?: <feet>, eligible?: <predicate>,
               sight?: "own", orSelf?: true}

- **`bond`**: a creature its user summoned, one it controls, or one with `status` (a condition, or an effect's status or
  mark) from it. A marker or a duplicate is a Token too: an Action summons it. `within` is the most feet between the
  user and that creature; `eligible` is a predicate as `targeting.eligible`. With `orSelf` its own space may be chosen.
- **Offered by a feature** instead: the configuration effect `{type: "act-from", actsFrom: {...}}` on a choice's option, or
  in a cast option (`anyAction` for more than spells), which is offered while such a creature stands there.
- **Measured from there**: range, reach and long range, cover, walls, where an area starts, which way a push goes, enemies
  beside a ranged attacker, high ground and water. Sight is the user's own senses from that space, or from its own space
  with `sight: "own"`. While it is aimed the user's canvas also shows what is seen from there (`lookFrom`), whether that
  Token has sight or not. An Emanation leaves out the creature it starts from, not the user.
- **Still the user's**: every number, cost and once-a-turn limit, its Concentration, hostility, and "within 5 feet of you"
  for whoever reacts to it. The other creature pays nothing.
- **Opportunity Attacks from there too** (the owner, 2026-12-30): while an Action it can use, or a free choice on one, lets a
  creature attack or cast from such a space, its Opportunity Attack is also offered when a foe leaves its reach measured
  there (`opportunityOrigins`, foundry-v14-reaction-provider). One Reaction pays for either. A choice with a cost pays for one
  use and gives none. A reaction's own prompt leaves the `act-from` options out (`whereOffered`): what is offered already says
  where it is made from. The step's relations and `toSource` have one more entry, `<token>@<origin>`; the reaction names the
  space (`payload.actFrom`) and is judged again when it is made; if that creature is gone by then it fails unpaid, and its chooser
  is told (reactions.md). No other reaction is measured from there. A creature whose
  own Item replaces its Opportunity Attack gets none there, unless that Item reacts `asOpportunity`.
- **Authority**: the intent names the creature (`actFrom: {tokenId}`). The active GM's client finds it again among those the
  Action allows: on the same Scene and plane, alive, bonded, within the distance, and not hidden from the player who asks.
  Otherwise nothing is spent (`WILDPATH.REFUSAL.NoOrigin`).
- **Refused by the validator** where there is nothing to measure or it moves with its user: targets `self` or `none`, its
  user's own teleport, `summon`, `swap`, `moveArea`, and an Emanation that lasts.

Limits: an Action the authority runs by itself (a Trigger's, an area's) ignores `actsFrom`; an Action used by another
(`uses`) does not inherit it; the odds before a click measure from the first such creature, and with `orSelf` or a cast
option from the user; a click on an enemy never picks such an attack; `requires` with `eligibleTargetInRange` still looks around the user.
