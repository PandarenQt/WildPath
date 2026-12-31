# Action Configuration And Authoritative Preview

`ActionConfiguration` is Wild Path's Application-layer bridge between persisted action mechanics
and one concrete use of an action.

```text
ActionDefinition
-> Configuration Discovery
-> ActionChoiceRequest[]
-> Choice Responses
-> ResolvedActionConfiguration
-> ResolvedActionPreview
-> ActionResolver / ResolutionPipeline
```

## The Three Shapes

`ActionDefinition` answers what the action can do. It is persisted content and must not contain
current-use choices such as a selected spell slot, selected damage type, current targets, rolls, or
resource commits.

`ResolvedActionConfiguration` answers how the user is choosing to use that action this time. It
contains the choices made, the selected payment, casting level when a resource choice supplies one, a compact trace, the base definition, and the effective
definition produced by applying those choices. It must not mutate the underlying ActionDefinition.

`ResolvedActionPreview` answers what the configured action is expected to cost and do before any
rolls or document mutations occur. It is prospective state, not an outcome. It is the effective
definition with each damage and healing part's formula written out and the selected payment plan. Only the
prompt and the action bar read it; the resolution itself keeps the configuration, not a preview.

## Choice Lifecycle

`module/helpers/action-configuration.mjs` currently owns the pure foundation:

```text
discoverActionConfigurationChoices()
-> resolveActionConfiguration()
-> createResolvedActionPreview()
-> validateResolvedActionConfiguration()
```

Discovery returns `ActionChoiceRequest` records with:

- stable choice id
- discriminated choice type
- label and optional description metadata
- source/provenance
- required/optional status
- legal options
- min/max constraints where relevant
- predicates
- dependency data
- conflict data

The initial choice types are:

- `select-one`
- `select-many`
- `boolean`
- `number`
- `resource`
- `damage-type`
- `option`

Choice responses are validated by the configuration layer, not trusted from UI state. Invalid
options, inactive dependent choices, unavailable resources, invalid damage types, conflicts,
missing required choices, and exceeded selection limits return structured failures.

A choice a definition's `draw` fills with dice (`draw.formula`: Prismatic Spray's ray) is never discovered: it is not
asked, not a missing required choice, and its effects are not applied here; the pipeline's `action.draw` stage rolls it
for each target once targets are known (action-definitions.md, "Drawn choices"). A choice drawn from a RollTable
(`draw.table`) is still an ordinary choice, answered by `Item#use`'s draw.

`keepEffect` (`{effectIds, keep: {option value: [ids]}}`) keeps, of the parts it lists, those its chosen option names
(its own value when the keep map has no entry). Its ids may name damage components as well as effects (2026-11-13), so
one option can be "this damage" and another "this condition"; since 2026-12-25 also healing components and the save, by
its own `id` (`save.id`), as a draw's already did. A part it does not list is untouched. Its ids also reach
the lasting areas configuration reaches (wave E S2; `configuredAreaPersistences`: the Action's own area, what an opened
section leaves, what its spent budget leaves and a summon's carried area): a trigger by its optional `id` (dropped whole
when listed and not kept), and the effect rows and damage components of those triggers' Actions. So a held zone keeps
the chosen one of its effects (a homebrew grove's vines or trees), and an area with one trigger per option keeps only
the chosen trigger (a homebrew aura of fire or of cold, each with its own events). An id-less trigger is never dropped.
Every part bearing a listed id is kept or dropped together, so one row id repeated on a zone's entering and turn triggers
(as Grease and Web repeat `effect-1`) is one part. A rolled draw's keep (applied by the draw stage, not as a selection)
reaches only the Action's own effects and damage, so validation refuses one listing an id only a lasting area's part has.

## Choices Opened by an Answer (2026-12-25)

`promptActionConfiguration` asks what is open as its dialog opens; a choice that only an answer opens (its predicate names
another choice) is asked in a further dialog, and the answer to a choice a later one closes is dropped. Cancelling any of
them cancels the use.

An option's `set-save` reaches the save's prepared part too: with a save changed by the answers, the configuration stage asks
the runtime's `configuredSave` service to prepare it again for the same creatures (its `rollModes`, its ability's modifiers),
and nothing prepared for the save as written stays (its first ability's Evasion, dice or situations asked).

## Domain-Contributed Choices

Configuration choices can come from:

- `ActionDefinition.configuration[]`
- choices a feature, Item or rule adds to that list before the use (`helpers/cast-options.mts`)
- homebrew builder output

The configuration service coordinates those records but does not know named mechanics. For
example, an elemental-conversion feature may contribute:

```text
boolean choice: enable conversion
damage-type choice: choose from cold/lightning
effect: replace selected damage components
effect: add 1 sorcery-point cost
```

The service applies the generic effects. The feature decides whether the option exists, which
damage types are legal, which damage components are affected, what the cost is, and what source
provenance should be preserved.

## Payment Integration

Resource choices call the existing Action Economy payment discovery. The configuration layer does
not duplicate action-economy eligibility, depletion, alternative payment, or resource restriction
logic.

The current flow is:

```text
configuration resource choice
-> resolvePaymentOptions()
-> selected payment plan
-> effective ActionDefinition cost
-> ResourceResolver revalidation
```

`ResourceResolver` can now validate an exact selected payment plan in addition to a generated
payment option id. This matters because game state can change between preview and commit. If the
preview selected a 5th-level slot and that slot is gone before resolution, validation fails before
payment is planned or committed.

No resource is spent during discovery, configuration, preview, or revalidation. Spending remains a
resolution transaction concern.

## Scaling

Scaling is declarative and applied to a cloned effective definition. The initial generic effect is
`scaleDamage`, which can increase selected damage components by a dice increment per selected
level above a base level. `scaleHealing` does the same for healing components.

Shape: `{type, levelChoiceId, baseLevel, componentIds, dice?: {number, faces}, bonus?: number}`. `dice` are
added per level above the base; `bonus` (2026-11-08, optional, absent is 0) is a flat amount added per level,
alone (Heal: "increases by 10 for each spell slot level above 6", 70 becomes 90 at 8th) or beside dice. A
constant folds into the component's constant; anything else gains an added constant term. The Action Builder
shows a scale with `bonus` read-only (a gap). Like `replaceDamageType`, it reaches every place the Action's damage lives
(`configuredComponents`): its own, a lasting area's triggers, `gmPrompt`, `repeatDamage` (a lasting area's own too) and, since wave E B26, the damage
it adds to an Action it uses (`uses[].with.damage`), and since lane "economy" the damage a reaction adds to the Action it
answers (`rider.damage`). `componentIds` names a rider's component by its `id`; without `componentIds` (or `tags`) every
component is reached, the rider's too.

Example:

```text
base component: 8d6 fire
base level: 3
selected level: 5
increment: +1d6 per level above base
effective component: 10d6 fire
```

The selected level can come from resource choice metadata such as a spell-slot or Pact-slot
payment option. The service does not hardcode spell names or spell-slot fields.

The components scaled are the Action's own and those it deals later: each trigger of its lasting area, of a summon's
carried area, of what an opened section leaves (`sections.leaves`) and of what its spent budget leaves
(`budget.leaves.persistence`, wave E S2), a GM card entry's and a failed repeated save's. Dice of the same faces join
the component's dice; a count worked out when it runs (`number: {type: "context", path: "area.ticks"}`) keeps its
expression and gains the added dice as a term (`{type: "add", terms: [<count>, 1]}`), instead of being read as 1.

## Damage Type Substitution

Damage-type choices are never a universal arbitrary dropdown. They only appear when a rule source
contributes a legal damage-type request. The request must provide the legal replacement damage
types and a generic effect such as `replaceDamageType` that names the affected damage components.

The changed component's `metadata.configurationChanges` records the types before and after and the source, such as a
feature or homebrew rule that supplied the substitution.

**A type chosen for good (2026-12-28).** A `damage-type` choice may name the trait kind its creature recorded the type
under (`recorded: "dr"`, optional): the one allowed type recorded as `dr:<type>` in `flags.wildpath.training` of the
Action's Item, or of the Item that gave it (`grantedBy`), becomes the damage's, and nothing is asked
(`withRecordedDamageTypes`, read with the Action's definition, so the bar, the preview and the authority agree). With none
or several recorded it is asked as written. A Dragonborn's Breath Weapon uses it: its species records the chosen ancestry
as a Resistance.

## Preview Semantics

Preview is safe to call repeatedly. It may inspect current actor resource state, choices, and
plain resolver context, but it must not:

- spend resources
- reserve resources
- roll attacks, saves, checks, damage, or healing
- create or update ActiveEffects
- mutate Actors, Items, Tokens, Scenes, Regions, Combat, or UI state
- move tokens
- treat prospective dice as rolled outcomes

Preview can show:

```text
Damage on hit: 10d6 lightning
Cost: 5th-level slot + 1 sorcery point
```

It must not claim:

```text
will deal 35 lightning damage
```

unless a later roll/physical-dice adapter has supplied actual resolved amounts to the resolution
pipeline.

## Preview And Resolution Identity

The hard invariant is:

```text
previewed configuration
= committed configuration
= resolution configuration
```

The staged pipeline accepts raw configuration responses or a `ResolvedActionConfiguration`. It
uses the effective definition produced by the configuration helper and passes the selected payment
plan to `ResourceResolver` for exact revalidation. If revalidation fails, resolution fails during
validation with the reason (`RESOURCE_UNAVAILABLE`); no payment event or mutation plan is produced.

`ResolutionState.configuration` keeps the resolved configuration, so audit tools can explain which
choices drove the resolution without requiring UI code to reconstruct it.

## Provenance

Configuration changes add provenance to affected components and cost requirements. This data is
intended for the future Rules Inspector, chat summaries, debugging tools, and homebrew validation.

Do not write feature-specific explanatory prose such as "Transmuted Spell changed fire to
lightning" inside the resolver. A renderer can turn the recorded change and source into friendly
text later.

## Target Refinement Separation

Action Configuration answers:

```text
How am I using this action this time?
```

Target refinement answers:

```text
Which physical/eligible targets are selected, excluded, protected, or overridden?
```

They may share a future HUD panel and the current PromptPort bridge, but they remain separate
domains. Damage type substitution, casting level, and optional enhancement costs belong to
configuration. Sculpt-style target exceptions, per-target save overrides, and
exclusion/protection choices belong to targeting/refinement.

## HUD And Builder Consumption

The current generic prompt adapter and the future HUD should render `ActionChoiceRequest[]` and
`ResolvedActionPreview` directly:

```text
CAST AT
[3rd] [4th] [5th]

OPTIONAL MODIFIERS
[Elemental Conversion]

DAMAGE TYPE
[Cold] [Lightning]

RESULT
10d6 Lightning

COST
5th-level slot
1 Sorcery Point
```

The HUD must not calculate upcast damage, replacement damage types, or resource legality itself.

The homebrew builder should compile friendly authoring choices into the same configuration
definitions and generic effects used by first-party content. There should not be a separate
homebrew configuration engine.

## Current Limits

Dice, attack bonuses, save DCs from actor statistics and reaction windows are built on this
configuration (rolls.md, reactions.md), and so is the homebrew builder (the item sheet's Builder,
Rules and Test tabs; homebrew-content-builder.md). Still not built: the finished HUD and spell
sheet (the action bar and the actor sheet's spell preparation stand in), reserving resources before
commit (they are spent at commit, one Action per creature at a time), and target-aware resistance
warnings.

## Upcast Targets Are "Up To" (2026-10-19)

`scaleTargets` raises `targeting.count` and keeps `refinementPolicy.minSelections` at the base count: 2024's "you can
target one additional creature" is optional. Before, Command from a 3rd-level slot needed exactly three targets.

On a `self` targeting (2026-12-05) a level that adds targets makes it `multiple` with only the added count, its user
one of them, and `minSelections` 1 (Etherealness: "up to three willing creatures (including yourself)"). Two optional
fields describe the added creatures: `range` replaces the Action's range, and `notHostile: true` admits willing
creatures only. Twinned Spell copies both. The authority assembles its targets from the configured targeting.

## Areas That Grow With The Slot (2026-10-22)

`{type: "scaleArea", levelChoiceId, baseLevel, perLevel}` adds `perLevel` feet to `area.size` for each level the choice
names above `baseLevel` (2024 Confusion: a 10-foot Sphere at 4th, 5 feet more per level). The caster's client places
the area from the configured definition, and the authority finds its targets from it too (`foundryActionArea`), so both
see the same size. The converter writes it for a dnd5e template size that is a formula of `@item.level`.
Live (14.369): an Emanation of 5 feet plus 10 per level reached the three adjacent creatures at level 1 and all six
within 45 feet at level 5.

## Spending A Chosen Amount (2026-10-19)

A configuration effect `{type: "spendAmount", resourceId, componentIds, collection?, per?, faces?}` on a `number` choice adds
that many of the pool to the Action's cost and makes each listed healing (or damage) component that amount (times
`per`). 2024 Lay on Hands: "restore a number of Hit Points equal to the points spent". Spending more than the pool
holds is refused at payment, before anything rolls. With `faces` (2026-10-24) each component is that many dice of those
faces instead: dnd5e's "(@scaling)d6" (2024 Staff of Striking: "1d6 Force damage per charge spent").
Spending 0 (2026-10-31) removes the listed components: Lay on Hands used only for Restoring Touch's conditions heals
nothing.

**Dice divided over an Action's parts (2026-12-29).** With `faces` and no `resourceId` the dice cost nothing: "5d6, divided
as you choose between the fire and the healing" is a `number` choice for each part, the later one's `max` leaving what the
earlier took (bounds reading earlier choices, below; a part given 0 is removed):

```json
[{"id": "fire", "type": "number", "label": "Fire dice", "required": true, "min": 0, "max": 5,
  "effects": [{"type": "spendAmount", "faces": 6, "collection": "damage", "componentIds": ["fire"]}]},
 {"id": "mend", "type": "number", "label": "Healing dice", "required": true, "min": 0,
  "max": {"type": "subtract", "terms": [5, {"type": "context", "path": "choices.fire.value"}]},
  "effects": [{"type": "spendAmount", "faces": 6, "componentIds": ["mend"]}]}]
```

Dice of a pool are divided the same way, each choice naming its `resourceId`.

**Dice off the damage (2026-12-06).** `collection: "reduceDamage"` with `resourceId` and `faces` makes the amount that
many dice of `faces` in the Action's `rider.reduceDamage.dice` (its `bonus` kept), paid from the pool: a reaction's
rolled reduction (reactions.md, Stone's Endurance) of as many dice as its user spends. Spending 0 removes the reduction.
Without `resourceId` or `faces`, or with `pools`, it is refused (a rider rolls one dice term; free dice would be unlimited).
Use: ward dice its creature spends as it takes damage (Bastion of Law's "expend a number of those dice, roll them, and
reduce the damage": a `damage.applied` before-phase Trigger on itself with a `number` choice `min: 1`); a homebrew
Bulwark Rune spending charges as d6s off a hit.

**Several pools, and Hit Point Dice (2026-11-28, wave E HDS).** `pools: [{resourceId, faces}, ...]` is used in place of
`resourceId` and `faces`: the amount is taken from each pool in its order, as far as the creature's pool value goes, one
cost requirement per pool used. Too few in all (or no creature known) refuses the choice
(`RESOURCE_UNAVAILABLE`) at configuration. Each listed component becomes the spent dice, one `dice` term per size; when
its expression is an `add`, only its `dice` terms are replaced and its other terms stay (a healing spell's
`add(dice, spellcasting-modifier)`), while a lone dice or constant placeholder is replaced whole, as with `faces`.
`hitDie: true | {minimum: n}` stamps `metadata.hitDie = {count, minimum?}` on each component it writes, for the roll to
read (a healing one is floored at `minimum` per die and follows its creature's Hit Die outcomes: rule-elements.md, Hit
Point Dice outcomes); without it the pools are only a cost. A single `resourceId` with `faces` writes its dice the same way (an `add`'s
flat terms kept, `hitDie` stamped); only `per`'s constant replaces a component whole.

```json
{"type": "spendAmount", "componentIds": ["healing-1"], "hitDie": {"minimum": 1},
 "pools": [{"resourceId": "hit-die.d12", "faces": 12}, {"resourceId": "hit-die.d10", "faces": 10},
           {"resourceId": "hit-die.d8", "faces": 8}, {"resourceId": "hit-die.d6", "faces": 6}]}
```

Largest die first; a size choice per use is Q154 (a). Uses: Lifedrinker heals with Hit Point Dice, as a spell may; a
homebrew feat paying its necrotic dice with Hit Point Dice (`collection: "damage"`, no `hitDie`); a sorcerer's points
spent from a borrowed pool before its own (two `pools` of one face).

**Bounds reading earlier choices (2026-11-28).** A `number` choice's `min` and `max`, and a `select-many`'s `min`,
`max` and `budget`, are ValueExpressions that read its creature (`actorSystem`) and the choices resolved before it, as `choices.<id>` (the selection: its `value`, its
`metadata.castingLevel`): such a spell's `"max": {"type": "context", "path": "choices.spell-slot.metadata.castingLevel"}`.
A bound may read only a choice listed before it. A bound it can't work out (a later or absent choice, a missing ability)
refuses the choice, as a `select-many` budget does; a misordered bound fails visibly. Another use: a Lay on Hands-like
pool spent "up to the level of the slot you expend".

**The highest option value offered (2026-12-06).** A `select-one` or `select-many` choice's `maxValue`, a
ValueExpression, leaves out each option whose numeric `value` is above it, as its request is made; so the prompt never
shows them and a pick of one is refused as unavailable. It reads the same context as other bounds plus `event`, the
event an automatic Trigger's Action answers (the configuration stage adds `state.sourceEvent`). One it can't work out
(no event: the Action used from its sheet) offers no option, never all of them. Expert Divination's slot choice
(the converter's `lowerSlotCast`): options level 1 to 5, each restoring that slot, with `"maxValue": {"type": "subtract",
"terms": [{"type": "context", "path": "event.data.castLevel"}, {"type": "constant", "value": 1}]}`, so a 4th-level
cast offers levels 1 to 3. An option without a numeric value is always offered. A wand's level choice (2026-12-27) reads
its pool so: options valued at the spell's level and up, each above the first adding a charge (`addCost`), under `{"type": "add",
"terms": [{"type": "resource-current", "resource": "wand-of-fireballs"}, {"type": "constant", "value": 2}]}`.

## An option's own effects, and restoring a pool (2026-10-19)

- **An option's `effects`.** An option of a `select-one` choice may carry its own effects, applied after its choice's
  when it is chosen (Font of Magic: each slot level adds its cost in Sorcery Points and restores that slot).
- **A `select-many` choice** applies the effects of each option it picked (2026-10-31).
- **A `select-many` budget** (2026-10-31): `budget` (a ValueExpression read with its creature) caps the sum of the picked
  options' values; one it can't work out allows nothing. Arcane Recovery and Natural Recovery pick slots (value: their
  level) up to half the class level, rounded up, after a Short Rest (a `rest.completed` Trigger with a use/decline
  option, once per Long Rest), asked only with a slot of level 1 to 5 expended. The request offers no option worth more than
  the budget (`budgetTotal`, when it can be worked out), and its dialog shows a number for each kind of option instead of a
  box for each, with Confirm held back while they add up to more.
- **A `select-many`'s restoring options** are offered only as often as the pool has expended uses (`pickable`).
- **`{type: "add-effects", effects}`** appends effects to what the Action does (Restoring Touch: each condition picked is
  one more removal, `levels: -1`, beside its `add-cost` of 5 Lay on Hands points).
- **A choice from another feature** (2026-10-31): an active feature's `flags.wildpath.choiceFor: {identifier, choice}`
  adds `choice` to its creature's Actions whose `flags.wildpath.source.identifier` is `identifier`, whenever the Action
  is read (`withContributedChoices`, action-definitions.mjs). 2024 Restoring Touch is a choice of six conditions on Lay
  on Hands, not a Bonus Action of its own. A hit offer's Action reads it too: Physician's Touch (2026-11-14) is a choice
  of Poisoned, until the end of the monk's next turn, on Hand of Harm's own offer. In place of `identifier`, `spell: {lists?, minLevel?, damage?}` (2026-11-01)
  names spells: on one of those class spell lists (`metadata.spellLists`), of at least that level (a cantrip is 0), and
  dealing damage when `damage` (2024 Overchannel's wizard spells). shortcut: a spell on the list counts whichever class
  prepared it.
  - (2026-11-21) `actions: <predicate>` in place of either names the Actions it fits by a predicate over their
    `actionTags` (rule-elements.md: `magical`, `cost:action`, `attack:weapon`, `check`...) and the type of the Item
    that brought them (`grantedBy.type`, from `flags.wildpath.grantedBy`: `gear` for a magic item's Actions). The flag
    may sit on one of the feature's own Actions instead of a feature Item, and the choice is still added once. 2024 Fast
    Hands (Q63): its Use an Object Action reads "or take the Magic action to use a magic item" into `{all: [{tagsAll:
    ["magical", "cost:action"], notTagsAny: ["spell", "attack:weapon", "check"]}, {equals: {path: "grantedBy.type",
    value: "gear"}}]}`, a `select-one` defaulting to "no" whose other option is `replace-cost` from `action` to
    `bonus-action`. So a magic item's Action-cost use may cost the Bonus Action instead, with its charges, attunement and
    equip checks unchanged. Spells cast from an item (Q121's default), a magic weapon's attack, an escape check (Portable
    Hole's) and a species' or feature's own magical Action (Breath Weapon) are left out, as is an Action no gear Item
    brought. Other plausible uses: a feature cheapening one
    kind of Action (its potions, its ranged spells), or adding a rider to every Action of a tag. The predicate also reads
    (wave D A10) `spellLevel` (its slot choice's lowest level, else `metadata.spellLevel`, else 0) and `targeting` (its
    `targeting` as written, a bare type string read as `{type}`), as a `spells` choice's `actions` does (below), and
    (2026-11-29) `mastery`, the weapon mastery its creature uses with the attack (`attack.mastery`, else null).
  - (2026-11-21) The converter's `CHOICES_FOR` row may name `keepsActions: [<activity name>...]`: the feature's
    activities kept as its own Actions, each carrying the choice; its other activities are the choice's (Rage of the
    Wilds keeps Eagle).
- **`{type: "add-to-effect", effect, ruleElements?, statuses?}`** (2026-11-21) adds rules, and statuses, to one of the
  Action's own custom effects, found by its `slug` or `id`; an Action without it is refused. They last exactly as long as
  that effect and end with it however it ends. 2024 Rage of the Wilds (Q62): a required choice on Rage (Bear, the
  default, Eagle or Wolf) adds to Rage's own `raging` effect Bear's Resistance to all but Force, Necrotic, Psychic and
  Radiant; Eagle's `rage-eagle` status, which its own Bonus Action requires, beside Disengage and Dash as the Rage starts
  (`add-effects`); or Wolf's aura (rule-elements.md). The option carries over for that Rage's whole 10 minutes (Q120
  (b)'s default; WildPath's Rage is not extended turn by turn). Rage used again is a new activation, which the book's
  "whenever you activate your Rage" and Q62's answer ("choose ... when Rage begins") ask again: another option replaces
  the old Rage, the same one refreshes it. Other plausible uses: Totem Warrior's spirits, a form or stance option on a lasting buff.
  (2026-12-06, gap cluster p-starry) The converter's `STATUS_OPTIONS` row gives an Action whose effect has that `slug` a
  required choice whose options each add the status `<slug>-<option>` to it: Starry Form's Constellation (Archer, the
  default, Chalice or Dragon) adds `starry-form-archer`, `starry-form-chalice` or `starry-form-dragon`. What a
  constellation gives (an activity named after it, 2024; a document dnd5e files under the `constellation` subtype,
  Tasha's) requires that status (`optionGate`): the Archer's Action through `requires`, the Chalice's after-cast heal and
  the Dragon's d20 floor through their predicates, and Twinkling Constellations' 20 ft Fly Speed (hover) through its
  GrantMovement's. Changing constellation as each turn starts (Twinkling Constellations) is by hand: a new Starry Form
  asks again.
- **Overchannel's effects (2026-11-01):**
  - `{type: "maximize-damage"}` sets `metadata.maximized`: the damage roll stage rolls none of its damage; each component
    is its dice at their highest, plus its modifier (a critical hit's doubled dice too).
  - `{type: "add-source-damage", damage}` appends damage components to the Action's `sourceDamage`, the damage it deals
    its own source (action-resolution.md, "Damage to its own source").
  - `scale-damage` with `collection: "sourceDamage"` scales those instead of `damage`, and its `dice.number` may be a
    ValueExpression read with its creature (Overchannel's d12s a level: none on the first use, else one more than the
    uses before it, `resource-max` less `resource-current` of its `overchannel` pool).
  - `{type: "require-level", levelChoiceId, min?, max?}` refuses the configuration unless its level choice picked a
    level in that range (Overchannel: a slot of level 1 to 5).
- **`{type: "add-damage", damage}` and `{type: "add-healing", healing}` (2026-12-06, gap cluster p-insp-spell)** append
  components to the Action's own `damage` or `healing`, rolled and resolved as its other parts. A damage part naming no
  `damageType` takes the Action's first part's type as configured when it applies (a chosen type, Transmuted Spell's,
  applied by an earlier choice). A held die added to a
  spell is the first user (classes-and-spellcasting.md, "A held die on a spell"); its part carries `metadata.oneTarget`,
  which the damage and healing stages keep for one creature (action-resolution.md).
- **`{type: "restore", resourceId, amount?}`** adds a pool of the acting creature to the Action's `restores`, refilled
  at payment up to its maximum. Its amount is by default the level its choice selected (`levelChoiceId`: a spent slot's
  level in Sorcery Points). It is refused when the creature lacks the pool or the pool is full.

- **Metamagic's effects (2026-10-19):**
  - `{type: "replace-cost", from, to}` pays one activation cost as another (Quickened Spell: `action` as `bonus-action`).
    The action bar keeps an Action usable when such an option of its own could be paid.
  - `{type: "set-range", range}` sets its range (Distant Spell).
  - `{type: "scale-duration", factor}` multiplies its effects' and concentration's durations (Extended Spell).
  - `replace-damage-type` takes a fixed `damageType` too (Transmuted Spell).
- **`{type: "set-duration", duration: {value, units}, concentration?: false}` (2026-12-05)** makes what the Action
  sustains last `duration`: its effects that last, its summon (`rounds`), its lasting area (whole rounds), its form and
  its own concentration. With `concentration: false` none of them needs Concentration and its `concentration` goes, so
  it starts none (Dragon Companion's cast option, classes-and-spellcasting.md "Cast options"). Its body is the exported
  `withDuration(definition, duration, {concentration})`, which keeps an effect's other duration keys (`expiry`) and gives
  a rolled (ValueExpression) length to effects and forms only. The converter uses it for an item's or a stat block's cast
  lasting another length than the spell's. For a longer time from a higher slot (2026-12-26) it takes `rows: [{level,
  duration?, concentration?, endless?}]` with `levelChoiceId` instead: the highest row at or below the chosen level applies
  (Hex, Bestow Curse, Dominate Person). The item's or stat block's own length (2026-12-06): the length its text gives ("duplicating the effect of the ...
  spell there for 8 hours", a rolled "for 1d4 hours") or else its cast activity's duration override (a 24-hour Charm
  Person); a spell with nothing that lasts keeps the by-hand note.
- **`{type: "remove-components", components?}`** drops the Action's plain component tags (Subtle Spell); with
  `components` (2026-12-06) only those (`["verbal", "somatic"]`: Tome of the Stilled Tongue). A costly Material
  component stays.
- **A resource choice's `effectsByResourceId` (2026-12-06)** maps a resource id to configuration effects applied only
  when the payment option spending that resource is picked (its first resource), after the choice's own `effects`: a
  slot option's pool branch (classes-and-spellcasting.md "Cast options").
- **`{type: "add-tags", tags}` (2026-12-05)** puts `tags` on the use, which action.completed Triggers and turn records
  read (a Metamagic option's `metamagic`, `metamagic:<option>`; Quickened's `no-leveled-spell-after`).
- **An option's `metadata.once` (2026-12-27)** is a list of keys. Two choices whose picked options share a key are refused
  (`CONFLICTING_SELECTIONS`): a cast option asked for twice, or two options at no cost.
- **`{type: "set-check", check}` (2026-11-21)** sets the Action's check to the one its choice decides: Escape and Free
  holding it by a Grappled and a Restrained set the chosen hold's skill, DC and `escapes`, beside `keep-effect` keeping
  its removal row. Any Action whose check depends on a choice can use it.
- **`{type: "weapon-mastery", mastery}` (2026-11-29)** uses another mastery property for the attack: the rider of the
  mastery `attack.mastery` named (its effects, and its push unless the Action's own) leaves, `mastery`'s rider joins
  (`masteryRider`, helpers/weapon-mastery.mts; a Vex is `attack.masteryBy`'s), and `attack.mastery` names it, so a
  Topple or Graze still follows. Any choice may carry it: Tactical Master's `choiceFor` over the `mastery` fact
  (classes-and-spellcasting.md, Weapon Mastery). shortcut: an Action's own push equal to the Push mastery's is taken
  for the mastery's.
- **`{type: "decline", value?}` (2026-11-21)**: with its choice's `value` (by default `"decline"`) selected, the Action
  does nothing and costs nothing ("you can": a use choice's "Not now"). Once every choice has applied, its definition is
  cut down to the keys it keeps (`DECLINED_KEEPS`: `schemaVersion`, `id`, `slug`, `label`, `category`, `tags`, `source`,
  `origin`, `targeting`, `targetChoice`, `range`, `area` without its `persistence`, `configuration`, `metadata`) with
  `costs: {allOf: []}`, so every part that acts is gone: an attack, save, check, damage, healing, effects, restores, a
  transform, summon, push, teleport, lasting area or `ends`, a part another choice added and any key added later. Its
  area's shape stays, so area targeting stays valid and is placed as before. The pipeline does not take back the
  attack, save or check the runtime prepared from the Action as written (`preparedResolverInput`), nor does the
  runtime's afterCompleted act on an option it prepared for a part the configured definition no longer has
  (`configuredOptions`: no earlier concentration ended, no lasting area left or moved, no teleport). Before this, only
  restores, healing, damage, effects and costs were emptied, so a declined Trigger still rolled its save or
  transformed. A declined Action posts no chat card (the coordinator skips `publishResult`, a reaction's child too:
  `configurationDeclined`, read from its configuration's trace). shortcut: a declined Action with a pick (`targetChoice`) still asks it, since the targets prepared for it
  need narrowing; upgrade by skipping the pick of an Action that does nothing. Limit: a declined Action still opens the
  action-declared reaction window with the tags it keeps (a spell-tagged one could be answered), as before.

## One of its own weapons, and binding a choice (2026-10-19)

- **`optionsFrom: {type: "weapons", melee?, bases?}`** on a `select-one` choice lists its creature's own weapons whenever
  the Action is read (`withOwnWeapons` in `actionDefinitionFromItem`). That is the attack Actions with `attack.weapon`,
  one per weapon, keyed by the gear that grants the attack (else the attack itself: the first that fits of a Longsword and
  its two-handed attack, `weaponForms`; the rules bound to it reach each of its attacks). `melee` and `bases` narrow it
  (Shillelagh: a club or quarterstaff). The client's prompt and the authority read the same options, so an id that is
  not one of its weapons is refused.
- **`each: "attack"`** and **`proficient: true`** (wave E B26) on a `weapons` choice: `each` lists each attack Action by
  its own Item id and name instead of one option per weapon (a Dagger's "Dagger" and "Dagger (Thrown)"), so the bound
  value is an Action another Action can use (`uses: [{action: "{{weapon}}"}]`, action-definitions.md "An Action that uses
  another"); `proficient` keeps only the attacks `attackProficient` allows its creature (True Strike: "a weapon you're
  proficient with"; a homebrew maneuver with martial weapons only, beside `bases`). With `magical: false` an attack listed
  by its own id is still judged by its weapon (the gear granting it).
- **`thrown: true`** (2026-12-06) on a `weapons` choice: only a thrown weapon's ranged attack (`attack.type` `ranged`
  with `thrown` among its `properties`), so a Dagger's thrown attack is listed and its melee one is not (Quick Toss: "a
  ranged attack with a weapon that has the thrown property"; a homebrew throwing maneuver).
- **`magical: false`** (2026-11-20, Q45 and Q109's default), on a `weapons` or a `gear` choice: "a nonmagical weapon"
  only. A weapon is magical while an attack it grants is tagged `magical` (a magic item's, from dnd5e's `mgc`), while its
  Item carries an enchantment (`flags.wildpath.enchantment`) with another key than the Action's own `enchant.key` (another
  template's binding, an infusion), or while an enabled effect on its creature makes it a magic weapon (the effect's
  `magicWeapon: "{{weapon}}"`, bound to the chosen weapon's id: Magic Weapon). An effect that only names the weapon in its
  rules (`weapon:<id>`: 2024 Shillelagh, Sacred Weapon, Pact of the Blade) does not make it magical. So magic for a while
  counts, and an enchantment may pick again the Item it already binds. The converter writes `magical: false` where the
  document's text says "nonmagical weapon" (Magic Weapon, Blessing of Weapon Enhancement), not from dnd5e's
  `restrictions.allowMagical` (false on nearly every template, Q109), and an enchantment's `magicWeapon` where it says
  the weapon "becomes a magic weapon" ("becomes magical", "counts as magical"). shortcut: `magicWeapon` does not tag the
  weapon's attacks `magical` (Magic Resistance still treats them as nonmagical); upgrade with a rule that adds tags.
- **`bindChoice`** (a choice's effect) writes the choice's value into the Action's effects wherever `{{<choice id>}}`
  stands: the weapon's id into a rule's predicate (`weapon:{{weapon}}`), or a slot choice's casting level where the token
  stands alone, as a number (`{type: "constant", value: "{{spell-slot}}"}`). It reaches `effects` deep (a granted
  Action's definition inside an effect too) and, since wave E S2, the whole `area.persistence` (each trigger's Action with
  its `targeting.eligible`, what it leaves, and every other key, such as the area bars lane A adds), a summon's
  carried area (`summon.area.persistence`) and, since wave E B26, the Actions it uses (`uses`: the chosen attack's id
  into `action: "{{weapon}}"`, and anything its `with` names) and what it `ends` (2026-12-28: `ends: {tags:
  ["{{effect-choice}}"]}`, Greater Restoration's chosen "curse" or "hit-point-drain"; a value no effect is tagged with ends
  nothing). A token standing alone as a list member takes a `select-many`'s picks as members
  (`["{{creature-types}}", "dragon"]` becomes `["fiend", "undead", "dragon"]`: a ward against the chosen creature
  types; a homebrew aura harming only the chosen types), so the stored list stays a list of strings. A token inside a
  longer string takes the value's text.
  **As a number in an effect's rules** (lane "economy"): a lone `"{{id}}"` anywhere in an effect's `ruleElements`, as a
  plain number, a `{type: "constant"}`, a dice count or a predicate's `atLeast`/`atMost` value, a nested Trigger's Action
  included, is checked as a number when its choice always picks one: a `number` choice, a slot or charges choice
  (`resource`), or a `select-one` whose every option's `value` (else `id`) is a number and that has no `optionsFrom`;
  and the choice is always asked (`required: true`, no `predicate` or `dependsOn`), as an unanswered one leaves its token.
  One option's value is stored as text; alone in a rule it is bound as a number (text inside `equals`, `oneOf` and the tag lists). A
  choice of words stays refused where a number stands. Once bound, each such rule is checked again, and one the number
  broke (a slot with no level to give) refuses the use, naming the choice and the effect. Example, a glow whose size is
  chosen: `configuration: [{id: "glow", type: "select-one", required: true, options: [{id: "20", label: "20 feet",
  value: "20"}, {id: "40", label: "40 feet", value: "40"}], effects: [{type: "bindChoice"}]}]` with the effect's rule
  `{type: "GrantLight", data: {bright: "{{glow}}", dim: "{{glow}}"}}`.
- **`optionsFrom: {type: "pools", amount?, amountExpression?, items?}`** (2026-12-29) on a `select-one` choice lists the
  Items of its creature with a spent pool (one a `GrantResource` rule of the Item, or of an Action it brought, gives),
  worked out whenever the Action is read (`withSpentPools`); the picked one regains `amount` (1 by default) or
  `amountExpression` (dice are rolled) of that pool, as a `restore` effect. `items` keeps it to the Items a predicate over
  `type`, `identifier`, `rarity` and `pool` holds for: `{"id": "refill", "type": "select-one", "label": "Item", "required": true,
  "options": [], "optionsFrom": {"type": "pools", "amount": 1, "items": {"equals": {"path": "type", "value": "gear"}}}}`.
  shortcut: its user's own Items only; a target's pools need a restore on the target.
- **`optionsFrom: {type: "compendiumSpells", lists?, school?, level?, minLevel?, maxLevel?}`** (2026-12-29) on a
  `select-one` choice lists the spells of the compendiums this world offers, by spell list, school and level (0 is a
  cantrip), one option per spell, its value the uuids of its Items, comma-joined (`withCompendiumSpells`,
  helpers/spell-catalog). What an object or a feature casts (a wand's spell, `castBy`) is no spell to pick. A spell the creature has is left out, unless it has it for a while. `grantItems: {choiceId}`
  gives the picked one: `{"id": "spell", "type": "select-one", "label": "Spell", "required": true, "options": [],
  "optionsFrom": {"type": "compendiumSpells", "lists": ["wizard"], "school": "illusion", "maxLevel": 2}}`. Each client
  loads the list as it first prepares such an Item on a creature; until then the choice is empty.
- **`optionsFrom: {type: "spells", slotChoice?, actions?}`** (wave D A10) on a `select-one` choice lists its creature's
  own spells whenever the Action is read (`withOwnSpells`), by Item id, so a forged id is refused as the weapons choice
  refuses one. A spell is listed when it is an active Action Item tagged `spell`, not unprepared (`isUnprepared`), not
  the Action itself, a cast rather than a follow-up (`isFollowUp`: `metadata.followUp` or a `fromCast` choice other than its `spell-slot` one, the test
  `action.completed`'s `cast` uses too), with a `spell-slot` choice or a cantrip (`metadata.spellLevel` 0), not brought by
  a gear Item (a scroll's or a staff's cast, as Q121's default leaves out for Fast Hands); and when
  `actions`, a predicate over `actionFacts` (`tags`, `grantedBy.type`, `spellLevel`, `targeting`), holds for it. It reads
  each spell's stored definition, never another Action as read, so two such choices cannot read each other. With
  `slotChoice` (the id of a resource choice of the same Action), each option carries `{type: "require-level",
  levelChoiceId: slotChoice, min: <its level>}`, or `min: 0, max: 0` for a cantrip, so the slot paid for it is its level
  or higher (an upcast) and a cantrip takes the choice's free option (`[]` with `metadata.freeCastLevel: 0`). Both
  resource choices append their costs, summed per pool. Put the Action's own `spell-slot` choice first: the casting level
  is the first selection that has one. Contingency's shape, as the converter reads it from its wording ("Choose a
  spell of level 5 or lower that you can cast, that has a casting time of an action, and that can target you. ...
  expending spell slots for both": `storedSpellDefinition`, wave D CO1; a qualifier it does not know leaves the spell
  by hand):

  ```json
  {"id": "stored-spell", "type": "select-one", "required": true, "options": [], "effects": [{"type": "bindChoice"}],
   "optionsFrom": {"type": "spells", "slotChoice": "stored-slot", "actions": {"all": [
     {"atMost": {"path": "spellLevel", "value": 5}}, {"tagsAll": ["cost:action"]},
     {"any": [{"equals": {"path": "targeting.type", "value": "self"}},
       {"all": [{"oneOf": {"path": "targeting.type", "values": ["single", "multiple"]}},
         {"not": {"equals": {"path": "targeting.notSelf", "value": true}}}]}]}]}}}
  ```

  beside `{"id": "stored-slot", "type": "resource", "cost": {"anyOf": [[], [spell-slot.1], ... [spell-slot.9]]},
  "levelByResourceId": {...}, "metadata": {"freeCastLevel": 0}, "effects": [{"type": "bindChoice"}]}`, both bound into its
  self effect's `storedCast` (action-definitions.md). Other plausible uses: Glyph of Warding's spell glyph
  (`atMost` on `spellLevel`), Ring of Spell Storing's casting into the ring (built: its `held-spell` choice beside
  `storeSpell`, action-definitions.md "Spells gear holds"), a homebrew item that empowers one of its
  wielder's spells of 3rd level or lower. Shortcut: the converter marks a follow-up only where dnd5e's activity spends no slot
  or the spell's text names the activity in a sentence giving it "on your next turn" or "on your later turns" (Detect
  Thoughts' Probe Deeper, `laterTurnUse`, which requires the cast's marker on its caster), or, since
  2026-12-30, where a cantrip's later activity has a cost of its own (Produce Flame's Hurl Fire, Dancing Lights' Move Lights), so a
  leveled spell's that dnd5e writes as spending one is listed as a cast, except a mishap the text deals to the caster
  (`casterMishaps`: Dimension Door's failed arrival, being expelled from Meld into Stone's stone), a follow-up since 2026-12-28;
  Q92(f)'s one-Action limit is held for the rest until the converter marks them.

Weapon enchantments use both (content-packs.md): Magic Weapon, Sacred Weapon, Pact of the Blade and Shillelagh. A
weapon's attack carries `weapon:<id>` and its ability among its tags (rule-elements.md).

Live (two browsers, 14.369): Player1's QA Caster cast Magic Weapon at 3rd level on its Longsword. The Longsword's attack
went from +3 to +5 and its damage gained +2; the Dagger stayed at +3.
