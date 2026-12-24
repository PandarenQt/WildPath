import {test} from "node:test";
import assert from "node:assert/strict";
import {validateActionDefinition} from "../module/helpers/action-definitions.mjs";
import {ruleIssues} from "../module/helpers/rule-builder.mjs";
import {clausesOf} from "../scripts/content/item-text.mjs";
import {TRIGGERED_READERS} from "../scripts/content/item-text/triggered.mjs";

// Made-up items and sentences.
const context = ({type="weapon", attunement="", damage=[], pools=["test-charges"]}={}) => ({name: "Test Thing", img: null, type, attacks: [{}],
  items: [{system: {definition: {damage}, ruleElements: []}}], pools: new Map(pools.map(id => [id, {recovery: "longRest"}])),
  gear: {system: {attunement}, flags: {wildpath: {source: {identifier: "test-thing"}}}},
  rules: (rules, suffix) => rules.map((rule, index) => ({schemaVersion: 1, id: `test-${suffix}-${index}`, ...rule}))});
/** The first reader's pieces for a one-clause text, its rules and its Action checked. */
function read(text, options={}) {
  const [clause] = clausesOf(`<p>${text}</p>`);
  assert.equal(clause.kind, "triggered", text);
  const own = context(options);
  const pieces = TRIGGERED_READERS.map(reader => reader.read(clause, own)).find(Boolean) ?? null;
  if ( pieces?.attackRules ) assert.deepEqual(ruleIssues(own.rules(pieces.attackRules, "attack")), [], text);
  if ( pieces?.trigger ) {
    const {ownAttack: _own, ...data} = pieces.trigger;
    const action = {schemaVersion: 1, id: "action:test", label: "Test", costs: {allOf: []}, range: {type: "special"}, targeting: {type: "single", required: true, count: 1}, ...pieces.outcome};
    const checked = validateActionDefinition(action);
    assert.equal(checked.ok, true, `${text}: ${JSON.stringify(checked.errors)}`);
    assert.deepEqual(ruleIssues(own.rules([{type: "Trigger", data: {kind: "reaction", ...data, action}}], "trigger")), [], text);
  }
  return pieces;
}

test("sure extra damage is the attack's own, with whom it is on", () => {
  const rule = (text, options) => read(text, options)?.attackRules?.[0];
  assert.deepEqual(rule("When you hit a fiend or undead with this weapon, it takes an extra 1d8 radiant damage.").predicate, {oneOf: {path: "attack.targetType", values: ["fiend", "undead"]}});
  assert.deepEqual(rule("Once per turn when you hit a creature that's missing any of its hit points with this weapon, it takes an extra 1d6 cold damage."),
    {type: "ExtraDamage", predicate: {equals: {path: "attack.targetDamaged", value: true}}, data: {domains: ["damage"], expression: {type: "dice", number: 1, faces: 6}, damageType: "cold", once: "turn"}});
  assert.equal(rule("When you roll a 20 on an attack roll made with this weapon, the target takes an extra 7 cold damage.").data.natural, 20);
  // Converted already: every hit deals it, so words that limit it can't be added.
  const damage = [{expression: {type: "dice", number: 1, faces: 8}, damageType: "radiant"}];
  assert.equal(read("When you hit a creature with this weapon, it takes an extra 1d8 radiant damage.", {damage}), null);
  assert.equal(read("When you hit a fiend with this weapon, it takes an extra 1d8 radiant damage.", {damage}), null);
});

test("what a size, a turn or its user's choice limits is a Trigger with a rider", () => {
  const sized = read("Once on each of your turns when you hit a Large or smaller creature with this weapon, you can expend 1 charge to deal an extra 2d6 cold damage to the target.");
  assert.deepEqual([sized.trigger.once, sized.trigger.ownTurn, sized.trigger.ownAttack, sized.trigger.policy], ["turn", true, true, undefined]);
  assert.deepEqual(sized.trigger.triggerPredicate.oneOf.values, ["tiny", "small", "medium", "large"]);
  assert.equal(sized.outcome.rider.damage[0].damageType, "cold");
  const worn = read("When you hit a creature with a melee weapon attack, you gain 5 temporary hit points.", {type: "equipment", attunement: "required"});
  assert.deepEqual([worn.trigger.match.tagsAll, worn.trigger.policy, worn.trigger.whileFeature, worn.trigger.ownAttack], [["melee", "weapon"], "always", "test-thing", undefined]);
  assert.deepEqual(worn.outcome.rider.healing.map(({appliesTo, healingType}) => [appliesTo, healingType]), [["source", "temporary"]]);
  const drain = read("When you score a critical hit with this weapon, the target takes an extra 1d6 necrotic damage and you regain hit points equal to half the necrotic damage dealt.");
  assert.deepEqual(drain.trigger.match.tagsAll, ["critical"]);
  assert.deepEqual(drain.outcome.rider.healing[0].amount, {damage: ["necrotic"]});
  assert.deepEqual(read("When you roll a 20 on an attack roll made with this weapon, it regains 2 expended charges.").outcome.restores, [{resourceId: "test-charges", amount: 2}]);
});

test("a hit's save: half on a success, a push, a repeated save and damage each turn", () => {
  const half = read("When you hit a creature with this weapon, you can expend 1 charge to force it to make a DC 14 Dexterity saving throw. The creature takes 2d6 fire damage on a failed save, or half as much damage on a successful one.").outcome;
  assert.deepEqual([half.save.dc.value, half.damage[0].saveOutcomePolicy], [14, {success: "half", failure: "full"}]);
  const push = read("When you hit a creature with this weapon, it must succeed on a DC 14 Strength saving throw or take 1d6 cold damage and be pushed 10 feet away from you.").outcome;
  assert.deepEqual([push.push, push.damage[0].saveOutcomePolicy.success], [{distance: 10, on: "failure"}, "none"]);
  const lasting = read("When you hit a creature with this weapon, it must succeed on a DC 14 Constitution saving throw or be poisoned for 1 minute. While poisoned in this way, the target takes 1d4 poison damage at the start of each of its turns. The target can repeat the saving throw at the end of each of its turns, ending the effect on itself on a success.").outcome;
  assert.deepEqual(lasting.effects.map(({type, repeatSave, saveOutcomePolicy}) => [type, repeatSave, saveOutcomePolicy]), [["condition", "turnEnd", "failure"], ["effect", undefined, "failure"]]);
  const {data} = lasting.effects[1].ruleElements[0];
  assert.deepEqual([data.event, data.predicate], ["turn.started", {hasCondition: "poisoned"}]);
});

test("what it causes, and what happens when its user does it, are one sentence", () => {
  const caused = read("When you hit a creature with this weapon, you can expend 1 of its charges to cause that creature to take an extra 1d8 cold damage and make a DC 14 Wisdom saving throw. On a failure, the creature is frightened of you for 1 minute.").outcome;
  assert.deepEqual([caused.rider.damage.length, caused.save.dc.value, caused.effects[0].conditionId], [1, 14, "frightened"]);
  const done = read("When you hit a creature with this weapon, you can expend 1 charge to deal an extra 1d8 cold damage. When you do, the target must succeed on a DC 14 Constitution saving throw or be unable to take reactions until the start of its next turn.").outcome;
  assert.deepEqual([done.rider.damage.length, done.effects[0].ruleElements[0].data.resources], [1, ["reaction"]]);
});

test("a slowed speed and lost reactions are effects for as long as said", () => {
  const rules = text => read(text).outcome.effects.map(({duration, ruleElements: [{data}]}) => [duration.expiry, data.value ?? data.resources[0]]);
  assert.deepEqual(rules("When you hit a creature with this weapon, its speed is reduced by 10 feet until the end of its next turn."), [["turnEnd", -10]]);
  assert.deepEqual(rules("When you hit a creature with this weapon, the target's speed is halved until the start of your next turn."), [["sourceTurnStart", 0.5]]);
  assert.deepEqual(rules("When you score a critical hit with this weapon, the target can't take reactions until the start of its next turn."), [["turnStart", "reaction"]]);
});

test("being hit, a near creature's damage and moments of its own", () => {
  const gear = {type: "equipment"};
  const struck = read("When a creature you can see within 5 feet of you hits you with a melee attack, you can use your reaction to deal 1d6 cold damage to that creature.", gear);
  assert.deepEqual([struck.trigger.event, struck.trigger.match.targetTokenId, struck.trigger.match.tagsAll, struck.trigger.triggerPredicate.all.length], ["attack.hit", "{self}", ["melee"], 2]);
  assert.equal(struck.outcome.damage[0].damageType, "cold");
  const near = read("When an ally that you can see within 10 feet of you takes fire damage, you can use your reaction to reduce that damage by 1d8.", gear);
  assert.equal(near.outcome.rider.protects, "target");
  assert.ok(near.trigger.triggerPredicate.all.some(part => part.equals?.path === "toTarget.{self}.hostile"));
  const rest = read("When you finish a long rest, you gain 10 temporary hit points.", {...gear, attunement: "required"});
  assert.deepEqual([rest.trigger.kind, rest.trigger.event, rest.trigger.predicate.all.length, rest.outcome.targeting.type], ["automation", "rest.completed", 2, "self"]);
  for ( const [text, event] of [["At the start of each of your turns, you regain 1 hit point.", "turn.started"], ["When you roll initiative, you gain 1d6 temporary hit points.", "initiative.rolled"],
    ["Whenever you take cold damage, you gain 3 temporary hit points.", "damage.taken"], ["When you cast a spell of 1st level or higher, you gain 3 temporary hit points.", "action.cast"]] ) assert.equal(read(text, gear)?.trigger.event ?? null, event, text);
});

test("any word a reader can't account for refuses the clause", () => {
  for ( const text of ["When you hit a hostile creature with this weapon, it takes an extra 1d6 cold damage.", "When you hit a creature with this weapon in dim light, it takes an extra 1d6 cold damage.",
    "When you hit a creature, it takes an extra 1d6 cold damage.", "When you hit a creature with this weapon, you can expend 1 or more charges to deal an extra 1d6 cold damage to it.",
    "When you hit a creature with this weapon, it is poisoned.", "When you hit a creature with this weapon, its speed is reduced by 10 feet.",
    "When you hit a creature with this weapon, it takes an extra 1d6 cold damage. Constructs are immune to this damage.",
    "When you hit a creature with this weapon, it takes an extra 1d6 cold damage. This property can't be used again until the next dawn.",
    "When you hit a creature with this weapon, make a DC 12 Wisdom saving throw. On a failed save, you take 1d6 psychic damage.",
    "When you hit a creature with this weapon, it must succeed on a DC 14 Strength or Dexterity saving throw or be knocked prone.",
    "When you hit a creature with this weapon, it must succeed on a DC 14 Wisdom saving throw or be charmed for 1 minute. The effect ends if it takes damage.",
    // What its user takes or becomes is not the other creature's.
    "When you hit a creature with this weapon, you can become invisible until the end of your next turn.", "When you hit a creature with this weapon, you gain 5 temporary hit points and take 1d4 psychic damage.",
    "When you hit a creature with this weapon, it takes an extra 1d6 cold damage. You then take 1d4 cold damage.",
    "When you hit the target with the attack, it takes an extra 1d6 cold damage."] ) assert.equal(read(text), null, text);
  for ( const text of ["When you finish a long rest outdoors, you gain 10 temporary hit points.", "When you finish a long rest, you gain 10 temporary hit points. You lose them if you remove it.",
    "When you take fire damage, you can use your reaction to reduce the damage by 1d8, provided that you have a free hand."] ) assert.equal(read(text, {type: "equipment"}), null, text);
});
