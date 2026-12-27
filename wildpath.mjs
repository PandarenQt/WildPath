import {gmNotice} from "./module/helpers/gm-notice.mjs";
import {runMigrations} from "./module/helpers/migrations.mjs";
import {announceStale, onRefreshCardRender} from "./module/adapters/foundry-v14-pack-refresh.mjs";
import {tokenFormCreatures} from "./module/helpers/transformations.mjs";
import {WILDPATH} from "./module/config.mjs";
import {registerFoundryV14ConditionStatuses} from "./module/adapters/foundry-v14-status-effects-adapter.mjs";
import {registerBlindsight, registerDarknessSight} from "./module/adapters/foundry-v14-senses.mjs";
import {registerLanguages} from "./module/applications/languages.mjs";
import {registerTokenRuler} from "./module/applications/token-ruler.mjs";
import {registerCombatSounds} from "./module/applications/combat-sounds.mjs";
import {registerUndoQueue} from "./module/adapters/foundry-v14-undo-queue.mjs";
import {registerClickAttack} from "./module/applications/click-attack.mjs";
import {focusActionBar, focusTurnOrder, followHotbar, keepKeyboardFocus, pressEndTurn} from "./module/applications/hud-focus.mjs";
import {registerSunlightConfig} from "./module/applications/sunlight-config.mjs";
import {registerEnvironmentConfig} from "./module/applications/environment-config.mjs";
import {registerPartyRest} from "./module/applications/party-rest.mjs";
import {registerGmDamage} from "./module/applications/gm-damage.mjs";
import {registerConcentration} from "./module/adapters/foundry-v14-concentration.mjs";
import {registerRollRequests} from "./module/applications/roll-request.mjs";
import {registerEncounters} from "./module/applications/encounters.mjs";
import {registerJourney} from "./module/applications/journey.mjs";
import {registerShareCoins} from "./module/applications/share-coins.mjs";
import {registerChases} from "./module/applications/chases.mjs";
import {registerBastions} from "./module/applications/bastions.mjs";
import {registerChatCardInteractions} from "./module/adapters/foundry-v14-chat-card-interactions.mjs";
import {registerInspirationRerolls} from "./module/applications/inspiration-reroll.mjs";
import {registerPortent} from "./module/adapters/foundry-v14-portent.mjs";
import {registerSearch} from "./module/adapters/foundry-v14-search.mjs";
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
import WildPathCombat from "./module/documents/combat.mjs";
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
  // A moved Token, a changed Scene, combat or setting may change who stands in which aura, and who provokes.
  for ( const hook of ["createToken", "updateToken", "deleteToken", "canvasReady", "updateScene", "createCombat", "updateCombat",
    "deleteCombat", "createCombatant", "updateCombatant", "deleteCombatant", "updateSetting", "updateWorldTime"] ) {
    Hooks.on(hook, invalidateRules);
  }
  CONFIG.Item.documentClass = WildPathItem;
  CONFIG.ActiveEffect.documentClass = WildPathActiveEffect;
  CONFIG.Combat.documentClass = WildPathCombat;
  WildPathCombat.registerTurnWorkQuery();
  CONFIG.Combatant.documentClass = WildPathCombatant;
  CONFIG.Token.documentClass = WildPathTokenDocument;
  // Foundry's vision reads Blinded by its own id; WildPath's condition is `blinded`. Blindsight is a detection mode.
  CONFIG.specialStatusEffects.BLIND = "blinded";
  registerBlindsight(CONFIG, foundry);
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
  registerPartyRest();
  registerGmDamage();
  registerRollRequests();
  // Before the chat first renders, so the card's button works after a reload too.
  Hooks.on("renderChatMessageHTML", (message, html) => onRefreshCardRender(message, html, {game, open: async () => {
    const {WildPathRefreshItems} = await import("./module/applications/refresh-items.mjs");
    await new WildPathRefreshItems().render({force: true});
  }}));
  registerConcentration();
  registerEncounters();
  registerJourney();
  registerShareCoins();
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

  // The 2014 rules replace the conditions that differ (a world setting; read during init, applied after a reload).
  // The last world migration done (module/helpers/migrations.mjs).
  game.settings.register("wildpath", "migrationVersion", {scope: "world", config: false, type: Number, default: 0});
  // The converted content those migrations last ran against (re-runnable ones run again when it changes).
  game.settings.register("wildpath", "contentStamp", {scope: "world", config: false, type: String, default: ""});
  game.settings.register("wildpath", "rulesVersion", {
    name: "WILDPATH.SETTINGS.RulesVersion.Name",
    hint: "WILDPATH.SETTINGS.RulesVersion.Hint",
    scope: "world",
    config: true,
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

  game.settings.register("wildpath", "movementMeasurementMode", {
    name: "WILDPATH.SETTINGS.MovementMeasurementMode.Name",
    hint: "WILDPATH.SETTINGS.MovementMeasurementMode.Hint",
    scope: "world",
    config: true,
    type: String,
    choices: {
      [MOVEMENT_MEASUREMENT_MODES.DISTANCE]: "WILDPATH.SETTINGS.MovementMeasurementMode.Distance",
      [MOVEMENT_MEASUREMENT_MODES.FIELDS]: "WILDPATH.SETTINGS.MovementMeasurementMode.Fields"
    },
    default: WILDPATH.DEFAULT_MOVEMENT_MEASUREMENT_MODE
  });

  // GM-controlled dice policy (AGENTS §9).
  game.settings.register("wildpath", "dicePolicy", {
    name: "WILDPATH.SETTINGS.DicePolicy.Name",
    hint: "WILDPATH.SETTINGS.DicePolicy.Hint",
    scope: "world",
    config: true,
    type: String,
    choices: {
      digital: "WILDPATH.SETTINGS.DicePolicy.Digital",
      physical: "WILDPATH.SETTINGS.DicePolicy.Physical"
    },
    default: "digital"
  });

  // Several saves one client rolls at once (the GM's monsters): one window, or all rolled (answerSaveBatchLocally).
  game.settings.register("wildpath", "batchSaves", {
    name: "WILDPATH.SETTINGS.BatchSaves.Name",
    hint: "WILDPATH.SETTINGS.BatchSaves.Hint",
    scope: "client",
    config: true,
    type: String,
    choices: {
      physical: "WILDPATH.SETTINGS.BatchSaves.Physical",
      always: "WILDPATH.SETTINGS.BatchSaves.Always",
      never: "WILDPATH.SETTINGS.BatchSaves.Never"
    },
    default: "physical"
  });

  // Heroic Inspiration (BG3, G8): the GM may spend a player character's point to reroll a monster's d20.
  game.settings.register("wildpath", "inspirationMonsterRerolls", {
    name: "WILDPATH.SETTINGS.InspirationMonsterRerolls.Name",
    hint: "WILDPATH.SETTINGS.InspirationMonsterRerolls.Hint",
    scope: "world",
    config: true,
    type: Boolean,
    default: true
  });

  // Which sources the level-up dialog offers feats and subclasses from (sourceGate): all, until a GM turns one off.
  for ( const gate of SOURCE_GATES ) {
    const key = gate.replace(/^./, letter => letter.toUpperCase());
    game.settings.register("wildpath", `source${key}`, {name: `WILDPATH.SETTINGS.Source.${key}.Name`,
      hint: `WILDPATH.SETTINGS.Source.${key}.Hint`, scope: "world", config: true, type: Boolean, default: true});
  }

  // Hit points on level up (G8): the Hit Die's average by default, or rolled.
  game.settings.register("wildpath", "rollHitPoints", {
    name: "WILDPATH.SETTINGS.RollHitPoints.Name",
    hint: "WILDPATH.SETTINGS.RollHitPoints.Hint",
    scope: "world",
    config: true,
    type: Boolean,
    default: false
  });

  // 2024 creatures' spaces in movement (foundry-v14-occupancy): on by default; off, any creature may move anywhere.
  game.settings.register("wildpath", "creaturesBlockMovement", {
    name: "WILDPATH.SETTINGS.CreaturesBlockMovement.Name",
    hint: "WILDPATH.SETTINGS.CreaturesBlockMovement.Hint",
    scope: "world",
    config: true,
    type: Boolean,
    default: true
  });

  // 2024 optional (owner's Q5, off by default): another creature's space is Difficult Terrain.
  game.settings.register("wildpath", "creatureSpaceDifficultTerrain", {
    name: "WILDPATH.SETTINGS.CreatureSpaceDifficultTerrain.Name",
    hint: "WILDPATH.SETTINGS.CreatureSpaceDifficultTerrain.Hint",
    scope: "world",
    config: true,
    type: Boolean,
    default: false
  });

  // Baldur's Gate 3 rule (B3, off by default): +2 to attack rolls from 8 feet or more above the target, -2 from below.
  game.settings.register("wildpath", "highGround", {
    name: "WILDPATH.SETTINGS.HighGround.Name",
    hint: "WILDPATH.SETTINGS.HighGround.Hint",
    scope: "world",
    config: true,
    type: Boolean,
    default: false
  });

  // Baldur's Gate 3 rule (B3, off by default): Shove costs a Bonus Action instead of an Action.
  game.settings.register("wildpath", "bonusActionShove", {
    name: "WILDPATH.SETTINGS.BonusActionShove.Name",
    hint: "WILDPATH.SETTINGS.BonusActionShove.Hint",
    scope: "world",
    config: true,
    type: Boolean,
    default: false
  });

  // Level advancement (2024): by experience points, awarded when a combat ends, or by the GM's milestones.
  game.settings.register("wildpath", "advancement", {
    name: "WILDPATH.SETTINGS.Advancement.Name",
    hint: "WILDPATH.SETTINGS.Advancement.Hint",
    scope: "world",
    config: true,
    type: String,
    choices: {xp: "WILDPATH.SETTINGS.Advancement.Xp", milestone: "WILDPATH.SETTINGS.Advancement.Milestone"},
    default: "xp"
  });

  // Carrying (helpers/carrying.mjs): the 2024 capacity, the 2014 variant encumbrance, or neither.
  game.settings.register("wildpath", "encumbrance", {
    name: "WILDPATH.SETTINGS.Encumbrance.Name",
    hint: "WILDPATH.SETTINGS.Encumbrance.Hint",
    scope: "world",
    config: true,
    type: String,
    choices: {capacity: "WILDPATH.SETTINGS.Encumbrance.Capacity", variant: "WILDPATH.SETTINGS.Encumbrance.Variant",
      off: "WILDPATH.SETTINGS.Encumbrance.Off"},
    default: "capacity",
    requiresReload: true
  });

  // House rule: whether players see the odds before acting (the GM always does).
  game.settings.register("wildpath", "playersSeeOdds", {
    name: "WILDPATH.SETTINGS.PlayersSeeOdds.Name",
    hint: "WILDPATH.SETTINGS.PlayersSeeOdds.Hint",
    scope: "world",
    config: true,
    type: Boolean,
    default: false
  });

  // Each player's own choice: whether a click on an enemy attacks it on their turn (applications/click-attack.mts).
  game.settings.register("wildpath", "clickToAttack", {
    name: "WILDPATH.SETTINGS.ClickToAttack.Name",
    hint: "WILDPATH.SETTINGS.ClickToAttack.Hint",
    scope: "client",
    config: true,
    type: Boolean,
    default: true
  });

  // Before anything can change Hit Points: what floats over a creature reads them, in a world migration too.
  registerCombatSounds();

  // The action bar's groups this browser has folded, by id.
  game.settings.register("wildpath", "foldedBarGroups", {scope: "client", config: false, type: Array, default: []});

  // Each player's own choice: whether End Turn asks while their Action is unspent (applications/combat-carousel.mts).
  game.settings.register("wildpath", "askEndTurn", {
    name: "WILDPATH.SETTINGS.AskEndTurn.Name",
    hint: "WILDPATH.SETTINGS.AskEndTurn.Hint",
    scope: "client",
    config: true,
    type: Boolean,
    default: true
  });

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

Hooks.once("ready", async () => {
  const contentStamp = game.settings.get("wildpath", "contentStamp");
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
  registerCombatCarousel();
  registerActionBar();
  registerFloatingText();
  const {registerLandingPage} = await import("./module/applications/landing-page.mjs");
  registerLandingPage();
  // The GM's Rules Inspector: an Inspect link on each resolution card, and game.wildpath.inspect().
  const {openRulesInspector, registerRulesInspector} = await import("./module/applications/rules-inspector.mjs");
  registerRulesInspector();
  game.wildpath = {...(game.wildpath ?? {}), inspect: openRulesInspector};
  // The GM's refresh of world Items from their compendiums (a settings menu; Settings reads its menus when it opens).
  const {WildPathRefreshItems} = await import("./module/applications/refresh-items.mjs");
  game.settings.registerMenu("wildpath", "refreshItems", {name: "WILDPATH.REFRESH.Title", label: "WILDPATH.REFRESH.Open",
    hint: "WILDPATH.REFRESH.MenuHint", icon: "fa-solid fa-rotate", type: WildPathRefreshItems, restricted: true});
  await announceStale(game, contentStamp, {fromUuid, ChatMessage});
});

/* -------------------------------------------- */
/*  Combat Hooks                                 */
/* -------------------------------------------- */

async function onCombatEnd(combat) {
  const authority = currentGMCommitAuthority();
  if ( !authority.canCommit ) return;

  const events = getCombatEndLifecycleEvents(combat);
  if ( !events.length ) return;

  const lifecycle = await executeEffectLifecycleCommit({
    actors: combatActors(combat),
    events,
    authority,
    metadata: {hook: "deleteCombat"}
  });
  if ( !lifecycle.ok ) {
    console.warn("Wild Path | Combat-end lifecycle commit failed", lifecycle);
  }
}

function currentGMCommitAuthority() {
  const activeGM = activeGMUser();
  const userId = game.user?.id ?? null;
  const isGM = game.user?.isGM === true;
  const canCommit = isGM && (!activeGM || activeGM.id === userId);
  return {
    isGM,
    canCommit,
    userId,
    activeUserId: activeGM?.id ?? null,
    activeGMId: activeGM?.id ?? null
  };
}

function activeGMUser() {
  return game.users?.activeGM ?? collectionContents(game.users)
    .filter(user => user?.active && user.isGM)
    .sort((a, b) => String(a.id).localeCompare(String(b.id)))[0] ?? null;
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
Hooks.on("canvasReady", canvas => warnSceneUnits(canvas.scene));
Hooks.on("moveToken", (document, movement, operation, user) => onFoundryV14MoveToken(document, movement, operation, user));
Hooks.on("pauseToken", document => onFoundryV14PauseToken(document));
Hooks.on("stopToken", document => onFoundryV14StopToken(document));
