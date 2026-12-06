# Foundry VTT 14.369 — UI and canvas extension map

Inspected 2026-11-09. Source root: `C:\Program Files\Foundry Virtual Tabletop\resources\app`. All source references below are relative to that root and include one-based line numbers. Findings describe the shipped source, not runtime tests. The source files are readable; no decompilation, installation changes, world changes, or user-data inspection was needed.

This is a broad map of extension mechanisms, not a claim to enumerate every possible program. A system's JavaScript can compose these primitives into additional interfaces and rules. A hook catalogue alone cannot capture that capability: many stronger extension points are configuration registries and subclass methods.

## API confidence and compatibility

- **Designed extension:** documented registration methods, exported configuration registries and public methods.
- **Subclass extension:** protected or abstract methods intended to be implemented or overridden. Preserve the superclass contract, permission checks and lifecycle.
- **Internal implementation:** `#private` members and methods marked internal/private. Their presence explains behavior; it does not make them safe extension points. Arbitrary prototype replacement is technically possible for some non-private methods but has a greater upgrade and module-conflict burden.
- **Deprecated/experimental:** explicitly flagged by this installed build; see the compatibility section.

## Windows, character sheets and forms

| Capability | Entry points and implementation evidence | Classification / practical use |
|---|---|---|
| Arbitrary system windows | `foundry.applications.api.ApplicationV2`; `client/applications/api/application.mjs:29`, `:60`, `:500`, `:991` | Designed extension. Build character builders, action selectors, encounter tools, crafting screens, dashboards, rules browsers, inventory managers or other browser interfaces. |
| Window behavior | `DEFAULT_OPTIONS` at `application.mjs:60`; actions `:85`, form `:89`, position `:94`; `setPosition :1101`, `minimize :1531`, `maximize :1564`, `bringToFront :1588` | Configure frame/window options, actions, submissions, position and lifecycle instead of copying the core window implementation. |
| Rendering and lifecycle | `_prepareContext :691`, `_renderHTML :818`, `_replaceHTML :830`, `_preFirstRender :1757`, `_onFirstRender :1768`, `_preRender :1780`, `_onRender :1791`, `_postRender :1802`, `_preClose :1815`, `_onClose :1825` | Subclass extension. Keep permission and submission handling in the proper class. Rendering an application does not itself authorize a document update. |
| Template parts and partial refresh | `HandlebarsApplicationMixin`; `client/applications/api/handlebars-application.mjs:34`, `PARTS :51`, `_preparePartContext :153`, `_syncPartState :274`, `_attachPartListeners :308` | Designed/subclass extension. Split a sheet into separately rendered parts, prepare per-part data and attach listeners while preserving part state. |
| Tabs | `ApplicationV2._prepareTabs :704`, `_getTabsConfig :725`, `changeTab :1612` | Subclass/public methods. Use the application's tab model. |
| Document-backed editable sheets | `DocumentSheetV2`; `client/applications/api/document-sheet.mjs:19`, `isVisible :94`, `isEditable :105`, `_canRender :234`, `_prepareSubmitData :477`, `_processFormData :498`, `_processSubmitData :516` | Designed/subclass extension. Supplies document access, editable-state checks, rendering and form submission structure. |
| Actor and item sheets | `ActorSheetV2` in `client/applications/sheets/actor-sheet.mjs:17`; `ItemSheetV2` in `client/applications/sheets/item-sheet.mjs:12` | Designed base classes. Actor drop extension points include `_onDropDocument :282`, `_onDropActiveEffect :308`, `_onDropActor :327`, `_onDropItem :341`, `_onDropFolder :363`, `_onSortItem :376`; item sheet has corresponding document/effect drop methods at `:151` and `:168`. |
| Multiple sheets by document subtype | `DocumentSheetConfig.registerSheet(documentClass, scope, sheetClass, options)` in `client/applications/apps/document-sheet-config.mjs:410`; `unregisterSheet :470` | Designed registration. Options include `label`, `types`, `themes`, `makeDefault`, `canBeDefault`, `canConfigure` (`:412`). Registrations before readiness are queued. Unknown document subtypes are rejected by the registration path (`:443`). User-selected defaults are respected (`:448`). |
| Dialogs and user prompts | `DialogV2.confirm`, `prompt`, `input`, `wait`, `query`; `client/applications/api/dialog.mjs:346`, `:369`, `:390`, `:405`, `:443` | Designed API. The query method supports asking another user through Foundry's query mechanism. Follow the corresponding permissions/recipient contract. |
| Child and separate windows | `ApplicationV2.attachWindow :1248`, `detachWindow :1266`, `renderChild :1288` | Public APIs in this build. Detached-window behavior still needs testing on the target browser/Electron environment. |
| Drag/drop and other controls | `foundry.applications.ux.DragDrop`, source `client/applications/ux/drag-drop.mjs:28`; `CONFIG.ux` in `client/config.mjs:2949` | DragDrop callbacks, ContextMenu, Autocomplete, Draggable, FilterMenu, FilePicker, TextEditor and TooltipManager are exposed helpers/override slots. A global replacement affects other packages too. |
| Files and assets | FilePicker `browse :372`, `createDirectory :400`, `upload :434`, `uploadPersistent :507` in `client/applications/apps/file-picker.mjs` | Public client APIs use Foundry's server requests and permissions; they are not unrestricted filesystem access. Choose persistent asset locations deliberately. |

## Chat, rolls, rich text and journal content

| Capability | Entry points / source evidence | Meaning |
|---|---|---|
| Custom chat cards and message types | `CONFIG.ChatMessage.documentClass`, `.template`, `.dataModels` at `client/config.mjs:224`, `:229`, `:232`; `ChatMessage.renderHTML` at `client/documents/chat-message.mjs:402` | A system can supply rich result cards, attack/save/damage summaries, action buttons and additional message data. Handle listeners and authorization in system code. |
| Render-time chat modification | `renderChatMessageHTML` calls at `client/documents/chat-message.mjs:407` and `:449` | The hook receives actual HTML. Prefer it over the legacy jQuery-oriented `renderChatMessage` compatibility branch (`:452`). |
| Chat commands | `ChatLog.CHAT_COMMANDS` consumed in `client/applications/sidebar/tabs/chat.mjs:815`; `parse :808`; `processMessage :863` | This build supports command descriptors with regex, callback `fn`, `isMultiline`, and `isRoll`. The callback is awaited (`:887`) and can return false to suppress message creation (`:888`). This is more precise than intercepting all chat. |
| Intercept message entry | `Hooks.call("chatMessage", this, message, chatData)` at `chat.mjs:872` | A synchronous false cancels that chat entry. This is separate from document creation hooks and from the awaited command callback. |
| Speaker, visibility and modes | `ChatMessage.isContentVisible :70`, `visible :101`, `applyMode :165`, `getSpeaker :231`, `getWhisperRecipients :373` | Use these APIs for private rolls, GM/user recipients and speaker attribution. Hiding DOM elements is not equivalent to controlling message visibility or access. |
| Roll presentation | `Roll.CHAT_TEMPLATE :123`, `TOOLTIP_TEMPLATE :129`, `getTooltip :872`, `render :887`, `toMessage :927` in `client/dice/roll.mjs` | Custom roll subclasses can control the roll card and tooltip while retaining the core roll and message pipeline. Dice mechanics themselves are covered in the data/rules report. |
| Formula-driven rich text | `TextEditor.enrichHTML` at `client/applications/ux/text-editor.mjs:123`; content links `:202`, embeds `:217`, hyperlinks `:232`, inline rolls `:247` | Build rules text with clickable document links, roll links and embeds. Supply the correct roll data and relative document context. |
| Custom inline syntax | `CONFIG.TextEditor.enrichers` in `client/config.mjs:2832`; descriptor contract at `:2795`; execution in `client/applications/ux/text-editor.mjs:264` | Register global regular-expression patterns and async callbacks returning an HTMLElement or null. Optional `id`, `onRender`, and `replaceParent` are available. Useful for condition links, checks, actions, damage syntax or rule references. |
| Rich-text editor customization | `CONFIG.TextEditor.engines :2825`, `.inserts :2835`; `ProseMirrorEditor.create` in `client/applications/ux/prosemirror-editor.mjs:203`, `buildDefaultPlugins :293` | Custom editor engines, insert menus and editor plugins are available. `create` accepts plugins and collaboration options; this does not imply arbitrary documents can be collaboratively edited without a valid document/field context. |
| Journal page interfaces | Journal page sheet registrations in `client/applications/sheets/_module.mjs:152` through `:192` | Core demonstrates separate image, video, PDF, ProseMirror, Markdown and HTML sheets. The same sheet-registration mechanism supports system-specific journal interfaces for registered subtypes. |
| Document embeds | `CONFIG.Actor.embedHandlers :154`, `CONFIG.Item.embedHandlers :480`, `CONFIG.JournalEntry.embedHandlers :502` | Configuration exposes per-document embed handlers alongside the general text enrichment pipeline. |

## Canvas, tokens, targeting and movement

### Scene composition and interaction

`CONFIG.Canvas.groups` (`client/config.mjs:669`) and `.layers` (`:705`) describe the scene graph and layer classes. `Canvas` consumes these registries in `client/canvas/board.mjs:560` and `:890`; these are real construction inputs, not unused configuration. Existing layers cover weather, grid, regions, drawings, tiles, walls, tokens, sounds, lighting, notes and controls.

A system can register or substitute a canvas layer, build overlays, introduce tools, display range/area previews, or customize existing placeables. For interactive layers, subclass `InteractionLayer` and implement `prepareSceneControls()` (`client/canvas/layers/base/interaction-layer.mjs:150`). The control assembly calls each layer and then `getSceneControlButtons` (`client/applications/ui/scene-controls.mjs:384` and `:392`). In this version controls are a **record keyed by control name**, and each control has a tools record (`:400`); older array-based examples should not be copied without adapting them.

`CONFIG.Token` exposes document, object, prototype-sheet, HUD and ruler classes (`client/config.mjs:2344`). Equivalent configuration exists for Tile (`:2331`), Region (`:2271`), Wall (`:2513`) and other placeables. These support specialized token displays, HUD interactions and overlays. Replacing a shared core class can conflict with modules that replace the same class.

### Token presentation and interaction

The Token class offers light/vision initialization (`client/canvas/placeables/token.mjs:822`, `:893`), bars (`drawBars :1733`, `_drawBar :1753`, `_getBarColors :1626`), effects (`drawEffects :1850`), dynamic ring colors/effects (`getRingColors :2053`, `getRingEffects :2064`), animation (`animate :2099`) and targeting (`setTarget :3845`). Core token bar colors are configurable at `client/config.mjs:2461`. Token ring configuration is an object at `:2469`; the `CONFIG.Token.ring` property itself is deliberately non-writable/non-configurable (`:3026`). Configure its supported properties rather than replacing that property.

### Rules-aware movement

This build has substantially more movement infrastructure than older Foundry generations:

- `CONFIG.Token.movement.TerrainData`, `costAggregator`, `defaultSpeed`, `defaultAction`, and `actions` (`client/config.mjs:2354`). Action descriptors include displayed names/icons and behavioral options such as teleport, measurement, wall interaction, visualization, speed and cost multipliers; inspect the whole descriptor contract before adding a new action. Core examples appear through `:2452`.
- `TokenDocument.move(waypoints, options)` (`client/documents/token.mjs:707`), movement history reversal (`:722`), stop (`:762`), pause (`:855`), start (`:950`) and resume (`:970`), plus `measureMovementPath :1094` and `getCompleteMovementPath :1353`.
- Token movement planning (`client/canvas/placeables/token.mjs:1080`), collision queries (`:2763`), measurement (`:2899`), movement-cost override (`_getMovementCostFunction :2917`), constraint (`:2941`), pathfinding (`:3399`) and terrain path generation (`:3444`). A system can implement difficult terrain, unusual movement modes, movement budgets and preview/commit workflows using these APIs; rule-specific costs and restrictions still need system logic.
- Protected movement lifecycle methods on TokenDocument include `_preUpdateMovement :2677`, `_onUpdateMovement :2688`, `_onMovementStopped :2696`, `_onMovementPaused :2706`, `_onMovementPlanned :2716`, `_onMovementRecorded :2724`.
- Custom terrain model contract: `BaseTerrainData.resolveTerrainEffects`, `getMovementCostFunction`, `equals` in `client/data/terrain-data.mjs:28`, `:50`, `:62`. Core terrain multiplies difficulty contributions (`:86`) and returns distance multiplied by terrain difficulty (`:98`). Terrain effects and non-terrain movement costs have separate extension paths (`:35`).
- Customize ruler output through `CONFIG.Token.rulerClass` and TokenRuler `_preparePath`, `_getWaypointLabelContext`, `_getWaypointStyle`, `_getSegmentStyle`, `_getGridHighlightStyle` in `client/canvas/placeables/tokens/ruler.mjs:326`, `:484`, `:691`, `:710`, `:767`. The generic measurement ruler is independently configured by `CONFIG.Canvas.rulerClass` (`client/config.mjs:779`).

These are source-established affordances, not proof that a proposed custom movement implementation handles every multiplayer, elevation, wall or grid case.

## Regions, areas of effect and environmental automation

`CONFIG.RegionBehavior.dataModels` (`client/config.mjs:2283`) is the behavior-type registry. Built-in types demonstrate changing darkness, applying Active Effects, changing levels, defining surfaces, scrolling text, executing macros/scripts, modifying movement cost, pausing, suppressing weather, teleporting tokens and toggling behaviors (`:2287`–`:2298`).

Extend `foundry.data.regionBehaviors.RegionBehaviorType` (`client/data/region-behaviors/base.mjs:19`). It provides a `static events` map (`:63`), an event set (`:71`), protected async `_handleRegionEvent(event)` (`:111`) and protected `_getTerrainEffects(token, segment, options)` (`:129`). An event handler can therefore implement hazards, zone effects, entrances/exits, turn-triggered damage, terrain restrictions and rule-specific environmental behavior. Exactly-once authority and permissions must be designed into effects that modify documents; receiving an event does not automatically make every client the authoritative writer.

The event names are a **separate Region event mechanism**, not simply `Hooks.on` names. `CONST.REGION_EVENTS` is defined at `common/constants.mjs:2009`. It includes token enter/exit (`:2074`, `:2089`), movement in/out/within (`:2098`–`:2116`), animation in/out (`:2125`, `:2134`), turn start/end (`:2141`, `:2148`) and round start/end (`:2155`, `:2162`). Behavior activation/view events are also in that constants block. Region dispatch lives at `client/documents/region.mjs:2512` and `:2553`.

**Version 14 compatibility:** MeasuredTemplate functionality has merged into Region. `client/canvas/placeables/template.mjs:18` explicitly says so, and `client/documents/measured-template.mjs:140` provides the same warning. Legacy creation/update methods translate to Region operations (`:247`, `:266`). Circle, cone, rectangle and line shape APIs replace the old static shape helpers (`client/canvas/placeables/template.mjs:329`, `:351`, `:396`, `:422`). New area-of-effect work should inspect Region and its shape data rather than assume the old MeasuredTemplate architecture is current.

## Vision, lighting, shaders, weather and visual effects

| Surface | Source evidence | System capability |
|---|---|---|
| Vision modes | `CONFIG.Canvas.visionModes`, `client/config.mjs:1145`; `VisionMode`, `client/canvas/perception/vision-mode.mjs:10` | Define token POV modes with canvas shaders/uniforms, per-lighting-channel visibility/postprocessing, light-level mappings and multipliers, vision shaders and default saturation/contrast/brightness. The schema is at `vision-mode.mjs:22`; activation/deactivation subclass callbacks at `:123`, `:130`. |
| Detection modes | `CONFIG.Canvas.detectionModes`, `client/config.mjs:1293`; `DetectionMode.testVisibility`, `client/canvas/perception/detection-mode.mjs:89` | Supply senses with custom visibility logic and detection filters. Protected methods include point tests (`:143`) and LOS (`:161`). Core uses status effects such as blindness/invisibility/burrowing (`:115`–`:126`), so preserve required status semantics in replacements. |
| Light/darkness/vision/sound source classes | `client/config.mjs:664`–`:668` | Replace corresponding source implementations through configuration. This is an advanced shared rendering change, with more compatibility risk than registering a new mode. |
| Geometry and fog | Polygon backends by sight/light/darkness/sound/move at `client/config.mjs:769`; fog manager at `:765`; masking/visibility filters at `:777` | Custom perception geometry or fog behavior is possible through those extension slots. Performance and rendering correctness need real scene testing. |
| Light animations and grid styling | `CONFIG.Canvas.lightAnimations :830`; `.gridStyles :784` in `client/config.mjs` | Register light animation definitions/shaders and grid appearance. |
| Weather | `CONFIG.weatherEffects`, `client/config.mjs:1437`; descriptors include shader classes (`:1465` onward) | Weather effect definitions can use configured effect/shader classes. |
| Scene transitions and managed scenes | `CONFIG.Canvas.sceneTransitions :985`; `.managedScenes :1083`; consumption at `client/canvas/board.mjs:1275`, `:1399` | Transition definitions can select filter classes/types/durations. Individual scenes can be managed by a SceneManager class or instance. |
| Pings | `CONFIG.Canvas.pings`, `client/config.mjs:1085` | Configure ping styles/classes alongside ordinary interface interaction. |
| VFX framework | `CONFIG.Canvas.vfx`, `client/config.mjs:1352` | Named components, animations and paths feed VFXEffect. **Explicitly experimental, non-stable and disabled by default** (`:1360`–`:1366`). Treat as opt-in development infrastructure, not a stable v14 guarantee. |

## Audio and the surrounding interface

`AudioHelper.create` / instance `play` / `preload` (`client/audio/helper.mjs:189`, `:246`, `:275`) provide sound loading/playback. Static `AudioHelper.play(data, socketOptions)` (`:413`) accepts audio channel, volume, loop and playback options; websocket options can broadcast to all other clients or selected user IDs (`:395`–`:405`). `awaitFirstGesture :259` reflects browser audio activation requirements. Sound playback still needs device/browser testing. Core also provides analyzer APIs (`enableAnalyzer :693`, `getBandLevel :751`) for audio-reactive features, and sound-effect configuration is at `client/config.mjs:2740`.

`CONFIG.ui` (`client/config.mjs:2921`) explicitly configures core application classes for menu, sidebar, pause, navigation, notifications, directories, chat, combat, controls, hotbar, players, settings and camera views. A system can supply a custom combat tracker or specialized sidebar interface. Choose a subclass or focused hook when that meets the feature; replacing the whole shared application is a broader compatibility commitment.

Keyboard actions register through `game.keybindings.register(namespace, action, data)` (`client/helpers/interaction/client-keybindings.mjs:155`), with a shipped usage example at `:133`. This supports user-configurable system shortcuts instead of hardwired global key listeners.

## Practical implementation map

| Desired system feature | Main mechanisms to compose |
|---|---|
| Character builder, spell picker, crafting, progression UI | ApplicationV2 + Handlebars parts + DialogV2 + Actor/Item document APIs and models |
| Action cards, roll prompts, attack/damage buttons | Custom Roll presentation + ChatMessage data/rendering + event handlers + document permissions |
| Rule-reference markup and inline checks | TextEditor enrichers + inline rolls + document embeds + journal sheets |
| Range previews, targeting, threatened areas, spell templates | Token targeting/movement measurement + custom layer/overlays + Region shapes |
| Difficult terrain, flight/swimming, action movement budgets | Token movement action descriptors + TerrainData + movement-cost overrides + TokenRuler context/styles |
| Zones, auras, hazards and timed effects | Regions + RegionBehaviorType events + Active Effect/document logic; choose authority for mutations |
| Alternate senses, unusual lighting, stealth visualization | VisionMode + DetectionMode + status effects; shader/source overrides only as needed |
| System-specific combat tracker and token HUD | CONFIG.ui.combat + CONFIG.Token.hudClass + existing application/sheet interfaces |
| Cinematic events and feedback | AudioHelper + token/canvas animation + weather/transition configuration; VFX only with explicit acceptance of experimental status |

## Coverage and remaining checks

Observed: registration/override slots, class contracts, core call sites, relevant hook call sites and v14 compatibility warnings in the shipped client/common source. The report gives actual source locations for each capability group.

Not performed: executing Foundry, registering a prototype system, browser/Electron visual checks, multiplayer verification, performance measurements, audio-device tests or exhaustive inspection of every renderer/shader/helper. No claims are made about a particular module combination working. Server-side authorization and persistence are outside this UI/canvas subreport.

Risk: a declaration in this build proves that the extension point exists here, not that it is stable across generations. Protected contracts require careful subclassing; private/internal implementation details should not be treated as APIs. V14's VFX is explicitly unstable and the legacy MeasuredTemplate path is deprecated.
