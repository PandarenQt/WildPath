# Foundry 14.369 hook catalogue

Generated from installed core JavaScript using an AST parser. Exact scope and hashes: `source-manifest.json`. Machine-readable arguments and dispatch sites: `hook-catalog.json`. These are static observations, not runtime tests.

## Documented core hook contracts

Generic names are templates; consult the dynamic-family guide. Deprecated entries are retained for compatibility research.

| Hook | Category | Parameters | Deprecated | Source line |
|---|---|---|---|---|
| init | Game |  |  | client/hooks.mjs:105 |
| i18nInit | Game |  |  | client/hooks.mjs:115 |
| setup | Game |  |  | client/hooks.mjs:127 |
| ready | Game |  |  | client/hooks.mjs:136 |
| streamReady | Game |  |  | client/hooks.mjs:145 |
| error | Game | location, error, data |  | client/hooks.mjs:157 |
| pauseGame | Game | paused, options |  | client/hooks.mjs:172 |
| updateWorldTime | Game | worldTime, dt, options, userId |  | client/hooks.mjs:185 |
| canvasConfig | Canvas | config |  | client/hooks.mjs:197 |
| canvasInit | Canvas | canvas |  | client/hooks.mjs:207 |
| canvasPan | Canvas | canvas, position |  | client/hooks.mjs:218 |
| canvasReady | Canvas | canvas |  | client/hooks.mjs:228 |
| canvasTearDown | Canvas | canvas, options |  | client/hooks.mjs:239 |
| canvasDraw | Canvas | canvas |  | client/hooks.mjs:249 |
| dropCanvasData | Canvas | canvas, data, event |  | client/hooks.mjs:263 |
| highlightObjects | Canvas | active |  | client/hooks.mjs:274 |
| initializeEdges | Canvas | scene |  | client/hooks.mjs:284 |
| preRenderApplication | ApplicationV2 | application, context, options |  | client/hooks.mjs:300 |
| renderApplicationV2 | ApplicationV2 | application, element, context, options |  | client/hooks.mjs:317 |
| renderApplicationV1 | ApplicationV1 | application, html, data |  | client/hooks.mjs:331 |
| getHeaderControlsApplicationV2 | ApplicationV2 | application, controls |  | client/hooks.mjs:345 |
| getApplicationV1HeaderButtons | ApplicationV1 | application, buttons |  | client/hooks.mjs:359 |
| closeApplicationV2 | ApplicationV2 | application |  | client/hooks.mjs:371 |
| closeApplicationV1 | ApplicationV1 | application, html |  | client/hooks.mjs:384 |
| getSceneControlButtons | SceneControls | controls |  | client/hooks.mjs:410 |
| hotbarDrop | Hotbar | hotbar, data, slot |  | client/hooks.mjs:424 |
| getDocumentContextOptions | ApplicationV2 | application, menuItems |  | client/hooks.mjs:436 |
| getPlaceableContextOptions | ApplicationV2 | application, menuItems |  | client/hooks.mjs:449 |
| collapseSidebar | Sidebar | sidebar, collapsed |  | client/hooks.mjs:460 |
| changeSidebarTab | Sidebar | app |  | client/hooks.mjs:470 |
| collapseSceneNavigation | SceneNavigation | app, collapsed |  | client/hooks.mjs:481 |
| openDetachedWindow | ApplicationV2 | id, win |  | client/hooks.mjs:492 |
| closeDetachedWindow | ApplicationV2 | id, win |  | client/hooks.mjs:503 |
| drawGroup | CanvasGroup | group, options |  | client/hooks.mjs:517 |
| tearDownGroup | CanvasGroup | group, options |  | client/hooks.mjs:529 |
| drawLayer | CanvasLayer | layer, options |  | client/hooks.mjs:543 |
| tearDownLayer | CanvasLayer | layer, options |  | client/hooks.mjs:555 |
| pastePlaceableObject | CanvasLayer | objects, data, options |  | client/hooks.mjs:570 |
| applyActiveEffect | ActiveEffect | actor, change, current, delta, changes |  | client/hooks.mjs:586 |
| updateCompendium | CompendiumCollection | pack, documents, options, userId |  | client/hooks.mjs:602 |
| preCreateDocument | Document | document, data, options, userId |  | client/hooks.mjs:623 |
| preUpdateDocument | Document | document, changed, options, userId |  | client/hooks.mjs:642 |
| preDeleteDocument | Document | document, options, userId |  | client/hooks.mjs:660 |
| createDocument | Document | document, options, userId |  | client/hooks.mjs:674 |
| updateDocument | Document | document, changed, options, userId |  | client/hooks.mjs:689 |
| deleteDocument | Document | document, options, userId |  | client/hooks.mjs:703 |
| preMoveToken | TokenDocument | document, movement, operation |  | client/hooks.mjs:722 |
| moveToken | TokenDocument | document, movement, operation, user |  | client/hooks.mjs:736 |
| stopToken | TokenDocument | document |  | client/hooks.mjs:746 |
| pauseToken | TokenDocument | document |  | client/hooks.mjs:756 |
| planToken | TokenDocument | document |  | client/hooks.mjs:766 |
| recordToken | TokenDocument | document |  | client/hooks.mjs:776 |
| drawObject | PlaceableObject | object |  | client/hooks.mjs:789 |
| refreshObject | PlaceableObject | object |  | client/hooks.mjs:800 |
| destroyObject | PlaceableObject | object |  | client/hooks.mjs:811 |
| controlObject | PlaceableObject | object, controlled |  | client/hooks.mjs:824 |
| hoverObject | PlaceableObject | object, hovered |  | client/hooks.mjs:837 |
| applyTokenStatusEffect | Token | token, statusId, active |  | client/hooks.mjs:851 |
| chatBubbleHTML | ChatBubbles | token, html, message, options |  | client/hooks.mjs:865 |
| modifyTokenAttribute | Actor | {attribute, value, isDelta, isBar}, updates, actor |  | client/hooks.mjs:881 |
| targetToken | Token | user, token, targeted |  | client/hooks.mjs:893 |
| activateNote | Note | note, options |  | client/hooks.mjs:910 |
| initializeRenderedEffectSourceShaders | RenderedEffectSource | source |  | client/hooks.mjs:922 |
| dealCards | Cards | origin, destinations, {action, toCreate, fromUpdate, fromDelete} |  | client/hooks.mjs:941 |
| passCards | Cards | origin, destination, {action, toCreate, toUpdate, fromUpdate, fromDelete} |  | client/hooks.mjs:958 |
| returnCards | Cards | origin, returned, {toUpdate, fromDelete} |  | client/hooks.mjs:974 |
| applyCompendiumArt | Document | documentClass, source, pack, art |  | client/hooks.mjs:989 |
| dropActorSheetData | ActorSheet | actor, sheet, data |  | client/hooks.mjs:1003 |
| activateLayer | InteractionLayer | layer |  | client/hooks.mjs:1016 |
| activateCanvasLayer | InteractionLayer | layer |  | client/hooks.mjs:1026 |
| deactivateLayer | InteractionLayer | layer |  | client/hooks.mjs:1037 |
| configureCanvasEnvironment | EnvironmentCanvasGroup | config |  | client/hooks.mjs:1052 |
| initializeCanvasEnvironment | EnvironmentCanvasGroup |  |  | client/hooks.mjs:1062 |
| initializeVisionMode | CanvasVisibility | visibility |  | client/hooks.mjs:1074 |
| initializeVisionSources | CanvasVisibility | sources |  | client/hooks.mjs:1084 |
| lightingRefresh | EffectsCanvasGroup | group |  | client/hooks.mjs:1094 |
| soundsRefresh | SoundsLayer | layer, listeners |  | client/hooks.mjs:1106 |
| visibilityRefresh | CanvasVisibility | visibility |  | client/hooks.mjs:1116 |
| initializeLightSources | EffectsCanvasGroup | group |  | client/hooks.mjs:1127 |
| initializeSoundSources | SoundsLayer | layer |  | client/hooks.mjs:1138 |
| initializePriorityLightSources | EffectsCanvasGroup | group |  | client/hooks.mjs:1149 |
| sightRefresh | CanvasVisibility | visibility |  | client/hooks.mjs:1159 |
| initializeWeatherEffects | WeatherEffects | weatherEffect, weatherEffectsConfig |  | client/hooks.mjs:1172 |
| preImportAdventure | AdventureImporter | adventure, formData, toCreate, toUpdate |  | client/hooks.mjs:1189 |
| importAdventure | AdventureImporter | adventure, formData, created, updated |  | client/hooks.mjs:1200 |
| userConnected | Users | user, connected |  | client/hooks.mjs:1213 |
| combatTurnChange | Combat | combat, prior, current |  | client/hooks.mjs:1228 |
| combatStart | Combat | combat, updateData |  | client/hooks.mjs:1242 |
| combatTurn | Combat | combat, updateData, updateOptions |  | client/hooks.mjs:1259 |
| combatRound | Combat | combat, updateData, updateOptions |  | client/hooks.mjs:1276 |
| initializeCombatConfiguration | Combat | config |  | client/hooks.mjs:1286 |
| getProseMirrorMenuDropDowns | ProseMirrorMenu | menu, config |  | client/hooks.mjs:1301 |
| getProseMirrorMenuItems | ProseMirrorMenu | menu, config |  | client/hooks.mjs:1314 |
| createProseMirrorEditor | ProseMirrorEditor | uuid, plugins, options |  | client/hooks.mjs:1330 |
| hotReload | Game | data |  | client/hooks.mjs:1344 |
| chatInput | ChatLog | event, options |  | client/hooks.mjs:1363 |
| renderChatInput | ChatLog | app, elements, context, options |  | client/hooks.mjs:1382 |
| chatMessage | ChatLog | chatLog, message, {user, speaker} |  | client/hooks.mjs:1397 |
| renderChatMessageHTML | ChatMessage | message, html, context |  | client/hooks.mjs:1411 |
| globalVolumeChanged | AudioHelper | volume |  | client/hooks.mjs:1425 |
| rtcSettingsChanged | AVSettings | settings, changed |  | client/hooks.mjs:1436 |
| clientSettingChanged | ClientSettings | key, value, options |  | client/hooks.mjs:1448 |
| dropRollTableSheetData | RollTableSheet | table, sheet, data |  | client/hooks.mjs:1462 |
| initializeDynamicTokenRingConfig | TokenRingConfig | ringConfig |  | client/hooks.mjs:1474 |
| activateEditorLegacy | TextEditor | editor, options, initialContent | yes | client/hooks.mjs:1490 |

## Direct dispatch sites in client/shared sources

`call` stops later listeners when a callback returns false. Whether it cancels the underlying operation depends on the caller; inspect the source. `callAll` ignores return values. Arguments are source expressions and their meaning depends on local context.

| Event or expression | Dispatcher | Callback arguments | Source |
|---|---|---|---|
| hookName.replace("{}", cls.name) | callAll | this, ...hookArgs | client/applications/api/application.mjs:1730 |
| openDetachedWindow | callAll | id, win | client/applications/detached/window-manager.mjs:104 |
| closeDetachedWindow | callAll | win.id, win | client/applications/detached/window-manager.mjs:253 |
| dropActorSheetData | call | actor, this, data | client/applications/sheets/actor-sheet.mjs:260 |
| dropItemSheetData | call | this.document, this, data | client/applications/sheets/item-sheet.mjs:129 |
| dropRollTableSheetData | call | this.document, this, data | client/applications/sheets/roll-table-sheet.mjs:402 |
| changeSidebarTab | callAll | ui[tab] | client/applications/sidebar/sidebar.mjs:254 |
| collapseSidebar | callAll | this, !expanded | client/applications/sidebar/sidebar.mjs:293 |
| chatMessage | call | this, message, chatData | client/applications/sidebar/tabs/chat.mjs:872 |
| renderChatInput | callAll | this, {       "#chat-message": inputElement,       "#chat-controls": chatControls,       "#chat-notifications": notifications,       "#message-modes": modeButtons,       "#roll-privacy": modeButtons /** @deprecated since v14 */     }, {previousParent}, options | client/applications/sidebar/tabs/chat.mjs:1515 |
| hotbarDrop | call | this, data, dropSlot | client/applications/ui/hotbar.mjs:496 |
| getSceneControlButtons | callAll | controls | client/applications/ui/scene-controls.mjs:392 |
| collapseSceneNavigation | callAll | this, !expanded | client/applications/ui/scene-navigation.mjs:339 |
| createProseMirrorEditor | callAll | uuid, plugins, options | client/applications/ux/prosemirror-editor.mjs:222 |
| formatHook(cls.name) | callAll | this, ...hookArgs | client/appv1/api/application-v1.mjs:497 |
| activateEditorLegacy | callAll | editor, options, initialContent | client/appv1/api/form-application-v1.mjs:348 |
| dropActorSheetData | call | actor, this, data | client/appv1/sheets/actor-sheet.mjs:192 |
| preImportAdventure | call | this.adventure, formData, toCreate, toUpdate | client/appv1/sheets/adventure-importer.mjs:129 |
| importAdventure | callAll | this.adventure, formData, created, updated | client/appv1/sheets/adventure-importer.mjs:153 |
| globalPlaylistVolumeChanged | callAll | volume | client/audio/helper.mjs:335 |
| globalAmbientVolumeChanged | callAll | volume | client/audio/helper.mjs:355 |
| globalInterfaceVolumeChanged | callAll | volume | client/audio/helper.mjs:370 |
| rtcSettingsChanged | callAll | this, changed | client/av/settings.mjs:291 |
| chatBubbleHTML | call | token, html, message, options | client/canvas/animation/chat-bubbles.mjs:107 |
| chatBubble | call | token, $(html), message, options | client/canvas/animation/chat-bubbles.mjs:115 |
| canvasConfig | callAll | config | client/canvas/board.mjs:759 |
| canvasInit | callAll | this | client/canvas/board.mjs:1168 |
| canvasDraw | callAll | this | client/canvas/board.mjs:1211 |
| canvasReady | call | this | client/canvas/board.mjs:1241 |
| canvasTearDown | callAll | this, options | client/canvas/board.mjs:1344 |
| canvasPan | callAll | this, constrained | client/canvas/board.mjs:1772 |
| highlightObjects | callAll | active | client/canvas/board.mjs:1853 |
| dropCanvasData | call | this, data, event | client/canvas/board.mjs:2487 |
| `draw${this.hookName}` | callAll | this, options | client/canvas/groups/canvas-group-mixin.mjs:118 |
| `tearDown${this.hookName}` | callAll | this, options | client/canvas/groups/canvas-group-mixin.mjs:153 |
| drawEffectsCanvasGroup | callAll | this | client/canvas/groups/effects.mjs:154 |
| initializeLightSources | callAll | this | client/canvas/groups/effects.mjs:172 |
| initializePriorityLightSources | callAll | this | client/canvas/groups/effects.mjs:205 |
| lightingRefresh | callAll | this | client/canvas/groups/effects.mjs:274 |
| configureCanvasEnvironment | call | config | client/canvas/groups/environment.mjs:144 |
| initializeCanvasEnvironment | callAll |  | client/canvas/groups/environment.mjs:201 |
| initializeVisionSources | callAll | canvas.effects.visionSources | client/canvas/groups/visibility.mjs:192 |
| initializeVisionMode | callAll | this | client/canvas/groups/visibility.mjs:205 |
| visibilityRefresh | callAll | this | client/canvas/groups/visibility.mjs:635 |
| sightRefresh | callAll | this | client/canvas/groups/visibility.mjs:828 |
| `draw${this.hookName}` | callAll | this, options | client/canvas/layers/base/canvas-layer.mjs:118 |
| `tearDown${this.hookName}` | callAll | this, options | client/canvas/layers/base/canvas-layer.mjs:148 |
| `activate${this.hookName}` | callAll | this | client/canvas/layers/base/interaction-layer.mjs:109 |
| activateCanvasLayer | callAll | this | client/canvas/layers/base/interaction-layer.mjs:110 |
| `deactivate${this.hookName}` | callAll | this | client/canvas/layers/base/interaction-layer.mjs:134 |
| `paste${this.constructor.documentName}` | call | objects, data, {cut} | client/canvas/layers/base/placeables-layer.mjs:901 |
| initializeWeatherEffects | callAll | this, weatherEffectsConfig | client/canvas/layers/effects/weather-effects.mjs:239 |
| initializeSoundSources | callAll | this | client/canvas/layers/sounds.mjs:109 |
| soundsRefresh | callAll | this, listeners | client/canvas/layers/sounds.mjs:131 |
| activateNote | call | this, options | client/canvas/placeables/note.mjs:333 |
| `refresh${this.document.documentName}` | callAll | this, flags | client/canvas/placeables/placeable-object.mjs:440 |
| `destroy${this.document.documentName}` | callAll | this | client/canvas/placeables/placeable-object.mjs:510 |
| `draw${this.document.documentName}` | callAll | this | client/canvas/placeables/placeable-object.mjs:546 |
| `control${this.constructor.embeddedName}` | callAll | this, this.#controlled | client/canvas/placeables/placeable-object.mjs:729 |
| `control${this.constructor.embeddedName}` | callAll | this, this.#controlled | client/canvas/placeables/placeable-object.mjs:769 |
| `hover${this.constructor.embeddedName}` | callAll | this, this.hover | client/canvas/placeables/placeable-object.mjs:1176 |
| `hover${this.constructor.embeddedName}` | callAll | this, this.hover | client/canvas/placeables/placeable-object.mjs:1199 |
| applyTokenStatusEffect | callAll | this, statusId, active | client/canvas/placeables/token.mjs:4543 |
| initializeDynamicTokenRingConfig | callAll | CONFIG.Token.ring | client/canvas/placeables/tokens/ring-config.mjs:151 |
| targetToken | callAll | this.user, token, targeted | client/canvas/placeables/tokens/targets.mjs:65 |
| `initialize${this.constructor.name}Shaders` | callAll | this | client/canvas/sources/rendered-effect-source.mjs:275 |
| `preCreate${type}` | call | doc, createData, options, user.id | client/data/client-backend.mjs:104 |
| `create${type}` | callAll | doc, options, userId | client/data/client-backend.mjs:164 |
| `preUpdate${type}` | call | doc, changes, options, user.id | client/data/client-backend.mjs:239 |
| `update${type}` | callAll | doc, change, options, userId | client/data/client-backend.mjs:337 |
| `preDelete${type}` | call | doc, options, user.id | client/data/client-backend.mjs:405 |
| `delete${type}` | callAll | doc, options, userId | client/data/client-backend.mjs:466 |
| initializeCombatConfiguration | callAll | CONFIG.Combat.settings | client/data/combat-config.mjs:91 |
| applyActiveEffect | call | targetDoc, change, current, delta, changes | client/documents/active-effect.mjs:903 |
| preUpdateActor | call | this.syntheticActor, data, actorOptions, user.id | client/documents/actor-delta.mjs:208 |
| updateActor | callAll | this.syntheticActor, changed, actorOptions, userId | client/documents/actor-delta.mjs:224 |
| modifyTokenAttribute | call | {attribute, value, isDelta, isBar}, updates, this | client/documents/actor.mjs:421 |
| preImportAdventure | call | this, options, importData.toCreate, importData.toUpdate | client/documents/adventure.mjs:69 |
| importAdventure | callAll | this, options, result.created, result.updated | client/documents/adventure.mjs:97 |
| dealCards | call | this, to, {       action: action,       toCreate: toCreate,       fromUpdate: toUpdate,       fromDelete: toDelete     } | client/documents/cards.mjs:126 |
| passCards | call | this, to, {action, toCreate, toUpdate, fromUpdate, fromDelete} | client/documents/cards.mjs:218 |
| returnCards | call | this, fromDelete.map(id => this.cards.get(id)), {toUpdate, fromDelete} | client/documents/cards.mjs:377 |
| renderChatMessageHTML | callAll | this, html | client/documents/chat-message.mjs:407 |
| renderChatMessageHTML | callAll | this, html, messageData | client/documents/chat-message.mjs:449 |
| renderChatMessage | callAll | this, $(html), messageData | client/documents/chat-message.mjs:456 |
| updateCompendium | callAll | this, documents, operation, user.id | client/documents/collections/compendium-collection.mjs:989 |
| userConnected | callAll | user, active | client/documents/collections/users.mjs:137 |
| combatStart | callAll | this, updateData | client/documents/combat.mjs:214 |
| combatRound | callAll | this, updateData, updateOptions | client/documents/combat.mjs:241 |
| combatRound | callAll | this, updateData, updateOptions | client/documents/combat.mjs:261 |
| combatTurn | callAll | this, updateData, updateOptions | client/documents/combat.mjs:297 |
| combatTurn | callAll | this, updateData, updateOptions | client/documents/combat.mjs:317 |
| combatTurnChange | callAll | this, previous, current | client/documents/combat.mjs:919 |
| initializeEdges | callAll | this | client/documents/scene.mjs:967 |
| stopToken | callAll | this | client/documents/token.mjs:793 |
| pauseToken | callAll | this | client/documents/token.mjs:874 |
| preMoveToken | call | this, move, options | client/documents/token.mjs:1991 |
| recordToken | callAll | this | client/documents/token.mjs:2189 |
| planToken | callAll | document | client/documents/token.mjs:2881 |
| moveToken | callAll | document, movement, operation, user | client/documents/token.mjs:2887 |
| stopToken | callAll | document | client/documents/token.mjs:2890 |
| init | callAll |  | client/game.mjs:652 |
| setup | callAll |  | client/game.mjs:739 |
| ready | callAll |  | client/game.mjs:778 |
| pauseGame | callAll | this.data.paused, options | client/game.mjs:1784 |
| hotReload | call | data | client/game.mjs:2021 |
| streamReady | callAll |  | client/game.mjs:2438 |
| clientSettingChanged | callAll | doc.key, doc.value, options | client/helpers/client-settings.mjs:328 |
| error | callAll | location, error, data | client/helpers/hooks.mjs:187 |
| i18nInit | callAll |  | client/helpers/localization.mjs:104 |
| applyCompendiumArt | callAll | documentClass, source, pack, art | client/helpers/media/compendium-art.mjs:65 |
| updateWorldTime | callAll | worldTime, dt, options, userId | client/helpers/time.mjs:218 |
| applyActiveEffect | call | model, change, value, delta, {} | common/data/fields.mjs:871 |
| chatInput | call | event, inputOptions | common/prosemirror/chat/chat-input-plugin.mjs:94 |
| getProseMirrorMenuDropDowns | callAll | this, menus | common/prosemirror/menu.mjs:556 |
| getProseMirrorMenuItems | callAll | this, items | common/prosemirror/menu.mjs:676 |

## Wrapper invocation sites

Wrappers expand class names, event names, or inherited hooks. JSON retains full arguments.

| Wrapper | Arguments | Source |
|---|---|---|
| this._doEvent | this._preFirstRender, {async: true, handlerArgs, debugText: "Before first render"} | client/applications/api/application.mjs:544 |
| this._doEvent | this._preRender, {       async: true, handlerArgs, debugText: "Before render", eventName: "prerender", hookName: "preRender",       hookArgs: handlerArgs     } | client/applications/api/application.mjs:546 |
| this._doEvent | this._onFirstRender, {handlerArgs, debugText: "After first render", async: true} | client/applications/api/application.mjs:589 |
| this._doEvent | this._onRender, {       handlerArgs, debugText: "After render", eventName: "render", hookName: "render",       hookArgs: [this.#element, ...handlerArgs], async: true     } | client/applications/api/application.mjs:591 |
| this._doEvent | this._postRender, {handlerArgs, debugText: "Render finalization", async: true} | client/applications/api/application.mjs:597 |
| this._doEvent | this._getHeaderControls, {       async: false,       debugText: "Header Control Buttons",       hookName: "getHeaderControls",       hookResponse: true     } | client/applications/api/application.mjs:762 |
| this._doEvent | this._preClose, {async: true, handlerArgs: [options], debugText: "Before close"} | client/applications/api/application.mjs:1011 |
| this._doEvent | this._onClose, {handlerArgs: [options], debugText: "After close", eventName: "close",       hookName: "close"} | client/applications/api/application.mjs:1039 |
| this._doEvent | this._prePosition, {handlerArgs: [position], debugText: "Before reposition"} | client/applications/api/application.mjs:1104 |
| this._doEvent | this._onPosition, {handlerArgs: [position], debugText: "After reposition", eventName: "position"} | client/applications/api/application.mjs:1112 |
| this._doEvent | this._onAttach, {handlerArgs: [detached.document, document], debugText: "Re-attached"} | client/applications/api/application.mjs:1325 |
| this._doEvent | this._onDetach, {handlerArgs: [source.document, detached.document], debugText: "Detached"} | client/applications/api/application.mjs:1429 |
| this.#callHooks | hookName, hookArgs, parentClassHooks | client/applications/api/application.mjs:1715 |
| this._doEvent | handler, {hookName, parentClassHooks, hookResponse: true} | client/applications/api/application.mjs:2246 |
| this._createContextMenu | this._getEntryContextOptions, ".toc .page", {       hookName: "getJournalEntryPageContextOptions",       parentClassHooks: false,       onOpen: this._onContextMenuOpen.bind(this),       onClose: this._onContextMenuClose.bind(this)     } | client/applications/sheets/journal/journal-entry-sheet.mjs:457 |
| sheet._doEvent | sheet._onCloseView, { eventName: "closeView", hookName: "closeView" } | client/applications/sheets/journal/journal-entry-sheet.mjs:1438 |
| sheet._callHooks | "close", sheet.element | client/applications/sheets/journal/journal-entry-sheet.mjs:1440 |
| sheet._callHooks | "render", view, data | client/applications/sheets/journal/journal-entry-sheet.mjs:1460 |
| this._createContextMenu | this._getLevelContextOptions, ".levels .level", {       hookName: "getLevelContextOptions", parentClassHooks: false, fixed: true     } | client/applications/sheets/scene-config.mjs:523 |
| this._createContextMenu | this._getFolderContextOptions, ".folder .folder-header", {       fixed: true,       hookName: "getFolderContextOptions",       parentClassHooks: false     } | client/applications/sidebar/document-directory.mjs:216 |
| this._createContextMenu | this._getEntryContextOptions, ".directory-item[data-entry-id]", {       fixed: true,       hookName: `get${this.documentName}ContextOptions`,       parentClassHooks: false     } | client/applications/sidebar/document-directory.mjs:222 |
| prev?._doEvent | prev._onDeactivate, { eventName: "deactivate", hookName: "deactivate" } | client/applications/sidebar/sidebar.mjs:251 |
| next?._doEvent | next._onActivate, { eventName: "activate", hookName: "activate" } | client/applications/sidebar/sidebar.mjs:253 |
| this._createContextMenu | this._getEntryContextOptions, ".message[data-message-id]", {       hookName: "getChatMessageContextOptions",       parentClassHooks: false,       fixed: true     } | client/applications/sidebar/tabs/chat.mjs:399 |
| this._createContextMenu | this._getEntryContextOptions, ".combatant", {fixed: true} | client/applications/sidebar/tabs/combat-tracker.mjs:165 |
| this._createContextMenu | this._getCombatContextOptions, ".encounter-context-menu", {         eventName: "click",         fixed: true,         hookName: "getCombatContextOptions",         parentClassHooks: false       } | client/applications/sidebar/tabs/combat-tracker.mjs:170 |
| this._createContextMenu | this._getFolderContextOptions, ".folder .folder-header", {       fixed: true,       hookName: "getFolderContextOptions",       parentClassHooks: false     } | client/applications/sidebar/tabs/compendium-directory.mjs:197 |
| this._createContextMenu | this._getEntryContextOptions, ".directory-item[data-pack]", {       fixed: true,       hookName: "getCompendiumContextOptions",       parentClassHooks: false     } | client/applications/sidebar/tabs/compendium-directory.mjs:203 |
| this._createContextMenu | this._getEntryContextOptions, ".placeable-entry", {       fixed: true, parentClassHooks: false,       hookName: `get${this.documentClass.documentName}PlaceableContextOptions`     } | client/applications/sidebar/tabs/placeable-tab.mjs:251 |
| this._createContextMenu | this._getFolderContextOptions, ".folder .folder-header", {       fixed: true,       hookName: "getFolderContextOptions",       parentClassHooks: false     } | client/applications/sidebar/tabs/playlist-directory.mjs:217 |
| this._createContextMenu | this._getEntryContextOptions, ".playlist > header", {       fixed: true,       hookName: "getPlaylistContextOptions",       parentClassHooks: false     } | client/applications/sidebar/tabs/playlist-directory.mjs:223 |
| this._createContextMenu | this._getSoundContextOptions, ".playlist .sound", {       fixed: true,       hookName: "getPlaylistSoundContextOptions",       parentClassHooks: false     } | client/applications/sidebar/tabs/playlist-directory.mjs:229 |
| this._createContextMenu | this._getContextMenuOptions, ".slot.full", {       fixed: true,       hookName: "getMacroContextOptions",       parentClassHooks: false     } | client/applications/ui/hotbar.mjs:164 |
| this._createContextMenu | this._getContextMenuOptions, ".player", {       hookName: "getUserContextOptions",       parentClassHooks: false,       fixed: true     } | client/applications/ui/players.mjs:115 |
| this._doEvent | this.#postActivate, {       handlerArgs: [change],       debugText: "Post-activate",       eventName: "activate",       hookName: "activate",       hookArgs: [change]     } | client/applications/ui/scene-controls.mjs:261 |
| this._createContextMenu | this._getContextMenuOptions, ".scene", {       fixed: true,       hookName: "getSceneContextOptions",       parentClassHooks: false     } | client/applications/ui/scene-navigation.mjs:156 |
| app._callHooks | className => `get${className}${hookName}`, menuItems | client/applications/ux/context-menu.mjs:130 |
| this._callHooks | "render", html, data | client/appv1/api/application-v1.mjs:459 |
| this._callHooks | className => `get${className}HeaderButtons`, buttons | client/appv1/api/application-v1.mjs:655 |
| this._callHooks | "close", el | client/appv1/api/application-v1.mjs:834 |
| sheet._callHooks | "render", view, data | client/appv1/sheets/journal-sheet.mjs:455 |
| sheet._doEvent | sheet._onCloseView, { eventName: "closeView", hookName: "closeView" } | client/appv1/sheets/journal-sheet.mjs:481 |
| sheet._callHooks | "close", sheet.element | client/appv1/sheets/journal-sheet.mjs:483 |
