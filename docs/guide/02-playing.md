# Playing a turn

## The action bar

The action bar sits above Foundry's hotbar. It shows the creature whose Token you control, or else your assigned character.

- **Hit Points**: beside the name, with your Temporary Hit Points. At 0, your death saves show there too.
- **Counters**: your Action, Bonus Action, Reaction and movement in the first row. Below it, your spell slots by level (L1 4/4), then pools such as Heroic Inspiration and Hit Dice.
  A counter of four or fewer shows a mark for each: filled is left, hollow is spent. Movement has a bar as well.
  Each Action's icon has the same mark on its corner: a circle takes your Action, a triangle your Bonus Action, a diamond your Reaction, and a ring is free. No mark means it takes only a pool such as Ki, or movement.
  In a fight, the movement counter shows what a path leaves you while you drag your Token: 30 → 15. Below 0 is too far. It counts the Speed your Token is set to move with, such as Fly.
  Click a counter to show only the Actions that spend it, also those you can't use now. Click it again or press Escape to show all.
  Hover an Action or a spell slot button and the counters it would spend are outlined. The ones it lacks get a dashed edge.
  Its tooltip says what it does: range or area, your attack bonus or save DC, damage or healing, and how long it lasts. Damage and healing lead with the least and most you can roll without a Critical Hit, then the dice: "4~11 Fire (1d8 + 3)". A choice is shown at its first option,
  a spell at the lowest slot you have. The keyboard's focus shows it too.
- **More in a tooltip**: tooltips on Actions, items, conditions and the numbers of a sheet open with the short text. Hold X for the rest: the description,
  how long an Action lasts, an item's weight and price, and what gives a check Advantage. You can pick another key in Configure Controls.
  **Tooltips show first** in the settings shows everything from the start.
- **Costly materials**: a spell whose material has a price names it in its tooltip, its choices and its chat card. Wild Path takes
  nothing for it: remove the item or the coins yourself. A spell cast from a scroll or a magic item needs no components at all:
  Silenced doesn't stop it, and Counterspell can't answer it.
- **Conditions**: shown with their stacks. Hover one for its rules and the time it has left.
- **Concentration**: the spell you concentrate on, wherever its effects are, and the time it has left. **End** ends it, after asking. Some spells kept for their whole time leave something for good: Flesh to Stone, Wall of Stone.
  A spell that would end it says so when you hover its button, and in its choices.
- **Groups**: Actions, Bonus Actions, Reactions and free Actions, always in that order, then your spells by level, Items, and Common.
  Click a group's name to fold it; this browser remembers it. A long bar scrolls.
- **Fold the bar**: the arrow at its top right leaves only the creature and this turn's counters, so you can see the map. Clicking a counter
  still shows the Actions that spend it. The arrow brings the whole bar back.
- **Knock out**: off at first. While it is on, this creature's melee attacks knock out whoever they drop instead of killing.
  In 2024 it has 1 Hit Point and is Unconscious until it regains any, an hour passes, it rests, or a creature beside it uses Free (a DC 10 Medicine check).
  In 2014 it is stable at 0. Damage that would kill it outright still does. Reactions, such as Opportunity Attacks, are not included.

To use an Action, target the creatures you mean with Foundry's targeting, then click its button. Or click the button first: with nothing targeted, the next creatures you click are its targets. If the Action can end or burn a lasting area near you, such as Disintegrate and a Wall of Force, click an empty space to pick that area. This works from your sheet and the hotbar too. For Dispel Magic, click an empty space to pick a lasting area or a spell on an object instead.

- For an Action used on several creatures, the message at the top shows how many you have chosen. Press Enter when you have enough. The last one you may choose finishes by itself.
- Click a creature again to remove it. For darts and rays, such as Magic Missile, clicking it again sends it another one.
- Escape or right-click cancels, and nothing is spent.
- When the Action is done it lets go of its targets, so the next one asks for its own. If it was refused or cancelled, the targets you chose before it stay. To keep an enemy targeted from one Action to the next, turn on **Keep targets after an Action** in the settings.
- In a form that can't use them, such as a beast's, your own weapons are not on the bar. They are back when the form ends, and your sheet still lists them.
- While you pick a creature or a place, the bar folds to its top line so you can see the map. An open character sheet does the same. A message says what to click until you have, and ending the turn cancels it.
- **No target you can see.** If a creature is invisible, or you play without a map, use the attack with nobody targeted, or click an empty space when it asks for a target. You are asked first. If you agree, it costs what it always does (Action, spell slot, ammunition) and the attack and damage are rolled. Nothing is applied: the GM decides whether it hits, and applies the damage. **Attack an unseen creature** rolls with Disadvantage. Extra damage that only some targets take, or that comes once a turn (Sneak Attack, Hunter's Mark), is not rolled. This works for damage and healing too; for a save, the card shows your DC. An Action with several attacks, such as Scorching Ray, rolls each one with its own damage. Magic Missile's darts share one damage roll, as always.

**Click an enemy to attack.** On your turn in combat, with one Token selected, click a hostile creature. Your first usable weapon attack that reaches it is made, melee before ranged, or else an Unarmed Strike.

- Hover the enemy first to see which attack that is, and whether the enemy is out of range.
- Out of range, or behind Total Cover: the first click shows the way there within your movement, and warns of Opportunity Attacks and dangerous areas. Click again to walk it and attack. If something stops you on the way, no attack is made.
- A click never casts a spell or spends a limited use, and the first click never moves you.
- Dragging, holding the button down or holding a key does not attack.
- It is for players: a GM's click still selects the Token. Turn it off with **Click an enemy to attack** in the settings.

- **Choices.** An Action with choices asks them first. The dialog offers only what you can pay, and previews what it spends, the dice and the save. A spell also has small slot buttons that cast it at that level directly. A level you can't use now is greyed out: hover it to see why.
- **Rituals.** Outside combat, a prepared spell with the Ritual tag can be cast without a slot: choose **Ritual**. The 10 minutes it adds to the casting time are by hand.
- **Areas.**
  - For a sphere or other centred area, click where it centres.
  - For a cone or a line, click a corner on the edge of the Token it starts from, then the direction. If you are in the air, it goes down to the place you click, and a note says how many feet and how many creatures it hits. Press L to keep it level instead, and L again to undo that.
  - Before you click, the creatures it would reach are outlined: allies in amber, others in red.
  - Escape or right-click cancels, and nothing is spent.
- **On your turn.** In a started combat you use Actions and Bonus Actions, and move, only on your own turn. Reactions, Legendary Actions and a readied Action are for other creatures' turns, and so is a move someone gives you. A creature you control that has no place in the turn order acts on your turn. The GM can do any of this at any time.
- **Greyed out.** Hover a greyed-out button to see why: no slot left, an item not equipped or attuned, or it isn't your turn. If something stops you from acting, it is named: "Action blocked: Stunned". The counter says it too. A cost you can pay only in part says so: "Ki: needs 3, 1 left". A creature that is dead or Unconscious can't use any Action, not even a free one. Spells you haven't prepared don't appear at all, except Rituals outside combat for a creature with Ritual Adept.

**On a number key.** Drag an Action from your sheet to Foundry's hotbar, and its slot uses it. Drag anything else there and its slot opens it.

**End Turn** is on the action bar while it is your turn, and in the turn order at the top of the screen. Hover the one in the turn order to see what you haven't spent. If you still have your Action, the first click asks and a second click ends the turn. Turn the question off with **Ask before ending a turn with an Action left** in the settings.

**The turn order.** At the top of the screen, a gray portrait with a check has acted this round. Creatures of one side who stand next to each other share a frame. Point at a creature there to highlight its Token, and click to move the view to it.

**The party.** At the left of the screen, below the Scenes, the party frame shows the characters played by the players, each with the creatures it controls that are yours, such as a companion or a summon, below it. Everyone sees portraits, names and conditions, and each character's Hit Points, temporary Hit Points (after a plus sign) and death saves. What a creature concentrates on (an icon with a gold border) shows only for your own creatures; the GM sees all of it. Nobody but its player and the GM sees the Hit Points of a character whose Token the GM hid. In a fight, the turn order shows everyone who is concentrating. Point at an icon for its name.

- Click a creature to move the view to its Token. If it is yours, that selects it too. Double-click to open its sheet, if you may read it.
- While you choose a target, a click in the frame counts as a click on that creature's Token. It has to be on this Scene, in your sight and in range.
- Click **Party** to fold the frame. Shift+P hides it or shows it again, as does **Show the party frame** in the settings.

**Choosing who goes next.** If the GM has turned on **Allies next to each other choose who goes next**, allies in one frame choose their order. Press **Go next** under one of them, and that creature takes its turn before the others in the frame who haven't had theirs.

- You can press it for your own creature at any time, and for an ally in your frame while it is your turn.
- While the creature whose turn it is has done nothing yet, the button is **Go now**: the other creature takes its turn at once. The first one waits, marked with an hourglass, and goes on right after. It loses nothing, and its turn doesn't start a second time.
- Once a creature has moved or used anything on its turn, it finishes that turn first.
- Each creature still takes one whole turn a round. A mount and its rider go together.
- Hover **End Turn** to see what the current creature has left, which of your creatures in the frame still act, and who is next.
- The order you choose stays for the next rounds, and you can change it again.
- A creature that is neither side's, or an enemy between you, parts the group.

**Other creatures in your way.** You can move through the space of any creature that isn't hostile. You can move through a hostile creature's space only if it is Tiny, two or more sizes larger or smaller than you, or Incapacitated. You can't end your move in another creature's space. The GM's own drags are not checked, and the GM can turn the rule off with **Creatures block movement** in the settings.

**Up and down.** In a fight, going up or down costs movement like going sideways. Choose Fly, Climb or Swim on your Token first, so the right Speed is used. A step along and up at once counts as one diagonal step: 5 feet, unless Foundry's Grid Diagonals setting counts them another way. If you rise out of an enemy's reach, it can make an Opportunity Attack. Stairs between Levels count too. Falling costs nothing, and a rider goes up with its mount for free.

**Ctrl+Z** takes back your last move. In a fight you get its movement back. It no longer works once an Action, a reaction, an area or a new turn has followed the move, or if the move dragged or carried another creature: ask the GM then.

**Jumping.** Use Jump among the common actions and click where you land. It costs only the movement. You jump over Difficult Terrain, pits and fire on the ground, but not over a creature that blocks you or through a wall. If you land in Difficult Terrain, you roll Acrobatics: below 10 you fall Prone. You can also choose the Jump movement type in Foundry and drag your Token. In combat a jump goes as many feet as your Might score if you walked 10 feet right before it, or half that from a standstill. The label at your Token says when a jump is too far. While you are mounted you can't jump by yourself: move your mount.

**Scenes without a grid.** Outside combat you move your Token freely. In combat a move costs its distance in feet, rounded down. Ctrl+Z takes back a route with waypoints one waypoint at a time. Your reach and range run from the edge of your Token to the edge of your target's. Areas such as Fireball need a square or hex grid. Creatures don't block your way there and get no Opportunity Attacks: the GM decides.

**From the keyboard.** Shift+B goes to the action bar. Tab moves from button to button, Enter uses the Action, and Escape leaves the bar. Shift+O goes to the turn order, to the creature whose turn it is; there Enter moves the view to a creature. Shift+N presses End Turn. Shift+G goes to the party frame; while you choose a target there, Enter takes the creature. When the Action can have more targets, Space takes the next one and Enter finishes. Change these keys in Foundry's Configure Controls.

**Common actions** are in the Common group: Dash, Disengage, Dodge, Ready, Ready a Spell, Help, Hide, Grapple, Shove (Prone or Push), Unarmed Strike, Improvised Weapon, Search, Study, Influence, Escape, Jump and Utilize. Target a dying creature within 5 feet and Stabilize appears there too: a DC 10 Medicine check. While you are Prone, Stand Up appears: on your turn it spends half your Speed. Until you use it you can only crawl: every foot costs 1 extra foot, and in combat you can't fly or burrow. In combat you can't take Prone off by hand; the GM can. While you are Burning, Extinguish appears: it takes your Action, puts the fire out and leaves you Prone. Next to a trap you have found, Disarm Trap appears: a Sleight of Hand check. Next to a locked door or chest, the ways you can open it appear: pick the lock, force it, or use its key if you carry it.

**Improvised weapons.** Improvised Weapon swings an object at hand, such as a chair or a bottle, at a creature within your reach, and Improvised Weapon (Thrown) throws it: normal range 20 feet, long range 60. Either deals 1d4 plus your modifier: Might when you swing it, Agility when you throw it. You don't add your Proficiency Bonus to the attack roll. Choose the damage type that fits the object; the GM has the last word. For an object that is much like a real weapon, such as a table leg like a Club, the GM can give you that weapon instead.

**Riding.** To ride a creature, target it from within 5 feet and use Mount, which then appears in the Common group. It must be at least one size larger than you, not hostile, and not riding another creature itself. If the creature isn't yours, whoever controls it is asked whether it is willing: its player, or the GM. On your turn it spends half your Speed. Choose how it acts:

- **Controlled**, for a trained mount such as a Warhorse or your Find Steed. It takes its place just before you in the turn order. You move it by its own Token, on your turn too, and it can only Dash, Disengage or Dodge.
- **Independent**, for a mount that acts as it likes. It keeps its own turn. A character is always independent, and so is a mount that another rider already controls.

Your Token goes wherever the mount goes and can't be moved by itself. You reach from any part of the mount's space, and a burst such as a Fireball that touches the mount reaches you too. A lasting area, such as a cloud, counts the space under your own Token. An enemy the mount leaves can make an Opportunity Attack against the mount, not you.

When something moves the mount against its will, or knocks it or you Prone, you make a DC 10 Agility save. On a failure you fall off beside it, Prone. Dismount, also half your Speed, puts you in the free space beside the mount nearest you. The ride also ends when either of you dies, your mount disappears, or you are moved away from it. It goes on after a fight, and through a portal, which takes you along with your mount. When the party's Tokens are placed anew on the next map it doesn't: once the GM activates that map, mount again there.

**Traps.** Search (Perception) finds a hidden trap within 30 feet when your total meets its DC. A pit's lid is found with Study (Investigation) instead.

**Hide** is greyed out until you are Heavily Obscured, or behind Three-Quarters or Total Cover from every foe that has a line to you. You make a Stealth check against DC 15; on a success you become Invisible. That ends when you make an attack roll, cast a spell with a Verbal component, or a foe's Search finds you. If you make a loud noise, end it by hand.

**Ready** keeps your Action for later. Use it on your turn and say what you wait for. Until your next turn starts you are Readied: on another creature's turn, the first Action you use costs your Reaction instead, and Readied ends. A readied weapon attack is one attack, even with Extra Attack. To move instead, use Readied Move, which appears in the Common group on another creature's turn: it costs your Reaction, and you then drag your token up to your Speed.

**Ready a Spell** holds a spell. Choose the spell and its slot: the slot is spent now, and you hold the spell with Concentration. On another creature's turn, cast it for your Reaction without a slot. If you lose Concentration, or your next turn starts first, the spell and its slot are lost. A spell you cast without a slot, through a feature, is readied with Ready instead and paid for when you cast it.

## Weapon actions

If the GM turned on **Weapon actions**, small buttons beside each weapon on the action bar make extra kinds of attack with it. A weapon you can hold in one or two hands has them once: beside its two-handed attack, or beside the one-handed one while you hold a Shield. You need proficiency with the weapon. Each costs what the weapon's attack costs and works once per Short Rest, whichever weapon you use it with. Giving the weapon away and taking it back does not return the use. A used one is dimmed until then. Hold X over one to read what it does. The use is spent on a miss too. Saves are against 8 + the ability modifier of the attack + your Proficiency Bonus.

| Weapon action | Weapons | On a hit |
| --- | --- | --- |
| Bleeding Cut | Melee, Slashing | Fortitude save or Bleeding: 1d4 damage at the start of each of its next 3 turns |
| Wide Sweep | Heavy, Slashing | One attack against every creature in reach, allies too, without your ability modifier in the damage |
| Butt Strike | Martial melee, Slashing, not Light, Finesse or Reach | A Bonus Action for 1d4 Bludgeoning; Fortitude save or no Reactions until your next turn |
| Knock Down | Melee, Bludgeoning | Might or Agility save or Prone. Not while you use the Topple mastery |
| Jarring Blow | Two-Handed, Bludgeoning | Fortitude save or no Reaction or Bonus Action until your next turn |
| Find the Gap | Melee, Piercing | The target's AC is 2 lower until your next turn |
| Rush In | Melee, Piercing, not Light or Finesse | Reaches 15 feet farther, and a hit brings you to the target without provoking Opportunity Attacks. Not while Prone or while your Speed is 0 |
| Strike and Slip | Finesse, melee | You provoke no Opportunity Attacks for the rest of the turn |
| Drag In | Reach | Might save or a Large or smaller target is pulled 10 feet to you |
| Pinning Shot | Ranged | Might save or Speed 0 until your next turn |
| Shoot Through | Two-Handed, ranged, Piercing | One attack against every creature in a 60-foot Line, without your ability modifier in the damage |

## Reactions

Each reaction on the bar has a toggle that cycles through four policies:

- **When it matters** (the default): you are asked when it could change the result. If a hit would land even with Shield's bonus, you are not asked and you keep your Reaction. When only two creatures' reactions together could stop it, the first is asked, and the second once it could finish the job. A reaction that does something else too, such as dealing damage, always asks.
- **Ask**: you are asked every time it could be used.
- **Always**: it is used for you, without asking, even when it changes nothing.
- **Never**: it is never offered.

An Action you are offered after a hit, such as Divine Smite, has the toggle too. A feature without a button, such as Portent, shows as a small picture with its toggle at the end of your Reactions.

A reaction is offered only when you can pay for it. Its prompt has one button for each option, with its cost, so one click answers. A spell you can cast at several levels has one button, which says the slot it uses, and a small button beside it for each other slot. **No reaction** (**Don't use** when the choice costs no Reaction, such as Divine Smite) is last and is the default: Enter, Escape or closing the prompt spends nothing. The Tab key goes from it to the first reaction. Prompts have no time limit. If you're away, the GM can answer for you, and you'll see "The GM answered this for you."

**Opportunity Attacks** come built in. Every creature makes one with its first melee weapon attack (or an Unarmed Strike) when a hostile creature it can see leaves its reach during combat, upwards too. Disengage prevents it. While you drag your Token, the ruler warns you of each Opportunity Attack your path would provoke. Its policy is in the Common group.

## After an Action

Each Action posts one chat card: one row per target with its outcome (Hit, Critical hit, Miss, Saved, Failed save, Immune), and the rolls. Damage and misses also float over the Tokens. Reactions post cards of their own. Below a d20 roll of a player's character, Breakdown opens where the number came from: the die, each bonus and what gave Advantage or Disadvantage. Only the GM sees it for monsters, on cards only the GM reads. The same line says when the roll had Advantage or Disadvantage, showed a natural 1 or 20, or was rolled again: the old total is struck through beside the new, with what caused it. Damage shows the dice as they counted: raised to a minimum, rolled again or at their highest, with what was rolled in the Breakdown, and what half of it is when a creature saved. If an Action can't be done, only you see why.

A feature used just before a d20, such as Lucky or Restore Balance, asks whoever has it before the die is rolled, in an Action and for a check or save you roll from your sheet. Each option has its own button, before a roll and after it, and Enter keeps the roll as it is. The GM has to be connected for sheet rolls. A reroll does not ask again. It has a toggle on the action bar, as a reaction does.

Lucky, and any feature that adds Advantage or Disadvantage, could ask on almost every roll, so clicking its toggle opens a window where you choose when it does:

- **Only to cancel** (the default for Lucky, and for others about your own rolls): only when it would cancel Disadvantage on your roll, or Advantage on a roll against you.
- **Saving throws only**: never on attacks or ability checks.
- **When it matters** (the default for a feature that helps or hinders another creature's roll): in a fight, and on rolls the GM asks for.
- **Every time**: also on rolls from your sheet outside a fight.
- **Use it without asking**: on the first rolls it can, until it is used up.
- **Never**: it is not offered.

**Odds.** When targets are chosen, attack and save buttons can show the odds before you act, such as "56% to hit (+4 vs AC 15, disadvantage)". Below it is what gives the Advantage or Disadvantage: "Advantage: Prone". Something you can't see is never named. The GM always sees them. Players see them if the GM turns on **Players see the odds**, or against a creature an effect has revealed to them.

**What it would do.** The same tooltip, and the card over a creature you point at while attacking or aiming, tell the least and most damage or healing on that creature: "2~5 Fire if it fails". The GM and the creature's owner see it after Resistance, Immunity and the like, and healing only up to what it is missing. For any other creature you see what the Action deals "before its defenses", the same whatever the creature is.

The GM and the creature's owner also get a warning when the Action could kill it ("Could kill it", or "A hit kills it" when even the lowest roll does), or drop a character to 0 Hit Points, and when healing would do nothing, with the reason. A spell that would end your concentration says so, also on its slot buttons.

## Dice

The GM picks digital or physical dice. With physical dice, you roll real dice and type in what they show:

- for a d20 test, the natural d20;
- with Advantage or Disadvantage, the higher or lower of your two d20s;
- for damage, one total for each damage type.

The window's title names the creature an attack roll is against, or the one whose saving throw it is.

Under the field stand your bonuses by name, what gives Advantage or Disadvantage, and the lowest and highest total the roll can come to.

A result the dice couldn't have given is asked for again. After three in a row, a player's roll goes to the GM, and the GM's cancels the Action.
