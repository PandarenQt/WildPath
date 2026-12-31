# Inventory Spaces, Access, Transfers, and Weight

**The parts up to "Carrying" are a design, not code (2026-12-27).** What exists is a creature's gear as Items, with the
rules from "Carrying" on. The pure helpers that modelled these spaces were never connected to a document or a window, and
were removed; the git history before that date has them.

Wild Path inventory is designed around `InventorySpace`: a logical place where items can exist.

## Inventory Spaces

An `InventorySpace` has:

- stable id
- label
- host reference
- access policy
- weight policy
- optional capacity
- optional parent item reference
- metadata

Spaces are not necessarily Actors. A space can represent personal inventory, a backpack, a shared
party chest, a vehicle cargo hold, a bag-style extradimensional space, or a custom homebrew space.

## Access vs Ownership

Owning or hosting a space is different from accessing it.

Examples:

- an Actor hosts their personal inventory
- a carried item grants access to a linked bag space
- a key item grants access to a remote vault
- two actors access one shared party space

Access grants preserve provenance so removal/transfer can revoke only the correct access.

## Containment vs Access

Containment and access are separate graphs.

An item can grant access to a remote space without containing that space. A physical container can
also contain a nested space. Cycle prevention applies to containment, not mere access.

## Access Grants

Access grants describe:

- target space
- grantee or grantee policy
- operations (`view`, `deposit`, `withdraw`, `manage`)
- active state
- predicate
- source/provenance

A holder/carrier policy lets access follow an item when it is transferred.

## Shared and Private Spaces

Separate item instances can point to separate private spaces. Multiple items can also explicitly
link to the same shared space. Shared contents remain one authoritative storage space, not copies
per accessor.

## Weight Policies

Inventory weight separates:

```text
contents weight
who receives propagated weight
whether contents weight propagates at all
```

Supported policy modes:

- `track-and-propagate`
- `track-independently`
- `track-but-ignore-for-carrier`
- `ignore`

This supports ordinary carried storage, independent chests, bag-style spaces, and no-weight spaces
without hardcoding item names.

Multiple accessors do not multiply weight. Weight propagation is explicit policy, not a side effect
of access.

## Capacity

Capacity is independent of weight propagation. A space can track a 500 lb internal capacity while
contributing none of its contents to a carrier.

Limits are a maximum internal weight and a maximum item count, as safe `ValueExpression`s.

## Transfers

Transfers are planned before commit:

```text
plan: validate access, quantity, capacity, containment
-> commit
```

Planning does not change anything. Partial stack transfers and stack merging use a stack key, not display names.

## Cycle Prevention

The design rejects self-containment and recursive containment cycles, such as putting a bag into
its own contained space or into a descendant contained space.

## Foundry Boundary

A repository adapter would load and save, list contents, resolve references and commit transfers as one transaction.
Domain code should not directly manipulate arbitrary Foundry storage documents.

## Putting armor on (2026-12-28)

In an encounter a player's Shield takes the Action, on its creature's own turn, to equip or unequip, and body armor (minutes
in the rules) can't change (`donningOf`, `helpers/combat.mjs`, asked by the sheet's Equip). Giving away what
it wears costs the same (`payDonning`: Give, and a drop on another sheet of the same player). Weapons and other gear are free,
and so is everything outside an encounter and for the GM.

## Carrying (2026-10-21)

The world setting **Carrying** (`encumbrance`, `helpers/carrying.mjs`) decides what a character's load does. Its
carried weight (`carriedWeight`, also the sheet's "Carried") is every gear Item's quantity × weight, equipped or not, its
coins at 50 to a pound, and each object that is only Actions (a weapon, a potion) by the optional `flags.wildpath.weight`
the converter writes beside its price. Such an object counts once however many Actions it has (a Longsword and its
two-handed attack); natural weapons and Actions that gear grants weigh nothing.
- **Carrying capacity (2024, the default):** its Might score × 15 lb, times its size's factor by its prototype Token's
  width (Tiny ½, Large ×2, Huge ×4, Gargantuan ×8). Carrying more, its Speed is at most 5 feet (a `movement`
  ResourceCap of 5), as for dragging, lifting or pushing more than that.
- **Variant encumbrance (2014 PHB):** over 5 × Might it is Encumbered (−10 ft on every Speed); over 10 × Might Heavily
  Encumbered (−20 ft, and Disadvantage on Might, Agility and Fortitude attack rolls, saves and checks). Over its
  capacity, the 5-foot cap too.
- **Off:** the weight is shown, and nothing follows.
- **In a form** that gives it another Might (Wild Shape, Polymorph), its load does nothing, as when the setting is off: what
  it carries is part of the form.
- **Unburdened:** a character with a `carrying.unburdened` Modifier above 0 gets neither the 5-foot cap nor the
  variant's Speed penalty, though Heavily Encumbered's Disadvantage stays; its load records `unburdened: true`.
- **More or less capacity (2026-12-29):** `carrying.capacity.multiplier` Modifiers multiply the capacity (and the variant's
  steps), after its size; `carrying.size` still counts it as sizes larger.
- **Unhindered by armor:** any creature with an `armor.unhindered` Modifier above 0 (`system.armorUnhindered`, load or
  none) has `keptItemRules` drop the `speed` Modifiers of the Heavy Armor it wears that are not a fixed bonus (the
  Strength penalty; a magic +10 stays). The converter reads "your Speed isn't reduced by ..." into one Modifier holding
  each domain its clause names: carrying or encumbrance, Heavy Armor (Boots of Striding and Springing, both).

Its load (`system.carrying`) is worked out in data preparation after the ability scores; its rules join the
character's own as a "Carrying" source (`grantOwners`), so the Rules Inspector shows them. Only characters: a stat
block's Speed is its own. The sheet shows "Carried: 200 / 150 lb" and what the load does.

Live (14.369): a Might 10 character carried up to 150 lb; a 200 lb anvil made its Speed 5 ft, and 40 lb gave 30 back.

## Coins, prices and crafting (2026-10-22)

A character has coins (`system.currency`: pp, gp, ep, sp, cp; shown with its gear), and gear a price in gold and a
rarity (`system.price`, `system.rarity`; the converter's from dnd5e, also kept in the flags of an Action standing for an
item with no gear, as an SRD Longbow or a Potion of Healing does). Gear may be a day's food or water for a journey
(`system.supply` "food" or "water", `system.supplyPerDay`, 2026-12-29: combat-timeline.md, "Supplies"), and
`system.campSupplies` what one is worth to a Long Rest (combat-timeline.md, "Camp supplies"),
`system.dip` the damage type a weapon can be dipped in it for, while it is equipped (action-definitions.md, "Dip"). The GM's "Share Coins" tool among the Token controls
(`applications/share-coins.mjs`, 2026-12-27) splits a find among the player characters ticked (`splitCoins`: each kind
evenly, the rest carried down as smaller coins) and adds it to each purse, all or none (`writeInOrder`).
`helpers/crafting.mjs` holds the 2024 rules:
- a mundane item takes raw materials worth half its price and a day's work for each 10 GP of it;
- a magic item its rarity's days and gold (Common 5 days, 50 GP; Uncommon 10, 200; Rare 50, 2,000; Very Rare 125,
  20,000; Legendary 250, 100,000), half of each for a consumable; a Spell Scroll its spell level's (1 day and 15 GP for
  a cantrip to 120 days and 50,000 GP at 9th);
- paying takes the coins the character has, the largest first, and breaks its smallest one left only for what they can't pay
  exactly, its change in the fewest coins (no ep); the other coins stay as they are (`spendGold`).

The GM's "Craft for a character" button on an item's sheet asks which player character crafts it, spends the materials
from its coins (or says it can't pay), gives it the item, and says in the chat how many days it worked. shortcut: without a
recipe the tool proficiency, formula and rare ingredients are the GM's to check; the days are not taken from anyone's calendar.
Live (14.369): a character with 30 GP crafted the SRD Longbow: 5 days, 25 GP; it had 5 GP and the Longbow after.

**Recipes and harvesting (2026-12-29).** `helpers/recipes.mjs`; both are optional and null by default.
- `system.recipe` on an object (gear, or an Action standing for one):
  `{components: [{item: "Frost Gland", quantity: 2}], check: {ability?, skill?, tool?, dc}, days?, cost?, spoils?: true}`, each
  part optional. Components are any gear by its identifier or its name, counted over all its stacks; attuned gear is not
  taken. Crafting takes them with the gold. The check is rolled first (an ability or a skill, a tool's proficiency counts);
  a failed one makes nothing, and uses up components and gold only with `spoils`. `days` and `cost` replace what its price or
  rarity gives for crafting, never what it is sold at. A Bastion's facility takes the components when its work is done, waits
  while they are missing, and rolls no check: shortcut, its hirelings are skilled; upgrade when a table wants theirs rolled.
- `system.harvest: {ability?, skill?, tool?, dc}` on gear a stat block carries: part of the creature while it lives, then listed
  by Search with its check but not its DC. The GM's client rolls for the taker, once for each different check; what fails is ruined, and what is taken loses its `harvest`: it is an object like any other.

Beside it, "Buy for a character" (2026-12-27) spends the item's price and gives it. An item with no price costs twice what
crafting it takes (`buyPrice`: 2024 Common 100 GP to Legendary 200,000, half for a consumable); one with no rarity
either, or an artifact, is refused. The coins are put back when the item can't be made (`writeInOrder`). An item bought
or crafted from a compendium keeps its `compendiumSource` (`newItemData`), by which its granted Actions are found.
shortcut: only ammunition is sold by its stack (20 Arrows); anything else one at a time.

**A weapon comes with all its attacks (2026-12-27).** A weapon is often several Items in its compendium (Dagger and Dagger
(Thrown), Spear's three), each with the full price. Dropped on a sheet, bought or crafted, one brings the others for one
price (`wholeObject`): the Items of its pack with the same `flags.wildpath.source.id` whose source type is `weapon` and
whose name is the same without its brackets, as a renamed copy (a Frost Brand made from the Longsword) keeps the source id
but is another weapon. The spells it casts (`source.castBy`, that name: a Staff of Healing's) come too, and taking one of
them brings the weapon. Those its gear brings (`flags.wildpath.grants`: a Sun Blade's attacks, a Staff of Fire's spells) are
left to it, so taking one of them gives the gear.
Other kinds stay one Item, as variants share a source (Elemental Gems). A weapon in the Items directory, not a compendium,
comes alone.

## Handing gear over (2026-12-27)

An object dropped on a creature's sheet from another creature the user owns is moved, not copied
(`receiveItem`, `applications/hand-over.mjs`, a vehicle's sheet too): the copy is made first, and the original deleted only once it exists, with
`{wildpath: {ended: false}}` (no ending of its enchantments). A stack moves whole. An object (`isObject`,
`helpers/crafting.mjs`; it also decides which sheets offer Craft and Buy) is gear, or an Action with a price in its
flags (a Longsword, a Potion of Healing) or a weapon category in its attack (a weapon made by hand, a stat block's Pact
Blade), but not one gear or an effect brought. Anything else (a feature, a spell, a natural attack, an Action its gear
brought) is copied as
before, as is what comes from a compendium or the Items directory (a weapon with its other attacks, above).
- One object may be several Items (Longsword and Longsword (Two-Handed), a Staff of Healing's attacks and spells): the
  giver's others go too, one of each (`otherForms`): those converted from the same source Item
  (`flags.wildpath.source.id`; for a spell it casts, the object's name, `source.castBy`) and those sharing its pool
  (`kinOf`). An Item with the name or `compendiumSource` of one already going is another copy, so a second Longsword
  stays. shortcut: variants of one source Item (Elemental Gems) go as one object.
- What is left of its pools (a wand's charges, a drunk potion's use, a Necklace of Fireballs' rolled beads) goes with it
  (`carriedPools`): the giver's stored pools that the moved Items and the Actions they brought grant (`ownPools`) are
  stored on the receiver before the first Item is made (`WildPathActor#addPools`), so nothing starts full or is rolled
  again. They are dropped again when nothing is made. A pool nothing refills (a potion's one use) stays with the giver
  while it keeps another Item granting it, active or not (a ship's cargo), so of two Potions of Healing, one drunk, the
  one handed over is fresh.
  shortcut: a pool is the creature's, not the Item's, so two wands of one kind share their charges: a receiver that
  already has that pool keeps its own count. Upgrade when Items carry their pools.
- shortcut: a player can't give to a creature they don't own; the GM drags it. Upgrade: a Give button through the GM.

## Actions dropped on gear (2026-12-27)

A GM who drops an Action on a gear's sheet adds a copy of its data to the gear's `flags.wildpath.grantedActions`, the list a
Spell Scroll's and a held spell's entries are in (`WildPathItemSheet#_onDropDocument`), without its `_stats` and without
the `grantedBy`/`grantedByEffect` it had. `WildPathItem#_onCreate` makes the listed Actions on each new holder; on gear a
creature already has, the sheet creates or deletes that one Action only, as running the whole grant again would double the
others. A removal finds it by its definition id and name. An Action edited on its creature does not change the gear's copy.
Refresh items leaves such an Action alone, though its creature's stat block has the spell it was copied from.
The Actions of a compendium gear's `grants` are not in this list, and the sheet says so.

## Spell Scrolls (2026-10-21)

A GM makes a Spell Scroll from any spell's Action (its item sheet's "Make Spell Scroll"): gear named "Spell Scroll
(<spell>)" that carries its own Action (`flags.wildpath.grantedActions`, created on whoever holds it, as a compendium
gear's `grants` are). That Action (`helpers/spell-scrolls.mjs`):
- casts the spell at its own level with no slot, with the scroll's save DC and attack bonus (2024 DMG: DC 13 and +5 for
  cantrips to 2nd level, up to DC 19 and +11 at 9th; `attack.fixedBonus`, an optional attack field an item's own "+5 to hit" fills too, replaces its
  reader's ability, proficiency and `attack.weapon` Modifiers. Those on `attack` and `attack.ranged` or `attack.melee` still
  count (Bless, Exhaustion), and on a spell attack those on `attack.spell` too: a Wand of the War Mage, 2026-12-28, Q167 (a)); its DC is also that of a save its effects give (Irresistible Dance's repeat, Dragon's Breath's Exhale),
  and its reader's `dc.spell` bonus never raises it (`spellDcBonus: 0`, 2026-12-27);
- can't be read by a creature that casts no spells; one whose highest spell level is below the spell's first rolls
  Arcana (the owner, 2026-12-29; the 2024 text has its spellcasting ability), DC 10 + the spell's level, and on a failure the spell fades (`Item#use`);
- needs no components (the owner, 2026-12-06; the scroll's own text waives only the Material ones), so Silenced doesn't
  stop it and Counterspell doesn't answer it. A scroll made before that drops them as its Action is prepared;
- once read, the scroll crumbles: one fewer, and gone with its Action at none.

Only a character with the spell on one of its classes' spell lists reads it (2026-10-22, `onSpellList`): each converted
spell carries `metadata.spellLists`, the class (and subclass) lists dnd5e's spell list pages put it on (SRD, and a
book's own pages); a spell on no list (homebrew) any spellcaster reads. A third caster (Eldritch Knight, Arcane
Trickster: a subclass whose spellcasting progression is `third`) reads from the Wizard's list. A creature that is not a
character is not checked (a stat block's spellcasting has no class). A check closed unrolled (physical dice) keeps the
scroll, unread (2026-10-23).

**Who reads one (2026-12-29).** The `scrollReaders` world setting: `classList` (the default, the rule above), `caster` (any
creature with a spellcasting ability, whatever its lists) or `anyone`. The check for a spell above its reader's own stays in
all three. With `anyone`, a creature with no spellcasting ability has no spells of its own, so it checks for every scroll but
a cantrip's, and casts with Intellect (`SCROLL_ABILITY`, `withGrantedCastingAbility`): a spellcasting modifier
in the spell reads it.

Live (14.369): a non-caster couldn't read a Guiding Bolt scroll; a 1st-level Wizard read it (1d20 + 5) and it crumbled;
a Hold Person scroll's DC 12 check failed (8), and the scroll was gone.

## Identification (2026-10-21)

Gear may be unidentified (`system.identified: false`, a new optional field, true by default), with what it looks like
(`system.unidentified.name`, `.description`; the converter keeps dnd5e's). Its players then see only that: the gear's
name and description, and the names of the Actions it brings (`WildPathItem#prepareDerivedData`, on their clients only;
nothing stored changes). Without an unidentified name it is "Unidentified item". The GM sees everything, and decides
when it is identified (the item sheet's Identified box; the unidentified text is on its Description tab): Identify, a Short Rest's study, or using it. Live (two browsers,
14.369): Player1 saw "Plain Wand" for a GM's unidentified Wand of Secrets and its Action, and its real names once the GM
identified it. The player's sheet disables the name and description it shows then (`lookOnly`, 2026-12-27): its form, sent
on any other change, would have stored them over the real ones. Nor do that sheet and the actor sheet's row say its range,
attack bonus or damage (`itemActionLines`).

An object that is an Action (a potion, most magic weapons) has the same two optional fields (2026-12-27;
`identificationFields`, no migration: one stored before is identified). `hiddenBy` (effect-sources.mjs) says which Item
hides another: itself, or the one that granted it. Its GM's box shows on any object (`isObject`), and a change of it is
written to the object's other Items (`otherForms`: a dagger's thrown attack, a staff's spells). The GM's client writes the
cards from the real Item, so `actionDefinitionFromItem` gives a hidden Item's definition its unidentified name, as label
and wherever a part of it is named after the Item (`withHiddenName`); definition and status ids stay. An Action a Trigger
carries goes through `carriedAction` for the same, its label keeping its bracketed part so two options stay apart
("Old Sword (Cut Off a Head)"). Of two alike objects, `otherForms` pairs rows by their order on the creature. A player's client
also shows its pools under that name (`WildPathActor#hiddenPoolNames`; the stored label stays), and its sheet of the Item
has only the Description tab. Its tooltips give its shown name and text alone
(`#describe` in action-bar.mts, `itemActionLines`, `gearFacts`). Its image, the odds on its bar button, and an effect that landed before it was hidden still show.

## Ammunition (2026-10-21)

A weapon with the Ammunition property names what it fires (`definition.ammunition`: "arrow", "crossbowBolt",
"slingBullet", "blowgunNeedle", "firearmBullet"; the converter reads dnd5e's `system.ammunition.type`). Its character's
gear of that kind (`flags.wildpath.source.subtype`) supplies it (`adapters/foundry-v14-ammunition.mjs`):
- An attack with none left is refused ("Out of ammunition for that weapon.").
- Each attack spends one on the authority, after it resolves. In combat it is counted on its creature
  (`flags.wildpath.ammunitionSpent`, by Item).
- Modifiers on `ammunition` change how many one attack spends (2026-12-29), as its tags select: -1 spends none (one must
  still be there to fire), +2 spends three, over several stacks if needed. Too few left refuses the attack. At -2 or
  lower none is needed or fired, as the weapon makes its own (an Energy Bow): the pieces its creature carries keep their
  magic to themselves (2026-12-30).
- When the combat ends, the active GM is asked whether its creatures recover half of what they spent (2024: a minute's
  search, rounded down); the count is cleared either way.
- Only characters: a stat block's attacks need none.

Live (14.369): a character's Longbow shot spent its one arrow, and the next shot was refused.

**Magic ammunition (2026-12-05, gap cluster fw-ammo).** A magic piece is a stack of ammunition gear with a binding (an
Item enchantment, below: Ammunition +1, Ammunition of Slaying), so its rules count only while the stack is equipped.
- **Which piece a shot fires** (`firedAmmunition`): its character's equipped gear of that kind first, else the first
  with some left. Equipping a magic stack is how its character readies it. The shot spends that piece.
  A magic stack not equipped says so in its row on the character sheet (`idleMagicAmmunition`), but not to a player who has yet to identify it.
- **The piece on the shot.** `actionCombatStatistics` gives the attack the piece as a weapon of its own: its tags gain
  `weapon:<piece id>` and `enchanted:<key>` for each working binding on the piece, and `attack.ammunitionId`, which
  `attackEventTags` turns into `weapon:<piece id>` on the attack's hit, miss and damage events. A binding's own rules
  on `weapon:{{host}}` (Ammunition +1's attack and damage bonus) therefore count on the shots that piece fires, beside
  the bow's own. Before, a binding on a stack of arrows did nothing.
- **The piece's rider.** A binding's rules may hold a hit rider: a reaction Trigger carrying its Action (`data.action`)
  on `attack.hit` matching `{sourceTokenId: "{self}", tagsAll: ["weapon:{{host}}"]}`. The reaction provider reads an
  Item's working bindings' rules beside its own (`itemRules`, through hostedRules), so the rider answers that stack's
  hits alone, only while the binding works, and is never an Action Item to use by hand. Ammunition of Slaying's binding
  for each creature type gives its DC 17 save for 6d10 Force (half on a success), gated on `{equals: {path:
  "targetType", value: <type>}}`. A homebrew piece composes the same parts: any save, condition or damage Action as the
  rider, any predicate.
- **One piece.** An enchantment effect's `lostOnHit: true` (kept on the binding's flag) makes the binding one magic
  piece in its stack: "once it hits, it is no longer magical". A shot from that stack that hits deletes the binding (its
  rules and rider with it); the piece is counted for recovery as any other, now mundane. shortcut: a miss leaves the
  binding, so the stack's next shot is the magic piece again instead of waiting for its recovery; upgrade when recovery
  can move pieces between stacks.
- **The converter** reads dnd5e's ammunition consumables (`system.type.value: "ammo"`). Its enchant Action uses itself up
  as it binds (an item row `destroysOwn`: one Item, one piece, one binding). A passive save the enchant activity brings
  along (`riders.activity`) becomes each binding's rider (`ammunitionRiders`, `ammunitionRiderRule`), typed by a creature
  type ending the binding's name; "is no longer magical" or "becomes nonmagical" sets `lostOnHit` (`pieceLostOnHit`).
  SRD: Ammunition of Slaying (was noted by hand) and Ammunition +1, +2, or +3. shortcut: a typed rider's piece loses its
  magic on any hit, where Slaying's text keeps it on a creature of another type (noted by hand); upgrade when the loss can
  read the creature hit.
- shortcut: a reaction's attack (rare with a ranged weapon) carries its piece but spends none, as it spent none before;
  upgrade when a reaction's ammunition must be counted.

## Item enchantments (2026-10-20)

An Action with `enchant` puts an effect on one of its creature's Items: an Artificer's infusions, from Tasha's, through
the local book module.
- **Choosing the Item.** Its configuration has a `gear` choice (`optionsFrom: {type: "gear", kinds}`). It lists the
  creature's weapons (gear granting an attack, or a weapon that is its own attack Action, as an SRD Dagger is), armor
  (or armor of a category: `light`, `medium`, `heavy`), Shields, stacks of ammunition (`ammunition`), gear that is no weapon,
  armor or Shield (`other`, ammunition too: what a ring's or a wand's template goes on), or any of these with no kind. Magic ammunition and Oil of Sharpness's ammunition
  offer only ammunition: an empty list let them take, and use up, any Item (2026-12-30). `notBases` (a list of base item
  identifiers, the Item's `flags.wildpath.source.identifier`) leaves those out: Mithral Armor's `["hide-armor"]`. `bases` offers
  only those: Elven Chain's `["chain-mail", "chain-shirt"]`, and `melee: true` only weapons with a melee attack (Flame Tongue's "Any Melee Weapon").
  An Item with no base identifier (one made in the world) is
  offered with either.
- **The effect.** The active GM creates it on that Item once the Action completes
  (`adapters/foundry-v14-enchantments.mts`).
  - It is `transfer: true`, so whoever holds the Item has its rules. A copy given to another creature keeps them.
  - It counts only while the Item does: equipped, and attuned when it needs it (`itemEffectSuppressed`, read by
    `WildPathActiveEffect#isSuppressed`). A binding that needs attunement of its own (`enchant.attunement: true`, below)
    is made with `flags.wildpath.enchantment.attunement: "required"` and gives nothing until attuned (2026-11-21, Q43).
  - `{{host}}` in its rules becomes that Item's id when they are read (`hostedRules`). A weapon's bonus is therefore
    `weapon:{{host}}`, that weapon's attacks alone.
  - A weapon whose attacks are separate Items (Longsword and Longsword (Two-Handed), a Spear's three) is one weapon
    (2026-12-27): each attack has `weapon:<id>` and `enchanted:<key>` for every form (`weaponForms`, helpers/combat-statistics.mjs:
    the top-level weapon Actions of one `flags.wildpath.source.id`), so the bonus counts on all of them. Of two
    Longswords the first goes with the first two-handed attack and the second with the second, so neither has the
    other's bonus. The choice lists such a weapon once.
- **What a binding carries besides rules (2026-12-05, gap framework 3).** Each `enchant.effects` entry may also have, both
  validated with the Action and kept on the binding's flag (`flags.wildpath.enchantment`) by the adapter:
  - `trained: true` (2026-12-28): whoever wears the Item counts as trained with it (Elven Chain; `untrainedArmor`). A magic
    armor that is its own gear has it as `flags.wildpath.trained`.
  - `dropsRules: [{type, domain}]`: the Item's own rules of that rule type whose `data.domains` hold that domain count
    for nothing while the binding works (not disabled, not `itemEffectSuppressed`): `keptItemRules`
    (helpers/effect-sources.mjs), read through the creature's `itemRules`, so statistics, roll modes and every other
    grant see the Item without them. Mithral Armor's `[{type: "Modifier", domain: "speed"}, {type: "RollMode", domain:
    "check.stealth"}]` takes away an armor's Strength speed penalty and Stealth Disadvantage; a homebrew "feather-light"
    rune can drop the same, or any other rule of its Item's own. shortcut: an Antimagic Field does not give the dropped
    rules back (the read stays flag-only so it cannot recurse through `Suppress`).
  - `lostOnHit: true`: the binding is one magic piece of ammunition, ended by a hit from its stack ("Magic ammunition",
    above).
  - `grantedActions`: Action Item data, as a custom effect's (action-definitions.md, "Actions an effect gives"). They
    are the Item's holder's: made as the binding lands on a held Item (`WildPathActiveEffect#_onCreate`) and as the Item
    reaches a new holder (`WildPathItem#_onCreate`, since V14 runs no `_onCreate` for the effects made with it), by
    `effectGrantedItems`, each flagged `grantedBy` (its Item: they leave with it, as its own Actions do) and
    `grantedByEffect` (the binding: they leave when it ends or is replaced; matched with `grantedBy` too, as a copied
    Item keeps its effects' ids), and `requires` a working binding of its key on that Item
    (`enchantedItems.<item id>.<key>`, beside the creature-wide `enchantments.<key>`), so they grey out while that Item
    is unequipped or unattuned, though another of its Items has a binding of the same key. A `fromSource` save DC is the
    binding's creator's (`enchantment.creatorRef`: an infusion's artificer). A homebrew infusion giving its boots a
    teleport, or its armor an attack, is this data. shortcut: `"{{level}}"` in them is 1 (a binding has no level).
  - Uses: a binding's `GrantResource` already counts as its holder's while the binding works (its rules are read with
    the creature's effects), so an infusion's charges are its `ruleElements`.
- **Level and limit.**
  - Its creature's class level picks the effect: Enhanced Weapon is +1, and +2 from artificer level 10.
  - `flags.wildpath.enchantment {key, creatorRef, at, tags}` names its creator. A new one with the same key replaces the
    Item's. `tags` (since wave D B11) are its Action's and the granting gear's source tags, which a `Suppress` reads
    (rule-elements.md); one bound before them counts as `spell` with a `spellLevel`, else `magical`.
  - Past `limit` (Infuse Item's infused-items table), the creator's oldest end, wherever their Items now are.
  - Its `effect.ended` Triggers run on its creator when it ends, including when its Item is deleted or it ends past
    `limit`; a replacement on its Item, a hand-over and a copy going (one in the sidebar, or while another lives on)
    are no endings (wave D B17, rule-elements.md).
- **On the sheet.** An inventory row, and a weapon Action's row (an SRD Longsword), lists the Item's enchantments, each
  with an End control and, when the binding needs attunement, an Attuned toggle. An attuned binding counts toward its
  creature's attunement limit as an attuned Item does (`attunedCount`). That limit is 3 plus its `attunement.max`
  Modifiers (and `attunement.max.<group>`'s for one `AttunementGroup`, rule-elements.md): an added slot is untyped (Use Magic Device: +1), and a limit raised to N (Magic Item Adept, Savant, Master) is
  modifierType `upgrade` +(N - 3), so only the highest of those counts (gap read-effectchange). `upgrade` is a registered
  typed Modifier type (`WILDPATH.MODIFIER_TYPES`), and the base 3 is `ATTUNEMENT_SLOTS` (helpers/effect-sources.mjs), read
  by the sheet and the converter alike. Shortcut: an added slot still adds on top of a raised limit (Use Magic Device
  and Magic Item Master: 7, where dnd5e's add-then-upgrade gives 6).
  An enchanted Item dropped from another creature its user owns is moved, not copied, as any object is ("Handing gear
  over", below). Attunement belongs to a creature:
  an Item or binding that arrives attuned from a drop needs attuning again (`unattunedOnArrival`, Q107 (a)'s default), and
  a new binding always starts unattuned, so
  moving a template to another weapon needs attuning again too.
- **Converter** (`itemEnchantDefinition`):
  - A dnd5e enchant activity's `system.magicalBonus` becomes an attack and damage Modifier on `weapon:{{host}}`, and
    `system.armor.magicalBonus` becomes AC.
  - "+2 when you reach 10th level" sets the level ranges.
  - The Item whose uses it spends (Infuse Item) is its limit and key.
  - Any Item's enchant activity converts so (2026-10-21), not only infusions: a magic item template (Armor of
    Resistance, Shield +1, +2 or +3) is the Action that makes an Item of its kind that magic item. Its several options
    with no level between them are a choice (`enchant.optionChoiceId`, the chosen effect's index), and each brings
    the effects its option names (`riders.effect`: Armor of Resistance's Acid Resistance). A magic bonus may be added
    or raised to (`upgrade`).
  - A template whose enchant dnd5e left with no activation (Armor, Weapon or Wand of the War Mage +1/+2/+3, Vorpal
    Sword, Armor of Vulnerability, Dragon Scale Mail) is that Action too (2026-10-31, `templateEnchant`): before, it was
    only a "passive" note. One that changes nothing the rules read stays narrative. One dnd5e gives no change for takes its
    rules from its text (`ENCHANT_TEXT_RULES`: Adamantine Armor's `no-critical` on `attacked`).
  - Its riders with rules come only with the enchantment: they are no longer also the gear's own passive rules, which
    gave Armor of Resistance all ten Resistances at once and the Wand of the War Mage +6. A rider with no rules (Demon
    Armor's Abyssal, a language) stays the gear's.
  - An Action that binds an enchantment (`enchant`) costs no Action outside combat (Q168, 2026-12-28: `withFreeBinding`), and
    its Action in one or while its creature can take none (Unconscious). Its other costs stay: a use, a slot, a Bonus Action.
  - A template makes one Item at a time (`enchant.limit` 1: using it again moves the enchantment), and suits what its
    name says: a magic Shield a Shield, a magic armor (or mail) armor, a magic weapon a weapon. shortcut: a weapon's
    category (Vorpal Sword's martial melee weapons) is not narrowed; Ring of Resistance and the Wand of the War Mage
    may pick any Item, so pick the ring or wand itself.
  - Its changes that take away an armor's drawbacks (`enchantmentDrops`: `system.strength` brought down or set to 0, and
    `-stealthDisadvantage` added to `system.properties`) are its effect's `dropsRules` (2026-12-05), so the SRD Mithral
    Armor binds one armor (limit 1) and drops its Strength speed penalty and Stealth Disadvantage. shortcut: its other
    riders (Radiant Weapon's reaction) and the new name are by hand. Its "Any Medium or Heavy" is its gear choice's
    `kinds: ["medium", "heavy"]` (`armorCategories`: an armor category a `gear` choice may name, beside `armor`); its
    "Except Hide Armor" is `notBases: ["hide-armor"]` (`exceptedArmor`, 2026-12-06). Named armor ("Armor (Chain Mail or Chain
    Shirt)") is `bases` (`namedBases`, 2026-12-28), and named weapons ("Weapon (Maul or Warhammer)") too, by their attack's `weapon.base` (2026-12-30).
    Attunement is read (below).
  - A magic item made from a base item is a template too (2026-11-14), when dnd5e leaves its enchant no activation and it
    is no restatement of the document (`restatesItself`: Dwarven Plate): one enchant whose `riders.activity` names every
    other activity of the weapon or equipment (Giant Slayer, Luck Blade, Nine Lives Stealer, Sword of Wounding, Hammer of
    Thunderbolts, Rod of the Pact Keeper), or a feature's lone enchant restricted to a weapon or armor (Blessing of Weapon
    Enhancement). An activated one (an infusion's `longRest`, Sacred Weapon's `special`, an Oathbow's Action) is not.
    Its other activities stay their own Actions. Its riders ride it, so a Rod of the Pact Keeper is +1, +2 or +3, not all
    three at once on the rod, and Luck Blade's +1 to saves comes with its weapon.
  - On a template, a later enchantment whose own changes only add to the name (Hammer of Thunderbolts' Giant's Bane) is
    an add-on its text conditions: not a choice, and noted by hand with what it brings along.
  - A rider's change that converts to nothing is noted on the Action (a rider with no rules at all stays its holder's,
    noted there).
  - A template's text may add rules (`ENCHANT_TEXT_RULES`): Giant Slayer's 2d6 and Dragon Slayer's 3d6 of the weapon's
    type when the attack's `targetType` is a Giant or a Dragon. Giant Slayer's "Attack vs Giant" is dropped for it.
  - dnd5e's critical damage bonus (an enchantment's `activities[attack].damage.critical.bonus`, or a weapon attack's own
    `damage.critical.bonus`) is extra damage with `natural: 20` (rule-elements.md "Only on a high d20") when the
    document's text says "roll a 20 on the d20 ... an extra N <Type> damage" in one sentence (2026-11-16,
    `naturalTwentyRule`): its amount dnd5e's, its type the text's, the creature types "if it isn't a Construct or an
    Undead" spares left out, on `weapon:{{host}}` for an enchantment and as the attack Action's own rule otherwise (its
    id the item's). Sword of Life Stealing and Sword of Sharpness are so templates (free to bind, owner
    question Q43, by `ACTIVATIONS_BY_HAND`), Mace of Smiting's two attacks, the Axe of the Dwarvish Lords' and Wave's carry it. A bonus the text does not
    confirm (Blade of Disaster's on any Critical Hit) is noted; Vorpal Sword's 30 is one of its two offered options on a
    20 (wave E C4). What else their text does on a 20 (Life Stealing's Temporary Hit Points, Sharpness's Exhaustion, the
    Mace's destroyed Construct) is an inline hit rider on that 20's `extra:` tag (wave E C4, content-packs.md "Hit
    riders"); the Mace's plain attack gives 7 even against a Construct (Q86).
  - A save or damage activity an item's text gives on its hit, carried by a template enchantment with extra damage
    (Sword of Wounding's save), answers only the hits that damage rode: its trigger matches `tagsAll: ["extra:<rule id>"]`,
    the tag `attack.hit` carries for each extra damage rule that applied, so only the enchanted weapon's hits. The extra
    damage is any the enchantment puts on its Item: its changes', its riders' or its text's (`ENCHANT_TEXT_RULES` or
    `typeExtraDamage`, so a Giant Slayer's would answer only hits on a Giant). It is automatic (`reactionPolicy: "always"`) when it spends nothing.
    Any hit rider can answer "a hit that carried rule X". An enchantment with no extra damage has no such key; the engine
    now gives every weapon attack's events `weapon:<id>` and `enchanted:<key>` (wave E B6, rule-elements.md), so a
    binding's rider can answer "a hit with this weapon" alone, on `weapon:{{host}}` (`enchanted:<key>` would let two
    bindings sharing a key both answer either weapon's hit). shortcut: the converter does not write it yet, as the
    reaction provider does not read a Trigger inside a binding; slice C4's slaying riders (Nine Lives Stealer's Life
    Stealing, Giants' Bane, Vorpal Sword) ride the template's Action Item on `enchanted:<key>` instead (rule-elements.md),
    and Life Stealing's own Item stays its own costed Action.
  - Re-import (2026-11-14): where a template Action now takes the document's id, a world copy of the old Item of another
    type is never refreshed (`refreshChanges` skips a type change): the DMG Rod of the Pact Keeper's gear (with its old
    +1, +2 and +3 all at once), Blessing of Weapon Enhancement's and Sword of Vengeance's features. Re-import them, as
    with Giant Slayer's dropped "Attack vs Giant".
  - Rod of the Pact Keeper's "Warlock spells" is a conversion note (class checks deferred, Q44 (b)). Blessing of Weapon
    Enhancement's "one nonmagical weapon" is its gear choice's `magical: false` (Q45, action-configuration.md).
  - Attunement (2026-11-21, Q43): an enchantment whose dnd5e changes set `system.attunement` to `required` on a document
    that converts to no gear (a weapon made from a base weapon: Luck Blade, Vorpal Sword, Sword of Wounding; an Oathbow's
    or Energy Bow's binding) gives its Action `enchant.attunement: true`, so its binding needs attuning on its own. A gear
    template (Wand of the War Mage, Armor of Resistance, a Rod of the Pact Keeper) gets none, as a second one would attune
    the creature twice: its gear's own attunement gates its Action, and a binding its Action makes while that gear needs
    attunement records the gear (`flags.wildpath.enchantment.attunedWith`, its id), so it counts only while that gear is
    attuned on the binding's creature (a base Plate bound with Armor of Resistance stops resisting once the armor's gear
    is unattuned, or the Plate is handed to a creature without it). "On your person" reads as equipped. The template's
    other Actions (Luck Blade's Wish, Hammer of Thunderbolts' Hurl) are its binding's `grantedActions` (below), and those
    of a weapon whose binding needs attunement (an Oathbow's Swear Oath, an Energy Bow's Energy Ladder) and a template's
    reaction (Sword of Wounding's save) require a working binding of its key (requiresContext's `enchantments`,
    action-definitions.md "Requires"): a creature without the bound weapon cannot use them (Q107 (b)'s default). Such a
    weapon has no attack of its own beside its template: the weapon its enchantment is put on makes it (2026-12-30: an Energy
    Bow's Longbow or Shortbow, its damage Force, with its own arrows and Arrow of Restraint offered on a hit). An item
    needing attunement whose attunement sits on an enchantment restating the item itself (Flame Tongue's template,
    beside Engulf in Flames) has its other enchantment's binding carry it, as that binding stands for the item
    (it stays on the weapon, attuned once; its flames are an effect of the Action it gives); one whose
    binding carries none otherwise is noted "Requires Attunement is by hand".
  - Tier by rarity (2026-11-21, Q44): each option of a template's choice carries its tier's rarity (`rarity`, from its
    dnd5e effect's `system.rarity` change) where the options' rarities differ (Armor +1 Rare, +2 Very Rare, +3
    Legendary; not Armor of Resistance's ten Rare ones). When the Action was granted by gear whose `system.rarity` matches
    an option, only those options are offered on every use (`withGrantedRarity`, read whenever the Action is read, so the
    authority refuses any other); the chosen index is unchanged. Gear with no rarity, or one no option has, leaves the
    holder's pick (Q108 (b)'s default). This covers every gear-granted tiered template (Wand of the War Mage, Armor and
    Shield +1/+2/+3, the Rod), and any homebrew gear-granted Action whose options name rarities; Weapon and Ammunition
    +1/+2/+3 have no gear and stay the holder's pick (Q108 (a)'s default), their options' rarities read only once gear
    grants them. The GM sets a gear Item's rarity on its
    sheet (GM only, Rarity); only a GM may change it (`system.rarity` is a guarded mechanics field, Q108 (c)'s default).
    Converted gear's rarity is blank (dnd5e leaves the document's own blank), so nothing changes until a GM sets it.
  - A template's other Actions follow the bound weapon (2026-12-06): the converter writes each Action of a made-from
    weapon's template document that is not its enchant Action nor a reaction (a Trigger on its Item) into every
    `enchant.effects` entry's `grantedActions` (name, img, description, definition, its own rules with the pools its costs
    spend, flags), dropping its Item and id, so the binding makes it on whoever holds the weapon (Luck Blade's Wish with
    its charge and once-a-dawn pools, Hammer of Thunderbolts' Hurl). A world copy of the old standalone Item is reported
    removed by the item refresh; one bound before the change has no `grantedActions`, so nothing doubles, but removing
    the old Item there takes the Action away until the weapon is bound again (the GM keeps it on such an actor).
    shortcut: the template Action, Luck Blade's Luck (its feature's test offer) and a template's reaction stay with the
    creature who received the item, unusable once the weapon leaves it. The weapon handed over brings its count
    ("Handing gear over"), but the receiver's template Action keeps naming the pools, so back with the receiver it has
    the count it left with. Upgrade when Items carry their pools (a persisted-shape change, not built). Bindings already in worlds have no attunement
    flag and count as attuned until bound again (Q107 (c)'s default, no migration). Loot, hoard and store generation
    picking a rarity is not built (CORE_AUTOMATION_FOUNDATION.md's randomizer).

Live (two browsers, 14.369):
- QA Caster used the converted Enhanced Weapon on its Dagger: attack +2 → +3, damage +0 → +1. Its Longsword was
  unchanged.
- A copy given to QA Fighter kept the +1.
- With no Artificer levels (a limit of 1), infusing the Longsword ended both Dagger infusions.
- An effect on the unequipped Shield gave nothing (AC 10); equipped, AC was 13 (Shield +2, effect +1).
- 2026-10-21: a character with an equipped Shield used the SRD "Shield, +1, +2, or +3" and chose +2: the Shield got
  "Shield +2", and AC went 12 → 14.
