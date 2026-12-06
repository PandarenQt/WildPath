# Foundry VTT 14.369 — data and rules extension map

Inspected locally on 2026-11-09. Source root: `C:\Program Files\Foundry Virtual Tabletop\resources\app`. All source references below are relative to that root and use one-based line numbers. These are static observations of the installed implementation and its shipped API comments; no world was opened, no rules executed, and no application files changed.

The central finding is that a game system supplies its own rules engine using JavaScript, typed document data, document subclasses, and application interfaces. Hooks are only one extension mechanism. A level-up workflow, damage application, crafting, spell preparation, or resource economy can be built on these mechanisms, but their game rules are not automatically supplied by core.

## How to interpret the interfaces

- **Public/configuration**: named public methods and documented `CONFIG` registries are the intended first choices.
- **Protected extension**: methods explicitly documented `@protected`, often with `_` names, are subclass extension points. Their location and documented contract matter more than the underscore alone.
- **Internal/private**: `@internal`, `@ignore`, and JavaScript `#private` methods explain how core works; they are not a supported override contract.
- **Inference**: a proposed game feature assembled from those primitives, not a feature observed running.

## 1. Custom data types and document behavior

| Capability | Entry point | Evidence |
|---|---|---|
| Define characters, NPCs, vehicles, factions, parties, or other actor subtypes | `foundry.abstract.TypeDataModel`, register under `CONFIG.Actor.dataModels[type]`; declare package document types | `common/abstract/type-data.mjs:5`, `:38`; `common/documents/actor.mjs:26` |
| Define equipment, abilities, spells, classes, feats, actions, etc. as item subtypes | `CONFIG.Item.dataModels[type]`; item `system` data | `common/documents/item.mjs:24`, `:44`; `client/config.mjs:474` |
| Replace the behavioral document class | `CONFIG.<DocumentName>.documentClass` with a subclass; preserve core behavior with appropriate `super` calls | `client/config.mjs:148`, `:277`, `:474`, `:2029` |
| Model subtype-specific data without replacing the global document class | `TypeDataModel` methods and getters, accessed through `document.system` | `common/abstract/type-data.mjs:81`; `common/data/fields.mjs:4320`, `:4338` |
| Store additional namespaced metadata | `getFlag`, `setFlag`, `unsetFlag` | `common/abstract/document.mjs:947`, `:974`, `:994` |

The installed shared document definitions explicitly advertise `hasTypeData: true` for **11 document kinds**:

| Document kind | Declaration |
|---|---|
| Actor | `common/documents/actor.mjs:32` |
| Item | `common/documents/item.mjs:27` |
| ActiveEffect | `common/documents/active-effect.mjs:28` |
| ChatMessage | `common/documents/chat-message.mjs:30` |
| Combat | `common/documents/combat.mjs:35` |
| Combatant | `common/documents/combatant.mjs:31` |
| CombatantGroup | `common/documents/combatant-group.mjs:29` |
| Cards | `common/documents/cards.mjs:29` |
| Card | `common/documents/card.mjs:28` |
| JournalEntryPage | `common/documents/journal-entry-page.mjs:28` |
| RegionBehavior | `common/documents/region-behavior.mjs:31` |

This is an enumeration of the shared document directory, not a claim that arbitrary new top-level database document types can be installed through the same mechanism. A subtype retains the containing core document's persistence and hierarchy.

## 2. Schema, validation, derived values, migration

Use `TypeDataModel.defineSchema()` for persisted system data. The field system supports both primitive and nested structures:

| Family | Available field classes and source anchors |
|---|---|
| Primitive/value | `BooleanField` (`common/data/fields.mjs:1416`), `NumberField` (`:1485`), `StringField` (`:1653`), `ObjectField` (`:1878`), `AnyField` (`:3941`) |
| Structured/repeated/polymorphic | `SchemaField` (`:884`), `TypedObjectField` (`:2044`), `ArrayField` (`:2312`), `SetField` (`:2658`), `EmbeddedDataField` (`:2848`), `TypedSchemaField` (`:4477`) |
| References | `DocumentIdField` (`:3408`), `DocumentUUIDField` (`:3440`), `ForeignDocumentField` (`:3518`) |
| Content/display | `ColorField` (`:3602`), `FilePathField` (`:3653`), `AngleField` (`:3733`), `AlphaField` (`:3761`), `HueField` (`:3780`), `JSONField` (`:3868`), `HTMLField` (`:3995`) |
| Core document plumbing | `EmbeddedCollectionField` (`:2937`), `EmbeddedCollectionDeltaField` (`:3282`), `EmbeddedDocumentField` (`:3351`), `DocumentOwnershipField` (`:3832`), `DocumentFlagsField` (`:4036`), `DocumentStatsField` (`:4066`), `DocumentTypeField` (`:4220`), `TypeDataField` (`:4252`) |

The existence of the core document plumbing fields does not by itself authorize new server database hierarchies. For custom nested rule data, plain schemas, arrays, typed schemas, or embedded **data models** are the straightforward options.

Fields support default values, optional/required and nullable behavior, field-specific constraints, and custom validation. The recursive validator includes `options.validate`; model-wide cross-field constraints use `DataModel.validateJoint(data)`. Sources: `common/data/fields.mjs:157`, `:376`, `:407`; `common/abstract/data.mjs:620`, `:640`.

Cleaning and migration are distinct extension stages:

- `DataModel.cleanData(...)` is the public cleaning path; `_cleanData(...)` is a subclass cleaning extension point (`common/abstract/data.mjs:320`, `:375`).
- `static migrateData(source, options)` transforms old source into current data and must return the migrated object (`common/abstract/data.mjs:924`; `common/data/fields.mjs:4364`).
- `migrateDataSafe` catches and logs migration errors; seeing this method complete does **not** prove every record migrated successfully (`common/abstract/data.mjs:906`).
- `shimData` can add backward-compatible accessors (`common/abstract/data.mjs:939`).
- Legacy `template.json` model cleaning remains in this build but is explicitly deprecated since v14, until v16 (`common/data/fields.mjs:4403`). Prefer typed data models for new development.
- Transforming data during construction is not proof that transformed records have been written back to storage. A system requiring a durable migration must deliberately persist and verify its changes through document operations.

The default preparation order is explicit:

1. `system.prepareBaseData()`.
2. Document `prepareBaseData()`.
3. Document `prepareEmbeddedDocuments()`.
4. `system.prepareDerivedData()`.
5. Document `prepareDerivedData()`.

Source: `client/documents/abstract/client-document.mjs:313`. Actor preparation additionally applies effect phase `initial` after embedded-document preparation and `final` after the parent preparation completes (`client/documents/actor.mjs:428`, `:471`). Derived preparation is intended for calculated, non-persisted values. Core explicitly warns against calling `update` or `setFlag` during preparation because that can re-trigger preparation indefinitely (`client/documents/abstract/client-document.mjs:305`).

**Buildable examples (inference):** derived defenses, encumbrance, skill modifiers, spell availability, resource maxima, prerequisites, damage resistances, progression eligibility, and contextual roll data.

## 3. Actor, item, token relationships

Actors own embedded Items and ActiveEffects; Items own embedded ActiveEffects. Actor data also contains a prototype token, ownership, flags, folder, sort, and statistics. Sources: `common/documents/actor.mjs:31`, `:46`; `common/documents/item.mjs:31`, `:44`.

`Item.actor` returns its Actor parent when applicable, while world/compendium items may have no actor (`client/documents/item.mjs:32`). `Actor.allApplicableEffects()` includes its own effects and transferred effects on its embedded items (`client/documents/actor.mjs:305`). This supports equipment-granted rules and abilities, but equipped/attuned/prepared conditions are system rules to implement.

`Actor.getRollData()` and `Item.getRollData()` return their `system` data by default. Systems may extend the roll-data object but the shipped comments warn against mutating the original while doing so (`client/documents/actor.mjs:318`; `client/documents/item.mjs:71`).

Unlinked token actors have a synthetic actor/ActorDelta path; updating a synthetic actor is not interchangeable with looking up and editing the base world actor. `ActorDelta` builds and refreshes the synthetic actor and provides a public `restore()` operation. The synthetic actor construction method is explicitly internal (`client/documents/actor-delta.mjs:123`, `:143`, `:155`).

`Actor.modifyTokenAttribute` prepares a scalar/bar resource update and offers the `modifyTokenAttribute` hook before applying it (`client/documents/actor.mjs:410`). `Actor.toggleStatusEffect` provides status application/removal against configured status IDs (`client/documents/actor.mjs:547`).

## 4. Active effects: a substantially richer v14 surface

In this build, the base effect model stores changes in **`effect.system.changes`**. Each change includes a `key`, string `type`, `value`, `phase`, and `priority`; a custom effect model must preserve type, phase, and priority (`common/data/active-effect.mjs:10`). Old numeric-mode assumptions are insufficient for the new surface.

| Capability | Intended surface | Evidence |
|---|---|---|
| Custom effect data | `CONFIG.ActiveEffect.dataModels`, subclass `ActiveEffectTypeDataModel` | `client/config.mjs:2031`; `common/data/active-effect.mjs:13` |
| Custom effect operations, priority, presentation | `CONFIG.ActiveEffect.changeTypes` entries with handler/render/defaultPriority | `client/config.mjs:2043`; `client/documents/active-effect.mjs:65` |
| Additional preparation phases | `CONFIG.ActiveEffect.phases`, then call `actor.applyActiveEffects(phase)` at the chosen point | `client/config.mjs:2059`; `client/documents/actor.mjs:212` |
| Conditional changes | Override `ActiveEffect.shouldApplyChange(change, options)` | `client/documents/active-effect.mjs:491` |
| Formula replacement context | `getReplacementData(baseData)` | `client/documents/active-effect.mjs:506` |
| Schema-aware effect application | Static `applyChange`, `applyChangeField`; field `applyChange` | `client/documents/active-effect.mjs:527`, `:572` |
| Custom legacy-style effect callback | `applyActiveEffect` hook in `_applyChangeCustom` | `client/documents/active-effect.mjs:901` |
| Suppression | `isSuppressed` consults `system.isSuppressed`, otherwise duration expiration | `client/documents/active-effect.mjs:187` |
| Status construction | `ActiveEffect.fromStatusEffect(statusId, options)` | `client/documents/active-effect.mjs:127` |
| Duration handling | `updateDuration`, `isExpiryEvent`, registry refresh | `client/documents/active-effect.mjs:288`, `:917`; `client/helpers/active-effect-registry.mjs:107` |
| Custom expiry conditions | `CONFIG.ActiveEffect.expiryEvents`; explicitly call `ActiveEffect.registry.refresh(event, context)` | `client/config.mjs:2044` |
| Expiry persistence policy | `CONFIG.ActiveEffect.expiryAction`: update, delete, or null | `client/config.mjs:2052` |

Core gathers applicable changes, separates `token.` changes, orders changes by priority, and applies them within each phase (`client/documents/actor.mjs:233`). A phase cannot be applied twice in the same preparation cycle; call without an explicit phase is deprecated (`client/documents/actor.mjs:215`). Change phase/type registries are cached on first access, so registration timing matters (`client/documents/active-effect.mjs:43`, `:65`).

The expiry registry refreshes durations, calls `actor.onUpdateEffectDurations`, and persists expiration updates/deletions only on the active GM client (`client/helpers/active-effect-registry.mjs:107`, `:140`, `:146`). A system that requires automation without an available GM must explicitly consider that condition.

**Buildable examples (inference):** equipment bonuses, conditional defenses, timed conditions, resource modifiers, aura membership represented as effects, phase-dependent derived modifiers, turn-end expiration, and system-defined expiry events. Spatial aura detection and rules-specific stacking/conflict policy still need implementation.

## 5. Dice, checks, pools, custom notation, and output

`CONFIG.Dice` exposes registries for roll classes, dice types, term types, denomination mapping, random-number provider, parser, custom roll functions, and fulfillment configuration (`client/config.mjs:316`, `:377`). `Roll.create` uses `CONFIG.Dice.rolls[0]` as the default implementation (`client/dice/roll.mjs:519`, `:529`).

Useful public Roll operations include `evaluate`, `evaluateSync`, `reroll`, `alter`, `parse`, `replaceFormulaData`, `validate`, `fromData`, `fromTerms`, `toJSON`, `render`, `getTooltip`, and `toMessage`. Sources: `client/dice/roll.mjs:228`, `:274`, `:303`, `:475`, `:690`, `:736`, `:774`, `:872`, `:887`, `:927`, `:1045`, `:1064`, `:1124`.

Standard die modifiers include rerolls, recursive rerolls, explosions, keep/drop highest/lowest, minimum/maximum, even/odd, successes/failures, and margin success (`client/dice/terms/die.mjs:16`). The registered core term classes include pool, function, parenthetical, numeric, string, and operator terms (`client/config.mjs:364`). Custom dice/terms/functions can supply other mechanics; changing the parser is a much broader compatibility commitment than adding a term or function.

Dice fulfillment supports programmatic handlers and interactive resolver implementations, allowing custom result-entry or dice-provider workflows (`client/config.mjs:333`). No hardware integration was exercised.

`Roll.toMessage` evaluates an unevaluated roll, creates a ChatMessage via the configured class, and applies a message mode. `messageMode` replaces the deprecated `rollMode` option in v14 (`client/dice/roll.mjs:927`). ChatMessage itself supports type data, whisper recipients, blind output, and serialized roll data (`common/documents/chat-message.mjs:30`, `:46`, `:60`).

**Buildable examples (inference):** d20 checks, dice pools, opposed checks, success-counting systems, exploding dice, custom symbol dice, roll dialogs, damage rolls, and chat cards. The numerical roll infrastructure does not automatically define attacks, saves, damage application, or target selection for a particular ruleset.

## 6. Combat, turn sequencing, and encounter automation

Configure `CONFIG.Combat.documentClass`, `CONFIG.Combat.initiative`, and type data; Combatant and CombatantGroup also support type data (`client/config.mjs:276`, `:2171`, `:2188`).

Core Combat exposes `startCombat`, `nextRound`, `previousRound`, `nextTurn`, `previousTurn`, `endCombat`, `rollInitiative`, `rollAll`, `rollNPC`, `setInitiative`, and `setupTurns` (`client/documents/combat.mjs:211`, `:226`, `:252`, `:272`, `:308`, `:328`, `:388`, `:450`, `:465`, `:481`, `:492`). `_sortCombatants` is the subclass sorting surface (`:569`). Combatant exposes `getInitiativeRoll` and the documented protected `_getInitiativeFormula` extension; initiative uses the actor's roll data (`client/documents/combatant.mjs:138`, `:187`).

Protected system automation callbacks:

| Callback | Source | Execution scope |
|---|---|---|
| `_onEnter(combatant)` | `client/documents/combat.mjs:797` | One designated GM |
| `_onExit(combatant)` | `client/documents/combat.mjs:824` | One designated GM |
| `_onEndTurn(combatant, context)` | `client/documents/combat.mjs:1031` | One designated GM |
| `_onEndRound(context)` | `client/documents/combat.mjs:1061` | One designated GM |
| `_onStartRound(context)` | `client/documents/combat.mjs:1091` | One designated GM |
| `_onStartTurn(combatant, context)` | `client/documents/combat.mjs:1124` | One designated GM |

These callbacks are awaited by private core workflows, which also handle effect expiry and region turn/round events (`client/documents/combat.mjs:1011`, `:1042`, `:1103`). They do not execute when no GM is present. They are preferable to duplicating authoritative mutations in every client's general update listener.

Named hooks include `combatStart`, `combatRound`, `combatTurn`, and `combatTurnChange` at `client/documents/combat.mjs:214`, `:241`, `:297`, `:919`; see the main hook inventory for arguments and cancellation semantics. Do not assume a hook and a protected callback represent the same timing or client scope.

**Buildable examples (inference):** turn-start resource recovery, end-turn damage, initiative variants, group initiative data, encounter counters, and custom sorting. Simultaneous turns or a fundamentally different combat timeline may require a deeper subclass and tracker UI, not just changing the initiative formula.

## 7. Persistence, lifecycle, permissions, and multiplayer scope

Public persistence operations are `createDocuments`, `updateDocuments`, `deleteDocuments`, instance `create/update/delete`, and the embedded-document CRUD methods. Operations accept parent/pack context for embedded documents and compendiums. Sources: `common/abstract/document.mjs:600`, `:643`, `:688`, `:724`, `:740`, `:757`, `:857`, `:876`, `:894`.

`updateSource` updates the local model, expands/cleans/validates changes, and reinitializes it. It is not the same as a database `update` (`common/abstract/data.mjs:672`; `common/abstract/document.mjs:740`). It is specifically the documented way to modify a pending document inside `_preCreate` (`common/abstract/document.mjs:1010`).

There are per-document `_preCreate`, `_preUpdate`, `_preDelete`, `_onCreate`, `_onUpdate`, `_onDelete` callbacks, plus batch `_pre...Operation`/`_on...Operation` callbacks. These are protected extension points. Pre-operation callbacks run on the requesting client; post-operation callbacks run on all connected clients (`common/abstract/document.mjs:1010`, `:1024`, `:1071`, `:1083`, `:1094`, `:1111`). TypeDataModel has corresponding lifecycle callbacks delegated from ClientDocument (`common/abstract/type-data.mjs:180`).

The examined update path awaits the document's `_preUpdate`, then invokes `preUpdate<DocumentName>`, validates a dry-run source update, and finally invokes the batch `_preUpdateOperation` before dispatching (`client/data/client-backend.mjs:191`, `:214`, `:238`, `:245`, `:274`). Its private implementation is evidence of sequencing, not an API to patch.

Permission helpers include `canUserCreate`, `testUserPermission`, `canUserModify`, and `getUserLevel` (`common/abstract/document.mjs:346`, `:386`, `:407`, `:426`). Ownership can inherit from parent documents; permission testing treats GMs and banned users specially (`:386`, `:407`). Use these to decide which actions to present and request. Client-side custom rules are not evidence of server-enforced anti-cheat or secrecy.

Batch CRUD is available, but this inspection does **not** establish arbitrary multi-document transactions, retry safety, or atomic read-modify-write of resources. Currency transfer, consumption, damage, shopping, or crafting workflows still need a deliberate authority/concurrency strategy and tests. In particular, a post-update handler running on every client must not independently apply the same extra mutation on every client.

## 8. Other reusable rules primitives

| Primitive | Operations | Evidence |
|---|---|---|
| Roll tables | `roll`, `draw`, `drawMany`, `normalize`, `resetResults`, chat output, creation from a folder | `client/documents/roll-table.mjs:49`, `:98`, `:159`, `:213`, `:233`, `:264`, `:542` |
| Decks, hands, piles | `deal`, `pass`, `draw`, `shuffle`, `recall` | `client/documents/cards.mjs:100`, `:170`, `:260`, `:278`, `:305` |
| Individual cards | `flip`, `pass`, `play`, `discard`, `recall`, `toMessage` | `client/documents/card.mjs:103`, `:122`, `:133`, `:144`, `:156`, `:175` |
| Rich document embedding | TypeDataModel `toEmbed`, `onEmbed` | `common/abstract/type-data.mjs:157`, `:170` |
| Compendium-targeted CRUD | Ordinary document methods with pack context | `common/abstract/document.mjs:594`, `:636` |

**Buildable examples (inference):** random encounters, treasure generation, card-driven initiative, card abilities, adventure journals, and packaged rules content.

## 9. What core leaves to the system

A scoped search of `client/documents` and `common/documents` found no generic character advancement/progression engine; the advancement matches referred to time or turns. The inspected Item class exposes ownership, effects, roll data, and lifecycle behavior, not a universal item-use or attack-resolution method. This is a bounded observation, not proof that no related helper exists anywhere else.

Character generation, level-up choices, feat prerequisites, spell slots, inventory containers, crafting recipes, rest rules, wounds, encumbrance rules, attack resolution, saving throws, damage/resistance rules, action economies, NPC automation, and rules-specific accounting are therefore **system implementations assembled from the above surfaces**. They are feasible in principle, but this report does not claim a complete implementation or runtime verification of any such game feature.

## Coverage and remaining checks

This pass inspected the installed shared data/document definitions, client Actor/Item/ActiveEffect/Combat/Combatant/ActorDelta classes, document preparation and update paths, dice configuration and Roll/Die interfaces, and table/card interfaces. It is a practical capability map, not an exhaustive member-by-member API reference. The full hook catalogue and UI/canvas/packaging maps are separate deliverables.

Not checked: actual world execution, multiplayer race behavior, server authorization internals, migration on real records, module compatibility, or performance. Version upgrades may change signatures and deprecated behavior; all source anchors refer specifically to the installed 14.369 files.
