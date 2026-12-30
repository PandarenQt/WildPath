import {test} from "node:test";
import assert from "node:assert/strict";
import {endedBySpells} from "../scripts/content/dnd5e-to-wildpath.mjs";
import {evaluatePredicate} from "../module/helpers/predicates.mjs";
import {evaluateValueExpression} from "../module/helpers/value-expressions.mjs";
import {collectRuleElementContributions} from "../module/helpers/rule-elements.mjs";
import {ruleIssues} from "../module/helpers/rule-builder.mjs";
import {resolveActionConfiguration} from "../module/helpers/action-configuration.mjs";
import {validateActionDefinition} from "../module/helpers/action-definitions.mjs";
import {repeatSaveDefinition, repeatSaveGroups} from "../module/adapters/foundry-v14-automation-dispatcher.mjs";
import {saveContext} from "../module/resolvers/foundry-multiplayer-runtime.mjs";
import {planStagedActionResolution} from "../module/resolvers/action-pipeline-resolver.mjs";
import {answerRoll} from "./fixtures/roll-reply.mjs";
import {packed, srdItem} from "./fixtures/packed.mjs";

// SRD rules that were by hand until 2026-12-30, each read from its converted pack entry.
const holds = (rule, context) => evaluatePredicate(rule.predicate, context).ok;
const byId = (rules, id) => rules.find(rule => rule.id === id);
const bound = name => {
  const {definition} = srdItem(name).system;
  assert.equal(validateActionDefinition(definition).ok, true);
  const {ruleElements} = definition.enchant.effects[0];
  assert.deepEqual(ruleIssues(ruleElements), []);
  return ruleElements;
};

test("Holy Avenger: allies in its Emanation have Advantage on saves against magic, 30 feet from Paladin level 17", () => {
  const aura = byId(bound("holy-avenger-dmg"), "holy-avenger-emanation");
  assert.equal(aura.data.affects, "allies");
  const feet = level => evaluateValueExpression(aura.data.radius, {actorSystem: {classes: {paladin: {level}}}, actor: {items: [{type: "class",
    system: {identifier: "paladin", level}, flags: {wildpath: {source: {identifier: "paladin"}}}}]}}).value;
  assert.deepEqual([feet(5), feet(17)], [10, 30]);
  const [rule] = aura.data.ruleElements;
  assert.deepEqual([["magical"], ["breath-weapon"]].map(tags => holds(rule, {tags})), [true, false]);
});

test("Demon Armor and Berserker Axe: a curse holds them on, with their Disadvantages", () => {
  const armor = bound("demon-armor-dmg");
  assert.deepEqual(byId(armor, "curse-holds").data.tags, ["curse"], "Remove Curse frees it");
  const at = subtype => [holds(byId(armor, "demon-armor-attack"), {attack: {targetSubtype: subtype}}), holds(byId(armor, "demon-armor-save"), {save: {sourceSubtype: subtype}})];
  assert.deepEqual([at("demon"), at("devil")], [[true, true], [false, false]]);

  const axe = bound("berserker-axe-dmg");
  const other = byId(axe, "berserker-other-weapons");
  assert.deepEqual([["category:martial", "weapon:axe"], ["category:martial", "weapon:{{host}}"], ["melee"]].map(tags => holds(other, {tags})), [true, false, false],
    "another weapon; not the axe, nor an Unarmed Strike");
  const hurt = byId(axe, "berserker-damaged").data;
  assert.equal(validateActionDefinition(hurt.action).ok, true);
  assert.deepEqual([hurt.match.targetTokenId, hurt.match.notSourceTokenId, hurt.action.save], ["{self}", "{self}", {ability: "wits", dc: {value: 15}}]);
  const [berserk] = hurt.action.effects;
  const [compel, ends] = berserk.ruleElements;
  assert.deepEqual([compel.data, ends.data.predicate, ends.data.action.ends], [{attack: "nearest", forced: true}, {creatureCount: {within: 60, atMost: 0}}, {statuses: ["berserk"]}]);
  assert.deepEqual(ruleIssues([compel]), []);
});

test("Dragon Scale Mail: Advantage on saves against a Dragon's breath weapon, no other's", () => {
  const rule = byId(srdItem("dragon-scale-mail-1e").system.ruleElements, "dragon-scale-mail-against-breath");
  assert.deepEqual([[["breath-weapon"], "dragon"], [["breath-weapon"], "monstrosity"], [["spell"], "dragon"]]
    .map(([tags, sourceType]) => holds(rule, {tags, save: {sourceType}})), [true, false, false]);
});

test("Hunter's Mark: its caster may count Advantage on a Perception or Survival check to find the marked creature", () => {
  const caster = srdItem("hunter-s-mark-mark-creature").system.definition.effects.find(effect => effect.appliesTo === "source");
  const modes = situations => collectRuleElementContributions({ruleElements: caster.ruleElements, context: {...(situations ? {situations} : {})}}).contributions.rollModes.length;
  assert.deepEqual([modes(null), modes([caster.ruleElements[0].data.onlyWhen])], [0, 1], "only when its roller says so");
  assert.deepEqual(caster.ruleElements[0].data.domains, ["check.perception", "check.survival"]);
});

test("Conjure Animals: its caster has Advantage on Strength saves near the pack, not near another summon", () => {
  const {definition} = srdItem("conjure-animals").system;
  assert.equal(validateActionDefinition(definition).ok, true);
  const [effect] = definition.effects;
  assert.deepEqual([effect.appliesTo, effect.concentration, effect.duration], ["source", true, {value: 10, units: "minutes"}]);
  const [aura] = effect.ruleElements;
  assert.deepEqual(ruleIssues([aura]), []);
  const near = (summonedBySource, type) => evaluatePredicate(aura.data.eligible, {summonedBySource, actor: {system: {details: {type}}}}).ok;
  assert.deepEqual([near(true, "nature-spirit"), near(true, "beast"), near(false, "nature-spirit")], [true, false, false]);
});

test("Protection from Evil and Good: Advantage on a repeated save against the Charmed or Frightened such a creature gave", () => {
  const fiend = {id: "fiend", uuid: "Actor.fiend", documentName: "Actor", system: {details: {type: "fiend"}}};
  const charm = {id: "charm", name: "Charm", statuses: new Set(["charmed"]), flags: {wildpath: {conditionEffect: {sourceRef: "actor:fiend",
    metadata: {repeatSave: {timing: "turnEnd", ability: "wits", dc: 14, tags: ["spell"]}}}}}};
  const knight = {id: "knight", uuid: "Actor.knight", documentName: "Actor", effects: [charm], system: {details: {type: "humanoid"}}};
  const definition = repeatSaveDefinition(repeatSaveGroups([charm], "turn.ended")[0]);
  const game = {actors: [fiend, knight], scenes: []};
  // A repeated save runs as its own creature, so it is its effect's giver it is against.
  const context = (against, actors=game) => saveContext(against, "wits", null, {saver: knight, source: knight, game: actors}).context;
  assert.equal(context(definition).save.sourceType, "fiend");
  assert.equal(context({...definition, save: {...definition.save, giverRef: null}}).save.sourceType, "humanoid");
  const rule = byId(srdItem("protection-from-evil-and-good").system.definition.effects[0].ruleElements, "protected-saves");
  const seen = {...context(definition), tags: ["against:charmed"]};
  assert.equal(holds(rule, seen), true);
  assert.equal(holds(rule, {...seen, tags: ["against:frightened"]}), false, "another effect");
  fiend.system.details.type = "beast";
  assert.equal(holds(rule, {...context(definition), tags: ["against:charmed"]}), false, "another kind of creature");
});

test("Spare the Dying's range doubles at levels 5, 11 and 17", () => {
  const [rule] = srdItem("spare-the-dying").system.ruleElements;
  assert.deepEqual([4, 5, 11, 17].map(level => 15 + evaluateValueExpression(rule.data.valueExpression, {characterLevel: level, actorSystem: {details: {level}}}).value), [15, 30, 60, 120]);
  assert.deepEqual([["spell:spare-the-dying"], ["spell:light"]].map(tags => holds(rule, {tags})), [true, false]);
});

test("a spell its text names ends an effect (`ended-by:`), whatever else that spell is told to end", () => {
  assert.deepEqual(endedBySpells("The effect can also be ended by the @UUID[x]{Greater Restoration} , @UUID[y]{Heal} , or @UUID[z]{Wish} spell."),
    ["greater-restoration", "heal", "wish"]);
  assert.deepEqual(endedBySpells("A Remove Curse, Greater Restoration, or Wish spell ends this spell."), ["remove-curse", "greater-restoration", "wish"]);
  assert.deepEqual(endedBySpells("The effect also ends on any creature targeted by a Lesser Restoration spell."), ["lesser-restoration"]);
  assert.deepEqual(endedBySpells("A spell ends this effect."), []);
  const {definition} = srdItem("greater-restoration").system;
  const chosen = resolveActionConfiguration(definition, {choices: {"effect-choice": "effect-option-2"}}, {}).definition ?? definition;
  assert.ok(chosen.ends.tags.includes("ended-by:greater-restoration"));
  const dust = srdItem("dust-of-sneezing").system.definition;
  assert.ok(dust.effects.every(effect => effect.metadata.tags.includes("ended-by:lesser-restoration")));
  assert.deepEqual(srdItem("lesser-restoration").system.definition.ends, {tags: ["ended-by:lesser-restoration"]});
});

test("Befuddlement: its save is repeated every 30 days", () => {
  const {definition} = srdItem("befuddlement").system;
  assert.equal(validateActionDefinition(definition).ok, true);
  const [effect] = definition.effects;
  const {data} = byId(effect.ruleElements, "befuddlement-repeats");
  assert.deepEqual([data.event, data.every, data.action.ends], ["time.elapsed", {value: 30, units: "days"}, {tags: ["spell:befuddlement"], instead: {repeatSave: true}}]);
  assert.deepEqual(effect.metadata, {tags: ["ended-by:greater-restoration", "ended-by:heal", "ended-by:wish"], repeatSave: {}});
});

test("Helm of Brilliance: a d20's 1 strikes who fails and destroys it, any other number does nothing", () => {
  const {system: {ruleElements}} = srdItem("helm-of-brilliance-dmg");
  const {action} = byId(ruleElements, "explosive-emanation").data;
  const used = natural => {
    let {state} = planStagedActionResolution({id: `resolution:helm-${natural}`, action: {id: "helm", type: "action", name: "Helm", system: {definition: action}},
      actorSystem: {resources: {}, pools: ["diamond", "ruby", "fire-opal", "opal"].map((key, index) => ({id: `helm-of-brilliance-${key}`, value: index + 1, max: 40}))},
      source: {actorId: "wearer"}, targets: [{id: "orc", actorId: "orc", tokenId: "orc-token"}]});
    const asked = [];
    while ( state.pendingRequests?.length ) {
      asked.push(state.pendingRequests[0].payload?.rollKind ?? state.pendingRequests[0].type);
      state = answerRoll(state, {natural: asked.length === 1 ? natural : 2, total: asked.length === 1 ? natural : 2}).state;
    }
    return {asked: asked.length, damage: state.results.damageResolution?.results?.map(result => result.total) ?? [],
      destroyed: (state.results.itemOutcomes ?? []).length, errors: state.errors};
  };
  assert.deepEqual(used(1), {asked: 2, damage: [10], destroyed: 1, errors: []});
  assert.deepEqual(used(2), {asked: 1, damage: [], destroyed: 0, errors: []});
});

test("Torpor halves Speed, and a Mimic's grapple gives Disadvantage to escape it, only as long as the condition lasts", () => {
  const {definition: torpor} = srdItem("torpor").system;
  const mimic = packed("srd-creatures", "mimic").items.filter(item => item.system.definition?.effects?.some(effect => effect.conditionId === "grappled"));
  assert.equal(mimic.length, 2, "Pseudopod and Adhesive");
  for ( const definition of [torpor, ...mimic.map(item => item.system.definition)] ) {
    assert.equal(validateActionDefinition(definition).ok, true);
    const [condition, beside] = definition.effects;
    assert.deepEqual(beside.metadata.endsWhen, [{when: "statusEnds", status: condition.conditionId}]);
    assert.deepEqual([beside.saveOutcomePolicy, beside.maxSize], [condition.saveOutcomePolicy, condition.maxSize]);
    assert.deepEqual(ruleIssues(beside.ruleElements), []);
  }
  assert.deepEqual(torpor.effects[1].ruleElements[0].data, {domains: ["speed.multiplier"], modifierType: "untyped", value: 0.5});
  const [rule] = mimic[0].system.definition.effects[1].ruleElements;
  assert.deepEqual([rule.type, rule.data.mode], ["RollMode", "disadvantage"]);
  assert.deepEqual(["grappled", "restrained", null].map(escapes => holds(rule, {check: {escapes}})), [true, false, false]);
});
