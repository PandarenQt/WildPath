# Foundry v14.369: platform and package capabilities

Inspected installation: `C:\Program Files\Foundry Virtual Tabletop\resources\app`.
Evidence type: read-only static inspection of the shipped client/common sources and selected minified server implementation. Paths below are relative to that installation. Minified server files occupy line 1, so the named method is the useful locator. No world was launched, no installed package was changed, and no user world data was read.

## What a system package can ship

| Capability | Actual extension point | Evidence |
|---|---|---|
| Package identity, version and compatibility | `system.json` interpreted by `BaseSystem`/`BasePackage`; minimum/verified/maximum compatibility belongs to package compatibility data | `common/packages/base-package.mjs:325`, `common/packages/base-system.mjs:17` |
| Browser JavaScript | `scripts` and `esmodules`; package assets are inserted into the web view as script/module resources | `common/packages/base-package.mjs:360`; `dist/server/views/view.mjs:1`, `View._getStaticContent` |
| Styles, including CSS cascade layers | `styles` is an array of `{src, layer}` objects in the actual schema; older string entries have a compatibility migration | `common/packages/base-package.mjs:362`, `:651`; `dist/server/views/view.mjs:1`, `_getStaticContent` |
| Document subtypes | `documentTypes` keyed by existing document class and subtype; classes must have type-data support, and reserved core types cannot be reused | `common/packages/base-system.mjs:20`; `common/packages/sub-types.mjs:21`, `:42` |
| Initiative and map defaults | `initiative`, `grid.type`, `grid.distance`, `grid.units`, `grid.diagonals` | `common/packages/base-system.mjs:22` |
| Default token resources | `primaryTokenAttribute`, `secondaryTokenAttribute` | `common/packages/base-system.mjs:31` |
| Translations | `languages`, with language/path and optional system/module targeting | `common/packages/base-package.mjs:366` |
| Included content libraries | `packs` with document type, ownership, path and metadata; `packFolders` for initial folder organization | `common/packages/base-package.mjs:376`, `:387` |
| Dependencies and incompatibilities | `relationships.systems`, `.requires`, `.recommends`, `.conflicts`; related packages include compatibility and a human-readable reason | `common/packages/base-package.mjs:48`, `:76` |
| Package-specific realtime channel | `socket: true`; registers `system.<system-id>` | `common/packages/base-package.mjs:391`; `dist/packages/package.mjs:1`, `registerCustomSocket` |
| Persistent package asset directory | `persistentStorage: true` preserves `/storage` through updates; upload helper supports systems/modules | `common/packages/_types.mjs:146`; `client/applications/apps/file-picker.mjs:507` |
| Manifest/download links and package presentation | Manifest/download URLs, authors, license, readme, bugs, changelog, media, flags | `common/packages/base-package.mjs:325` |

The actual field schema is more authoritative for this build than an old typedef. For example, the `_types.mjs` description still calls `styles` a string array, while `BasePackage.defineSchema()` now uses object entries and retains a migration for old strings.

`template.json` is still recognized by the installed server for compatibility, but `System.loadDataTemplate` emits a deprecation warning telling systems to declare document types in `system.json` and optionally associate a system data model. Do not base a new v14 system on the old template mechanism. Evidence: `dist/packages/system.mjs:1`, `loadDataTemplate`, private loader and `_initializeTemplateDocumentTypes`.

## Initialization and registration timing

1. Browser resource inclusion is assembled by the server. `_getStaticContent` assigns priority buckets to core resources, library modules, system scripts/modules, ordinary modules and world resources. CSS has separate ordering/layer handling. This is resource inclusion order, not a guarantee that arbitrary asynchronous work finishes in that order.
2. `Game.initialize()` emits `init`, registers core settings, awaits localization initialization, then initializes the current view. Use `init` for document/data-model/configuration/sheet/settings/keybinding registrations. Evidence: `client/game.mjs:648`, `client/hooks.mjs:97`.
3. World initialization configures the runtime and constructs compendiums/documents/trees before emitting `setup`. UI, keyboard and canvas initialization follow. Evidence: `client/game.mjs:725` through `:764`.
4. The implementation awaits canvas initialization, marks `game.ready`, activates socket listeners, then emits `ready`. This is a client readiness event, repeated on each client connection/reload, not a once-per-world server event. Evidence: `client/game.mjs:773`; `client/hooks.mjs:12`.

The hook system does not await listeners. An `async` initialization listener therefore does not delay later boot phases unless an explicitly supported API separately coordinates that work. For initialization dependencies, distinguish registering a class synchronously from performing asynchronous migration or fetching content. Evidence: `client/hooks.mjs:43`; `client/helpers/hooks.mjs:113`, `:167`.

Keybindings have a stricter guard: `register()` throws once bindings are initialized, with an error saying registration cannot occur after the init hook. Evidence: `client/helpers/interaction/client-keybindings.mjs:155`.

## Settings, user preferences and controls

`game.settings.register(namespace, key, data)` supports client, world and user scopes. Client scope is browser-local storage; world/user scope is backed through Setting documents. Registration supports data fields, data models or callable types, defaults and `onChange`. `get` and `set` are the read/write interface. `registerMenu` adds an application-backed configuration submenu and supports a GM-restricted UI. Evidence: `client/helpers/client-settings.mjs:64`, `:125`, `:185`, `:214`, `:240`, `:327`.

Practical uses include rule variants, world migration version markers, encounter settings, per-user display preferences, character builder options and custom configuration screens. A menu's `restricted` flag is a UI control; it is not a substitute for validating permission on the underlying action.

`game.keybindings.register` supports editable and uneditable bindings, key-down/key-up handlers, repeat behavior, reserved modifiers, precedence and GM restrictions. Registered actions are namespaced. Evidence: `client/helpers/interaction/client-keybindings.mjs:133`, `:155`, `:215`.

Namespaced document flags are supported through `getFlag`, `setFlag`, `unsetFlag`; flag scopes are validated. The client backend includes `core`, `world`, the active system and active module scopes. Flags can store auxiliary metadata without inventing a new top-level database document class. Evidence: `common/abstract/document.mjs:945`, `:974`, `:994`; `client/data/client-backend.mjs:646`.

Tours are an additional onboarding surface: `game.tours.register` accepts Tour instances; core examples load JSON through `Tour.fromJSON`, and a tour exposes `start()`. Evidence: `client/nue/_module.mjs:14`; `client/nue/tour.mjs:290`. This does not make a system available in the pre-world setup page: system resources are included for world views.

## Localization

System language files merge after core translations, followed by active modules and world translations. Paths can target a particular system/module; English fallback is loaded when appropriate. Use unique translation namespaces to avoid accidental overrides. Evidence: `client/helpers/localization.mjs:226`, `:282`, `:325`.

`game.i18n.localize(stringId, data)` accepts formatting data in this build, and the global `_loc` helper and Handlebars localization helper are documented alongside it. Data models/schema fields can supply localization prefixes and localized labels/hints. There are Intl-backed formatting helpers as well. Evidence: `client/helpers/localization.mjs:123`, `:169`, `:390`, `:435`, `:446`.

## Compendiums, importing and durable content

Compendiums expose a lightweight configurable index (`getIndex({fields})`) separately from full document loading (`getDocument`, `getDocuments(query)`). Queries support documented comparison and membership forms. Add needed index fields instead of assuming every document's full system data is already loaded. Evidence: `client/documents/collections/compendium-collection.mjs:260`, `:336`, `:376`, `:394`.

Content can be imported into packs or worlds, bulk imported, organized, configured for ownership/locking, duplicated and migrated through existing document/collection APIs. The collection exposes `importDocument`, `importAll`, `createCompendium`, `configure`, `deleteCompendium`, `migrate` and `updateAll`. Mutating operations enforce the collection's manage/unlocked checks. Package packs default to locked unless configuration says otherwise. Evidence: `client/documents/collections/compendium-collection.mjs:223`, `:462`, `:541`, `:758`, `:788`, `:923`, `:947`.

This supports system-provided actor/item templates, rule references, tables, scenes, adventures and other core-supported compendium document types. The manifest's `type` is restricted to `CONST.COMPENDIUM_DOCUMENT_TYPES`; it is not an arbitrary database type registration mechanism. Evidence: `common/packages/base-package.mjs:376`.

Asset access should use the existing file picker/upload routes. `FilePicker.browse` and `upload` are available; `uploadPersistent` explicitly requires a valid system/module and `persistentStorage`. The picker prevents ordinary uploads into system/module directories without the relevant package capability (`flags.canUpload`), and normal server upload permission still applies. Evidence: `client/applications/apps/file-picker.mjs:290`, `:372`, `:434`, `:507`.

## Server boundary and multiplayer authority

**An ordinary system is a browser package, not a general Node server plugin.** This is established by the inspected manifest schema and the server view loader: scripts/modules become browser resources. No custom server entrypoint or HTTP-route registration field is present in the inspected system/package schemas. This is a bounded conclusion about the normal package mechanism, not a claim that modifying the Foundry installation is technically impossible.

The desktop application's own browser window is explicitly configured with `nodeIntegration: false`, `contextIsolation: true`, `sandbox: true`. A system cannot assume `require('fs')`, Node imports or unrestricted filesystem/process access merely because Foundry is running in Electron. Evidence: `dist/interface/electron.mjs:1`, `getWindowOptions`.

Systems still execute alongside other browser scripts and can use browser facilities, exposed Foundry APIs and configured network services. The Electron sandbox does not imply isolation between system code and active module code in the game page. Direct browser access to an external service remains subject to browser/network policies; no external-service integration was tested here.

### What `socket: true` really supplies

`Package.registerCustomSocket` registers the package channel. `World.socketListeners` registers channels for the world, active system and modules. The shared `handleCustomSocket` relays a payload either to selected recipients' sockets or to the other connected sockets. It appends the authenticated sender's user ID to the receiving event. An optional callback is acknowledged without a domain-specific result. Evidence: `dist/packages/package.mjs:1`, `registerCustomSocket`; `dist/packages/world.mjs:1`, `socketListeners`; `dist/server/sockets.mjs:1`, `handleCustomSocket`.

Consequences for a game system:

- A shared visual notification, custom roll request, coordinated interaction or request to a GM client can be implemented over this channel.
- The relay does not implement your rule checks, choose a unique GM executor, deduplicate operations, authorize a claimed action, or turn a payload into a permitted database write.
- For an authoritative GM-client workflow, the system must select an executor and validate the real sender, payload and intended document operation. That workflow needs an appropriate client online; no custom server listener is installed by this manifest switch.
- Core document operations use the core document/database/socket routes and permissions. Sending a custom message does not grant document ownership.
- Custom request/result protocols, timeouts and idempotency are system logic. A bare relay acknowledgement is not proof the requested gameplay operation succeeded.

These are deductions from the inspected relay implementation and normal document permission route; they were not tested with multiple connected clients.

### Server-side handling that the manifest does support

Each document subtype can declare paths relative to `system` for:

| Field | Server meaning |
|---|---|
| `htmlFields` | HTML fields requiring server cleaning |
| `filePathFields` | File paths requiring cleaning, with permitted file categories |
| `gmOnlyFields` | Fields that only a GM user may update |

Evidence: `common/packages/_types.mjs:155`; `dist/database/backend/server-document.mjs:1`, sanitized-field initialization and private subtype-field helper. The implementation constructs HTMLField/FilePathField/AnyField entries and sets `gmOnly` where requested.

**`gmOnlyFields` is an update restriction, not a promise that the value is hidden from players.** Use the document data visibility/permission model for secrets. Client-only schema validation and hidden controls are not substitutes for server-enforced restrictions.

## Migration responsibilities

The server recognizes a newer installed system version at world launch and runs its own `World.migrateSystem`: it processes type-data documents, scenes and world packs, updates `systemVersion` and saves the world manifest. Evidence: `dist/packages/world.mjs:1`, launch flow and `migrateSystem`.

That does not establish execution of arbitrary system JavaScript migration functions on the server: no system JS server entrypoint was identified. Client TypeDataModel migration and explicit persistent document transformations remain separate concerns (see the data/rules report). A system author should treat complex ruleset upgrades as deliberate, versioned data migration work and verify persistence, embedded documents and pack coverage.

`CompendiumCollection.migrate()` is documented as re-saving documents with the current data model/template and dispatches the built-in `manageCompendium` migration operation. It is not an arbitrary callback runner. Evidence: `client/documents/collections/compendium-collection.mjs:938`.

## Stability and remaining limits

Preferred interfaces: manifest fields, documented settings/keybinding/localization/compendium APIs, declared document subtype sanitization fields, ordinary core document APIs and Hooks.

Higher-risk dependencies: assumptions about resource priority buckets, private methods (`#...`), underscored server methods, server package internals, exact minified implementation details or modifying core server routes. The server inspection above explains behavior; it is not advice to import those internals from a system.

Not checked: live module/system loading, multi-client socket behavior, filesystem upload permission combinations, server migration on real data, cross-version compatibility or third-party service behavior. These observations apply specifically to the inspected v14 build 369 installation.
