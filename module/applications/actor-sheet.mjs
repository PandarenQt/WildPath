import {experienceOf, xpForLevel} from "../helpers/encounters.mjs";
import {ENLARGE_COST, bastionGroups, pooledSquares, sharedGrid, specialSlots} from "../helpers/bastions.mjs";
import {canCraft, enlargeFacility, shareBastion} from "./bastions.mjs";
import {askGive, askSearch} from "./give-take.mjs";
import {receiveItem} from "./hand-over.mjs";
import {gearFacts, itemActionLines} from "./action-facts.mjs";
import {descriptionOf, describeTooltips} from "./tooltips.mjs";
import {actionTip, conditionTip, itemTip, rollTip} from "../helpers/tooltips.mjs";
import {shownContributionName} from "../helpers/contribution-names.mjs";
import {WildPathBastionMap} from "./bastion-map.mjs";
import {createActorSheetViewModel} from "../helpers/character-sheet-view-models.mjs";
import {actorProficiencyBonus, checkRollModeDomains, saveProficiency, skillProficiency} from "../helpers/combat-statistics.mjs";
import {armorClassBreakdown, checkBreakdown, passivePerception, saveBreakdown, signed, spellDcBreakdowns} from "../helpers/breakdowns.mjs";
import {showTooltipOnFocus} from "./hud-focus.mjs";
import {HOTBAR_DRAG} from "./item-macro.mjs";
import {changeRestPicks, levelUp, pickFromCompendiums, poolMaxima} from "./level-up.mjs";
import {announceRest, campSuppliesText, earlyRestText, freeToRest, restActor} from "./party-rest.mjs";
import {askCompanion, controllersOf} from "./companion-control.mjs";
import {identifierOf} from "../helpers/values.mjs";
import {movementTracked, payDonning, noRestReason, restTags} from "../helpers/combat.mjs";
import {ruleProblems} from "../helpers/rule-guard.mjs";
import {idleMagicAmmunition} from "../adapters/foundry-v14-ammunition.mjs";
import {attunementRefusal, effectGiverActor, sourceRefDocument, unmetAttunement, unremovable} from "../helpers/effect-sources.mjs";
import {portentDice, portentFeature} from "../adapters/foundry-v14-portent.mjs";
import {storedCastOf, storedReleaseLabel} from "../adapters/foundry-v14-automation-dispatcher.mjs";
import {LANGUAGES, ORIGIN_TYPES, raisedPools, restSwapsOf, spellSwapsOf, subclassClasses, TOOLS, toolKey} from "../helpers/level-up.mjs";
import {chooseAbilityScores} from "./ability-scores.mjs";
import {keepEdited, KeepsTyping, nameInnerControls, restoreBlankNumbers} from "./sheet-form.mjs";
import {longUseText} from "../helpers/action-definition-summary.mjs";
import {fitsSpellChoice, preparedSpellCount, preparedSpellLimit, preparesSpell, spellBaseLevel, spellChoiceMark, spellChoicePool, spellChoiceToggle,
  spellChoiceProblem, spellChoices} from "../helpers/spellcasting.mjs";
import {barredUnprepared} from "../helpers/cast-options.mjs";
import {ALIGNMENTS, alignmentKey} from "../helpers/creature-facts.mjs";
import {CREATURE_TYPE_IDS} from "../helpers/rule-builder.mjs";
import {variantSelect} from "../helpers/variants.mjs";
import {defenseParts} from "../helpers/action-bar-context.mjs";
import {damageTypeLabel} from "../helpers/damage-type-label.mjs";
import {creatureDefenses} from "../resolvers/foundry-multiplayer-runtime.mjs";
import {noticeText} from "../helpers/gm-notice.mjs";

/** Item types whose drop opens the level-up dialog (G8): a class's first level, a species or background. */
const LEVELLED = new Set(["class", "species", "background"]);

/**
 * Why a subclass dropped on a creature is refused (a `WILDPATH.LEVELUP` key), or null: none of its classes is there, or it is
 * there already. One that names no class (homebrew not finished) is let through.
 */
function subclassProblem(actor, subclass) {
  const items = [...actor.items];
  if ( items.some(item => (item.type === "subclass") && (identifierOf(item) === identifierOf(subclass))) ) return "SubclassTwice";
  const of = subclassClasses(subclass.system);
  return (of.length && !items.some(item => (item.type === "class") && of.includes(identifierOf(item)))) ? "SubclassNoClass" : null;
}

/** The pools of Hit Dice a creature has left to spend. */
const hitDicePools = actor => (actor.system.pools ?? []).filter(pool => pool.id.startsWith("hit-die.d") && (pool.value > 0));

/** Whether a character's ability scores are still to be generated (2024: after the class, before the background's increases). */
function scoresPending(actor) {
  const items = [...actor.items];
  return (actor.type === "character") && !items.some(item => item.type === "background")
    && (items.reduce((sum, item) => sum + ((item.type === "class") ? (Number(item.system.levels) || 0) : 0), 0) <= 1);
}

/** What a character is made of, in the order it is best chosen: scores before the background that raises them. */
const CREATION_STEPS = Object.freeze(["class", "abilities", "species", "background"]);

/** Whether none of its ability scores is set yet: all as a new creature has them. */
const scoresUntouched = actor => Object.values(actor.system.abilities ?? {}).every(ability => (ability.base ?? ability.value) === 10);

/** The CREATION_STEPS a character still lacks, for the checklist at the top of its sheet; none once it has a class, species and background. */
export function creationSteps(actor) {
  if ( (actor.type !== "character") || (actor.system.companion?.kind === "summon") ) return [];
  const has = new Set([...actor.items].map(item => item.type));
  const missing = CREATION_STEPS.filter(step => (step === "abilities") ? (scoresPending(actor) && scoresUntouched(actor)) : !has.has(step));
  return missing.some(step => step !== "abilities") ? missing : [];
}

/**
 * Before a change to what a creature's Hit Point maximum counts (a level, its scores, a species): returns what to call
 * once the change is made, which fills its Hit Points again if they were full, or it has its first class now. With `pools`
 * (its scores or origin change, not a class level, which adds its own), what a higher maximum adds to a pool is there to
 * spend too (a Bard's Bardic Inspiration, by Presence). Hurt while
 * its window was open, it stays hurt. shortcut: damage no larger than the Hit Points the level itself adds is still filled;
 * upgrade when a level-up returns what it added.
 */
function keepingFull(actor, {pools=false}={}) {
  const maxima = pools ? poolMaxima(actor) : null;
  const health = () => actor.system.resources.health;
  const hasClass = () => [...actor.items].some(item => item.type === "class");
  const before = health().value;
  const full = before >= health().max;
  const classless = !hasClass();
  return async () => {
    // The maximum counts the class records, stored after the Items that make them.
    await actor.recordsSettled();
    const {value, max} = health();
    if ( ((full && (value >= before)) || (classless && hasClass())) && (value < max) ) {
      await actor.update({"system.resources.health.value": max}, {wildpath: {notHealing: true}});
    }
    const raised = maxima && raisedPools(actor.toObject(true).system.pools, maxima, poolMaxima(actor));
    if ( raised?.added.length ) await actor.update({"system.pools": raised.pools});
  };
}

/** What the sheet's training fields list (comma-separated names). */
const TRAINING = ["armor", "weapons", "tools", "masteries", "languages"];
const LANGUAGE_KEYS = [...LANGUAGES.standard, ...LANGUAGES.rare, "telepathy"];

/** A language's name from its key; free text ("understands Common but can't speak") stays as it is. */
function languageLabel(name) {
  const key = `WILDPATH.LANGUAGES.${name}`;
  return game.i18n.has(key) ? game.i18n.localize(key) : name;
}

/** A tool's name from its key or its English name; a tool of the world's own stays as it is. */
function toolLabel(name) {
  const key = toolKey(name);
  return Object.hasOwn(TOOLS, key) ? game.i18n.localize(`WILDPATH.TOOLS.${key}`) : name;
}

/** A tool typed by its name as its key; anything else as typed. */
function trainedTool(entry) {
  const key = Object.hasOwn(TOOLS, toolKey(entry)) ? toolKey(entry) : null;
  return key ?? Object.keys(TOOLS).find(tool => toolLabel(tool).toLowerCase() === entry.toLowerCase()) ?? entry;
}

/** A language typed by its name as its key; anything else as typed. */
function languageKey(entry) {
  return LANGUAGE_KEYS.find(key => (key === entry.toLowerCase()) || (languageLabel(key).toLowerCase() === entry.toLowerCase())) ?? entry;
}

/** A language a rule gives, in words: "Telepathy 120 ft.", "Any language (spoken)", "Any language (written)", "Elvish (Telepathic Bond)". */
function grantedLanguageLabel(grant) {
  const name = languageLabel(grant.language);
  const ranged = Number(grant.range) > 0 ? game.i18n.format("WILDPATH.LANGUAGES.Ranged", {language: name, range: grant.range}) : name;
  const notes = [grant.spokenOnly ? "WILDPATH.LANGUAGES.Spoken" : null, grant.writtenOnly ? "WILDPATH.LANGUAGES.Written" : null, grant.bond ? "WILDPATH.LANGUAGES.Bond" : null].filter(Boolean)
    .map(note => game.i18n.localize(note));
  return notes.length ? `${ranged} (${notes.join(", ")})` : ranged;
}

const {HandlebarsApplicationMixin} = foundry.applications.api;
const {ActorSheetV2} = foundry.applications.sheets;

/**
 * ActorSheet for the WildPath system's groundwork phase.
 * The sheet stays presentation-focused: action use still routes through the Actor/Item document API.
 */
/** The 2024 Challenge Ratings. */
const CHALLENGE_RATINGS = Object.freeze([0, 0.125, 0.25, 0.5, ...Array.from({length: 30}, (_, index) => index + 1)]);
const challengeLabel = value => ({0.125: "1/8", 0.25: "1/4", 0.5: "1/2"})[value] ?? String(value);

export default class WildPathActorSheet extends KeepsTyping(HandlebarsApplicationMixin(ActorSheetV2)) {

  /** @override */
  static DEFAULT_OPTIONS = {
    classes: ["wildpath", "sheet", "actor", "themed", "theme-light"],
    position: {width: 720, height: 760},
    window: {resizable: true},
    form: {submitOnChange: true},
    actions: {
      useItem: WildPathActorSheet.#onUseItem,
      toggleCondition: WildPathActorSheet.#onToggleCondition,
      rest: WildPathActorSheet.#onRest,
      spendHitDice: WildPathActorSheet.#onSpendHitDice,
      createItem: WildPathActorSheet.#onCreateItem,
      openItem: WildPathActorSheet.#onOpenItem,
      deleteItem: WildPathActorSheet.#onDeleteItem,
      createEffect: WildPathActorSheet.#onCreateEffect,
      openEffect: WildPathActorSheet.#onOpenEffect,
      toggleEffect: WildPathActorSheet.#onToggleEffect,
      toggleEquipped: WildPathActorSheet.#onToggleEquipped,
      toggleAttuned: WildPathActorSheet.#onToggleAttuned,
      endEnchantment: WildPathActorSheet.#onEndEnchantment,
      restPicks: function() { return changeRestPicks(this.actor); },
      levelUp: WildPathActorSheet.#onLevelUp,
      abilityScores: WildPathActorSheet.#onAbilityScores,
      pickOrigin: WildPathActorSheet.#onPickOrigin,
      companion: function() { return askCompanion(this.actor); },
      give: function() { return askGive(this.actor); },
      search: function() { return askSearch(this.actor); },
      togglePrepared: WildPathActorSheet.#onTogglePrepared,
      toggleSpellChoice: WildPathActorSheet.#onToggleSpellChoice,
      rollTest: WildPathActorSheet.#onRollTest,
      // A touch screen never hovers: a tap on a number opens its tooltip.
      explain: (_event, target) => game.tooltip.activate(target),
      deleteEffect: WildPathActorSheet.#onDeleteEffect,
      releaseEffect: WildPathActorSheet.#onReleaseEffect,
      enlargeFacility: WildPathActorSheet.#onEnlargeFacility,
      bastionMap: WildPathActorSheet.#onBastionMap,
      foundBastion: WildPathActorSheet.#onFoundBastion,
      joinBastion: WildPathActorSheet.#onJoinBastion,
      leaveBastion: WildPathActorSheet.#onLeaveBastion,
      // Buttons, not links: Foundry opens every `a[href]` in a new tab, a second client of the same user.
      section(_event, target) { this.element.querySelector(`[data-section="${target.dataset.sectionId}"]`)?.scrollIntoView(); }
    }
  };

  /** @override */
  static PARTS = {
    sheet: {template: "systems/wildpath/templates/actor/actor-sheet.hbs", scrollable: [""]}
  };

  /* -------------------------------------------- */

  /** @override */
  async _prepareContext(options) {
    const context = await super._prepareContext(options);
    // Its biography as read (links, language tags), edited as written.
    context.enrichedBiography = await foundry.applications.ux.TextEditor.implementation.enrichHTML(this.actor.system.biography ?? "",
      {relativeTo: this.actor, secrets: this.actor.isOwner});
    // Limited ownership shows who a creature is, never its numbers.
    context.limited = this.actor.limited;
    if ( context.limited ) return context;
    const armorClass = armorClassBreakdown(this.actor);
    const sheet = createActorSheetViewModel({
      actor: this.actor,
      abilityLabels: CONFIG.WILDPATH.ABILITIES,
      resourceLabels: CONFIG.WILDPATH.RESOURCES,
      conditionDefinitions: Object.values(CONFIG.WILDPATH.CONDITIONS),
      effectiveAc: armorClass?.total ?? null,
      proficiency: actorProficiencyBonus(this.actor),
      localize: key => game.i18n.localize(key)
    });
    context.sheet = sheet;
    // What it is immune, resistant and vulnerable to now, in words, as a target's are on the action bar.
    context.defenses = defenseParts(creatureDefenses(this.actor), {damage: type => damageTypeLabel(type, game.i18n),
      condition: id => game.i18n.localize(CONFIG.WILDPATH.CONDITIONS[id]?.name ?? id), format: (key, data) => game.i18n.format(key, data)}).join("; ");
    Object.assign(context, sheet);
    context.spellDcs = (this.actor.type === "character")
      ? spellDcBreakdowns(this.actor).map(({total}) => ({total})) : [];
    // Its Bastion's facilities, a special one with the orders it may be issued: its own, or maintain. A Craft order shows
    // what it makes (an Item dropped on the facility); a basic facility short of Vast can be enlarged.
    const facilities = this.actor.items.filter(item => item.type === "facility");
    context.bastion = facilities.map(item => ({id: item.id, name: item.name, img: item.img,
      kindLabel: `WILDPATH.BASTION.${item.system.kind === "basic" ? "Basic" : "Special"}`, current: item.system.current?.order ?? "maintain",
      size: `WILDPATH.BASTION.Sizes.${item.system.size || "cramped"}`,
      crafting: (item.system.order === "craft") ? (item.system.current?.craft ? (fromUuidSync(item.system.current.craft)?.name ?? "?") : "") : null,
      progress: Number(item.system.current?.progress) || 0,
      enlarge: (item.system.kind === "basic") ? (ENLARGE_COST[item.system.size]?.[0] ?? null) : null,
      orders: ((item.system.kind === "special") && item.system.order) ? {maintain: "WILDPATH.BASTION.Orders.maintain",
        [item.system.order]: `WILDPATH.BASTION.Orders.${item.system.order}`} : null}));
    if ( this.actor.type === "character" ) {
      const level = Number(this.actor.system.details?.level) || 0;
      context.bastionInfo = (level >= 5) || facilities.length ? {slots: specialSlots(level),
        used: facilities.filter(item => item.system.kind === "special").length, defenders: Number(this.actor.system.bastion?.defenders) || 0,
        housed: facilities.reduce((total, item) => total + (Number(item.system.defenders) || 0), 0)} : null;
      // A shared Bastion (docs/architecture/shared-bastions.md): its members and their ground; a character sharing none
      // may join any group with a member this user can see, named by those it can see.
      const shared = this.actor.system.bastion?.shared;
      if ( context.bastionInfo ) {
        const groups = bastionGroups(game.actors.filter(actor => actor.type === "character"));
        const members = shared?.id ? (groups.get(shared.id) ?? [this.actor]) : null;
        const join = [...groups].filter(([, group]) => group[0].system.bastion?.shared?.id && group.some(actor => actor.visible))
          .map(([id, group]) => [id, group.filter(actor => actor.visible).map(actor => actor.name).join(", ")]);
        context.bastionInfo.shared = members ? {...sharedGrid(members), squares: shared.squares ?? "", cover: shared.cover,
          members: members.map(actor => ({id: actor.id, name: actor.name, removable: game.user.isGM && (actor !== this.actor),
            squares: pooledSquares(actor.system.details?.level, actor.system.bastion.shared.squares)}))} : null;
        context.bastionInfo.join = join.length ? Object.fromEntries(join) : null;
      }
    }
    context.otherItems = (context.otherItems ?? []).filter(item => item.type !== "facility");
    // A creature whose gear players may take while it lives (a chest, a shop), as the GM says.
    if ( game.user.isGM && (this.actor.type === "npc") ) context.openToTake = {on: this.actor.flags?.wildpath?.openToTake === true};
    // A character's coins.
    if ( this.actor.type === "character" ) context.coins = ["pp", "gp", "ep", "sp", "cp"].map(id => ({id, label: `WILDPATH.COINS.${id}`,
      value: Number(this.actor.system.currency?.[id]) || 0}));
    // A character's experience, toward its next level (the `advancement` setting at XP).
    if ( (this.actor.type === "character") && (game.settings.get("wildpath", "advancement") === "xp") ) {
      const level = Number(this.actor.system.details?.level) || 1;
      context.experience = {value: experienceOf(this.actor), next: (level < 20) ? xpForLevel(level + 1) : null};
    }
    // The sheet edits the creature's own training and proficiencies (its source); what its Items give it is shown
    // beside them, never saved as its own (G8: losing the Item loses it).
    const own = this.actor._source?.system ?? {};
    for ( const ability of context.abilities ?? [] ) {
      const mine = own.abilities?.[ability.key]?.saveProficient === true;
      ability.saveGranted = !mine && (saveProficiency(this.actor, ability.key) > 0);
      ability.saveProficient = mine;
      ability.hint = CONFIG.WILDPATH.ABILITIES[ability.key]?.hint;
      ability.check = {total: signed(checkBreakdown(this.actor, {ability: ability.key}).total)};
      ability.save = {total: signed(saveBreakdown(this.actor, ability.key).total)};
    }
    // Each skill with its check bonus (ability, proficiency or expertise, Modifiers), and its proficiency to set.
    context.skills = Object.entries(CONFIG.WILDPATH.SKILLS ?? {}).map(([key, skill]) => ({key, label: skill.label,
      modifierText: signed(checkBreakdown(this.actor, {skill: key}).total),
      passive: (key === "perception") ? passivePerception(this.actor) : null,
      abilityLabel: CONFIG.WILDPATH.ABILITIES[skill.ability]?.label ?? skill.ability,
      proficiency: own.skills?.[key]?.proficiency ?? 0,
      granted: (skillProficiency(this.actor, key) > (own.skills?.[key]?.proficiency ?? 0))
        ? `WILDPATH.SHEET.SkillProficiency.${{0.5: "Half", 2: "Expertise"}[skillProficiency(this.actor, key)] ?? "Proficient"}` : null,
    }));
    context.proficiencyLevels = {0: "WILDPATH.SHEET.SkillProficiency.None", 1: "WILDPATH.SHEET.SkillProficiency.Proficient",
      2: "WILDPATH.SHEET.SkillProficiency.Expertise"};
    // Languages and tools by their names; what its rules give beside them ("Telepathy 120 ft.", "Any language (spoken)").
    const named = (key, names) => ((key === "languages") ? names.map(languageLabel) : (key === "tools") ? names.map(toolLabel) : names);
    // Its rules' tools by name (`tool.<name>`), with how proficient when not simply so.
    const tools = () => (this.actor.getProficiencies?.() ?? []).flatMap(({domains, level}) => domains.filter(domain => domain.startsWith("tool."))
      .map(domain => toolLabel(domain.slice("tool.".length)) + ((level === "proficient") ? ""
        : ` (${game.i18n.localize(`WILDPATH.SHEET.SkillProficiency.${level.capitalize()}`)})`)));
    // Its rules' armor and weapon training, one weapon of its own (`weapon.<Item id>`) by its name.
    const gearTraining = prefix => (this.actor.getProficiencies?.() ?? []).filter(({level}) => level !== "half")
      .flatMap(({domains}) => domains.filter(domain => prefix && domain.startsWith(prefix)).map(domain => domain.slice(prefix.length)))
      .map(name => this.actor.items.get(name)?.name ?? name);
    const grants = (key) => ((key === "languages") ? (this.actor.getGrantedLanguages?.() ?? []).map(grantedLanguageLabel)
      : (key === "tools") ? tools() : gearTraining({armor: "armor.", weapons: "weapon."}[key]));
    context.training = TRAINING.map(key => ({key, label: `WILDPATH.SHEET.Training.${key}`, hint: `WILDPATH.SHEET.Training.Hint.${key}`,
      value: named(key, own.training?.[key] ?? []).join(", "),
      granted: [...named(key, (this.actor.system.training?.[key] ?? []).filter(name => !(own.training?.[key] ?? []).includes(name))),
        ...grants(key)].join(", ")}));
    context.controllers = controllersOf(this.actor).map(entry => entry.name).join(", ");
    context.canSpendHitDice = hitDicePools(this.actor).length > 0;
    context.canChangeRestPicks = this.isEditable && ((restSwapsOf(this.actor.items, {skills: []}).length > 0) || (spellSwapsOf(this.actor.items).length > 0));
    context.canSetCompanion = game.user.isGM && (this.actor.type === "npc");
    context.typeLabel = CONFIG.Actor.typeLabels?.[this.actor.type] ?? this.actor.type;
    // A creature's Challenge Rating, fractions included (1/8, 1/4, 1/2).
    if ( this.actor.type === "npc" ) {
      context.challengeOptions = Object.fromEntries(CHALLENGE_RATINGS.map(value => [String(value), challengeLabel(value)]));
      context.challenge = String(this.actor.system.details?.threat ?? 0);
      // Its creature type (an unknown one, a spell's own, is kept), and the ability its spells use without a class.
      const {type="", subtype="", spellcastingAbility=""} = own.details ?? {};
      const none = {"": "WILDPATH.SHEET.NotSet"};
      context.creature = {type, subtype, spellcastingAbility,
        types: {...none, ...(type ? {[type]: type} : {}),
          ...Object.fromEntries(CREATURE_TYPE_IDS.map(id => [id, `WILDPATH.CREATURE_TYPES.${id.capitalize()}`]))},
        abilities: {...none, ...Object.fromEntries(Object.entries(CONFIG.WILDPATH.ABILITIES).map(([id, ability]) => [id, ability.label]))}};
    }
    // Its alignment, a character's too; one of another table's own words is kept.
    const alignment = own.details?.alignment ?? "";
    context.hasAlignment = "alignment" in (this.actor.system.details ?? {});
    context.alignment = {value: alignment, options: {"": "WILDPATH.SHEET.NotSet", ...(alignment ? {[alignment]: alignment} : {}),
      ...Object.fromEntries(ALIGNMENTS.map(id => [id, alignmentKey(id)]))}};
    // Which kind its stat block is, when some of its Actions are one kind's only (variants.mjs: "Web Bolt (Spider Only)").
    // The GM's to pick: a summon's kind is fixed as it is cast, so its owner may not switch it for another kind's Actions.
    context.variantOptions = variantSelect(this.actor.items, game.i18n.localize("WILDPATH.SHEET.VariantNone"));
    if ( context.variantOptions ) {
      context.variant = String(this.actor.flags?.wildpath?.variant ?? "");
      context.variantEditable = this.isEditable && game.user.isGM;
    }
    // Where each effect came from, by name (never a raw uuid).
    for ( const entry of context.effects ?? [] ) {
      const effect = this.actor.effects.get(entry.id);
      const source = sourceRefDocument(effect?.flags?.wildpath?.conditionEffect?.sourceRef ?? effect?.origin,
        {fromUuidSync: uuid => fromUuidSync(uuid, {strict: false})});
      entry.sourceName = (source && (source !== this.actor)) ? (source.name ?? null) : null;
      // A GM may release the cast it holds (Contingency), its title naming the stored spell, an Item of the effect's giver;
      // not while it is suppressed (an Antimagic Field), as releaseStored refuses it then.
      const stored = (game.user.isGM && !effect?.disabled && !effect?.isSuppressed) ? storedCastOf(effect) : null;
      const giver = stored ? effectGiverActor(effect, uuid => fromUuidSync(uuid, {strict: false})) ?? this.actor : null;
      const label = stored ? storedReleaseLabel(giver.items?.get(stored.action)?.name ?? stored.action, stored.level) : null;
      entry.release = label ? game.i18n.format(label.label, label.labelData) : null;
    }
    // An Item's enchantments (an Artificer's infusions, a Luck Blade on a weapon Action), each of which can be ended, and
    // attuned when the binding needs it (Q43).
    for ( const row of [...(context.gearItems ?? []), ...(context.actionItems ?? [])] ) {
      row.enchantments = [...(this.actor.items.get(row.id)?.effects ?? [])].filter(effect => effect.flags?.wildpath?.enchantment)
        .map(effect => ({id: effect.id, name: effect.name, attunement: effect.flags.wildpath.enchantment.attunement ?? null,
          attuned: effect.flags.wildpath.enchantment.attunement === "attuned"}));
      row.idleAmmunition = idleMagicAmmunition(this.actor.items.get(row.id), {isGM: game.user.isGM});
    }
    // Items and effects whose rules can't be read (they are skipped): named, so they can be opened and fixed.
    // A spell choice that can't be read is skipped too (`spellChoices`), so its feature is named here.
    context.brokenRules = [...this.actor.items, ...this.actor.effects]
      .filter(document => ((document.system?.ruleElements ?? []).length && ruleProblems(document.system.ruleElements).length)
        || spellChoiceProblem(document))
      .map(document => document.name);
    // A Diviner's foretelling rolls not yet used (Portent).
    context.portent = portentFeature(this.actor) ? portentDice(this.actor).map(die => die.value).join(", ") : "";
    // A "Level up" button per class while the character is below level 20 (G8).
    const classes = this.actor.items.filter(item => item.type === "class");
    const total = classes.reduce((sum, item) => sum + (Number(item.system.levels) || 0), 0);
    context.levelUps = this.isEditable && (total < 20) ? classes.map(item => ({id: item.id,
      label: game.i18n.format("WILDPATH.LEVELUP.Button", {name: item.name})})) : [];
    const steps = this.isEditable ? creationSteps(this.actor) : [];
    context.creation = steps.map(type => (type === "abilities") ? {action: "abilityScores", label: "WILDPATH.ABILITYSCORES.Button"}
      : {action: "pickOrigin", type, label: `TYPES.Item.${type}`});
    context.canChooseAbilityScores = this.isEditable && scoresPending(this.actor) && !steps.includes("abilities");
    // Spells of 1st level or higher are prepared (2024): a toggle on each, and the count against the classes' limit.
    const choices = spellChoices(this.actor);
    for ( const row of context.actionItems ?? [] ) {
      const item = this.actor.items.get(row.id);
      const time = longUseText(item?.system?.definition?.longUse);
      row.longUse = time ? game.i18n.format("WILDPATH.SHEET.LongUse", {time}) : null;
      // shortcut: only attacks that are no spell say their numbers here, as working out every spell's slows each redraw; a
      // spell's are on its sheet and the action bar. Upgrade when they are kept between redraws.
      const definition = item?.system?.definition;
      row.facts = (definition?.attack && !definition.tags?.includes("spell"))
        ? itemActionLines(item, {costs: false}).map(line => line.join(" ")) : null;
      row.prepares = preparesSpell(item);
      row.prepared = item?.system?.prepared !== false;
      row.barredUnprepared = barredUnprepared(item);
      // A toggle for each feature that may mark this spell (Mystic Arcanum, Spell Mastery, Signature Spells), one with a
      // pool only while its creature has that pool.
      const level = item?.system?.definition?.tags?.includes("spell") ? spellBaseLevel(item.system.definition) : null;
      row.spellChoices = level ? choices.filter(choice => fitsSpellChoice(choice, item.system.definition)).flatMap(choice => {
        const mark = spellChoiceMark(choice, item);
        const pool = spellChoicePool(choice, mark ?? 1, level);
        if ( pool && !(this.actor.system.pools.find(entry => entry.id === pool)?.max > 0) ) return [];
        return [{featureId: choice.id, name: choice.name, level, on: mark !== null}];
      }) : [];
    }
    const preparing = this.actor.items.filter(preparesSpell);
    const limit = preparedSpellLimit(classes, [...this.actor.items]);
    const count = preparedSpellCount(preparing);
    context.preparedSpells = (preparing.length || (limit !== null)) ? {count, limit, over: (limit !== null) && (count > limit)} : null;
    context.dyingModes = {auto: "WILDPATH.SHEET.DyingMode.auto", deathSaves: "WILDPATH.SHEET.DyingMode.deathSaves",
      dies: "WILDPATH.SHEET.DyingMode.dies"};
    return context;
  }

  /** The `updateActor` hook redrawing the shared Bastion's members and the groups to join. */
  #bastionHook = null;

  async _onFirstRender(context, options) {
    await super._onFirstRender(context, options);
    describeTooltips(this.element, (element, full) => this.#describe(element, full));
    showTooltipOnFocus(this.element);
    // Another character joining, leaving or changing its share redraws this sheet; its own updates already do.
    if ( this.actor.type === "character" ) this.#bastionHook = Hooks.on("updateActor", (actor, changes) => {
      if ( (actor === this.actor) || (actor.type !== "character") || !foundry.utils.hasProperty(changes, "system.bastion.shared") ) return;
      const id = this.actor.system.bastion?.shared?.id;
      if ( (id && (actor.system.bastion?.shared?.id === id)) || foundry.utils.hasProperty(changes, "system.bastion.shared.id") ) void this.render();
    });
  }

  /** What a number, a condition or a row's name tells when it is pointed at or focused (templates' `data-tip`). */
  #describe(element, full) {
    const {i18n} = game;
    if ( element.dataset.tip === "roll" ) return this.#describeNumber(element.dataset.roll, full);
    if ( element.dataset.tip === "condition" ) {
      const {name, summary, stacking} = CONFIG.WILDPATH.CONDITIONS[element.dataset.conditionId];
      return conditionTip({conditions: [{name, summary, hint: stacking ? "WILDPATH.SHEET.StackingHint" : null}], full, i18n});
    }
    const item = this.actor.items.get(element.closest("[data-item-id]")?.dataset.itemId);
    if ( !item ) return null;
    const said = {name: item.name, description: descriptionOf(item), full};
    const tip = (item.type === "action") ? actionTip({...said, lines: itemActionLines(item), i18n})
      : itemTip({...said, facts: (item.type === "gear") ? gearFacts(item).map(([label, text, later]) => ({label, text, later})) : []});
    // Its name alone is on the row already.
    return (tip.text || tip.lines.length || tip.more) ? tip : null;
  }

  /** Where a number of the sheet comes from (`data-roll`: "ac", "dc.0", "check.might", "save.might", "skill.stealth"). */
  #describeNumber(roll, full) {
    const {i18n, user} = game;
    const [kind, key] = roll.split(".");
    const {ABILITIES, SKILLS} = CONFIG.WILDPATH;
    const label = {ac: "WILDPATH.SHEET.ArmorClass", dc: "WILDPATH.SHEET.SpellDc", check: "WILDPATH.SHEET.RollCheck", save: "WILDPATH.SHEET.RollSave"}[kind];
    const asked = {ability: (kind === "check") ? key : null, skill: (kind === "skill") ? key : null};
    const breakdown = (kind === "ac") ? armorClassBreakdown(this.actor) : (kind === "dc") ? spellDcBreakdowns(this.actor)[Number(key)]
      : (kind === "save") ? saveBreakdown(this.actor, key) : checkBreakdown(this.actor, asked);
    if ( !breakdown ) return null;
    const ability = ["check", "save"].includes(kind) ? `${i18n.localize(ABILITIES[key].label)}: ` : "";
    const number = ["ac", "dc"].includes(kind) ? breakdown.total : signed(breakdown.total);
    const domains = ["ac", "dc"].includes(kind) ? [] : (kind === "save") ? ["save", `save.${key}`] : checkRollModeDomains(this.actor, asked);
    const modes = domains.length ? this.actor.getRollModes(domains, {context: (kind === "save") ? {} : {check: {...asked, ability: asked.ability ?? SKILLS[key].ability}}}) : [];
    return rollTip({name: `${ability}${i18n.localize((kind === "skill") ? SKILLS[key].label : label)} ${number}`, parts: breakdown.parts, full, i18n,
      reasons: modes.map(entry => ({mode: entry.mode, name: shownContributionName(entry, {user, scene: canvas?.scene})}))});
  }

  _onClose(options) {
    super._onClose(options);
    if ( this.#bastionHook !== null ) Hooks.off("updateActor", this.#bastionHook);
    this.#bastionHook = null;
  }

  /** Foundry disables every control of a sheet it can't edit; these only open, explain or search. */
  _toggleDisabled(disabled) {
    super._toggleDisabled(disabled);
    for ( const control of this.element.querySelectorAll('[data-action="section"], [data-action="openItem"], [data-action="openEffect"], [data-action="explain"], [data-action="bastionMap"], [data-action-filter]') ) control.disabled = false;
  }

  /**
   * A right-click on a stacking condition removes one of its levels (a click adds one). A gear row's quantity is the
   * Item's own field, so it is saved on that Item rather than with the Actor's form.
   */
  async _onRender(context, options) {
    await super._onRender(context, options);
    nameInnerControls(this.element);
    for ( const input of this.element.querySelectorAll("input[data-item-field]") ) {
      input.addEventListener("change", event => {
        event.stopPropagation();
        if ( input.value === "" ) return void (input.value = input.defaultValue);
        const item = this.actor.items.get(input.closest("[data-item-id]")?.dataset.itemId);
        const value = Number(input.value);
        if ( item && Number.isFinite(value) ) void item.update({[input.dataset.itemField]: Math.max(0, value)});
      });
    }
    // The Actions by name: only this window's view, kept while it redraws.
    const filter = this.element.querySelector("[data-action-filter]");
    if ( filter ) {
      filter.value = this.#actionFilter;
      filter.addEventListener("input", () => { this.#actionFilter = filter.value; this.#filterActions(); });
      // Never a reason to save the creature.
      filter.addEventListener("change", event => event.stopPropagation());
      this.#filterActions();
    }
    // A facility's order for this Bastion turn, saved on the facility.
    for ( const select of this.element.querySelectorAll("select[data-item-order]") ) {
      select.addEventListener("change", event => {
        event.stopPropagation();
        const item = this.actor.items.get(select.closest("[data-item-id]")?.dataset.itemId);
        if ( item ) void item.update({"system.current.order": select.value});
      });
    }
    for ( const element of this.element.querySelectorAll("[data-condition-id][data-stacking]") ) {
      element.addEventListener("contextmenu", event => {
        event.preventDefault();
        void this.actor.toggleCondition(element.dataset.conditionId, {levels: -1});
      });
      // From the keyboard: "-" or Backspace lowers it, as a right-click does.
      element.addEventListener("keydown", event => {
        if ( !["-", "Backspace"].includes(event.key) ) return;
        event.preventDefault();
        void this.actor.toggleCondition(element.dataset.conditionId, {levels: -1});
      });
    }
  }

  #actionFilter = "";

  /** Show the Actions whose name holds the filter's text, and the groups with one. */
  #filterActions() {
    const wanted = this.#actionFilter.trim().toLocaleLowerCase();
    for ( const group of this.element.querySelectorAll("[data-action-group]") ) {
      let shown = 0;
      for ( const row of group.querySelectorAll(".action-row") ) {
        row.hidden = !row.querySelector(".row-name")?.textContent.toLocaleLowerCase().includes(wanted);
        if ( !row.hidden ) shown++;
      }
      group.hidden = !shown;
    }
  }

  /** Only its owner hands over what a creature holds: dragged by an observer, it would arrive as a second one. */
  _canDragStart() {
    return this.actor.isOwner;
  }

  /** What another Item gave its creature stays with that Item, so its row can be dragged to the hotbar alone. */
  async _onDragStart(event) {
    const item = this.actor.items.get(event.currentTarget.dataset.itemId);
    if ( !item?.flags.wildpath?.grantedBy ) return super._onDragStart(event);
    event.dataTransfer.setData("text/plain", JSON.stringify({type: HOTBAR_DRAG, uuid: item.uuid}));
  }

  /**
   * A class, species or background dropped from elsewhere asks its level's choices (G8), and a feat its own; closed
   * unanswered, it is not added. A creature has one species and one background: another replaces it, if its player says so.
   * A subclass needs its class there first, and is taken once.
   */
  async _onDropItem(event, item) {
    // An Item dropped on a facility that crafts is what its next Craft orders make.
    const facility = this.actor.items.get(event.target?.closest?.("[data-item-id]")?.dataset.itemId);
    if ( (facility?.type === "facility") && (facility.system.order === "craft") && (item.type !== "facility") && this.isEditable ) {
      if ( !canCraft(item) ) {
        ui.notifications.warn(noticeText(game.i18n.format("WILDPATH.BASTION.CantCraft", {name: this.actor.name, facility: facility.name, item: item.name})));
        return null;
      }
      await facility.update({"system.current.craft": item.uuid, "system.current.progress": 0});
      return null;
    }
    const moved = item.parent?.uuid === this.actor.uuid;
    // A class's level is barred where it starts (`level-up`), before the Item exists; levelUp also runs for a species's,
    // a background's or a feat's own choices, which stay open.
    if ( !moved && (item.type === "class") && this.actor.forbidsActivity(["level-up"]) ) return null;
    const problem = (!moved && (item.type === "subclass")) ? subclassProblem(this.actor, item) : null;
    if ( problem ) {
      ui.notifications.warn(noticeText(game.i18n.format(`WILDPATH.LEVELUP.${problem}`, {name: item.name, actor: this.actor.name, class: subclassClasses(item.system).join(", ")})));
      return null;
    }
    // A feat's own choices (the ability it increases) are asked as when a level gives it.
    const asks = !moved && (LEVELLED.has(item.type) || ((item.type === "feature") && !!item.system.advancement?.length));
    const old = (!moved && ORIGIN_TYPES.has(item.type)) ? [...this.actor.items].filter(entry => entry.type === item.type) : [];
    if ( old.length ) {
      const names = {old: old.map(entry => entry.name).join(", "), name: item.name};
      const gives = type => old.filter(entry => entry.system.advancement?.some(step => step.type === type));
      const lines = ["Swap", ...(gives("equipment").length ? ["SwapKeeps"] : []),
        ...(gives("improvement").some(entry => !entry.flags?.wildpath?.increases) ? ["SwapUnrecorded"] : [])];
      const yes = await foundry.applications.api.DialogV2.confirm({classes: ["wildpath", "themed", "theme-light"],
        window: {title: game.i18n.format("WILDPATH.LEVELUP.SwapTitle", names)},
        content: lines.map(key => `<p>${foundry.utils.escapeHTML(game.i18n.format(`WILDPATH.LEVELUP.${key}`, names))}</p>`).join(""), rejectClose: false});
      if ( !yes ) return null;
    }
    const refill = asks ? keepingFull(this.actor, {pools: item.type !== "class"}) : null;
    const pools = asks ? poolMaxima(this.actor) : undefined;
    // A background raises the scores, so untouched ones are generated before it comes; closed, they can still be typed.
    if ( asks && (item.type === "background") && this.isEditable && scoresPending(this.actor) && scoresUntouched(this.actor) ) await chooseAbilityScores(this.actor);
    const {created, given} = await receiveItem(this.actor, item, dropped => super._onDropItem(event, dropped));
    if ( !created || !asks ) return created;
    const answered = await levelUp(this.actor, created, LEVELLED.has(created.type)
      ? {level: created.type === "class" ? (Number(created.system.levels) || 1) : 0, replacing: old, pools} : {level: 0, confirm: false});
    // Only once the new one's choices are made; one deleted while they were open is gone already.
    if ( answered ) for ( const {id} of old ) await this.actor.items.get(id)?.delete();
    // One moved here from another creature stays: its original is gone.
    const refused = !answered && !given;
    if ( refused ) {
      await created.delete();
      ui.notifications.info(noticeText(game.i18n.format("WILDPATH.LEVELUP.Closed", {name: created.name})));
    }
    await refill();
    return refused ? null : created;
  }

  /**
   * Only the edited field is saved. Pool fields are written as `system.pools.<index>.<field>`; V14 drops ArrayField
   * element paths, so they are folded into the whole stored array.
   * @override
   */
  _processFormData(event, form, formData) {
    keepEdited(event, form, formData.object);
    restoreBlankNumbers(form, formData.object);
    const data = super._processFormData(event, form, formData);
    // Training is typed as a comma-separated list.
    for ( const key of TRAINING ) {
      const value = data.system?.training?.[key];
      if ( typeof value === "string" ) data.system.training[key] = value.split(",").map(entry => entry.trim()).filter(Boolean)
        // A language or tool typed by its name is stored as its key ("Elvish": "elvish"); anything else as typed.
        .map(entry => ((key === "languages") ? languageKey(entry) : (key === "tools") ? trainedTool(entry) : entry));
    }
    // Rules compare a subtype with lower-case words ("goblinoid").
    const details = data.system?.details;
    if ( typeof details?.subtype === "string" ) details.subtype = details.subtype.trim().toLowerCase();
    // The field shows at least what the level needs: only a number someone typed is stored, so that minimum stays derived.
    if ( details && (details.xp === experienceOf(this.actor)) ) delete details.xp;
    const pools = data.system?.pools;
    if ( pools && !Array.isArray(pools) ) {
      const stored = this.actor.toObject(true).system.pools;
      for ( const [index, changes] of Object.entries(pools) ) {
        if ( stored[Number(index)] ) Object.assign(stored[Number(index)], changes);
      }
      data.system.pools = stored;
    }
    return data;
  }

  /* -------------------------------------------- */
  /*  Action Handlers                              */
  /* -------------------------------------------- */

  /** @this {WildPathActorSheet} */
  static async #onUseItem(event, target) {
    const item = this.actor.items.get(target.closest("[data-item-id]")?.dataset.itemId);
    if ( !item ) return;
    // Item#use() already surfaces a specific failure notification; nothing further to show here.
    await item.use({aim: true});
  }

  /** @this {WildPathActorSheet} A click adds a level to a stacking condition, else toggles it. */
  static async #onToggleCondition(event, target) {
    const element = target.closest("[data-condition-id]");
    const conditionId = element?.dataset.conditionId;
    if ( !conditionId ) return;
    if ( element.dataset.stacking !== undefined ) return this.actor.toggleCondition(conditionId, {levels: 1});
    const active = this.actor.statuses.has(conditionId);
    await this.actor.toggleCondition(conditionId, {levels: active ? -1 : 1});
  }

  /** @this {WildPathActorSheet} */
  static async #onRest(event, target) {
    const recovery = target.dataset.recovery;
    // A barred rest spends no Hit Dice either.
    if ( this.actor.forbidsActivity(restTags(recovery)) ) return;
    const inFight = () => {
      if ( game.user.isGM || !movementTracked(this.actor) ) return false;
      ui.notifications.warn(noticeText(game.i18n.format("WILDPATH.REST.InCombat", {name: this.actor.name})));
      return true;
    };
    const refused = () => !freeToRest([this.actor]).length || inFight();
    if ( refused() ) return;
    if ( (recovery === "longRest") && !(await foundry.applications.api.DialogV2.confirm({classes: ["wildpath", "themed", "theme-light"],
      window: {title: game.i18n.format("WILDPATH.REST.LongRestTitle", {name: this.actor.name})},
      content: `<p>${game.i18n.localize("WILDPATH.REST.LongRestAsk")}</p>${earlyRestText([this.actor])}${campSuppliesText([this.actor])}`, rejectClose: false})) ) return;
    // A short rest first asks which Hit Dice to spend (2024); closing that dialog cancels the rest.
    // At 0 Hit Points there is nothing to ask: rest() says why, and its hour still passes.
    const asksDice = (recovery === "shortRest") && this.actor.restBenefits(recovery);
    const dice = asksDice ? await WildPathActorSheet.#askHitDice(this.actor, "WILDPATH.SHEET.ShortRest") : {};
    if ( dice === null ) return;
    // A fight can begin while either window is open.
    if ( refused() ) return;
    if ( asksDice ) await this.actor.spendHitDice(dice);
    if ( await restActor(recovery, this.actor, {refused: inFight}) ) await announceRest(recovery, [this.actor]);
  }

  /** @this {WildPathActorSheet} Hit Dice for a Short Rest already taken (the GM's Party Rest): no second rest. */
  static async #onSpendHitDice() {
    if ( this.actor.forbidsActivity(restTags("shortRest")) ) return;
    if ( !this.actor.restBenefits("shortRest", {taken: true}) ) {
      ui.notifications.warn(noticeText(game.i18n.format(noRestReason(this.actor, "shortRest"), {name: this.actor.name})));
      return;
    }
    const dice = await WildPathActorSheet.#askHitDice(this.actor, "WILDPATH.SHEET.SpendHitDice");
    if ( dice !== null ) await this.actor.spendHitDice(dice);
  }

  /** How many of each size of Hit Die to spend: `{faces: count}`, `{}` with none to spend, null when cancelled. `ok`: its button. */
  static async #askHitDice(actor, ok) {
    const pools = hitDicePools(actor);
    if ( !pools.length ) return {};
    const health = actor.system.resources.health;
    const rows = pools.map(pool => `<label>${game.i18n.format("WILDPATH.REST.HitDiceSpend", {die: pool.id.slice("hit-die.".length),
      value: pool.value, max: pool.max})} <input type="number" name="${pool.id.slice("hit-die.d".length)}" value="0" min="0"
      max="${pool.value}" step="1"></label>`).join("");
    const answer = await foundry.applications.api.DialogV2.input({classes: ["wildpath", "themed", "theme-light"],
      window: {title: game.i18n.format("WILDPATH.REST.ShortRestTitle", {name: actor.name})},
      content: `<p>${game.i18n.format("WILDPATH.REST.HitDiceHint", {value: health.value, max: health.max})}</p>${rows}`,
      ok: {label: game.i18n.localize(ok)},
      rejectClose: false
    });
    return answer ? Object.fromEntries(Object.entries(answer).map(([faces, count]) => [faces, Number(count) || 0])) : null;
  }

  /** @this {WildPathActorSheet} An ability check, skill check or saving throw. */
  static async #onRollTest(event, target) {
    const {ability, skill, save} = target.dataset;
    await this.actor.rollTest({ability: ability ?? null, skill: skill ?? null, save: save ?? null});
  }

  /** @this {WildPathActorSheet} Prepare or unprepare a spell; preparing more than the classes allow warns, not blocks. */
  static async #onTogglePrepared(event, target) {
    const item = this.actor.items.get(target.closest("[data-item-id]")?.dataset.itemId);
    if ( !item ) return;
    const prepared = item.system.prepared === false;
    await item.update({"system.prepared": prepared});
    const limit = preparedSpellLimit(this.actor.items.filter(entry => entry.type === "class"), [...this.actor.items]);
    const count = preparedSpellCount(this.actor.items);
    if ( prepared && (limit !== null) && (count > limit) ) {
      ui.notifications.warn(noticeText(game.i18n.format("WILDPATH.SHEET.PreparedOver", {name: this.actor.name, count, limit})));
    }
  }

  /** @this {WildPathActorSheet} Mark a spell for a feature's spell choice (spellcasting.mts spellChoiceToggle), or unmark it. */
  static async #onToggleSpellChoice(event, target) {
    const item = this.actor.items.get(target.closest("[data-item-id]")?.dataset.itemId);
    const choice = spellChoices(this.actor).find(entry => entry.id === target.dataset.featureId);
    if ( !item || !choice ) return;
    const toggled = spellChoiceToggle(choice, item, [...this.actor.items]);
    if ( toggled.full ) return ui.notifications.warn(noticeText(game.i18n.format("WILDPATH.SHEET.SpellChoiceFull", {name: choice.name, count: choice.count})));
    await this.actor.updateEmbeddedDocuments("Item", toggled.updates);
  }

  /** @this {WildPathActorSheet} Generate the six ability scores (standard array, point buy or 4d6). */
  static async #onAbilityScores() {
    const refill = keepingFull(this.actor, {pools: true});
    await chooseAbilityScores(this.actor);
    await refill();
  }

  /** @this {WildPathActorSheet} A class, species or background picked from a list of the compendiums' comes as one dropped does. */
  static async #onPickOrigin(event, target) {
    const item = await pickFromCompendiums(target.dataset.type);
    if ( item ) await this._onDropItem(event, item);
  }

  /** @this {WildPathActorSheet} The next level of a class. */
  static async #onLevelUp(event, target) {
    if ( this.actor.forbidsActivity(["level-up"]) ) return;
    const item = this.actor.items.get(target.dataset.itemId);
    if ( !item ) return;
    const refill = keepingFull(this.actor);
    await levelUp(this.actor, item, {level: (Number(item.system.levels) || 1) + 1});
    await refill();
  }

  /** @this {WildPathActorSheet} */
  static async #onCreateItem(event, target) {
    const type = target.dataset.type;
    const name = game.i18n.format("WILDPATH.SHEET.NewItem", {type: game.i18n.localize(CONFIG.Item.typeLabels?.[type] ?? type)});
    // A new Action starts from a valid definition (one Action, no effect) for the sheet's editor to build on.
    const system = type === "action" ? {definition: {schemaVersion: 1, id: `action:${foundry.utils.randomID()}`, label: name,
      costs: {allOf: [{capability: "action", amount: 1}]}}} : {};
    const [item] = await this.actor.createEmbeddedDocuments("Item", [{type, name, system}]);
    item?.sheet?.render(true);
  }

  /** @this {WildPathActorSheet} */
  static async #onEnlargeFacility(event, target) {
    const item = this.actor.items.get(target.closest("[data-item-id]")?.dataset.itemId);
    if ( item ) await enlargeFacility(item);
  }

  static #onBastionMap() {
    // A shared Bastion's map is one window: opened from a second member's sheet, it comes to the front.
    void (foundry.applications.instances.get(WildPathBastionMap.idOf(this.actor)) ?? new WildPathBastionMap(this.actor)).render(true);
  }

  /** @this {WildPathActorSheet} A new shared Bastion, this character its first member. */
  static async #onFoundBastion() {
    await shareBastion(this.actor, foundry.utils.randomID());
  }

  /** @this {WildPathActorSheet} Joining the shared Bastion picked beside the button. */
  static async #onJoinBastion(event, target) {
    const id = target.closest(".bastion")?.querySelector("select[data-bastion-join]")?.value;
    if ( id ) await shareBastion(this.actor, id);
  }

  /** @this {WildPathActorSheet} Leaving the shared Bastion; the GM may remove another member (`data-actor-id`). */
  static async #onLeaveBastion(event, target) {
    const actor = target.dataset.actorId ? game.actors.get(target.dataset.actorId) : this.actor;
    if ( actor ) await shareBastion(actor, "");
  }

  static async #onOpenItem(event, target) {
    this.actor.items.get(target.closest("[data-item-id]")?.dataset.itemId)?.sheet?.render(true);
  }

  /** @this {WildPathActorSheet} */
  static async #onDeleteItem(event, target) {
    await this.actor.items.get(target.closest("[data-item-id]")?.dataset.itemId)?.deleteDialog({classes: ["wildpath", "themed", "theme-light"]});
  }

  /**
   * @this {WildPathActorSheet} Equipping gear turns its rules on (`system.active`). In an encounter a player's Shield takes
   * the Action and its body armor stays as it is (payDonning); the GM's never does.
   * What holds itself to its creature (an `Unremovable` rule) a player can't take off.
   */
  static async #onToggleEquipped(event, target) {
    const item = this.actor.items.get(target.closest("[data-item-id]")?.dataset.itemId);
    if ( !item ) return;
    const refusal = game.user.isGM ? null : (item.system.active && unremovable(item, this.actor).length) ? "Unremovable" : await payDonning(item, this.actor);
    if ( refusal ) return void ui.notifications.warn(noticeText(game.i18n.format(`WILDPATH.SHEET.${refusal}`, {name: item.name})));
    await item.update({"system.active": !item.system.active});
  }

  /** End one of an Item's enchantments (an infusion): only its own rules go. */
  static async #onEndEnchantment(event, target) {
    const item = this.actor.items.get(target.closest("[data-item-id]")?.dataset.itemId);
    const effect = item?.effects?.get(target.dataset.effectId);
    // One that holds its Item to its creature (a curse) stays; any other may go.
    if ( effect && holdsItself(item, this.actor, effect) ) return;
    await effect?.delete();
  }

  /**
   * 2024: a creature is attuned to at most three magic items at once: an Item, or a binding on one (`data-effect-id`: a
   * Luck Blade on a Longsword, Q43).
   */
  static async #onToggleAttuned(event, target) {
    const item = this.actor.items.get(target.closest("[data-item-id]")?.dataset.itemId);
    const binding = target.dataset.effectId ? item?.effects?.get(target.dataset.effectId) : null;
    if ( !item || (target.dataset.effectId && !binding) ) return;
    const attuning = (binding ? binding.flags?.wildpath?.enchantment?.attunement : item.system.attunement) === "required";
    if ( !attuning && holdsItself(item, this.actor, binding) ) return;
    const refusal = attuning ? attunementRefusal(item, this.actor, binding) : null;
    if ( refusal ) return void ui.notifications.warn(noticeText(game.i18n.format(`WILDPATH.SHEET.${refusal.key}`, refusal.data)));
    // Who may attune (its `AttunementRequirement` rules): refused by name; the GM may do it anyway.
    const unmet = attuning ? unmetAttunement(item, this.actor, binding) : [];
    if ( unmet.length ) {
      const text = game.i18n.format("WILDPATH.SHEET.AttuneUnmet", {name: item.name, who: unmet.join("; ")});
      if ( !game.user.isGM ) return void ui.notifications.warn(noticeText(text));
      const {DialogV2} = foundry.applications.api;
      const anyway = await DialogV2.confirm({classes: ["wildpath", "themed", "theme-light"], window: {title: "WILDPATH.SHEET.AttunementHeading"},
        content: `<p>${foundry.utils.escapeHTML(text)}</p><p>${game.i18n.localize("WILDPATH.SHEET.AttuneAnyway")}</p>`});
      if ( !anyway ) return;
    }
    const value = attuning ? "attuned" : "required";
    await (binding ? binding.update({"flags.wildpath.enchantment.attunement": value}) : item.update({"system.attunement": value}));
  }

  /** @this {WildPathActorSheet} */
  static async #onCreateEffect(event, target) {
    const [effect] = await this.actor.createEmbeddedDocuments("ActiveEffect", [{type: "effect", system: {},
      name: game.i18n.localize("WILDPATH.SHEET.NewEffect"), img: "icons/svg/aura.svg"}]);
    effect?.sheet?.render(true);
  }

  /** @this {WildPathActorSheet} */
  static async #onOpenEffect(event, target) {
    this.#effectFor(target)?.sheet?.render(true);
  }

  /** @this {WildPathActorSheet} */
  static async #onToggleEffect(event, target) {
    const effect = this.#effectFor(target);
    await effect?.update({disabled: !effect.disabled});
  }

  /** @this {WildPathActorSheet} */
  static async #onDeleteEffect(event, target) {
    await this.#effectFor(target)?.deleteDialog({classes: ["wildpath", "themed", "theme-light"]});
  }

  /** @this {WildPathActorSheet} */
  static async #onReleaseEffect(event, target) {
    const effect = this.#effectFor(target);
    if ( effect ) await game.wildpath?.automation?.releaseStored?.(effect);
  }

  #effectFor(target) {
    return this.actor.effects.get(target.closest("[data-effect-id]")?.dataset.effectId) ?? null;
  }
}

/** Whether `item`, or `binding` on it, is not this player's to take off or unattune (`unremovable`; a binding: by its own rules), said so. */
function holdsItself(item, actor, binding=null) {
  if ( game.user.isGM || !unremovable(item, actor).some(rule => !binding || binding.system?.ruleElements?.includes(rule)) ) return false;
  ui.notifications.warn(noticeText(game.i18n.format("WILDPATH.SHEET.Unremovable", {name: item.name})));
  return true;
}
