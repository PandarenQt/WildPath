import {scrollItemData} from "../helpers/spell-scrolls.mjs";
import {realGapNotes} from "../helpers/conversion-notes.mjs";
import {buyPrice, craftingPlanOf, giveItem, isObject, spendGold, writeInOrder} from "../helpers/crafting.mjs";
import {itemStage, stageNames, withItemStage} from "../helpers/item-stages.mjs";
import {checkFromFields, checkText, clearUsedUp, componentsFrom, componentsText, recipeFromFields, rollCheck} from "../helpers/recipes.mjs";
import {partyMembers} from "./party-rest.mjs";
import {DAMAGE_TYPES, damageTypeKey} from "../helpers/damage-type-label.mjs";
import {AREA_ENDS_WHEN, AREA_PERSISTENCE_EVENTS, AREA_WALL_SENSES, CREATURE_SIZE_ORDER, CUSTOM_EFFECT_DURATION_UNITS, CUSTOM_EFFECT_EXPIRY_EVENTS, LONG_USE_UNITS, validateActionDefinition} from "../helpers/action-definitions.mjs";
import {longUseText, summarizeActionDefinition} from "../helpers/action-definition-summary.mjs";
import {ACTION_TEMPLATES, AREA_SHAPES, EFFECT_ENDINGS, SPELL_SCHOOLS, SUMMON_BONUSES, SUMMON_ENDINGS, addBuilderRow, applyActionTemplate, builderGaps, builderIssues, builderToDefinition,
  definitionToBuilder, removeBuilderRow, withBuilderDraft} from "../helpers/action-builder.mjs";
import {WEAPON_USE, giveActions} from "../helpers/builder-follow-ups.mjs";
import {advancementProblems, undoableLevel, WEAPONS} from "../helpers/level-up.mjs";
import {ACTING_BONDS} from "../helpers/acting-origin.mjs";
import {SPELL_SWAPS} from "../helpers/spellcasting.mjs";
import {ALIGNMENT_WORDS, alignmentKey} from "../helpers/creature-facts.mjs";
import {addRule, CREATURE_TYPE_IDS, removeRule, rowsToRules, standingRules} from "../helpers/rule-builder.mjs";
import {offersReaction, ownReactionRule, runsByItself, withoutOwnReaction} from "../helpers/trigger-builder.mjs";
import {ruleProblems} from "../helpers/rule-guard.mjs";
import {attunementRequirements, unidentifiedName} from "../helpers/effect-sources.mjs";
import {ATTUNEMENT_STATES, normalizeRuleElementType} from "../helpers/rule-elements.mjs";
import {gearFacts, itemActionLines} from "./action-facts.mjs";
import {RULE_ROWS_TEMPLATE, ruleButtonPath, ruleRowsContext, targetChecks} from "./rule-rows.mjs";
import {KeepsTyping, nameInnerControls, restoreBlankNumbers} from "./sheet-form.mjs";
import {previewAction} from "../helpers/action-preview.mjs";
import {actionCombatStatistics, resolveActorCheckStatistic} from "../helpers/combat-statistics.mjs";
import {foundryActorSystemSnapshot} from "../adapters/foundry-v14-actor-system-adapter.mjs";
import {noticeText} from "../helpers/gm-notice.mjs";
import {FACILITY_SQUARES} from "../helpers/bastions.mjs";
import {AMMUNITION_KINDS} from "../adapters/foundry-v14-ammunition.mjs";
import {surfaceChoices} from "../helpers/surfaces.mjs";

const {HandlebarsApplicationMixin} = foundry.applications.api;
const {ItemSheetV2} = foundry.applications.sheets;


/** A casting class's tables by level (`system.spellcasting`). A subclass's cantrips and spells come from its advancement. */
const SPELL_TABLES = Object.freeze({class: ["prepared", "cantrips", "spellbook"], subclass: ["prepared"]});

/** "2 Frost Gland, 1 Ember". */
const listed = components => componentsText(components).replaceAll("\n", ", ");
/** What a recipe asks besides days and gold, a line each. */
const recipeLines = recipe => [recipe?.components && game.i18n.format("WILDPATH.RECIPE.Components", {components: listed(recipe.components)}),
  recipe?.check && game.i18n.format("WILDPATH.RECIPE.Check", {check: checkText(recipe.check), dc: recipe.check.dc})].filter(Boolean);

/** The common actions another Action may use, by what `common:<id>` names, with their names. */
const USED_COMMON = Object.freeze({unarmed: "UnarmedStrike", opportunity: "OpportunityAttack", grapple: "Grapple", shove: "Shove", push: "Push", dash: "Dash", disengage: "Disengage",
  dodge: "Dodge", hide: "Hide", help: "Help", stand: "Stand", jump: "Jump"});

/** A copy of an Action, as Item data something else carries (gear, an effect) and gives its creature. */
function carriedAction(document) {
  const {_id, folder, sort, ownership, _stats, ...action} = document.toObject();
  const {grantedBy, grantedByEffect, ...flags} = action.flags?.wildpath ?? {};
  // Its id is how a removal finds it again on the creature; one never saved from the Builder has none yet.
  const definition = {...action.system.definition, id: action.system.definition?.id || `action:${document.id}`};
  return {...action, system: {...action.system, definition}, flags: {...action.flags, wildpath: flags}};
}

/** What a document's UUID is called, when it resolves here. */
function documentName(uuid) {
  try { return foundry.utils.fromUuidSync(uuid, {strict: false})?.name ?? null; }
  catch { return null; } // text that is not a UUID
}

const choices = (values, prefix) => Object.fromEntries(values.map(value => [value, `${prefix}${value || "NotSet"}`]));

/**
 * The WildPath ItemSheet. An Action is built on the Builder tab (homebrew-content-builder.md, second slice): plain
 * fields that write into its definition, checked by the engine's validator before anything is saved. Every Item's
 * RuleElements are rows on the Rules tab (third slice). The Advanced tab keeps the JSON editors, and an invalid draft
 * on any tab stays on the sheet with its errors and is not saved. Those tabs are the GM's: a player's sheet is the Item to
 * read, its text under what an Action does with its creature's numbers.
 */
export default class WildPathItemSheet extends KeepsTyping(HandlebarsApplicationMixin(ItemSheetV2)) {

  /** @override */
  static DEFAULT_OPTIONS = {
    classes: ["wildpath", "sheet", "item", "themed", "theme-light"],
    position: {width: 620, height: 720},
    window: {resizable: true},
    form: {submitOnChange: true},
    actions: {
      builderAdd: WildPathItemSheet.#onBuilderAdd,
      builderRemove: WildPathItemSheet.#onBuilderRemove,
      builderTemplate: WildPathItemSheet.#onBuilderTemplate,
      builderPick: WildPathItemSheet.#onBuilderPick,
      builderGive: WildPathItemSheet.#onBuilderGive,
      builderTest: WildPathItemSheet.#onBuilderTest,
      ruleAdd: WildPathItemSheet.#onRuleAdd,
      ruleRemove: WildPathItemSheet.#onRuleRemove,
      makeScroll: WildPathItemSheet.#onMakeScroll,
      craft: WildPathItemSheet.#onCraft,
      buy: WildPathItemSheet.#onBuy,
      undoLevel: WildPathItemSheet.#onUndoLevel,
      grantedRemove: WildPathItemSheet.#onGrantedRemove
    }
  };

  /** @override */
  static PARTS = {
    header: {template: "systems/wildpath/templates/item/header.hbs"},
    tabs: {template: "templates/generic/tab-navigation.hbs"},
    builder: {template: "systems/wildpath/templates/item/builder.hbs", templates: [RULE_ROWS_TEMPLATE], scrollable: [""]},
    rules: {template: "systems/wildpath/templates/item/rules.hbs", templates: [RULE_ROWS_TEMPLATE], scrollable: [""]},
    test: {template: "systems/wildpath/templates/item/test.hbs", templates: ["systems/wildpath/templates/apps/resolution-detail.hbs"],
      scrollable: [""]},
    advanced: {template: "systems/wildpath/templates/item/advanced.hbs", scrollable: [""]},
    description: {template: "systems/wildpath/templates/item/description.hbs"}
  };

  /** @override */
  static TABS = {
    sheet: {tabs: [{id: "builder", label: "WILDPATH.ITEMSHEET.Tab.builder"}, {id: "rules", label: "WILDPATH.ITEMSHEET.Tab.rules"},
      {id: "test", label: "WILDPATH.ITEMSHEET.Tab.test"}, {id: "advanced", label: "WILDPATH.ITEMSHEET.Tab.advanced"}, {id: "description", label: "WILDPATH.ITEMSHEET.Tab.description"}],
    initial: "builder"}
  };

  /**
   * Drafts kept across renders until they are fixed: `definition`, `ruleElements`, `advancement` (JSON) and the
   * SPELL_TABLES (`{text, errors}`), and `builder` and `rules` (rows, `{values, errors, issues}`).
   */
  #drafts = {};
  /** Whether the sheet was last drawn with a draft. */
  #drafted = false;

  /** The Test tab's sample target and d20, and its last preview (`previewAction`). */
  #test = {ac: 13, health: 30, saveBonus: 0, d20: 10, result: null};

  /** Whether this user may change what the Item does: only a GM (owner's decision, 2026-10-30; the Item refuses it too). */
  get #mechanicsEditable() {
    return this.isEditable && (game.user?.isGM === true);
  }

  /** Its title follows the name shown: identifying it changes that without a new `name`, the one change Foundry looks for. */
  _configureRenderOptions(options) {
    super._configureRenderOptions(options);
    if ( this.hasFrame ) options.window = {...options.window, title: this.title};
  }

  /** @override */
  _onRender(context, options) {
    super._onRender(context, options);
    nameInnerControls(this.element);
    // Foundry keeps a part it no longer renders: a sheet open while its Item is hidden would go on showing it.
    for ( const id of this.#withoutTabs ) this.element.querySelector(`[data-application-part=${id}]`)?.remove();
  }

  /**
   * The pools its Actions can name: those its creature's Items grant (worn and attuned or not) and those it has, or, in no
   * creature's hands, those it grants itself: each id with its pool's name.
   */
  get #poolNames() {
    const {actor} = this.item;
    const granted = [this.item, ...(actor?.items ?? [])].flatMap(item => (item.system.ruleElements ?? [])
      .filter(rule => normalizeRuleElementType(rule?.type) === "GrantResource")
      .map(rule => ({id: String(rule.data?.resourceId ?? rule.data?.resource ?? rule.data?.id ?? rule.id).replaceAll("{item}", item.id), label: rule.data?.label})));
    const own = actor?.system.pools ?? [];
    const names = new Map();
    // A pool's own name comes before that of another which pays for it.
    for ( const {id, label} of [...granted, ...own, ...own.flatMap(pool => (pool.pays ?? []).map(id => ({id, label: pool.label})))] ) {
      if ( !names.get(id) ) names.set(id, label);
    }
    return names;
  }

  get #pools() {
    return [...this.#poolNames.keys()];
  }

  /**
   * What the Builder lists as wrong with a definition; a blank id is filled as it is saved, and its creature's pools and
   * other Items, which may offer it as a reaction, are known.
   */
  #issuesOf(definition) {
    const id = definition.id || this.#builderOptions.fallbackId;
    const offered = (this.item.system.ruleElements ?? []).some(runsByItself)
      || [...(this.item.actor?.items ?? [])].some(item => (item.system.ruleElements ?? []).some(rule => offersReaction(rule, id)));
    return builderIssues({...definition, id}, {pools: this.item.actor ? this.#pools : null, offered});
  }

  /** Options the builder reads formulas and fills defaults with. */
  get #builderOptions() {
    return {abilities: Object.keys(CONFIG.WILDPATH.ABILITIES), conditions: Object.keys(CONFIG.WILDPATH.CONDITIONS),
      fallbackId: `action:${this.item.id}`, nameOf: documentName,
      localize: text => (text.startsWith("WILDPATH.") ? game.i18n.localize(text) : text)};
  }

  /* -------------------------------------------- */

  /** Whether this user sees only what the Item looks like: a player's sheet of an unidentified one, or of what it granted. */
  get #lookOnly() {
    return !game.user?.isGM && (unidentifiedName(this.item) !== null);
  }

  /** The tabs it has not: only an Action has a Builder and a Test tab, and only the GM builds. */
  get #withoutTabs() {
    if ( !game.user?.isGM ) return ["builder", "rules", "test", "advanced"];
    return (this.item.type === "action") ? [] : ["builder", "test"];
  }

  /** @override */
  _configureRenderParts(options) {
    const parts = super._configureRenderParts(options);
    for ( const id of this.#withoutTabs ) delete parts[id];
    return parts;
  }

  /** @override */
  _getTabsConfig(group) {
    const config = super._getTabsConfig(group);
    const without = this.#withoutTabs;
    if ( (group !== "sheet") || !without.length ) return config;
    const tabs = config.tabs.filter(tab => !without.includes(tab.id));
    return {...config, tabs, initial: tabs[0].id};
  }

  /** @override */
  _prepareTabs(group) {
    const config = this._getTabsConfig(group);
    if ( config && !config.tabs.some(tab => tab.id === this.tabGroups[group]) ) this.tabGroups[group] = config.initial;
    return super._prepareTabs(group);
  }

  /** @override */
  async _preparePartContext(partId, context, options) {
    context = await super._preparePartContext(partId, context, options);
    if ( context.tabs?.[partId] ) context.tab = context.tabs[partId];
    return context;
  }

  /* -------------------------------------------- */

  /**
   * Modifier `domains` is a SetField edited as a comma-separated list. Modifier fields are written as
   * `system.modifiers.<index>.<field>`, which V14 drops for ArrayFields, so they are folded into the whole array.
   * The Builder and the JSON editors are read and validated here; only a valid definition reaches the document.
   * @inheritDoc
   */
  _processFormData(event, form, formData) {
    restoreBlankNumbers(form, formData.object);
    const submitData = super._processFormData(event, form, formData);
    const modifiers = submitData.system?.modifiers;
    if ( modifiers && !Array.isArray(modifiers) ) {
      const stored = this.item.toObject(true).system.modifiers;
      for ( const [index, changes] of Object.entries(modifiers) ) {
        if ( stored[Number(index)] ) Object.assign(stored[Number(index)], changes);
      }
      submitData.system.modifiers = stored;
    }
    for ( const modifier of submitData.system?.modifiers ?? [] ) {
      if ( typeof modifier.domains === "string" ) {
        modifier.domains = modifier.domains.split(",").map(d => d.trim()).filter(d => d);
      }
    }
    const drafts = submitData.wildpath ?? {};
    delete submitData.wildpath;
    if ( this.item.type === "action" ) {
      const definition = this.#definitionFromBuilder(drafts.builder) ?? this.#definitionFromJson(drafts.definitionJson);
      if ( definition ) foundry.utils.setProperty(submitData, "system.definition", this.#replacement(definition));
    }
    const ruleElements = this.#rulesFromRows(drafts.rules) ?? this.#listFromJson("ruleElements", drafts.ruleElementsJson, ruleProblems);
    if ( ruleElements ) foundry.utils.setProperty(submitData, "system.ruleElements", ruleElements);
    const advancement = this.#listFromJson("advancement", drafts.advancementJson, parsed => advancementProblems(parsed,
      {...this.#builderOptions, skills: Object.keys(CONFIG.WILDPATH.SKILLS), ruleElements: ruleElements ?? this.item.toObject(true).system.ruleElements})
      .map(({key, data}) => game.i18n.format(`WILDPATH.ITEMSHEET.Advancement.${key}`, data)));
    if ( advancement ) foundry.utils.setProperty(submitData, "system.advancement", advancement);
    if ( typeof drafts.classIdentifiers === "string" ) foundry.utils.setProperty(submitData, "system.classIdentifiers",
      drafts.classIdentifiers.split(",").map(entry => entry.trim()).filter(Boolean));
    if ( typeof drafts.stages === "string" ) foundry.utils.setProperty(submitData, "system.stages", drafts.stages.split(",").map(entry => entry.trim()).filter(Boolean));
    for ( const [key, read] of [["recipe", recipeFromFields], ["harvest", checkFromFields]] ) {
      if ( !drafts[key] ) continue;
      const next = read(drafts[key]);
      if ( foundry.utils.equals(next, this.item.toObject(true).system[key] ?? null) ) continue;
      foundry.utils.setProperty(submitData, `system.${key}`, next && foundry.data.operators.ForcedReplacement.create(next));
    }
    for ( const key of SPELL_TABLES[this.item.type] ?? [] ) {
      const table = this.#tableFromText(key, drafts.tables?.[key]);
      if ( table ) foundry.utils.setProperty(submitData, `system.spellcasting.${key}`, table);
    }
    return submitData;
  }

  /** The RuleElements the Rules tab's changed rows make, or null when they changed nothing or are kept as a draft. */
  #rulesFromRows(values) {
    if ( !values ) return null;
    const result = rowsToRules(values, this.item.toObject(true).system.ruleElements, {field: "wildpath.rules",
      abilities: this.#builderOptions.abilities, label: this.item.name});
    if ( result.errors.length ) {
      this.#drafts.rules = {values, errors: result.errors};
      return null;
    }
    if ( !result.changed ) {
      delete this.#drafts.rules;
      return null;
    }
    const issues = ruleProblems(result.ruleElements);
    if ( issues.length ) {
      this.#drafts.rules = {values, errors: [], issues};
      return null;
    }
    delete this.#drafts.rules;
    delete this.#drafts.ruleElements;
    return result.ruleElements;
  }

  /** The list (`ruleElements`, `advancement`) typed in its Advanced JSON editor, when it differs from the stored one and is valid. */
  #listFromJson(key, text, validate) {
    if ( typeof text !== "string" ) return null;
    const stored = JSON.stringify(this.item.toObject(true).system[key] ?? [], null, 2);
    if ( !this.#drafts[key] && (text.replace(/\r\n/g, "\n") === stored) ) return null;
    return this.#parseDraft(key, text, validate);
  }

  /** The spell table typed as numbers with commas, a level each from level 1, when it differs from the stored one and is valid. */
  #tableFromText(key, text) {
    if ( typeof text !== "string" ) return null;
    if ( !this.#drafts[key] && (text === this.item.toObject(true).system.spellcasting[key].join(", ")) ) return null;
    const cells = text.trim() ? text.split(",").map(cell => cell.trim()) : [];
    if ( (cells.length > 20) || cells.some(cell => !/^\d+$/.test(cell)) ) {
      this.#drafts[key] = {text, errors: [game.i18n.localize("WILDPATH.ITEMSHEET.SpellTables.Invalid")]};
      return null;
    }
    delete this.#drafts[key];
    return cells.map(Number);
  }

  /**
   * The edited definition replaces the stored one whole: keys it leaves out return to their initial value. Without
   * ForcedReplacement, V14 merges nested objects, so a key removed inside one (attack.properties) would survive.
   */
  #replacement(definition) {
    return foundry.data.operators.ForcedReplacement.create({...this.item.system.schema.fields.definition.getInitialValue(), ...definition});
  }

  /** The definition the Builder's changed fields make, or null when they changed nothing or are kept as a draft. */
  #definitionFromBuilder(values) {
    if ( !values ) return null;
    const result = builderToDefinition(values, this.item.toObject(true).system.definition, this.#builderOptions);
    if ( result.errors.length ) {
      this.#drafts.builder = {values, errors: result.errors};
      return null;
    }
    if ( !result.changed ) {
      delete this.#drafts.builder;
      return null;
    }
    if ( !validateActionDefinition(result.definition).ok ) {
      this.#drafts.builder = {values, errors: [], issues: this.#issuesOf(result.definition)};
      return null;
    }
    delete this.#drafts.builder;
    delete this.#drafts.definition;
    return result.definition;
  }

  /** The definition typed in the Advanced JSON editor, when it differs from the stored one and is valid. */
  #definitionFromJson(text) {
    if ( typeof text !== "string" ) return null;
    const stored = JSON.stringify(this.item.toObject(true).system.definition, null, 2);
    if ( !this.#drafts.definition && (text.replace(/\r\n/g, "\n") === stored) ) return null;
    return this.#parseDraft("definition", text, parsed => validateActionDefinition(parsed).errors
      ?.map(entry => `${entry.path}: ${entry.reason}`) ?? []);
  }

  /** A rejected draft changes nothing, so no update re-renders the sheet: render it to show the errors, and once more when it is set back to what is stored. */
  async _processSubmitData(event, form, submitData, options) {
    const result = await super._processSubmitData(event, form, submitData, options);
    if ( Object.keys(this.#drafts).length || this.#drafted ) await this.render();
    return result;
  }

  /** A parsed, valid draft, or null with the draft and its errors kept for the next render. */
  #parseDraft(key, text, validate) {
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch (error) {
      this.#drafts[key] = {text, errors: [error.message]};
      return null;
    }
    const errors = validate(parsed);
    if ( errors.length ) {
      this.#drafts[key] = {text, errors};
      return null;
    }
    delete this.#drafts[key];
    return parsed;
  }

  /* -------------------------------------------- */

  /** What the form's own fields (`wildpath.*`) hold now. */
  get #formValues() {
    return foundry.utils.expandObject(new foundry.applications.ux.FormDataExtended(this.form).object).wildpath;
  }

  /** Save a definition made by a Builder button, after folding in what the form holds now. */
  async #editDefinition(change) {
    const values = this.#formValues?.builder;
    const result = builderToDefinition(values, this.item.toObject(true).system.definition, this.#builderOptions);
    if ( result.errors.length ) return ui.notifications.warn("WILDPATH.BUILDER.FixFirst", {localize: true});
    const definition = change(result.definition);
    if ( !definition.id ) definition.id = this.#builderOptions.fallbackId;
    delete this.#drafts.builder;
    delete this.#drafts.definition;
    return this.item.update({system: {definition: this.#replacement(definition)}});
  }

  /** Add or remove a rule row: on the Rules tab (`item`), in an Action's custom effect (`effect:<index>`) or on what it summons (`summon`). */
  async #editRules(target, change) {
    const {list, path} = ruleButtonPath(target);
    if ( list !== "item" ) {
      const index = Number(list.split(":")[1]);
      return this.#editDefinition(definition => {
        if ( (list === "summon") && definition.summon ) definition.summon.rules = change(definition.summon.rules ?? [], path);
        const effect = definition.effects?.[index];
        if ( effect ) effect.ruleElements = change(effect.ruleElements ?? [], path);
        return definition;
      });
    }
    const values = this.#formValues?.rules;
    const result = rowsToRules(values, this.item.toObject(true).system.ruleElements, {field: "wildpath.rules",
      abilities: this.#builderOptions.abilities, label: this.item.name});
    if ( result.errors.length ) return ui.notifications.warn("WILDPATH.BUILDER.FixFirst", {localize: true});
    delete this.#drafts.rules;
    delete this.#drafts.ruleElements;
    return this.item.update({system: {ruleElements: change(result.ruleElements, path)}});
  }

  /**
   * Run the Action against the Test tab's sample target: the owner's own statistics (or a sample creature for an
   * unowned Action), fixed dice, and nothing committed.
   */
  static async #onBuilderTest() {
    const values = this.#formValues?.test ?? {};
    for ( const key of ["ac", "health", "saveBonus", "d20"] ) {
      if ( Number.isFinite(Number(values[key])) && (values[key] !== null) ) this.#test[key] = Number(values[key]);
    }
    const stored = this.item.toObject(true).system;
    const {definition, ruleElements} = withItemStage({definition: stored.definition, ruleElements: stored.ruleElements}, itemStage(this.item));
    const actor = this.item.actor;
    let actorSystem = null;
    const statistics = {};
    if ( actor ) {
      actorSystem = foundryActorSystemSnapshot(actor);
      const normalized = this.item.system.getActionDefinition().definition ?? definition;
      Object.assign(statistics, actionCombatStatistics(actor, normalized, {item: this.item}));
      if ( normalized.check ) {
        const bonus = resolveActorCheckStatistic(actor, {ability: normalized.check.ability ?? null, skill: normalized.check.skill ?? null, tool: normalized.check.tool ?? null});
        statistics.check = bonus ? {modifier: bonus.totalModifier} : {};
      }
    }
    this.#test.result = await previewAction(definition, {actorSystem, ruleElements, statistics, d20: this.#test.d20, label: this.item.name,
      target: {ac: this.#test.ac, health: this.#test.health, saveBonus: this.#test.saveBonus,
        name: game.i18n.localize("WILDPATH.TEST.Target")}});
    await this.render({parts: ["test"]});
  }

  static async #onRuleAdd(event, target) {
    await this.#editRules(target, (rules, path) => addRule(rules, "bonus", path));
  }

  /**
   * Craft this gear for a player's character (helpers/crafting.mjs): its coins pay for the materials, and it gains the
   * item; the chat says how many days of work it took. Its recipe (helpers/recipes.mjs) takes components and a check too.
   */
  static async #onCraft() {
    const {days, cost} = craftingPlanOf(this.item);
    await WildPathItemSheet.#payFor(this.item, (key, data) => game.i18n.format(`WILDPATH.CRAFT.${key}`, data),
      {days: longUseText({value: days, units: "days"}), cost}, this.item.system.recipe ?? null);
  }

  /** Foundry disables every control of a sheet it can't edit; these change a character, not the compendium's item. */
  _toggleDisabled(disabled) {
    super._toggleDisabled(disabled);
    for ( const button of this.element.querySelectorAll('[data-action="craft"], [data-action="buy"], [data-action="makeScroll"]') ) button.disabled = false;
  }

  /** Buy this gear for a player's character: its coins pay the price, and it gains the item. */
  static async #onBuy() {
    const cost = buyPrice(this.item);
    if ( !(cost > 0) ) return ui.notifications.warn(noticeText(game.i18n.format("WILDPATH.BUY.NoPrice", {name: this.item.name})));
    // shortcut: only ammunition is priced by its stack (20 Arrows for 1 GP); anything else is bought one at a time.
    const stack = AMMUNITION_KINDS.includes(this.item.flags?.wildpath?.source?.subtype);
    await WildPathItemSheet.#payFor(this.item, (key, data) => game.i18n.format(`WILDPATH.BUY.${key}`, data),
      {cost, quantity: stack ? (Number(this.item.system.quantity) || 1) : 1});
  }

  /**
   * Ask which player's character pays `plan.cost` GP for a new `item`, and give it; `text(key, data)` words it. A `recipe` takes
   * its components as well, and its check first: a failed one makes nothing, and uses them and the gold up only when it `spoils`.
   */
  static async #payFor(item, text, plan, recipe=null) {
    const characters = partyMembers(game.actors);
    if ( !characters.length ) return;
    const answer = await foundry.applications.api.DialogV2.input({classes: ["wildpath", "themed", "theme-light"], window: {title: text("Title", {name: item.name})},
      content: `<p>${text("Plan", plan)}</p>${recipeLines(recipe).map(line => `<p>${foundry.utils.escapeHTML(line)}</p>`).join("")}<div class="form-group"><label for="wildpath-payer">${game.i18n.localize("WILDPATH.COMMON.Payer")}</label><select id="wildpath-payer" name="actor">${characters.map(actor =>
        `<option value="${actor.id}">${foundry.utils.escapeHTML(actor.name)}</option>`).join("")}</select></div>`, rejectClose: false});
    const actor = game.actors.get(answer?.actor ?? "");
    if ( !actor ) return;
    /** What it gives up, or null with the reason told. */
    const owed = () => {
      const {lacking, spent} = componentsFrom(actor, recipe);
      const coins = spendGold(actor.system.currency ?? {}, plan.cost);
      if ( !lacking.length && coins ) return {spent, coins};
      ui.notifications.warn(noticeText(lacking.length ? text("Lacks", {name: actor.name, components: listed(lacking)}) : text("TooPoor", {name: actor.name, cost: plan.cost})));
      return null;
    };
    let owes = owed();
    if ( !owes ) return;
    let failed = false;
    if ( recipe?.check ) {
      const total = await rollCheck(actor, recipe.check);
      if ( total === null ) return;
      failed = total < recipe.check.dc;
      // Its roll took a while: what it has is read again.
      owes = owed();
      if ( !owes ) return;
    }
    const say = key => ChatMessage.create({speaker: ChatMessage.getSpeaker({actor}), content: foundry.utils.escapeHTML(text(key, {name: actor.name, item: item.name, ...plan}))});
    if ( failed && !recipe.spoils ) return say("CheckFailed");
    try {
      await writeInOrder([...owes.spent, [actor, {"system.currency": owes.coins}], ...(failed ? [] : [() => giveItem(actor, item, plan.quantity)])]);
    } catch (error) {
      console.error(`Wild Path | paying for ${item.name} for ${actor.name} failed`, error);
      return ui.notifications.error(noticeText(text(error instanceof AggregateError ? "FailedUndo" : "Failed", {name: actor.name, item: item.name})));
    }
    await clearUsedUp(actor, owes.spent);
    await say(failed ? "Spoiled" : "Done");
  }

  /** Take back this class's last level (applications/level-up.mts). */
  static async #onUndoLevel() {
    if ( this.item.actor ) await (await import("./level-up.mjs")).undoLevel(this.item.actor, this.item);
  }

  /** A Spell Scroll of this spell, made in the Items directory (helpers/spell-scrolls.mjs). */
  static async #onMakeScroll() {
    const made = await Item.create(scrollItemData(this.item));
    if ( made ) ui.notifications.info(noticeText(game.i18n.format("WILDPATH.SCROLL.Made", {name: made.name})));
  }

  /**
   * An Action the GM drops on gear comes with it from then on: a copy in the gear's `grantedActions` (as a Spell Scroll's),
   * made on whoever gets the gear (WildPathItem#addGrantedActions), and now on the creature that has it. One dropped on a
   * custom effect of the Builder comes with that effect instead.
   * @override
   */
  async _onDropDocument(event, document) {
    const gives = event.target?.closest?.("[data-gives]");
    if ( gives && this.#mechanicsEditable && (document?.documentName === "Item") ) {
      await this.#giveActions(Number(gives.dataset.gives), [document]);
      return document;
    }
    if ( (this.item.type !== "gear") || !this.#mechanicsEditable || (document?.documentName !== "Item") ) return super._onDropDocument(event, document);
    if ( document.type !== "action" ) {
      ui.notifications.warn(noticeText(game.i18n.format("WILDPATH.ITEMSHEET.GrantedNotAction", {name: document.name})));
      return null;
    }
    const entry = carriedAction(document);
    await this.item.update({"flags.wildpath.grantedActions": [...(this.item.flags?.wildpath?.grantedActions ?? []), entry]});
    await this.item.actor?.createEmbeddedDocuments("Item", [{...entry, flags: {...entry.flags, wildpath: {...entry.flags.wildpath, grantedBy: this.item.id}}}]);
    return document;
  }

  /** Take an Action out of what this gear brings, and off the creature that has the gear. */
  static async #onGrantedRemove(event, target) {
    const carried = this.item.flags?.wildpath?.grantedActions ?? [];
    const removed = carried[Number(target.dataset.index)];
    if ( !removed ) return;
    const kept = carried.filter(entry => entry !== removed);
    const brought = [...(this.item.actor?.items ?? [])].filter(({flags, system}) => (flags?.wildpath?.grantedBy === this.item.id)
      && !flags.wildpath.grantedByEffect && (system.definition?.id === removed.system?.definition?.id));
    await this.item.update({"flags.wildpath.grantedActions": kept});
    // Copies of one Action share its id: the one of its name, else (renamed there) one no other entry names.
    await (brought.find(({name}) => name === removed.name) ?? brought.find(({name}) => !kept.some(entry => entry.name === name)))?.delete();
  }

  static async #onRuleRemove(event, target) {
    await this.#editRules(target, (rules, path) => removeRule(rules, path.at(-1), path.slice(0, -1)));
  }

  static async #onBuilderAdd(event, target) {
    await this.#editDefinition(definition => addBuilderRow(definition, target.dataset.section,
      {...this.#builderOptions, alternative: target.dataset.alternative === "true", index: target.dataset.index ? Number(target.dataset.index) : null}));
  }

  static async #onBuilderRemove(event, target) {
    await this.#editDefinition(definition => removeBuilderRow(definition, target.dataset.section, Number(target.dataset.index),
      target.dataset.option ? Number(target.dataset.option) : null));
  }

  /** The UUIDs its user picks from a list of a kind of document (`kept` of them): those of the world, then each compendium's. */
  static async #pickDocuments(type, label, kept=() => true) {
    const {escapeHTML} = foundry.utils;
    const group = (label, entries) => (entries.length ? `<optgroup label="${escapeHTML(label)}">${entries.sort((a, b) => a.name.localeCompare(b.name, game.i18n.lang))
      .map(({uuid, name}) => `<option value="${escapeHTML(uuid)}">${escapeHTML(name)}</option>`).join("")}</optgroup>` : "");
    const lists = [group(game.i18n.localize("WILDPATH.BUILDER.Documents.World"), [...game.collections.get(type)].filter(kept)),
      ...[...game.packs].filter(pack => pack.visible && (pack.documentName === type)).map(pack => group(pack.title, [...pack.index].filter(kept)))];
    const answer = await foundry.applications.api.DialogV2.input({classes: ["wildpath", "themed", "theme-light"], window: {title: label},
      content: `<label>${escapeHTML(game.i18n.localize(label))}<select name="uuids" multiple size="14" autofocus>${lists.join("")}</select></label>
        <p class="hint">${escapeHTML(game.i18n.localize("WILDPATH.BUILDER.Documents.PickHint"))}</p>`,
      ok: {label: "WILDPATH.BUILDER.Documents.Add"}, rejectClose: false});
    return [answer?.uuids ?? []].flat();
  }

  /** Pick documents for the field of dropped ones beside the button, which takes them as if they were dropped there. */
  static async #onBuilderPick(event, target) {
    const field = target.closest(".documents").querySelector("document-tags");
    const picked = await WildPathItemSheet.#pickDocuments(field.type, target.dataset.label);
    // The sheet may have been drawn anew while the list was open.
    const now = this.element?.querySelector(`document-tags[name="${field.name}"]`);
    now?.parentElement.querySelector("[data-action=builderPick]").focus();
    if ( !picked.length || !now ) return;
    // One malformed UUID among those already there makes Foundry refuse the list, half emptied: show the stored one again.
    try { now.value = [...new Set([...now.value, ...picked])]; }
    catch ( error ) {
      ui.notifications.error(error.message);
      await this.render();
    }
  }

  /** Pick Actions a custom effect gives its creature while it lasts. */
  static async #onBuilderGive(event, target) {
    const index = Number(target.closest("[data-gives]").dataset.gives);
    const {id} = this.item.system.definition.effects[index];
    const picked = await WildPathItemSheet.#pickDocuments("Item", "WILDPATH.BUILDER.Effects.Give", ({type}) => type === "action");
    this.element?.querySelector(`[data-gives="${index}"] > button`)?.focus();
    const documents = (await Promise.all(picked.map(uuid => fromUuid(uuid)))).filter(Boolean);
    // Someone else may have removed or added effects while the list was open.
    const now = this.item.system.definition.effects.findIndex(effect => effect.id === id);
    if ( documents.length && (now >= 0) ) await this.#giveActions(now, documents);
  }

  /** The custom effect in row `index` gives copies of `documents` from now on; one that is no Action is told and left out. */
  async #giveActions(index, documents) {
    for ( const {name} of documents.filter(({type}) => type !== "action") ) ui.notifications.warn(noticeText(game.i18n.format("WILDPATH.ITEMSHEET.GrantedNotAction", {name})));
    const actions = documents.filter(({type}) => type === "action").map(carriedAction);
    if ( actions.length ) await this.#editDefinition(definition => giveActions(definition, index, actions));
  }

  /** Replace the definition with a template; an Action that already does something asks first. */
  static async #onBuilderTemplate() {
    const key = this.element.querySelector(".template-choice")?.value;
    const stored = this.item.toObject(true).system.definition;
    const doesSomething = ["range", "targeting", "area", "attack", "save", "check"].some(part => stored[part])
      || ["damage", "healing", "effects", "configuration"].some(part => stored[part]?.length);
    if ( doesSomething && !(await foundry.applications.api.DialogV2.confirm({classes: ["wildpath", "themed", "theme-light"], window: {title: "WILDPATH.BUILDER.Template.Legend"},
      content: `<p>${game.i18n.localize("WILDPATH.BUILDER.Template.Confirm")}</p>`})) ) return;
    const definition = applyActionTemplate(stored, key, this.#builderOptions);
    if ( !definition ) return;
    delete this.#drafts.builder;
    delete this.#drafts.definition;
    // A reaction is offered only by a rule that says when, which another template has no use for.
    const rules = this.item.toObject(true).system.ruleElements ?? [];
    const ruleElements = (key !== "reaction") ? withoutOwnReaction(rules)
      : rules.some(rule => offersReaction(rule)) ? rules : [...rules, ownReactionRule(rules)];
    await this.item.update({system: {definition: this.#replacement(definition), ...((ruleElements.length !== rules.length) ? {ruleElements} : {})}});
  }

  /* -------------------------------------------- */

  /** @override */
  async _prepareContext(options) {
    const context = await super._prepareContext(options);
    this.#drafted = Object.keys(this.#drafts).length > 0;
    const source = this.item.toObject(true).system;
    context.item = this.item;
    context.system = this.item.system;
    // Its description as read (links, language tags), edited as written.
    const enrich = text => foundry.applications.ux.TextEditor.implementation.enrichHTML(text ?? "", {relativeTo: this.item, secrets: this.item.isOwner});
    context.enrichedDescription = await enrich(this.item.system.description);
    context.isAction = this.item.type === "action";
    context.isGear = this.item.type === "gear";
    context.isGM = game.user.isGM;
    // What players see of an object not yet identified (gear, a potion, a magic weapon) is the GM's to write.
    context.canDisguise = context.isGM && isObject(this.item);
    if ( context.canDisguise ) context.enrichedUnidentified = await enrich(this.item.system.unidentified?.description);
    // The Actions this gear brings to whoever has it (GM); those of its compendium's `grants` come by themselves.
    context.grantedActions = context.canDisguise ? (this.item.flags?.wildpath?.grantedActions ?? []).map(({name, img}) => ({name, img})) : null;
    context.grantsMore = context.canDisguise && Boolean(this.item.flags?.wildpath?.grants?.length);
    // A player's sheet then shows that name and text: sent back with its form, they would replace the real ones.
    context.lookOnly = this.#lookOnly;
    // What its conversion left to the GM (real gaps, not informational notes): a "partly by hand" marker, GM only.
    const byHand = game.user.isGM ? realGapNotes(this.item.flags?.wildpath?.conversion?.notes) : [];
    context.byHand = byHand.length ? byHand.join("\n") : null;
    context.isFacility = this.item.type === "facility";
    context.facilityKinds = {basic: "WILDPATH.BASTION.Basic", special: "WILDPATH.BASTION.Special"};
    context.facilitySpaces = Object.fromEntries(Object.keys(FACILITY_SQUARES).map(space => [space, `WILDPATH.BASTION.Sizes.${space}`]));
    context.facilityOrders = Object.fromEntries(["", "craft", "empower", "harvest", "recruit", "research", "trade"]
      .map(order => [order, order ? `WILDPATH.BASTION.Orders.${order}` : "WILDPATH.BASTION.Orders.none"]));
    // A weapon Action made by hand has no price to craft or buy it at.
    context.canCraft = game.user.isGM && isObject(this.item) && (context.isGear || (this.item.flags?.wildpath?.price !== undefined) || Boolean(source.recipe));
    // A spell's Action can be written on a Spell Scroll (GM).
    context.canMakeScroll = game.user.isGM && (this.item.type === "action") && (this.item.system.definition?.tags ?? []).includes("spell")
      && !this.item.system.definition?.scroll;
    context.armorKinds = {"": "WILDPATH.ITEMSHEET.ArmorKind.none", light: "WILDPATH.ITEMSHEET.ArmorKind.light",
      medium: "WILDPATH.ITEMSHEET.ArmorKind.medium", heavy: "WILDPATH.ITEMSHEET.ArmorKind.heavy", shield: "WILDPATH.ITEMSHEET.ArmorKind.shield"};
    // An object the GM makes grow in stages, says what it is made of, or, on a stat block, how it is taken from the dead creature.
    context.made = context.canDisguise ? {stages: (source.stages ?? []).join(", "), stage: itemStage(this.item), choices: Object.fromEntries((source.stages ?? []).map((name, index) => [index + 1, name])),
      recipe: {...source.recipe, components: componentsText(source.recipe?.components)}, hasRecipe: Boolean(source.recipe),
      harvest: source.harvest,
      ...Object.fromEntries([["skills", CONFIG.WILDPATH.SKILLS], ["abilities", CONFIG.WILDPATH.ABILITIES]]
        .map(([key, all]) => [key, {"": "WILDPATH.RECIPE.None", ...Object.fromEntries(Object.entries(all).map(([id, {label}]) => [id, label]))}]))} : null;
    context.dipKinds = {"": "WILDPATH.ITEMSHEET.DipNone", ...Object.fromEntries([...new Set([...DAMAGE_TYPES, this.item.system.dip])].filter(Boolean)
      .map(type => [type, damageTypeKey(type)]))};
    context.supplyKinds = Object.fromEntries(["", "food", "water"].map(kind => [kind, `WILDPATH.ITEMSHEET.SupplyKind.${kind || "none"}`]));
    context.metalKinds = {"": "WILDPATH.ITEMSHEET.MetalKind.byKind", yes: "WILDPATH.ITEMSHEET.MetalKind.yes", no: "WILDPATH.ITEMSHEET.MetalKind.no"};
    // A weapon says itself whether it is metal: its attack, or the gear that grants it.
    context.isWeapon = game.user.isGM && !this.item.system.armor
      && [this.item, ...(this.item.flags?.wildpath?.grantedActions ?? [])].some(each => each?.system?.definition?.attack?.weapon);
    context.metalWeaponKinds = {"": "WILDPATH.ITEMSHEET.MetalKind.no", yes: "WILDPATH.ITEMSHEET.MetalKind.yes"};
    // Attuned is its creature's doing (the character sheet); here the GM says whether it needs attunement at all.
    context.attunementKinds = {"": "WILDPATH.ITEMSHEET.AttunementKind.none", required: "WILDPATH.ITEMSHEET.AttunementKind.required",
      ...(this.item.system.attunement === "attuned" ? {attuned: "WILDPATH.SHEET.Attuned"} : {})};
    context.attunedBy = (context.isGM || (this.item.system.identified !== false))
      ? attunementRequirements(this.item).map(rule => rule.data?.label).filter(Boolean).join("; ") : "";
    // A magic item's rarity (GM), which also picks the tier its granted Actions offer (Q44).
    context.rarities = Object.fromEntries(["", "common", "uncommon", "rare", "veryRare", "legendary", "artifact"]
      .map(rarity => [rarity, `WILDPATH.ITEMSHEET.RarityKind.${rarity || "none"}`]));
    const undoable = this.isEditable && this.item.actor && undoableLevel(this.item, this.item.actor.items);
    context.undoLevel = undoable ? game.i18n.format("WILDPATH.LEVELUP.Undo", {name: this.item.name, level: undoable.level}) : null;
    // A class, subclass, species or background (G8): its own fields, and what each level gives.
    context.progression = ["class", "subclass", "species", "background"].includes(this.item.type) ? {
      casts: ["class", "subclass"].includes(this.item.type), isClass: this.item.type === "class", isSubclass: this.item.type === "subclass", classIdentifiers: (source.classIdentifiers ?? []).join(", "), isSpecies: this.item.type === "species",
      hitDice: {6: "d6", 8: "d8", 10: "d10", 12: "d12"},
      progressions: {none: "WILDPATH.ITEMSHEET.Progression.none", full: "WILDPATH.ITEMSHEET.Progression.full",
        half: "WILDPATH.ITEMSHEET.Progression.half", "half-down": "WILDPATH.ITEMSHEET.Progression.half-down", third: "WILDPATH.ITEMSHEET.Progression.third", pact: "WILDPATH.ITEMSHEET.Progression.pact"},
      tables: ((source.spellcasting?.progression ?? "none") === "none") ? [] : SPELL_TABLES[this.item.type].map(key => ({key,
        label: `WILDPATH.ITEMSHEET.SpellTables.${key}`, text: this.#drafts[key]?.text ?? source.spellcasting[key].join(", "),
        error: this.#drafts[key]?.errors[0] ?? null, errorId: `wildpath-${this.item.id}-${key}-error`})),
      swaps: ((this.item.type !== "class") || ((source.spellcasting?.progression ?? "none") === "none")) ? [] : Object.entries(SPELL_SWAPS).map(([kind, times]) =>
        ({kind, label: `WILDPATH.ITEMSHEET.SpellSwaps.${kind}`, value: source.spellcasting.swaps?.[kind] ?? "",
          choices: Object.fromEntries(["", ...times].map(when => [when, `WILDPATH.ITEMSHEET.SpellSwaps.${when || "never"}`]))})),
      abilities: Object.fromEntries([["", "WILDPATH.SHEET.SpellcastingAbility"], ...Object.entries(CONFIG.WILDPATH.ABILITIES).map(([key, ability]) => [key, ability.label])]),
      sizes: Object.fromEntries(CREATURE_SIZE_ORDER.map(size => [size, `WILDPATH.SIZES.${size}`])),
      levels: Object.entries(Object.groupBy(this.item.system.advancement ?? [], entry => Number(entry.level) || 1))
        .sort(([a], [b]) => Number(a) - Number(b))
        .map(([level, entries]) => ({level, entries: [...new Set(entries.map(entry => entry.title
          ?? (game.i18n.has(`WILDPATH.LEVELUP.Step.${entry.type}`) ? game.i18n.localize(`WILDPATH.LEVELUP.Step.${entry.type}`) : entry.type ?? "?")))].join(", ")}))
    } : null;
    // Its fields are the GM's; a player reads what they say.
    context.ownFacts = context.isGM ? [] : this.#ownFacts(context);
    context.actionCostResources = CONFIG.WILDPATH.ACTION_COST_RESOURCES.map(key => ({key,
      label: CONFIG.WILDPATH.RESOURCES[key]?.label ?? key}));
    context.modifiers = this.item.system.modifiers.map((modifier, index) => ({
      ...modifier, index, domainsText: Array.from(modifier.domains).join(", ")
    }));
    // What it does, above a player's text (the GM's is on the Builder).
    context.facts = (context.isAction && !context.isGM) ? [...this.#stageFact(), ...itemActionLines(this.item).map(([label, text]) => ({label, text}))] : [];
    if ( context.isAction ) {
      const definition = source.definition ?? {};
      context.definitionJson = this.#drafts.definition?.text ?? JSON.stringify(definition, null, 2);
      context.definitionErrors = this.#drafts.definition?.errors ?? [];
      context.b = this.#builderContext(definition);
      const status = this.#test.result?.status;
      context.t = {...this.#test, owner: this.item.actor?.name ?? null,
        statusText: game.i18n.has(`WILDPATH.TEST.Status.${status}`) ? game.i18n.localize(`WILDPATH.TEST.Status.${status}`) : status};
    }
    context.ruleElementsJson = this.#drafts.ruleElements?.text ?? JSON.stringify(source.ruleElements ?? [], null, 2);
    context.ruleElementErrors = this.#drafts.ruleElements?.errors ?? [];
    // Not by its text: an emptied box is a draft to show with its error.
    context.hasAdvancement = !!source.advancement;
    if ( context.hasAdvancement ) {
      context.advancementJson = this.#drafts.advancement?.text ?? JSON.stringify(source.advancement, null, 2);
      context.advancementErrors = this.#drafts.advancement?.errors ?? [];
    }
    const rules = this.#drafts.rules;
    context.r = ruleRowsContext(source.ruleElements, {prefix: "wildpath.rules", list: "item", ownAction: this.item.type === "action",
      ownAttack: context.isGear || (context.isAction && Boolean(source.definition?.attack)), gear: context.isGear, attunes: Boolean(source.attunement), stages: stageNames(this.item), errors: rules?.errors ?? [],
      draft: rules?.values, editable: this.#mechanicsEditable});
    context.rulesIssues = rules ? [game.i18n.localize("WILDPATH.ITEMSHEET.NotSaved"), ...(rules.issues ?? [])]
      : ruleProblems(source.ruleElements);
    context.rulesWarnings = context.isAction ? standingRules(source.ruleElements).map(index => game.i18n.format("WILDPATH.RULES.Issue",
      {n: index + 1, text: game.i18n.localize("WILDPATH.RULES.NotOnAction")})) : [];
    return context;
  }

  /** The stage it has grown to, as a line of a player's sheet; none for what does not grow or is not identified. */
  #stageFact() {
    const name = this.#lookOnly ? null : stageNames(this.item)[itemStage(this.item) - 1];
    return name ? [{label: game.i18n.localize("WILDPATH.ITEMSHEET.Stage"), text: name}] : [];
  }

  /** What only the GM sets (a class, a species, gear, a Bastion facility), as a player's sheet says it: `{label, text}` lines. */
  #ownFacts({progression, isGear, isFacility, facilityKinds, facilitySpaces, facilityOrders}) {
    const localize = key => game.i18n.localize(key);
    const said = rows => rows.map(([key, text]) => ({label: localize(`WILDPATH.${key}`), text}));
    if ( isGear ) return gearFacts(this.item).map(([label, text]) => ({label, text}));
    const {kind, level, size, hirelings, order} = this.item.system;
    if ( isFacility ) return said([["BASTION.Kind", localize(facilityKinds[kind])], ["BASTION.Level", level], ["BASTION.Space", localize(facilitySpaces[size || "cramped"])],
      ["BASTION.Hirelings", hirelings], ["BASTION.TakesOrder", localize(facilityOrders[order])]]);
    if ( !progression ) return [];
    const {isClass, isSpecies, hitDice, progressions, abilities, sizes} = progression;
    const {levels, hitDie, spellcasting} = this.item.system;
    const casts = (spellcasting?.progression ?? "none") !== "none";
    return said([
      ...(isClass ? [["ITEMSHEET.Levels", levels], ["ITEMSHEET.HitDie", hitDice[hitDie]]] : []),
      ...(casts ? [["ITEMSHEET.Spellcasting", localize(progressions[spellcasting.progression])]] : []),
      ...((casts && spellcasting.ability) ? [["SHEET.SpellcastingAbility", localize(abilities[spellcasting.ability])]] : []),
      ...(isSpecies ? [["ITEMSHEET.Size", localize(sizes[size])]] : [])
    ]);
  }

  /** The Builder tab: the definition's builder values (or the draft being fixed), its choices and its issues. */
  #builderContext(definition) {
    const draft = this.#drafts.builder;
    const values = withBuilderDraft(definitionToBuilder(definition, this.#builderOptions), draft?.values);
    const fieldErrors = Object.fromEntries((draft?.errors ?? []).map(error => [error.field,
      game.i18n.format(`WILDPATH.BUILDER.Formula.${error.key}`, error.data)]));
    const rows = section => values[section].map((row, index) => ({...row, error: fieldErrors[`${section}.${index}.formula`],
      errorId: `${this.id}-${section}-${index}-error`}));
    const sectionLabel = section => game.i18n.localize(`WILDPATH.BUILDER.Section.${section}`);
    const issues = (draft?.issues ?? this.#issuesOf(definition)).map(issue => ({level: issue.level,
      text: `${sectionLabel(issue.section)}: ${issue.key ? game.i18n.format(`WILDPATH.BUILDER.Issue.${issue.key}`, issue.data ?? {}) : issue.text}`}));
    const {basics, range, targets, area, roll, slot} = values;
    const conditions = CONFIG.WILDPATH.CONDITIONS;
    // A stored value the choices do not list is still shown, as itself.
    const keep = (map, value) => ((value && !(value in map)) ? {...map, [value]: value} : map);
    const abilities = Object.fromEntries(Object.entries(CONFIG.WILDPATH.ABILITIES).map(([key, ability]) => [key, ability.label]));
    const conditionNames = Object.fromEntries(Object.entries(conditions).map(([key, condition]) => [key, condition.name ?? key]));
    const sizes = stored => stored.reduce(keep, {"": "WILDPATH.BUILDER.Push.AnySize", ...Object.fromEntries(CREATURE_SIZE_ORDER
      .map(size => [size, `WILDPATH.SIZES.${size}`]))});
    // What only the Advanced tab can change, in plain words where there are some.
    const gaps = builderGaps(definition, {abilities: Object.keys(CONFIG.WILDPATH.ABILITIES)});
    const advancedOnly = [...new Set(gaps.map(gap => {
      const key = `WILDPATH.BUILDER.Gap.${gap.replaceAll(".", "_")}`;
      return game.i18n.has(key) ? game.i18n.localize(key) : gap;
    }))];
    return {
      editable: this.#mechanicsEditable,
      listId: this.id,
      values,
      summary: summarizeActionDefinition(definition, key => game.i18n.localize(key), {pools: this.#poolNames, creatureName: documentName}).map(([label, text]) => ({label, text})),
      issues: draft ? [{level: "error", text: game.i18n.localize("WILDPATH.ITEMSHEET.NotSaved")}, ...issues] : issues,
      templates: Object.fromEntries(Object.keys(ACTION_TEMPLATES).map(key => [key, `WILDPATH.BUILDER.Template.${key}`])),
      capabilities: [...new Set([...this.#pools, ...Object.values(CONFIG.WILDPATH.ECONOMY_CAPABILITIES),
        ...Array.from({length: 9}, (_, i) => `spell-slot.${i + 1}`), "spell-slot.pact"])],
      damageTypes: DAMAGE_TYPES,
      weapons: [...WEAPONS.simple, ...WEAPONS.martial],
      summonCreatures: values.summon.creatures.join(","),
      summons: values.summonedReadOnly || (values.summon.creatures.length > 0),
      summonErrors: Object.fromEntries(["count", "rounds", ...SUMMON_BONUSES].map(field => [field, fieldErrors[`summon.${field}`]])),
      // What it shows first are the common questions; the rest opens by itself once one of them is answered.
      summonMore: ["initiative", "uncontrolled", "commanded", "leavesAtDeath", "limit", "matchAttacks", "matchSaves", "far", "placeFar", "fades", ...SUMMON_BONUSES]
        .some(field => values.summon[field]) || (values.summon.ends.length > 0) || Boolean(definition.summon?.rules?.length),
      summonRoundsUnshown: values.summonUnshown.includes("rounds"),
      summonBonuses: SUMMON_BONUSES.map(field => ({field, label: `WILDPATH.BUILDER.Summon.Bonus.${field}`, value: values.summon[field], error: fieldErrors[`summon.${field}`],
        unshown: values.summonUnshown.includes(field)})),
      summonRules: ruleRowsContext(definition.summon?.rules, {prefix: "wildpath.builder.summon.rules", field: "summon.rules", list: "summon", errors: draft?.errors ?? [],
        draft: draft?.values?.summon?.rules, stages: stageNames(this.item), editable: this.#mechanicsEditable}),
      showSpell: basics.spell || Boolean(basics.school),
      showFollowUp: basics.followUp || basics.spell || values.sustain.concentration || values.effects.some(row => row.concentration),
      conditionIds: Object.keys(conditions),
      ammunition: AMMUNITION_KINDS,
      restores: rows("restores"),
      targetPools: rows("targetPools"),
      triggers: rows("triggers").map((row, index) => ({...row, dcError: fieldErrors[`triggers.${index}.dc`],
        moves: row.events.includes("area.moved") || Boolean(row.per),
        onSuccessChoices: keep(choices(["half", "none", "full"], "WILDPATH.BUILDER.Roll.Success."), row.onSuccess)})),
      targetsArea: targets.type === "area",
      actsFromMarked: values.actsFrom.bond === "marked",
      targetsCreatures: ["single", "multiple", "area"].includes(targets.type),
      rangeHasDistance: ["touch", "reach", "ranged"].includes(range.type),
      rangeIsRanged: range.type === "ranged",
      endsLengthens: values.ends.instead === "addTime",
      targetsMultiple: targets.type === "multiple",
      showArea: (targets.type === "area") || Boolean(area.shape),
      areaIsLine: area.shape === "line",
      areaIsPlaced: area.shape !== "emanation",
      rollMixed: roll.kind === "mixed",
      rollIsAttack: roll.kind === "attack",
      rollIsSave: roll.kind === "save",
      rollIsCheck: roll.kind === "check",
      rollHasDC: (roll.kind === "save") || ((roll.kind === "check") && !roll.contest),
      dcError: fieldErrors["roll.dc"],
      scaleErrors: Object.fromEntries(["slot", "charges"].map(section => [section,
        {upcast: fieldErrors[`${section}.upcast`], healing: fieldErrors[`${section}.healing`]}])),
      rerollError: fieldErrors["reroll.count"], grantsError: fieldErrors["grants.quantity"],
      transforms: ["form", "target"].includes(values.transform.into), transformsToForm: values.transform.into === "form",
      transformForms: values.transform.forms.join(","), transformsToNumber: values.transform.limit === "number",
      grantItems: values.grants.items.join(","),
      showDcBonus: (basics.spell && (roll.kind === "save")) || (roll.dcBonus !== null),
      grantsForTime: values.grants.lasts === "time",
      showSlot: basics.spell || Boolean(slot.level),
      showUpcast: values.damage.length > 0,
      showHealingScale: values.healing.length > 0,
      showTargetScale: ["self", "single", "multiple"].includes(targets.type),
      damage: rows("damage"),
      healing: rows("healing"),
      effects: values.effects.map((row, index) => ({...row, isCondition: row.kind !== "effect", readOnly: !["condition", "effect"].includes(row.kind), stacks: Boolean(conditions[row.conditionId]?.stacking),
        more: row.onUser || row.endsWhen.length || row.endsWhenReadOnly || row.repeatOnDamage || row.maxSize || row.separate || row.toggle || row.replaces || row.tags,
        r: row.kind === "effect" ? ruleRowsContext(definition.effects[index]?.ruleElements, {prefix: `wildpath.builder.effects.${index}.rules`,
          field: `effects.${index}.rules`, list: `effect:${index}`, errors: draft?.errors ?? [], draft: draft?.values?.effects?.[index]?.rules,
          stages: stageNames(this.item), editable: this.#mechanicsEditable}) : null})),
      picks: values.picks.map((row, index) => {
        // One that must be answered opens on its first option (the prompt's select has no empty one).
        const name = `wildpath.builder.picks.${index}`;
        return {...row, name, presets: {"": game.i18n.localize(`WILDPATH.BUILDER.Picks.${(row.required && !row.many) ? "FirstPreset" : "NoPreset"}`), ...Object.fromEntries(row.options.map(option => [option.value, option.label]))},
          options: row.options.map((option, at) => ({...option, name: `${name}.options.${at}`, more: option.pool || option.restores || option.damageType}))};
      }),
      picksParts: values.picks.some(row => row.options.some(option => option.parts.length)),
      stages: stageNames(this.item),
      advancedOnly: advancedOnly.join(", "),
      // A choice without rows, such as the ammunition and the creature type an enchantment asks for.
      picksOnAdvanced: gaps.includes("configuration"),
      choices: {
        schools: keep(choices(["", ...SPELL_SCHOOLS], "WILDPATH.BUILDER.School."), basics.school),
        rests: keep(choices(["", "shortRest", "longRest"], "WILDPATH.BUILDER.Rest."), basics.rest),
        sustainUnits: choices(CUSTOM_EFFECT_DURATION_UNITS, "WILDPATH.BUILDER.Units."),
        longUseUnits: choices(LONG_USE_UNITS, "WILDPATH.BUILDER.Units."),
        attunements: choices(["attuned", ...ATTUNEMENT_STATES], "WILDPATH.RULES.Attunement."),
        creatureTypes: targets.creatureTypes.reduce(keep, Object.fromEntries(CREATURE_TYPE_IDS.map(type => [type,
          `WILDPATH.CREATURE_TYPES.${type.capitalize()}`]))),
        alignments: targets.alignments.reduce(keep, Object.fromEntries(ALIGNMENT_WORDS.map(word => [word, alignmentKey(word)]))),
        sourceConditions: keep({"": "WILDPATH.BUILDER.Targets.AnyCreature", ...conditionNames}, targets.sourceCondition),
        actsFrom: keep(choices(["", ...ACTING_BONDS], "WILDPATH.BUILDER.ActsFrom."), values.actsFrom.bond),
        targetSizes: sizes([targets.maxSize, ...values.effects.map(row => row.maxSize)]),
        areaAffects: choices(["", "enemies", "allies"], "WILDPATH.BUILDER.Area.Whom."),
        obscures: choices(["", "lightly", "heavily"], "WILDPATH.BUILDER.Area.Obscured."),
        areaSurface: keep({"": "WILDPATH.BUILDER.Area.NoSurface", ...surfaceChoices()}, values.area.surface),
        areaUntil: choices(["", "turnStart", "turnEnd"], "WILDPATH.BUILDER.Area.UntilTurn."),
        areaEnds: choices(AREA_ENDS_WHEN, "WILDPATH.BUILDER.Area.End."),
        areaBlocks: choices(AREA_WALL_SENSES, "WILDPATH.BUILDER.Area.Block."),
        areaEvents: Object.fromEntries(AREA_PERSISTENCE_EVENTS.map(event => [event, `WILDPATH.BUILDER.Area.On.${event.replace(".", "_")}`])),
        areaOnce: choices(["", "turn", "area"], "WILDPATH.BUILDER.Area.Once."),
        anyCondition: values.triggers.reduce((map, row) => keep(map, row.condition), {"": "WILDPATH.BUILDER.Area.NoCondition", ...conditionNames}),
        saves: values.triggers.reduce((map, row) => keep(map, row.save), {"": "WILDPATH.BUILDER.Area.NoSave", ...abilities, ...targetChecks()}),
        endings: choices(EFFECT_ENDINGS, "WILDPATH.BUILDER.Ending."),
        endsSpells: keep({"": "WILDPATH.BUILDER.Ends.NoSpells", slot: "WILDPATH.BUILDER.Ends.SlotLevel", ...Object.fromEntries(Array.from({length: 9}, (_, i) => [i + 1,
          game.i18n.format("WILDPATH.BUILDER.Ends.UpTo", {level: i + 1})]))}, values.ends.spells),
        summonEnds: choices(SUMMON_ENDINGS, "WILDPATH.BUILDER.Summon.End."),
        summonInitiative: choices(["", "own", "summoner", "none"], "WILDPATH.BUILDER.Summon.Initiative."),
        transformInto: choices(["", "form", "target", "revert"], "WILDPATH.BUILDER.Transform.Into."),
        transformHitPoints: keep(choices(["", ...((values.transform.into === "target") ? ["form"] : ["temporary", "temporaryKept", "fresh"])], "WILDPATH.BUILDER.Transform.HitPoints."),
          values.transform.hitPoints),
        transformUnits: keep(choices(["rounds", "minutes", "hours", "days"], "WILDPATH.BUILDER.Units."), values.transform.units),
        transformLimits: choices(["", "self", "number"], "WILDPATH.BUILDER.Transform.Limits."),
        itemTypes: [...values.transform.keepItemTypes, ...values.transform.copies].reduce(keep, Object.fromEntries(["feature", "action", "gear", "class", "subclass", "species",
          "background", "facility"].map(type => [type, `TYPES.Item.${type}`]))),
        formStatistics: values.transform.takes.reduce(keep, {...Object.fromEntries(Object.entries(abilities).map(([key, label]) => [`abilities.${key}.value`, label])),
          "defenses.ac.value": "WILDPATH.BUILDER.Transform.ArmorClass", "resources.movement.base": "WILDPATH.BUILDER.Transform.Speed"}),
        // The Action's rows an option can apply; a part with no row (a lasting area's) by its id.
        parts: values.picks.flatMap(row => row.options.flatMap(option => option.parts)).reduce(keep, Object.fromEntries([
          ...values.damage.map(row => [row.id, `${sectionLabel("damage")}: ${row.formula} ${row.damageType}`]),
          ...values.healing.map(row => [row.id, `${sectionLabel("healing")}: ${row.formula}`]),
          ...values.effects.map(row => [row.id, `${sectionLabel("effects")}: ${row.name || game.i18n.localize(conditionNames[row.conditionId] ?? row.conditionId)}`])])),
        // The Actions of the creature that has it, or the world's while no creature does.
        usable: values.uses.reduce((map, {action}) => ((action in map) ? map : {...map, [action]: /^\{\{/.test(action) ? "WILDPATH.BUILDER.Uses.AnyWeapon" : action}), {
          [WEAPON_USE]: "WILDPATH.BUILDER.Uses.AnyWeapon", answered: "WILDPATH.BUILDER.Uses.Answered",
          ...Object.fromEntries(Object.entries(USED_COMMON).map(([id, key]) => [`common:${id}`, `WILDPATH.COMMON.${key}`])),
          ...Object.fromEntries([...(this.item.actor?.items ?? game.items ?? [])].filter(({type, system}) => (type === "action") && system.definition?.id && (system.definition.id !== definition.id))
            .map(({name, system}) => [system.definition.id, name]))}),
        useTargets: choices(["same", "pick", "other"], "WILDPATH.BUILDER.Uses.Target."),
        grantLasts: choices(["", "shortRest", "longRest", "time"], "WILDPATH.BUILDER.Grants.Until."),
        grantUnits: keep(choices(["rounds", "minutes", "hours", "days"], "WILDPATH.BUILDER.Units."), values.grants.units),
        addTimeUnits: choices(["seconds", "rounds", "minutes", "hours", "days"], "WILDPATH.BUILDER.Units."),
        endsInstead: choices(["", "repeatSave", "addTime"], "WILDPATH.BUILDER.Ends.InsteadIs."),
        endsOn: choices(["", "failure", "success"], "WILDPATH.BUILDER.Ends.Outcome."),
        poolOutcomes: choices(["failure", "success"], "WILDPATH.BUILDER.Ends.Outcome."),
        slotLevels: {"": "WILDPATH.BUILDER.Slot.None", ...Object.fromEntries(Array.from({length: 9}, (_, i) => [i + 1,
          game.i18n.format("WILDPATH.BUILDER.Slot.Level", {level: i + 1})]))},
        rangeTypes: choices(["", "self", "touch", "reach", "ranged", "sight", "special"], "WILDPATH.BUILDER.Range."),
        targetTypes: choices(["", "self", "single", "multiple", "area", "none"], "WILDPATH.BUILDER.Targets."),
        // Every shape the engine knows, and any other stored one: a select without its value would post its first option.
        areaShapes: keep(choices([...AREA_SHAPES], "WILDPATH.BUILDER.Area."), values.area?.shape),
        weaponCategories: keep(choices(["", "simple", "martial"], "WILDPATH.BUILDER.Roll.Weapon."), roll.weaponCategory),
        sizes: sizes([values.push.maxSize]),
        masteries: keep({"": "WILDPATH.BUILDER.Roll.NoMastery", ...Object.fromEntries(["cleave", "graze", "nick", "push", "sap",
          "slow", "topple", "vex"].map(mastery => [mastery, `WILDPATH.MASTERY.${mastery}`]))}, roll.mastery),
        rollKinds: choices(["none", "attack", "save", "check"], "WILDPATH.BUILDER.Roll."),
        attackTypes: choices(["melee", "ranged"], "WILDPATH.BUILDER.Roll."),
        statistics: choices(["weapon", "spell"], "WILDPATH.BUILDER.Roll."),
        attackAbilities: {"": "WILDPATH.BUILDER.Roll.Automatic", ...abilities, spellcasting: "WILDPATH.BUILDER.Roll.SpellcastingAbility"},
        otherAttackAbilities: {"": "WILDPATH.BUILDER.Roll.NoOther", ...abilities, spellcasting: "WILDPATH.BUILDER.Roll.SpellcastingAbility"},
        healthStates: choices(["", "unhurt", "damaged"], "WILDPATH.BUILDER.Requires.HealthStates."),
        abilities: keep({...abilities, ...targetChecks()}, roll.saveAbility),
        contestTies: keep(choices(["opponent", "user", "nobody"], "WILDPATH.BUILDER.Roll.ContestTies."), roll.contestTie),
        // A check may name only its skill, which then uses its own ability.
        checkAbilities: keep({"": "WILDPATH.BUILDER.Roll.SkillOwn", ...abilities}, roll.checkAbility),
        onSuccess: keep(choices(["half", "none", "full"], "WILDPATH.BUILDER.Roll.Success."), roll.onSuccess),
        provenances: values.damage.reduce((map, row) => keep(map, row.provenance),
          choices([...(values.damage.some(row => !row.provenance) ? [""] : []), "weapon-base", "spell-base", "additional"], "WILDPATH.BUILDER.Damage.")),
        effectKinds: choices(["condition", "effect"], "WILDPATH.BUILDER.Effects."),
        effectModes: choices(values.effectModes, "WILDPATH.BUILDER.Effects.Mode."),
        repeatSaves: {"": "WILDPATH.BUILDER.Effects.RepeatNever", turnEnd: "WILDPATH.BUILDER.Effects.RepeatTurnEnd",
          turnStart: "WILDPATH.BUILDER.Effects.RepeatTurnStart"},
        conditions: conditionNames,
        durationUnits: choices(["", ...CUSTOM_EFFECT_DURATION_UNITS], "WILDPATH.BUILDER.Units."),
        expiry: choices(["", ...CUSTOM_EFFECT_EXPIRY_EVENTS], "WILDPATH.BUILDER.Expiry.")
      }
    };
  }
}
