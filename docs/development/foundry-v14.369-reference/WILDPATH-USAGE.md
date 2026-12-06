# Using the Foundry 14.369 findings in WildPath

Added 2026-11-10. This is a practical companion to the [core reference](README.md), not an implementation milestone or a claim of new live-tested features.

WildPath checkout inspected: `C:\Users\cheat\Documents\GitHub\WildPath`, branch `milestone/action-runtime-live-proof`, HEAD `7f8ea24982ee8c11ebe3812738eb42ec5ed439c2`, with existing uncommitted changes. `system.json` currently declares minimum/verified generation 14. Repository paths below are relative to that checkout; core source paths in the research reports belong to the separately installed Foundry application.

The repository's `docs/development/AGENTS.md`, `CODEX.md`, existing code/tests and architecture contracts govern adoption. The older integration atlas contains dated WildPath observations; do not read its historical absence claims as a current feature inventory. For example, this checkout already contains chat-card publication, targeted User.query transport, movement adapters, typed effects and rich-text enrichment.

## Choose the extension mechanism before writing code

| Requirement | Use | Avoid |
|---|---|---|
| Observe changes or adjust presentation | A documented Hook or application lifecycle method | Persisting the same mutation from every client's notification listener |
| Await preparation, validation or a decision | The owning documented async subclass callback, existing WildPath request pipeline, or query adapter | Expecting an async Hooks listener to block core |
| Add persisted rule data | Existing TypeDataModel schema and document subtype | Adding arbitrary top-level fields or a parallel database |
| Add a game mechanic | Existing ActionDefinition, RuleElement, predicate/value and staged resolution contracts | Treating a Foundry callback as a second rules engine |
| Add visuals or interaction | ApplicationV2, sheets, enrichers, canvas/Region/ruler interfaces | Letting DOM state or rendered pixels become mechanical authority |
| Apply a durable result | Existing mutation plans, authority and transaction/persistence adapters | Direct resource writes from a UI button or socket listener |

For every feature: find its existing owner, inspect the exact core contract, make the smallest adapter change, and prove the relevant behavior. A capability's presence is a tool to use when a concrete feature needs it, not a backlog item requiring adoption.

## 1. Hooks: observe the right thing at the right time

**Start in:** `wildpath.mjs` and [dynamic-hooks.md](dynamic-hooks.md).

WildPath already registers classes/models at `init`, initializes runtime work at `ready`, subscribes to movement events, and invalidates rules on document/time changes. Add related registration through this existing initialization path or the responsible registration helper.

1. Look up the event in `hook-catalog.md`; inspect its exact source call when cancellation or argument mutation matters.
2. For generic document events, use the core kind: `updateActor`, not `updateCharacter`. Filter `actor.type` in the callback when necessary.
3. Separate a notification from a command. UI refresh/cache invalidation can observe post-events; persistent automation needs the existing authority path.
4. For a synchronous veto, verify both that the dispatcher is `Hooks.call` and that its caller checks false. For awaited behavior, use a suitable protected callback or the request pipeline.
5. Retain a registration ID if a temporary listener needs removal; register persistent listeners once.

**Check:** the event fires for the intended document, subtype and synthetic actor; duplicate clients do not create duplicate writes. A debug event observation is not proof of authoritative execution.

## 2. Data models: represent persistent and derived rules correctly

**Start in:** `module/data/actor/base.mjs`, `module/data/actor/character.mjs`, `module/data/item/base.mjs`, `module/data/fields.mjs`, and the model registries in `wildpath.mjs`.

1. Decide whether the value is persisted input, derived output, or temporary resolution state. Only the first belongs in a stored schema field.
2. Extend the existing owning model's `defineSchema`; reuse the project's resource/defense/pool and rule-element field helpers.
3. Put calculated values in preparation or the existing pure helper; do not persist from `prepareDerivedData`.
4. For a new subtype, declare it in `system.json`, register its data model and sheet during initialization, and inspect server cleaning/update restrictions for HTML, paths or GM-only fields.
5. Route gameplay writes through existing persistence/transaction contracts. `updateSource` changes the local model; it is not a durable database commit.

**Check:** defaults, bad inputs, reload persistence, existing records, world/embedded Items and synthetic actors. See [data-and-rules.md](data-and-rules.md). Eleven core kinds support type data, but this does not authorize a new server document hierarchy.

## 3. Character creation, advancement, spells and crafting

**Start in:** existing ActionDefinition/configuration/resolution contracts, `module/data/item/progression.mjs`, `module/helpers/level-up.mjs`, `module/helpers/spellcasting.mjs`, and the related applications.

The core research says these features are buildable from primitives; it does not mean WildPath lacks them or should replace them. Inspect the existing implementation first. Express new content with current rule elements, predicates, value expressions and Action data. Let UI collect choices, validate those choices through their owner, then construct the existing mutation plan. Keep preview/discovery free of resource spending.

**Check:** invalid prerequisites, cancellation, repeated submissions, source provenance, ruleset variants, and failed commits. A named spell or class feature should normally configure the shared engine rather than introduce another execution path.

## 4. Effects: use v14 operations without duplicating WildPath rules

**Start in:** `module/data/active-effect/base.mjs`, `module/data/active-effect/condition.mjs`, `module/documents/active-effect.mjs`, `module/resolvers/effect-lifecycle-commit-resolver.mjs`.

WildPathBaseEffect already extends `foundry.data.ActiveEffectTypeDataModel` and adds modifiers/rule elements while retaining the parent schema. First determine whether a new effect is already expressible through those fields.

For a genuinely missing Foundry operation, inspect `CONFIG.ActiveEffect.changeTypes`, phases or expiry events in [data-and-rules.md](data-and-rules.md). Register before relevant caches initialize; preserve the core change structure, including type, phase and priority. A custom phase also needs a deliberate application point in Actor preparation. Registering its name alone does not execute it.

Coordinate expiry with WildPath's existing lifecycle owner. Do not allow core expiry and a new system listener to independently consume or delete the same effect. Use system rules for stacking/suppression and persistence adapters for durable changes.

**Check:** one application per preparation cycle, transferred Item effects, suppressed effects, synthetic actors, expiry with two clients and no active GM. Existing entry tests include `test/active-effect-subtypes.test.mjs`, `test/effect-lifecycle-resolver.test.mjs`, and `test/effect-lifecycle-commit-resolver.test.mjs`.

## 5. Dice: keep physical and digital results on the same path

**Start in:** `module/adapters/foundry-digital-roll-provider.mjs`, `module/helpers/rolls.mjs`, `module/resolvers/roll-provider-resolver.mjs`.

The digital provider already validates a RollRequest, derives a formula, evaluates a Foundry Roll and returns the project's RollResult. A new dice mechanic should first use the current formula/result contract. If custom Foundry terms, denominations or functions are required, register them through `CONFIG.Dice` and adapt at the provider boundary.

Do not call Roll from a rules resolver or attach damage application to `Roll.toMessage`. Resolution must consume the same result representation regardless of physical/manual versus digital acquisition. Publish the result through the existing chat adapter.

**Check:** equivalent manual/digital outcomes, formula validation, cancellations, retries, serialization and deterministic downstream behavior. Core dice fulfillment is an available alternative input mechanism, not authorization to replace WildPath's RollProvider contract.

## 6. Combat: use awaited lifecycle seams for authoritative automation

**Start in:** `module/documents/combat.mjs`, `module/helpers/combat.mjs`, `module/helpers/combat-timeline.mjs`, `docs/architecture/combat-timeline.md`.

WildPathCombat already overrides `_onStartTurn`, awaits the parent, derives semantic lifecycle events and coordinates recovery/effect commits. Extend that existing owner when a turn/round feature needs an awaited core seam. Preserve the superclass behavior and actual incoming Combatant/Actor identity.

Use semantic timeline rules to determine recovery, ticking and reactions. General `updateCombat` hooks are suitable for observation but are not a replacement for designated-GM callbacks. Handle skipped/reversed turns and absent-GM conditions according to an explicit policy.

**Check:** `test/combat-timeline.test.mjs`, then a real Combat with linked/unlinked tokens, turn changes and two clients. One designated client must own each mutation.

## 7. Movement and terrain: adapt to WildPath's tactical geometry

**Start in:** `module/documents/token.mjs`, `module/applications/token-ruler.mts`, `module/adapters/foundry-v14-staged-movement-commit.mts`, `docs/architecture/staged-movement.md`, `movement-paths.md`.

1. Compute legality/cost using WildPath's full tactical footprint and topology contracts, including hexes.
2. Adapt the result to Foundry movement actions, waypoints, terrain data and ruler presentation where they serve that result.
3. Preserve the staged before-transition reaction/pause/resume flow. Do not replace it with a single final token update.
4. Commit through the existing movement/persistence adapter and verify the resulting position against the intended destination.

`CONFIG.Token.movement` provides useful engine facilities; it must not introduce competing pixel-distance mechanics. Ruler labels and previews should explain the same result that is committed.

**Check:** `test/staged-movement.test.mjs`, real square/hex scenes, large creature footprints, walls/elevation, forced movement, cancellation and interruption. The existing movement QA documents define stronger gates than “the token moved.”

## 8. Regions, spell areas, hazards and auras

**Start in:** `module/adapters/foundry-v14-persistent-areas.mts`, `module/adapters/foundry-v14-auras.mts`, area placement adapters and the spatial contracts.

Use Regions for visualization, persistence and environmental event integration. Keep WildPath's tactical footprint as mechanical authority. The existing persistent-area adapter already exposes construction/coverage helpers and semantic area events; extend those rather than adding parallel Region-to-damage code.

For a new native Region behavior, declare/register its subtype and implement RegionBehaviorType's event/terrain contract. Region events such as `tokenEnter` are not global Hooks names. Translate events into the existing semantic/resolution pipeline, select authority and deduplicate effects. Distinguish ordinary movement, animation and turn/round events.

Use Region shapes for new area work: MeasuredTemplate is a v14 compatibility path. Deleting/hiding a visual must not silently invalidate unrelated rule state.

**Check:** preview/commit/mechanical coverage agreement, entry/exit/turn triggers, moving sources, repeat movement, rollback, reload and duplicate clients. Inspect the existing adapter's flags and lifecycle before choosing new persistent state.

## 9. Sheets, dialogs, builders and controls

**Start in:** `module/applications/actor-sheet.mjs`, `item-sheet.mjs`, `effect-sheet.mts`, their view-model helpers/templates, and sheet registration in `wildpath.mjs`.

For a new screen, use the existing ApplicationV2/DocumentSheetV2/Handlebars patterns. Derive a view model from rule/application state; render parts; use actions/forms to collect input; invoke the owning application command. Register subtype-specific sheets using DocumentSheetConfig and respect user defaults.

For context-menu or scene-control additions, use the hook family actually emitted by the owning application. In this build scene controls/tools are keyed records. Scope listeners to the application and avoid duplicate listener attachment on rerender.

Functional UI strings belong in `lang/en.json`. Existing code remains the first choice for tabs, prompts, validation and accessibility behavior.

**Check:** ownership/read-only presentation, validation, cancel/close, keyboard operation, rerender and retained form state. UI permission checks complement, rather than replace, commit authorization.

## 10. Chat results and interactive cards

**Start in:** `module/adapters/foundry-v14-chat-card-adapter.mts`, `foundry-v14-chat-card-interactions.mts`, `module/helpers/chat-card-view-model.mts`, `test/chat-card.test.mjs`.

WildPath already publishes resolution results through a chat adapter. Extend its public projection and template for additional outcomes instead of posting from each resolver. Use `renderChatMessageHTML` for modern HTML enhancement. A button should submit a validated command to the existing action/authority path; it should not directly spend resources or apply damage.

If introducing a typed ChatMessage or a structured chat command, first compare it with the current persisted card/envelope contract. Preserve visibility, provenance and re-entry identifiers, and keep private information out of public data rather than merely hiding it with CSS.

**Check:** private/public/blind modes, GM/player views, unrelated observers, reload, repeated clicks and stale cards. The older atlas's claim that WildPath had no ChatMessage implementation is historical, not current.

## 11. Rich-text enrichment, journal pages and rule links

**Start in:** `module/applications/languages.mts`; it already registers a TextEditor enricher, render hooks and a ProseMirror menu.

For new inline syntax, define a bounded pattern, register a namespaced enricher during initialization and return safe DOM elements. Use textContent for literal user text and the established editor/link helpers for structured content. Provide roll/document context deliberately. Use `onRender` only for work that requires the element's rendered context.

For a different journal page experience, use declared page type data plus a registered sheet rather than replacing the editor globally. Use embed handlers when displaying a document inside enriched text is enough.

**Check:** `test/languages.test.mjs` as an existing example; malformed/nested tags, missing references, permissions, localization and rerenders. Do not embed executable rules code in persisted prose.

## 12. User queries, sockets and multiplayer requests

**Start in:** `module/adapters/foundry-v14-user-query-transport.mts`, `module/resolvers/foundry-multiplayer-runtime.mjs`, `docs/architecture/multiplayer-authority.md`, `multiplayer-confidentiality.md`.

Core User.query awaits a registered handler and can return a value. **WildPath's resolution-envelope adapter intentionally uses its query acknowledgement only as a delivery receipt**, then dispatches handlers asynchronously. A prompt may stay open longer than a transport acknowledgement should. Preserve that distinction: a successful receipt is not a finished action or accepted player decision.

Use the existing validated envelope/coordinator path for resolution prompts and responses. Preserve correlation IDs, expected chooser, attested sender, recipient restrictions, duplicate/stale detection and timeout handling. The adapter explicitly compares the envelope sender with core's `context.user` and checks the addressed local recipient.

For a separate short request/result feature, CONFIG.queries is available, but first determine whether the existing transport/application contract already owns the task. Do not broadcast secret decisions over the bare package relay.

**Check:** sender spoofing, wrong recipient, missing permission, disconnection, stale/duplicate response, two GMs and an unrelated observing player. Core relay/query support does not supply domain authorization or atomic gameplay commits.

## 13. Persistence, migrations and compendiums

**Start in:** `module/adapters/foundry-v14-persistence-adapter.mjs`, `module/helpers/migrations.mjs`, `docs/architecture/resolution-transaction.md`, and the existing content scripts.

Plan durable changes through existing transaction/mutation contracts. Do not infer multi-document atomicity or idempotency from Foundry batch CRUD. Preserve ActorDelta identity for synthetic actors and the current rollback/accounting design.

For schema upgrades, integrate a deterministic, versioned migration with the project's existing migration runner. A TypeDataModel migration during construction is not proof that old records were saved. Include world actors, embedded items/effects, packs and synthetic data when they are in scope; preserve unknown data where the contract requires it.

For a content browser, request only needed compendium index fields, then fetch full documents on demand. Use existing import/pack build paths and keep edits to source content distinct from compiled packs. Persistent package assets use the supported storage/upload capability and normal permissions.

**Check:** old/new/repeated migration, failure and retry, reload, pack locking, ownership, and rollback. `gmOnlyFields` means update restriction, not secrecy.

## 14. Calendars, rests, travel and downtime

**Use:** `CONFIG.time`, CalendarData and `game.time`; see [additional-services.md](additional-services.md).

Choose a world calendar class/configuration when a feature actually needs a different calendar. Use the project's timeline/rest/journey owner to decide how much time elapses and what rules fire. Call the core time API from the authorized integration boundary; observe `updateWorldTime` for resulting refreshes.

Time advancement and resource recovery are separate operations. Setting a clock does not automatically execute WildPath rest/crafting rules. Registering a listener on every client does not establish exactly-once recovery. Core `advance` is a read-then-write implementation, so concurrent advances need a deliberate owner.

**Check:** reload, calendar rollover, positive/negative time changes, duplicate requests and interactions with effect duration. This is an available integration recipe, not a claim that a new calendar adapter was implemented here.

## 15. Vision, sound, animation and optional advanced rendering

**Start in:** `module/adapters/foundry-v14-senses.mjs` and its registration in `wildpath.mjs`; [ui-and-canvas.md](ui-and-canvas.md) covers the remaining surfaces.

Use VisionMode/DetectionMode for a genuinely new sense and preserve required status semantics. WildPath already maps its blinded condition and registers senses. For rule-dependent detection, translate the domain result at this boundary rather than calculating rules in a shader.

Use AudioHelper with an explicit audience and volume/channel policy for feedback. Use existing token/canvas animations, light/weather or transition registries before replacing low-level renderer classes. Keep purely visual feedback out of authoritative state changes and honor reduced-motion/accessibility needs in the UI.

`CONFIG.Canvas.vfx` is experimental and disabled by default in this build. Adopt it only for a concrete optional feature with an explicit fallback and live renderer/performance checks.

**Check:** GM/player visibility, hidden/invisible/blinded tokens, many-token scenes, browser audio activation, asset failure, remote recipients and reduced-motion behavior.

## 16. Settings, keys, localization, cards, tables, macros and workers

| Capability | How to use it | What to verify |
|---|---|---|
| Settings/menus | Register during init with the appropriate client/user/world scope; follow current `wildpath.mjs` and registration helpers | Defaults, persistence, permissions, onChange and localization |
| Keybindings | Register during init; route action handlers to existing UI/application commands | Remapping, focus, restricted actions and repeats |
| Localization | Add language keys and use the existing localization/view-model conventions | Missing keys and parameter formatting |
| Roll tables | Use RollTable roll/draw APIs for content selection; feed mechanical outcomes into normal resolution | Replacement/weights, ownership and duplicate draws |
| Cards | Use Cards/Card deal/pass/play/discard APIs for deck/hand workflows | Visibility, ownership, simultaneous requests and reload |
| Macros/hotbar | Use Macro permissions and supported execution; make gameplay macros invoke the existing action path | Ownership and repeated/cancelled invocation |
| Tours | Register a focused tour for an existing workflow | Selectors, permissions and optional UI visibility |
| Workers | Use AsyncWorker/WorkerManager for measured computational bottlenecks with serializable inputs/results | Transfer limits, error handling, cancellation and cleanup |

Workers do not automatically have live game/DOM objects. System scripts are browser code, including in the desktop app; none of these capabilities is a general server plugin or unrestricted filesystem interface.

## How to look up a specific API

Use the readable reports for intent, then the generated catalogues for exact locations. From the repository root, this PowerShell query shows the actual fixed movement-hook call:

```powershell
$reference = 'docs/development/foundry-v14.369-reference'
$hooks = Get-Content "$reference/hook-catalog.json" -Raw | ConvertFrom-Json
$hooks.dispatchSites | Where-Object { $_.group -eq 'source' -and $_.name -eq 'preMoveToken' } |
  Select-Object file, line, dispatch, arguments
```

For a registry or class member:

```powershell
$api = Get-Content "$reference/api-inventory.json" -Raw | ConvertFrom-Json
$api.configuration | Where-Object { $_.path -like 'CONFIG.Token.movement*' }
$api.members | Where-Object { $_.class -eq 'Combat' -and $_.name -eq '_onStartTurn' }
```

Then read the installed source around that location, including its comment, caller, superclass and return-value handling. `visibility: unspecified` means the extractor found no explicit tag; it does not certify public stability. Private members and nested config defaults are included for investigation, not automatically recommended for use.

## Validation when a recipe becomes an implementation

This documentation import did not implement these recipes or run gameplay tests. For a future change:

1. Select the existing focused tests for the owning rule/adapter and add a regression or invariant test where logic changes.
2. Run `npm test`; run `npm run typecheck` for relevant implementation work. When editing an `.mts` file with generated `.mjs`, edit the source and run `npm run build` per the repository contract.
3. Use the existing Quench and live QA workflows from `docs/development/foundry-testing-strategy.md` for assumptions that require real Foundry behavior.
4. Test multiplayer authority/disclosure on multiple clients when persistent or private data is involved; use a disposable test world for mutations and migration trials.
5. Report separately what was proved by pure tests, adapter tests and live Foundry checks. Do not infer a gameplay pass from the static source inventory.

No current WildPath implementation was comprehensively audited in this import. The current-code pointers above establish where to start and show existing integration patterns; they are not a certification that those workflows are correct or complete.
