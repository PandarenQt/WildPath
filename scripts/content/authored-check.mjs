import {readFileSync} from "node:fs";
import {fileURLToPath, pathToFileURL} from "node:url";
import {join} from "node:path";
import {WILDPATH} from "../../module/config.mjs";
import {builderGaps} from "../../module/helpers/action-builder.mjs";
import {ECONOMY_CAPABILITIES} from "../../module/helpers/action-economy.mjs";
import {summarizeActionDefinition} from "../../module/helpers/action-definition-summary.mjs";
import {CREATURE_TYPE_IDS, ruleGaps} from "../../module/helpers/rule-builder.mjs";
import {normalizeRuleElementType} from "../../module/helpers/rule-elements.mjs";
import {flagsOf} from "./authored-flags.mjs";
import {applyEntry, entriesOf, unnamed} from "./authored.mjs";
import {lintsOf, some} from "./authored-lints.mjs";
import {LANGUAGES} from "../../module/helpers/level-up.mjs";
import {DAMAGE_TYPES, slugify} from "./dnd5e-to-wildpath.mjs";
import {readPack} from "./packs.mjs";

/**
 * What is wrong with a file of authored rules (authored.mjs), for whoever writes it; nothing is written:
 *
 *   node scripts/content/authored-check.mjs <authored file> --items <converted-items dump> [--only <text of a name>] [--explain]
 *
 * The dump is authored-work.mjs's (`<book>-items.json`). For each entry, on every item it is for:
 * - `error`: it would be refused whole: its shape, the engine's validators, an Action it does not have, a changed text;
 * - `check`: the engine takes it, and it is probably not what was meant: a shape that does nothing (authored-lints.mjs), a word no SRD rule has there (most misspelt keys,
 *   facts and tags do nothing without a sound), a condition, damage type, ability or pool nobody has, automation twice;
 * - `sheet`: what the item sheet can only show as JSON. No mistake, but a shape without it is easier to homebrew from;
 * - `by hand`: Actions still by hand that the entry says nothing of, and notes that go: say in byHand what is still true.
 */

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const ABILITIES = Object.keys(WILDPATH.ABILITIES);
const isObject = value => Boolean(value) && (typeof value === "object") && !Array.isArray(value);
/** Objects whose keys are ids or numbers, not words of a shape. */
const OPEN = new Set(["rows", "metadata", "options", "source", "system", "keep", "levelByResourceId"]);
/** Rows of damage, and what a choice or one of its options can bring. */
const DAMAGE_ROWS = ["damage", "sourceDamage", "rider.damage"];
const CHOICE_EFFECT_KEYS = "effect effects damage healing check range duration concentration tags statuses ruleElements from to pools pools.resourceId pools.faces levelChoiceId baseLevel perLevel level min max amount amountExpression "
  + "componentIds collection dice dice.number dice.faces bonus actsFrom";
/** Shapes the engine reads (each from its reader or validator) that no SRD document happens to use, by rule type, or by where in an Action. */
const ALSO_READ_AT = {
  TestOffer: "tests pool amount faces number bonus add addAbility reroll rollMode setNatural succeed fail forceHit uncritical before targeted spend spend.max spend.per side range rangeTo reaction anyResult seen unseen others nonhostile against "
    + "tagsAll whileStatus whileStatus.allies whileStatus.foes unlessStatus givenStatus heldUntilGiven natural requires",
  Modifier: "onlyWhen",
  RollMode: "onlyWhen",
  RollOutcome: "force damageTypes fromTypes critical margin threshold widen count dice once onlyWhen",
  ExtraDamage: "id natural minimum subtract damageTypes metadata",
  DamageDieMinimum: "minimum damageTypes",
  DamageReduction: "amount damageTypes tags attackOnly from notFrom limit",
  DamageAbsorption: "amount damageTypes tags attackOnly pool",
  GrantResistance: "from notFrom tags",
  GrantImmunity: "from notFrom heals",
  GrantVulnerability: "from notFrom",
  GrantSense: "add extend of",
  Unseen: "by",
  Compel: "move feet attack anchor anchor.condition forced heading dash reaction saves",
  GrantMovement: "extend aloft",
  GrantLight: "sunlight",
  GrantLanguage: "writtenOnly spokenOnly understood",
  Proficiency: "domains level",
  Forbid: "reason",
  SummonRules: "rules",
  AvoidOpportunityAttacks: "feet from",
  Trigger: "actionId ownTurn actsFor once whileFeature whileStatus asOpportunity at rounds rounds.from rounds.every around.on around.anchor around.includeAnchor around.includeSelf",
  Action: "grantItems.items grantItems.quantity grantItems.lasts grantItems.lasts.until grantItems.lasts.value grantItems.lasts.units grantItems.replaces configuration.optionsFrom.lists configuration.optionsFrom.school configuration.optionsFrom.level configuration.optionsFrom.minLevel configuration.optionsFrom.maxLevel rest actsFrom actsFrom.bond actsFrom.status actsFrom.within actsFrom.eligible actsFrom.sight actsFrom.orSelf swapInitiative targetChoice.count longUse longUse.value longUse.units replacesAttack storeSpell.replaces configuration.maxValue configuration.optionsFrom.amount configuration.optionsFrom.amountExpression configuration.optionsFrom.items sourceDamage sourceDamage.id sourceDamage.expression sourceDamage.damageType damage.missOutcomePolicy healing.appliesTo.range check.dc.valueExpression check.against check.dc.against check.contest.tie check.dc.valueExpression.creature check.dc.valueExpression.value "
    + "draw.bonus uses.when uses.with.effects uses.with.damage retarget.eligible targeting.maxSizeAboveSource transform.formRef save.abilities save.check targetPools targetPools.resourceId targetPools.amount targetPools.amountExpression targetPools.takes targetPools.maxLevel targetPools.on push.from push.half push.self push.random push.impact push.impact.expression push.impact.damageType push.impact.per push.impact.struck push.impact.struck.save push.impact.struck.save.ability push.impact.struck.save.abilities push.impact.struck.save.dc push.impact.struck.save.dc.value push.impact.struck.save.dc.valueExpression push.impact.effects push.success push.failedBy push.failedBy.by push.failedBy.distance push.up ends.ownAreas ends.summonedBy ends.control ends.instead ends.instead.repeatSave ends.instead.addTime ends.instead.addTime.value ends.instead.addTime.units "
    + "teleport.to teleport.to.marks teleport.to.random teleport.who deathSaves deathSaves.on deathSaves.failures deathSaves.failures.add deathSaves.failures.set deathSaves.successes deathSaves.successes.add deathSaves.successes.set "
    + "summon.copyTarget.hitPoints summon.copyTarget.temporaryHitPoints summon.endsWithSummoner summon.endsWhen summon.endsWhen.when summon.endsWhen.feet summon.fades "
    + "summon.controllerCosts summon.controllerCosts.allOf summon.controllerCosts.allOf.capability summon.controllerCosts.allOf.amount",
  "Action:rider": "teleportNextTo healing.expression addRollMode saveOutcomePolicy rerollDamage rerollDamage.count rerollDamage.damageTypes reduceDamage.types reduceDamage.all reduceDamage.afterResistance leaveAt critical redirectDamage.share redirectDamage.damageType "
    + ["attackPenalty", "reduceDamage", "damagePenalty", "missChance"].map(key => `${key}.multiply`).join(" "),
  "Action:effects": "stage stage.change stage.set toggle maxSize amount.temporaryHealth amount.expression raisesHealth temporaryHealthVanishes replacesEarlier whenDamaged whenHealed whenDropped endsWhen.feet endsWhen.willing endsWhen.status endsWhen.of endsWhen.where",
  Aura: "bearerOnly eligible",
  AttunementRequirement: "label classes species spellcaster ability score requires",
  CreatureType: "creatureType subtype mode",
  AttunementGroup: "group shares single",
  Unremovable: "tags",
  ControlCreature: "link",
  CompanionLimit: "challenge creatureTypes sizeAbove levels levels.free levels.per",
  "Action:area.persistence": "difficultTerrain.cost replacesEarlier endsBeyond includesSpace budget.damage budget.springs budget.leaves margin margin.distance margin.side margin.persistence",
  "Action:configuration.effects": `per ${CHOICE_EFFECT_KEYS}`,
  "Action:configuration.options.effects": `key value value.value ${CHOICE_EFFECT_KEYS}`,
  ...Object.fromEntries(DAMAGE_ROWS.map(rows => [`Action:${rows}`, "ignoreResistance ignoreImmunity unreducible toZero"]))
};
const ALSO_READ = new Set(Object.entries(ALSO_READ_AT).flatMap(([at, keys]) => keys.split(" ").map(key => `${at}${at.includes(":") ? "." : ":"}${key}`)));
/** What an effect of a choice or an option brings, by its key, and the part of its Action that then reads it. */
const CHOICE_PARTS = {effects: "effects", damage: "damage", healing: "healing", check: "check", range: "range", duration: "effects.duration", actsFrom: "actsFrom"};
/** An area is read alike wherever it is carried: by a creature, by what an Action summons, as what another leaves. */
const sameArea = word => word.replace(/^(?:CarriedArea:area|Action:summon\.area|Action:area\.persistence\.(?:budget\.leaves|margin))\./, "Action:area.");
/**
 * Any of the words in `list`, as one expression. Each stands for itself but `(one|other)`, either or nothing (`(|.spell)`), and
 * `<id>`: letters, digits and hyphens; `<path>`: those and dots; `<word>`, `<number>`, `<digit>`, `<type>`: a damage type; `*` at its end: anything more.
 */
const PARTS = {id: "[\\w-]+", path: "[\\w.-]+", word: "\\w+", number: "\\d+", digit: "\\d", type: "[a-z]+"};
const anyOf = list => new RegExp(`^(?:${list.map(text => text.replace(/[.{}]/g, "\\$&").replace(/<(\w+)>/g, (_all, part) => PARTS[part]).replace(/\*$/, ".*")).join("|")})$`);
const either = list => `(${list.join("|")})`;
const ABILITY = either(ABILITIES), DAMAGE_TYPE = either(DAMAGE_TYPES), SPEED = "(walk|fly|swim|climb|burrow)";

/** Domains a reader asks for that no SRD rule of the type applies to. */
const ALSO_DOMAINS = {
  Modifier: anyOf([`speed.${SPEED}`, "attunement.max(|.<id>)", "castingLevel(|.slot|.ceiling)", "concentration.max", "pushed(|.away|.toward)", "speed.dash(|.feet)", "movement.free", "range(|.spell|.normal|.long|.multiplier|.normal.multiplier|.long.multiplier)", "reach(|.touch)", "ammunition", "defense.damageThreshold", "size", "initiative", "perceived", "passive(|.<id>)", "dc.(feature|escape)", "concentration", "save.death", "healing(|.spell|.received|.received.multiplier|.received.ceiling)", "temporaryHealth.received", "fall.(ignored|glide)", `speed.(minimum|${SPEED}.minimum)`, "terrain.ignore.<id>", "terrain.cost(|.<id>)", "grapple.drag(|.smaller)", "spells.prepared", "breath(|.multiplier|.minimum)", "carrying.(size|unburdened|capacity.multiplier)", "pools.<path>.max"]),
  RollOutcome: anyOf(["check", "check.*", "attack", "attack.*", "attacked", "save", "save.*", "healing(|.spell|.received|.hitDie)", "damage.received"]),
  Proficiency: anyOf(["(check|save|tool).{{<id>}}", "weapon.*", "armor.(light|medium|heavy|shield)"]),
  RollMode: anyOf(["imposed.save(|.<word>)", "concentration", "initiative", `attack.${ABILITY}`])
};
/** The same for events, tags and the paths of facts (rule-elements.md "Automatic triggers", automation-events.mjs). */
const ALSO_EVENTS = new Set(["gear.equipped", "gear.attuned", "creature.dropped", "summon.ended", "test.resolved", "healing.received", "deathSave.resolved", "creature.downed", "fall.landed", "round.started", "round.ended", "action.cast", "action.received", "check.failed", "effect.applied", "movement.transition-proposed"]);
const ALSO_TAGS = anyOf([
  "(spell|id|cost|restore|hit|school|weapon|tool|component|against|status|damage|metamagic|category|attack|extra):*",
  // A check's own ability and skill, and a rest's kind.
  either(Object.keys(WILDPATH.SKILLS)), "rest:<word>",
  "cast", "slot", "metal", "heals", "magical", "countered", "metamagic", "death-save", "healing:temporary", "impact", ABILITY,
  "hit", "critical", "melee", "ranged", "weapon", "unarmed", "thrown", "opportunity"
]);
const ALSO_FACTS = anyOf([
  "affliction.buildUp", "rangeType",
  // Its creature, and what is around it.
  "bloodied", "damaged", "largerBy", "firstTurn", "acted", "round", "startedThisTurn.*", "environment.*", `speeds.${SPEED}`, "enemiesWithin.([5-9]|[1-5][05]|60)", "(disadvantage|advantage).id", "choices.<id>.metadata.castingLevel",
  "actor(System|.system).details.(level|type|subtype|threat|alignment)", `actor(System|.system).abilities.${ABILITY}.(value|saveProficient)`, "actor(System|.system).resources.health.(value|max|temp)",
  "actor(System|.system).skills.<id>.proficiency", "actor(System|.system).spellcasting.ability",
  // The roll.
  "(hits|misses)OnTarget", "hitNumber", "event.data.(hits|misses)OnTarget",
  "attack.(ownTurn|targetHostile|targetFriendly|targetImmune.<id>|targetPlace.(light|inSunlight|inBrightLight|environment.<path>))", "immune.<id>", "fromSource.<id>", "(is|controlledBy|summonedBy|bondedTo)Source", "place.(light|inSunlight|inBrightLight|environment.<path>)",
  "attack.(firstTurn|firstInOrder|attackedThisTurn|longRange|movedToward|helpedByAlly|attackerSubtype|attackerAlignment|attackerSize)", "attack.target(Alignment|Size|LargerBy|Concentrating)", "firstInOrder", "attack.target(Type|Subtype|Flying)", "attack.adjacent*", "attack.from(Attacker|Target).*",
  "save.(distance|immune.<id>|ability|concentration|fighting|allied|fromSource|saverType|saverSubtype|saverSize|sourceType|sourceSubtype|(saver|source)Alignment)", "save.(fromSource|fromSaver|resists|immuneTo).<id>",
  "check.(initiative|skill|ability|proficient)",
  // A reaction's two creatures.
  "(target|source)(Subtype|Alignment)", "sourceTurn", "targetHealth.(value|max|temp)", "targetEffects.<id>", "targetFrom.{self}.*",
  "to(Source|Target).{self}.(self|sees|visible|undeceived|controlledBy|hostile|distance|size|largerBy|movedToward)",
  // The event: any, the Action's, a d20 test's, damage's, and an ending's.
  "event.targets.length", "event.data.(targetCount|castLevel|area|harmsTarget|attacks|attackRollMode)", "event.data.action.(id|activationCost.allOf.<digit>.capability)",
  "event.data.attackResolution.(hits|misses).length", "event.data.attackResults.0.(margin|outcome)", "event.data.attackResults.0.roll.(mode|total|die)",
  "event.data.(test|ability|skill|success|natural|dropped|doubles|total|margin|concentration|successes|failures|stable|died|rolled)",
  "event.data.(|relations.{self}.)(damage|wouldDrop|saveSuccess)", "event.data.(|relations.{self}.)health(|Coming).(from|to|max)", "event.data.(|relations.{self}.)damageByType.<type>",
  "event.data.(|relations.{self}.)dice.(|weapon.|parts.<id>.)(count|total|first|highest|lowest|maximum|same|shows.<number>)",
  `event.data.damageTaken.${DAMAGE_TYPE}`, "event.data.damageTypes.(length|<digit>)",
  "fall.(feet|landedOn)", "event.data.(feet|landedOn)",
  "event.data.(killed|hostile|targetType|targetSubtype|targetAlignment|size|challenge|reason|endedBy|from|round)",
  // Hit Points regained, an Action's healing, and what a reaction took off a hit.
  "event.data.(amount|overheal|self|hitDice)", "event.data.healing.(|targets.<digit>.)(amount|overheal)", "event.data.healing.total",
  "event.data.healing.dice.(|parts.<id>.)(count|total|first|highest|lowest|maximum|same|shows.<number>)", "event.data.reducers.{self}.(to|amount|actionId)"
]);

/**
 * Everything a list of documents says, by kind: `shape` (each key where it stands: `Aura:radius`, `Action:save.dc.value`),
 * `fact` (paths predicates and expressions read), `tag`, `domain:<rule type>`, `event`, `kind`, `status` (what effects are
 * known by), `asked` (statuses predicates ask for), `pool` (granted), `spent`, `damage`, `ability`,
 * `identifier` (its documents' own) and `named` (those its rules count or ask for), `either` (paid in one of several costs).
 */
export function wordsOf(items) {
  const words = {};
  const say = (kind, ...list) => { words[kind] ??= new Set(); for ( const word of list.flat() ) if ( (typeof word === "string") && word ) words[kind].add(word); };
  const rule = value => {
    const type = normalizeRuleElementType(value?.type);
    const data = {...value?.data};
    say(`domain:${type}`, data.domains ?? data.domain ?? []);
    say("spent", [data.domains ?? data.domain ?? []].flat().map(domain => /^pools\.(.+)\.max$/.exec(domain)?.[1]));
    // A pool's grant is not a use of it.
    if ( type === "GrantResource" ) { say("pool", data.resourceId); delete data.resourceId; }
    if ( type === "Trigger" ) { say("event", data.event); say("kind", data.kind); say("named", data.whileFeature); say("spent", data.zeroHp?.pool ?? data.zeroHp?.dc?.usesPool); }
    if ( type === "ResourceCap" ) say("spent", data.resources ?? []);
    if ( ["TestOffer", "DamageAbsorption", "Modifier"].includes(type) ) say("spent", data.pool);
    if ( data.ability ) say("ability", data.ability);
    if ( data.addAbility ) say("ability", data.addAbility);
    say("condition", (type === "ConditionImmunity") ? (data.conditions ?? []) : []);
    walk(data, type);
    walk({predicate: value?.predicate}, type);
  };
  // The type a path names is a word of its own.
  const fact = (...paths) => { say("fact", paths); say("damage", paths.map(path => /\bdamageByType\.([\w-]+)$/.exec(path)?.[1])); };
  const predicate = value => {
    if ( Array.isArray(value) ) return value.forEach(predicate);
    if ( !isObject(value) ) return;
    say("tag", value.tagsAny ?? [], value.tagsAll ?? [], value.notTagsAny ?? []);
    say("asked", value.hasCondition ?? [], value.missingCondition ?? []);
    say("spent", value.poolEmpty ?? [], value.poolLeft?.pool ?? value.poolLeft ?? [], value.poolBelowMax ?? []);
    say("named", String(value.hasFeature ?? "").split(":")[0] || [], value.itemCount?.items ?? []);
    for ( const key of ["equals", "oneOf", "atMost", "atLeast"] ) if ( value[key] ) { fact(value[key].path, value[key].valuesPath); expression(value[key].value); }
    say("skill", value.proficientSkill);
    say("language", value.knowsLanguage);
    counted(value.creatureCount);
    for ( const key of ["all", "any", "not"] ) predicate(value[key]);
    predicate(value.related?.predicate);
  };
  // What a count of creatures asks of each.
  const counted = filter => { say("asked", filter?.status); say("creature", filter?.creatureType); };
  // A rider's `{all: true}` is all of the damage.
  const isPredicate = value => isObject(value) && (value.all !== true) && ["all", "any", "not", "tagsAny", "tagsAll", "notTagsAny", "hasCondition", "missingCondition", "equals", "oneOf", "atMost", "atLeast", "poolEmpty", "poolBelowMax",
    "poolLeft", "bloodied", "wearing", "hasFeature", "classLevel", "proficientTool", "proficientWeapon", "proficientArmor", "proficientSkill", "knowsLanguage", "itemCount", "creatureCount", "timeOfDay", "itemStage", "related"].some(key => key in value);
  const expressions = new Set(["constant", "context", "ability-score", "ability-modifier", "proficiency-bonus", "controller-proficiency-bonus", "character-level", "class-level", "item-count", "item-stage", "creature-count", "party-size", "creature-size", "spellcasting-modifier",
    "resource-current", "resource-max", "add", "subtract", "multiply", "divide", "min", "max", "floor", "ceil", "dice", "table", "related"]);
  const expression = value => {
    if ( Array.isArray(value) ) return value.forEach(expression);
    if ( !isObject(value) ) return;
    if ( value.type === "context" ) fact(value.path);
    if ( /^ability-/.test(value.type) ) say("ability", value.ability);
    if ( /^resource-/.test(value.type) ) say("spent", value.resource);
    if ( value.type === "item-count" ) say("named", value.items ?? []);
    if ( value.type === "creature-count" ) counted(value);
    Object.values(value).forEach(expression);
  };
  function walk(value, root, path = "") {
    if ( Array.isArray(value) ) return value.forEach(entry => walk(entry, root, path));
    if ( !isObject(value) ) return;
    if ( isPredicate(value) ) return predicate(value);
    if ( expressions.has(value.type) && !(path === "") ) return expression(value);
    for ( const [key, entry] of Object.entries(value) ) {
      if ( (entry === null) || (entry === undefined) ) continue;
      const at = path ? `${path}.${key}` : key;
      say("shape", `${root}:${at}`);
      if ( (key === "tags") && Array.isArray(entry) ) say("given", entry);
      if ( (key === "tagsAll") || (key === "tagsAny") ) say("tag", entry);
      if ( ["damageType", "damageTypes", "allowedDamageTypes", "fromTypes"].includes(key) || (at === "rider.reduceDamage.types") ) say("damage", entry);
      if ( key === "conditionId" ) say("condition", entry);
      if ( ["slug", "statuses"].includes(key) && /effects$/.test(path) ) say("status", entry);
      if ( (key === "ability") && !/^options/.test(at) ) say("ability", entry);
      // A target's own pool is the target's to have, not this Item's to grant.
      if ( (key === "capability") || ((key === "resourceId") && (path !== "targetPools")) ) say("spent", entry);
      if ( (key === "capability") && /(?:^|\.)costs?\.anyOf$/.test(path) ) say("either", entry);
      if ( (key === "status") && (path === "transform") ) say("status", entry);
      // An affliction's rules, conditions and save, each stage's too (helpers/contagions.mjs).
      if ( (key === "metadata") && isObject(entry.affliction) ) {
        const {onset, fight, stages} = entry.affliction;
        for ( const part of [onset, ...(Array.isArray(stages) ? stages : [])].filter(isObject) ) {
          say("condition", part.condition);
          (Array.isArray(part.ruleElements) ? part.ruleElements : []).forEach(rule);
          say("ability", part.fight?.ability);
        }
        say("ability", fight?.ability);
      }
      if ( OPEN.has(key) && (key !== "options") ) continue;
      const choice = /^configuration(?:\.options)?\.effects$/.test(path);
      if ( (key === "ruleElements") || (key === "sourceRules") || (key === "rollOutcomes") || ((key === "rules") && Array.isArray(entry)) ) (Array.isArray(entry) ? entry : []).forEach(rule);
      else if ( (key === "action") && isObject(entry) ) walk(entry, "Action");
      else if ( (key === "definition") && isObject(entry) ) walk(entry, "Action");
      else if ( key === "grantedActions" ) [entry].flat().forEach(granted => { walk(granted?.system?.definition, "Action"); (granted?.system?.ruleElements ?? []).forEach(rule); });
      else if ( (path === "uses.with") && ["damage", "effects", "configuration"].includes(key) ) walk(entry, root, key);
      else if ( choice && CHOICE_PARTS[key] ) walk(entry, root, CHOICE_PARTS[key]);
      else if ( choice && (key === "value") && ["rollModes", "rollOutcomes"].includes(value.key) ) [entry].flat().forEach(rule);
      else if ( choice && (key === "value") && value.key ) walk(entry, root, `save.${value.key}`);
      else walk(entry, root, at);
    }
  }
  // What an Item's flags say (authored-flags.mjs): their own keys were checked as the entry was read.
  const flags = ({castOption: option, rollModeOffer: offers, freeCast: free, damageTwice: twice}) => {
    if ( option ) {
      say("spent", option.cost?.capability);
      expression(option.cost?.amount);
      predicate(option.when);
      walk({configuration: [{options: [{effects: option.effects ?? []}]}]}, "Action");
    }
    for ( const offer of [offers ?? []].flat() ) {
      say("spent", offer.pool);
      say("asked", [offer.whileStatus ?? [], offer.unlessStatus ?? []].flat().flatMap(status => (isObject(status) ? Object.values(status) : status)));
    }
    // A pool of each spell's own is known by its id only as it is cast.
    if ( free && !/\{\w+\}/.test(free.resourceId ?? "") ) say("spent", free.resourceId);
    say("named", free?.spells ?? [], free?.fromFeatures ?? []);
    say("tag", twice?.tagsAll ?? []);
  };
  for ( const item of items ) {
    say("identifier", item.flags?.wildpath?.source?.identifier);
    if ( item.system?.definition ) walk(item.system.definition, "Action");
    (item.system?.ruleElements ?? []).forEach(rule);
    flags(flagsOf(item));
  }
  return words;
}

/** The SRD packs' words: what the engine is known to read, and the conditions, statuses and tags there are. */
export function knownWords() {
  const documents = ["srd-items", "srd-creatures", "srd-classes", "actions"].flatMap(pack => readPack(join(ROOT, "packs", "_source"), pack));
  return wordsOf(documents.flatMap(document => document.items ?? [document]));
}

/**
 * Each save and damage an item's Actions and Triggers deal, and each rule it gives, as text, to tell what it has twice: the
 * Action or rule it is in (`owner`: the parts of one, its options and its area, were written as one), and what must hold for
 * it (`when`: `requires`, a Trigger's event and condition, being chosen as an option).
 */
function automationOf(items) {
  const found = [];
  let owner = null;
  const add = (kind, value, when="", where="") => found.push({text: `${kind} ${JSON.stringify(value)}${where}`, owner, when});
  const parts = list => (list ?? []).map(part => [part.expression, part.damageType]);
  const visit = (value, when="") => {
    if ( Array.isArray(value) ) return value.forEach(entry => visit(entry, when));
    if ( !isObject(value) ) return;
    const asked = [value.requires, ...((value.type === "Trigger") ? [value.data?.event, value.data?.match, value.data?.triggerPredicate, value.data?.eventPredicate, value.data?.predicate] : [])]
      // Attunement, which the layer adds, tells no two apart.
      .filter(predicate => predicate && (predicate.not?.equals?.path !== "owner.system.attunement"));
    if ( asked.length ) when += JSON.stringify(asked);
    if ( value.save?.ability || value.save?.check ) add("a save", [value.save.ability ?? value.save.check, value.save.dc?.value ?? value.save.dc?.valueExpression, parts(value.damage), (value.effects ?? []).map(effect => effect.conditionId ?? (effect.ruleElements ?? []).map(textOfRule)), value.push, value.ends], when);
    // An effect's `amount.damage` lists damage types.
    else if ( isObject(value.damage?.[0]) && !value.attack ) add("damage", parts(value.damage), when);
    // What a choice brings is had when it is chosen: no two Actions' are chosen together.
    for ( const [key, entry] of Object.entries(value) ) visit(entry, (key === "configuration") ? `${when}chosen in ${items.indexOf(owner)} ${owner.id ?? ""}` : when);
  };
  const seen = new Set(), worn = new Set(), textOfRule = rule => JSON.stringify([{...rule.data, label: null}, rule.predicate ?? null]);
  for ( const item of items ) {
    owner = item;
    visit(item.system?.definition);
    for ( const rule of item.system?.ruleElements ?? [] ) {
      if ( seen.has(rule.id) || (rule.type === "GrantResource") ) continue;
      seen.add(rule.id);
      owner = rule;
      if ( rule.data?.action ) visit(rule);
      if ( rule.type === "Trigger" ) continue;
      // An Action's own rule is that Action's only: twice when its holder has it too.
      if ( item.type !== "action" ) worn.add(textOfRule(rule));
      const own = (item.type === "action") && !worn.has(textOfRule(rule));
      add(`a ${rule.type}`, JSON.parse(textOfRule(rule)), "", own ? ` on "${item.name}"` : "");
    }
  }
  return found;
}
/** What two owners have alike, but for two that each ask something else first: they were written for different cases. */
const twice = list => new Set(list.filter((entry, index) => list.slice(0, index).some(other => (other.text === entry.text) && (other.owner !== entry.owner)
  && !(other.when && entry.when && (other.when !== entry.when)))).map(({text}) => text));

/** Whether `value` reads a class level outside a table that has a `default`, the only answer for a creature without the class (value-expressions.mjs, evaluateTable). */
const classLevelUnanswered = value => (Array.isArray(value) || isObject(value))
  && !((value.type === "table") && (value.key?.type === "class-level") && (value.default !== undefined))
  && ((value.type === "class-level") || Object.values(value).some(classLevelUnanswered));

/** Whether two words differ in one place by a letter or two: likely one misspelt. */
function alike(one, other) {
  let start = 0, end = 0;
  while ( (start < one.length) && (one[start] === other[start]) ) start++;
  while ( (end < Math.min(one.length, other.length) - start) && (one.at(-1 - end) === other.at(-1 - end)) ) end++;
  return Math.max(one.length, other.length) - start - end <= 2;
}

/** What an entry does to one item: `{errors, checks, sheet, hand, items}`; `others`: the words (wordsOf) of every item of its items file. */
export function checkEntry(document, source, entry, known, others={}) {
  const applied = applyEntry(document, source, entry);
  if ( !applied.ok ) return {errors: applied.problems, checks: [], sheet: [], hand: [], items: []};
  const {items} = applied.result, checks = [];
  const was = wordsOf(source.items), said = wordsOf(items);
  const fresh = kind => [...(said[kind] ?? [])].filter(word => !was[kind]?.has(word));
  const have = kind => new Set([...(known[kind] ?? []), ...(was[kind] ?? [])]);
  const shapes = new Set([...have("shape")].map(sameArea));
  const silent = new Set(lintsOf(source.items));
  checks.push(...lintsOf(items).filter(text => !silent.has(text)));
  if ( (document.type === "consumable") && some(items, ({endsWhen}) => [endsWhen].flat().some(ending => String(ending?.when ?? ending).startsWith("item"))) ) checks.push("an effect that ends with its item (itemGone, itemLost) ends as the last of a consumable is used up");
  // Every rule's own predicate is read.
  for ( const word of fresh("shape") ) if ( !shapes.has(sameArea(word)) && !ALSO_READ.has(sameArea(word)) && !/^\w+:(predicate|attunement)$/.test(word) ) checks.push(`no SRD rule has "${word.replace(":", " ")}": is it read there?`);
  for ( const word of fresh("fact") ) if ( !have("fact").has(word) && !ALSO_FACTS.test(word.replace(/\{\{[\w-]+\}\}/g, "x")) ) checks.push(`no SRD rule reads the fact "${word}"`);
  const tags = new Set([...have("tag"), ...have("given"), ...(said.given ?? [])]);
  for ( const word of fresh("tag") ) if ( !tags.has(word) && !ALSO_TAGS.test(word) ) checks.push(`nothing is tagged "${word}"`);
  for ( const kind of Object.keys(said).filter(key => key.startsWith("domain:")) ) for ( const word of fresh(kind) ) {
    const [group, own] = word.split("."), like = have(kind);
    const each = (["save", "check"].includes(group) && (ABILITIES.includes(own) || Object.hasOwn(WILDPATH.SKILLS, own))) || ["attack", "damage"].includes(group) || (kind === "domain:Proficiency" && ["save", "tool"].includes(group)) || /^attack(?:ed)?\.(?:melee|ranged)$/.test(word);
    if ( !like.has(word) && !each && !ALSO_DOMAINS[kind.slice(7)]?.test(word) ) checks.push(`no SRD ${kind.slice(7)} applies to "${word}"`);
  }
  for ( const word of fresh("event") ) if ( !have("event").has(word) && !ALSO_EVENTS.has(word) ) checks.push(`no SRD Trigger answers "${word}"`);
  for ( const word of fresh("kind") ) if ( !have("kind").has(word) ) checks.push(`no SRD Trigger is of the kind "${word}"`);
  const statuses = new Set([...Object.keys(WILDPATH.CONDITIONS), ...(known.status ?? []), ...(known.asked ?? []), ...(said.status ?? [])]);
  // `@{item}-{{mode}}` is any of its choice's (bindChoice).
  const bound = [...statuses].filter(status => status.includes("{{")).map(status => new RegExp(`^${status.split(/\{\{[^{}]*\}\}/).join(".+")}$`));
  for ( const word of fresh("condition") ) if ( !Object.hasOwn(WILDPATH.CONDITIONS, word) && !["suffocating", "drowning"].includes(word) ) checks.push(`"${word}" is no condition (${Object.keys(WILDPATH.CONDITIONS).join(", ")})`);
  // A custom status may be given by hand or by another item: only one of this item's own name, or nearly another's, is likely a mistake.
  const own = slugify(document.name);
  for ( const word of fresh("asked") ) if ( !statuses.has(word) && !bound.some(status => status.test(word)) && (`${word}-`.startsWith(`${own}-`) || [...statuses].some(status => alike(status, word))) ) checks.push(`nothing gives the status "${word}"`);
  const identifiers = new Set([known, others, said].flatMap(words => [...(words.identifier ?? [])]));
  for ( const word of fresh("named") ) if ( !identifiers.has(word) && !word.includes("{{") ) checks.push(`no item of this items file or the SRD has the source identifier "${word}": right only if another module's has`);
  for ( const word of fresh("damage") ) if ( !DAMAGE_TYPES.includes(word) && !/^\{\{/.test(word) ) checks.push(`"${word}" is no damage type`);
  for ( const {data} of items.flatMap(item => item.system?.ruleElements ?? []).filter(rule => rule.type === "CreatureType") ) {
    if ( ![...CREATURE_TYPE_IDS, "object"].includes(data?.creatureType) ) checks.push(`"${data?.creatureType}" is no creature type (${CREATURE_TYPE_IDS.join(", ")})`);
  }
  for ( const word of fresh("creature") ) if ( ![...CREATURE_TYPE_IDS, "object"].includes(word) ) checks.push(`"${word}" is no creature type (${CREATURE_TYPE_IDS.join(", ")})`);
  for ( const word of fresh("skill") ) if ( !Object.hasOwn(WILDPATH.SKILLS, word) ) checks.push(`"${word}" is no skill (${Object.keys(WILDPATH.SKILLS).join(", ")})`);
  for ( const word of fresh("language") ) if ( ![...LANGUAGES.standard, ...LANGUAGES.rare].includes(word) ) checks.push(`"${word}" is no language (${[...LANGUAGES.standard, ...LANGUAGES.rare].join(", ")})`);
  for ( const word of fresh("ability") ) if ( ![...ABILITIES, "spellcasting"].includes(word) && !/^\{\{/.test(word) ) checks.push(`"${word}" is no ability (${ABILITIES.join(", ")})`);
  const pools = new Set([...(said.pool ?? []), ...(known.pool ?? []), ...Object.values(ECONOMY_CAPABILITIES), ...Object.keys(WILDPATH.RESOURCES), "healing", "temporaryHealth", "deathSaves", "attacks", "standing", "mounting", "crawling"]);
  for ( const word of said.spent ?? [] ) if ( !pools.has(word) && !(said.either?.has(word) && others.pool?.has(word)) && !/^(?:spell-slot|hit-dice|temporary-hit-points|hit-die(?:\.d\d+)?)\b|^\{\{/.test(word) && !(was.spent?.has(word) && !(word.startsWith("@"))) ) checks.push(`nobody grants the pool "${word}" it spends or reads`);
  // `withPool` destroys the other Actions of a pool, which it knows by its grant.
  if ( !JSON.stringify(items).includes('"withPool":true') ) for ( const word of said.pool ?? [] ) if ( was.spent?.has(word) && !said.spent?.has(word) ) checks.push(`nothing spends its converted pool "${word}" any more: take it away ({"id", "remove": true})`);
  if ( (document.system?.attunement === "required") && items.some(item => item.type === "feature") && !items.some(item => item.type === "gear") ) checks.push("it needs attunement and converted to a feature, which nobody attunes to: its rules count without it, and an AttunementRequirement asks nobody: say it in byHand");
  // A roll-mode offer alone waits for attunement (offerItemCounts).
  if ( document.system?.attunement === "required" ) for ( const item of items ) if ( item.type === "gear" ) for ( const key of Object.keys(entry.flags ?? {}) ) if ( flagsOf(item)[key] && (key !== "rollModeOffer") ) checks.push(`its flag ${key} is read while it is equipped, attuned to or not: say so in byHand`);
  if ( classLevelUnanswered(entry) ) checks.push("a number read from a class level fails for a creature without that class, and its rule or Action with it: write {type: \"table\", key: {type: \"class-level\", class}, rows, default}");
  const doubled = twice(automationOf(source.items));
  for ( const text of twice(automationOf(items)) ) if ( !doubled.has(text) ) checks.push(`it has this twice: ${text.slice(0, 200)}`);

  const gapsOf = list => new Set(list.flatMap(item => [...(item.system?.definition ? builderGaps(item.system.definition, {abilities: ABILITIES}) : []), ...ruleGaps(item.system?.ruleElements ?? [], {abilities: ABILITIES})].map(gap => `${item.name}: ${gap}`)));
  // Read as on an item without attunement: what the layer adds for it (authored.mjs, whenAttuned) is not its author's.
  const free = structuredClone({ok: true, notes: source.notes, items: source.items});
  for ( const item of free.items ) if ( item.type === "gear" ) item.system.attunement = "";
  const plainItems = applyEntry({...document, system: {...document.system, attunement: ""}}, free, entry).result?.items ?? items;
  const before = gapsOf(source.items);
  const hand = items.filter(item => (item.type === "action") && item.flags.wildpath.conversion.notes.some(note => note.startsWith("not automated"))).map(item => `"${item.name}" is still by hand`);
  return {errors: [], checks: [...new Set(checks)], sheet: [...gapsOf(plainItems)].filter(gap => !before.has(gap)), hand: [...hand, ...applied.dropped.map(note => `note gone: ${note}`)], items};
}

/** The whole report on a file's entries, `dump` authored-work.mjs's; `errors` counts what would be refused. */
export function checkEntries(entries, dump, {known, only=null, explain=false, lang={}}={}) {
  const documents = new Map(dump.map(({document, items, notes}) => [document._id, [document, {ok: true, items, notes}]]));
  const others = wordsOf(dump.flatMap(({items}) => items));
  // A pool another item's entry gives it is known by that item's name (authored.mjs, `@{item}`).
  for ( const {document} of dump ) (others.pool ??= new Set()).add(slugify(document.name));
  // A weapon whose every Action is a spell's is known by its own name once an entry makes its gear (authored.mjs, applyEntry).
  // The dump does not say that name, so both spellings of an apostrophe count: "bell-s" and "bells".
  for ( const {document, items} of dump ) if ( (document.type === "weapon") && items.every(item => item.flags?.wildpath?.source?.castBy) )
    for ( const name of [document.name, document.name.replace(/['\u2019]/g, "")] ) (others.identifier ??= new Set()).add(slugify(name));
  const lines = [], ids = new Set();
  let errors = 0;
  for ( const entry of entries ) {
    const own = Array.isArray(entry?.ids) ? entry.ids : [];
    const names = own.map(id => documents.get(id)?.[0].name ?? id);
    if ( only && !names.some(name => name.toLowerCase().includes(only.toLowerCase())) ) continue;
    const found = {errors: own.length ? [] : ["no ids"], checks: [], sheet: [], hand: []};
    let shown = null;
    for ( const id of own ) {
      if ( ids.has(id) ) found.errors.push(`${id} has two entries`);
      ids.add(id);
      const [document, source] = documents.get(id) ?? [];
      if ( !document ) { found.errors.push(`no item ${id} in the dump`); continue; }
      if ( entry.textHash !== document.textHash ) found.errors.push(`textHash is not this text's (${document.textHash})`);
      const result = checkEntry(document, source, entry, known, others);
      for ( const key of Object.keys(found) ) found[key].push(...result[key].map(text => unnamed(text, document.name)));
      shown ??= result.items.length ? result.items : null;
    }
    const kinds = Object.entries({error: found.errors, check: found.checks, sheet: found.sheet, "by hand": found.hand});
    errors += found.errors.length ? 1 : 0;
    lines.push(`${found.errors.length ? "REFUSED" : found.checks.length ? "CHECK" : "OK"}  ${names.slice(0, 3).join(", ")}${names.length > 3 ? ` and ${names.length - 3} more` : ""}`);
    for ( const [kind, texts] of kinds ) for ( const text of new Set(texts) ) lines.push(`  ${kind}: ${text}`);
    if ( explain ) for ( const item of shown ?? [] ) {
      const rules = (item.system.ruleElements ?? []).map(rule => `${rule.type}${rule.data?.event ? ` on ${rule.data.event}` : ""}`);
      lines.push(`  ${item.type} "${item.name}"${rules.length ? ` [${rules.join(", ")}]` : ""}`);
      const summaries = [["", item.system.definition], ...(item.system.ruleElements ?? []).filter(rule => rule.data?.action).map(rule => [`${rule.data.event}: `, rule.data.action])];
      for ( const [at, definition] of summaries ) if ( definition ) lines.push(`    ${at}${summarizeActionDefinition(definition, key => lang[key] ?? key).map(([label, text]) => `${label}: ${text}`).join("; ")}`);
    }
  }
  return {lines, errors};
}

const flatten = (value, prefix="") => Object.entries(value).flatMap(([key, entry]) => (isObject(entry) ? flatten(entry, `${prefix}${key}.`) : [[`${prefix}${key}`, entry]]));

if ( process.argv[1] && (import.meta.url === pathToFileURL(process.argv[1]).href) ) {
  const [file, ...rest] = process.argv.slice(2);
  const option = name => (rest.includes(name) ? rest[rest.indexOf(name) + 1] : null);
  if ( !file || !option("--items") ) throw new Error("Usage: authored-check.mjs <authored file> --items <converted-items dump> [--only <text of a name>] [--explain]");
  const {items: dump} = JSON.parse(readFileSync(option("--items"), "utf8"));
  const entries = entriesOf(file);
  const {lines, errors} = checkEntries(entries, dump, {known: knownWords(), only: option("--only"), explain: rest.includes("--explain"),
    lang: Object.fromEntries(flatten(JSON.parse(readFileSync(join(ROOT, "lang", "en.json"), "utf8"))))});
  console.log([...lines, `${entries.length} entries, ${errors} refused`].join("\n"));
  process.exitCode = errors ? 1 : 0;
}
