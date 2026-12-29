# AttackResolver

`module/resolvers/attack-resolver.mjs` is the pure attack-vs-defense foundation for future
weapon, spell, and feature attacks.

## Current Flow

```text
attack roll total / natural die
-> target defense
-> attack policy
-> per-target attack outcome
```

The resolver accepts already-known numeric roll data. That numeric data can come from Foundry dice,
physical dice entry, imported roll results, or later roll-request UI. Once the number exists, attack
outcome logic is the same.

`ActionResolver` can now call this resolver as an optional step after target validation and before
resource payment planning.

## What It Does Now

`resolveAttackAgainstDefense()`:

- normalizes a plain attack roll and target defense
- resolves hit, miss, critical hit, or critical miss
- supports natural critical hit/miss policy
- supports hit-on-tie policy
- returns structured failure data for missing roll totals or defenses

`resolveAttackTargets()`:

- consumes selected `TargetResolver` target contexts or plain targets
- resolves each selected target against its own defense
- judges a context with its own `roll` on that roll instead of the shared one, and keeps its `instance`: one of several
  attacks, each with its own roll (a repeatable Action's rays, action-definitions.md "Repeatable targets")
- records excluded/unselected targets as skipped audit entries
- preserves partial failures when one target is missing a defense

## What It Does Not Do Yet

AttackResolver does not:

- roll dice
- read Actor statistics directly
- inspect selected canvas targets
- apply damage
- consume resources
- create chat messages
- mutate Actor, Token, or ActiveEffect documents

Foundry adapters gather the roll total, natural die, source attack modifier, and target defense
values before this resolver runs, then pass plain values into it. The normal Foundry Action-use
runtime snapshots target defenses from canonical Actor data as:

```text
actor.system.defenses.<key>.value
+ actor.getStatistic("defense.<key>").totalModifier
```

When an ActionDefinition declares an attack statistic, the runtime also snapshots the source roll
modifier. These snapshots are serializable resolution inputs, so AttackResolver remains independent
of Foundry documents while the runtime path no longer needs test-only defense injection.

**Every matching domain stacks** (maintainer decision, 2026-10-13). A melee weapon attack reads
`actor.getStatistic(["attack.weapon", "attack.melee", "attack"], {item, tags})`, and a modifier counts
once if it targets any of those domains. Whether a modifier applies depends on where it comes from
and whether the attack is eligible:

- an **Action** Item's own modifiers apply only to that Action (a +2 sword's bonus is on the sword's
  attack, not on every attack);
- Features, Gear and effects apply Actor-wide (proficiency on `attack`, an archery feat on
  `attack.ranged`);
- a modifier's predicate sees the statistic's `item` and `tags`: the attack type plus the Action's
  tags. A feat can therefore restrict itself with `{tagsAny: ["ranged"]}`.

Defenses stack the same way (`defense.<key>` plus `<key>`).

**Ability modifiers (2024, maintainer decision 2026-10-14).** An attack adds an ability modifier on top of its
Modifiers (`attackAbility` and `resolveActorAttackStatistic`, `helpers/combat-statistics.mjs`). The ability is the
first of these that applies:
1. the attack's own `ability`; `"spellcasting"` (wave E B26) is the creature's spellcasting ability while the attack stays
   a weapon attack (not a spell attack, so a weapon's base damage adds that modifier too): an attack another Action uses
   with `with.attack.ability` (True Strike, action-definitions.md "An Action that uses another"). A list (`ability: ["might", "presence"]`, 2026-12-29) uses the best of them for its
   creature, the first of equals; the Builder writes two ("Or, if better"), the Advanced tab more;
2. for a spell attack (`statistic: "spell"`, or an Action tagged `spell`), the creature's spellcasting ability;
3. for a weapon with the `finesse` property (`attack.properties: ["finesse"]`), the better of Might and Agility;
4. otherwise Might in melee and Agility at range, except that a Melee weapon (`attack.weapon.melee: true`, additive,
   2026-11-16; the converter sets it for dnd5e's `simpleM` and `martialM`) keeps Might when thrown (SRD 5.2 Thrown: a
   Javelin, a Handaxe's Thrown Action). Its attack also carries the tag `melee-weapon`, so a rule about a melee weapon
   (Martial Arts' Monk weapon) still reaches it thrown. A Dart or a 2014 Net (Ranged weapons) keeps Agility.

**Proficiency (maintainer decision, 2026-10-14).** The proficiency bonus is added only when the creature is
proficient, and that is easy to change:
- **The bonus** is 2 + floor((n − 1) / 4) (`actorProficiencyBonus`, `helpers/combat-statistics.mjs`). n is the
  character level, or a creature's threat (its Challenge Rating). Every Modifier on `proficiency` adds to it, so a
  feature or house rule changes it like any statistic. The character sheet's header shows it.
- **Attacks** add it when their definition says `attack.proficient: true`. The Builder's "Proficient" checkbox sets
  it, and the attack templates start ticked. A character not proficient with a weapon unticks it.
- **Saves** add it when the creature is proficient in that save (`abilities.<ability>.saveProficient`, a checkbox
  per ability on the sheet; an optional field). Concentration saves follow their ability's save.
- **Formulas.** The authority's snapshot carries the effective bonus (`proficiencyBonus`), so `prof` in an Action's
  formulas, such as a spell save DC, includes its Modifiers. A creature without a level takes it from its threat.

Weapon damage adds the same modifier once. The runtime passes it as `damage.modifierTotal` when the Action has
a `weapon-base` damage component and the attack is not a spell attack. It goes on the first weapon component, or
else the first component (rolls.md, "Damage and healing rolls").
- **Rolled damage.** It is the damage roll's flat modifier, so a critical hit doubles only the dice
  (`1d8 + 3` becomes `2d8 + 3`).
- **Fixed damage**, such as an Unarmed Strike's 1, adds it to the first weapon component, and the result is
  never below 0.

**Damage bonuses (2026-10-14).** The damage modifier also adds the creature's damage bonuses: every Modifier on
`damage.<weapon|spell>`, `damage.<melee|ranged>` and `damage`. They all stack, as attack domains do.
- An Action's own Modifiers count only for that Action, as for attacks. A +1 sword is Modifiers on `attack` and
  `damage` on its Action Item.
- Predicates see the attack type, the Action's tags and the attack's ability, so `{tagsAny: ["might"]}` means
  "attacks using Might".
- 2024 Rage (+2 melee damage while raging) is a feature with `{type: "Modifier", domains: ["damage.melee"],
  value: 2, predicate: {hasCondition: "raging"}}`.
- `actionCombatStatistics` (`helpers/combat-statistics.mjs`) builds the attack and damage statistics for the
  runtime and for reaction Actions alike. Opportunity attacks used to miss the ability modifier on damage.

Live (GM browser, 14.369): a rogue with Agility 18 and Might 12 used a finesse dagger. It rolled `1d20 + 4` to hit
and `1d4 + 4` damage.
