# Concentration Resolver

`module/resolvers/concentration-resolver.mjs` plans the Concentration saves damage calls for and judges their
results. It is pure: it does not roll dice and does not mutate Actors or ActiveEffects.

## Current Flow

```text
adjusted damage result
+ supplied concentration state
-> concentration check request
-> its roll (digital or physical), or kept outright
-> maintained / broken decision
-> concentration.broken lifecycle event on failure
```

## What It Does Now

`planConcentrationChecks({damageResolution, durabilityResolution, concentrationStates, policy})`:

- uses final damage taken after resistance, reduction, and absorption (`DamageDurabilityResolver`'s adjusted results)
- asks one check per damage result of 1 or more on a creature that has a state, looked up by its refs
- computes the DC as `max(10, floor(damageTaken / 2))`, at most `policy.maximumDC`
- returns `{checkRequests}` without rolling or mutating documents

`resolveConcentrationCheckResults({checkRequests, results})`:

- matches each result (`{requestId, total, natural, maintained?, lost?}`) to its check by request id
- compares its total with the check's DC through `SaveResolver`; `maintained` keeps the concentration whatever it rolled
- `lost` ends it without a roll: the stage gives it to a creature the damage drops to 0 Hit Points (after what keeps it up,
  Relentless Endurance or a ward), so nobody is asked for a save that could not help
- returns `{decisions, breakEvents}`: a check without a rolled total gets no decision, never a guess

## Live Action integration

The action pipeline's `action.concentration` stage (after effects, before payment) uses this resolver
on every damaging Action:

- `planConcentrationChecks()` runs over the stage's adjusted damage. The DC is `max(10, floor(damage/2))`
  and the save is WildPath's Fortitude. The ruleset's policy (`WILDPATH.CONCENTRATION`) caps it at 30 (2024);
  2014 worlds (`WILDPATH.CONCENTRATION_2014`) have no cap.
- Each check is a save rolled by the damaged creature's controller, one request after another
  (`concentration:1`, …). The DC stays on the authority; the roller sees a plain save. The roll adds the
  creature's Fortitude save bonus: its Fortitude modifier plus Modifiers on `save.fortitude`, `save` and
  `concentration`. The runtime puts this in the concentration state as `saveBonus`, and the Modifiers' dice
  as `saveDice`, rolled with the d20 as a save's bonus dice are (`bonusDiceRequest`). So a bonus or penalty on
  Concentration saves alone is a Modifier on `concentration` (2026-12-06; Bladesong's Intelligence modifier,
  Synaptic Static's 1d4 off; the converter reads dnd5e's `system.attributes.concentration.bonuses.save`), and
  Bless's and Bane's d4 now count on it too. Its Advantage and Disadvantage were already a RollMode on
  `concentration` (Eldritch Mind, War Caster).
- **Offers (2026-12-06).** A failed check gets the offers any save gets: the creature's Heroic Inspiration, its
  effects' added dice (Bardic Inspiration), its own test offers on `save`, and its allies' and foes' (`range`,
  `side`). The runtime builds each concentrating creature's (`concentrationOffer`) and passes it keyed by its
  source ref (`concentration.offersBySource`). The stage asks it through the save stage's `inspirationReroll`, after
  the d20 and before the roll is recorded, so a resumed stage records it once. A reroll or an added die is
  judged on the new roll; `succeed` keeps the concentration outright (`maintained`). Each check's payment is kept
  with its roll (`concentration.rolled[<check>].payment`) and committed with the stage's effects. One payer
  spends a pool, Reaction or added die once in the Action: what it already paid on its save, attack or a
  cancelled mode (the Action's payment plans) is not offered again, as the offers share one snapshot. The runtime
  builds them with the save targets' own chain (`saveOffers`). A test offer's predicate sees `save.ability` "fortitude" and
  `save.concentration: true`, and no Action's tags, so only an offer whose predicate allows it is offered (Tasha's
  Mind Sharpener: `{equals: {path: "save.concentration", value: true}}`; Ring of Evasion's Agility save is not).
  - A reaction's child (an Opportunity Attack's damage) asks the same offers (2026-12-30).
  - shortcut: Portent and roll-mode offers (Restore Balance) are not asked on a Concentration save. Upgrade when the
    stage takes them as the save stage does.
- `resolveConcentrationCheckResults()` turns a failed check into `concentration.broken`.
- `planEffectLifecycle()` ends every dependent effect in the same transaction as the damage.

Concentration is derived, not stored: the Foundry runtime scans the Scene's Token Actors and the world's
Actors for effects whose `flags.wildpath.conditionEffect.concentration.sourceRef` names a targeted
creature (`token:<id>` or uuid). It passes the states and dependents, and registers the holders for the
commit. `sustainsEffect` (effect-sources.mjs) is the one test for it, shared with `sustainedEffects`:
- the `sourceRef` names the creature, one of its Tokens or one of its Items;
- or, once the Token it names is gone (new Tokens for the party on the next Scene), the effect is a marker
  (`CONCENTRATION_MARKERS`) on the creature itself, or its concentration `originRef` (the casting Item) is the creature's.
  While that Token stands, a copy of its creature that carries the same marker sustains nothing.
- Each end is planned on the creature that holds the effect, not on the target its cast wrote on it, whose Actor every
  unlinked copy shares (`normalizeConditionLifecycleEntry`): two such plans had no one creature to commit on.
- An unlinked creature's Items' uuids go with its Token, so its Token deleted ends all it sustains
  (`endWithDeletedToken`; action-definitions.md "Ending with a deleted Token").

The commit ends what the check finds by its `sourceRef` and can plan as a condition. The rest (the markers of areas,
summons and unautomated spells, a form from Polymorph) ends right after the Action or reaction completes:
`endFailedConcentration` runs `endSustained` for each creature whose check broke (2026-12-27; it replaced the areas adapter's
`afterResolution`). An effect already being deleted is skipped, as the same blow may leave the creature Unconscious.

Live: a 100-damage hit (DC 50) broke a caster's concentration, and the Stun it sustained on a
third creature ended in the same commit (`wildpath.representative-actions`).

## One concentration at a time (2026-10-19)

2024: casting another spell that requires concentration ends the one you have.
- **What starts one** (`startsConcentration`): an Action with a concentration effect, a lasting concentration
  area, a concentration summon, or `concentration` (a spell sustaining nothing automated: a marker on its caster,
  action-definitions.md).
  - A converted follow-up of the same spell (`metadata.followUp`, an activity spending no slot: Move Mark, Curse
    New Creature, or one its text gives a later turn: Detect Thoughts' Probe Deeper, requiring the cast's concentration marker) continues its concentration instead,
    and is offered only while the cast's marker is on its caster (content-packs.md, "A later use needs its spell running").
  - **At the level it was cast (2026-10-21).** A follow-up whose dice scale (Flame Blade's attack, Acid Arrow's
    lingering acid, Heat Metal's reheat, Searing Smite's later saves) has a `cast-level` choice marked `fromCast`. The
    prompt never asks it: the authority answers it from its caster's record (`flags.wildpath.castLevels.<spell>`,
    written when the spell is cast with a slot: `recordCastLevel`), else the spell's own level (`castLevelChoices`).
    Live: Flame Blade cast with a 3rd-level slot, then its attack, unasked, rolled 3d6 + 1d6.
- **When it ends the old one.**
  - When such an Action is declared, the authority notes what its creature sustains (`sustainedEffects`):
    - its spells' effects on any creature (their concentration `sourceRef` names the casting Item);
    - its areas' and summons' markers (they name its Token).
  - Once the Action completes, exactly those end (`endEarlierConcentration`, the first `afterCompleted` step), so
    what the new Action leaves stays. An Action that fails or is cancelled ends nothing.
  - Ending a marker removes its Region or dismisses its summons.
- **Incapacitated** uses the same scan. It now also finds spell effects, whose source is the casting Item; it
  used to match only the creature's own refs.
- Casting the same spell again is a new concentration: the old effect ends, as in 2024.
  - **Except what the new cast refreshed (2026-11-14).** Applied again to a creature that has it, a condition or
    custom effect is refreshed in place under the same id (Telekinesis recast on the creature it holds: its
    Restrained and its caster's marker). The effects stage stamps every concentration effect with the resolutions that
    applied it (`metadata.resolutionIds`, as `endsWhen` effects already were), and `endEarlierConcentration` skips one
    stamped with the completing Action's id. The refreshed effect's concentration `sourceRef` still names its caster,
    so dropping the new concentration ends it. Recast on another creature, the old one's effect still ends.
- The Builder sets `metadata.followUp` with "It goes on with a spell already cast" (2026-12-30), so a homebrew follow-up
  keeps its own spell's concentration.

Live (two browsers, 14.369): QA Caster's Hunter's Mark was on the Bandit Captain. Casting Hex on QA Saver
("Hexed Wisdom") removed the mark from the Captain, and the Saver kept the Hex.

## Several concentrations (2026-12-29)

A creature keeps one concentration plus the sum of its `concentration.max` Modifiers (`concentrationLimit`), never fewer
than one. With a limit of one everything above holds unchanged and nothing below is stored.
- **What belongs to one cast.** With a higher limit, what a cast starts is stamped with it: `concentration.cast` on each
  effect and marker, `concentrationCast` on a lasting area's flag, both optional (`<time it was cast>:<spell>`). `concentrationGroups` groups what a creature sustains by it. Without a stamp (from before the
  rule), all of it is one group.
- **One too many** asks which kept spell ends, as a choice on the Action (`ends-concentration`), and only that one ends
  when the Action completes. A kept spell cast again is one more like any other; its follow-ups go on with the newest.
- **Hurt:** one concentration save for each kept spell, named in the prompt and on the card. A failed one ends its own
  cast's effects, areas and summons. Incapacitated or dead ends all of them.
- **The action bar** shows a chip for each, with its own End.
- shortcuts: a reaction's concentration neither ends an earlier one nor is stamped; losing the rule ends nothing at once,
  the next concentration trims to the new limit.
- **Cast without needing concentration:** an always-on `castOption` whose `set-duration` has `concentration: false`
  (classes-and-spellcasting.md, "Cast options") starts none, so it ends none.

## What It Does Not Do Yet

ConcentrationResolver does not:

- discover live Foundry damage events
- discover concentration state from live Actor documents
- roll digital dice
- prompt for physical dice
- decide advantage/disadvantage or bonuses
- emit chat output

The action pipeline's stage and the Foundry runtime do these (above). This module only plans required checks from
already-adjusted damage and turns their results into decisions and break events.
