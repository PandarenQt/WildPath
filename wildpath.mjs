import {gmNotice} from "./module/helpers/gm-notice.mjs";
import {isNewWorld, runMigrations} from "./module/helpers/migrations.mjs";
import {announceStale, onRefreshCardRender} from "./module/adapters/foundry-v14-pack-refresh.mjs";
import {onWelcomeCardRender, registerGuideMenu, welcome} from "./module/applications/welcome.mjs";
import {onHotbarDrop, useItem} from "./module/applications/item-macro.mjs";
import {tokenFormCreatures} from "./module/helpers/transformations.mjs";
import {WILDPATH} from "./module/config.mjs";
import {registerFoundryV14ConditionStatuses} from "./module/adapters/foundry-v14-status-effects-adapter.mjs";
import {registerBlindsight, registerDarknessSight, registerLimitedSenses} from "./module/adapters/foundry-v14-senses.mjs";
import {registerLanguages} from "./module/applications/languages.mjs";
import {registerTokenRuler} from "./module/applications/token-ruler.mjs";
import {registerCombatSounds} from "./module/applications/combat-sounds.mjs";
import {registerUndoQueue} from "./module/adapters/foundry-v14-undo-queue.mjs";
import {registerClickAttack} from "./module/applications/click-attack.mjs";
import {focusActionBar, focusPartyFrame, focusTurnOrder, followHotbar, keepKeyboardFocus, pressEndTurn} from "./module/applications/hud-focus.mjs";
import {registerTooltips} from "./module/applications/tooltips.mjs";
import {registerSunlightConfig} from "./module/applications/sunlight-config.mjs";
import {registerEnvironmentConfig} from "./module/applications/environment-config.mjs";
import {registerPlaceRules} from "./module/applications/place-rules.mjs";
import {registerPartyRest} from "./module/applications/party-rest.mjs";
import {registerGmDamage} from "./module/applications/gm-damage.mjs";
import {registerConcentration} from "./module/adapters/foundry-v14-concentration.mjs";
import {registerRollRequests} from "./module/applications/roll-request.mjs";
import {registerEncounters} from "./module/applications/encounters.mjs";
import {registerJourney} from "./module/applications/journey.mjs";
import {registerPlaceObject} from "./module/applications/place-object.mjs";
import {registerPaintSurface} from "./module/applications/paint-surface.mjs";
import {registerShareCoins} from "./module/applications/share-coins.mjs";
import {registerChases} from "./module/applications/chases.mjs";
import {registerBastions} from "./module/applications/bastions.mjs";
import {registerChatCardInteractions} from "./module/adapters/foundry-v14-chat-card-interactions.mjs";
import {registerInspirationRerolls} from "./module/applications/inspiration-reroll.mjs";
import {registerPortent} from "./module/adapters/foundry-v14-portent.mjs";
import {onNoticeCardRender, registerSearch} from "./module/adapters/foundry-v14-search.mjs";
import {registerTestOfferCards} from "./module/applications/test-offer-card.mjs";
import {SOURCE_GATES} from "./module/helpers/level-up.mjs";

// The Quench tests load only where Quench runs.
Hooks.once("quenchReady", quench => import("./module/tests/quench/index.mjs").then(({registerQuenchTests}) => registerQuenchTests(quench)));

import WildPathCharacter from "./module/data/actor/character.mjs";
import WildPathNPC from "./module/data/actor/npc.mjs";
import WildPathVehicle from "./module/data/actor/vehicle.mjs";

import WildPathFeature from "./module/data/item/feature.mjs";
import WildPathAction from "./module/data/item/action.mjs";
import WildPathGear from "./module/data/item/gear.mjs";
import WildPathFacility from "./module/data/item/facility.mjs";
import {WildPathBackground, WildPathClass, WildPathSpecies, WildPathSubclass} from "./module/data/item/progression.mjs";

import WildPathBaseEffect from "./module/data/active-effect/base.mjs";
import WildPathConditionEffect from "./module/data/active-effect/condition.mjs";

import WildPathActor, {invalidateRules} from "./module/documents/actor.mjs";
import WildPathItem from "./module/documents/item.mjs";
import WildPathActiveEffect from "./module/documents/active-effect.mjs";
import WildPathCombat, {foundryManagedCombatAuthority} from "./module/documents/combat.mjs";
import WildPathCombatant from "./module/documents/combatant.mjs";
import WildPathTokenDocument from "./module/documents/token.mjs";

import WildPathActorSheet from "./module/applications/actor-sheet.mjs";
import WildPathVehicleSheet from "./module/applications/vehicle-sheet.mjs";
import WildPathItemSheet from "./module/applications/item-sheet.mjs";
import {WildPathEffectSheet} from "./module/applications/effect-sheet.mjs";

import {getCombatEndLifecycleEvents} from "./module/helpers/combat.mjs";
import {MOVEMENT_MEASUREMENT_MODES} from "./module/helpers/movement.mjs";
import {executeEffectLifecycleCommit} from "./module/resolvers/effect-lifecycle-commit-resolver.mjs";
import {
  onFoundryV14MoveToken,
  onFoundryV14PauseToken,
  onFoundryV14StopToken,
  registerFoundryV14MultiplayerResolution
} from "./module/resolvers/foundry-multiplayer-runtime.mjs";
import {warnSceneUnits} from "./module/adapters/foundry-v14-scene-units.mjs";
import {warnUnlitScene} from "./module/adapters/foundry-v14-scene-light.mjs";
import {collectionContents} from "./module/helpers/collections.mjs";

/* -------------------------------------------- */
/*  Init                                         */
/* -------------------------------------------- */

Hooks.once("init", () => {
  console.log("Wild Path | Initializing the Wild Path game system");

  // Expose system config globally, mirroring dnd5e's CONFIG.DND5E / crucible's SYSTEM.
  CONFIG.WILDPATH = WILDPATH;

  // Document class overrides
  CONFIG.Actor.documentClass = WildPathActor;
  // A moved Token, a changed Scene, floor (a Region's Define Surface), combat or setting may change who stands in which aura,
  // and who provokes.
  for ( const hook of ["createToken", "updateToken", "deleteToken", "canvasReady", "updateScene", "deleteScene", "createCombat", "updateCombat",
    "createRegion", "updateRegion", "deleteRegion", "createRegionBehavior", "updateRegionBehavior", "deleteRegionBehavior",
    "deleteCombat", "createCombatant", "updateCombatant", "deleteCombatant", "updateSetting", "updateWorldTime"] ) {
    Hooks.on(hook, invalidateRules);
  }
  CONFIG.Item.documentClass = WildPathItem;
  CONFIG.ActiveEffect.documentClass = WildPathActiveEffect;
  CONFIG.Combat.documentClass = WildPathCombat;
  WildPathCombat.registerTurnWorkQuery();
  WildPathCombat.registerGoNextQuery();
  WildPathCombat.registerRollQuery();
  CONFIG.Combatant.documentClass = WildPathCombatant;
  CONFIG.Token.documentClass = WildPathTokenDocument;
  // Foundry's vision reads Blinded by its own id; WildPath's condition is `blinded`. Blindsight is a detection mode.
  CONFIG.specialStatusEffects.BLIND = "blinded";
  registerBlindsight(CONFIG, foundry);
  registerLimitedSenses(CONFIG);
  registerDarknessSight(CONFIG);
  registerClickAttack(CONFIG);
  registerUndoQueue(CONFIG);
  // Language text: tagged passages read plainly or in their script, by reader (applications/languages.mts).
  registerLanguages();

  // Actor data models
  CONFIG.Actor.dataModels = {
    character: WildPathCharacter,
    npc: WildPathNPC,
    vehicle: WildPathVehicle
  };

  // Item data models
  CONFIG.Item.dataModels = {
    feature: WildPathFeature,
    action: WildPathAction,
    gear: WildPathGear,
    facility: WildPathFacility,
    class: WildPathClass,
    subclass: WildPathSubclass,
    species: WildPathSpecies,
    background: WildPathBackground
  };

  // WildPath's generic subtype is "effect". "base" is what Foundry gives an effect made without a type (a macro, another
  // module): with no model of its own it could not be made at all.
  CONFIG.ActiveEffect.dataModels = {
    base: WildPathBaseEffect,
    effect: WildPathBaseEffect,
    condition: WildPathConditionEffect
  };
  CONFIG.ActiveEffect.defaultType = "effect";
  // An effect whose duration runs out ends: V14's registry deletes it, once, on the active GM (its deletion runs its
  // `effect.ended` Triggers), instead of leaving it on the creature marked expired (V14's default "update").
  CONFIG.ActiveEffect.expiryAction = "delete";

  // Dragged Tokens show the movement left and the Opportunity Attacks their path would provoke.
  registerTokenRuler();
  registerSunlightConfig();
  registerEnvironmentConfig();
  registerPlaceRules();
  registerPartyRest();
  registerGmDamage();
  registerRollRequests();
  // Before the chat first renders, so the card's button works after a reload too.
  Hooks.on("renderChatMessageHTML", (message, html) => onRefreshCardRender(message, html, {game, open: async () => {
    const {WildPathRefreshItems} = await import("./module/applications/refresh-items.mjs");
    await new WildPathRefreshItems().render({force: true});
  }}));
  Hooks.on("renderChatMessageHTML", (message, html) => onWelcomeCardRender(message, html));
  Hooks.on("renderChatMessageHTML", onNoticeCardRender);
  registerConcentration();
  registerEncounters();
  registerJourney();
  registerShareCoins();
  registerPlaceObject();
  registerPaintSurface();
  registerChases();
  registerBastions();

  // Trackable Token attributes
  CONFIG.Actor.trackableAttributes = {
    character: {
      bar: ["resources.health", "resources.action"],
      value: ["resources.bonus", "resources.reaction", "resources.movement"]
    },
    npc: {
      bar: ["resources.health", "resources.action"],
      value: ["resources.bonus", "resources.reaction", "resources.movement"]
    },
    vehicle: {bar: ["resources.health"], value: ["resources.movement"]}
  };

  // A setting in the settings window, in the order registered here; its name and hint follow its key.
  const setting = (key, data) => {
    const at = `WILDPATH.SETTINGS.${key.replace(/^./, letter => letter.toUpperCase())}`;
    game.settings.register("wildpath", key, {name: `${at}.Name`, hint: `${at}.Hint`, scope: "world", config: true, ...data});
  };

  // The 2014 rules replace the conditions that differ (a world setting; read during init, applied after a reload).
  // The last world migration done (module/helpers/migrations.mjs).
  game.settings.register("wildpath", "migrationVersion", {scope: "world", config: false, type: Number, default: 0});
  // The converted content those migrations last ran against (re-runnable ones run again when it changes).
  game.settings.register("wildpath", "contentStamp", {scope: "world", config: false, type: String, default: ""});
  setting("rulesVersion", {
    type: String,
    choices: {"2024": "WILDPATH.SETTINGS.RulesVersion.Modern", "2014": "WILDPATH.SETTINGS.RulesVersion.Legacy"},
    default: "2024",
    requiresReload: true
  });
  if ( game.settings.get("wildpath", "rulesVersion") === "2014" ) {
    Object.assign(WILDPATH.CONDITIONS, WILDPATH.CONDITIONS_2014);
    Object.assign(WILDPATH.CONCENTRATION, WILDPATH.CONCENTRATION_2014);
  }

  // Populate CONFIG.statusEffects from our condition config so conditions are togglable
  // from the Token HUD like any other Foundry status.
  registerFoundryV14ConditionStatuses(CONFIG.statusEffects, WILDPATH.CONDITIONS);

  setting("movementMeasurementMode", {
    type: String,
    choices: {
      [MOVEMENT_MEASUREMENT_MODES.DISTANCE]: "WILDPATH.SETTINGS.MovementMeasurementMode.Distance",
      [MOVEMENT_MEASUREMENT_MODES.FIELDS]: "WILDPATH.SETTINGS.MovementMeasurementMode.Fields"
    },
    default: WILDPATH.DEFAULT_MOVEMENT_MEASUREMENT_MODE
  });

  // GM-controlled dice policy (AGENTS §9).
  setting("dicePolicy", {
    type: String,
    choices: {
      digital: "WILDPATH.SETTINGS.DicePolicy.Digital",
      physical: "WILDPATH.SETTINGS.DicePolicy.Physical"
    },
    default: "digital"
  });

  // Several saves one client rolls at once (the GM's monsters): one window, or all rolled (answerSaveBatchLocally).
  setting("batchSaves", {
    scope: "client",
    type: String,
    choices: {
      physical: "WILDPATH.SETTINGS.BatchSaves.Physical",
      always: "WILDPATH.SETTINGS.BatchSaves.Always",
      never: "WILDPATH.SETTINGS.BatchSaves.Never"
    },
    default: "physical"
  });

  // Identical monsters share one initiative roll (Q163 (a), Combat#rollInitiative).
  setting("sharedInitiative", {type: Boolean, default: true});

  // How a fight begins (foundry-v14-fights): the GM is asked who is Surprised before Initiative is rolled.
  setting("suggestSurprise", {type: Boolean, default: true});
  // Whoever takes or makes a hostile Action in a fight joins it, and its allies within that many feet (0: none).
  setting("joinFights", {type: Boolean, default: true});
  setting("joinAlliesRadius", {type: Number, default: 0, range: {min: 0, max: 120, step: 5}});

  // A hostile Action where no fight runs asks the GM whether one starts.
  setting("offerFights", {type: Boolean, default: true});

  // Heroic Inspiration (BG3, G8): the GM may spend a player character's point to reroll a monster's d20.
  setting("inspirationMonsterRerolls", {type: Boolean, default: true});

  // Which sources the level-up dialog offers feats and subclasses from (sourceGate): all, until a GM turns one off.
  for ( const gate of SOURCE_GATES ) {
    const key = gate.replace(/^./, letter => letter.toUpperCase());
    game.settings.register("wildpath", `source${key}`, {name: `WILDPATH.SETTINGS.Source.${key}.Name`,
      hint: `WILDPATH.SETTINGS.Source.${key}.Hint`, scope: "world", config: true, type: Boolean, default: true});
  }

  // Hit points on level up (G8): the Hit Die's average by default, or rolled.
  setting("rollHitPoints", {type: Boolean, default: false});

  // 2024 creatures' spaces in movement (foundry-v14-occupancy): on by default; off, any creature may move anywhere.
  setting("creaturesBlockMovement", {type: Boolean, default: true});

  // 2024 optional (owner's Q5, off by default): another creature's space is Difficult Terrain.
  setting("creatureSpaceDifficultTerrain", {type: Boolean, default: false});

  // Baldur's Gate 3 rule (B3, off by default): +2 to attack rolls from 8 feet or more above the target, -2 from below.
  setting("highGround", {type: Boolean, default: false});

  // Baldur's Gate 3 rule (B3, off by default): Shove costs a Bonus Action instead of an Action.
  setting("bonusActionShove", {type: Boolean, default: false});

  // Baldur's Gate 3 rule (B3, off by default): Help gets a creature at 0 Hit Points up with 1.
  setting("helpRevives", {type: Boolean, default: false});

  // Baldur's Gate 3 rule (B3, off by default): Jump costs a Bonus Action and at most 10 feet, and goes farther with no run-up.
  setting("bonusActionJump", {type: Boolean, default: false});

  // Baldur's Gate 3 rule (B3, off by default): Dip, a Bonus Action, coats a weapon in fire or poison near by.
  setting("dipWeapons", {type: Boolean, default: false});

  // Baldur's Gate 3 rule (B3, off by default): more attacks by weapon, each once per Short Rest (helpers/weapon-actions.mts).
  // Their uses are stored pools, so a change gives or takes them; a creature so changed redraws its bar and sheet.
  setting("weaponActions", {type: String, default: "off", choices: {off: "WILDPATH.SETTINGS.WeaponActions.Off",
    characters: "WILDPATH.SETTINGS.WeaponActions.Characters", all: "WILDPATH.SETTINGS.WeaponActions.All"},
  onChange: syncWeaponActions});

  // Baldur's Gate 3 rule (B3, off by default): surfaces that fire, cold, lightning and water change (helpers/surfaces.mts). Its
  // GM tool comes and goes with it.
  setting("surfaces", {type: Boolean, default: false, onChange: () => void globalThis.ui?.controls?.render?.({reset: true})});

  // Baldur's Gate 3 rule (B3, 0: off): the camp supplies each character needs for a Long Rest, or it is a partial one.
  setting("campSupplies", {type: Number, default: 0, range: {min: 0, max: 40, step: 5}});

  // 2024 (Q163, off by default): one spell slot a turn to cast with, Divine Smite included (slotTurnOf).
  setting("oneSpellSlotPerTurn", {type: Boolean, default: false});

  // Baldur's Gate 3 rule (off by default): creatures of one side next to each other in the turn order choose who goes next
  // (Combat#goNext). The turn order at the top is drawn again when it changes (updateSetting, registerCombatCarousel).
  setting("sharedTurns", {type: Boolean, default: false});

  // House rules (normal by default): Exhaustion on dropping to 0 Hit Points and what a death save must reach
  // (foundry-v14-dying), and how many Short Rests a creature may take between two Long Rests (Actor#restBenefits; 0: any).
  setting("exhaustionAtZero", {type: Boolean, default: true});
  setting("deathSaveDC", {type: Number, default: 10, range: {min: 1, max: 30, step: 1}});
  setting("shortRestLimit", {type: Number, default: 0, range: {min: 0, max: 10, step: 1}});

  // Off by default: a journey uses each traveler's food and water, with Exhaustion for going without (helpers/supplies.mjs).
  setting("travelSupplies", {type: Boolean, default: false});

  // Who may read a Spell Scroll (Item#use): a character with its spell on a class's list (2024), any spellcaster, or anyone.
  setting("scrollReaders", {
    type: String,
    choices: {classList: "WILDPATH.SETTINGS.ScrollReaders.ClassList", caster: "WILDPATH.SETTINGS.ScrollReaders.Caster",
      anyone: "WILDPATH.SETTINGS.ScrollReaders.Anyone"},
    default: "classList"
  });

  // Level advancement (2024): by experience points, awarded when a combat ends, or by the GM's milestones.
  setting("advancement", {
    type: String,
    choices: {xp: "WILDPATH.SETTINGS.Advancement.Xp", milestone: "WILDPATH.SETTINGS.Advancement.Milestone"},
    default: "xp"
  });

  // Carrying (helpers/carrying.mjs): the 2024 capacity, the 2014 variant encumbrance, or neither.
  setting("encumbrance", {
    type: String,
    choices: {capacity: "WILDPATH.SETTINGS.Encumbrance.Capacity", variant: "WILDPATH.SETTINGS.Encumbrance.Variant",
      off: "WILDPATH.SETTINGS.Encumbrance.Off"},
    default: "capacity",
    requiresReload: true
  });

  // House rule: whether players see the odds before acting (the GM always does).
  setting("playersSeeOdds", {type: Boolean, default: false});

  // Each player's own choice: whether a click on an enemy attacks it on their turn (applications/click-attack.mts).
  setting("clickToAttack", {scope: "client", type: Boolean, default: true});

  // Each user's own choice: whether an Action's targets stay targeted when it is done (adapters/foundry-v14-targets.mts).
  setting("keepTargets", {scope: "client", type: Boolean, default: false});

  // Before anything can change Hit Points: what floats over a creature reads them, in a world migration too.
  registerCombatSounds();

  // The action bar's groups this browser has folded, by id.
  game.settings.register("wildpath", "foldedBarGroups", {scope: "client", config: false, type: Array, default: []});

  // Each player's own choice: whether End Turn asks while their Action is unspent (applications/combat-carousel.mts).
  setting("askEndTurn", {scope: "client", type: Boolean, default: true});

  // Each player's own choice: whether the party frame shows (applications/party-frame.mts).
  setting("partyFrame", {scope: "client", type: Boolean, default: true,
    onChange: () => import("./module/applications/party-frame.mjs").then(({refreshPartyFrame}) => refreshPartyFrame())});

  // Each user's own choice: how much a tooltip tells before the key for the rest is held (applications/tooltips.mts).
  setting("tooltipDetail", {scope: "client", type: String, default: "short",
    choices: {short: "WILDPATH.SETTINGS.TooltipDetail.Short", full: "WILDPATH.SETTINGS.TooltipDetail.Full"}});

  // Sheet registration
  const {DocumentSheetConfig} = foundry.applications.apps;
  DocumentSheetConfig.registerSheet(WildPathActor, "wildpath", WildPathActorSheet, {
    types: ["character", "npc"],
    makeDefault: true,
    label: "WILDPATH.SheetActor"
  });
  DocumentSheetConfig.registerSheet(WildPathActor, "wildpath", WildPathVehicleSheet, {
    types: ["vehicle"],
    makeDefault: true,
    label: "WILDPATH.VEHICLE.Sheet"
  });

  DocumentSheetConfig.registerSheet(WildPathItem, "wildpath", WildPathItemSheet, {
    types: ["feature", "action", "gear", "facility", "class", "subclass", "species", "background"],
    makeDefault: true,
    label: "WILDPATH.SheetItem"
  });

  registerTooltips();
  game.keybindings.register("wildpath", "openRulesInspector", {
    name: "WILDPATH.INSPECTOR.Open",
    editable: [{key: "KeyI", modifiers: ["Shift"]}],
    restricted: true,
    onDown: () => { void game.wildpath?.inspect?.(); return true; }
  });
  game.keybindings.register("wildpath", "focusActionBar", {
    name: "WILDPATH.ACTIONBAR.Focus",
    hint: "WILDPATH.ACTIONBAR.FocusHint",
    editable: [{key: "KeyB", modifiers: ["Shift"]}],
    onDown: () => focusActionBar()
  });
  game.keybindings.register("wildpath", "focusTurnOrder", {
    name: "WILDPATH.CAROUSEL.Focus",
    hint: "WILDPATH.CAROUSEL.FocusHint",
    editable: [{key: "KeyO", modifiers: ["Shift"]}],
    onDown: () => focusTurnOrder()
  });
  game.keybindings.register("wildpath", "endTurn", {
    name: "WILDPATH.CAROUSEL.EndTurn",
    editable: [{key: "KeyN", modifiers: ["Shift"]}],
    onDown: () => pressEndTurn()
  });
  game.keybindings.register("wildpath", "partyFrame", {
    name: "WILDPATH.PARTY.Toggle",
    editable: [{key: "KeyP", modifiers: ["Shift"]}],
    onDown: () => { void game.settings.set("wildpath", "partyFrame", !game.settings.get("wildpath", "partyFrame")); return true; }
  });
  game.keybindings.register("wildpath", "focusPartyFrame", {
    name: "WILDPATH.PARTY.Focus",
    hint: "WILDPATH.PARTY.FocusHint",
    editable: [{key: "KeyG", modifiers: ["Shift"]}],
    onDown: () => focusPartyFrame()
  });
  Hooks.on("hotbarDrop", onHotbarDrop);
  Hooks.on("renderHotbar", (_app, element) => followHotbar(element));
  keepKeyboardFocus();

  DocumentSheetConfig.registerSheet(WildPathActiveEffect, "wildpath", WildPathEffectSheet, {
    types: ["effect", "condition"],
    makeDefault: true,
    label: "WILDPATH.SheetEffect"
  });
});

/* -------------------------------------------- */
/*  Multiplayer Resolution Socket                */
/* -------------------------------------------- */

/** Stores and drops the uses of every creature's weapon actions, on the active GM's client. */
function syncWeaponActions() {
  if ( game.users.activeGM?.isSelf ) for ( const actor of game.actors ) void actor.syncItemRecords({prune: true});
}

Hooks.once("ready", async () => {
  const contentStamp = game.settings.get("wildpath", "contentStamp");
  const firstStart = isNewWorld(game);
  await runMigrations();
  for ( const actor of tokenFormCreatures(game.actors ?? []) ) actor.reset();
  const registration = registerFoundryV14MultiplayerResolution();
  if ( !registration.ok ) {
    gmNotice("WILDPATH.NOTICE.SocketFailed", {}, registration);
  }
  // The in-play action bar needs Foundry's application classes, so it loads only in a running game.
  const {registerActionBar} = await import("./module/applications/action-bar.mjs");
  const {registerCombatCarousel} = await import("./module/applications/combat-carousel.mjs");
  const {registerFloatingText} = await import("./module/applications/floating-text.mjs");
  const {registerPartyFrame} = await import("./module/applications/party-frame.mjs");
  registerCombatCarousel();
  registerPartyFrame();
  registerActionBar();
  registerFloatingText();
  const {registerLandingPage} = await import("./module/applications/landing-page.mjs");
  registerLandingPage();
  // The GM's Rules Inspector: an Inspect link on each resolution card, and game.wildpath.inspect().
  const {openRulesInspector, registerRulesInspector} = await import("./module/applications/rules-inspector.mjs");
  registerRulesInspector();
  game.wildpath = {...(game.wildpath ?? {}), inspect: openRulesInspector, useItem};
  // The GM's refresh of world Items from their compendiums (a settings menu; Settings reads its menus when it opens).
  const {WildPathRefreshItems} = await import("./module/applications/refresh-items.mjs");
  game.settings.registerMenu("wildpath", "refreshItems", {name: "WILDPATH.REFRESH.Title", label: "WILDPATH.REFRESH.Open",
    hint: "WILDPATH.REFRESH.MenuHint", icon: "fa-solid fa-rotate", type: WildPathRefreshItems, restricted: true});
  registerGuideMenu();
  await announceStale(game, contentStamp, {fromUuid, ChatMessage});
  if ( firstStart ) await welcome();
  // A module turned on since may have added its own.
  if ( game.settings.get("wildpath", "weaponActions") !== "off" ) syncWeaponActions();
});

/* -------------------------------------------- */
/*  Combat Hooks                                 */
/* -------------------------------------------- */

async function onCombatEnd(combat) {
  if ( !game.user.isActiveGM ) return;

  const events = getCombatEndLifecycleEvents(combat);
  if ( !events.length ) return;

  const lifecycle = await executeEffectLifecycleCommit({
    actors: combatActors(combat),
    events,
    authority: foundryManagedCombatAuthority(),
    metadata: {hook: "deleteCombat"}
  });
  if ( !lifecycle.ok ) {
    console.warn("Wild Path | Combat-end lifecycle commit failed", lifecycle);
  }
}

function combatActors(combat) {
  return collectionContents(combat?.combatants ?? combat?.turns ?? [])
    .map(combatant => combatant?.actor)
    .filter(Boolean);
}


Hooks.on("deleteCombat", combat => onCombatEnd(combat));
registerChatCardInteractions();
registerInspirationRerolls();
registerPortent();
registerSearch();
registerTestOfferCards();
Hooks.on("canvasReady", canvas => {
  warnSceneUnits(canvas.scene);
  warnUnlitScene(canvas.scene);
});
Hooks.on("moveToken", (document, movement, operation, user) => onFoundryV14MoveToken(document, movement, operation, user));
Hooks.on("pauseToken", document => onFoundryV14PauseToken(document));
Hooks.on("stopToken", document => onFoundryV14StopToken(document));
