# Homebrew Content Builder Release Target

This document records the **finished-product** target for Wild Path's homebrew content builder.
It is not a near-term scaffold task. It should be treated as a release-readiness standard once the
automation engine, resolver pipeline, action economy, triggers, effects, areas, and movement
systems are mature enough to execute the content the builder creates.

## First slice: JSON editors (2026-10-14)

The item sheet edits an Action's `system.definition`, and any Item's `system.ruleElements`, as JSON
(`module/applications/item-sheet.mjs`). The effect sheet, Foundry's own with a Rule Elements tab added, edits an
effect's `system.ruleElements` the same way (`module/applications/effect-sheet.mts`):

- **Validation.** The engine's own validators check every edit before it is saved:
  `validateActionDefinition` for definitions and `validateRuleElementDefinition` for RuleElements.
  - A RuleElement must also have a type the engine has a handler for. The validator checks only its shape, and
    an unknown type would be skipped when the rules are read.
  - An invalid draft is not saved, and the stored data is unchanged. On the item sheet the draft stays with its
    errors listed above it. On the effect sheet, Save keeps the sheet open and shows the errors in a notification.
  - A valid definition replaces the stored one whole, so a key it leaves out returns to its initial value.
- **Summary.** A short summary of the stored definition sits above the editor. It covers costs, controller
  costs, targets, range, area, attack, save, damage, healing, effects, choices, transform and summon
  (`module/helpers/action-definition-summary.mts`). It uses the words of the Builder's own fields, and hides nothing: the cost
  includes the slot a spell's choice spends, a pool or creature shows its name, and what has no word shows its id.
- **New Actions.** A new Action made from the actor sheet starts from a valid definition costing one Action.
- **An effect's own status.** The effect sheet adds the effect's unlisted statuses (Rage's `raging`) to Foundry's options,
  under the effect's name, so saving the window keeps them.

**Evidence (live, GM browser, 14.369).**
- Adding single targeting and 1d6 fire damage saved, and the summary updated to match.
- Broken JSON and an empty `id` each showed their error and left the stored definition unchanged.
- A Modifier RuleElement saved on a feature gave its owner +2 AC.
- On an effect's sheet, an unknown type and broken JSON each kept the sheet open with the error and saved
  nothing. A Modifier then saved and gave the owner +1 AC.
- Legacy modifier rows still save.
- Node covers the summary and the RuleElement list check.

The JSON editors now live on the item sheet's Advanced tab (second slice, below).

## Second slice: the Action Builder (2026-10-14)

An Action's item sheet opens on a **Builder** tab, with **Advanced** (the JSON editors, legacy cost fields and
modifier rows) and **Description** beside it. Other Items have Advanced and Description.

- **Sections**, each a tabletop question:
  - a template;
  - is it a spell;
  - cost rows;
  - range;
  - targets;
  - area: shape, size, width for a line, and lasting rounds with concentration;
  - the deciding roll: an attack (melee or ranged, weapon or spell, finesse, ability), a save (ability, DC, what a
    success does to the damage) or the user's check (ability, skill, DC);
  - damage rows (formula, type, weapon/spell/extra);
  - healing rows;
  - effect rows: a condition with levels, or a custom effect with a name and duration; "only on a failed save".
- **Formulas** use a small safe grammar, never eval (`module/helpers/formula.mts`):
  - numbers, `NdM`, `+ - * /` and parentheses;
  - a number of dice worked out: `(level / 2)d6`, wherever dice are rolled (0 rolls none). The number itself has no dice in it, and a
    test offer or a bonus to a roll takes a plain number of dice only.
  - `prof`, `level`, `level(class)`, `mod(ability)`, `spellmod`, `resource(id)`, `resourcemax(id)`, `floor()` and
    `ceil()`;
  - (2026-12-24) `score(ability)`, and `table(level(monk), 1: 1d6, 5: 1d8, else: 1)`: the row with the highest number at
    or below its first part, `else` below them all or when that part can't be read.
  - (2026-12-29) `party`, the number of characters in the party, and `enemies(10)`, `allies(10)`, `creatures(10)`, how many others stand within
    so many feet (rule-elements.md, "Counting creatures"); a count by type, by status or around the target is Advanced's.
    `size` is its creature's size as a step, Tiny 1 to Gargantuan 6.
  - (2026-12-29) `stage`, the stage its Item has grown to (rule-elements.md, "Stage of an Item"). "When can it be used?" and a rule's
    "while" offer a stage too, on an Item that has them.
  - A DC refuses dice.
  - An expression outside the grammar, such as a context path, shows "edit on the Advanced tab" and is kept.
- **Overlay writing** (`module/helpers/action-builder.mts`):
  - Only fields the user changed are written. A changed one is written over its stored object.
  - Rows are matched by a hidden id.
  - So whatever the builder does not show survives, and an unchanged form writes nothing.
  - Node proves this over every pack definition.
- **Defaults.** Every choice writes a valid default:
  - area targeting adds a 10 ft sphere;
  - a new save gets the spell save DC (`8 + prof + spellmod`), or 13 for a non-spell;
  - a new row copies the save rule of the rows before it.
  - A blank Action gets the id `action:<item id>`.
- **Mistakes.** Text the builder can't read is marked on its field (`aria-invalid`, with the reason). The typed
  draft stays, and nothing is saved. A definition the validator refuses is not saved either.
- **Issues.** An issues list sits under the summary: validator errors by section, and warnings (outcomes but no
  targets, a roll with nothing on it, targets with no range). Since 2026-12-27 also: a summon that is not a UUID (its
  text only, nothing is looked up), spell lists without a level, and, on a creature's own Action, a cost or refill naming a
  pool the creature does not have (`pools`, which the sheet reads from its Items' `GrantResource` rules and its stored
  pools). A blank id is no issue: the first save fills it.
- **A roll that stops being a save** drops every damage and effect row's save outcome: an effect still waiting for one
  makes the Action fail.
- **Read-only parts.** What no field shows is named as "edited on the Advanced tab" (`builderGaps`).
- **Templates.** Melee attack, ranged attack, spell attack, saving throw, area saving throw, healing and custom.
  Applying one over an Action that already does something asks first.

**Evidence (live, two browsers, 14.369).**
- The GM built Flame Burst on a blank Action with the Builder's fields alone: spell, one Action, ranged 150 ft, a
  20 ft sphere, an Agility save at DC 13, 8d6 fire, half on a success. It was valid with no issues.
- Player1 cast it at two NPCs. The one who failed took 39 fire, and the one who saved took 19.
- Player1, as an observer of an NPC's Action, saw every Builder field disabled and no buttons.
- Quench covers a builder edit that keeps hidden data, a bad formula kept as a marked draft, a template on a blank
  Action, and no raw keys on the sheet.

Triggers are rule rows ("The Trigger row"); forms, creatures and choices came later ("Forms, creatures and choices").

## Third slice: rule rows (2026-10-14)

RuleElements are rows a non-programmer fills in (`module/helpers/rule-builder.mts`). They appear in three places:
- every Item's **Rules** tab, which is where a feature or piece of gear opens;
- an Action's custom effect, under its effect row ("while it lasts");
- the effect sheet's Rule Elements tab, with the JSON under "Advanced".

**Row kinds:**
- a bonus or penalty (`Modifier`), whose amount is a formula without dice;
- advantage or disadvantage (`RollMode`);
- resistance and immunity (`GrantResistance`, `GrantImmunity`), listing damage types;
- a Speed (`GrantMovement`), or one added to a Speed the creature already has (`extend`); a flying one may hold its creature up (`aloft`) and set it down unhurt (`safeDescent`);
- a resource pool (`GrantResource`), with a name, an id, a maximum formula and when it recovers;
- extra damage on a hit (`ExtraDamage`), optionally once per turn or only on a d20 of N or higher, or less damage (a
  penalty in dice, as Reduce's);
- an aura (`Aura`), with a radius, who it affects, whom of them alone (`eligible`: your companions and summons, those bonded
  to you, others but you, or one condition), and its own rows. An aura's rows can't be another aura.

**More kinds (2026-12-24):**
- light (`GrantLight`): Bright and Dim Light in feet, and a cone's angle;
- a limit (`ResourceCap`): Speed, Actions, Bonus Actions, Reactions, regaining or Temporary Hit Points, or a pool by id,
  at most N ("Speed 0", "no Reactions"). The two Hit Point choices can only be 0, and attacks an Attack action only 1: another number is an issue;
- a way to work out Armor Class (`ArmorClass`): without armor, worn armor, or never lower than;
- how a roll counts (`RollOutcome`): the outcomes in `ROLL_OUTCOMES`, each with its number, damage types and the rolls it
  is read on. `minimum-score`, `half-on-success`, `reroll` and `reroll-damage-die` stay read-only;
- Actions that do nothing to it (`Unaffected`) and an exception to a "Can't use" rule (`Allow`), by tags: any of, all of,
  not. `reflect` and other predicates stay Advanced.

- a proficiency (`Proficiency`, 2026-12-25): a skill, a save, every save or a tool by name; proficient, half or Expertise. Also
  Simple or Martial weapons, on gear this weapon (`weapon.{item}`), and each kind of armor (2026-12-29).

Of these only a limit can be an aura's rule (as a Speed and a Trigger can): each other is read only from its creature's own Items and effects. One
an aura already holds keeps its kind. A row's "while" also
offers "wearing no armor".

**A boss's rules (2026-12-27):**
- a bonus to the spell save DC (`dc.spell`), not in an aura: the DC is read without the auras around its caster;
- "while Bloodied" (`{bloodied: true}`), except on a pool, a limit, an ability score and a bonus to a maximum (Hit Points,
  Speed): those are worked out before its Hit Point maximum is known;
- a pool "refills at the top of each round" (`refillsAtInitiative: 100`), and the GM is told who may take a Lair Action.

**By cause and by target (2026-12-25):**
- resistance, immunity and vulnerability have "Only from": comma-separated causes (`from`, rule-elements.md);
- "Counts twice" (`double`) on damage, and "Every hit is a Critical Hit" on the creature's own attacks;
- the "while" of an attack's or its damage's row also offers "the target is: <creature type or Object>", "the target's alignment is: <Good, Evil, ...>", "the target is in
  the air" and "two or more enemies are within 5 feet". Other counts and distances are Advanced.

**What a row applies to** is chosen in plain words, each one an engine statistic domain:
- attack rolls: all, melee, ranged, weapon or spell;
- saving throws, all or per ability, and ability checks, all or per ability;
- initiative;
- Armor Class, the Hit Point maximum and Speed;
- damage: all, melee, ranged, weapon or spell;
- attack rolls against you (advantage or disadvantage only).

**Other parts:**
- **While.** Every row can apply only while its owner has a condition (`predicate: {hasCondition}`). Another
  predicate shows as "set on the Advanced tab" and is kept.
- **Overlay writing.** Only a changed field is written, into the rule's `data`; a copy of it at the rule's root,
  which would win, is removed. Rows match stored rules by position.
  - A rule no row can show (`ExtraAttack`, `CarriedArea`, a `Trigger` at a moment the row does not offer) stays read-only.
  - So do domains outside the list and amounts outside the formula grammar.
  - Node proves an unchanged form gives back every condition's rules.
- **Issues.** A list shows each rule's problem: its shape, an unknown type, or what its handler refuses when tried
  without its predicate (a Modifier without domains).

**Evidence (live, 14.369).**
- An aura feature made on the Rules tab gave its bearer and an adjacent ally +1 AC, and an enemy six squares
  away nothing.
- A Shield Action was built in the Action Builder, with a reaction cost, self targeting and a custom effect (+5 AC,
  1 round, ends at turn start). Using it raised the caster's AC by 5.
- Quench covers adding a row and editing its amount on the Rules tab (the owner's AC follows), and editing and
  saving an effect's rows.

## The Trigger row (2026-12-24)

A `Trigger` RuleElement is a rule row (`module/helpers/trigger-builder.mts`), in the same three places as the others.
A new one starts as "when you hit, 1d6 fire damage to the target".

- **When:** you hit, you deal damage, you score a Critical Hit, you are hit, a creature damages you, you take damage (of chosen types),
  damage makes you Bloodied (`damage.subjected`), you regain Hit Points (`healing.received`), another creature's Action reaches you (`action.received`, any or an attack kind; "spell" is any spell), your turn starts or ends, a combat round starts or ends (from a round, every so many: `rounds`), you roll Initiative, you finish a rest, you drop to 0 Hit Points (`creature.downed`), you land after a fall (`fall.landed`), you die, you reduce a
  creature to 0 Hit Points (with any attack or one kind; "spell" is any spell there), a pool of yours is emptied, every N rounds,
  minutes, hours or days, or as the clock passes an hour (`at`); you fail or succeed on a save or check an Action asked for, you roll a 1 or 20 on such a d20
  (`test.resolved`); and, on an effect, it ends. Each is an event the engine raises to the Trigger's own creature.
- **Only with this item** (2026-12-27), when you hit or score a Critical Hit, on the Rules tab of an Action with an attack or
  of gear: a match tag `item:{item}` (rule-elements.md). Not offered on "you deal damage": a save's damage names no Item.
- **Only if:** the "while" select. A reaction can test only a status of its own (`whileStatus`).
- **Ask first**, or always. **Once a turn** is offered on the attack and damage reactions, the only ones that read it.
- **At least N damage** (2026-12-25), when you deal damage, a creature damages you, you take damage or you drop a creature.
  In what the row then does, a formula's `damage` is that damage: `floor(damage / 2)`.
- **Costs:** a pool's id and an amount. **Who:** the other creature, you, or others or enemies within a radius.
- **Then:** a save (ability, DC, half or none), damage, healing or temporary Hit Points, and conditions or named effects
  with a duration. This is the inline `data.action`, read and written by the Action Builder's own functions.
- **Uses this Action itself:** on an Action Item, a reaction without an inline Action. The row then edits only its timing.

The timing is rebuilt whole when one of its fields changes, so a Trigger with a timing part the row does not know shows
its timing read-only; its outcome can still be edited. An unchanged form writes nothing.

**No row, because the engine has no such event for the holder:** a creature dying near you. **No row yet:** dropping to
0 Hit Points (`zero-hp` runs no Action), a declared or completed Action, damage about to be applied, another creature's
turn, "allies within", a picked creature. They stay read-only and are kept.

**Evidence:** `test/trigger-builder.test.mjs` offers a built row through the reaction provider and the automation
dispatcher, and round-trips every SRD rule list. Over the SRD items' rule lists, those with a bare `Trigger` gap went
from 256 to 55 of 1,793. Not checked in a running Foundry.

## Fourth slice: Test tab, spell slots and more templates (2026-10-14)

**Test tab** (`module/helpers/action-preview.mts`). An Action's sheet has a Test tab that dry-runs the Action
through the engine's own staged pipeline. It uses one sample target, with an AC, Hit Points and a save bonus the
user sets.
- **Dice.** Every d20 shows a number the user picks, and other dice show their average.
- **Choices.** A required choice, such as a spell slot, takes its first option.
- **Who uses it.** It runs as the Action's owner would use it now, with the owner's statistics, and its costs are
  checked against what the owner has left. An unowned Action runs as a sample creature: proficiency +2,
  spellcasting +3, every ability score 10, level 1. Its attack bonus comes from these numbers (a fixed bonus of the
  attack replaces it), and it has each pool the Action's own rules grant, full. A pool the Action spends but does not
  grant still fails. Shortcut: a pool counted by class level covers any cost.
- **Stops before commit.** Nothing is changed or spent.
- **Results.** It shows the Rules Inspector's view: rolls, attacks, saves, health changes, effects, payments and
  errors. The two share `templates/apps/resolution-detail.hbs`, and the inspector now also lists effects.
- Shortcut: there is no Scene, so range, area shape and placement are not previewed; an area is treated as
  catching the target.

**Spell slots.** A spell's Builder asks whether it uses a spell slot:
- "level N or higher" writes a resource choice for slots N through 9;
- "each slot level above adds XdY" writes `scaleDamage` on the first damage row;
- the engine already asks the caster which slot to spend;
- the choice is read back whether Foundry stores its level map flat or nested.

**Templates.** Buff, debuff (save or suffer), aura around the user, reaction (Shield) and Legendary Action join
the others.

**Evidence.**
- Node runs every pack Action through the preview: a hit and a miss, half damage on a success, full damage and
  Poisoned on a failure, a slot spell, and a builder-made area save.
- Node also runs a builder-made slot spell through the engine's own configuration preview: a 3rd-level base cast
  at 5th deals 4d6.
- Quench: the Test tab previews a natural 20 as a critical hit and changes nothing on the Actor.
- Live: Flame Burst's Test tab used QA Caster's own state. A failed save took 28 of 30 Hit Points, and the Action
  would fail because the caster had already spent their Action that turn. The Rules Inspector names the target of
  an effect it applied.

## Converted content in the Builder (2026-10-18)

- **No data loss on edit.** The sheet saves on every change, and a select whose stored value it lacks posts its first
  option. Two such losses are fixed:
  - Area shapes now include Cube and Wall, and keep any other stored shape. Renaming a converted Web no longer turns
    it into a Sphere.
  - A check's ability has a blank "the skill's own" option, so renaming a skill-only check (Chain, Manacles) no
    longer writes an ability into it.
- **The round trip.** An unchanged form gives back every converted SRD Action exactly (`test/action-builder.test.mjs`).
  Live: renaming the SRD Web and Chain check kept their definitions.
- **A rule only Advanced can edit survives (2026-10-18).** Such a rule's row showed no inputs, so any save of the
  sheet dropped it (renaming the SRD Extra Attack lost its `ExtraAttack` rule). Fixed: the row posts its kind, and
  rows match stored rules by their posted index, so a rule the form says nothing about is kept. Rules are removed
  only with the row's remove button. Live: after renaming Extra Attack, both of its rules were still there.

## Only the GM edits mechanics (2026-10-31)

The owner decided on 2026-10-30 that players may not edit their Actions or rule elements. An Item's or ActiveEffect's
`_preUpdate` refuses a non-GM's change to `system.definition` or `system.ruleElements`, written nested or dotted
(`refusePlayerMechanics`, rule-guard.mjs), and tells the player so. Since 2026-12-28 the same goes for gear's weight,
price, slot, armor and metal and a Bastion facility's kind, level, hirelings and order (`GM_FIELDS`). A player's item sheet has none of the
Builder, Rules, Test and Advanced tabs: it is the description, under what the Action does with its creature's numbers
(`itemActionLines`, the action bar tooltip's lines). The effect sheet shows a player its Rule Elements tab read-only,
with a line saying why. Names,
descriptions, equipping and the reaction setting (a flag) stay the player's.
- Creating a document is not an edit: compendium drops, level-ups and applied conditions carry their rules.
- `_preUpdate` runs on the client making the change. A player using the browser console is outside this guard, by the
  owner's standing decision not to design around it.

## The homebrew census (2026-10-18)

Every converted effect should be one a GM could build again in the item sheet's Builder and rule rows, without the
Advanced JSON. Two reporters name what they cannot show or edit:
- `builderGaps(definition)` (action-builder.mts), as dotted parts: `costs.anyOf`, `attack.weapon`,
  `effects.ruleElements.ArmorClass`.
- `ruleGaps(ruleElements)` (rule-builder.mts): a rule type with no row, or a part of one (`RollMode.domains`).
  A bare `Trigger` is one whose moment has no row; `Trigger.<part>` is a part of a shown one.
- The data model's defaults (an empty `slug`, `category: "action"`) are not gaps.

The item sheet's "Also set, edited on the Advanced tab" line lists `builderGaps`, in plain words where the language
file has them (`WILDPATH.BUILDER.Gap.*`).

`node scripts/content/homebrew-census.mjs` counts both over the SRD packs and the local book packages. It reads copies
of the books' LevelDB packs and prints only counts. Run it whenever content is converted, and close the largest gaps
until it reaches zero.

Closed first, by count:
- **Magical** (a Basics checkbox; tag `magical`).
- **A weapon's kind, base weapon and mastery**, on an attack.
- **Concentration** on an effect row.
- **Resource rows:**
  - "Starts at" (Extra Attack's empty pool), a formula: dice are rolled once when the pool is first stored (a Necklace
    of Fireballs' `1d6 + 3` beads; 2026-11-21);
  - "Empties at the start of each turn" (Multiattack's);
  - Recharge 2-6 to 6;
  - "Regains on a short/long rest" formulas (a wand's 1d6 + 1).
- **"While" on a rule row** also offers: against magic, with melee or ranged attacks, an ally within 5 feet of the
  target (Pack Tactics), and in sunlight.

Then (the second round):
- **Ways to pay.** Each cost row has an "Option" once there is more than one way to pay. Rows of one option are paid
  together, and the user pays one option (`costs.anyOf`). "Add another way to pay" starts a new option.
  - A monster's Tentacle is "its Multiattack pool, or the Action" (options 1 and 2).
- **What it refills when used** (`restores`): pool and amount rows (Multiattack refills its attacks' pools).
  An amount may be a formula with dice ("1d4 + 1"), rolled as the Action is used.
- **What it gives back to or takes from its targets** (`targetPools`, 2026-12-29): a pool of theirs or a family
  (`spell-slot`), an amount, a formula or "all", "Takes them", "Up to level", and on a save Action whether on a failed
  or a successful save.
- **A custom effect's slug** (2026-12-30, under More): the name another row's "Held by the effect" gives.
- **A check in place of a save** (2026-12-29): the Save list of an Action, a lasting area and a rule's own Action also
  offers each skill's and ability's check ("Athletics check").
- **Push or pull:**
  - a distance, "pulls toward the user instead", and "up to size";
  - on a save Action, "on a successful save instead", or "half as far on a successful save";
  - "from the center of the area", and feet added by each charge or slot level above (2026-12-25).
- **An area's height** (a cylinder's or a wall's; negative reaches down).
- **At least N targets** of a multiple-target Action ("up to three creatures").
- **Can hover**, on a speed row.
- **Choices when used (2026-10-19):** a damage row's "Or a type chosen when used, from" (a Breath Weapon's acid,
  cold, fire...), and "Which of these apply" over the effect rows: all, one the user picks (Blindness or Deafness), or one
  a die picks (2026-12-27: `draw: {choiceId, formula: "1dN"}` with one number for each effect in order, one roll for all
  targets, rebuilt as rows come and go). Advanced keeps a choice whose option brings several conditions (Divine Word), one
  about only some of the effects or about damage too, and any other draw (uneven numbers, `perTarget`, `pick`, a table).
- **Ability scores** are a rule row ("An ability score": is at least / rises by / is at most / becomes).
- **Teleport** ("Does it teleport its user?", up to N feet).
- **Skill checks** are rule-row domains ("Stealth checks"), from `CONFIG.WILDPATH.SKILLS`.
- **Items it gives** (2026-12-29): the Items by UUID, how many of each (a number or a formula), how long they last (for
  good, until its user's rest, or a time) and whether new ones end the earlier ones (`grantItems`). Those a choice picks
  are Advanced only.
- **Summon:** how many (1-20), rounds (blank: until dismissed), and concentration. Its creatures and the rest: "Forms,
  creatures and choices" below.

| Fully editable | First run | First fields | Second round (summon, skills) |
| --- | --- | --- | --- |
| SRD Actions | 1,254 / 2,529 | 1,693 / 2,529 | 2,375 / 2,529 (after 2026-10-19's new choices) |
| SRD rule lists | 793 / 1,373 | 1,283 / 1,373 | 1,308 / 1,373 |
| Book Actions (four packages) | 3,055 / 5,689 | 3,996 / 5,689 | 5,423 / 5,689 |

The largest gaps left, all sources:
- resource maximums that are formulas the row cannot show (106);
- a summon chosen when cast (`summon.choiceId`, 92);
- lasting-area triggers (72), a `ResourceCap` effect rule (55), skill-check domains in rule rows (50);
- non-slot choices (47), bonus amounts it cannot show (46), damage formulas such as cantrip tables (45);
- more targets with a higher slot (42), `ArmorClass` rules (41).

The resource row does not edit a limited extra Action's `pays` and `actions` (2026-11-07, Haste's extra action): the
census counts them as `GrantResource.pays` and `GrantResource.actions`, so such a grant is edited in Advanced only.

Live (two browsers, 14.369), on world copies of SRD Items:
- Battleaxe's Builder showed martial / battleaxe / Topple and no "Advanced" line. Choosing Vex changed only
  `attack.weapon.mastery`.
- Bane's effect lost and regained its concentration, ending with an identical definition.
- Extra Attack's pool row showed "Starts at 0" and "Empties at the start of each turn".
- An imported Aboleth's Tentacle showed options 1 (its Multiattack pool) and 2 (the Action), with no "Advanced" line.
  Setting the second row's option to 1 made one way to pay (`allOf`), and nothing else changed.
- Thunderwave's push showed 10 feet. Setting 15 changed only `push`.
- A world copy of the SRD Breath Weapon (Cone) showed "acid, cold, fire, poison, lightning" on its damage row. Blindness/
  Deafness showed "The user applies one of these" checked; unchecking removed the choice, and checking made it again.
- Armor of Invulnerability's Stealth rule showed "Stealth checks", and renaming the Item left its rules unchanged.
- Staff of the Magi: Light's summon showed its creature's UUID, the name "Light", 1 and 600 rounds. Setting 5 rounds
  changed only `summon`.

## Product Goal

Wild Path should let an ordinary GM create deeply automated homebrew without programming, JSON
editing, selector syntax, Foundry hook knowledge, or internal engine concepts.

The builder must translate familiar tabletop language into Wild Path's structured mechanics:

```text
Applies to: Melee weapon attacks
Effect: +2 Attack
```

not:

```text
RuleElement selector + predicate JSON
```

Developer/debug views may expose internals, but ordinary homebrew must not require them.

## Supported Content

The finished builder should support:

- monsters and NPCs
- spells
- weapons, armor, general items, and consumables
- features, passive abilities, active abilities, and reactions
- conditions
- resources and action-economy grants
- companion abilities
- monster abilities
- Legendary Actions and Lair Actions
- auras and persistent areas
- summons
- custom actions

These categories should share generic mechanics. A monster attack, weapon attack, spell attack,
and feature attack should compile to the same underlying action/attack definition model.

## Unified Builder

The product should have one coherent Content Builder system with reusable sections, not many
unrelated editors.

Common reusable builder components should include:

- action activation and costs
- targeting, range, and area
- attacks, saves, and ability checks
- damage and healing
- conditions and effects
- resources and resource costs
- durations
- triggers and reactions
- movement
- scaling and formulas
- choices
- summoning
- modifiers

Progressive disclosure matters: basic content should start with common fields, and only reveal
advanced configuration when relevant.

## Action Builder

The Action Builder is the central authoring surface. It should offer templates such as:

- Melee Attack
- Ranged Attack
- Spell Attack
- Saving Throw Ability
- Area Saving Throw
- Healing Ability
- Buff
- Debuff
- Reaction
- Aura
- Movement Ability
- Summon
- Legendary Action
- Lair Action
- Passive Ability
- Custom

Templates create sensible starting structures, but the resulting action remains fully editable.

## Effect, Modifier, Trigger, and Condition Builders

The Effect Builder should present familiar choices like Deal Damage, Heal, Apply Condition, Grant
Resistance, Grant Movement, Grant Resource, Create Area, Summon Creature, Grant Action, or Modify
Action Economy.

The Modifier Builder should let users say things like:

```text
Modify: Attack Roll
Amount: +2
Applies To: Ranged weapon attacks
```

The Trigger Builder should read like a tabletop rule:

```text
When: You hit with a melee attack
Then: Deal 1d6 Fire damage
```

Conditions should reuse triggers, modifiers, durations, effects, and resources rather than getting
condition-specific runtime code.

## Action Economy Integration

The builder must expose the generic action-economy foundation in user-friendly terms:

- Action
- Bonus Action
- Reaction
- Movement
- Legendary Action points
- Lair Actions
- extra unrestricted Actions
- restricted extra Actions
- additional Reactions
- custom action resources
- additional movement resources

Homebrew authors should be able to configure these without writing predicates manually. Internally,
the builder can compile restrictions into predicates and payment capabilities.

## Movement Homebrew

Users author canonical movement distances:

```text
Grant Movement: 15 ft
Mode: Flying
```

Runtime display and spending may be distance or fields depending on world settings and scene grid.
The builder must not make the author permanently choose a feet-vs-fields storage format.

## Formula and Scaling Builders

Common formulas must be visual and safe, not arbitrary JavaScript.

Supported formula pieces should include:

- fixed number
- dice
- ability modifier
- proficiency bonus
- character level
- class level
- spell level
- slot level
- resource value
- add, multiply, divide, and round down

Scaling should have dedicated UI for common cases such as spell-slot scaling, character-level
scaling, and resource maximum scaling.

Action configuration choices should compile to the same `ActionDefinition.configuration[]` and
domain-contributed choice records consumed by `module/helpers/action-configuration.mjs`. Upcasting,
alternate resource selection, optional enhancement costs, and legal damage-type substitutions must
therefore preview and resolve through the shared Action Configuration foundation rather than a
builder-only execution path.

## Validation and Rules Summary

Every major builder should provide:

- live human-readable rules summary generated from structured mechanics
- friendly validation messages tied to the relevant section and field
- no reliance on prose descriptions as the source of automation

Example validation:

```text
This action deals damage but currently has no target.
```

not:

```text
Invalid ActionDefinition
```

## Test and Preview

The finished builder needs a Test/Preview feature that uses the real resolution engine in dry-run
or transaction-planning mode.

Users should be able to choose source actors, target actors, and optional roll results, then see a
synthetic resolution summary without permanent mutation.

## Round-Trip Editing

Builder-created content must satisfy:

```text
Builder -> structured definition -> save -> reopen -> Builder
```

without losing meaning. The domain schema remains the source of truth; UI state must not become the
canonical mechanics model.

## Escape DC (2026-10-19)

A Grappled or Restrained condition row has an "Escape DC" field (`effects[].metadata.escapeDC`), which the common
Escape action rolls against. SRD fully editable Actions rose from 2,329 to 2,363. Live: the SRD Rope of
Entanglement's row showed 15, and saving 12 changed its definition.

Since wave E B15 (2026-11-23) every condition and custom effect row has the field, as any effect with an escape DC is
a hold (action-definitions.md, "Any effect can be a hold"): a homebrewer gives a Blinded or a custom Net an escape by
filling it in. A row whose DC is the save's own (`"save"`) and a removal row (Lesser Restoration) have none.

## Duplicate, Compendium, Import, and Export

The finished product should support:

- duplicate / copy / save as new
- reference existing vs create independent copy
- Foundry Compendium workflows
- homebrew packs
- schema-versioned import/export
- dependency detection
- include-dependencies workflows
- safe IDs
- no exported executable JavaScript for ordinary content

## Accessibility and UX Standard

User-facing text should use tabletop terminology:

```text
When can this happen?
Who can this target?
What happens on a successful save?
```

instead of:

```text
Trigger Predicate
Target Entity Filter
Success Resolution
```

## Release Acceptance Examples

A non-programmer should be able to create these without documentation:

- Flaming Longsword: melee attack, 1d8 Slashing plus 1d6 Fire
- Flame Burst: Action, 60 ft, 15 ft sphere, DEX save, 4d6 Fire, half on success
- Passive feature: while raging, +2 melee damage
- Triggered feature: when you hit with a melee attack, deal +1d6 Fire once per turn
- Reaction: when hit, spend Reaction, gain +5 AC for that attack
- Aura: allies within 10 ft gain +1 AC
- Custom resource: Spirit Points, maximum 2 x proficiency bonus, recover on long rest
- Monster: actions, reactions, and Legendary Action points

## Deferred Until Engine Maturity

Do not build a polished builder that creates fake or non-executable mechanics. If the engine lacks
a primitive needed by the builder, implement the reusable engine primitive first, test it, then
surface it through the builder.

This feature depends on the mature versions of:

- ActionResolver
- ResourceResolver
- ResolutionTransaction
- EventBus / trigger system
- ReactionEngine
- AreaResolver
- MovementPath and movement event/commit integration
- formula/value-expression system
- import/export and migration infrastructure

## Item and spell Actions in the Builder (2026-12-24)

The census also reads every installed book package (`modules/wildpath-*`; `bookPackages`, scripts/content/packs.mjs), as
does `gap-census.mjs`. The Builder now has fields for:
- **Tags:** school, cantrip, ritual and the three components when it is a spell; every other tag is one comma-separated
  list. A second school is a gap.
- **Concentration on the Action itself** (`concentration`), with its duration.
- **Attack:** Light, Thrown and Two-handed beside Finesse, and the kind of ammunition it fires.
- **Targets:** not hostile, not the user, the user when no one is targeted, one creature more than once, chosen within an
  area, seen by the user, creature types, alignments, largest size, and only with a condition from the user. `targeting.eligible` is
  read when it is made of "seen", creature types and alignments; any other predicate is kept and stays Advanced.
- **When it can be used** (`requires`): while the user has a condition (and not on the turn it began), on the user's turn,
  where the user can hide. Any other predicate stays Advanced.
- **Refills:** a number or a formula without dice, and "not usable while it is full".
- **Using it again ends it** (`toggle`), on a custom effect of the user's, when the Action has no attack, save, damage or
  concentration of its own (the effect's own concentration is fine).
- **Charges the user chooses to spend:** a pool, from N to M. It is one `option` choice whose options each cost that many
  (`add-cost`). Each charge above the least can add dice to the first damage or healing row, targets, or feet of area.
- **Spell slots:** the same four scalings, and "cast without a slot, at level N", which writes the `fromCast` choice the
  converted staffs have. As the `spell-slot` choice it is a cast like any other (`isFollowUp`), which Counterspell can answer.
- **A lasting area:** whom it affects, what it obscures, what kind of surface it is, Difficult Terrain, what its edge blocks, the tags of Actions
  that end it, and rows of what it does. A row has its events, how often, one damage, one condition and a save. More
  than that in its Action (custom effects, a second damage) is kept and is a gap.
- **Effect rows ("More"):** on the user instead, what ends it early, a save again when it takes damage, up to size, several
  adding up, its tags; also "only on a successful save". A condition row has "Lasts" as a custom effect's does (2026-12-27),
  unless it ends its condition. A condition's endings are written in its `metadata.endsWhen`.
- **What it ends on its targets** (`ends`): spells up to a level, effects by condition or tag, concentration, summoned
  creatures, lasting areas, only the user's own effects, and on which save outcome.
- **Smaller:** healing the user instead of the target, and targets that teleport along.

| Fully editable Actions | Before | After |
| --- | --- | --- |
| SRD | 1,103 / 2,869 | 2,228 / 2,869 |
| Book 1 | 658 / 1,496 | 1,293 / 1,496 |
| Book 2 | 900 / 1,689 | 1,426 / 1,689 |
| Book three | 604 / 1,053 | 966 / 1,053 |
| Book four | 455 / 853 | 750 / 853 |

Most of what is left is in rule rows (`effects.ruleElements.*`). Of the Action's own parts: a creature chosen when summoned
(82), an Item chosen to enchant (35), damage formulas the grammar lacks (56), a lasting area's custom effects (47), wall
sections (28) and an area's light (19).

Checked in Node only: the tests, and the tab's template rendered over all 7,960 converted Actions with its posted form
changing none of them. Not yet seen in a running Foundry.

### Changing rolls (2026-12-24)

- Rule row "Change a roll after seeing it": a `TestOffer` (rule-elements.md).
- Action Builder, "Does it roll damage dice again?": a reaction's `rider.rerollDamage`, as a number, a formula, or as many
  as the charges spent (shown once the Action has a pool of charges). Any other `rider` part is still Advanced's. The
  shorter Trigger row does not show it.

### Items, areas and the world (2026-12-25)

- On gear that needs attunement each rule row, and an Action's costs section, say whether it works only once attuned, either way
  or only before (`attunement`, 2026-12-29).
- Trigger moments "this item is equipped" and "this item's bearer attunes to it", on gear (2026-12-29).
- Rule rows "Its attunement group" (an `AttunementGroup`) and "It can't be taken off or given away" (an `Unremovable`), and the bonus
  "Attunement slots", for one group alone when it is named (2026-12-29).
- Rule rows "Its bearer controls a creature" (a `ControlCreature`; the creature's own "Gear link" is in its Companion window)
  and "A limit on companions" (a `CompanionLimit`) (2026-12-29).
- Rule row "Its creature type becomes" (2026-12-29): a `CreatureType`, a type and a subtype.
- Rule row "Who can attune to it": an `AttunementRequirement` (its `requires` is Advanced's). A magic item's sheet shows the
  attunement it needs, and armor whether it is metal (GM only).
- "Only while": by day, by night, the target wearing metal armor, nobody but the attacker near the target (2026-12-29). `itemCount`, `poolLeft` with an amount and `{from, to}`
  hours are Advanced's.
- Action Builder, a lasting area: "Placed again, ends the earlier one" (`replacesEarlier`) and "Ends when farther from its user than" (`endsBeyond`).

### The rest of the rule types, and tables (2026-12-24)

The ending "It no longer rides a mount" (`dismounts`) came with mounts (2026-12-28).

Lane "economy" (2026-12-25) added a checkbox beside the costs ("replaces one attack", `replacesAttack`), the ending "The
item is unequipped, unattuned or gone" (`itemGone`) and the Trigger moment "a creature you summoned drops to 0 Hit Points or
leaves" (`summon.ended`). A chosen number in an effect's rules (`"{{id}}"`) shows as its token and is kept as written.

Lane "what happens to a creature" (2026-12-25) added the endings "The item is unattuned or gone, not when unequipped"
(`itemLost`), "It moves into Bright Light", "It moves into sunlight" and "It ends a move out of water" (`place`), the
Trigger moments "you fail a death save" and "you succeed on a death save" (`deathSave.resolved`), and Death saves in the
cap row's list. An Action's `deathSaves`, `ends.control`, `summon.endsWhen`, an `escapeDC` of "none" and any other place are
kept as written, for the Advanced tab.

The new rule rows and `table()` (above) and "Takes a minute or longer" (`longUse`, action-definitions.md). Census:

| Fully editable | Actions before | Actions after | Rule lists before | Rule lists after |
| --- | --- | --- | --- | --- |
| SRD | 2,242 / 2,869 | 2,321 | 1,393 / 1,793 | 1,433 |
| Book 1 | 1,293 / 1,496 | 1,335 | 1,034 / 1,063 | 1,049 |
| Book 2 | 1,429 / 1,689 | 1,511 | 1,170 / 1,260 | 1,227 |
| Book three | 968 / 1,053 | 983 | 601 / 699 | 643 |
| Book four | 753 / 853 | 789 | 481 / 561 | 511 |

Checked in Node only: the tests, and both templates rendered over all converted rule lists and Actions with the posted
form changing none of them. Not yet seen in a running Foundry.

### Rows that would do nothing (2026-12-28)

The Item sheet says when a valid row or Action has no effect:
- **A standing rule on an Action** (`standingRules`, rule-builder.mts: a resistance, a sense, an aura, a bonus to Armor
  Class, saves or pools). `grantOwners` never reads an Action's rules. It is a warning on the Rules tab, not one of
  `ruleIssues`, which would refuse the save (`refuseBrokenRules`) and does not know the Item's type.
- **An Action that costs a reaction and no rule offers** (`offersReaction`, trigger-builder.mts), its own or one of its
  creature's Items'. A warning in the Builder. The reaction template writes the rule itself: an attack hits its creature,
  "Uses this Action itself".
- **An amount regained on a rest that fills the pool anyway.** Typing one for the rest under "Recovers" sets "Recovers" to
  never, unless both changed at once. What is still contradictory is one of `ruleIssues`.

A save counts for the damage and effects beside it, whichever was added first: half damage on a success, an effect on a
failure. A removed damage or healing row hands its slot or charge scaling to the first row left.

## Forms, creatures and choices (2026-12-30)

- **Creatures are dropped or picked, never only typed.** The `documents` partial (builder.hbs) is Foundry's `<document-tags>`
  with a button beside it that lists the world's documents of its type and each compendium's (`builderPick`, item-sheet.mjs).
  `creaturesOf` and `withCreatures` (builder-choices.mts) read and write such a list: one creature is the part's own
  (`formRef`), more are a `select-one` choice of the Action, as the converter writes it (`form`; option ids are UUIDs).
  An emptied list takes its choice along. A choice already there stays one, and each creature it keeps stays as stored, label and all. A list that a die or a
  search decides (`draw`, `optionsFrom`) is read-only.
- **"Does it change a creature's form?"** (`transform`): into another creature, its target's body (`formFrom: "target"`) or
  itself again (`revert`). For a form: who changes, the highest Challenge Rating, the Hit Points (`temporaryHealth`,
  `untilTemporaryHealthLost` and `hitPoints` as one question), what is taken, copied and kept (their defaults shown), how
  long, concentration and the status it has. Limits and a duration that grow with a class level, and `inPlace`, are kept
  and Advanced only.
- **"Does it summon a creature?"** (`summon`): its creatures (`summon-creature`), how many, rounds, concentration, whose turn
  (`initiative`), commanded with a Bonus Action (`controllerCosts`), uncontrolled, gone at death, the most at once
  (`limit`), its early endings and `fades`, its summoner's attack bonus and save DC (`match`), numbers added (`bonuses`)
  and rule rows for each creature (`rules`).
  - A formula for how many is written to `counts`, the same for each creature on the list; counts that differ are read-only.
  - These formulas know one more word, `castlevel` (`CAST_LEVEL`, given to parseFormula and formatFormula as `variables`),
    the level the summons adapter writes in (`summonedCount`, which the clicks for their spaces count with too): the slot's, else the summon's or the Action's own `metadata.spellLevel` (a scroll). A damage formula has no such word: its slot scaling is a field.
  - A copy of the target, a corpse that rises (`fromKilled`), a carried `area`, `replacesSource`, `variantChoiceId` and
    `system` are kept and Advanced only.
- **"What does the user choose when using it?"** (`configuration`, the rows `picks`): a question with options, one or several
  picked (`select-one`, `select-many` with `max`), and one picked at first (`defaultValue`). With none set, a required
  `select-one` opens on its first option, and the Builder says so.
  - Each option applies damage, healing and effect rows (`keepEffect`, whose `effectIds` are all the parts any option
    lists), may cost (`add-cost`), refill (`restore`) or make all damage one type (`replaceDamageType`, no `componentIds`).
    With several picked, `keepEffect` keeps what each lists; with none picked, what the options list is left out.
  - A required choice needs a pick (a `select-many` at least one, `MISSING_REQUIRED_CHOICE`); one that is not required has an
    empty first option, and its answer is then not sent.
  - `picksOf` says which choices the rows show: only those they show whole. A slot, charges, a row's damage type, "apply
    one of these effects" and a creature list have sections of their own. One that another part reads (any
    of its `…ChoiceId` keys: an enchantment's, `variantChoiceId`, a `draw`'s), that binds a value (`bindChoice`) or searches (`optionsFrom`), a number and a yes or no
    are kept and Advanced only.
  - One made here has an id `choice-N`, which is never taken for "apply one of these effects".
  - A removed row leaves every option that listed it (`forgetPart`). A label that is a language key shows its words, and
    stays a key until it is typed over (`localize`).
- **Follow-ups** (`module/helpers/builder-follow-ups.mts`).
  - A custom effect's `grantedActions` are listed on its row by name. One is added by dropping an Action Item on it or from
    the list ("Add Actions"), as a copy like gear's (`carriedAction`), and removed there. A copy is not edited in place:
    change its first Action and give it again. What the given Action's own Builder could not show counts as a gap here.
  - "Does the user do something else right after?" is `uses`: the Action (a common one, the creature's own, the world's while
    no creature has it, the one a reaction answers, or an attack with a weapon picked at use), at whom, and only after a
    miss. The weapon one makes and removes its `weapons` choice (`{{weapon}}`), kept while another part reads it. What a use
    changes on that Action (`with`) stays, and is Advanced only.
  - "It goes on with a spell already cast" is `metadata.followUp`, shown for a spell and for anything concentrated on.
  - What happens each turn is a Trigger row among the effect's rules, as before.
- **Small parts:** `attack.fixedBonus`, `spellDcBonus` (a stored 0 is shown as 0, not as empty), `controllerCosts` (one pool; more
  is Advanced only), `stabilize`, `counters`, a custom effect's `replacesEarlier`, and `grantItems.items` as dropped or picked Items.
- **Checked:** every Action of the SRD Items, creatures and classes, read into rows and written back, is unchanged. SRD fully
  editable Actions: 1,974 of 2,856 before, 2,124 after (rule lists unchanged, 1,476 of 1,920).
- **Still Advanced only:** `enchant`, a choice another part reads or that searches, what happens to an Item (`effects.item`), a
  lasting area a summon carries (`summon.area`), creatures or forms a die or a search decides, `uses.with`, other `rider`s.
