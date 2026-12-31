# ActionDefinition

`ActionDefinition` is Wild Path's canonical persisted mechanical representation of an Action.

```text
Item / Feature / Spell
-> ActionDefinition
-> ActionConfiguration / per-use inputs
-> ResolvedActionPreview
-> ActionResolver / ResolutionPipeline
```

The definition describes what an action can do. It must not store what happened during one use.

## Ownership

The Action domain owns:

- stable action identity
- source/provenance
- semantic activation
- declared costs
- origin policy
- range, targeting, and area requirements
- attack/save/check declarations
- damage, healing, and effect application components
- duration metadata
- future configuration hooks
- action-scoped RuleElements
- resolution policies

Owning resolver domains still interpret their parts. `ActionDefinition` does not calculate attack
bonuses, place templates, roll saves, apply damage, heal Actors, create ActiveEffects, spend
resources, open reactions, or mutate Foundry documents.

## Persisted vs Runtime Data

Persisted definitions may contain:

- canonical distances such as `5 ft`, `30 ft`, `60/120 ft`, `touch`, `self`, or `sight`
- semantic target requirements and predicates
- area shape/size/placement semantics
- attack/save/check declarations
- damage and healing `ValueExpression` components
- effect references or typed condition application definitions
- semantic durations
- configuration placeholders
- RuleElements

Persisted definitions must not contain:

- selected current targets
- current roll results
- current save outcomes
- resolved grid footprints
- chosen upcast level for this use
- current reaction answers
- temporary resolver stage/state
- live Foundry Documents, Tokens, canvas coordinates, DOM state, or executable functions

Runtime adapters merge volatile data into the definition before planning. Examples include selected
targets, already-resolved physical target candidates, attack roll totals, save roll totals, damage
roll totals, target Actor system snapshots, selected payment option, and authority data.

## Schema

Action Items now persist `system.definition` with this composed shape:

```text
ActionDefinition
|- identity/source/origin
|- activation
|- costs
|- controllerCosts   (a companion's Action: what its commanding controller also pays, companions.md)
|- byController?     (its controller's to take though it costs nothing: a spectral pack's Move, companions.md)
|- range?
|- targeting?
|- area?
|- attack?
|- save?
|- check?          (the acting creature's own ability check, against a DC or in a contest, below)
|- damage[]
|- healing[]
|- effects[]
|- duration?
|- configuration[]
|- killsAtZero?     (true or {types}: its damage kills a creature it leaves at 0 outright; dying-and-death.md)
|- stableAtZero?    (true: a creature its damage drops to 0 is Stable there, not dying; dying-and-death.md)
|- deathSaves?      ({failures?, successes?: {add} or {set}, on?}: its dying targets' death saves; dying-and-death.md)
|- transform? / summon? / push? / fall? / opens? / moveArea? / teleport? / swap / stabilize   (applied when the Action completes; push, fall, opens, moveArea, swap: areas.md;
|                                       summon.match {attacks, saves, modifier} and summon.area: companions.md)
|- swapInitiative? (true: "Trading Initiative")
|- rest?            ("shortRest" | "longRest": "Giving a rest's benefits")
|- storeSpell? / held? / spellDcBonus?   (a spell cast into gear, a spell so held, its storer's fixed DC bonus: "Spells gear holds")
|- actsFrom?        ({bond, status?, within?, eligible?, sight?, orSelf?}: used from another creature's space; targeting.md)
|- targetPools[]   (what it gives back to or takes from its targets' pools, below; restores[] refills its user's)
|- ruleElements[]
|- policies
|- metadata
```

The Foundry DataModel stores component arrays as plain objects and delegates semantic validation to
`module/helpers/action-definitions.mjs`. This keeps the Foundry schema stable while the pure domain
contract evolves.

## Custom effects (2026-10-14)

An effect entry is either a condition (`{type: "condition", conditionId}`) or a **custom effect**: a buff or
debuff with its own rules.

```js
{type: "effect", id: "blessed", name: "Blessed", slug?: "blessed", img?,
 ruleElements: [{type: "Modifier", data: {domains: ["attack"], value: 2}}],
 duration?: {value: 10, units: "rounds", expiry: "turnStart"}, saveOutcomePolicy?, concentration?}
```

- **A duration by expression (2026-11-29).** A custom effect's or a condition entry's `duration.value` may be a
  ValueExpression instead of a number: Quivering Palm's `{type: "class-level", class: "monk"}` days, a slot-scaled
  `{type: "context", path: "castLevel"}`, a Potion of Diminution's `{type: "dice", number: 1, faces: 4}` hours. The
  pipeline's effects stage works it out as the effect lands on a creature (effectDurations, resolveActionEffects'
  `durationOf`, as an amount is; one landing on nobody, every target having saved or been missed, is never worked out
  nor rolled), read with its user (`actorSystem`) and the level it was cast at (castLevelOf); a lone dice expression is
  its user's RollRequest, rolled once for the effect (`request:<resolution>:duration:<effect id>`, kept in `input.drawn`
  as an amount's dice so a resumed stage never rolls it again). The committed effect carries the number. One that can't
  be read or is not above 0, a rolled total too, fails the Action (`EFFECT_DURATION_UNREADABLE`) instead of lasting
  forever. shortcut: dice beside other terms are not read, and Extended
  Spell's `scale-duration` leaves an expression duration as it is; upgrade when content needs either. A lasting area's
  duration may be one too (areas.md).
- **Committing it.** It goes through the same plan and commit as a condition, carrying its own definition. It
  becomes an ordinary effect (`type: "effect"`) with its rules and the status `slug`. Without a slug the status is
  `<definition id>:<effect id>`.
  - A predicate can test it: `{hasCondition: "raging"}` for 2024 Rage.
  - Applying the same effect again refreshes it instead of stacking: its duration and its `time.elapsed` Triggers'
    intervals count from then.
  - Its definition is stored in `flags.wildpath.conditionEffect.definition`.
  - **Content keys (2026-11-21).** A key saying what the effect does that its readers find on that stored definition
    while it lasts sits at the top level of the effect entry and is on one list, `CUSTOM_EFFECT_CONTENT_KEYS`
    (action-definitions.mjs), which the condition definition copies as written: `amount` (a drain, below),
    `drawsAtTurnStart` (below), `grantedActions` (below), `magicWeapon` (action-configuration.md) and `storedCast` (below). Applied again with another value of one
    (Magic Weapon on another weapon), the effect is replaced like another choice, not refreshed with the old value.
    Before this list the condition definition dropped `drawsAtTurnStart` and `magicWeapon`, so neither a committed Magic
    Weapon nor a committed Confusion worked; only hand-made flags did. An effect committed before the fix lacks them
    until applied again, which replaces it. The top-level lifecycle keys `endsWhen` and `restsLeft` keep their own
    lines; a new lifecycle key (where its creature returns, who controls it) goes in the entry's `metadata` instead,
    beside `metadata.endsWhen: "leavesArea"`, and is not on this list.
  - **A stored cast (2026-11-21, wave D A11).** `storedCast: {action, level}` is a content key: the spell its creature
    holds while the effect lasts, to be cast later at that level. `action` is an Action Item id of the effect's giver
    (the Action's user, whose spells a `spells` choice lists, recorded as the effect's `sourceRef`), so the spell is
    cast as that creature, with its DC and bonuses; for Contingency, a self effect, giver and holder are one creature.
    `level` is a whole number from 0 (a cantrip) to 9. Either may be written as a choice's `{{token}}`, which
    `bindChoice` replaces (the Item id a `spells` choice picked, a slot choice's casting level as a number). Validation
    refuses any other shape. Contingency writes `{action: "{{stored-spell}}", level: "{{stored-slot}}"}` (the converter's
    `storedSpellDefinition`, from its wording) on its self effect with `duration: {value: 10, units: "days"}`, `stack: "separate"` and `replacesEarlier: true`: each casting
    is a new copy with its own record and a fresh clock, and once it lands `endReplacedEffects` ends the caster's
    earlier copy as a real ending (its `effect.ended` Triggers run); a cast that gives no new copy ends nothing.
    Without `separate`, the commit resolver matches the earlier copy itself: another stored spell or level (a content
    key's other value) replaces it silently, deleted as not ended so its `effect.ended` Triggers never run, and the
    same spell at the same level refreshes it in place with the old clock. Other uses of the record by data alone: a
    homebrew "held spell" boon given to an ally; the release below serves only those cast at their holder. Gear that
    holds spells for its bearer to cast (Ring of Spell Storing) uses "Spells gear holds" below instead.
  - **Actions an effect gives (2026-11-28, wave E B34).** `grantedActions` is a content key: a list of Action Item
    data, the same entries a Spell Scroll carries in `flags.wildpath.grantedActions` (`{name, type?: "action", img?,
    system: {definition, ruleElements?, description?}}`). While the effect lasts on a creature, that creature (its
    holder, not its giver) has each as an Action Item of its own, used from its action bar like any other:
    ```json
    {"type": "effect", "id": "breath", "name": "Dragon's Breath", "concentration": true,
     "grantedActions": [{"name": "Dragon's Breath (Exhale)", "system": {"definition": {"...": "an ActionDefinition"}}}]}
    ```
    - Validation checks only the shape at definition time (a list; each entry a non-empty `name`, `type` "action" or
      left out, `system.definition` an object, `system.ruleElements` a valid rule list), since a definition may still
      hold its cast's `{{choice}}` tokens (`{{damage-type-1}}` as a damage type, `{{spell-slot}}` as a table key),
      which `bindChoice` fills deep inside `effects` (a lone token by its raw value, so a slot stays a number). Each
      bound definition is checked whole as it becomes an Item.
    - `effectGrantedItems(effect)` (effect-sources.mjs) makes the Item data from the committed effect: an `_id` made
      now, with `{item}` anywhere in the entry replaced by it (its own pool: a cost `{capability: "<pool>.{item}"}`
      beside a `GrantResource` of that id); its definition through `effectActionDefinition` (a `save.dc` with
      `fromSource: true` is a number already, the DC of the cast with its caster's `dc.spell` bonus, frozen as the effect
      lands (`withSourceDC`, a rule's Trigger's too; a Spell Scroll writes its own DC there); one no Action froze, an Item
      binding's, is worked out now from the giver its `sourceRef` names; `"{{level}}"` the effect's level; the
      same helper the reactions an effect carries use, rule-elements.md); `requires` gaining
      `{hasCondition: <the effect's own status>}` (combined with its own under `all`), so a disabled or suppressed
      effect (an Antimagic Field) greys it and a copy on another creature is refused; `system.active: true`; and
      `flags.wildpath.grantedByEffect: <effect id>` (reserved: `RESERVED_SPELL_FLAGS`). An entry whose bound definition
      is not a valid Action, or whose giver's DC has no giver to read, is left out and named to the creating user
      (`WILDPATH.NOTICE.GrantedActionRefused`).
    - `WildPathActiveEffect#_onCreate`, on the creating client only, creates them (`keepId`, through
      `createEffectGrantedItems`) on its Actor, or on its Item's holder for an Item binding; `_onDelete`, on the
      deleting client, deletes that creature's Items flagged with its id, as `WildPathItem#_onDelete` takes an Item's
      `grantedBy` Actions. A custom effect on an Item gives
      none (an Item's own Actions are its `grantedActions`/`grants`), but an Item binding's
      `flags.wildpath.enchantment.grantedActions` go to the Item's holder and follow the Item (2026-12-05,
      inventory.md "What a binding carries besides rules"). Another value (a recast with another damage
      type) replaces the effect, its new Actions made before the old ones go.
    - `grantedByEffect` is kept apart from `grantedBy`, which about twenty readers take as an Item id.
    - A creature imported or duplicated with the effect does not run the effect's `_onCreate` (V14 calls it only for
      documents created on their own), but its granted Items come with it, flagged with the same effect id, which
      survives the copy; deleting the effect then still takes them.
    - Reactions stay on Triggers: an effect's reaction is a Trigger with an inline `data.action` (rule-elements.md,
      *Reactions an effect carries*); `grantedActions` is for Actions used from the bar.
    - The DC and `"{{level}}"` are fixed as the effect lands (a stacking effect's later level does not rebuild its
      Actions, unlike a reaction it carries, read anew each time); a giver gone is named by its own lang key
      (`WILDPATH.NOTICE.GrantedActionNoGiver`). Uses running out do not end the effect (its Action is greyed once its
      cost can't be paid). The SRD writes it since wave E C12 (content-packs.md, "Actions an effect gives"): Dragon's
      Breath's exhale on the creature it touches, and Goodberry's "Goodberry (Eat)" with its own pool of ten
      (`goodberry.{item}`) on a `stack: "separate"` self effect, one batch per casting. Other uses
      by data alone: a potion whose effect gives its drinker a breath for an hour (Potion of Fire Breath), a boon
      granting a one-use Action with its own `boon.{item}` pool, a banner's Emanation giving each ally a Bonus Action
      heal.
  - **The GM's release (2026-11-21, wave D A12).** An enabled effect with a bound record, but a readied spell (`storedCastOf`, in the
    automation dispatcher: a `{{token}}` its casting never bound reads as none) shows a GM-only **Release** command on
    its row of the actor sheet, its title naming the stored spell and level. Deciding that the circumstance arose stays
    the GM's (Q18.8: no event list). The press runs `releaseStored(effect)` on the dispatcher, routed like `report`: on
    the active GM directly, from another GM's client through the user query `wildpath.releaseStored {effectUuid}`
    (multiplayer-authority.md). The active GM then:
    - runs the stored spell through `useActions` as its giver's Action Item (`actionItemOf` matches an Item id as well
      as a definition id), at the effect's creature (with no targets, its giver itself: Contingency's "only on you"),
      on behalf of the giver's first active player, else the GM; a spell no longer there, an area spell or a holder off
      the giver's scene is refused with `WILDPATH.NOTICE.ReleaseFailed` (useActions' per-use `notice`);
    - casts it free at the stored level: `castLevel` passes the definition through `atCastLevel` (spellcasting.mts),
      whose slot choice offers only the free option at that level (`metadata.freeCastLevel`), keeping
      `levelByResourceId` (the spell's own level) and its scaling `effects`; `costs` are emptied as for any used
      Action, so no slot, Action or Reaction is spent, even after the Reaction was used, and no turn's slot spell is
      recorded. As an authority Action it passes Forbid, prepared, requires and equip checks: it was cast already;
    - asks first Release or Not now (`confirm`: a required `release` option choice whose `decline` makes the Action do
      nothing, Q133 default), its Release option naming the spell and level (`WILDPATH.STORED.ReleaseAt`, "Release Cure
      Wounds at level 2"; a cantrip only by name, `WILDPATH.STORED.Release`; `storedReleaseLabel`, which the GM sheet's
      Release button tooltip says too), then the spell's own remaining choices
      (the free slot reads "Free, at level 2", `WILDPATH.PROMPT.FreeAtLevel`, for any free option whose cast level is 1
      or more, in the prompt and the action bar's slot tooltip); Not now posts no chat card;
    - runs it under its Item's `flags.wildpath.source`, so `recordCastLevel` records its level for its follow-ups
      (Flaming Sphere stored at 4th), as for any used Action; a declined Action (`configurationDeclined`, read from its
      configuration's trace) cast nothing and records nothing, so Not now leaves an active copy's level alone;
    - once it has completed and was not declined, deletes the effect, an ending (its `effect.ended` Triggers run). Not
      now, a failure, a cancel or a refused release keep it, to release again. A press while its release runs (an
      in-flight set by effect uuid, cleared in a `finally`) does nothing.
    - refuses an effect a `Suppress` rule of its creature silences (`sourceSuppressed`: a Contingency inside an
      Antimagic Field, its spell's tags stamped on it), whose sheet row shows no Release then: the release passes Forbid
      and Unaffected spares a creature's own Actions on itself, so nothing else would stop it. It waits, kept, until
      its creature leaves the field (the plan's "wasted and ended" would need Unaffected on its own Actions).
    Limits: the stored spell's own choices are asked at release, with hindsight (shortcut: upgrade by storing a
    configuration beside the Item id); a stored spell whose targeting is `self` given to another creature still lands
    on its giver; it is always aimed at its holder and refuses an area spell, so a stored spell whose user picks its
    targets when it is cast (a Ring of Spell Storing's wearer) is not served yet (shortcut: upgrade by leaving the
    targets to the user, as an ordinary use does); a material component leaving the caster is the GM's to end by hand.
    Other uses: a DM's boon holding a spell cast at its holder (a stored healing spell).
- **Duration.** It is V14's own `{value, units, expiry}` (units and expiry events from V14 `CONST`). It starts on
  the source's combatant, so "until the start of your next turn" is the caster's turn, even for a reaction.
  - When it runs out, V14's registry deletes it on the active GM (WildPath sets `CONFIG.ActiveEffect.expiryAction`
    to `"delete"`), as it does any effect whose duration ends; its deletion runs its `effect.ended` Triggers.
  - The active GM also registers unlinked Tokens' effects for expiry after a reload. V14 itself misses them until
    a Token's delta materializes.
  - Concentration still ends it. WildPath's own turn-based expiry leaves it alone.
- **A table each turn (2026-10-23).** `drawsAtTurnStart: <RollTable UUID>`: as its creature's turn starts, the
  automation dispatcher draws that table and posts the result as its creature's (homebrew, and until 2026-12-27 2024 Confusion's "Behavior for the
  Turn"; the converter reads the table its spell embeds). Live (14.369), from a flag carrying the key, not a committed
  Confusion (whose effect lacked it until the content keys above): Confused QA Fighter's turn start posted "8: ... one
  melee attack against a random creature within reach". What the result says is the table's to follow.
  **Rolled and enforced (2026-12-27).** An effect whose creature should obey its rows carries a `turn.started` (or `turn.ended`)
  Trigger instead, whose Action on itself rolls a formula draw (`draw: {formula, choiceId}`, below) and keeps one effect row per
  result: a `ResourceCap` for what the row denies, `{value: 0, units: "turns", expiry: "turnEnd"}`, and `endsWhen` the spell's own
  status ends. Confusion's rows are named by their text, so the chat card says it; Blink's 4-6 keeps Ethereal until its
  caster's next turn. Never both on one effect: they would roll two results.
- **Lasting some Long Rests (2026-10-23).** `restsLeft: N` ends it after its creature's Nth Long Rest; each one counts
  down `flags.wildpath.restsLeft` (`WildPathActor#rest`). The converter gives Raise Dead's four "Resurrection Sickness
  (Day N)" effects (−1 each to D20 Tests) N, so the −4 eases by 1 a rest. Live (14.369): two of them on QA Fighter read
  −2, then −1, then 0. (2026-11-13) The count now reaches an effect an Action applies: the custom effect's condition
  definition carries `restsLeft`, which it used to drop. A Long Rest ends such effects before it refills health, so a
  maximum one lowered (a drain, below) is full again and health refills to it. **Held (gap-analysis F5a, 2026-11-29).**
  An effect row's `metadata.holdsRests: [<domain>, ...]` holds those domains' countdowns while it lasts (enabled): a
  Long Rest leaves alone any `restsLeft` effect whose rules (its definition's `ruleElements`, `data.domains`) touch
  one of them, and the first Long Rest after the holder ends counts them down again. A Mummy's curse holds
  `resources.health.max` ("its Hit Point maximum doesn't return to normal when finishing a Long Rest"), so a Wraith's
  drain on the same creature waits too. Validation wants a non-empty list of strings.
- **Levels an effect owes (2026-12-29).** A row that gives levels of a leveled condition may name the effect that owes them:
  `{type: "condition", conditionId: "exhaustion", levels: 1, metadata: {owedTo: "dust-curse"}}`, the slug of a custom effect
  (or a condition's id) on the same creature. The levels really gained are kept on the condition's effect,
  `flags.wildpath.owedLevels: [{to, levels}]` (`module/helpers/owed-levels.mjs`). A Long Rest does not lower the condition
  while every level left is owed to an effect still there, and when that effect ends the active GM takes its levels off.
  shortcut: a level something else cures counts as none of the owed ones.
  The Builder's Slug field on a custom effect is the name "Held by the effect" asks for (2026-12-30).
- **More statuses (2026-11-21).** A custom effect's `statuses: [<status id>...]` (not built-in conditions) are on it
  beside its own status while it lasts, so a predicate's `hasCondition` sees them. Applied again with other statuses,
  as with other rules, it replaces the old copy. A choice adds them with `add-to-effect` (action-configuration.md):
  Rage of the Wilds' `rage-eagle` on Rage's `raging`.
- **Used again, it ends (2026-12-24).** `toggle: true` on a custom effect, or a condition (2026-12-31: Ethereal Jaunt, "or vice
  versa"), its Action's user gets (a `self` target, or
  `appliesTo: "source"`; validation refuses it elsewhere, and on an Action with an attack, a save, damage or its own
  `concentration`, which ending the effect would replace or leave behind: the effect's row takes `concentration`): while the user bears that effect from itself, the Action is
  read as another one (`withToggledOff`, in `actionDefinitionFromItem`) that only ends it, with every other effect the
  same use gave (`ends: {statuses, fromSource: true}`). It costs the Action, Bonus Action or other economy part of its
  costs, never a pool, and asks none of its choices. The action bar, the prompts, the authority and the pipeline all
  read the Action there, so they agree. It is no cast (`metadata.followUp`); its `requires` and tags still apply. On an
  Action Item only: a Trigger's inline Action gives the effect again. shortcut: a lasting area, summon or transformation
  the same Action made stays.
- **One copy per giver (2026-11-21).** A custom effect with `replacesEarlier: true` replaces its giver's earlier copies.
  When an Action that gives it (a reaction's too: afterChildCompleted) completes and gave a new copy to at least one creature, the runtime's afterCompleted
  (`endReplacedEffects`) ends every other enabled copy that the Action's user gave, on any creature in the world: its
  Actors and each Scene's Token Actors. A copy is the same status: the effect's `slug`, or else its Action's and effect's
  ids. So effects with one slug on several Actions are one thing to replace (the talisman). The new copy is known by its
  `metadata.resolutionIds` (`landedEffects` stamps them for this key). A copy refreshed in place on the same creature
  is therefore the new one. A use that gave none (its target saved) ends nothing, and another giver's copies are never
  touched: given to a creature holding another giver's copy, it is a second copy beside that one, not that one taken over
  (the commit refreshes in place only its own giver's). The giver is read from the effect (`givenEffects`). Blessing of the Trickster ("or they use this feature again", Q64) and the talisman's Give Talisman (Q34) use
  it. Other plausible uses: a single mark or curse moved to a new target, a bonded ward, one ally at a time. The 2024
  Oathbow's sworn enemy is not one: it refuses a new oath while the old enemy lives rather than replacing it.
- **Control while it lasts (2026-11-21, Q18.6).** `metadata.control: true` makes its creature its giver's companion
  until the effect ends (companions.md, "Control by an effect"): Pipes of the Sewers' Swayed.
- **Where its creature returns (2026-11-21, wave D, S1).** `metadata.returns: "source"` on a row giving a status that
  removes its creature from the scene (Trapped) brings it back, when the effect ends, beside the creature that gave it
  rather than where it was (rule-elements.md, "Trapped"). Like `control`, it is a lifecycle key, so it goes in the
  row's `metadata` on a condition or a custom effect.
- **An amount stamped as it lands (2026-11-13).** `amount: {damage: "all" | [<damage type>, ...]} | {formula: "3d6"}`
  (or `{temporaryHealth: true}`, 2026-11-28, below under the endings), with an optional `cap: <ValueExpression>`. Its rules read the number as `{type: "context", path: "amount"}`. As the
  effects stage applies it to each creature, it works the number out and writes it into the applied effect's rules as a
  constant, keeping it as `amount.value` in the stored definition (`stampEffectAmount`). The result is ordinary rules
  that homebrew could also write by hand.
  - `damage`: the damage this Action dealt that creature, counting only the listed types. Its Temporary Hit Points
    count as damage taken, as `damage.applied` counts them (Q23).
  - `formula`: dice the Action's user rolls for that creature, through the draw part's RollRequest (`rollForTargets`).
    Physical dice work, the prompt names the creature, and the total is kept in `input.drawn` under
    `amount:<effect id>:<token>`, so a resumed stage never rolls it again. Only a creature the effect reaches is
    rolled for.
  - `cap`: at most this, read on that creature as it is now. Harm: `resource-max` of `health` less 1, so the maximum
    stays at 1 or more. A cap that can't be read fails the Action, rather than applying an uncapped amount.
  - `expression` (`amount: {expression: <ValueExpression>}`, 2026-12-28): a number worked out on the Action's user as the
    Action is prepared (`withUserAmount`), the same for every creature, and written into the effect's rules at once, so the
    effect's own Triggers never read its bearer's modifier: Heroism's Temporary Hit Points at the start of each of its
    creature's turns are its caster's spellcasting modifier. Below 0 it is 0, and the effect still lands. No `cap` (write a
    `min`). One that can't be read fails the Action.
  - An amount of 0 or less gives no effect (except a `temporaryHealth` one), as `whenDamaged` skips a creature that took no damage. Without a way to
    work the number out (the plain action resolver) it fails with `AMOUNT_UNAVAILABLE` and never applies an unread
    rule.
  - With `stack: "separate"` each application is a new effect, and any of its rule ids already on the creature (an
    earlier copy, or another Action's drain using the same id) gets the next free `:N`, so all drains add up.
    A Hit Point drain is `{type: "Modifier", data: {domains: ["resources.health.max"], valueExpression: {type:
    "multiply", terms: [{type: "context", path: "amount"}, -1]}}}` with `restsLeft: 1`. An `AbilityScore` add reads the
    same number.
  - The converter writes it from a document's text: "Hit Point maximum decreases by an amount equal to the [Type]
    damage taken" (Wraith, Specter, Wight, Vampire, Vampire Spawn, Succubus, Clay Golem, Harm), "decreases by 14
    (4d6)" on a save, and a curse's "decreases by 10 (3d6) every 24 hours" (Mummy, Mummy Lord: a `time.elapsed`
    Trigger beside the curse whose self Action applies a rolled drain, `restsLeft: 1`, the curse holding
    `resources.health.max` as its "doesn't return to normal when finishing a Long Rest" says; without that wording
    a curse's drains have no `restsLeft`, noted). Each drain applies on the
    outcome its sentence follows. A drain whose outcome or ending sits elsewhere in its text stays by hand with a note
    (a 2014 "must succeed on ... or", "Subsequent Failures", "until removed by greater restoration"). The Otyugh's,
    a save at each Long Rest while Poisoned, is a `rest.completed` Trigger beside that condition (wave E C6a;
    content-packs.md); the Death Dog's, a save repeated every 24 hours while Poisoned, is the same companion on a
    `time.elapsed` Trigger, its drains held through Long Rests while Poisoned (gap F3); a new Bite failure while
    Poisoned drains as well, by a gated row ("Gated on its creature" below), and starts the Poisoned and its 24 hours
    anew (the owner, 2026-12-06).
    Its "and the vampire regains Hit Points equal to that amount" is a healing entry on its user by the same damage
    (`appliesTo: "source"`, `amount: {damage}`, the drain's outcome: "Healing for its user" under Component Model); a
    drain by dice keeps that by hand. The converter also reads a user's own share ("you regain Hit Points equal to half
    the amount of Necrotic damage dealt": Vampiric Touch, the Rod of Lordly Might's Drain Life) from its activity's
    own paragraph, and folds a passive heal activity into its rolled Action when the text says who gets it (a Will-o'-Wisp,
    Land's Aid, a Celestial Spirit's Radiant Mace).
    A converted drain carries `metadata.tags: ["hit-point-drain"]`, which Greater Restoration ends.
  - **Hit Points with the maximum: `raisesHealth: true` (2026-12-28).** On an effect raising `resources.health.max`, its
    creature also gains as many Hit Points as its flat Modifiers raise it by (a stamped `amount` included): Aid, Heroes'
    Feast. The gain is planned after the effect, and each plan is redone on the creature as it then is, so one at full Hit
    Points gains it whole. It is no healing
    (`metadata.notHealing`): nothing that stops healing stops it, and it wakes a creature at 0. A creature already under the same
    effect gains only what the new one raises beyond it. The converter reads "Hit Point maximum
    and current Hit Points increase by" and "Hit Point maximum also increases by 2d10, and it gains the same number of Hit
    Points" (`raisedHealth`), in place of a heal beside the effect, which stopped at the old maximum.
  - shortcut: stored health above a lowered maximum stays stored. Derived data clamps it, and the next damage or
    healing writes from the clamped value, so only a drain the GM deletes by hand before then gives health back.
    Upgrade by storing the clamp with the effect.
- **Only on a creature already so (2026-12-06).** An effect row's `predicate` (a condition, custom effect or item row)
  is judged on each creature it reaches as that creature was before this Action: its target context as targeting judged it
  (tags, disposition, size) with `{actor, actorSystem, conditions}` (its statuses) laid over, read from the runtime's target Actors in the effects stage, before anything this Action does is
  committed. So `predicate: {hasCondition: "poisoned"}` lands only on a creature already Poisoned, never on one this
  same Action poisons. A creature failing it is skipped (`effectEntrySkip`), and a `formula` amount is not rolled for
  it. A predicate with no creature to read (the plain action resolver, or a target missing from the Actors) fails the
  effects with `EFFECT_PREDICATE_UNREADABLE` rather than guess. A row on its user (`appliesTo: "source"`) reads its
  user: the runtime adds it to the target Actors when such a row has a predicate. The Death Dog's Bite: its save's Hit
  Point drain gated on Poisoned is "Subsequent Failures" (restSaveEffects in the converter, on any save its creature
  repeats every so often while it has the condition). shortcut: `hasCondition`
  reads any copy of a condition, so a creature Poisoned by something else is drained on its first failed Bite too.
- **A part for none of its targets is not rolled (2026-12-30).** A damage part whose `predicate` leaves out every target (Power Word
  Kill's dice on one it kills) is 0 and unrolled (`onlyForSomebody`), so nobody rolls or types dice that go to nobody.
- **By how many attacks hit (2026-12-29).** A row's or a damage part's `predicate` also reads, of an Action with attacks
  (`attackCounts`), `hitsOnTarget` and `missesOnTarget`: how many of them hit and missed that creature (a row on its user:
  all of them). "If at least two hit the same creature" is `{atLeast: {path: "hitsOnTarget", value: 2}}`, "if all hit it" is
  `{equals: {path: "missesOnTarget", value: 0}}`. An effect lands once; a damage part is dealt with every hit, so it adds
  `{equals: {path: "hitNumber", value: 1}}` (which of the hits on that creature this one is) to be dealt once. The same two
  counts for its first target are in `action.completed` (`event.data.hitsOnTarget`, `event.data.missesOnTarget`).
- **On its user (2026-10-31).** `appliesTo: "source"` puts the effect on the creature using the Action, whatever it
  targets and whatever their rolls, unless the row has a `saveOutcomePolicy` (2026-12-25): then it lands once some
  creature's save matches it, and never without a save (`conditionEffectTargetsForRequest`). Resurrection's Taxing Cast gives its caster
  "Spell Taxed": `restsLeft: 1`, Disadvantage on D20 Tests, and a `Forbid` on spells (rule-elements.md). With no
  source it fails rather than pick someone.
- **Only on a creature its damage drops (2026-12-06, leftover effect-row-gates).**
  `whenDropped: true` (a condition or custom effect row) plans the effect with a mutation plan's `whenDropped:
  {targets: [its creature], down: true}` (action-resolver.md). It commits only while the Action's damage, as committed,
  drops that creature from above 0 to 0 and leaves it there: not by massive damage, and not when a rescue keeps it up.
  One that no longer holds writes nothing and leaves the card's effects (`committedEffects`). A Phase Spider's Bite and
  a Vampire Familiar's Umbral Dagger have it on their Poisoned and Paralyzed, beside `stableAtZero` (dying-and-death.md).
  The converter reads "If this damage reduces the target to 0 Hit Points, the target becomes Stable" (`droppedStable`).
  Validation refuses a value other than `true`, and an item row with it. A row on its user (`appliesTo: "source"`)
  refuses `whenDropped`: its Action never drops its user.
  `whenHealed: true` (2026-12-06, any effect row) lands only on a creature its Action's healing reached, a healing plan
  of its own (`healedTargetsOf`): with divided healing, a creature given a share, as `whenDamaged` is a creature its
  damage reached. A feature's reward planned beside it (Blessed Healer's `onHeal`, Life Bond, `onReduce`) is not the
  Action's healing, so a caster or steed given no share keeps its condition. Mass Heal's "Creatures healed by this spell also have the Blinded, Deafened, and Poisoned conditions
  removed" is its three removal rows with it (the converter's `listedRemoval`, which also reads "also ends the X, Y, and
  Z conditions on"). Validation refuses a value other than `true`, and a row on its user.
- **Ending when attacked (2026-10-15).** `endsWhen: "attacked"` ends it once an attack against its creature has
  resolved, hit or miss, so it counts for that one attack ("the next attack roll against it has Advantage": Help,
  Guiding Bolt). The authority deletes it after the Action completes (`endEffectsWhenAttacked`).
  `"attackedBySource"` ends it only when the creature that applied it attacks its creature (Vex), `"attackedByOther"`
  when any other creature does (Sundering Blow), `"attacks"` when its own creature makes an attack roll (Sap), and
  `"saves"` once its creature makes a saving throw in an Action (Staggering Blow, 2026-10-19). An effect the same attack has just applied to a creature it hit
  stays (2026-10-15). `"hits"` (2026-10-21) ends it once its own creature's attack hits: an injury poison's coat, whose
  reaction (a Trigger carrying the poison's save) makes the creature hit take it. The converter makes a poison's "Use
  Poison" the Utilize action on a creature within 5 feet, or for an injury poison that coat on its user for 1 minute.
- **Saved against again (2026-11-12).** An effect row (a condition or a custom effect) may say `repeatSave:
  "turnEnd" | "turnStart"` and `repeatOnDamage: true`: its creature repeats the save that let it in, and a success ends
  it (rule-elements.md, Repeated saves). `repeatDamage: [<damage component>, ...]`, allowed only beside `repeatSave`,
  is what a failed repeat deals (Phantasmal Killer's Psychic damage again, Weird's 5d10). It is stored with the save
  (`metadata.repeatSave.damage`); a component that keeps its Action's id grows with the slot as the Action's own does.
  **Its own save (wave E B12, 2026-11-23).** The row's `metadata.repeatSave` may carry its own `ability` and `dc`, the
  `dc` a number (the Robe of Eyes' DC 11) or `{valueExpression}` (8 + proficiency + spellcasting modifier). An expression
  is worked out on the Action's user as its own save DC is and stored as a number, frozen as the effect lands, so the
  repeat never reads its giver again (Searing Smite's Seared, whose Action has no save; a homebrew Brand of Embers
  weapon's "Con save at the wielder's DC" each turn). Each row keeps what it has and takes what it leaves out from the
  Action's save (`landedEffects`, per row: before, an Action save overwrote every row's own ability and DC). Validation
  refuses another `dc`. A spell's expression DC gets its caster's `dc.spell` bonus (Innate Sorcery) as the spell's own
  save DC does, even with no save (the runtime's `effects.dcBonus`); a fixed own DC is not raised. Rows of one Action and
  source with different saves repeat as separate saves (`repeatSaveGroups` keys on the save too).
  **Only while (2026-12-28).** `metadata.repeatSave.when: <predicate>` repeats it only when that holds at that moment. It
  reads `sourceOutOfSight`: the effect's giver is behind walls or on another Scene (`effectSourceOutOfSight`,
  foundry-v14-fear.mts), `giverDistance` (the feet to the giver's nearest Token on its Scene; absent when unmeasured:
  Antipathy/Sympathy's "more than 120 feet away") and `damagedByGiver`. Fear is `{when: {equals: {path: "sourceOutOfSight", value: true}}}` beside `repeatSave: "turnEnd"`.
  **Counted (gap-analysis F5a, 2026-11-29).** `metadata.repeatSave` may also carry `successes: N` (that many
  successes end it; 1 when unsaid), `failures: N` (that many failures end it too) and `failed: [<effect row>, ...]`
  (only beside `failures`: what its creature gets as the last failure ends it, Prismatic Spray's Indigo Petrified).
  The successes and failures needn't be consecutive (rule-elements.md, Repeated saves). Validation wants whole numbers
  of at least 1 and validates `failed` as effect rows. A row that gives one of its own effects again (its `slug`) keeps
  that effect, its tally and save over unless a `failed` row repeats a save (2026-12-25). `failures` without `failed` keeps
  the effects and ends only the saves; `persists: true` beside `failed` is a save no outcome ends (2026-12-26).
- **Validation.** A custom effect needs a name, rules the engine knows, a slug that isn't a built-in condition,
  and V14 duration units. **Effects by reference (`type: "ref"`) are refused**: they used to validate and then be
  dropped when the Action ran.
- **Targeting.** A `self` Action targets its own creature and a `none` Action targets nobody, whatever the
  Player has targeted. The authority sets both.

Live (two browsers, 14.369):
- Player1's cleric blessed an ally: a "Blessed" effect, +2 to its attacks. It lasted one round and was deleted
  on the cleric's next turn, including after a GM reload.
- Player1's barbarian used Rage (a `self` custom effect with slug `raging`). Its feature's
  `{hasCondition: "raging"}` Modifier on `damage.melee` made the axe roll "1d12 + 2".

## Spells gear holds (2026-11-29, gap framework 1, F5f first slice)

Two Action keys let gear hold spells cast into it for whoever bears it to cast later, as an ordinary Action of its own,
with its targets and choices picked then (2024 Ring of Spell Storing, Ioun Stone of Reserve). A held spell is Item data in
the gear's own `flags.wildpath.grantedActions`, as a Spell Scroll's spell is, so it travels with the gear
(`WildPathItem`'s `addGrantedActions` makes it on whoever receives the gear) and goes with it when the gear is deleted.

- `storeSpell: {choiceId, capacity}` on an Action the gear brings (`grantedBy`): once it completes (runtime
  `storeHeldSpell`, on the authority), the spell its `choiceId` choice picked (a `spells` choice, `optionsFrom`), at the
  Action's casting level (its slot choice), joins the gear while the gear's held levels (`heldLevels`) with it are at most
  `capacity`; otherwise "the spell is expended without effect" (its slot is spent; the GM is told,
  `WILDPATH.NOTICE.HeldSpellFull`). It is appended to the gear's `grantedActions` and made as an Action Item of the
  creature, `grantedBy` the gear. `replaces: true` (2026-12-29: gear that holds the last spell put in it) takes out what it
  held first, so only the new spell counts against `capacity`; one too high for it leaves the old one.
- The entry (`heldSpellEntry`, spell-scrolls.mjs) is the spell cast free at the stored level (`atCastLevel`) with its
  storer's numbers (`withCasterNumbers`, worked out as it is stored: "the slot level, spell save DC, spell attack bonus,
  and spellcasting ability of the original caster"): every spellcasting-modifier or proficiency-bonus term (Cure Wounds'
  healing), its save DC (`save.dc: {value}`), its storer's `dc.spell` bonus (`spellDcBonus`, below), its spell attack
  bonus (`attack.fixedBonus`; not the Modifiers of any attack roll, `attack`, which its caster's roll takes from that
  creature), and a summon's matched numbers (`summon.match.attacks` and
  `.saves` as numbers, `summon.match.modifier`; companions.md). Its own casting time is still paid, and the spell's rules
  come with it (a reaction spell's Trigger: Shield cast from the ring), its components don't (`castFromItem`). It keeps the spell's `flags.wildpath.source`, so
  its cast level is recorded for the spell's follow-ups (Heat Metal's Reheat). Its id is `<spell id>:held:<random>`, so
  two copies of one spell are two entries, and it is named `<spell> (<gear>)`. `withCasterNumbers` is the reusable part:
  any spell cast later with another creature's numbers (a glyph's) can use it.
- `held: {level}` (0 to 9) marks it: its level counts against the capacity, and once it completes, not declined (runtime
  `releaseHeldSpell`, after an Action and after a reaction's child alike), its entry (matched by definition id) leaves the
  gear and its Action Item is deleted.
- `spellDcBonus` (a whole number) is a spell's bonus to its save DCs fixed in place of its creature's `dc.spell` (the
  runtime's `spellSaveDcBonus`), so a held spell's DC is its storer's with their Robe of the Archmagi, and its bearer's
  own bonus is not added.
  A magic item's stated DC ("save DC 15") is the item's: the converter puts `spellDcBonus: 0` on each spell Action of its cast,
  its later uses and its lasting area's Actions among them (`withoutDcBonus`, 2026-12-27). One at "your spell save DC" has none.
- The converter reads "can store up to N levels (worth) of spells", "cast a spell of level 1 through M into" and "you
  can cast any spell stored in" it (`heldSpellCapacity`) into a store Action costing an Action and a slot of 1 to M, with
  `storeSpell: {choiceId: "held-spell", capacity: N}`; the Ioun Stone's own entry, listing every kind by rarity, is not
  read.

Limits: storing spends an Action whatever the spell's casting time, and is a slot spent rather than the spell cast (no
Counterspell, components or "when you cast" Triggers; by hand); only the gear's bearer stores into it (another creature
touching it as it casts is by hand), and the spells gear holds when found are the GM's to add by hand; a class-level term
in a held spell, a summon's `bonuses` other than spellcasting-modifier and proficiency-bonus terms, and its `count` and
`limit` are read on whoever casts it. Not built yet (gap framework 1's other parts): a spell bound when an Item is made
(Enspelled Armor, Staff and Weapon), one chosen at use from a filter (Dark Shard Amulet), a blade's held spell
(Moonblade), a spell stored in a glyph and released by its trigger (Glyph of Warding's spell glyph), and swapping a
prepared spell for one an Item holds; Contingency keeps its `storedCast` and the GM's release.

## Long use (2026-12-24)

`attunement: "any" | "unattuned"` (2026-12-29, optional) lets an Action that gear needing attunement brings be used attuned or
not, or only before attunement; without it, only once attuned. The bar, the authority and the reaction provider read it
(`attunementLets`). The gear must be equipped either way.

`longUse: {value, units}` (`units`: `minutes`, `hours` or `days`; optional, none by default) is how long using the Action
takes. In a started combat the authority refuses it and the action bar greys it (`tooLongForCombat`,
`WILDPATH.REFUSAL.LongUse`), as a Ritual is not offered there. The sheet's row and the Builder's summary show the time.
An Action the authority runs itself (a Trigger's) is not checked. shortcut: the world clock does not move; the GM
advances it. The conversion writes it from an activation in minutes, hours or days (`withLongUses`: the SRD's since
2026-12-28, a module's before), and from an oil's "Applying the oil takes 10 minutes". These keep their note instead, and
are used in combat too: a cast an item or stat block pays with an Action; a spell's attack or damage Action beside a long
one with neither (the cast), which happens later; and a spell's follow-up with only its cast's own time (Instant Summons'
Recall Object, Control Weather's Change Conditions).

## Trading Initiative (2026-12-29)

`swapInitiative: true`, on an Action with one target, has its creature and the target it affected trade their Initiative
(`initiativeSwap`, foundry-v14-creature-tokens). It takes a made check, a hit or a failed save where the Action has one.
Refused before anything is spent unless both have Initiative in the same fight and, once it has begun, neither is on its
turn and both turns this round are still to come or both over: V14 keeps the turn with the creature on it, so any other
trade would give one of them two turns and the other none. The active GM judges it again and writes both in one update.
It sets no new roll, so nothing that answers a rolled Initiative runs. Who may be picked is `targeting` (`notHostile`,
`eligible`), and how often is a cost. Taking the Action back leaves the trade. JSON only, like `swap`.

## Giving a rest's benefits (2026-12-29)

`rest: "shortRest"` or `"longRest"`, on any Action (a Trigger's too), gives each creature it acts on (those that failed its
save or were hit, when it has one) what that rest gives back, when the Action completes, on the active GM (`grantRests`,
party-rest.mjs; `WildPathActor#rest` with `granted`): Hit Points and an effect's lowered Hit Point maximum (a Long Rest),
resources, pools and Hit Dice by their recovery. It is no rest taken: no hours pass, it is not the day's Long Rest, nothing
lasting until a rest ends, no Trigger on a rest runs, and Temporary Hit Points stay. In a fight it gives no turn's Action
back, and the pools its user paid with stay spent, so it never refills itself. It removes no Exhaustion: an Action that does
says so with a row of its own (`{type: "condition", conditionId: "exhaustion", levels: -1}`). A creature a `Forbid` on
`rest:longRest` or `rest` bars gets nothing, as one at 0 Hit Points does by the rules of a rest. The other way about, that
`Forbid` is how an effect makes a rest give nothing.

## Requires (2026-10-20)

`requires` is a predicate on its creature, seen as `{actorSystem, tags}`: what must hold for the Action to be used. The
authority refuses the intent otherwise ("can't be used now"), and the action bar greys it (`REQUIRES_NOT_MET`, reason
`WILDPATH.ACTIONBAR.Reason.Requires`). `metadata.requiresReason` (2026-12-27, optional) is a lang key both show in its
place (without one, the light where that is what fails, 2026-12-30: `requiresReason` in combat.mjs): Hide's place, "Only on its own turn" for Ready and Stand Up, Steady Aim's "Only before moving this turn". The
converter gives a Hide its reason only while Hide's own requirement is all it has (not a Shadow's Shadow Stealth), and the Action Builder drops it when the requirement changes. Steady Aim requires that it hasn't moved this turn:
`{equals: {path: "actorSystem.resources.movement.spent", value: 0}}`; outside combat that always holds (movement-paths.md).
It also sees its creature's statuses (2026-11-01, `hasCondition`, `requiresContext`): Expeditious Retreat's Bonus Action
Dash requires `{hasCondition: "expeditious-retreat"}`, the marker its cast puts on its caster. Telekinesis (2026-11-14)
composes the same parts for "when you cast the spell and as a Magic action on your later turns": its cast puts the
marker on its caster whatever the save (`appliesTo: "source"`, `slug: "telekinesis"`, concentration), and "Telekinesis
(Again)" is its cast as an Action of its own (`metadata.followUp`: no slot, no new concentration) that requires
`{hasCondition: "telekinesis"}` and, for "on your later turns" (Q38, 2026-11-20), that the marker was not begun this
combat turn: `{not: {equals: {path: "startedThisTurn.telekinesis", value: true}}}`. `startedThisTurn` (`requiresContext`)
holds `{<status>: true}` for each effect on the creature begun in the running turn (`flags.wildpath.begunTurn`, the turn's key,
noted as an effect is given: `WildPathActiveEffect#_preCreate`), so an Action Surge on the cast's turn
does not give a second use. Outside combat no turn exists and it is `{}`: the Again Action is usable right after the
cast (Q104's default). A cast copy (a Ring of Telekinesis, a Cloud Giant's Spellcasting) brings its Again Action with it.
A concentration spell that sustains nothing else and whose later use has no cost of its own (Control Weather's Change
Conditions, 2026-12-06) composes the same two parts: its cast puts the marker on its caster in place of bare
`concentration`, and the later use requires `{hasCondition: <spell identifier>}` (no `startedThisTurn`), so it is never a
free unlimited Action without the cast, and a creature's or item's cast copy carries it.

It also sees its Items' bindings (2026-11-21, `enchantments`): `{<key>: true}` for each item enchantment
(`flags.wildpath.enchantment.key`) on any of its Items that is not disabled and gives its benefits now (its Item
equipped, and attuned when it or the binding needs it: `itemEffectSuppressed`). `{equals: {path: "enchantments.<key>",
value: true}}` makes an Action usable only through a working binding of that key. The converter gives it to what a
weapon whose binding needs attunement carries (an Oathbow's Swear Oath) and a template's reaction (Sword of Wounding's
save), so they need the bound weapon equipped and attuned (Q43 (c)); a template's other Actions (Luck Blade's Wish,
Hammer of Thunderbolts' Hurl) are its binding's `grantedActions` instead, gated on that weapon's own binding
(`enchantedItems.<item id>.<key>`, inventory.md); a homebrew Action riding any
binding (a bonded weapon's special attack) can require it the same way. It also sees `form.distance` (2026-11-22, wave D
B18; `WildPathActor#formDistance`): the feet between the footprints of the Token a possession rides with and its body's
Token, both named by the transformation's `inPlace` record (`tokenUuid`, `formTokenUuid`: classes-and-spellcasting.md),
whichever of its Tokens shows the Action; null without that record, or with either Token gone or on another Scene, so an `atMost` fails then (shortcut: and an `atLeast` never fires). Magic Jar's Return from Host requires
`{not: {atLeast: {path: "form.distance", value: 101}}}` ("if the container is within 100 feet of you"; wave D MJ1), so an
unmeasured distance does not bar it; a homebrew puppet body's Actions can need their master near the same
way. Automatic Triggers see it too (rule-elements.md). A gear magic item's Actions need none: its own
gear gates them (`grantedBy`). A reaction's Action is offered only while its `requires` holds, read as the bar reads
it (wave F; before, only an `eachAction` reaction's was), so Sword of Wounding's save rider needs its working binding too.

It also sees its creature itself (`actor`), so a row of one kind of a stat block printed for several requires its
creature's variant: `{equals: {path: "actor.flags.wildpath.variant", value: "spider"}}` (2026-12-06, gap cluster p-variant;
companions.md "A stat block's kind").

It also sees `damaged` (2026-12-29): its creature is missing Hit Points; false is unhurt (`{equals: {path: "damaged",
value: false}}`), as a Trigger's and `targeting.eligible`'s own `damaged`. The Builder's "Hit Points" writes it.

It also sees `ownTurn` (2026-11-23, wave E E4; `requiresContext`): true while a started combat's running combatant is
its creature (by Actor uuid, so an unlinked Token's synthetic Actor on its own Token's turn), false on another's turn;
the combat is the creature's own (`fightOf`, combat-timeline.md), whichever one is viewed;
with the combat not started, or outside combat, it is true, any time being its turn (as for a Trigger's `ownTurn`, and as
`startedThisTurn` and movement leave outside combat unrestricted). It is worked out where `requires` is read, on the authority and the
action bar (redrawn as the turn moves on, the combat starts or ends: `updateCombat`, `deleteCombat`), never taken from
an intent, and is not stored. `{equals: {path: "ownTurn", value: true}}` makes an Action
usable only on its creature's turn: Phantasmal Force's Phantasm Damage ("on each of your turns", once a turn by its own
resource, at the creature its cast marked: converted in wave E C6a), or a homebrew "as a Bonus Action on your turn" follow-up of a lasting spell; `{not: ...}` makes one usable
only off it in combat. `controller.ownTurn` is the running-turn fact for a vehicle's or companion's `controller`, false
outside a started combat (Q33). A Trigger's own
`ownTurn` key (reactions.md) is separate and gates an offer, not `requires`, with the same meaning outside combat.

`movementTurn` (2026-12-27; helpers/combat.mjs) is the turn its movement belongs to: its own turn in its own started combat,
whichever combat is viewed, or its controller's when it has no Combatant there; true where movement isn't tracked. The common
Stand requires it; so may a homebrew Action that costs movement.

It also sees where its user's Token stands (2026-11-14): `inBrightLight`, `inSunlight` and `environment.<tag>`, the
keys a creature's own roll predicates already read (`sunlightContext`, `environmentContext`). The SRD Shadow's Shadow
Stealth ("While in Dim Light or Darkness") requires `{not: {equals: {path: "inBrightLight", value: true}}}`. The
authority reads them from the intent's source Token, only when the Action has a `requires`; the action bar from the shown
creature's Token (`actionBarContext`'s `place`), refreshed when that Token moves, when any Token's `light` changes on
the viewed Scene (its own torch or another's, found live 2026-11-14; ambient lights and the Scene already refreshed it),
and when a lit Token there is hidden, shown, created or deleted. shortcut: another lit Token's move does not refresh it,
since that Token's drawn light source still sits on the old square when `updateToken` fires. Both read the square a Token was
moved to (its document's `_source`, `standingPoint` in `foundry-v14-sunlight.mts`), never its animation: V14 writes each
movement frame onto the document's own `x` and `y`, so they still hold the old square when `updateToken` fires (found live
2026-11-14, the bar one move behind). Its own light (a carried torch) is measured by its radius, since Foundry's drawn
source still follows the animation. With no Token they are absent, so "not in
Bright Light" passes. A Scene without Token vision counts as Bright Light, as for Light Sensitivity (owner question Q60).

Beside them (2026-11-21, Q59; `placeContext`, `adapters/foundry-v14-senses.mts`, which both read):
- `obscured`: how obscured the place is (`obscurityAt`), the strongest source winning. `"heavily"` in a Heavily Obscured
  lasting area (Fog Cloud) or in darkness, magical or not; `"lightly"` in a Lightly Obscured lasting area (Web, Insect
  Plague), in Dim Light (light but not Bright Light), or where the GM ticks "Lightly obscured" on a Region or the Scene
  (`environment.lightlyObscured`: fog, foliage), Bright Light or not; absent otherwise. A Scene without Token vision is
  all Bright Light, so only an area or the tag obscures it there (Q60). Nature's Mantle requires
  `{oneOf: {path: "obscured", values: ["lightly", "heavily"]}}` (a Heavily Obscured place counts too: Q118 (a) default).
  Other uses: an Action of any "while you are in an area that is lightly/heavily obscured" feature, a homebrew "in fog" Action.
- `coverFromFoes`: the least cover the Token has from any creature hostile to it on the Scene (`coverFromFoes`: from
  each foe the better of the cover condition it holds, `heldCover`, and `coverBetween`, as that foe's attack counts it;
  `tokensHostile`; a dead or GM-hidden foe left out), absent with no foe. 2024 Hide reads it. Other uses: a "while you
  have cover" Action, a sniper's "unseen" Action.
- `cramped` (2026-12-28, `roomToGrow` in `foundry-v14-occupancy.mts`): true where the Token has no room to be one size
  larger, the creatures the GM hides not counted. Large Form ("if you're in a big enough space") requires
  `{not: {equals: {path: "cramped", value: true}}}`.
- `holding.<status>` (2026-12-27, `holdingOf`): true while another living creature on the Scene has that status from this one
  (`conditionsFrom`). A Stirge's Proboscis requires `{not: {equals: {path: "holding.attached", value: true}}}`. Other uses: a
  "while you are grappling a creature" Action (`holding.grappled`), an attack barred while its creature has someone swallowed.
- `eligibleTargetInRange` (2026-11-21, Q18.6; `eligibleTargetInRange` in `adapters/foundry-v14-auras.mts`): whether
  another Token on the Scene stands within the Action's own range (`normal`, else `distance`; any distance without one)
  and passes its own `targeting.eligible` (targeting.md); a GM-hidden one is left out, and with no Token it is false. Read
  only when the predicate asks (a getter, per Action: the action bar passes `actionBarContext`'s `targetInRange`). Pipes
  of the Sewers' Sway Rats requires it, so it is offered only "when an eligible uncontrolled swarm is available" (the
  owner's Q18 application). Other uses: any "a creature you can see within N feet that ..." Action greyed out with none.
- shortcut: only an Action's `requires` (the authority and the action bar) reads `obscured` and `coverFromFoes`; a
  passive rule (a RollMode, a Trigger, an aura) does not see them. Upgrade by spreading `obscured` beside
  `sunlightContext` when a passive feature needs it (`coverFromFoes` traces cover from every foe, so keep it here).
- The common Hide (and every converted Action that is Hide alone) requires
  `{any: [{equals: {path: "obscured", value: "heavily"}}, {not: {oneOf: {path: "coverFromFoes", values: ["none", "half"]}}}]}`:
  Heavily Obscured, or Three-Quarters or Total Cover from every foe (Q118 (b) default). With no foe on the Scene, or no
  Token, it passes. The action bar reads a common action's `requires` as it reads an Item's, so Hide greys out where the
  authority would refuse it, and refreshes when a Token on the viewed Scene moves, appears, hides or leaves, a wall or
  Region changes, or a creature dies. A feature's "While" of obscurity replaces it (Nature's Mantle: see below).
  A feature that lets its creature Hide elsewhere (Naturally Stealthy: obscured only by a larger creature) is noted by
  hand, as no part relaxes the common Hide's `requires`. shortcut: "out of any enemy's line of sight" is read as cover only (a Blinded foe, or one in darkness without
  Darkvision, still counts); upgrade with `tokenSees` when a Hide needs it.

## Restores (2026-10-14)

`restores: [{resourceId, amount}]` refills pools of the acting creature when the Action is paid for, each up to its
maximum. It joins the payment's mutation plan, with what each pool held before, so the transaction can roll it
back. Multiattack uses it: it costs the Action and restores its "Multiattack" pool to its number of attacks.

A payment never refills a pool it drew from. Extra Attack depends on this: an attack paid from its pool must not
refill it (rule-elements.md, "Extra Attack").

`resourceId: "hit-die"` is the creature's Hit Dice of any size: the amount goes to its spent dice, the largest first,
never past what was spent, and `refuseWhenFull` refuses it only with none spent. Name one size with `hit-die.d8`. A
creature picks how many with a choice whose options each carry `{type: "restore", resourceId: "hit-die", amount: 1}` (2, 3...).
shortcut: it is not asked which size; offer `hit-die.d<faces>` options where that matters.

Two optional fields (2026-10-19):
- `refuseWhenFull: true` refuses the Action (`RESOURCE_FULL`, at payment) while that pool is full. Dragon Wings'
  Restore Use is refused when its use is already there.
- `amountExpression` is a ValueExpression worked out for the payer, in place of `amount`. Sorcerous Restoration gives
  back half its sorcerer level. It may also read the event a reaction or automatic Trigger answers (`event`): the Staff of the Magi's Spell
  Absorption gains `event.data.castLevel` charges. Its dice ("regains 1d4 + 1 charges": `{type: "add", terms: [{type:
  "dice", number: 1, faces: 4}, {type: "constant", value: 1}]}`, in the Item sheet "1d4 + 1") are rolled in the payment
  stage, one RollRequest per dice term answered by its user as the dice policy says, digital or physical
  (`rolledRestores`); a restore that is refused or whose pool the creature lacks rolls nothing, as does a table
  whose key cannot be read (it adds 0). A dice term's own `reroll` ("2d4r1") is rolled with it.

## A target's pools (2026-12-29)

`targetPools: [{resourceId, amount, amountExpression?, takes?, maxLevel?, on?}]` gives each target uses, charges or slots
back, or takes them (`takes: true`): "the target loses 2 focus on a failed save" is `{resourceId: "focus", amount: 2, takes:
true}`, "it regains every slot of level 3 or lower" is `{resourceId: "spell-slot", amount: "all", maxLevel: 3}`. `restores`
stays the user's own pools.

- `resourceId` is a pool's id (`spell-slot.2`, a homebrew one), or the family of several (`spell-slot`, `hit-die`): the
  highest level or largest die first. `maxLevel` leaves higher ones out; Pact Magic counts at its slots' level. A pool
  the target lacks is skipped.
- `amount` is a whole number of at least 1, or `"all"`. `amountExpression` is worked out for the Action's user (its
  numbers, `castLevel`, the event it answers), its dice rolled once for all targets.
- Who: with a save, those that failed it (`on: "success"`: those that succeeded); with an attack, the creatures hit, once
  each; else every target, nobody after a failed check (`rolledTargets`). With `save.onHit` and no `on`, those hit.

The payment stage plans it (`targetPoolPlans`, `targetPoolPlan`), one `resourcePayment` plan for each creature with
`payerRef` its Actor, so it commits and rolls back with the Action. The plan is `clamped`: a pool changed since stops at 0
or its maximum and never fails the Action. `pool.changed` tells the target of it, and its answer never holds the user's
Action. shortcut: nobody picks which slot or pool is lost, and what is taken is not given to the user; upgrade with a
choice on the target, and an amount read from what the plan took, when an Action needs either.

The chat card says beside each target what it really gained or lost (`outcomes.pools`, 2026-12-30). An unseen creature's
are left out, and a pool of an unidentified Item goes by the name players know the Item by.

## Costs worked out from the event (2026-11-16)

A cost entry may carry `amountExpression` (a ValueExpression), read with `{event}` only: the event the Action answers
(`state.sourceEvent`: a reaction's, or an automatic Trigger's, whose dispatcher always passes it). `costsAtEvent(costs,
event)` (action-definitions.mjs) gives each such entry its amount (0 drops it: a cantrip cancelled by an Ioun Stone of
Absorption costs nothing, owner question Q82). With no event to read (used from the sheet) the cost is unpayable
(`EVENT_REQUIRED`), so the Action is refused before anything is rolled. The targeting stage's check, the payment stage,
the reaction window's offer (`collectReactionWindows`) and the automatic Trigger's pre-check (`affordable`) all read it
the same way, so a stone with 2 levels left is not offered against a level-3 spell. The payment stage and the automatic
Trigger's pre-check also give it the payer's `actorSystem` (2026-12-06), so it may read the payer's own pools as they
stand before the payment (`resource-current`: a Hydra's turn end spends its whole `heads-lost` pool, an amount of 0
spending nothing), as does the reaction window (2026-12-25). The action bar keeps showing the static
`amount`. Limit: the payment a configuration picks is matched by amounts, so an Action whose configuration chooses its
payment can't use one.

## Up to N targets (2026-10-14)

A required `count` means exactly that many targets, unless `targeting.refinementPolicy.minSelections` says
otherwise. dnd5e's "up to three creatures" (Bless) converts as `{type: "multiple", count: 3, refinementPolicy:
{minSelections: 1}}`: one target is enough, three at most.

## Targets measured from the first (2026-11-29)

(`anchor: "previous-target"`, 2026-12-25: a chain, each target within `feet` of another nearer the first.)
`targeting.within: {anchor: "first-target", feet}` on an Action with several targets (`targeting.type: "multiple"`)
measures its targets after the first from that first target, not from its user: one target is in the Action's range and
every other within `feet` of it (Chain Lightning's bolts "within 30 feet of the first target"). The range stage takes as
first any target that makes this so. Each target's cover is the least from its user or another target, and at least one
target must be out of Total Cover from its user. See targeting.md "Anchors" for the anchor words and their limits.

## Repeatable targets (2026-11-07)

`targeting.repeatable: true` makes its `count` that many separate hits its user shares among its targets, one creature
taking several or each its own (Magic Missile's darts: "you can direct them to hit one creature or several"). The
resolver input's `refinementPolicy.instances` is that count. One creature targeted takes every hit and as many as the
count take one each without a question; two or more but fewer than the count are asked for their shares (a number per
creature in the target-refinement prompt, sent as each select decision's `count`), which must each be at least 1 and add
up to the count. Each target context carries its `instances`, and the damage resolver gives each instance its own damage
result, so every hit on one creature is its own damage for its Concentration, a save its damage repeats, and its death
saves. The damage dice are rolled once for the Action and every hit deals that roll, as every target of any Action does.
A reaction to the damage answers one hit: its reduction (Stone's Endurance) comes off a creature's first damage result and
its redirect (Protective Bond) moves only that one.
A user who aimed with nothing targeted already gave the shares by clicking a creature more than once
(`pickFoundryTargets`): they travel as each `targetRefs[].count`, and the targeting stage takes them as its decisions
(`withAimedShares`) only when every target has one and they add up to the count. Any others are ignored, and it asks.
Magic Missile's more darts per level raise the count (`scaleTargets`), and so its instances; no die is added to a dart.
A target named in `refinementPolicy.sharesOf` (`{id: [ids]}`, set by the pipeline for an Action reflected onto its
user: rule-elements.md, Unaffected) is not shared among nor counted for the prompt: its share is the sum of the listed
targets' shares.
**Letting go (2026-12-31).** Once an Action is done, all `Item#use` does included (Study's check reads the targets), `letGoOfTargets`
(`adapters/foundry-v14-targets.mts`) lets go of this user's targets, so the next one asks for its own: the Tokens clicked for it (`view.aimed`) whether
it went through or not, those chosen before it (`view.used`) only when it did: a player's Action is let go when it is sent, so a refusal by the GM's client that comes later chooses them again (`targetsAfterRefusal`), unless its user has others by then. An Action on no creature (`targeting` neither `single` nor `multiple`, and no `uses`:
a Dash, an area) leaves them for the next, but a check about them (Study, Influence) lets go. A click that attacks (`clickAttack`) lets go of its creature too. What the authority does afterwards (a rider, a used
Action, a reaction, Take back) names its creatures itself and reads no user's targets; no other user's are touched. With the `keepTargets` client setting only a
friend or its user among the clicked is let go (`alliedTokens`), as the next attack would strike them at once.

**With an attack (2026-11-12).** A repeatable Action with an attack (Scorching Ray's rays, Eldritch Blast's beams) makes
one attack per instance, each judged on its own and damaged on its own. The attack roll stage asks for every instance's
roll at once (`attack-roll` for the first, `attack-roll:<n>` for the others) into the transient `attack.rolls`, in
instance order (the selected target contexts in order, each repeated its share); `attack.roll` stays the first. Each
rolls with its own creature's roll-mode sources, which the runtime gives by Token for a repeatable attack
(`attack.rollModeSourcesByTarget`: `[{mode, once?}]`). A source an attack uses up (`once`: its effect's `endsWhen`) counts
on one roll only: the creature's own that ends when it attacks (Sap, `attacks`; an Invisible from Invisibility or Hide,
while Greater Invisibility's, which has no ending, stays for every ray) on the Action's first roll, and one its
target has that ends when attacked (Guiding Bolt's Advantage, Help's, a Vex: `attacked...`) on the first roll at that
target. A reaction rider's roll mode (Brutal Strike) replaces them all. The outcome stage expands each context
into one context per instance (`instance`, its own `roll`) for the attack resolver, so each hit, miss and critical hit is
its own result. The first hit's damage is the Action's ordinary damage roll; each further hit rolls its own
(`damage-roll:hit-<n>`) with its own critical hit, kept in the transient `damage.byInstance` by instance, which the
damage resolver deals to that hit. Each further roll is the definition's damage unrolled: the creature's damage modifier
is on every roll (Agonizing Blast, once per beam) but the part of it a Modifier gives to one damage roll only
(`metadata.oneRoll`, the runtime's transient `damage.modifierOneRoll`: Empowered Evocation, Elemental Affinity), a
reaction rider's added damage is only on the first, and a once-a-turn extra (Sneak Attack) only on the first hit it could
count on (rule-elements.md, ExtraDamage). A target's own extra damage
(Hex, Hunter's Mark) is rolled only for the hits on that target. An Action of one instance (Eldritch Blast below level 5) keeps the single-roll path. Everything keyed
by creature (forced outcomes, bonuses, the defense Shield raises) applies to each instance at that creature: Shield,
lasting to its caster's next turn, judges every ray again. An event about the attack, its damage or its push names each
creature once; its data and the push stay per hit, so Repelling Blast pushes once per beam that hits. Effects an attack
applies on a hit are applied once per creature. Nothing is persisted: `attack.rolls`, `damage.byInstance` and the expanded
contexts live in the resolution state. The chat card shows each creature's best outcome (a hit after a miss is a hit).
A redirect that keeps the attack's roll (Cloud Rune) moves its creature's first hit and compares that hit's roll.

A `count` may be a `table` ValueExpression (the cantrip-scaling shape): it is the creature's row before targeting, as a
cantrip's dice are (Eldritch Blast: `{type: "table", key: {type: "character-level"}, rows: {1: 1, 5: 2, 11: 3, 17: 4}}`).

The converter reads repeatable from "to hit one creature or several", "at one target within range or at several" or "at
the same target or at different ones". Its count is dnd5e's inline total in the description
(`[[@item.level + 1]]{Total Rays}`) when it has one: a count growing with the spell's level becomes a count and a
`scaleTargets` per level (Scorching Ray: 3, one more per slot level; a dragon casting its level 3 version gets 4 through
its fixed cast level), and one reading the character's level becomes a table on that level, a row where its value
changes (Eldritch Blast).

Shortcuts: Portent and Heroic Inspiration offer only the first instance's attack roll; Empowered Spell and a damage-die
reroll (Piercer) reroll only the first hit's damage; a reaction's attack penalty (Cutting Words) lowers the instance its
event showed first; Mirror Image's decoy is keyed by creature, so it turns every hit on that creature into a decoy;
Repelling Blast is taken once per Action, for every beam that hits; Undead Fortitude and the dying adapter read "any
critical hit on this creature", not the hit that dealt the damage; a creature's attack bonus an attack uses up (Sundering
Blow's +5) is on every ray at it; the chat card names one outcome per creature, not one per ray; targets are shared
before any roll; a count expression other than a
table (Abjure Foes' `max(1, Presence)`) still reaches refinement unevaluated; the share prompt does not check the total as
it is typed; the Action Builder cannot set `repeatable` and shows a table count read-only.

## Drawn choices (2026-11-13)

`draw` fills one of its configuration choices by chance instead of by its user. It has exactly one of:

- `{table, choiceId}`: a RollTable `Item#use` draws on the client before anything is asked; the result's document uuid
  or name names the option (a Bag of Tricks' creature, filled before its summon is placed).
- `{formula, choiceId, perTarget?, noRepeat?, bonus?}`: dice the pipeline's `action.draw` stage rolls once targets are known
  (2024 Prismatic Spray's d8). With `perTarget` each selected, affected target gets its own roll; without it one roll is
  shared by all. With `noRepeat: "turn"` (2026-11-20, Q25: a Beholder's Eye Rays, "reroll if it has already used that
  ray during this turn") a total landing on an option its creature drew with this Action earlier in the combat turn is
  rolled again, another RollRequest (`draw:<token>:<n>`), and the first total stands when every option was drawn
  already. Only the first option skips them, not an `again` option's extra rolls.
  `bonus` (2026-12-29) is a ValueExpression added to the roll before the options are read: over the Action's user (a pool's
  count as it is before this use's cost and restores, so a chance that grows with each failure) and, with `perTarget`, over the creature
  rolled for (`{type: "related", creature: "target", value: {type: "resource-current", resource: "health"}}`, subtracted:
  a roll against its Hit Points). It is written into the rolled formula (`1d100+30`), so physical dice add it as well; one
  that reads the target is added after the roll instead, since the formula would tell its roller that creature's Hit Points.
  Such a draw has no `noRepeat` and no `again`, and its bonus no dice.
  A `transform` or `summon` whose `choiceId` is the draw's takes the form or creature one shared roll drew (`drawnChoiceValue`).
- `{pick: true, choiceId, perTarget?}` (2026-11-29, gap-analysis area-pick): no dice; the Action's user picks the option
  in the same `action.draw` stage, for each creature with `perTarget` (one pick for all without), once its targets are
  known. Each pick is a `choice` request (`draw:<token>`, `draw:all` when shared) to its source's controller
  (`source-controller`: the caster's player, else the GM), titled with the choice's label and naming its creature
  (`WILDPATH.PROMPT.PickFor`; a creature with no public name, a GM-hidden Token, is picked for by the GM); the answer is the option's id, kept in `input.drawn` like a total, and one naming no option
  fails the Action. Its options carry an `id` and no `range` or `again`; the rest is a rolled draw's: its keepEffect, its
  `drawResolution`, its parts per creature. Uses: Conjure Celestial's Healing Light or Searing Light for each creature in
  its Cylinder, as it is cast and in its lasting area's trigger; a homebrew blessing whose caster gives each ally Advantage
  or a d4 heal; Twilight Sanctuary's Temporary Hit Points or an ended Charmed (its carried area, not converted yet).

A rolled choice is an ordinary `option` choice whose options carry `range: [low, high]` (a RollTable result's shape; `null` leaves an end open: `[null, 5]`, `[96, null]`).
An option may carry `again: n`: n more rolls, any landing in its own range rolled again ("Roll twice, rerolling any 8").
Options reached by those extra rolls never roll again themselves. What an option does is the choice's own `keepEffect`
(`{effectIds, keep: {option: [ids]}}`), whose ids may name damage components as well as effects; each target keeps the
parts its options keep. Validation (`path: "draw"`) refuses a draw without exactly one of table, formula and pick (a
`pick` other than `true`, a picked option without an id or with a `range` or `again`), one naming
no choice, a non-simple formula, an option without a whole range, an `again` below 1, an `again` option whose range
covers every result its formula can give, a `noRepeat` other than `"turn"` or on a table draw, a `noRepeat` draw's option whose range its formula cannot reach
(it would reroll forever once every other option was drawn), and a rolled choice (or option) with any effect but `keepEffect`, since a
rolled choice is never applied as a selection.

The configuration never asks a formula-drawn choice and never applies its `keepEffect`, so the effective definition
keeps every listed part. The draw stage asks one RollRequest per roll (`draw:<token>`, `draw:<token>:<n>`;
`draw:all` when shared; `rollKind: "draw"`, its user's to roll under the dice policy), keeps the totals in the
transient `input.drawn` so a resumed stage never rolls one again, and records `results.drawResolution`
(`{byTarget: {token: [option ids]}, rolls, parts: {part id: [target refs] | true}, repeats: {part id: [[target refs] |
true]}}`). Every later stage's input then carries each listed part only for the creatures that drew it (`metadata.targetRefs`, within any refs it already had, read
by the damage resolver, the healing resolver and the effect loop), and drops a part nobody drew, so its dice are never
rolled. The save is such a part when its definition has an `id` a keepEffect lists (`save.id`, additive): only the
creatures that drew it roll it (`input.save.targetRefs`, read by `selectedSaveTargets`, and the save outcome stage skipping the rest), and none does when nobody drew it,
so a creature picked for healing makes no save meant for the creature beside it. A part a shared
roll kept (`true`) is everyone's, and an effect on the Action's own user (`appliesTo: "source"`) reaches it when any
creature drew it. A creature none of
whose damage parts are its own takes none (a skipped damage result).

A part's first roll is the one every creature it reached shares. Two results naming the same damage part on one
creature (an 8, then Red twice) are two rays (questions-for-owner Q21, Q95 default): the repeat is a copy of that
component (`<part id>:<n>`, from `repeats`, one entry per copy) rolled for that creature alone, or for everyone with a
shared roll, under the same save. It is carried as extra damage (`extraComponents`) so the input rebuilt after each roll
keeps it. Each drawn damage component names its ray (`metadata.damageInstance`: the one option that keeps it, a copy's
`<option>:<n>`; a part several options keep names none and joins its creature's first ray), and the damage resolver
gives each ray a creature took its own damage result, as it does a repeatable target's hits: its own concentration check,
death save and damage hooks. Any damage component may carry the key. A repeated condition is not copied: it does not stack. The converter makes this shape from a spell whose text says "For
each target, roll 1d8 to determine which ..." and embeds a table whose every result it reads (dnd5e's raw tables: the `rollTables` input).
Limits: the chat card names each creature's damage and conditions, not its ray.

A `noRepeat` draw reads what its creature drew this turn through the resolver service `drawnThisTurn(definition id)`
as it first rolls (after the Action passed the one-Action guard, which also refuses a creature's second Action until its
first's `afterCompleted` follow-ups are written, so an earlier use that just completed is counted), and
keeps it in the transient `input.drawExcluded` so a resumed stage reads the same. The runtime's `afterCompleted`
writes the record (`recordDrawnTurn`): `flags.wildpath.drawnTurn = {turn, drawn: [[definition id, option id], ...]}`,
every option in `drawResolution.byTarget`, appended within a combat turn (`combatTurnKey`) and replaced on a new one.
Only options a `noRepeat` draw drew count, not a ray the GM used on its own, and outside combat nothing is recorded
(questions-for-owner Q98 (a) and (b) defaults).

### An option that uses another Action (2026-11-14)

An option of a formula-drawn choice may carry `useAction: "<definition id>"`: another Action Item of the same creature
(a Beholder's Eye Rays: each ray is its own Action). Once the drawing Action has completed, whoever started it (a user, a
Trigger, a lasting area), the active GM runs that Action as part of the same use, paying nothing (`costs` emptied,
`controllerCosts` dropped), at the creatures that drew it: every completed target for a shared roll, each creature its
own option for a `perTarget` roll, two creatures that drew one option sharing one run. With no targets, or when the used
Action's own targeting is `self` or `none`, it acts on its creature. It runs on behalf of the user of the drawing Action,
who answers its choices; its saves go to each target's controller as usual. It is an authority Action keyed
`<resolution id>:use:<action id>`, so a repeated completion never runs it twice, and it reports nothing itself.

- Reader: `usedOptionActions(state)` (`foundry-multiplayer-runtime.mjs`) reads `results.drawResolution.byTarget` only; a
  per-creature key no completed target names stays that Token id, so it is looked for on the scene rather than dropped.
  `reportActionCompleted` (every completed Action, from the runtime's `afterCompleted`) hands its result to the
  dispatcher's `useActions`, then, for an Action a user used, runs the `action.cast` Triggers (a cast) and the `action.completed` Triggers.
- Validation (`configuration.<i>.options.<j>.useAction`): only an option of the draw's own choice may carry it, as a
  non-empty string that is not the definition's own id. A picked option is refused: it would make any limited Action free
  at its user's pick.
- An Action the creature lacks, targets no longer on the scene, or a used Action whose targeting is `area` (placed by its
  user) raise `WILDPATH.NOTICE.UsedActionFailed` for the GM, naming the Action or the option's label; the others still run.
- A used Action that is an instant Emanation from its user (`targeting.type: "area"`, `area.shape: "emanation"`, no
  `area.persistence`: the Wand of Wonder's burst "from you", a Chaos Orb row; wave E B30) is the exception: it acts on
  the creatures in it, whoever drew it, measured as a click's Emanation is (`foundryAreaFootprint`, then
  `foundryAreaTargetTokens`: its heights, its creature outside it; then, as for an aura Trigger's `around` (`actsOn`),
  no dead creature, none immune to it, none its `targeting.eligible` leaves out), keeping cover (an instant area, Q103
  default) and run without its own `range` (its Emanation measured them). A measured Emanation with nobody in it runs
  nothing and tells nobody; one that cannot be measured (no Token, a gridless Scene, no size) is the GM's, told as above.
  A lasting one (`area.persistence`) is still the GM's (shortcut: its area is not placed). Its size is the written one
  (shortcut: a `scaleArea` choice is made after its targets). This serves a definition's `uses` entry the same way (a
  feature that uses its creature's own burst).
  A drawn Action never falls back to its own creature when the creatures that drew it are gone.
- A Charmed creature's drawing Action at its charmer counts as harmful (it is refused before anything is drawn).
- The used Action runs as its own Action Item (`runAuthorityAction`'s `item`: its id, rules, `grantedBy` and `source`, so
  its own Modifiers count) and as its creature's own use (`ownUse`, 2026-11-22, wave E B1): Forbid, its gear equipped and
  attuned, ammunition and Charmed are checked as for a click, so a ray whose wand is unequipped is refused (logged for
  the GM). Costs and `requires` stay skipped (multiplayer-authority.md "Authority-only run options"). A drawing Action
  the authority ran itself (a Trigger's, a lasting area's) was cast already: what it draws is not checked again.
- The converter makes this shape from an activity named `Roll <dice>` beside activities named as numbered results
  (`<low>[-<high>]: <label>`) that tile every total of the dice. The roll's Action takes the document's name, its range and
  a single target; each result keeps its own Action and cost (the GM's by-hand fallback, questions-for-owner Q26) and, shot
  at a single target, loses its dnd5e template. A numbered result reads its repeated save only from its own paragraph. A
  result whose paragraph says more than its save and DC, damage (half on a success), a condition for a while (its
  repeated save, its "After 1 minute, it succeeds automatically", or "or until it takes damage", which `endsOnDamageOf`
  reads into `metadata.endsWhen: ["damaged"]` on any save) and two stages (`stagedFailure`, 2026-12-06: "First Failure
  ... repeats the save at the end of its next turn ... Second Failure: ... instead of" on one activity carrying both
  conditions is the first as a counted repeat, `failures: 1` giving the second, with no duration of its own, as the SRD
  Gorgon's Petrifying Breath now is) is noted "draw: what else its result's text says is by hand" (`PLAIN_RESULT`): the
  Sleep Ray's waking and Construct or Undead immunity, the Telekinetic Ray's move and Gargantuan immunity, the Slowing
  Ray's action-or-Bonus-Action, the Enervation Ray's no healing, the Disintegration Ray's dust at 0 Hit Points. A
  Multiattack that only uses an Action ("uses Eye Rays three times") and a Legendary Action whose whole text is "The
  <creature> uses <Action>." refill a pool that Action may be paid from, never its results. A document saying "reroll if
  ... already used ... this turn" gives its draw `noRepeat: "turn"`.
- It also makes it from a table (wave E C6b, `tableDraw`): an item whose paragraph reads "take a Magic action (Bonus
  Action, action) to expend N charge(s) ... determined by rolling on the" and embeds that table, with no `Roll <dice>` or
  numbered activity, gets a `Roll <table formula>` use at that action and charge, each row tiling the dice an option over
  its range. A row's activity is the one named `<label> (<lo>-<hi>)`, or a cast whose spell is the only one the row links
  and which rolls nothing more; dnd5e leaves those passive. A row's Action is kept, at the use's cost, only when the draw
  runs it (`runsUnaimed`, shared with the dispatcher: on its user, at nobody, or an instant Emanation from its user; a row's
  "on yourself" makes it self-only); any other row is named only ("draw: results ... are named only"), so a held wand
  never offers its holder a result of its choice. shortcut: a row the draw runs is still its holder's own Action at the
  use's cost (Q26, as Eye Rays' rays).

Limits: a used Action's own drawn `useAction` options do not run (no nesting, so two Actions drawing each other never
loop: the Wand of Wonder's nested d10; shortcut in `useDrawnActions`); a used area Action other than an instant Emanation
from its user is the GM's by hand. One attack at a
time (Q27, 2026-11-21): a user's drawing Action holds its creature until the Actions it used have resolved, follow-ups
included (the coordinator's `holdUntil` and `holdsActor`, multiplayer-authority.md), so the next Eye Rays is declared, and
its target picked, on the battlefield the last ray left; a Multiattack or Extra Attack swing already waits for the last
one's follow-ups (`followingUp`). The target is still picked before the ray is rolled (Q98 (c) default). A used Action
whose target is gone or Unaffected by the time it runs (something else acted meanwhile) still fails as any Action does. Also by hand: the 2014
Beholder's three distinct rays and its Lair Action ray (its rays are not Actions); the Wand of Wonder's results placed at
its chosen point of origin, its nested d10 and its casts of other documents no row is alone in (named only).

### An Action that uses another (wave E B26, 2026-11-23: data shape and pure parts)

An Action may name other Actions of its creature that it uses once it completes, each paying nothing: a drawn option's
`useAction` picked by its user instead of by chance, and changed on the way. One generic part, `uses` (optional, default
none, kept as written by the normalizer):

```json
"uses": [{
  "action": "<definition or Item id> | common:<id> | {{<weapons choice id>}} | answered",
  "target": "same | pick | other",
  "when": "missed",
  "with": {"attack": {"ability": "spellcasting | might | agility | ..."}, "damage": [], "effects": [], "configuration": []}
}]
```

- `action`: never the Action's own id. `{{x}}` names a `weapons` choice of the same Action with `each: "attack"`
  (action-configuration.md) and a `bindChoice` effect binding `x` (its `token`, else the choice's id), which reaches
  `uses` and writes the chosen attack's own Action Item id there.
  `"answered"` (2026-12-29) is the Action a reaction answers, when its own creature made it: a reaction to its own
  `attack.miss` with `uses: [{action: "answered", target: "other"}]` makes that attack again at another creature. It runs
  that same Item's Action as it is written, paying nothing for its turn, not with the choices the missed one was made with.
- `target` (default `same`): its completed targets; `pick`: one creature within the used Action's reach (5 ft unless it
  says more), else its long range, else its normal range, that is not on its creature's side (`targetChoice: {from:
  "creatures", range, notAllied: true}`; `notAllied` is a validated boolean). `other` (2026-12-29): a pick that leaves out the
  creatures the Action completed on and those the event it answers names.
- `when` (optional, 2026-12-06): `"missed"` runs it only for a reaction whose answered attack missed the creature its
  event names, checked once that attack is judged again and its reaction window closed (`answeredMissed`, reactions.md "A reaction completes as an
  Action": Glorious Defense); an Action that answers nothing never runs it. Any other value is refused.
- `anyRange` (optional boolean, 2026-12-30): the used Action's range is not checked, for a second attack at a creature an
  Opportunity Attack just struck: it runs once that creature's move has gone on, out of the reach it was struck in.
- `with`: only those four keys. `attack.ability` sets the used attack's ability (`"spellcasting"`: its creature's
  spellcasting ability, the attack staying a weapon attack, attack-resolver.md); `damage` parts are appended with
  provenance `additional`, one without a type taking the used Action's first part's (as a rider's do); `effects` are
  appended as its own; `configuration` is prepended, answered by its user as the used Action runs (True Strike's "Radiant
  or the weapon's type", with the existing `replace-damage-type`). `damage`, `effects` and `configuration` are validated
  as an Action's own, their errors at `uses.<i>.with.<path>`.
- `usedDefinition(own, use)` (pure, `action-definitions.mjs`) is the used Action as run: free of its turn's economy, not
  of a limited pool. Each way to pay keeps its costs other than an economy capability (Action, Bonus Action, Reaction,
  movement, legendary and lair actions) or a pool it restores (Extra Attack's), so Hurl Hammer still spends its charge;
  one way needing nothing else (a Multiattack's attack's Action) makes it free. `controllerCosts` and each `restores`
  entry for a pool its own costs could pay from are dropped (a free attack must not refill Extra Attack's pool; a
  Multiattack's restore of its own pool stays); then `with` and `pick` are applied. The using Action's tags are never
  copied, so a spell's used weapon attack is not a spell attack. A feature-granted spell's `with.attack.ability:
  "spellcasting"` is the feature's casting ability (`withGrantedCastingAbility`: Magic Initiate's True Strike), and a
  slot's dice or a chosen type on the using Action reach `with.damage` (action-configuration.md, Scaling).
- Uses: True Strike (a weapon chosen at the casting, `proficient`, its spellcasting ability, a level table whose
  `default` is a constant 0, so a level 1-4 caster's extra part rolls nothing and adds no card line); Booming Blade and
  Green-Flame Blade (`with.effects`, `with.damage`); a homebrew "teleport and strike" (`teleport` with
  `uses: [{action: "common:unarmed", target: "pick"}]`); a homebrew frost-edge cantrip (`target: "same"`, cold damage by
  level and a Speed penalty in `with`).
- The converter writes it (wave E C10, `weaponUse`): a spell's enchantment whose text says "make one attack with the
  weapon used in the spell's casting" becomes this shape (a `weapons` choice with `each: "attack"`, `proficient` when its
  material or text says "a weapon with which you have proficiency", `target: "pick"`), its `with` read from what dnd5e's
  enchantment changes on the weapon: `activities[attack].attack.ability` (else a rider attack's ability) as `attack`,
  `system.damage.parts` / `system.damage.base.bonus` as `damage` (dice whose count grows with level as a table by level
  whose `default` is 0), and `system.damage.base.types` as a choice of the weapon's type or that type. Its rider attacks
  (dnd5e's "Spellcasting Attack" documents) fold into it, so only True Strike's own document remains.
- The converter also writes it for a die a pool pays (2026-12-06, `poolDieAttackDefinition`): a damage activity of one
  part whose text says "expend one <die> and make one attack" (or "a ranged attack with a weapon that has the thrown
  property") and "add the <die> to the weapon's damage roll" (Tasha's Brace and Quick Toss) costs its activation plus one
  of that die's pool, and uses one attack of a `weapons` choice (`each: "attack"`, `thrown` for "the thrown property",
  `melee` for "melee weapon") at a creature it picks, the die in `with.damage`. Which pool and die a name means is the
  converter's `NAMED_DIE_POOLS` table ("superiority die": the `combat-superiority` pool and
  `@scale.battle-master.superiority.die`, as the 2014 data names neither); a die it lacks, or a missing class scale,
  leaves the maneuver by hand, never an unpaid roll of the die (a book run reads the other installed books' class scales
  too, so Tasha's finds the Player's Handbook Battle Master's); any other sentence of its text is noted by hand. shortcut: a reaction one (Brace) has no Trigger, so its
  user takes it by hand when a creature enters its reach (noted); upgrade with a reach-entering Trigger that pays its
  Item's costs.

How it runs (wave E B27):
- Once the Action completes, `usedDefinitionActions(state)` (runtime) reads its `uses` as configured (so `{{weapon}}` is
  the attack picked, checked against its options; a declined Action has none) with each entry's place and the creatures it
  completed on. `useDrawnActions` runs its drawn options' Actions first, then these, in one `useActions` call on the active
  GM's dispatcher, which holds its creature until they resolve (Q27) when a user used it.
- `useActions` finds `action` by definition id or Item id (`actionItemOf`), or builds `common:<id>` (`commonAction`; an
  unknown or unavailable one is told), and runs `usedDefinition(own, use)` through `runAuthorityAction` with `item` (the
  used Item: a +1 weapon keeps its +1), `ownUse` (Forbid, its gear, ammunition and Charmed checked as for a click, for a
  user's own Action), `sourceEvent` (the completed `action.completed` event) and `initiatorUserId` (who answers its
  choices and rolls its attack), keyed `<resolution>:use:<index>:<id>`, and with `limits`: its targeting's own limits
  (`maxSizeAboveSource`, `maxSize`, `notHostile`, `eligible`, `notSelf`, `sourceCondition`) kept, which
  `runAuthorityAction` otherwise replaces, so a used Grapple at a creature two sizes larger is refused as a click is.
- `same`: at the creatures the Action completed on, other than its own creature (a using Action that targets `self`). A
  used Action that targets `self` or `none` acts on its own creature; any other with no creature to act on runs nothing.
- `pick`: its candidates are `creaturesInRange` (the dispatcher's helper, shared with an `action.completed` Trigger's
  `targetChoice: {from: "creatures"}`): within range, not hidden or dead, not left out by `targeting.eligible`, and with
  `notAllied` not one of its creature's allies (`alliedTokens`, by disposition, Q148 default). They are prepared as its
  targets, and the authority leaves out one its limits or Charmed bar, or behind Total Cover, rather than refusing the
  pick (refused as a click only when none is left). `runAuthorityAction` gives a `"creatures"` pick as `"around"`, so the
  pipeline's `chosenTarget` offers only those prepared (whether or not it has a save), asks its user when there are
  several and takes a lone one. A used Action that targets `self` or `none` gets no pick (`usedDefinition`). A reaction's
  `targetChoice.notAllied` is read by `redirectTokens` and its offer gate the same way.
- Nothing to act on, a missing Action, or one its own use refuses: the GM gets `WILDPATH.NOTICE.UseFailed` or
  `UseRefused` (with the refusal's reason), and for a user's own Action that user gets the same text (the coordinator's
  `tellUser`, a refusal sent to them).
- A using Action whose `uses` has a `same` entry counts as harmful for Charmed, so it is refused at its charmer, unless
  that entry's Action targets `self` or `none` (a Dodge after it). A `pick` leaves the charmer out (above).
- An Action another used uses nothing further (the `:use:` key), so a True Strike a Contingency releases does nothing
  past its casting.

A bonus action that is one rider-less attack (War Priest, Flurry's strikes) stays the pool pattern, not `uses`.

## Common actions (2026-10-14, after Baldur's Gate 3)

Every creature has the 2024 actions anyone can take, with no Items (`module/helpers/common-actions.mts`):

| Action | What it does |
| --- | --- |
| Dash | Dashing until the end of the turn: its Speed once more after its Modifiers and factors, for each Dash this turn (`speed.dash` 1; 2026-10-21) |
| Disengage | Disengaged until the end of the turn |
| Dodge | Dodging until the start of its next turn: attacks against it by an attacker it can see have disadvantage, its Agility saves advantage; neither while it is Incapacitated (any condition that brings it), Grappled or Restrained. shortcut: a Speed of 0 from anything else keeps them |
| Ready | On its own turn: Readied until the start of its next turn. On another's turn each Action it takes costs its Reaction instead, and the first ends Readied (action-economy.md, "A readied Action"; 2026-12-27) |
| Ready a Spell | On its own turn: pays the chosen spell's slot and holds it with Concentration; that spell alone is then cast for the Reaction (action-economy.md, "A readied spell") |
| Readied Move | While Readied on another's turn: its Speed once, for the Reaction (action-economy.md, "A readied move") |
| Help | An enemy within 5 ft is Distracted until the start of your next turn: an ally's next attack against it has advantage |
| Help (a check) | `assist`: an ally within 30 ft has advantage on its next check with one of the helper's skill proficiencies, until the start of the helper's next turn (2026-10-20). In a 2014 world (`legacyRules`): any creature but a foe or itself, at any distance, on its next check of any kind, with no proficiency (`HELP_CHECK`, Q119 (a) default, 2026-12-27) |
| Stabilize | While its user targets another creature within 5 ft that is dying (`isDying`: at 0 Hit Points, making death saves, neither stable nor dead): a DC 10 Wits (Medicine) check; a success makes it stable, a failure only spends the Action (2026-12-27) |
| Hide | Only while Heavily Obscured or behind Three-Quarters or Total Cover from every foe (`requires`, Q118 (b) default); a DC 15 Agility (Stealth) check; on a success, Invisible, keeping the check's total as the DC to find it (`metadata.foundDC`, Q18.2), until it makes an attack roll or casts a spell with a Verbal component (`metadata.endsWhen`) |
| Grapple | The target makes a Might or Agility save (the one it is likelier to pass), DC 8 + Might modifier + Proficiency Bonus; on a failure, Grappled, until its grappler is Incapacitated or farther away than it reached (`metadata.endsWhen`); its grappler drags it along (movement-paths.md). Not on a creature more than one size larger. Tagged `strike-save`, as both Shoves are: a Monk's Martial Arts raises that DC and the escape's to its Agility modifier (`dc.feature`, `dc.escape`) |
| Shove: Prone | The same save; on a failure, Prone |
| Shove: Push | The same save; on a failure, pushed 5 feet away (forced movement, areas.md) |
| Unarmed Strike | A melee attack for 1 + Might modifier bludgeoning damage |
| Improvised Weapon | `improvised`: a melee weapon attack for 1d4 + Might modifier of the type its user picks for the object, with no Proficiency Bonus. `improvisedthrown`: thrown 20/60, by Agility (no Thrown property keeps Might), and no Ranged weapon (Archery) (Q161 (d), 2026-12-28) |
| Search | The Action, then a Wits check: Insight, Medicine, Perception or Survival (chosen); the GM judges the total. Perception (`test.finds`) also finds hidden creatures (not allies) whose found DC it meets (Q18.2), and hidden traps (areas.md, Traps) |
| Study | The Action, then an Intellect check: Arcana, History, Investigation, Nature or Religion. Investigation (`test.findsAreas`) also finds the hidden traps it is the skill for |
| Influence | The Action, then a check: Deception, Intimidation, Performance, Persuasion or Animal Handling |
| Utilize | The Action, spent on an object (a lever); the card says so (2026-10-19) |
| Escape | Only while held: an enabled effect (a Grappled, a Restrained, any condition or a custom effect) with a numeric escape DC. The better of Athletics and Acrobatics (or of its `escapeSkills`) against it; a success ends that hold (a condition by its removal row, a custom effect by its id in `check.endsEffects`) (2026-10-19; any effect, ESC P1) |
| Free | While its user targets a creature within 5 ft whose hold (as for Escape) has `escapeByOthers`: that hold's check (its skills, the helper's better one) against its escape DC; a success ends it, and with `escapeEndsAll` the rest of that Action's effects on the held creature (2026-11-07) |
| Slip | Only while held by an effect with `metadata.escapeMove` (with `sourceDead`, once its giver is dead), or by a condition its own `metadata.slipHolds` names: its feet of movement, no check; it ends that hold and, with `escapeEndsAll`, its group, and applies its `escapeAdds.slip` (2026-11-29) |
| Stand | "Stand Up", only while Prone, with a Speed above 0 and no `locked` Prone: half its Speed of movement, rounded down (`system.walkingSpeed`: its Speed without a Dash's extra), no check; every source's Prone ends (`metadata.endsEffects`, as Slip). In a started encounter only on its own turn, or its controller's when it has no Combatant (`requires` `movementTurn`), as movement left on another's turn is last turn's (2026-12-27) |
| Jump | A long jump to the space its player clicks (`metadata.jump`, `applications/jump.mts`; movement-paths.md, "Jumping"): no cost of its own, only the move. Not while Prone or mounted. With `bonusActionJump`, Baldur's Gate 3's: a Bonus Action, `metadata.jump.feet` far without a run-up, for at most 10 feet of movement (2026-12-30) |
| Dip | Only with the `dipWeapons` world setting, and with something to dip in (below): a Bonus Action that adds the source's damage to one of its weapons (2026-12-30) |
| Weapon actions | Only with the `weaponActions` world setting: extra attacks by weapon, each once per Short Rest, shown beside their weapon (below) (2026-12-30) |
| Mount | While its user's first target is a creature it may ride (`mayMount`: living, not hostile, no vehicle, a size larger or more: `targeting.minSizeAboveSource: 1`): half its Speed of movement on its own turn, and a choice, controlled or independent, that keeps one of its two `ridden` effects (independent alone for a character, or a mount another rider controls); a creature its user doesn't own is asked (`willingUnless`); then its creature gets on (`mount: "on"`, companions.md, Mounts) (2026-12-28) |
| Dismount | Only while riding: half its Speed of movement on its own turn; its creature gets off (`mount: "off"`; with a save, whoever failed it does) (2026-12-28) |
| Disarm | "Disarm Trap", only within 5 feet of a seen lasting area with a `disarmDC`: the Action, then a Sleight of Hand check that ends the area when it meets the DC (areas.md, Traps) (2026-12-28) |
| Pick, Force, Open the Lock | Only within 5 feet of a locked object that opens that way (areas.md, Locks): the Action and an Agility check with thieves' tools, or a Might (Athletics) check, against the lock's DC; with its key, no cost and no check (2026-12-29) |
| Extinguish | Only while it has a condition that can be put out (`putOut` on its definition: Burning): the Action, no check; it lands Prone and every instance ends (`metadata.endsEffects`, as Slip) (2026-12-28) |
| Opportunity Attack | A reaction: the creature's first melee weapon attack Action that its rules don't forbid (else its Unarmed Strike), for its Reaction, against a creature it can see (reactions.md) |

- **Built by the authority.** An intent names one as `actionRef: "common:<id>"`. The authority builds the Action
  from the system's own definition, so a client can name a common action but never supply its rules. An unknown id
  is refused.
- **On the bar.** The action bar lists them last, in a Common group, with the same availability and odds as any
  Action.
- **Search, Study, Influence (2026-10-18).** The skill is chosen first, from a list showing each one's bonus. Once
  the authority has taken the Action, the check is rolled as a sheet roll (`Actor#rollTest`), so it can be rerolled
  with Heroic Inspiration. 2024 sets no DC: the GM judges. Live: Player1's Search spent the QA Fighter's Action and
  rolled Perception, 1d20 + 5. Its card comes just before the Action's own.
- **Finding the hidden (2026-11-21, Q18.2; Q91 (a), (b) and (d) defaults).** Three parts, each usable alone:
  - `effects[].metadata.foundDC` on any condition row: the DC a search must meet to end that instance. A number, or
    `"check"`: the pipeline's effect stage writes the total its Action's check was judged at (`landedEffects`, beside
    the escape DC). 2024 Hide's Invisible carries `"check"` ("make note of your check's total, which is the DC for a
    creature to find you"), so its converted copies (Cunning Action's Hide) do too. A spell's Invisible has none, so no
    search ends it.
  - `metadata.test.finds: [<skill>]` on a test Action: a check of one of those skills also finds. Search's is
    `["perception"]`. Its sheet roll (`rollTest` with `search`) marks its card `search` with each source's roll mode
    (`rollModes`) and its d20's floor (`naturalMinimum`), and `searchHidden` (`adapters/foundry-v14-search.mts`) names
    that card to the active GM (`wildpath.search` query). The GM reads the check from the card alone (its roll's total
    and kept d20, its flags' modes and floors: `searchCheckOf`), never from the query, and searches only from a recent
    card of a check rolled to search, spoken by a Token whose creature rolled it and the sender owns, once per card
    (`flags.wildpath.searched`). There, `findHidden` checks each creature but the searcher's allies (one disposition)
    whose space its Token sees (`tokenSees` with `space`: its Invisible aside; walls and light still count), leaving
    GM-hidden Tokens out, so a neutral creature finds and is found. It deletes every instance whose numeric `foundDC`
    the total meets, which ends the condition for everyone; an ally's Search finds no one. A public card names who was
    found, and no card is posted when no one is.
  - The `perceived` roll-mode domain: a hidden creature's own Advantage or Disadvantage on checks to perceive it (the
    Cloak of Elvenkind). It counts against that creature alone, beside the searcher's own sources (its card's
    `rollModes`). Where the combined mode differs from the roll's,
    fresh dice stand in: one d20 beside a normal roll's (the lower or the higher counts), one d20 alone in place of an
    Advantage or Disadvantage roll that should be normal, and two (`2d20kh`/`2d20kl`) for the opposite mode
    (`perceivedRoll`, `perceivedTotal`). The GM rolls them with the GM's dice and sees them alone, as the creature may
    stay hidden. A creature whose die is closed unrolled is not judged.
  - The Perception card offers nothing that changes its total (Heroic Inspiration, Portent, a test offer), as the
    search runs on its first total at once and would not run again. Not yet: searching again on a changed total. A 2014 Hide (Q91 (c): a contest against passive Perception) does not exist, as the common
    actions are 2024's. An attack roll or a spell with a Verbal component ends it (its `metadata.endsWhen`, "Endings an
    Action brings about" below); other ways the 2024 condition ends (a loud
    sound) are not automated by this. Other uses: a fixed `foundDC` on any condition (a homebrew camouflage),
    another Action whose test `finds` with another skill.

**2024 details (2026-10-20).**
- **Under the 2014 rules (2026-12-28, Q165)** Grapple and both Shoves have a contest instead of that save (`legacyRules`, the
  `rulesVersion` setting; "Contests" below): Athletics against the target's Athletics or Acrobatics. Their Grappled also carries
  `metadata.escapeContest: true`. Escaping such a hold is a contest too, against its giver's Athletics (`check.contest.by`,
  from the effect's `sourceRef`). A hold without the mark (a stat block's, one from before) or whose giver is gone keeps its
  escape DC. shortcut: a Grapple a reaction runs (the 2024 Grappler feat) keeps the 2024 save; upgrade when a reaction's
  child prepares its check.
- **Grapple, Shove, Push:** `save.abilities: ["might", "agility"]`. The runtime gives each target the save it is
  likelier to pass against the DC (`bestSaveAbility`: its bonus, cover, roll modes, automatic failures) as
  `save.abilityByTarget`. `targeting.maxSizeAboveSource: 1` refuses a target more than one size larger.
- **A target's check in a save's place (2026-12-29):** `save: {check: ["athletics", "acrobatics"], dc: {value: 14}}`. Each
  target makes an ability check with the skill or ability of `check` it is likelier to pass, against the save's DC. The
  save stages run it: the same prompts, batch window, per-target outcomes and `saveOutcomePolicy`. What speaks of saves
  never counts for it (owner's decision): save bonuses, Advantage, forced outcomes, Evasion, Legendary Resistance, a
  cover's bonus, Heightened and Careful Spell, `imposed.save`, endings on `saves`, the `save` damage cause. Its creature's
  own rules for `check` do, `test.resolved` tells of a `check`, and endings on `checks` answer. `ability`, `abilities`,
  `rollModes` and `rollOutcomes` are refused beside it, and an effect's repeated save must name its own `ability`. In the
  Item sheet's Builder it is picked in the Save list ("Athletics check"), one skill or ability; more are Advanced only.
- **Dash:** a ×2 factor on every Speed, so Exhaustion, Slow and Haste count.
  A flat number of extra feet for each Dash is a Modifier on `speed.dash.feet` (2026-12-25), added to every Speed above 0
  after its factors; a share of the Speed is `speed.dash` itself (0.5: half its Speed more until the effect ends).
- **Standing up (2026-12-27):** the common Stand (above). Until then a willing move is a crawl at 2 per foot
  (movement-paths.md "Movement modes"). In a started encounter `refuseLockedEnding` (rule-guard.mjs) refuses a player's
  own ending of Prone (the Token HUD, the sheet) and names Stand Up; the GM's toggle, and anyone's outside an encounter,
  stay free. shortcut: with no active GM connected it is not refused, as an Action's own commit then runs on the player's
  client and looks the same; mark the commit's deletions if GM-less play needs it.
  An Item that makes standing cost something else is an Action
  with `costs: {allOf: [{capability: "movement", amount: 5}]}`, targets self, and the effect row `{type: "condition",
  conditionId: "prone", levels: -1}`. Athlete's is one (`FEATURE_ACTIONS`, 5 feet), beside the common Stand; it `requires`
  Prone, `movementTurn` and not being Incapacitated, as a predicate can't read a `locked` Prone.
  By hand for now: Power Word Heal's "it can use its Reaction to stand up" is on no Item, so in an encounter the GM takes
  Prone off and marks the Reaction spent. No existing part fits: a reaction is offered from an Item or effect its
  creature already has, and healing raises no reaction event. Add one for the healed creature when a second text needs it.
- **Help:** its Distracted gives Advantage only to an ally of the helper (`attack.helpedByAlly`), and ends with that
  ally's attack (`endsWhen: "attackedByAllyOfSource"`).
- **Assist:** its Advantage ends when the ally makes a check with that skill, from an Action or the sheet
  (`endsWhen: "checks"`, `endEffectsWhenChecked`).
- **Ending on a save against its source (2026-10-31).** `endsWhen: "savedBySource"` ends an effect once its creature
  saves against an Action of the creature that applied it (`endEffectsWhenSaved`), not one that Action just applied
  (Eldritch Strike's mark). Narrowed to some Actions with `actions` (B18 below): Eldritch Strike's, to spells.
- **Ending on leaving its area (2026-11-07).** A condition or custom effect a lasting area's trigger applies with
  `metadata.endsWhen: "leavesArea"` lasts only while its creature is in that area (2024 Web: "Restrained ... while in
  the webs"; Spirit Guardians' Half Speed, Zone of Truth's Cannot Lie, 2026-11-14). The trigger stamps the Region's id on it (`metadata.regionId`), and the area adapter deletes it when its
  creature leaves the area or the area ends (areas.md "Leaving"). Like `"damaged"`, it sits in `metadata`, so a
  built-in condition can carry it too. Applied any other way, it is never stamped and never ends this way. One with no
  outcome policy is on every creature in the area: the area gives it as it appears and on every entering, whatever once
  per turn has spent (areas.md "Leaving", 2026-11-14).
- **Ending with the item it came from (lane "economy", 2026-12-25).** `"itemGone"`, on a custom effect's `endsWhen` or any
  row's `metadata.endsWhen`, ends an effect, on whichever creature it landed, once the item that gave it is unequipped
  (`system.active` false), needs an attunement it no longer has (`system.attunement` "required") or leaves its creature
  (deleted, dropped, handed over). The item is the gear that brought the Action (`grantedBy`), else the Item the Action,
  the automatic Trigger or the reaction is on; `withCarrier` names it as `metadata.fromItem` when the Action is read, deep
  (a Trigger's Action inside an effect too), and `endEffectsWithItem` ends them on the active GM (`event.data.endedBy` is
  "itemGone"). Example, a cloak that keeps a ward up: `{id: "ward", type: "effect", name: "Ward", duration: {value: 8,
  units: "hours"}, endsWhen: ["itemGone", "sourceDies"], ruleElements: [...]}`. The Builder's endings list has it. Limits:
  one less of a stack is not gone until the last, so a consumable's own effect should not have it; an Action no Item
  carries (an effect's own Trigger given by hand) names none and never ends this way; effects already lying when an item
  gains it do not change; a creature deleted whole takes its items without ending what they gave others.
  The converter gives it to what SRD gear does for its wearer "while wearing" it (`usedWhileWorn`: Winged Boots, Cloak of Invisibility).
- **Ending when its giver dies (2026-11-21, wave D, S2).** `metadata.endsWhen: "sourceDies"`, one more value of the
  same key as `"damaged"` and `"leavesArea"`, ends the effect, on whoever holds it, once the creature that gave it
  dies (dying-and-death.md, "What ends with a death"). The dying adapter reads only this value.
- **One list of endings (2026-11-22, wave E B4, S4).** A custom effect's own `endsWhen` and any row's
  `metadata.endsWhen` (a condition row's root `endsWhen` is moved there as it is normalized, 2026-12-25) are one key in two places, with one list of values, `EFFECT_ENDS_WHEN` (action-definitions.mjs:
  the attack, save and check endings above, `damaged`, `leavesArea`, `sourceDies`). Each place takes a string as
  before, a `{when}` object, or a list of them, so one effect can end several ways: a condition that ends when its
  creature takes damage or its giver dies (`metadata.endsWhen: ["damaged", "sourceDies"]`, a homebrew sleep curse), a
  mark that ends when attacked or when its creature saves (`endsWhen: ["attacked", {when: "saves"}]`).
  - **One reader.** `effectEndings(effect)` (helpers/effect-sources.mjs) gives `[{when}]` from both places, for an
    applied ActiveEffect (`flags.wildpath.conditionEffect`), a resolver entry (`{definition, metadata}`) or a definition
    row; `endsOn(effect, when)` gives the matching entry or null. Every ending reader asks it: the runtime's
    `endEffectsWhenAttacked`, `endEffectsWhenSaved`, `endEffectsWhenChecked`, `endEffectsWhenDamaged` and the
    rays' `attackSpentSource`, the sheet check's used-up help (documents/actor.mjs), the dying adapter's `sourceDies`
    and the pipeline's `landedEffects`. So an ending is honoured in either place (a custom effect's own
    `endsWhen: "damaged"` too).
  - **Validation.** Both places are checked against the list (`metadata.endsWhen` for the first time; every value in
    shipped data is on it), each list entry at `<path>.<index>`. An object's keys other than `when` are refused until
    an ending reads them (wave E's later slices add `actions`, `status`, `of`, `feet` and `willing`). The
    normalizers keep a list or object whole (it was turned into a string).
  - **Resolutions remembered.** `landedEffects` now stamps `metadata.resolutionIds` on every effect with an ending
    in either place (it was a `"damaged"` metadata ending or a custom effect's own `endsWhen`), so an Action never ends
    what it has just applied, whichever place holds the ending. A `leavesArea` or `sourceDies` row now carries the
    stamp too, which nothing reads for them.
  - **`leavesArea` in any form (wave E A16).** The areas adapter's `leavesArea` reader (areas.md "Leaving") and the
    area trigger validation (no refined targets, none on `area.ended`) ask `endsOn` too, so `leavesArea` is valid and
    honoured in a list, as `{when}` and as a custom effect's own `endsWhen`, as every other ending is: a homebrew bog's
    Restrained that ends when hurt or out of it (`metadata.endsWhen: ["damaged", "leavesArea"]`), a custom Mired held
    only while in it (`endsWhen: "leavesArea"`). It takes no `actions`.
- **Endings an Action brings about (2026-11-23, wave E B18).** Four values join the list, and an ending object may be
  narrowed to some Actions.
  - **`damages`**: its creature's Action dealt damage above 0 (Temporary Hit Points lost count, Q23) to a creature
    other than itself (a wound's own turn damage runs as its bearer and is not counted). **`forcesSave`**: its
    creature's Action made another creature roll a save. **`acts`**: an Action its creature used (`used`: not a
    Trigger's or a lasting area's run). The runtime's `endEffectsOnActing` (afterCompleted, after
    `endEffectsWhenDamaged`) ends these on the acting creature; damage and saves from its automatic runs count too
    (Q152 (a) default), a cast only when it used it. **`healed`**: an Action raised its creature's Hit Points
    (`healing` and `durabilityHealing` plans' `appliedAmount` above 0; Temporary Hit Points are no healing), ended by
    `endEffectsWhenHealed` beside it, whoever healed.
  - **`actions`** (`{when, actions: <predicate>}`): the ending counts only for an Action whose tags match, the tags
    an `action.completed` event carries (`actionCompletedEvent`: `actionTags` plus `cast` for a spell cast that is
    not a follow-up, so moving Moonbeam is no cast, `slot` and `metamagic`). `endsOn(effect, when, tags)` evaluates
    it; without tags a narrowed ending never matches. Every Action ending takes it (the attack, save and damage
    endings, `damages`, `forcesSave`, `acts`, `healed`: `ACTION_ENDINGS`); validation refuses it elsewhere (`checks`,
    since a check rolled from the sheet has no Action, `leavesArea`, `sourceDies`) and checks it as a predicate.
    An attack ending (`attacks`, `hits`, `attacked` and its kin) also reads what the attack shows (`attackEventTags`:
    `melee`, `weapon`, `weapon:<id>`, ...), so it takes the same words as the damage rule beside it.
    The rays' `attackSpentSource` reads it against the attack's own tags (its configured definition and choices, so a
    Subtle cast has no `component:verbal`), so an Invisible's Advantage is spent by the first ray only when its ending
    counts for that attack. shortcut: the rays' tags have no `slot` (the payment is not resolved yet).
  - A move is no Action (it has no ActionDefinition), so it ends no `acts` effect. A cast a counter stopped is still
    cast (Q97 (b)): `afterActionCancelled` runs the `acts` ending with `counteredCastEvent`'s tags (`cast`,
    `countered`), so a countered Verbal cast ends Hide's Invisible; it dealt nothing, so `damages` and `forcesSave`
    are not read.
  - **Uses.** 2024 Invisibility: `["attacks", "damages", {when: "acts", actions: {tagsAny: ["cast"]}}]` (the
    converter writes it since wave E C8, on its SRD copies, the Potion, the Dust, One with Shadows and Sanctuary's
    Warded). The common Hide's Invisible: `["attacks", {when: "acts", actions: {tagsAll: ["cast", "component:verbal"]}}]` (common-actions.mts; its converted copies, Cunning Action's Hide, get it on the
    next SRD reconvert). Eldritch Strike's mark spent only by a spell: `{when: "savedBySource", actions: {tagsAny:
    ["spell"]}}` (the converter writes it, so a Topple's save leaves the mark). A wound "until a spell restores Hit Points to it": `{when: "healed", actions: {tagsAny:
    ["spell"]}}` (the Bearded and Horned Devils', converted since wave E C8). Other uses: a homebrew ward that ends once its creature makes a foe save (`forcesSave`), a blessing
    lost on a ranged attack only (`{when: "attacks", actions: {tagsAny: ["attack:ranged"]}}`).
  - Each is spared by the Action that applied it (`metadata.resolutionIds`, stamped on every effect with an ending),
    so casting Invisibility or Hiding does not end what it just gave.
  - A reaction's Action (an Opportunity Attack is a child of the move, a Shield cast inside an attack) ends them too:
    `afterChildCompleted` runs the same `endEffectsAfterAction` on the child's own state. It counts as used (`acts`) when
    it is a spell cast or costs its Reaction (`reactionUsed`), not when declined nor as a free rider on its own hit.
    The damage of an attacker's rider spares what another rider on the same hit gave (Knock Out, then Ammunition of
    Slaying's Force): `endEffectsWhenDamaged` reads its parent's id too, unless it has an attack of its own.
  - Hit Points regained without an Action (Hit Dice, a rest, a sheet edit; not from 0, which wakes nobody) end a `healed`
    effect too (`WildPathActor#endHealedEffects`, by the client that wrote them), but not one narrowed by `actions`.
- **Ending on damage from its giver's side (2026-12-27).** `damagedByAllyOfSource` ends an effect as `damaged` does, but
  only when the Action's source Token is the creature that gave it or an ally of that giver by disposition (a charm:
  "until ... you or your allies damage it"). A trap, a fall and the creature's own damage leave it, and it takes `actions`
  as every Action ending does. shortcut: allies are told by the giver's Token on the Scene of the damage, so with the giver
  on another Scene only its own damage ends it. The Builder's endings list has it, and the converter
  writes it for that wording (`endsOnDamageOf`'s `allies`: Charm Person, Suggestion, a Rod of Rulership).
- **Endings on a creature's state (2026-11-28, wave E B19).** Three more values join the list; none is narrowed by
  `actions` (no Action brings them about).
  - **`temporaryHealthGone`**: its creature's Temporary Hit Points reach 0. `WildPathActor#_onUpdate` ends them on the
    client that made the update (the single writer, as a `temporaryHealth: "form"` transformation reverts), not on a
    transaction's rollback setting the pool back (`wildpath.rollback`), whose Action's effects go with it. An Action's
    damage to a target (its update flagged `wildpath.endsAfterCommit`) ends them in its transaction's `afterCommit`
    instead (`actor.endTemporaryHealthEffects()`), so a rolled-back Action never ended them.
  - **`{when: "statusEnds", status, of?, early?}`**: its creature (`of: "self"`, the default) or its giver (`of: "source"`) has
    none of `status` (a status id or a list) any more. `status` is required, and `status` and `of` are refused on any
    other ending. Vitality of the Tree's ally's pool "when your Rage ends" is `{when: "statusEnds", status: <the Rage's
    status>, of: "source"}`, since the ally never rages; a homebrew aura's blessing "while its bearer is Hidden" is
    `of: "self"`. `early: true` ends it only when the status went before its own time was up: an effect whose duration ran out
    (`duration.remaining` at 0 as V14 deletes it) leaves it. Flesh to Stone's Petrified watches the spell's marker so, and stays
    for good after the whole minute. Whether it has the status is not checked as the effect lands, so one applied in the same batch as its status is
    not ended before the status arrives; but a creature immune to every `status` its own watcher names is not given the
    effect (`needsImmuneStatus`: Fear's Fleeing on one immune to Frightened).
  - **`sourceAway`**: its giver and its creature are on different planes (`planeOf`: Ethereal, or Banished's plane of
    its own). An Aboleth's charm "until the aboleth dies or is on a different plane" is `["sourceDies", "sourceAway"]`;
    a homebrew bond that holds only while both are on one plane is the same.
  - **The status watcher** (`endEffectsOnStatusChange`, the runtime; active GM, on `createActiveEffect` and
    `deleteActiveEffect`): a deletion that leaves its creature without one of that effect's statuses ends its own
    `statusEnds` effects (`of: "self"`) and, on any creature, the ones it gave (`of: "source"`) watching one of the
    statuses it took, once none of theirs is left (losing Prone ends no Rage watcher), so a Rage replaced by a new one
    (`raging` kept) ends nothing; one batch removing two statuses ends each watcher once; a plane status (`plane` or `removes`
    on WILDPATH.CONDITIONS) coming or going ends the `sourceAway` effects it gave whose creature is now elsewhere, and its
    own whose giver is. It skips a rollback's or replacement's deletion (`wildpath.ended: false`) and a rollback's
    restore, which the condition commit resolver now creates with `{wildpath: {rollback: true}}`.
    shortcut: a status lost by disabling its effect, or with a deleted Item's effect (V14 raises no deleteActiveEffect
    for it), ends nothing.
- **Temporary Hit Points given and taken back (2026-11-28, wave E B19).** An effect's `amount` takes a third source,
  `{temporaryHealth: true}`: the Temporary Hit Points its Action gave that creature, the pool its healing plan set
  (`temporary.to`) where that raised it, else 0 (a larger pool already there stays, and its Action gave none). Unlike a
  drain's, an amount of 0 still lands, so its ending can watch the pool it did not raise. `amount` holds exactly one of
  `damage`, `formula` and `temporaryHealth`. `temporaryHealthVanishes: true` (a custom effect's, needing
  `amount.temporaryHealth`) makes any ending of it (not a rollback or replacement) clear its creature's Temporary Hit
  Points when they are no more than `amount.value`, on the active GM (the status watcher). Same shortcut as a
  transformation's: a smaller pool gained since from elsewhere is cleared too. Armor of Agathys is `{endsWhen:
  "temporaryHealthGone", amount: {temporaryHealth: true}, temporaryHealthVanishes: true}` beside its healing; Vitality
  of the Tree's ally's pool adds the `statusEnds` above. Another use: a homebrew ward whose rules read its pool as
  `{type: "context", path: "amount"}` (a +1 AC per 5 given). Not converted yet: no SRD document says it (content-packs.md, wave E C8).
- **Ending by distance (2026-12-25).** `{when: "sourceFar", feet: N}` (`feet` required, above 0): the effect ends once
  its creature and its giver are more than N feet apart, judged as either ends a move of any kind (a walk, a push, a
  teleport), height counted, on the active GM (the runtime's `endEffectsBeyondGiver`, after carry has brought along whom
  the mover carries and a teleport has set down whom it takes along; not while either is already on another move, whose end
  judges it). Both need a Token on the mover's Scene, else nothing is judged; with several Tokens the nearest two count. An
  effect landing on a creature already farther away lasts until one of them moves; a move on a gridless Scene ends nothing.
  `effect.ended` reads `endedBy: "sourceFar"`. The Builder keeps it as written (Advanced tab), since it needs its feet. A
  homebrew leash of light is `endsWhen: ["sourceDies", {when: "sourceFar", feet: 60}]`.
  `{when: "turnEndFar", feet: N}` (2026-12-29) is judged only as its creature ends a turn (`endEffectsAtTurnEnd`): it may
  stray and come back.
  `"turnEndOutOfSight"` (2026-12-30) is judged then too: walls keep it from seeing its giver, or its giver is on another Scene
  (`effectSourceOutOfSight`, foundry-v14-fear.mjs), as a Nalfeshnee's Horror Nimbus asks.
- **A mark ending by what its giver does (2026-12-29).** `"sourceAttacksOther"` ends it once its giver has attacked a
  creature other than its own, hit or miss, on any turn (`{when, actions}` narrows it to some attacks); an attack that has
  just given it does not. `"sourceTurnWithoutAttack"` ends it as its giver ends a turn, the one it was given in too, without having
  attacked its creature in that turn, before or after giving it; the creatures attacked are kept on the giver
  (`flags.wildpath.attackedTurn = {turn, actors}`). Outside combat no turn ends. A homebrew duelist's mark is
  `endsWhen: ["sourceAttacksOther", "sourceTurnWithoutAttack"]`.
- **Ending by place (2026-12-25).** `{when: "place", where: <predicate>}` (`where` required): the effect ends once its
  creature finishes a move of any kind where `where` holds, on the active GM (`endEffectsByPlace`). `where` reads what
  its Token stands in: `inSunlight`, `inBrightLight`, `environment.<tag>`. A homebrew hood of dusk is `endsWhen: {when:
  "place", where: {equals: {path: "inSunlight", value: true}}}`; leaving water is `{not: {equals: {path:
  "environment.water", value: true}}}`. The Builder's list has Bright Light, sunlight and leaving water, and keeps any other as
  written. A condition's own definition may carry `endsWhen` for every instance of it (`WILDPATH.CONDITIONS.burning`:
  `environment.underwater`). shortcut: a light carried up to a creature that stands still does not end it, nor does landing already there.
- **Ending only when its item is lost (2026-12-25).** `"itemLost"` is `itemGone` without the unequipping: it ends once the
  item needs an attunement it no longer has or leaves its creature. Its Builder ending is beside `itemGone`'s.
- **Ending when Incapacitated (2026-12-27).** `"incapacitated"`, or `{when: "incapacitated", of?}`: its creature (`of: "self"`,
  the default) or its giver (`of: "source"`) gets a condition that ends concentration (`endsConcentration`: Incapacitated and
  those that include it, Dead too, so no `sourceDies` is needed beside it). Read on the active GM as that condition is
  created (`endConcentrationOnIncapacitation`), after what the creature sustains ends. Not judged as the effect lands. The
  Builder offers both. `status: <a condition id or a list>` narrows it to those (Warding Bond's `["unconscious", "dead"]`, its
  caster at 0 Hit Points), and `where: <predicate on its creature>` (2026-12-30) to while that holds: a Rage ends so
  `where: {not: {hasFeature: "persistent-rage"}}`, and whatever its barbarian has by `status: ["unconscious", "dead"]`; Turn Undead's conditions are `of: "source"`; a homebrew
  puppeteer's strings would be too.
- **Ending off its mount (2026-12-28).** `"dismounts"`: the effect ends once its creature no longer rides any mount, however
  the ride ended (companions.md, Mounts), on the active GM (`endEffectsOffMount`). Not judged as the effect lands: the
  Action's `eligible: {equals: {path: "ridesSource", value: true}}` (targeting.md) keeps it to a rider. The Nightmare's Confer
  Fire Resistance uses both; a homebrew war saddle's "+1 AC while mounted" would use the ending.
- **Ending with a deleted Token (2026-12-27).** On the active GM's `deleteToken`, unless the Token went to another Scene
  (`replacements`), the runtime's `endWithDeletedToken` lets its creature go. An unlinked Token's creature is gone, so what it
  sustains ends, its lasting areas and summons through the markers that went with it, then its areas with an
  `endsWhen`, then the effects it gave with a `sourceFar` or an `incapacitated` `of: "source"` ending (a Grapple). An effect
  without either stays (a curse). A linked one's creature lives on: with no Token left on that Scene, only the `sourceFar`
  effects it gave end, except on a creature it stands together with on another Scene. shortcut: undoing the deletion brings
  none of it back. shortcut: a duplicated Scene's Tokens keep their ids and an effect names its source Token by id, so while
  both Scenes have an unlinked Token of that id, deleting either ends nothing.
- **Ending on a move, and an ending's cause (2026-11-28, wave E B20).**
  - **`{when: "moves", feet?, willing?}`**: its creature moved. With `feet` above 0 (2026-12-25), it ends at the step that
    brings the feet its creature walked with it this turn to that many, inside a long move too, so two 5-foot moves end a
    10-foot effect; each turn (of anyone) counts from 0, and outside combat each move does. Without `feet`, its creature
    finished a move (`movement.completed`, or
    `movement.interrupted` for what it walked), on the active GM (the runtime's `endEffectsWhenMoved`, on the
    `wildpath.automationEvent` hook beside carry's). Each step (`movement.transition`) is counted on WildPath's grid
    (`fieldDistance`, so a diagonal step is 5 feet and Difficult Terrain does not count double) for the effects its
    creature has as it lands, before the reactions and areas it sets off; an effect must have seen at least one step. So an effect applied mid-move (an area entered that stops the move, an opportunity
    attack's Booming Blade) counts only what was walked after it. `willing: true` counts only its own move (`movementKind:
    "voluntary"`), not a push, pull or teleport. Validation refuses `feet` and `willing` on any other ending. Uses:
    Booming Blade's "willingly moves 5 feet or more" (`{when: "moves", feet: 5, willing: true}`), Evasive Footwork's
    "until you stop moving" (`{when: "moves"}`), a homebrew snare that holds until its creature moves 10 feet.
  - **`endedBy`**: every ending's deletion passes its cause, the `when` that ended it (`{wildpath: {endedBy}}`, the
    runtime's `endEffects`, one deletion per ending when one batch ends effects several ways; the dying adapter's
    `sourceDies` and `WildPathActor`'s `temporaryHealthGone` too). The dispatcher's `onEffectDeleted` gives it to
    `effect.ended` Triggers as `event.data.endedBy` from whichever client deleted it, so an ending a player's client
    commits (a potion's `healed`, a sheet check's `checks`) keeps its cause: only an owner of the effect, who could
    delete it anyway, can delete it naming one. Booming Blade's thunder is an `effect.ended` Trigger on its effect
    with `triggerPredicate: {equals: {path: "event.data.endedBy", value: "moves"}}`, so its duration running out or a
    hand deletion sets nothing off; a homebrew curse that bursts only when it is healed away reads `"healed"` the same
    way. A repeated save's success passes `"repeatSave"` (2026-12-27: a Harpy's 24-hour immunity). An expiry, a
    concentration ending or a hand deletion has no `endedBy`.
  - shortcut: the feet walked this turn are kept in the GM's client, so a reload forgets them; a move without tactical anchors
    (gridless) ends nothing; a GM changing mid-move counts only the steps the new GM saw. The areas adapter's
    `leavesArea` (lane A) passes none yet. Not converted yet: no SRD document says it (content-packs.md, wave E C8).
- Live (two browsers, 14.369):
  - QA Caster's Grapple: the Bandit Captain saved with Agility (+7), not Might.
  - A Huge Hill Giant could not be grappled.
  - With Exhaustion 2, Dash took QA Caster's 20 ft to 40.
  - QA Fighter Helped against the Captain; QA Caster's Dagger rolled 2d20kh and the help ended.
  - QA Fighter assisted QA Caster's Athletics: a Stealth check rolled 1d20, then Athletics 2d20kh, which used it up.

Shortcuts:
- Disengage stops the common Opportunity Attack, but not a movement reaction a creature's own content defines.
  Being pushed or teleported out of reach provokes none (2024).

With the `bonusActionShove` world setting (Baldur's Gate 3, off by default) both Shoves cost a Bonus Action; the bar
and the authority build them alike. Live: with it on, Player1's Shove: Push spent QA Caster's Bonus Action and left
its Action.

Help covers the 2024 attack assist; Help (a check) the other half. Live (two browsers): Player1's Help on the Bandit Captain, then an Unarmed Strike while Prone, rolled `1d20 + 1`
(the advantage cancelled Prone's disadvantage) and Distracted ended.

**Dip** (Baldur's Gate 3, `dipWeapons`, off by default). `dipsNear` (`adapters/foundry-v14-dip.mts`) lists the damage types to dip
in within 10 feet (lit Torches, Candles, Lamps and Lanterns are converted with it): a lasting area's `persistence.dip` (without it, fire or poison its triggers deal; none hidden from players), a
condition's `dip` (Burning) or an effect's `metadata.dip` on a creature there, and the creature's own equipped gear with
`system.dip`. No name is read. The bar and the authority both look, so the client names only the weapon and, of several sources,
which. The effect is an `ExtraDamage` on `weapon:{{weapon}}` for the rounds `WILDPATH.DIPS` gives the type (fire 1d4 for 3,
poison 1d4 for 10, any other as fire), and a move that ends underwater ends it. shortcut: one dipped weapon at a time; a poison
has no save, and its damage does not grow with the source. Not checked live.

**Weapon actions** (Baldur's Gate 3, `weaponActions`: `off`, `characters` or `all`; off by default; 2026-12-30). `WILDPATH.WEAPON_ACTIONS`
(config.mjs) is the whole list, one row for each: `name` and `hint` (lang keys; the hint is what its button's tooltip says it does), `img`, `when` (a predicate on the weapon's tags: `melee`,
`ranged`, `category:martial`, `base:longsword`, its properties, `damage:slashing`, `reach`, `mastery:topple` for the mastery in use),
`reach` (feet its attack reaches farther) and `action`, laid over the weapon's own definition. No code knows a row by name, so another
module adds one by adding an entry. `helpers/weapon-actions.mts`:
- `weaponActionIds` lists `weapon:<row>:<Item id>` for each attack with a weapon its creature is proficient with (`attackProficient`; a
  creature with no recorded weapon training is, as for its attack bonus). Improvised weapons and Unarmed Strikes have none.
- `weaponAction` builds one, for the bar and the authority alike (`common:weapon:<row>:<Item id>`): the weapon's definition id, flags and
  rules stay, so masteries, Dip and magic count (`weaponItem`: `weaponUsed` gives the weapon wherever an Action's Item is asked for), and
  it costs what the attack costs, so Extra Attack can pay for it. Cleave's extra attack can be one, but not one on an area. A `save` without a `dc` has 8 + the attack's ability modifier + Proficiency Bonus; an `area` without a `size`,
  the weapon's reach.
- Its use is a pool of its creature, `weapon-action.<row>` (1, `shortRest`), one for all its weapons and their forms. `weaponActionGrants`
  gives it to `getGrantedResources`; `pruneActorPools` keeps a pool still granted, and a spent one is until a rest, though its weapon is
  gone. The setting, a creature's training, a rest and a world starting with the setting on give and take them (`syncItemRecords`).
- The bar shows them as small buttons beside the weapon (`weaponActions` of its entry; with a counter chosen, only those that spend it) and leaves their pools out of its counters. Of a
  weapon with several forms each stands once: beside its two-handed attack while its creature can use that (no Shield), else beside the
  first form that has it. The sheet lists the pools.
- Bleeding Cut gives an effect of its own named Bleeding (1d4 at its creature's turn start, 3 rounds), not the condition, which deals 1.
- The common Opportunity Attack has `weaponItem` too, so one used from the bar counts Dip, magic and masteries as one answered at a step does.

**`save.onHit: true`**, on an Action with an attack: only those the attack hit roll the save, after it; when it hit nobody the save's
result is empty. An effect or push with `saveOutcomePolicy` or `on` follows the save, one without follows the hit. Damage that names
no save policy is not halved. Raw definitions only: the Action Builder has no field for it.

With the `helpRevives` world setting (Baldur's Gate 3, off by default) Help on another creature at 0 Hit Points, stable or
not, is healing of 1 instead (`HELP_UP`, `isDowned`), refused on a hostile one. Completed, it ends the creature's Prone, what can be put out and each
hold another may free it from (`metadata.endsEffects`, `endEffectsWhenEscaped`). An Item's own Help was
written by the converter and keeps the common rule. `commonActionRules(settings)` reads all such settings for the bar and
the authority.

Not yet: Magic (a spell or magic item's own Action already is one).

**An Item's Action that takes common actions (2026-11-14).** A utility activity that takes common actions is those
actions' own rules at the activity's cost (`commonActivity`, `commonRules`): Dash's effect, Hide's check, Help's
Distracted. The converter finds them in this order:
- its identifier and activity name (`COMMON_BY_TEXT`: several at once, as Step of the Wind; `COMMON_CHOICES`: one Action
  each, as Nimble Escape), then an activity named Dash, Disengage, Dodge or Hide;
- else, for an activity with no effects of its own, its own text (`commonRead`): the activity's paragraph
  (`activityText`, "Use an Object. Take the Utilize action"), or a lone activity's whole text. A sentence there that
  takes "the Dash, Disengage, or Hide action" (one Action each), "the Disengage and Dash actions" (all at once) or "can
  Hide as a bonus action" is read when its lead-in is "As a Bonus Action", "On its turn (in combat)" or a "While" the
  converter knows, its subject is its user ("you", "it", "the spirit", a `[[lookup]]`), and the clause ends there. So
  "takes the Dash action and moves away", "the Utilize action to pour it" or a "When you activate your Rage" timing are
  never read.
- A known "While" (`COMMON_WHILE`) is its `requires`: "in Dim Light or Darkness" is not in Bright Light; "in an area
  that is lightly obscured" (Nature's Mantle) is `obscured` lightly or heavily (Q59, Q118 (a) default); "while your Rage
  is active" is that feature's effect (`hasCondition: "raging"`). An unknown one leaves the activity by hand. A tabled
  activity's paragraph gives its `requires` the same way (Rage of the Wilds' Eagle).
- An Action that is Hide alone carries Hide's own place requirement (`withCommonRequires`): the mantle's "While" of
  obscurity replaces it, relaxing Hide to Lightly Obscured (Q118 (b) default: only the mantle relaxes it); any other
  "While" is added to it (`all`), so Shadow Stealth's Dim Light (only Lightly Obscured) still needs darkness or cover. A
  Hide again as a Bonus Action (Expeditious Retreat's wording) keeps it beside its marker. An Action of several (a Weretiger's Prowl: a move, then Hide) does
  not carry it, so the move is never gated by it.
- Help is the attack half (`help`). In a 2014 text its check half is another Action at the same cost, "<name> (Assist)"
  (`HELP_CHECK`, 2014 Help by Q119 (a)'s default: another creature, not a foe, at any distance, has Advantage on its next
  ability check of any kind until the start of the helper's next turn), carrying `flags.wildpath.turnEndOffer: true`, so
  it is offered as its creature's turn ends while its cost is unspent (Q61; combat-timeline.md). A 2024 text's would be
  the common Assist, built per creature from its skills, so it is noted by hand, as is "or take the Magic action to use a
  magic item" when it costs no Bonus Action (Fast Hands' own is `magicItemChoice`, Q63). The notes start
  `common action:` (a real gap in the census).

**Escape (2026-10-19).** A Grappled or Restrained condition keeps its escape DC in
`flags.wildpath.conditionEffect.metadata.escapeDC`, from the effect row's `metadata`. A Grapple stores the grappler's
8 + Might modifier + Proficiency Bonus; converted monsters and items store their own (content-packs.md). The bar
offers Escape only while the creature has one. The check uses its better skill, and a success ends that hold alone with
a removal row (`levels: -1`) naming its effect (`metadata.effectId`), so another source's hold keeps it held (Q19 (a)).
Of one condition's holds (one per source, Q19) only the highest DC's is escaped (Q19 (a)). Held by a Grappled and a
Restrained, a required choice (`hold`) asks which, the higher DC preselected, the Grappled among equals (Q93 (a) default): each option keeps its own removal row (`keep-effect`) and sets its check
(`set-check`). Free does the same over the holds another creature may free it from.
- **A hold's own escape (2026-11-07).** Four more optional `metadata` fields, all additive:
  - `escapeSkills: ["athletics"]`: the only skills Escape may roll, its better one (Web, Entangle, Iron Bands:
    "a Strength (Athletics) check"). Without it, the better of Athletics and Acrobatics, as before.
  - `escapeSkillDCs: {athletics: 20}` (2026-12-28): a DC of its own for some of `escapeSkills`, the others keeping `escapeDC` (a
    Chain slipped by Acrobatics DC 18 or burst by Athletics DC 20). Escape and Free roll the skill with the best chance.
  - `escapeDC: "save"`: the DC of the save that applied it ("against your spell save DC"). The pipeline's effect
    stage writes the number that save resolved to (`landedEffects`). One never resolved is no escape.
  - `escapeDC: {valueExpression}` (2026-12-30): a DC of its user's where the Action has no save (a Freezing Sphere's water
    freezing around its swimmers), a number once it lands, as a `repeatSave.dc` is.
  - `escapeEndsAll: true` ("On a success, the spell ends": Ensnaring Strike): a successful Escape also ends the
    creature's other effects from the same Action and source (`effectGroupKey`, as repeatSaveGroups). Escape names their ids in
    `check.endsEffects`, and the runtime deletes them once its check succeeds (`endEffectsWhenEscaped`).
  - `escapeByOthers: true` ("the target or a creature within 5 feet of it", "freeing itself or another creature":
    a Net, the Falling Net, Iron Bands, Ensnaring Strike): another creature may make that same check for it. The
    common **Free** is Escape's definition with a single target within 5 ft instead of itself (`commonAction(actor,
    "free", {target})`, the user's first target on the bar, the intent's first target on the authority). The helper
    rolls its better allowed skill against the hold's DC; the removal row and `check.endsEffects` act on the target,
    and `endEffectsWhenEscaped` deletes them from the Action's target (the creature itself for Escape). Without the
    field only the held creature may act (Web, Entangle, a Grapple). Shortcut: 5 ft, not a longer helper's reach.
    A creature Charmed by the held one may still free it: the runtime's Charmed refusal counts a row that only takes
    a condition off its target (`levels` below 0) as not harmful.
  - **2026-12-25.** `escapeSkills` also takes ability ids, each a plain ability check with no proficiency (`["might"]`, or
    `["might", "athletics"]` for the better). `escapeDC: "none"` takes the Action and no check. `escapeByOthers: "only"` lets another
    creature within 5 feet end it (Free) but not its own creature (Escape), so a sleeper a neighbour shakes awake is
    `{escapeDC: "none", escapeByOthers: "only"}`. Any other value of the three is refused.
  - The Action Builder shows none of the four fields yet (a builder gap), and shows no escape DC field for `"save"`
    (a number field would submit it empty and drop it), so an edit keeps them.
- **Any effect can be a hold (2026-11-23, wave E B15).** Any enabled effect whose metadata has a finite number `escapeDC` (not null, "" or a string) is a
  hold, not only a Grappled or a Restrained: any condition (a Cloaker's Blinded) or a custom effect (`type: "effect"`,
  a Net with no status of its own). The keys are the same optional `metadata` fields above; nothing new is stored.
  - **Kind.** A hold's kind is its condition, else the effect itself: of one condition only the highest DC is escaped
    (Q19 (a)), while each custom effect is its own hold (Q93 (d): one effect per Action), so two custom holds are both
    offered in the `hold` choice, labelled by the effect's name.
  - **Ending a custom hold.** No removal row can name it, so it has none: its own id goes first in `check.endsEffects`
    (before its `escapeEndsAll` group), which `endEffectsWhenEscaped` already deletes on a success. One custom hold
    gives an Escape with `effects: []`; with several holds its option keeps no row (`keep-effect` drops the others')
    and its `set-check` carries the `endsEffects`.
  - **`check.escapes`** is the condition escaped, else `null` (a custom hold), so a predicate on `check.escapes`
    (Powerful Build's `grappled`) never matches one.
  - **A barred attempt (`escape:<Action id>`).** The attempter (the creature for Escape, the helper for Free) asks its
    Forbids about the common action with the tag `escape:<the hold's metadata.actionDefinitionId>`; a hold it is
    barred from is left out, so a lockout effect (`Forbid {actions: {tagsAny: ["escape:action:iron-bands"]}}` on the
    one who failed) bars that creature from that hold alone. A Forbid that bars the Action without the tag (a
    `check` Forbid) leaves every hold, so the bar shows Escape as forbidden rather than gone. The built Escape or Free
    carries the remaining holds' `escape:` tags, which the runtime's own Forbid check and any predicate read.
  - Other uses: a homebrew Sticky Glue trap (a custom Slowed effect, DC 13), a creature's Blinding Cloak (Blinded,
    `escapeByOthers`), a curse escaped by Arcana.
  - Behaviour change: a condition other than Grappled or Restrained carrying `escapeDC` was ignored before and is a hold
    now. Since wave E C7 the converter writes `escapeDC` on any effect whose wording gives an escape check (a
    Cloaker's Blinded, a Bearded Devil's wound, Maze's Banished), not only on Grappled and Restrained.
- **What an attempt adds: `escapeAdds` (2026-11-23, wave E B16).** An optional hold `metadata` key,
  `escapeAdds: {escape?: {effects?, sourceDamage?}, free?: {effects?, sourceDamage?}}`: what Escape (`escape`) or Free
  (`free`) adds when it is used on that hold. `effects` are ordinary effect rows; `sourceDamage` is the Action's
  ordinary damage to its own user ("Damage to its own source", action-resolution.md), rolled on any outcome.
  ```json
  "metadata": {"escapeDC": 12, "escapeByOthers": true, "escapeAdds": {
    "free": {"sourceDamage": [{"id": "puller", "expression": {"type": "dice", "number": 3, "faces": 6}, "damageType": "acid"}]},
    "escape": {"effects": [{"id": "lockout", "type": "effect", "name": "Locked Out", "appliesTo": "source",
      "checkOutcomePolicy": "failure", "duration": {"value": 24, "units": "hours"}, "ruleElements": [{"schemaVersion": 1,
      "id": "lockout", "type": "Forbid", "data": {"actions": {"tagsAny": ["escape:action:iron-bands"]}}}]}]}}}
  ```
  - **One hold.** Its rows are appended to the built Action's `effects` and its damage is its `sourceDamage`.
  - **Several holds.** Each hold's rows get its option's id as a prefix (`escaped-1:lockout`), are listed in the
    `hold` choice's `keep-effect` and kept by that option (its `keep` map); its damage is that option's
    `add-source-damage`. So only the chosen hold's extras apply.
  - **Validation.** Validation checks the rows and damage as an Action's own, at
    `effects.<n>.metadata.escapeAdds.<escape | free>.<effects | sourceDamage>.<n>`. Other keys at either level are
    refused. The authority validates the whole built Escape or Free too, so a row that became invalid refuses it.
  - **Trust.** It lives in the held creature's effect flags, the same trust as `escapeDC` and a Trigger row on an owned
    effect (the alternative, reading the source Item, fails once the Item is gone: a used Net, a dead cube).
  - Uses: a Gelatinous Cube's puller taking acid on Free (Q147 (a) default: every attempt); Iron Bands' lockout, a
    failed try barring its attempter from that hold for a day (Q147 (b) default: barred rather than failed); a
    homebrew trap whose escape attempt leaves the escapee Prone, or a cursed chain that drains its escapee.
  - shortcut: the lockout bars the attempt rather than letting it fail automatically.
  - shortcut: the tag is the hold's Action id, so two holds from one Action share a lockout.
- **The Item a hold came from: `escapeItem` (2026-11-28, wave E B24).** The optional hold `metadata` key
  `escapeItem: "destroy"` destroys the Item that gave the hold once a creature escapes it or is freed from it (Iron
  Bands: "on a successful check, the item is destroyed").
  ```json
  "metadata": {"escapeDC": 20, "escapeSkills": ["athletics"], "escapeByOthers": true, "escapeItem": "destroy"}
  ```
  - **Carried.** Escape and Free read the hold's origin (`flags.wildpath.conditionEffect.originRef`, else the effect's
    `origin`: the uuid of the Action Item that applied it, on its giver) into their check as
    `check.escapeItem: {outcome: "destroy", origin}`; with several holds only the chosen hold's `set-check` carries it.
    A client never supplies it, as the authority builds the common action, and the runtime honours it only on that
    built action (its uuid `common:escape` or `common:free`), never on an authored Action's or a Trigger's check.
  - **Applied.** On a successful check, `endEffectsWhenEscaped` (the runtime's afterCompleted, the active GM) calls
    `destroyOriginItem` (`foundry-v14-item-outcomes.mts`): `owningItem` walks up from the origin Action to its gear
    (Throw Bands to the bands), `destroyOne` takes one away (deleted at none), and one chat line says so. The Item is
    its giver's, never the escaper's. An origin with no Item (a common action's or a Trigger's inline hold) or one the
    client cannot update is told to the GM (`ItemOutcomeFailed`). A failed check does nothing.
  - **Validation.** Only `"destroy"` is accepted, at `effects.<n>.metadata.escapeItem`. An effect from before the key
    has none, so nothing changes.
  - Other uses: a homebrew snare or bola that breaks once escaped, a summoned chain whose conjuring Item crumbles when
    its prisoner slips it.
- **Leaving a hold by moving: `escapeMove` and Slip (2026-11-29, gap-analysis escape-move).** The optional hold `metadata`
  key `escapeMove: {feet, sourceDead?}` lets its creature leave that effect by spending `feet` of movement instead of an
  Action and a check ("If the toad dies, a swallowed creature ... can escape from the corpse using 5 feet of movement,
  exiting with the Prone condition"). It needs no `escapeDC`; a hold may have both (Escape and Slip are then both offered).
  ```json
  "metadata": {"escapeMove": {"feet": 5, "sourceDead": true}, "escapeEndsAll": true,
    "escapeAdds": {"slip": {"effects": [{"id": "exit-prone", "type": "condition", "conditionId": "prone"}]}}}
  ```
  - **The common Slip** (`common:slip`, "Slip Free") is offered only while its creature has such an enabled effect, and
    with `sourceDead: true` only once that effect's giver (its `sourceRef`, sourceRefDocument) has an enabled `dead`
    condition or is gone. Of several, the cheapest is slipped first. It costs `{capability: "movement", amount: feet}`,
    targets itself and rolls nothing.
  - **What it ends.** `definition.metadata.endsEffects` names the hold and, with `escapeEndsAll`, the rest of its group
    (endsWithHold). Once the Action completes, `endEffectsWhenEscaped` deletes them, only for the authority-built Slip
    (uuid `common:slip`), as it trusts only the built Escape with `escapeItem`.
  - **What it adds.** `escapeAdds.slip` (`effects`, `sourceDamage`) as for Escape and Free: the corpse's Prone exit.
  - **Validation.** `feet` is a positive number, `sourceDead` a boolean, nothing else, at `effects.<n>.metadata.escapeMove`;
    `escapeAdds` accepts `slip` beside `escape` and `free`.
  - **Converted.** `corpseEscape` reads a swallower's corpse sentence and puts the key on its swallow's Total Cover row (what
    marks the swallowed), with `escapeEndsAll` and the Prone exit; dnd5e's exit activity (a utility giving only Prone) is
    dropped, not made the swallower's Action or a passive note. The same sentence's "no longer has the Restrained" also
    ends that Restrained with its giver (`endsWhen: "sourceDies"`). SRD: Behir, Giant Frog, Giant Toad, Kraken, Purple Worm,
    Remorhaz, Tarrasque.
  - Other uses: a homebrew tar pit left by spending 10 feet of movement (`{feet: 10}`), a sticky web whose strands part
    once its spinner dies.
  - shortcut: the creature's Token is not moved out of the corpse; its player moves it on. Upgrade when a hold names where
    it leaves to.
  - **The escaper's own power: `slipHolds`.** An effect row's `metadata.slipHolds: {feet, conditions}` on the creature
    itself (Revelation in Flesh's Wormlike Movement and Slimy: "spend 5 feet of movement to escape from nonmagical
    restraints or being Grappled", `{feet: 5, conditions: ["grappled", "restrained"]}`) makes each enabled hold of one of
    those conditions slippable as above, for its `feet`, beside any `escapeMove` of the hold's own; the cheapest wins.
    It ends and adds what the hold says (`escapeEndsAll`, `escapeAdds.slip`). Validated as a positive `feet` and a
    non-empty list of condition ids.
  - **A lock's seal silenced: `silencesSeal`.** An effect row's `metadata.silencesSeal: true` on a locked object silences
    its lock's magical seal while the effect lasts (areas.md, Locks; validated true or false).
    shortcut: any such condition, magical or not ("nonmagical restraints"); upgrade when a hold records whether its
    source was magical. The book reconvert still needs its read: the premium texts are not here to fixture.
- **Attached to its bearer: `carriesGiver` (2026-12-29).** `metadata.carriesGiver: true` on a hold says the creature that gave it
  clings to the one that has it, and moves with it (movement-paths.md, "A creature attached to another").
- **A bond: `bond` (2026-12-29).** `metadata.bond: true` on an effect row says the effect ties its creature and the one that gave
  it together while it lasts: each is the other's `bonded` creature (rule-elements.md, "Related creatures"), and an aura can
  be for those bonded to its bearer alone (`bondedToSource`, "Aura").
- **A hold's body: `holder` (2026-11-23, wave E B16; read since wave E A17).** The optional
  `metadata.holder: {name?, ac, hp, img?, ruleElements?}` is a body that holds its creature: a Net (AC 10, 5 HP,
  immune to bludgeoning, poison and psychic). It has a wall section's keys without `size`: `ac` and `hp` are positive
  whole numbers, `img` an image path Foundry accepts, and `ruleElements` rules the engine knows. Validation refuses
  anything else at `effects.<n>.metadata.holder`. The holder adapter makes it an object Token over the held creature
  whose destruction ends the hold (areas.md "A hold's body: the holder Token").
- What a common action applies names its creature as its source (`definition.source`), as an Item's Action names its
  Actor. Before (fixed 2026-10-19), a Grapple's Grappled named `common:grapple`, so its creature had disadvantage
  even on attacks against its grappler. Live: Player1's QA Fighter, grappled by the Bandit Captain, rolled
  `1d20 + 6` against the Captain and `2d20kl + 6` against QA Ally.
- Live (two browsers, 2026-10-19): the GM's Bandit Captain grappled Player1's QA Fighter. Its Grappled carried
  `escapeDC: 12` (8 + 2 + 2). Player1's bar then showed Escape; it rolled Athletics, 1d20 + 6 = 14, which ended
  Grappled and spent the Action. Escape then left the bar.

**A locked effect: `metadata.locked` (2026-11-29, gap-analysis cond-lock).** The optional effect-row key
`metadata.locked: true` (any condition or custom effect; additive, absent means unlocked) is one its creature cannot
end itself: Hideous Laughter's Prone ("it can't end the Prone condition on itself").
```json
{"id": "effect-2", "type": "condition", "conditionId": "prone", "saveOutcomePolicy": "failure", "metadata": {"locked": true}}
```
- **Read.** It reaches the applied effect's `flags.wildpath.conditionEffect.metadata` as every row key does.
  `WildPathActiveEffect` refuses a non-GM user's deletion of it (`_preDelete`) or an update that ends it (`_preUpdate`:
  `disabled: true`, a `statuses` list dropping one it has, any `duration` change), through `refuseLockedEnding`
  (rule-guard.mjs), and tells the player "Only the GM can end {name}." So the Token HUD's status toggle, the sheet's
  condition toggle, its effect delete and its effect sheet leave it, while another source's instance of the same
  condition (Q19) still ends. A deletion marked `{wildpath: {ended: false}}` is a move, not an ending (a condition handed
  to a possessed body, `giveFormConditions`), and passes.
- **What still ends it.** A GM, and its own endings (its duration, a repeated save, concentration, an Escape), which
  run on the active GM (multiplayer-authority.md), and its `endsWhen` endings (endEffects' `{wildpath: {endedBy}}`),
  which may commit on a player's client (a `healed` ending), so a locked row may carry C8's endings too.
- **Converter.** `lockedCondition` reads "can't end the <condition> condition on itself" and locks that condition's row;
  with no such row the old by-hand note stays.
- The common Stand asks the same key: it is not offered while any Prone of its creature is locked (2026-12-27).
- Other uses: a homebrew curse its bearer cannot shake off, a glue trap's Restrained only a GM or its escape ends.

Live (two browsers, 2026-10-19): Player1's QA Fighter used Utilize from the bar; its Action went from 1 to 0 and a
"Utilize" card was posted.

Live (two browsers):
- Player1's caster used Dash from the bar: Dashing, and movement from 25 to 55.
- It shoved the Bandit Captain, which made its Might save.
- It used Dodge: the Captain's attack on the Prone caster then rolled a single d20, the Captain's advantage and
  Dodge's disadvantage cancelling.

## Item rows (2026-11-28, wave E B22)

An effect row may act on an Item instead of a creature:

```js
{id: "destroyed", type: "item", item: "granting", outcome: "destroy", appliesTo: "source"}
{id: "drops", type: "item", item: "held", outcome: "drop", saveOutcomePolicy: "failure"}
```

- `item`: `"granting"`, the Item this use belongs to (only with `appliesTo: "source"`), or `"held"`, what each creature
  the row reaches holds (`WildPathActor#dropHeld`'s set: equipped Shields, gear whose Actions attack, a stat block's
  manufactured weapons).
- `outcome`: `"destroy"`, one fewer and deleted at none (its granted Actions go with it), or `"drop"`, unequipped
  (`system.active: false`) and kept in the inventory (Q151 (a) default), or `"wear"` (below). Only `granting` is
  destroyed, so no Action deletes a target's equipment outright (wear only at its stated limit). Validation refuses an unknown `item` or `outcome`, `granting` without `appliesTo:
  "source"`, `held` with `destroy`, and a `duration` or `concentration`.
- **Take and give** (2026-12-29): `{id: "disarm", type: "item", item: "held", outcome: "take", saveOutcomePolicy: "failure"}` moves what
  the creature holds to the Action's user, each Item with its other forms, pools and effects (`receiveItem`), and
  `{id: "hand", type: "item", item: "granting", outcome: "give"}` moves the Item this use belongs to (one of a stack of gear, unless the stack is attuned or has uses of its own) to the first creature
  the row reaches. Both only on a creature reached, never `appliesTo: "source"`. What a stat block's own weapon Actions stand
  for has no price and fits nobody else, so it is let go instead of taken; what holds itself to its bearer (`Unremovable`) is neither. It is attuned to
  nobody on arrival, and nothing brings it back by itself. To let go of it all is `drop`. shortcut: `take` takes all it holds, with no choice of one
  Item; upgrade with a choice prompt when an Action needs one.
- **Stage** (2026-12-29), granting rows only: `{id: "grows", type: "item", item: "granting", outcome: "stage", appliesTo: "source",
  stage: {change: 1} | {set: 3}}` moves the Item to another of its stages (`system.stages`, rule-elements.md "Stage of an Item"),
  no further than its first or last, and says so in the chat unless it is unidentified. An Item without stages tells the GM.
- **Recharge and nonmagical** (2026-12-06, a last charge's 1 and 20), granting rows only:
  `{id: "recharged", type: "item", item: "granting", outcome: "recharge", appliesTo: "source", amount: {formula: "1d8+2"}}`
  gives the Item's pools (those its own GrantResource rules grant, and those of the Actions it brought) back the
  amount, each up to its maximum (`rechargeOwn`, through `WildPathActor#updatePools`). The formula is dice and whole
  numbers, rolled by the effects stage as an effect's `amount` is (`amount:<row>:<creature>` in `input.drawn`, a
  RollRequest its dice policy answers); `amount` is on a `recharge` row and only there. A pool this very use paid from
  is left out, unless it is the Item's only one (2026-12-25).
  `{id: "nonmagical", type: "item", item: "granting", outcome: "nonmagical", appliesTo: "source", keepAttack?: true}`
  keeps the Item as a nonmagical object (`makeNonmagical`): the Actions it brought and its pool's kin (as `withPool`
  finds them) are deleted, except gear and the family's weapon modes (with their `weaponKin`), whichever carrier's
  Trigger answered (a staff's Fireball gives the same staff as its attack), which lose every rule
  and their `magical` tag, and gear's `flags.wildpath.grants` empties so it brings no Actions again (of the `grantedActions` it carries, only weapon
  attacks stay, mundane as the kept ones). A kept Item loses its compendium link (`_stats.compendiumSource`), so Refresh
  items doesn't make it magical again (2026-12-27). `keepAttack: true`
  (only on `nonmagical`) keeps their `Modifier` rules whose domains are only `attack` and `damage`, and the `magical`
  tag ("retains its +2 bonus to attack rolls and damage rolls but loses all other properties"). Each is one chat line
  (`WILDPATH.ITEM.Recharged`, `WILDPATH.ITEM.Nonmagical`). shortcut: gear's kept weapon attack is not among its grants,
  so it is lost once the gear changes hands.
- **Gates.** The row reaches creatures as a condition row does (`conditionEffectTargetsForRequest`) and passes the same
  per-creature checks (`effectEntrySkip`: `maxSize`, `whenDamaged`, a draw's `metadata.targetRefs`, `predicate`), so
  `saveOutcomePolicy`, `checkOutcomePolicy`, `whenDamaged`, `maxSize` and a draw's `keepEffect` (a d20 keeping
  `destroyed` on a 1) apply. The request carries the rows in `effects.items`, beside `effects.conditions`; a draw filters
  both, and the effects are none only when neither is left.
- **No targets.** With nobody targeted (an area that caught no one) the effects stage still runs its `appliesTo:
  "source"` item rows, concentration effects and `toggle` effects (a Nightmare's Ethereal Stride, going alone), and only those: any other
  condition on its user is still skipped there, and a row its draw keeps waits for
  a roll nobody made.
- **Applied after the commit.** The effects stage records `results.itemOutcomes` (`[{rowId, item, outcome, target,
  source?}]`), not mutation plans: deleting an Item cannot be rolled back. The runtime's `afterCompleted` applies them
  on the authority (`applyItemOutcomes`, `foundry-v14-item-outcomes.mts`) after its other steps and before the
  follow-up Triggers, and posts one line per Item destroyed or dropped, seen as the Action's card is ("A creature" for a hidden Token's where everyone reads it). An outcome this
  client cannot apply (no Item, no rights while no GM is connected) is told to the GM (`ItemOutcomeFailed`).
- **The granting Item** (`owningItem`): from the run's `item` (runAuthorityAction's: a Trigger's owner, a used Action
  Item), else the Action Item, else the Item a reaction's Trigger is on (2026-12-25), up its `flags.wildpath.grantedBy` to the first gear (a wand's Fireball: the wand). A
  top-level Action is its own; a chain ending at a class, species or feature is none. A Trigger or
  reaction on an effect finds the Item the effect came from (its origin, or the gear it ends with), its giver's too. A row with `withPool: true` (only
  on `granting` and `destroy`) also takes the destroyed top-level Action's **kin**: its creature's other top-level Actions
  with the same GrantResource (rule id and pool id, the key `getGrantedResources` counts once), a weapon-staff's attack,
  spells and Retributive Strike. It is stated, never inferred, as a stat block's "1/day each" spells share a pool and
  are separate abilities. shortcut: two identical staves on one creature share that key, so destroying one deletes both
  families.
- **Wear** (2026-11-29, gap-analysis wear): `outcome: "wear"` on a `held` row, with `wear: {armor?, weapon?}` (at least
  one, each a whole number of 1 or more; validation refuses `wear` anywhere else), wears down one object of each creature
  it reaches: the nonmagical body armor it wears (`armor`: equipped gear of kind light, medium or heavy with an
  `ArmorClass` rule), else the nonmagical manufactured weapon it holds (`weapon`: equipped gear whose Actions attack with a
  weapon category, or a stat block's weapon Action). Magical is what a nonmagical weapon choice refuses (`magicalItem`) or
  a magic item's rarity; a Shield is never worn. Each use is one more -1 in one transferred effect on that Item
  (`flags.wildpath.wear.penalty`, named "Worn down (-N)"), a `Modifier` of `-N` on `defense.ac` (armor) or on `attack`
  with `weapon:{{host}}` (that weapon's attacks), counting only while the Item is equipped. A stat block's or converted
  weapon's other modes (`weaponKin`: top-level weapon Actions with its `flags.wildpath.source.id`, paired in order when it has two, Spear and Spear
  (Two-Handed)) are one object: the predicate names each of them, and they are deleted with it. The Item is destroyed
  (`destroyOne`; one of a stack, the rest unworn) once its armor's listed AC (`armorBaseAC`: the constants of its
  `ArmorClass` value, Leather's 11 of 11 + Agility) minus the penalty is `armor` or less, or the penalty reaches
  `weapon`. Deleting the effect ends the penalty (Mending, by hand). Uses: a Rust Monster's Antennae
  (`{armor: 10, weapon: 5}`, on a failed save), a Gray Ooze's or Black Pudding's Pseudopod (`{armor: 10}`, on a hit),
  read from their text by the converter's `wearOf`, which drops dnd5e's own lasting -1 AC effect beside it. shortcut: its user does not choose between armor and weapon (armor
  first) and gear has no material, so "metal" is not checked; upgrade with a choice prompt and a material field. The
  converter notes both as by hand where the text says "metal" or names both kinds. `struck: true`
  beside `weapon` alone (optional, 2026-12-28) wears only the weapon the attack its Trigger answers was made with (the
  event's `item:<id>` tags): a Gray Ooze's or Black Pudding's Corrosive Form (`corrosiveRule`), on a melee hit that deals
  damage. Nothing else is worn when that weapon is magic or natural; ammunition and thrown weapons are by hand.
- **The Action sheet** shows an item row as "Edit this on the Advanced tab." and keeps it exactly as written.
- `destroyOne` is shared: a read Spell Scroll crumbles through it (`consumeScrollOf`), its `scroll: true` branch kept,
  and an escaped hold's Item through `destroyOriginItem` (`escapeItem`, "Escape" above).
- Uses (data only): a wand's last-charge d20 (a `pool.changed` Trigger, wave E B23), Retributive Strike's staff,
  Fear's "drop whatever it is holding" (`held`, `drop`, on a failed save), a homebrew Bottled Lightning destroyed as it
  is thrown, a Disarming Ooze's pseudopod. The SRD converter writes the first three, Explosive Emanation's helm, the
  Horn of Blasting's explosion and Iron Bands' `escapeItem` since wave E C9 (content-packs.md "What ends an item").

## Ability checks (2026-10-14)

`check` is the acting creature's own ability check, against a DC (the 2024 pattern) or in a contest (below): stabilizing an ally (DC 10
Wits, Medicine: the common Stabilize), hiding (DC 15), escaping a grapple.

```js
{check: {ability: "wits", skill: "medicine", dc: {value: 10}}, stabilize: true,
 effects: [{id: "fumble", type: "condition", conditionId: "prone", checkOutcomePolicy: "failure"}]}
```

- **Validation.** It names an ability or a skill, and a DC: a number, `{value}` or a ValueExpression,
  evaluated like a save DC. A DC may be its first target's number, worked out by the authority: `{against: "ac"}`, `{against: "passive.perception"}`
  (any skill), or an expression about it (`{valueExpression: {type: "add", terms: [8, {type: "related", creature: "target", value: {type: "ability-modifier", ability: "might"}}]}}`).
  One roll has one DC, however many targets it has.
- **The roll.** The creature's controller rolls it, as for an attack, before any attack or save. The bonus is
  the ability's modifier plus every Modifier on `check.<skill>`, `check.<ability>` and `check` (rolls.md). The creature's advantage and disadvantage
  on those domains combine as for any roll. The roller is never shown the DC.
- **The outcome.** It uses a save's d20-against-DC rule. It picks what the Action does:
  - each damage, healing and effect entry's `checkOutcomePolicy` is `success` (the default), `failure` or `any`;
  - `stabilize` needs a success.
- **The card** says whether the check succeeded, never its DC or margin.
- **A skill of its roller's choice (2026-12-28).** `skills: ["athletics", "acrobatics"]` asks the roller which one before the
  d20. An entry may also be an ability (`"agility"`: its plain check) or `"d20"` (a d20 with nothing added), and with `skills` the check
  needs no `ability` or `skill`. Each option shows its bonus, the largest is preselected, and the pick brings that skill's own numbers and offers.
- **What it is for.** Every rule on the check (Modifiers, roll modes, outcomes, situations) sees the Action's `tags`, its tool as
  `tool:<tool>`, and `against:<condition>` for what it escapes and each condition in `against: ["poisoned"]`, the ones it ends or
  avoids, as a save's rules do. Modifiers see `check.*` and where its creature stands too.
- **A failed check moves nobody.** An Action whose only roll is its check pushes and drops its targets on a success alone.

### Contests (2026-12-28)

`check.contest` replaces the DC with another creature's own roll. Any Action may use it.

```js
{check: {skill: "athletics", contest: {skills: ["athletics", "acrobatics"], incapacitatedFails: true}},
 effects: [{id: "down", type: "condition", conditionId: "prone"}]}
```

- **The opponent** is the Action's target, or the Actor whose uuid `contest.by` names, target or not (an Escape's
  grappler). It rolls one of `contest.skills` (skills, abilities or `"d20"`, as `check.skills`), its controller's pick; a single one is not asked.
- **Who answers.** The opponent's own connected player answers its questions and rolls, else the active GM (`controllerAuthority`:
  a `specific` authority's users are asked in the order it names them).
  Each side sees only its own requests. The two d20s are asked for together unless a question comes first.
- **The roll** has everything a check has on both sides: the creature's modifiers, dice, Advantage and Disadvantage, d20
  and total floors, `onlyWhen` situations, roll-mode offers, Portent, Heroic Inspiration, held dice (Bardic Inspiration) and
  test offers. Digital and physical dice both go through the same roll request. The opponent's roll keeps its own roller's
  message mode, as a save does, not the initiator's.
- **The outcome.** The Action's creature must roll higher. A tie is its failure, so things stay as they were,
  unless `contest.tie` is `"user"` (its success) or `"nobody"` (neither: only `checkOutcomePolicy: "any"` entries happen). After the
  rolls the losing side's offers are asked first, then the other side's, each side once.
- **Forced outcomes** (`automatic-failure`, `automatic-success` on either side) settle it without a roll, and before
  either side is asked anything or pays. With `incapacitatedFails`, an Incapacitated opponent loses. An Unaffected target is not contested: nothing happens.
- **Charmed.** A contest against its target is harmful, so a Charmed creature can't use one on its charmer. One naming its
  opponent with `by` is not counted.
- **Events.** `check.succeeded` also tells of the opponent's check when it held, so Cutting Words can lower it.
  `test.resolved` tells both checks. Effects that end on a check (Assisted) end on both creatures.
- **In code:** `check.opponent` is the other side's prepared check input (`contestOpponentInput` in the runtime), the
  pipeline's `checkSide` rolls either side, and `results.checkResolution.contest` is what the opponent came to.
- shortcut: one opponent for each Action (the first creature prepared, not one picked as it runs), and an Action a reaction runs prepares no check, so no contest either.

Not yet: a check by each target.

`schemaVersion` is currently `1`. Future persisted changes should migrate deterministically based on
that field instead of inferring meaning from labels or opaque payloads.

## Component Model

Damage and healing are separate component arrays. Healing is not negative damage.

Damage components preserve:

- `expression`
- `damageType`
- `damageTypeFrom: "event"`, optional and kept only when written (wave E B10): on an Action's own damage, its type is
  the first type the event its reaction answers dealt (its `data.damageTypes`), `damageType` without one (reactions.md "After a
  reduction")
- `predicate`, optional (read since 2026-12-27): judged on each creature as an effect row's is, before anything commits; a
  creature that fails it takes 0 from that part (Power Word Kill's damage above 100 Hit Points). The dice are rolled anyway.
  One no Actor can be read for fails the damage.
- `missOutcomePolicy`, optional and kept only when written (2026-11-29): what a creature its attack missed takes of it,
  `"half"`, `"none"`, `"full"` or a multiplier of 0 or more, rounded down; absent or `"none"`, nothing (validated;
  rule-elements.md `half-on-success`)
- `explode: {on, max}`, optional and kept only when written (2026-12-06): exploding dice. Once the part is rolled (after
  any reroll of its dice), each of its dice showing face `on` rolls one more die of its size as its own RollRequest
  (`damage-roll:explode:<index>:<round>`, so physical dice answer it too), and each extra die showing `on` rolls another,
  up to `max` extra dice in all (a ValueExpression worked out for the creature, floored at 0: Sorcerous Burst's 8s up to
  its spellcasting modifier); their total is added to the part, which records how many (`metadata.exploded`). Per part,
  so a cantrip's later dice in the same part explode too. A typed total without each die's face shows `on` only when it
  can only be that (one die, or every die at its highest). A repeatable attack's further hits and an Action's damage to
  its own source do not explode. The converter reads dnd5e's `NdFx<max>=<face>` formula into it (validated)
- provenance/category
- weapon-size scaling metadata
- predicates
- target/outcome policy metadata
- source and trace metadata

Healing components preserve:

- `expression`
- `healingType`
- predicates
- target policy
- scaling metadata
- source and trace metadata
- **Healing for its user, or one creature its user picks (2026-11-16)**, three additive keys, absent on ordinary healing:
  - `appliesTo`: `"source"` (its own user: a Will-o'-Wisp's Consume Life, every vampire's Bite, Vampiric Touch),
    `{from: "target", range, includeSelf}` (one creature within `range` feet of the creature that earned it, never that
    one; itself too with `includeSelf`: a Celestial Spirit's Radiant Mace) or `{from: "area"}` (one creature the Action's
    area covered, whatever its save and whether or not its user chose it as a target: Land's Aid). The pick is its
    user's controller's, one taken unasked, never a hidden or dead creature. One entry per Action may pick
    (`healing-choice`).
  - `amount: {damage: "all" | [<damage type>, ...]}`: the damage this Action dealt the creatures that earned it, an
    effect's `amount` counting (Temporary Hit Points lost included, Q23; summed over every creature that earned it,
    Q79). Its `expression` reads it as `{type: "context", path: "amount"}` (`floor(amount / 2)`: Vampiric Touch); with
    no expression the amount is the healing. Only beside `appliesTo`, and `damage` its only key (no `cap`: a capped
    share caps in its expression); validation rejects either.
  - `saveOutcomePolicy`: `"failure"` or `"success"`, only beside `appliesTo`: who earns it is those whose save matches.
  Unlike an effect's `appliesTo: "source"` (which only a `saveOutcomePolicy` holds to an outcome), this healing is always earned by what the Action
  did: by a matching save, else on an attack by a hit, else by each target. Nothing earned, nothing is picked or rolled.
  Homebrew: "a leeching blade: on a hit you regain half the damage" is `{appliesTo: "source", amount: {damage: "all"},
  expression: floor(amount / 2)}`. Tested in an Action used by its creature and in its reaction (the Rod of Lordly Might's Drain Life); not yet in an
  automatic Trigger or a lasting area's tick (action-resolution.md "Healing for its user").
- **Divided healing (2026-12-06)**, `divided: true` (additive, absent on ordinary healing, never beside `appliesTo`):
  the component's total, rolled once or fixed, is divided among the creatures the Action heals as its user chooses,
  instead of each getting all of it (Mass Heal's 700 Hit Points among any number of creatures, Preserve Life's pool among
  the creatures in its Emanation; Temporary Hit Points divide the same way). With two or more creatures to heal, the
  healing stage asks its source's controller once the total is known (a `choice` request, `healing-shares:<component
  id>`, payload `type: "shares"`, `max` the total, an even split among the creatures on its source's side as `defaultValue`, 0 for the
  rest): a whole number per creature, adding up to no more than the total ("up to"), each creature's share becoming its
  own component for it alone (`metadata.targetRefs`), one given 0 not healed. A creature with no public name (a GM-hidden
  Token) among them has the GM divide it instead, so a player's prompt never names it. A healing bonus (Disciple of
  Life's `modifierTotal`) is kept out of the total and added to each creature given a share. An answer that is not such a split fails the Action. One creature
  takes it all unasked. The undivided total stays in the resolver input, so a resumed stage divides it again from the
  answer. The prompt is the target-refinement share prompt's number per creature. Homebrew: "a healing burst: 4d8 Hit
  Points shared among your allies within 20 feet" is an area Action with that healing and `divided: true`.
  The converter sets it on a heal activity whose text has one sentence dividing Hit Points among creatures
  (`dividesHealing`); a target count dnd5e leaves out (Mass Heal) becomes any number, at least one.
  `cap: <ValueExpression>` (2026-12-06, additive, only beside `divided`) is the most each creature may get, read on it
  as it is now (`actorSystem`, as an effect amount's `cap`): a share, its bonus included, is clipped to it as the
  healing stage splits the total, one clipped to 0 or less is not healed, and a cap that can't be read fails the Action
  rather than heal past it; one creature alone takes the total clipped, unasked. Preserve Life's "can restore a creature
  to no more than half its Hit Point maximum" is `{type: "subtract", terms: [{type: "divide", numerator: {type:
  "resource-max", resource: "health"}, denominator: {type: "constant", value: 2}, round: "floor"}, {type: "resource-current", resource: "health"}]}`
  and its "Choose Bloodied creatures" `targeting.eligible: {bloodied: true}` (targeting.md), both read by
  `dividedHealingLimits`. A dnd5e utility whose text divides a fixed number of (Temporary) Hit Points among creatures
  (Power Word Fortify's refilled pool of uses) is that healing, divided (`dividedPool`), with its own range and targets.
  Shortcuts: an area's every creature is offered a share, foes too (offered 0), unless its `targeting.eligible` leaves
  them out; a share a cap clips is not given to anyone else; `cap` is divided healing's alone.

Expressions use the shared `ValueExpression` contract. Predicates use the shared `Predicate`
contract. Rule contributions use the shared `RuleElement` contract. No duplicate expression,
predicate, or rule-element language belongs inside action persistence.

## Resolver Integration

The staged pipeline loads and validates an action definition at the start of planning.

```text
Action Item
-> actionDefinitionFromAction()
-> validateActionDefinition()
-> actionDefinitionToResolverInput()
-> TargetResolver / AttackResolver / SaveResolver / DamageResolver / HealingResolver / EffectResolver
-> ResourceResolver
```

If a persisted definition is invalid, resolution fails during validation with
`ACTION_DEFINITION_INVALID`; resource payment is not planned.

Definition-derived resolver input supplies mechanical defaults. Runtime input may still provide
current-use data. For example:

- definition supplies attack type/statistic/defense key
- runtime supplies attack roll total
- definition supplies save key/DC source
- runtime supplies per-target save rolls
- definition supplies damage/healing components
- runtime may overlay rolled component totals
- definition supplies target predicates/counts
- runtime supplies current target candidates or selected targets

## Relationships

Action Economy:

Actions declare cost requirements. `ResourceResolver` and the Action Economy domain discover and
commit payment options. ActionDefinition does not decide which Actor resource satisfies a cost.

Spatial:

Actions persist semantic range and area definitions. Spatial services convert those definitions to
runtime tactical distances and grid footprints. ActionDefinition never stores a current
`GridFootprint`.

Targeting:

Actions persist target requirements, predicates, and selection limits. `TargetResolver` consumes
runtime target sets/candidates and produces target contexts.

Effects and Conditions:

Actions persist effect application definitions. The current resolver supports condition effect
planning. Generic ActiveEffect creation remains a later EffectResolver slice.

RuleElements:

Action-scoped RuleElements are persisted as ordinary RuleElements. They describe contributions;
owning domains interpret them. They are not embedded action scripts.

Configuration:

`configuration[]` now feeds the Action Configuration foundation for per-use choices such as
casting resource, optional enhancements, action modes, or resource-dependent scaling. The persisted
definition still describes only what the action can do. The resolved configuration describes what
was chosen this time and produces a cloned effective definition for preview and resolution.

See `docs/architecture/action-configuration.md`.

Resolution State:

`ActionDefinition` feeds resolver requests and traces. Mutable state stays in `ActionContext`,
`ActionResult`, target contexts, roll results, mutation plans, and future `ResolutionState`.

## Migration And Compatibility

Existing Action Items that only have legacy `system.cost` data are adapted into a version-1
definition in memory. The migration is deterministic:

- identity comes from Item id/uuid
- source points at the Item
- costs come from the existing Action cost shortcut
- no attack/save/damage/healing/effect mechanics are invented
- metadata records `migration.from = "legacy-action-cost"`

This compatibility path preserves existing cost-only behavior and does not rewrite Item documents
yet. A future data migration can persist generated definitions once the broader content import path
is ready.

## Extension Guidelines

When adding a new action component:

- add the persisted component shape to `ActionDefinition`
- validate it in the pure helper
- keep values JSON-serializable
- use existing `Predicate`, `ValueExpression`, `Modifier`, and `RuleElement` contracts
- adapt the component into the owning resolver's public input shape
- keep live Foundry objects and UI state out of persistence
- add round-trip, validation, non-mutation, and resolver integration tests

Do not add feature-, spell-, class-, or monster-name branches to `ActionResolver` when a declarative
component can express the mechanic.

## Current Limits

Rolling dice, prompting for targets, placing and rendering areas, attack bonuses and save DCs from
Actor statistics, custom (non-condition) effects and reaction windows are all built over this
ActionDefinition (rolls.md, targeting.md, areas.md, "Custom effects" above, reactions.md). The
finished Action Configuration HUD is not; the action bar and the generic prompts stand in for it.

## Ending Effects On Targets (2026-10-19)

`ends` (optional) names what an Action ends on its targets once it completes (`endEffectsOnTargets`, run by the GM):
- `{tags: ["curse"]}`: effects whose metadata carries one of the tags (Remove Curse). The converter tags as `curse` what
  dnd5e's `cursed` status became (Bestow Curse, a lycanthrope's bite) and Hex. Since wave D B11 every committed effect's
  `metadata.tags` also holds its Action's own tags (`landedEffects`, a union with the effect row's: a spell's `spell`
  and `school:`, a potion's `magical`; not on an entry lowering a condition's level), which a `Suppress` rule reads
  (rule-elements.md); no SRD Action is tagged `curse`,
  so Remove Curse ends nothing new, and `{tags: ["magical"]}` ends magic items' effects. Gear its creature can't take off for an
  `Unremovable` rule with one of the tags is freed too (rule-elements.md; not with `fromSource` or `instead`).
- `{contagions: true}` (2026-11-01): magical contagions, effects whose metadata names one (`metadata.contagion`,
  helpers/contagions.mjs), and any other affliction (`metadata.affliction`) tagged `contagion`: an Elixir of Health.
- `{spells: "slot"}` or a level: spells up to that level (Dispel Magic, the level it is cast at). A spell's effects carry
  `metadata.spellLevel`, the slot it was cast with (else the spell's own level, from the definition's
  `metadata.spellLevel`).
- `{statuses: ["charmed", "frightened"]}` (2026-11-20, Q68): each effect giving one of those statuses, with every other
  effect on that creature from the same use (its effect group, `effectGroupKey`: the same Action's id and source), so
  Guarded Mind ends Hypnotic Pattern's Incapacitated beside its Charmed. Effects from another source are judged on their
  own; a status toggled by hand has no group and ends alone. An effect this very use has just given stays
  (`metadata.resolutionIds`), so a mode's Action ends the mode set before it (an Imp's
  Shape-Shift: Rat, Raven or Spider Form, or its True Form, which gives nothing). Only the target's copies end: a caster concentrating on the
  same spell over others keeps it on them (Q123's default). To keep a mark the same use gave (a cooldown on the same
  creature), tag the other effect (`metadata: {tags: ["glow"]}`) and end that one with `{tags: ["glow"]}`: tags end only the
  effects that have them. The authored check says where a mark would go too (`lostMarks`).
- `{enchantments: ["magic-jar"]}` (2026-11-22, wave D MJ1): each Item binding with one of those `enchant` keys that
  its target made (`enchantmentsOf`, on any creature's Item), deleted as a real ending, so the binding's own
  `effect.ended` Triggers run (rule-elements.md). Magic Jar's state ending ends its container's binding this way, so a
  container kept after the spell is no container. Validation refuses anything but a list of keys.
- `areas: true` (2026-10-31): a lasting spell area may be its target in place of a creature (2024 Dispel Magic's
  "magical effect"). Its targeting then requires no creature; the authority requires one target, a creature or an area.
- `concentration: true` (2026-11-21, wave D A4): its targets' concentration breaks, so everything each sustains ends,
  wherever it is (its spells' effects and its lasting areas', summons' and marker's: `endSustained`, as for
  Incapacitated). It runs as the last step after completion (`endBrokenConcentration`, after `markCasterConcentration`
  and `endLostConcentration`), so a caster that fails its own save loses the concentration this very Action started
  (Earthquake). Within a lasting area's caster-turn run, a completed trigger whose `ends.concentration` reaches the
  caster ends the area's later triggers, as a broken concentration check does (both read `brokenConcentrationTargets`).
  The converter reads "its Concentration is broken" and "lose(s) Concentration" as it, with `on: "failure"` beside a
  save (2026-11-22, wave D EQ2; content-packs.md).
- `on: "failure" | "success"` (2026-11-21, wave D A4): gates every part above that acts on creatures (`tags`,
  `contagions`, `spells`, `statuses`, `enchantments`, `concentration`) to the targets whose save had that outcome (a save not rolled, or
  one the save skipped as Unaffected or excluded, is neither). It reads the outcome through `outcomeTargets(state, definition, on)` (helpers/forced-movement.mts), the same
  reader a push's `on` uses. Without `on`, or on an Action without a save, `ends` acts on every completed target, as
  before; an area or object chosen in place of a creature (`dispelArea`, `dispelObject`) is not gated. Validation
  refuses any other `on` and a `concentration` that is not a boolean.

  Earthquake's save, as data: `{"save": {...}, "effects": [prone], "ends": {"concentration": true, "on": "failure"}}`.
- `instead` (2026-12-29): the effects `tags`, `statuses`, `spells` or `contagions` pick stay, and `{repeatSave: true}` makes
  the creature repeat their own save at once, whatever its timing (one save for the effects of one use, as at a turn's
  end: `repeatSaveGroups`; an effect with no repeated save is left alone), or `{addTime: {value: 1, units: "hours"}}`
  makes them last that much longer (an effect with no counted length, or counted in single turns, is left alone). A
  status may be the giving Action's id, so one named effect can be picked. `spells` picks those within its level, with no
  check for higher ones, and dismisses no summon. shortcut: the caster's own concentration
  marker keeps its length, and ends the spell when it runs out; lengthen that too when an Action needs it.
- `fromSource: true` (2026-11-23, wave E B16): limits each part above that reads its targets' effects (`tags`,
  `contagions`, `spells`, `statuses`) to the effects the Action's own user gave them (`effectsFrom`, by its source
  ref), disabled ones included. A `statuses` match still ends its whole effect group. With `spells`, a summoned
  target is dismissed only when its user summoned it (its summon flag's `casterUuid`). Another creature's Blinded on
  the same target stays, and so does everything when the user cannot be found. Validation refuses a value that is not
  a boolean.
  - One hold only (2026-12-28): `statuses` also takes an Action's id, the effects that Action gave (`effectMarks`), as
    does `targeting.sourceCondition`. The converter's releases use it: with a creature held by a Rope of Entanglement
    and a Chain of the same user, the rope's Release leaves the Chain's Restrained.
  - shortcut: a lasting area or enchanted object chosen through `areas: true` is not limited by it; upgrade when a
    release or homebrew Action pairs the two.
  - It is how a holder lets go: a release Action is ordinary data that costs movement or a Bonus Action and targets
    the held creature. A Darkmantle detaching itself:
    `{"costs": {...}, "targeting": {"type": "single", "count": 1, "sourceCondition": "action:crush"},
    "ends": {"statuses": ["action:crush"], "fromSource": true}}`.
  - Other uses: Iron Bands' command that releases it; a homebrew vampire letting go of its bite's Grappled.
- `summons: true` (2026-12-06, gap cluster p-dismiss-own): a summoned creature the Action targets (a Token with a
  summon flag) is dismissed, that Token alone (the summons adapter's `dismiss`, so its `creature.dismissed` triggers
  run), whatever summoned it and however long it would have lasted; with `fromSource`, only one its own user summoned.
  It is how a creature dismisses its own summon, as ordinary data at any cost and range: a broom rendered inanimate,
  `{"costs": {"allOf": [{"capability": "bonus-action", "amount": 1}]}, "targeting": {"type": "single", "required": true,
  "count": 1}, "ends": {"summons": true, "fromSource": true}}`. Its other parts still act on a target that is not a
  summon; `on` gates it like them. Validation refuses a value that is not a boolean. The converter writes it for a
  utility beside a summon whose text renders "it inanimate" or makes it "revert to" its object form (`dismissesOwnSummon`),
  and a Bonus Action of its own beside a summon whose text dismisses it "as a Bonus Action" (`dismissedAsBonusAction`;
  companions.md "Dismissing one's own summon").
  - On its user itself (`targeting: {type: "self"}`, 2026-12-25) it dismisses every creature that user summoned on the Scene,
    also when a Trigger runs it on its own creature.
  - `summonedBy: ["id:<action id>", ...]` beside it keeps it, targeted or on its user, to the creatures an Action with one of
    those tags summoned (the summon flag's `tags`: that Action's `actionTags` as it summoned, so `spell:<name>` or a tag of
    its own works too): `{"targeting": {"type": "self"}, "ends": {"summons": true, "summonedBy": ["id:action:call-lantern"]}}`
    leaves its user's other summons. The item sheet: "Only those summoned by Actions tagged". Validation refuses it without
    `summons: true`, or as anything but a list of tags.
  - `ends: {control: "hostile"}` (2026-12-25), instead of `summons: true` and with the same targeting and `summonedBy`,
    leaves them on the Scene, under nobody's control and turned against their summoner (companions.md).
  - shortcut: the target picker does not limit itself to its user's summons; `fromSource` leaves any other creature
    unchanged. Upgrade when a targeting filter by summoner exists.
- `ownAreas: true` (2026-12-25) ends every lasting area its user left with an Action, on any Scene, whatever the Action
  targets; `ownAreas: ["id:<action id>", "<tag>", ...]` only those of the Actions with one of these tags (the area keeps
  its Action's `actionTags` when that Action has tags; its `id:` always matches, areas placed earlier,
  its openings and what its spent area leaves too). With `on`,
  only once some target's save had that outcome. A `CarriedArea`, a pending opening and what an opened section left
  are passed by; a summon carrying its cast's area goes with it, as when it is dispelled. Named in the "ends" line. A reaction's own Action
  ends what its `ends` says as it completes, on its own targets (2026-12-25).
  Validation refuses an empty list, anything else, or an Action that places a lasting area itself or whose
  summon carries one (`summon.area`): it would end the new one too (areas.md, the areas
  adapter's `endOwn`). A homebrew "snuff every lantern you hung" is `{"targeting": {"type": "self"}, "ends": {"ownAreas":
  ["id:action:hang-lantern"]}}`.

For a spell above the level it was cast at, its caster makes an ability check with its spellcasting ability against DC
10 + that spell's level (2026-10-21), rolled as a sheet check (its bonuses and the table's dice policy); the spell ends
on a success, and the GM is told which ended and which stayed.

**A lasting area as its target (2026-10-31).** With no creature targeted, its user clicks one as for any Action (`aimTargets`); a click on
an empty space, taken only while there is one to pick that its user knows of (`dispelChoices`: none on a creature they can't see, no hidden area), or an Action used where there is no canvas, has `Item#use` list the lasting spell areas
within the Action's range (`spellAreasWithin`: measured between the nearest spaces, as targets are) and its player
picks one. The intent carries `dispelArea: {regionId}`.
- The authority finds the Region again within range from the caster's own Token, and refuses a Region out of range,
  one with no known spell level, a creature and an area together, or neither.
- Once the Action completes, `endEffectsOnTargets` deletes the Region (`options.dispelArea`) if it was cast at the limit
  or lower. Above it, the same check decides.
- A lasting area records `castLevel` when it is placed: the slot it was cast with, else its light's level (Daylight,
  Darkness), else the definition's `metadata.spellLevel`. An area with none is not a spell, and can't be chosen.
- **An object (2026-10-31, rules as written: the owner's decision).** The same list offers the spells on objects within
  range: an enchanted Item's effect held by a creature whose Token is that near (`enchantedObjectsWithin`). The intent
  carries `dispelObject: {effectUuid}`; the authority finds it again in range, and it ends as a creature's spell does,
  by its level or the caster's check. An enchantment records `spellLevel` when a spell makes it (the slot it was cast
  with, else the spell's own); one that is no spell (an infusion) can't be chosen.

Live (two browsers, 2026-10-19): QA Caster cursed the Bandit Captain (Curse Attacks, tagged `curse`) and then cast Remove
Curse on it: the curse ended. It blessed QA Fighter and then cast Dispel Magic on it: Blessed ended.

## Its Caster Concentrates (2026-10-19)

`concentration: {duration?: {value, units}}` is for a concentration spell whose definition sustains nothing automated
(Fog Cloud, Detect Thoughts, Locate Object). When the Action completes, the GM puts a marker on its caster:
- It is named "Concentrating: <spell>" and lasts for `duration`, a native V14 duration; it is deleted when it expires.
- Its concentration source is the caster's Token, like a lasting area's marker (concentration-resolver.md). So a new
  concentration, a failed concentration check or Incapacitated ends it, and casting it ends the caster's earlier one.

The converter sets it on such a spell's slot-spending activity, with the spell's duration. A follow-up activity
(spending no slot) continues the first cast's concentration instead. What the spell does is still by hand.

Live (two browsers, 14.369): QA Caster's Bless was on QA Ally. Casting Fog Cloud removed it and gave QA Caster
"Concentrating: Fog Cloud" (1 hr). Casting Bless again removed the marker.

## The GM's Decision Card (2026-11-22, wave D A18)

`gmPrompt: [{for, action}]` lists follow-ups of an Action that the GM decides, each an inline ActionDefinition run at the
GM's press (Q18.4: "prompt the GM to adjudicate the remaining consequences"). It is a top-level array in the Action
schema (`fields.mjs`), absent unless written. Validation refuses any `for` but `"failed"` and `"picked"`, a `failed`
entry on an Action without a save, and an inline Action that is not itself valid.

- `for: "failed"`: one button per creature that failed the Action's save (`outcomeTargets(state, definition,
  "failure")`), acting on that creature alone. A creature whose Token is gone when the card is posted (a killed
  creature's leaving Token) gets none. Its button reads `{action}: {name}`, or, when the inline Action has a `fall`,
  `{name} falls {feet} ft ({action})` (`WILDPATH.GMPROMPT.FallsFeet`; `Falls` without feet when no depth is known), wording that
  does not depend on what the inline Action is called.
- `for: "picked"`: one button acting on the pressing GM's own Foundry targets at the press (`game.user.targets`, those
  on the card's Scene). A press with none warns (`WILDPATH.GMPROMPT.NoTargets`) and sends nothing.

The `foundry-v14-gm-prompts` adapter does the rest:
- Once the Action completes (the runtime's `afterCompleted`, after its deaths settle), the active GM posts one card
  whispered to the GMs (`messageMode: "gm"`), spoken by the Action's source Token, with no card when no entry is left.
  Its flags are `flags.wildpath.gmPrompt: {sourceActorRef, sourceTokenId, sceneId, entries: [{id, for, label, action,
  targets, used}]}`; each entry's `action` has its `costs` emptied, as the GM's press is no use of its source's. The
  entry's Action is copied from the effective definition, and `configuredComponents` reaches `gmPrompt[].action`, so the
  slot's added dice and a chosen damage type apply to it as to the cast. Without a source Token on a Scene the GM is told
  (`WILDPATH.NOTICE.GmPromptNoToken`).
- A button shows only to a GM and only on a card whose `author.isGM` is true: a player can neither create a message as
  another user nor update a GM's, so a GM-authored card's Actions are the system's own. A used entry's button is
  disabled, titled `WILDPATH.GMPROMPT.Used`. The active GM writes `used` one write at a time, each reading the entries
  the last left (Foundry replaces the whole array), so a run's release never overwrites another entry's claim.
- A press routes like `report` (plan S6): the active GM presses directly; another GM's client sends the user query
  `wildpath.gmPrompt {messageId, entryId, targetIds}` (multiplayer-authority.md). The active GM checks the
  server-attested sender is a GM (Assistant GMs included, Q92 (f) default) and the card's author, claims the entry
  (`used: true` written, inside the card's `claimCard`) and answers at once; then it runs the entry's Action as an
  authority Action (`runAuthorityAction`) with the card's source as its source and the entry's creatures (or the
  presser's targets) as its targets, so saves go to each creature's controller. It runs with `noCover` (live round 11):
  the GM chose those creatures, so a wall between one and the caster neither leaves it out nor covers its save. Unless it
  completes (its source or a target gone, every creature left out, a failure, a cancel) the entry is released
  (`used: false`) and its button works again; a reload, a double press or a press during its saves never runs it twice.

Uses by data alone: Earthquake's "Falls into the fissure" (`failed`, with a `fall`) and its structure damage and
collapse (`picked`, tagged `affects:objects`), the Thunderous Greatclub's collapsing structure, a DMG hazard such as a
collapsing roof whose creatures the GM targets, or a homebrew trap whose consequence the GM rules on. An entry's `fall`
with no `feet` gets the depth of the area that ran the Action (`options.parentArea.depth`, a fissure's) as the card is
posted, since the press runs with no area of its own.

**Openings (2026-11-22, wave D A19).** An Action's `opens` (areas.md, "Openings across an area") adds two more entry
kinds to the same card, run by the areas adapter (`openings: {roll, open}` given to `createFoundryGmPrompts`) instead
of an inline Action: `{id: "opens", for: "roll", opens, parentArea, actionId, name, tags}`, pressed at once by the
active GM (claimed as any entry; released when a die is closed unrolled), whose completed run appends
`{id: "opens-open", for: "open", label, regionIds, definition}`; its press brings the pending openings into effect.
**Converted (2026-11-22, wave D EQ3).** The converter's `structureEntries` reads a lasting spell's "deals <amount> <type>
damage to any structure ... when you cast the spell and at the end of each of your turns" as two `picked` entries,
tagged `affects:objects` (the spell's tags plus it, so an object Actor takes them: rule-elements.md, "An object"): the
structure damage, and, from "a collapsing structure ... makes a <ability> saving throw. On a failed save, the creature
takes <dice> <type> damage, has the <condition> condition ... On a successful save, ... half as much damage", the
collapse (the cast's DC, half on a success, the condition on a failure). They go on the cast ("when you cast") and on a
self-targeted caster-turn trigger of its lasting area (the turn its sentence names), after its openings trigger
(areas.md) and before its repeated save. Earthquake and the Earth Ring's copy carry them; dnd5e's passive "Collapsing
Structure Save" is folded into the read (`readSave`). shortcut: Buried in the rubble (its DC 20 escape) is by hand
(Q140 (2) held), said by the note "collapse: what else its sentence says is by hand" when the collapse sentence goes on
past its condition, and the entries' tags are the cast's at the read (`spell`), without its school and identity tags.
