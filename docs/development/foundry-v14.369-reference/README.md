# Foundry VTT game-system capabilities — local reverse-engineering reference

**WildPath developers: start with [the practical usage guide](WILDPATH-USAGE.md).** It maps these findings to the current repository and explains how to adopt the other capabilities without replacing WildPath’s existing contracts.

**Installed target: Foundry Virtual Tabletop 14, stable build 369. Inspected 9–10 November 2026.**

Foundry systems can implement a complete tabletop rules engine: custom character and item data, sheets, dice mechanics, action resolution, progression, effects, combat, movement, areas, perception, content libraries, and multiplayer workflows. Hooks are only one part of the extension surface. Typed models, document subclasses, configuration registries, application subclasses, region behaviors, and ordinary browser JavaScript provide much of the capability.

There is no finite list of every feature that arbitrary system JavaScript could implement. This reference instead inventories the installed core hook dispatches and documents the mechanisms from which features can be built. It separates source-established APIs from proposed uses, internal implementation details, and untested behavior.

## Start here

| Reference | Contents |
|---|---|
| [Hook catalogue](hook-catalog.md) | Every detected direct core hook dispatch, callback argument expressions, documented signatures, and wrapper call sites |
| [Dynamic hook guide](dynamic-hooks.md) | How document, application, context-menu, canvas and shader hook families expand; cancellation and async semantics |
| [Data and rules](data-and-rules.md) | Models, validation, migration, actor/item/token relationships, effects, dice, combat, persistence, cards and tables |
| [UI and canvas](ui-and-canvas.md) | Sheets, forms, chat, journals, enrichers, canvas, movement, regions, senses, shaders, audio and UI replacement |
| [Platform and packaging](platform-and-packaging.md) | Manifests, boot timing, settings, localization, content packs, sockets, permissions and server boundaries |
| [Additional services](additional-services.md) | User queries with results, calendars/world time, macros, workers and other event mechanisms |
| [Configuration index](configuration-index.md) | 1,247 declared configuration paths, their syntax category and source location |
| [Class index](class-index.md) | 741 class declarations/expressions with inheritance and source locations; includes internal classes and mixins |

The detailed reports use paths relative to `C:\Program Files\Foundry Virtual Tabletop\resources\app`, followed by one-based line numbers. The installed files are readable source; native disassembly was unnecessary. The server's minified files use a line number plus function name where a line alone is insufficient.

## What the local scan established

| Measurement | Result and interpretation |
|---|---|
| Client/shared JavaScript files parsed | **780** across `client/` and `common/` |
| Total JavaScript files parsed | **878**, additionally including `public/scripts/foundry.mjs`, `dist/`, `main.js`, and `main.mjs`; **zero parse failures** |
| Direct hook dispatch sites | **116** in client/shared source; the shipped browser bundle has the same 116 dispatch-method/name-expression combinations |
| Fixed hook names | **85 distinct literal names**, occurring at 93 source sites |
| Dynamic hook dispatch sites | **23**, including reusable generic dispatchers; each can produce multiple names |
| Documented hook declarations | **105** in `client/hooks.mjs`; includes generic contracts rather than only literal event names |
| Document lifecycle family | Six patterns × 34 core document kinds = **204 derived names**; applicability depends on the operation path, and these are not 204 observed runtime events |
| Configuration inventory | **1,247** syntactically declared paths; includes nested defaults, not 1,247 independent plugin registries |
| Class-member inventory | **10,779** records including methods, accessors and fields; public, protected, internal and private members are distinguished where explicitly tagged |

The hook numbers are different views of overlapping evidence; **do not add them together**. Wrapper-generated context-menu and application names are explained separately. This scan excludes third-party libraries, installed game systems/modules, world scripts, and hooks created by arbitrary runtime code. Zero direct server `Hooks.call`/`callAll` sites were found by this scan; that does not mean the server has no socket handlers or internal events.

Machine-readable evidence:

- [hook-catalog.json](hook-catalog.json): documented parameters, fixed and dynamic dispatches, wrapper arguments, hook-name options, and the 204 derived document names.
- [api-inventory.json](api-inventory.json): class members, signatures, explicit access/deprecation tags, export declarations and configuration paths.
- [source-manifest.json](source-manifest.json): file scope, SHA-256 hashes, parser identity and counts.
- [rea-provenance.json](rea-provenance.json): REA artifact identity, retained Evidence IDs and explicit analysis limitations.
- [verification.json](verification.json): successful integrity, inventory, source-location and local-link checks.
- [inventory.cjs](inventory.cjs): reproducible static extractor with assertions. Run from a scratch directory using `node --expose-internals <path-to-inventory.cjs>`; it reads the hardcoded installation path and writes inventories under that directory's `outputs/`. It does not regenerate the authored reports.

## Feature-to-extension map

These are feasible compositions of inspected primitives, not claims that core supplies each ruleset feature automatically.

| Feature you could build | Primary mechanisms | Main work left to the system |
|---|---|---|
| Characters, NPCs, vehicles, parties, factions | Actor subtypes, TypeDataModel, Actor subclass, sheets | Schema and rules for each subtype |
| Equipment, spells, feats, classes, abilities | Item subtypes, embedded Items, effects, compendiums | Ownership/use rules, prerequisites and relationships |
| Character creation and level-up | ApplicationV2, dialogs, data models, document CRUD | Choice flow, validation, progression and migrations |
| Checks, attacks, saves, dice pools, custom dice | Roll/Die/term/function registries, roll data, chat | Rule resolution and numerical interpretation |
| Damage, healing, resistance, resources | Actor/Item methods, typed fields, effects, permissions | Authority, resource accounting and concurrent updates |
| Conditions, equipment bonuses, durations | Effect change types, phases, status effects, expiry registry | Stacking, suppression and rules-specific conditions |
| Initiative, group combat, turn automation | Combat/Combatant/CombatantGroup, protected callbacks, tracker UI | Alternative timeline semantics and turn logic |
| Inventory, shops, currency, crafting | Actor/Item CRUD, applications, flags and content packs | Transactions, retries, price/recipe rules and authority |
| Spell areas, hazards, zones and auras | Region shapes, RegionBehaviorType, effect/document APIs | Area membership rules, targeting and effect application |
| Terrain and movement modes | Token movement actions, TerrainData, movement costs, ruler | Speed/action budgets, special restrictions and rule costs |
| Vision, detection and stealth display | VisionMode, DetectionMode, statuses, source/filter configuration | Sense rules and disclosure policy |
| Custom token HUDs, bars and overlays | Token object/HUD/ruler configuration, canvas layers | Presentation and interaction logic |
| Interactive attack/damage/chat cards | ChatMessage models/rendering, actions, Roll presentation | Authorized handlers and persisted state |
| Rule links, inline rolls and rich descriptions | TextEditor enrichers, embeds, ProseMirror and journal sheets | Syntax and rules-specific content |
| Random encounters, loot and card mechanics | RollTable, Cards, Card APIs | Generation policies and interpretation |
| Calendars, rests and downtime | CalendarData, CONFIG.time, game.time, effects | Rest/recovery/travel rules and accounting |
| GM/player prompts and coordinated actions | User.query/queryMany, DialogV2.query, or package sockets | Validation, executor choice and operation semantics |
| Sound, weather, animation and cinematic feedback | AudioHelper, canvas animation, weather/transition registries | Assets, sequencing and runtime performance |
| Rule variants, shortcuts, translations and tutorials | Settings, keybindings, language files, tours | Product choices and content |
| Packaged rules, bestiaries and adventures | Compendiums, documents, imports, persistent package assets | Content authoring and durable migration |

Source locations and method-level details are in the linked reports. Ordinary browser code can implement further computation and interfaces, subject to browser policies and Foundry permissions. This is why “not a named hook” does not mean “not possible.”

## Architectural boundaries that affect what you build

1. **A normal system package runs in browser clients.** The manifest and loader inspected here provide no general server JavaScript or HTTP-route plugin entrypoint. The Electron window disables Node integration and enables isolation/sandboxing. Browser system code cannot assume filesystem or process access. See the platform report.
2. **Hooks are synchronous notifications/interception points.** Async listeners are not awaited. Returning false only stops the hook chain for `Hooks.call`; the caller must inspect its result to cancel an operation. For awaited rule behavior, use the relevant documented subclass callback or other async API.
3. **Every client is not a separate authoritative game master.** Document post-events can run on all clients. Core combat offers designated-GM callbacks; package sockets are relays, while User.query supplies a request/result mechanism. Neither automatically implements your domain authorization or atomic game transaction.
4. **Custom data types extend existing document kinds.** Eleven core kinds advertise type-data support. This does not expose arbitrary new server database collections or arbitrary persistent embedded document hierarchies.
5. **Local changes, calculated values and persisted updates are different.** `updateSource` changes a local model; document update methods persist through the backend. Data preparation should calculate values without creating recursive writes. Migrations require deliberate persistence and verification.
6. **Public registries and protected subclass contracts are the preferred extension surfaces.** Private `#members` cannot be overridden by ordinary subclass methods, and internal helpers are not support promises. A global class replacement may conflict with another package replacing it.

## Version-specific findings worth using

- v14 effects support configurable **change types, application phases and expiry events**. Older assumptions about numeric effect modes and a single application phase are incomplete for this installation.
- v14 has substantial **movement/terrain/ruler** infrastructure, and **MeasuredTemplate functionality is merged into Regions** with legacy compatibility paths.
- **ApplicationV2**, modern document sheets, structured chat command handlers and HTML chat hooks are the appropriate surfaces to investigate for new UI work.
- Scene controls use **name-keyed records** in this build; older array-based snippets need adaptation.
- Legacy `template.json` cleaning is deprecated. Typed system data models and manifest document subtypes are the current mechanisms.
- `CONFIG.Canvas.vfx` is explicitly **experimental and disabled by default**. Its presence is not a stable compatibility guarantee.
- `gmOnlyFields` restricts who can **update** fields. It does not establish that their contents are secret from players.

Each claim above is tied to actual source locations in the detailed reports; none relies on remembered behavior from older Foundry generations.

## Evidence, checks and limits

The inventory parses JavaScript as inert text using Node's bundled Acorn 8.16.0. Its assertions test comment exclusion, known fixed/dynamic hooks, a known configuration path, and equality of the dispatch-method/name-expression multisets in source and browser bundle. That equality is narrower than proving the entire bundle is behaviorally identical to the source tree.

REA inspected the package identity and five selected manifest/hook/system files. Its full semantic graph is **partial**, has unselected-file gaps, and hit an unknown-record retention ceiling. Those limitations are retained in `rea-provenance.json`. The broad hook and API counts come from the separate AST scan, not an assertion that REA fully understood the whole application. Complete REA output was retained locally as an intermediate evidence file; its large raw graph is not needed to use this reference.

| Original investigation area | Status |
|---|---|
| Installed version and shipped-artifact identity | Established from local manifest and file hashes |
| Fixed core Hooks dispatch sites | Enumerated within the declared source/bundle scope |
| Dynamic hook families | Dispatch expressions, wrapper sites and expansion rules documented; runtime-created class names remain open-ended |
| Game-system capability surface | Broad source-backed map plus class/configuration inventories; not a semantic review of every helper |
| Public/protected/private/deprecated boundaries | Classified in reports and explicit source tags; unspecified inventory tags require source review |
| Runtime correctness, performance, multiplayer and module interoperability | Not tested |

Foundry's installation and user worlds were not modified. No world data, license secrets, credentials or private game content were needed. The reference applies to **14.369**; it does not certify another version or prove that a proposed system implementation is correct.
