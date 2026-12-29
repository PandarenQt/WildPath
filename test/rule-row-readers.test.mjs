import {test} from "node:test";
import assert from "node:assert/strict";
import {readFile, readdir} from "node:fs/promises";
import {standingAuraRule, evaluateRuleElement, bestAuraCopies} from "../module/helpers/rule-elements.mjs";
import {withItemStage} from "../module/helpers/item-stages.mjs";
import {actionDefinitionToResolverInput, normalizeActionDefinition} from "../module/helpers/action-definitions.mjs";

// Every domain and "while" a rule row offers must reach the engine: one it never reads is a rule that silently does nothing.
globalThis.Actor = class {};
globalThis.foundry = {
  data: {fields: {}, ActiveEffectTypeDataModel: class {}},
  documents: {Combatant: class { _getInitiativeFormula() { return "1d20"; } }},
  utils: {isEmpty: value => Object.keys(value).length === 0, randomID: () => "id"}
};
Math.clamp = (value, min, max) => Math.min(Math.max(value, min), max);
const {WILDPATH} = await import("../module/config.mjs");
globalThis.CONFIG = {WILDPATH};
globalThis.game = {i18n: {localize: key => key, format: key => key}};
const {default: WildPathActor} = await import("../module/documents/actor.mjs");
const {default: WildPathCombatant} = await import("../module/documents/combatant.mjs");
const {actionCombatStatistics, attackAbility, attackForcedOutcome, attackRollModeSources, attackTags, checkRollModeDomains, damageMultiplier, dropVerdict, ignoredDefenses,
  resolveActorCheckStatistic, resolveActorDefense} = await import("../module/helpers/combat-statistics.mjs");
const {foundryActorSystemSnapshot} = await import("../module/adapters/foundry-v14-actor-system-adapter.mjs");
const {withCastOptions} = await import("../module/helpers/cast-options.mjs");
const {concentrationLimit} = await import("../module/helpers/effect-sources.mjs");
const {spellDcBreakdowns} = await import("../module/helpers/breakdowns.mjs");
const {prepareTargetSave} = await import("../module/resolvers/foundry-multiplayer-runtime.mjs");
const {AURA_KINDS, ROLL_OUTCOMES, WHILE_PREDICATES, defaultRule, readableWhiles, ruleDomains, ruleIssues, rulesToRows} =
  await import("../module/helpers/rule-builder.mjs");

const ABILITIES = Object.keys(WILDPATH.ABILITIES);
const SKILLS = Object.keys(WILDPATH.SKILLS);

const creature = (ruleElements=[], {id="wanderer", statuses=[], auras=[]}={}) => {
  const actor = Object.assign(Object.create(WildPathActor.prototype), {id, uuid: `Actor.${id}`, name: id, effects: [], flags: {},
    items: [{id: "charm", uuid: `Actor.${id}.Item.charm`, name: "Charm", type: "feature", system: {active: true, modifiers: [], ruleElements}}],
    statuses: new Set(statuses), system: {details: {level: 1}, abilities: Object.fromEntries(ABILITIES.map(key => [key, {value: 12}])),
      skills: Object.fromEntries(SKILLS.map(key => [key, {proficiency: 1}])), defenses: {ac: {value: 12}}, pools: [], resources: {},
      classes: [{id: "wizard", level: 1, spellcasting: {progression: "full", ability: "wits"}}]}});
  actor.allApplicableEffects = () => [];
  actor.auraOwners = () => auras.map(ruleElement => ({ruleElements: [ruleElement], source: null}));
  return actor;
};
const attackWith = (type, statistic, tags=[]) => ({tags, attack: {type, statistic},
  damage: [{id: "hit", expression: {type: "dice", number: 1, faces: 8}, damageType: "fire", provenance: "weapon-base"}]});
const ATTACKS = [attackWith("melee", "weapon"), attackWith("ranged", "weapon"), attackWith("ranged", "spell", ["spell"]), attackWith("melee", "spell", ["spell"]),
  // Attacks another one opened (AttackOpening), which leave out the ability modifier.
  ...["melee", "ranged"].map(type => { const definition = attackWith(type, "weapon"); definition.attack.abilityDamage = false; return definition; })];
const MEND = {tags: ["spell"], healing: [{id: "mend", healingType: "healing", expression: {type: "dice", number: 1, faces: 8}}]};

const BOLT = {tags: ["spell"], configuration: [{id: "spell-slot", type: "resource", levelByResourceId: {"spell-slot.1": 1, "spell-slot.2": 2}}]};

/** Everything the engine works out of `actor`'s rolls: as attacker, target, saver, checker, and by what it receives. */
function everyRoll(actor, {context={attack: {}}}={}) {
  // The other creature has Advantage on its attacks and gives Disadvantage on those against it, so a rule taking either away shows.
  const other = creature([{schemaVersion: 1, id: "eager", type: "RollMode", data: {domains: ["attack"], mode: "advantage"}},
    {schemaVersion: 1, id: "blurred", type: "RollMode", data: {domains: ["attacked"], mode: "disadvantage"}}], {id: "other"});
  const attacks = (attacker, target) => ATTACKS.map(definition => {
    const ability = attackAbility(attacker, definition.attack);
    const seen = {...context, tags: attackTags(attacker, definition, {ability}).tags};
    return [attackRollModeSources(attacker, target, {...definition.attack, ability, context: seen}).map(entry => entry.mode),
      actionCombatStatistics(attacker, definition, {context, target}), attackForcedOutcome(target, {type: definition.attack.type, context: seen, attacker, definition}),
      damageMultiplier(attacker, definition, {contextOf: () => context}), dropVerdict(attacker, definition, {contextOf: () => context}),
      ignoredDefenses(attacker, {tags: definition.tags, attack: definition.attack, context})];
  });
  const saves = [...ABILITIES, "death"].map(ability => {
    const save = {};
    prepareTargetSave(save, "token", {definition: {tags: ["spell"], save: {ability}}, targetActor: actor, targetSystem: actor.system,
      actor: other, game: {}});
    return save;
  });
  const checks = [...ABILITIES.map(ability => ({ability})), ...SKILLS.map(skill => ({skill}))].map(check =>
    [actor.getRollModes(checkRollModeDomains(actor, check), {context: {check}}).map(entry => entry.mode), resolveActorCheckStatistic(actor, check),
      actor.getRollOutcomes(checkRollModeDomains(actor, check), {context: {check}}).map(entry => entry.outcome)]);
  const combatant = Object.assign(Object.create(WildPathCombatant.prototype), {actor, token: null});
  return JSON.stringify([attacks(actor, other), attacks(other, actor), saves, checks, combatant._getInitiativeFormula(),
    resolveActorDefense(actor, "ac"), actionCombatStatistics(actor, MEND, {context}).healing ?? null, actor.healingMaximized(), actor.hitDieOutcomes(),
    spellDcBreakdowns(actor), actor.getDamageProfile(), actor.healingCeiling(),
    foundryActorSystemSnapshot(Object.assign(Object.create(actor), {toObject: () => ({system: {}})})).temporaryHealthReceived,
    withCastOptions(BOLT, actor).configuration, concentrationLimit(actor)]);
}

/** Read outside a roll: by data preparation (actor/base.mjs) and by a search (foundry-v14-search.mjs), or as an Action's reach is worked out (action-definitions.mjs; homebrew-space and damage-attack-rules tests), or as a shot is paid for (ammunition); prepared spells and breath (creature-grants test). */
const ELSEWHERE = {"resources.health.max": 1, "resources.movement.max": 1, "movement.free": 1, "speed.dash.feet": 1, "spells.prepared": 1, breath: 1, perceived: 1, "dc.feature": 1, "dc.escape": 1, passive: 1, "passive.perception": 1, checked: 1, "checked.insight": 1, reach: 1,
  "reach.touch": 1, range: 1, "range.normal": 1, "range.long": 1, "range.multiplier": 1, ammunition: 1,
  // As its creature attunes (attunement-groups and actor-sheet-forbid tests).
  "attunement.max": 1,
  // As it is pushed (forced-movement test).
  pushed: 1, "pushed.away": 1, "pushed.toward": 1,
  // As its creature falls (falling test).
  "fall.ignored": 1, "fall.glide": 1};

const offered = [
  ...["bonus", "rollMode", "extraDamage"].flatMap(kind => ruleDomains(kind, ABILITIES).map(domain => ({kind, domain, rule: defaultRule(kind, "r")}))),
  ...Object.keys(ROLL_OUTCOMES).flatMap(outcome => ruleDomains("rollOutcome", ABILITIES, outcome).map(domain => {
    const {number, initial, types} = ROLL_OUTCOMES[outcome];
    return {kind: `rollOutcome ${outcome}`, domain, rule: {...defaultRule("rollOutcome", "r"), data: {
      outcome: outcome === "critical-widen" ? "critical-range" : outcome, ...((number && initial) ? {[number]: initial} : {}), ...((types === true) ? {damageTypes: [(outcome === "damage-types") ? "cold" : "fire"]} : {})}}};
  }))
];

/** A creature with `rules`, and for a rule that takes roll modes away some of each to take (`modes`). */
const MODES = ["advantage", "disadvantage"].flatMap(mode => ["attack", "attacked", "save", "check"].map(domain => (
  {schemaVersion: 1, id: `${mode}-${domain}`, type: "RollMode", data: {domains: [domain], mode}})));
const lifts = kind => /no-(dis)?advantage$/.test(kind);
const bearer = (kind, rules) => creature([...(lifts(kind) ? MODES : []), ...rules]);

test("every domain a rule row offers changes a roll the engine makes", () => {
  const bare = {true: everyRoll(bearer("no-advantage", [])), false: everyRoll(creature())};
  const unread = offered.filter(({domain}) => !ELSEWHERE[domain]).filter(({kind, rule, domain}) => {
    const own = {...rule, data: {...rule.data, domains: [domain]}};
    assert.deepEqual(ruleIssues([own]), [], domain);
    return everyRoll(bearer(kind, [own])) === bare[lifts(kind)];
  });
  assert.deepEqual(unread.map(({kind, domain}) => `${kind}: ${domain}`), []);
});

test("a new reroll of damage dice is on its own low dice, not on every die of the attacks against it", () => {
  assert.equal(ruleDomains("rollOutcome", ABILITIES, "reroll-damage-die")[0], "damage");
});

test("every domain an aura's row offers reaches the creature in the aura", () => {
  const bare = everyRoll(creature());
  for ( const kind of ["bonus", "rollMode", "extraDamage"] ) for ( const domain of ruleDomains(kind, ABILITIES, "", {inAura: true}) ) {
    // A Speed is worked into the creatures in it as they are prepared (standing-auras.test.mjs).
    if ( standingAuraRule({type: "Modifier", data: {domains: [domain]}}) ) continue;
    if ( ELSEWHERE[domain] ) { assert.match(domain, /^(perceived|passive|checked|ammunition|fall|pushed)/u); continue; }
    const rule = defaultRule(kind, "r");
    assert.ok(everyRoll(creature([], {auras: [{...rule, data: {...rule.data, domains: [domain]}}]})) !== bare, `${kind}: ${domain}`);
  }
});

test("each \"while\" a row offers on attacks is seen by every reader of an attack", () => {
  const facts = {"@magical": {tags: ["magical"]}, "@allyNearTarget": {attack: {allyNearTarget: true}}, "@inSunlight": {inSunlight: true}, "@inBrightLight": {inBrightLight: true},
    "@targetFlying": {attack: {targetFlying: true}}, "@targetConcentrating": {attack: {targetConcentrating: true}}, "@targetLarger": {attack: {targetLargerBy: 1}},
    "@firstAttack": {attack: {attackedThisTurn: false}}, "@enemiesNear": {enemiesWithin: {5: 2}},
    "@targetAlone": {alone: true, related: {target: {}}},
    "@day": {worldHour: 12}, "@night": {worldHour: 23},
    "@targetMetal": {related: {target: {items: [{type: "gear", system: {active: true, armor: "heavy"}}]}}}};
  // What a creature without the rule rolls while each holds, worked out once.
  const bare = new Map();
  for ( const {kind, domain, rule} of offered.filter(entry => /^(attack|attacked|damage(?!\.received))(\.|$)/.test(entry.domain)) ) {
    for ( const key of readableWhiles(kind.split(" ")[0], domain) ) {
      // An Item's stage is written in as the Item is prepared (WildPathItem#prepareBaseData): one stage reads as any other.
      if ( (key === "@unarmored") || /^@stage:[3-6]$/.test(key) ) continue;
      const own = withItemStage({...rule, data: {...rule.data, domains: [domain]}, predicate: WHILE_PREDICATES[key]}, 2);
      const {tags=[], ...seen} = facts[key] ?? (key.startsWith("@target:") ? {attack: {targetType: key.slice("@target:".length)}}
        : key.startsWith("@targetAligned:") ? {attack: {targetAlignment: `lawful ${key.slice("@targetAligned:".length)}`}} : {});
      const held = {attack: {}, ...seen};
      const roll = actor => {
        if ( held.alone ) actor.countCreatures = () => 0;
        if ( key === "@bloodied" ) actor.system.resources.health = {value: 5, max: 10};
        for ( const attack of ATTACKS ) attack.tags = [...attack.tags.filter(tag => tag !== "magical"), ...tags];
        return everyRoll(actor, {context: held});
      };
      const without = `${key} ${lifts(kind)}`;
      if ( !bare.has(without) ) bare.set(without, roll(bearer(kind, [])));
      assert.ok(roll(bearer(kind, [own])) !== bare.get(without), `${kind} on ${domain} while ${key}`);
    }
  }
  for ( const attack of ATTACKS ) attack.tags = attack.tags.filter(tag => tag !== "magical");
});

test("each \"while\" a row offers on Armor Class is seen when an attack meets it, from an aura too", () => {
  const facts = {"@magical": "magical", "@melee": "melee", "@ranged": "ranged"};
  const whiles = readableWhiles("bonus", "defense.ac");
  assert.deepEqual(Object.keys(facts).filter(key => !whiles.includes(key)), []);
  for ( const [key, tag] of Object.entries(facts) ) {
    const rule = {schemaVersion: 1, id: "r", type: "Modifier", data: {domains: ["defense.ac"], value: 2}, predicate: WHILE_PREDICATES[key]};
    for ( const actor of [creature([rule]), creature([], {auras: [rule]})] ) {
      const ac = tags => resolveActorDefense(actor, "ac", {tags}).value;
      assert.equal(ac([tag]) - ac([]), 2, key);
    }
  }
  for ( const [key, context] of Object.entries({"@inSunlight": {inSunlight: true}, "@inBrightLight": {inBrightLight: true}}) ) {
    assert.ok(whiles.includes(key));
    const actor = creature([{schemaVersion: 1, id: "r", type: "Modifier", data: {domains: ["defense.ac"], value: 2}, predicate: WHILE_PREDICATES[key]}]);
    assert.equal(resolveActorDefense(actor, "ac", {context}).value - resolveActorDefense(actor, "ac").value, 2, key);
  }
});

test("no Item of the packs has a rule its own refresh would refuse", async () => {
  const root = new URL("../packs/_source/", import.meta.url);
  const broken = [];
  for ( const file of (await readdir(root, {recursive: true})).filter(name => name.endsWith(".json")) ) {
    const document = JSON.parse(await readFile(new URL(file.replaceAll("\\", "/"), root)));
    for ( const item of [document, ...(document.items ?? [])] ) {
      if ( ruleIssues(item.system?.ruleElements ?? []).length ) broken.push(`${file}: ${item.name}`);
    }
  }
  assert.deepEqual(broken, []);
  const aura = radius => ruleIssues([{schemaVersion: 1, id: "a", type: "Aura", data: {radius, affects: "allies", ruleElements: [defaultRule("bonus", "n")]}}]).length;
  assert.deepEqual([{type: "bogus"}, {}, {type: "constant", value: -5}, {type: "class-level", class: "paladin"}].map(aura), [1, 1, 1, 0]);
});

test("a rule whose \"while\" its readers never see, or whose dice are never rolled, is refused with a reason", () => {
  const issue = rule => ruleIssues([{schemaVersion: 1, id: "r", ...rule}])[0]?.key ?? null;
  const dice = {type: "dice", number: 1, faces: 4};
  const melee = WHILE_PREDICATES["@melee"];
  assert.equal(issue({type: "Modifier", data: {domains: ["defense.ac"], value: 1}, predicate: melee}), null);
  assert.equal(issue({type: "Modifier", data: {domains: ["defense.ac"], value: 1}, predicate: WHILE_PREDICATES["@inSunlight"]}), null);
  assert.equal(issue({type: "Modifier", data: {domains: ["dc.spell"], value: 1}, predicate: WHILE_PREDICATES["@inSunlight"]}), "WILDPATH.RULES.Unread.While");
  assert.equal(issue({type: "GrantResistance", data: {damageTypes: ["fire"]}, predicate: WHILE_PREDICATES["@magical"]}), "WILDPATH.RULES.Unread.While");
  assert.equal(issue({type: "GrantResistance", data: {damageTypes: ["fire"]}, predicate: WHILE_PREDICATES["@inSunlight"]}), null);
  assert.equal(issue({type: "Modifier", data: {domains: ["save"], value: 1}, predicate: WHILE_PREDICATES["@magical"]}), null);
  assert.equal(issue({type: "Modifier", data: {domains: ["attack"], value: 1}, predicate: melee}), null);
  assert.equal(issue({type: "TestOffer", data: {tests: ["check"], add: 1, pool: "p"}, predicate: melee}), "WILDPATH.RULES.Unread.While");
  assert.equal(issue({type: "Modifier", data: {domains: ["damage"], valueExpression: dice}}), "WILDPATH.RULES.Unread.DamageDice");
  assert.equal(issue({type: "Modifier", data: {domains: ["defense.ac"], valueExpression: dice}}), "WILDPATH.RULES.Unread.Dice");
  const mixed = [{type: "add", terms: [dice, {type: "constant", value: 2}]}, {...dice, bonus: 2}];
  for ( const valueExpression of mixed ) {
    assert.equal(creature([{schemaVersion: 1, id: "m", type: "Modifier", data: {domains: ["save"], valueExpression}}]).getStatistic("save").totalModifier, 0);
    assert.equal(issue({type: "Modifier", data: {domains: ["save"], valueExpression}}), "WILDPATH.RULES.Unread.MixedDice");
  }
  assert.equal(issue({type: "Modifier", data: {domains: ["save"], valueExpression: {type: "subtract", left: {type: "constant", value: 0}, right: dice}}}), null);
  for ( const domain of ["attack", "save", "check", "initiative", "healing"] ) assert.equal(issue({type: "Modifier", data: {domains: [domain], valueExpression: dice}}), null, domain);
  assert.equal(issue({type: "Trigger", data: {event: "turn.started"}, predicate: {hasCondition: "prone"}}), "WILDPATH.RULES.Unread.TriggerPredicate");
  const aura = nested => issue({type: "Aura", data: {radius: 10, affects: "allies", ruleElements: [{schemaVersion: 1, id: "n", ...nested}]}});
  assert.equal(aura({type: "GrantSense", data: {sense: "darkvision", range: 60}}), "WILDPATH.RULES.Unread.Aura");
  assert.equal(aura({type: "Modifier", data: {domains: ["resources.movement.max"], value: 10}}), null, "a Speed");
  assert.equal(aura({type: "Modifier", data: {domains: ["resources.health.max"], value: 10}}), "WILDPATH.RULES.Unread.Aura");
  assert.equal(aura({type: "Trigger", data: {event: "time.elapsed", every: {value: 1, units: "hours"}, action: {}}}), "WILDPATH.RULES.Unread.Aura", "nothing of the creature's own counts its time");
  assert.equal(aura({type: "GrantMovement", data: {mode: "fly", distance: 0, aloft: 10}}), "WILDPATH.RULES.Unread.Aura");
  assert.equal(aura({type: "Modifier", data: {domains: ["dc.spell"], value: 1}}), "WILDPATH.RULES.Unread.Aura");
  assert.equal(aura({type: "Modifier", data: {domains: ["defense.ac"], value: 1}, predicate: melee}), null);
  for ( const kind of AURA_KINDS ) assert.equal(aura(defaultRule(kind, "n")), null, kind);
  assert.deepEqual(rulesToRows([defaultRule("resistance", "r")])[0].whiles, ["@inSunlight", "@inBrightLight", "@unarmored", "@bloodied", "@day", "@night", "@stage:2", "@stage:3", "@stage:4", "@stage:5", "@stage:6"]);
  // A maximum is worked out before the creature is known to be Bloodied, and a DC knows nothing of its target.
  const bloodied = WHILE_PREDICATES["@bloodied"];
  for ( const type of ["ResourceCap", "GrantResource"] ) {
    assert.equal(issue({type, data: {resources: ["movement"], resourceId: "p", maximum: 0}, predicate: bloodied}), "WILDPATH.RULES.Unread.While", type);
  }
  for ( const [domain, key] of [["resources.movement.max", "WILDPATH.RULES.Unread.While"], ["resources.health.max", "WILDPATH.RULES.Unread.While"], ["defense.ac", null], ["save", null], ["dc.spell", null]] ) {
    assert.equal(issue({type: "Modifier", data: {domains: [domain], value: 1}, predicate: bloodied}), key, domain);
  }
  assert.deepEqual(readableWhiles("bonus", "dc.spell"), ["@unarmored", "@bloodied", "@day", "@night", "@stage:2", "@stage:3", "@stage:4", "@stage:5", "@stage:6"]);
});

test("an aura passes on resistance, immunity, vulnerability and extra damage, its dice its bearer's", async () => {
  const level = {type: "table", key: {type: "character-level"}, rows: {1: {type: "dice", number: 1, faces: 4}, 5: {type: "dice", number: 2, faces: 4}}};
  const aura = {schemaVersion: 1, id: "glow", type: "Aura", data: {radius: 10, affects: "allies", ruleElements: [
    {schemaVersion: 1, id: "a", type: "GrantResistance", data: {damageTypes: ["cold"]}},
    {schemaVersion: 1, id: "b", type: "GrantImmunity", data: {damageTypes: ["poison"]}},
    {schemaVersion: 1, id: "c", type: "ExtraDamage", data: {domains: ["damage.melee"], expression: level, damageType: "fire"}}]}};
  const result = evaluateRuleElement(aura, {actorSystem: {details: {level: 5}}});
  const nested = result.contributions.auras[0].ruleElements;
  const friend = creature([], {id: "friend", auras: nested});
  const profile = friend.getDamageProfile();
  assert.deepEqual([profile.resistances[0].damageTypes, profile.immunities[0].damageTypes], [["cold"], ["poison"]]);
  const extra = actionCombatStatistics(friend, ATTACKS[0]).damage.extraComponents;
  assert.deepEqual(extra.map(entry => [entry.expression.number, entry.damageType]), [[2, "fire"]], "the bearer is level 5, the friend 1");
  assert.equal(creature().getDamageProfile(), null);
});

test("an aura's extra damage adds its bearer's modifier, and the larger of two copies is kept", async () => {
  const bearer = presence => evaluateRuleElement({schemaVersion: 1, id: "glow", type: "Aura", data: {radius: 10, affects: "allies", ruleElements: [
    {schemaVersion: 1, id: "c", type: "ExtraDamage", data: {domains: ["damage.melee"], damageType: "fire",
      expression: {type: "add", terms: [{type: "dice", number: 1, faces: 4}, {type: "ability-modifier", ability: "presence"}]}}}]}},
  {actorSystem: {abilities: {presence: {value: presence}}}}).contributions.auras[0].ruleElements;
  const [weak, strong] = [bearer(12), bearer(20)];
  const [extra] = actionCombatStatistics(creature([], {id: "friend", auras: strong}), ATTACKS[0]).damage.extraComponents;
  assert.deepEqual(extra.expression, {type: "add", terms: [{type: "dice", number: 1, faces: 4}, {type: "constant", value: 5}]});
  const copy = (ruleElements, bearerTokenId) => ({ruleElements, source: {aura: "glow", bearerTokenId, parent: {name: "Glow"}}});
  assert.deepEqual(bestAuraCopies([copy(weak, "a"), copy(strong, "b")]).map(owner => owner.source.bearerTokenId), ["b"]);
});

test("a condition is seen by ability scores, light, languages and pools", () => {
  const predicate = {hasCondition: "invigorated"};
  const rules = [{type: "AbilityScore", data: {ability: "might", mode: "upgrade", value: 19}}, {type: "GrantLight", data: {bright: 10, dim: 20}},
    {type: "GrantLanguage", data: {language: "common"}}, {type: "GrantResource", data: {resourceId: "embers", label: "Embers", maximum: 2}}]
    .map((rule, index) => ({schemaVersion: 1, id: `r${index}`, ...rule, predicate}));
  const read = actor => [actor.getAbilityScoreChanges(), actor.getGrantedLights(), actor.getGrantedLanguages(), actor.getGrantedResources()].map(list => list.length);
  assert.deepEqual(read(creature(rules)), [0, 0, 0, 0]);
  assert.deepEqual(read(creature(rules, {statuses: ["invigorated"]})), [1, 1, 1, 1]);
});

test("a roll mode sees its attack's weapon and kind, and a dice bonus to healing is rolled", async () => {
  const mode = (domain, predicate) => creature([{schemaVersion: 1, id: "m", type: "RollMode", data: {domains: [domain], mode: "advantage"}, predicate}]);
  const definition = {tags: [], attack: {type: "melee", statistic: "weapon", properties: ["light"], weapon: {category: "simple", base: "club", melee: true}}};
  const item = {id: "club", type: "action", system: {}};
  const modes = (actor, own=definition) => attackRollModeSources(actor, null, {...own.attack, context: {tags: attackTags(actor, own, {item}).tags}}).length;
  assert.equal(modes(mode("attack.weapon")), 1);
  assert.equal(modes(mode("attack.spell")), 0);
  assert.equal(modes(mode("attack.spell"), ATTACKS[2]), 1);
  for ( const tag of ["melee", "melee-weapon", "category:simple", "base:club", "light", "weapon:club"] ) assert.equal(modes(mode("attack", {tagsAny: [tag]})), 1, tag);

  const heal = normalizeActionDefinition({id: "mend", label: "Mend", healing: [{id: "h", expression: {type: "dice", number: 1, faces: 8}}]});
  const healer = creature([{schemaVersion: 1, id: "h", type: "Modifier", data: {domains: ["healing"], valueExpression: {type: "dice", number: 1, faces: 4}}}]);
  const {healing} = actionCombatStatistics(healer, heal);
  assert.deepEqual(healing.dice.map(({number, faces, sign}) => [number, faces, sign]), [[1, 4, 1]]);
  const [component] = actionDefinitionToResolverInput(heal, {healing}).healing.components;
  assert.match(JSON.stringify(component), /"faces":8.*"faces":4/);
});

test("a condition row's own endsWhen is kept where a condition's endings are read", async () => {
  const {effectEndings} = await import("../module/helpers/effect-sources.mjs");
  const [row] = normalizeActionDefinition({id: "a", label: "A", effects: [{type: "condition", conditionId: "prone", endsWhen: "attacked", metadata: {endsWhen: "damaged"}}]}).effects;
  assert.deepEqual(effectEndings({metadata: row.metadata}).map(({when}) => when), ["damaged", "attacked"]);
});

test("a reaction's predicate judges its own creature's part now and leaves the event's", async () => {
  const {bindOwn, evaluatePredicate} = await import("../module/helpers/predicates.mjs");
  const event = {equals: {path: "event.data.loud", value: true}};
  const holds = (predicate, conditions) => evaluatePredicate(bindOwn(predicate, {conditions}), {event: {data: {loud: true}}}).ok;
  assert.equal(holds({hasCondition: "prone"}, ["prone"]), true);
  assert.equal(holds({hasCondition: "prone"}, []), false);
  assert.equal(holds({all: [{hasCondition: "prone"}, event]}, ["prone"]), true);
  assert.equal(holds({hasCondition: "prone", ...event}, ["prone"]), true);
  assert.equal(holds({not: {hasCondition: "prone"}}, ["prone"]), false);
  assert.equal(holds({missingCondition: "prone", ...event}, ["prone"]), false);
});

test("the SRD Pass without Trace gives +10 Stealth to an ally in its aura, and to its caster once", async () => {
  const {readFileSync} = await import("node:fs");
  const spell = JSON.parse(readFileSync(new URL("../packs/_source/srd-items/pass-without-trace-phbsplPasswithou.json", import.meta.url), "utf8"));
  const {ruleElements} = spell.system.definition.effects[0];
  const [aura, ...others] = evaluateRuleElement(ruleElements[0], {}).contributions.auras;
  assert.deepEqual([aura.radius, aura.affects, others, ruleElements.length], [30, "allies", [], 1]);
  const stealth = actor => resolveActorCheckStatistic(actor, {skill: "stealth"}).totalModifier;
  const bare = stealth(creature());
  assert.equal(stealth(creature([], {auras: aura.ruleElements})), bare + 10, "an ally in it");
  assert.equal(stealth(creature(ruleElements, {auras: aura.ruleElements})), bare + 10, "its caster, who is in it too");
});
