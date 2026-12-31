# GM tools

These are for the GM. Most sit among the Token controls on the left of the canvas, as buttons.

## A first fight

1. Give the party their characters: **Making a character** on the page Your character. Make each player **Owner** of theirs.
2. Make a Scene with a square grid of 5 ft, and light it: see **Lighting a Scene** below.
3. Drag the characters from the Actors sidebar onto it. Open the **SRD 5.2: Creatures** compendium and drag monsters onto the Scene.
4. Select all the Tokens, right-click one, and press the crossed swords button to add them to the combat.
5. In the combat tracker, roll initiative for everyone and press **Start Combat**.
6. On its turn, a creature acts from the action bar above the hotbar: see the page Playing a turn. For your monsters, select the monster's Token first.

## Lighting a Scene

A new Scene is dark to the players, even by day: each sees only their own Token's space, and black around it. You see everything, so you may not notice. Wild Path tells you when you open a Scene that nothing lights.

- **Daylight or a lit building**: open the Scene's configuration, and on its **Visibility** tab turn on **Global Illumination**.
- **A dungeon or a night**: leave it off. Place lights with the lighting tool on the left, or let the characters light a torch: see the page Exploring and gear. Creatures with Darkvision see without any.
- **No walls, no fog**: turn off **Token Vision** on the same tab, and every player sees the whole map.

To see what a player sees, select only their character's Token.

A player can't end a move outside the map: out there a creature sees nobody and nobody sees it. You can put a Token there.

## After an update

Characters, monsters and items already in your world keep the rules they were made with. When an update, or a converted book, changes the compendiums, a chat card tells the GM how many items differ. Its **Refresh items** button opens the list; it is also in the system's settings.

- **Refresh checked items** updates the listed items you leave checked; under each name is what changes. Their rules, Action, description and costs are replaced, with any changes you made to those by hand. Names, images, uses, equipped and prepared stay. Clear the checkbox of an item you changed yourself and want to keep; it stays cleared while the window is open. A magic item that lost its magic in play isn't listed.
- **Add checked parts** gives a creature the new parts of what it has. **Rename checked Actions** lists Actions that have another name in their compendium, with both names. None is checked at first, as a name you typed yourself is listed too. **Remove checked items** deletes those the compendium no longer has.
- A creature's own numbers, such as its Armor Class and speeds, are not refreshed: import it again, or summon it again.
- Items in your world's own compendiums are not listed. Import them again from the original.

## Maps and grids

- **Use feet.** Wild Path counts every distance in feet. For a map in metres, set the Scene's grid to 5 ft for each 1.5 m square. You get a message the first time you open a Scene whose grid is in another unit.
- **Squares larger than 5 feet.** The next square counts as 5 feet away, so melee attacks, touch spells and 5-foot auras reach it. Each square after that adds its full size: on 10-foot squares 15 feet, then 25. Moving one square still costs its full size.
- **Square or hex.** Both work. On hexes, a 10- or 20-foot cube (Web) is centered on the corner between three hexes, a 5- or 15-foot one (Thunderwave) on a hex.
- **Long and very big Tokens.** On squares, a creature or ship fills the squares its Token covers: set **Width** and **Height** in the Token's settings, such as 20 by 4 for a ship's deck. Its size for the rules (Large, Huge) comes from the longer side. On hexes, only its size counts.
- **Floors.** For a house with several Scene Levels, draw each solid floor as a Region with the **Define Surface** behavior, at the floor's elevation, blocking sight. Attacks and instant areas then don't go through it. Leave a gap in the Region for a stairwell or an open balcony. Without the Region, areas reach creatures above and below, and attacks go through. Lasting areas and auras reach by their height alone.
- **No grid.** Good for world maps and exploring: outside combat Tokens move freely. You can fight there too. Range and reach are measured between the nearest edges of two Tokens, so with a 5-foot reach you can hit a creature up to 5 feet from your edge. In combat a move costs its distance in feet, rounded down, for your Tokens too; Foundry's **Teleport (Blink)** movement still places one for free. Areas (Fireball) are refused, nobody gets an Opportunity Attack, and creatures don't block each other's way: call those yourself.

## Difficult Terrain

Paint a Region and give it the **Modify Movement Cost** behavior: a difficulty of 2 is Difficult Terrain, where each foot of movement costs 2. Spells that make Difficult Terrain (Web, Spike Growth, Grease) do the same with their area. Freedom of Movement and the like ignore it.

## Rules of a place or a fight

A Scene, a Region or a fight can have rules of its own, which count for every creature there: a bonus to saves on holy ground, a lower Speed in a storm.

1. Press **Edit Rules** in a Region's configuration (**Appearance** tab) or a Scene's (**Environment** tab). For a fight, open the combat tracker's menu and pick **Rules of This Fight**.
2. Give the rules a name. Make them on an Item with its **Builder**, then drop the Item on the window.
3. Under **For**, choose everyone, the players' side or hostile creatures.
4. To leave some creatures out, write a condition in the last field.

The rules stop when a creature leaves, or when you delete the Region, the Scene or the fight.

## Characters

Make each player **Owner** of their character (right-click the Actor, **Configure Ownership**). Party Rest, experience and **Buy** count only characters a player owns.

For any other creature, the same window sets what players see of its sheet. **Limited** shows its portrait, name and biography, for a vehicle only the first two. **Observer** shows the whole sheet, to read but not to use. Text in the biography that you mark as secret stays hidden from both.

## Characters' Tokens

A new character's Token is friendly and can see. For a character made before this, or a Token already on a Scene, open its Token configuration: set **Token Disposition** to Friendly on the **Identity** tab, and tick **Vision Enabled** on the **Vision** tab. Do it on the character's **Prototype Token** too, so its next Tokens have it.

## Names, bars and numbers on Tokens

A creature from the compendiums, or one you make, shows its name to everyone who points at its Token, and its Hit Points in a bar to you and its owners. Each copy on a Scene has a number, such as Ogre (1) and Ogre (2), in the turn order too. A compendium creature without art of its own has a picture for its kind.

- To show names to their owners and you only, open Foundry's setting **Prototype Token Overrides** and set **Display Name** to **Hovered by Owner**. One creature has the same field in its Token configuration.
- Creatures already in your world keep their picture and settings. Import them again to get the new ones.

## Deleting a Token

When you delete a monster's Token, its Grapple, the spells it concentrates on, their areas and its summons end too. A player character keeps its spells, except an aura around the deleted Token; its Grapple on that Scene ends. Undo brings the Token back, not what ended. Taking a Token to another Scene, through a portal or by cut and paste, is no deletion: nothing ends, and an aura goes along unless the new Scene has no grid. While a duplicated Scene has a copy of the monster, deleting either one ends nothing: end those effects yourself.

## Landing page

A Scene the players see between fights: its art, the party, and buttons to what they need.

1. Make a Scene with the background you want. In its configuration, on the **Basics** tab, tick **Landing page**. This also turns token vision off, so players without a Token see the art.
2. Activate the Scene. Drag Scenes, journals, journal pages, actors, items, tables or macros from the sidebar onto the dark strip: each becomes a button. Drop one again to move it last; the cross removes it.
3. Link several landing pages to each other to make sub-pages. For a clickable map, untick **Show the party** and use Foundry's own map pins.

- The party is every player character, in the order of your Actors sidebar. Clicking one opens its sheet for those who may see it. Hit Points and what it concentrates on show only to the owner and to you.
- Players get buttons only for what they have permission to open. A dashed button is one that some players don't see.
- The page steps aside while a Token is selected or a combat runs.

## Deal Damage or Healing

For a hazard, a trap you made up, or anything else with no Action of its own.

1. Target the Tokens, or select them. Targets come first when you have both.
2. Press **Deal Damage or Healing**, and enter a number or dice (**4d6 + 2**). With physical dice, type what you rolled.
3. Choose the damage type, **Healing** or **Temporary Hit Points**. For damage you can add a saving throw, its DC, and whether a success halves the damage or avoids it.

The amount is rolled once for everyone. Each creature then takes it as from any Action: its Resistances, its temporary Hit Points, its concentration and dropping to 0 Hit Points all count. A number you type on a sheet or a Token's bar only changes the Hit Points: nobody falls Unconscious, dies, wakes up or loses concentration from it.

## Take back an Action

For a wrong target or a mistyped die. The chat card of the newest Action has a **Take back** link that only you see. It asks first, as it can't be undone.

- What the Action cost, and the Hit Points, Temporary Hit Points, death saves and conditions of every creature it changed, go back to what they were. Reactions to it and what it set off, such as a fall, go back too. So do effects it ended on its targets, such as a spell ended by Dispel Magic, a creature's phase it began, and a neutral creature it turned hostile.
- A creature the Action drew into a fight stays in it. Remove it in the combat tracker.
- Lasting areas, summoned creatures, ended concentration, moved creatures, changed forms, items, spells and enchantments on items, and ammunition stay as they are now. The card lists which of these to check. A creature whose form ended keeps its own Hit Points. For an area or a summon, end the caster's concentration, or delete it.
- It works for the newest Action only, until one of its creatures changes again or your page reloads. The link is on the active GM's screen only.
- An attack made during a move can be taken back once the move is over. The reactions to that attack are included, the move is not.

## Ask for a Roll

Asks for a skill check, an ability check or a saving throw.

1. Target or select the Tokens to ask. With none, the whole party is asked.
2. Press **Ask for a Roll**, choose the roll, and enter a DC if there is one.

- The chat gets one card with a **Roll** button for each creature. Its player presses it, and the total appears on the card. Heroic Inspiration and other changes to the roll update it.
- The window lists each creature's Passive Perception, for when a roll would give something away. It counts Advantage and Disadvantage, but not rules that depend on light or place.
- Only GMs see the DC. You get a card of your own that says who succeeds, and how many.
- Creatures no player owns are listed for GMs only.

Open **Group check, rounds and outcomes** for more. All of it is optional, and all but the first two need a DC.

- **Or one of these**: each creature picks which roll to make.
- **Rolls for each creature**: several rolls, one after the other.
- **Bonus from each helper**: a creature may press **Help** instead of rolling, which adds the bonus to every other roll of that round.
- **Who succeeds**: each creature on its own, the group when at least half succeed, the group by its average, or the group by successes against failures. With several rolls, the group must succeed in at least half of the rounds.
- **Outcomes**: drop an Action on a row and say from which result it counts and on whom it is used. Once every roll is in, your card has a button that uses it on those creatures. They need a Token on a Scene. The Action costs nothing and has no user, so give it a fixed DC and fixed damage.

## Companions

Give a creature to a player with the **Companion** button on its sheet: a Beast Master's beast, a Shield Guardian, a hired sidekick. Tick
the characters that control it. Their players then own it and use its Actions. Untick them all to free it. A summon gets its caster by itself.
A mount that a character controls gets its rider the same way, for as long as it is ridden.

## Party Rest

Rests every player character at once: a **Short Rest** (1 hour) or a **Long Rest** (8 hours). Each character rests by its own rules: a rest at 0 Hit Points gives no benefit (under the 2014 rules, only a Long Rest), and a contagion may hold its Exhaustion. The world's time moves on by those hours, so lit torches, lasting areas such as a Wall of Fire, summoned creatures with a duration such as a Phantom Steed, and other timed effects run out. After a Short Rest, players press **Spend Hit Dice** on their own sheets; it doesn't rest them a second time, as the sheet's Short Rest button would. If a rest is interrupted, decide whether to rest again.

A character needs 16 hours between Long Rests. The rest window names anyone who had one less than 16 hours ago by the world's clock; you can still rest.

With the setting **Camp supplies for a Long Rest** above 0, each character uses that many supplies: a day's food counts 10, and gear you give a **Camp supplies** value counts that. A Party Rest shares what the party carries; a rest from a sheet uses that character's own. With too few, none are used and the rest is partial: Hit Points, spell slots and other resources come back up to half their maximum, and Exhaustion and Short Rests stay as they were.

Players can also rest from their own sheets; a Long Rest asks first, and the chat says who rested. During a fight those buttons refuse a player, but not you.

**Casting before the slots come back.** At the end of a Long Rest, a player whose character has spell slots left, and a spell to cast with them, gets a small window. It lists the slots left, and the player casts from the sheet or the action bar as usual, then presses **Finish the rest**. In a Party Rest the 8 hours have already passed by then, so the new spells keep their full time. You see who is still casting, and **Finish the rest now** goes on without them. A player who isn't connected, or who leaves, is not waited for. Until the rest is finished, those characters can't start another. If your page reloads meanwhile, the hours have passed but nobody has recovered yet: take a Long Rest from each character's sheet, which doesn't move the clock.

**Changing spells and masteries.** After a Long Rest, players press **Change spells and masteries** on their sheets; no window opens by itself. A character with Weapon Mastery changes the weapons it masters there: one for a Barbarian or Fighter, any for a Paladin, Ranger or Rogue. A casting class changes its prepared spells: any for a Cleric, Druid or Wizard, one for a Paladin or Ranger, and one cantrip for a Wizard.

## Journey

The party travels some hours at a pace, without its dead:

- **Fast**, 4 miles an hour: Disadvantage on Perception, Survival and Stealth checks.
- **Normal**, 3 miles an hour: Disadvantage on Stealth checks.
- **Slow**, 2 miles an hour: Advantage on Perception and Survival checks.

On arrival each player character has the pace's effect for 1 hour, for what the party meets there. Every hour past 8 in a day is a forced march: each character makes a Fortitude save, DC 10 + 1 for each hour past 8, and gains 1 Exhaustion level on a failure. Earlier journeys that day count. **Hours already travelled today** shows the most any character has; change it to set the same count for everyone. The count starts over after a Long Rest, or once 8 hours pass without travel. Time moves on, and the chat says how far the party went. Navigation is yours to judge.

With the setting **Food and water on journeys** on, each traveler also uses 1 day of food and 1 day of water for every 24 hours: its own first, then what the others have over. One without enough of either gains 1 Exhaustion level, and one who finds something by foraging needs none. Clear **Use the travelers' food and water** where both are plentiful. Rations and pints of water from the compendium count already; for other gear, set **Supply** on its sheet and how many a creature uses in a day.

Open **Terrain, conditions, foraging and encounters** for more. All of it is optional.

- **Speed in this terrain**: 50% halves the distance. **The slowest member's Speed sets the pace**: at Speed 30 nothing changes, at Speed 20 the party goes two thirds as far.
- **A save against Exhaustion**: each hour or once, for heat, cold or thin air. Its DC can rise by 1 each hour.
- **A foraging check** for each character. The chat says who finds something; how much is yours to say.
- **An encounter roll** every so many hours, on a d20 or always, and a table to draw from. Only GMs see it.

To travel by ship, drop the characters on the vehicle's sheet to bring them aboard, then pick the vehicle under **Pace**. It goes at its travel Speed: a Sailing Ship covers 48 miles in 24 hours. There is no forced march and no pace effect, and the hours don't count toward the day's 8. Only the characters aboard travel; the chat names any player character left behind, and time moves on for everyone. The list shows vehicles with a travel Speed and a player character aboard, from the Actors sidebar and from the Scene you are viewing.

## Place an Object

Puts a door, a chest or another thing to break in the middle of your view. Its material sets its AC and its size its Hit Points; type your own to change them. Attacks can target it, it has Immunity to Poison and Psychic damage, and its Token goes when it reaches 0 Hit Points. One that still holds gear stays instead, so the characters can search it. A door drawn on the map stays shut: open it yourself. The object stays among your Actors in the **Objects** folder (you may rename it), to drag out again. To clear them all, use **Delete All** on that folder.

**Locks.** The same window can lock the object. Type a DC to pick it, a DC to force it, the name of the item that is its key, or any of them. A magical seal raises both DCs by the number you type, or shuts the lock completely when you type none, and the key does not work until magic silences the seal. A creature within 5 feet then sees the ways to open it among its common actions. Success also opens a door drawn on the map under the object, and creatures can then stand in the doorway. For a locked chest, tick **Players may take its gear** on its sheet as well: they can take what is in it once the lock is open.

## Paint a surface

With the **Surfaces** setting on, this tool in the Token controls puts water, ice, grease, oil, webs, steam, electrified water or burning ground on the map without a spell. Choose the surface, its width and how many rounds it stays (leave Rounds empty to keep it), then click where it lies. Each click adds one more; press Esc to stop. A surface you paint changes the ones under it: water puts out burning ground, and fire lights grease. (The Grease spell's grease does not burn: its own rules say so.) To take surfaces away, choose **Remove surfaces** in the same window and click them: only the squares you click are cleared, and a spell's own area ends when nothing of it is left. Turning the setting off changes nothing that already lies there. The GM running the game paints: a second GM is told so.

## Share Coins

Splits the coins the party found. Enter them, tick the characters who share, and each one's coins go up by an even part. What doesn't divide is changed into smaller coins: 340 GP and 75 SP among four gives each 85 GP, 18 SP and 7 CP. The chat says what each got, and the few copper left over, which you hand out yourself.

## Chase

Turns the running combat into a chase; press it again to end the chase.

- Each creature Dashes 3 + its Fortitude modifier times freely. A Dash by Cunning Action, Step of the Wind or Expeditious Retreat counts too.
- Each Dash beyond that takes a DC 10 Fortitude check, and a failure gives 1 Exhaustion level.
- At the end of each turn a d20 is rolled. On 10 or lower you are told a complication befalls that creature; you decide what it is.

## Bastion Turn

Lists each character's orders first, and asks how many days the world moves on. Enter 0 if the party has already spent the week. Orders count as 7 days' work either way. Close the window and nothing happens.

- Each player character's special facilities carry out the orders issued on its sheet's **Bastion** section.
  - **Craft** works 7 days on the Item dropped on the facility, and makes it (paying its materials) when its days are done. It takes only objects with a price, or a rarity that sets one: not an artifact, a spell or a feature.
  - **Trade** buys stock with the character's gold, or sells what it holds at its profit.
  - An **Armory**'s Trade stocks it (100 gp, plus 100 per defender; half with a Smithy).
  - **Recruit** adds up to 4 Bastion Defenders, as many as the facilities house.
  - **Empower, Harvest and Research** are listed; the facility's text says what you give.
- The chat lists each order carried out.
- You set a facility's space on its item sheet: Cramped (4 squares), Roomy (16) or Vast (36). It is the most the facility may cover on the map.
- A character whose facilities all maintained has a Bastion event: drawn from the DMG's "Bastion Events" table when its converted module is enabled, else a d100. An Attack removes a defender for each 1 on 6d6 (d8s, and the stock used up, with a stocked Armory); any other
  event is yours to run.
- Every order then goes back to Maintain.

Characters who share a Bastion have their lines listed together under their names. A member who chose to take the other members' defender losses loses its defenders first when another member is attacked. To remove a character from a shared Bastion, open its sheet (or any member's) and click ✕ beside its name.

On a character's **Bastion map**, the **Make a Scene** button builds a Scene of it: each facility coloured and named, walls around them. Add the doors.

## Encounters and experience

- **Difficulty.** The combat tracker names the difficulty of the combat being viewed: its hostile creatures' XP against the player characters' budgets (2024 Low, Moderate and High).
- **Awarding XP.** With **Level Advancement** set to experience points, ending a combat puts a card in the GMs' chat with the XP of the hostile creatures it defeated. Its **Award Experience** button opens a form with that amount and the characters who fought. Change either, then award: the XP is split evenly, and the chat names anyone who may now level up. The card stays until you use it, and works once. A defeated creature still counts if you deleted its Token during the fight.
- **XP for anything else.** Use **Award Experience** among the Token controls for foes who fled or were talked round, or for a finished quest: enter the XP and tick the characters.

## Making and crafting items

- **Craft for a character.** Open an item's sheet and choose this button. You pick a player character, it pays the materials from its coins, and it gains the item. The chat says how many days of work it took. By the 2024 rules:
  - a mundane item takes half its price and a day for each 10 GP of it;
  - a magic item takes its rarity's days and gold (half for a consumable);
  - a Spell Scroll takes its spell level's.
- **Buy for a character.** This button is beside it. The character you pick pays the item's price from its coins and gains one of it (a weapon with all its attacks), or the whole bundle of ammunition. A magic item with no price costs what its rarity does. An item with neither can't be bought.
- **Make Spell Scroll.** This button is on any spell's sheet. It puts a Spell Scroll of that spell in the Items directory.
  - Its reader casts the spell at its own level, with the scroll's save DC and attack bonus.
  - Only a character with the spell on one of their classes' spell lists can read it.
  - A reader whose highest spell level is below the spell's first makes a check, DC 10 + the spell's level, and loses the spell on a failure.
  - Either way, the scroll crumbles.
- **Identified.** An item's sheet has an **Identified** box and an unidentified name; write its **Unidentified description** on the sheet's Description tab. While the box is unticked, players see only that name and description, and chat cards use that name.
  - Potions and weapons have it too. One tick on a weapon or staff a character carries hides all its rows, such as its thrown attack.
  - Its picture and its dice are not hidden. Change the picture on its sheet if it gives the item away.
  - An Action you built yourself has the box only if it is a weapon attack. For anything else, make a gear item that brings the Action.

## Turn changes

**Starting a combat.** If a creature has no initiative yet, **Start Combat** names it and asks: **Roll and start**, **Start anyway**, or **Cancel**.

**A fight that starts itself.** When a creature takes a hostile Action against the other side and no fight runs on the scene, you are asked whether to start one. The window lists the creature, its targets, and everyone on either side who notices them or is within 30 feet, all ticked. Untick those who stay out, and those who aren't surprised, then press **Start the fight**: they roll Initiative and the fight begins. The Action itself goes on and counts whatever you answer.

Close the window, or untick everyone, to start none. That scene then stays quiet until 10 minutes of world time have passed, a scene is activated, or you have run another fight there. You aren't asked about Actions against objects, neutral creatures or the creature's own side, nor when the creature or its target is in a combat you are setting up. The world setting **Offer to start a fight** turns this off.

**Who is surprised.** When the first Initiative of a fight is rolled, by you or a player, you are asked about the creatures that notice no enemy: the enemies are Invisible after hiding, hidden by you, in the dark or behind walls. Untick those that aren't surprised and press **Continue**; the others get the Surprised condition. Close the window, and nobody gets it. Initiative is rolled after you answer, so a player who rolls may wait for you, a minute at most. You are asked once in each fight, and not at all if everyone notices an enemy or you already marked a creature in it Surprised. The world setting **Suggest who is Surprised** turns this off.

**Creatures drawn in.** During a fight, a creature outside it joins when it attacks, damages or forces a saving throw on someone in it, or when someone in it does that to the creature. Giving an enemy a harmful effect counts too. It rolls Initiative the usual way: a player for their own creature, you for the rest. The current turn doesn't change. A creature you have hidden joins hidden.

These don't join: anyone only healed or helped, objects, vehicles, the dead, and a creature that is in another combat, even one you haven't started. For a ridden mount, its rider joins. For a summon that acts on its summoner's turn, the summoner does. A trap or a glyph that goes off draws nobody in and starts no fight. If you remove a creature from the fight, it joins again only with a new hostile Action. The world setting **Creatures drawn into a fight join it** turns this off. **Allies who join along** also brings those on its side within the distance you choose.

**Choosing who goes next.** With the setting **Allies next to each other choose who goes next** on, you can press **Go next** under any creature in a frame, your monsters too. The button is **Go now** while the creature whose turn it is has done nothing: the other one goes first, and the first goes on after it. Players need nobody's yes for this. Initiative numbers don't change. A creature hidden from the players between two of them doesn't part their group and keeps its own place, so nothing tells them it is there. Roll or type a new initiative for a creature, and it stands by that number again.

**If your page reloads.** A reload while a creature's turn starts or ends, such as during a prompt for a save, stops the rest of it. A chat message to the GMs names the creature and what may be missing. Nothing is run again, so finish those parts by hand. The same message comes when another GM takes over in the middle of it. If the current creature's turn never started, it starts once your page is back.

**With no GM connected,** a turn doesn't pass: whoever presses Next Turn is told that a GM must be connected.

## Traps, poisons and contagions

- **Traps.** Each trap tier is an Action. Give it to a creature you control (a "Dungeon" NPC with a Token works) and use it to set the trap: a lasting 5-foot square anywhere. Only GMs see the square and the chat card of setting it. It springs its save or attack on each creature entering it, and players see the square from then on. A Search or Study check that meets its DC shows it to everyone, and Disarm Trap removes it. When a character's Passive Perception is high enough, you get a private message with a button that shows the trap. To do either yourself, set its Region's Visibility to "Always for Anyone", or delete the Region. A hazard, such as Brown Mold, is visible from the start. A pit drops the creature to its bottom: keep the Token that set it on the Scene, and move a creature that climbs out to a neighbouring square, or delete the Region, so the pit does not spring again.
- **Teleport destinations.** An Action, a trap or a lasting area can send creatures to a named place. Draw a Region there and type the name under **Teleport Destination** in its settings.
- **Contagions.** "Infect: Cackle Fever", "Infect: Sewer Plague" and "Infect: Sight Rot" are in the Wild Path Actions compendium.
  - A failed save infects the creature, and its incubation is rolled.
  - When enough of the world's time has passed, its symptoms start.
  - After each Long Rest its creature saves against it.
- **Surprised.** You can also mark a creature Surprised from its Token HUD. It rolls initiative with Disadvantage, and the condition ends after that roll.

## Monster attack riders

A monster attack whose hit forces a save (a Ghoul's Claw, a Cockatrice's Petrifying Bite) now rolls that save on each hit by itself.

## Boss creatures

- **Legendary Actions** are used on other creatures' turns: select the boss's Token and use one from its action bar. Each spends from the **Legendary Actions** counter there, which refills at the start of the boss's own turn. Some can be used only once until then. When to use one is up to you: Wild Path doesn't check that another creature's turn has just ended.
- **Legendary Resistance** turns a failed save into a success. Its counter on the action bar has the same toggle as a reaction: **When it matters** (the default) and **Ask** both ask you at each failed save, **Always** uses it without asking, and **Never** doesn't use it. Its uses come back on a Long Rest.
- **Lair Actions.** A creature with Lair Actions gets its Lair Action back at the top of each round, before anyone acts, and you are whispered who may take one.
