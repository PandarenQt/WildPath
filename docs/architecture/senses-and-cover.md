# Senses and cover

## Senses (2026-10-20)

A creature's senses are **Darkvision**, **Blindsight**, **Tremorsense**, **Truesight**, **Devil's Sight** and **See
Invisibility** (the spell: it perceives the Invisible, and nothing else; 2026-10-21), each with a range in feet.
They come from its grants: `GrantSense {sense, range}` RuleElements on its species, features, gear and effects. The
prepared data keeps the best range of each (`system.senses`, `helpers/senses.mts` `bestSenses`); nothing is stored.

The Homebrew Builder's rule rows have "A sense" (a sense and its range) for writing one by hand.

**Token vision.** Senses drive the Token's vision (maintainer decision, 2026-10-20), as in dnd5e
(`adapters/foundry-v14-senses.mts`, called by `WildPathTokenDocument#_prepareDetectionModes`):

| Sense | Effect on the Token |
| --- | --- |
| Darkvision, Truesight, Devil's Sight | sight range is the best of the three, vision mode `darkvision` (none: range 0, `basic`) |
| Truesight, Devil's Sight | the vision source has the highest priority, so magical Darkness neither blinds nor walls it off |
| Truesight | adds the `seeAll` detection mode within its range |
| Tremorsense | adds `feelTremor` |
| See Invisibility | adds Foundry's `seeInvisibility` detection mode within its range |
| Blindsight | adds `blindsight`, a WildPath detection mode |
| Ethereal Sight, See Invisibility, Truesight | a creature on the Ethereal Plane is drawn for it within their range (below) |
| Sight through fog, or through its own areas | nothing: an area's fog is not drawn into Token vision |
| Blind beyond (a limit) | caps the sight range, Foundry's `lightPerception`, `seeAll` and `seeInvisibility` at its range |

- **Blindsight's mode.** It is type OTHER, so Blinded and Invisible don't stop it. Walls block it; darkness doesn't.
- **What stays the GM's.** Whether a Token has sight at all is still set on the Token; a new character's starts with it
  on (`WildPathActor#_preCreate`), any other creature's off. Its range and mode are the senses'.
- **Updates.** When a creature's senses change, its Token is prepared again and its vision source redrawn
  (`_onRelatedUpdate`).
- **Blinded fix.** Foundry's vision now honours WildPath's Blinded condition: `CONFIG.specialStatusEffects.BLIND` is
  `blinded`; it used to read Foundry's own `blind` id and ignored WildPath's.

**The rules.** An attack's context carries `attack.seesTarget` and `attack.seenByTarget` (`attackSight`,
`adapters/foundry-v14-senses.mts`), from `perceives` and the light each stands in:
- A Blinded creature perceives only by Blindsight within range, or by Tremorsense a creature on the ground.
- An Invisible creature is perceived by Truesight, Blindsight or Tremorsense within range.
- Blinded's and Invisible's Advantage and Disadvantage apply only while the other creature does not perceive them.

**Another plane (2026-12-29, Q173 (a)).** A condition's `plane` may say which senses see into it from elsewhere: Ethereal's
`seenBy: ["etherealSight", "seeInvisibility", "truesight"]` (config.mjs). A creature on another plane without one of them
in range does not see it (`hiddenByPlane`, read by `attackSight`, so by every "a creature you can see"), and its Token is
not drawn for that player (`WildPathToken#isVisible`, `planeHidesToken`), with Token vision or without. The GM and its
owners always see it. A creature on that plane sees out as before. A homebrew plane without `seenBy` hides no one.
shortcut: how far an Ethereal creature sees out (60 feet) is not measured. The turn order leaves it out for a user whose creatures can't see it (`WildPathCombatant#visible`); both orders are drawn again when an actor, effect, Item or Token changes.

**"A creature you can see" (2026-11-20).** `tokenSees(scene, viewer, seen)` (`adapters/foundry-v14-senses.mts`) is the
one directional sight check between two Tokens: the viewer perceives the other in its light (`attackSight().seesTarget`)
and no wall blocking sight gives it Total Cover from the viewer (`coverBetween` with the sight collision). A Token sees
itself; with `lit` the seen creature sheds its own light as it acts, so plain darkness doesn't hide it. It is read by
`relationsToSource().sees` (reaction predicates' `toSource`, test offers, Portent) and `targeting.eligible`'s
`seesSource`, `seesLitSource` and `seenBySource` (`ineligibleTarget`, targeting.md: declared targets, areas, lasting
areas' and automatic triggers' creatures, and a reaction pick's `eligible`: a redirect's, a `retarget`'s or a
`targetChoice`'s, judged from the reactor). A pick without such a predicate (`redirectTokens`) leaves out hidden Tokens
only. With `space` (2026-11-21), it asks whether the viewer sees the space the other stands in, its Invisible aside:
a search for the hidden (Q91 (a) default).

**Light (2026-10-20).** `lightAt(token)` (`adapters/foundry-v14-sunlight.mts`) is `light`, `dark` or
`magicalDarkness`:
- **Viewed Scene:** Foundry's own darkness and light sources decide (`testInsideDarkness`, `testInsideLight`, with
  walls, elevation and global illumination). Any darkness source counts as magical Darkness.
- **Elsewhere:** a negative light's radius is magical Darkness; global illumination or a light's radius is light; the
  rest is dark.
- A Scene without Token vision is all light.

`obscured` (`helpers/senses.mts`) applies the 2024 rules:
- Darkness hides a creature from one without Darkvision, Devil's Sight or Truesight reaching it.
- Magical Darkness hides it from one without Devil's Sight or Truesight, and a creature inside magical Darkness sees
  nothing beyond it without them.
- A Heavily Obscured lasting area (2026-10-31) hides a creature in it from every sight, Truesight included, and one in it
  sees nothing out ("Blinded while trying to see something in it"). `attackSight` reads it as `heavilyObscured` when the
  Token stands in an area whose `flags.wildpath.area.persistence.obscures` is `heavily` (`areaObscurityAt`,
  `adapters/foundry-v14-persistent-areas.mts`), before its light. An area that obscures `lightly` (2026-11-21) hides no
  one (`areaObscurityAt` gives the strongest degree of the areas a Token is in).
- Blindsight, and Tremorsense on a creature on the ground, ignore light and fog.
- Fog sight (2026-12-29): `fogSight` sees through every Heavily Obscured area within its range, into it and out of it, and
  `ownAreaSight` through the areas its creature made (`sourceActorRef`: "you can see through the fog you create"). The light
  under the fog still counts: in the dark it needs Darkvision. Neither sees through a wall that hides (a curtain) or past
  `blindBeyond`. A creature may still take the Hide action in fog; an enemy with this sense finds it by searching.

**Heavily Obscured areas (conversion).** A spell whose text says its area "is ... Heavily Obscured" gets
`obscures: "heavily"` on its lasting area: Cloudkill, Incendiary Cloud and Sleet Storm beside their repeats (not Storm of
Vengeance, whose area is obscured only from turn 5: areas have no stages); Fog Cloud and Stinking Cloud's cloud as an area of their own, Fog Cloud 20 feet wider per slot level above 1 (Stinking Cloud's
save at the start of a turn stays by hand, noted).
An item's or creature's utility area whose text says so too (2026-10-31): an Eversmoking Bottle's 60-foot Emanation,
its size a step its user picks (dnd5e's `@scaling`: up to 120 feet), and an Octopus's Ink Cloud; with no duration of its
own, the one its text names ("for 1 minute", "after 10 minutes"). The rest of their text (the bottle closing, the
octopus swimming off) is by hand, noted.
A spell whose area "is ... Lightly Obscured" gets `obscures: "lightly"` (2026-11-21, Q118 (c) default): Web and Insect
Plague, and the items and creatures that cast them; "heavily" wins when a text says both.

**How obscured a place is (2026-11-21, Q59).** `obscurityAt(token)` (`adapters/foundry-v14-senses.mts`) gives
`"heavily"` in a Heavily Obscured area or in darkness (magical or not), `"lightly"` in a Lightly Obscured area, in Dim
Light (`lightAt` light but not `inBrightLight`) or where the GM ticks "Lightly obscured" on a Region or the Scene
(`environment.lightlyObscured`, fog or foliage, Bright Light or not), else null; a Scene without Token vision is all
Bright Light (Q60). `coverFromFoes(token)` gives the least cover from any creature hostile to it, from each the better
of the cover condition it holds (`heldCover`, `adapters/foundry-v14-cover.mts`, which `actionCover` reads too) and
`coverBetween` (`tokensHostile`; dead and GM-hidden foes left out). Only an Action's `requires` reads them, as `obscured`
and `coverFromFoes` (`placeContext`, action-definitions.md): Nature's Mantle and 2024 Hide.

shortcut: what is behind fog (both creatures outside it, the fog between) stays seen, as with magical Darkness; Foundry's
own vision is not blocked by the area, and Lightly Obscured changes no sight, since sight-based Perception checks aren't
automated. A strong wind disperses it when its area reaches the fog (`persistence.endsWhenReached`, areas.md)

Every creature has two unseen rules (`UNSEEN`, `documents/actor.mjs`): Disadvantage attacking a target that only light
hides (`attack.targetHidden`), Advantage attacking one that only light keeps from seeing it (`attack.attackerHidden`).
Blinded and Invisible keep their own, so an Invisible creature in Darkness is one source, not two.

Live (two browsers, 14.369), Dagger from QA Caster in torchlight at the Bandit Captain:
- **Captain in a darkness light, 15 ft radius, covering both:** with Darkvision it rolled 1d20 (neither sees the
  other, so they cancel); with Devil's Sight 2d20kh (only the Captain is blind).
- **Darkness only on the Captain:** the same, because a creature inside magical Darkness can't see out.
- Darkness gave no Total Cover.
- **From outside it** (2026-12-31): Foundry's sight test also stops at a darkness source's edge, so an attack into, out of
  or across magical Darkness was refused as Total Cover. `sceneCollision` leaves those edges out (`edgeTypes.source`).
- **Senses that notice only some creatures** (2026-12-29): `GrantSense {sense, range, of: <predicate>}` gives Blindsight,
  Tremorsense, Truesight, See Invisibility or Ethereal Sight (`LIMITED_SENSES`) of the creatures `of` holds for alone: `{equals: {path:
  "actor.system.details.type", value: "undead"}}`, `{equals: {path: "damaged", value: true}}` (missing any Hit Points),
  `{bloodied: true}`, `conditions`, `fromSource.<status>` (one it has from the sensing creature). Refused beside `add` or
  `extend`. Kept apart in `system.limitedSenses`; `senses.mts` judges it on each creature (`senseRange`), for `perceives`,
  `obscured`, `piercesIllusion` and the planes. On the canvas each has a detection mode of its own
  (`registerLimitedSenses`: `blindsightOf`, `feelTremorOf`, `seeAllOf`, `seeInvisibilityOf`). shortcut: one that is sight stays blinded
  inside magical Darkness on the canvas, though the rules let it see. While such a creature, or an `Unseen` one, is on a
  Scene, any creature's change there draws who sees whom again (`sightJudged`).
- **Unseen by some creatures** (2026-12-29): `Unseen {by: <predicate>}` on a creature: whoever `by` holds for (the same
  facts, of the one that looks; `fromSource.<status>`: one it has from this creature) can't see it, as if it were Invisible
  toward them alone, in any light: attacks both ways, `tokenSees`, and its Token for a player whose every viewer is such a
  creature. Truesight, See Invisibility, Blindsight and Tremorsense still find it. To hide from one named creature, an
  Action gives that creature an effect (a status of any name) and its user `Unseen {by: {equals: {path:
  "fromSource.<status>", value: true}}}`. shortcut: an Opportunity Attack asks `perceives` alone, so it is still offered, as in the dark.
- **Blind beyond a radius** (2026-12-06): a creature with a `blindBeyond` limit (`GrantSense {sense: "blindBeyond",
  range}`, a construct that perceives only by its Blindsight) sees nothing beyond `range` feet in any light, so a
  creature past it is unseen (`attack.targetHidden`, `attack.attackerHidden`, `tokenSees` false) unless its Blindsight
  or Tremorsense reaches it (Truesight does not). Of two limits the tighter applies. Its Token's sight range, light
  perception, Truesight and See Invisibility are capped at `range`. Being unseen there is
  not the Blinded condition: Mirror Image and other rules naming Blinded do not read it.

**Conversion.**
- **Creatures:** `senses.ranges`.
- **Species:** `senses`, as rules on the species Item.
- **Effect changes:** `system.attributes.senses.<sense>` (Darkvision, Devil's Sight, Feral Senses, Witch Sight, True
  Seeing, Boon of Truesight, Stonecunning, Goggles of Night, a Robe of Eyes) become `GrantSense`.
- **Blind beyond a radius** (2026-12-06): special senses saying only "blind beyond this radius" (`blindBeyondRange`)
  become `GrantSense {sense: "blindBeyond", range}` at the creature's Blindsight range.
- **By hand:** a creature's other free-text special senses are noted.
- **Devil's Sight** (2026-10-20) is its own sense (`devilsSight`), converted from its effect's Darkvision 120.

**Seeing through Darkness** (`registerDarknessSight`, a Token subclass). Foundry blinds a vision source inside a
darkness source of equal or higher priority (`PointVisionSource`), and a polygon skips darkness edges below its own
priority. Tokens are priority 0, so Darkness blinds them; a Token with Devil's Sight or Truesight gets the highest
priority. Live (two browsers, 14.369): with a darkness light on the Bandit Captain, Player1's QA Caster with
Darkvision 60 could not see it (`testVisibility` false); with Devil's Sight 120 it could.

Live (two browsers, 14.369):
- **Dwarf species:** QA Caster had Darkvision 120, and its Token sight 120 in `darkvision` mode.
- **Boon of Truesight:** it added `seeAll` 60; removing both restored range 0 and `basic`.
- **Invisible target:** QA Caster's Dagger at an Invisible Bandit Captain rolled 2d20kl; with Truesight 60 ft it rolled
  1d20.

## Cover (2026-10-20)

Cover is worked out automatically for every Action (maintainer decision, 2026-10-20), on the authority
(`adapters/foundry-v14-cover.mts` `coverBetween`, the runtime's `actionCover`). It uses the DMG's grid method:
1. From each corner of the attacker's spaces (or from an area's point of origin: a radial area's first point; a cone,
   line or emanation starts at the caster), lines run to the corners of each space the target occupies. Corners are
   inset a pixel, so a line along a wall's end or a grid edge doesn't count. On a gridless Scene the box a Token fills is
   its one space.
2. The attacker takes the corner and target space that see best, and a wall blocking sight cuts some share of those
   lines (the target's Scene's walls, on its Level: see "Walls on any Scene" below):

   | Lines blocked | Cover |
   | --- | --- |
   | none | none |
   | up to half | Half: +2 to AC and Agility (Dexterity) saves |
   | more than half | Three-Quarters: +5 |
   | all | Total |

3. If no wall gives cover, a creature whose space a line crosses gives Half: never the attacker, the target, or the
   Token an origin belongs to (`origin.tokenId`, when an origin names one), nor a dead one (`deadCreature`, a body on the
   ground, not in the way of a move either), nor one on another plane than the target's
   (`planeOf`, an Ethereal creature: rule-elements.md "Planes"), nor one above or below the line where it crosses (`crosses`,
   2026-12-31: upstairs, downstairs, flying overhead). The line is there as tall as the bodies at its two ends, so on one
   ground size changes nothing.
4. Cover its attacker's rules ignore (2026-10-31): `cover.ignored` Modifiers, read with the Action's tags, of 1 make Half
   Cover none, of 2 Three-Quarters Cover too; its tags include the attack's type and statistic. The Wand of the War
   Mage's enchantment gives 1 on spell attacks; Sharpshooter 2 on ranged weapon attacks; Spell Sniper 2 on spell attacks.
   An Action Item's own `cover.ignored` Modifier counts for that Action alone (2026-11-20; the statistic is read with
   its Item, as a +1 sword's attack bonus is): Sacred Flame's 2, so its target gains nothing from Half or Three-Quarters
   Cover on that save, in the save bonus, the odds and the card's cover chip alike. Total Cover still applies (it can't
   be targeted). The converter writes it for a save whose text says "no benefit from Half Cover or Three-Quarters Cover
   for this save" (or 2014's "from cover for this saving throw"); the Oathbow's, against its sworn enemy only, stays by
   hand. A copy already on a creature takes the rule from its compendium copy (migration 5's feature shapes, revision
   4). Shortcut: an attack moved with its roll (Cloud Rune) judges the new creature's cover with the attack's tags
   only, not its Item's own rules.

### Walls on any Scene

`adapters/foundry-v14-walls.mts` (2026-10-21) tests a line against a Scene's walls whether or not the canvas shows it.
On the rendered Scene Foundry's polygon backends decide (`testCollision`). On any other Scene, the Scene's wall
documents do, as Foundry reads them: a wall stops the senses it blocks (`move`, `sight`, `light`); an open door stops
nothing; a one-way wall stops a line only from one side; Limited walls stop sight and light only two at once. Cover,
fear's line of sight, reactions' "can see", forced movement, summon placement and sunlight all use it. Live: on a
Scene with every kind of wall, 600 random lines gave the same answer as Foundry's own test. Shortcut: off the rendered
Scene a Proximity or Distance wall blocks at any distance.

A line is tested against the walls of one Level (2026-12-27): the call's own `level` (cover: the target's), else that of
the Token given to `sceneCollision(scene, {token})`. A forced step, a landing and a step out give the moved Token, a
push's "seen" its source, a summon's placement its summoner, a release beside its giver the giver. Without one,
Foundry's test falls back to the Level being viewed.

### Floors (B9, 2026-12-28)

`foundrySightCollision`, the line test every caller gives `coverBetween`, also asks for floors (`foundryFloorCollision`):
`Scene#testSurfaceCollision` with type `sight`, a Region's Define Surface behavior that restricts sight. It works on any
Scene, viewed or not.
- **Heights.** A Token's lines start and end at half its height above its elevation (`depth`), as Foundry's own vision
  does, so a creature at a balcony's edge is seen from below over the edge, and one farther back is not. Two ends of the
  same height never meet a floor. The click-to-attack walk gives its imagined position the Token's own height and Level.
- **Levels.** A floor counts when it is on the Level of either end: a floor Region may be on one Level only. Another Level
  alone is no cover, so an open balcony is not shielded. The area candidates are therefore not filtered by Level either
  (`resolveAreaTargetCandidates`'s Level test doesn't read V14's string `level`; repairing it would shield a balcony).
- **An area's point** (`areaPointHeight`, areas.md "Elevation") gives cover's origin its height, and the caster its Level.
- What follows from it: attacks and instant areas, "can see" (`tokenSees`), fear's line of sight, Hide's cover from foes.
- A lasting area's or aura's own trigger has no cover (Q37), but a floor between stops it (Q168, `floorBetween`).
- Not covered: walls are still read on the target's Level only; the placement preview marks creatures behind a floor, as it does those behind a wall.

How each degree is applied:
- **Attacks:** cover raises that target's AC against the attack (2024), in the authority's numbers and the odds alike:
  the runtime sends it per target (`attack.defenseBonusByTarget`, by Token) and the attack stage makes it a
  `defense-bonus` override, added to that target's defense only. The roll's total stays the one the card shows, so the
  GM's Heroic Inspiration question reads "23 hit AC 17", not "21 hit AC 15" (live 9, 2026-11-20; before, cover was
  taken off the roll).
- **Agility saves:** cover adds to the saver's bonus.
- **Total cover:** a creature behind it can't be targeted directly (the Action is refused, and nothing is paid). An
  area leaves it out.
- **A lasting area's or aura's own trigger (Q37, 2026-11-16):** no cover at all. A placed, carried or attached area's
  trigger (entering it, moving or a turn in it) and an Emanation trigger on a turn event (a Fear Aura on another's turn
  start, a creature's own aura as its turn ends) pass `noCover` beside the intent (`runAuthorityAction`, never from a
  client), and `actionCover` returns none: no wall or creature between gives a bonus or leaves a creature out. Only a
  creature's own Total Cover status (a swallowed creature's `coverTotal`) still keeps it out (Q103 default). A death
  burst (`creature.died`), the swallowed and the held keep cover from their creature, as instant areas do (Q103 default),
  and so does a turn trigger that picks one creature around it (`targetChoice: {from: "around"}`, the Faithful Hound's bite).
- **An anchored burst (2026-11-29):** a Trigger's Emanation centred on its event's first target (`around.anchor`, Ice
  Knife's shard) judges cover from that creature's corners (`runAuthorityAction`'s `coverFrom`, `actionCover`'s
  `coverSource`), its caster's too; that creature has none against itself (targeting.md "Anchors").
- **Targets measured from the first (2026-11-29):** a `targeting.within` Action's target (Chain Lightning's leaping
  bolts) takes the least cover from its user or from any other target, and is refused only when every target has Total
  Cover from its user (targeting.md "Anchors").
- **Card:** a target's cover is shown on the card ("Half cover") only where it changed a roll: an attack against it, or
  its Agility save (2026-11-16; before, a Wisdom save or damage alone showed it too). The runtime records it in the
  resolution's `context.cover` only then.
- The degrees never stack: one degree, the best the attacker can find. A corner past every wall and creature is no cover:
  of two foes side by side, the one diagonal to the attacker has none from the other (2026-12-29; before, creatures were
  read from the first corner no wall cut).

Square and hex grids both work: the spaces and their corners are Foundry's (`getOccupiedGridSpaceOffsets`,
`grid.getVertices`).

Live (two browsers, 14.369):
- **Creature in the way:** with QA Ally between them, QA Caster's Fire Bolt at the Bandit Captain checked 15 (17 less
  2) against AC 15, and the card read "Half cover".
- **Wall:** with a sight wall across the whole line, the Fire Bolt was refused ("That creature is behind Total
  Cover").
