# Macros and modules

What a script macro or another module may call. These calls work in this version, but none is promised to stay the same yet: check this page and the changelog after an update. Anything else on `game.wildpath` is the system's own and can change without a note.

## Use an Action

The quickest way needs no code: drag an Action from a sheet to the hotbar.

```
await game.wildpath.useItem("Actor.abc123.Item.def456");
```

It does what **Use** on the sheet does: it asks for choices and targets, checks the cost, and posts the card. It gives `false` when the Action can't be used. The user has to own the creature. To get the UUID, open the item's sheet and copy it from the button in its title bar.

With the item at hand, `await item.use()` is the same:

```
const item = actor.items.getName("Longsword");
await item?.use();
```

## Roll a check or a save

```
await actor.rollTest({skill: "stealth"});
await actor.rollTest({save: "agility"});
const roll = await actor.rollTest({ability: "might"});
if (roll) console.log(roll.total);
```

The creature's bonuses, Advantage and Disadvantage are its own, and the roll goes to chat. It is `null` when the roll was cancelled. The abilities are `might`, `agility`, `fortitude`, `intellect`, `wits` and `presence`. Skills are in lower case, with hyphens: `sleight-of-hand`.

## Deal damage or healing

For the GM only.

```
await game.wildpath.dealDamage({
  damage: {amount: 14, kind: "fire", save: {ability: "agility", dc: 15, half: true}},
  tokenUuids: canvas.tokens.controlled.map(token => token.document.uuid)
});
```

- `amount` is a whole number above 0. Roll it first if you need dice.
- `kind` is a damage type in lower case, `healing` or `temporary`.
- `save` can be left out. With it, a success takes half the damage, or none without `half`.

It answers `{ok: true}` once the damage has been started, and `{ok: false}` when something in it is wrong. Resistances, temporary Hit Points and concentration count, as from any Action.

## Have a creature go next

With the setting **Allies next to each other choose who goes next** on, this is the **Go next** button of the turn order:

```
await game.combat.goNext(combatant.id);
```

It gives `true` when the order has changed. For **Go now**, which takes over from a creature that has done nothing on its turn yet:

```
await game.combat.takeTurn(combatant.id);
```

## React to movement

```
Hooks.on("wildpath.automationEvent", event => {
  if (event.type !== "movement.completed") return;
  console.log(event.tokenId, event.data.actualDestination);
});
```

- The types are `movement.started`, `movement.transition` (each step), `movement.completed` and `movement.interrupted`.
- It runs on one browser: the active GM's, or the moving player's when no GM is connected. It tells what happened: it can't stop or change a move.
- A Scene without a grid sends none of these: use Foundry's own `moveToken` there.
- Other moments, such as a hit or a creature dropping, have no hook of Wild Path's yet. Foundry's own `updateActor`, `createChatMessage` and `updateCombat` run as in any system.

For something that should happen in play, a row **Something happens when...** on an item's **Rules** tab often does it without code: see the page Books and homebrew.
