# Multiplayer Authority And Socket Routing

WildPath multiplayer action execution is an application/infrastructure layer around the existing
staged action pipeline. It does not add socket-owned rules, socket-owned mutation plans, or a
second request hierarchy.

The same authority and transport primitives also carry Foundry Token movement approval and
post-movement accounting. Movement is not forced through `ActionResolution`; it uses a small
movement authority helper that shares the active-GM selection, envelope validation, plain-data
transport, duplicate caches, and the `system.wildpath` socket namespace.

## Runtime Flow

```text
client command
-> ACTION_INTENT with stable refs only
-> selected resolution authority
-> authoritative document/state reconstruction
-> staged ResolutionState pipeline
-> sanitized pending request routing
-> remote PromptPort or RollProvider response
-> authoritative response validation
-> staged resume
-> ready-to-commit
-> explicit authority transaction commit
-> DocumentPersistencePort
-> sanitized result notification
```

`module/resolvers/multiplayer-action-coordinator.mjs` owns the authoritative runtime registry for
in-flight resolutions. It supports concurrent resolutions by keying records by `resolutionId`; there
is no global `currentResolution`.

The coordinator drives existing public contracts:

- `planStagedActionResolution()`
- `resumeStagedActionResolution()`
- `executeStagedActionResolution()`
- `ChoiceCoordinator` / `PromptPort`
- `RollProvider`
- `DocumentPersistencePort`

## Authority Policy

Resolution authority is selected in `module/helpers/multiplayer-authority.mjs`:

- if the initiator is the active GM, that GM owns the resolution
- if a player initiates and an active GM exists, the active GM owns the resolution
- if no active GM exists, local authority is allowed only when the initiating client can prove local
  commit permission
- otherwise the action intent fails with `AUTHORITY_UNAVAILABLE`

In Foundry that permission (`foundryCanCommitLocallyForIntent`) takes owning the creature and every target, and an
Action that, as configured, leaves nothing for the active GM's client to carry out afterwards: no teleport, summon,
push, swap, fall, enchantment, lasting area or GM prompt. Those would be paid for and never happen. `Item#use` asks the
same before a scroll is read or a spot is clicked.

In Foundry, the runtime uses `game.users.activeGM` when available. This matches Foundry's built-in
"exactly one active GM should take action" selection rather than sorting connected GMs independently.

Request authority is separate from resolution authority. A GM may own `ResolutionState` while a
player remains the chooser/roller for a pending request.

Supported chooser policies are:

- `source-controller`
- `target-controller`
- `gm`
- `specific`
- `automatic`
- `local`

A `source-controller` request of an Action a user used (its drawn rays included) goes to that user while they are
connected: a co-owner, or the GM acting for a player's creature (`preferInitiator`). It goes to its creature's
controllers when that user has left, when the authority started the Action, and in a reaction. An offer of another
creature's names its users (`specific`), so it never goes to who acted.

Of several players who own a creature, the first active one in its list is asked, and the list puts whoever has it as their
own character first (`ownCharacterFirst`), so at a table where everyone owns everyone's, each player rolls for their own.

Chooser resolution happens at the application/infrastructure boundary using active user ids. No live
Foundry `User` document is stored in `ResolutionState`.

If the expected chooser is inactive, the request is not sent to an unrelated player. GM fallback is
used only when the request policy allows it, for a request naming its users (`specific`: a reaction) too; otherwise,
or with no GM online, the resolution is cancelled with `REQUEST_AUTHORITY_UNAVAILABLE`. The prompt checks accept the
client a request was routed to (`expectedChooserUserId`), whoever the request names.

The same rule applies when a chooser disconnects while a request is waiting on them. On Foundry's
`userConnected` hook, each client calls `releaseRequestsOf(userId)` for the resolutions it runs (the active GM's, or a
Player's own with no GM online). Requests still pending on that
user are routed again without them, to another controller or to the GM fallback, so the resolution does
not hang. An answer that arrives for a resolution the authority no longer has (for example after a GM
reload) is refused back to its sender with `RESOLUTION_NOT_FOUND`, instead of being dropped.

Live (two browsers, 14.369, 2026-10-14): with physical dice, the GM's save Action asked Player1 for a
roll. Player1's browser left without answering. The GM then received the same "Enter your roll" prompt,
answered it, and the resolution completed.

**Passing a released request back (owner's Q2, plan 7.2, 2026-11-01).** The release still happens at once;
passing back is an option the GM may use, so nothing changes unless they do. No setting is needed.
- **`releasedFrom`.** `releaseRequestsOf` remembers, on the record, whom each released request was taken
  from. A request the GM then answers carries that user as `passBackUserId` in the local prompt context.
- **The button.** The GM's prompt (`createFoundryV14PromptAdapter().request`, the same DialogV2 used for
  choices and physical rolls) gets a **Pass back to {name}** button. It is disabled until the Player's
  client is ready. The prompt is modal, so the button has to be on the prompt itself.
- **Ready, not connected.** Foundry marks a user active as soon as their socket connects, at the start of
  page load, but WildPath's socket handler is registered only at `ready` (after migrations). A request sent
  in between is lost. So each non-GM client announces `CLIENT_READY` (`coordinator.announceReady()`, sent to
  the active GM, broadcast-safe: it carries nothing but who is ready) once it listens. On it the GM enables
  pass-back for that Player (`onClientReady` → `setPassBackAvailable`) and routes again every request it
  still expects from them, so one lost during the reload is sent again (the first accepted answer still
  wins). The `userConnected` hook only handles a disconnect: it disables the button and releases the
  Player's requests. The prompt reads the ready state again when it renders.
- **A send that fails.** Requests go out side by side, and the authority's own prompts open with them, so one
  loading client delays nobody. A send that times out to a user who is still active leaves its request waiting:
  their `CLIENT_READY` sends it again, or the GM answers it. One to a user who has left releases their requests.
  A failure is ignored once its request was answered or sent again, or the Action ended. Any other failure
  (permission, a rejected payload) ends the Action, as does a timeout when no GM hosts it. Answers are applied one
  at a time per record (`applyRequestResponse`).
- **Pressing it.** The prompt resolves `REQUEST_PASSED_BACK` instead of an answer. The coordinator
  (`passBack`) drops the GM's expectation and routes the request to that Player through a per-request
  override (chooser policy `passed-back`). The same `PENDING_REQUEST` goes to their client, and the GM's
  prompt is gone, since pressing a button closes it. If the Player left again in the meantime, nothing is
  sent; the request is routed afresh, so the GM is asked again. An override naming a Player who is no
  longer active when it is routed is released the same way, never sent to nobody.
- **Duplicates and staleness.** The GM is still the only authority. After a pass back, the Player is the
  expected chooser, so a GM answer is refused (`WRONG_USER`). The first accepted answer wins as before,
  and a repeat is a `DUPLICATE_REQUEST_RESPONSE`. If the Player leaves again, the override is cleared and
  the request is released again, and can be passed back again.
- **Limits.** The batch-saves window (several saves rolled by the GM at once) has no pass-back button. A
  digitally rolled save has no prompt, so it is answered at once. A request released to another
  controller, not the GM, is not offered for pass back.

**The GM's page reloads, or another GM takes over (2026-12-27).** Resolutions live only in the page that runs them.
- **A return.** When the active GM's client is ready, `announceReady()` sends `CLIENT_READY` to everyone. A client that
  gets it from the active GM withdraws the requests it was sent (`openRequests`; its own sheet rolls stay) and forgets its
  unfinished Actions (`unfinishedIntents`: declared to another authority, no result or final error heard). If there was
  either, it shows one notice (`AUTHORITY_RESTARTED`), so a first login says nothing. Its moves go the same way (the
  movement authority's own `authorityRestarted`): an approval still waited for is refused, and a move held on its Token
  for a reaction stops where it stands. The withdrawn prompt sends no
  answer. A GM's brief network drop does nothing, as their page and its resolutions live on.
- **A GM who leaves while another one is there (2026-12-31).** The other one is the active GM at once, and nobody runs
  what the first one's page did. On `userConnected` each client then does the same as at a return (`authorityGone`, of
  both the Actions and the moves). Here a network drop counts as leaving. With no other GM, prompts stay open until the
  GM is back.
- **A takeover.** `game.users.activeGM` is the active GM with the highest role, so it can change when a GM logs in, and
  only the active GM may commit. On `userConnected` a client that is no longer the authority calls `yieldAuthority()`:
  what it runs is cancelled as **Cancel Action** does, with `RESOLUTION_TAKEN_OVER`, its own notice and chat line. The same
  goes for a Player's Action with no GM online when one logs in. The first GM can't finish it instead: every follow-up
  (dying, summons, teleports, areas) also asks for the active GM.

**The GM answers for a Player (maintainer decision, 2026-10-14).** A Player who stays connected but never
answers is not timed out. The GM answers in their place instead.
- **`waitingRequests()`** lists what each running resolution waits on, and from whom. The Rules Inspector shows
  it on the selected resolution with an **Answer for them** button. Shift+I opens the Inspector.
- **`answerForUsers(resolutionId)`** takes those requests over. Each is routed again to the GM's own client
  through a per-request override, so the GM gets the same prompt, or rolls digitally.
- **The GM is told.** A request still waiting on another user 20 seconds after it was sent (`WAITING_NOTICE_MS`)
  shows the GM one notice with the user's name. Requests sent together share it; one sent again (a reload, a pass
  back) counts anew. It is only a notice: nothing times out. A reaction holds up the table, so it is told after 5 seconds
  (`REACTION_NOTICE_MS`, 2026-12-30), with the creature that may react. Only GMs read it, so a hidden one is named too.
  The player whose Action it is hears it from their own client (`onOwnWaiting`): its Action neither ended nor asked them
  anything for as long. A step held up so tells its mover the same (`createMultiplayerMovementAuthority`'s `onOwnWaiting`). It never says whom it waits for, which could be a hidden creature.
- **The Player** is sent `REQUEST_ANSWERED_BY_GM`. Their client closes the open prompt and shows "The GM
  answered this for you."
- **A late answer** from them is refused, because they are no longer the expected chooser.

Live (two browsers, 14.369): with physical dice, the GM's Hex asked Player1 for a save roll, and Player1
left the dialog open. In the GM's Inspector, opened with Shift+I, the resolution showed "Waiting on Player1
(roll)". Answer for them closed Player1's dialog with the notice. The GM entered a 4 and the save failed;
the hero went from 10 to 7.

**Nothing strands a creature (2026-10-31).** One Action at a time per creature means an open record that
can never finish locks its creature ("This creature is still resolving another Action"). Found live after a
Player client's error; only a reload of the GM cleared it. Three changes, all in the coordinator:
- **`cancelResolution(resolutionId)`** (the Inspector's **Cancel Action**, on any running resolution) ends it
  as cancelled. Nothing commits, since the commit is the one step that spends, and a cancel is refused while it
  runs (`RESOLUTION_COMMITTING`). Each open prompt is withdrawn with `RESOLUTION_CANCELLED_BY_GM`; the client
  closes it and says "The GM cancelled this Action." once. The authority's own prompts are withdrawn the same
  way, by the error it sends itself (2026-11-14, found live: a GM's physical-dice window stayed open after their
  cancel); the batch-saves window is open under each of its saves' requests, so withdrawing any one closes it. The record is latched (`cancelled`): a plan, a send or
  a prompt still awaited when the GM cancels has its result dropped, and routing stops, so nothing brings the
  record back. A record still in its first plan can be cancelled too. One chat line, whispered to the GMs and
  the Action's user, says the Action was cancelled and nothing was spent.
- **A completed record still busy (2026-11-20)**: the guard also refuses while a completed record's result, card and
  `afterCompleted` follow-ups are sent and written (`followingUp`), so a quick second Action reads what the first
  recorded (a draw's `noRepeat` record, its attacks this turn); cleared in a `finally`, so a failing follow-up never
  locks the creature. The runtime's steps are two exported functions that take their adapters: `afterActionCompleted`,
  and `afterReactionCompleted` for a reaction (`afterChildCompleted`).
- **An Action that runs on after it completes (2026-11-21, Q27)**: an `afterCompleted` may return `{holdUntil}`, work
  it started and does not await; the record's creature is held (`held`) until that promise settles, set before
  `followingUp` clears. The runtime returns the run of the Actions a drawn option uses (Eye Rays' ray,
  `actionCompletedFollowUps`), never its `action.completed` Triggers, which no later Action depends on. The ray itself
  is an authority record started with `holdsActor` (`resolveAuthorityAction`, passed by the dispatcher's `useActions`
  only, and only for a user's own drawing Action, `used`), so it blocks its creature like an intent, follow-ups
  included; an area's tick or a Trigger never does, nor a ray its drawing Action uses. Nothing
  new can strand: the ray is a running record the GM can **Cancel Action**, which settles the hold. The guard matches a
  creature by object or uuid (a synthetic Token Actor resolved again is another instance). A move intent
  (`resolutionKind: "movement"`, read from the sanitized intent the resolver routes on, never the raw envelope) waits
  only for that creature's other move, never for an Action (Q98 (d) default).
- **A late error about a request already answered** (a stray second dialog) changes nothing; only a request
  still open counts.
- **An error no step expected** (a throw while planning, resuming or committing) ends its resolution with that
  error, logged. A record that failed before it had a state is dropped.
- **A chooser's prompt that fails** (it throws, or the client cannot answer) is reported to the authority as
  `PROMPT_FAILED`. The authority hands that request to the GM, as for a user who disconnected. Closing the
  prompt (`PROMPT_CLOSED_CODES`), a Player's or the authority's own, still ends the Action: `cancelRecord` withdraws every
  other prompt open for it and tells each of their users once that it was cancelled (2026-12-31). So does a failure when the authority is not a GM (no
  GM online), which never answers for another Player.

Live (two browsers, 14.369, 2026-10-31): Player1's Longsword with physical dice, roll dialog left open. The
GM pressed Cancel Action (once with the resolution chosen from its card, once from Shift+I with none chosen).
Player1's dialog closed with the one notice, the whispered line appeared, and the Fighter attacked again at
once. That run also showed what two clients logged in as the same GM do: both act as the authority, so every
request reached the Player twice. Closing the stray dialog then ended the next Action, which the open-request
check above now prevents. One GM login per world remains a requirement.

## Socket Envelope

`module/adapters/foundry-v14-resolution-socket-adapter.mjs` isolates Foundry socket access. The
adapter listens on:

```text
system.wildpath
```

The manifest enables that namespace with `"socket": true`.

Every message is a plain-data envelope:

```text
protocolVersion
messageId
messageType
senderUserId
recipientUserId / recipientUserIds / recipientPolicy   (routing only)
disclosure                                             (BROADCAST_SAFE | PARTICIPANT_PRIVATE | GM_PRIVATE)
resolutionId
requestId
payload
metadata
```

`recipientUserId` decides who processes an envelope; `disclosure` decides which transport may carry
it. The custom socket is a broadcast bus that delivers to every other connected client and never
echoes to the sender, so private envelopes travel by `User#query` and self-addressed envelopes are
delivered locally. The classification model, the fail-closed codes, and the result projections are
specified in [multiplayer-confidentiality.md](multiplayer-confidentiality.md).

The current message set is intentionally small:

- `ACTION_INTENT`
- `MOVEMENT_INTENT`
- `MOVEMENT_APPROVAL`
- `MOVEMENT_COMMIT`
- `MOVEMENT_RESULT`
- `PENDING_REQUEST`
- `REQUEST_RESPONSE`
- `RESOLUTION_RESULT`
- `RESOLUTION_ERROR`

Beside the envelopes, the automation dispatcher answers two V14 user queries (`CONFIG.queries`), each handled only on
the active GM, read with the server-attested sender, and answered at once while its Actions run on (they may wait on
prompts far longer than a query lives): `wildpath.automationEvent`, a Player's reported rest (rule-elements.md), and
`wildpath.releaseStored {effectUuid}` (2026-11-21, wave D A12), a GM's Release of a stored cast pressed on a client
that is not the active GM (action-definitions.md, "The GM's release"). The release is refused unless the sender's
`user.isGM` is true, which includes Assistant GMs (`hasRole(ASSISTANT)`, the Q92 (f) default); the sheet showing the
command only to a GM is never the gate. The GM decision card adapter answers `wildpath.gmPrompt {messageId, entryId,
targetIds}` (2026-11-22, wave D A18) the same way: a press of a `gmPrompt` card's button on a client that is not the
active GM, refused unless the sender's `user.isGM` is true and the card's author is a GM, its entry claimed (`used:
true`) before its Action runs (action-definitions.md, "The GM's Decision Card").
`wildpath.handOver {op, from, to, ...}` (applications/give-take.mts) is a Player's gift of gear or coins, or what they take
from a dead creature or one the GM opened (`flags.wildpath.openToTake`; one with a lock only once that is open): the active GM's client checks who owns the acting
creature, the distance and the goods, asks the receiver's Player with `wildpath.handOverConsent` (unanswered: refused),
checks again and writes, one hand-over at a time. Some or all of a stack joins the receiver's own stack of the very same
thing. All of one is added there first, then deleted from the giver, and the number put back if that fails; it moves as its
own row when the receiver lacks one of its other forms, or one has uses of its own.

The envelope validator rejects non-plain values such as `Map`, `Set`, `Date`, functions, class
instances, Foundry Documents, Roll instances, Applications, PIXI objects, and Promises.

Movement messages use the same envelope and therefore the same serialization rule. A
`MOVEMENT_INTENT` contains stable Scene/Token/Actor refs, source user id, Foundry movement id,
movement kind/mode, and plain waypoint coordinates only. It does not carry a `Scene`,
`TokenDocument`, `Actor`, `Grid`, Foundry movement operation object, function, Promise, or client
assertion of legality/cost/affordability.

## Action Intent

`ACTION_INTENT` is not trusted as a mechanical plan. The coordinator projects the payload to an
allow-list of stable refs and ids before handing it to the authoritative resolver, so client-supplied
state, mutation plans, roll results, previews, payment plans, and outcomes never arrive. A
`configuration` keeps only its `choices`/`responses` and `selectedPaymentOptionId`; the authority derives
the effective definition from the Actor's own Item. An `action-configuration` answer is read the same
way: its choices only, never a chooser-supplied effective definition.

**Ownership.** The authority resolves an Action only when the server-attested sender owns the acting
Actor and the source Token (a GM passes), and the Action Item belongs to that Actor (compared by uuid,
so synthetic Token Actors work). Otherwise the intent fails with `WRONG_USER` or
`ACTION_INTENT_REJECTED` before any rules input is built.

The Foundry runtime resolver in `module/resolvers/foundry-multiplayer-runtime.mjs` reconstructs the
action from stable refs:

- Actor ref
- Action Item ref
- source/token refs
- target Actor refs

The authority then builds the real staged action options locally. Players never send mutation plans.

### Authority-only run options (2026-11-22, wave E B1)

An Action the authority starts itself (a lasting area's trigger, an automation Trigger, a drawn option's used Action, a
GM prompt's entry, a repeated save) goes through `runAuthorityAction` (automation dispatcher). Its options sit beside
the intent, never in it: only the authority's own callers can give one, and `sanitizeActionIntentPayload` drops any
such key a client puts in an intent.

```js
runAuthorityAction({coordinator, resolveAction, senderUserId, resolutionId, definition, label, actorRef, source,
  target | targets, configuration?, sourceEvent?, initiatorUserId?, holdsActor?, noCover?, parentArea?, item?, ownUse?,
  coverFrom?, uuid?})
```

- `uuid`: the common action it is (`common:stand`), whose own ending of effects goes by it (a forced creature standing up).
- `sourceEvent`: the event it answers (a pick of its target, `chosenTarget`; a cost or restore worked out from it).
- `initiatorUserId`: the user on whose behalf it runs, who answers its choices, its target refinement and its own rolls.
  `playerOf(game, actor)` (exported) gives a creature's first active non-GM owner; the dispatcher passes it for the
  events it raises itself (a turn, an initiative, another creature's aura).
- `noCover` (Q37) and `parentArea` (areas.md): see there. A GM decision card's entry runs with `noCover` too, its
  creatures being the GM's choice (action-definitions.md `gmPrompt`).
- `coverFrom` (2026-11-29, gap-analysis framework 5): a Token id on its creature's scene that its cover is judged from
  instead of its creature (`actionCover`'s `coverSource`: walls and creatures between, from that Token's corners; none for
  that Token itself; its creature may then be left out behind Total Cover too). The dispatcher passes it for a Trigger's
  anchored burst (`around.anchor`, targeting.md "Anchors").
- Every creature given left out (gone, behind Total Cover, on another plane, Unaffected): the authority refuses the
  Action (`{ok: false, noTargets: true}`, `WILDPATH.NOTICE.AuthorityNoTargets`) and `runAuthorityAction` returns null
  with a GM notice, rather than starting a required single or multiple targeting with no target, which would wait for
  a target selection nobody is asked for. One that may complete on no one (`targeting.required: false`) still runs.
  A used Action (`useActions`) is told once, as its UseRefused notice to its GM and user, not again by the notice.
- `item`: the Item it runs for (a used Action Item; a Trigger's Action Item, the one it is on or the one its `actionId`
  names, else its owner). When `definition` is that Item's own (`item.system.definition.id === definition.id`), the
  Action is that Item: its id, its `system.ruleElements` and its `flags.wildpath` `grantedBy` and `source` (nothing
  else). So its own Modifiers count (`getStatistic` counts an Action Item's rules only for that Action), its gear is
  found (enchantments, the equip check) and a spell's cast level is recorded. A Trigger's inline Action runs under its
  definition's id with no Item rules, as before. Whichever it is, `item` reaches the run's options (`options.item`), where
  its item rows find their `granting` Item (action-definitions.md "Item rows").
- `ownUse: true`: its creature's own use of the Action (`useActions`: a drawn ray of an Action its user used). The four
  checks the authority skips for its own Actions apply again, as for a click: Forbid, the granting gear equipped and
  attuned, ammunition and Charmed. Costs, `requires`, "prepared" and a replaced Action stay skipped. An Action drawn by
  one the authority ran (a Trigger's, a lasting area's) and a stored cast's release pass `ownUse: false` (cast already).
- Targeting: the Action's targets are the ones given (its caller applied `targeting.eligible`), as `single` or
  `multiple` with every one required. A definition with `targeting.refinementPolicy` keeps it, and its `targeting.count`
  as the most kept of those given, so its source controller (`initiatorUserId`) refines them like any target set
  (targeting.md); its `minSelections` (the count when it has none) is capped at that count, or at the number given for a
  count worked out (`{type: "min"}`), as refinement itself never caps it. A count worked out (a table by level) stays
  written and is worked out as for a click. Without a policy the count is not a limit: every creature given is a target,
  as before; the count drops by each one the authority leaves out (behind Total Cover, on another plane: 2026-11-29),
  so the others are still reached, where an exact count of every creature given had failed the whole Action. A policy whose minimum keeps every creature given (one creature alone, three under a six-creature pick)
  leaves no choice and is dropped, so nobody is asked; one with `minSelections: 0` is not `required`, so sparing every
  creature completes the Action on no one.
- `limits: true` (`useActions`: a used Action) keeps its targeting's own limits (`maxSizeAboveSource`, `maxSize`,
  `notHostile`, `eligible`, `notSelf`, `sourceCondition`), which the authority then checks as for a click; other callers
  apply theirs as they pick its targets. A pick among the creatures given (`targetChoice.from: "creatures"`) runs as
  `"around"`, so `chosenTarget` offers only those the authority prepared; the authority leaves out of such a pick one
  its limits or Charmed bar (as it leaves out one behind Total Cover) rather than refusing it, unless none is left.

Other uses: a lasting area's trigger that picks among the creatures in it (the areas adapter's `runGroup` and `runOne`,
asked of its caster's player through `playerOf`: wave E A13), an Action used by another Action (a weapon attack a spell
makes), a Trigger whose Item is its Action. A used Action that is refused (a ray whose wand is unequipped) or has no
creature to act on is told to the GM and, for its creature's own use, to its user:
`coordinator.tellUser({userId, resolutionId, reason})` sends that user a resolution error with code `ACTION_REFUSED`,
which their client shows as it is (action-definitions.md "Uses another Action").

## Pending Requests

When a stage pauses, the authority sends only the pending request payload, projected by a per-type
allow-list for the chooser (see [multiplayer-confidentiality.md](multiplayer-confidentiality.md)) and
classified `PARTICIPANT_PRIVATE`, so it travels by targeted transport to the chooser alone. It does
not send the full `ResolutionState`, hidden mutation plans, target defenses, DCs, or document objects.

**Target controllers are keyed by Token.** A canvas target (and the save it rolls) is identified by
its Token, so the runtime keys each target's controlling Players by the synthetic Actor uuid, the Token
uuid and the `token:<scene>.<token>` ref, never by the base Actor id that unlinked Tokens share. A save
is therefore rolled by the target's Player; the GM is only the fallback when no controller is active.

**Per-creature results are matched by Token.** A creature's save result, its drawn parts and per-target
components (`metadata.targetRefs`), its footprint and its critical hit are found with `sameTargetRefs`
(`target-actor-refs.mjs`) over `targetLookupRefs` lists: when both lists name a Token, only the Token ids
count, so unlinked Tokens of one Actor never take each other's save outcome, ray or mark; otherwise any
shared ref counts (a linked or Token-less creature, or a list written with actor refs only). A target
candidate's refs include its wrapped `target`'s, so a candidate keeps its Token identity.

**Target answers are decisions only.** A target-selection or target-refinement answer contributes
`{operation, targetId}` decisions; the candidates, targets and selection policy remain the
authority's own, so `refineTargetSet` rejects unknown ids, ineligible targets, and bad counts.
So a chooser is only ever asked to refine candidates it is offered: an Action whose target is required but
has no creature targeted and no candidate fails the targeting stage with `NO_TARGETS` (its user is told to
target first, `WILDPATH.REFUSAL.TargetFirst`) instead of opening an empty "Choose targets" prompt.

**No confirmed target (2026-12-28, B13, Q167 (c)).** An Action that rolls an attack, damage or healing for creatures picked
one by one (`rollsWithoutTarget`) may be used on nobody: the creature may be invisible, or there is no map. `Item#use` asks
first (its words also name the lasting areas when it offers them) and sends `intent.untargeted` (`true`, or `"unseen"`: an attack with Disadvantage). The authority judges the Action again
and keeps `context.untargeted: {dc}` (its save DC, only for a creature a player owns). The targeting stage then resolves to
nobody, only the attack, damage and healing roll stages run, and the payment and what follows any use (ammunition, an effect an
attack ends) stay as ever. A natural critical hit doubles the dice. Damage on some targets, rolls or turns only (`onEveryHit`) is
left out, and the card says nothing was applied. Several attacks (Scorching Ray) each roll, with their own damage. It counts as
an attack afterwards (`attackedNobody`), also for an Actor with no Token.

Remote request handling uses existing ports:

- Action configuration and target prompts route through `PromptPort`
- attack, save, damage, manual, and physical rolls route through `RollProvider` when a provider is
  available
- manual prompt fallback still uses the same `roll` pending-request shape
- reaction windows route as `reaction-choice` pending requests through the same
  `PENDING_REQUEST` / `REQUEST_RESPONSE` envelope; no reaction-specific socket protocol is used

Once a chooser responds, the authority validates:

- `resolutionId`
- `requestId`
- request type
- the request is still pending
- the sender is the expected chooser user id
- duplicate/stale responses have not already been processed
- the existing stage/domain response validation still accepts the value

Only then does the authority call `resumeStagedActionResolution()`.

## Nested Resolution

Nested reaction children are not separate socket records. The authoritative parent record stores the
active child as plain data at `ResolutionState.metadata.activeChildResolution` and tracks known
parent/child resolution ids for routing.

The coordinator always advances the deepest active `ResolutionState`:

```text
parent paused
-> active child created
-> child pending requests routed by child resolutionId
-> child ready-to-commit
-> child transaction commits on the same authority
-> completeStagedReactionChildResolution()
-> parent resumes
```

Remote users still only answer `PENDING_REQUEST` envelopes. They never own or commit the child
resolution. Replayed responses after a terminal parent/child flow are treated as idempotent
duplicates and do not attempt another staged resume.

## Commit

Persistent mutation still begins at the existing commit boundary:

```text
ready-to-commit
-> executeStagedActionResolution()
-> commitPlannedActionResult()
-> ResolutionTransaction
-> DocumentPersistencePort
```

The multiplayer coordinator supplies explicit commit authority for the selected authority user. Test
coverage verifies persistence calls happen only in the authority context and duplicate responses or
duplicate action intents do not apply damage/resources twice.

## Movement Authority

Foundry Token movement follows the same authority policy:

```text
player TokenDocument#_preUpdateMovement
-> MOVEMENT_INTENT
-> active GM
-> authoritative Scene/Token/Actor reconstruction
-> MovementPath evaluation
-> MOVEMENT_APPROVAL
-> Foundry continues or rejects movement
-> moveToken hook fires after the Token update workflow concludes
-> checkpoint / pause / stop observation, or movement.finished true
-> active GM verifies source footprint and observed ordered prefix
-> authoritative informational movement AutomationEvents
-> newly verified economy.movement cost minus already paid prefix cost
-> MOVEMENT_RESULT
```

No active GM follows the existing local-authority policy: local authority is only allowed when the
initiating client can prove local commit permission. Otherwise movement approval fails with the same
authority-unavailable behavior used by Actions.

The active GM stores root approval records keyed by Foundry movement id plus Scene/Token identity.
Linked operations are indexed privately to that root and retain their starting transition index.
Continuation requires an exact prior chain, the same subpath, and the same approved suffix and costs;
new splits, missing prior observations, or terminal roots are rejected. In normal active-GM play,
progress is observed from Foundry's `moveToken`, `pauseToken`, and `stopToken` hooks, not
`TokenDocument#_onUpdateMovement`. V14 documents `moveToken` as firing after conclusion of the Token
update workflow and on all connected clients after the update has been processed. Before yielding,
the adapter snapshots the hook's updated Token document as local authoritative evidence and reads its
underlying source values with `TokenDocument#toObject(true)`, evaluates the full Token footprint at
that explicit source position through the TacticalGrid adapter, and confirms the resulting anchor is
the verified route prefix destination. This is intentionally stronger than comparing
`TokenMovementOperation.destination` to the approval. The committed movement cache makes duplicate
completion delivery idempotent.

The `MOVEMENT_COMMIT` socket path remains available for retrying locally verified unpaid cost. For
remote completion envelopes, the socket envelope sender is the authority fact. If a
`MovementCompletion.sourceUserId` claim is present and differs from `senderUserId`, the active GM
rejects the commit as `WRONG_USER` before resolving documents or persistence. The approved movement's
initiator is also checked independently against the sender. A per-root serial queue covers local
observations, continuation approval, and payment retries. Increasing observations each reconcile
against the latest verified/paid state; duplicate or lower prefixes never charge twice. Payment
failure preserves actual progress/events, leaves paid cost/count unchanged, and records the failure.
Retries pay `verified cumulative prefix budget cost - committed prefix cost` through ResourceResolver.

Only local authoritative movement lifecycle evidence can generate movement facts. The GM reconstructs
the ordered passed segment through the footprint-aware adapter and matches it at its approved index,
including the full source footprint. A repeated anchor does not reset that index. Pending waypoints
and unfiltered recorded/unrecorded history are never used as proof. Pending approval emits nothing. Reconciliation
stores the completed progress and stable-ID events before notifying observers, so duplicate or
concurrent callbacks cannot replay steps. Payment failure leaves those verified facts intact; a
successful retry only retries payment.

Socket completion without local progress fails as `MOVEMENT_PROGRESS_UNVERIFIED`; route and endpoint
claims cannot authorize payment or semantic events. It may retry a debt already verified locally,
even after the Token has moved elsewhere, using the approved Token Actor association. The informational
`wildpath.automationEvent` hook runs on the authority only; canonical events are not broadcast
or generated by the player. Reaction choices reuse the Action request protocol described below. See
[event contracts and observer failure semantics](events-and-reactions.md#movement-automationevents).
The existing permitted no-GM local authority policy remains in force. Approval/progress/event records
and duplicate guards remain in memory, with no durable replay or GM-handoff recovery protocol.
Before reconciliation and payment, authority selection is checked again. If the GM is unavailable
or authority has changed, the old approval owner fails closed instead of authoring facts or paying
that local observation; transfer/recovery of the approval is not implemented. A new authority without
the root record rejects with `MOVEMENT_NOT_APPROVED`. No durable or distributed exactly-once claim
is made. A copy-only `getMovementProgress()` diagnostic reports verified and paid prefixes without
exposing another mutable map; see [movement paths](movement-paths.md#verified-v14-lifecycle-and-production-interruption).

The Foundry movement adapter also distinguishes Token operation semantics from WildPath movement
kinds. Ordinary translation still becomes a MovementPath and can spend `economy.movement`. A pure
Token footprint resize, such as a zero-cost V14 `config`/`displace` operation from 1x1 to 2x2,
preserves `width`, `height`, `depth`, and `shape` in the plain intent, validates the authoritative
origin footprint state on the active GM, approves with no movement payment, and verifies the
completed source state before marking it committed. Combined translation plus resize is represented
separately and currently rejected with a structured unsupported-operation result.

The authority commits movement spend through the existing `ResourceResolver` mapping:

```text
newly verified, unpaid MovementPath prefix cost
-> movement payment plan for economy.movement
-> createActorResourceMutationPlan()
-> commitActorResourceMutationPlan()
-> DocumentPersistencePort
```

Forced movement and teleport approvals can validate route topology/destination footprint without
ordinary movement spend when they are explicitly identified by WildPath movement metadata. Ordinary
drag movement remains voluntary walk movement by default.

## Tests

`test/multiplayer-authority.test.mjs` provides deterministic multi-client coverage with
`test/fixtures/test-resolution-transport.mjs`:

- player-declared persisted attack routed to active GM authority
- remote attack RollProvider response from the source controller
- configured action choice routed to the player with preview/resource parity
- physical d20 result routed through the same `RollProvider` response path
- duplicate `REQUEST_RESPONSE` and duplicate `ACTION_INTENT` idempotency
- wrong-user, wrong-request, and stale response rejection
- disconnected chooser GM fallback and no-fallback failure
- passing a released request back to its returning Player, refusing the GM's stale answer and a repeat;
  `CLIENT_READY` sending again what a reloaded Player waits on; a passed-back request released again when
  its Player leaves again; a GM's return and another GM's takeover (`test/foundry-action-runtime.test.mjs`); and the prompt's pass-back button
  (`test/choice-coordinator.test.mjs`)
- no-active-GM local authority only with proven commit permission
- multiple active GM candidates selecting exactly the designated active GM
- non-plain socket payload rejection

`test/reaction-pipeline-integration.test.mjs` also proves production nested reaction orchestration:
the default coordinator handles a defender reaction choice, commits the child reaction Action on the
GM authority, resumes the parent, routes a nested child attack roll by child `resolutionId`, and
ignores replayed responses without duplicate effects, damage, or resource spending.

## Current Limits

### Movement-hosted reactions

Movement preparation and final approval share the existing MOVEMENT_INTENT/MOVEMENT_APPROVAL
exchange. `metadata.reactionPreparation` asks only for the authoritative checkpoint capability;
it does not create an approval record or approve geometry. Final operation approval supplies the
plain correlated boundary after authoritative MovementPath validation. The initiator establishes
the local keyed pause synchronously; it performs no authoritative trigger discovery.

After GM-local verification and prefix payment, `resolveTriggeredEvent()` hosts the exact canonical
event. This local application port cannot be invoked through an ACTION_INTENT containing a supplied
event or ResolutionState. Reaction-choice prompts, nested children, rolls, and commits use the same
multiplayer Action coordinator as ordinary Actions. Concurrent repeated choice responses are claimed
before awaiting resumption to prevent two children. The event host reuses existing ancestry/depth
checks; the movement record additionally retains handled event and one-shot trigger identities.

`MOVEMENT_CONTINUATION` carries `{boundary, directive}` where directive is `continue` or
`cancel-parent`. The boundary contains root movement, Foundry operation, transition, event, window,
and pause-key identities. The envelope resolution ID must match its operation, and the sender must
be both the recorded approval authority and current active GM. The initiator adapter rejects
mismatched identities, buffers early directives until the keyed hold exists, and ignores replay.
Only this adapter calls Foundry resume/stop primitives. Suffix revalidation and cancellation run
inside the existing per-root authority queue. No movement or child Action costs are refunded.

The existing no-GM policy still supports ordinary movement. The new triggered-event hosting port
currently requires an active GM; a configured reaction without one fails closed. A GM's reload lets go of a held move once
their page is ready, and one who leaves while another GM is there does so at once. A disconnect
without a return or a transport failure can leave a hold requiring the initiator to stop movement. There is
no automatic timeout release, durable recovery, or claim of distributed exactly-once processing.
See [synchronization details](movement-paths.md#generic-movementreaction-synchronization). The movement/reaction composition passed its real
Foundry V14.367 multiplayer gate on `ddb26f6591c95db9b5dc21a856d3bfa5f15f90e4`.

This is not yet a full authority server or failover system.

Not implemented here:

- socket transport retries
- mid-resolution authority failover
- full HUD request routing
- chat rendering
- movement undo/refund accounting
- persistent area lifecycle networking
- cryptographic confidentiality or protection against the server operator: the disclosure model in
  [multiplayer-confidentiality.md](multiplayer-confidentiality.md) is client-level, recipient-restricted transport
- resolution cancel: `RESOLUTION_CANCEL` was removed (nothing sent it and it had no sender check);
  re-add it with an initiator/GM check when a cancel UI exists
- time-outs for idle requests: there are none by decision. A disconnected chooser's requests are routed
  again, and the GM answers for a connected Player who never does (both above). Finished resolutions and
  committed movements are retained only up to `duplicateCacheLimit` (200) and then released.

Generic reaction-choice routing and nested child advancement are covered by deterministic transport
tests. The live movement/reaction gate additionally proved active-GM authority, a real player prompt,
synthetic Token Actor persistence, nested ActiveEffect/resource commits, `cancel-parent`, and
resume/termination delivery. Other multiplayer consumers and failover scenarios require their own
runtime verification.

## Foundry V14 References

- Foundry system manifests can enable a system socket namespace with `"socket": true`:
  https://foundryvtt.com/article/system-development/
- The V14 manifest type includes a `socket` field:
  https://foundryvtt.com/api/v14/interfaces/foundry.packages.types.SystemManifestData.html
- `game.socket`, `game.user`, `game.userId`, and `game.users` are on the V14 `Game` object:
  https://foundryvtt.com/api/v14/classes/foundry.Game.html
- `game.users.activeGM` identifies the active GM for "only one user should take action" workflows:
  https://foundryvtt.com/api/v14/classes/foundry.documents.collections.Users.html
