import {test} from "node:test";
import assert from "node:assert/strict";
import {COMMON_ACTION_IDS, commonAction, commonActionId, commonActionRules} from "../module/helpers/common-actions.mjs";
import {validateActionDefinition, actionDefinitionActivationCost, actionDefinitionFromItem, usedDefinition} from "../module/helpers/action-definitions.mjs";
import {actionBarContext} from "../module/helpers/action-bar-context.mjs";
import {forbiddingRule} from "../module/helpers/rule-elements.mjs";
import {attackTags, resolveActorAttackStatistic} from "../module/helpers/combat-statistics.mjs";
import {resolveActionConfiguration} from "../module/helpers/action-configuration.mjs";
import {endEffectsWhenEscaped, endEffectsWhenAttacked, bestSaveAbility, endEffectsWhenChecked, endEffectsOnActing} from "../module/resolvers/foundry-multiplayer-runtime.mjs";
import {planStagedActionResolution, resumeStagedActionResolution} from "../module/resolvers/action-pipeline-resolver.mjs";
import {planConditionEffect} from "../module/resolvers/effect-resolver.mjs";
import {conditionsFrom, endsOn} from "../module/helpers/effect-sources.mjs";
import {commitConditionEffectMutationPlan} from "../module/resolvers/condition-effect-commit-resolver.mjs";
import {WILDPATH} from "../module/config.mjs";
import {evaluatePredicate} from "../module/helpers/predicates.mjs";
import {evaluateValueExpression} from "../module/helpers/value-expressions.mjs";
import {helpedByAlly} from "../module/adapters/foundry-v14-auras.mjs";
import {requiresContext, waitsForTurn} from "../module/helpers/combat.mjs";
import {storedCastOf} from "../module/adapters/foundry-v14-automation-dispatcher.mjs";
import {rollReply} from "./fixtures/roll-reply.mjs";
import {readFileSync} from "node:fs";

test("Jump costs only its move; as in Baldur's Gate 3 a Bonus Action, and its own distance for at most 10 feet", () => {
  const actor = {uuid: "Actor.hero", system: {abilities: {might: {value: 16}}}};
  const plain = commonAction(actor, "jump").system.definition;
  assert.deepEqual([plain.costs, plain.metadata.jump, plain.effects], [{allOf: []}, {}, undefined]);
  const leap = commonAction(actor, "jump", commonActionRules({get: (_scope, key) => key === "bonusActionJump"})).system.definition;
  assert.deepEqual([leap.costs.allOf[0].capability, leap.metadata.jump, leap.effects[0].ruleElements[0].data.domains, leap.effects[0].ruleElements[0].data.value],
    ["bonus-action", {feet: 25}, ["jump.leap"], 25]);
  for ( const definition of [plain, leap] ) assert.equal(validateActionDefinition(definition).ok, true);
  assert.equal(commonAction({...actor, statuses: new Set(["prone"])}, "jump"), null, "a Prone creature crawls");
  assert.equal(commonAction({uuid: "Actor.cart"}, "jump"), null, "nor one without a Might score");
  assert.equal(commonAction(actor, "jump", {riding: true}), null, "a rider goes where its mount goes");
});

test("every creature's common actions are valid Actions, built fresh from their id", () => {
  assert.deepEqual([...COMMON_ACTION_IDS], ["dash", "disengage", "dodge", "ready", "readyspell", "readymove", "help", "assist", "stabilize", "hide", "grapple", "shove", "push", "unarmed",
    "improvised", "improvisedthrown", "search", "study", "influence", "escape", "free", "slip", "stand", "jump", "dip", "mount", "dismount", "extinguish", "disarm", "picklock", "forcelock", "openlock", "utilize", "opportunity"]);
  assert.deepEqual(commonAction({uuid: "Actor.hero"}, "search").system.definition.metadata.test.skills,
    ["perception", "insight", "medicine", "survival"], "2024 Search: the Action, then one of these checks, Perception first");
  const actor = {uuid: "Actor.hero"};
  for ( const id of COMMON_ACTION_IDS.filter(id => !["escape", "free", "slip", "stand", "jump", "dip", "mount", "dismount", "extinguish", "disarm", "picklock", "forcelock", "openlock", "assist", "stabilize", "readyspell", "readymove"].includes(id)) ) {
    const action = commonAction(actor, id, {localize: key => key.split(".").pop()});
    assert.equal(validateActionDefinition(action.system.definition).ok, true, id);
    assert.deepEqual([action.uuid, action.type, action.actor], [`common:${id}`, "action", actor]);
  }
  assert.equal(commonAction(actor, "dash").system.definition.label, "WILDPATH.COMMON.Dash", "named by its lang key");
  // 2024 Help with a check (Assist): one of its own skill proficiencies, chosen when used; none, no Assist.
  assert.equal(commonAction(actor, "assist"), null);
  // A 2014 world's Help needs no proficiency and names no skill; it keeps the Assist's cost.
  const helped = commonAction(actor, "assist", {legacyRules: true}).system.definition;
  assert.deepEqual([helped.range.type, helped.targeting.notHostile, helped.targeting.notSelf, helped.configuration, helped.costs.allOf[0].capability,
    helped.effects[0].ruleElements[0].data.domains], ["special", true, true, undefined, "action", ["check"]]);
  assert.equal(validateActionDefinition(helped).ok, true);
  const assist = commonAction({...actor, system: {skills: {stealth: {proficiency: 1}, arcana: {proficiency: 0}}}}, "assist").system.definition;
  assert.equal(validateActionDefinition(assist).ok, true);
  assert.deepEqual([assist.configuration[0].options.map(option => option.value), assist.effects[0].endsWhen,
    assist.effects[0].ruleElements[0].data.domains], [["stealth"], "checks", ["check.{{skill}}"]]);
  const shove = commonAction(actor, "shove").system.definition;
  assert.deepEqual([shove.save.ability, shove.effects[0].conditionId, shove.effects[0].saveOutcomePolicy], ["might", "prone", "failure"]);
  const push = commonAction(actor, "push").system.definition;
  assert.deepEqual(["shove", "push", "grapple"].map(id => commonAction(actor, id, {bonusShove: true}).system.definition.costs.allOf[0].capability),
    ["bonus-action", "bonus-action", "action"], "Baldur's Gate 3: Shove is a Bonus Action; Grapple is not");
  assert.deepEqual([push.save.ability, push.push, push.effects], ["might", {distance: 5}, undefined], "or pushed 5 feet on a failed save");
  assert.notEqual(commonAction(actor, "dash").system.definition, commonAction(actor, "dash").system.definition, "never shared");
  assert.deepEqual(["common:dash", "common:fly", "Item.dash", "common:Dash", null].map(commonActionId), ["dash", null, null, null, null]);

  const axe = {type: "action", name: "Axe", system: {definition: {schemaVersion: 1, id: "action:axe", label: "Axe", costs: {allOf: [{capability: "action", amount: 1}]},
    targeting: {type: "single", required: true, count: 1}, range: {type: "reach", distance: {value: 5, unit: "ft"}},
    attack: {type: "melee", statistic: "weapon", defenseKey: "ac"}, damage: [{id: "axe", expression: {type: "dice", number: 1, faces: 12},
      damageType: "slashing", provenance: "weapon-base"}]}}};
  const opportunity = commonAction({items: [axe], flags: {wildpath: {commonPolicies: {opportunity: "always"}}}}, "opportunity",
    {localize: () => "Opportunity Attack"});
  assert.equal(opportunity.name, "Opportunity Attack (Axe)");
  assert.deepEqual([opportunity.system.definition.id, opportunity.system.definition.costs], ["action:axe", {allOf: [{capability: "reaction", amount: 1}]}],
    "the creature's own melee weapon, so its modifiers count, for its Reaction");
  assert.equal(opportunity.flags.wildpath.reactionPolicy, "always", "its setting is the creature's");
  assert.equal(commonAction({items: []}, "opportunity").system.definition.id, "common:unarmed", "without a weapon, an Unarmed Strike");
  // 2024: "one melee attack with a weapon or an Unarmed Strike", so a spell attack is passed over.
  const {statistic: _default, ...unstated} = axe.system.definition.attack;
  const variant = (id, change) => ({...axe, name: id, system: {definition: {...axe.system.definition, id: `action:${id}`, ...change}}});
  const grasp = variant("shocking-grasp", {tags: ["spell"], attack: {...unstated, statistic: "spell"}});
  const summoned = variant("move-and-attack", {tags: ["magical"], attack: {...unstated, statistic: "spell"}});
  const made = actor => commonAction(actor, "opportunity")?.system.definition.id ?? null;
  assert.equal(made({type: "character", items: [grasp, axe]}), "action:axe", "the weapon after it");
  assert.equal(made({items: [variant("club", {attack: unstated})]}), "action:club", "a weapon attack is the default");
  assert.equal(made({type: "npc", items: [grasp]}), "common:unarmed", "a caster with only its spell still has its fists");
  assert.equal(made({type: "npc", items: [summoned]}), null, "a Spiritual Weapon has nothing else to strike with");
  assert.equal(made({type: "npc", items: [summoned, axe]}), "action:axe");
  assert.equal(made({type: "character", items: [summoned]}), "common:unarmed");
});

test("2024 Improvised Weapon: 1d4 of a chosen type, no Proficiency Bonus; thrown 20/60 by Agility, no Ranged weapon", () => {
  const actor = {uuid: "Actor.hero", type: "character", system: {details: {level: 5},
    abilities: {might: {value: 18}, agility: {value: 14}}}};
  const [swung, thrown] = ["improvised", "improvisedthrown"].map(id => commonAction(actor, id).system.definition);
  const bonus = ({attack}) => resolveActorAttackStatistic(actor, attack).totalModifier;
  assert.deepEqual([bonus(swung), bonus(thrown), bonus(commonAction(actor, "unarmed").system.definition)], [4, 2, 7]);
  assert.deepEqual([thrown.range.normal.value, thrown.range.long.value], [20, 60]);
  assert.equal(attackTags(actor, thrown).tags.includes("ranged-weapon"), false);
  const typed = choices => resolveActionConfiguration({definition: swung, actorSystem: {resources: {action: {value: 1, max: 1}}, pools: []}, choices}).configuration.effectiveDefinition.damage[0];
  assert.equal(typed({"damage-type": "slashing"}).damageType, "slashing");
});

test("2024 first aid: Stabilize is offered only for another creature that is dying", () => {
  const down = ({health = 0, successes = 0, failures = 2, type = "character", statuses = [], ...rest} = {}) => ({uuid: "Actor.cleric", type,
    statuses: new Set(statuses), system: {resources: {health: {value: health}}, deathSaves: {successes, failures}}, ...rest});
  const offered = (target, actor = {uuid: "Actor.fighter"}) => commonAction(actor, "stabilize", {target});
  const {definition} = offered(down()).system;
  assert.equal(validateActionDefinition(definition).ok, true);
  assert.deepEqual([definition.costs.allOf[0].capability, definition.range.distance.value, definition.check, definition.stabilize],
    ["action", 5, {ability: "wits", skill: "medicine", dc: {value: 10}}, true]);
  assert.equal(offered(null), null, "no target");
  assert.equal(offered(down(), {uuid: "Actor.cleric"}), null, "itself");
  assert.equal(offered(down({health: 4})), null, "still up");
  assert.equal(offered(down({successes: 3, failures: 0})), null, "already stable");
  assert.equal(offered(down({failures: 3})), null, "three failures are death");
  assert.equal(offered(down({statuses: ["dead"]})), null, "dead");
  assert.equal(offered(down({type: "npc"})), null, "a creature that makes no death saves");
  const beast = down({type: "npc", hasPlayerOwner: true});
  beast.system.companion = {controllers: ["Actor.ranger"]};
  assert.ok(offered(beast), "a Player's companion makes them");
});

test("with helpRevives, Help gets a creature at 0 Hit Points up; without it, or for one still up, it is the common Help", async () => {
  const held = (id, type, metadata = {}) => ({id, system: {type}, flags: {wildpath: {conditionEffect: {metadata}}}});
  const effects = [held("prone", "prone"), held("fire", "burning"), held("web", "restrained", {escapeDC: 12, escapeByOthers: true}),
    held("grapple", "grappled", {escapeDC: 14}), held("blessed", "")];
  const down = (value = 0, statuses = []) => ({uuid: "Actor.ally", statuses: new Set(statuses), effects, system: {resources: {health: {value}}},
    deleteEmbeddedDocuments: async () => {}});
  const helper = {uuid: "Actor.helper"};
  const help = (target, helpRevives = true, actor = helper) => commonAction(actor, "help", {target, helpRevives}).system.definition;
  const up = help(down());
  assert.equal(validateActionDefinition(up).ok, true);
  assert.deepEqual([up.costs.allOf[0].capability, up.healing[0].expression.value, up.effects, up.targeting.notHostile], ["action", 1, [], true]);
  const run = (target, healed = target) => endEffectsWhenEscaped({options: {actor: helper, action: {uuid: "common:help"}, targets: [{actorRef: "Actor.ally"}],
    targetActors: {"Actor.ally": healed}}, state: {actionDefinition: help(target)}});
  assert.deepEqual(await run(down(), down(1)), ["prone", "fire", "web"], "a grapple, which no other creature can free it from, holds on");
  assert.deepEqual(await run(down()), [], "one that can't regain Hit Points lies there as it did");
  assert.deepEqual(await run(down(5)), []);
  for ( const common of [help(down(), false), help(down(3)), help(down(0, ["dead"])), help(null), help(down(), true, {uuid: "Actor.ally"})] ) {
    assert.deepEqual([common.healing, common.effects[0].id], [undefined, "helped"]);
  }
  assert.equal(commonActionRules({get: (_scope, key) => key === "helpRevives"}).helpRevives, true);
  const {weaponActions, ...others} = commonActionRules(null);
  assert.deepEqual([weaponActions, Object.values(others).filter(Boolean)], ["off", []], "all off by default");
});

test("with Extra Attack, the Unarmed Strike's cost on the bar includes its pool", () => {
  const fighter = {items: [], flags: {}, getExtraAttacks: () => ["extra-attack"], system: {pools: [{id: "extra-attack", value: 1, max: 1}]}};
  assert.deepEqual(commonAction(fighter, "unarmed").activationCost.anyOf?.map(option => option.map(cost => cost.capability)),
    [["extra-attack"], ["action"]]);
  assert.equal(commonAction({items: [], flags: {}}, "unarmed").activationCost.anyOf, undefined);
});

test("the action bar lists the common actions last, in their own group", () => {
  const actor = {name: "Hero", items: [], effects: [], system: {resources: {action: {value: 1, max: 1}, bonus: {value: 1, max: 1},
    reaction: {value: 1, max: 1}, movement: {value: 30, max: 30}}, pools: []}};
  const common = COMMON_ACTION_IDS.map(id => commonAction(actor, id, {localize: key => key.split(".").pop()})).filter(Boolean);
  assert.equal(common.some(action => action.uuid === "common:escape"), false, "nothing to escape, no Escape");
  const groups = actionBarContext({actor, common}).groups;
  assert.equal(groups.at(-1).id, "common");
  assert.deepEqual(groups.at(-1).actions.map(action => [action.label, action.enabled]).slice(0, 3),
    [["Dash", true], ["Disengage", true], ["Dodge", true]]);
  const opportunity = groups.at(-1).actions.at(-1);
  assert.deepEqual([opportunity.label, opportunity.policy?.id], ["OpportunityAttack", "matters"], "a reaction, with its setting");

  actor.system.resources.action.value = 0;
  const spent = actionBarContext({actor, common}).groups.at(-1).actions;
  assert.deepEqual(spent.slice(0, 2).map(action => action.enabled), [false, false], "a spent Action greys them out");
  assert.equal(spent.at(-1).enabled, true, "the Reaction is still there");
});

test("Escape: only while grappled or restrained with an escape DC, its better of Athletics and Acrobatics against it", () => {
  const held = (type, escapeDC, disabled=false) => ({disabled, system: {type}, flags: {wildpath: {conditionEffect: {metadata: {escapeDC}}}}});
  const creature = effects => ({uuid: "Actor.hero", items: [], effects, system: {abilities: {might: {value: 10}, agility: {value: 16}},
    skills: {}, details: {level: 1}}});
  assert.equal(commonAction(creature([]), "escape"), null);
  assert.equal(commonAction(creature([held("grappled", 13, true), {system: {type: "prone"}}]), "escape"), null, "disabled, or nothing escapable");
  assert.equal(commonAction(creature([{system: {type: "grappled"}}]), "escape"), null, "a Grappled with no escape DC (Grapple's own is kept)");
  // Any condition with an escape DC is a hold (ESC P1), not only a Grappled or a Restrained.
  assert.equal(commonAction(creature([held("prone", 15)]), "escape").system.definition.check.escapes, "prone");
  for ( const dc of [null, "", false, "15"] ) assert.equal(commonAction(creature([held("prone", dc)]), "escape"), null, `escapeDC ${JSON.stringify(dc)} is no DC 0 hold`);

  const escape = commonAction(creature([held("restrained", 12), held("grappled", 13), held("grappled", 15)]), "escape").system.definition;
  assert.equal(validateActionDefinition(escape).ok, true);
  assert.deepEqual([escape.check, escape.effects[0].conditionId, escape.effects[0].levels, escape.effects[0].checkOutcomePolicy],
    [{skill: "acrobatics", dc: {value: 15}, escapes: "grappled"}, "grappled", -1, "success"], "Agility 16 beats Might 10; the hardest grapple first");
  const strong = creature([held("restrained", 14)]);
  strong.system.abilities.might.value = 18;
  assert.deepEqual(commonAction(strong, "escape").system.definition.check, {skill: "athletics", dc: {value: 14}, escapes: "restrained"});
  assert.equal(commonAction(strong, "escape").system.definition.effects[0].conditionId, "restrained");
  // A floor that reaches the DC can't fail (Indomitable Might's Athletics: Might 14 against DC 13), whatever Acrobatics adds.
  const mighty = {...creature([held("grappled", 13)]), getRollOutcomes: domains => (domains.includes("check.might")
    ? [{outcome: "minimum-score"}] : [])};
  mighty.system.abilities.might.value = 14;
  assert.equal(commonAction(mighty, "escape").system.definition.check.skill, "athletics");

  const grappler = {uuid: "Actor.ogre", items: [], system: {abilities: {might: {value: 19}}, details: {level: 5}}};
  assert.deepEqual(commonAction(grappler, "grapple").system.definition.effects[0].metadata, {escapeDC: 8 + 4 + 3,
    endsWhen: [{when: "incapacitated", of: "source"}, {when: "sourceFar", feet: 5}]},
    "the grappler's escape DC: 8 + Might modifier + Proficiency Bonus; it ends with its grappler Incapacitated, or beyond its reach");
  const legacy = commonAction(grappler, "grapple", {legacyRules: true}).system.definition;
  assert.deepEqual([legacy.save, legacy.check.contest.skills, legacy.effects[0].metadata.escapeContest, validateActionDefinition(legacy).ok],
    [undefined, ["athletics", "acrobatics"], true, true], "2014: a contest, and so is the escape from it");
  const longArmed = {...grappler, getStatistic: ([domain]) => ({totalModifier: (domain === "reach") ? 5 : 0})};
  assert.equal(commonAction(longArmed, "grapple").system.definition.effects[0].metadata.endsWhen[1].feet, 10, "a longer reach holds farther");
});

test("Escape from two holds: the player picks one, the highest DC preselected, and a success ends that hold alone (Q19 (a), Q93 (a))", () => {
  const held = (id, type, escapeDC, sourceRef) => ({id, system: {type}, flags: {wildpath: {conditionEffect: {sourceRef, metadata: {escapeDC}}}}});
  const creature = effects => ({uuid: "Actor.hero", items: [], effects, system: {abilities: {might: {value: 10}, agility: {value: 16}},
    skills: {}, details: {level: 1}}});
  const single = commonAction(creature([held("grip", "grappled", 12, "uuid:Actor.ogre")]), "escape").system.definition;
  assert.deepEqual([single.configuration, single.effects[0].metadata], [undefined, {effectId: "grip"}], "one hold: no choice, named");
  // Two grapples: only the highest DC's is escaped, with no choice (Q19 (a)).
  const twoGrips = commonAction(creature([held("weak", "grappled", 12, "uuid:Actor.goblin"), held("strong", "grappled", 18, "uuid:Actor.ogre")]),
    "escape").system.definition;
  assert.deepEqual([twoGrips.configuration, twoGrips.check.dc.value, twoGrips.effects.map(effect => effect.metadata.effectId)],
    [undefined, 18, ["strong"]], "one condition's holds: the highest DC's alone");

  // A Grappled at DC 12 and a Web's Restrained at DC 15: the Web's first, though Grappled sorted first before.
  const escape = commonAction(creature([held("grip", "grappled", 12, "uuid:Actor.ogre"), held("web", "restrained", 15, "uuid:Actor.mage")]),
    "escape").system.definition;
  assert.equal(validateActionDefinition(escape).ok, true);
  const [choice] = escape.configuration;
  assert.deepEqual([choice.required, choice.defaultValue, choice.options.map(option => [option.labelData.dc, option.label])],
    [true, "escaped-1", [[15, "WILDPATH.COMMON.EscapeHoldOption"], [12, "WILDPATH.COMMON.EscapeHoldOption"]]]);
  assert.deepEqual(escape.check, {skill: "acrobatics", dc: {value: 15}, escapes: "restrained"}, "the hardest's check before the choice");
  const chosen = value => resolveActionConfiguration({definition: escape,
    actorSystem: {resources: {action: {value: 1, max: 1}}, pools: []}, choices: {hold: value}}).configuration.effectiveDefinition;
  const grip = chosen("escaped-2");
  assert.deepEqual([grip.check, grip.effects.map(effect => [effect.conditionId, effect.levels, effect.metadata.effectId])],
    [{skill: "acrobatics", dc: {value: 12}, escapes: "grappled"}, [["grappled", -1, "grip"]]], "the grapple's DC, ending the grapple only");
  assert.deepEqual(chosen("escaped-1").effects.map(effect => effect.metadata.effectId), ["web"]);

  // Smother's Restrained lasts "until the grapple ends": no hold of its own, so nothing to pick between.
  const smothered = {...held("wrap", "restrained", 13, "uuid:Actor.rug")};
  smothered.flags.wildpath.conditionEffect.metadata.endsWhen = [{when: "statusEnds", status: "grappled"}];
  const smother = commonAction(creature([held("grip", "grappled", 13, "uuid:Actor.rug"), smothered]), "escape").system.definition;
  assert.deepEqual([smother.configuration, smother.effects.map(effect => effect.metadata.effectId)], [undefined, ["grip"]]);
});

test("Escape from a hold that names its skills (Web: Athletics only) rolls only those; one that ends its spell names the rest", async () => {
  const held = (id, type, metadata, sourceRef="uuid:Actor.ranger") => ({id, system: {type},
    flags: {wildpath: {conditionEffect: {sourceRef, metadata}}}});
  const creature = effects => ({uuid: "Actor.hero", items: [], effects, system: {abilities: {might: {value: 10}, agility: {value: 18}},
    skills: {}, details: {level: 1}}});
  const webbed = commonAction(creature([held("web", "restrained", {escapeDC: 13, escapeSkills: ["athletics"]})]), "escape").system.definition;
  assert.deepEqual(webbed.check, {skill: "athletics", dc: {value: 13}, escapes: "restrained"}, "Athletics, though Acrobatics is better");
  assert.equal(commonAction(creature([held("web", "restrained", {escapeDC: "save"})]), "escape"), null,
    "a DC its save never resolved is no escape");

  const vines = {actionDefinitionId: "action:ensnaring-strike"};
  const effects = [held("vines", "restrained", {...vines, escapeDC: 14, escapeSkills: ["athletics"], escapeEndsAll: true}),
    held("thorns", "ensnaring-strike-turn-damage", vines), held("other-cast", "ensnaring-strike-turn-damage", vines, "uuid:Actor.druid"),
    held("blessed", "blessed", {actionDefinitionId: "action:bless"})];
  const ensnared = commonAction(creature(effects), "escape").system.definition;
  assert.deepEqual(ensnared.check.endsEffects, ["thorns"], "only what the same Action from the same caster gave it");
  assert.equal(validateActionDefinition(ensnared).ok, true);

  const removed = [];
  const actor = {effects, deleteEmbeddedDocuments: async (type, ids) => removed.push(type, ...ids)};
  const state = success => ({actionDefinition: ensnared, results: {checkResolution: {success}}});
  assert.deepEqual(await endEffectsWhenEscaped({options: {actor}, state: state(false)}), [], "a failed check ends nothing");
  assert.deepEqual(await endEffectsWhenEscaped({options: {actor}, state: state(true)}), ["thorns"]);
  assert.deepEqual(removed, ["ActiveEffect", "thorns"]);

  // Freed by another (Free): the held creature, the Action's target, loses them, not the creature that freed it.
  const helper = {uuid: "Actor.helper", effects: [], deleteEmbeddedDocuments: async () => assert.fail("not the helper's")};
  removed.length = 0;
  assert.deepEqual(await endEffectsWhenEscaped({options: {actor: helper, targets: [{actorRef: "Actor.held"}],
    targetActors: {"Actor.held": actor}}, state: state(true)}), ["thorns"]);
  assert.deepEqual(removed, ["ActiveEffect", "thorns"]);
});

test("Free: a creature within reach frees another from a hold that allows it, with that hold's check and DC", () => {
  const held = (id, type, metadata) => ({id, system: {type}, flags: {wildpath: {conditionEffect: {sourceRef: "uuid:Actor.ranger", metadata}}}});
  const creature = (uuid, effects=[]) => ({uuid, items: [], effects, system: {abilities: {might: {value: 10}, agility: {value: 18}},
    skills: {}, details: {level: 1}}});
  const netted = creature("Actor.held", [held("net", "restrained", {escapeDC: 10, escapeSkills: ["athletics"], escapeByOthers: true})]);
  const helper = creature("Actor.helper");
  const free = commonAction(helper, "free", {target: netted});
  const definition = free.system.definition;
  assert.equal(validateActionDefinition(definition).ok, true);
  assert.deepEqual(definition.check, {skill: "athletics", dc: {value: 10}, escapes: "restrained"}, "the hold's skill, though Acrobatics is better");
  assert.deepEqual([definition.effects[0].conditionId, definition.effects[0].levels, definition.effects[0].checkOutcomePolicy],
    ["restrained", -1, "success"]);
  assert.deepEqual([definition.range, definition.targeting], [{type: "reach", distance: {value: 5, unit: "ft"}},
    {type: "single", required: true, count: 1}]);
  assert.equal(commonAction(helper, "escape"), null, "the helper itself is not held");
  // The helper rolls; a success takes the Restrained off its target, the held creature (reach needs a grid: left out here).
  const {range: _range, ...unranged} = definition;
  const plan = planStagedActionResolution({id: "resolution:free", actorSystem: {resources: {action: {value: 1, max: 1}}, pools: []},
    action: {...free, system: {definition: unranged}}, source: {actorId: "helper"},
    targets: [{id: "held", actorId: "held", actorRef: "Actor.held", tokenId: "token-held"}]});
  const request = plan.state.pendingRequests[0];
  assert.equal(request.payload.rollRequest.type, "skill-check");
  const done = rollReply(plan.state, 12);
  const removal = done.state.mutationPlans.find(entry => entry.type === "conditionEffect");
  assert.deepEqual([removal?.target?.id, removal?.conditionId, removal?.delta ?? removal?.levels], ["held", "restrained", -1]);

  assert.equal(commonAction(helper, "free"), null, "no target");
  assert.equal(commonAction(netted, "free", {target: netted}), null, "itself: that is Escape");
  assert.equal(commonAction(helper, "free", {target: creature("Actor.held", [held("grab", "grappled", {escapeDC: 13})])}), null,
    "a hold only its creature may escape (a Grapple)");
  assert.equal(commonAction(helper, "free", {target: creature("Actor.held", [held("vines", "restrained", {escapeDC: "save",
    escapeByOthers: true})])}), null, "a DC its save never resolved");

  const vines = {actionDefinitionId: "action:ensnaring-strike"};
  const ensnared = creature("Actor.held", [held("vines", "restrained", {...vines, escapeDC: 14, escapeSkills: ["athletics"],
    escapeEndsAll: true, escapeByOthers: true}), held("thorns", "ensnaring-strike-turn-damage", vines)]);
  assert.deepEqual(commonAction(helper, "free", {target: ensnared}).system.definition.check.endsEffects, ["thorns"],
    "the held creature's effects from that Action");
});

// ESC P1: a custom effect (no status of its own, `type: "effect"`) or any condition with an escape DC is a hold.
const customHold = (id, name, metadata, sourceRef="uuid:Actor.trapper") => ({id, name, flags: {wildpath: {conditionEffect: {sourceRef,
  conditionId: id, definition: {custom: true}, metadata}}}});
const conditionHold = (id, type, metadata, sourceRef="uuid:Actor.trapper") => ({id, system: {type},
  flags: {wildpath: {conditionEffect: {sourceRef, metadata}}}});
const holder = (uuid, effects=[], rules=[]) => ({uuid, items: [], effects, system: {abilities: {might: {value: 10}, agility: {value: 16}},
  skills: {}, details: {level: 1}}, forbiddingRule: definition => forbiddingRule([{ruleElements: rules}], definition)});
const lockout = tag => ({schemaVersion: 1, id: "lockout", type: "Forbid", data: {actions: {tagsAny: [tag]}}});

test("Escape from a custom hold names it in check.endsEffects with no removal row and escapes nothing; a Blinded hold keeps its row", async () => {
  const net = customHold("net", "Net", {escapeDC: 12, escapeSkills: ["athletics"], actionDefinitionId: "action:net"});
  const escape = commonAction(holder("Actor.hero", [net]), "escape").system.definition;
  assert.equal(validateActionDefinition(escape).ok, true);
  assert.deepEqual([escape.check, escape.effects, escape.configuration, escape.tags],
    [{skill: "athletics", dc: {value: 12}, escapes: null, endsEffects: ["net"]}, [], undefined, ["escape:action:net"]]);
  // With its group (escapeEndsAll), its own id first.
  const sticky = customHold("glue", "Glue", {escapeDC: 14, escapeEndsAll: true, actionDefinitionId: "action:glue"});
  const slowed = customHold("slowed", "Slowed", {actionDefinitionId: "action:glue"});
  assert.deepEqual(commonAction(holder("Actor.hero", [sticky, slowed]), "escape").system.definition.check.endsEffects, ["glue", "slowed"]);

  const cloak = conditionHold("cloak", "blinded", {escapeDC: 13, actionDefinitionId: "action:cloaker"});
  const blinded = commonAction(holder("Actor.hero", [cloak]), "escape").system.definition;
  assert.deepEqual([blinded.check.escapes, blinded.effects.map(effect => [effect.conditionId, effect.levels, effect.metadata.effectId])],
    ["blinded", [["blinded", -1, "cloak"]]]);

  // The pipeline resolves a check with no effect rows; a success ends the hold through endEffectsWhenEscaped.
  const plan = planStagedActionResolution({id: "resolution:escape", actorSystem: {resources: {action: {value: 1, max: 1}}, pools: []},
    action: {id: "common-escape", type: "action", name: "Escape", system: {definition: escape}}, source: {actorId: "hero"}, targets: []});
  const request = plan.state.pendingRequests[0];
  assert.equal(request.payload.rollRequest.type, "skill-check");
  const done = rollReply(plan.state, 15);
  assert.equal(done.state.results.checkResolution.success, true);
  const removed = [];
  const actor = {effects: [net], deleteEmbeddedDocuments: async (type, ids) => removed.push(type, ...ids)};
  assert.deepEqual(await endEffectsWhenEscaped({options: {actor}, state: done.state}), ["net"]);
  assert.deepEqual(removed, ["ActiveEffect", "net"]);
});

test("two custom holds are two kinds, both offered; with a Restrained, choosing the custom one drops the Restrained's row", () => {
  const chosen = (definition, value) => resolveActionConfiguration({definition, actorSystem: {resources: {action: {value: 1, max: 1}}, pools: []},
    choices: {hold: value}}).configuration.effectiveDefinition;
  const net = customHold("net", "Net", {escapeDC: 12, actionDefinitionId: "action:net"});
  const glue = customHold("glue", "Glue", {escapeDC: 15, actionDefinitionId: "action:glue"});
  const both = commonAction(holder("Actor.hero", [net, glue]), "escape").system.definition;
  assert.equal(validateActionDefinition(both).ok, true);
  assert.deepEqual([both.effects, both.tags, both.configuration[0].options.map(option => [option.value, option.labelData])],
    [[], ["escape:action:glue", "escape:action:net"], [["escaped-1", {condition: "Glue", dc: 15}], ["escaped-2", {condition: "Net", dc: 12}]]],
    "each its own hold, named by the effect, the higher DC first");
  assert.deepEqual(chosen(both, "escaped-2").check, {skill: "acrobatics", dc: {value: 12}, escapes: null, endsEffects: ["net"]});

  const web = conditionHold("web", "restrained", {escapeDC: 13, actionDefinitionId: "action:web"});
  const mixed = commonAction(holder("Actor.hero", [net, web]), "escape").system.definition;
  assert.equal(validateActionDefinition(mixed).ok, true);
  const webbed = chosen(mixed, "escaped-1");
  assert.deepEqual([webbed.check.escapes, webbed.effects.map(effect => effect.metadata.effectId)], ["restrained", ["web"]]);
  const netted = chosen(mixed, "escaped-2");
  assert.deepEqual([netted.check, netted.effects], [{skill: "acrobatics", dc: {value: 12}, escapes: null, endsEffects: ["net"]}, []],
    "the Restrained's removal row dropped; the Net ended by its id");
});

test("Free frees another from a custom hold, ending it on the held creature", async () => {
  const net = customHold("net", "Net", {escapeDC: 10, escapeByOthers: true, actionDefinitionId: "action:net"});
  const netted = holder("Actor.held", [net]);
  const free = commonAction(holder("Actor.helper"), "free", {target: netted}).system.definition;
  assert.equal(validateActionDefinition(free).ok, true);
  assert.deepEqual([free.check.escapes, free.check.endsEffects, free.effects], [null, ["net"], []]);
  const removed = [];
  netted.deleteEmbeddedDocuments = async (type, ids) => removed.push(type, ...ids);
  assert.deepEqual(await endEffectsWhenEscaped({options: {actor: holder("Actor.helper"), targets: [{actorRef: "Actor.held"}],
    targetActors: {"Actor.held": netted}}, state: {actionDefinition: free, results: {checkResolution: {success: true}}}}), ["net"]);
  assert.deepEqual(removed, ["ActiveEffect", "net"]);
});

test("a Forbid on escape:<the hold's Action id> bars its bearer from that hold alone, as Escape and as Free", () => {
  const net = customHold("net", "Net", {escapeDC: 12, escapeByOthers: true, actionDefinitionId: "action:net"});
  const web = conditionHold("web", "restrained", {escapeDC: 13, escapeByOthers: true, actionDefinitionId: "action:web"});
  const locked = holder("Actor.hero", [net, web], [lockout("escape:action:net")]);
  const escape = commonAction(locked, "escape").system.definition;
  assert.deepEqual([escape.configuration, escape.check.escapes, escape.tags], [undefined, "restrained", ["escape:action:web"]],
    "the Net left out, the Web still offered");
  assert.equal(commonAction(holder("Actor.hero", [net], [lockout("escape:action:net")]), "escape"), null, "nothing else held");
  assert.equal(commonAction(holder("Actor.hero", [net, web]), "escape").system.definition.configuration[0].options.length, 2,
    "without the lockout, both");
  // Free: the helper's own lockout bars it; the held creature's does not bar another helper.
  const held = holder("Actor.held", [net], [lockout("escape:action:net")]);
  assert.equal(commonAction(holder("Actor.helper", [], [lockout("escape:action:net")]), "free", {target: holder("Actor.held", [net])}), null);
  assert.deepEqual(commonAction(holder("Actor.helper"), "free", {target: held}).system.definition.check.endsEffects, ["net"]);
  // A Forbid barring the Action itself leaves every hold: the bar shows Escape as forbidden, not gone.
  const silenced = commonAction(holder("Actor.hero", [net], [lockout("check")]), "escape");
  assert.deepEqual(silenced.system.definition.check.endsEffects, ["net"]);
});

// ESC P2: what an attempt adds (`metadata.escapeAdds`): a puller's acid on Free, a failed try's lockout on its attempter.
const acid = {id: "puller", expression: {type: "dice", number: 3, faces: 6}, damageType: "acid"};
const lockoutRow = actionId => ({id: "lockout", type: "effect", name: "Locked Out", appliesTo: "source", checkOutcomePolicy: "failure",
  duration: {value: 24, units: "hours"}, ruleElements: [lockout(`escape:${actionId}`)]});

test("escapeAdds: one hold's Free carries its sourceDamage and rows, Escape only its own; an invalid row refuses the Action", () => {
  const engulfed = conditionHold("engulf", "restrained", {escapeDC: 12, escapeByOthers: true, actionDefinitionId: "action:engulf",
    escapeAdds: {free: {sourceDamage: [acid]}, escape: {effects: [lockoutRow("action:engulf")]}}});
  const free = commonAction(holder("Actor.helper"), "free", {target: holder("Actor.held", [engulfed])}).system.definition;
  assert.equal(validateActionDefinition(free).ok, true);
  assert.deepEqual([free.sourceDamage, free.effects.map(effect => effect.id)], [[acid], ["escaped"]], "the puller's damage, no lockout");
  const escape = commonAction(holder("Actor.held", [engulfed]), "escape").system.definition;
  assert.equal(validateActionDefinition(escape).ok, true);
  assert.deepEqual([escape.sourceDamage, escape.effects.map(effect => effect.id)], [undefined, ["escaped", "lockout"]],
    "Escape: its own lockout, no puller's damage");
  const plain = commonAction(holder("Actor.held", [conditionHold("web", "restrained", {escapeDC: 12})]), "escape").system.definition;
  assert.deepEqual([plain.sourceDamage, plain.effects.length], [undefined, 1], "no escapeAdds: unchanged");
  const bad = conditionHold("bad", "restrained", {escapeDC: 12, escapeAdds: {escape: {effects: [{id: "x", type: "condition", conditionId: ""}]}}});
  assert.equal(validateActionDefinition(commonAction(holder("Actor.held", [bad]), "escape").system.definition).ok, false,
    "the whole built Escape is validated, so a bad row refuses it");
});

test("escapeAdds with several holds: the chosen hold's rows are kept and its damage added (keep-effect, add-source-damage)", () => {
  const chosen = (definition, value) => resolveActionConfiguration({definition, actorSystem: {resources: {action: {value: 1, max: 1}}, pools: []},
    choices: {hold: value}}).configuration.effectiveDefinition;
  const cube = conditionHold("engulf", "restrained", {escapeDC: 12, escapeByOthers: true, actionDefinitionId: "action:engulf",
    escapeAdds: {free: {sourceDamage: [acid], effects: [lockoutRow("action:engulf")]}}});
  const net = customHold("net", "Net", {escapeDC: 10, escapeByOthers: true, actionDefinitionId: "action:net",
    escapeAdds: {free: {effects: [lockoutRow("action:net")]}}});
  const free = commonAction(holder("Actor.helper"), "free", {target: holder("Actor.held", [cube, net])}).system.definition;
  assert.equal(validateActionDefinition(free).ok, true);
  assert.deepEqual([free.sourceDamage, free.effects.map(effect => effect.id), free.configuration[0].effects[0]],
    [undefined, ["escaped-1", "escaped-1:lockout", "escaped-2:lockout"], {type: "keep-effect",
      effectIds: ["escaped-1", "escaped-2", "escaped-1:lockout", "escaped-2:lockout"],
      keep: {"escaped-1": ["escaped-1", "escaped-1:lockout"], "escaped-2": ["escaped-2", "escaped-2:lockout"]}}],
    "each hold's rows under its own option's id");
  const pulled = chosen(free, "escaped-1");
  assert.deepEqual([pulled.effects.map(effect => effect.id), pulled.sourceDamage.map(entry => entry.id)],
    [["escaped-1", "escaped-1:lockout"], ["puller"]], "the cube: its removal, its lockout and the puller's acid");
  const netted = chosen(free, "escaped-2");
  assert.deepEqual([netted.effects.map(effect => effect.id), netted.sourceDamage ?? []], [["escaped-2:lockout"], []], "the Net: no acid");
});

test("an escapeAdds lockout (appliesTo source, checkOutcomePolicy failure) lands on the attempter only when its check fails", () => {
  const bands = customHold("bands", "Iron Bands", {escapeDC: 20, actionDefinitionId: "action:iron-bands",
    escapeAdds: {escape: {effects: [lockoutRow("action:iron-bands")]}}});
  const escape = commonAction(holder("Actor.hero", [bands]), "escape");
  const attempt = total => {
    const plan = planStagedActionResolution({id: "resolution:escape", actorSystem: {resources: {action: {value: 1, max: 1}}, pools: []},
      action: escape, source: {actorId: "hero", tokenId: "token-hero"}, targets: []});
    return rollReply(plan.state, total).state.mutationPlans.filter(entry => entry.type === "conditionEffect");
  };
  assert.deepEqual(attempt(5).map(entry => [entry.target, entry.definition?.name]), [["token:token-hero", "Locked Out"]],
    "a failure locks out the one who tried");
  assert.deepEqual(attempt(25), [], "a success adds no lockout");
});

test("a hold escaped against its save's DC (escapeDC \"save\") keeps the DC that save resolved to", () => {
  const entangle = {schemaVersion: 1, id: "action:entangle", label: "Entangle", costs: {allOf: []},
    targeting: {type: "single", required: true, count: 1}, save: {ability: "might", dc: {value: 15}},
    effects: [{id: "effect-1", type: "condition", conditionId: "restrained", saveOutcomePolicy: "failure",
      metadata: {escapeDC: "save", escapeSkills: ["athletics"]}}]};
  assert.equal(validateActionDefinition(entangle).ok, true);
  const plan = planStagedActionResolution({id: "resolution:entangle", actorSystem: {resources: {action: {value: 1, max: 1}}, pools: []},
    action: {id: entangle.id, type: "action", name: entangle.label, system: {definition: entangle}}, source: {actorId: "actor-source"},
    targets: [{id: "orc", actorId: "actor-orc", tokenId: "token-orc", disposition: "enemy"}]});
  const done = rollReply(plan.state, 3);
  const condition = done.state.mutationPlans.find(entry => entry.type === "conditionEffect");
  assert.equal(condition?.metadata?.escapeDC, 15);
  assert.deepEqual(condition?.metadata?.escapeSkills, ["athletics"]);
});

test("a hold's escape DC worked out from its user (escapeDC {valueExpression}) is a number once it lands, its Action without a save", () => {
  const freeze = {schemaVersion: 1, id: "action:freeze", label: "Freeze", costs: {allOf: []}, targeting: {type: "single", required: true, count: 1},
    effects: [{id: "effect-1", type: "condition", conditionId: "restrained", metadata: {escapeDC: {valueExpression: {type: "add",
      terms: [{type: "constant", value: 8}, {type: "context", path: "actorSystem.resources.action.max"}]}}}}]};
  assert.equal(validateActionDefinition(freeze).ok, true);
  assert.equal(validateActionDefinition({...freeze, effects: [{...freeze.effects[0], metadata: {escapeDC: {value: 12}}}]}).ok, false);
  const {state} = planStagedActionResolution({id: "resolution:freeze", actorSystem: {resources: {action: {value: 1, max: 1}}, pools: []},
    action: {id: freeze.id, type: "action", name: freeze.label, system: {definition: freeze}}, source: {actorId: "actor-source"},
    targets: [{id: "orc", actorId: "actor-orc", tokenId: "token-orc", disposition: "enemy"}]});
  assert.equal(state.mutationPlans.find(entry => entry.type === "conditionEffect")?.metadata?.escapeDC, 9);
});

test("an affliction's own save takes the ability and DC it leaves out from its Action's as it lands", () => {
  const infect = fight => {
    const definition = {schemaVersion: 1, id: "action:infect", label: "Infect", costs: {allOf: []}, targeting: {type: "single", required: true, count: 1},
      save: {ability: "might", dc: {value: 15}}, effects: [{type: "effect", name: "Test Pox", ruleElements: [], saveOutcomePolicy: "failure", metadata: {affliction: {fight}}}]};
    const plan = planStagedActionResolution({id: "resolution:infect", actorSystem: {resources: {action: {value: 1, max: 1}}, pools: []},
      action: {id: definition.id, type: "action", name: definition.label, system: {definition}}, source: {actorId: "actor-source"},
      targets: [{id: "orc", actorId: "actor-orc", tokenId: "token-orc", disposition: "enemy"}]});
    return rollReply(plan.state, 3).state.mutationPlans.find(entry => entry.type === "conditionEffect")?.metadata?.affliction.fight;
  };
  assert.deepEqual(infect({successes: 3}), {successes: 3, ability: "might", dc: 15});
  assert.deepEqual(infect({ability: "fortitude", dc: 11, successes: 3}), {ability: "fortitude", dc: 11, successes: 3});
});

test("2024 Hide's Invisible keeps its Stealth total as the DC to find it (foundDC \"check\"); a failed Hide gives nothing", () => {
  const {requires: _place, ...hide} = commonAction({uuid: "Actor.rogue"}, "hide").system.definition;
  // It ends once its creature attacks or casts a spell with a Verbal component (endEffectsWhenAttacked, endEffectsOnActing).
  assert.deepEqual(hide.effects[0].metadata, {foundDC: "check",
    endsWhen: ["attacks", {when: "acts", actions: {tagsAll: ["cast", "component:verbal"]}}]});
  assert.deepEqual(commonAction({uuid: "Actor.rogue"}, "search").system.definition.metadata.test.finds, ["perception"]);
  const sure = planStagedActionResolution({id: "resolution:hide-sure", actorSystem: {resources: {action: {value: 1, max: 1}}, pools: []}, check: {outcome: "automatic-success"},
    action: {id: hide.id, type: "action", name: hide.label, system: {definition: hide}}, source: {actorId: "actor-rogue"},
    targets: [{id: "rogue", actorId: "actor-rogue", tokenId: "token-rogue", disposition: "ally"}]});
  assert.equal(sure.state.mutationPlans.find(entry => entry.type === "conditionEffect")?.metadata?.foundDC, 15, "a Hide that succeeds unrolled is found against its DC");
  const hidden = natural => {
    const plan = planStagedActionResolution({id: `resolution:hide-${natural}`, actorSystem: {resources: {action: {value: 1, max: 1}}, pools: []},
      action: {id: hide.id, type: "action", name: hide.label, system: {definition: hide}}, source: {actorId: "actor-rogue"},
      targets: [{id: "rogue", actorId: "actor-rogue", tokenId: "token-rogue", disposition: "ally"}]});
    const done = rollReply(plan.state, natural);
    return done.state.mutationPlans.find(entry => entry.type === "conditionEffect") ?? null;
  };
  assert.deepEqual([hidden(18)?.conditionId ?? hidden(18)?.plan?.conditionId, hidden(18)?.metadata?.foundDC], ["invisible", 18]);
  assert.deepEqual(hidden(18)?.metadata?.resolutionIds, ["resolution:hide-18"], "so the Hide that gave it never ends it");
  assert.equal(hidden(4), null, "below DC 15");
});

test("what a common action applies names its creature as the source, so a Grapple's Grappled knows its grappler", () => {
  const captain = {uuid: "Scene.s.Token.cap.Actor.bandit", id: "bandit", items: [], system: {abilities: {might: {value: 14}}, details: {level: 1}}};
  const grapple = commonAction(captain, "grapple").system.definition;
  const plan = planConditionEffect({conditionId: "grappled", actor: {effects: []}, source: grapple.source});
  assert.equal(plan.plan?.sourceRef ?? plan.sourceRef, "uuid:Scene.s.Token.cap.Actor.bandit");
  const held = {effects: [{statuses: ["grappled"], flags: {wildpath: {conditionEffect: {sourceRef: "uuid:Scene.s.Token.cap.Actor.bandit"}}}}]};
  assert.deepEqual(conditionsFrom(held, captain, {scenes: []}), {grappled: true}, "attacks on its grappler have no disadvantage");
  assert.equal(commonAction({uuid: ""}, "grapple").system.definition.source, undefined, "no creature, no source (converted content)");
});

test("grappled by two creatures, it holds a Grappled from each, so attacking either grappler has no Disadvantage (Q19, Q93 (c))", async () => {
  const grappler = id => ({uuid: `Actor.${id}`, id, items: [], system: {abilities: {might: {value: 14}}, details: {level: 1}}});
  const [captain, ogre, archer] = ["captain", "ogre", "archer"].map(grappler);
  const held = {effects: [], async createEmbeddedDocuments(_name, documents) {
    const made = documents.map((data, index) => ({...structuredClone(data), id: `grip-${this.effects.length + index + 1}`}));
    this.effects.push(...made);
    return made;
  }};
  for ( const creature of [captain, ogre] ) {
    const grapple = commonAction(creature, "grapple").system.definition;
    const {mutationPlan} = planConditionEffect({conditionId: "grappled", source: grapple.source,
      metadata: {...grapple.effects[0].metadata, actionDefinitionId: grapple.id}});
    assert.equal((await commitConditionEffectMutationPlan(held, mutationPlan)).ok, true);
  }
  assert.equal(held.effects.length, 2, "the ogre's grapple does not take over the captain's");
  assert.deepEqual([conditionsFrom(held, captain, {scenes: []}), conditionsFrom(held, ogre, {scenes: []}), conditionsFrom(held, archer, {scenes: []})],
    [{grappled: true}, {grappled: true}, {}]);
  const attacks = WILDPATH.CONDITIONS.grappled.ruleElements.find(rule => rule.type === "RollMode").predicate;
  assert.deepEqual([captain, ogre, archer].map(target => evaluatePredicate(attacks, {attack: {fromTarget: conditionsFrom(held, target, {scenes: []})}}).ok),
    [false, false, true], "Disadvantage only against a creature that is not one of its grapplers");
});

test("Help: an ally's next attack on an enemy beside you has Advantage, and that attack ends it", async () => {
  const help = commonAction({}, "help").system.definition;
  assert.equal(validateActionDefinition(help).ok, true);
  assert.deepEqual([help.range.distance.value, help.effects[0].endsWhen, help.effects[0].ruleElements[0].data,
    help.effects[0].ruleElements[0].predicate], [5, "attackedByAllyOfSource", {domains: ["attacked"], mode: "advantage"},
    {equals: {path: "attack.helpedByAlly", value: true}}]);
  assert.equal(validateActionDefinition({...help, effects: [{...help.effects[0], endsWhen: "moved"}]}).ok, false);

  const deleted = [];
  const effect = (id, endsWhen) => ({id, flags: {wildpath: {conditionEffect: {definition: endsWhen ? {endsWhen} : {}}}}});
  const enemy = {effects: [effect("distracted", "attacked"), effect("blessed")], deleteEmbeddedDocuments: async (type, ids) => deleted.push(...ids)};
  const scene = {tokens: {get: id => (id === "enemy" ? {actor: enemy} : null)}};
  const state = {source: {tokenRef: "Scene.s.Token.hero"}, results: {attackResolution: {results: [{ok: true, hit: false, target: {tokenId: "enemy"}}]}}};
  await endEffectsWhenAttacked({state}, {fromUuid: async () => ({parent: scene})});
  assert.deepEqual(deleted, ["distracted"], "after the attack, hit or miss; other effects stay");
  assert.deepEqual(await endEffectsWhenAttacked({state: {results: {}}}, {fromUuid: async () => null}), [], "no attack, nothing ends");
  // Its attacker's `hits` effects (an injury poison's coat) end on a hit, not on a miss.
  const coated = [];
  const attacker = {effects: [effect("coat", "hits")], deleteEmbeddedDocuments: async (type, ids) => coated.push(...ids)};
  const at = {parent: scene, actor: attacker};
  await endEffectsWhenAttacked({state}, {fromUuid: async () => at});
  assert.deepEqual(coated, [], "a miss keeps the coat");
  const hit = {...state, results: {attackResolution: {results: [{ok: true, hit: true, target: {tokenId: "enemy"}}]}}};
  await endEffectsWhenAttacked({state: hit}, {fromUuid: async () => at});
  assert.deepEqual(coated, ["coat"], "a hit delivers it");
  // Help's Distracted: its helper's ally's attack ends it; the helper's own does not.
  const helpScene = {tokens: []};
  const token = (id, disposition, actor={}) => ({id, disposition, parent: helpScene, actor: {uuid: `Actor.${id}`, effects: [], ...actor}});
  const distracted = {id: "help", statuses: new Set(["distracted"]),
    flags: {wildpath: {conditionEffect: {sourceRef: "Actor.helper", definition: {endsWhen: "attackedByAllyOfSource"}}}}};
  const removed = [];
  const helper = token("helper", 1);
  const ally = token("ally", 1);
  const foe = token("foe", -1, {effects: [distracted], deleteEmbeddedDocuments: async (type, ids) => removed.push(...ids)});
  helpScene.tokens.push(helper, ally, foe);
  helpScene.tokens.get = id => helpScene.tokens.find(entry => entry.id === id);
  assert.deepEqual([helpedByAlly(ally, foe.actor), helpedByAlly(helper, foe.actor)], [true, false], "Advantage for the ally, not the helper");
  const attackBy = async attacker => endEffectsWhenAttacked({state: {source: {tokenRef: attacker.id}, results: {attackResolution: {results: [{ok: true,
    hit: true, target: {tokenId: "foe"}}]}}}}, {fromUuid: async ref => helpScene.tokens.find(entry => entry.id === ref)});
  await attackBy(helper);
  assert.deepEqual(removed, [], "the helper's own attack leaves it");
  await attackBy(ally);
  assert.deepEqual(removed, ["help"], "its ally's attack uses it up");
});

test("Grapple and Shove: the target saves with Might or Agility, whichever it is likelier to pass", () => {
  const grapple = commonAction({items: [], system: {}}, "grapple").system.definition;
  assert.deepEqual(grapple.save.abilities, ["might", "agility"]);
  const creature = ({modes={}, failing=[], bonus={}}) => ({
    getRollModes: domains => (modes[domains[1]?.split(".")[1]] ? [{mode: modes[domains[1].split(".")[1]]}] : []),
    getRollOutcomes: domains => (failing.includes(domains[1]?.split(".")[1]) ? [{outcome: "automatic-failure"}] : []),
    getStatistic: () => ({totalModifier: 0}), system: {abilities: {might: {value: 10 + 2 * (bonus.might ?? 0)}, agility: {value: 10 + 2 * (bonus.agility ?? 0)}}}});
  const pick = target => bestSaveAbility({definition: {save: {...grapple.save, dc: {value: 13}}}, targetActor: target, saverToken: null});
  assert.equal(pick(creature({modes: {might: "advantage"}})), "might", "Raging: Advantage on Strength saves");
  assert.equal(pick(creature({modes: {agility: "advantage"}})), "agility", "Dodging: Advantage on Dexterity saves");
  assert.equal(pick(creature({failing: ["might"]})), "agility", "Stunned's automatic failure rules Might out");
});

test("Assist's Advantage is used up by the ally's next check with that skill, not another", async () => {
  const removed = [];
  const assisted = {id: "assisted", flags: {wildpath: {conditionEffect: {definition: {endsWhen: "checks"}}}},
    system: {ruleElements: [{type: "RollMode", data: {domains: ["check.stealth"], mode: "advantage"}}]}};
  const ally = {effects: [assisted], deleteEmbeddedDocuments: async (type, ids) => removed.push(...ids)};
  assert.deepEqual(await endEffectsWhenChecked(ally, {ability: "intellect", skill: "arcana"}), []);
  assert.deepEqual(await endEffectsWhenChecked(ally, {ability: "agility", skill: "stealth"}), ["assisted"]);
  assert.deepEqual(removed, ["assisted"]);
});

test("an effect the attacker's reaction applied during an attack is not spent by it; the target's own answer is (Parry)", async () => {
  const deleted = [];
  const effect = (id, sourceRef, resolutionIds=[]) => ({id, flags: {wildpath: {conditionEffect: {sourceRef,
    definition: {endsWhen: "attacked"}, metadata: {resolutionIds}}}}});
  const enemy = {uuid: "Actor.enemy", effects: [effect("older", "uuid:Actor.monk"),
    effect("stunned-success", "uuid:Actor.monk", ["resolution:2", "resolution:attack"]),
    effect("parry", "uuid:Actor.enemy", ["resolution:3", "resolution:attack"])],
    deleteEmbeddedDocuments: async (type, ids) => {
      deleted.push(...ids);
      enemy.effects = enemy.effects.filter(entry => !ids.includes(entry.id));
    }};
  const monk = {uuid: "Actor.monk", effects: []};
  const scene = {tokens: {get: id => (id === "enemy" ? {actor: enemy} : null)}};
  const state = {id: "resolution:attack", source: {tokenRef: "Scene.s.Token.monk"},
    results: {attackResolution: {results: [{ok: true, hit: true, target: {tokenId: "enemy"}}]}}};
  await endEffectsWhenAttacked({state}, {fromUuid: async () => ({parent: scene, actor: monk})});
  assert.deepEqual(deleted, ["older", "parry"], "the monk's own new effect stays; the target's Parry against this attack ends");
  await endEffectsWhenAttacked({state: {...state, id: "resolution:next"}}, {fromUuid: async () => ({parent: scene, actor: monk})});
  assert.deepEqual(deleted, ["older", "parry", "stunned-success"], "the next attack spends it");
});

test("Slip: a hold with escapeMove is left by spending its feet of movement, no check, its group ended and its slip rows applied", async () => {
  const prone = {id: "exit-prone", type: "condition", conditionId: "prone"};
  const swallow = {actionDefinitionId: "action:swallow"};
  const inside = conditionHold("inside", "coverTotal", {...swallow, escapeMove: {feet: 15, sourceDead: true}, escapeEndsAll: true,
    escapeAdds: {slip: {effects: [prone]}}}, "uuid:Actor.worm");
  const blind = conditionHold("blind", "blinded", swallow, "uuid:Actor.worm");
  const acid = customHold("acid", "Acid", swallow, "uuid:Actor.worm");
  const worm = {uuid: "Actor.worm", effects: []};
  const previous = globalThis.fromUuidSync;
  globalThis.fromUuidSync = uuid => ((uuid === "Actor.worm") ? worm : null);
  try {
    assert.equal(commonAction(holder("Actor.hero", [inside, blind, acid]), "slip"), null, "its swallower alive: no Slip");
    worm.effects = [{system: {type: "dead"}, disabled: true}];
    assert.equal(commonAction(holder("Actor.hero", [inside, blind, acid]), "slip"), null, "a disabled dead status is not death");
    worm.effects = [{system: {type: "dead"}}];
    const slip = commonAction(holder("Actor.hero", [inside, blind, acid]), "slip", {localize: key => key.split(".").pop()});
    const definition = slip.system.definition;
    assert.equal(validateActionDefinition(definition).ok, true);
    assert.deepEqual([slip.uuid, slip.name, definition.costs, definition.check, definition.metadata.endsEffects, definition.effects],
      ["common:slip", "Slip", {allOf: [{capability: "movement", amount: 15}]}, undefined, ["inside", "blind", "acid"], [prone]],
      "15 feet of movement, no check, the whole swallow ended, Prone on the way out");
    globalThis.fromUuidSync = () => null;
    assert.ok(commonAction(holder("Actor.hero", [inside]), "slip"), "a giver that is gone counts as dead");
  } finally {
    globalThis.fromUuidSync = previous;
  }
  // Without sourceDead it is always offered; the cheapest hold first; none, or a bad feet, no Slip.
  const glue = customHold("glue", "Glue", {escapeMove: {feet: 10}});
  const tar = customHold("tar", "Tar", {escapeMove: {feet: 5}});
  const cheap = commonAction(holder("Actor.hero", [glue, tar]), "slip").system.definition;
  assert.deepEqual([cheap.costs.allOf[0].amount, cheap.metadata.endsEffects, cheap.effects], [5, ["tar"], []]);
  for ( const feet of [0, -5, "5", null] ) {
    assert.equal(commonAction(holder("Actor.hero", [customHold("x", "X", {escapeMove: {feet}})]), "slip"), null, `feet ${JSON.stringify(feet)}`);
  }
  assert.equal(commonAction(holder("Actor.hero", [conditionHold("grip", "grappled", {escapeDC: 12})]), "slip"), null, "an Escape hold is no Slip");

  // The runtime ends what the authority-built Slip names once it completes; anything else without a successful check ends nothing.
  const removed = [];
  const actor = {effects: [glue, tar], deleteEmbeddedDocuments: async (type, ids) => removed.push(type, ...ids)};
  const state = {actionDefinition: cheap, results: {}};
  assert.deepEqual(await endEffectsWhenEscaped({options: {actor, action: {uuid: "Item.authored"}}, state}), [], "not the common Slip");
  assert.deepEqual(await endEffectsWhenEscaped({options: {actor, action: {uuid: "common:slip"}}, state}), ["tar"]);
  assert.deepEqual(removed, ["ActiveEffect", "tar"]);
});

test("Stand: a Prone creature pays half its Speed and every source's Prone ends; not at Speed 0, nor from a locked Prone", async () => {
  const fallen = (walkingSpeed, ...effects) => ({...holder("Actor.hero", effects), system: {walkingSpeed, speeds: {walk: 60}}});
  const [shoved, tripped] = [conditionHold("shoved", "prone", {}, "uuid:Actor.orc"), conditionHold("tripped", "prone", {}, "uuid:Actor.wolf")];
  const stand = commonAction(fallen(30, shoved, tripped), "stand");
  const {definition} = stand.system;
  assert.equal(validateActionDefinition(definition).ok, true);
  assert.deepEqual([stand.uuid, definition.costs, definition.metadata.endsEffects],
    ["common:stand", {allOf: [{capability: "movement", amount: 15}]}, ["shoved", "tripped"]], "half its Speed, not of what a Dash makes it");
  assert.equal(commonAction(fallen(25, shoved), "stand").system.definition.costs.allOf[0].amount, 12, "rounded down");
  assert.equal(commonAction(fallen(30), "stand"), null, "not Prone");
  const capped = (speed, standing) => ({...fallen(speed, shoved), system: {...fallen(speed, shoved).system, resourceCaps: {standing}}});
  assert.equal(commonAction(capped(30, 5), "stand").system.definition.costs.allOf[0].amount, 5, "its rules cap what it costs");
  assert.equal(commonAction(capped(10, 20), "stand").system.definition.costs.allOf[0].amount, 5, "never raise it");
  assert.deepEqual(commonAction(capped(30, 0), "stand").system.definition.costs, {allOf: []}, "or make it free");
  assert.equal(commonAction(capped(0, 0), "stand"), null, "but not at Speed 0");
  assert.equal(commonAction(fallen(30, {...shoved, disabled: true}), "stand"), null);
  assert.equal(commonAction(fallen(0, shoved), "stand"), null, "Speed 0");
  assert.equal(commonAction(fallen(30, shoved, conditionHold("laughing", "prone", {locked: true})), "stand"), null, "it can't end that Prone itself");

  // Paid as movement: 15 of 30 feet left, refused with 10.
  const planned = value => planStagedActionResolution({id: "resolution:stand", action: stand, source: {actorId: "hero"},
    actorSystem: {resources: {movement: {value, max: 30, spent: 30 - value}}, pools: []}});
  assert.equal(planned(30).state.status, "ready-to-commit", JSON.stringify(planned(30).state.errors));
  assert.deepEqual(planned(30).state.mutationPlans.find(entry => entry.type === "resourcePayment").plan.updates, {"system.resources.movement.spent": 15});
  assert.deepEqual([planned(10).state.status, planned(10).state.errors[0].code], ["failed", "PAYMENT_UNAVAILABLE"], "not enough movement");

  const actor = {effects: [shoved, tripped, conditionHold("grip", "grappled")], deleteEmbeddedDocuments: async () => {}};
  assert.deepEqual(await endEffectsWhenEscaped({options: {actor, action: {uuid: "common:stand"}}, state: {actionDefinition: definition, results: {}}}),
    ["shoved", "tripped"]);
});

test("Extinguish: an Action puts out every source's Burning and leaves its creature Prone; so does a move ending underwater", async () => {
  const fires = [conditionHold("oil", "burning", {}, "uuid:Actor.orc"), conditionHold("touch", "burning", {}, "uuid:Actor.elemental")];
  assert.equal(commonAction(holder("Actor.hero", [conditionHold("grip", "grappled")]), "extinguish"), null, "not on fire");
  const extinguish = commonAction(holder("Actor.hero", fires), "extinguish");
  const {definition} = extinguish.system;
  assert.equal(validateActionDefinition(definition).ok, true);
  assert.deepEqual([definition.costs.allOf[0].capability, definition.effects[0].conditionId, definition.metadata.endsEffects],
    ["action", "prone", ["oil", "touch"]]);
  const actor = {effects: [...fires, conditionHold("grip", "grappled")], deleteEmbeddedDocuments: async () => {}};
  assert.deepEqual(await endEffectsWhenEscaped({options: {actor, action: {uuid: "common:extinguish"}}, state: {actionDefinition: definition, results: {}}}),
    ["oil", "touch"]);
  const {where} = endsOn(fires[0], "place");
  assert.deepEqual([true, undefined].map(underwater => evaluatePredicate(where, {environment: {underwater}}).ok), [true, false]);
  assert.equal(endsOn(conditionHold("grip", "grappled"), "place"), null);
});

test("Stand only on the turn whose movement it spends: the creature's own, or its controller's when it has no turn", () => {
  const {requires} = commonAction({...holder("Actor.hero", [conditionHold("shoved", "prone")]), system: {walkingSpeed: 30}}, "stand").system.definition;
  const [hero, wolf, eye] = [{uuid: "Actor.hero"}, {uuid: "Actor.wolf"}, {uuid: "Actor.eye", system: {companion: {controllers: ["Actor.hero"]}}}];
  const may = (actor, running, {started=true, listed=[hero, wolf]}={}) => evaluatePredicate(requires, requiresContext(actor, {game: {combats: [
    {started: true, combatants: [{actor: {uuid: "Actor.elsewhere"}}], combatant: {actor: {uuid: "Actor.elsewhere"}}},
    {started, combatants: listed.map(actor => ({actor})), combatant: {actor: running}}]}})).ok;
  assert.deepEqual([may(hero, hero), may(hero, wolf)], [true, false]);
  assert.deepEqual([may(eye, hero), may(eye, wolf)], [true, false], "with no turn of its own, its controller's");
  assert.deepEqual([may(eye, hero, {listed: [hero, wolf, eye]}), may(eye, eye, {listed: [hero, wolf, eye]})], [false, true], "with its own, that one");
  assert.deepEqual([may(hero, wolf, {started: false}), may({uuid: "Actor.bystander"}, wolf)], [true, true], "outside an encounter any time");
});

test("escapeMove and escapeAdds.slip are validated on an effect row", () => {
  const action = metadata => ({schemaVersion: 1, id: "action:swallow", label: "Swallow", costs: {allOf: []}, range: {type: "self"},
    targeting: {type: "self"}, effects: [{id: "inside", type: "condition", conditionId: "coverTotal", metadata}]});
  assert.equal(validateActionDefinition(action({escapeMove: {feet: 5, sourceDead: true},
    escapeAdds: {slip: {effects: [{id: "p", type: "condition", conditionId: "prone"}]}}})).ok, true);
  for ( const escapeMove of [5, {feet: 0}, {feet: "5"}, {feet: 5, sourceDead: "yes"}, {feet: 5, other: 1}] ) {
    assert.equal(validateActionDefinition(action({escapeMove})).ok, false, JSON.stringify(escapeMove));
  }
  assert.equal(validateActionDefinition(action({escapeAdds: {slide: {}}})).ok, false, "only escape, free or slip");
  assert.equal(validateActionDefinition(action({slipHolds: {feet: 5, conditions: ["grappled", "restrained"]}})).ok, true);
  for ( const slipHolds of [{feet: 5}, {feet: 0, conditions: ["grappled"]}, {feet: 5, conditions: []}, {feet: 5, conditions: [1]},
    {feet: 5, conditions: ["grappled"], other: 1}] ) {
    assert.equal(validateActionDefinition(action({slipHolds})).ok, false, JSON.stringify(slipHolds));
  }
});

test("Slip by the escaper's own power: slipHolds names the conditions it leaves for its feet of movement", () => {
  const power = {id: "wormlike", name: "Wormlike Movement", flags: {wildpath: {conditionEffect: {sourceRef: "uuid:Actor.hero",
    metadata: {slipHolds: {feet: 5, conditions: ["grappled", "restrained"]}}}}}};
  const grip = conditionHold("grip", "grappled", {escapeDC: 14});
  const web = customHold("web", "Web", {escapeDC: 12});
  assert.equal(commonAction(holder("Actor.hero", [power]), "slip"), null, "held by nothing: no Slip");
  assert.equal(commonAction(holder("Actor.hero", [power, web]), "slip"), null, "a hold of another kind is not slipped");
  assert.equal(commonAction(holder("Actor.hero", [grip, web]), "slip"), null, "without the power an ordinary grapple is no Slip");
  const slip = commonAction(holder("Actor.hero", [power, grip, web]), "slip").system.definition;
  assert.deepEqual([slip.costs.allOf[0].amount, slip.metadata.endsEffects, slip.check], [5, ["grip"], undefined]);
  assert.ok(commonAction(holder("Actor.hero", [power, grip]), "escape"), "Escape is still offered beside it");
  assert.equal(commonAction(holder("Actor.hero", [{...power, disabled: true}, grip]), "slip"), null, "a disabled power gives none");
  // The hold's own escapeMove and the power both apply; the cheaper is paid.
  const tar = conditionHold("tar", "restrained", {escapeMove: {feet: 10}});
  assert.equal(commonAction(holder("Actor.hero", [tar]), "slip").system.definition.costs.allOf[0].amount, 10);
  assert.equal(commonAction(holder("Actor.hero", [power, tar]), "slip").system.definition.costs.allOf[0].amount, 5);
});

/* Ready */

const ARCHER = "Actor.archer";
/** While `running` has the turn, an archer with Extra Attack, Readied unless `statuses` says otherwise, and its Actions by name. */
async function readied(t, {running="Actor.ogre", statuses=["readied"], reaction=1, extra=0, definitions={}}={}) {
  const saved = globalThis.game;
  t.after(() => { globalThis.game = saved; });
  const combatants = [ARCHER, "Actor.ogre"].map(uuid => ({actor: {uuid}}));
  globalThis.game = {combats: [{started: true, combatants, combatant: combatants.find(entry => entry.actor.uuid === running)}]};
  const actor = {uuid: ARCHER, name: "Archer", type: "character", flags: {}, effects: [], statuses: new Set(statuses), getExtraAttacks: () => ["extra-attack"],
    system: {resources: {action: {value: 0, max: 1}, bonus: {value: 1, max: 1}, reaction: {value: reaction, max: 1}, movement: {value: 30, max: 30}},
      pools: [{id: "extra-attack", label: "Extra Attack", value: extra, max: 1}]}};
  const bow = {label: "Longbow", attack: {type: "ranged", statistic: "weapon", defenseKey: "ac"}, costs: {allOf: [{capability: "action", amount: 1}]}};
  actor.items = Object.entries({bow, ...definitions}).map(([id, definition]) => {
    const item = {id, uuid: `${ARCHER}.Item.${id}`, type: "action", name: definition.label ?? id, actor,
      system: {active: true, definition: {schemaVersion: 1, id: `action:${id}`, label: id, targeting: {type: "none"}, ...definition}}};
    item.system.getActionDefinition = options => actionDefinitionFromItem(item, options);
    item.system.getActivationCost = () => actionDefinitionActivationCost(actionDefinitionFromItem(item).definition);
    return item;
  });
  const read = id => actionDefinitionFromItem(actor.items.find(item => item.id === id));
  return {actor, read, bow: actor.items[0]};
}
const capabilities = costs => (costs.anyOf ?? [costs.allOf]).map(way => way.map(cost => cost.capability));

test("Ready: an Action on its own turn, Readied until its next turn starts", async t => {
  const {actor} = await readied(t, {statuses: []});
  const ready = commonAction(actor, "ready", {localize: key => key.split(".").pop()});
  const {definition} = ready.system;
  assert.equal(validateActionDefinition(definition).ok, true, JSON.stringify(validateActionDefinition(definition).errors));
  assert.deepEqual([ready.name, definition.costs, definition.effects[0].name, definition.effects[0].duration],
    ["Ready", {allOf: [{capability: "action", amount: 1}]}, "Readied", {value: 1, units: "rounds", expiry: "sourceTurnStart"}]);
  assert.equal(evaluatePredicate(definition.requires, requiresContext(actor)).ok, false, "not on the ogre's turn");
  game.combats[0].combatant = {actor};
  assert.equal(evaluatePredicate(definition.requires, requiresContext(actor)).ok, true);
});

test("a readied attack on another's turn costs the Reaction and is one attack; its own turn's costs are unchanged", async t => {
  const planned = ({actor, bow}) => planStagedActionResolution({id: "resolution:bow", action: {...bow, system: {...bow.system,
    definition: {...bow.system.definition, attack: undefined, replacesAttack: true}}}, actor, source: {actorId: "archer"}, actorSystem: actor.system}).state;
  const off = await readied(t, {extra: 1});
  const {definition} = off.read("bow");
  assert.deepEqual([capabilities(definition.costs), definition.restores ?? [], definition.tags], [[["reaction"]], [], ["readied"]],
    "Extra Attack's pool, one attack left in it, is neither drawn on nor filled");
  const paid = planned(off);
  assert.equal(paid.status, "ready-to-commit", JSON.stringify(paid.errors));
  assert.deepEqual(Object.keys(paid.mutationPlans.find(entry => entry.type === "resourcePayment").plan.updates), ["system.resources.reaction.value"]);
  const spent = planned(await readied(t, {reaction: 0}));
  assert.deepEqual([spent.status, spent.errors[0].code], ["failed", "PAYMENT_UNAVAILABLE"], "no Reaction left");

  const usual = [["extra-attack"], ["action"]];
  assert.deepEqual(capabilities((await readied(t, {running: ARCHER})).read("bow").definition.costs), usual, "its own turn");
  assert.deepEqual(capabilities((await readied(t, {statuses: []})).read("bow").definition.costs), usual, "not Readied");
  assert.deepEqual(capabilities(commonAction(off.actor, "dash").activationCost), [["reaction"]], "a common Action too");
});

test("Readied changes only what costs the Action: a Multiattack keeps its attacks, a Bonus Action and a reaction their cost", async t => {
  const cost = capability => ({allOf: [{capability, amount: 1}]});
  const {read} = await readied(t, {definitions: {multiattack: {costs: cost("action"), restores: [{resourceId: "attacks", amount: 2}]},
    claw: {costs: {anyOf: [[{capability: "attacks", amount: 1}], [{capability: "action", amount: 1}]]}},
    breath: {costs: cost("action"), replacesAttack: true}, jab: {costs: cost("bonus-action")}, parry: {costs: cost("reaction")}}});
  const costs = Object.fromEntries(["multiattack", "claw", "breath", "jab", "parry"].map(id => {
    const result = read(id);
    assert.equal(result.ok, true, `${id}: ${JSON.stringify(result.errors)}`);
    return [id, [capabilities(result.definition.costs), result.definition.tags.includes("readied")]];
  }));
  assert.deepEqual(costs, {multiattack: [[["reaction"]], true], claw: [[["reaction"]], true], breath: [[["reaction"]], true],
    jab: [[["bonus-action"]], false], parry: [[["reaction"]], false]});
  assert.deepEqual(read("multiattack").definition.restores.map(entry => entry.resourceId), ["attacks"]);
});

test("the bar keeps a readied Action in its group, marks the Reaction it spends, and offers it no reaction setting", async t => {
  const entry = async options => {
    const groups = actionBarContext({actor: (await readied(t, options)).actor}).groups;
    return groups.map(group => [group.id, group.actions.map(({label, enabled, spends, policy, reason}) => ({label, enabled, spends, policy, reason: reason?.key}))]);
  };
  assert.deepEqual(await entry({}), [["action", [{label: "Longbow", enabled: true, spends: "economy.reaction", policy: undefined, reason: undefined}]]]);
  assert.deepEqual(await entry({reaction: 0}), [["action", [{label: "Longbow", enabled: false, spends: "", policy: undefined,
    reason: "WILDPATH.ACTIONBAR.Reason.Spent"}]]]);
});

test("the readied Action ends Readied; Ready itself, another reaction or the Action used free does not", async t => {
  const {actor, read} = await readied(t, {definitions: {shield: {costs: {allOf: [{capability: "reaction", amount: 1}]}}}});
  const {endsWhen} = commonAction(actor, "ready").system.definition.effects[0];
  const ended = async (actionDefinition, resolutionIds=[]) => {
    const holder = {uuid: ARCHER, effects: [{id: "readied", flags: {wildpath: {conditionEffect: {definition: {endsWhen}, metadata: {resolutionIds}}}}}],
      deleteEmbeddedDocuments: async () => {}};
    return endEffectsOnActing({state: {id: "r", source: {tokenRef: "Scene.s.Token.a"}, actionDefinition}, ownUse: true},
      {fromUuid: async () => ({id: "a", actor: holder})});
  };
  const shot = read("bow").definition;
  assert.deepEqual(await ended(shot), ["readied"]);
  assert.deepEqual(await ended(usedDefinition(shot, {})), [], "used by another Action, free");
  assert.deepEqual(await ended(read("shield").definition), []);
  assert.deepEqual(await ended(commonAction(actor, "ready").system.definition, ["r"]), [], "the use that gave it");
});

test("a readied move: on another's turn, for the Reaction, its Speed once, spent by moving", async t => {
  const {actor} = await readied(t);
  const {definition} = commonAction(actor, "readymove").system;
  assert.equal(validateActionDefinition(definition).ok, true, JSON.stringify(validateActionDefinition(definition).errors));
  assert.deepEqual(capabilities(commonAction(actor, "readymove").activationCost), [["reaction"]]);
  const [effect] = definition.effects;
  assert.deepEqual([effect.endsWhen, effect.duration, effect.ruleElements[0].data.domains], ["moves", {value: 1, units: "rounds", expiry: "turnStart"}, ["movement.free"]]);
  assert.equal(evaluateValueExpression(effect.ruleElements[0].data.valueExpression, {actorSystem: actor.system}).value, 30);
  assert.equal(commonAction((await readied(t, {running: ARCHER})).actor, "readymove"), null, "it moves with its Speed on its own turn");
  assert.equal(commonAction((await readied(t, {statuses: []})).actor, "readymove"), null, "not Readied");
});

/** Fireball (3rd level) and Fire Bolt (a cantrip), as their Actions store them. */
const SPELLS = {fireball: {label: "Fireball", tags: ["spell"], costs: {allOf: [{capability: "action", amount: 1}]},
  configuration: [{id: "spell-slot", type: "resource", label: "Spell slot", required: true, cost: {anyOf: [3, 4].map(level => [{capability: `spell-slot.${level}`, amount: 1}])},
    levelByResourceId: {"spell-slot.3": 3, "spell-slot.4": 4}}]},
firebolt: {label: "Fire Bolt", tags: ["spell"], metadata: {spellLevel: 0}, costs: {allOf: [{capability: "action", amount: 1}]}}};

test("Ready a Spell pays the slot and starts Concentration at once; the release is free at that level, for the Reaction", async t => {
  const own = (await readied(t, {running: ARCHER, statuses: [], definitions: SPELLS})).actor;
  own.system.resources.action.value = 1;
  own.system.pools = [{id: "spell-slot.4", value: 1, max: 1}];
  const ready = commonAction(own, "readyspell");
  assert.equal(validateActionDefinition(ready.system.definition).ok, true, JSON.stringify(validateActionDefinition(ready.system.definition).errors));
  const hold = choices => {
    const waiting = planStagedActionResolution({id: "ready", action: ready, actor: own, source: {actorId: "archer"}, actorSystem: own.system,
      targets: [{id: "archer", actorId: "archer", tokenId: "archer", disposition: "ally"}]});
    return resumeStagedActionResolution({state: waiting.state, response: {resolutionId: "ready", requestId: waiting.state.pendingRequests[0].id,
      type: waiting.state.pendingRequests[0].type, value: {choices}}}).state;
  };
  const state = hold({"readied-spell": "fireball", "readied-slot": {resourceId: "spell-slot.4"}});
  assert.equal(state.status, "ready-to-commit", JSON.stringify(state.errors));
  assert.deepEqual(Object.keys(state.mutationPlans.find(entry => entry.type === "resourcePayment").plan.updates).sort(),
    ["system.pools.0.value", "system.resources.action.value"], "the slot and the Action");
  const plan = state.mutationPlans.find(entry => entry.type === "conditionEffect");
  assert.equal(Boolean(plan.concentration), true, "held with Concentration");

  const without = hold({"readied-spell": "fireball", "readied-slot": "payment-1-1"});
  assert.deepEqual([without.status, without.errors[0]?.choiceId], ["failed", "readied-spell"], "not a leveled spell without a slot");
  assert.equal(hold({"readied-spell": "firebolt", "readied-slot": {resourceId: "spell-slot.4"}}).status, "failed", "nor a cantrip with one");
  own.system.pools = [{id: "spell-slot.pact", value: 1, max: 1}];
  own.system.classes = [{level: 7, spellcasting: {progression: "pact"}}];
  assert.deepEqual(hold({"readied-spell": "fireball", "readied-slot": {resourceId: "spell-slot.pact"}}).actionDefinition.effects[0].storedCast,
    {action: "fireball", level: 4}, "a Pact Magic slot, at its level");

  const [row] = state.actionDefinition.effects;
  assert.deepEqual(row.storedCast, {action: "fireball", level: 4});
  const effect = {id: "held", statuses: new Set(["readied"]), flags: {wildpath: {conditionEffect: {definition: row}}}};
  assert.equal(storedCastOf(effect), null, "not the GM's to release");
  const off = await readied(t, {definitions: SPELLS});
  off.actor.effects = [effect];
  const {definition} = off.read("fireball");
  const slot = definition.configuration.find(choice => choice.id === "spell-slot");
  assert.deepEqual([capabilities(definition.costs), slot.cost, slot.metadata.freeCastLevel], [[["reaction"]], {anyOf: [[]]}, 4]);
  // It holds that spell, not the attack it might have readied.
  assert.deepEqual([capabilities(off.read("bow").definition.costs), off.read("bow").definition.tags ?? [], commonAction(off.actor, "readymove")],
    [[["extra-attack"], ["action"]], [], null]);
  const player = {user: {isGM: false}, game: globalThis.game};
  const waits = id => waitsForTurn(off.actor.items.find(item => item.id === id).system.definition, off.actor, player);
  assert.deepEqual([waits("fireball"), waits("firebolt"), waits("bow")], [false, true, true]);
  // Outside an encounter no turn is another's: the spell is let go the same way, and nothing else changes.
  globalThis.game = {combats: []};
  assert.deepEqual([capabilities(off.read("fireball").definition.costs), off.read("fireball").definition.tags, capabilities(off.read("bow").definition.costs)],
    [[["reaction"]], ["spell", "readied"], [["extra-attack"], ["action"]]]);
  // The release ends it.
  assert.deepEqual([row.endsWhen.actions.tagsAll, definition.tags], [["readied", "cost:reaction"], ["spell", "readied"]]);
});

test("Ready a Spell holds a cantrip without a slot, and is offered only with a spell to hold", async t => {
  const {actor} = await readied(t, {running: ARCHER, statuses: [], definitions: SPELLS});
  const {configuration} = actionDefinitionFromItem(commonAction(actor, "readyspell")).definition;
  assert.deepEqual(configuration[0].options.map(option => [option.value, option.effects[0].min, option.effects[0].max]), [["fireball", 3, undefined], ["firebolt", 0, 0]]);
  assert.equal(commonAction((await readied(t, {running: ARCHER, statuses: []})).actor, "readyspell"), null, "no spell");
});

test("each common action has an icon of its own: the bar shows them without a name", () => {
  const source = readFileSync(new URL("../module/helpers/common-actions.mts", import.meta.url), "utf8");
  const icons = Object.fromEntries([...source.matchAll(/^ {2}(\w+): \{name: "WILDPATH\.COMMON\.\w+", img: "([^"]+)"/gmu)].map(([, id, img]) => [id, img]));
  icons.opportunity = source.match(/uuid: "common:opportunity".*img: "([^"]+)"/u)?.[1];
  assert.deepEqual(Object.keys(icons).sort(), [...COMMON_ACTION_IDS].sort());
  assert.equal(new Set(Object.values(icons)).size, COMMON_ACTION_IDS.length);
});

test("finding the Opportunity Attack works out only the attacks up to the weapon used (asked of every creature at every step)", () => {
  const read = [];
  const item = (name, definition) => ({type: "action", name, system: {definition: {schemaVersion: 1, id: `action:${name}`, label: name, costs: {allOf: []}, ...definition}},
    get actor() { read.push(name); return null; }});
  const melee = {attack: {type: "melee"}, targeting: {type: "single"}};
  const items = [item("bless", {}), item("bow", {attack: {type: "ranged"}, targeting: {type: "single"}}), item("axe", melee), item("sword", melee)];
  assert.equal(commonAction({items}, "opportunity").system.definition.id, "action:axe");
  assert.deepEqual([...new Set(read)], ["bow", "axe"]);
});
