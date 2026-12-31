# Combat Timeline and Durations

Wild Path combat automation should treat time as a structured event stream rather than a set of
UI render callbacks.

The current pure foundation is `module/helpers/combat-timeline.mjs`.

## Timeline

The timeline tracks:

- combat id
- round
- turn index
- ordered combatants
- active combatant
- emitted lifecycle events

Supported lifecycle events include:

- combat start/end
- round start/end
- turn start/end
- rest start/complete

Foundry Combat integration adapts into this event shape through `module/helpers/combat.mjs` and
`module/documents/combat.mjs`. Turn-start recovery and condition triggers use Foundry V14's managed
post-update `Combat#_onStartTurn` workflow. The current adapters also cover combat end and Actor
rest completion; movement-region hooks remain a future slice.
The combat carousel should read the same timeline state rather than maintaining independent turn
state.

Turn-resource recovery belongs to Foundry's managed Combat turn lifecycle. `WildPathCombat` is
registered as `CONFIG.Combat.documentClass`; its `_onStartTurn(combatant, context)` override runs
after the Combat document update on one designated GM user, receives the actual incoming Combatant,
builds a semantic `turnStart` event from `context.round` and `context.turn`, and invokes
`combatant.actor.startTurn(...)`. A bare Actor method call, Actor sheet button, macro-style manual
reset, or non-GM client observation is not a valid turn recovery source. The recovery applies to
`combatant.actor`, preserving synthetic/unlinked Token Actors instead of resolving through
`game.actors`.

**A turn runs once a round (2026-12-27).** Previous Turn undoes nothing, and Foundry sends a turn's end and start again when
the order is then stepped forward. Each Combatant therefore keeps the last round whose start and whose end ran
(`flags.wildpath.turnStarted` and `turnEnded`, compared with `context.round`). An end that ran does nothing again. A start
that ran does only its repeatable part: it refills the creature's turn resources and pools and the movement of those it
controls, and ends the effects that last until it, so nothing it spent since a mistaken Next stays spent. It gives no
second death save, turn-start trigger, burning or recharge (`startTurn({again: true})`). A start the Combat had
already passed (`actor.startTurn` refuses it) is not kept as run. Its first start in the fight also records its round (`firstTurn`, optional), so a creature that joins from
round 2 on has a first turn too. A fight begun again from round 0 clears them. shortcut:
a combatant moved later in the order after its turn gets no second one that round, and one that began dying or burning
only after its first start waits for the next round's.

**A turn cut off is told (2026-12-27).** With each of the two goes a flag that is true while its work runs
(`turnStartedOpen`, `turnEndedOpen`; optional, so a combat saved before has none and tells nothing). The work is on the
active GM's page only, so a reload during one of its prompts leaves the flag true. The next active GM's client, as it
becomes ready or takes over (not when another GM leaves an active one at work), whispers the GMs which turn was cut off and what may be missing
(`WildPathCombat#tellCutTurns`), and clears it. A GM's client that another GM takes over from leaves the flag true too, as
its prompts are cancelled and its last steps refused; an end or start its loop had not begun yet is left to the new one. shortcut: nothing begun is run again. Which areas and Triggers had already
answered is not recorded, so finishing the rest could deal their damage twice.

**A turn no GM ran (2026-12-28).** Foundry runs turn events on the active GM only, and never again. In a started combat
with no active GM, or one that leaves while asked, `nextTurn` and `nextRound` therefore refuse and tell their user. A turn
passed all the same (a macro, or a GM gone right after the update) is found by `tellCutTurns`: the current Combatant's
`turnStarted` below the Combat's round means its start never ran, and it runs then, with what Foundry does after one: Token movement
histories cleared, effects due at a turn start expired (not Region events, which are private) (at the end of the runtime's
registration, with its ports in place). An earlier turn in the order with `turnStarted` above `turnEnded` never got its end,
which is told and not run. A fight in which no turn was ever recorded is left alone.

**Initiative before the start (2026-12-28).** `WildPathCombat#startCombat` asks the GM when a Combatant has no initiative:
roll the missing ones and start, start anyway, or cancel. One rolled later sorts before the creature already acting and loses its
first turn. `startCombat({askInitiative: false})` does not ask (Quench, macros).

**How a fight begins (2026-12-30).** `foundry-v14-fights.mts`, after Baldur's Gate 3. The active GM's client judges and writes;
with no GM connected nothing happens.
- **Surprise** (`suggestSurprise`, on). `Combat#rollInitiative` (Foundry sends every roll of the tracker and `Actor#rollInitiative`
  through it), `Combatant#rollInitiative` and `Combat#startCombat` wait for `fights.beforeInitiative` before anything is
  rolled or read of the creature, as Surprised changes the roll and who shares it. Another client asks the active GM's
  (`wildpath.surprise`, at most 60 seconds) and is told only that it waits, as the reason could tell of a hidden creature.
  - `suggestedSurprised` lists each combatant on a side (`sideOf`, as a place's rules, and a secret Token with the hostile ones, as `tokensHostile`) that notices no combatant of the other
    side: it sees it (`tokenSees`: Invisible, light, fog, planes, walls), is not Unconscious, and the GM hasn't hidden the other. One of
    no side, an object, a vehicle, a dead creature or one immune to Surprised is never listed; nor is anyone when a hostile combatant has no Token to judge by.
  - 2024: only those without Initiative, judged again when the window is answered. 2014: all of them.
  - `flags.wildpath.surpriseAsked` on the Combat (optional) keeps it to one window; a combatant Surprised already means the GM has judged it.
    `startCombat({askInitiative: false})` does not ask.
  - shortcut: a creature added to the fight after that window is not judged; the GM marks it by hand.

**Creatures drawn into a fight (2026-12-30).** `joinFights` (on). When an Action or a reaction completes, `fights.afterResolution` on the
active GM's client adds its user and those it was hostile to to the started fight that any of them is in.
- `hostileTargets` reads the completed state: each creature attacked (a miss too), forced to save or damaged, and one of the other
  side given an effect by an Action that does not heal. An Action that is `sourceless` (a fall, the GM's own damage) draws nobody in, nor one a lasting area ran that lies in wait or for good
  (`metadata.laid`, `isLaid`: a trap, a glyph, a mold). A contest alone is not hostile.
- `entering` leaves out one already in the fight (`inFight`: a linked creature by any Token), in any other Combat, begun or not, an object,
  a vehicle, a dead creature and one whose controller fights. One that acts on another's turn stands for that one (`standsFor`): a controlled mount
  for its rider, whose place it follows as ever, and a summon with no turn of its own (`summonInitiative`) for its summoner on the Scene. So whoever strikes
  a familiar of someone in the fight, or is struck by it, joins (`takesPart`). A creature with several linked Tokens joins once.
- Taking the Action back leaves whoever joined in the fight. `joinAlliesRadius` (0) adds the side's others within that many feet of one who joined.
- `WildPathCombat#join` creates the Combatants in turn (`#ordered`), so two Actions at once add nobody twice, and rolls: a connected player's on
  their client (`wildpath.rollInitiative`, answered for a GM only), the rest here, a player's unlinked summon too (the server goes by its world Actor).
  A player who rolls for that summon from the tracker has the active GM's client do it (the same query, for creatures the asker owns only). V14's `Combatant._preCreateOperation` keeps the turn on its Combatant.
  An advance waits for the join and its rolls (`#turnWork`); the completion of the Action does not.
- V14 has the client that adds a Combatant or changes an Initiative send the running creature's new place. Of two that roll at once neither
  knows the other's number, and the turn landed on somebody else (seen live). So a write that names no place itself (`options.wildpath.turnStays`)
  has every client work the place out (`#keepTurn`), and the active GM's writes it if it differs (`turnKept`). One that joins ahead as a
  turn's start is being recorded takes nothing from that start (`#startTurn` reads the turn's place anew).

**A fight offered (2026-12-30).** `offerFights` (on). Two steps of a completed Action or reaction, on the active GM's client:
- `fights.prepare`, the first step, judges who would fight and who is Surprised, before what ends with the Action (Invisible, a life) has
  ended. It gives null without a creature of the other side among `hostileTargets`, with a started Combat on the Scene, or with the user or a
  target in any Combat (the GM is setting it up). Listed are these and each creature of either side that notices one of them or is within 30
  feet, by the same rules as `entering`.
- `fights.afterResolution` asks once those the Action killed are dead: no window unless living creatures of both sides are left. One window
  a Scene at a time; an Action that completes meanwhile is not added to it, and its creatures join with their next hostile Action. The Action's completion does not wait.
- Confirmed, it uses a Combat begun meanwhile (only `join`), else one not begun that holds someone chosen or nobody, else a new one. Surprised is
  given before `join` rolls, `surpriseAsked` is set so nothing asks again, and `startCombat` follows (it asks only if someone still lacks Initiative).
- The Action's user is never listed as Surprised.
- Declined, the Scene is quiet for 600 seconds of world time, until a Scene is activated, or until a hostile Action finds a started fight there. This is kept in the GM client's memory, so a reload clears it.

**An advance waits for the last one (2026-12-27).** Foundry does not wait for its turn events, and a turn end can wait on a
prompt. An advance pressed meanwhile would pass the next creature's turn before its start ran, and `actor.startTurn` would
refuse that start. `WildPathCombat#_manageTurnEvents` therefore keeps its running work, and `nextTurn` and `nextRound` wait
for it, then advance only if the round and turn are unchanged. Another user's client asks the active GM's to tell it when
the work is done (the `wildpath.turnWork` query, 60 seconds; not done by then, or the GM gone, its user is told to try again). After a second a notice says
what is waited for. The work includes every Action the turn change runs, so a prompt another player answers (a death save, a
repeated save, an area's save) holds the turn until it is answered, or the GM answers it or cancels the Action from the
Inspector (Shift+I). Previous Turn does not wait, but it is no way out: an advance after it still waits for the older work.
An advance that uses neither (a Combatant deleted on its turn, a macro updating the Combat) does not wait.

**Shared turns (2026-12-30).** A house rule after Baldur's Gate 3, the `sharedTurns` world setting (off by default): creatures of
one side next to each other in the turn order choose who of them goes next (`foundry-v14-turn-groups.mts`). One Combatant is
current at a time and each has one whole turn a round, so every rule that asks whose turn it is stays as it is.
- **The group** (`turnGroup`) is worked out when asked and never stored: the neighbours of one side (`sideOf`, as a place's
  rules), whatever their distance. A creature of no side (neutral, secret) parts it; the defeated do not. One with no initiative yet trades no place.
- **Hidden creatures.** The group is that of the user asking: one hidden from them, by the GM or by its plane, is passed over and
  keeps its own place, so no frame, button or refusal tells of it. The GM's groups pass over a hidden creature of the other side and
  take in one of the same side.
- **The place** is a sort key on the Combatant, `flags.wildpath.turnPlace: {own, initiative, id}` (optional), read by
  `WildPathCombat#_sortCombatants` (`turnPlace`): another's initiative and id, void once `own` is no longer its initiative, and removed by a new
  number (`Combatant#_preUpdate`) or a roll, the same number too. `initiative` itself is
  not written: ties could not trade, and mounts, summons and shared rolls go by it. Members trade the places they have among
  themselves, only those still to come this round, so nobody passes the running turn and nobody else moves. It lasts into the
  next rounds; a fight begun again clears it. Trading Initiative (`swapInitiative`) trades the places too, and a summon
  that stands behind its caster takes a place behind the caster's.
- **Mounts.** A controlled mount goes by its rider's place (`leadOf`), so they move as one, and not once the mount's turn has begun.
- **Asking.** `Combat#goNext(id)` has the active GM's client judge and write it (the `wildpath.goNext` query; Foundry vouches for the
  user): a GM, the creature's owner, or the owner of the group's running creature may. No turn event runs, and an advance waits for the write.
- **Taking over.** `Combat#takeTurn(id)` (the same query, with the turn it was asked in) puts a member still to come in the running
  turn's place, while the creature on its turn has done nothing (`untouched`): its start has run, no Action was used (`flags.wildpath.actedTurn`,
  written by `recordActed` with the setting on, a free Action included, a Trigger's not), no Action, Bonus Action or movement is spent, none
  is under way, and the same for what acts on its turn without a Combatant. Nor has either a once-a-turn record of this turn (a
  Trigger's as it starts), which a later turn could replace. Free passing back and forth after that would need those records to hold more than the last turn.
  - The write is one Combatant update with `combatTurn` (the place the turn stays at) and `turnEvents: false`; V14's client and server
    then leave the turn at that place, where the other creature now stands. Foundry's own change of Combatant would run a turn end
    for the one that waits, with the effects that end then.
  - The new creature's start is run by `#beginTurn`, as for a missed start. `_onUpdateDescendantDocuments` tells every client
    (`updateCombat`, `combatTurnChange`, the turn sound), as Foundry does so only for a write of the Combat. Region behaviours that
    answer a Token's turn start in Foundry itself do not run then; WildPath's lasting areas do.
  - The one that waits has `flags.wildpath.turnHeld: <round>` (`heldTurn`). Foundry's advance starts it again, and `_onStartTurn`
    then only goes on: no refill, start damage, Recharge or death save, but a forced turn is asked again. An effect "until the start of its next turn" given
    meanwhile lasts to the next round (`effectStart`).
  - Changes of the order are judged one after another, a takeover after the running turn's start is over. A rider whose mount has gone is
    not taken over from. A creature whose own turn is over can't take over.
  - **End Turn at the same moment.** V14 writes an advance as a place in the order. An advance names the Combatant it takes the turn
    from (`options.wildpath.turnOf`, `_preUpdate`); where that one waits by then, every client keeps the turn on the one that took over
    and the active GM's writes it back (`_onUpdate`). Foundry has every Combatant write name the turn's place too, so one that moves
    nobody (a turn's end being recorded) leaves it out (`Combatant._preUpdateOperation`): on its way as an ally took over, it passed that ally by. The active GM's own advances and changes of the order go one after another
    (`#advance`). A player's advance the
    server has just before a change of the order wins: the change names the turn it was judged on (`options.wildpath.orderOf`), a client that is past that turn by then
    leaves the turn where it is, and the active GM's gives the places back before anybody may advance. Whoever asked is told no.
  - **An Initiative changed by hand while someone waits** can put creatures still to act ahead of the running turn. The active GM's client has them go just behind it
    (`#passNobody`, `behindRunning`); one that rolls for the first time joins where it stands. shortcut: they keep that place in later rounds, until their Initiative changes or is rolled.
    With nobody waiting, a number typed ahead of the running turn costs its creature that round's turn, as in Foundry.
  - Quench (`wildpath.combat`) has cases for V14's own part of it: the place the turn stays at, the events that run, and when effects end.
  - shortcut: a free thing that is no Action (putting a weapon away) is not seen as done. A lasting area keeps one turn a creature, so
    one that hurt the waiting creature as its turn began, and again as it was moved in on the ally's turn, can hurt it once more when it goes on.

**Turn-end offers (Q61, 2026-11-21).** `turn.ended` runs in `_onEndTurn`, after the advance and on the GM only, so
nothing there can come before the turn ends. An Action Item with `flags.wildpath.turnEndOffer: true` is instead offered
by the `WildPathCombat#nextTurn` override, on the client ending the turn (the carousel and Foundry's tracker both call
it), before Foundry's advance: for the ending creature, each such Action that is active, usable now as its action bar
says (`actionUnavailableReason`) and payable as written (an Action standing in for a spent Bonus Action does not count)
is asked of the user ending the turn when they own the creature: its player, or the GM for anyone, an absent player's
creature included (Q119 (b) default). Its setting is a reaction's (`flags.wildpath.reactionPolicy`; When it matters asks, as Ask does;
toggled on the action bar): Never is not offered, Always is used without asking. A yes uses it as the bar does
(`Item#use`: choices, targets, payment, card) and holds the turn: `Item#use` only declares the Action, and the authority
asks its targets and spends its cost after that returns, so the user ends the turn again once it is done (a notice says
so), and that end offers again only what is still unspent (Q61: spent before the turn advances). Declined, closed,
refused before it is declared or failed, the turn advances, unless it was advanced meanwhile. A second click while
asking does nothing. Only in a started combat. The converter sets it on a 2014 text's Help check half (a sidekick's
Helpful, Q61); other plausible uses are any homebrew "before your turn ends, you can ..." Action.

## Durations

Durations are plain data with:

- stable id
- unit
- remaining count
- tick timing
- owner/source/target references
- metadata

Supported units:

- turns
- rounds
- combat
- short rest
- long rest
- permanent

Turn durations can tick on their owner's turn start or turn end. Round durations tick on round
events. Combat and rest durations expire on the matching lifecycle event.

V14's effect `start` keeps the place in the order of the turn an effect was given in, and the Combatant whose turn ends it. Creatures that
join, leave or take over move that place, so each effect also notes whose turn it was (`flags.wildpath.begunTurn: "<combat>:<round>:<combatant>"`,
optional, since 2026-12-30): durations in turns are counted from where that creature stands now, and "begun this turn" (`turnFacts`) compares it. At a turn's end V14
has already moved the combat on, so an effect prepared again meanwhile would count the next turn or round and end one turn early;
`isExpiryEvent` counts it at the turn that ended. A copy that keeps its `start` (an effect a summon
takes from its caster) keeps the turn noted with it.

### Rounds after a fight (2026-12-27)

V14 counts an effect's rounds and turns on one Combatant: the one its `start` names, else its creature's. When the combat
is deleted, or that Combatant is, no turn ends the effect any more. `settleRoundEffects` (the runtime, from the
`deleteCombat` and `deleteCombatant` hooks, on the active GM) therefore goes through V14's effect registry, which holds
the running effects of world and synthetic Actors, and settles those the fight counted:

- The creature still has a Combatant in that fight or in another started one: the rounds left go on from its own turns there.
- At most one round is left ("until your next turn", "this turn"): the effect is deleted as V14 deletes one that runs out,
  so its `effect.ended` Triggers and every other `deleteActiveEffect` step run.
- More is left: the effect keeps that many rounds, started now, with no combat. A later fight goes on from them.

V14's registry leaves out an effect that does nothing now. One suppressed (Antimagic Field) or switched off as the fight ends
is therefore read from the fight's creatures (`restingEffects`): it keeps what is left, and is never deleted here. One switched off
that did not begin in that fight, or on an Item, is left alone: it may be kept to switch on again. V14 takes back one switched on
again, but not one whose suppression ends, so `WildPathActor#_onEmbeddedDocumentChange` registers those.

A combat that never started settles nothing. Effects "until combat ends" (`combatEnd`) stay V14's and the lifecycle's.

A minute is ten rounds (2026-12-30). Turns move no world time, so an effect timed in seconds or longer never ran out in a
fight. It now counts 6 seconds for each round of the fight that counts it (`fightSeconds`), besides the world time the GM moves on.
- Which fight, and from where (`timedStart`): the one its `start` names, while its giver or its creature is in it. One begun before
  the fight, or in a fight both have left, is counted in its giver's, else its creature's, from that one's joining (`roundJoined`)
  and on its turns. So all a spell sustains, and its caster's marker, are counted alike.
- It ends at its expiry event ("turnStart": its caster's turn, ten rounds on). One with no event ends as the turn it began on comes
  again, not as that round begins. `markCasterConcentration`'s marker has its spell's effects' event and start.
- When the fight ends, or the Combatant it is counted by leaves, those seconds are taken off its `start.time`
  (`settleRoundEffects`), so it keeps what is left. With nothing left, and no other fight to go on in, it ends then.
- Rounds turned back are taken off again. An effect that has ended does not come back.
- With `CONFIG.time.roundTime` or `turnTime` set, world time alone counts. A module or macro that moves the clock each round without
  them counts twice, for areas too.
- A fight under way as a world is updated: V14 has always stored `start`, so each effect counts the rounds it has been through at once.
  One past its time ends at its next event.

Outside a counting combat, a round or turn is 6 seconds of world time (`WildPathActiveEffect#_prepareCombatBasedDuration`).
`CONFIG.time.roundTime` stays V14's 0, so turns move no world time; V14 alone would then end such an effect at the first
second that passes. An effect given outside a fight for a round or a turn (a Dodge) thus lasts until world time moves 6
seconds on (any time, for "this turn"), or into the next fight, where it is counted from its creature joining it. At a
table that does neither it stays. V14 also counts nothing for a creature in a started combat while the active GM views another
one (or none) and the effect's `start` names no combat. Such an effect is counted in the creature's own combat, from its
joining it; one of a single round keeps V14's uncounted duration, so its next expiry event there ends it.
A lasting area's rounds, and a summoned creature's, pass by world time outside a fight too (areas.md "World time").

## Whose turn it is

`game.combat` is the combat a client's tracker shows, so it differs between clients and may be another fight or none.
`fightOf(actor)` (helpers/combat.mjs) gives the started combat a creature's turns are read from: the one it is a Combatant
of (the viewed one first, when it is in several), else its controller's, else the viewed one for a creature in no fight.
`combatTurnKey(actor)` is that fight's turn as a key (`turnKeyOf`: combat, round, the running Combatant's id, so a mount joining
ahead of its rider starts no new turn, and another creature in the same place has its own). A move's undo, an area's once a turn,
the carousel and the advance itself compare `turnKeyOf` too; every once-a-turn record (`flags.wildpath.onceUsed`, `actedTurn`, `attackTurn`,
`slotSpellTurn`, `quickenedTurn`, `magicTurn`, `drawnTurn`, `portentTurn`) is written and read with it, and `requiresContext`,
long uses, spent ammunition and a Trigger's `ownTurn` read the same fight. An effect's `start`
(condition-effect-commit-resolver.mjs) is on the combat its source or bearer fights in. New rules code asks these, not
`game.combat`; the carousel and other UI show the viewed fight.

## Mutation Boundary

The helper does not mutate Actors, Items, ActiveEffects, or Foundry Combat documents. Future
resolvers should use the emitted events to plan and commit mutations through the normal authority
and transaction layers.

`EffectLifecycleResolver` now consumes this event shape to plan condition removals when committed
duration metadata expires. `WildPathCombat#_onStartTurn()` supplies managed turn-start events for
the incoming Combatant, `wildpath.mjs` supplies combat-end events, and `WildPathActor#rest()`
supplies rest completion events for the resting Actor. These paths commit resulting
condition-removal plans through `EffectLifecycleCommitResolver`, `TargetMutationCommitResolver`,
and `ResolutionTransaction`.

**Encounters and experience (2026-10-22).** `helpers/encounters.mjs` holds the 2024 tables: XP by Challenge Rating,
each character's XP budget by level (Low, Moderate, High; no multiplier for numbers) and the XP each level needs.
`applications/encounters.mjs`, for the GM:
- The combat tracker names the viewed combat's difficulty: its hostile creatures' XP (Token disposition hostile, NPCs)
  against its player characters' budgets, e.g. "Encounter: Moderate (750 XP; Low 600, Moderate 900, High 1600)".
- With the **Level Advancement** setting at experience points (the default; else milestones), a combat's end
  offers the GMs the XP of the hostile creatures it defeated (dead, or knocked out: `isKnockedOut`) for its player characters
  (`system.details.xp`, a new optional field), and the chat names who may now level up. The offer is a whispered card
  (`flags.wildpath.xpAward`: `xp`, `members`, `given`; 2026-12-28) whose button opens the Award Experience form filled in
  (`askAndAward`), also a tool among the Token controls: an amount, split evenly among the characters ticked. The card is marked
  as given before the XP is written, and unmarked when that fails (`writeInOrder`). A character's sheet shows its
  XP and the next level's.
- XP counts from at least what the character's level needs (`experienceOf`, 2026-12-27), on the sheet and in the award:
  one made at level 5 has 0 stored. A defeated foe whose Token the GM deletes mid-fight leaves its XP on the Combat
  (`flags.wildpath.fallen.<tokenId>`, optional; `recordFallen` on `deleteToken`, active GM), as Foundry deletes its
  Combatant. Not a Token replaced on another Scene, nor a summoned creature. The Combatant of one replaced on another
  Scene follows it there (`removeDeleted`, 2026-12-29).
Live (14.369): an ogre-sized foe (CR 2, 450 XP) against one 1st-level character was "Beyond High"; defeating it and
ending the combat awarded 450 XP, and the chat said the character may level up.

**Bastions (2026-10-22).** A Bastion's facilities (2024 DMG) are Items of a new type, `facility`, kept by their
character (as dnd5e keeps them, not a Bastion Actor): basic or special, the character level it needs, its size,
hirelings and the order it takes (`data/item/facility.mjs`). The book converter turns the DMG's 35 into them
(`convertFacility`; local only). A character's sheet lists its facilities in a Bastion section, where each special one is
issued its order for the turn (or Maintain). The GM's "Bastion Turn" tool among the Token controls
(`applications/bastions.mjs`) asks first (`askBastionTurn`: who has orders, and how many days the world moves on, 7
unless changed, 0 for none), carries out each order and lists it in the chat, and sets every
order back to Maintain, each one as soon as it is carried out; a second click while a turn runs does nothing
(2026-10-23). The rules are pure, in `helpers/bastions.mjs`:
- **Space.** `system.size` is Cramped, Roomy or Vast (4, 16 or 36 squares). The GM sets it on the facility's sheet; its
  player raises it by paying (Enlarge), so the guard on the GM's fields (`GM_FIELDS`) leaves it alone.
- **Joining.** A facility added to a character is checked (`WildPathItem#_preCreate`, `admitFacility`): a special one needs
  character level 5, its own level, and a free slot (2 at 5th, 4 at 9th, 5 at 13th, 6 at 17th; the sheet shows them); a
  basic one past the first two costs its space's gold (500, 1,000 or 3,000 gp), paid from the character's coins once the
  facility exists (`_onCreate`, `payFacility`; the price rides on `flags.wildpath.buildCost` until then; one that
  could not be paid is deleted again with a warning, or, when that fails too, stays and the GM gets a whisper). Several added at once count together (`options.wildpath.facilityBatch`) and are paid one after
  another. A facility made with no space is Cramped. A basic facility
  is enlarged from the sheet (500 gp to Roomy, 2,000 gp to Vast). Build days are stated, not tracked.
- **Orders.** Craft works on the Item dropped on the facility in the sheet, 7 days a turn against its crafting time
  (`helpers/crafting.mjs`), and pays its materials, and a recipe's components (inventory.md), when done; an Item that is no object with a price (`canCraft`: an artifact, a
  spell) is refused at the drop and again in the turn; Trade buys stock up to the facility's limit (a Storehouse's
  500 gp) or sells it at its profit; Recruit adds up to 4 Bastion Defenders, no more than the facilities house (a
  Barrack's 12). The facility's craft, trade and defender data come from dnd5e's (`convertFacility`). Empower, Harvest
  and Research post their line; the facility's text says what the GM gives.
- **Events.** A character whose facilities all maintained draws the "Bastion Events" table a converted book provides
  (the book converter now converts each book's roll tables, locally), else rolls a d100. An Attack costs a defender for
  each 1 on 6d6, or on 6d8 while an Armory is stocked (a Trade order: 100 GP plus 100 per defender, half with a Smithy),
  whose stock the attack then spends. shortcut: Defensive Walls' 2 fewer dice and the other events' effects are the GM's,
  until events are automated one by one.
- **The Bastion Map** (`applications/bastion-map.mjs`, opened from the sheet's Bastion section). Its owner lays out the
  facilities on a grid of 5-foot squares sized by level (12 at 5th, 16 at 9th, 20 at 13th, 24 at 17th): pick a
  facility, then click or drag; right-click clears. The squares are one Tab stop: arrow keys move, Space gives, Delete
  clears. A facility covers at most its space (Cramped 4, Roomy 16, Vast 36
  squares) in any shape, as the DMG lets players configure it. Saved as `system.bastion.map.cells` (`{x, y,
  facilityId}`). The GM's "Make a Scene" builds a Scene of it: a coloured Drawing per square, each facility's name, and a
  Wall on every square edge where the facility meets another or nothing, one per 5 feet, so any can be made a door.
- **Shared Bastions** (2026-11-01, `docs/architecture/shared-bastions.md`). Characters carrying the same
  `system.bastion.shared.id` share one map: the ground each pools (`shared.squares`, null for all of it) makes a square
  grid just large enough. Everything else (slots, orders, defenders, events, payments) stays each character's own. The
  sheet founds, joins (any group with a visible member, said in chat) and leaves one; the GM can remove anyone. A member
  with `shared.cover` takes the others' Attack losses, one at a time from whoever has the most defenders
  (`coverLosses`). The turn's chat lists a shared Bastion's lines under its members' names. An Attack that leaves a
  Bastion no defenders shuts one special facility (`system.current.shutDown`) for its next turn.
Live (14.369): a level 1 character was refused a Smithy; at 9th, a Smithy, Storehouse, Barrack and Workshop joined, two
basic facilities came free and a third cost 500 gp. The player painted the Smithy on a 16 by 16 map (capped at 16
squares) and saved it; the GM's Scene had the three facilities walled and named. One Bastion turn crafted a Dagger,
stocked the Storehouse with 500 gp and recruited 4 defenders; the next sold the stock for 550 gp; a quiet one drew
"Refugees" from the DMG's table.

**Chases (2026-10-22).** The GM's "Chase" tool among the Token controls turns the running combat into a chase
(`flags.wildpath.chase`, `applications/chases.mjs`; again, it ends it). In a chase each creature Dashes 3 + its
Fortitude modifier times freely; each Dash beyond takes a DC 10 Fortitude check, and a failure gives it 1 Exhaustion
level (counted on the creature, cleared when the chase or combat ends). A Dash is any Action whose effect gives its user
a whole `speed.dash`, so Cunning Action counts. At the end of each creature's turn a d20 is
rolled, and on 10 or lower the GM is told a complication befalls it. shortcut: what a complication is, and escaping, are
the GM's. Live (14.369): a character's fourth Dash in a chase called for its check, which failed: Exhaustion.

**Journeys (2026-10-22).** The GM's "Journey" tool among the Token controls (`applications/journey.mjs`) moves the
party some hours at a pace (2024 DMG): Fast 4, Normal 3, Slow 2 miles an hour. Every hour past 8 is a forced march (a
Fortitude save, DC 10 + 1 per hour past 8, or 1 Exhaustion level), the world's time moves on, and the chat says how far
they went. Each player character then has the pace's effect for 1 hour (since 2026-12-27; SRD 5.2.1 "Travel Pace". Fast:
Disadvantage on Perception, Survival and Stealth checks; Normal: on Stealth; Slow: Advantage on Perception and Survival):
the journey passes in one step, so an effect made before it would run out on arrival. The next journey removes it. The
hours count over the day's journeys (2026-12-27): each traveler keeps `flags.wildpath.travelled` `{hours, at}`, its hours
and the world time it arrived. It is ignored 8 hours after that and cleared by a Long Rest (`restActor`, party-rest.mjs, for
the tool and the sheet). The dead don't travel, and one its sixth level kills on the way rolls nothing more. The dialog shows the party's highest count; a changed number counts for everyone. By vehicle: vehicles-and-mythic.md. Optional since 2026-12-29 (`journeyOptions`): a terrain factor, the slowest member's Speed, a save each hour or once (`trial`), a foraging check (`forage`), and encounter rolls (`encounterRolls`, GMs only: the table is drawn without its roll, whose private message players see as a line). shortcut: navigation and what else a forager finds are the GM's.
**Supplies (2026-12-29).** With the world setting `travelSupplies` (off by default) each traveler, on foot or aboard, uses a day's food and a day's
water once in 24 hours of world time (`flags.wildpath.fedAt`; `module/helpers/supplies.mjs`): gear with `system.supply` `"food"` or `"water"`, `system.supplyPerDay` of it (1; a pint of water
8), its own first, then what the others have over. One without enough of either gains 1 Exhaustion level; a successful forager and the dead need none. "Refresh items" fills the two fields on gear from before them. The converter marks
rations and fresh water. shortcut: only journeys use supplies, not days in camp, and a vehicle's cargo is not read. Live (14.369): 9 hours at a Fast
pace went 36 miles; the forced march's failed save gave Exhaustion, and Perception checks had Disadvantage.

**Camp supplies (2026-12-30).** With the world setting `campSupplies` (Baldur's Gate 3's; 0: off, the default) each character needs that
many for a Long Rest, by the party tool or the sheet. `campMeal` (`module/helpers/supplies.mjs`) takes them from the gear of those who
rest (from the sheet, its own): `system.campSupplies` an Item, or 10 for a day's food when that is empty. They are used as the rest ends.
With too few none are used, and the rest is partial (`Actor#rest` `partial`): Hit Points, resources and pools up to half their maximum,
rounded down (Hit Points at least 1); no Short Rests back, no Exhaustion level less, no Long Rest off an effect that lasts some. Both windows say
beforehand what it takes, and the chat what was used. An Action that gives a rest's benefits needs none. Live (14.369): Party Rest with
enough and with too few, and a player's own from the sheet.

**Party rest (2026-10-21).** The GM's "Party Rest" tool among the Token controls (`applications/party-rest.mjs`) rests
every player character at once, a Short Rest (1 hour) or a Long Rest (8 hours), each by `WildPathActor#rest()`, and
moves the world's time on by those hours, so what lasts hours runs out: after a Short Rest's recovery, before a Long Rest's. Those hours count once toward a stable
creature's wait: the clock counts them, the rests don't (2026-12-27). Each player spends Hit Dice from its sheet; an
interrupted rest is the GM's call. A creature a Forbid bars from resting does not rest, and the chat names only those
that did (wave D B8). Live (14.369): a Long Rest took a player's character from 3 to 10 health and the world
8 hours on.

**Rest-casting (2026-12-29).** At the end of a Long Rest, before slots come back, a creature with spell slots left and a
leveled spell to spend one on may cast (`canCastBeforeRecovery`, by the action bar's own verdict). The rest is only held open:
a window lists the slots left, and the spell is cast from the sheet or bar through the ordinary pipeline.
- **Party Rest** (`restParty`): who may rest, and with a benefit, is judged first. The clock moves 8 hours, and the rest waits
  for what that started: the active GM's queued world-time work (user query `wildpath.timeWork`), then V14's own deletion of
  effects whose time ran out. All players are asked at once (`wildpath.restCasting {actorUuid, done}`, answered at once; the
  player's client sends `done` back). One who disconnects or can't be asked is not waited for, and the GM's window finishes
  without the rest. Then each creature recovers. One without a connected player is not asked; one that died in those hours
  does not recover, nor one that died during the casting.
- **From the sheet** (`restActor`): the same window, on the client that takes the rest. No clock moves.
- `Actor#rest({before})` gets the effects from just before the casting (id, and when last written). What came or was
  cast again since is not counted down or ended by the rest (`restsLeft`, "until a Long Rest" durations). Old Temporary Hit
  Points end before the casting, so those a spell gives stay. One that dropped to 0 Hit Points meanwhile wakes.
- While held open, the creatures are in the holding user's `flags.wildpath.resting` (additive, optional, a list of uuids), so
  no client starts another rest of theirs. A disconnected user holds no one. After a reload that user is told who may not
  have recovered, and the flag is emptied. shortcut: a hold lives in its client's memory and is not taken up again after a
  reload; upgrade by storing each creature's `before` with the flag.

`ConditionTriggerResolver` also consumes turn-start events for condition Trigger RuleElements. The
current representative implementation is Bleeding's turn-start durability damage. Since 2026-10-20 that damage is
resolved by the authority as a damage-only Action on the creature (`game.wildpath.turnDamage`,
`adapters/foundry-v14-turn-damage.mts`), as a fall is. Its reactions before damage (Stone's Endurance), its resistances,
what keeps it up at 0 (Relentless Endurance) and the dying rules come from the Action pipeline, and its card reads
"Condition damage". It resolves on the creature's Token in that combat, even on a Scene no one is viewing. A creature
with no Token on a Scene still resolves it, on itself: resistances, rescue and dying, but no reactions, which need a
position. Only without the runtime is it committed directly. Live: Bleeding
at 1 Hit Point with Relentless Endurance left the Bandit Captain at 1 ("stays up"); the next round it died and was
marked defeated. A creature with no Token and fire Resistance took 4 of 8 fire, then 8 cold to 0 (2026-10-20).
Legacy
`system.dot` data is translated into synthetic Trigger RuleElements only as a temporary
compatibility layer.

`combatStart` and `combatTurn` are Foundry initiating-client, pre-update hooks. They are not used
for authoritative turn-resource recovery. Any remaining authoritative turn-end, round-start, or
round-end mutation that needs those events should move to the corresponding managed Combat
lifecycle method before production reliance.

## Future Consumers

This foundation is intended for:

- combat carousel state
- turn-start resource refresh
- condition ticking through Trigger RuleElements
- duration expiry through EffectLifecycleResolver
- delayed effects
- persistent area triggers
- reaction windows
- rest automation
- audit/debug timelines
