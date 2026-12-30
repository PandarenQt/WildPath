# Books and homebrew

## What comes with the system

The compendiums hold the SRD 5.2: spells, equipment and features; classes, species and backgrounds; creatures; and the tables of its magic items. The Wild Path Actions compendium holds sample Actions and the contagions' Infect Actions. This guide is the Wild Path Guide compendium.

Each compendium is sorted into folders: spells by level, features by class, magic items by rarity, creatures by type. When two entries share a name, take the one in the folder of its kind, such as **Weapons** or **Magic Items**:

- **Actions Items Bring** holds what an item puts on the sheet by itself when you add it.
- **Duplicates** holds further copies of the same object, from the equipment packs.

## Content sources

Five world settings choose which sources' feats and subclasses the level-up dialog offers: 2014 core, 2024 core, supplements, Unearthed Arcana, and third-party or homebrew. All are on by default. They don't limit what you can browse in the compendiums.

## Your own books

A GM who owns a dnd5e book module (a Player's Handbook, a Monster Manual) can convert it for their own world. The tools for it are not in the installed system, so first set them up, once:

1. Install [Node.js](https://nodejs.org), version 22 or later.
2. Download **Source code (zip)** of your Wild Path version from its [releases page](https://github.com/PandarenQt/WildPath/releases), and unzip it anywhere outside your Foundry data.
3. Open a terminal in the unzipped folder, the one with `package.json` in it, and run `npm ci`. Run every command below in that folder.
4. Install the dnd5e system and the book's module in Foundry, then quit Foundry.
5. In the `Data` folder of your Foundry data, open `systems`, then `dnd5e`, and copy its `packs` folder into the unzipped folder. Name the copy `dnd5e-packs`.
6. Unpack the copy into a new folder, `dnd5e-extracted`, with this command, all on one line:

```
node -e "import('@foundryvtt/foundryvtt-cli').then(async cli => { for (const p of ['spells24','equipment24','classes24','feats24','origins24','actors24','content24','tables24']) await cli.extractPack('dnd5e-packs/' + p, 'dnd5e-extracted/' + p); })"
```

Then, with Foundry closed, convert each book:

```
node scripts/content/convert-dnd5e-module.mjs <module-id> --srd dnd5e-extracted
```

- `<module-id>` is the name of the book's folder in `modules` in your Foundry data, such as `dnd-players-handbook`.
- `--srd` gives the book the class numbers and link names that dnd5e keeps in its own compendiums.
- On Mac or Linux, or if you moved your Foundry data, add `--data` and the path of its `Data` folder, in quotes: `--data "/home/me/foundrydata/Data"`. This goes for paper books too.

This writes a local module, `wildpath-<module-id>`, into your Foundry data, with that book's items and creatures; it only reads the source module. To use it, return to setup, launch the world, and enable it under Manage Modules. It is for your own table only: never share or publish it.

A book you own on paper can become a local module too. Steps 1 to 3 above are all it needs.

- Make its items and creatures in a Wild Path world. Right-click each in the sidebar and choose **Export Data**.
- In the `Data` folder of your Foundry data, make the folder `wildpath-sources`, and in it one for the book, named in lower case with hyphens: `my-book`. Put the exported files in its folders: `items` for spells, equipment and features, `creatures` for actors, and `classes` for classes, subclasses, species and backgrounds. You can leave out a folder you don't need.
- Beside those folders, write a file `book.json`: `{"title": "My Book", "rules": "2014", "thirdParty": true}`. The rules are `2014` or `2024`. The book counts as a supplement, or as third-party with `thirdParty`.
- Quit Foundry and run `node scripts/content/build-local-module.mjs my-book`. Enable the module `wildpath-my-book` as above. After a change, run it again.

## The builder

An Action's sheet opens on its **Builder** tab, a set of tabletop questions: its cost, range, targets, area, attack, save or check, damage, healing and effects. Formulas like `2d6 + mod(wits)` work. The **Test** tab previews the result, and the **Advanced** tab holds the raw data.

A lasting area can be **Hidden from players until it goes off**, for a trap or a glyph; not one that moves with a creature or an object. An ability check can be a contest: write the skills the target may answer with, such as `athletics, acrobatics`, in **Against the target's (skills)**. The target's roll then takes the place of the DC, and the Action needs exactly one target.

With two or more effects, **Which of these apply** says whether all of them do, the user picks one, or a die roll picks one. Each effect is one number on the die, in the order listed.

**What does the user choose when using it?** asks a question each time the Action is used. Click **Add a choice**, write the question and name each option. Under **Applies**, pick the damage, healing and effect rows that come only with that option; a row under no option always applies. An option can also cost or refill something, or change the damage type. With **Must be answered** on, the Action waits until something is picked; without it, the user can pick nothing.

**Something to do later** is an Action of its own. Build it first, then drop it on a custom effect of the first Action, under **Actions its creature can use while it lasts**, or click **Add Actions**. The creature has a copy of it until the effect ends. For a spell's later Action, tick **It goes on with a spell already cast** under **What is it?**, so using it does not end the spell's concentration. For something that happens each turn, add **Something happens when...** to the effect's rules.

**Does the user do something else right after?** names Actions the user uses at once, without paying for them: an attack with a weapon picked at use, a common action such as Shove, or another of the user's Actions. What that Action would itself use right after is skipped.

**Does it change a creature's form?** makes an Action like Polymorph or Wild Shape. Drop creatures on **Forms**, or click **Pick from a list**; with more than one, the user chooses when using it. Say whether the user or the targets change, what is taken from the form, what the creature keeps and how long it lasts. To let it end early, make a second Action set to **itself again, ending its form**.

**Does it summon a creature?** takes its creatures the same way. In **How many**, **Rounds** and the numbers added to the creature, `castlevel` is the level the spell is cast at: `castlevel - 1` brings one more creature with each higher slot. Open **Its turn, when it leaves and its numbers** for the rest.

Other items have a **Rules** tab of rows: bonuses, Advantage or Disadvantage, resistances, speeds, light and more. Input that isn't valid isn't saved.

Only the GM changes what an item or effect does, so a player's item sheet has none of these tabs. It shows the description, and for an Action what it costs, its range, attack bonus or save, and damage above it. A class, subclass or species shows its levels, Hit Die, spellcasting or size to read, not to change (click **What each level gives** to open that list), and so do gear (weight, price, slot and armor) and a Bastion facility (kind, level, hirelings and order). Players can still rename their items, write their descriptions, change how many they have and equip them. A player who makes a piece of gear asks the GM to fill in the rest. Levels change through **Level Up** and **Undo**, and spells by dropping, preparing or replacing them on the character sheet.

## Your own classes and feats

A class, subclass, species, background or feature has **What each level gives** on its Advanced tab: a list the level-up dialog reads. This one gives a feature at level 1, a subclass at level 3 and an ability increase or feat at level 4:

```
[
  {"level": 1, "type": "grant", "items": ["Compendium.world.homebrew.Item.0123456789abcdef"]},
  {"level": 3, "type": "subclass"},
  {"level": 4, "type": "improvement", "points": 2, "cap": 2, "feat": true,
    "abilities": ["might", "agility", "fortitude", "intellect", "wits", "presence"]}
]
```

- To get an item's UUID, open its sheet and copy the UUID from the button in its title bar.
- A list with a mistake is not saved, and the sheet says which entry to fix.
- A `choice` has `items` and a `count`. A feat's entries are level 0. Open the class or feat of the SRD nearest to yours for more examples.
- Fill in **Identifier** on the class, and the same text in **Class** on its subclasses. A subclass that several classes may take lists them, with commas, in **Classes that may take it**. A subclass has to be in a compendium for the dialog to offer it. Add it before a character reaches that level: the level can be taken without one, but then its features at that level are not given.
- **Spellcasting** on the sheet's header makes a class or subclass a caster. A subclass's counts only when its class has none. **Half caster (2014)** has no spell slots at level 1 and rounds down when multiclassed; **Half caster** follows the 2024 rules.
- Once a class is a caster, its sheet has **Prepared spells**, **Cantrips known** and **Spells in the spellbook**. Write one number for each level, starting at level 1: `2, 2, 2, 3` is two cantrips, and a third at level 4. Go on to level 20, as a level without a number has no limit. Leave the spellbook empty for a class without one. A subclass only has **Prepared spells**: give its cantrips and spells on the Advanced tab.
- **Replace a cantrip** and **Replace prepared spells** on a casting class say when its player may swap: one at each new level, or after a Long Rest. The level-up dialog, or the sheet's **Change spells and masteries** button, then offers it.
- From these numbers, the level-up dialog offers spells that have the class's **Identifier** in **Spell lists**, on the Builder of the spell. To offer another class's spells instead, leave **Cantrips known** empty and write an entry such as `{"level": 1, "type": "cantrips", "count": 2, "pool": {"spellLists": ["druid"], "spellLevel": 0}}` in **What each level gives**.

## Your own spells

To have the level-up dialog offer a spell you made:

- On its Builder, tick **It is a spell**, then write the **Identifier** of each class that can learn it in **Spell lists**, separated by commas: `wizard, sorcerer`.
- Tick **Cantrip**, or choose its level under **Does it use a spell slot?**
- Put it in a compendium of your world, as the dialog reads only compendiums.
- If you made it from a copy of a compendium spell, give it a new name. `Frostball` is offered beside Fireball, but `Fireball (Cold)` counts as Fireball.

A spell made before **Spell lists** was on the Builder needs one change there, to its lists or its slot level, before it is offered.

## Poison on a bite

To make a hit do more, such as a spider's venom, open the **Rules** tab of its Bite and add a row **Something happens when...** *you hit with an attack*. Tick **Only with this item**, or its Claw does it too. Then choose the save, damage or condition.

On a magic weapon made as gear, put the row on the gear's **Rules** tab: it counts for every attack the gear gives.

## Your own reactions

A reaction needs a moment to answer. The template **Reaction (Shield)** on the Builder sets one: when an attack hits you, you are asked whether to use it.

- To change the moment, open the Action's **Rules** tab and pick another under **When** in the row **Something happens when...**. Keep **Uses this Action itself** ticked.
- On an Action built without the template, set its cost to a reaction and add that row yourself. Without it, nobody is asked, and the Builder says so.

## Your own magic items

Make the item, such as a wand, as gear, and what it does as an Action. Then open the item's sheet and drop the Action on it. It is listed under **Actions it gives**, where the button beside it removes it again.

- Whoever has the item gets the Action. It can be used only while the item is equipped, and attuned if **Attunement** says it needs that. When the item is handed over, the Action goes along.
- For charges, add a **resource pool** on the item's **Rules** tab, with an **Id** such as `wand-of-sparks`, and give the Action a cost of that Id. For a wand that regains some of them, write the amount, such as `1d6 + 1`, under **Regains on a long rest**; **Recovers** is then *never*, as it would refill the whole pool.
- Put what the item always gives, such as a resistance or a bonus to Armor Class, on the item's own **Rules** tab. On an Action it does nothing, and the sheet says so.
- The item keeps a copy of the Action. To change it later, remove it, change your own Action, and drop that one again.

## Your own monsters

A creature's sheet has these beside its Threat (its Challenge Rating):

- **Creature type** and **Subtype**: what Turn Undead, Charm Person and other rules about a kind of creature read.
- **Spellcasting ability**: what its spells use for their save DC, attacks and healing. A class on the creature with its own ability is used instead. Its cantrips' dice grow with its Threat, as a character's do with level.

A creature without a class has no spell slots. To give it a spell that uses one, open the spell's Builder on its sheet and answer "Does it use a spell slot?" with "No".

Uses that come back on their own are a **resource pool**: a row on the Action's **Rules** tab, with a **Name** and an **Id**. What spends it names that Id as a cost. The Builder suggests the Ids of the creature's own pools, and warns when it has none by that name.

- **Multiattack** (two claws): on the Multiattack Action, add a pool `claws` with **Maximum** 2, **Starts at** 0, **Recovers** never, and **Empties at the start of each turn**. Under **What does it refill when used?**, add `claws` with the amount 2. On the Claw, set the cost to 1 `claws`, then **Add another way to pay** with 1 `action`, for a claw without Multiattack.
- **Recharge 5-6** (a breath): on the breath, add a pool `fire-breath` with **Maximum** 1, **Recovers** never, and **Recharge 5-6**. Give the breath a second cost, 1 `fire-breath`, beside its `action`. The die is rolled at the start of each of its turns.
- **Legendary Actions**: on any feature, add a pool with the Id `legendary-action`, **Maximum** 3, and **Recovers** each turn. Start each such Action from the **Legendary Action** template, which costs 1 of it. When to use one is up to you.

A boss's rules are rows on a feature's **Rules** tab:

- Advantage on attack rolls **while** Bloodied;
- **Something happens when...** damage makes it Bloodied;
- a resource pool that **refills at the top of each round**, for an Action such as a Lair Action to spend. The chat tells the GM when it is back.

## The Rules Inspector (GM)

Press **Shift+I**, or **Inspect** on a chat card, to see how the 25 most recent Actions resolved:

- attacks against AC, with what the AC is made of, and saves against DC;
- each roll, with its formula, Advantage or Disadvantage, natural result and total, and whether the dice were digital or physical. An attack also shows what its bonus is made of;
- health changes, effects, payments and errors;
- the engine's stages, under **Stages**.

It also shows whom an Action is waiting on, with **Answer for them**. When a player has not answered for 20 seconds, a notice tells you who it is. For a reaction it comes after 5 seconds and names the creature too; players don't see it. The player whose Action or move waits is told only that it waits. **Cancel Action** ends a running Action without applying it, if one is stuck: nothing is spent, and its creature can act again.
