# Foundry 14.369 — additional system services and event mechanisms

Source root: `C:\Program Files\Foundry Virtual Tabletop\resources\app`. References below are one-based source lines. These are static implementation observations.

## User queries with a result

`CONFIG.queries` is an explicit system/module extension registry. Custom names must have a package prefix; unprefixed names are reserved by core (`client/config.mjs:2961`). Register a handler for a namespaced query, then use `user.query(queryName, serializableData, {timeout})` or `User.queryMany(users, queryName, data, options)`.

The public methods require the `QUERY_USER` permission, and the destination must be active. Single-user queries resolve with the response value or reject with the reported reason; queryMany returns a Map of users to settled results. Sources: `client/documents/user.mjs:289`, `:305`, `:335`.

The receiving handler is awaited with `(queryData, {timeout, user})`, where `user` is the requesting User resolved by core. The result/error is sent back through an acknowledgement (`client/documents/collections/users.mjs:218`). Core uses this registry for DialogV2 queries and teleport confirmation.

This is a request/result mechanism already supplied by core, distinct from the bare `system.<id>` socket relay. It can support player decisions, GM approval flows and coordinated prompts. A custom handler must still validate its payload, sender's authority and domain action. It does not guarantee atomic gameplay transactions or execution when the target disconnects.

## Calendar, world time and time-driven rules

`CONFIG.time` exposes world and Earth calendar classes/configuration, turn duration, round duration and formatting callbacks (`client/config.mjs:1968`). `game.time.calendar`, `.earthCalendar`, `.worldTime`, `.components`, `.serverTime` and `.averageLatency` expose current time-related information (`client/helpers/time.mjs:58`, `:69`, `:84`, `:95`, `:106`, `:117`).

`initializeCalendar` builds the configured calendar models; `advance(delta)` and `set(time)` accept seconds or calendar components and persist via the core time setting (`client/helpers/time.mjs:124`, `:146`, `:161`). `onUpdateWorldTime` emits `updateWorldTime` (`:212`, `:218`). CalendarData implementation is in `client/data/calendar.mjs`.

These primitives support fictional calendars, travel/rest/downtime tracking, world clocks and duration-based effects. Core does not automatically supply your rules for exhaustion, resource recovery or crafting progress. The inspected `advance` implementation reads then writes a value; its existence is not proof of atomic concurrent increments.

## Macros, shortcuts and heavy computation

Macros expose `canUserExecute(user)` and `execute(scope)` (`client/documents/macro.mjs:63`, `:81`). System features can create or use macros, hotbar interactions and keybindings. Script execution remains subject to macro permissions and browser execution context; it does not become arbitrary server-side Node code.

The worker helpers expose `AsyncWorker.loadFunction`, `executeFunction`, `terminate`, and WorkerManager `createWorker`/`retireWorker` (`client/helpers/workers.mjs:91`, `:110`, `:166`, `:210`, `:227`). These support offloading suitable browser-side computation such as simulations or search. Worker code has its own environment and transfer/serialization requirements; it cannot be assumed to have live `game`, canvas or DOM objects. No worker workload was executed in this investigation.

## Events other than global Hooks

The Region behavior event set has 17 values in `CONST.REGION_EVENTS` (`common/constants.mjs:2009`):

`regionBoundary`, `regionAnimation`, `behaviorActivated`, `behaviorDeactivated`, `behaviorViewed`, `behaviorUnviewed`, `tokenEnter`, `tokenExit`, `tokenMoveIn`, `tokenMoveOut`, `tokenMoveWithin`, `tokenAnimateIn`, `tokenAnimateOut`, `tokenTurnStart`, `tokenTurnEnd`, `tokenRoundStart`, `tokenRoundEnd`.

A RegionBehaviorType supplies its `static events` mapping and handles region events through its behavior lifecycle, rather than simply registering these names with `Hooks.on`. See `client/data/region-behaviors/base.mjs:63`, `:111` and the UI/canvas report.

The core EventEmitter mixin validates registered and dispatched event names against a class's `emittedEvents` list (`common/utils/event-emitter.mjs:25`, `:44`, `:75`). ApplicationV2 dispatches its own instance events separately from class Hooks (`client/applications/api/application.mjs:1707`). DOM listeners, PIXI interaction events, sockets and document lifecycle methods also have separate registration and execution contracts.

## Other inventory coverage

The configuration index includes fonts, status/control icons, cursors, formula-editor defaults, WebRTC configuration, sounds and debug options in addition to the larger capability groups. The class/member inventory also covers geometry, grids, collections, search, serialization, validation, assets and helper functions through class/export records. Inclusion in an inventory is not a public stability promise or a claim that every helper was individually reviewed.

No live query, calendar migration, macro, worker or Region behavior was executed. Validate those workflows on a disposable world before adopting an implementation.
