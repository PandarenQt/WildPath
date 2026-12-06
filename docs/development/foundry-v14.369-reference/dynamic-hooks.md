# Foundry 14.369 — dynamic hooks and execution semantics

Source root: `C:\Program Files\Foundry Virtual Tabletop\resources\app`. Source locations are one-based. Pair this guide with [the complete hook catalogue](hook-catalog.md) and its [JSON inventory](hook-catalog.json).

## Hook behavior

`Hooks.on(name, callback)` registers a listener and returns an ID; `Hooks.once` registers a one-time listener; `Hooks.off` removes a listener. `Hooks.events` contains currently registered listeners, **not a complete catalogue of events core can emit**. Sources: `client/helpers/hooks.mjs:20`, `:49`, `:70`, `:81`.

`Hooks.callAll` invokes every listener and ignores return values. `Hooks.call` stops the remaining listeners on an explicit synchronous false and returns false. Both call callbacks directly; neither awaits them. A Promise resolving to false is not a synchronous false. The code handles synchronous thrown errors, but the direct invocation does not turn an async rejection into a caught synchronous error. Sources: `client/helpers/hooks.mjs:113`, `:139`, `:167`; `client/hooks.mjs:43`.

**Cancellation belongs to the call site.** `canvasReady`, `configureCanvasEnvironment` and `applyActiveEffect` use `Hooks.call`, but their return value is not used as a general operation veto at the inspected sites. In contrast, document pre-hooks, `preMoveToken`, several drop hooks, `chatMessage` and `chatInput` participate in conditional workflows. Do not label every `call` event “cancellable.” Source arguments and result contexts are preserved in the JSON catalogue.

References: `client/canvas/board.mjs:1241`; `client/canvas/groups/environment.mjs:144`; `client/documents/active-effect.mjs:903`; `common/data/fields.mjs:871`; `client/data/client-backend.mjs:104`, `:239`, `:405`; `client/documents/token.mjs:1991`; `client/applications/sidebar/tabs/chat.mjs:872`; `common/prosemirror/chat/chat-input-plugin.mjs:94`.

## Document lifecycle families

The backend substitutes a document's core type into these patterns:

| Pattern | Listener arguments | Timing |
|---|---|---|
| `preCreate<Type>` | document, creationData, options, userId | Requesting client, before create; synchronous veto supported |
| `create<Type>` | document, options, userId | Post-create notification |
| `preUpdate<Type>` | document, changes, options, userId | Requesting client, before update; synchronous veto supported |
| `update<Type>` | document, changes, options, userId | Post-update notification |
| `preDelete<Type>` | document, options, userId | Requesting client, before delete; synchronous veto supported |
| `delete<Type>` | document, options, userId | Post-delete notification |

Sources: `client/data/client-backend.mjs:104`, `:164`, `:239`, `:337`, `:405`, `:466`. Pre-hooks can be bypassed by relevant operation options, and specialized internal paths can differ. The source's per-document callbacks and batch operation callbacks are separate subclass mechanisms; they are not additional `Hooks.on` names.

The 34 current core document kinds are:

`ActiveEffect`, `Actor`, `ActorDelta`, `Adventure`, `AmbientLight`, `AmbientSound`, `Card`, `Cards`, `ChatMessage`, `Combat`, `Combatant`, `CombatantGroup`, `Drawing`, `FogExploration`, `Folder`, `Item`, `JournalEntry`, `JournalEntryCategory`, `JournalEntryPage`, `Level`, `Macro`, `Note`, `Playlist`, `PlaylistSound`, `Region`, `RegionBehavior`, `RollTable`, `Scene`, `Setting`, `TableResult`, `Tile`, `Token`, `User`, `Wall`.

Source: `common/constants.mjs:350`, `:372`, `:403`. The 204 mechanically expanded names are in `hook-catalog.json` under `documentHookNames`. They are derivations, not proof that each combination is emitted during every operation. For example, `preCreateActor`, `updateItem`, `deleteActiveEffect` are names from this family. Actor subtypes such as `character` do not replace the document kind in the event name; inspect `document.type` inside the callback.

Post-create/update/delete hooks can run on every connected client receiving the operation. The `userId` is the initiating user, not proof that the current client should perform a new write. Unlinked/synthetic actors have additional ActorDelta behavior; use the actual document from the callback rather than assuming it is a world actor.

## Application and sheet families

ApplicationV2 emits hooks over its configured inheritance chain. Without an explicit `{}` placeholder and with parent-class hooks enabled, core appends `{}` and replaces it with each class name. With `parentClassHooks: false`, it emits only once and does not automatically append a class suffix. Source: `client/applications/api/application.mjs:1726`.

| Family | Callback arguments after the application | Core trigger |
|---|---|---|
| `preRender<ClassName>` | context, options | `application.mjs:546` |
| `render<ClassName>` | HTMLElement, context, options | `application.mjs:591` |
| `getHeaderControls<ClassName>` | controls | `application.mjs:762` |
| `close<ClassName>` | no extra hook args at this trigger | `application.mjs:1039` |
| `activate<ClassName>`, `deactivate<ClassName>` | Depends on the emitting application; scene controls includes change data | `client/applications/sidebar/sidebar.mjs:251`; `client/applications/ui/scene-controls.mjs:261` |
| `closeView<ClassName>` | No additional args at the inspected trigger | `client/applications/sheets/journal/journal-entry-sheet.mjs:1438` |

For a named custom sheet class, its render hook can therefore exist without appearing as a fixed string in core. Class naming and the inheritance chain affect the final names. A documented generic title such as `preRenderApplication` must be interpreted through the actual dispatcher and runtime class names; do not assume a documentation heading is the exact event for every app.

ApplicationV1's `_callHooks` accepts either a prefix string or a formatter function, emitting for the inheritance chain up to the configured base application. Its common families are `render<ClassName>(app, jQueryHtml, data)`, `close<ClassName>(app, element)`, and `get<ClassName>HeaderButtons(app, buttons)`. Source: `client/appv1/api/application-v1.mjs:459`, `:491`, `:655`, `:834`. V1/V2 render callback shapes differ; use the catalogue signatures and class generation rules together.

Some async ApplicationV2 lifecycle handlers **are awaited** by the application's own event machinery. That does not change Hooks into an awaited mechanism: `_doEvent` waits for its handler, then dispatches hooks through `callAll`. Source: `client/applications/api/application.mjs:1674`.

## Context-menu families and indirect fixed names

The V2 `_createContextMenu` default hook pattern is `get{}ContextOptions`; it passes the application and the mutable menu entries. Sites can choose explicit hook names and disable class suffixing. Source: `client/applications/api/application.mjs:2243`.

Important indirect names include:

- `getFolderContextOptions` and `get<DocumentName>ContextOptions` for document directories (`client/applications/sidebar/document-directory.mjs:215`).
- `get<DocumentName>PlaceableContextOptions` for scene placeable tabs (`client/applications/sidebar/tabs/placeable-tab.mjs:250`).
- `getJournalEntryPageContextOptions`, `getLevelContextOptions`, `getChatMessageContextOptions`, `getCombatContextOptions`, `getCompendiumContextOptions`, `getPlaylistContextOptions`, `getPlaylistSoundContextOptions`, `getMacroContextOptions`, `getUserContextOptions`, and `getSceneContextOptions` at the corresponding wrapper sites retained in the JSON catalogue.

Legacy `ContextMenu.create` can produce `get<ClassName><hookName>`, with `EntryContext` as its default suffix. Source: `client/applications/ux/context-menu.mjs:126`. These indirect names explain why a list obtained solely from literal `Hooks.callAll("...")` expressions is incomplete.

## Canvas, placeables and shader families

| Pattern | Name source | Callback arguments | Evidence |
|---|---|---|---|
| `draw<HookName>` | Canvas group's/layer's `hookName` getter | group/layer, options | `client/canvas/groups/canvas-group-mixin.mjs:118`; `client/canvas/layers/base/canvas-layer.mjs:118` |
| `tearDown<HookName>` | Same getter | group/layer, options | Group `:153`; layer `:148` |
| `activate<HookName>`, `deactivate<HookName>` | Interaction layer getter | layer | `client/canvas/layers/base/interaction-layer.mjs:109`, `:134` |
| `paste<DocumentName>` | Placeables layer's document name | copied objects, pending creation data, {cut} | `client/canvas/layers/base/placeables-layer.mjs:901` |
| `refresh<DocumentName>` | Placeable's document kind | object, flags | `client/canvas/placeables/placeable-object.mjs:440` |
| `destroy<DocumentName>` | Same | object | Placeable `:510` |
| `draw<DocumentName>` | Same | object | Placeable `:546` |
| `control<EmbeddedName>` | Placeable class's embedded name | object, controlled boolean | Placeable `:729`, `:769` |
| `hover<EmbeddedName>` | Same | object, hovered boolean | Placeable `:1176`, `:1199` |
| `initialize<ClassName>Shaders` | RenderedEffectSource subclass constructor name | source | `client/canvas/sources/rendered-effect-source.mjs:275` |

Read the exact argument expressions in the catalogue when implementing a listener. The default canvas `hookName` returns the canonical `name`, which walks the class ancestry to the immediate child of the configured layer base class or CanvasGroup base; it is not necessarily the most-derived constructor name. Classes may override the getter (`client/canvas/layers/base/canvas-layer.mjs:61`, `:79`; `client/canvas/groups/canvas-group-mixin.mjs:42`, `:57`). Custom classes can add new names through those rules. Typical placeable instances yield names such as `controlToken` or `drawTile`; not every document kind is a canvas placeable.

## Fixed names, documentation gaps and custom hooks

The catalogue contains all 85 literal source names, including compatibility-only names and names without a standalone entry in `client/hooks.mjs`. A fixed dispatch absent from that documentation file is not necessarily undocumented everywhere: `preUpdateActor`/`updateActor` belong to the document family, and volume events belong to a generic documented family.

The three fixed audio names are `globalPlaylistVolumeChanged`, `globalAmbientVolumeChanged`, `globalInterfaceVolumeChanged` (`client/audio/helper.mjs:335`, `:355`, `:370`). Legacy `chatBubble` and `renderChatMessage` compatibility dispatches remain in this build; prefer the corresponding modern HTML-facing interfaces when appropriate.

Systems/modules can call `Hooks.call` or `Hooks.callAll` themselves and create arbitrary additional events; use a system-specific namespace to avoid collisions. Those future names cannot be enumerated from core. Installed third-party module/system hooks were outside this investigation's core scope.

Finally, Region events, DOM events, application instance events, socket messages, document subclass callbacks and user queries are **different mechanisms**. Registering their names with `Hooks.on` does not automatically subscribe to them. See [additional services](additional-services.md) and the subsystem reports.
