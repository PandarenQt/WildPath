import {actionNumbers, buildFoundryActionUseIntent, foundryCanCommitLocallyForIntent, foundryUserTargetRefs} from "../resolvers/foundry-multiplayer-runtime.mjs";
import {actionDefinitionFromAction, actionDefinitionToResolverInput, canKnockOut, rollsWithoutTarget, SCROLL_ABILITY, spellcastingAbilityOf} from "../helpers/action-definitions.mjs";
import {cancelPicking, pickFoundryTargets, placeFoundryArea, placeFoundryPush, placeFoundrySummons, placeFoundryTeleport} from "../applications/area-placement.mjs";
import {areaClickCount, areaPlacementCount, foundryAreaFootprint} from "../adapters/foundry-v14-area-placement.mjs";
import {areaChoiceNames, areaHiddenFromPlayers, areaOfFlag, areasEndedBy, areasLeftBy, spellAreasWithin} from "../adapters/foundry-v14-persistent-areas.mjs";
import {enchantedObjectsWithin} from "../adapters/foundry-v14-enchantments.mjs";
import {summonedCount} from "../adapters/foundry-v14-summons.mjs";
import {searchHidden} from "../adapters/foundry-v14-search.mjs";
import {concentrationName} from "../adapters/foundry-v14-concentration.mjs";
import {promptActionConfiguration} from "../adapters/foundry-v14-prompt-adapter.mjs";
import {foundryActorSystemSnapshot} from "../adapters/foundry-v14-actor-system-adapter.mjs";
import {barredUnprepared, switchedOffReason} from "../helpers/cast-options.mjs";
import {resolveActorCheckStatistic} from "../helpers/combat-statistics.mjs";
import {classToFollow, subclassFollowing, traitUpdates} from "../helpers/level-up.mjs";
import {publicName} from "../helpers/entity-refs.mjs";
import {identifierOf} from "../helpers/values.mjs";
import {refuseBrokenRules, refuseBrokenSpellChoice, refusePlayerMechanics, refuseRemoval} from "../helpers/rule-guard.mjs";
import {castFromItem, consumeScrollOf, highestSpellLevel, onSpellList, spellLevelOf} from "../helpers/spell-scrolls.mjs";
import {countedRollTotal} from "../helpers/rolls.mjs";
import {refusalMessage} from "../helpers/refusal-messages.mjs";
import {admitFacility, payFacility} from "../applications/bastions.mjs";
import {ACTION_CONFIGURATION_CODES, resolveActionConfiguration, spentSlotLevel} from "../helpers/action-configuration.mjs";
import {MULTIPLAYER_AUTHORITY_CODES} from "../helpers/multiplayer-authority.mjs";
import {actionUnavailableReason} from "../helpers/action-bar-context.mjs";
import {letGoOfTargets} from "../adapters/foundry-v14-targets.mjs";
import {eligibleTargetInRange, tokenDistance} from "../adapters/foundry-v14-auras.mjs";
import {actingOrigins, lookFrom, standingFrom} from "../adapters/foundry-v14-acting-origin.mjs";
import {placeContext} from "../adapters/foundry-v14-senses.mjs";
import {evaluateValueExpressionNumber} from "../helpers/value-expressions.mjs";
import {loadSpellCatalog, wantsSpellCatalog} from "../helpers/spell-catalog.mjs";
import {createEffectGrantedItems, hiddenBy, unidentifiedName} from "../helpers/effect-sources.mjs";
import {otherForms} from "../helpers/crafting.mjs";
import {increasedAbilities, itemStage, withIncreasedAbility, withItemStage} from "../helpers/item-stages.mjs";
import {clearForeignFolder} from "../helpers/pack-refresh.mjs";
import {noticeText} from "../helpers/gm-notice.mjs";
import {namedOutcomes, targetLines} from "../applications/token-card.mjs";
import {chooseJump, jumpTo} from "../applications/jump.mjs";
import {usingAction} from "../helpers/actions-in-use.mjs";

/** Which of `skills` the creature checks (Search, Study, Influence), each with its bonus; null when closed. */
async function chooseTestSkill(actor, skills, name) {
  const {SKILLS} = CONFIG.WILDPATH;
  const options = skills.map(skill => {
    const bonus = resolveActorCheckStatistic(actor, {skill})?.totalModifier ?? 0;
    return `<option value="${skill}">${game.i18n.localize(SKILLS[skill]?.label ?? skill)} (${bonus < 0 ? bonus : `+${bonus}`})</option>`;
  }).join("");
  const title = game.i18n.format("WILDPATH.COMMON.ChooseSkill", {name});
  const answer = await foundry.applications.api.DialogV2.input({classes: ["wildpath", "themed", "theme-light"], window: {title},
    content: `<select name="skill" aria-label="${foundry.utils.escapeHTML(title)}">${options}</select>`, ok: {label: game.i18n.localize("WILDPATH.PROMPT.Confirm")}, rejectClose: false});
  return skills.includes(answer?.skill) ? answer.skill : null;
}

/**
 * The lasting spell areas and the spells on objects (enchanted Items) an Action that ends areas can end from `sourceToken`, that
 * its user knows of: none on a creature they can't see, nor an area only the GM sees unless the creature itself left it.
 */
function dispelChoices(sourceToken, definition) {
  if ( !sourceToken ) return [];
  const {range} = definition;
  const feet = Number(range?.normal?.value ?? range?.distance?.value) || 0;
  const isGM = game.user?.isGM === true;
  const ended = areasEndedBy(sourceToken, definition, {hidden: isGM});
  const spells = spellAreasWithin(sourceToken, feet).filter(area => isGM || !areaHiddenFromPlayers(area) || (area.flag.sourceActorRef === sourceToken.actor?.uuid))
    .filter(area => !ended.some(({region}) => region.id === area.region.id));
  const names = areaChoiceNames(sourceToken, [...ended, ...spells]);
  return [
    ...ended.map(({region}) => ({value: `area:${region.id}`, intent: {dispelArea: {regionId: region.id}}, label: names.get(region.id)})),
    ...spells.map(({region, flag}) => ({value: `area:${region.id}`, intent: {dispelArea: {regionId: region.id}},
      label: game.i18n.format("WILDPATH.DISPEL.Option", {label: names.get(region.id), level: flag.castLevel})})),
    ...enchantedObjectsWithin(sourceToken, feet).filter(({token}) => isGM || (!token.hidden && (token.object?.visible !== false))).map(({token, item, effect}) => ({value: `object:${effect.uuid}`,
      intent: {dispelObject: {effectUuid: effect.uuid}}, label: game.i18n.format("WILDPATH.DISPEL.ObjectOption",
        {label: effect.name ?? "", item: item.name ?? "", holder: token.name ?? "", level: effect.flags.wildpath.enchantment.spellLevel})}))];
}

/**
 * Dispel Magic with no creature targeted: the magical effect its user picks among those in range of its Token
 * (2024: "one creature, object, or magical effect"): a lasting spell area, or a spell on an object (dispelChoices).
 * Returns the intent's `{dispelArea: {regionId}}` or `{dispelObject: {effectUuid}}`; null when there is none or it is
 * cancelled.
 */
async function chooseDispelTarget(sourceToken, definition, name) {
  const escape = foundry.utils.escapeHTML;
  const choices = dispelChoices(sourceToken, definition);
  if ( !choices.length ) {
    ui.notifications.warn(game.i18n.localize("WILDPATH.DISPEL.NoArea"));
    return null;
  }
  const options = choices.map(choice => `<option value="${escape(choice.value)}">${escape(choice.label)}</option>`).join("");
  const title = game.i18n.format("WILDPATH.DISPEL.Choose", {name});
  const answer = await foundry.applications.api.DialogV2.input({classes: ["wildpath", "themed", "theme-light"],
    window: {title}, content: `<select name="target" aria-label="${escape(title)}">${options}</select>`,
    ok: {label: game.i18n.localize("WILDPATH.PROMPT.Confirm")}, rejectClose: false});
  return choices.find(choice => choice.value === answer?.target)?.intent ?? null;
}

/**
 * The creature whose space an Action is used from (`actsFrom`): the only one there is, or the one its user picks, its own
 * space among them with `orSelf`. Undefined for its own space, null when there is none or it is cancelled.
 */
async function chooseActingOrigin(from, sourceToken, name) {
  const origins = actingOrigins(from, sourceToken, {user: game.user});
  if ( !origins.length && !from.orSelf ) {
    ui.notifications.warn(noticeText(game.i18n.format("WILDPATH.REFUSAL.NoOrigin", {name})));
    return null;
  }
  if ( (origins.length + (from.orSelf ? 1 : 0)) === 1 ) return origins[0];
  const escape = foundry.utils.escapeHTML;
  const options = [...(from.orSelf ? [["", game.i18n.localize("WILDPATH.ACTSFROM.Own")]] : []), ...origins.map(token => [token.id,
    game.i18n.format("WILDPATH.ACTSFROM.Option", {name: publicName(token).name ?? token.name ?? "", distance: Math.round(tokenDistance(sourceToken, token) ?? 0)})])];
  const title = game.i18n.format("WILDPATH.ACTSFROM.Choose", {name});
  const answer = await foundry.applications.api.DialogV2.input({classes: ["wildpath", "themed", "theme-light"], window: {title},
    content: `<select name="origin" aria-label="${escape(title)}">${options.map(([value, label]) => `<option value="${escape(value)}">${escape(label)}</option>`).join("")}</select>`,
    ok: {label: game.i18n.localize("WILDPATH.PROMPT.Confirm")}, rejectClose: false});
  if ( !answer ) return null;
  return origins.find(token => token.id === answer.origin);
}

/**
 * Whether an Action with no creature targeted is used anyway (Q167 (c)): true, "unseen" for an attack on a creature its
 * user can't see (2024: with Disadvantage), `area:<id>` for one of the lasting `areas` it can end from `sourceToken` (areasEndedBy), or null when not.
 */
async function askUntargeted(definition, name, areas, sourceToken) {
  const names = areas.length ? areaChoiceNames(sourceToken, areas) : null;
  const rolls = rollsWithoutTarget(definition);
  const text = rolls ? (areas.length ? "TextAreas" : "Text") : "AreaText";
  return foundry.applications.api.DialogV2.wait({classes: ["wildpath", "themed", "theme-light", "stacked-buttons"], rejectClose: false,
    window: {title: game.i18n.localize("WILDPATH.UNTARGETED.Title")}, position: {width: 400},
    content: `<p>${foundry.utils.escapeHTML(game.i18n.format(`WILDPATH.UNTARGETED.${text}`, {name}))}</p>`,
    buttons: [
      ...areas.map(({region}) => ({action: `area-${region.id}`, label: game.i18n.format("WILDPATH.UNTARGETED.Area", {label: names.get(region.id)}), callback: () => `area:${region.id}`})),
      {action: "roll", label: rolls ? "WILDPATH.UNTARGETED.Roll" : "WILDPATH.UNTARGETED.Elsewhere", callback: () => true},
      ...(definition.attack ? [{action: "unseen", label: "WILDPATH.UNTARGETED.Unseen", callback: () => "unseen"}] : []),
      {action: "cancel", label: "WILDPATH.UNTARGETED.Cancel", default: true, callback: () => null}
    ]});
}

/**
 * Aim an Action used on creatures while its user targets none (the action bar, a sheet or a hotbar macro): the next Tokens clicked are its targets, as
 * many as its configured definition takes (a higher slot's more). For one that can end an area or a spell on an object
 * instead, with one in range, a click on an empty space picks no creature, and that is asked next. An Action with other
 * targeting is used as it is.
 * @returns the intent's `targetRefs`, each with its share (`count`) of a repeatable Action's hits when all are given out;
 *   undefined when nothing is aimed, null when cancelled.
 */
async function aimTargets({definition, choices, actor, action, sourceToken, knockOut}) {
  const {canvas} = globalThis;
  if ( game.user?.targets?.size || !canvas?.ready || !sourceToken || (sourceToken.parent !== canvas.scene) ) return undefined;
  const actorSystem = foundryActorSystemSnapshot(actor);
  const chosen = choices ? resolveActionConfiguration({definition, actorSystem, choices}) : null;
  const aimed = chosen?.ok ? (chosen.configuration?.effectiveDefinition ?? definition) : definition;
  const {type, required, repeatable} = aimed.targeting ?? {};
  if ( (aimed.range?.type === "self") || !((type === "single") || ((type === "multiple") && required)) ) return undefined;
  // As the authority works them out.
  const policy = actionDefinitionToResolverInput(aimed, {actorSystem}).targeting?.refinementPolicy ?? {};
  const limit = value => ((value == null) ? null : Math.max(1, Math.floor(evaluateValueExpressionNumber(value, {actorSystem}, 1))));
  const count = (type === "single") ? (limit(policy.maxSelections) ?? 1) : limit(policy.maxSelections);
  const orDispel = Boolean(definition.ends?.areas) && (dispelChoices(sourceToken, definition).length > 0);
  const orArea = !orDispel && (areasEndedBy(sourceToken, aimed, {hidden: game.user?.isGM === true}).length > 0);
  const picked = await pickFoundryTargets({definition: aimed, sourceToken, tokens: () => canvas.tokens?.placeables ?? [], count,
    min: repeatable ? 1 : (limit(policy.minSelections) ?? 1), repeatable: repeatable === true, untargeted: orDispel || orArea || rollsWithoutTarget(definition),
    ...(orDispel ? {noneHint: "WILDPATH.AIM.ChooseOrEffect"}
      : orArea ? {noneHint: "WILDPATH.AIM.ChooseOrArea"} : {}),
    card: (token, hits) => [{kind: "name", text: action.name}, ...targetLines({actor, action, definition: aimed, castLevel: spentSlotLevel(chosen?.configuration),
      sourceToken, knockOut}, token.document, hits)]});
  if ( !picked ) return null;
  // Only those: a creature targeted another way meanwhile is not one of them.
  for ( const token of [...(game.user?.targets ?? [])] ) if ( !picked.has(token) ) token.setTarget(false, {releaseOthers: false});
  const shares = new Map([...picked].map(([token, times]) => [token.document.id, times]));
  const shared = repeatable && ([...picked.values()].reduce((sum, times) => sum + times, 0) === count);
  return foundryUserTargetRefs().map(ref => (shared ? {...ref, count: shares.get(ref.tokenId)} : ref));
}

/** Item types whose changes rebuild their creature's class records (G8). */

/**
 * The Item document subclass for the WildPath system.
 */
export default class WildPathItem extends Item {

  /**
   * What its rules and its Action read of its stage (or of the gear's that brought it) is written in here, from the stored
   * data: preparing it again after that gear changed gives the new stage's. So is the ability its owner raised with it.
   */
  prepareBaseData() {
    super.prepareBaseData();
    const stage = itemStage(this), raised = increasedAbilities(this);
    if ( !stage && !raised.length ) return;
    for ( const key of ["definition", "ruleElements"] ) {
      const stored = this._source.system[key];
      const read = withIncreasedAbility(stage ? withItemStage(stored, stage) : stored, raised);
      if ( read !== stored ) this.system[key] = read;
    }
  }

  /**
   * A spell cast from a scroll, held by gear or given by an Item's binding (a Luck Blade's Wish) needs no components
   * (`castFromItem`), one made before that rule too: Refresh items reaches none of them.
   * An unidentified magic item (`system.identified: false`) shows players only what it looks like: its unidentified
   * name and description, on its sheet, its rows and its Actions (theirs take its name too). The GM sees it all.
   */
  prepareDerivedData() {
    super.prepareDerivedData();
    const definition = this.system?.definition;
    const {grantedBy, grantedByEffect} = this.flags?.wildpath ?? {};
    const bound = grantedBy && grantedByEffect && definition?.tags?.includes("spell");
    if ( definition?.scroll || definition?.held || bound ) Object.assign(definition, castFromItem(definition));
    // A compendium's own copy waits until a creature has it.
    if ( this.actor && wantsSpellCatalog(this.system) ) {
      if ( globalThis.game?.ready ) void loadSpellCatalog();
      else globalThis.Hooks?.once?.("ready", () => void loadSpellCatalog());
    }
    if ( globalThis.game?.user?.isGM !== false ) return;
    const hidden = hiddenBy(this);
    if ( !hidden ) return;
    this.name = unidentifiedName(this);
    this.system.description = hidden._source.system.unidentified?.description ?? "";
  }

  /**
   * A Bastion facility joins its character's Bastion only when it may (applications/bastions.mjs): a special one by its
   * level and a free slot, a third or later basic one paid for. `options.wildpath.free` skips that (setting one up).
   */
  async _preCreate(data, options, user) {
    if ( (await super._preCreate(data, options, user)) === false ) return false;
    clearForeignFolder(this);
    // What it added to another creature is not this one's to lose, when it is deleted or its level undone.
    for ( const key of ["increases", "levelUps"] ) if ( this.flags?.wildpath?.[key] ) this.updateSource({[`flags.wildpath.${key}`]: null});
    // A subclass several classes may take follows one of its new creature's.
    if ( (this.type === "subclass") && this.actor ) {
      const items = [...this.actor.items];
      const follows = classToFollow(this.system, items.filter(item => item.type === "class").map(identifierOf),
        items.filter(item => item.type === "subclass").map(item => item.system.classIdentifier));
      if ( follows ) this.updateSource({system: subclassFollowing(this.system, follows)});
    }
    if ( (this.type === "facility") && this.actor && !options?.wildpath?.free && (user?.id === globalThis.game?.user?.id) ) {
      // One batch shares its options: what it admitted before this one counts toward the slots and the gold.
      options.wildpath ??= {};
      const admitted = admitFacility(this.actor, data, options.wildpath.facilityBatch ??= {special: 0, basic: 0, cost: 0});
      if ( !admitted.ok ) return false;
      // Its price rides on its own data until it exists (ids are assigned later), then is paid and cleared.
      if ( admitted.cost ) this.updateSource({"flags.wildpath.buildCost": {cost: admitted.cost, days: admitted.days}});
    }
    return undefined;
  }

  /**
   * A player's edit of what it does (its definition, its RuleElements) is refused: only a GM changes them. An edit adding
   * problems to its RuleElements, or leaving a spell choice that can't be read, is refused, with them in words (a macro's
   * too, not only a sheet's). So is a player taking off what holds itself to its creature (`refuseRemoval`).
   */
  async _preUpdate(changes, options, user) {
    if ( refusePlayerMechanics(this, changes, user) || refuseRemoval(this, user, {changes}) ) return false;
    if ( refuseBrokenRules(this, foundry.utils.getProperty(changes, "system.ruleElements")) ) return false;
    if ( refuseBrokenSpellChoice(this, foundry.utils.getProperty(changes, "flags.wildpath.spellChoice")) ) return false;
    // An Action's chat cards and windows say its label: a new name brings it along, unless it says something else on purpose.
    const label = foundry.utils.getProperty(changes, "system.definition.label") ?? this._source.system.definition?.label;
    if ( changes.name && label && this._source.name.startsWith(label) ) foundry.utils.setProperty(changes, "system.definition.label", changes.name);
    return super._preUpdate(changes, options, user);
  }

  /** What holds itself to its creature is not its player's to throw away (`refuseRemoval`). */
  async _preDelete(options, user) {
    if ( refuseRemoval(this, user) ) return false;
    return super._preDelete(options, user);
  }

  /**
   * A granted resource needs its pool on the Actor (`GrantResource`); the user who made the change stores it. A magic
   * item's Actions come with it.
   */
  _onCreate(data, options, userId) {
    super._onCreate(data, options, userId);
    if ( userId !== game.user.id ) return;
    // A built facility is paid for now that it exists (admitted in _preCreate).
    const build = this.flags?.wildpath?.buildCost;
    if ( build && this.actor ) void payFacility(this, build).finally(() => (this.actor.items.has(this.id) ? this.unsetFlag("wildpath", "buildCost") : null));
    // Its pools and class records are the Actor's to store, once per batch (WildPathActor#syncItemRecords).
    void this.#addGrantedActions();
    void this.#addTraining();
  }

  /**
   * Training a source expressly leaves with its creature (`flags.wildpath.trainingPermanent`), written into the
   * creature's own values. Other training (`flags.wildpath.training`) is worked out from its Items while they last.
   */
  async #addTraining() {
    const keys = this.flags?.wildpath?.trainingPermanent;
    if ( !this.actor || !Array.isArray(keys) || !keys.length ) return;
    const updates = traitUpdates(keys, this.actor.system);
    if ( Object.keys(updates).length ) await this.actor.update(updates);
  }

  /**
   * What hides an object from players hides its other Items too (a Dagger of Venom's thrown attack, a staff's spells):
   * their rows would name it. They grow through its stages with it.
   */
  _onUpdate(changed, options, userId) {
    super._onUpdate(changed, options, userId);
    const shared = [["identified", "unidentified"], ["stages", "stage"]].filter(keys => keys.some(key => changed.system?.[key] !== undefined)).flat();
    if ( (userId !== game.user.id) || (this.type !== "action") || !this.actor || options?.wildpath?.form || !shared.length ) return;
    const {system} = this.toObject();
    const updates = otherForms(this).map(({id}) => ({_id: id, system: Object.fromEntries(shared.map(key => [key, system[key]]))}));
    if ( updates.length ) void this.actor.updateEmbeddedDocuments("Item", updates, {wildpath: {form: true}});
  }

  /** The Actions an item brought with it go with it. */
  _onDelete(options, userId) {
    super._onDelete(options, userId);
    if ( (userId !== game.user.id) || !this.actor ) return;
    const granted = this.actor.items.filter(item => item.flags?.wildpath?.grantedBy === this.id).map(item => item.id);
    if ( granted.length ) void this.actor.deleteEmbeddedDocuments("Item", granted);
  }

  /**
   * A magic item's Actions (a wand's Fireball, `flags.wildpath.grants`: their ids) from the compendium it came from,
   * added to its owner and marked as brought by it.
   */
  async #addGrantedActions() {
    // Its own Actions carried with it (a Spell Scroll's), wherever it came from.
    const carried = this.flags?.wildpath?.grantedActions;
    if ( this.actor && Array.isArray(carried) && carried.length ) {
      await this.actor.createEmbeddedDocuments("Item", carried.map(action => foundry.utils.mergeObject(foundry.utils.deepClone(action),
        {"flags.wildpath.grantedBy": this.id})));
    }
    // Its bindings' Actions (an infusion's), as it reaches a new holder: V14 runs no _onCreate for effects made with it.
    if ( this.actor ) for ( const effect of this.effects ?? [] ) {
      if ( effect.flags?.wildpath?.enchantment?.grantedActions?.length ) await createEffectGrantedItems(effect, this.actor);
    }
    const ids = this.flags?.wildpath?.grants;
    const pack = this.actor && ids?.length ? foundry.utils.parseUuid(this._stats?.compendiumSource ?? "")?.collection : null;
    if ( !pack?.getDocuments ) return;
    const actions = await pack.getDocuments({_id__in: ids});
    if ( actions.length ) await this.actor.createEmbeddedDocuments("Item", actions.map(action => foundry.utils.mergeObject(action.toObject(),
      {"flags.wildpath.grantedBy": this.id, "_stats.compendiumSource": action.uuid})));
  }

  /** Whether its creature reads a Spell Scroll's spell: false when it can't, or its check fails (the scroll then crumbles). */
  async #readScroll(definition) {
    // Who may read one is the GM's setting; without a spellcasting ability, one anybody may read is cast with Intellect.
    const readers = globalThis.game?.settings?.get?.("wildpath", "scrollReaders") ?? "classList";
    const ability = spellcastingAbilityOf(this.actor) || ((readers === "anyone") ? SCROLL_ABILITY : null);
    const level = spellLevelOf(definition);
    if ( !ability ) {
      globalThis.ui?.notifications?.warn?.(noticeText(game.i18n.format("WILDPATH.SCROLL.CannotRead", {name: this.actor.name})));
      return false;
    }
    // 2024: "If the spell is on your class's spell list".
    if ( (readers === "classList") && (this.actor.type === "character") && !onSpellList(this.actor, definition) ) {
      globalThis.ui?.notifications?.warn?.(noticeText(game.i18n.format("WILDPATH.SCROLL.NotOnList", {name: this.actor.name})));
      return false;
    }
    if ( (level <= 0) || (level <= highestSpellLevel(this.actor)) ) return true;
    const total = countedRollTotal(await this.actor.rollTest?.({skill: "arcana", judged: true}));
    // A check closed unrolled (physical dice) is no failure: the scroll is kept, unread.
    if ( total == null ) return false;
    if ( total >= (10 + level) ) return true;
    globalThis.ui?.notifications?.warn?.(noticeText(game.i18n.format("WILDPATH.SCROLL.Lost", {name: this.name, dc: 10 + level})));
    await consumeScrollOf(this);
    return false;
  }

  /**
   * If this is an "action" Item owned by an Actor, declare an Action intent through the
   * authoritative multiplayer runtime. This is the canonical player-facing execution path -
   * it does not calculate rules itself, it only requests resolution (see `game.wildpath`,
   * registered by `registerFoundryV14MultiplayerResolution`).
   * @returns {Promise<boolean>}
   */
  /**
   * Use this Action. Its choices (a spell slot, a damage type) are asked first, with a preview, unless
   * `configuration` (`{choices}`) is given; the authority checks them like everything else. `controllerRef` names the
   * creature paying its controller costs (a vehicle's crew member, from its own action bar).
   */
  async use(options={}) {
    // Also called on an Action that is no Item (the Unarmed Strike), so the method is read from the prototype.
    const view = {};
    return usingAction(this.actor, async () => {
      try { return await WildPathItem.prototype._use.call(this, options, view); }
      finally {
        view.end?.();
        // After all it does, as a check may read them (Study); a refused or cancelled one keeps those chosen before it.
        letGoOfTargets(view);
      }
    });
  }

  /** What `use` does, counted as in use until it is declared or cancelled. `view.end` then ends looking from another space; `view.aimed` are the Tokens clicked for it, `view.used` those chosen before that it was used on. */
  async _use({configuration=null, controllerRef=null, aim=false, knockOut=false}={}, view={}) {
    if ( (this.type !== "action") || !this.actor ) return false;
    const runtime = globalThis.game?.wildpath;
    if ( typeof runtime?.executeActionIntent !== "function" ) {
      console.warn("Wild Path | Multiplayer action runtime is not registered; unable to use this Action.");
      globalThis.ui?.notifications?.error?.(globalThis.game?.i18n?.localize?.("WILDPATH.ITEM.RuntimeMissing"));
      return false;
    }
    // An unprepared spell is refused before its slot or area is asked (the authority refuses it too).
    if ( barredUnprepared(this) ) {
      globalThis.ui?.notifications?.warn?.(noticeText(globalThis.game?.i18n?.format?.("WILDPATH.ITEM.NotPrepared", {name: this.name})));
      return false;
    }
    // So is one switched off, as a replaced cantrip is.
    const off = switchedOffReason(this);
    if ( off ) {
      globalThis.ui?.notifications?.warn?.(noticeText(globalThis.game?.i18n?.format?.(off, {name: this.name})));
      return false;
    }
    // An Action it can't pay for or its rules forbid is refused before any choice or area is asked, for the reason its
    // action bar button gives (the authority checks it again when it commits).
    const controller = controllerRef ? (globalThis.fromUuidSync?.(controllerRef) ?? null) : null;
    const i18n = globalThis.game?.i18n;
    // Its Token as the action bar takes it (the controlled one, else its first), for an eligible creature in its range.
    const sourceToken = globalThis.canvas?.tokens?.controlled?.find(token => token.actor === this.actor)?.document
      ?? this.actor.token ?? this.actor.getActiveTokens?.(false, true)?.[0] ?? null;
    const unavailable = actionUnavailableReason({actor: this.actor, action: this, controller, localize: key => i18n?.localize?.(key) ?? key,
      targetInRange: definition => eligibleTargetInRange(definition, sourceToken), place: placeContext(sourceToken)});
    if ( unavailable ) {
      globalThis.ui?.notifications?.warn?.(noticeText(i18n.format("WILDPATH.ITEM.Unavailable", {name: this.name,
        reason: i18n.format(unavailable.key, {...unavailable, by: unavailable.by ?? ""})})));
      return false;
    }
    // Another Action used while aiming is a change of mind: the half-chosen targets are not its own.
    cancelPicking();
    const built = buildFoundryActionUseIntent({actor: this.actor, action: this});
    if ( !built.ok ) {
      globalThis.ui?.notifications?.warn?.(noticeText(built.reason ?? globalThis.game?.i18n?.format?.("WILDPATH.ITEM.CannotUse", {name: this.name})));
      return false;
    }
    // Several Tokens and not one selected: which acts is asked before any choice or area (the authority refuses it too).
    if ( !built.intent.source.tokenId && (this.actor.getActiveTokens?.(false, true)?.length > 1) ) {
      globalThis.ui?.notifications?.warn?.(i18n?.localize?.("WILDPATH.REFUSAL.SeveralTokens"));
      return false;
    }
    const definition = actionDefinitionFromAction(this, {actorSystem: this.actor.system});
    // Search, Study, Influence: the skill is chosen first, and checked once the Action is taken.
    const test = definition.ok ? definition.definition?.metadata?.test : null;
    const skill = (test?.skills?.length > 1) ? await chooseTestSkill(this.actor, test.skills, this.name) : test?.skills?.[0] ?? null;
    if ( test?.skills?.length && !skill ) return false;
    // A table it draws (a Bag of Tricks): the result names the option its choice takes.
    const draw = definition.ok ? definition.definition?.draw : null;
    if ( !configuration && draw?.table && draw.choiceId ) {
      const table = await fromUuid(draw.table);
      const result = table ? (await table.draw({displayChat: true}))?.results?.[0] : null;
      const choice = (definition.definition.configuration ?? []).find(entry => entry.id === draw.choiceId);
      const option = (choice?.options ?? []).find(entry => (entry.id === result?.documentUuid) || (entry.label === result?.name));
      if ( option ) configuration = {choices: {[draw.choiceId]: option.id}};
    }
    if ( controllerRef ) built.intent.controllerRef = controllerRef;
    // Only a melee attack can, its own or one it uses: any other Action is used as ever.
    if ( knockOut && canKnockOut(definition.definition) ) built.intent.knockOut = true;
    if ( configuration ) built.intent.configuration = configuration;
    else if ( definition.ok && definition.definition?.configuration?.length ) {
      const choices = await promptActionConfiguration({definition: definition.definition, actorSystem: foundryActorSystemSnapshot(this.actor),
        name: this.name, concentration: concentrationName(this.actor),
        numbers: (chosen, castLevel) => actionNumbers(this.actor, chosen, this, {castLevel}),
        outcomes: (chosen, castLevel) => namedOutcomes({actor: this.actor, action: this, definition: chosen, castLevel, sourceToken, knockOut},
          [...(globalThis.game?.user?.targets ?? [])].map(token => token.document))});
      if ( choices === null ) return false;
      if ( choices ) built.intent.configuration = {choices};
    }
    // A creature its level is too low for is refused before a scroll is read (a failed check loses it) or a spot is clicked.
    if ( definition.ok && definition.definition?.summon?.counts ) {
      const {code} = resolveActionConfiguration({definition: definition.definition, actorSystem: foundryActorSystemSnapshot(this.actor),
        choices: built.intent.configuration?.choices ?? {}});
      if ( code === ACTION_CONFIGURATION_CODES.SUMMONS_NOTHING ) {
        globalThis.ui?.notifications?.warn?.(noticeText(refusalMessage({code})));
        return false;
      }
    }
    // Used from another creature's space, its own or a chosen option's `actsFrom`: whose is asked before anything is aimed there.
    const used = !definition.ok ? null : !built.intent.configuration?.choices ? definition.definition
      : (resolveActionConfiguration({definition: definition.definition, actorSystem: foundryActorSystemSnapshot(this.actor),
        choices: built.intent.configuration.choices}).configuration?.effectiveDefinition ?? definition.definition);
    const origin = used?.actsFrom ? await chooseActingOrigin(used.actsFrom, sourceToken, this.name) : undefined;
    if ( origin === null ) return false;
    if ( origin ) {
      if ( used.actsFrom.sight !== "own" ) view.end = lookFrom(origin, this.actor);
      built.intent.actFrom = {tokenId: origin.id};
      built.intent.source = {tokenId: sourceToken.id, tokenRef: sourceToken.uuid, sceneId: sourceToken.parent?.id ?? null};
    }
    const measured = standingFrom(sourceToken, origin);
    // Aimed once its slot is chosen, as a higher one can reach more creatures.
    view.sourceToken = sourceToken;
    if ( aim && definition.ok ) {
      const targetRefs = await aimTargets({definition: definition.definition, choices: built.intent.configuration?.choices, actor: this.actor, action: this, knockOut,
        sourceToken: measured});
      if ( targetRefs === null ) return false;
      if ( targetRefs ) {
        built.intent.targetRefs = targetRefs;
        view.aimed = [...game.user.targets];
      }
    }
    // Nobody targeted: the creature may be invisible, or there is no map, so its user is asked before anything is spent.
    // So is which lasting area in range it ends, when it can end one (Disintegrate at a Wall of Force).
    const endable = (definition.ok && !built.intent.targetRefs?.length && !definition.definition.ends?.areas)
      ? areasEndedBy(measured, used, {hidden: globalThis.game?.user?.isGM === true}) : [];
    if ( definition.ok && !built.intent.targetRefs?.length && (endable.length || rollsWithoutTarget(definition.definition)) ) {
      const untargeted = await askUntargeted(definition.definition, this.name, endable, measured);
      const area = endable.find(({region}) => untargeted === `area:${region.id}`);
      if ( !area && ![true, "unseen"].includes(untargeted) ) return false;
      built.intent.untargeted = area ? true : untargeted;
      if ( area ) {
        built.intent.dispelArea = {regionId: area.region.id};
        built.intent.source = {tokenId: sourceToken.id, tokenRef: sourceToken.uuid, sceneId: sourceToken.parent?.id ?? null};
      }
    }
    // With no GM connected, what needs one is refused before a scroll is read or a spot is clicked (the authority refuses it too).
    if ( (globalThis.game?.users?.activeGM === null)
      && !(await foundryCanCommitLocallyForIntent({intent: built.intent, userId: globalThis.game.user?.id})) ) {
      globalThis.ui?.notifications?.warn?.(noticeText(refusalMessage({code: MULTIPLAYER_AUTHORITY_CODES.AUTHORITY_UNAVAILABLE})));
      return false;
    }
    // A Spell Scroll (helpers/spell-scrolls.mjs): a creature that casts no spells can't read it; above its highest level
    // it rolls Arcana (the owner's rule), DC 10 + the spell's level, and a failure loses the spell (the scroll crumbles).
    if ( definition.ok && definition.definition?.scroll && !(await this.#readScroll(definition.definition)) ) return false;
    // Moving its lasting area (Moonbeam's Magic action): the new spot is placed with the area's own shape and size.
    const moving = definition.ok ? definition.definition?.moveArea : null;
    if ( moving?.detach && sourceToken ) built.intent.source = {tokenId: sourceToken.id, tokenRef: sourceToken.uuid, sceneId: sourceToken.parent?.id ?? null};
    else if ( moving ) {
      const own = sourceToken?.parent ? areasLeftBy(sourceToken.parent, {of: moving.of, actorRef: this.actor.uuid}) : [];
      if ( !own.length || !globalThis.canvas?.ready ) {
        globalThis.ui?.notifications?.warn?.(globalThis.game.i18n.localize("WILDPATH.AREA.NothingToMove"));
        return false;
      }
      // `each`: every one it left, in turn, the one moving shown where it is (a Ring of Shooting Stars' spheres).
      const moves = [];
      for ( const found of moving.each ? own : own.slice(0, 1) ) {
        const area = await placeFoundryArea({sourceToken, definition: {targeting: {type: "area"}, area: areaOfFlag(found.flag)},
          marked: moving.each ? found.flag.fields : []});
        if ( !area ) return false;
        moves.push({regionId: found.region.id, points: area.points});
      }
      built.intent.area = {points: moves[0].points, ...(moving.each ? {moves} : {})};
      built.intent.source = {tokenId: sourceToken.id, tokenRef: sourceToken.uuid, sceneId: sourceToken.parent?.id ?? null};
    }
    // An area is placed on the canvas first; the authority derives its fields and targets from these clicks.
    if ( definition.ok && (definition.definition?.targeting?.type === "area") ) {
      if ( !sourceToken || !globalThis.canvas?.ready ) {
        globalThis.ui?.notifications?.warn?.(globalThis.game.i18n.localize("WILDPATH.AREA.NoToken"));
        return false;
      }
      // Its size as chosen (Confusion's radius grows with the slot): the configured definition, else its own.
      const chosen = built.intent.configuration?.choices ? resolveActionConfiguration({definition: definition.definition,
        actorSystem: foundryActorSystemSnapshot(this.actor), choices: built.intent.configuration.choices}) : null;
      const placing = chosen?.ok ? (chosen.configuration?.effectiveDefinition ?? definition.definition) : definition.definition;
      const area = areaClickCount(placing) ? await placeFoundryArea({definition: placing, sourceToken: measured}) : {points: []};
      if ( !area ) return false;
      // Several areas from one use (`count`): each other one placed in turn, those already placed shown.
      const fieldsAt = points => foundryAreaFootprint({definition: placing, sourceToken: measured, points}).footprint?.fields ?? [];
      const marked = (areaPlacementCount(placing) > 1) ? fieldsAt(area.points) : [];
      for ( let more = areaPlacementCount(placing) - 1; more > 0; more-- ) {
        const next = await placeFoundryArea({definition: placing, sourceToken: measured, marked});
        if ( !next ) return false;
        marked.push(...fieldsAt(next.points));
        (area.more ??= []).push(next.points);
      }
      built.intent.area = area;
      built.intent.source = {tokenId: sourceToken.id, tokenRef: sourceToken.uuid, sceneId: sourceToken.parent?.id ?? null};
    }
    // Dispel Magic with no creature targeted ends a lasting spell area or a spell on an object instead, chosen in range.
    if ( definition.ok && definition.definition?.ends?.areas && !(globalThis.game?.user?.targets?.size) ) {
      const chosen = await chooseDispelTarget(measured, definition.definition, this.name);
      if ( !chosen ) return false;
      Object.assign(built.intent, chosen);
      built.intent.source = {tokenId: sourceToken.id, tokenRef: sourceToken.uuid, sceneId: sourceToken.parent?.id ?? null};
    }
    // A teleport lands where its creature's player clicks (Misty Step), unless it goes to a marked place.
    const teleport = definition.ok ? definition.definition?.teleport : null;
    if ( teleport && !teleport.to ) {
      if ( !sourceToken || !globalThis.canvas?.ready || (sourceToken.parent !== globalThis.canvas.scene) ) {
        globalThis.ui?.notifications?.warn?.(globalThis.game.i18n.localize("WILDPATH.TELEPORT.NoToken"));
        return false;
      }
      const landing = await placeFoundryTeleport({sourceToken, distance: Number(teleport.distance) || 0});
      if ( !landing ) return false;
      built.intent.teleport = {point: landing.points[0]};
      built.intent.source = {tokenId: sourceToken.id, tokenRef: sourceToken.uuid, sceneId: sourceToken.parent?.id ?? null};
    }
    // A jump lands where its player clicks; without a cost it is only that move.
    const jump = definition.ok ? definition.definition?.metadata?.jump : null;
    let landing = null;
    if ( jump ) {
      if ( !sourceToken || !globalThis.canvas?.ready || (sourceToken.parent !== globalThis.canvas.scene) ) {
        globalThis.ui?.notifications?.warn?.(i18n.localize("WILDPATH.JUMP.NoToken"));
        return false;
      }
      landing = await chooseJump(sourceToken, jump);
      if ( !landing ) return false;
      if ( !jump.feet ) return jumpTo(sourceToken, landing, jump);
      built.intent.source = {tokenId: sourceToken.id, tokenRef: sourceToken.uuid, sceneId: sourceToken.parent?.id ?? null};
    }
    // An aimed push lands its one targeted creature where its user clicks (Telekinesis), or its user on a self-targeted one.
    const aimed = definition.ok ? definition.definition?.push : null;
    if ( aimed?.choose ) {
      const targets = [...(globalThis.game?.user?.targets ?? [])].map(target => target.document ?? target);
      const targetToken = (definition.definition.targeting?.type === "self") ? sourceToken : ((targets.length === 1) ? targets[0] : null);
      if ( !sourceToken || !targetToken || !globalThis.canvas?.ready || (targetToken.parent !== globalThis.canvas.scene) ) {
        globalThis.ui?.notifications?.warn?.(globalThis.game.i18n.localize("WILDPATH.PUSH.NoTarget"));
        return false;
      }
      const landing = await placeFoundryPush({targetToken, sourceToken: measured, definition: definition.definition});
      if ( !landing ) return false;
      built.intent.push = {point: landing.points[0]};
      built.intent.source = {tokenId: sourceToken.id, tokenRef: sourceToken.uuid, sceneId: sourceToken.parent?.id ?? null};
    }
    // A summon's creatures appear where the caster clicks; without a Token on the canvas the authority places them.
    // One risen from the killed (`fromKilled`) appears where each corpse lies: nothing to click.
    const summon = (definition.ok && !definition.definition?.summon?.fromKilled) ? definition.definition?.summon : null;
    const summoner = summon ? sourceToken : null;
    if ( summoner && globalThis.canvas?.ready && (summoner.parent === globalThis.canvas.scene) ) {
      // One click for each that comes with what was chosen: the creature, and the slot (Animate Dead's two more a level).
      const {choices} = built.intent.configuration ?? {};
      const {configuration} = choices ? resolveActionConfiguration({definition: definition.definition, actorSystem: foundryActorSystemSnapshot(this.actor), choices}) : {};
      const placing = configuration?.effectiveDefinition ?? definition.definition;
      const picked = configuration?.choices?.find(({id}) => id === summon.choiceId);
      const count = summonedCount({definition: placing, ref: summon.actorRef ?? picked?.value ?? picked?.optionId, castingLevel: configuration?.castingLevel, caster: this.actor});
      const placed = await placeFoundrySummons({definition: placing, sourceToken: summoner, count: Math.max(1, Math.min(count, 20))});
      if ( !placed ) return false;
      built.intent.summon = placed;
      // Placed around this Token, so it is the Action's source too: the authority does not resolve it from another.
      built.intent.source = {tokenId: summoner.id, tokenRef: summoner.uuid, sceneId: summoner.parent?.id ?? null};
    }
    // Those of an Action on creatures, itself or by one it uses (True Strike); any other never read them, so they wait for the next.
    const targeted = (["single", "multiple"].includes(used?.targeting?.type) || used?.uses?.length) ? [...(globalThis.game?.user?.targets ?? [])] : [];
    const declared = await runtime.executeActionIntent(built.intent);
    if ( declared.ok ) Object.assign(view, {used: targeted, resolutionId: declared.resolutionId});
    if ( !declared.ok ) {
      globalThis.ui?.notifications?.warn?.(noticeText(refusalMessage(declared)));
    }
    if ( declared.ok && landing ) return jumpTo(sourceToken, landing, jump);
    if ( declared.ok && skill ) {
      // A skill its test finds with (Search's Perception) also finds the hidden whose DC it meets: the GM searches from
      // the card this Action's check rolled, spoken by its Token.
      // One of `findsAreas` finds hidden areas only (Study's Investigation), and one that `disarms` ends the trap beside it.
      const search = (test.finds ?? []).includes(skill) || ((test.findsAreas ?? []).includes(skill) && "areas") || (test.disarms && "disarm");
      const token = search ? sourceToken : null;
      // A check that finds nothing is about the creatures targeted (Actor#rollTest), so it was used on them.
      if ( !search ) view.used = [...(globalThis.game?.user?.targets ?? [])];
      const result = await this.actor.rollTest?.({skill, ...(token ? {search, token} : {})});
      if ( result?.messageId && token ) await searchHidden(result.messageId);
    }
    return declared.ok === true;
  }
}
