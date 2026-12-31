# UI And UX Layer

Wild Path UI should be a command surface over the resolver layer. It should display state, gather
player or GM intent, and dispatch explicit command data. It should not decide rules legality or
mutate Foundry documents directly.

The current pure foundation is `module/helpers/ui-view-models.mjs`.

## Action Bar

The action bar view model turns an active actor, action list, and actor resource state into:

- action button state
- resource counters
- grouped action refs
- structured disabled reasons
- payment-option previews
- command payloads such as `action.use`

Availability is computed with the same action-economy payment discovery used by the resolver
layer. For example, the Wild Path rule that lets a spent Bonus Action be paid with an Action is
visible as an alternative payment option, not as a UI-only exception.

**In play (M6, 2026-10-14).** `WildPathActionBar` (`module/applications/action-bar.mts`) renders this view
model through `actionBarContext` (`helpers/action-bar-context.mts`).
- **Placement:** a frameless bar above the hotbar.
- **Creature shown:** the controlled Token's creature, else the user's assigned character. It shows only for
  an owner, and hides when there is none.
- **Contents:**
  - its Hit Points and Temporary Hit Points, and at 0 the death saves of a creature that makes them (`savesForDeath`);
  - the Action, Bonus Action, Reaction and movement counters, then the spell slots as one entry and the other pools
    (`counters`: `turn`, `slots`, `pools`);
  - **End Turn**, while the creature shown is the viewed combat's current one and the user may advance. It presses the
    carousel's button, so one handler asks and advances; the bar learns of the question from the carousel's render hook;
  - the creature's Actions grouped by their cost, in one order for every creature (Actions, Bonus Actions, Reactions, free,
    then other costs in the order of its Items); an unaffordable one is greyed, and its tooltip says why
    ("No 3rd-level slot left", "Ki: needs 3, 1 left", or that its magic item must be equipped and attuned);
  - its active conditions, with stack levels.
- **Use:** a click calls the real `Item.use()`, so the authority decides everything.
- **Updates:** it re-renders when that creature, its Items or its effects change.

**Area preview (2026-10-14, after Baldur's Gate 3).** While an area is placed, besides its fields, each creature it
would hit is outlined on its own spaces, exactly as the authority will find them (`foundryAreaTargetTokens`):
- allies, with the caster's own disposition, in amber;
- the others in red;
- hidden creatures only for the GM.

Live: Player1's Fireball over the Bandit Captain outlined the caster in amber and the Captain in red. A dead ally
was not outlined, since the authority does not target it either. Escape cancelled with nothing spent.

**Tooltips that explain, and a tidier bar (2026-10-14, after Baldur's Gate 3).**
- **Condition icons.** On the action bar and the combat carousel, hovering a condition shows:
  - its name and a short rules summary (each condition's `summary` key, with 2014 wording for the 2014
    conditions that differ);
  - the time left, for a temporary effect.

  The custom effects WildPath Actions apply (Dodging, Blessed, Raging) show too, after the conditions
  (`activeEffectViews`, `module/helpers/effect-views.mts`).
- **The bar.**
  - Buttons keep their size and wrap within their group, rather than overlapping.
  - The common actions show as icons, named in their tooltip.
  - While a creature or a place is picked on the canvas (`pickPoints`), the body has the class `wildpath-picking` and the bar
    shows only its header (2026-12-28). What to click is
    said until it is done (a permanent notice), and End Turn cancels it (`cancelPicking`).
  - Every button's tooltip names it, with its odds below when there are any.

**Two levels of tooltip (2026-12-30, U17).** An element marked `data-tip` has a tooltip of Wild Path's own, over Foundry's
TooltipManager, which is neither replaced nor changed.
- **When.** `describeTooltips` (`module/applications/tooltips.mts`) writes `data-tooltip-html` as the element is pointed at or focused,
  before Foundry's own listener shows it. Nothing is worked out as a row or button is drawn; `data-tooltip-text` is what it says until then.
- **What.** One view model a kind (`module/helpers/tooltips.mts`) and one template a kind (`templates/tooltips/`), which escapes every name:
  - `actionTip`: an Action or a slot (the bar, the sheet's rows). Short: why it can't be used, cost, range, attack or save, damage, odds, warnings;
    for one without such numbers the start of its text. Full: duration, materials, what gives the odds their Advantage, its text.
  - `itemTip`: gear and features on the sheet. Short: slot, armor, stage and the start of the text. Full: weight, price, metal and the text.
  - `conditionTip`: a condition (the bar, the sheet, the turn order, the party frame), or a whole portrait with the creature's name. Short:
    the rules summary (on a portrait the names alone) and the time left. Full: every summary, and what gave the effect (`effectSourceName`).
  - `rollTip`: a number of the sheet. Short: its parts (`breakdowns.mts`). Full: what gives that check or save Advantage or Disadvantage.
- **Which level.** The client setting `tooltipDetail` (short by default); the keybinding `tooltipDetails` (X) shows the full level while held.
  Foundry runs no keybinding while a button has the focus, so the key is also heard on the window then (a detached one too), never in a text field.
  It is let go wherever the focus is by then. A tooltip just left is not opened again by the key: nothing would close it.
- **Gone.** One the keyboard opened closes once its button is gone (`closeOrphan` in `hud-focus.mts`); under the pointer, Foundry sees to it.
  What an element told is worked out anew each time it is pointed at, and taken away when there is nothing more to tell.
- **Screen readers** read both levels at once: what waits for the full level is hidden from the eye alone (`for-readers`). What the element's own
  name says is `aria-hidden` in the tooltip, so it is not read twice. Only the description's text waits for them too.
- **Not told.** A player's unidentified Item: its shown name and text only, no numbers, price or odds. Secret sections of a text: to no one.
  A passage in a tagged language: to the GM alone. What gave an effect: to the GM, and to the creature's owner when a player's creature gave it.
- **Not changed.** Chat cards have no tooltips: Breakdown opens in place. Counters, hints and settings keep Foundry's plain ones.

Live: Player1's bar showed Prone's summary on hover, and the common actions as a row of icons.

**Spells by level, items, and slots on the button (2026-10-15, after Baldur's Gate 3).**
- **Groups.** Spells leave their cost group for one per level, Cantrips then 1st to 9th: the spell's
  `metadata.spellLevel`, else the lowest slot its `spell-slot` choice uses (not another slot choice, such as
  Contingency's stored spell's), else Cantrips: `spellLevelOf`, the level its scroll casts at too. A magic item's
  Actions (`flags.wildpath.grantedBy`) go in Items.
  Reactions stay together, with their Always, Ask or Never settings.
- **Slot buttons.** A spell whose only choice is its slot shows a small button for each slot level its creature has;
  one that can't pay now is greyed, with the engine's reason (2026-12-30: the resource request's `payment.unpayable`, each a
  payment option with its `failure`; never among its `options`, so nothing offers it). Clicking one casts it with that slot, with no dialog: `Item.use({configuration})`, which
  the authority checks like any choice. The spell's own button still opens the dialog.

Live (two browsers): Player1's bar showed Cantrips, 1st level and 3rd level groups, Fireball with a "3" button.
Clicking it went straight to placing the area; the 3rd-level slot was spent. With the Action spent, the buttons read
"Fireball: no Action left".

**Movement after a path (2026-12-30).** The Token ruler works out what a path leaves; `movementAfterPath(actor)` (token-ruler.mts)
keeps it for the path this user plans, and `watchPlannedPath` tells the bar, which writes it on its movement counter ("30 → 15")
without being drawn anew. Bar and ruler count the Speed of the Token's `movementAction` (`movementCounter`, 2026-12-31: Fly, Swim),
walking Speed where the creature has none for it. Each creature dragged has its own. It is what the counter will read: free feet (`movement.free`) are walked
first, and outside a fight nothing is shown, since a walk costs nothing there. The ruler's `refresh` without this user's plan ends it,
as its `clear` and `destroy` do.

**One counter's Actions (2026-12-30).** Each counter is a button. Choosing it hides the entries whose `data-costs` does not
name it, in the drawn bar, and opens folded groups without saving that. `costs` (action-bar-context.mts) is every resource
that may pay for an Action, usable or not: those that pay a capability of its cost, or of its choices (`choiceCapabilities`);
`spends` stays what its button spends now. The choice is kept over a redraw and dropped with the creature or when the bar closes. `costs`, `spends` and `lacks` are `idList`s: each id URI-encoded, as a homebrew pool's may hold a space. Escape is taken
in the capture phase only while something is hidden and nothing is dragged, so Foundry's own Escape works otherwise.

**The whole bar folded (2026-12-30).** `foldBar` keeps `bar` among `foldedBarGroups`. Folded, the pools and groups are hidden (72 px instead of
up to 45% of a 768 px screen); a chosen counter's groups (`.bar-groups.only`) show above the header, so the counter stays under the pointer.

**How a counter shows (2026-12-30).** `meterView`: up to four uses as marks (their number stays for screen readers), movement
as a bar beside its number, anything else as a number. `lacks` names the counters an
Action or slot can't be used for want of (`INSUFFICIENT_RESOURCE` only), which the bar marks while it is pointed at.

**What a button takes (2026-12-30).** `takes` marks each button with the turn counter it spends now (a Bonus Action the Action
pays for is marked as an Action), else what its cost asks: its controller's cost where it has one. Null for a pool's or
movement only.

**Every reaction setting has a toggle (2026-12-30).** `holdsReactionPolicy(item, items)` (automation-events.mjs) says whether
anything reads an Item's setting: its reaction Triggers, an automatic Trigger with a `use` choice, `turnEndOffer` or
`portentDice`. An Action shows the toggle beside its button; any other Item has a small picture of its own at the end of the
Reactions. A Trigger that says how it is answered (`policy`) reads no setting, so it has none (the converter writes it for what happens on every hit: a Ghoul's Claw's save). An effect's reactions have none
either: their setting has no Item to be kept on.

**When the bar redraws.** `refreshActionBar(wait)` works the bar out again, odds included, once nothing asked for 50 ms. A
Token's step (only `x`, `y` or `elevation` changed) and a changed Actor, Item or effect wait 250 ms (`SETTLE_MS`), so a
walk saved step by step, or an Action's cost, damage and effects saved one after another, redraw once, when they pause;
it never puts off a redraw already waiting. A creature's own walk still redraws its bar as its spent movement is stored.

**Movement that warns (2026-10-14, after Baldur's Gate 3).** `WildPathTokenRuler` (`module/applications/token-ruler.mts`,
`CONFIG.Token.rulerClass`) adds two things to a dragged Token's destination label:
- **Movement left.** The creature's remaining movement less the path's cost, shown as "Not enough movement" in red
  when it would run out. The authority still decides. In combat Foundry measures this turn's recorded moves and the
  planned path as one; the recorded part is paid already, so only what lies beyond the last recorded (`passed`) waypoint
  is subtracted, and only it is warned of (2026-12-28). `CONFIG.Token.movement.costAggregator` charges a larger creature as
  the authority does: Difficult Terrain when any of its spaces is in it (V14's own takes the median), dragging when none of
  them is still beside the creature dragged.
- **Opportunity Attacks.** Each hostile creature, still with its Reaction, whose reach the path leaves. The
  reactors are the production reaction provider's observers, and the reach relations are the authority's
  (`movementTransitionRelations`), sampled at each grid step (`observersLeftBehind`). Hidden creatures show only
  to the GM, and one that can't perceive the mover (Blinded, or the mover Invisible) is left out (`needsSight`).

- **Lasting areas (2026-10-15).** "Enters Burning Ground" for each lasting area that acts on a creature (it has
  triggers; a Daylight does not) that the path walks into without starting in it. One hidden from Players names
  itself to the GM only. Difficult terrain is already in Foundry's own cost on the label. Where each area lies is worked
  out once per label, not once per step (`areasEntered`).

The label template is WildPath's own (`templates/hud/waypoint-label.hbs`), laid out like Foundry's.

Live (two browsers): Player1 dragged the Prone caster four squares from the Bandit Captain. The label read
"20 ft · 5 ft left · Opportunity Attack: Bandit Captain". A step that stayed in reach read "5 ft · 20 ft left",
with no warning. Releasing on the start square moved nothing. Later (2026-10-15) the GM's drag of QA Caster into
Player1's Burning Ground read "20 ft · Not enough movement · Opportunity Attack: Bandit Captain · Enters Burning
Ground"; cancelling moved nothing.

**Floating combat text (2026-10-14, after Baldur's Gate 3).** What happens to a creature rises over its visible
Tokens on every client (`module/applications/floating-text.mts`), with Foundry's scrolling text:
- **Health:**
  - Damage shows as "−8 Fire", coloured by its first type (fire orange, cold blue; weapon damage red), and healing
    as "+3" in green. The damage commit passes its types, most first, in the update's options
    (`wildpath.damageTypes`).
  - The client making the change records it in the update's options in `WildPathActor#_preUpdate`, and every
    client floats it in `_onUpdate`. That covers unlinked Tokens, whose update reaches each client through
    their delta, and a GM's edit on the sheet.
- **Outcomes:**
  - A named target's Miss, Critical hit or Saved floats on each client that can see the card. The card carries
    them as `flags.wildpath.floating`.
  - "Immune" floats over a target the Action gives a condition it is immune to, when the condition reached it (no
    miss, and no success against an "on a failed save" one). The card adapter checks the target Token's Actor.
  - A blind card floats only for the GM.
  - Foundry already floats a condition's name when it is added or removed.
- **Sounds (2026-12-27, `module/applications/combat-sounds.mts`):** what floats is heard too, on the clients that see it
  float, so a creature or card a player may not see stays silent for them. The world setting `combatSounds` is
  `{<cue>: [files]}` (`damage`, `damage-<type>`, `critical`, `miss`, `saved`, `healing`); a cue with several files plays one
  at random, a damage type with none plays `damage`. The same cue again within a quarter second is one sound (an area).
  No files ship; the GM picks them in a settings menu, and each player may turn them off (`hearCombatSounds`).

Live (two browsers): Player1's client floated "−8" over QA Caster when the Bandit Captain hit. It floated "−13"
over the Captain, an unlinked Token, when Fire Bolt hit, and "Miss" when Fire Bolt missed. Later (2026-10-15)
Player1's Fireball floated "−18 Fire" and "−36 Fire" in orange, and "Shove: Prone" against a creature immune to Prone
floated "Immune" on a failed save.

**Odds before acting (2026-10-14, after Baldur's Gate 3).** With targets chosen, each attack and save Action on
the bar shows the odds as a badge, and one line per target in its tooltip:
- an attack: the chance to hit, as "+4 vs AC 15, disadvantage";
- a save: the chance the target fails it, as "DC 13, +2", or that it fails automatically.

`foundryActionOdds` (foundry-multiplayer-runtime.mjs) computes them from the authority's own numbers:
- the attack modifier;
- the target's defense;
- every advantage and disadvantage, adjacency included;
- the save DC and the target's save bonus, roll mode and automatic failures.

Area and self Actions show none. Who sees them:
- **The GM** always.
- **Players**, when the `playersSeeOdds` house rule is on (maintainer decision: off by default).
- **A player's creature** against a target bearing an effect that creature applied with a `Reveal` rule, such as
  a martial's "size up". The builder's rule rows offer it as "Reveals its AC and saves to whoever applied it".

The bar refreshes when the user's targets change, when a creature moves, when a target's effects change, and when
the house rule changes.

**What an Action can roll (2026-12-30).** An Action's lines (`actionLines`: the bar's tooltip, a sheet, the choices dialog)
lead with the least and most of its damage and healing, then the formula: "4~11 Fire (1d8 + 3)".
- `expressionRange` (value-expressions.mjs) gives any ValueExpression's least and most; a part that can't be known gives null.
  `rollBounds` holds a typed-in roll to the same ends.
- `outcomeEnds` (action-pipeline-resolver.mjs) gives a whole Action's: the values its damage and healing stages read, with
  every component at its least or its most, built from the roll requests the pipeline would make. A dice floor, a maximized
  part and dice taken off count as they do when rolled.
- No range is shown, only the formula, when the amount is known only as it resolves: a random draw, a share of the damage
  dealt, Hit Point Dice, a term nobody can read yet.

**What an Action would do to a target (2026-12-30).** `foundryActionOutcomes` (foundry-multiplayer-runtime.mjs) tells, for each
target, the least and most of the damage or healing on that creature: "Goblin: 2~5 Fire if it fails".
- **One calculation.** `previewTargetOutcome` (outcome-preview.mjs) runs the two ends of `outcomeEnds` through the resolvers a
  roll goes through: `resolveActionDamage`, `resolveDamageDurability`, `resolveActionHealing`, `resolveHealingDurability`. So
  Resistance, reductions, thresholds, a saved half and Evasion count as they will. It spends, rolls and writes nothing.
- **Several hits** on one target are told in all and each: "3~18 Fire if all 3 hit (1~6 each)". Each goes through the
  creature's defenses on its own. Without chosen shares they are shared evenly. "Each" is the least and most of any one of them,
  as a once-a-turn extra is on the first alone.
- **Healing** is told up to the Hit Points the creature is missing. Temporary Hit Points are told as given, with what its rules add.
- **Where.** The bar's tooltips, slot buttons too, worked out when one is pointed at or focused; the card over an enemy a click
  attacks, and over a creature an Action is being aimed at (token-card.mts), once for each creature pointed at; and the
  choices dialog, for the targets already chosen (the first 12, then how many more: `namedOutcomes`).
- **Who sees what.** The GM and the creature's owner: all of it. Another player: the plain range, marked "before its defenses",
  the same whatever the creature is, so neither a changed range nor a missing line tells anything. A creature whose `damage` is
  revealed: the range after the Immunities, Resistances and Vulnerabilities its player is told, never its reductions,
  threshold or Hit Points. `playersSeeOdds` does not change this: it shows chances, not defenses. Nothing of a creature hidden or out of sight.
- **Not told:** a critical hit's damage, damage on a miss, an area's targets, healing divided among several, and healing on
  a creature whose own rules change it as it lands (`healing.received`), where no number is shown rather than a wrong one.

**Warnings before acting (2026-12-30).** Below those lines, in bold words as well as in the warning colour on the card:
- **At 0 Hit Points** (`fateOf`): "Could kill it" when the most reaches its Hit Points and Temporary Hit Points, "A hit kills it"
  (or "if every hit lands", "if it fails", "Will kill it") when even the least does. A creature that makes death saves "drops to
  0 Hit Points", unless the damage left over is its maximum or the Action kills outright; one an attack knocks out says so. The
  dying rules judge it (`dyingConsequence`, foundry-v14-dying.mts), as they do once the damage lands. What is sure to keep it up
  (Death Ward) takes the warning away; a rule asking for a save makes it "could".
- **Healing that does nothing:** it is dead, a rule bars it (named, as the odds name a reason), or it is at full Hit Points. So is one that can't gain Temporary Hit Points. A creature the
  Action leaves untouched, by its own rules or a lasting area's (`bars.unaffected`), is "Not affected by this".
- **Concentration:** an Action or a spell slot's button that starts another says which one it ends.

The first two only for the GM and the creature's owner: any other player would learn its Hit Points from them, or from their absence.
A creature already at 0 has no warning, and a critical hit is not counted in "the most".

**Known defenses (2026-12-06, gap cluster p-reveal-defenses).** Each Action that deals damage or applies a condition also lists, in its tooltip,
what the user knows of each target's defenses: "Goblin: immune to Poison, Poisoned; resistant to Fire", or that it has
none (`foundryKnownDefenses`, `knownDefensesLines`, `WILDPATH.KNOWN.*`). The GM always sees them; a player's creature
when the target reveals `damage` to it (a `Reveal` rule, rule-elements.md: Know Your Enemy's effect on it, Hunter's Lore
on a creature its own Hunter's Mark marks). The house rule shows odds only, not defenses.

Live (two browsers):
- The GM saw Fire Bolt at 25% against the Bandit Captain (+4 vs AC 15, disadvantage from Prone) and a Wits save
  at 50% (DC 13, +2). Player1 saw nothing.
- Player1 used a test "Size Up" on the Captain. Player1 then saw the same odds against the Captain, but none
  against QA Saver.
- With the house rule on, Player1's bar showed odds against QA Saver at once: 56% to hit and 60% to fail.

**Reaction settings (2026-10-14, after Baldur's Gate 3).** Each reaction on the bar has a small toggle that
cycles Ask, Always and Never ([reactions.md](reactions.md)). Live (two browsers): Player1 clicked QA Caster's
reaction to Always. The Bandit Captain's hit then triggered it with no prompt, and its card posted before the
damage. Set to Never, it was not offered. Set back to Ask, Player1 was prompted and chose it.

A creature's Legendary Resistance counter has the same toggle (rule-elements.md, "Legendary Resistance"). Live: the
GM set an SRD Unicorn's to Always, and its next failed save succeeded without a prompt.

Live (two browsers, 14.369): Player1 controlled their hero, whose bar showed Exhaustion 2 and movement
20/20. Melee Strike, imported from the WildPath Actions pack, rolled `1d20 − 4` from the bar. The Action
counter went to 0/1 and the strike button greyed out.

## Action Configuration And Preview

The future gameplay HUD should render `ActionChoiceRequest[]` from
`module/helpers/action-configuration.mjs`, collect explicit choice responses, then render
`ResolvedActionPreview`.

The HUD may display choices such as casting resource, optional modifiers, selected damage type,
resulting damage expression, and costs. It must not calculate upcast damage,
damage-type substitution, or payment legality itself. Those come from Action Configuration and
Action Economy so the previewed configuration is the same configuration later consumed by
`ActionResolver`.

**Done (2026-10-14).** `Item.use({configuration})` asks an Action's choices before it is used, unless
`configuration` (`{choices}`) is given. This covers the action bar, the sheet and macros alike.
- The dialog (`promptActionConfiguration`, foundry-v14-prompt-adapter.mjs) shows the authority's own configuration
  controls. Only payable options are offered.
- Under them is a live preview from `createResolvedActionPreview`, refreshed on every change: what the choice
  spends, the damage dice it makes, its healing, what it adds to a Hit Point maximum (Aid), and the save. Healing read from the damage dealt (`amount.damage`)
  reads as its share in words ("Half the Necrotic damage dealt"; the whole amount, half of it rounded down, or "Based
  on" for any other expression). A formula neither `formatFormula` nor the preview's own `formula` can write is left
  out, never shown as its expression type.
- Confirming sends `{choices}` with the intent, and the authority checks them again. Cancelling cancels the use.
- An Action with no active choices opens no dialog, nor does one whose only choice is a payment with one option that spends
  nothing (a readied spell's slot), unless it would end Concentration or is a Ritual.
- Live (Player1, action bar): a slot spell offered the 1st- and 2nd-level slots. The preview went from 2d6 fire to
  3d6 fire, and confirming spent the 2nd-level slot and rolled 3d6.

## Combat Carousel

The carousel reads Foundry's own Combat. It should not keep a separate authoritative turn order or refresh model, and it
should not expose a manual Actor start turn command. Advancing real Combat is the player-facing way to reach turn recovery.

**In play (M6, 2026-10-14).** `WildPathCombatCarousel` (`module/applications/combat-carousel.mts`) renders
`combatCarouselContext` (`helpers/combat-carousel-context.mts`).
- **Placement:** a frameless strip at the top centre, shown while the viewed combat has started.
- **Contents:** the round, then each turn in Foundry's order: portrait, name, active turn, and defeated
  combatants dimmed. In a narrow tile the first words a name shares with another give way to the rest (`sharedLeads`, over the
  names that user sees); the tooltip has the whole name. A creature whose turn of this round is over (`stillToAct`: its recorded turn start, never its
  place alone; none after the running turn, so stepping back clears it) has a gray portrait with a check. Creatures of one side next to each other share a faint frame (`turnFrames`, over the turns this user
  sees, so nothing tells of a hidden one). Each portrait also shows the creature's active conditions, as its Token already does.
- **Disclosure:**
  - A health bar shows only to the GM and to owners of the creature.
  - A hidden combatant shows to the GM alone. During its turn, players see no active portrait.
  - Health and conditions come from each combatant's own Token creature, so unlinked Tokens of one Actor
    stay apart.
- **Commands:**
  - A portrait pans to its Token, if the user can see it, and selects it for an owner. Pointing at a tile, or the keyboard's focus on it,
    highlights that Token through Foundry's own `_onHoverIn`; for one the user can't see, or a secret one (`_canHover`), nothing happens.
  - **End Turn** shows to the GM and to the owner of the creature whose turn it is. It calls Foundry's
    `Combat#nextTurn`, so turn order and WildPath's turn automation stay Foundry's.
  - With shared turns on (combat-timeline.md), the frame is clearer, and **Go next**
    shows on each creature this user may have go next. While the creature on its turn has done nothing, the button is **Go now** and takes
    over; the one that waits has an hourglass on its portrait. Both are one button to the keyboard, so the focus stays; once that button goes,
    the creature's portrait has it (`_syncPartState`).
    End Turn's tooltip then adds which of this user's creatures in the group still act, and who is next in the order this user sees (`recap`).
- **From the keyboard** (`applications/hud-focus.mts`): Shift+B goes to the action bar, Shift+O to the turn order's current
  creature, Shift+G to the party frame, Shift+N presses End Turn, Shift+P shows or hides the party frame; each can be changed in Configure Controls. Tab, Enter and Escape work from there.

Live (two browsers, 14.369):
- The GM saw all three combatants, including a hidden ambusher.
- Player1 saw two, with health only on their own hero, and no End Turn button during the goblin's turn.
- On the hero's turn, Player1 ended it from the carousel.
- A portrait click panned to the goblin.
- The carousel closed when the combat was deleted.

## Party Frame (2026-12-30)

`WildPathPartyFrame` (`module/applications/party-frame.mts`) renders `partyFrameContext` (`helpers/party-frame-context.mts`).
- **Who:** `partyMembers` (the party a Party Rest, the landing page and XP use), in the sidebar's order. Below each, the creatures on the viewed Scene it
  controls (`system.companion.controllers`) that this user owns.
- **Disclosure:** names, portraits and conditions are everyone's, and so are the Hit Points and death saves of the players' characters (owner,
  2026-12-31), unless the GM hid every Token such a character has on the viewed Scene. A controlled creature's Hit Points and anyone's
  concentration (its marker among the effects too) are only the owner's and the GM's, as all of these are in the carousel and on the landing page. The turn order alone shows an ally's concentration (owner, 2026-12-30). A creature of an unlinked Token has that Token's name.
- **Concentration** (`concentrationsOf`, adapters/foundry-v14-concentration.mts; the turn order and the landing page read it too) comes from one look per drawing at every
  creature's effects: most spells' effects are on their targets alone and leave the caster no marker. The turn order shows everyone's to everyone.
- **Updates:** the list of creatures is kept (`roster`) and looked for again only when who is in it may have changed: an Actor made, deleted, given or
  taken, a companion's controllers, a user's role, a Token on or off the viewed Scene, another Scene. Any other change draws it only when it is one of theirs, or an effect somebody's concentration keeps.
- **Commands:** `goToToken` (`hud-focus.mts`), as the carousel's. While `isPicking()`, `pickAt(token)` (`area-placement.mts`) is the aim's next click: the same
  `accept` and `take`, on that Token even where another lies over it. For an area or a landing it is a click on the Token's middle.
- **Placement:** inside Foundry's `#ui-left-column-2`, under the Scene navigation, so it moves with the tools' columns and has their scale. Its bottom margin clears
  Foundry's list of players, or, where the action bar could reach under it (a low screen with a large Interface Scale), the bar's greatest height. It writes where it ends to `--wp-party-right`, and the carousel, which is centred, keeps clear of that on both sides.
- **Settings:** `partyFrame` (client); folded is `party` among `foldedBarGroups`. The landing page hides it, as it shows the party itself.

## Character Sheet (M6, 2026-10-14)

The actor sheet renders `createActorSheetViewModel` (`helpers/character-sheet-view-models.mjs`) and
leaves the rules to the documents:
- **Header:** AC, level (characters) or threat (NPCs), and every Speed besides walking. The AC is the
  effective one attacks roll against (`resolveActorDefense`: gear, effects and auras). The overview's Armor Class
  field is a typed AC that replaces the worked-out one; blank ("Auto") works it out from armor and Agility.
- **Attunement:** a gear row that needs attunement has an Attuned toggle beside Equipped. Its rules count only when
  both are on; a fourth attunement is refused (2024: three at most).
- **Rests:** Short and Long Rest buttons call `Actor#rest` (a Short Rest first asks which Hit Dice to spend,
  a Long Rest asks for a yes). The chat then says who rested, to GMs only for a creature no player owns. During a fight
  (`movementTracked`) the buttons refuse a player; the GM may still rest a creature. Party Rest is not limited. A rest a
  Forbid bars is refused before the Hit Dice are asked, and a class level one bars (`level-up`) is refused at the
  level-up button and before a dropped class is created (rule-elements.md "Rests and class levels").
- **Rolling tests (G8, 2026-10-15):** each ability has a check and a saving throw button, and each skill's name rolls
  its check (`Actor#rollTest`): the creature's bonus (proficiency or expertise included), its bonus dice and its
  Advantage or Disadvantage (armor's Stealth, untrained armor, conditions), to chat as "Stealth (Agility) check
  (2d20kl + 4)". It is one RollRequest answered by the same RollProviders and roll prompt as an Action's rolls
  (`game.wildpath.requestRoll`), so with physical dice the roller types the d20 (and the total with bonus dice) and the
  caller gets a RollResult with its natural die either way. Live (Player1's browser): QA Fighter's Athletics
  rolled 1d20 + 6, Stealth in Chain Mail 2d20kl + 4, a Might save 1d20 + 6 and a Wits check 1d20 + 2. The ability
  cards now show their full names, two to a row.
- **Editing:** abilities, current values, and each resource's and pool's base (which sets its maximum).
  Pool fields are folded into the whole stored array, because V14 drops ArrayField element paths.
  Only the edited box is saved (`keepEdited`, `applications/sheet-form.mjs`; the vehicle sheet too): the others show
  prepared values, such as a form's AC, and must never be stored as the creature's own. The item sheet still saves its
  whole form, which its builder and rule rows need. On all three a cleared number box gets its stored number back
  (`restoreBlankNumbers`), except where blank means something: AC, XP and a shared Bastion's squares.
- **A redraw while typing** (`KeepsTyping`, `applications/sheet-form.mjs`, all three sheets): any update replaces every
  box. A focused box takes its typed value and caret along, and announces it when it is left, since a browser announces only what
  was typed since the focus. An open rich text editor with changes is stored on the document at once, because Foundry
  ignores a form's change while it renders. If the stored text is no longer the one the editor started from, someone else
  saved meanwhile: theirs stays, and the writer's own is shown in a window to copy from. Known limit: the editor itself
  closes. A button the keyboard is on keeps the focus too: with no id or name it is found again by its `data-` attributes, if they name one.
- **Conditions:** a click toggles one; on a stacking condition (Exhaustion, Envenomed) a click adds a
  level, a right-click removes one, and the level shows on the icon.
- **Death saves:** pips appear while the creature is at 0 health or has any marked. The "At 0 health"
  setting edits `system.dyingMode`.
- **Items and effects:** create, open (click the name) and delete (with Foundry's confirmation).
  Effects can also be enabled or disabled.
- **Gear (2026-10-14):** each gear row has an equip toggle, which is `system.active` and turns the gear's rules on
  or off. It also shows its weight and has an editable quantity, saved on the Item. The Gear heading shows the
  carried weight, which is quantity times weight for everything carried, equipped or not. A gear item's own sheet
  edits quantity, weight and slot.

The sheet templates' wrappers are `<div>`s. Both sheets are ApplicationV2 sheets whose root element is the
form; the templates used to open their own nested `<form>`, so their inputs never reached the sheet's
form, and no field edit saved. Live on 14.369 the actor and item sheets now save every field.

## Rules Inspector (M6, 2026-10-14)

The GM's view of why a resolution came out as it did: `WildPathRulesInspector`
(`module/applications/rules-inspector.mts`) over `inspectResolution` (`helpers/resolution-inspection.mts`).
- **Source:** the authority's own records on the GM's client, the 25 most recent. Nothing is sent over the
  network, so the Inspector may show defenses, DCs and every roll (GM-facing, per the disclosure model).
- **Shown for each resolution, the outcome first:**
  - attacks against their defense, and saves against their DC, automatic failures included;
  - each roll: its kind, formula, mode (advantage or disadvantage), natural and total, and digital or
    physical;
  - health changes from and to;
  - every payment, the source's and a companion controller's: a counted resource (`….spent`) as what was spent or regained,
    a pool from and to;
  - errors;
  - the stages it ran, folded.
- **What a number is made of (2026-12-27):** an attack's bonus from the statistic its roll request records
  (`recordedAttackParts`, `helpers/breakdowns.mts`), and the AC from the defense its result records plus the target's cover
  (`recordedDefenseParts`). What no part names shows as "Other rules", so the parts add up. A save's bonus, a DC and a damage
  modifier are recorded as totals only, so they show no parts; an AC's base shows as one number, without its armor's name.
- **In words (2026-11-13):** a change type, an effect's action, a payer and a resource show through lang/en.json, not
  as ids: a built-in resource by its `CONFIG.WILDPATH.ECONOMY_RESOURCES` label, a pool by the user's or controller's
  pool name, a payer by its name when it is a named target, else as the acting or another creature. An unknown
  value shows as it is. A damage roll's type with no lang entry (homebrew) shows in `damageTypeLabel`'s words, as on
  the chat card. The configuration dialog's preview names its damage types through `damageTypeLabel`; it, the
  inspector and the action bar read built-in resource labels from `ECONOMY_RESOURCES` alone.
- **Opening it:** an **Inspect** button that only GMs see on each resolution card, or `game.wildpath.inspect()`.
- **A resolution it no longer holds (2026-10-21):** the world was reloaded since its card, or it fell out of the
  records. Its Inspect button says so instead of opening the newest one. One older than the 25 shown, but still held,
  opens.
- **Following along:** while open, it redraws when a resolution starts, moves on or ends, or someone is waited on (a
  one-second check of the records' ids and stages; the coordinator has no change events).

Live (two browsers, 14.369):
- The GM inspected Player1's Melee Strike by a Restrained hero: `2d20kl` at disadvantage, then the 1d8
  damage.
- The GM's Venom Burst showed the Fortitude save, 3 against DC 13, a failure, and the 2d6 damage.
- Player1's cards carried no Inspect link.

**Waiting resolutions.** Shift+I opens the Inspector for the GM, including for a resolution with no card yet.
A running resolution that waits on another user lists who it waits on, with **Answer for them**
(multiplayer-authority.md). Any running resolution has **Cancel Action**, which ends it without applying it.

## Boundary Rule

- UI renders view models.
- UI dispatches command strings and opaque entity refs.
- Resolvers decide legality and produce mutation plans.
- Foundry adapters resolve refs and commit supported document operations.

This means actor sheets, the action bar, chat buttons, the combat carousel, and future GM tools can
all initiate the same action pipeline without duplicating rules logic.
