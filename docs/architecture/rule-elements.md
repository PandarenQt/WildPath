# RuleElements

RuleElements are Wild Path's declarative rule-contribution layer.

```text
Predicate
+ ValueExpression
+ Modifier
+ RuleElement
-> owning domain interpreter
```

A RuleElement is serializable data carried by an Item, ActiveEffect, condition, feature, class,
species, feat, spell, transformation, temporary effect, or homebrew package. It describes a
mechanical contribution. It is not a mini-resolver and must not directly mutate Actors, Items,
ActiveEffects, Tokens, the canvas, chat, or UI state.

## Runtime

`module/helpers/rule-elements.mjs` contains the pure RuleElement registry and collector.

The default registry currently supports these contribution types:

- `Modifier`
- `GrantResource`
- `GrantResistance`
- `GrantImmunity`, `GrantVulnerability`
- `DamageReduction`, `DamageAbsorption` (damage wards: the `DamageReduction and DamageAbsorption` section)
- `ConditionImmunity`
- `Proficiency` (its section)
- `Reveal`
- `GrantMovement`
- `Unseen` (the creatures its creature is unseen by; contributes `unseenBy`: senses-and-cover.md)
- `RollMode`, `ResourceCap`, `RollOutcome`
- `ExtraDamage`, `Aura`
- `Forbid`, `Allow`, `Unaffected`, `Suppress`
- `Trigger`
- `Phase` (read by the zero-HP hook; contributes nothing)
- `CarriedArea` (a lasting emanation its creature carries; contributes nothing; the handler checks only that `area` is
  an emanation with no lifetime of its own; `validateCarriedArea` and the areas adapter's `ownAreas` read it: the
  `CarriedArea` section)
- `Compel` (what a compulsion makes its creature do; contributes `compulsions`: the `Compel` section)
- `SummonRules` (what its creature's summons gain while they stay; contributes `summonRules`, read by each summon's
  `summonOwners`: "What a summoner's features give its summons" under Related creatures)
- `TestOffer` (spending something to change a d20 test once it is seen; contributes `testOffers`: the `TestOffer` section)
- `AttunementRequirement` (who may attune to its Item; contributes nothing; attuning reads it: the
  `AttunementRequirement` section)
- `CreatureType` (its creature's type while it applies: the `CreatureType` section)
- `ControlCreature` and `CompanionLimit` (gear that controls a creature, and what companions its creature may have:
  [companions.md](companions.md), "Control by worn gear" and "A limit on companions"; read only from its creature's own)
- `AttunementGroup` and `Unremovable` (a family of magic items; gear that will not come off; both contribute nothing: their section)

Handlers return contribution bundles only:

- `modifiers`
- `resources`
- `damageAdjustments`
- `movement`
- `rollModes`, `resourceCaps`, `rollOutcomes`
- `extraDamage`, `auras`
- `forbids`, `allows`, `unaffected`, `suppressions`
- `conditionImmunities`
- `triggers`
- `testOffers`

`GrantActionEconomyResource` was removed on 2026-10-14: nothing read it. Extra Actions are counters whose maximum
effects raise (action-economy.md).

Owning domains consume those bundles. For example, `Modifier` RuleElements feed
`WildPathStatistic`; damage adjustment RuleElements produce a profile for
`DamageAdjustmentResolver`; trigger RuleElements produce existing automation trigger definitions.

## Authoring Shape

Persisted RuleElements use a stable common envelope:

```js
{
  schemaVersion: 1,
  id: "feature.dueling.attack",
  type: "Modifier",
  label: "Dueling",
  predicate: {tagsAny: ["weapon-attack"]},
  priority: 100,
  enabled: true,
  suppressed: false,
  data: {
    domains: ["attack.melee"],
    modifierType: "status",
    valueExpression: {type: "constant", value: 2}
  },
  metadata: {}
}
```

Common fields belong at the top level. Type-specific fields belong under `data`; this lets the
Foundry data schema preserve RuleElements without changing every time a new handler is added.

`type` is the canonical key. The pure normalizer also accepts `key` and a few lowercase aliases so
future importers can adapt external data before persistence.

`schemaVersion` is required in persisted data and currently defaults to `1`. Future migrations
should use this field to upgrade RuleElement definitions deterministically instead of inferring
version from an opaque payload.

`data.attunement` (2026-12-29, optional, any type) says when a rule of gear that needs attunement counts: `"any"`, attuned
or not, or `"unattuned"`, only before (a crown whose curse ends as its wearer attunes). Without it a rule counts once
attuned, except a `Trigger`, which never waits (below) and so only uses `"unattuned"`. `attunementLets` in
effect-sources.mjs decides, for every reader. An Action the gear brings has its own `attunement` (action-definitions.md).
It does not reach effects on the Item (`itemEffectSuppressed`), cast options or an Item's plain `system.modifiers`: those
still wait. The rule rows offer it on gear that needs attunement.

## Evaluation

RuleElements use the shared Predicate and ValueExpression evaluators. They do not evaluate
JavaScript, parse arbitrary formula strings, or call Foundry APIs.

The lifecycle is:

```text
raw definition
-> serializability and schema validation
-> Predicate validation/evaluation
-> registry handler lookup
-> handler-owned payload validation
-> contribution bundle
-> trace
```

Evaluation is ordered by `priority`, then stable id. Each entry emits a trace with one of:

- `contributed`
- `disabled`
- `suppressed`
- `predicate-failed`
- `failed`

**What a predicate sees (2026-10-14).** When a creature's statistic, roll mode or roll outcome is read, a
RuleElement's own predicate sees the roll's `tags` and the creature's current `conditions`, its statuses:
- `{tagsAny: ["ranged"]}` applies only to ranged attacks, using the attack type and the Action's tags;
- `{hasCondition: "raging"}` applies only while the creature has that condition.

Before this, these predicates never matched. Data preparation (resource maxima, Speeds) does not pass them yet.

A rule on an effect also sees that effect's level as `source.level`, wherever it is read, data preparation
included. The 2014 Exhaustion table gates each of its rules this way: `{oneOf: {path: "source.level", values: [2, 3, 4]}}`.
A Modifier's predicate does not see it when a statistic is read, so its value reads the level instead: 2014
Exhaustion's "Speed halved" is a `speed.multiplier` Modifier of `{type: "table", key: effect.system.level, rows: {1: 1,
2: 0.5, 5: 1}}`, each Speed its own half (2026-10-21; before, every Speed was capped at half the walking Speed). Its
halved Hit Point maximum is one too ("Resource maximum factors").

**The 2014 rule set (2026-10-21).** Besides its conditions (`WILDPATH.CONDITIONS_2014`), the `rulesVersion` setting at
2014 makes:
- Surprised mean "can't move or take an action on its first turn, nor a Reaction until that turn ends" (movement,
  action, Bonus Action and Reaction capped at 0), ending at the end of its first turn (`WildPathCombat#_onEndTurn`)
  rather than when its initiative is rolled;
- a Long Rest give back spent Hit Dice up to half of all the creature's Hit Dice (at least one); for a multiclass
  character the largest dice come back first (2026-10-22, `longRestHitDice`), the choice that heals most later;
- Grapple, Shove and escaping a Grapple contests of two rolls (2026-12-28, action-definitions.md "Contests").
Live (14.369, the world set to 2014 and back): Exhaustion 2 took walking Speed 30 → 15; a level 4 Fighter's Long Rest
gave back 2 of 4 spent Hit Dice (all 4 under 2024); a Surprised creature had no movement or actions until its first
turn ended, and Surprised then ended.

**Healing and context (2026-10-20).** Healing reads Modifiers on `healing.spell` (a spell's) and `healing`. Their total
is added once to the first healing component, as damage's is. `getStatistic` takes a `context`, which predicates and
values see beside `tags` and `conditions`. The runtime passes `castLevel`, the level of the slot a healing spell spends
(`spentSlotLevel`), worked out from the intent's choices; null for a cast paid with an item's charges, or free. Disciple of Life uses it: `{type: "add", terms: [2, {type: "context", path: "castLevel"}]}`
while `castLevel` is 1 to 9.

**One damage roll (2026-11-12).** A damage Modifier with `data.metadata.oneRoll: true` is added to one damage roll of
the Action only ("one damage roll of that spell": Empowered Evocation, Elemental Affinity). `actionCombatStatistics`
gives its applied total as the transient `damage.modifierOneRoll`, part of `modifierTotal`; an Action whose hits each
roll their own damage (Scorching Ray's rays) gives it to the first hit's roll and leaves it off the others. Without it a
damage Modifier is on every hit's roll (Agonizing Blast, once per beam). Optional and absent by default.

**Range (2026-10-31).** A ranged Action of 10 feet or more reads Modifiers on `range.spell` (a spell's) and `range`, with
its tags, whenever it is read (`withRangeBonus`, action-definitions.mjs, before Metamagic), and adds their total to its
normal and long range. Eldritch Spear: `range.spell` +30 x warlock level on a cantrip tagged with a damage type, an
`item` Modifier so a second copy doesn't stack.

**Range by band and by factor (2026-12-29).** The same Action also reads `range.normal` and `range.long` (feet added to
or taken from one of its two ranges), then `range.multiplier`, `range.normal.multiplier` and `range.long.multiplier`,
which multiply what the additions gave: a doubled range is `{domains: ["range.multiplier"], value: 2}`. A negative total on
`range` or `range.spell` shortens both ranges (`{domains: ["range"], value: -30}`), where before it did nothing. Neither range
comes below 5 feet, and the long one never below the normal one. An Action under 10 feet is left alone. The preview, the
click range and the authority all read the changed definition.

**Reach (2026-12-25).** An Action whose range is `reach` (5 ft unless it says more; never `touch`) reads Modifiers on
`reach` the same way, and adds their total, when above 0, to its distance: `Modifier {domains: ["reach"], value: 5}`.
They see the Action's tags as a Forbid does (`actionTags`), so `{tagsAny: ["attack:weapon"]}` leaves out Grapple, Shove,
Help and spells. The range check, targeting, reactions, the Opportunity Attack and the token ruler all read that
distance. The range is marked `metadata.reachAdded`, so a weapon's Action the common Opportunity Attack takes over is
lengthened once, with the weapon's own tags (`opportunity` is not among them). Not lengthened: an Action written inside a
Trigger or an effect, which no Item of its creature carries.

**A longer touch (2026-12-29).** A `touch` Action never grows by `reach`; it reads `reach.touch` instead, so a rule says so
outright: `Modifier {domains: ["reach.touch"], value: 5}`. It stays a touch, and its range then names its feet.

**A Damage Threshold from a rule (2026-12-29).** `Modifier {domains: ["defense.damageThreshold"], value: 5}` is added to the
creature's own threshold (0 without one) in `getDamageProfile`; auras count, and its predicate sees the creature's place.
The damage resolver applies it as it does a vehicle's.

**A metal weapon (2026-12-29).** A GM marks a weapon as metal on its sheet (`flags.wildpath.metal: "yes"`, on the Action or
on the gear that grants it). Its attacks then carry the tag `metal`, for both sides' rules
(`{domains: ["attacked"], predicate: {tagsAny: ["metal"]}}`) and for the attack's hit, miss and damage events.

**Dropping to 0 Hit Points (2026-10-20).** A `Trigger` with `kind: "zero-hp"` marks what happens then; the runtime
reads it, and no dispatcher runs it. A declared Action and a reaction (an Opportunity Attack, Hellish Rebuke) read it alike
(`zeroHpAgainst`, 2026-12-27). It is read again as the damage is planned (the `zeroHpOf` service), so an Action whose own
reaction used it up finds none left.
- **`event: "health.zero"`** (its own creature): `zeroHp: {mode: "set"|"save", hitPoints, pool?, ability?, dc?, whileStatus?,
  notOn?}`.
  - `set` keeps it at `hitPoints` for a use of `pool` (Relentless Endurance). `hitPoints` is a number or a value
    expression worked out on its creature with no roll, rounded down and at least 1 (Undying Sentinel's 1 + three times
    its Paladin level).
  - `save` asks for a save of `ability` against `dc`:
    - `{base, perUse, usesPool}` is base + perUse × the uses spent (Relentless Rage);
    - `{plusDamage}` is that + the damage (Undead Fortitude).
  - `notOn` lists damage types, or `critical`, that bar it; `killed` bars it against an Action whose damage kills its
    creature outright at 0 (`killsAtZero`, killsAtZeroFor; Relentless Endurance, Relentless Rage and Gift of the
    Protectors: "not killed outright"), and the next rule that applies (Death Ward) is tried instead.
  - `poolOf: "source"` (2026-12-05, gap framework 6), on an effect's rule: the effect's giver (effectGiverActor) pays
    the use of `pool`, not its creature; with the giver gone nothing pays and the rule does nothing. In an Action the
    giver commits the payment as an ally offer's payer does (the runtime registers it); outside one the dying adapter
    pays on it. One use several creatures share holds one rescue per Action: the damage stage keeps up only those its
    payer's pools still cover, counting what earlier rescues in it spent (a second ray on one creature too). Gift of
    the Protectors: Write Name gives the named creature this rule, paid from its warlock's once-a-Long-Rest Protect
    use; Erase Name ends it (`ends: {tags, fromSource}`).
  - `instantDeath: true` (2026-12-27, Death Ward): it also negates an effect that kills its creature with no damage, and
    answers massive damage (2026-12-28), which no other rule does: for both the
    runtime gives such rules as `durability.deathWardsByTarget`; the effects stage drops the Dead row on that creature
    (`withDeathWards`) and records the rule as kept, so its effect ends and the card shows it. Not when the Action's own
    damage already used it. shortcut: such a rule with a `pool` or a save is passed over there.
  - `endsEffect: false`: an effect's rule does not end its effect once it kept its creature up (Death Ward's does, the
    default).
- **`Phase`** (2026-11-01, vehicles-and-mythic.md): `{type: "Phase", data: {on: "zero-hp", restore: <ValueExpression>,
  once?: true, flag?: "mythicPhase"}}` is a `set` rule to `zeroHpFor`: its creature stays up at `restore` Hit Points.
  Once that damage commits, `beginPhase` sets `flags.wildpath.mythicPhase` (the only `flag` accepted: the `mythic` Forbid
  reads it) and posts a public line (`WILDPATH.NOTIFY.PhaseBegan`). `once` (the default) skips it while the flag is set;
  a Phase on an effect keeps the effect. shortcut: nothing clears the flag;
  a rest or the GM resetting it comes with a creature that needs it.
- **`event: "health.reduced"`** (the source): `temporaryHitPoints` (a ValueExpression), `hostileOnly` (Dark One's Blessing).
- **`event: "healing.applied"`, `kind: "healer"`** (the source, 2026-10-31): `hitPoints` (a ValueExpression with
  `castLevel` in its context). A spell cast from a slot that restores Hit Points to a creature other than its caster
  heals the caster that much once, on top of its own healing when the spell heals it too (Blessed Healer: 2 + the
  slot's level). The runtime reads only this kind (`healedOthersFor`) before the Action (`durability.onHeal`); the
  healing stage applies it (`healerReward`).
- **`event: "healing.applied"`, `kind: "shared-healing"`** (a summoned creature, 2026-10-31): `{from: "summoner", range: 5,
  minimumCastLevel: 1, tagsAll: ["spell"]}` (the defaults). When an Action with every tag in `tagsAll`, cast at
  `minimumCastLevel` or higher, heals the creature's summoner (its Token's `flags.wildpath.summon.casterUuid`) while it
  is within `range` feet of it, it regains as many Hit Points as the summoner did (Find Steed's Life Bond). `from` has
  one value, `summoner`; any other fails the rule (INVALID). The runtime finds such summons (`sharedHealingRule`,
  `durability.lifeBonds`); the healing stage adds their plans (`lifeBondHealing`).
- These kinds (`healer`, `shared-healing`) are read by the runtime only, never dispatched: the automation dispatcher
  answers `kind: "automation"` (the default) alone and the reaction provider `kind: "reaction"` alone, which is what
  keeps them inert there.

**How it runs:**
- **The runtime** works these out per target (`durability.zeroHpByTarget`: hit points, DC, save bonus, roll mode, the
  use's payment) and for the source (`durability.onReduce`, with the targets hostile to it by Token disposition).
- **The damage stage** checks each target the damage would take from above 0 to 0. Massive damage only a rule with
    `instantDeath: true` answers (Death Ward); without one it kills.
  - It keeps the target up, asking for the save as concentration does. The world's dice policy decides: a physical
    (manual) policy prompts the target's controller, a digital one rolls.
  - A use is paid on every attempt.
  - A hostile creature still at 0 gives the source its Temporary Hit Points, once.
  - At commit each damage plan is rebased on its creature's health then. The use's payment and the reward carry
    `whenDropped: {targets, down?}` and commit only while that damage, as it commits, still takes one of `targets`
    from above 0 to 0 (not by massive damage; with `down`, it stays at 0 and planning saw it drop, as a drop only the
    commit makes is rescued after it). One that no longer holds writes nothing and
    is left out of the committed plans; a kept record whose creature no longer drops is corrected to not kept, so no
    ward ends and the card shows none. A drop only the commit makes, or that became massive damage since planning, is rescued after it (`zeroHpUnchecked`); it gives
    no reward when none dropped at planning (a shortcut, noted in the code).
  - The card shows "<feature>: stays up", never the DC or roll.
- **Outside an Action (2026-10-20):** falling, lasting areas and turn triggers run as authority Actions, so the damage
  stage covers them. A condition's damage at turn start (Bleeding, Envenomed) is checked by the dying adapter
  (`afterPlans` with `rescue`), before the dying rules:
  - `set` keeps its creature up and pays its use;
  - `save` is a save-only authority Action on it, prompted or rolled by the dice policy.

  `zeroHpFor` lives in `module/adapters/foundry-v14-zero-hp.mts`. A turn's condition damage now reaches the dying rules
  too: Unconscious, death saves, death. Before this it did not.
- **shortcuts:** manual HP edits (sheet, token bar) are not checked (the maintainer's choice); "you can" is automatic.

**Bloodied (2026-10-20).** `{bloodied: true}` holds while its creature has half its Hit Points or fewer (2024 Bloodied).
It needs the Hit Point maximum, so a rule on a maximum, a ceiling or an ability score, read before that is worked out, can't use it.

**Pools (2026-10-19).** `{poolEmpty: "<id>"}` and `{poolBelowMax: "<id>"}` read a pool of the creature by id (from
`actorSystem` or `actor.system`). A pool it lacks is neither. Persistent Rage's Trigger uses them. `{poolLeft: "<id>"}`
(2026-11-21) holds while the pool is stored with some left, so a pool not yet stored (a rolled start not yet rolled) has
none, where `{not: {poolEmpty}}` would pass: a Helm of Brilliance's powers that last "as long as it has at least one" gem. `{poolLeft: {pool: "<id>",
atLeast?, atMost?}}` (2026-12-25) is an amount left, at least 1 when unsaid. A cost paid by one pool or another needs no
predicate: `costs.anyOf` lists the ways, each a list of `{capability, amount}` (action-definitions.md).

**Stage of an Item (2026-12-29).** An object grows through `system.stages` (names in order) and is in `system.stage` (from 1),
which its sheet or an Action's stage row changes (action-definitions.md). Its rules and Actions, and the Actions it brought,
read it as the predicate `{itemStage: {atLeast?, atMost?}}` and the value `{type: "item-stage"}` ("stage" in a formula). Both are
written in as the Item is prepared (`WildPathItem#prepareBaseData`, helpers/item-stages.mjs), so every reader sees plain
numbers. An Item without stages is at 0. shortcut: a rule on an ActiveEffect the Item carries reads 0; put it on the Item.

**The ability a feat raised (2026-12-30).** `{type: "max", onlyIncreased: true, terms: [...]}` in an Item's rules or Actions keeps
only its terms of the abilities that Item raised (`flags.wildpath.increases`, recorded at level-up), or the Item that brought
the Action: "the ability increased by this feat". Written in as the Item is prepared, like a stage. With none recorded
(raised by hand), it is the highest of them all.

**Time of day (2026-12-25).** `{timeOfDay: "day" | "night" | "dawn" | "dusk" | {from, to}}` reads the hour of Foundry's
calendar (`game.time.components.hour`, or a context's `worldHour`): day is 6 to 18, night 18 to 6, dawn 6 to 7, dusk 18 to
19, and `{from, to}` whole hours from 0 to 24, `to` left out, wrapping past midnight when `from` is later. An unknown time
fails; a bad shape is invalid. It works in `requires`, a rule's predicate and a Trigger's. When the hour changes, each client
prepares the creatures whose rules or Actions read it again, then the summons of those (their `SummonRules`), with their Tokens' light and vision (`refreshTimeOfDay`; not a Token whose Actor V14 has not built, `isLazyDelta`: it is prepared with the new hour once built), so an AC at night is right without a write. Nothing
is raised at dawn or dusk: a pool "regained at dusk" is `recovery: "longRest"`, as one regained at dawn is. shortcut: a
24-hour day.

**A set's pieces (2026-12-25).** `{itemCount: {items: ["<identifier>", ...], attuned?: true, atLeast?, atMost?}}` counts how
many different Items of the list (by source identifier, as `hasFeature`) its creature has active, or with `attuned` is
attuned to, equipped or not, or with `attuned: "any"` has active though it may still need attuning; at least 1 when unsaid. The value `{type: "item-count", items, attuned?}` is the number itself
(+1 for each piece); in an Action it is worked out as the Action is read (`withItemCounts`; a Trigger's own Action counts the creature that runs it), and in the rules an Action
gives it counts their bearer's. Pieces share one pool when each carries the same `GrantResource`, with the same rule `id` and
`resourceId`: it is granted once while any of them counts. Another rule id on the same pool adds to its maximum.

**Skills and languages (2026-12-29).** `{proficientSkill: "<skill>"}` holds when its creature is proficient in the skill, by its own
training or a `Proficiency` on `check.<skill>` (half is none), as `proficientTool` does for a tool. `{knowsLanguage: "<language>"}` holds
when it knows the language, by its training ("standard" and "rare" are all of them) or a `GrantLanguage` of that language; understanding
every language, or Telepathy, is not knowing one. Both read on a target too (`targeting.eligible`) and inside `related`.

**A limit worked out (2026-12-29).** The `value` of `atMost` and `atLeast` may be a ValueExpression, worked out in the predicate's own
context: `{atMost: {path: "actor.system.resources.health.value", value: {type: "class-level", class: "monk"}}}`, a pool
(`resource-current`), an ability score, a sum. One that can't be read fails; a malformed one is invalid. A reaction's is worked out on its creature as it is offered
(`bindOwn`, `bindRelated`), but for the parts that read the event.

**Counting creatures (2026-12-29).** The value `{type: "creature-count", within?, side?, creatureType?, status?, around?}` is how many other
creatures on the Scene fit: `within` feet, `side` "enemies" or "allies" by disposition (any when unsaid), a creature type, a status. Never
the creature itself, a dead or GM-hidden one, one on another plane, a vehicle or an object (but `creatureType: "object"`). The predicate
`{creatureCount: {<the same>, atLeast?, atMost?}}` is at least 1 when neither limit is said.
- `around: "target"`, in an attack's rules, counts around the creature attacked and leaves it out beside the attacker, sides still the
  attacker's: a target standing alone is `{creatureCount: {within: 5, around: "target", atMost: 0}}` (the row's "nobody but the attacker is
  within 5 feet of the target"). As the target sees sides, it is `{type: "related", creature: "target", value: {type: "creature-count", ...}}`.
- A cap is a `min`: `{type: "min", terms: [{type: "creature-count", side: "enemies", within: 10}, 5]}`.
- It is counted as a roll is made, as an Action is read (`withCounts`) and as `requires` or a Trigger is judged. What is worked out as a
  creature is prepared (Speed, maximums, pools, senses) counts nobody: a predicate fails and a value is 0, as no move prepares it again.
- `{type: "party-size"}` is the number of characters the players own (`partyMembers`; never a summon). It works in prepared numbers too: a
  Modifier on `resources.health.max`. shortcut: such a maximum follows a change of the party at its creature's next preparation.
- `{type: "creature-size"}` is its creature's size as a step: Tiny 1, Small 2, Medium 3, Large 4, Huge 5, Gargantuan 6, as its Token stands
  now (`WildPathActor#sizeStep`), enlarged or in a form too. The creature attacked is `{type: "related", creature: "target", value: {type:
  "creature-size"}}`; "1d6 for each size above Medium" is a `table` by it or `max(size - 3, 0)`. Like a count, it is not known where a creature is
  prepared (Speed, maximums, pools, senses). A Builder formula writes it `size`.

**Wearing (2026-10-31).** `{wearing: {armor?, shield?, light?, medium?, heavy?}}`, each true or false, reads its creature's equipped
gear (`actor.items`): `armor` is any Light, Medium or Heavy armor; `light`, `medium` and `heavy` (2026-12-06) that category only; `metal` (2026-12-25) armor or a Shield of metal: as its sheet
says (`flags.wildpath.metal`, "yes" or "no"), else Heavy armor, and Medium armor whose source identifier has no "hide".
On the creature attacked it is `{related: {creature: "target", predicate: {wearing: {metal: true}}}}`; a body made of metal
is a status of its own the GM gives (`hasCondition` beside it in an `any`). A monk's (and a dancing
bard's) Unarmored Defense, Martial Arts' Monk weapon rules and strikes, and Unarmored Movement need no armor and no
Shield; a barbarian's Unarmored Defense, Mage Armor and Draconic Resilience no armor; Fast Movement no Heavy armor. With
no creature's Items in its context it holds. `requires` sees the creature (`requiresContext`'s `actor`).

**Related creatures (2026-12-05, gap framework 10, first and second slices).** A rule can depend on another creature tied to it, read
through one helper (`relatedCreature`, module/helpers/related-creatures.mjs) instead of a lookup per feature:
- `giver`: the creature that gave the effect carrying the rule (`effectGiverActor`: its `sourceRef`, else `originRef`);
  none for an Item's rule;
- `summoner`: the creature that summoned the rule's own creature, named by its Token's summon link
  (`flags.wildpath.summon.casterUuid`); none for a creature placed by hand;
- `target` (2026-12-06, gap cluster pred-facts): the creature an attack is against, which an attack's context passes
  (`related.target`: an Action's own attack, its first target's, and a reaction's attack); none in any other rule;
- `attacker` (2026-12-29): the creature making that attack, so a rule on attacks against its bearer (`attacked`) reads it;
- `mount` (2026-12-29): the creature the rule's own creature rides (its Token's `flags.wildpath.mount`). `{related: {creature:
  "mount", predicate: {}}}` is "while mounted", also inside another `related`. Read as a roll is made; mounting prepares nothing again.
- 2026-12-29, the other way round and beside it: `rider` (those riding it), `summon` (those it summoned, by their Tokens'
  summon links), `companion` (those it controls that are no summons: `system.companion`), `controller` (those that control
  it), and `bonded` (the other creature of an effect with `metadata.bond: true`, for its giver and its bearer alike). There
  can be several: a predicate asks for any one of them (`not` around it: none), a value reads the first. A dead creature still
  counts; ask for `missingCondition: "dead"`. Read as a roll is made, too: a Speed that asks for one is a prepared number, and
  waits for its own creature's next update. shortcut: each read looks through the world's
  creatures; keep them by `rulesVersion` if a world with many such rules shows it.
- `bearer` (2026-12-29): the creature whose aura gives the rule ("Aura" below); none outside an aura.

Two parts read them, in every rule whose context names its creature (`actor`) and its carrier (a Trigger's `owner`, or
the rule's `source`, the uuid of its Item or effect, as an Actor's rules and Modifiers carry it, or a rule element's
emitted Modifier through its source's `parent`): Modifiers, roll modes, extra damage, Triggers, a rule element's own
values (an ArmorClass value, a GrantResource maximum: `evaluateRuleElement` gives its handler the rule's `source` as it
gives its predicate) and the rest. A caller that knows them better passes `related: {giver?, summoner?}` (an Actor,
null, or a function giving one when first read).
- The predicate `{related: {creature: "giver" | "summoner" | "mount" | "rider" | ..., predicate}}` (one of `RELATED_CREATURES`) holds when `predicate` holds for that creature,
  judged with it as `actor` (its features, `hasFeature`; its pools; `bloodied`; `wearing`; `equals` on
  `actor.system.*`; its statuses as `hasCondition`; `distance`, below). It fails with no such creature; an unknown
  creature or a malformed inner predicate is invalid. Like `all`, it stands alone in its object.
- `distance` (2026-12-05, second slice) is the feet from the rule's creature to that creature, where the rule's caller
  measures Tokens: it passes `distanceTo(actor)`, and an automatic Trigger's (the dispatcher's `distanceFrom`) gives the
  nearest of that creature's Tokens on the Scene, measured between footprints (`tokenDistance`). It is absent with no
  measure or no Token there, so `{not: {related: {creature: "giver", predicate: {atMost: {path: "distance", value:
  30}}}}}` holds for a giver gone from the Scene. shortcut: only automatic Triggers measure; a Modifier's or a
  reaction's rule sees no `distance` (upgrade by passing `distanceTo` from that caller when a document needs it).
- The ValueExpression `{type: "related", creature, value}` works `value` out for that creature (an unknown value, so its
  rule contributes nothing, with none). Validation refuses an unknown creature.
- A reaction's trigger predicate is judged on its event, whose context names neither its creature nor its carrier, so
  the reaction provider replaces its `related` parts as it offers the reaction (`bindRelated`: `{all: []}` holding,
  `{any: []}` not): an Item's on its creature, an effect's on the effect's giver.

It replaces the reaction provider's own giver lookup: an effect reaction's `giverItem: "<identifier>"` (kept, as packs
carry it) is read as `{related: {creature: "giver", predicate: {hasFeature: "<identifier>"}}}`, so a Protective Bond's
giver must hold the feature active and, if it needs attunement, attuned. Uses: Expansive Bond widening Protective
Bond's 30 feet to 60 while its cleric has it (the converter's `EFFECT_REACTIONS`); a homebrew summon's +2 AC Modifier
while its summoner has a feature (`{related: {creature: "summoner", predicate: {hasFeature: "improved-defender"}}}`), or
its damage bonus of its summoner's Intelligence modifier (`{type: "related", creature: "summoner", value: {type:
"ability-modifier", ability: "intellect"}}`).

It also replaces a Trigger's own giver lookup (second slice): Pipes of the Sewers' Swayed ends as its swarm's turn
starts once `{not: {related: {creature: "giver", predicate: {atMost: {path: "distance", value: 30}}}}}` (its piper
more than 30 feet away) or `{not: {related: {creature: "giver", predicate: {hasCondition: "<playing status>"}}}}`. The
legacy `giver.distance` and `giver.statuses.<status>` an Item converted before carries are still read (below), through
the same giver and measure. Every read of a Token's summon link goes through `summonerUuid(token)` (an aura's
`around.notSummoner`, a Life Bond steed's `shared-healing`, an ending's `fromSource`, a dismissal's casters), and `summonerOf` resolves it for
a creature.

An added die's `refundOnFail` (an effect's `metadata.addDie`) may be a predicate judged with the roller as `actor` and
the effect as `owner`, so it reads the effect's giver: Bardic Inspiration's die is kept on a test that still fails while
its bard has Unfailing Inspiration (`{related: {creature: "giver", predicate: {hasFeature: "unfailing-inspiration"}}}`,
the converter's `UNFAILING_INSPIRATION`; classes-and-spellcasting.md "Offers on a sheet roll's or initiative's card").

**What a summoner's features give its summons: `SummonRules` (2026-12-05, gap cluster summon-mod, first slice).**
`{type: "SummonRules", predicate?, data: {rules: [RuleElement, ...]}}` on any of a creature's Items or effects changes
the creatures one of its Actions summons: each of them reads `rules` as its own while it stays, named after the Item or
effect carrying the rule (`Actor#summonOwners`, part of every rule read through `grantOwners` and of `getStatistic`; the
summoner's `getSummonRules(tags)`, `summonRulesFromRuleElements`). The summons adapter keeps the summoning Action's tags
(`actionTags`: `spell:<identifier>`, `id:<action id>`) on the summon link (`flags.wildpath.summon.tags`; a summon placed
before it has none and reads nothing), and the predicate is judged with the summoner as `actor` and those tags, so it
names the summons it changes; without one it changes all of them. It is read live, so a feature or level the summoner
gains meanwhile counts at once (Bestial Fury on a beast summoned at 3rd level). What a summon works out as it is prepared
(its Speeds) follows its summoner's effects and Items too: a change of one prepares the summons again (`refreshSummonsOf`). Its numbers are the summoner's, worked out
with the summoner as an Aura's are: a Modifier's `valueExpression` becomes its `value`, and the tables of an
ExtraDamage's `expression` (a class scale by the summoner's level) their row. Empty `rules`, or a rule of an unknown
type, is refused.
- A Trigger among `rules` (automatic or a reaction, 2026-12-25) runs as the summon, with the summon's own numbers and its
  controller's prompts (`summonedOwners`). Refused, as a summon has no document of the rule to end or to count on: the
  events `effect.ended` and `time.elapsed`, `endsEffect`, `stoppedBy`, `deferDeath` and any other `kind`; put those on an
  effect or an Item of the summon's own. A summon with no Action or turn Trigger of its own takes no turn
  (`summonInitiative`, which does not read these rules), so one on its turn needs `summon.initiative: "own"`. A `granting` item row of such a Trigger finds no Item.
- An attack's predicates see `attack.fromSummoner`, the statuses its target has from effects the attacker's summoner
  gave it (by the attacker's Token's summon link, `summonerUuid`), beside `attack.fromAttacker`; empty for a creature
  nobody summoned.
- Use: the converter's `summonMarkDamage` reads "the first time each turn it hits a creature under the effect of your
  <mark>, it deals extra <type> damage equal to the bonus damage of that spell" on a passive damage activity as a
  SummonRules rule on the feature, predicated on the summoning Action (a spell its text says it casts, else
  `SUMMONING_FEATURES`: Primal Companion's summon Action id), giving a once-a-turn ExtraDamage on attacks with
  `attack.fromSummoner.<mark slug>`, the activity's dice (Bestial Fury: `@scale.ranger.mark`, its ranger's Hunter's
  Mark die; Create Thrall: 1d6 Psychic on its warlock's Hex). Bestial Fury's beast using its Strike twice stays by hand
  (noted), as Create Thrall's Temporary Hit Points do.
- Homebrew: a familiar whose attacks count as magical while its summoner has a pact (a Modifier or a tag rule in
  `rules`), a summon's +2 AC from its summoner's feature, a conjurer's spirits gaining its Proficiency Bonus to damage.

Not built yet (the book rows of the framework): the summoner's view of its summons (`summon`), the rest of a feature
that changes the creatures another Action summons (Investment of the Chain Master's speed choice, Bonus Action command,
magical attacks, DC and resistance reaction: SummonRules can carry most of them once read), summon bonuses that read
the summoned creature's own Hit Points or Hit Dice (Phantasmal Creatures, Primal Companion), an after-cast effect on the
creature a cast summoned (Planecaller's Codex), the rest of the companion command economy (companions.md "Commanded
summons": Exceptional Training's Force is a SummonRules `damage-types` RollOutcome now), the Steel Defender's Improved
Defender (its stat block's own rules) and Expansive Bond's Resistance.

**Damage profile context (2026-10-31).** A creature's damage profile (`getDamageProfile`) reads its rules with its
conditions, the light its Token stands in (`inSunlight`, `inBrightLight`) and its place (`environment`, below): a Stars druid's Full of Stars resists
while it has `starry-form`; a shadow dragon's Living Shadow resists outside Bright Light.

**Target health (2026-10-31).** An attack's context has `targetDamaged` (missing Hit Points: Colossus Slayer, Blood
Frenzy) and `targetBloodied` (half or fewer: Warrior's Wrath), reactions' attacks included.

**Target and combat facts (2026-12-06, gap cluster pred-facts, first slice).** An attack's context, reactions' attacks
included, also has:
- its target as a related creature (`related.target`, "Related creatures" above), so any predicate about it reads
  through `related`: Terror Frenzy's "advantage on attack rolls against Frightened creatures" is a RollMode on `attack`
  with `{related: {creature: "target", predicate: {hasCondition: "frightened"}}}`; its features, pools, `bloodied` and
  scores read the same way.
- `round` and `targetActed`, in a started combat its attacker fights in (`combatTurnContext`, creature-tokens): the round,
  and whether the target has taken a turn in that combat. A target with no Combatant there has not; the Combatant whose
  turn it is has. Both are absent outside a started combat, so a rule written `equals ... false` never holds there.
  Its recorded turn start decides (`turnStarted` on the Combatant), so one that joined ahead of the current turn has not. Both facts are an attack's: a spell's or a save's damage has no attack
  context, so an ExtraDamage on them never holds there.
- Lane "economy" (2026-12-25) adds, all optional to read:
  - `attackedThisTurn` and `startedThisTurn.<status>` (root facts of an automatic Trigger's predicate, as of an Action's
    `requires`: `turnFacts`): its creature made an attack roll, or got an effect with that status, this combat turn. A
    `turn.ended` Trigger reads the turn that ended ("it ends if you didn't attack on your turn"). With `around.on: "others"`
    they are the Trigger's own creature's, as its `conditions` are, not those of the creature whose turn it is.
  - `attack.firstTurn`: true on the attacker's first turn of its started combat: round 1, or the round its first turn
    started in for one that joined later (`flags.wildpath.firstTurn` on its Combatant: `beganIn`). An automatic Trigger's predicate and an Action's `requires` read the same as the root fact `firstTurn` (on
    `turn.started` and `turn.ended` that turn's own round, also `event.data.round`); a reaction reads the root fact
    `round` of the event source's combat (null outside one), so "on your first turn" is `data.ownTurn: true` with `{equals:
    {path: "round", value: 1}}`.
  - `attack.movedToward`: the feet its attacker has moved straight toward the target this turn, up to where it stands
    (`movedToward`, forced-movement): the longest last part of its recorded path (V14's `movementHistory`) within half a
    field of one line, each step nearer, a teleport ending it. "Moved at least 20 feet straight toward the target" is
    `{atLeast: {path: "attack.movedToward", value: 20}}`. 0 outside its own turn of a started combat. shortcut: a push on
    its own turn counts too.
  - `attack.targetSubtype` and `attack.attackerSubtype` beside the types (`system.details.subtype`, null when empty), and
    `save.sourceSubtype` beside `save.sourceType`.
- **Alignment (2026-12-29).** `system.details.alignment` of a creature or character ("lawful good", "neutral", "unaligned";
  `helpers/creature-facts.mjs` `ALIGNMENTS`), picked on its sheet and converted from the SRD stat blocks. Rules read it at
  `actor.system.details.alignment`, `attack.targetAlignment`, `attack.attackerAlignment`, `save.saverAlignment`, `save.sourceAlignment`,
  `event.data.targetAlignment` and a reaction's `targetAlignment` and `sourceAlignment`, whole or by one word: `{equals: {path:
  "attack.targetAlignment", value: "evil"}}` is any evil, "neutral" any alignment with it. It is empty until filled in, and an
  empty one meets no question: `{not: {equals: ... "good"}}` fails for it too (`predicates.mjs`, `unknown`). An
  `AttunementRequirement` asks it in `requires`.
- **More roll facts (2026-12-29)**, all read live:
  - an attack: `attack.attackerSize`, `attack.targetSize` and `attack.targetLargerBy` (sizes the target is larger than its attacker,
    below 0 smaller); `attack.targetConcentrating`; `attack.attackedThisTurn` (its attacker made an attack roll before this one
    this combat turn; `false` is "its first attack this turn"), `attack.firstInOrder` (first in the Initiative order; `firstInOrder` in `requires`, which also has `acted`: it has had a turn in this combat by its Combatant's recorded turn start, or has it now);
  - a save: `save.resists.<type>` and `save.immuneTo.<type>` (the saver's Resistance and Immunity to that damage type; one it has
    only `from` some causes is left out) and `save.fromSaver.<condition>` (what the Action's user bears from the saver);
  - `initiative.rolled` tells `event.data.natural`, its d20 as rolled (null for a typed formula, or a roll shared later).
  - An attack's Modifiers, extra damage and outcomes see `attack.longRange`, `attack.enemyNear`, `attack.enemyNearIgnored` and
    the underwater facts too, which only its roll modes saw before.
- **`hasFeature: "<identifier>:<choice>"`** (2026-12-30) holds while that feature's granted Items are those of that choice
  (`grantItems`' `flags.wildpath.grantChoice`): Nature's Ward's Resistance follows the land chosen at the last Long Rest
  (`circle-of-the-land-spells:arid-land`), and Nature's Sanctuary gives its druid's through `related`'s giver.
- **`classLevel`** (lane "economy") is a predicate on the rule's creature: `{classLevel: {class: "<class id>", atLeast?:
  number, atMost?: number}}`, at least 1 level when unsaid, read as the `class-level` value reads it; a creature without
  the class fails, a bad shape is invalid. It works wherever `hasFeature` does, inside `related` too (the giver's level).
- Converter reads, each a whole sentence with its creature as subject (a gate, another subject, a negation or a trailing
  qualifier is no match): `attackFactRules` (a feat's wording: Advantage against a creature with a condition, folding a
  passive utility carrying nothing beside it; 2024 Assassinate's
  first-round Advantage against a creature that hasn't taken a turn; Medium Armor Master's "add 3, rather than 2, to your
  AC", a `defense.ac` Modifier gated on `wearing.medium` and the score, replacing dnd5e's ungated +1) and
  `unactedTargetDamage` (a passive damage activity "when you damage a target that hasn't taken a turn in this combat": an
  ExtraDamage on `attack.targetActed` false, Halfling Canine). Assassinate's Sneak Attack damage and Death Strike's
  doubling stay by hand.
- Homebrew: a duelist's bonus against a Prone or Restrained creature, a scout's first-round damage, a spirit's bite that
  hits harder on a creature that hasn't acted.

**DamageDieMinimum (2026-10-31).** `{domains, minimum, damageTypes?}`: the least each damage die of an Action's damage in
its domains counts as (`damage.weapon`, `damage.spell`, ...), by its tags; the highest that applies to a component's
damage type. It is rolled as the dice's `min` modifier (`2d6min3`, Foundry's own), so digital dice apply it and a
physical roll's prompt shows it. 2024 Great Weapon Fighting: 3, on melee attacks with the `two-handed` property (a
Two-Handed weapon, or a Versatile weapon's two-handed Action).

**Recorded choices in rules (2026-10-31).** In any array of a rule's `data`, the string `"{training:<kind>}"` stands
for the values its own Item records under that kind in `flags.wildpath.training` (`adept:fire` gives `fire`; several
recorded values give several entries), as `{item}` names the Item in a GrantResource id. A rule whose placeholder has
nothing recorded (the choice not made, or still pending: `*`) is dropped rather than read with an empty list, which
would often mean "every type". It is filled in per Item (`withRecordedChoices`, level-up), so each copy of a repeated
feat reads its own choice. The creature's statistics (`getStatistic`) and grants (`grantOwners`) read Item rules
filled in; Triggers the reaction and automation adapters read are not, so a placeholder there stays literal. A trait
kind the training merge and `trainingRuleElements` do not know (`adept`, a homebrew `storm`) is a plain recorded
choice. 2024 Elemental Adept: `DamageDieMinimum {domains: ["damage.spell"], minimum: 2, damageTypes:
["{training:adept}"]}` and an `ignore-resistance` RollOutcome on `damage.spell` with the same types.

**Weapon damage rolled twice (2026-10-31).** A feature's `flags.wildpath.damageTwice: true | {tagsAll?: string[],
once?: "turn" | null}` (2024 Savage Attacker: `true`, read as `{tagsAll: ["weapon"], once: "turn"}`) makes the hits of
attacks with every tag in `tagsAll` (the attack's type and statistic (`weapon`: a weapon Action carries no "weapon"
tag of its own; an Unarmed Strike is no hit with a weapon and never fits `weapon`), its Action's tags, the weapon's category and properties) carry `bestOfTwo` in their damage statistic.
With `once: "turn"` each feature has its own use a turn (`flags.wildpath.onceUsed.<item id>-damageTwice`, recorded by
the hit like a once-per-turn extra). A fitting feature with `once: null` is taken before one not yet used this turn, so
a once-a-turn use is not spent on a hit the unlimited one covers; among those, the first. `once: null` applies on every
hit. It only ever rolls the weapon's own die (its
`weapon-base` component), so `tagsAll` can narrow among weapon attacks (`melee`, `category:martial`) but cannot reach a
spell. The weapon's die is rolled as Foundry's dice pool `{1d8,1d8}kh` (doubled dice in both on a
critical), the higher total kept; a typed total has the single roll's bounds. Its user would always keep the higher, so
nothing is asked.

Invalid or unknown RuleElement types fail explicitly in the collector result. Disabled,
suppressed, or predicate-failed entries fail closed by contributing nothing while remaining visible
to rules-inspector tooling.

The registry is deliberately small and centralized. Registering the same normalized type twice
throws unless the caller explicitly passes a replacement option. Adding a new RuleElement type
should therefore be a localized Rules-domain change plus tests for its owning contribution shape.

## Validation And Serialization

`validateRuleElementDefinition()` rejects non-plain or non-JSON data, including functions,
symbols, bigint values, circular structures, and non-finite numbers. Invalid Predicate shapes are
reported as invalid RuleElements rather than silently skipped as ordinary predicate failures.

`serializeRuleElementDefinition()` returns a normalized plain definition suitable for:

```text
serialize
-> persist
-> reload
-> validate
-> evaluate
```

RuleElement evaluation clones authored data before dispatch and must not mutate the definition or
the evaluation context.

**Checked when written (2026-10-21).** `module/helpers/rule-guard.mjs` puts a list's problems in
words, one per rule ("Rule 2: Unknown RuleElement type: Nope"), from `ruleIssues`: the shape, an
unknown type, and a rule that needs no context but cannot be worked out. The item and effect sheets
list them on their rules tab and keep an unsaved draft with them; the actor sheet flags an Item or
effect whose stored rules have any. An Item or ActiveEffect update (from a sheet, a macro or the
API) that would add a problem the stored list lacks is refused in `_preUpdate`, and its user is told
which. A creation is not refused, so an import with a broken rule still arrives and is flagged. The
check is not in the data field itself: a stored document failing its schema would be hidden from the
world as invalid. The reasons after "Rule n:" are the validator's own (JSON paths, in English): they
are for the content's author.

## Persistence

The base Item and ActiveEffect data models now persist:

- legacy `modifiers`
- new `ruleElements`

Legacy `modifiers` remain supported so existing data keeps working. New content should prefer
RuleElements unless it is intentionally writing the low-level modifier primitive directly.

Generic WildPath ActiveEffects use the `effect` subtype; `base` is Foundry V14's reserved fallback
ActiveEffect type and must not be declared by the system manifest. Development worlds which already
stored explicit ActiveEffects as `type: "base"` need those records migrated to `effect` or
`condition` before startup validation. An effect made without a type (a macro, another module) gets `base`, so the
system gives it the same data model as `effect` (`wildpath.mjs`).

WildPath ActiveEffect data models extend `foundry.data.ActiveEffectTypeDataModel` by preserving the
inherited schema first, including Foundry's native `system.changes`, then adding WildPath
`modifiers` and `ruleElements`.

## Current Integration

`WildPathActor#getStatistic(domain)` consumes `Modifier` RuleElements from active embedded Items
and applicable ActiveEffects alongside legacy modifier entries.

`ConditionTriggerResolver` consumes `Trigger` RuleElements from condition ActiveEffects and matches
them against semantic events such as `turn.started`. Its current payload support is intentionally
narrow: a condition trigger may plan a durability change through `DurabilityResolver`, but it does
not execute an action, open a reaction window, roll damage, create chat, or mutate a document.

`Bleeding` is the representative migrated condition:

```text
Bleeding condition config
-> persisted Trigger RuleElement
-> turn.started
-> ConditionTriggerResolver
-> DurabilityResolver mutation plan
-> WildPathActor Foundry update adapter
```

`system.dot` remains as a temporary compatibility payload for old condition effects. If a
condition effect has no `ruleElements`, `ConditionTriggerResolver` translates legacy dot ticks
into synthetic Trigger RuleElements. If persisted RuleElements exist, they are authoritative and
legacy dot data is ignored to avoid double application.

**Reaction triggers.** The Foundry reaction provider
(`module/adapters/foundry-v14-reaction-provider.mts`, installed as `game.wildpath.reactionServices`)
turns `Trigger` RuleElements of `kind: "reaction"` on active Items into reaction triggers for any event:
movement steps, staged and native (`event: "movement.transition-proposed"`, phase `interrupt`), and
ordinary Actions (`action.declared`, `attack.hit`, `attack.miss`, `check.succeeded`, `check.failed`, `damage.applied`, `damage.reduced`,
`push.applied`; `damage.reduced`'s `data.reducers` and the `damageTypeFrom` key are in reactions.md, "After a reduction"):

- A Trigger's setting is its own `data.policy`, else its Item's. One with a `policy` is no choice, so it has no toggle on the
  action bar (a Ghoul's Claw: its save on every hit; 2026-12-30).
- The reaction's Action is the trigger's inline `data.action`, the Item itself (an Action
  Item), or the Action named by `data.reaction.actionId`. An inline Action on a feature is a reaction nobody can use by
  hand: no Action Item exists to click (Fanatical Focus's refill on its Rage, Studied Attacks' and Eldritch Strike's marks).
  On an Action Item, a `reaction.actionId` naming another usable Action of its creature wins over the Item itself (wave
  E B28): the offer is that Action as `usedDefinition(own, {})` gives it, paid with the carrying Item's costs beside
  any limited pool's charge it keeps, at the
  carrying Item's reaction setting, labelled "<Item> (<Action>)" (reactions.md).
- Each such Token also becomes a movement observer: reach in fields comes from that Action's reach range,
  hostility from opposed Token dispositions (a neutral creature once it turned hostile: `tokensHostile`, reactions.md).
- Put the event predicate in `data.triggerPredicate`; its `tagsAny`, `tagsAll` and `notTagsAny` read the event's tags, as `match` does; `predicate` (or `data.predicate`) is the RuleElement's
  own activation predicate and is evaluated without the event. The event predicate also sees each reactor's relation
  to the event's source, `toSource.{self}.hostile|distance|sees` (reactions.md).
- `{self}` in a predicate `path`, or as a whole `match` value, is bound to this reactor's Token id. `{item}` in a `match`
  tag (`tagsAll: ["item:{item}"]`, 2026-12-27) is bound to the gear that brought the Trigger's Item, else that Item itself:
  a Bite's own "on a hit". Only a reaction's `match` binds it, not an automatic Trigger's.
- `asOpportunity: true` offers it exactly when its creature's Opportunity Attack could be, beside that attack;
  `eachAction` (a predicate over `{tags: actionTags, action}`) makes one option of each matching Action Item of its
  creature; `rider: {...}` adds to its Action's `rider` for that Trigger alone (2026-12-28: Shield's second Trigger, on a
  Magic Missile's damage, has `rider: {reduceDamage: {all: true, every: true}}`, which its first, on an attack, has not);
  `replaceCost: {from, to}` pays its Action's `from` capability as `to`. War Caster's reactive spell is the
  three together (reactions.md). `besideOpportunity: true` (movement only) keeps the common Opportunity Attack offered
  beside a movement reaction of its own, which is offered when the mover enters its own Action's reach (Reactive Strike).

**Reactions an effect carries.** A reaction Trigger with an inline `data.action` may sit on an effect's `ruleElements`
(a custom effect an Action applies). While the effect is on a creature, that creature has the reaction
(`effectReactionItems`): `save.dc.fromSource` is the DC of the creature that gave the effect, frozen as the effect lands, and `"{{level}}"` the
effect's own level (`effectActionDefinition`, shared with a custom effect's `grantedActions`, the Actions it gives its
creature to use from the bar: action-definitions.md). A melee hit answered at once is the retaliation shape, the same Trigger a stat block's Corrosive
Form has, here carried by a spell's effect for as long as it lasts (2026-11-07):

```js
{type: "Trigger", id: "retaliation", data: {kind: "reaction", event: "attack.hit", policy: "always",
  match: {phase: "interrupt", targetTokenId: "{self}", tagsAny: ["melee"]},
  triggerPredicate: {atMost: {path: "toSource.{self}.distance", value: 5}},   // "within 5 feet of you" (optional)
  // or {oneOf: {path: "sourceType", values: ["fiend", "undead"]}}: the attacker's creature type
  action: {schemaVersion: 1, id: "action:fire-shield-retaliation", label: "Fire Shield", tags: ["magical"],
    costs: {allOf: []}, range: {type: "special"}, targeting: {type: "single", required: true, count: 1},
    damage: [{id: "damage-1", expression: {type: "dice", number: 2, faces: 8}, damageType: "fire"}]}}}
```

Its Action targets the attacker. Instead of damage it may carry a `save` (with `fromSource`) and the `effects` a failure
gives. Damage that grows with the slot is a `table` keyed on `{type: "constant", value: "{{spell-slot}}"}` with the
spell's own amount as its `default`; the casting Action's spell-slot choice binds the token (`bindChoice`) when the
effect is applied. The same table carries a start-of-turn Trigger's growing damage in an effect (Ensnaring Strike's
1d6 more per slot level); the converter's `slotGrowth` writes both, and `bindSlot` adds the `bindChoice` to any spell
whose effects read the token. The converter writes this from a spell whose text says "a creature (within 5 feet of you) hits you
with a melee attack" or "a Fiend or an Undead hits an affected creature with a melee attack": dnd5e's passive damage
or save activity (else the damage its text rolls) goes on each effect its use applies. A damage of several types is the
type its text gives each effect by name ("2d8 Fire damage from a warm shield": Warm Shield). A self spell with no effect
gets one for its duration to carry it (Armor of Agathys). SRD: Fire Shield's two shields and Holy Aura's Holy Protection,
which also takes "other creatures have Disadvantage on attack rolls against them" as an `attacked` Disadvantage RollMode.
By hand: Armor of Agathys ending early when its Temporary Hit Points are gone (noted), Holy Aura's Emanation following
its caster (the effect is given when cast, to the creatures its caster picks in it, never the caster itself), and Fire Shield's light. Not yet checked in live Foundry.

An opportunity attack is authored as:

```js
{type: "Trigger", data: {kind: "reaction", event: "movement.transition-proposed", match: {phase: "interrupt"},
  triggerPredicate: {all: [
    {equals: {path: "event.data.movementKind", value: "voluntary"}},
    {equals: {path: "event.data.relations.{self}.leavesReach", value: true}},
    {equals: {path: "event.data.relations.{self}.context.hostile", value: true}}]}}}
```

2024 Shield ("when you're hit, +5 AC until the start of your next turn, including against that attack") is an
Action with this Trigger, a Reaction cost, `self` targeting, and a custom effect (action-definitions.md):

```js
{targeting: {type: "self"}, costs: {allOf: [{capability: "reaction", amount: 1}]},
 effects: [{type: "effect", name: "Shield", ruleElements: [{type: "Modifier", data: {domains: ["defense.ac"], value: 5}}],
   duration: {value: 1, units: "turns", expiry: "turnStart"}}]}
// ruleElements: [{type: "Trigger", data: {kind: "reaction", event: "attack.hit", match: {phase: "interrupt", targetTokenId: "{self}"}}}]
```

The attack is scored again after the reaction, against the raised AC; a natural 20 still hits. Live (two
browsers, 14.369, physical dice): a goblin's 13 hit Player1's wizard (AC 12). Player1 chose Shield, the card
showed a miss, the wizard kept the Shield effect, and its reaction was spent.

A counterattack ("when a creature hits you, strike back") is authored as:

```js
{type: "Trigger", data: {kind: "reaction", event: "attack.hit",
  match: {phase: "interrupt", targetTokenId: "{self}"}}}
```

Live (two browsers, 14.369): Player1's Strike hit a GM-controlled guard. The GM was offered the guard's
Counterattack before the Strike's damage was committed. The counterattack hit Player1's attacker for 3,
the guard spent its reaction, and the Strike's 6 damage still landed. The player saw two public cards,
the guard's Counterattack, then the Strike.

Live (Quench, 14.369): a hostile guard with this Trigger on its melee Action attacked a friendly mover
leaving its reach (6 damage, reaction spent, movement finished), with no injected services. Live in two
browsers: the same guard attacked a player's native move before its first step
([movement-paths.md](movement-paths.md#before-step-reactions-in-native-drags)).

**Repeated saves (2026-10-19).** An Action's effect row may say `repeatSave: "turnEnd"` (or `"turnStart"`): 2024's "At
the end of each of its turns, the target repeats the save, ending the spell on itself on a success". When the Action
applies it, the effect stores the save it repeats (`flags.wildpath.conditionEffect.metadata.repeatSave`: its timing,
ability and the DC it resolved to, or the row's own: action-definitions.md, Saved against again). At that boundary of the creature's own turns, the automation dispatcher has it roll
that save again as an authority Action (one per Action, source and save: `repeatSaveGroups`), and a success deletes every
effect that save let in. The converter reads the 2024 wording (Hold Person, Hold Monster, Blindness/Deafness, Slow,
Confusion, a dragon's Paralyzing Breath: 18 SRD Actions); the Builder's effect rows have "Save again". Live (two
browsers): Player1's QA Caster held the Bandit Captain (Paralyzed, DC 14); at the end of the Captain's turn in combat it
saved again, 17, and Paralyzed ended.

An effect row may also say `repeatOnDamage: true` (with or without `repeatSave`): "Whenever the target takes damage, it
repeats the save" (Dominate Person). The damage of the Action that gave it, or of the hit a reaction giving it answered,
repeats nothing (`metadata.resolutionIds`), nor does damage whose own `damage.taken` Trigger gave it, as it ends no `endsWhen: "damaged"` effect. Its stored save carries `onDamage: true`; the dying adapter dispatches
`damage.taken` to a creature bearing such an effect, and the dispatcher repeats that save then, tagged `repeat:damaged`,
so a RollMode predicate (`tagsAll: ["repeat:damaged", "spell:hideous-laughter"]`, the second tag one its Action's save
keeps) can give Advantage on it alone, not on another effect's damage-repeated save (Hideous Laughter's marker effect). The converter also reads the 2014 "can repeat the saving throw at the end of each of its turns" and "the
target can make another Wisdom saving throw. On a success, the spell ends" (2014 Hideous Laughter's ", and each time it
takes damage," and "advantage on the saving throw if it's triggered by damage" too); a repeat's roll mode in a case its
text names ("with disadvantage if the tarrasque is within line of sight") is a by-hand note. Each damage mutation plan
is one instance of damage: an Action plans one per hit on a creature, all its damage types together, so a creature two
of one Action's attacks hit (Scorching Ray) repeats the save twice. A condition's damage at turn start (Bleeding) is an
authority Action (`turnDamage`) and repeats it too. The Builder's rows do not edit it. Not yet checked in live Foundry.
With `metadata.repeatSave.damageFrom: "others"` (2026-12-30) damage its giver dealt repeats nothing (a Harpy's song), with `"giver"` only that damage does (Sympathy); the dying
adapter names who dealt it (`event.data.damagerRef`, an actor's uuid, absent for damage of nobody's Action).
A repeated save runs as its own saver, but it is made against its effect's giver (2026-12-30): `save.giverRef` on the Action the
dispatcher builds names it, so `save.sourceType`, `save.sourceSubtype` and `save.fromSource.*` read that creature. Protection from
Evil and Good's Advantage "on any new saving throw against the relevant effect" is that and the tag `against:charmed`.
shortcut: its distance and side facts (`sourceToken`) are still the saver's own.
An effect tagged `ended-by:<spell>` (the converter's `endedBySpells`, from "can also be ended by the Greater Restoration, Heal, or
Wish spell") ends when a creature is targeted by that spell, whose Action ends the tag. Wish has no Action that does; its GM does.

An effect with a bare `metadata.repeatSave: {}` keeps the Action's ability and DC with no moment of its own, for what asks for that
save (`Compel`'s `saves`, `ends.instead`).

An effect a lasting area gives as a turn starts or ends (Conjure Elemental's Restrained) repeats no save at that same moment: the
Combat hands the dispatcher the effects its creature had before its areas answered (`data.hadEffects`, 2026-12-30).

A repeat may also deal damage on a failure (2026-11-12): an effect row's `repeatDamage` (damage components, only beside
`repeatSave`: a save its damage repeated would repeat on that damage again) is stored as `metadata.repeatSave.damage`
when the effect is applied, after the Action's configuration, so a component that keeps its Action's id (`damage-1`)
has the slot's added dice and a chosen damage type (`configuredComponents` in action-configuration.mjs: Phantasmal
Killer cast at 5th level repeats 5d10). `repeatSaveGroups` takes the first stored damage of a group at a turn boundary
(never for `damage.taken`), and after a failed repeated save the dispatcher runs `repeatDamageDefinition(group)`, a
second Action dealing it; a success still ends the effects and deals nothing. Both Actions are the saving creature's
own, as any repeated save is; the damage one is untagged, as a condition's turn damage (Bleeding) and an effect's
Trigger (Ensnaring Strike) are, so that creature's own spell-damage rules (Empowered Evocation, Elemental Adept) do
not reach it, as it is sourceless damage, and the caster's never do. The converter reads 2024 "makes a <Ability> saving throw at the end of each of
its turns. On a failed save, it takes the <Type> damage again | <dice> <type> damage. On a successful save, the spell
ends" ("again" copies the Action's own component, its id kept) and 2014 "At the end of each of the target's turns ...,
the target must succeed on a <Ability> saving throw or take <dice> <type> damage. On a successful save, the spell
ends", on the first effect a failure gives; dnd5e's passive save beside it (Weird's "End of Turn Save") is that repeat.
Not yet checked in live Foundry.

A repeat may count its outcomes (gap-analysis F5a, 2026-11-29): `metadata.repeatSave.successes` (default 1),
`failures` and `failed` (action-definitions.md). The group's tally lives on each of its effects
(`flags.wildpath.repeatTally: {successes, failures}`, written only for a counted repeat), `repeatSaveGroups` reading
it and the counts from the first effect that has them. After each resolved repeat the dispatcher works out
`tallyRepeatSave(group, saved)`: below its count it writes the new tally; at a count it ends the group's effects, a last
failure first running `repeatFailedDefinition(group)` (an untagged cost-free Action on the creature itself applying
`failed`). A last failure of a count without `failed` keeps the effects and clears their repeat save and tally: they
last on with no more saves (Contagion, 2026-12-26). `persists: true` is a repeat no outcome ends: a success does nothing
and each failure applies `failed` (Bestow Curse's lost turns). Each failure still deals `repeatDamage` first. One the dispatcher never resolved counts nothing. The
converter's `countedRepeat` reads "repeat the save at the start of each of its turns" or "makes a <ability> saving
throw at the end of each of its turns" (its ability the repeat's own), "After three successful saves, the <x> ends" or
"If it successfully saves three times, the <x> ends", "If it fails three times, it has the <Condition> condition" and
"On each successive failed save, the creature takes 3 (1d6) <Type> damage". On a save Action whose failure gives
effects they carry it (the damage on the first); with none, a marker named for the document does (2024 Burnt Othur
Fumes), and a passive damage activity of those dice is folded in. On a table row rolled for each creature (Prismatic
Spray's rays, Prismatic Wall's layers) the effects the row names carry it, and a follow-up save named for that row on
its ability ("Indigo Save (Con)") is no Action of its own. "saves against this spell three times ... Petrified condition
for the duration" (Flesh to Stone, 2026-12-27) is the spell's own second condition, as Sleep's Unconscious is: a marker of
the spell on the creature holds its duration and the caster's concentration, and Restrained or Petrified ends with it
(`statusEnds`; the converter's `sustainStages`). Its Petrified watches it `early`, so it stays once the
marker's minute has run out (2026-12-30). Not yet checked
in live Foundry.

**Automatic triggers.** A `Trigger` of kind `automation` (the default) on a creature's active Item or
enabled non-condition effect runs without asking anyone. The general automation dispatcher
(`module/adapters/foundry-v14-automation-dispatcher.mts`, `game.wildpath.automation`) runs it when its event
happens to that creature:

- `turn.started` and `turn.ended` come from `WildPathCombat`.
- `effect.ended` comes from `deleteActiveEffect` (active GM): only the ended effect's own `effect.ended`
  Triggers run (an explicit owners list), with its creature as source and only target. A deletion that is no
  ending carries the operation flag `{wildpath: {ended: false}}` and runs none: the rollback of the Action that
  made the effect, and its replacement by another choice of itself (`condition-effect-commit-resolver.mjs`).
  Every other deletion counts, an expiry, a concentration ending or a GM's by hand alike; code that deletes an
  effect for bookkeeping must pass the flag. An effect an Action's condition delta ends inside its transaction is
  deleted with `{wildpath: {endsAfterCommit: true}}`: the active GM's hook skips such a deletion it made itself, and
  the transaction's `afterCommit` runs its `effect.ended` Triggers once every write has landed, so a rollback that
  restores it (with `{wildpath: {rollback: true}}`) never ran them. One another client's transaction made (a rest on a
  Player's client) still runs as it lands (shortcut: its rollback cannot take that run back). Haste's lethargy is one: `{type: "Trigger", data: {event:
  "effect.ended", action: {..., costs: {allOf: []}, effects: [/* Incapacitated, Speed 0, until the end of its
  next turn */]}}}` on Hasted. An ending passes its cause (`endedBy`, an `endsWhen` value: action-definitions.md, "Ending
  on a move, and an ending's cause"), which reaches the Trigger as `event.data.endedBy` from whichever client deleted it;
  Booming Blade's thunder requires `"moves"` there.
  - An Item's enchantment (an effect on an Item naming `flags.wildpath.enchantment.creatorRef`, inventory.md) runs
    its `effect.ended` Triggers on its creator, never on the creature holding the Item, since wave D B17. It ends when
    it is deleted (`deleteActiveEffect`: Dispel Magic, its End control, its creator's `limit` passed, an Action's
    `ends.enchantments` reaching its creator) or when its Item
    is (the active GM's `deleteItem` hook passes each of the Item's effects with the Item deletion's options; V14 raises
    no `deleteActiveEffect` for them, so none runs twice). Not endings, passing the flag: the sheet's hand-over of an
    enchanted Item (its original's deletion), a binding replaced on its Item, and a transformation's copied Items going.
    Only a binding on an Item a creature holds ends, and not while a copy (same key, creator and `at`) lives on a
    creature: a world or compendium copy, or a duplicate a drop left, goes as nothing. An Item effect naming no creator
    still runs none. Uses: Magic Jar's vessel destroyed ending its caster's state, a soul cage or a prison gem broken, a
    homebrew infusion whose ending warns its artificer. An Item that goes with its whole creature raises no
    `deleteItem`, so the active GM's `deleteActor` (a world Actor) and `deleteToken` (an unlinked Token's own Actor:
    a summon dismissed) pass each of its Items' effects the same way; a linked Token's Actor stays.
- `effect.applied` (2026-11-29, wave E B21) comes from `createActiveEffect` (active GM): an effect created on a
  creature, enabled, that gives it a status none of its other enabled effects already gave. It runs that creature's own
  Items' and effects' Triggers, with the creature as source and only target, tagged `status:<id>` for each newly gained
  status (`event.data` `{effectId, statuses}`), whoever applied it: an Action, a fall, the GM's Token HUD. A second
  source's instance of a status it has (Q19) is no new status, so a Trigger applying the status it answers never answers
  itself; a rollback's restore (`{wildpath: {rollback: true}}`) and a ridden creature's condition moved to its body
  (`{wildpath: {applied: false}}`) are no new effect; a suppressed effect (a condition its creature is immune to) gives
  no status, and one whose suppression later lifts raises nothing; a stacking level raised is an update, not an
  application. Shortcut: an Action's effect raises it as it lands, so that Action's rollback cannot take the
  Trigger back (as a fall's Prone). A Flumph's Prone Deficiency (converter `conditionGainedRoll`: "receives the Prone
  condition" / "is knocked prone, roll a die. On an odd number, it has the Incapacitated condition. At the end of each
  of its turns, ... DC 10 Dexterity saving throw, ending ..."): `{type: "Trigger", data: {event: "effect.applied", match:
  {tagsAny: ["status:prone"]}, action: {..., draw: {choiceId: "roll", formula: "1d6"}, configuration: [/* one option
  per number, the odd ones keeping incapacitated */], effects: [{id: "incapacitated", type: "condition", conditionId:
  "incapacitated", metadata: {repeatSave: {timing: "turnEnd", ability: "agility", dc: 10}}}]}}}`.
- `initiative.rolled` comes from any client's roll, through the Combatant update the GM sees
  (`event.data.initiative`): only an initiative set where it had none (`Combatant#_preUpdate` marks it), so a GM's
  later edit, a re-sort or Portent's replacement refills nothing. A tracker Reroll of a set initiative is no new roll.
- `rest.completed` comes from `Actor#rest` (`event.data.restType`, `shortRest` or `longRest`). It knows
  its creature's Token when it has one on a scene, so `around` and place facts work.
- `form.dropped` (2026-11-22, wave D B15) comes from the dying rules (active GM) when damage drops a creature in a
  `transform.hitPoints: "form"` form to 0, after it has reverted to its own Hit Points and its form has taken the
  drop: `event.data.formRef` (the form's uuid) and `event.data.died` (whether the form is dead, also when its own Token
  was killed earlier in the Action; false for a form that makes death saves and fell Unconscious, or one that is gone), and
`event.data.distance` (wave D B18), the creature's `form.distance` measured before the revert trades its Tokens back,
absent without one (so Magic Jar's "returns to the container if it is within 100 feet" can give Dead past it). Users:
  Magic Jar's host-died save on its caster's "Magic Jar" effect (wave D MJ1: a Charisma save against its own spell DC,
  Dead on a failure, gated `{equals: {path: "event.data.died", value: true}}` and `{not: {atLeast: {path:
  "event.data.distance", value: 101}}}`, and Dead with no save past 100 feet; a host that fell Unconscious asks
  nothing); a homebrew rider "when your borrowed body drops, creatures within 10 feet take 2d6" (with `around`).
  A Trigger's own Action runs as an authority Action, which skips its `requires` (and Forbid), so a Trigger is gated by
  its own `predicate`, never by its Action's `requires`.
- `time.elapsed` (2026-11-07) comes from the `updateWorldTime` hook (active GM, `event.data.seconds` its dt), for
  each creature with its Token (`worldCreatures`: every Token's creature and every world Actor whose prototype is
  linked; a template whose Tokens are unlinked counts nothing, as its Tokens would inherit it; a scan for effects uses
  `creaturesWithEffects`, which leaves out a Token V14 has not built an Actor for, `isLazyDelta`, that stores no effect
  and whose base Actor has none, as building them all froze big worlds; time itself asks an unbuilt one only when either
  carries a `time.elapsed` Trigger or an effect with a duration), one time change
  after another. Its Trigger names its interval, `data.every: {value, units}` (seconds, rounds, minutes, hours or
  days; validation refuses one without), and runs once per interval covered. What is left over is kept on the Item
  or effect that carries it, `flags.wildpath.elapsed.<rule id>` (seconds; an id-less rule is `Trigger:<index>`, and
  a dot in the id is written `-`), written before any run, so a failed or repeated run never runs twice. One time
  change runs it at most 24 times (that many chat cards); the rest of a larger jump is dropped, so an 8-hour jump
  heals a 10-minute interval for 4 hours only. Time counts only while its owner counts (gear equipped) and its
  predicate holds, checked again before each run once any Action of that time change has run on the creature. While it
  fails the count stands still and is kept, not begun anew: an hour's cooldown asked as `missingCondition` of an hour's
  marker therefore comes after two hours. Put such an interval on the marker effect itself. An effect given again
  counts anew.
  With `data.at` instead of `every` (2026-12-29: a whole hour, 0 midnight to 23), it runs each time the clock passed that hour
  (`hoursPassed`, by the length of the world calendar's day), at most 24 times a change: a jump of three days passes dawn three
  times. It keeps no count, so its predicate is asked once the time has moved. A pool that refills at midnight: `{event:
  "time.elapsed", at: 0, action: {targeting: {type: "self"}, restores: [{resourceId: "embers", amount: 3}]}}`. Time set back and
  moved on again passes the hour again.
  With `around` it acts on the creatures around its creature's Token. V14 moves no world time in combat by default and WildPath's rests count their
  hours apart, so only the GM advancing time runs it. Ring of Regeneration: `{type: "Trigger", data: {event:
  "time.elapsed", every: {value: 10, units: "minutes"}, predicate: {all: [{equals: {path: "damaged", value: true}},
  /* at least 1 Hit Point, attuned */]}, action: {..., healing: [/* 1d6 */]}}}`.
  A lasting area's own clock (`area.persistence.clock`, areas.md "An area's clock") is apart from this and is no
  Trigger: it counts its caster's turns, and a clock of a minute or more, or one that ends the area, also counts world time while its caster is in
  no started combat (the areas adapter's own `updateWorldTime` handler, under the same 24-a-change cap: the
  dispatcher's `MAX_INTERVAL_RUNS`, shared).
- `action.completed` (2026-11-14) comes from the runtime's `afterCompleted`, after every other step of an Action a
  user used has run (its area, summons, teleport, slot and cast-level records, concentration): only a record with an
  intent (`used`, the coordinator's `record.intentId`). Actions the authority starts itself (a lasting area's tick, a
  Trigger's own Action, a fall, a dying save, a Weapon Mastery) never report it, so a follow-up never answers itself, and
  a cancelled Action (a countered spell, Q24: see `action.cast`) or a failed one never completes. It is dispatched without being awaited
  (`reportActionCompleted`), as its Actions may wait on a prompt. The event carries the Action's tags (`actionTags`:
  `spell`, `school:<x>`, `id:<definition id>`, `cost:<capability>`, ...) plus `cast` for a spell cast (not a follow-up
  of a spell already cast: `metadata.followUp`, Dispel Evil and Good's Dismissal, or a `fromCast` choice, Flame Blade's
  attack; a `fromCast` choice that is its `spell-slot` one is a cast at a level of its own, a staff's Fireball), `slot` when a spell slot paid for it
  (a Pact Magic slot too), `metamagic` with `metamagic:<option>` for each Metamagic option used, and `heals` when it
  restores Hit Points (healing other than Temporary Hit Points, its chosen options' too) (`actionCompletedEvent`); its targets; and `event.data` `{actionDefinitionId, castLevel, resolutionId}` (`castLevel` as on `action.declared`, `castLevelOf`:
  the slot's level, else the spell's own, 0 for a cantrip, null for no spell). A Trigger
  filters with `match.tagsAll`, `tagsAny` and `notTagsAny`. Each Trigger's run is keyed by the completed resolution id
  (`<trigger id>:<resolution id>`), so a second report of the same completion runs nothing. Its Actions run on behalf
  of the user whose Action it was (`resolveAuthorityAction`'s `initiatorUserId`): that user answers their "you can"
  and their pick of a creature (`targetChoice`, reactions.md), and gets the result. Before those Triggers, the same
  report runs the Actions its drawn options use (`useAction`, action-definitions.md "An option that uses another
  Action"), which it does for an Action a Trigger or a lasting area ran too. Beguiling Magic: `{type: "Trigger",
  data: {event: "action.completed", match: {tagsAll: ["cast", "slot"], tagsAny: ["school:enchantment",
  "school:illusion"]}, action: {..., targetChoice: {from: "creatures", range: 60}, save: {/* Wisdom */},
  configuration: [/* use */]}}}`. The converter writes these from a passive save, damage or heal activity whose text
  names a school, a Metamagic option or "a spell using a spell slot that restores Hit Points" (`heals`: Starry Form's
  Chalice, on `action.cast` for its "Whenever") and a creature its user can see, or "you or another creature", within a
  range (`castTrigger`). It also reads one
  spell named, capitalized or as a dnd5e link ("Immediately after you cast Divine Smite": `tagsAll: ["cast",
  "spell:divine-smite"]`, 2026-12-06), and healing its user divides among "creatures of your choice within N feet of
  yourself" as `divided` healing on every creature in that Emanation (`around`, `includeSelf` for "which can include
  you"; "Bloodied creatures" keeps its `targeting.eligible`), the shares choosing who gains any (Inspiring Smite). `lowerSlotCast` reads "you (can) regain one expended spell
  slot. The slot you regain must be of a level lower than the slot you expended and can't be higher than level 5"
  (Expert Divination) as a self Action restoring one slot of level 1 to 5, bounded by `maxValue` at the event's
  `castLevel` less 1 (action-configuration.md), with a `castLevel` floor predicate from "using a level 2+ spell slot", never on a countered cast (no slot was expended). A completed
  move (a staged movement, which has no ActionDefinition) reports nothing. A Trigger whose Action its creature can't
  pay for (its pool spent) is skipped before anything is asked (`affordable`), as is one with nobody to act on: no
  living, visible creature in range for its pick, or (`targetChoice: {from: "trigger-target"}`) no first target of
  the completed Action, which it then acts on. Limits: a spell cast as a reaction is part of the reacted-to Action's
  record and reports no `action.completed` (only `action.cast`, below), so the converter notes that case as by hand on
  each "after you cast" document; Seeking Spell (2024) is a
  reroll offer, not a Metamagic choice, so it gives no `metamagic` tag; with no GM connected nothing dispatches, as for
  every automatic trigger.
- `action.cast` (2026-11-21, Q24) is "when you cast": its creature cast a spell, even one countered once its casting
  began. "After you cast" stays `action.completed`, which a countered cast never reaches. A completed cast (an
  `action.completed` event tagged `cast`) reports `action.cast` first, with the same tags, targets, data and key. A
  cast that a counter stopped (a `COUNTERED` warning: Counterspell, or the no-save `counters` of an Ioun Stone) reports
  it from the runtime's `afterCancelled` (`afterActionCancelled`: `counteredCastEvent`, `reportCountered`). A spell cast
  as a reaction (Shield, Counterspell, Hellish Rebuke) reports it as its child completes (since 2026-12-06 the
  coordinator's `afterChildResumed`, once its parent resumed, given the child's creature and its reactor's user:
  `reportReactionCompleted`, which reports its `action.completed` too, so "after you cast" reaches a reaction's spell), with
  a completed cast's tags, keyed by the child's resolution, not awaited; a declined one ("Not now") reports nothing, and a
  reaction cast a counter stops reports nothing either (a child that does not complete). It is reported only for an Action a
  user used (the coordinator now passes `used` there too), with the tags `actionCompletedEvent` gives plus `countered`,
  and `slot` when a spell slot would have paid for it. That payment is worked out before `afterCountered` spends
  anything, so the slot counts though a counter spends none (Q97 (b) default). Its Metamagic option keeps its
  `metamagic` tags though its Sorcery Points are not spent either, as a counter wastes only the Action, Bonus Action
  or Reaction (Q97 (d) default). A GM's cancel, a failed Action and an
  Action that is not a cast report nothing (Q97 (c) default). A Trigger can tell the two apart with `match.notTagsAny:
  ["countered"]` or `tagsAll: ["countered"]`. The converter's `castTrigger` writes "when"/"whenever you cast" (and
  "when you use a Metamagic option") on `action.cast`, and "after"/"immediately after you cast" on `action.completed`.
  Limits: the event fires as the cast completes or is countered, not before the spell's own effects (Q97 (a) default;
  true start-of-casting timing would need a self-trigger in the `action.declared` window). Boon of Spell Recall rolls
  no d4 for a slot that a `wastes` counter spends (Q129 default).
- `pool.changed` (2026-11-28, wave E B23) is a creature's pool (`system.pools`, a spell slot's too) changed or overfilled
  by a resource mutation plan it committed. `event.data` is `{resourceId, from, to, past}`: `to` the pool's value read
  after the commit, `from` that less the plans' own change (the plans as committed, rebased on the pool then: a completed resolution carries those; the value is read live in case a later write landed), and
  `past` what a restore asked for beyond the maximum (0 if none). It is raised only when the value changed or `past` is
  above 0, on the payer's creature, by the active GM's dispatcher (`raisePoolChanges`, reading `poolChanges(plan)` in
  resource-resolver.mjs), from six places: a completed resolution's `resourcePayment` plans, its
  own creature's and each other payer's (`payerRef`: a test offer's bearer), with the charges its `recharge` item rows
  gave back, and its damage and healing plans on a pool, on the creature each lands on (a `DamageAbsorption`'s ward: "loses
  its magic when its ward is spent" is this event with `to` 0) (`raiseActionPoolChanges` in the runtime's
  `afterCompleted`, which holds the creature until they have run, `holdUntil`, and in `afterChildCompleted` for a
  reaction child, not awaited); what a counter that `wastes` spends (`afterCountered`); a test offer paid on a sheet
  roll's card (`applyClaimed`); a Heroic Inspiration point spent there (`claim`); a drop-to-0 rule's use paid outside an
  Action (dying's `rescueAtZero`); and the pool a `healing.received` Modifier spends with the healing it adds to, once that
  write has landed (`WildPathActor#_onUpdate`). One resolution's changes to one pool are one event. A completed Action's own creature is held until its and its payers' runs are done,
  never for the ward of a creature it hit, whose Trigger may wait on another user's prompt. Each run is
  keyed `<trigger id>:<key>:pool:<payer uuid>:<pool id>`, the key being the resolution's id (the card's id and option,
  the rescue's id), so a repeated raise runs nothing twice. Not raised: a GM's edit on the sheet, regaining at a rest, a
  grant leaving, a turn's refill, a rollback. Existing predicates pick the case: a wand's
  last charge `{all: [{equals: {path: "event.data.resourceId", value: "wand-of-fireballs"}}, {equals: {path:
  "event.data.to", value: 0}}]}` with an item row destroying it (action-definitions.md); a Staff of the Magi's
  overfill `{atLeast: {path: "event.data.past", value: 1}}` with `around`; a homebrew Dwindling Charm's `{atMost:
  {path: "event.data.to", value: 2}}` granting a warning effect. Limits: a pool the GM empties on the sheet raises
  nothing (QE-d default). The converter writes them since wave E C9 (content-packs.md "What ends an item"): the
  last charge on 15 wands, staves and rods and on the Scarab and both Talismans, and the Staff of the Magi's overfill;
  since 2026-12-06 also the last charge's `nonmagical` and `recharge` rows (Staff of Power, the Magi, Striking, the
  Woodlands, the Ring of Three Wishes), and since 2026-12-27 a Manual's or Tome's lasting score increase.
- `test.resolved` (2026-12-25) is raised on a creature for each d20 test an Action had it roll, once the Action completed,
  so with every reroll and offer settled: its own check and attack rolls, each target's save, and a save to keep
  Concentration. `event.data` is `{test: "check"|"save"|"attack", ability, skill, success, natural, total, margin}`, with
  `concentration: true` on the last. `natural` is the d20 as rolled (a floor does not change it), null for a save that
  failed or succeeded without a roll. A roll with Advantage or Disadvantage also has `dropped`, the d20 it left out, and
  `doubles`, whether both showed the same number (neither for a typed die, whose other nobody told): "either die shows a 1" is
  `{any: [{equals: {path: "event.data.natural", value: 1}}, {equals: {path: "event.data.dropped", value: 1}}]}`. One attack roll against several creatures is one test: a success when it hit any, its
  `margin` null. Its tags are the Action's; its targets are the Action's for its own tests, the Action's creature for a
  save (`trigger-target` answers whoever forced it). `reportTests` dispatches on the active GM, not awaited, keyed
  `<resolution id>:test:<test>:<place>`, and only for a creature with a Trigger on it. Example, "when you roll a 1 on a
  save, gain 5 Temporary Hit Points": `{event: "test.resolved", predicate: {all: [{equals: {path: "event.data.test", value:
  "save"}}, {equals: {path: "event.data.natural", value: 1}}]}, action: {...}}`. The Trigger row offers a failed or made
  save or check and a natural 1 or 20. `ability` is the one rolled with: a skill check's skill's when it names none, an
  attack's own. A creature the Action left out (not chosen, excluded) rolled nothing and is told nothing. It answers after the Action: it cannot change the test (a TestOffer or a reaction
  does). Not raised: for a roll from the sheet or tracker (its card has no DC and stays open to rerolls), a death save, an
  Action that was cancelled or refused, a save to stay above 0 Hit Points, or a test of the Action such a Trigger itself
  ran or of one that Action used (so two never answer each other for ever).
- `healing.received` (2026-12-29) is raised on a creature that regained Hit Points, whoever healed it: once per Action, after
  it completed (`reportHealed`), and once per write outside an Action (Hit Dice, a rest, an edit; `WildPathActor#_onUpdate`).
  `event.data` is `{amount, overheal, self, healer}`: the Hit Points it got back, what its maximum left over, whether its own
  Action or Hit Dice gave them, and the healer's `{actorId, tokenId}` (null for a write outside an Action), plus
  `hitDice: true` for a rest's Hit Dice. Its tags are the Action's, any spell `magical` too, and its target is the healer
  (`trigger-target`). Example, "healing beyond your maximum becomes Temporary Hit Points": `{event: "healing.received",
  predicate: {atLeast: {path: "event.data.overheal", value: 1}}, action: {..., healing: [{id: "extra", healingType:
  "temporary", expression: {type: "context", path: "event.data.overheal"}}]}}`. Not raised for a creature that got nothing
  back (already at its maximum: its healer reads that on `action.completed`), for Temporary Hit Points, for Hit Points a
  higher maximum or a transformation brings, for a rollback, nor for healing the Action of such a Trigger gives, so healing
  that heals never loops. `overheal` counts what the healing was to give, not what the creature's own `healing.received`
  Modifiers would add or scale it by (halved healing tells too much), and is 0 outside an Action. (`healing.applied` is another name: only a `kind: "healer"` or
  `"shared-healing"` rule reads it.) The Trigger row offers it.
- `action.received` (2026-12-29) is raised on each living creature an Action reached, once that Action has completed: hit or
  missed, saved or not, and once however many of its attacks were made at it (`reportReached`). Its tags are the Action's and
  its attack's (`spell`, `cast`, `melee`, `attack:weapon`, `weapon:<id>`; `hit` and `critical` only where that creature was
  hit), so `match: {tagsAll: ["spell"]}` is "when a spell reaches you". `event.data` is `{self, actionDefinitionId, castLevel,
  resolutionId}`, and `hitsOnTarget` and `missesOnTarget` of an attack; `self` is true for its own Action. The Action's creature
  is the target (`trigger-target`). Example, "after a creature's spell reaches you, it takes 5 force damage": `{event:
  "action.received", match: {tagsAll: ["spell"]}, predicate: {equals: {path: "event.data.self", value: false}}, action:
  {targetChoice: {from: "trigger-target"}, damage: [...]}}`. It answers after the Action, so it changes nothing of it (a
  reaction does). Not raised for a creature the Action left out, one it killed, a countered Action, nor for what a Trigger or a lasting
  area runs, so a spell's lasting area tells it as it is cast alone. The Trigger row offers it.
- `deathSave.resolved` (2026-12-25) is raised on a dying creature once the death save its turn start rolls
  has counted. `event.data` is `{success, natural, total, margin, successes, failures, stable, died}`, the last four
  as the save left them, so a natural 20 reads 0 and 0. The dying adapter raises it once, with a digital or a physical die
  alike. A save a test offer made succeed is a success; one a rule decided without a roll counts as one success or failure,
  its `natural`, `total` and `margin` null. It cannot change the save. The Trigger row offers a failed and a made one. Example, "when you fail a death save,
  clear your failures": `{event: "deathSave.resolved", predicate: {equals: {path: "event.data.success", value: false}},
  action: {targeting: {type: "self"}, range: {type: "self"}, deathSaves: {failures: {set: 0}}}}`. Not raised for a failure
  that damage or an Action's `deathSaves` gives. Only the creature's own Triggers hear it (not `around.on: "others"`); such a Trigger may act on those `around` it.
- `creature.downed` (2026-12-29) is raised on a creature that dropped to 0 Hit Points, by an Action, a condition's damage or
  suffocation, or as it died from above 0; a monster that dies of it has had `creature.died` by then. It has no data. Not raised
  for a creature its own rule kept up, for one whose form dropped instead (`form.dropped`), nor for one already at 0. Its opposite
  number, `creature.dropped`, is told to the creature that did it.
- `fall.landed` (2026-12-29) is raised on a creature that came down from a fall and still lives, once the fall has hurt it, with
  `event.data` `{feet, damage, landedOn}`: how far it fell, the damage it took (0 when none), and how many creatures' space it came
  down on. Those creatures are the event's targets, so `targetChoice: {from: "trigger-target"}` acts on the first. Not raised for a safe descent. Example, "if
  you land on a creature, it takes the damage and you land beside it": `{event: "fall.landed", predicate: {atLeast: {path:
  "event.data.landedOn", value: 1}}, action: {targetChoice: {from: "trigger-target"}, push: {self: true, out: true}, damage: [...]}}`, its damage dice
  counted from `{type: "context", path: "event.data.feet"}`, beside `Modifier {domains: ["fall.ignored"], value: 1000}` with the predicate
  `{atLeast: {path: "fall.landedOn", value: 1}}`. A Trigger row offers it.
- `round.started` and `round.ended` (2026-12-29) are raised by a combat as each round begins and is over, before the first turn's
  start and after the last turn's end (V14's `Combat#_onStartRound` and `_onEndRound`, on the active GM), on each living creature
  in it (`onRound`), with `event.data.round`. `data.rounds: {from?, every?}` picks the rounds (`inRounds`): `{from: 3}` is
  round 3 and on, `{every: 3}` rounds 3, 6 and 9, `{from: 2, every: 3}` rounds 2, 5 and 8. A round is raised once: the combat's
  `flags.wildpath.roundStarted` and `roundEnded` hold the last one, set back as a fight begins anew. One cut off as the GM's
  page went away is not run again. Example, a sinking hall: `{event: "round.ended", rounds: {from: 3}, around: {radius: 60}, action: {...}}`.
- `gear.equipped` and `gear.attuned` (2026-12-29) are raised as gear its creature carries goes on, and as the creature attunes
  to it (`onGearChanged`, from `updateItem` on the active GM). Only that Item's own Triggers hear them, so "when you first
  attune, ..." needs no match; `gear.attuned` also when it is not equipped. "Only the first time" is a counter that never
  refills, spent by the Trigger's Action (they wait until the pools that gear grants are stored). Not raised for gear that arrives equipped (given, created, imported), for an import
  over it, nor for the attunement of a binding on a base Item.
- `creature.dropped` (2026-12-24) is raised on the creature whose Action's damage reduced another creature to 0 Hit
  Points, once per creature. The Action may be a user's, a Trigger's, its lasting area's or a reaction. `event.data` is
  `{killed, targetType, targetSubtype, hostile, size, challenge}`: whether it died rather than fell Unconscious, its
  creature type and subtype, whether it was hostile to the Action's user (`tokensHostile`; false when either has no
  Token), its Token's size and its Challenge Rating (null when it has none). Its tags are the Action's (`spell`, `id:<definition id>`) and
  its attack's (`melee`, `weapon:<id>`, `critical`: `attackEventTags`); extra damage riding the creature's own hit has
  that hit's tags too, as damage answering its own miss (Graze) has that miss's. The dropped creature is its first target. The dying adapter's `droppedBy` reads the committed
  damage plans after `afterResolution`, so a creature kept up (Relentless Endurance, Death Ward) has Hit Points again
  and did not drop. `reportDropped` dispatches on the active GM after the deaths settle, not awaited, keyed
  `<resolution id>:dropped:<creature uuid>`. Example: `{event: "creature.dropped", match: {tagsAll: ["weapon:<id>"]},
  predicate: {equals: {path: "event.data.killed", value: true}}, action: {restores: [...]}}`.
  Not raised: for an object (type `object`) or a vehicle, which are no creatures; for a creature dropping itself; for damage no Action of the causer deals (a condition's at turn start, a
  fall, a repeated save's, which runs as the creature it hurts); for a Dead condition given without damage; for a
  possessed body.
- `summon.ended` (lane "economy", 2026-12-25) is raised on a summoner for each creature it summoned (a Token's summon
  link, whatever summoned it) that ends: `event.data` is `{reason, targetType, targetSubtype}`, `reason` "dropped" when
  damage or a death took it from above 0 Hit Points to 0 and nothing kept it up, or "left" when its Token goes while it
  has Hit Points (its spell ended, its rounds ran out, dismissed, deleted by hand). One that dropped and then goes raises
  only "dropped". Its tags are the summoning Action's (`id:<definition id>`, `spell`), so `match.tagsAny` picks one
  summon; the creature is its first target only when it dropped. Raised by the dying adapter's `afterPlans` and `die` (after a
  reaction too) and by `onTokenDeleted` (`summonEnded`, summons adapter), on the active GM, not awaited; not for a dead summoner. The sheet's
  Trigger row has it as "a creature you summoned drops to 0 Hit Points or leaves". Example: `{event: "summon.ended",
  match: {tagsAny: ["id:action:call-hound"]}, predicate: {equals: {path: "event.data.reason", value: "dropped"}}, action:
  {restores: [{resourceId: "hound-whistle", amount: 1}], ...}}`. shortcut: Hit Points the GM sets to 0 on a sheet raise
  nothing, then or when the creature dies or goes; a creature healed and dropped again raises again.

**Identical Triggers count once (wave E B23, S11).** Of several Items of one creature answering an event with a Trigger of
the same rule id and the same `data` (an Item's Trigger copied onto each of its Action Items, as its pool's GrantResource
is: a Wand of Fear's attack, Command and Fear), only the first answers (`automationTriggers`), as identical grants make one
pool (below). The check is made once a copy answers, so one whose own Item fails its predicate (unattuned) leaves the next
to answer, as does one its Item's Never skips (a "you can"). A copy runs the same Action: two Action Items running themselves with one Trigger are two. An id-less rule never merges, and neither do effects: two casters' identical effects each answer. Other use:
two identical homebrew daggers with an on-use Trigger roll once per use, not twice. Only automation Triggers merge:
reaction Triggers (`tokenReactions`) are unchanged.

The Action is the trigger's inline `data.action`, the Item itself when it is an Action, or the Action Item
named by `data.actionId`. It resolves as an authority Action with the creature as source and only target,
exactly like a lasting area's effect, and it shares that code (`runAuthorityAction`). When that Action is an Action
Item's own (the Item the Trigger is on, or the one `actionId` names), it runs as that Item: its id, rules, `grantedBy`
and `source` (`item`, multiplayer-authority.md "Authority-only run options"); an inline Action runs under its
definition's id with no Item rules, as before. An Action
with `targeting.refinementPolicy` keeps it, with its `count` as the most kept, so its creature's player picks among the
creatures it reaches ("one creature of your choice within 20 feet of it"); without one, every creature it reaches is a
target, whatever its count. Put the event
predicate in `data.predicate` or `data.triggerPredicate`. Condition effects keep their own path (below), so
nothing fires twice.

```js
{type: "Trigger", data: {event: "rest.completed",
  predicate: {equals: {path: "event.data.restType", value: "longRest"}},
  action: {schemaVersion: 1, id: "action:renewal", label: "Renewal", costs: {allOf: []}, healing: [/* ... */]}}}
```

When that Action is refused or fails, the GM is told once a session for each rule and reason
(`WILDPATH.NOTICE.TriggerFailed`: the source's shown name, the creature, the reason), and its player nothing
(`runAuthorityAction`'s `onFailure`, which the coordinator calls in place of the error it sends an Action's user). Ordinary
play goes to the console only (`ordinaryFailure`): nobody in range, a used-up pool or option, a closed or cancelled prompt.

Only the active GM dispatches. A rest happens on the resting client, so a Player's client reports it to
the GM with the V14 user query `wildpath.automationEvent`. Foundry's server names the sender. The GM accepts
only `rest.completed`, only for an Actor that sender owns, and takes only the rest type from the data. A
rest on the GM's own client runs before `rest()` returns.

A trigger's predicate also sees its creature as `actor`, the Item or effect carrying it as `owner` (a ring that
works only attuned: `{not: {equals: {path: "owner.system.attunement", value: "required"}}}`; an automatic trigger
does not otherwise wait for attunement), and `damaged`, whether its creature is missing Hit Points. It also sees
`form.distance` (2026-11-22, wave D B18), how far a possession's Token stands from its body's, as an Action's `requires`
does (action-definitions.md): null without one, or when its Tokens cannot be measured (gone or on another Scene;
shortcut: an `atLeast` never fires then). Magic Jar's spell ending gives its caster Dead when its possession is
more than 100 feet from its body (`{atLeast: {path: "form.distance", value: 101}}`, wave D MJ1); a homebrew tether ending
when its rider strays reads it too.

**An effect's giver (2026-11-21, Q18.6; legacy since 2026-12-05).** New data reads the giver through `related`
("Related creatures" above). A Trigger on an effect still sees the creature that gave the effect as `giver`
(`giverFacts`, read through `relatedCreature` and the same measure), for Items converted before:
- `giver.statuses.<status>: true` for each of the giver's statuses;
- `giver.distance`: the feet from its creature's Token to the giver's nearest Token on that Scene, measured between their
  footprints (`tokenDistance`). It is absent when the giver has no Token there, so `{not: {atMost: {path:
  "giver.distance", value: 30}}}` holds for a giver gone from the Scene.

An Item's Trigger, or an effect with no giver, has no `giver`. Pipes of the Sewers' Swayed converted before 2026-12-05
reads it (companions.md, "Control by an effect").

**Acting for a related creature (2026-12-05, gap framework 6, `p-death-for-giver`).** An automatic Trigger's
`data.actsFor: "giver" | "summoner" | "bearer"` (one of `ACTING_CREATURES`; validation refuses another, `target` included) runs its Action as that
related creature instead of its own: the dispatcher resolves it (`relatedCreature`, with the Trigger's `owner` and
creature), and its cost, range, `around` Emanation, `targetChoice` and `self` are that creature's, from its Token
(`creatureToken`), its choices going to that creature's player. Its event and predicate stay its own creature's. With
no such creature, or a dead one, it runs nothing. Use: a Violet Fungus Necrohulk's grafted creature carries an effect
whose `creature.died` Trigger heals the necrohulk (`{event: "creature.died", actsFor: "giver", predicate: {hasCondition:
"restrained"}, action: <heal, targeting self>}`; the converter's `heldDeathHealEffects`, from a passive heal whose
activation condition reads "the target dies" beside a save giving a condition). Not built: Blackrazor's Devour Soul
(its wielder killing a creature, not an effect's creature dying) and the 2014 Gas Spore's spores sprouting from a
corpse.

Regeneration
is a `turn.started` trigger whose inline Action heals its creature. Its predicate holds only what its own text says:
- "if it has at least 1 Hit Point": `{not: {equals: {path: "actor.system.resources.health.value", value: 0}}}`;
- "if the troll takes Acid or Fire damage, this trait doesn't function on its next turn": `data.stoppedBy:
  ["acid", "fire"]` and `{not: {equals: {path: "actor.flags.wildpath.damageTaken.fire", value: true}}}` per type. The
  dying rules record those types when the creature takes more than 0 of them, and clear the record when its next
  turn starts, after the trigger. A `turn.ended` Trigger may name `stoppedBy` too ("unless it has taken Fire damage
  since its last turn": a Hydra's regrowth); its record is cleared when its creature's turn ends, after its turn-end
  Triggers (`dying.onTurnEnd`, from `WildPathCombat#_onEndTurn`), not at its turn start. shortcut: the record is one per
  creature, so a creature with both kinds has it cleared at each; split it by event if a creature ever needs both.
- "the troll dies only if it starts its turn with 0 Hit Points and doesn't regenerate": `data.deferDeath: true`. At 0
  it falls Unconscious instead of dying, and at the start of its turn it dies if it is still at 0
  ([dying-and-death.md](dying-and-death.md)).

A Regeneration that names none of these (the Tarrasque's kind) heals every turn.

**The damage just dealt (2026-12-25).** `event.data.damage` is a number on three events, for a `predicate` or
`triggerPredicate` ("a hit that deals 10 or more damage": `{atLeast: {path: "event.data.damage", value: 10}}`) and for the
amounts of the Action it runs:
- `damage.applied`: in the `interrupt` phase what was dealt after defenses, in the `before` phase what was rolled. On an
  Action with several targets it is the total; `event.data.relations.<token id>.damage` is each creature's own (`{self}`
  stands for the reactor's Token), and the Action a creature hit runs reads its own (its dealer's still reads the total).
  A Trigger on `damage.applied` never answers damage its own Action deals, nor damage that Action brings back, so "when you
  deal damage, 1 Fire damage" deals it once and two creatures' thorns answer each other once.
- `damage.taken`: what the creature took, after defenses. The event's tags are the Action's own (`definition.tags`). Damage
  from a save its creature failed is also tagged `failed-save` (2026-12-30: a Helm of Brilliance's d20 after Fire damage "as a
  result of failing a saving throw against a spell"), `tagsAll: ["spell", "failed-save"]`. Damage
  passed on to another creature (2026-12-28, Warding Bond: "you take the same amount of damage") is such a Trigger on the
  bond's effect with `actsFor: "giver"`, dealing `event.data.damage` untyped; its Action is tagged `shared-damage` and its
  `match` refuses that tag, so two creatures bonded to each other do not pass one hit back and forth.
- `damage.subjected` (2026-12-27): what it was dealt before its defenses, so a creature Immune to it answers too, sent only
  to one with a Trigger on it. `event.data.becameBloodied` is true on the hit that brought it to half its Hit Points. An
  ooze's Split answers it, by its `size` (an automatic Trigger's predicate reads its Token's: `{oneOf: {path: "size", ...}}`).
- `creature.dropped`: all the damage the Action dealt the creature, more than it had left included.

A formula in what a Trigger does writes it `damage` (`floor(damage / 2)`), stored as `{type: "context", path:
"event.data.damage"}`. The number is filled in when the Trigger fires (`withEventNumbers`), as is any other number of
`event.data` at its path (2026-12-25): `event.data.health.to`, `event.data.attackResults.0.margin`, a list's `length`, and
`event.data.relations.{self}.<name>` for the answering creature's own. `health` is that creature's when it is one of
several damaged. A path the event does not have stays unreadable, so the Action is refused. On any other event the sheet refuses `damage` (`ruleIssues`). A Trigger nested in
that Action (on an effect it gives) keeps its own for its own event.

An `action.completed` Trigger reads them too, after defenses and totalled over its targets (`damage` 0 when it dealt none),
2026-12-25: a splash, "each creature within 5 feet of the target takes the fire damage the hit dealt", is one Trigger on the
Item: `event: "action.completed"`, `match: {tagsAny: ["id:<its Action>"]}`, `predicate: {atLeast: {path:
"event.data.damageByType.fire", value: 1}}`, `around: {radius: 5, anchor: "trigger-target", includeAnchor: false}`, its
Action's damage `{type: "context", path: "event.data.damageByType.fire"}` (or a `divide` of it; what one part rolled is
`event.data.dice.parts.<id>.total`).

Beside `damage`, on the same events and per creature in `relations.<token id>` on `damage.applied` (`damageFacts`):
- `event.data.damageByType.<type>`: the damage of each type, before or after defenses as `damage` is. In an amount a type
  not dealt is 0; in a predicate it is absent, so `atLeast` is false.
- `event.data.dice`: the natural faces of its damage dice, `{count, total, first, highest, lowest, maximum, same, shows}`:
  how many dice, their sum, the first one's face, the highest and lowest, how many show their own die's maximum, the most
  showing one same number (2: doubles), and `shows.<face>`, how many show that number. The same facts of the weapon's own
  dice are under `dice.weapon`, and of each damage part under `dice.parts.<id>`: the component's id, or the rule's id for
  extra damage (a `.` in it is written `-`). "The weapon's die shows its maximum": `{atLeast: {path:
  "event.data.dice.weapon.maximum", value: 1}}`. "An even number on the extra die": `{oneOf: {path:
  "event.data.dice.parts.ember.first", values: [2, 4, 6]}}`. "Doubles": `{atLeast: {path: "event.data.dice.same", value: 2}}`.

A die rolled again counts by its new face, a dropped one not at all, and a roll several creatures share counts once. When
the faces are not known (a typed total that several faces could make, fixed or maximized damage) `dice` is absent and every
predicate on it is false. A typed total only one answer fits (one die and a number: "1d8 + 3" typed as 11; every die at its
lowest or highest) tells its faces. An amount that reads absent dice cannot be worked out, so gate it with such a predicate.

**The healing just given (2026-12-29).** `action.completed` also tells what the Action's own healing came to, as
`event.data.healing` (`healingFacts`): `total` before any maximum, the `amount` regained and the `overheal`, over every
creature and for each under `targets.<place>` (`{actorId, tokenId, amount, overheal}`), and its `dice` as above
(`healing.dice.total`, `healing.dice.parts.<component id>`). It is absent when the Action healed nobody; Temporary Hit
Points are no healing. "When your spell heals more than its target can take, you gain that many Temporary Hit Points": an
`action.completed` Trigger with `{atLeast: {path: "event.data.healing.overheal", value: 1}}`.

**Damage in one turn (2026-12-06, gap cluster `p-damage-threshold`).** The dying adapter's `damage.taken` event (sent
only to a creature with a `damage.taken` Trigger or a save its damage repeats) carries, beside `damageTaken.<type>`,
`damageThisTurn` (all it took this combat turn, this hit included: the hit's damage by type, after its adjustments) and
`damageBeforeThisTurn` (what it took this turn before this hit). Outside combat each hit is its own turn. So "if you
take 20 or more damage in one turn, you must succeed on a saving throw" is a Trigger on `damage.taken` with
`predicate: {all: [{atLeast: {path: "event.data.damageThisTurn", value: 20}}, {not: {atLeast: {path:
"event.data.damageBeforeThisTurn", value: 20}}}]}`, which answers only the hit that reaches 20, once per turn, and an
Action holding the save on itself (Tasha's Jagged Sliver of Tarrasque Tooth). The converter's `damageThresholdTrigger`
writes it for a passive save activity whose activation condition (else its text) says "take(s) N or more damage (or
"N damage or more") in one (a single) turn", not one "from a creature inside it" (a swallower's: `on: "swallowed"`
below); it keeps the effects and damage of the activity, and notes a failed save that applies nothing as by hand (the
Sliver's murderous fury). shortcut: the running total lives in the active GM's memory, so a reload mid-turn starts it
over.

**Parts lost and grown back (2026-12-06, leftover `hydra-heads`).** No new shape: the SRD Hydra's Multiple Heads is
composed of existing parts, written by the converter's `growingParts` from a passive feature whose text says it "has
N <part>s" and "one of its <part>s dies" on N damage in one turn:
- `GrantResource` `heads` (starting at 5, maximum four times that, as two grow for one) and `heads-lost` (empty);
- a `damage.taken` Trigger with the threshold predicate above whose Action costs 1 `heads` and restores 1 `heads-lost`;
- "dies if all its heads are dead": a `pool.changed` Trigger on `heads` reaching 0 giving it the Dead condition
  (dying-and-death.md, "A committed Dead is death");
- at its turn end, while `{poolLeft: "heads-lost"}` and `{poolLeft: "heads"}` and no Fire recorded (`stoppedBy`
  above): an Action whose cost spends all of `heads-lost` (`amountExpression: resource-current heads-lost`, which a
  cost may now read from its payer's pools: action-definitions.md, "Costs worked out from the event") and restores
  `heads` by twice that, healing 20; with Fire recorded, a second Trigger only spends `heads-lost`.
Its Multiattack ("makes as many Bite attacks as it has heads") restores its Bite pool by `resource-current heads`
(`multiattack`, when the creature has a pool of that name). Reactive Heads is a pool of its own that pays a Reaction for
Opportunity Attacks, set to the heads beyond one as the hydra's turn starts (`partReactions`, `atTurnStart` in "Granted
pools, for monsters"); a head lost or grown counts from its next turn.

**A Trigger that ends its own effect (2026-12-06, leftover `oil-burning-trigger`).** An enabled non-condition effect
carrying a `damage.taken` Trigger is dispatched for too, as an Item carrying one is. `data.endsEffect: true` on an
automatic Trigger an effect carries deletes that effect as the Trigger fires, before its Action runs (an ordinary
ending: its `effect.ended` Triggers run), so damage that Action deals cannot fire it again; an event that listed it
before then (its deletion pending or done) finds it ending or gone and runs nothing. It ends as its event comes, also when
the Action reaches nobody or cannot be paid (2026-12-25; the effect's next such Trigger on that event then still answers); a creature that answered Never keeps it, and a `time.elapsed` one
ends once its interval is over. On an Item it does nothing; absent or false, the effect stays (every
other Trigger). The zero-HP rescue's `zeroHp.endsEffect` is its own key, defaulting the other way. Oil: a failed save gives
a 1-minute effect whose Trigger answers `damageTaken.fire`, ends the effect and deals 5 Fire to its creature. The
converter's `damageTakenRider` writes it for a save whose text says "If the target takes <type> damage before ... (after N
minutes/rounds/hours), the target (or it) takes an extra N <type> damage". A damage activity whose text says "If lit, ... deals N <type> damage to
any creature that enters" is noted: its damage is rolled as it is poured, its lit burning by hand. Oil's Douse Space, whose text says how long it burns, is
a surface of oil that burns once Fire damage reaches it (areas.md, "Surfaces").

**Around its creature (2026-10-21).** `data.around: {radius, affects, on?, notSummoner?}` makes the Action reach the creatures in its
creature's Emanation instead of the creature itself (`tokensAround` in `foundry-v14-auras.mts`, the aura coverage
test: a floor between the two stops it, as it does an aura, Q168). `affects` is `others` (everyone else) or `enemies` (the opposite disposition: "of its choice").
- Without `on`, it runs when its own creature's event happens, on each creature within `radius` feet (2024 Azer
  Sentinel's Fire Aura: "At the end of each of the azer's turns, each creature of the azer's choice in a 5-foot
  Emanation ... takes 5 (1d10) Fire damage").
- With nobody around it (2026-12-30), what its Action does to its own creature (`appliesTo: "source"` rows) still happens, without
  its save and damage: a Helm of Brilliance's d20 is rolled, and an overfilled Staff of the Magi is destroyed.
- On `creature.died` (the dying rules raise it as its creature dies, 2026-10-21), it reaches those around it as it dies
  (a mephit's or a Balor's Death Burst: "explodes when it dies"; the converter reads `activation.condition`).
  On `creature.dismissed` (the summons adapter raises it as it dismisses a living summon, 2026-11-29) it does the same
  as it leaves, an instant area with cover from its creature like a death burst.
- With `on: "others"`, it runs when another creature's own turn starts or ends within `radius` feet, on that creature
  (a Pit Fiend's Fear Aura: "any enemy that starts its turn in the aura"; a Ghast's Stench). The converter reads a 2024
  stat block's lookups as words, and its distance from "within N feet" or the activity's range (2026-10-23: a Sea Hag's
  Vile Appearance, 30 feet). Since 2026-12-29 it also answers another creature's `creature.downed`, `creature.died` and
  `healing.received` (`OTHERS_EVENTS`; on any other event it never runs). Its Action then acts on that creature, dead or not, or
  with `targeting: {type: "self"}` on the Trigger's own ("whenever a creature within 30 feet dies, it regains 5 Hit Points"); the
  rest of its `targeting` still says which creatures count. Who answers is settled as it happens; the answers run after, one by
  one and never awaited, as the Action that killed or healed is still going on, each only while it can still be paid. A dead
  creature answers nothing, and healing that answers healing goes no further. Whom it reaches by sight or kind is its Action's `targeting.eligible` (2026-12-05, gap F3),
  which the dispatcher checks for each creature around it: "and can see the hag" is `seesSource`, "if the spirit can
  see it" or "a creature the spirit can see" `seenBySource` (Stony Lethargy), both when a gaze says both, and "any Beast or Humanoid that starts its
  turn" (or its lookup of the activity's `affects.special`) their creature types; 2014 "and can hear the gibbering" is
  `missingCondition: "deafened"` (Q126 default), and its creature's own "while it can see any creature" no target's sight
  (noted by hand). Its `predicate` is read on its own
  creature (the bearer's statuses). "True form" (2026-12-06): on a stat block that also casts a self-targeted illusion
  whose marker makes it "look different" or "disguised" (a Sea Hag's Disguise Self), the marker's status is its spell's
  identifier (`slug: "disguise-self"`) and the Trigger gets `predicate: {missingCondition: "disguise-self"}`, so no one
  is reached while she is disguised. shortcut: one seeing through the disguise (Truesight, a won Study) is spared too;
  with no such cast, seeing her disguised counts (a note says so). A sight its summoner has ("you can see") stays by hand.
- Its event decides cover (2026-11-20, Q37, Q103 defaults): on `turn.started` or `turn.ended` (its own or another's
  turn) it is a lasting aura and gives no cover (`noCover`, senses-and-cover.md), unless it picks one creature
  (`targetChoice: {from: "around"}`, the Faithful Hound's bite); on any other event (`creature.died`'s Death Burst,
  `time.elapsed`) it is an instant area, with cover from its creature. `swallowed` and `condition` keep cover too, and a
  creature's own Total Cover status keeps it out either way.
- `around.anchor: "trigger-target"` (2026-11-29, gap-analysis framework 5) centres its Emanation on its event's first
  target instead, that creature in it too, cover judged from there (Ice Knife's Shard Explosion on `action.completed`:
  targeting.md "Anchors"). `self` is the default, written or not; validation refuses any other anchor and one
  without a `radius`. `includeAnchor: false` (2026-12-25) leaves that creature out ("each other creature within 5 feet of
  the target"); a boolean, refused without the anchor. The Trigger's own creature, when it stands in the burst, is in it like anyone
  else unless its Action says `targeting.notSelf: true` ("other than you").
- **A burst answering a hit, a miss or any other reaction event (2026-12-25).** A reaction acts on one creature, so its
  burst is two rules on one Item. The reaction (`kind: "reaction"`) decides when, asks, and pays; its Action does what
  it does to its one creature, has a tag of its own, and its `targetChoice.from` names the centre: `trigger-target` (the
  creature hit), `trigger-source` (the attacker) or `creatures` (one picked). Once it completes, an automatic Trigger on
  its creature's `action.completed` with `match: {tagsAny: [<that tag>]}` and `around: {radius, anchor:
  "trigger-target"}` runs the area's Action: one damage roll and one set of saves for everyone in it, no click, no cost,
  run once by the active GM. A declined reaction completes nothing, so no burst follows. A plain Action's burst ("the
  target and each creature near it") needs the second rule alone, matching that Action's tag or `id:<action id>`.
  `around` written on the reaction itself is not read.
- **Its Action's targeting limits count (2026-12-25)**, judged from its own creature as a click's would be: `notHostile`
  ("each ally"), `maxSize`, `maxSizeAboveSource`, `sourceCondition` and `eligible`; the first four also for a
  `targetChoice` from `creatures`, `around` or `trigger-target`. With nobody left, nothing runs.
- `on: "others"` reads `condition` and `from` too: with a `radius` both must hold, without one the bond alone. It is
  passed by, unasked, while its bearer cannot pay its Action's cost.
- `around.includeSelf: true` (2026-12-06) puts its own creature among those it reaches ("creatures of your choice within
  30 feet of yourself, which can include you": Inspiring Smite's divided Temporary Hit Points).
- The converter's readings (2026-11-07) also take the books' curly apostrophe ("the spirit’s turns"), a size given as
  "each creature ... within 5 feet of the spirit" (not "one enemy within 5 feet of it"), "When a creature starts its
  turn within 10 feet of the spirit, the spirit can target it" (`on: "others"`, its enemies), "drops to 0 Hit Points"
  as dying (Death Throes), and "provided that the aberration isn't incapacitated" as the Incapacitated predicate: the
  summoned spirits' Whispering Aura, Stony Lethargy and Death Throes, a Brazen Gorgon's Flame Aura, a Manes Vaporspawn's
  Sickening Vapors. Its "can" is a `use` choice in the Action's configuration, as a creature's own "you can": the
  dispatcher answers it from the bearer Item's reaction policy (Never skips it, Always uses it, Ask asks its
  controller), for an `on: "others"` aura as for its own triggers. "(other than you)" and 2014's ", other than you,"
  are `around.notSummoner: true` (Q76, 2026-11-20): `tokensAround` leaves out every Token whose Actor is the one its
  bearer's Token names as its summoner (`flags.wildpath.summon.casterUuid`), on its own turn (Whispering Aura) and on
  another's (Festering Aura), while the summoner's allies stay in; a summon placed by hand names nobody, so nobody is
  spared. What the Trigger does not check ("can see it") is a conversion note; Death Throes' "or the spell ends" is a twin
  Trigger on `creature.dismissed` (2026-11-29, `spellEndsToo`), the same burst as its summon is dismissed alive; its "plus this spell's level" is the summon's
  `saveDamage` bonus (Summon Fiend's).
- What a failed save's effect says beyond its dnd5e changes is read from its words (`effectTextRules`: the effect's
  description, else the item's "Failure:" or "On a failed save" text, its `&Reference[...]` links read as words): "can't
  make Opportunity Attacks" is the `no-opportunity-attacks` slug, "Speed is halved" a 0.5 `speed.multiplier` Modifier,
  "can't take Reactions" a reaction ResourceCap, and "has Disadvantage on ability checks and attack rolls [for the
  duration]" (2026-11-12, Phantasmal Killer) a RollMode on `check`, `attack` and/or `save`; not one that goes on to name
  whose or which rolls ("against you", "that rely on sight") or one in a sentence with if, when or while. Since 2026-12-27
  a sentence beginning "While <condition>," is read, its RollMode holding only under that condition (Cacophony), and "can't
  take Bonus Actions or Reactions" caps both (Confusion).
  Since 2026-11-14 (`rollsOf`) that reader takes Advantage too (id `advantage`, beside `disadvantage`), "has", "have",
  "gains" or "gaining", and named rolls: "Strength checks" `check.might`, "Charisma saving throws" `save.presence`,
  "Dexterity (Stealth) checks" `check.stealth`, a bare ability taking the next one's noun ("Intelligence, Wisdom, and
  Charisma saving throws"), dnd5e's `[[/check ability=str]]` and `[[/save ability=str]]` read as "Strength" (Giant's
  Might, Peerless Athlete, Watcher's Will, Living Legend); a list with an item it cannot parse ("Death Saving Throws"),
  or a subject naming someone else ("Other creatures", "each creature within"), reads nothing. "Disadvantage on its next
  attack roll" (with no "against" after it) is the `next-attack` RollMode on `attack` and `endsWhen: "attacks"` (Rival
  Coin, the Warrior Commander's Sap), only alone on an effect nothing else of converts, so it never ends another rule on
  that attack; beside any other rule (converted or read from the words) its sentence is left by hand. A sentence's own
  time is its duration: "until (or before) the start/end of its (the target's, that creature's, the creature's) next
  turn" `{value: 1, units: "rounds", expiry: "targetTurnStart"|"targetTurnEnd"}` (2026-12-26; a plain `turnStart` or
  `turnEnd` counts from whoever's turn is running, so it ended wrong when used off-turn), "of your (the attacking creature's, `[[lookup
  @name]]`'s) next turn" `sourceTurnStart`/`sourceTurnEnd`, "this turn" or "the current turn" `{value: 0, units: "turns",
  expiry: "turnEnd"}`; an "until" turn of anyone else reads nothing. One effect has one duration: the others' sentence's
  "until", else the effect's own beside another rule read (Speed, Reactions), else the first list's; lists of one mode
  and that time merge into one rule, and a list timed otherwise is left by hand rather than cut or stretched. In a failed
  save's words (an effect with no description) a "you" subject is the Action's user, so it reads nothing. "lasts until
  the caster finishes a Long Rest" beside a rule read is `restsLeft: 1` (its bearer's rests; Blessing of the Trickster).
  "... or they use this feature again" after an "until" adds `replacesEarlier: true` (a new use ends its giver's earlier
  copy, Q64). A sentence saying only the Long Rest and that is read whole, so it leaves no by-hand note.
  Since 2026-11-29 (gap-analysis read-marker) the same reader also takes: "gain a swimming (climbing, flying, burrowing)
  speed equal to your (walking) Speed" as that `GrantMovement` at its Speed (Bestial Soul); "read any language" as
  `GrantLanguage {language: "any", writtenOnly: true}` (The Third Eye); "sheds
  dim (bright) light in an N-foot radius (and dim light for an additional M feet)" as `GrantLight`; "it has Disadvantage
  on attack rolls against you" as a RollMode on `attack` with `attack.fromTarget.<its slug>` (its effect's name, as
  "other than you" takes), timed by its words' "until the start/end of your next turn" (Glimmering); and a sentence
  saying only "the next attack roll against it has Advantage (, and if that attack hits, the target takes an extra 1d6
  Lightning damage)" as a RollMode and an `ExtraDamage` on `attacked`, which end on that attack: the effect's own rules
  with `endsWhen: "attacked"` when it has no others, else a second effect of the same name and time carrying only them,
  so its light and other rules last. A grant its changes (or an earlier effect of its Action) already give is not given
  again (a grant's kind is its mode or language). An effect with no words of its own, on its own user and no save,
  takes its item's sentence giving that user's next attack roll a mode (Moonlight Step), and only that sentence. A sentence
  saying only one of these (after its subject) is read whole. An activity chosen as a rest ends (dnd5e's `shortRest` or
  `longRest` activation: Bestial Soul) takes none of the light, Speed or reading grants, which nothing would end (by hand).
  Every sentence but one that says only a roll mode taken ("The target has Disadvantage on attack rolls and ability
  checks until the end of its next turn.") counts toward the by-hand note. An effect whose own words sit under its
  item's "Failure or Success:" lands on either outcome (no `saveOutcomePolicy`), though dnd5e leaves its `onSave` false
  (the Animal Spirit's Pesky Swarm, Crackling Wave's curse); only in a text with one "Failure:", as in several (Cataclysmic
  Event's) a marker may be another save's.
  In a sentence "While Poisoned, ..." (a Dretch's Fetid Cloud) its rule
  holds only while its creature has that condition (`predicate: {hasCondition}`, with a rule's own predicate under `all`:
  "either an action or a Bonus Action on its turn, not both" is two caps, each once the other was spent). One of a kind its changes or an
  earlier effect of the same Action already give is left out (Stony Lethargy's halved Speed; a Beholder's Slowing Ray
  and its copy), and an effect read from its words alone notes that anything else they say is by hand (Mind Whip),
  unless the rest is only the repeated save its Action reads (Fears Manifested).
  Older modules' data (Tasha's) gives its duration as `{rounds, turns, seconds}`, which is read too, and a legacy
  save's damage is halved on a success only when its text says "half".
- With `swallowed: true` (2026-10-22), it runs on each creature its creature has swallowed: one with Total Cover that its
  creature gave it (`conditionsFrom`), once per creature (2024 Purple Worm: "takes 17 (5d6) Acid damage at the start of
  each of the purple worm's turns"; the converter reads dnd5e's "Damage: Swallowed" activity). That Total Cover is
  "against attacks and other effects outside" the swallower, so `actionCover` leaves out cover a creature's source gave
  it when that source acts on it.
- With `on: "swallowed"` and `threshold` (2026-10-22), it is a swallower's regurgitating save (2024 Purple Worm: "takes
  30 damage or more on a single turn from a creature inside it ... a DC 22 Constitution saving throw at the end of that
  turn or regurgitate all swallowed creatures"). As a creature it swallowed starts its turn, the dispatcher notes the
  swallower's Hit Points; as that turn ends, a loss of `threshold` or more runs the save (the Action holds only the
  save). On a failure every creature it swallowed loses the effects it gave them, becomes Prone and is placed beside it
  ("falls in a space within 5 feet": down its right side). shortcut: any damage it took on that creature's turn counts,
  not only that creature's. Live (14.369): a Purple Worm that lost 35 Hit Points on QA Failer's turn failed and
  QA Failer came out Prone beside it, no longer Blinded, Restrained or behind Total Cover.
- Its predicate sees its creature's conditions (`missingCondition: "incapacitated"`: "unless the azer has the
  Incapacitated condition", "while it doesn't have the Incapacitated condition").
- A creature Unaffected by the Action (`actor.unaffectingRule`) is skipped, with no card. The converter gives any save
  Action, an aura's included, an Unaffected effect on a success when its text says so ("immune to this pit fiend's
  Fear Aura for 24 hours"; see Unaffected below). An effect converted before that rule, whose `metadata.immuneTo`
  names the Action, is still read the same way.
- Everyone it reaches at once is one Action with one damage roll (2026-10-22; 2024: an effect's damage is rolled once
  for all its targets). Live: an aura's 1d10 Fire took the same 10 from each of three creatures in one Action. A
  lasting area still runs once per creature, since each enters or ends its turn there at its own moment.
- With `condition` and `from` (2026-11-14), it runs on each creature a condition binds to its creature, read from the
  effects' sources as `swallowed` reads its Total Cover (`conditionsFrom`; `swallowed: true` is the Total Cover case,
  kept as written): `from: "it"` each creature holding the condition from it (one it grapples), `"them"` each it holds
  the condition from (one grappling it), `"either"` both, once per creature (a Barbed Devil's Barbed Hide: "any creature
  it is grappling or any creature grappling it"). Any other `from` (none, misspelled) reaches nobody; `affects` sorts
  only an Emanation's creatures, never a relation's. Any status works (`restrained`). Only an effect naming its source
  counts: a Grappled the GM toggles by hand names nobody. A creature grappled by two holds a Grappled from each (Q19),
  so each grappler's Trigger sees it.
  A held creature's damage at the start of each of its holder's turns (2026-12-06; 2024 Gelatinous Cube's Engulf: "takes
  10 (3d6) Acid damage at the start of each of the gelatinous cube's turns"; a Water Elemental's Whelm, an Invisible
  Stalker's Vortex: "Until the grapple ends, ...") is this part on the holder's Item: `event: "turn.started"`, `around:
  {condition, from: "it"}` naming the hold's Grappled or Restrained (else its Total Cover), and the damage as its Action.
  It fires on the holder's turn, never the held creature's, and reaches nobody once the hold ends; the authority runs it
  like any automatic Trigger. The converter writes it (holderTurnDamage) from a save's text keying the damage to "the
  ...'s turns" (not the target's), its amount from a turnStart damage activity, the sentence's own dice, or a bare
  "[[/damage average]]" (the save's own); a swallower's damage activity keeps its `swallowed` Trigger instead, and a
  save with no hold row to reach the creature by keeps the by-hand note.
- With the Action's `targetChoice: {from: "around"}` (2026-11-14), its controller picks one of the creatures `around`
  reaches (its Emanation or its relation), each prepared as a target so the one picked rolls its own save; one is taken
  unasked, none runs nothing, a hidden or dead creature is never offered (a Faithful Hound's bite: `{radius: 5, affects:
  "enemies"}`; Unarmed Fighting: `{condition: "grappled", from: "it"}`). An event the GM raises itself (a turn, an
  initiative) runs on behalf of its creature's first active non-GM owner, so a "you can" or a pick on a Player's creature
  is asked of that Player, never of a GM listed first among the users (Persistent Rage's "you can" too); another
  creature's aura acting on it (`on: "others"`) runs on behalf of that aura's bearer's owner the same way.
- The converter (`turnAreaTrigger`) writes these for passive save and damage activities whose text names the turn
  boundary and an Emanation, except one that works only somewhere ("While underwater": an Aboleth's Mucus Cloud).
  With no Emanation (`turnOwnTrigger`, 2026-11-14) it reads only that activity's own sentence and target words, never
  its document's other paragraphs: damage on a relation ("Grappled by you", "it is grappling", "the creature that is
  grappled", "Until the grapple ends": a standalone Vortex or Whelm at the holder's turn; "grappling it"), with "one
  creature Grappled by you" a pick; a save, damage or heal on "one enemy within N feet of it" or "another creature
  within N feet of yourself" (that Emanation and a pick: the hound, Life-Giving Force), the only reading that heals; and
  itself only on a fully read "if you start your turn with the <A> or <B> condition, ... end every effect on yourself
  giving you those conditions" (Guarded Mind: an `any` of `hasCondition`, `ends: {statuses}` ending each whole effect
  giving one with the rest of its group (Q68, 2026-11-20), its Psionic Energy Die kept as its cost). "you can" is a `use` choice; "while your Rage is active" a `hasCondition` on the feature's status.
  Its activity's own costs stay, less the turn's economy. Any other start ("with at least 1 Hit Point", "underwater with
  0 Hit Points": the Eye and Hand of Vecna, Mariner's Armor), a heal on its user ("you regain": Elder Champion) and a
  heal on "one creature in it" (Aura of Vitality) stay by hand. dnd5e's `turnStart` and (2026-12-27) `turnEnd` activations go
  through the same reader first (a Barbed Devil's Barbed Hide, Tasha's Unarmed Fighting, the Fire Auras of a Fire Elemental,
  a Salamander and a Balor: no longer a free Action), and so does a stat block's text opening with its own turns under any
  other activation (a Remorhaz's Heat Aura); one it can't read (a Giant Frog's swallowed target's one hurt)
  stays the Action it was. "While attached, ... the target takes ... at the start of each of the stirge's turns" is the
  relation `{condition: "attached", from: "it"}`, `attached` being the status of the hold its hit gives (content-packs.md). The embedded SRD Vortex and Whelm, beside their save, deal theirs
  on the holder's turn too, through holderTurnDamage (above); one keyed to "its turns" stays on the target's own.

A converted condition keeps its dnd5e effect's duration ("Frightened until the start of its next turn"); one without a
duration lasts until it is ended, as before.

Not yet: `once` is ignored (triggers fire every time).

Live (14.369): Quench ran a turn-start trigger once per turn, an initiative trigger when the Combatant
rolled, and a long-rest trigger that ignored a short rest. In two browsers, Player1's long rest made the GM
run its creature's trigger (10 → 7, with a card). The GM refused Player1's forged report for an Actor
Player1 does not own, and a report of a GM-only event.

**Advantage and disadvantage.** A `RollMode` RuleElement gives advantage or disadvantage on d20 rolls in
its domains:

- **Own rolls:** `attack`, `attack.weapon`, `attack.spell`, `attack.melee`, `attack.ranged`, `save`, `save.<ability>` and `check`.
- **Attacks against the creature:** `attacked`, `attacked.melee` and `attacked.ranged`.
- **Checks to perceive the creature (2026-11-21):** `perceived`, read by a search for it, against that creature alone
  (action-definitions.md, "Finding the hidden"). The Cloak of Elvenkind's "Wisdom (Perception) checks made to perceive you
  have Disadvantage" is a `perceived` Disadvantage, which the converter reads from that wording. A Modifier there is added to
  the searcher's total (`-5`: harder to find).
- **Passive scores:** a Modifier on `passive` or `passive.<skill>` adds to that score alone, never to a rolled check
  (`passiveScore`, breakdowns.mts: the sheet, hidden areas noticed, a roll request, and a check's `dc.against`).
- **Checks about the creature (2026-12-27):** `checked`, `checked.<ability>` and `checked.<skill>`, read by a check rolled
  from the sheet or a roll request about each creature its user targets (`Actor#rollTest`'s `about`, kept on its card so a
  reroll is about the same ones). Its predicate sees `check.ability`, `check.skill` and `check.fromRoller`: the conditions
  the creature has from the roller (`conditionsFrom`), so Charmed gives its charmer alone Advantage on Deception,
  Intimidation, Performance and Persuasion about it. A charm put on by hand names no charmer and gives nothing. A sphinx's Inscrutable is a `checked.insight` Disadvantage. A check its caller judges at
  once, and one rolled to search, are about nobody.

Its predicate sees `attack.type` and `attack.adjacent` (the attacker within 5 ft), so "advantage within
5 ft, disadvantage beyond" is two RollModes; `attack.distance` (2026-11-29) is that measure in feet, for any other reach
(`{atMost: {path: "attack.distance", value: 15}}`). It also sees:
- `attack.allyNearTarget`: one of the attacker's allies (its disposition, not Incapacitated, on the target's plane)
  stands within 5 ft of the target. Pack Tactics is `{equals: {path: "attack.allyNearTarget", value: true}}` on `attack`.
- (2026-12-25, a declared attack's and a reaction's alike: `targetFacts`) `attack.ownTurn`: it is the attacker's turn;
  `attack.targetHostile` and `attack.targetFriendly`: the target's side (a neutral creature is neither);
  `attack.targetImmune.<condition>`: the attacker can't give it that condition (`{equals: {path:
  "attack.targetImmune.charmed", value: true}}`); `attack.targetPlace`: where the target stands, `light` ("bright", "dim",
  "dark", "magicalDarkness"), `inSunlight`, `inBrightLight` and `environment.<tag>` (`environment.water`).
- `attack.enemyNear` (2026-12-06, on a ranged attack): a creature hostile to the attacker, on its plane, not
  Incapacitated nor dead, stands within 5 ft of it and sees it (`enemyNear`, adapters/foundry-v14-senses.mts); a GM-hidden
  one counts for the roll, while the odds a player sees leave out a foe that player may not be told of, and a movement
  reaction measures its mover at the step it is taking.
  `attack.enemyNearIgnored`: a Modifier on `enemyNear.ignored` (above 0) lifts close combat for the attacks its predicate
  admits, read by the Action's tags as `cover.ignored` is (`closeCombatContext`, which an Action's own and a reaction's
  attack both read): 2024 Sharpshooter's `{tagsAll: ["weapon", "ranged"]}`, Spell Sniper's `{tagsAll: ["spell", "attack"]}`
  and 2014 Crossbow Expert's `{tagsAll: ["ranged"]}`, which the converter reads from "within 5 feet of an enemy (a hostile
  creature) doesn't impose Disadvantage". Every creature has 2024 Ranged Attacks in Close Combat as a rule of its own
  (`close-combat`, documents/actor.mjs): a Disadvantage on `attack.ranged` while `attack.enemyNear` holds and
  `attack.enemyNearIgnored` does not.
- `attack.longRange` (2026-12-25): the target is beyond the Action's normal range, within its long one (`longRangeContext`,
  an Action's own and a reaction's attack). Every creature has a Disadvantage on `attack` while it holds (`long-range`,
  documents/actor.mjs), which 2024 Sharpshooter's `no-disadvantage` lifts by that id.
- `attack.attackerAllies` (2026-11-21): the Token ids of the attacker's allies on its Scene, by disposition, never the
  attacker itself (`alliesOf`). A rule an aura grants sees its bearer's Token as `source.bearerTokenId`, so `{oneOf:
  {path: "source.bearerTokenId", valuesPath: "attack.attackerAllies"}}` on `attacked`, in an aura on enemies, grants
  only the bearer's allies' attacks: Rage of the Wilds' Wolf (Q62), never the barbarian's own (Q120 (a)'s default).
  `oneOf` takes `valuesPath`, a list elsewhere in the context, in place of `values`.
- `attack.targetType` and `attack.targetFlying` (2026-12-25): the target's creature type, and whether it is above its
  Level's floor. shortcut: raised ground drawn without a Level counts as the air. `RollMode`, `RollOutcome` and
  `ExtraDamage` rules on `attack.*` and `damage.*` see both; a `Modifier` sees neither, and with no attack roll only `double` does.
- `enemiesWithin.<feet>` (2026-12-25, for 5 to 60 in steps of 5; not only on attacks): how many living enemies of the
  creature, by disposition, on its plane and not GM-hidden, stand that near. `{atLeast: {path: "enemiesWithin.10", value:
  2}}` is "two or more enemies within 10 feet". An Action's `requires`, a Trigger's `predicate` and the creature's attack
  and damage rules see it; its other rules (Speed, Armor Class) do not, as no event refreshes them when a Token moves.
- What a creature's armor is made of is not recorded on any Item, so no predicate can ask for metal armor.
- How far a save fell short is not a predicate fact: an effect row's `saveOutcomePolicy: {failedBy: N}` applies it only to
  a save failed by N or more. An attack's margin is `event.data.attackResults.0.margin` on `attack.hit` and `attack.miss`.
- on a save, the Action's `tags`, where every spell is also `magical`. Magic Resistance is `{tagsAny: ["magical"]}` on
  `save`: it covers spells and any Action tagged `magical` (the converter tags a magic item's Actions).
- on a save, `damage:<type>` for each damage type its Action deals (a spell, a breath, a trap), and `against:<condition>` (2026-10-31): each condition a failure gives, and each one a repeated save ends
  (`save.against`, from its effects' statuses). "Advantage on saving throws to avoid or end the Poisoned condition"
  (Dwarven Resilience, Brave, Fey Ancestry, Antitoxin) is `{tagsAny: ["against:poisoned"]}` on `save`; the converter
  reads that 2024 wording (`savesAgainstRules`), unless it says "not".

**Can't regain Hit Points (2026-10-31).** `ResourceCap` on `healing` at 0 keeps a creature's Hit Points from rising
(Chill Touch); on `stabilizing` at 0, an Action from making it stable (its own death saves still can); on `temporaryHealth` at 0, its Temporary Hit Points (`WildPathActor#_preUpdate`, with a notice). The
converter reads a creature's own trait, "can't regain Hit Points or gain Temporary Hit Points" (2024 swarms), into both
(`bearerHealingRules`); a sentence about a target, or one starting "While" or "Until", belongs to an effect instead.

**Healing a creature receives (2026-12-06, gap cluster heal-mod).** Modifiers on `healing.received` are the healed
creature's own, where `healing` and `healing.spell` are the healer's: whenever its Hit Points rise, from any source (an
Action, a Hit Point Die on a rest, a regeneration Trigger), it regains their total more, within its maximum and never
less than it had (`WildPathActor#receiveHealing`, from `_preUpdate`, after the cap above). A write that raises Hit Points
without healing passes `{wildpath: {notHealing: true}}` (a transformation, a level gained, a summon's Hit Point bonus), as
does a rollback. A Modifier on `healing.received` (and only there, its one reader) may name a `pool` (a pool id;
`metadata.fromPool`): once its creature has had a turn in a started combat it fights in, it counts only while that pool
has a use and spends one each time it adds something, so a pool `GrantResource` with `maximum: 1, recovery: "turn"` is
"until the start of your next turn"; outside combat, and before its first turn in one (when its pool may still be spent
from the last combat), it is never used up, as a once-a-turn rule. Boon of
Fortitude: `{type: "Modifier", data: {domains: ["healing.received"], valueExpression: {type: "ability-modifier", ability:
"fortitude"}, pool: "boon-of-fortitude-received-healing"}}` beside that pool. The converter reads "Whenever you regain Hit
Points, you can regain additional Hit Points equal to your <Ability> modifier", with the pool when "Once you've regained
these additional Hit Points, you can't do so again until the start of your next turn" follows (`receivedHealingRules`).
Other uses: a homebrew blessing healing 2 more, a curse with a negative value (healing never goes below nothing).
A dice Modifier (2026-12-06, leftover healing-received-max-dice) is rolled as the write is made, by the dice policy
(`rollAmount`), and shown in chat; closed unrolled it adds nothing. A rest's Hit Point Dice spend (`spendHitDice`, its
write passing `{wildpath: {hitDice: true}}`) reads `healing.received.hitDie` beside `healing.received`, so Chef's
Replenishing Meal is `{type: "Modifier", data: {domains: ["healing.received.hitDie"], valueExpression: {type: "dice",
number: 1, faces: 8}}}` on the effect the creature fed carries (the converter's `hitDieHealingBonusRules`, read on an
effect with no changes of its own, from "spends one or more Hit Point Dice to regain Hit Points regains an extra 1d8 Hit
Points"). shortcut: a dice Modifier's prompt holds the write until answered; the chat card shows the healing rolled, the
floating text what was regained; a rolled-back heal keeps its pool spent; a Hit Point edit on the sheet counts as
healing, as the cap above already does; Hit Point Dice an Action spends (spend-amount) do not read
`healing.received.hitDie`.

**Healing received, halved or raised (2026-12-25).** Modifiers on `healing.received.multiplier` multiply what its creature
regains, `healing.received` bonuses included, rounded down: `{type: "Modifier", data: {domains:
["healing.received.multiplier"], value: 0.5}}`; several multiply together, and 0 is no healing. Its predicate and
`healing.received`'s see the healing Action's tags, and `magical` for any spell, so `predicate: {tagsAny: ["magical"]}` is
magical healing only. The whole amount rolled is scaled, not only what its creature lacked. shortcut: the healing card
shows the amount before it; a rest, a death save, a healer's own reward and an edit on the sheet have no tags.

**Healed no higher than (2026-12-29).** `Modifier {domains: ["healing.received.ceiling"], value: 0.5}` keeps healing from
taking its creature above that share of its Hit Point maximum, rounded down (`WildPathActor#healingCeiling`); the lowest
of several holds, and Hit Points already above it stay. It is read as the healing lands, auras too, so its predicate sees
the Hit Points then (`{bloodied: true}`) and the healing's tags. A number that is not above 0 and at most 1 is refused; for no
healing at all use the `ResourceCap`. Hit Points gained with their maximum are no healing. shortcut: a 2014 form's healing
(its Temporary Hit Points) is not held.

**More than one concentration (2026-12-29).** `Modifier {domains: ["concentration.max"], value: 1}` lets its creature keep one
more concentration at once; everybody else keeps one (concentration-resolver.md, "Several concentrations").

**More Temporary Hit Points (2026-12-29).** `Modifier {domains: ["temporaryHealth.received"], value: 2}` is added to any
Temporary Hit Points an Action or a rule's reward gives its creature (a negative one takes off, never below 0), before they
are compared with what it has. The Actor snapshot carries it (`temporaryHealthReceived`) and the healing plan adds it, so
an effect that takes back what it gave knows the whole pool. It is a number, sees no tags and is not read by a
transformation's Hit Points, a summon's or an edit on the sheet.

**Regaining the most any healing gives (2026-12-06, leftover healing-received-max-dice).** A `RollOutcome` `maximum` on
`healing.received`, with no other fields, belongs to the healed creature (`WildPathActor#healingMaximized`): Beacon of
Hope, `{"type": "RollOutcome", "data": {"domains": ["healing.received"], "outcome": "maximum"}}` on its Hopeful effect
(the converter's `maximumHealingRule`, from "regains the maximum number of Hit Points possible from any healing").
- An Action's healing: its authority marks each such target (`healing.maximumByTarget`, by Token), `rollEachComponent`
  keeps each rolled healing component's highest total (`metadata.maximum`: every die at its largest face, its flat part
  and healing bonus, through `hitDiceSpend` for Hit Point Dice), and `resolveActionHealing` gives that creature the
  maximum where the others take the roll. A divided share (Mass Heal's) is its user's pick, not a roll, so it is kept.
  Temporary Hit Points (`healingType` "temporary": False Life) are not healing and keep their roll.
- A dice `healing.received` Modifier counts at its highest, unrolled (a bonus; a penalty's dice are still rolled).
- A rest's Hit Point Dice heal at their largest face, as `maximum` on `healing.hitDie` does.
Other uses: a homebrew shrine's blessing, a curse-breaker's aura. shortcut: healing an Action gives its own user
or one creature it picks (`ownHealing`, its own user's or `appliesTo.from` "target" or "area": Vampiric Touch's, Land's
Aid's) is not maximized; a reaction child's targets are not marked.
- `inSunlight` (2026-10-15): the rolling creature stands in sunlight. It is set on its own attacks, checks (initiative
  included), saves, and its automatic triggers. Sunlight Sensitivity is `{equals: {path: "inSunlight", value: true}}` on
  `attack` and `check`.

**Sunlight (2026-10-15, G5).** A creature stands in sunlight when its Scene is tagged "Sunlight", or a light tagged
"Sunlight" reaches it (`module/adapters/foundry-v14-sunlight.mts`):
- The tag is `flags.wildpath.sunlight`. It is a checkbox on the Scene sheet (Environment), the Ambient Light sheet
  (Basic) and the Token sheet (Light).
- A sunlight source is an ambient light or a Token's own light: a sunbeam, or a Daylight spell, whose lasting area
  places its own sunlight (areas.md, "Light"). A plain torch is not.
- On the viewed Scene, Foundry's own light source decides, walls and elevation included. Elsewhere the light's
  radius does, and a wall that stops light between ([senses-and-cover.md](senses-and-cover.md#walls-on-any-scene)).
- The action bar refreshes its odds when a Scene or a light changes.

Live (GM, 14.369): an SRD Kobold Warrior's Dagger showed 75% at night, and 56% with Disadvantage both with the Scene
ticked "Sunlight" and under an ambient light ticked "Sunlight". Unticked, it was 75% again.

**Water and other environment tags (2026-11-13).** What place a creature stands in is a map of tags, `environment`,
read by the existing predicates (`module/adapters/foundry-v14-environment.mts`, `environmentContext(token)`):
- A Scene's `flags.wildpath.environment` tags all of it (an underwater Scene); a Region's tags its space within its
  elevation band (a river), by `region.testPoint` at the Token's center and elevation. Only tagged Regions are tested.
  Only tags set to `true` count, so an unticked box never untags the Scene. Additive, nothing migrated.
- Tags in use: `water` and `runningWater`; `runningWater` always brings `water` with it, however it was saved, so "in
  water" rules hold in a river. `underwater` (2026-12-27) brings `water` the same way and is what the underwater fighting
  rules below read; Water alone (waders, a boat) changes no fight. `lightlyObscured` (2026-11-21): fog or foliage, which `obscurityAt` reads (an Action's
  `obscured`, action-definitions.md). Any other key works for homebrew (`environment.lava`).
- It is spread beside `sunlightContext` everywhere (automatic triggers, auras' bearers, reactions, checks, saves,
  initiative, Armor Class, damage profiles), for Modifiers and roll modes alike, so `{equals: {path: "environment.runningWater", value: true}}` or
  `{not: {equals: {path: "environment.water", value: true}}}` works on any rule.
- The Region sheet (Appearance) and the Scene sheet (Environment) have "Water", "Underwater", "Running water" and "Lightly
  obscured" checkboxes (`applications/environment-config.mts`); ticking Underwater or Running water ticks Water, unticking
  Water unticks both.
- 2024 Underwater Combat (2026-12-27): every creature has `UNDERWATER` (documents/actor.mjs): Resistance to Fire damage
  while `environment.underwater` holds, and Disadvantage (`underwater`, lifted by that id like `long-range`) while
  `attack.hinderedUnderwater` does. `underwaterContext` (adapters/foundry-v14-senses.mts) gives that fact to an Action's own
  and a reaction's attack, from where the attacker stands: only an attack with a weapon (`attack.weapon`, or a ranged weapon attack with a
  long range: a stat block's Harpoon, Enchanting Bow or Rock, converted without it, while a ray has none), any ranged or
  thrown one, and a melee one without a Swim Speed and without a Piercing damage part. Such an attack beyond its normal range
  would miss by itself, so it is refused (`WILDPATH.REFUSAL.UnderwaterRange`), a reaction's by its range check, and a click
  counts it as out of range. Shortcuts: a stat block's melee weapon converted without `attack.weapon` (a Cultist's
  Ritual Sickle) counts as none; a Manticore's Tail Spike, which has a long range, counts as one; a 2014 world gets the 2024 rule, not the 2014 weapon lists.
- The converter reads three wordings into it: damage on ending or starting a turn somewhere (Vampire Weakness' Running
  Water: a `turn.ended` Trigger on itself, `environmentTurnTrigger`); an end-of-turn aura "While underwater" (Mucus
  Cloud: the aura's predicate gains `environment.water`, with `all` beside a not-Incapacitated one); damage every N
  minutes "outside a body of water" beside a save's condition (Mucus Cloud's curse: an effect beside the condition with a
  `time.elapsed` Trigger, predicate `{all: [{hasCondition}, {not: environment.water}]}`, `intervalDamageEffects`).
- Shortcuts: a Token is in a Region by its center; there is no surface or depth model; the GM paints and tags the
  water and says which of it is Underwater. The curse's interval keeps going for any copy of its condition. "Can't regain Hit Points unless underwater"
  is by hand: a `ResourceCap` is worked out as the Actor is prepared, not where its Token stands.

The 2024 conditions are authored this way in `WILDPATH.CONDITIONS` (rolls.md, "Advantage / Disadvantage and
Modifiers").

**Resource caps.** A `ResourceCap` RuleElement puts a ceiling on resource maxima:
- `{resources: ["action", "bonus", "reaction"], maximum: 0}` is Incapacitated: no actions of any kind, so
  nothing can be paid and no reaction offered.
- Its names are `movement`, `action`, `bonus`, `reaction`, `healing`, `temporaryHealth`, `deathSaves`, `stabilizing`, `attacks` and
  `health`: another caps nothing (`bonus-action`, say), so an authored entry with one is refused (authored.mjs).
- `{resources: ["movement"], maximum: 0}` is Speed 0, and it caps every granted Speed too.
- `{resources: ["healing"], maximum: 0}` (2026-10-22) is "can't regain Hit Points" (Chill Touch): `WildPathActor#_preUpdate`
  keeps its Hit Points where they are on any raise, and says so. Losing them is unchanged.
- `{resources: ["deathSaves"], maximum: 0}` (2026-12-25): it rolls no death save at the start of its turns while that
  lasts (dying-and-death.md). Only 0 does anything.
- `{resources: ["attacks"], maximum: 1}` (2026-12-28) is Slow's "can't make more than one attack": its Extra Attack gives
  nothing, no attack opens another, and once it has attacked this turn what its Multiattack's pools have left pays for no
  more (`withAttackLimit`). shortcut: only a maximum of 1 does anything.
- `{resources: ["standing"], maximum: 5}` and `["mounting"]` (2026-12-29): standing up, or mounting and dismounting, costs at
  most that many feet instead of half its Speed (0: nothing); a Speed of 0 still allows neither. `["crawling"], maximum: 0`:
  a crawled foot costs no extra foot. A cap only makes these cheaper. `["walk"]` (2026-12-31) caps walking Speed alone, `["movement"]` every
  Speed: a Broom of Flying's rider walks 0 feet and flies 50, an Imp's raven form walks 20 and flies 60. A cheaper climb or swim is a `GrantMovement`.
- **Why (2026-12-30).** `WildPathActor#resourceCapSources(id)` gives the rules with a resource's lowest cap, and `resourceCapNames(id)`
  their names (an unseen creature's aura is not named to a player: `shownContributionName`). The action bar's counter, and each
  Action it leaves unpaid, say it: "Action blocked: Stunned", or "Lowered by: Mud" for a cap above 0.

**Forced outcomes.** A `RollOutcome` RuleElement forces a roll's outcome:
- `automatic-failure` on the creature's saves in its domains (`save.might`). No roll is requested, and the
  target context carries the `automatic-failure` override.
- `critical-on-hit` on attacks against it (`attacked`): a hit becomes a critical hit. Its predicate sees
  `attack.adjacent`, measured per target.
  - On its attacker's own `attack.*` domains (2026-12-25), the attacker's hits are critical, judged against each target:
    `{domains: ["attack.weapon"], outcome: "critical-on-hit"}` with `predicate: {equals: {path: "attack.targetType",
    value: "undead"}}`.
- `automatic-miss` on `attacked` (2026-12-27): every attack on it misses, a natural 20 too, and the odds say 0%; on `attack.*`
  (2026-12-29) every attack its bearer makes does. On an effect an Action leaves on a failed save, with `endsWhen: "attacks"`,
  the foe's next attack misses: a foe's roll decided by a save, not by picking its die. Limited by its
  predicate (`{tagsAny: ["spell"]}`: a Rakshasa). Of the outcomes on one attack it wins over `no-critical`, and that over
  `critical-on-hit` (`attackForcedOutcome`, combat-statistics.mjs, one a target).
- `double` on `damage.*` (2026-12-25), the damage its creature's Actions deal counts twice, judged against each target by
  the same facts (`damageMultiplier`, combat-statistics.mjs). It is doubled before the target's own Immunity, reductions
  and Resistance, and several do not add up (never ×4). Objects with a stat block have the type `object`
  (the trait `siege-monster`: `double` on `damage` with the predicate `attack.targetType` `object`).
  shortcut: only the creature's own Items and effects are asked, not a rule an aura lends it.
  `double` on `healing.hitDie` (its Hit Point Dice) is older and unchanged.
- `half`, `leaves-one` and `no-last-stand` on `damage.*` (2026-12-29), judged for each target as `double` is:
  - `half`: the damage its creature's Actions deal is halved, after `double`, rounded down over the whole hit, before the
    target's own Immunity, reductions and Resistance (`{domains: ["damage"], outcome: "half"}`). With `double` it changes nothing.
  - `leaves-one`: that damage never takes a creature below 1 Hit Point, massive damage neither; nothing that could keep it
    up is spent. A death with no damage (a Dead condition) is not stopped.
  - `no-last-stand`: a `health.zero` Trigger that would keep the creature up does not (Relentless Endurance, Death Ward), and
    spends nothing. With `damageTypes` only when that damage did it, with `critical: true` only on a Critical Hit, with both
    only when both hold (two rules for either):
    `{domains: ["damage"], outcome: "no-last-stand", damageTypes: ["radiant"]}`. A `Phase` still begins.
  The last two travel as `durability.dropVerdictsByTarget` (`dropVerdict`) and on each damage plan's `metadata.dropVerdict`,
  so a drop only the commit makes is judged alike (`standsNoChance`, dying.mts).
- `evasion` on its saves (2026-10-14, G5): damage a success halves becomes none on a success and half on a failure.
  The runtime passes it per target (`save.evasionByTarget`), and the damage step reads it from the save result.
  Evasion is `{domains: ["save.agility"], outcome: "evasion"}`, unless the creature is Incapacitated.

  Live (two browsers): Player1's Fireball at a creature with Evasion took nothing on a save, and 15 of 31 on a
  failure.
- `none-on-success` on its saves (2026-12-06, gap cluster p-success-none): damage a success halves becomes none on a
  success, while a failure still takes it all. It rides the same per-target path (`save.evasionByTarget` holds
  `"none-on-success"`), and `evasion` wins where both apply. Circle of Power's ward is
  `{domains: ["save"], outcome: "none-on-success"}` with `predicate: {tagsAny: ["magical"]}`, beside Advantage on
  those saves; the converter's `magicalSaveRules` reads both from an effect's item text (see
  `docs/development/content-packs.md`). Not checked in live Foundry.

**Speed factors (2026-10-19).** Modifiers on `speed.multiplier` (every Speed) and `speed.<mode>.multiplier` (`walk`, `fly`,
`swim`, `climb`, `burrow`) are factors, multiplied together (Haste 2, Slow 0.5; two halvings quarter a Speed), applied
after the Speed's bonuses (`speed`, and a mode's own `speed.<mode>`: Ray of Frost's -10) and before a movement cap. Only
Modifiers naming a factor domain count; a wildcard `all` bonus does not. The converter maps dnd5e's movement multiplier
and per-mode multiplies there, a mode set to 0 (Caltrops) to a factor of 0, and Stunning Strike's success halves Speed.
Each Dash this turn adds the Speed after those factors once more: the factors' product times (1 + the sum of
`speed.dash`; 2026-10-21). A Dash's effect is `stack: "separate"`, so a second one (Action Surge) is a new effect beside
the first, its rules with ids of their own, rather than the first refreshed: two Dashes are three times the Speed, Haste
and one Dash four.
Live: Haste on QA Fighter took its walking Speed from 30 to 60; Quench checks Haste, Slow and a fly-only factor.

**Resource maximum factors (2026-11-21, wave D B7).** The same factor part reaches every resource maximum: Modifiers on
`resources.<id>.max.multiplier` (`health`, `movement`, `action`, `bonus`, `reaction`, a vehicle's own) multiply the
creature's own maximum (base + bonus + the `resources.<id>.max` Modifiers of its Items and data: Dwarven Toughness); its
ActiveEffects' Modifiers on `resources.<id>.max` (Aid, Harm, Life Drain) are added after, in full; the sum is rounded
down, never below 0, before a resource cap:
`{type: "Modifier", data: {domains: ["resources.health.max.multiplier"], modifierType: "untyped", value: 0.5}}` halves a
Hit Point maximum of 61 to 30 (a Simulacrum's), and Aid then makes it 35, not 33. Shortcut: an Item's transferred effect
counts as an effect. Factors multiply (two halvings quarter it); only Modifiers naming the domain count, so a wildcard
`all` bonus only adds. Walking Speed, and a walking `GrantMovement`, take `resources.movement.max.multiplier` times
their Speed factors, which still come after every bonus. It is derived only: the stored Hit Points are never written, and what remains is clamped to the new
maximum as any lower maximum clamps it. Each maximum's factors are read on their own (after one read finds whether any
exist), since typed Modifiers stack within one read; as with Speed, a typed factor still competes with a typed wildcard
bonus of its type. Custom pools (`pools.<id>.max`) take no factor. `resources.<id>.max.total.multiplier` (2026-12-27)
scales the finished maximum instead, its effects' Modifiers and a possessed form's maximum included: 2014 Exhaustion halves
the Hit Point maximum from level 4, so 114 with Tough is 57 and 84 drained to 50 is 25. For a Speed use `speed.multiplier`. Other uses: a homebrew "Elite" (x1.5 Hit Points) or
"Minion" (x0.25) template, a curse halving a Hit Point maximum.

**Unproficient skill checks (2026-10-19).** A skill check its creature lacks the skill's proficiency for also reads the
domain `check.unproficient` (`resolveActorCheckStatistic`, every check). 2024 Jack of All Trades is a Modifier there,
`floor(proficiency-bonus / 2)`. Remarkable Athlete is `RollMode {domains: ["initiative", "check.athletics"], mode:
"advantage"}`. Live (GM browser): QA Caster's Acrobatics (unproficient, Proficiency Bonus 3) went from +0 to +1, and its
Initiative and Athletics got Advantage.

**Languages (2026-10-20).** `GrantLanguage {language, range?, spokenOnly?, writtenOnly?, understood?, bond?}` gives a
language, Telepathy with its range, or an understanding of every language (`any`; written text only with `writtenOnly`,
2026-11-29); classes-and-spellcasting.md.

**A Speed floor (2026-12-25).** Modifiers on `speed.minimum` (every Speed) and `speed.<mode>.minimum` stop a reduction:
`{type: "Modifier", data: {domains: ["speed.minimum"], value: 10}}` is "never below 10 feet". The highest counts, after
bonuses and factors and before Dashes (`flooredSpeed`). It never raises a Speed above the creature's own, and a movement
cap (Speed 0: Grappled) still holds.
**Senses (2026-10-20).** `GrantSense {sense, range}` gives a sense (`darkvision`, `blindsight`, `tremorsense`,
`truesight`, `devilsSight`, `seeInvisibility`, `fogSight`, `ownAreaSight`, `etherealSight`) out to `range` feet; a creature keeps the best range of each
(senses-and-cover.md). `blindBeyond` (2026-12-06) is a limit written the same way: the creature sees nothing beyond
`range` feet in any light ("blind beyond this radius"), perceiving past it only by Blindsight or Tremorsense; of two
limits the tighter applies. `add: true` (2026-12-25) adds its feet to a sense its creature has from another grant
instead, and gives nothing to a creature without it (`{sense: "darkvision", range: 60, add: true}`); several add up. Not
with `blindBeyond`. `extend: true` (2026-12-25) does both: it gives the sense at `range`, and adds `range` where the creature
has it already ("60 feet, or 60 feet longer"). Not beside `add`.

**Offered as it hits, by its text (2026-10-21).** Beside the named on-hit features (`OWN_HIT`), the converter offers a
passive damage or save activity on its creature's own hits when its text says "when you hit a creature with an attack
roll" or "with a weapon" (a Battle Master's maneuvers, Favored Foe): a weapon's hit when it says weapon, once a turn
when it says so. A part of every damage type ("add the die to the attack's damage roll") becomes a rider on the attack
it answers, of the attack's own type.

**More of a hit rider's own wording (2026-11-14).** A passive (no activation, `none` or `special`) damage or save
activity is also offered by its own paragraph only (never dnd5e's `activation.condition`, an editor's summary that can
name another feature's trigger) when it reads:
- "after you hit", "when you attack and hit", "when you attack a creature and hit it", or "the first creature you hit"
  (once a turn), always followed by "with ...": "with an Unarmed Strike" answers `unarmed` hits, "a weapon or an
  Unarmed Strike" and a later "and deal damage to it with a weapon" answer `weapon` hits (an Unarmed Strike's
  statistic is `weapon`); "within 30 feet of you" adds `triggerPredicate: {atMost: {path: "toTarget.{self}.distance",
  value: 30}}` (Divine Fury, Dreadful Strike, Hand of Harm, Psionic Strike, Gathered Swarm);
- "when you deal <Sneak Attack> damage with your <Psychic Blades>" or "when you use your <Item> to deal <Name> damage":
  that extra damage's hits (`extra:sneak-attack`) with that Item, `{oneOf: {path: "event.data.action.identifier",
  values: ["psychic-blades", "psychic-blade"]}}` (Rend Mind). The attack event's `data.action.identifier` is the used
  Item's `flags.wildpath.source.identifier`, so any "when you hit with your <Item>" homebrew writes the same predicate;
- an item's "On a hit, ... you can expend" its charges, with an attack of its own: its own attacks' hits (`hit:<item>`,
  the tag `attackRider` puts on them; Staff of Withering);
- "when you hit with a melee attack using the staff" (or "the rod", "it"; 2026-12-27), with an attack of its own: that
  item's melee hits only (`hit:<item>` and `melee`; Staff of Striking, Rod of Lordly Might, Staff of Thunder and Lightning);
- "a target you hit with a <Wild Shape> form's attack": any hit, gated by `whileStatus` on the status that feature's
  transform gives (`wild-shape`, classes-and-spellcasting.md), so only while its creature is in that form (2024 Lunar
  Form, Q58).

"While your <Rage> is active" anywhere in its text gates the Trigger (`whileStatus`: that feature's effect slug,
`raging`). "On each of your turns" offers it on its creature's own turn only (`ownTurn`), for any hit offer. "The first
creature you hit ... takes extra damage", with no "can" in its sentence, is no choice: it is used on that hit
(`reactionPolicy: always`; 2024 Divine Fury, Q52). A once-a-turn hit offer's damage activities that differ only in their
parts' types (Divine Fury's and Divine Strike's Necrotic and Radiant) become one Action, the first, whose parts carry every
one's types: its user picks the type as it is used (a required `damage-type` configuration choice, asked of its controller
even when the offer is automatic). A decline, or a closed type prompt, spends nothing (Q116's default; a closed prompt ends its whole
Action, as any closed prompt does, so that attack lands nothing either). An Action-activated activity never becomes a hit offer this way (Quivering Palm's End Vibrations). A passive utility
giving an effect does (wave E C6a): its mark on the creature hit (Quivering Palm's Instill Vibrations, `slug` of its
name, `replacesEarlier` for "only one creature under the effect of this feature at a time"), which its document's
"End <...>" Action alone reaches and ends (targeting.md, `sourceCondition`).

**Effects known by name (2026-10-21).** A dnd5e effect without changes takes its rules from its name
(`EFFECTS_BY_NAME` in the converter), wherever it comes from: "Next Attack: Disadv." (a RollMode its next attack
ends), "Attack: Advantage", "Concentration Disadvantage", "Damaged: −2 AC", Barkskin's "Bark-like Skin" (an AC
floor), Protection from Evil and Good's "Protected" (`attack.attackerType`, the attacker's creature type, among six)
and "See Invisibility" (the sense, a mile). They apply when none of the effect's own changes converts (Barkskin's
`ac.min`, See Invisibility's `senses.special`). Also: combined Advantage or Disadvantage ("Adv: Attacks & Saves"), "No
Reaction" (a ResourceCap), Shocking Grasp's "Shocked" (no Opportunity Attacks until the start of its next turn,
`targetTurnStart`, as Addle's: the engine's `no-opportunity-attacks` slug), "Aiming: Attack Advantage" and "Target: Disadvantage" (its next attack),
"Blocked Healing" (no healing until the end of the caster's next turn) and "Healing Restriction", Dispel Evil and
Good's "Dispelling Evil and Good" (as "Protected", from five creature types, for its minute), Death Ward's "Protection
from Death" (a `health.zero` rule on the effect: dropped to 0, its creature is at 1 instead and the effect ends;
`zeroHpFor` reads effects too, 2026-10-23), "<Type> Protection" (Resistance), and Acid Arrow's
"Lingering Acid": an automatic
`turn.ended` Trigger on the effect deals its 2d4 Acid (1d4 more for each slot level above 2), and it lasts until the end of the caster's next turn (an
effect's Triggers run like an Item's; the spell's separate later-damage Action is dropped).
Added 2026-10-24: "Clouded" (Concentration Disadvantage), "No Reactions", "Whipped: No Opportunity Attacks" and "No
Opportunity Attacks" (the slug, for dnd5e's duration), "Save Disadvantage: Intelligence", Regenerate's "Regenerating"
(a `turn.started` Trigger healing 1), the Potions of Climbing's "Climber" and Flying's "Flyer" (a Speed equal to its
walking Speed; the Flyer hovers) and the Broom of Flying's "Riding Broom (Low Weight)" and "(High Weight)" (a hovering
Fly Speed of 50 or 30 feet; dnd5e's "flying" status on it is that Speed, so it gets no note). Prayer of Healing's "Healed by
Prayer" lasts until its creature's next Long Rest (`restsLeft: 1`); refusing the spell on it is by hand.

**Light (2026-10-21).** `GrantLight {bright, dim, angle?, sunlight?}` sheds light from its creature: Bright Light out to `bright`
feet and Dim Light out to `dim` (counted from the creature: a Torch is 20 and 40), in a cone of `angle` degrees when
given (a Bullseye Lantern's 60). The creature keeps the brightest (`system.light`, by its dim radius), and its Token's
light is that one unless the Token's own is brighter; it is prepared, never stored
(`applyLightToToken`, `adapters/foundry-v14-senses.mts`). `sunlight: true` (2026-12-25) makes it sunlight, for the
creature itself too, while it is the light its Token sheds; one hidden by a wider light, the Token's own or another
grant's, does not count.
- The converter's light sources (`LIGHT_SOURCES`, 2024 PHB: Torch, Candle, Lamp, Hooded and Bullseye Lanterns) light
  with an Action that puts a lit effect on their user for their hours. A Torch, which dnd5e gives only its attack,
  gets a "Torch (Light)" Action; a Torch or Candle is lit with a Bonus Action (a Tinderbox, 2024), a Lamp or Lantern
  with its own cost and fuel. A Tinderbox's own use is narrative.
- Spells and magic items whose text gives a light (2026-12-30): Fire Shield (either shield), Shining Smite (on the creature
  hit), Sunbeam's mote (sunlight, `shiningMote`), a Mace of Disruption while held (its own gear now). A Flame Tongue's
  binding gives a Bonus Action that lights its flames (their damage and light) and puts them out again; they end as the
  weapon is put away or dropped (`itemGone`). A Frost Brand's gives a free toggle for its light in the cold; a Rod of
  Lordly Might has a Button 1 Action, ended by an attack in another button's form (`withWeaponLight`).
- Live (14.369): lighting a Torch gave its character's Token Bright 20 ft and Dim 40 ft on a dark Scene.
- A converted creature's passive trait that "sheds Bright Light in an N-foot radius and Dim Light for an additional M
  feet" (a Fire Elemental's Illumination) is a `GrantLight` on that feature, so a creature transformed into it sheds it
  too. A converted creature's token also keeps the light dnd5e gives it (`prototypeToken.light`: bright, dim, color,
  alpha, animation; the Light cantrip's flame), which reaches a placed or summoned token; a glow under 5 feet is left out.

**Comparing a number (2026-10-20).** The predicate `atMost: {path, value}` passes when the number at `path` is at
most `value`; a missing number fails it (Retaliation's "within 5 feet": `event.data.relations.{self}.distance`).
`atLeast: {path, value}` is its mirror (Daze: `actorSystem.resources.movement.spent` at least 1).

**A spell's save DC, and what a check escapes (2026-10-20).** `dc.spell` is a Modifier domain: its total is added to
the save DC of its creature's spells (Innate Sorcery). `dc.feature` is the same for its Actions that are no spells, where the
DC is worked out from the creature (`dc.valueExpression`; a fixed number stays), and `dc.escape` raises the escape DC of each hold
its Actions give (`metadata.escapeDC`: a number or `"save"`; a grapple). All three see the Action's tags. An escape check's context names what it escapes (`check.escapes`:
`grappled` or `restrained`, any condition a hold is, and absent for a custom-effect hold: wave E B15), so a RollMode on
`check` can answer it alone (Powerful Build; a Mimic's grapple, whose escape has Disadvantage). An Escape or Free carries the tag `escape:<the hold's Action id>` for each
hold it may be used on, and a hold whose tag one of the attempter's Forbids bars is not offered to it (a lockout:
action-definitions.md, "Any effect can be a hold"). An attack's roll-mode rules
see the Action's tags (`tagsAny: ["spell"]`).

**A weapon and its ability in an attack's tags (2026-10-19).** A weapon's attack carries `weapon:<id>` (the gear granting
it, else the attack) and the ability it uses (`might`, `agility`, ...) among its tags, for its attack, damage and extra
damage rules. A predicate `{tagsAny: ["weapon:<id>"]}` reaches that weapon alone (Magic Weapon), and `{tagsAll:
["weapon:<id>", "might"]}` its Strength-based attacks (Pact of the Blade's Charisma swap: `max(0, Pres - Might)`).
A shot also carries the piece of ammunition it fires as a weapon of its own, `weapon:<piece id>` (2026-12-05, inventory.md
"Magic ammunition"). It also carries `enchanted:<key>` for each binding on that weapon (or piece) that gives its benefits now (wave E B6: an Item
enchantment's `flags.wildpath.enchantment.key`, enabled and unsuppressed, so equipped and attuned when it needs it;
inventory.md "Item enchantments"). The tag is worked out by the authority from the creature's Items
(`actionCombatStatistics`, also for a reaction's attack such as an Opportunity Attack), never stored or read from a
client. It names a binding's key, not a weapon: `{tagsAll: ["enchanted:vorpal-sword"]}` reaches whichever weapon a
binding with that key was given, where `weapon:<id>` names one Item. Its attack and damage rules see both, and so do all
four of its attack events (`attackEventTags`, reactions.md), from `input.attack.weaponId` and
`input.attack.enchantments` (the keys). Which to use: a binding's own rules (its extra damage, its hit rider) name
`weapon:{{host}}`, because a binding's rules count for the whole creature and a key is unique only per Item, so two
bindings sharing a key (two Nine Lives Stealers, or Magic Weapon cast twice on two weapons) would each answer
`enchanted:<key>` on either weapon and count twice. `enchanted:<key>` is for a rule outside the binding that asks "with
any weapon bound by key X": a homebrew feat giving +2 damage with any weapon bearing a Banebrand. A slaying weapon's
hit rider (Nine Lives Stealer's Life Stealing, Hammer of Thunderbolts' Giants' Bane, Vorpal Sword's options; converted in
slice C4) is an inline Trigger on the template's Action Item keyed on `enchanted:<key>`, not `weapon:{{host}}`, because
the reaction provider (`effectReactionItems`) does not read Triggers inside an Item's enchantment effect. shortcut: two
bindings sharing that key each answer either weapon's 20; upgrade to `weapon:{{host}}` inside the binding once the
provider reads them.

**Automatic success and no Advantage (2026-10-31).** Two more `RollOutcome` outcomes:
- `automatic-success` on `save`: the save succeeds unrolled, and wins over an `automatic-failure` (Trance: `{tagsAny:
  ["sleep"]}`, on sleep magic, which the converter tags from a spell's "don't sleep"). On `concentration`: damage calls
  for no check while the predicate holds; it sees `concentration.sustains.<status>` for what the creature sustains
  (Relentless Hunter: `hunters-mark`). Incapacitation still ends concentration.
- `no-advantage` on `attacked`: no attack roll against the creature has Advantage; `attackRollModeSources` drops those
  sources and keeps its Disadvantages (Elusive, unless Incapacitated).
- `no-disadvantage` on `attack` (or `attack.<melee|ranged|weapon|spell|ability>`), its mirror: the creature's attack
  rolls have no Disadvantage, whether its own or its target's (`attacked`); its Advantages stay. Its predicate is asked
  once per Disadvantage and may name that one by the id of the `RollMode` rule giving it (`disadvantage.id`): `{equals:
  {path: "disadvantage.id", value: "prone.own-attacks"}}` lifts only its own being Prone. Built-in ids are in config.mjs
  (`prone.own-attacks`, `poisoned.own-rolls`, `restrained.own-attacks`, `frightened.own-rolls`) and documents/actor.mjs
  (`close-combat`, `long-range`, `unseen.target`, `untrained-armor`).
- Both, everywhere (2026-12-29): `no-advantage` and `no-disadvantage` are read on `attack.*` and `attacked` from either side of
  the attack, and on the creature's own `check.*` and `save.*`, each asked once per source, which its predicate may name
  (`advantage.id`, `disadvantage.id`; `keptRollModes`): `{domains: ["save"], outcome: "no-disadvantage"}` with `{equals:
  {path: "disadvantage.id", value: "frightened.own-rolls"}}`. Limits: a mode a reaction adds later (`rider.addRollMode`), a
  concentration save's own domain, and what a searched-for creature puts on the search (`perceived`) are not reached.
- `critical-on-margin` (2026-12-29) on `attack.*`, `{margin: 1-30}` (required): a hit whose total is at least `margin` above
  the target's defense is a Critical Hit (the attack policy's `criticalMargin`); `no-critical` wins over it, and it does not
  widen what a natural roll hits.

**A total floor (2026-10-31).** `minimum-score` on `check.<ability>` or `save.<ability>`: the check's or save's total counts
as at least that ability's score (Indomitable Might: `check.might` and `save.might`). The save and check statistics carry
it as `totalMinimum`; a RollRequest's `expected.totalMinimum` rides its RollResult (`totalMinimum`, the total kept as
rolled) into the resolver's roll, and `resolveSaveAgainstDC` judges `max(total, totalMinimum)`. So a later change to the
roll (Portent's die, Bardic Inspiration, Cutting Words' penalty) works from the rolled total and the floor still holds.
A sheet roll notes it in its chat flavour; a save's odds and a Grapple's choice of save count it.

A golem's Immutable Form is `ConditionImmunity {conditions: ["transformed"]}`: Polymorph skips a creature immune to it
(`applyActionTransformation`), with a GM notice.

**Damage policies (2026-10-31).** These `RollOutcome` outcomes change its creature's own damage:
- `half-on-success` on `imposed.save` (the saves its own Actions force): damage a successful save would reduce to none
  is halved instead, while the predicate holds against the Action's tags. It is `evasion`'s caster-side mirror (2024
  Potent Cantrip: `{tagsAll: ["cantrip"]}`). It is read when the Action's definition is built (`withHalfOnSuccess`).
  On `attack` (or `attack.<statistic>`: `attack.spell`, `attack.weapon`) it is the attack's: a creature its attack misses
  takes half its damage instead of none, by giving each of its damage parts that has none `missOutcomePolicy: "half"`
  (below). Potent Cantrip carries both domains, `["imposed.save", "attack"]`.
- `missOutcomePolicy` (2026-11-29) on an Action's damage part (`"half"`, `"none"`, `"full"` or a multiplier of 0 or
  more, validated; absent or `"none"`: nothing, `"none"` only keeping Potent Cantrip's fill off the part) is what a
  creature its attack missed takes of that part, rounded down (Acid Arrow's splash would be `"half"` on its first
  part). When a part deals some, the damage roll happens even when every attack missed (never a critical), and a
  missed ray of a repeatable attack rolls its own after the hits (`instanceHitRolls`); the missed creature takes only
  the parts with a policy, so extra damage riding a hit (Hex, Sneak Attack, a rider's) is left out, and none of the Action's
  effects land on it (they follow its hits). A once-a-turn extra is not spent by a miss's damage. The resolver marks a
  halved part `metadata.missOutcomeDamagePolicy` (`missedDamageComponents`). A critical hit on a shared roll a missed
  creature takes some of doubles the dice only for the creatures it critically hit (`missesShareRoll`). While the
  attack hit another creature, a creature it only missed is left out of the damage events (`hitOnlyWhenHit`), whose
  `hit` tag is the Action's. shortcut: it then gets no reaction to its half either; upgrade with per-target tags.
  shortcut: the hit-riding extras are still rolled with a missed roll and then left out; upgrade if a roll for nothing
  matters.
- `ignore-resistance` on `damage.spell`, `damage.weapon`, `damage.melee`, `damage.ranged` (both 2026-12-24) or `damage` with `damageTypes` (required): its damage of
  those types ignores the target's Resistance; Immunity still holds. Its predicate sees the Action's tags and its
  attack's statistic (`weapon`, `spell`), which also picks the domain (`ignoredResistances(actor, {tags, attack})`,
  combat-statistics): a weapon Action carries no "weapon" tag of its own. The older feature flag `flags.wildpath.ignoresResistance: string[]` (Boon
  of Irresistible Offense) is still read, any Action; the two are joined. On an Action's own `ruleElements` it counts for that
  Action alone.
- `ignore-immunity`, on the same domains and with `damageTypes` (required): the same for an Immunity that names the type.
  Resistance still holds, so a creature with both takes half unless both outcomes are there (`ignoredDefenses`).
- Both on **`damage.received`** (2026-12-29) are what their own creature has lost: its Resistance or Immunity naming one of
  `damageTypes` does not count, whoever damages it. A curse on the target: `{domains: ["damage.received"], outcome:
  "ignore-resistance", damageTypes: ["fire"]}`. A halving of every type stays, and an Immunity that heals no longer does for
  that type. They join its own damage profile (`damageProfileFromRuleElements`).
- `lower-immunity` (2026-12-29), on the same domains, `damage.received` too, and with `damageTypes` (required): an Immunity
  naming the type counts as Resistance, so that damage is halved instead of stopped (`{domains: ["damage"], outcome:
  "lower-immunity", damageTypes: ["fire"]}`). It halves once beside a Resistance, and still halves where Resistance is
  ignored; `ignore-immunity` for the type wins over it. An Immunity of every type stays, and one that heals only halves.
- `ignore-reduction` (2026-12-29) on `damage.*`, `{damageTypes?}`: its damage ignores the target's own `DamageReduction`s, for
  those types or all; a reaction's reduction still counts (its entry is marked `reaction`).
- `reroll-damage-die` (2026-10-31) on `damage.melee` / `damage.ranged` (an attack's), `{count?: 1-10 (1), once?: "turn",
  damageTypes?}`: once its damage is rolled, up to `count` of its dice below their die's average, lowest first, are
  rolled again and the new rolls kept (Empowered Spell's `empoweredReroll`, one roll per die size, so physical dice see
  it too). `once: "turn"` records its use (`flags.wildpath.onceUsed`) only when a die was rerolled. Piercer's Puncture:
  `{count: 1, once: "turn", damageTypes: ["piercing"]}`. shortcut: it is applied without asking whenever a die is below
  average, though a reroll can come out lower.
- `critical-dice` (2026-10-31) on the same domains, `{dice: 1-10, damageTypes?}`: a Critical Hit rolls `dice` more of
  the first component of one of `damageTypes` (any type when none is named), on top of its doubled dice
  (`metadata.criticalDice`, `componentRollRequestForState`). Piercer: `{dice: 1, damageTypes: ["piercing"]}`; 2014 Brutal
  Critical and Savage Attacks fit the same shape. shortcut: with several components of that type, only the first gains it.
  A rule naming several types adds its dice once; on an Action with a draw, to the first of them drawn (`withRuleCriticalDice`).
- `critical-undoubled` (2026-12-25) on the same domains: a Critical Hit does not double the weapon's own dice (its
  `weapon-base` part); extra damage is doubled still, and `critical-dice` still adds, so the two together are "roll N more
  dice instead of doubling": `{outcome: "critical-undoubled", domains: ["damage.weapon"]}`.
- `ability-damage` (2026-12-28) on the same domains, `damage.spell` aside: an attack that another one opened
  (`AttackOpening`, below) adds its ability modifier to its damage. Two-Weapon Fighting:
  `{outcome: "ability-damage", domains: ["damage.weapon"]}`.
- Both are read only when the Action's damage has one of `damageTypes` (`actionCombatStatistics`: `criticalDice`,
  `rerollDice`).
- `reroll` (2026-12-06, leftover healing-received-max-dice) on `healing.spell` or `healing` (the healer's), `{threshold:
  1-19}`: its healing dice showing `threshold` or lower are rolled once more, the dice term's own `reroll` (`1d8r1`,
  `1d10r<=2`). `actionCombatStatistics` gives the highest that applies as the healing statistic's `reroll`, and the
  definition's healing expressions take it on each dice term with more faces, keeping a higher one they have. Healer's
  Healing Rerolls: `{domains: ["healing.spell"], outcome: "reroll", threshold: 1}` (the converter's `healingRerollRule`).
  Validation refuses it on any other domain (nothing else reads it); Temporary Hit Points' dice are not rerolled.
  Other uses: a homebrew healer rerolling 1s and 2s on every heal (`healing`, threshold 2). shortcut: a creature's damage
  dice have no such reroll (Tavern Brawler's stays by hand).
- `maximum` on `healing` or `healing.spell` (2026-12-27; the healer's), with no other fields: its healing dice are at their
  highest, unrolled, those its healing Modifiers add too (`actionCombatStatistics`: the healing statistic's `maximumDice`;
  each component's `metadata.maximized`, which `rollEachComponent` reads). Temporary Hit Points' dice are rolled. Supreme Healing:
  `{domains: ["healing"], outcome: "maximum"}` with `{tagsAny: ["spell", "channel-divinity"], notTagsAny: ["spell-effect"]}`
  (the converter's `highestHealingRule`; it tags a healing Action paid with either class's Channel Divinity so). Other uses: a homebrew
  shrine or relic that makes its bearer's heals certain. shortcut: healing for the Action's own user (`appliesTo`) still rolls.
- `maximum` (2026-11-29, gap-analysis fw-objects) on `damage.*`, with no other fields: the attack's own damage dice (its
  definition's components, not extra damage such as Sneak Attack or a 20's extra) are at their highest, unrolled
  (`actionCombatStatistics`: `maximumDice`; each own component's `metadata.maximized`, which `rollEachComponent` reads as
  Overchannel's `metadata.maximized` but for that component alone). Its predicate sees the attack's facts, so an object
  target is `{equals: {path: "attack.targetType", value: "object"}}`: an object Actor's type is `object`
  (`objectActorData`). Sword of Sharpness: `{domains: ["damage.weapon"], outcome: "maximum"}` with
  `{all: [{tagsAny: ["weapon:{{host}}"]}, <object>]}` on its binding; a plain weapon's goes on its attack's Action Item,
  whose own `RollOutcome`s the damage statistics read (`getRollOutcomes`' `item`, as `getExtraDamage`). Maximized dice
  are not also rolled twice, so a once-a-turn Savage Attacker (`bestOfTwo`) is not spent on them. A 20's extra damage
  whose text says "When you attack a creature" excludes the `object` type (`naturalTwentyRule`: Sword of Sharpness, Sword
  of Life Stealing). shortcut: with several targets the maximum reads the first target's type (the extra damage each
  its own); each weapon attack has one.
- `damage-types` (2026-12-06, gap cluster fw-companion) on `damage.*`, `{damageTypes: [...]}` (required): each of the
  attack's own damage parts (not its extra damage) may deal one of those types instead of its own. The part carries its
  own type first, then the others (`actionCombatStatistics`: `damageTypeOptions`; the part's `metadata.damageTypeOptions`),
  and the damage adjustment gives each creature hit the one dealing it the most, as an ExtraDamage's `damageTypes`
  (`withChosenDamageTypes`, below; the same shortcut: picked for the attacker, never asked). `damageTypes` here are the
  types it may deal, not the types it needs, so the rule is read whatever its damage's type. Exceptional Training:
  `{domains: ["damage.melee", "damage.ranged"], outcome: "damage-types", damageTypes: ["force"]}` in a `SummonRules` on
  the feature, for its Primal Companion beast's hits. Other uses: a homebrew blessed blade whose hits may be Radiant, a
  monk's strikes that may be Force (2024 Empowered Strikes: `damage.weapon`, predicate `{tagsAny: ["unarmed"]}`).
  **`force: true` (2026-12-24)** replaces instead of offers: the weapon's own parts deal the first of `damageTypes`, never
  their own type (`withForcedDamageType`; a weapon's added parts keep theirs, and an attack with no weapon part changes
  every part). With several types, each creature takes the one that deals it the most. What reads the attack's type
  (extra damage, a rider's or a choice's with none of its own, `critical-dice`, Graze) reads the new one. A blade that burns for a minute is
  `{domains: ["damage.weapon"], outcome: "damage-types", damageTypes: ["fire"], force: true}` on a timed effect.
  **`fromTypes: [...]` (2026-12-29)** changes only the parts that deal one of those types, whosever they are (extra damage
  too): `{domains: ["damage.spell"], outcome: "damage-types", fromTypes: ["fire"], damageTypes: ["cold"], force: true}`
  (`withTypeChanges`). **`critical: true`** changes them only on a creature the attack scored a Critical Hit on (the part's
  `metadata.onCritical`, componentsForTargetFromDamage); without `fromTypes` it reaches the parts a plain one does.
- **Some of the damage dice (2026-12-29).** On `damage.*`: `maximum` with `damageTypes` makes every die of those types its
  highest, extra damage's too; with `count` (1-10), that many of the dice already rolled, those that gain the most, become
  their highest with no new roll. `reroll-damage-die` with `threshold` (1-20) rolls again its dice showing that or lower:
  every one, or `count` of them. On `attacked` it is the damaged creature's: the highest dice of an attack on it alone (or
  those showing `threshold` or higher) are rolled again; it takes no `once`. All go through `empoweredReroll`'s budgets
  (`rerollDice`: `{count, damageTypes?, threshold?, maximum?, high?}`), so typed totals are asked for their faces alike.
- `damage-types` with `fromTypes`, `maximum` with either field, and `reroll-damage-die` with `threshold` count on any
  damage the creature's Actions deal, a save's too (`countsWithoutAttack`); every older shape stays an attack's own.

**Hit Point Dice outcomes (2026-11-28, wave E HDS).** `RollOutcome` outcomes on `healing.hitDie` change the Hit
Point Dice its creature spends:
- `maximum`: each die heals its largest face, unrolled (Potion of Vitality's Full of Vitality effect).
- `double`: the dice's healing, after its floor, is doubled (Periapt of Wound Closure). Two `double`s still give 2.
- `roll-twice` (2026-12-29): each die is rolled twice and the higher kept (`2d8kh` a die, not the better of two totals).
- `minimum-die` (2026-12-29): a die that shows less than `threshold` (2 to 12) counts as it, never above its largest face;
  the highest threshold counts. "Treat a 1 or 2 on a Hit Point Die as a 3": `{"domains": ["healing.hitDie"], "outcome":
  "minimum-die", "threshold": 3}`. Both are read on `healing.hitDie` alone, and may apply together.

`hitDieOutcomes(outcomes)` (spellcasting) reads them into `{maximum, factor, twice?, minimumDie?}`; `WildPathActor#hitDieOutcomes()` asks its
own rules. A Short Rest's spend (`spendHitDice`) passes them to `hitDiceSpend`, whose `fixed` is the unrolled total under
`maximum`: no dice prompt, the healing posted as a plain chat line (`WILDPATH.REST.HitDice`), the ruleset minimum still
applied. Example: `{"type": "RollOutcome", "data": {"domains": ["healing.hitDie"], "outcome": "maximum"}}` on an
effect lasting an hour. Other uses: a shrine or tonic doubling rest healing. shortcut: a doubled heal also doubles the Fortitude modifier part (Q154
(b) default).

An Action reads them too (wave E B33). Its authority sets `context.hitDie = {maximum, factor, twice?, minimumDie?}` from its creature's
`hitDieOutcomes()`, or from the reactor's for a reaction child, and only when they change something (`hitDieContext`,
spellcasting). The pipeline's `rollEachComponent` reads it for a healing or own-healing component that spend-amount
stamped `metadata.hitDie = {count, minimum?}` (action-configuration.md, Several pools):
- Under `maximum` the component is not rolled: each die is at its largest face, plus its flat part. Other components
  still roll.
- Under `twice` or `minimumDie` its dice are rolled so (`withHitDieOutcomes`), a typed total held to what they can come to.
- Its amount is then `factor * max(count * minimum, amount)`, through `hitDiceSpend`'s own rule. It is set once with the
  amount, so a resumed state never floors or doubles it again.
- There is no ruleset floor: an Action's floor is its own `minimum` (Lifedrinker's "minimum of 1").
- Damage paid with Hit Point Dice is never maximized or doubled.

Example: Lifedrinker's own-hit heal, `{"appliesTo": "source", "metadata": {"hitDie": {"count": 1, "minimum": 1}}}`, heals
8 per die under a Potion of Vitality. Other use: a homebrew healing word paid with Hit Point Dice is doubled by a
Periapt of Wound Closure.

**Saves another creature imposes (2026-10-31).** A `RollMode` on `imposed.save` or `imposed.save.<ability>` gives the
saves its creature's Actions force Advantage or Disadvantage. Its predicate sees the Action's tags and its own creature's
conditions (Magical Ambush: `{all: [{tagsAny: ["spell"]}, {hasCondition: "invisible"}]}`, Disadvantage). The target
loop, the choice of save (`bestSaveAbility`) and the odds read it through one helper (`saveRollModesFor`), with the
target's own `save` modes, so a reroll still cancels source for source. A save's predicates also see `save.fromSource`:
the statuses of the effects the saver bears from the Action's user (Eldritch Strike's mark: `{equals: {path:
"save.fromSource.eldritch-struck", value: true}}`), as `attack.fromAttacker` does for attacks.
Since 2026-12-25 they see `save.distance`, the feet between the saver and the Action's user (absent without both Tokens), and
`save.immune.<condition>`, what the user can't give the saver.

**An Action's own save modes (2026-11-07).** `save.rollModes` on an Action's definition holds ordinary `RollMode` rules for
its saver, read by `saveRollModesFor` with the rest (optional, absent on most Actions). Their predicates see
`save.fighting`: the saver's Token is a Combatant of any started combat (not only the one the authority views), hostile to
the user's Token. The converter writes Charm Person's and the Dominate spells' "Advantage if you or your allies (2014: your
companions) are fighting it" as `{equals: {path:
"save.fighting", value: true}}`. One with `onlyWhen` ("you are standing on ice"), here or in `save.rollOutcomes`, is asked of the saver's
roller with the saver's own. Only the first save reads it: a repeated save keeps its ability, DC and tags, not its
Action's roll modes. Allies fighting it while the caster is out of the combat, or before initiative, are the GM's call.

**An Action's own save outcomes (2026-11-22, Q126 (b)).** `save.rollOutcomes` beside it holds ordinary `RollOutcome`
rules for its saver (optional, absent on most Actions), on `save` or `save.<ability>`. One helper, `saveRollOutcomesFor`,
gives them with the saver's own forced outcomes to all three readers (the target loop, the choice of save
`bestSaveAbility` and the odds), so they agree; `automatic-success`, `automatic-failure` and `evasion` act as the
saver's own do. Their predicates (`save.rollModes`' too) see the saver itself, its Items (`wearing`, `itemCount`) and
conditions, as its own rules do, and the save's context, which now also carries the saver's creature type:
`save.saverType` and `save.saverSubtype` (`system.details.type` and `subtype`), beside `save.sourceType`. The 2024
Vrock's Stunning Screech "(demons succeed automatically)" is `{type: "RollOutcome", data: {domains: ["save"], outcome:
"automatic-success"}, predicate: {equals: {path: "save.saverSubtype", value: "demon"}}}`; a homebrew "constructs fail
automatically" is the same with `automatic-failure` and `save.saverType`. Action validation checks each entry (a
`RollOutcome`, its outcome's own data, domains `save` or `save.<ability>`), since the save itself skips a rule it cannot
read. The converter writes it from the text (`typedSaveOutcomes`): automatic success on the Vrock's Stunning Screech (demons),
Flesh to Stone (Constructs), Dust of Sneezing and Choking and the Nine Lives Stealer's slaying rider; automatic failure on
Blight (Plants) and the Sprite's Heart Sight (Celestials, Fiends and Undead). "After 1 minute, it succeeds
automatically" (the dragons, the Chuul) is another mechanic. "Creatures that ... have Immunity to the Exhaustion condition
automatically succeed" (Sleep) is `{equals: {path: "save.immune.exhaustion", value: true}}` (`immuneSaveOutcomes`). `save.saverSize` (2026-12-27) is the size of the saver's Token,
null without one: Ensnaring Strike's "A Large or larger creature has Advantage on this save" is a `save.rollModes` entry with
`{oneOf: {path: "save.saverSize", values: ["large", "huge", "gargantuan"]}}` (`typedSaveModes`); the Net's "Huge or larger"
outcome is not converted yet. Like `save.rollModes`, only the first save reads it, not a repeated one; and other outcomes (a
`minimum-score`) are the saver's statistic's, not read from here.
The context also carries `save.allied` (2026-12-06, gap cluster fw-transform): the saver's Token is the user's own or of
its disposition (`alliedTokens`, not a neutral one). The converter writes one read with it, "An unwilling creature can make
a Wisdom saving throw" (`unwillingSaveOutcomes`: `automatic-failure` while `save.allied`), on any converted save whose
text says only an unwilling creature makes it (classes-and-spellcasting.md, Transformations).

**A minimum d20 (2026-10-19, Reliable Talent).** `RollOutcome {domains: ["check.proficient"], outcome: "minimum-natural",
threshold: 10}`: a check with its skill's proficiency reads `check.proficient`, and `resolveActorCheckStatistic` returns the
highest such threshold as `naturalMinimum`. Every check also reads `check.<ability>` and `check.<skill>`, proficient or
not (2026-10-24): Glibness's "Glib" is `{domains: ["check.presence"], threshold: 15}`, and a dnd5e `roll.min` change on
an ability's or skill's check or an ability's save is one such rule per threshold over the domains it names.
- **Every d20 roll (2026-12-06, gap cluster min-natural):** checks also read bare `check`; saves read `save.<ability>` and
  `save` (`resolveActorSaveStatistic`, carried per Token as the save input's `naturalMinimumByTarget`); attacks read
  `attack` and `attack.<statistic>` with the attack's tags (`actionCombatStatistics`' `attack.naturalMinimum`), as a
  critical range does. Trance of Order is `{domains: ["attack", "check", "save"], threshold: 10}` beside
  `{domains: ["attacked"], outcome: "no-advantage"}` (Elusive's part). The converter's `d20FloorRules` reads a state's
  "attack rolls against you can't benefit from Advantage" and "whenever you make a D20 Test" (or "an attack roll, an
  ability check, or a saving throw") "you can treat a roll of 9 or lower on the d20 as a 10", and drops its changes'
  per-ability floors those domains cover. A floor qualified otherwise (Reliable Talent's proficiency, Starry Form's
  Concentration) is not that sentence. A reaction's attack (an Opportunity Attack) and a zero-HP save (Undead
  Fortitude) carry it too.
- **A Concentration save (2026-12-06, gap cluster p-starry)** reads `save.fortitude`, `save` and `concentration`: its
  state (`foundryConcentrationContext`) carries the highest threshold as `naturalMinimum`, and its roll request puts
  `min<N>` on its d20 (`concentrationRollRequest`). The converter's `abilityFloorRule` reads a passive feature's "When
  you make an Intelligence or a Wisdom check or a Constitution saving throw to maintain concentration on a spell, you
  can treat a roll of 9 or lower on the d20 as a 10" (Starry Form's Dragon): `check.<ability>` and `save.<ability>` for
  each ability it names, `concentration` for the save to maintain it. Beside its document's Actions (the 2024 Starry
  Form) it is a feature of its own, as a test offer is, since an Action Item grants no rules.
- **A death save (2026-12-06, gap periapt-death-save-floor)** is a save of the ability `death`, so it reads `save.death`
  and `save`. The converter's `deathSaveFloorRule` reads "Whenever you make a Death Saving Throw, you can change a roll
  of 9 or lower to a 10" (Periapt of Wound Closure) as `{domains: ["save.death"], threshold: 10}`. It is always to its
  holder's benefit, so it applies without a prompt.
- **Judged as counted:** a RollResult keeps its request's `naturalMinimum` (a trust boundary, as `totalMinimum`), and
  the attack and save resolvers judge a natural 20 or 1 on the counted d20, so a floored natural 1 is no miss and a
  death save's is no double failure; a Portent or Stroke of Luck setting the die counts the new die at the floor too.
  `natural` stays the die as rolled.
- **The roll:** an Action's check, save or attack request puts `min10` on its d20 (kept with Advantage: `2d20min10kh`) and
  `expected.naturalMinimum`. The sheet's roll uses the same formula (`d20FormulaWith`).
- **Typed dice:** a typed natural below the minimum counts as it, so its total is `max(natural, 10) + modifier`. The
  natural stays the die as rolled. The formula's bounds know `min`.
- **Live (two browsers, 14.369):** QA Caster with Reliable Talent and Stealth proficiency rolled Stealth six times from
  its sheet (`1d20min10 + 3`, never below 13). With physical dice, Player1's Hide took a typed 2 as 10: 13, failing DC 15.

**Critical range (2026-10-19; on `save.death` it is the lowest d20 counting as a 20: Defy Death's 18).** `RollOutcome {domains: ["attack.weapon"], outcome: "critical-range", threshold: 19}`:
its creature's attacks in those domains score a Critical Hit on a d20 of the threshold or more. It and an attack's `minimum-natural` are read on `attack`,
`attack.<weapon|spell>` and `attack.<melee|ranged>` (2026-12-24).
- `widen: N` in place of `threshold` grows the range by N (2026-10-31, owner's ruling: Improved Critical widens it by 1,
  so it stacks with similar features). Improved and Superior Critical are `widen: 1` each: 18-20 together.
- `actionCombatStatistics` takes the lowest threshold (20 without one), less every widening, never below 2, into the
  attack's `policy.criticalHitThreshold`.

**Critical on doubles, or never (2026-12-25).** `critical-on-doubles` on `attack` domains: a hit whose two d20s of Advantage or
Disadvantage show one number is a Critical Hit (`policy.criticalOnDoubles`); it must hit, and a d20 later set to another
number is no double. A physical roller enters one d20, so the roll dialog asks with a checkbox (`expected.asksDoubles`).
`no-critical` on `attacked` (its creature is never critically hit) or on `attack` domains (its own attacks never are): a
natural 20 still hits, and it wins over `critical-on-hit`.

**A roll that always succeeds or fails.** `automatic-success` and `automatic-failure` are read on saves and, since
2026-12-25, on an Action's `check` domains: nothing is rolled and no test offer is made. shortcut: a check rolled from the
sheet has no DC, so it is rolled as usual. An outcome on no domain that reads it (Initiative alone, `evasion` on a check) is
refused by name; beside one that does, the others are ignored in play and the authored check names them. A Hide that succeeds so is found against its DC.

**Identical grants count once (2026-10-19).** Grants of one pool add up, except identical ones: the same rule id for
the same pool, of which the largest maximum counts. A feature converted into several Actions puts its pool's grant on each (Monk's Focus on Flurry of Blows,
Patient Defense and Step of the Wind; a Mage's Protective Magic on Counterspell and Shield), and those used to triple or
double its maximum. Live: an SRD Mage's Protective Magic went from 6 to 3. Two classes' features
of one name each have a pool of their own (Channel Divinity: `channel-divinity-cleric`, `channel-divinity-paladin`; Q166 (a)).

**Extra Attack (2026-10-14, G5).** `ExtraAttack {resourceId: "extra-attack"}`, with a `GrantResource` of that pool
(empty, emptied at the start of each turn), on a creature's features:
- Each of its weapon attacks that costs the Action may instead be paid from the pool. Paying with the Action fills
  the pool (`restores`), so the Attack action's further attacks are paid from it.
- The Item's stored definition is unchanged: `actionDefinitionFromItem` adds this for its creature, so the action bar,
  the odds and the authority all see it.
- A payment never refills a pool it drew from, so an attack paid from the pool does not refill it.
- Extra Attack from two classes, or from Thirsting Blade, is one grant (rule id `extra-attack-pool`) and counts once.
  Two Extra Attacks, Three Extra Attacks and Devouring Blade each grant one more use of the same pool by a rule id of
  their own, so a Fighter 20 has three. shortcut: the Blade invocations count any weapon, not only the pact weapon.
- A weapon attack is any attack with `attack.statistic: "weapon"`: manufactured and natural weapons, and the common
  Unarmed Strike. Its cost on the action bar includes the pool too.
- **`replacesAttack: true`** on an ActionDefinition that costs one Action (`costs.allOf`, no `anyOf`; anything else is
  refused by name) makes an Action that is no attack stand in for one ("when you take the Attack action, you can replace
  one attack with ..."): it is paid as a weapon attack is, with the Action before any attack (filling the pool, so the
  other attacks remain), else from the pool. On a creature without Extra Attack it simply costs its Action. The Builder's
  cost section has it as a checkbox. Limits: a monster's Multiattack pool pays only the attacks it names, and an extra
  Action limited to `attack` tags (Haste's) does not pay for it, as it is not tagged `attack`. Used with its Action paid
  otherwise (a reaction's `replaceCost`, a `replace-cost` choice), or free by another Action, it replaces no attack: it
  neither draws on the pool nor fills it.

**An attack that opens another (2026-12-28, Q163 (c)).** `AttackOpening {opener, attack, free?, weapon?, near?, unattacked?,
onHit?, anyAttack?, abilityDamage?}`, the first three each a predicate over
the attack's tags (`attackTags`: `light`, `melee-weapon`, `category:martial`, `base:dagger`, ...) and `mastery:<name>`, the
mastery its creature uses with that weapon:
- Once its creature makes an attack `opener` fits as part of the Attack action (paid with the Action or from the pool that
  Action fills, hit or miss), one attack `attack` fits, **with another weapon** (`weaponForms`: a Dagger and the same Dagger
  thrown are one), costs a Bonus Action for the rest of that combat turn. Where `free` fits it costs nothing.
- Its damage leaves out the ability modifier unless that is negative (`attack.abilityDamage: false`, which an authored
  attack may set too); the `ability-damage` outcome adds it.
- It is what a weapon's own Action becomes once its creature can no longer pay it as an attack of its own, so Extra Attack's
  attacks come first, and no Action is added to the sheet. `withAttackOpenings` works it out as the Action is read, so
  the bar (where it moves to Bonus Actions, or to the free ones), the odds and the authority agree. A reaction's attack
  is never one, nor is one another Action uses (`useActions`: True Strike's weapon), so it keeps its ability modifier.
- Optional fields change that. `weapon: "same"`: with the opener's own weapon instead of another. `near: 5`: only against
  another creature within that many feet of one an opener attacked this turn (the opened attack's `targeting.eligible`, by
  `tokenId` and `feetTo.<Token id>`), and with `unattacked: true` one no opener has attacked this turn. `onHit: true`: only
  once the opener hits, and `near` is then measured from those it hit. `anyAttack: true`: one outside the Attack action opens it too (the Light property's extra attack), but not a weapon Action that only ever costs
  something other than the Action. `abilityDamage: true`: its damage keeps the ability modifier.
  An opener of a `near` or `onHit` rule records its targets after the turn: `"<turn> <Token id> <Token id>"`.
- Where several rules open one weapon's attack, the first is one it can pay for without `near`, then a free one: Horde
  Breaker with nobody near never holds back the Light property's.
- The payment records both in `flags.wildpath.onceUsed`, as `opens:<rule id>:<weapon Item id>` and `opened:<rule id>`, so
  each rule opens one attack a turn. Outside combat no Action is counted and nothing opens.
  shortcut: a reaction's hit (an Opportunity Attack) opens none; upgrade when a reaction's Action reads openings.
- A Loading weapon fires once per Action, so no free attack opens with the weapon that opened it.
- Every creature has the rule `cleave`, for a weapon whose Cleave mastery it uses: `{opener and attack: {tagsAll: ["melee",
  "mastery:cleave"]}, free, weapon: "same", onHit, anyAttack, near: 5}`. 2024 Horde Breaker is `{opener and attack: {tagsAny: ["melee", "ranged"]}, free,
  weapon: "same", near: 5, unattacked, anyAttack, abilityDamage}`.
- Every creature has the rule `light` (`WildPathActor#getAttackOpenings`): any Light weapon in 2024, Light melee weapons
  under the 2014 rules, `free` on `mastery:nick`. A feature opening another attack (a Dual Wielder feat; the SRD has none)
  is one more rule with an id of its own. shortcut: WildPath does not know what is in which hand, so any other
  Light weapon Action the creature has counts as held; upgrade when gear has hands.

**Weapon properties (2026-12-28).** `attack.properties` holds a weapon attack's own: `finesse`, `light`, `thrown`,
`two-handed`, `heavy`, `loading` (checkboxes in the Builder; the converter leaves Heavy and Loading off a stat block's own
attacks). Rules see them as tags, and a `Forbid` as `attack:<property>`. Every creature has these rules (documents/actor.mjs):
- `heavy`, a `RollMode`: Disadvantage with a Heavy weapon while Might (a melee weapon) or Agility (a ranged one) is below 13.
  In a 2014 world: while the creature is Small or Tiny instead, by its Token (Enlarge/Reduce) or else its species' size.
- `shield-hand`, a `Forbid`: no weapon attack with `two-handed` while wielding a Shield (`wearing.shield`), on the bar, by the
  authority and as a reaction. Another form of the weapon (a Longsword in one hand) is its own Action, so it still works.
  `{type: "Allow", data: {lifts: "shield-hand", actions}}` lifts it: an Animated Shield's effect.
- Loading is no rule but part of what Extra Attack pays (`loadingShots`, action-definitions.mjs): a Loading weapon already
  fired with this Action is not fired again from the pool it filled, and its bar button says why (`metadata.unpaidReason`). A new Action, a Bonus Action or a reaction may.
  A `loading.ignored` Modifier above 0 lifts it for the attacks its predicate admits (Crossbow Expert).

Live (GM): a Rogue 5 duelist with Extra Attack and a Rapier attacked the Bandit Captain three times in one turn.
The first was paid with the Action and filled the pool (it missed). The second was paid from the pool, hit, and
added 3d6 Sneak Attack. The third was refused.

**Avoiding Opportunity Attacks (2026-10-14, G5).** `AvoidOpportunityAttacks {movementModes: ["fly"]}` on a creature's
active features, gear and effects: its movement in those modes provokes no common Opportunity Attack (Flyby). With no
modes it provokes none at all, like Disengage (`WildPathActor#getOpportunityAttackAvoidance`). `{from: ["marked"]}`
(2026-12-29) is only from the creatures it gave one of those conditions or effects ("the creature you hit can't make
Opportunity Attacks against you": the hit gives a custom effect; `from` names its id, or the id of the Action that gave it). A creature's own
movement reactions keep their own predicates.

**Free movement (2026-12-25).** "Move up to N feet at once, as part of this Action or reaction" is an effect on the mover
(`appliesTo: "source"`, or a self-targeted Action) with a Modifier on `movement.free`: the first N feet of one move spend no
Speed (`movementBudgetForActor`, `movementPaymentFromEvaluation`), beside what is left of it on its own turn, and alone on another's (action-economy.md); none at Speed 0. Its
`endsWhen: "moves"` makes it one move, a shorter one losing the rest, and its player drags the Token, off its turn too (`duration: {value: 1, units: "rounds",
expiry: "turnStart"}`). N may be a `valueExpression`: half its Speed is a `divide` of `actorSystem.resources.movement.max` by 2. "Without provoking Opportunity Attacks"
adds `AvoidOpportunityAttacks {feet: N}`: the first N feet of each of its moves provoke nothing (whole steps; `feet` is
refused beside `movementModes`); a granted move without those words provokes as any move does (the owner, 2026-12-06). Without a `movement.free` beside it, that is a Disengage of N feet; with `endsWhen: {when:
"moves", feet: N}` for a turn's first N feet. shortcut: a move in several drags is several moves, and the drag label still names those it passes.

Live (two browsers, 14.369): an SRD Owl flew out of the Bandit Captain's reach with no prompt; walking out, the GM was
offered the Captain's Opportunity Attack.

**Legendary Resistance (2026-10-14, G5).** A creature with a `legendary-resistance` pool (a `GrantResource`) that
fails a save may succeed instead.
- Its setting is the creature's own, `flags.wildpath.commonPolicies["legendary-resistance"]`. With Ask (the default),
  the save stage asks its controller once: Succeed instead, or Fail the save. With Always it is used without asking.
  With Never it is not used. The action bar's Legendary Resistance counter has the same toggle as a reaction.
- Using it spends one use of that pool, paid by the creature, in the Action's own transaction. It turns even an
  automatic failure (Stunned) into a success.
- The card and the floating text say "Legendary Resistance" instead of "Saved".
- The `succeed-instead` save override it uses is shared. A creature's own test offer with `succeed` (Ring of Evasion,
  classes-and-spellcasting.md "Dice on a failed d20 test") adds the same override, naming its Item. A save turned that way
  is no longer a failure, so Legendary Resistance is not asked after it.

Live (two browsers, 14.369): Player1's Fireball caught the SRD Unicorn, Stunned. The GM was asked and chose to
succeed: half damage, uses 3 → 2. Set to Always from the GM's action bar, the next Fireball asked no one (2 → 1).

**Leveled Modifiers.** A Modifier on an effect is bound to that effect's level (`effect.system.level`,
through the modifier's `bindings`). Exhaustion's 2024 penalties scale this way: −2 per level on d20 tests
(`attack`, `save`, `check`), and −5 ft per level on walking Speed and every other Speed (`speed`).

**Damage over time.** `damageOverTimeCondition({id, damageType, amount, stacking})` in `module/config.mjs`
builds a condition whose `Trigger` deals `amount` damage of `damageType` at the start of each of its
creature's turns. A stacking condition deals that amount once per stack (`effect.system.level`), and each
application adds a stack.
- **Envenomed** is poison and stacks. It is Poisoned's former damage, kept by the maintainer on 2026-10-14.
- **Bleeding** is bleeding damage and does not stack.
- **Burning** (2026-10-21) is 1d4 Fire and does not stack; its creature puts it out with an action (remove it). Dice
  in a condition's amount are planned at their average, rounded down, and rolled by the Action that applies them
  (`metadata.amountExpression`, `turnDamage`).

**Contagions (2026-10-22).** The 2024 magical contagions (SRD 5.2: Cackle Fever, Sewer Plague, Sight Rot;
`helpers/contagions.mjs`) are effects naming one (`metadata.contagion`), given on a failed save by an infecting Action
("Infect: <contagion>" in the WildPath Actions pack, the GM's or a carrier's). The active GM runs them
(`adapters/foundry-v14-contagions.mjs`):
- caught, its incubation is rolled (1d4 days) and kept on the effect (`flags.wildpath.contagion.onsetAt`); as world time
  passes it, its symptoms start: 1 Exhaustion level, or Sight Rot's Blinded at once;
- after each Long Rest its creature saves (Constitution): Cackle Fever ends after three successes, and the Exhaustion it
  gave goes with it; Sewer Plague's failure adds an Exhaustion level, a success takes one away, and at none it ends;
- while one holds them, a Long Rest lowers no Exhaustion (Cackle Fever, Sewer Plague), nor restores Hit Points (Sewer
  Plague's Restlessness, while exhausted);
- magic ending Sight Rot's Blinded (Heal, Lesser Restoration) ends it.

shortcut: Cackle Fever's laughter when hurt, Sewer Plague's halved Hit Point Dice and its save at dawn (taken after a Long
Rest), Sight Rot's ointment, and spreading any of them are by hand.

Live (14.369): Sewer Plague incubated a day, then gave 1 Exhaustion; a Long Rest left Hit Points at 3 and the failed
save made Exhaustion 2. Sight Rot blinded its creature at once, and ending Blinded ended it.

**Afflictions as data (2026-12-29).** Any other disease, contagion, parasite or curse is written on its own effect row, in the
same shape as the three above, as `metadata.affliction`:

```js
{type: "effect", name: "Stone Lung", ruleElements: [], saveOutcomePolicy: "failure", metadata: {tags: ["contagion"], affliction: {
  incubation: {number: 1, faces: 4, units: "days"},
  onset: {exhaustion: 1},
  fight: {ability: "fortitude", dc: 13, every: {value: 1, units: "days"}, successes: 3, rises: {failure: 1}},
  stages: [{failures: 3, failBy: 10, condition: "poisoned"}, {after: {value: 7, units: "days"}, dies: true}]}}}
```

- `incubation`: `{value, units}` or `{number, faces, units}` dice, in minutes, hours or days (days when unsaid); none: at once.
- `onset`, all optional: `exhaustion` levels, a `condition`, `ruleElements` in force from then on, `buildUp` (a number or dice), `dies: true`.
- `fight`: its save. `ability` and `dc` are the Action's own save's when left out. After each Long Rest, or `every` span of world
  time, each missed one rolled in turn. `successes` end it; `success` and `failure` change its Exhaustion (a success that leaves none
  ends it); `buildUp: {success?, failure?}` changes its build-up (a success that leaves none ends it); `rises: {success?, failure?}`
  changes its DC from then on. With none of these ends no save cures it.
- `stages`, in order, each an onset with when it comes: `after` a span since the one before, at `failures` failed saves (or one
  failed by `failBy`), or at a `buildUp`. A stage's own `fight` replaces the one before (its counts start anew); `null` ends the saves.
- `endsWith`: a condition it gives; magic ending that condition ends it. `holdsExhaustion`, `noRestHealing`: as above.
- Its rules read the build-up as `{type: "context", path: "affliction.buildUp"}`, written into the effect's rules at each change: "each
  failed save lowers Agility by 1d4" is `buildUp: {failure: {number: 1, faces: 4}}` and an `AbilityScore` rule of -1 times it.
- Chat tells the GMs and the creature's owners when its symptoms start after an incubation, and when it kills (2026-12-30).
- Cure: its tags (`ends: {tags: ["curse"]}`; `ends.contagions` ends those tagged `contagion`). The conditions it gave go with it.

The active GM runs the clock, the rules and a death; a save after a Long Rest is rolled by whoever rests. A save repeated on a turn
is `repeatSave`. shortcut: a death asks nothing that wards off an instant death; spreading one is an Action of its own.

**Other conditions (2026-10-21).** Cursed, Ethereal and the three cover conditions carry no rules of their own:
- **Cursed** marks a curse whose rules are its effect's or its text's; the converter tags it `curse`, so Remove Curse
  ends it. dnd5e's "cursed" status becomes it only on an effect with nothing else (Hex's and Bestow Curse's keep their
  own effects).
- **Ethereal**: its status config names its plane, `plane: "ethereal"`. **Planes (2026-11-21, wave D, S1)**: a status
  config key `plane: "<name>"` (on `WILDPATH.CONDITIONS`) puts a creature holding that status on that plane; with none it
  is in the world everyone else is in. `planeOf(actor)` (foundry-v14-creature-tokens) returns the first plane its
  statuses name, or null, and two creatures reach each other only when their planes are equal: neither can target the
  other (`WILDPATH.REFUSAL.OtherPlane`, which replaced `REFUSAL.Ethereal`), an area leaves out a creature on another
  plane than its caster's (`foundryActionArea`) and a lasting area's trigger never runs on one (`dueRuns`), an Action the authority runs skips one, and one on another plane is not
  in a mover's way (occupancy, and a push's or carry's walk: `forcedStepBlocker`), gives no creature cover between (the
  target's plane), holds no teleport landing (`freeLanding`) nor a summon's field, is not on a throw's landing, gets no
  aura from a bearer on another plane (`ownersFor`) and is no ally by the target (`allyNearTarget`); it reacts to nothing
  a creature on another plane does (the reaction provider skips it), offers it no help with a roll (`withAllyTestOffers`)
  and reaches no object it holds (`enchantedObjectsWithin`, Dispel Magic). A homebrew status with `plane: "shadow"` separates the same way with
  no code; `seenBy: [<sense>, ...]` beside it hides its creatures from those elsewhere (senses-and-cover.md, "Another plane"). Two creatures on different named planes (ethereal and shadow) are separated too, where the old
  ethereal-or-not check let a homebrew plane's creature reach a world one.
- **Trapped** (2026-11-21, wave D, S1): held away from the scene (a Mirror of Life Trapping's cell; Banishment, an Iron
  Flask as data; Maze is Banished, below). Its config has `plane: "removed"` and `removes: true`, which puts each creature it holds on a
  plane of its own (`planeOf`: `removed:<its uuid>`), so nobody reaches it, not even another held creature caught beside
  it, and a `ResourceCap`
  of 0 on action, bonus action and reaction, so it takes none and is offered no reaction. It is not Incapacitated, so
  its concentration goes on (Q134 default). An Action whose `targeting.sourceCondition` names it reaches a creature its
  source holds with it ([targeting.md](targeting.md)).
  - **Removed from the scene (`removes: true`, a status config key).** While any of its creature's statuses has it, the
    active GM hides each of its Tokens (on any Scene) and their Combatants, keeping each one's own `hidden` in
    `flags.wildpath.removed: {hidden}` (adapters/foundry-v14-removed.mts, on `createActiveEffect`,
    `updateActiveEffect` and `deleteActiveEffect`). It works from the statuses, not counted effects, so two such
    effects keep it hidden until the last ends. When none is left it reappears, then gets its own `hidden` back (a
    GM-hidden ambusher stays hidden) and loses the marker; a Combatant added while it was hidden (Foundry copies the
    Token's `hidden`, with no marker) gets the Token's own back. The move comes first, while the marker is still on it.
    A Token placed for it while it is held is hidden only on its next effect change. Effect changes are settled one
    after another (Foundry's hooks don't wait), so the prisoners a shattered mirror frees at once each land after the
    one before has, never on the same space, and two hooks never release one creature twice. Whether it is removed is
    read as each hook fires, so another effect's change queued behind a release never releases it by that effect's row.
  - **Where it reappears.** An effect row's `metadata.returns: "source"` puts it, as that effect ends, in the free space
    beside its giver's Token on its Scene nearest it, with no wall to move through from the giver (a mirror on a wall):
    `spaceBeside`, then a Blink. Without the key, with no giver's Token there or no space beside it, it stays where it
    was, or takes the free space nearest that spot when another creature stands there now. shortcut: `spaceBeside`
    searches one ring around the giver; widen it if play shows a full ring.
- **Banished** (2026-11-23, wave E B17, Q147 (c) default): sent away from the scene but still acting (Maze's demiplane).
  Its config is Trapped's `plane: "removed"` and `removes: true` with no rules, so it is hidden and back as Trapped is
  (the same removed adapter and `returns`), on a plane of its own, and keeps its action, bonus action and reaction; its
  Actions reach only itself (a creature or area elsewhere is on another plane), which leaves an Escape from the hold
  that sent it, and nothing it does places, moves or ends anything on the scene: an area, a teleport, a summon, a moved
  or dispelled area are refused (`WILDPATH.REFUSAL.RemovedFromScene`, for any `removes` status). Trapped keeps Q134's
  meaning (no actions). As data: Maze is a condition hold, `{type: "condition",
  conditionId: "banished", duration: {value: 10, units: "minutes"}, concentration: true, metadata: {escapeDC: 20,
  escapeSkills: ["investigation"], escapeEndsAll: true}}` on a cast that spends its slot; another use is a homebrew
  "banished to a pocket plane until it solves the puzzle" curse, or Banishment carrying it beside its Incapacitated. The
  SRD converter gives it to a spell that banishes its target "into a ... demiplane" with a Study escape (Maze), and beside
  the Incapacitated of a failed save that has its creature "transported to a ... demiplane" (`sentToDemiplane`: Banishment, a
  gold dragon's Banish), with the same save outcome, duration and concentration. By hand ("banished:" notes): the kinds
  Banishment doesn't return after its full minute, and the space a gold dragon chooses for its creature's return.
- **Surprised** (2024): its Initiative roll has Disadvantage (`initiative` RollMode). The GM marks it from the Token HUD,
  or confirms who is as the fight begins (combat-timeline.md, "How a fight begins");
  once its Combatant's initiative is set, the active GM ends it. Live (14.369): a Surprised creature rolled `2d20kl`, and
  Surprised was gone after.
- **Half, Three-Quarters and Total Cover**: its creature's cover wherever it stands, the better of this and the walls'
  (`actionCover`); a swallowed creature's Total Cover means it can't be targeted directly.
- **Gaseous** (2026-10-23, an effect status, not a condition): Gaseous Form's misty cloud and Wind Walk's cloud form
  (dnd5e's "transformed" on such an effect). Its creature can't attack or cast spells (`WILDPATH.REFUSAL.Gaseous`).
  shortcut: Wind Walk's "only Dash or a Magic action" is not enforced beyond that, nor Gaseous Form's "only a Fly Speed".
- **Suffocating** (2026-10-23, an effect status): dnd5e's "suffocation" (a Gelatinous Cube's Engulf, a Darkmantle's
  Crush). It holds its breath for 1 + its Constitution modifier minutes, 3 turns at least, counted at the end of its turns
  (`flags.wildpath.breathLeft`); then each turn's end gives it a level of Exhaustion, and when the effect ends those
  levels go (`suffocate`, `breatheAgain`). Live (14.369): QA Fighter held one turn, reached Exhaustion 2, and was back to
  0 once it could breathe. shortcut: its breath is counted in its turns, not in time out of combat.
  Modifiers (2026-12-29): `breath` adds minutes, `breath.multiplier` multiplies them and `breath.minimum` sets the least
  ("holds its breath for 15 minutes": 15), read as it starts to suffocate (`breathTurns`).

  **In a 2014 world (2026-12-27)** `breathLeft` counts on below 0 for max(1, Constitution modifier) turns; as the last of
  them ends the dying adapter's `dropToZero` takes the creature to 0 Hit Points, whatever its resistances and Temporary Hit
  Points, under its own dying rule (Relentless Endurance may keep it up; it drops again as its next turn ends). Its effect then gets the rule `out-of-breath`,
  a `ResourceCap` of 0 on `healing` and `stabilizing`, until it can breathe. The text says "at the start of its next turn"; a turn's
  end gives it the same number of turns.

  **What stops it (2026-12-25).** `ConditionImmunity {conditions: ["suffocating"]}` is a creature that needs no air;
  `{conditions: ["drowning"]}` one that breathes water: it does not suffocate while its Token stands in `environment.water`
  or under an effect that also has the status `drowning`, and still does in smoke. Either way it gets back the breath and
  the Exhaustion that suffocating cost it (in 2014, it can be healed and stabilized again). This happens as an effect or Item
  comes to or changes on the creature (`onBreathChanged`, active GM), else as its next turn ends (it walks into water it breathes, an aura). Each effect is judged alone: another it can't breathe through still counts. Limit: water alone starts nothing, only an effect with slug `suffocating` does.

Another damage type is one more entry. Poisoned is now the 2024 condition only: disadvantage on attack
rolls and ability checks, and no damage.

```js
{type: "RollMode", predicate: {equals: {path: "attack.adjacent", value: true}},
  data: {domains: ["attacked"], mode: "advantage"}}
```

**Damage grants.** `GrantResistance` and `GrantImmunity` on a creature's active features, gear and
enabled effects form its damage profile (`WildPathActor#getDamageProfile`, through the pure
`damageProfileFromRuleElements`). The Action runtime passes each target's profile into damage
resolution as `durability.adjustmentProfiles`, and so do reaction children. An Action Item's own
RuleElements never count: they describe that Action.

`GrantVulnerability` adds a vulnerability to the same profile: the damage resolver doubles that damage.

Resistance and Vulnerability apply over each damage type's total within a hit (Q20). `GrantResistance` with
`wholeHit: true` (the converter's Uncanny Dodge: no types, halving the attack) applies over the hit's total across
types instead (Q94 (b) default), before the creature's Resistances and beside them: both halve. One with no types and no mark (Petrified's) is Resistance to each type.

**Condition immunity (2026-10-14).** `ConditionImmunity {conditions: ["charmed", "poisoned"]}` on a creature's
active features, gear and enabled effects lists the conditions it ignores (`WildPathActor#getConditionImmunities`).
When an Action or trigger commits a condition to it, the commit does nothing and reports `immune: true`; removing
a condition still works. Toggling a status by hand from the Token HUD is the GM's call and is not refused.
Petrified gives immunity to Poisoned this way.

**Immune only to some givers (2026-11-29, gap-analysis fw-area-wards).** `ConditionImmunity {conditions, from}` (additive,
optional): `from` is a predicate judged on the condition's giver as `actor`, with the facts a targeting `eligible` judges a
creature by (`{oneOf: {path: "actor.system.details.type", values: ["fiend", "undead"]}}`). Such an immunity holds only
against a condition that giver gave: `getConditionImmunities(giver)` adds it when `giver` (an Actor, or a function giving
one when first needed) matches, and without a giver lists only the unconditional ones. Its readers pass the giver: the
condition commit (the plan's `sourceRef`, else its `originRef`, through `effectGiverActor`) refuses such a condition as
`immune`, a condition effect already on the creature is suppressed while the immunity holds (`isSuppressed`, its own
`sourceRef`), and the chat card judges its Immune float and its listed conditions on the acting creature. A condition
whose giver cannot be found is never covered. With `suppressOnly: true` (a boolean, only beside `from`) such a condition
is still given and only suppressed while the immunity holds: the commit, the card and Polymorph's shape-shift check ask
with `{giving: true}`, which leaves it out, while `isSuppressed` does not. Hallow's "isn't Charmed or Frightened by them
while in the area" is `suppressOnly`, so a Vampire's charm from outside takes hold once its creature leaves; Magic
Circle's and Protection from Evil and Good's "can't gain ... from" refuse it. Uses: Hallow's and Magic Circle's held
ward (areas.md, "What the converter reads"), Protection from Evil and Good's Protected (`EFFECTS_BY_NAME`), a homebrew amulet against fey charms (`{conditions: ["charmed"], from: {oneOf: {path:
"actor.system.details.type", values: ["fey"]}}}`), a ward against one named creature's fear (a predicate on its
`actor.id`). shortcut: the chat card's view of a condition a lasting area's trigger gives judges the area's caster.

**Reveal (2026-10-14).** `Reveal {details: ["defenses"]}` on an effect shows its bearer's AC and save bonuses,
as the odds of attacks and saves against it, to the creature that applied the effect. This holds whatever the
table's `playersSeeOdds` house rule says ([ui-ux-layer.md](ui-ux-layer.md)).

**What a creature knows of another: `damage` and `toBearer` (2026-12-06, gap cluster p-reveal-defenses).** `details` may
also name `damage`: the bearer's damage Immunities, Resistances and Vulnerabilities and its condition Immunities, which
the action bar lists on the tooltip of each Action that deals damage or applies a condition, for the targets it knows (`foundryKnownDefenses`, ui-ux-layer.md);
validation refuses any other detail. `toBearer: true` (additive) turns the rule round: on any of a creature's Items or
effects it is what that creature knows of each other creature its predicate holds for (`Actor#knownDetailsOf`,
`knownDetailsFromRuleElements`), the predicate seeing the other creature as `related.target` and the statuses it bears from
the bearer as `reveal.fromBearer.<status>`. `revealedTo(target, viewer, detail)` reads both directions; a plain Reveal on
the viewer's own effect still reveals the viewer, never what it knows. Uses: Know Your Enemy's Bonus Action, an effect on
its target with `Reveal {details: ["damage"]}` and no duration (what was learned stays known); Hunter's Lore,
`Reveal {details: ["damage"], toBearer: true}` with `{equals: {path: "reveal.fromBearer.hunters-mark", value: true}}`, so
another ranger's mark does not count; a homebrew seer's "you know the defenses of every Frightened creature"
(`toBearer` with `{related: {creature: "target", predicate: {hasCondition: "frightened"}}}`). The converter's
`knowsDefenses` reads "know(s) whether that creature has any Immunities, Resistances, or Vulnerabilities": on a passive
feature naming "while a creature is marked by your <effect>" the toBearer rule on that effect's slug; on an activated
utility with a range in feet (not its "no action required" restoring one) single targeting and the revealing effect.
shortcut: a damage entry's tags (a qualifier such as nonmagical) are not listed, as no converted creature has one.

**Granted pools, for monsters (2026-10-14, G4).** A `GrantResource` may also say:
- `current: 0`: the pool starts empty (Multiattack's attacks);
- `emptiesAtTurnStart: true`: the pool empties at the start of each of the creature's turns;
- `atTurnStart: <number or ValueExpression>` (2026-12-27): the pool is set to that, from 0 to its maximum, at the start of
  each of the creature's turns (a Hydra's extra Reactions: its heads less one);
- `atEveryTurn: <number or ValueExpression>` (2026-12-27): the same as anyone's turn starts in a combat the creature is
  in, after the refill of the creature whose turn it is (a Marilith's Reaction on every turn: one less the Reactions it
  has left, so it never has two);
- `recharge: 5`: at the start of the creature's turn, a spent pool comes back on a d6 of 5 or more. The roll is
  whispered to the GM ("Recharge 5–6: Acid Breath is ready again").
- `pays: ["action"]` and `actions: <predicate over actionTags>` (2026-11-07): the pool also pays those
  capabilities, only for the Actions the predicate allows, after the creature's other pools and ahead of its own
  Action, refilling no pool its Action could pay from instead (a limited extra Action: Haste's; action-economy.md,
  "Limited extra Actions"). Both are transient on the prepared
  pool, never stored.

An Action Item's own `GrantResource` now counts too, though its other rules still only describe that Action. It is
the pool of uses that Action spends: Fire Breath, Second Wind, "3/Day". Before this, those pools were never
created, so the Actions could not be paid for.

**Resource grants.** `GrantResource` gives a creature a pool to spend and recover, such as Ki equal to a
class level. The grant backs a stored pool of the same id in `system.pools`, so payments, rests and the
sheet treat it like any other pool:

- **Maximum.** Each preparation adds the grant's maximum (a ValueExpression, so it can scale by level) to
  the pool's own base, bonus and modifiers.
- **Creation.** When a granting Item or effect arrives, the user who added it stores the pool, full, with
  the grant's recovery cadence. An Actor created with granting Items, such as an import, has the pool at
  once.
- **Removal.** The pool stays when its grant goes. With nothing granting it, its maximum falls back to its
  own base (0), and adding the grant back restores it.
- **Partial refills (2026-10-15, G7).** `regain: {shortRest?, longRest?}` gives back an amount (a number or
  ValueExpression) on that rest, up to the maximum; `recovery` still refills it whole. A long rest also gives what
  a short rest does. Second Wind is `{recovery: "longRest", regain: {shortRest: 1}}`, a Wand of Fireballs
  `{recovery: "none", regain: {longRest: 1d6 + 1}}`. Dice are rolled when the rest is taken and whispered to the GM
  ("Wand of Fireballs regains 5").
- **Rolled starts (2026-11-21, Q18.5).** `current` may be a ValueExpression with dice (`1d10`, `1d6 + 3`): the pool's
  start, rolled once when the pool is first stored, at most its maximum, and kept until spent. The grant's contribution
  carries it as `roll` (its `current` 0); a start whose only unknowns are its dice is valid, any other broken start still
  refuses the grant. `WildPathActor#rolledPoolsMissing`, in `syncItemRecords`, rolls each missing one by the dice policy
  (`rollAmount`: physical dice are typed) for the user who made the change, whispers the roll to the GM ("Helm of
  Brilliance (Diamonds) starts with 7") and stores it; one closed unrolled stores nothing and is asked again at the next
  sync. It reads the grants on every Item the creature holds, worn and attuned or not, so a magic item's count is rolled
  when it lands on the creature (owner question Q92 (c) default), and the active grants (an effect's). An Actor created
  holding one (an import, or an effect's grant) rolls it from `_onCreate`, as `_preCreate` stores only the other granted
  pools. The prompts are answered outside the record-sync queue (`storeRolledPools`), so a spend or a turn's refill on the
  creature never waits on one: the rolls queue among themselves (a sync begun meanwhile does not ask again) and only their
  write joins the record-sync queue, skipping a pool stored or no longer granted by then. Uses: a Helm of Brilliance's gems
  (four pools of 1d10 to 4d10), a Necklace of Fireballs' 1d6 + 3 beads, a Bag of Beans' 3d4 beans, a Deck of Illusions'
  34 cards less 1d20 - 1, Dust of Dryness's pinches and the glue's, solvent's and pigments' counts (the converter reads
  dnd5e's "starting count" activity: a passive use it has once that gives back dice of its uses, which start spent, or a
  utility use doing nothing else that spends dice of uses starting full and never regained, its maximum less those dice,
  or the text's count where that misses its range), and a homebrew item's charges found at random. An
  Item handed to another creature brings its count, so it is not rolled again (inventory.md, "Handing gear over").
  shortcut: a pool is the creature's, not the Item's, so an Item deleted and added again is rolled again; upgrade by
  storing the count on the Item when Items carry their pools.

```js
{type: "GrantResource", data: {resourceId: "ki", label: "Ki", recovery: "shortRest",
  maximum: {type: "class-level", class: "monk"}}}
```

Live (14.369): in Quench, a granted pool was spent and recovered on a short rest, dropped to 0 when its
Item was deactivated, and was present at once on an imported Actor. Player1 adding a Ki feature to their
own creature stored Ki 3/3 from their own client.

**Falls (2026-12-29).** Two statistics of a falling creature, each a `Modifier` whose predicate sees `fall.feet` and
`fall.landedOn` (whom it lands on; not for a glide, asked before it lands), and no tags:
- `fall.ignored`: feet that do not count toward its damage (`{domains: ["fall.ignored"], value: 30}`). To take none at all, `GrantImmunity {from: ["fall"]}`.
- `fall.glide`: feet it may go aside for each foot it falls (areas.md, "Falling").

**Movement grants.** `GrantMovement` gives a Speed for a mode (`{mode: "fly", distance: 60}`), prepared into
`system.speeds`; movement in that mode uses it (movement-paths.md, "Movement modes (2024)"). `hover: true` on a fly
Speed keeps the creature up when it is knocked Prone, and `safeDescent: true` lands it unhurt when the effect giving that
Speed ends (Wind Walk, Winged Boots) (areas.md, "Falling"). `aloft: 20` (2026-12-29; a fly Speed only, 0 feet for a creature
that can't steer) on an effect's rule lifts its creature that many feet above its Level's floor as the effect comes, and holds it
there as `hover` does; as it ends the creature falls, unhurt with `safeDescent`. A walking grant faster than the creature's
walking Speed (Boots of Striding and Springing: `{mode: "walk", distance: 30}`) becomes `resources.movement.max`, so the
movement left, the sheet and the token ruler read it too. `extend: true` (2026-12-29; not for walking) gives the Speed where
its creature has none in that mode, and otherwise adds its feet to it, before Modifiers and factors. To only raise a Speed
the creature has, use a Modifier on `speed.<mode>`: it gives nothing to a creature without that Speed.

**Custom resources and Legendary Actions (2024).** Both are `GrantResource` pools:
- Spirit Points, maximum 2 × proficiency bonus, recovered on a long rest:
  `{type: "GrantResource", data: {resourceId: "spirit-points", label: "Spirit Points", maximum: {type: "multiply",
  terms: [2, {type: "proficiency-bonus"}]}, recovery: "longRest"}}`.
- A monster's Legendary Actions: `{resourceId: "legendary-action", maximum: 3, recovery: "turn"}`, which refills at
  the start of the monster's own turn. Its legendary Actions cost `{capability: "legendary-action", amount: 1}`; a
  pool pays for its own id. Nothing yet enforces "only right after another creature's turn"; the GM decides.
- A creature's 2014 Lair Action: `{resourceId: "lair-action", maximum: 1, recovery: "none", refillsAtInitiative: 100}`
  (2026-10-21). By the maintainer's choice it comes back at the top of the round (count 100, before anyone):
  `WildPathCombat` refills every combatant's such pool on the round's first turn, once a round
  (`flags.wildpath.lairRound`), and whispers the GM who may take one.
- A long rest also restores what a short rest does.

Future resolvers should request the relevant RuleElement bundle
and interpret it inside their own domain boundary instead of adding item-, spell-, class-, or
condition-name branches.

## ExtraDamage (2026-10-14)

`{type: "ExtraDamage", data: {domains, expression, damageType, once?: "turn", replacesBase?: true}}` adds a damage
component to an Action's own damage in the damage domains (`damage`, `damage.melee`, `damage.weapon`, ...). With
`replacesBase` (2026-10-21) it is rolled in place of the weapon's own die instead, when larger at the creature's level
(2024 Martial Arts: the Martial Arts die with a Monk weapon). A weapon attack's rules also see its kind
(`category:simple`, `category:martial`, `base:longbow` by its base weapon, `melee-weapon` for a Melee weapon even when thrown) and properties (`finesse`,
`light`): Martial Arts' Monk weapon is `{all: [{any: [{tagsAll: ["melee"]}, {tagsAll: ["melee-weapon"]}]}, {any:
[{tagsAll: ["category:simple"]}, {tagsAll: ["category:martial", "light"]}]}]}`,
with Dexterity in place of Strength (a Modifier adding the difference when better). Its predicates see
the attack type, the Action's tags, the attack's ability, the weapon's properties (`finesse`) and the creature's
conditions. They also see the attack against its first target: `attack.rollMode`, `attack.allyNearTarget` and (2026-11-29)
`attack.distance`, the feet between the attacker's and the target's footprints, as `attack.adjacent` is measured (absent
without a measure, and on a save's or other non-attack damage). `attack.undeceived` (2026-12-28) says an illusion around the
target doesn't fool the attacker (`piercesIllusion`: Blinded, or Blindsight or Truesight reaching that far): Blur's
Disadvantage has `{not: {equals: {path: "attack.undeceived", value: true}}}`. With no `damageType`, it deals the Action's own (2026-10-14).

**Its attacker's pick of types: `damageTypes` (2026-11-29, gap-analysis p-own-emanation).** `damageTypes: [...]` (two or
more; additive, an empty list refused) is "This damage is Acid, Cold, Fire, or Lightning (your choice when you make the
attack)": the component starts as the first and carries the list (`metadata.damageTypeOptions`), and the damage
adjustment (`withChosenDamageTypes`, damage-adjustment-resolver.mjs) gives each creature hit the option that deals it the
most after its Immunity, Resistance, Vulnerability and absorption, the first listed on a tie. One type is `damageType`.
- shortcut: the pick is made for the attacker, never asked (a reason to deal less, such as fire to light something, is
  the GM's); upgrade with an attack-time prompt. The roll line shows the first type; the damage applied and its
  events (`damage.applied`, `damage.reduced`: the durability resolver picks before it keeps their result) the picked one.
- Uses: Conjure Minor Elementals (an area's `sourceRules`, areas.md); a homebrew chromatic blade; an elemental weapon
  whose wielder picks its element on each hit.

Sneak Attack (G5) is `{domains: ["damage.weapon"], expression: <dice by Rogue level>, once: "turn"}` with the
predicate "`finesse` or `ranged`, and `attack.rollMode` is advantage, or `attack.allyNearTarget` without
disadvantage".

"When you hit with a melee attack, +1d6 fire, once per turn" is
`{domains: ["damage.melee"], expression: {type: "dice", number: 1, faces: 6}, damageType: "fire", once: "turn"}`.

- **Same Action, same card.** It is one more component of the Action's damage, so it is its own roll, a critical
  doubles it, and resistance applies to its own damage type. A separate follow-up Action would count as a second
  damage instance (a second Concentration save, more death-save failures), which 2024 does not do.
- **Once per turn.** A hit that dealt damage records the turn in `flags.wildpath.onceUsed.<owner>-<rule>`, on the
  attacker and in the same transaction (a `sourceUpdate` plan). A miss uses nothing. Each turn counts, not only the
  attacker's own, so it can apply again on another creature's turn (an opportunity attack). Outside combat there
  is no limit.
- An attack on several targets reads the attacker's own rules for each of them (its distance, an ally beside it). One
  holding alike on all is one part, as on a single target; one holding on some is a part meant for those
  (`metadata.targetRefs`, as a target's own mark is). A `once: "turn"` one is dealt to one creature and spent once: the
  damage stage keeps it for the first hit it could count on (`withExtrasOnTheirHits`), and a part that rides no hit is
  not rolled.
- `actor.getExtraDamage(domains, {item, tags})` collects these rules, including the acting Action's own.
  `actionCombatStatistics` adds them for the runtime and for reaction Actions.
- **An effect's, from its giver (2026-11-01).** On an effect, `data.metadata.fromSource: true` works its expression's
  tables and counts out with the creature that gave the effect (its `sourceRef`), as an added die is (`metadata.addDie`): Inspiring
  Help's 1d6, 2d6 from its sidekick's expert level 20. Without that creature it is its holder's, as any other. Each
  component of an effect's rule names its effect (`metadata.effectId`), so a die from that effect added to the attack
  roll (which spends the effect) drops its damage from that attack: Inspiring Help goes on the roll or on the hit,
  never both (`withoutSpentEffect`, action-pipeline-resolver.mjs).
  The giver is read through `sourceRefDocument` (effect-sources.mjs), as are an effect reaction's giver
  (`giverItem`, a save DC `fromSource`) and the sheet's "from" name: a WildPath creature ref (`actor:<id>`,
  `token:<id>`, `token:<scene>.<id>`, an unlinked Token's own Actor) or a Foundry uuid (2026-11-14; before, only a
  uuid was read, so a die given from a Token fell back to its holder and was dropped).

**Less damage: a penalty in dice (2026-10-31).** With `subtract: true` the dice are taken off instead (2024 Reduce's
"1d4 less damage", Ray of Enfeeblement's "subtracts 1d8 from all its damage rolls"). `minimum` is the least damage
it leaves: Reduce's text says 1; unset is 0.
- It is rolled as its own component, like any extra damage, so digital and physical dice work the same. It is not
  the attack's damage dice: a critical hit doesn't double it, and Empowered Spell doesn't reroll it.
- Once every component is rolled, its total comes off the others in order (the damage roll stage,
  `lessPenaltyDamage`), down to the largest `minimum` among the penalties. The penalty component is then 0 and keeps
  its roll as `metadata.subtracted`.
- The converter maps dnd5e's `subtract` change of dice, or an `add` of `-1d4`, on `rolls.damage.<kind>.bonus` and
  `bonuses.<kind>.damage`. The same penalty on all four kinds of attack becomes one rule on `damage`: every damage
  roll. It sets `minimum: 1` when the item's text says the damage can't go below 1.
- The rule rows show it as the extra damage row's **Less damage** switch, with **At least** for `minimum`.

**Only on a high d20: `natural` (2026-11-16).** `natural: N` (a whole number from 1 to 20) makes extra damage count only
against a creature whose attack's kept d20 shows N or higher: Mace of Smiting's, Wave's and Axe of the Dwarvish Lords'
"roll a 20 on the d20 ... an extra 7 Bludgeoning damage", Sword of Life Stealing's and Sword of Sharpness's on their
weapon, Boon of Irresistible Offense's Overwhelming Strike. Whether the hit is a Critical Hit does not matter: a Champion's
19 gives nothing at `natural: 20`, and a 20 Guardian Emblem made a normal hit still does (owner question Q84; homebrew
writes 19 for "a 19 or 20").
- It is a gate on the same component (`metadata.natural`, copied by `actionCombatStatistics`), so it combines with
  `predicate`, `once` and an effect's `{{host}}`. The damage resolver (`gateShown`, in
  `componentsForTargetFromDamage`) keeps it per target: only on the creature whose own hit (its instance's, for a
  repeatable attack) showed the number. With no attack (a save's damage) it never counts.
- `attack.hit` carries its `extra:<rule id>` tag only when a hit showed the number, and its `once: "turn"` use is spent
  only then. The tag is the whole event's: on an attack of several targets, a rider keyed on it answers every creature
  hit, not only the one whose d20 showed the number. Both judge the hits it rode (`hitsRidden`): a once-a-turn
  extra rides only the first hit it could count on, so a later ray's 20 deals, spends and tags nothing.
- A hit rider with no extra damage reads the d20 itself on `attack.hit`: `event.data.attackResults.0.roll.die` is the
  first result's kept d20 (`{atLeast: {path: "event.data.attackResults.0.roll.die", value: 20}}`: Vorpal Sword, Nine
  Lives Stealer; reactions.md, "Attack facts on every attack event"). It is the first result's, not each ray's.
- Its amount is rolled with the attack's damage; a dice amount on a lower d20 is rolled and then left out. A physical
  roll needs its natural die entered, as a Critical Hit does.
- The rule rows show it as the extra damage row's **Only on a d20 of at least**.

**Gated on the roll mode: `metadata.rollModes` (2026-11-28).** Extra damage whose predicate reads `attack.rollMode`
(Sneak Attack's Advantage, or its ally beside the target without Disadvantage) is worked out again once the attack's
mode is final, as a roll-mode cancel or a rider (Warding Flare's added Disadvantage, Brutal Strike's forgone Advantage)
can change it before the d20.
- `actionCombatStatistics` reads each rule under every roll mode (its current one first). One that holds under only
  some is kept with them as `metadata.rollModes`; one holding under all, or a predicate that never reads the mode, gets
  no key and is unchanged. Nothing is written by hand: any `ExtraDamage` predicate on `attack.rollMode` gets it.
- `gateShown` (action-resolver.mjs) counts it only on a hit rolled with one of those modes, per target as for
  `natural`, and the `extra:<rule id>` tag and its `once: "turn"` use follow it. The damage roll stage drops it first
  when no hit was rolled with one (`withoutUnshownModeExtras`), so its dice are not rolled for nothing.
- A hit's mode is its roll request's: a roller's answer cannot set its own (`normalizeRollResult`). A reroll (Heroic
  Inspiration) is requested with the attack's own mode, a cancel being for that one d20 only (Q72), so the gate follows it.
- Limit: a die rolled in place of the weapon's (`replacesBase`) is still settled from the mode before the d20.

**On its target: a mark (2026-10-19).** A rule in the `attacked` domain adds damage to attacks against its bearer.
- An attack on one target collects the target's own `attacked` and `attacked.<type>` extra damage
  (`actionCombatStatistics` with `target`), as reactions' attacks do.
- Its predicates see `attack.fromAttacker`: the statuses of the effects the target bears from this attacker. So
  Hunter's Mark is an effect with slug `hunters-mark` whose rule is
  `{domains: ["attacked"], expression: 1d6, damageType: "force"}` with predicate
  `{equals: {path: "attack.fromAttacker.hunters-mark", value: true}}`. Only its own caster's attacks see it.
- With marks of two casters on one creature, each mark's rule reads its own status there as "this effect is the
  attacker's" (`getExtraDamage` with `attacker`), so each caster adds only their own die (2026-12-27). Both spells' marks
  have `replacesEarlier`, so the second caster's cast lands beside the first's instead of taking it over (2026-12-28).
- A save or a damage-only Action does not count: it is attack rolls only.
- An attack on several targets (Eldritch Blast's beams) collects each target's own, read with what the attack sees of that
  target (`targets[].context`), as a component for it alone (`metadata.targetRefs`). A beam rolls only its own target's
  (`onlyForHit`), whichever was picked first (2026-12-28).

Live (two browsers, 14.369, 2026-10-19):
- Player1's QA Caster cast the SRD Hunter's Mark on the Bandit Captain.
- Their Dagger then hit for 2 (1d4) plus 4 (1d6 Force).
- QA Fighter's Longsword hit the same Captain for 7 (1d8 + 3), with no extra.

Live (two browsers, 14.369): Player1's rogue's dagger with a once-per-turn "+1d6 fire" feature rolled "1d4" and
"1d6" on its first hit, only "1d4" on its second hit that turn, and "2d4" and "2d6" on a critical in its next
turn.

**On its bearer's attacks: against its source, or anyone else (2026-11-07).** A rule on an effect's attacker side sees
`attack.fromTarget`: the statuses of the effects the attacker bears whose source (`sourceRef`, else `originRef` or
`origin`) is the attack's target, its Actor, one of its Tokens or one of its Items (`conditionsFrom`; the `originRef` also
once the Token its `sourceRef` names is gone, `effectsFrom`). A custom effect's
status is its `slug`, so an effect can name itself. Two forms, as data a homebrewer writes on any effect:
- **Against you**: predicate `{equals: {path: "attack.fromTarget.<slug>", value: true}}`. Bestow Curse's Curse Attacks
  (`cursed-attacks`) gives Disadvantage on its bearer's attacks against the caster.
- **Against anyone but you**: `{not: {equals: {path: "attack.fromTarget.<slug>", value: true}}}`. Grappled
  (`attack.fromTarget.grappled`) does this. So does the converter's reading of "Disadvantage on attack rolls against
  creatures (or targets) other than you" (`effectTextRules`: Compelled Duel's Compelled, Goading Attack's Goaded,
  Thunder Gauntlets): the effect's slug from its name, the RollMode
  `{id: "others-disadvantage", domains: ["attack"], mode: "disadvantage"}`, and, when that sentence says "until the
  start/end of your next turn", a one-round `sourceTurnStart`/`sourceTurnEnd` duration.
- shortcut: a custom effect stays one effect (Q93 (d)), so two copies from different sources (two clerics' Compelled
  Duels) share it, and attacking either source lifts both; a condition is one instance per source (Q19), so Grappled
  by two creatures spares attacks on either grappler.
- An aura's granted rules cannot name their bearer this way (Power of the Wilds' Lion); they read it as `related` creature `bearer`. The
  converter also leaves "other than you or another ..." (Lion's) unread, since one slug cannot spare the others, and
  drops the sentence from an item's by-hand text notes only when one of its effects takes the rule.

## Aura (2026-10-14)

`{type: "Aura", data: {radius, affects: "allies" | "enemies" | "all", eligible?, bearerOnly?, ruleElements: [...]}}` grants its nested
rules to the creatures within `radius` feet of its bearer.
- **Who it covers.** Allies are the same Token disposition and enemies the opposite. `allies` and `all` include
  the bearer (2024 "you and friendly creatures"); `enemies` does not.
- **Its bearer always (2026-12-27).** An aura for "allies" or "all" reaches its bearer whatever the bearer's disposition, and
  a bearer with no Token too (played without a map). `bearerOnly` still needs a Token, as another creature must be near.
- **On one Scene (2026-12-30).** A creature with Tokens on several Scenes bears and feels auras only on the Scene it is on: where it
  fights in a started combat, else the active one, else its first (`isWhereItIs`, as a place's rules). A Token made or
  removed, or a fight it joins or leaves, may move it, so those beside it on each of its Scenes are prepared again (`followPlaceRules`).
- **Its bearer alone (2026-10-31).** With `bearerOnly: true` its rules are its bearer's alone, and only while another
  creature it `affects` stands within `radius` (Steadfast: `{radius: 30, affects: "allies", bearerOnly: true}` with a
  `ConditionImmunity` to Frightened). With `affects: "enemies"` it reads "while an enemy is near". shortcut: sight is
  not checked.
- **Only some of them (2026-12-29).** `eligible` is a predicate judged on each creature in it, its bearer included, as an
  Action's `targeting.eligible` is, with the bearer as its source (`ineligibleTarget`): `{hasCondition: "prone"}`, `{equals:
  {path: "bondedToSource", value: true}}` (tied to the bearer by a bond, "Related creatures"), `controlledBySource`,
  `summonedBySource`, `fromSource.<condition>` (one the bearer gave it), `isSource` (the bearer itself). With `bearerOnly` it
  is judged on the other creature: "while your companion is within 30 feet" is `{radius: 30, bearerOnly: true, eligible:
  {equals: {path: "controlledBySource", value: true}}}`. The aura row offers the usual ones as "Only".
- **Speeds, limits and Triggers (2026-12-29).** A Modifier on a Speed (`speed*`, `resources.movement.max*`, `movement*`), a
  GrantMovement, a ResourceCap and a Trigger with an Action of its own stand on the creatures in it, as a place's rules do
  (areas.md, "Rules of a place"): `standingAuraRule` tells them, `Actor#standingAuraOwners` gives them to every rule reader and
  the Trigger adapters (`summonedOwners`), and `refreshPlaceRules` prepares a creature again on each client as an aura comes to
  it, leaves it or changes. A creature being prepared takes them as last looked, since no Token may be asked for its creature
  then; where each stands is where it was moved to, not what its animation shows. A Trigger that ends an effect or counts an
  interval has nothing of the creature's own to do it on and is a rule issue, as is `aloft`. shortcut: an `eligible` that
  asks for light or terrain is looked at again on the next move or change nearby, not as the light changes.
- **Its bearer to read (2026-12-29).** A granted rule reads the aura's bearer as `related` creature `bearer`. A number of the
  bearer's (`{type: "related", creature: "bearer", value}`) is written in as the aura is read, so a Trigger's Action has it
  too, and `actsFor: "bearer"` runs a Trigger's Action as the bearer. Each bearer's copy of such an aura counts.
- **One copy of the same aura (2026-10-31).** A creature benefits from only one copy of the same aura at a time
  (2024 Aura of Protection; generally, the same feature's effects don't combine); different auras still stack.
  Copies share their aura id and the name of the feature giving it (rule ids alone repeat across homebrew features),
  whoever bears them, and one bearer's two Tokens count as two copies. `bestAuraCopies` (`module/helpers/rule-elements.mjs`),
  called by `ownersFor`, keeps the most potent copy: its numeric Modifiers add up to the largest size (the bigger
  penalty, for an enemy aura); on a tie, the lowest bearer Token id, so every client keeps the same one. shortcut: a
  Modifier with a dice value counts as 0; weigh dice by their average when an aura with one needs it. (2026-11-21) An
  aura whose rules read their bearer (`source.bearerTokenId`: Rage of the Wilds' Wolf, its bearer's allies) grants
  different creatures from each bearer, so each bearer's copy is kept: two Wolf barbarians beside one enemy each have the
  other's Advantage. shortcut: such copies' Modifiers add up where several predicates hold; upgrade by choosing the copy
  after predicates are evaluated.
- **Example.** "You and allies within 10 ft gain +1 AC" is `{radius: 10, affects: "allies", ruleElements:
  [{type: "Modifier", data: {domains: ["defense.ac"], value: 1}}]}`.
- **When it is read.** Who is inside is worked out whenever a statistic is read for a roll or a defense:
  `game.wildpath.auras.ownersFor(actor)` (`module/adapters/foundry-v14-auras.mts`) checks the Tokens on the Scene
  with the lasting-area coverage test. That covers attacks, AC (including a re-scored attack), saves, checks and
  damage. Nothing is written to the affected creatures, so the bonus is never stale and never shows on a Player's
  sheet.
- **Its bearer's numbers (2026-10-19).** Its `radius` may be a ValueExpression, and its nested Modifiers'
  `valueExpression`s are worked out with the bearer's data when its auras are read (`getAuras`), so Aura of Protection
  adds its paladin's Charisma modifier, not the ally's. A rule `predicate` on the Aura sees the bearer's conditions
  (`missingCondition: "incapacitated"`).
- **Condition immunity.** `getConditionImmunities` reads the auras around the creature too (Aura of Courage), except
  while that creature is being prepared (a Token being made would build its Actor again for each aura it checks).
- **Kept between changes (2026-10-21).** A creature's immunities, its auras and the aura owners around it are kept
  until the rules tick moves (`invalidateRules` in `module/helpers/rules-version.mjs`): any Actor preparation, or a Token,
  Scene, combat, Combatant, setting or world-time change. So is what its owners contribute, for the `Forbid` check the
  action bar makes for every Action on each draw (`actionRules`, 2026-12-27); the check itself is made anew. The Token ruler keeps a drag's hostile observers the same way
  (`rulesVersion`). The Quench probe in `wildpath.conditions` times one round of rule reads on 20 Tokens: under 100 ms
  after a change, under 10 ms between changes.
- **Suppression (2026-10-20).** A condition its creature is immune to has no effect while that lasts:
  `WildPathActiveEffect#isSuppressed` is true for it, so its rules stop counting. 2024 Aura of Courage: "If a
  Frightened ally enters the aura, that condition has no effect on that ally while there."
  - A per-creature guard stops the recursion (immunities read the effects, whose suppression asks for immunities).
  - Live (14.369): a Frightened QA Ally beside QA Fighter's Courage aura had no Disadvantage; with QA Fighter 30 ft away,
    it had Disadvantage again.
- **Limits.**
  - Data preparation leaves auras out but for the Speeds and limits above, so an aura does not change health maxima or pools.
  - Modifiers and (2026-10-22) RollModes reach those inside: `getRollModes` reads the auras around its creature (2024
    Aura of Authority: "the warlord and its allies have Advantage on attack rolls and saving throws"; the converter's
    `rollModeAura` reads that text, and `alliesWithin` a Weapon of Warning's "you and allies within 30 feet of you"). Since 2026-12-25 `getDamageProfile` and `getExtraDamage` read them too: an aura
    passes on Modifier (of `resources.*` only Speed), RollMode, ConditionImmunity, GrantResistance, GrantImmunity,
    GrantVulnerability, ExtraDamage, GrantMovement, ResourceCap and Trigger (`AURA_KINDS`; all but an ExtraDamage's dice is worked out for its bearer). Any other nested type is a
    rule issue ("An aura does not pass this rule on"), and the aura row offers only these.
  - Of two copies of one aura the larger is kept, an ExtraDamage counted by its average.
  - Validation requires a radius, a known `affects`, and nested rules the engine knows.

Live (GM browser, 14.369, physical dice): a paladin's +1 AC aura gave an ally 10 ft away AC 15 (14 + 1). A goblin's
14 missed it there, and hit once the ally stood 20 ft away.

## ArmorClass (2026-10-15)

`{type: "ArmorClass", data: {value, armor?}}` is a way to work out its owner's Armor Class (2024). `value` is a number
or a ValueExpression: Chain Mail is `16`, a Breastplate `14 + min(Agility modifier, 2)`, Unarmored Defense
`10 + Agility + Fortitude modifiers`, Mage Armor `13 + Agility modifier`.
- **Which counts.** `armor: true` marks armor its owner wears. While it wears any, only those count; otherwise its
  unarmored ways do (Unarmored Defense, Mage Armor). The AC is the best that counts, plus `defense.ac` Modifiers (a
  Shield's +2, a Cloak of Protection's +1). `resolveActorDefense` reads them through `actor.getArmorClasses()`.
- **Against some attacks only.** A `defense.ac` Modifier's predicate sees the attack's tags (`resolveActorDefense`'s
  `tags`): an Arrow-Catching Shield's `{tagsAny: ["ranged"]}` is +2 against ranged attack rolls. The attack, its shown
  hit chance, a reaction's attack and an attack redirected to the creature read the same tags; the sheet's AC has none.
- **Unarmored.** Every creature also has the 2024 unarmored AC, 10 + its Agility modifier.
- **A typed AC wins** (maintainer, 2026-10-15). The AC typed on the sheet (`system.defenses.ac.value`) replaces the
  worked-out one; bonuses still add. Blank (null, the default for new creatures) means worked out. A converted
  creature's stat block AC is typed, so it keeps its own. Actors made before this store 10, which counts as typed
  until the field is cleared.
- Gear counts only while equipped (`system.active`); an effect (Mage Armor) while it lasts.
- **A floor (2026-10-21).** `minimum: true` makes `value` the lowest the AC can be, after its bonuses, typed or worked
  out (Barkskin: "an Armor Class of 17 if its AC is lower than that"). A floor is not a way to work it out.

Live (two browsers, 14.369): QA Caster (Agility 16) showed AC 13 unarmored. Player1 equipped the SRD Chain Mail and
Shield from the sheet: AC 18, and 10 feet less Speed (Might 10 under the armor's 13). Unequipping the Chain Mail gave
15. Player1's Mage Armor on themself made it 18, and with Agility 20 Mage Armor's 18 lost to the worn Chain Mail's
16 (AC 18 with the Shield).

## AbilityScore (2026-10-19)

`{type: "AbilityScore", data: {ability, mode, value, maximum?}}` changes one ability score while it applies. The
modes apply in this order (`abilityScoreAfter`):

| Mode | Meaning | Example |
| --- | --- | --- |
| `add` | `value` added, to at most `maximum` (20 by default); a score already above it stays; a negative value lowers it | Ioun Stone +2 to 20, a Tome +2 to 30, a Shadow's −1 |
| `upgrade` | at least `value` | Belt of Giant Strength 21, Headband of Intellect 19 |
| `downgrade` | at most `value` | Wish's stress, Strength 3 |
| `override` | set to `value` | Feeblemind |

- **Fatal at 0 (2026-12-30).** `fatal: true`: an Action that gives its creature an effect while the score it changes is 0 kills
  it (a Shadow's Draining Swipe: "The target dies if this reduces that score to 0"), after the Action, among its killed.
- **On the creature.** The actor's data applies them first in derived data, so hit points, saves, AC, attacks and
  every modifier read the new score.
- **Each pass from source.** Each preparation starts each score from its stored value (`ability.base`). A Wild
  Shape form then replaces it (`ability.formed`), and the rules apply to that, so a rule never applies twice.
- **On the sheet.** The field shows and edits `base`, and the effective score sits beside the name ("Might (21)").
  Saving the sheet never stores 21 as the creature's own score. This also fixes saving a transformed creature's
  sheet, which used to store its form's scores as its own. (Its AC and walking Speed fields still show the form's.)
- A rule row edits it ("An ability score": which ability, is at least / rises by / is at most / becomes, the score,
  and for a rise its maximum).

Live (two browsers, 14.369): QA Fighter (Might 16) wore and attuned the SRD Belt of Giant Strength (Hill). Might
became 21 and their Longsword's attack went from +6 to +8. On Player1's sheet the field still read 16 with "(21)"
beside it, and toggling the save proficiency saved 16. Quench checks the same on a real Actor, and that removing
the Item restores the scores.

## Forbid (2026-10-31)

`{type: "Forbid", data: {actions: <predicate>, reason?: <localization key>}}`: while it applies, its creature can't use
an Action that matches. The predicate sees the Action's tags (`actionTags`): its own, plus `attack` when it makes an
attack roll, its id (`id:common:dash`) and what it always costs (`cost:action`, `cost:bonus-action`: what every way to pay
it takes, leaving out a way paid from a pool the Action itself, or for a Forbid another of its creature's Actions, refills, so a
weapon attack of a creature with Extra Attack or Multiattack is still `cost:action`). One model replaces
the authority's separate refusals:

| What | Its rule | Where it comes from |
| --- | --- | --- |
| Spell Taxed (Resurrection) | `{tagsAny: ["spell"]}` | the effect, by name in the converter |
| Silenced | `{tagsAny: ["component:verbal"]}` | the `silenced` condition (config.mjs) |
| A held creature's barred spells (Gelatinous Cube's Engulf, Invisible Stalker's Vortex: "can't cast spells with a Verbal component") | `{tagsAny: ["component:verbal"]}`, the rule's `predicate: {hasCondition: <the hold's condition>}` | an effect beside the save's Grappled or Restrained row, same outcome and duration |
| Gaseous Form, Wind Walk's cloud | `{tagsAny: ["spell", "attack"]}` | the `gaseous` status |
| Command's Flee | `{all: [{tagsAny: ["cost:action", "cost:bonus-action"]}, {notTagsAny: ["id:common:dash", "id:common:disengage"]}]}` | the `commanded-flee` status |
| A transformed creature (Wild Shape, Polymorph) | `{tagsAny: ["spell"]}` | `actor.transformation` |
| Armor it isn't trained with (2024) | `{tagsAny: ["spell"]}` | the armor (not a Shield) |
| A Quickened spell this turn (2024) | `{tagsAny: ["spell:leveled"]}` | `flags.wildpath.quickenedTurn`, this combat turn |
| A second spell cast with an Action after 2024 Action Surge ("except the Magic action") | `{tagsAll: ["spell", "cost:action"]}`, the rule's `predicate: {equals: {path: "magicActionThisTurn", value: true}}` | the surge's effect, when its text says so (the converter's `exceptsMagicAction`) |
| Mythic actions before the mythic phase | `{tagsAny: ["mythic"]}` | no `flags.wildpath.mythicPhase` (a `Phase` rule sets it) |

- A Forbid's own `predicate` also sees `magicActionThisTurn` (`requiresContext`: a spell cast with the Action this combat turn).
  shortcut: a magic item's Magic action is not recorded.
- The authority tests an Action with the tags and costs its chosen options give it (a Subtle cast's components; since 2026-12-27 a
  spell Quickened to a Bonus Action is `cost:bonus-action`). The action bar keeps an Action such an option would free.
- A held creature's bar (2026-12-06) is plain data: a Forbid whose own `predicate` names the hold's condition, so it
  bars only while its creature has that condition (an escape lifts it); any component tag works (`component:somatic`,
  `component:material`). The converter writes it (barredComponentsOf) from a save's "can't cast spells with a ...
  component"; a save with no Grappled or Restrained row to carry it keeps a by-hand note. shortcut: any copy of that condition keeps
  the bar, as the no-healing cap's. The authority applies the effect with the save and refuses the cast (`forbiddingRule`).
- The last six are state, not stored data: `grantOwners` (actor.mjs) adds their rules while the state holds, as it
  does for untrained armor's Disadvantage; a status's are in `STATUS_FORBIDS`. Existing worlds need no migration.
- `actionTags` adds `spell:leveled` to a spell of level 1 or higher (`metadata.spellLevel`), `attack:<type>` beside
  `attack` (`attack:ranged`: a Tarrasque's Reflective Carapace is Unaffected by spells with a ranged attack roll), its
  statistic `attack:weapon` or `attack:spell` (2026-11-21: Fast Hands leaves a magic weapon's attack out), `check` to an
  Action making an ability check (2026-11-21: Fast Hands leaves an escape check out), and `teleport` to an Action with a `teleport` (Dimensional Shackles' Forbid).
- **Cast level (wave E, cast-tag).** A Forbid's or an Unaffected's `actions` predicate (and a lasting area's
  `bars.attacks` and `bars.unaffected`, areas.md) is evaluated over `actionFacts(definition, castLevel)`: the `tags`
  above plus `castLevel`, the level a spell is cast at (its slot's, which the runtime works out from the cast's choices),
  else its own `metadata.spellLevel` (0 for a cantrip), and null for an Action that is no spell. So `{atMost: {path:
  "castLevel", value: 6}}` holds for a spell of level 6 or lower: a Rakshasa's Limited Magic Immunity as an Unaffected, a
  homebrew ward. A caller that knows no cast level gets the spell's own level: a Forbid (checked before the slot is
  chosen), an area's trigger, a reaction window (shortcut: a Forbid on an upcast reads the spell's own level). `actor.unaffectingRule(definition, {castLevel})` and `areaBarsReach(..., {castLevel})`
  take it; the authority passes it for each target (`foundryActionIntentToStagedOptions`).
- **Reach (2026-11-22, wave E B3).** `actionTags` adds `range:reach` to an Action whose `range.type` is `reach` (attack
  or not: a Grapple, an Unarmed Strike, a melee weapon), and `range:reach-long` when its reach is over 5 ft (a Glaive's
  10), the reach read as the pipeline's range check reads it (`range.distance`, else `range.normal`, else 5). A
  predicate can then tell a 5-ft reach from a longer one: Antilife Shell's bar on attacks through it,
  `{all: [{tagsAny: ["range:reach"]}, {notTagsAny: ["range:reach-long", "spell"]}]}`, or a homebrew Forbid of
  short-reach Actions. There is no `attack:reach` (it would read as a third attack type).
- `actor.forbiddingRule(definition)` returns the first match, named after its owner (the effect or armor). The
  authority refuses the intent with the rule's `reason`, or `WILDPATH.REFUSAL.Forbidden` ("{name} can't do that:
  {by}"). The reaction provider doesn't offer a forbidden reaction (a Silenced wizard's Shield), and the action bar
  greys a forbidden Action with the same reason.
- Authority Actions (a lasting area's turns, which its caster already cast) are not checked.
- The rule rows have a **Can't use** row: a Forbid of Actions by tag (`{tagsAny: [...]}`, comma-separated). Any other
  predicate (Command's Flee) is Advanced's. An aura's rules can't be one: forbiddingRule reads only a creature's own owners.
- **Restores (wave D B8).** `actionTags` adds `restore:<family>` for each pool an Action may refill, from its own
  `restores` and from any choice's or choice option's `{type: "restore"}` effect, the family being the pool id before its
  first `.` (`spell-slot.3`: `restore:spell-slot`). `{tagsAny: ["restore:spell-slot"]}` bars Font of Magic's Regain
  Spell Slot, Arcane Recovery and a Pearl of Power (with `rest`, a Simulacrum's "no slot recovery", Q92 (h)). It bars
  Actions only: a rest still refills the pool, so a creature that must not regain it by resting is barred from the rest
  too. shortcut: an Action with one restoring option among others is barred whole.
- **Heals (2026-12-06).** `actionTags` adds `heals` when an Action has a healing component that is not Temporary Hit
  Points: "a spell that restores Hit Points" is `match: {tagsAll: ["cast", "slot", "heals"]}` on a cast Trigger
  (Starry Form's Chalice, once its constellation can gate it). It is worked out as the Action is read, so every pack,
  world and homebrew spell has it without a reconvert.

### Rests and class levels (wave D B8)

A Forbid also bars two things no Action does, checked by tags where each starts, through
`actor.forbidsActivity(tags)` (the rule or null, its user warned with the rule's `reason` or `WILDPATH.REFUSAL.Forbidden`):

| Activity | Its tags | Where it is checked |
| --- | --- | --- |
| A rest | `rest`, and `rest:shortRest` or `rest:longRest` (`restTags`, actor.mjs) | `Actor#rest`, and the sheet's rest buttons before a Short Rest asks for Hit Dice |
| Gaining a class level | `level-up` | the sheet's level-up button, and a class Item dropped on the sheet before it is created |

- A barred rest does nothing: no hours pass, nothing refills, no `rest.completed`, no lifecycle; `Actor#rest` returns
  `false`, and `true` for any rest it took (a Long Rest at 0 Hit Points with no benefit still rested). The party rest
  (`restParty`) names only the creatures whose rest did not return `false`.
- `levelUp` itself is not checked: it also runs at level 0 for a species, a background or a feat's own choices, which a
  barred creature still makes. A class Item moved within its own sheet is not a new level.
- An `Allow` lifts these as it lifts any Forbid (`{lifts: "<id>", actions: {tagsAny: ["rest:shortRest"]}}`).
- **Blanket Forbids** (`actions: {}`, every tag) bar rests and class levels too: the SRD's Imprisonment and Antimagic
  Field's Winked Out `{}`, and Magic Jar's in-the-container `{notTagsAny: ["spell:magic-jar"]}`. That fits "can't take any
  action". Resilient Sphere's and Cube of Force's Forbid names only attacks and damage, so a creature in one still rests.
- A class Item sheet's Levels field is a direct edit of `system.levels` (a correction by hand), not a level gained, and
  is not checked.
- Uses: a Simulacrum (`{tagsAny: ["spell:simulacrum", "rest", "level-up", "restore:spell-slot"]}`), Dream's nightmare
  (`rest:longRest`), an insomnia curse, a hireling frozen at its level (`level-up`); all writable through the Can't use row.
- The rest runs on the resting client and reads its creature's own rules, as the authority reads an Action's Forbid.

## Allow (2026-11-07)

`{type: "Allow", data: {lifts: <a Forbid's id>, actions: <predicate>}}`: while it applies, the Forbid with that id no
longer bars an Action whose tags match `actions` (the same `actionTags` a Forbid sees). Other Forbids still do, and so
does the named one for any Action the predicate leaves out. Like Forbid it is read only from its creature's own owners
(`grantOwners`), never from an aura; `forbiddingRule` gathers the matching Allows of all owners first, then skips a
Forbid whose id one of them lifts. It shares Forbid's handler (`actionsRuleElement`); `lifts` is required.

The ids to lift are the Forbid rule's own id: the states' `transformed`, `gaseous`, `commanded-flee`, `quickened`,
`mythic` and `untrained-armor-casting` (actor.mjs), a condition's `condition.<condition>.<rule>`
(`condition.silenced.verbal`), or a homebrew Forbid's `id`.

| What | Its rule |
| --- | --- |
| Beast Spells, 2024 (druid 18) | `{lifts: "transformed", actions: {tagsAny: ["spell"], notTagsAny: ["component:costly-material"]}}` |
| Beast Spells, 2014 | `{lifts: "transformed", actions: {tagsAny: ["spell"], notTagsAny: ["component:material"]}}`; "druid spells" only is by hand |

- Beast Spells is a druid feature, which a Wild Shape form keeps (`keepItemTypes` defaults to features and gear), so
  it lifts the transformed Forbid only while its own druid is in a form that keeps it; Polymorph (`keepItemTypes: []`)
  drops it. The converter writes it from its text (`TRAITS["beast-spells"]`).
- Shapechange's `keepsSpellcasting: true` on the transformation still drops the transformed Forbid outright, as
  before; transformations already written with it need nothing new.

## Unaffected (2026-11-01, plan 7.10)

`{type: "Unaffected", data: {actions: <predicate>}}`: the target-side twin of Forbid (the owner's Q15). While it
applies, an Action whose tags match does nothing to its creature. The predicate sees the same `actionTags`; Forbid and
Unaffected share one handler (`actionsRuleElement`) and one owner walk (`actor.unaffectingRule(definition)`, from
`grantOwners`, so not from an aura).

- **Targeted and wasted.** A creature may still be chosen as a target. The authority
  (`foundryActionIntentToStagedOptions`) lists it in `context.unaffected`. The pipeline's targeting stage
  (`withoutUnaffected`) keeps it through target validation, so a required target is satisfied, then excludes it: its
  target context is `excluded` and `unaffected`, and it leaves `finalTargets`. It gets no attack roll, save, damage or
  effect. The Action is still paid (its Action, its spell slot). Its card names it, marked **Unaffected**
  (`outcomes.unaffected` in the public projection, `WILDPATH.CHAT.Outcome.Unaffected`).
- **An area leaves it out.** An area Action, or one the authority runs (an aura's, a lasting area's), drops it from
  the targets, as it drops a creature on the other plane. A lasting area's trigger (`foundry-v14-persistent-areas`)
  doesn't fire on it, so its once-per-turn use is not spent, and its `bars` (areas.md) don't keep it out or in.
- An Action its creature uses on itself is never "unaffected" (a creature with a school's immunity still casts that
  school's spells on itself), and neither is a lasting area's on its own caster.
- **Reflected on its user (2026-11-29, gap-analysis spell-reflect).** `data.reflect` (additive, optional): `{}` always,
  or `{formula, atLeast}`, a chance its creature rolls. Only an Action aimed at the creature reflects (never an area or
  one the authority runs, which leave it out as above), and never one its user also aims at itself. The authority adds
  the Action's user as one more target, prepared like any (its save, its AC, no cover from itself, its targeting's
  limits skipped, its count raised as for a throw's landing creatures), and lists each reflecting creature in
  `context.reflected` (`{by, target, formula?, atLeast?, label}`). The pipeline's targeting stage (`reflectionLands`)
  rolls each chance as a RollRequest its creature's controller answers (`reflect:<token>`, physical dice too); its user
  stays a target when one lands or a rule has no chance, else it leaves the targets with no trace on the card. So the
  Action resolves on its user as cast: its own attack roll against its own AC, its own save against its own DC.
  Its user is kept from a refinement prompt (`undisclosed`) and takes the reflecting creatures' share of a repeatable
  Action's instances (`refinementPolicy.sharesOf`, action-definitions.md: Magic Missile's three darts at a Tarrasque
  all turn on its caster), on one chance per creature. It is judged against its own Unaffected rules, and an Action
  reflected once is not reflected again. shortcut: with several reflecting creatures it takes all their shares when
  any chance lands; upgrade when content has two reflectors in reach of one Action.
  shortcut: the card does not say the Action was reflected; it names the creature Unaffected and its user as a target.
- **Spells by identity.** The converter tags each spell `spell:<identifier>` (`spell:magic-missile`) next to its
  `school:` tag. A lasting area's trigger copies both, so it matches the same rules as the spell. Packs pick this up
  when they are next converted.

| What | Its rule | Converted from |
| --- | --- | --- |
| Immunity to named spells (a Monster Manual construct's) | `{tagsAny: ["spell:heat-metal", ...]}` | the spells its text links (`@UUID[...spells.Item...]{Name}`), each name as a slug; no linked spell leaves it by hand |
| Immunity to Divination spells and other thought reading (a DMG trait, 2026-12-06) | `{tagsAny: ["school:divination", "mind-reading"]}` (id `telepathic-shroud`) | the trait. Its Bonus Action that suppresses or restores the trait is the feature's `active` toggle. The converter tags `mind-reading` a non-spell Action whose own activity paragraph reads a creature's thoughts ("reads the surface thoughts", "learns what is most on the target's mind"; `readsThoughts`), never a negated or warded reading ("would sense its emotions or read its thoughts"). An item already written with the old `{tagsAll: ["school:divination"]}` keeps working, warding Divination spells only. shortcut: sensing emotions and other mind-sensing wordings are not tagged; upgrade when such an Action needs warding |
| Immune to an Action for a while after saving against it (2026-11-12) | `{tagsAll: ["id:<action id>", "creature:<stat block name>"], notTagsAny: ["attack"]}`, or `{tagsAll: ["spell:<identifier>"], ...}` for a spell | `saveImmunity`: an effect row `{type: "effect", saveOutcomePolicy: "success", duration: {value, units: "hours" \| "minutes"}, ruleElements: [this rule]}` on the save Action, from a "Success:" clause or a sentence saying it succeeds ("Success: The target is immune to this ghost's Horrifying Visage for 24 hours"; Imprisonment's "On a successful save, ... immune to this spell for the next 24 hours"). A "Failure:" clause is never read. `notTagsAny: ["attack"]` because a lycanthrope's Bite is an attack and a save sharing one id. On a stat block the converter also tags the save Action `creature:<its name>`, because creature Actions of one name share an id: a Mummy's success must not cover a Mummy Lord's Dreadful Glare, nor a Ghast's a Hezrou's Stench. shortcut: the tags name the stat block, not the one creature, so one Ghost's success covers every Ghost's Visage; upgrade when an Unaffected can name the Token whose Action it was. Immunity once the effect ends ("or the effect ends for it", "When the possession ends, ... immune ... for 24 hours"), when the save's failure gives a condition and that sentence names a period: a second row `{type: "effect", saveOutcomePolicy: "failure", endsWhen: {when: "statusEnds", status: [the conditions its failure gives]}, ruleElements: [a Trigger on effect.ended whose Action gives this Unaffected for that period]}`, so a repeated save's success, the condition's duration or the GM removing it all lead to the immunity (the Ghost's Possession); shortcut: a creature immune to the condition keeps the marker, and the same status from another source holds it until that ends too. Immunity once the effect ends with no condition to watch or no period in its sentence, after a later repeated save's success ("Once it succeeds"), and to another stat block ("of all mummies and mummy lords") are noted by hand, as is a summon's text with such a save (the Goat of Terror's), since neither the save nor the immunity is converted |
| A ward against possession (2026-11-22, wave D MJ1) | `{tagsAny: ["possession"]}` (id `unpossessed`) | an effect given without a save whose words say its creature "can't be possessed" (Protection from Evil and Good's Protected, and the Staff of the Magi's cast). The converter tags `possession` a save Action whose failure possesses ("Failure: The target is possessed", 2014 "or be possessed": the Ghost's Possession) and Magic Jar's Possess Humanoid (its row). shortcut: it wards against any creature's possession, not only the kinds Protection from Evil and Good names (exact for the SRD: Magic Jar's text wards against every caster, and the Ghost is Undead); upgrade when an Unaffected reads its Action's creature. Hallow's and Magic Circle's held ward carries it too (areas.md, `areaWardTrigger`), under the same shortcut: any creature's possession, not only the chosen types', and Hallow's refused rather than held off while inside |
| Immunity to turning (2026-12-06, gap G2 read-traits) | `{tagsAny: ["turn"]}` (id `<trait>-unturned`) | a trait "immune to features that turn undead"; "advantage on saving throws against any effect that turns undead" is a save RollMode on the same tag. The converter tags `turn` a save Action whose feature or activity is named Turn Undead, Turn the Unholy or Turn the Faithless |
| Spells aimed at it, turned on their caster on a d6's 6 (2026-11-29, a Tarrasque's Reflective Carapace) | `{any: [{tagsAny: ["spell:magic-missile"]}, {tagsAll: ["spell", "attack:ranged"]}]}` with `reflect: {formula: "1d6", atLeast: 6}` | the `reflective-carapace` row; `reflectChanceOf` reads "roll 1d6 ... On a 6, ... reflects the spell" (2014's "roll a d6 ... reflected back") from its text with inline rolls as formulas; without that wording the reflection stays by hand. The 2014 "line spell" is not in the predicate. A Ring of Spell Turning's Reaction after a successful save is not this part (reactions.md) |
| An object: passed by every Action but an attack and one that affects objects (2026-11-22, wave D S8, Q141's default) | `{notTagsAny: ["attack", "affects:objects"]}`, exported as `OBJECT_RULE` (id `object`) from `helpers/rule-elements.mjs` | not converted: the areas adapter's `objectActorData` puts it first on an object Actor (a wall section's, areas.md "Sections"). The same rule fits any GM object Actor (a statue, a crate, a mirror's object Token). `objectActorData` also gives it the type `object`, which an attack's rules read as `attack.targetType` (Sword of Sharpness's `maximum`); a GM object Actor sets that type by hand. The converter writes `affects:objects` on a spell's structure GM card entries (Earthquake's structure damage and collapse, wave D EQ3: action-definitions.md, "The GM's Decision Card"); homebrew may tag any Action so. A blocking area does not push out a Token Unaffected by its Action, so an object stays where it stands |

## Suppress (2026-11-21, wave D B5; read since wave D B11)

`{type: "Suppress", data: {actions: <predicate>, reason?: <localization key>}}`: while it applies, its creature's other
effects and Items whose source tags match `actions` count for nothing: an effect is suppressed (`isSuppressed`), an
Item's rules and rule flags drop out. An Antimagic Field's held effect carries `{actions: {tagsAny: ["spell", "magical"]}}`.
Other uses: a homebrew curse `{tagsAny: ["magical"]}` (magic items off, spells on); a homebrew dead-magic zone (a placed
lasting area holding the same effect); a worn "Null Ring" carrying it turns off its wearer's other magic items.

- **Shape.** It shares Forbid's handler (`actionsRuleElement`), so the same checks apply: `actions` must be a predicate
  object the evaluator accepts. It contributes `suppressions` entries shaped like a Forbid's
  (`{id, actions, reason?, label, source, metadata}`), and the sheet's rule check (`ruleIssues`) tries it as it does a
  Forbid. It bars no Action (`forbiddingRule`) and shields from none (`unaffectingRule`): an Antimagic Field pairs it with
  a Forbid and an Unaffected.
- **Which rules hold one** (`WildPathActor#suppressingRules`, cached per rules tick): its creature's enabled effects (an
  Item's only while that Item counts: `itemEffectSuppressed`) and active, attuned non-Action Items that carry a
  `Suppress`, found by their rule types alone, never through `isSuppressed`, so reading them cannot recurse. A creature
  with none collects nothing. Their predicates see the creature but not its conditions (read while its statuses are
  being built).
- **Source tags** (`sourceTags(document)`, helpers/effect-sources.mjs; flag reads only):
  - an Item: an Action's own `definition.tags`; `magical` for gear with a `rarity`, except worn armor (an ArmorClass
    rule) and Shields (shortcut: the converter folds magic armor's bonus into its base AC, and the armor's mundane rules,
    its Strength speed penalty and Stealth Disadvantage, sit beside its magic ones, so the whole armor keeps its rules:
    Armor of Invulnerability's Resistance and Sentinel Shield's initiative Advantage stay until the magic is rules of
    its own); and the tags of the Item that granted it (`flags.wildpath.grantedBy`: Ring of Evasion's feature, a wand's
    Action, Dwarven Plate's reaction, the armor shortcut not covering a granted Item);
  - an effect: its `metadata.tags` (its Action's tags, stamped as it is committed: `landedEffects`); `spell` when it has a
    `metadata.spellLevel` (a spell's effect committed before the stamp); an enchantment binding's `tags` (its Action's
    and the granting gear's, stamped as it is bound; one bound before them is `spell` with a `spellLevel`, else
    `magical`); and, for an effect on an Item, that Item's tags. An entry lowering a condition's level (Greater
    Restoration's Exhaustion -1) stamps neither tags nor spell level, so the levels left stay what they were;
  - none for class and species features, GM-toggled conditions and concentration markers, so concentration goes on.
  - shortcut: a condition a spell or magic item leaves behind is its effect, so Prone from Grease or Command is
    suppressed in the field (and ended by Dispel Magic, by its spell level) though it outlasts the spell; the data cannot
    tell it from Power Word Stun's Stunned (neither has a duration), so upgrade when an effect row can say it outlasts
    its source.
- **Pools stay:** a suppressed Item's `GrantResource` still grants its pool (`getGrantedResources`), as an Action's does,
  so its charges neither drop to 0 in the field nor refill to 0 on a rest there.
- **Never suppressed:** a document that itself carries a `Suppress` (`carriesSuppress`): two fields never silence each
  other, and a Null Ring keeps its own rules.
- **Readers** (`sourceSuppressed(document, actor)`; `itemCounts(item, actor)` = active and not suppressed):
  `WildPathActiveEffect#isSuppressed` (so every statistic, grant, Forbid, aura and status read drops the effect, and
  Foundry builds `actor.statuses` without it); `contributes` (statistics and grants) and the acting Action's own rules in
  `getRollModes`, `getExtraDamage` and `getDamageDieMinimums` (a magic weapon still attacks but loses its own +3);
  the zero-HP hook (Death Ward), Regeneration, automation Triggers, repeated saves and turn-start table draws of the
  automation dispatcher, an effect's added die (Bless), test offers (Ring of Evasion), `health.reduced`,
  `healing.applied` and shared-healing Triggers, and the `damageTwice`, `ignoresResistance` and `slotRecall` flags.
- **Left alone on purpose:** the action bar, the reaction provider and the authority's equip/attune gates on magic item
  Actions (an Antimagic Field's Forbid refuses those with its own reason); character-building readers (level-up, spell
  choices, metamagic options, the prep-time training merge); `magicalItem` (a suppressed magic weapon is still a magic
  weapon for Magic Weapon's choice); Aura rules from outside (`ownersFor`), which no SRD magic item carries.

## A number stamped as an effect lands (2026-11-13)

A custom effect row with `amount` (action-definitions.md, Custom effects) has rules that read the number it lands with
as the ValueExpression `{type: "context", path: "amount"}`: the damage its Action dealt that creature, or dice rolled for
it. The effects stage writes that number into the applied effect's rules as a constant, so a stored effect never holds
a context path. Any rule type and field taking a ValueExpression can read it: a Modifier on `resources.health.max`
(a Hit Point drain: Wraith's Life Drain, Harm, a Mummy's curse) or an `AbilityScore` add. A creature's own rules have
no `amount` in their context, so a rule written with it outside such an effect fails to evaluate (the GM is told once,
as for any rule that can't be read).

## CarriedArea (2026-11-28, wave E B3 shape, A15 runtime)

`{type: "CarriedArea", data: {label?, area: {shape: "emanation", size: {value, unit: "ft"}, persistence?}}}`, on an
Item's or an effect's `system.ruleElements`: a lasting emanation its creature carries for as long as that Item or effect
counts. `area` is `summon.area`'s shape. It contributes nothing to any rule read; the areas adapter reads it.

```json
{"schemaVersion": 1, "id": "aberrant-ground", "type": "CarriedArea",
 "data": {"label": "Aberrant Ground", "area": {"shape": "emanation", "size": {"value": 10, "unit": "ft"},
   "persistence": {"difficultTerrain": {"types": []}, "triggers": []}}}}
```

- **Validation.** The handler (`carriedAreaRuleElement`) checks the shape only: an emanation with no concentration,
  duration, onObject, budget or endsWhen of its own, as `action-definitions.mjs` imports this module. The full check,
  `validateCarriedArea(rule)` (exported from `action-definitions.mjs`, `{ok, errors}`), adds no rule-level `predicate`
  (gate it by putting it on an effect) and the area's persistence as any lasting area's (`validateAreaPersistence`). It
  shares its emanation check with `summon.area`, which keeps its own lifetime rule (a budget and `endsWhen` allowed).
  The areas adapter runs it before it makes anything, and `content-packs.test.mjs` over every pack Item (srd-items,
  actions, srd-classes), its effects and each creature's Items. A `suppressed` or disabled rule carries nothing.
- **Runtime.** The areas adapter's `ownAreas(token)` makes, keeps and ends one Region per counted rule on each of its
  creature's Tokens (made again when the rule is edited), the GM's only while the Token is hidden; its Difficult
  Terrain never slows its own carrier unless it `includesAnchor`. See
  areas.md, "A creature's own carried area".
- **Uses.** A gibbering mouther's Aberrant Ground, a Fire Elemental's Fire Form (size 0, `includesSpace`, a trigger with
  `mover: "anchor"`), a gelatinous cube's Ooze Cube (size 0, `includesSpace`, a trigger with `mover: "creature"` running
  its Engulf at Disadvantage), a cloak of moving silence (an effect carrying Silence's held effects), a briar golem's Spike
  Growth ring (`area.moved` with `per: 5`), a rage that carries an enemies-only aura (`affects: "enemies"`), an
  Arcane Hand interposed (size 0, `includesSpace`, Difficult Terrain for enemies).
- **Cover in a paladin's aura (2026-12-27, `auraCoverCast`: Smite of Protection).** "Whenever you cast Divine Smite, you
  and your allies have Half Cover while in your Aura of Protection ... until the start of your next turn": an
  `action.cast` Trigger on that spell's tag puts on the paladin an effect carrying an allies-only area
  (`includesAnchor`) that holds the cover condition on whoever of them is in it. An area's size is a number, so there is
  one Trigger for each size of the aura, by `classLevel`: 10 feet, and 30 from level 18. shortcut: the effect ends once
  the paladin is Incapacitated, and does not come back if it recovers before that turn.

## Compel (2026-11-29, gap-analysis framework 8)

`{type: "Compel", data: {move?: "away" | "toward" | "within" | "outside" | "random", feet?, attack?: "nearest" | "anchor" |
"random", anchor?: "nearest" | {condition}, forced?: true}}`: a compulsion on its effect's creature, measured from the
effect's giver (effect-sources.mjs) or its `anchor`. At least one of `move` and `attack`; `feet` (a positive number) goes
with `within` and `outside` only, `"random"` with `forced` only, `anchor` with a move that isn't random or `attack:
"anchor"`. It contributes `compulsions` entries `{id, move?, feet?, attack?, anchor?, forced?, source}`; `foundry-v14-fear.mts` reads them from each enabled effect (its own rules, and its statuses'
condition rules read live), so a Compel on an Item, with no giver, does nothing.

| Key | Its rule | Uses |
| --- | --- | --- |
| `move: "away"` | no willing step closer to the giver | Frightened (config.mjs), Command's Flee |
| `move: "toward"` | no willing step farther | Command's Approach |
| `move: "within", feet` | no willing step farther while beyond `feet` (a leash) | Compelled Duel (books) |
| `move: "outside", feet` | no willing step closer while within `feet` (a keep-out) | Abjure the Extraplanar (books) |
| `attack: "nearest"` | its attacks may target only the nearest creature it can see (`compelledAttackBarred`, the authority's targeting limits, `WILDPATH.REFUSAL.CompelledNearest`) | a Clay or Flesh Golem's Berserk |
| `attack: "anchor"` | while it can see an anchor, its attacks may target only that (`WILDPATH.REFUSAL.CompelledAnchor`) | homebrew |
| `anchor: "nearest"` | measured from the nearest creature it can see, not the giver | homebrew |
| `anchor: {condition}` | measured from the creatures (or object Tokens) with that condition or custom status from the giver; from anyone, for an effect with no giver | homebrew |
| `forced: true` | the system does it as the creature's turn starts (below); only then may `move` or `attack` be `"random"` | a Harpy's Luring Song (`within` 5), Command's Approach |
| `dash: true` | having somewhere to go, it Dashes first (its action) | Command's Flee, Fear, Wand of Fear, Mace of Terror |
| `heading: "north"` and the seven others, in place of `move` | as far that way as it can go on this turn; no limit on its other moves | Compulsion |
| `reaction: true` | at once, as the effect lands, with its Reaction and up to its Speed; not on its turns | Dissonant Whispers |
| `multiattack: true` | with `forced` and `attack`: it uses the first Multiattack it can that has that attack, and makes them all | a Clay or Flesh Golem's Berserk |
| `saves: "<condition>"` | having moved, it repeats the save of its giver's effects with that condition | Compulsion |

- The movement half is the movement authority's `directedMovementPolicy` (movement-paths.md); forced movement is not
  willing. The attack half is checked as its creature's own Action is (not for an Action the authority runs).
- "Nearest" counts living creatures it can see (`tokenSees`) by the distance between their spaces; with none it can see,
  any target stands.
- The converter writes it from words, "you" being the effect's giver (`compelRules`): "can't willingly move to a space
  (that is) more than N feet away from you", "can't willingly end its move in a space within N feet of you", "attacks the
  nearest creature it can see" (a Bloodied roll's marker, `bloodiedRoll`); and on Command's Approach and Flee.
- shortcut: "nearest" is measured where it stands as it attacks, and on any turn.

**Forced turns (2026-12-29, `foundry-v14-forced-turns.mts`).** With `forced`, the active GM carries the rule out as its
creature's turn starts, after its turn-start triggers, saves and death save, so a Trigger on `turn.started` that rolls a
table can give the effect that forces this very turn.
- The GM is asked first, each time; Skip spends nothing, and the rule's limits on its own turn still hold. A public chat line
  then says what forces whom (to the GM alone for a hidden Token), never which creature it is measured from. A dead or
  Incapacitated creature is not asked about (one Incapacitated that can still move is, for a rule without an attack: a Harpy's
  song), nor one whose turn passed or whose effect ended meanwhile.
- The move is an ordinary one: its own Speed, terrain, walls, Opportunity Attacks and areas. On a grid it goes to the best
  place it can reach on the map (`walkBest`); a random direction is a die by the dice policy, as a random push's, and it stops at the
  first thing in its way.
- The attack is the plain weapon attack (or Unarmed Strike) a click on the target would make, paid as usual, so a creature
  without an action left makes none. A rule with no `move` walks into range first. `"random"` picks by a die among those it
  can attack where it stands, else among those it can walk to. Creatures the GM hid are left out.
  Each attack of a Multiattack waits until the one before is over (the coordinator's `runActionIntent`), and then takes whoever
  is the one to attack.
- A Prone creature stands up first; one that can't (another's turn, too little movement) crawls. With a Speed of 0 or nowhere
  to go it takes no Dash, does not stand up and keeps its Reaction. shortcut: one on a mount leaves it without paying half its Speed.
- The GM is told when it could not move or attack.
- `reaction` (2026-12-30) is `onEffectCreated`: the active GM asks, then Ready's move is run for the creature's Reaction
  (`reactionMove`) and it walks within the feet that gives. With no Reaction left nothing is asked. shortcut: taking back the
  Action that gave the effect leaves the move.
- shortcut: "the safest route" is the shortest one to the best place, as nothing tells an area's harm beforehand; the GM is asked first.
- shortcut: one attack (or one Multiattack's attacks of its kind), never a spell or an object when no creature is near; upgrade when a rule needs more. Without a grid
  it walks in a straight line only.
- shortcut: an effect does not know its lasting area, so a compulsion from a place needs an object Token with a status as
  its `{condition}` anchor.

## DamageReduction and DamageAbsorption (2026-12-05, gap-analysis framework 11)

Two damage wards on a creature's active features, gear and enabled effects, read into its damage profile
(`getDamageProfile`) beside `GrantResistance`; the damage resolver already applied both lists, which no rule fed.

- `{type: "DamageReduction", data: {amount, damageTypes?, tags?, attackOnly?}}` contributes a flat `reductions` entry: `amount` (a
  number or ValueExpression its creature works out, such as `{type: "proficiency-bonus"}`) off each hit of those types
  or tags (any damage with neither), before Resistance and Vulnerability (Q94 (a) default). Its predicate gates it
  (`{wearing: {heavy: true}}`: Heavy Armor Master). `attackOnly: true` limits it to damage an attack's hit dealt (the
  action resolver marks that damage's context `attackHit`), so a fall, a save's damage or a hazard keeps it whole; a
  creature an attack missed but still damaged (a miss policy) counts as hit for now.
- **A ceiling or a threshold on one hit (2026-12-29).** `limit` on a `DamageReduction` makes its `amount` (1 or more) a bound
  instead: `{amount: 10, limit: "ceiling"}` is at most 10 damage from one hit; `{amount: 10, limit: "threshold",
  damageTypes: ["fire", "cold"]}` is no Fire or Cold damage from a hit that deals less than 10 of them together.
  `damageTypes`, `tags`, `from`, `notFrom` and `attackOnly` narrow what it bounds, and each rule stands alone (the lowest
  ceiling holds). Both judge the damage after Resistance and Vulnerability (damage-resolver.md), and `ignore-reduction` does
  not lift them. A threshold on all damage that adds to the creature's own stays the `defense.damageThreshold` Modifier.
- `{type: "DamageAbsorption", data: {pool, damageTypes?, tags?}}` contributes an `absorptions` entry holding what its
  creature's `pool` (a stored pool, `GrantResource`) holds, with `metadata.fromPool`: after Resistance and Vulnerability
  the pool takes the damage first, up to what it holds, and only the rest reaches Temporary Hit Points and Hit Points.
  The durability resolver spends the pool by what it took (a damage plan on the pool, `durabilityAbsorption`, where an
  absorption without `fromPool` still heals its `resourceId`), reads the pool from its working snapshot so a second hit
  in the Action (another dart) finds it spent. Several absorptions naming one pool, each with its own types or tags,
  share what it holds, each taking from what the earlier ones left. A missing pool or none named is
  refused. Refilling it is the pool's own business: a rest, or an Action or Trigger restoring it.
- The converter writes `DamageReduction` from dnd5e's negative `system.traits.dm.amount.<type>` changes, one rule per
  amount with its types, `attackOnly` when its text says "hit by an attack", gated by `wornWhile` ("while you're wearing Heavy armor": `{wearing: {heavy: true}}`; "while
  wearing armor": `{wearing: {armor: true}}`). A positive amount (more damage) and one whose text limits it to
  nonmagical weapons stay noted, as damage carries no mark of being magical.
- A ward taking another creature's damage as a Reaction (Projected Ward: the pool its reactor's, the damage another's)
  is the reaction rider `absorbFromPool` (reactions.md, "Rider fields"): an absorption of the same kind, spent on its
  reactor. Ward dice spent by choice against a hit (Bastion of Law's warded creature) are `spendAmount` with `collection:
  "reduceDamage"` (action-configuration.md), a rolled reduction before Resistance.
- Not built yet: Arcane Ward's own conversion and Bastion of Law's ward itself (book documents: Arcane Ward's pool,
  absorption and refill on an Abjuration cast compose from these parts; a ward of dice its giver's spend sizes, set on
  another creature, has no part yet, so Bastion of Law's ward stays a marker).

**Only from some causes (2026-12-25).** `GrantResistance`, `GrantImmunity`, `GrantVulnerability` and `DamageReduction` take
`from`: a list of causes, any one of which makes the rule hold, with or without `damageTypes`:

```js
{schemaVersion: 1, id: "shell", type: "GrantResistance", data: {damageTypes: ["fire"], from: ["spell", "area"]}}
```

The causes are the Action's tags and `spell` and `magical` (a spell is both), `attack`, its type (`melee`, `ranged`) and
statistic (`weapon`, `spell`), `ranged-weapon` (an attack made with a Ranged weapon, not a thrown Melee one), `save`, `area` (a lasting area's triggers too), and `fall` for a fall's damage (`damageCauses`, action-definitions.mjs). Damage
with no known cause meets no `from`. `notFrom` is the opposite: causes the rule never holds against, alone or beside
`from`. `{damageTypes: ["piercing"], from: ["attack"], notFrom: ["magical"]}` is Resistance to nonmagical attacks. An attack
is `magical` by its Action's tag, or by an enchantment on its weapon (a binding, or an effect naming it `magicWeapon`).
Damage with no known cause meets every `notFrom`. A `notFrom` that is not a list of causes is refused. The older `tags` (a damage part's tags) stays, and both must hold when both are there.

**An Immunity that heals (2026-12-27).** `{type: "GrantImmunity", data: {damageTypes: ["fire"], heals: true}}`: its creature
takes none of that damage and regains as many Hit Points as it would have taken (a golem's Absorption), also when another
rule makes it immune already. It is an absorption with no pool (`absorptionResults`), so it is healing: a "can't regain Hit
Points" stops it. Damage that ignores the Immunity heals nothing.

## Proficiency (2026-12-25)

```js
{schemaVersion: 1, id: "deft", type: "Proficiency", data: {domains: ["check.stealth"], level: "expertise"}}
```

- `domains`: `check.<skill>`, `save.<ability>`, `save` (every save) or `tool.<name>`. Anything else is refused.
- `level`: `proficient` (the default), `half` (rounded down) or `expertise` (twice).

It is a level, not a bonus: the highest of the creature's own training and its rules' counts, once (`skillProficiency`,
`saveProficiency` in combat-statistics.mjs), so an item never adds to a proficiency its bearer already has. A `Modifier` of
`prof` would. `proficient` and above also make `check.proficient` rules apply; any level turns off `check.unproficient`.
Since 2026-12-25 also `weapon.<simple|martial>` and `weapon.<weapon>`, and since 2026-12-28 `weapon.<Item id>` for one
weapon of the creature's own (Pact of the Blade: `weapon.{{weapon}}`), which attacks count (`attackProficient`). On gear,
`weapon.{item}` is that very weapon (2026-12-29). `armor.<light|medium|heavy|shield>` is armor training (2026-12-29): armor worn
with it is not untrained (`untrainedArmor`). The predicates `{proficientWeapon: "<simple, martial or a weapon's id>"}` and
`{proficientArmor: "<light, medium, heavy or shield>"}` ask for either, by the creature's own training or a rule's; a creature
with none listed has none. An `AttunementRequirement` asks through `requires`, with `any` or `all` for several. The predicate
`{proficientTool: "<key or name>"}` (any case; half counts as none) holds for a creature proficient with that tool, by its training
or by such a rule, so a bonus, a grant or `targeting.eligible` can ask for one.
A `tool.<key or name>` counts in an Action's check that names that tool (`check.tool`, classes-and-spellcasting.md "Tools";
2026-12-27) and shows among the creature's tools on its sheet. An aura grants none.

## AttunementRequirement (2026-12-25)

`{type: "AttunementRequirement", data: {label, classes?, species?, spellcaster?: true, ability?, score?, requires?}}` on an
Item (or an effect on it with its own attunement) says who may attune. `label` (1 to 80 characters) is what the sheet and the
refusal say ("a druid"). Every part given must hold, `classes` and `species` being any one of their list; species "elf" is any
elf but not a half-elf. `spellcaster` is a class with spellcasting or a spell of the creature's own, not one a magic item brought. `requires` is
any predicate. A label alone (an alignment, which no sheet stores) is never met: only the GM can tell. Several rules must
all be met. `unmetAttunement` (effect-sources.mjs) lists what is lacking when the actor sheet's attune control is used: a
player is refused by name, the GM is asked whether to attune anyway. Attunement already made is not looked at again. It has
no `predicate` of its own; an unknown key is refused. The item sheet shows it, and its rule row edits all but `requires`.

## AttunementGroup and Unremovable (2026-12-29)

`{type: "AttunementGroup", data: {group: "storm-set", shares?: true, single?: true}}` on an Item (or an effect on it with its own
attunement) names the family it is one of (lower case, digits, hyphens). With `shares` those a creature is attuned to fill one slot
together; with `single` it is attuned to one of the group at a time, whichever of the two Items says so; with neither it only names
the group. A `Modifier` on `attunement.max.<group>` adds slots that hold that group's Items alone, filled before the common ones.
`attunementRefusal` (effect-sources.mjs) reads them with the limit as the character sheet attunes, for a player and the GM alike;
an attunement already made is not looked at again. It has no `predicate`. An Item of several groups that each have slots takes the
first free one.

`{type: "Unremovable", data: {tags?: ["curse"]}}` on gear: while it applies (its `predicate`, equipped, and attuned when the gear
needs it or as its `attunement` says; attuned gear also when not equipped) its creature's player can't unequip, unattune, delete or
hand over the Item. `unremovable` is the one check: the sheet's controls, `WildPathItem#_preUpdate` and `_preDelete` (every
other sheet), a drag to another creature and the hand-over on the GM's client all ask it. The GM may do any of these. It ends with its
`predicate` or, with `tags`, by an Action whose `ends.tags` holds one of them (Remove Curse): the Item needs attuning again and can
then come off, or is unequipped when no attunement held it (`freedItems`). An outcome that makes a creature drop what it holds, and
searching the dead, are not stopped.

## CreatureType (2026-12-29)

`{type: "CreatureType", data: {creatureType: "undead", subtype?: "..."}}` gives its creature that type instead of its own while
the rule applies. The Actor model writes it into the prepared `system.details.type` (and `subtype`) before anything else is
prepared, so targeting, `attack.targetType`, Slayer damage, immunities by type and every other reader see it with no change of
their own; the stored type, which the sheet edits, stays. Without a `subtype` the creature keeps its own; `""` clears it. Of
several the last counts, an effect's after an Item's, all of them after a form's.

`mode: "add"` makes its creature count as that type beside the one it has (a Humanoid that is also Undead): every added type is in
the prepared `system.details.types` (and `subtypes`), and whatever asks for a type is met by either. A predicate does so by itself
at `actor.system.details.type`, `attack.targetType`, `attack.attackerType`, `save.saverType`, `save.sourceType`, `event.data.targetType`,
a reaction's `targetType` and `sourceType`, and their subtypes (`predicates.mjs` `valuesAt`); code asks `isCreatureType` and
builds an event's facts with `creatureFacts` (`helpers/creature-facts.mjs`). `not` a type then means neither.

## TestOffer (2026-12-24)

A change to an attack roll, check or save its creature may pay for once it sees the roll. Its data is what an Item's
`flags.wildpath.testOffer` holds (classes-and-spellcasting.md, "Dice on a failed d20 test"), and one reader serves both
(`testOffersOf` in the multiplayer runtime), so converted Items keep their flag and an effect can carry an offer too.

```js
{schemaVersion: 1, id: "nudge", type: "TestOffer", data: {tests: ["save", "check"], pool: "embers", add: 1, spend: {max: 3}}}
```

- `tests`: one or more of `attack`, `check`, `save`.
- One change: `add` (a number or value expression), `addAbility`, `faces` (with `number`), `reroll` (with `rollMode`,
  `bonus`), `setNatural`, `succeed` (saves and checks), `fail` (a foe's), `forceHit` or `uncritical` (attacks only), or `before` (below). `add` is above 0 and has no
  dice (those are `faces` and `number`), `addAbility` is a configured ability; anything else is refused. An amount that
  comes to less than 1 for its creature, or can't be worked out, is not offered. Dice and a number may go together
  (`faces: 6, add: 2`, or `addAbility`): one offer, one roll of 1d6 + 2; a number that comes to nothing leaves the dice.
  `setNatural` is 1 to 20, or a value expression (a number stored earlier); one that comes to no face of a d20 is not offered.
- `pool` and `amount` (uses, 1 by default), `reaction`. An offer that names neither is free. One the Action's own creature
  pays is made only when its pool also covers the Action's cost (`paysBesideAction`: Quickened Spell and Seeking Spell need 3),
  as must its Reaction when both cost one.
- `spend: {max?, per?}`: one option for each number of uses from `amount` to `max` (all it has, at most 20) that the pool
  can pay. Each use gives `add` (1 when nothing says how much) or its dice, `per` times. It needs a `pool`.
- `range` offers it to allies within that many feet too; `side: "both"` or `"foes"` offers it against a hostile
  creature's success, where a number or dice are subtracted. `anyResult` offers it on a success as well.
- **A foe's roll decided** (2026-12-30, the owner): only by a rule that says `side: "foes"`. `fail: true` makes a foe's success
  a failure whatever its d20 shows, a natural 20 too (`metadata.forcedFail` on the roll, read by the attack and save
  resolvers), and `setNatural` turns its d20 into that number, judged again with its own modifiers. Its bearer is asked
  after a success, by the same prompt and at the same price as any other offer, and must see the foe. Legendary Resistance
  may still answer a save made to fail. An automatic success rolled no d20 and is not changed. The card's second row names
  the rule (`addedBy`), as for every offer that decides a result or sets a d20.
- What follows it is a Trigger on `pool.changed` beside it: spent by an offer, its event also tells `test` (the test it
  changed) and `rolled` (what the offer's own dice came to, null without any), so `{equals: {path: "event.data.test", value:
  "save"}}` answers only the offer, and an amount `{type: "context", path: "event.data.rolled"}` is its die. It runs once,
  on the active GM, once the roll's Action has completed, never for one not taken or whose use was kept. An offer paid
  only with a Reaction, or free, changes no pool and tells nothing.
- The rule's `predicate` sees the roll's context (`save.ability`, `tags`, ...). The flag's other keys (`whileStatus`,
  `against`, `seen`, `others`, ...) work the same.

An offer from an unidentified magic item is asked under the name its players see (`source.shownName`, `unidentifiedName`).

`actor.getTestOffers(context)` reads the rules of the creature's own features, gear and effects; an aura grants none. The
rule row is "Change a roll after seeing it"; `rollMode`, `bonus`, `forceHit` and the like stay in Advanced.

`succeed` on a check (2026-12-25) turns a failed check an Action asked for, whose DC is known, into a success with no roll,
as it does a save, and a reaction lowering that check later doesn't undo it. A sheet check's card offers it as a sheet
save's does: its roller first says that it failed. An initiative roll never offers it.

`before` (2026-12-29) is paid **before** the roll: `"advantage"`, `"disadvantage"`, `["advantage", "disadvantage"]` (one
option each) or `"normal"` (its Advantage or Disadvantage taken away). It is asked in the step the Item flag
`rollModeOffer` is (`withRollModeOffers`, classes-and-spellcasting.md, "A roll's mode cancelled before its d20"), and only when it would change the
roll's mode. It reaches whom any test offer reaches: its own rolls; with a `range` its allies' too; with `side: "both"` or
`"foes"` an enemy's (never one its bearer can't see). `others: true` leaves out its own rolls, and `targeted: true` (attacks
only) answers an attack whose one target is its bearer. `natural`, `against`, `tagsAll`, `givenStatus`, `rangeTo`,
`unseen` and `refundOnFail` are refused beside it, and its pool's `pool.changed` tells no `test`. The predicate sees the roll's context; in a contest where the
other side picks a skill, no skill yet. Limit: only an Action's rolls ask it, not a roll from the sheet or Initiative.

```js
{schemaVersion: 1, id: "ward", type: "TestOffer", data: {tests: ["attack"], before: "disadvantage", range: 30, side: "foes", reaction: true}}
```

## Situational rules: `onlyWhen` (2026-12-25)

A Modifier, RollMode or RollOutcome whose domains are all of `check`, `save` or `initiative` may say in a few words when it
counts, for what only the table can judge ("picking a lock", "relying on smell"):

```js
{schemaVersion: 1, id: "deft", type: "RollMode", data: {domains: ["check.sleight-of-hand"], mode: "advantage", onlyWhen: "picking a lock"}}
```

- **Off by default.** `evaluateValidated` skips such a rule unless the context's `situations` lists its text, so every
  reader is covered at once: odds, passive scores, the sheet's shown bonuses and automatic rolls never count it. The
  same text on several rules is asked once and turns them all on. Its predicate still applies; a rule that fails it is not
  asked about. Any other type or domain, or a text that is empty or over 80 characters, is refused (`onlyWhenIssue`; the row's
  issue is `WILDPATH.RULES.Unread.OnlyWhen`).
- **On the sheet** (`Actor#rollTest`: checks, saves, tools, physical dice too) and for Initiative a dialog lists them before
  the roll; closing it counts none. What was ticked stays with the card, so a reroll does not ask again.
- **In an Action** the check and save stages ask the roller, by the same prompts as other choices, before the d20 is
  requested (`check.situations`, `save.situationsByTarget`); several savers are each asked at once. As with any prompt of an Action, closing it ends the Action:
  confirm with nothing ticked for none. The runtime works out what
  the ticked rules change (`services.situationChange`), so digital and physical dice get the same request.
- **Never asked:** saves to keep Concentration, saves a reaction's own Action asks for, and rolls nobody makes. A death save
  asks only for rules on `save.death`, Initiative only for rules on `initiative`.
- The rule row's field is "Only when", beside "while".

A Modifier on attacks or damage may read its target's type (`attack.targetType`, "while" in its row). An Action that attacks
several creatures reads the first one's for all of them, as the attacker's own extra damage does.

## What a rule's readers see (2026-12-25)

A rule the sheet offers must be read by something. `test/rule-row-readers.test.mjs` checks every domain of every rule row
(each RollOutcome too) by whether it changes a roll, so a domain added to a row without a reader fails there.

- **An attack's tags** are one list (`attackTags`: the Action's tags, `melee`/`ranged`, the ability, `weapon:<id>`,
  `category:<c>`, `base:<weapon>`, `melee-weapon`, its properties, `enchanted:<key>`), seen by its roll modes, bonuses, damage, forced
  outcomes, ignored Resistances and test offers, declared or made as a reaction. Its other facts (`attack.*`, `inSunlight`,
  `environment`) reach all of these too.
- **A save's bonus** sees what its roll modes see (`saveContext`: `magical`, `against:<condition>`, the light).
- **Conditions** are seen by every rule, AbilityScore, GrantLight, GrantLanguage and GrantResource included. Foundry collects a
  creature's statuses before its data is prepared, and its scores are worked out once from them, so a condition that depends on
  a score cannot loop. A pool whose condition ends stays stored, its maximum its own base until it returns.
- **Refused as a rule issue** (`unreadIssue`, `WILDPATH.RULES.Unread.*`), as nothing could read it: a named "while" its
  readers never see (`readableWhiles`: "melee" on Armor Class), dice in a Modifier on damage (ExtraDamage deals dice), Armor
  Class, resources or Speed, dice mixed with a number in one Modifier (`1d4 + 2`), a Trigger's `predicate` beside its `data`, and what an aura does not pass on. Dice in a Modifier
  are rolled on attacks, saves, checks, Initiative and healing.

## Future Types

When adding a RuleElement type:

- define the persisted payload shape
- register one handler in the central registry
- validate the handler payload before contributing
- preserve source and RuleElement provenance in every contribution
- return plain contribution data only
- add pure tests for validation, predicate behavior, serialization, and non-mutation
- let the owning domain decide what the contribution means

## Boundaries

RuleElements must stay:

- declarative
- serializable
- inspectable
- testable without Foundry canvas/UI
- owned by domain interpreters

They must not become:

- script hooks
- embedded resolver implementations
- document mutation commands
- UI behavior definitions
- special-case feature branches

This keeps later content authoring broad without forcing every resolver to learn every possible
feature, item, condition, or spell name.
