import {test} from "node:test";
import assert from "node:assert/strict";
import {validateActionDefinition} from "../module/helpers/action-definitions.mjs";
import {ruleIssues} from "../module/helpers/rule-builder.mjs";
import {evaluatePredicate} from "../module/helpers/predicates.mjs";
import {clausesOf, readItemText} from "../scripts/content/item-text.mjs";
import {TRIGGERED_READERS} from "../scripts/content/item-text/triggered.mjs";

// Made-up items and sentences.
const context = ({type="weapon", attunement="", damage=[], pools=["test-charges"], attacks=1, action=null}={}) => ({name: "Test Thing", img: null, type, action, attacks: Array(attacks).fill({}),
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
  assert.deepEqual(lasting.effects.map(({type, repeatSave, saveOutcomePolicy}) => [type, repeatSave, saveOutcomePolicy]), [["condition", "turnEnd", "failure"], ["effect", "turnEnd", "failure"]]);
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
  assert.deepEqual(rules("When you hit a creature with this weapon, its speed is reduced by 10 feet until the end of its next turn."), [["targetTurnEnd", -10]]);
  assert.deepEqual(rules("When you hit a creature with this weapon, the target's speed is halved until the start of your next turn."), [["sourceTurnStart", 0.5]]);
  assert.deepEqual(rules("When you score a critical hit with this weapon, the target can't take reactions until the start of its next turn."), [["targetTurnStart", "reaction"]]);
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

test("only known weapon words name its own weapon, and a spell attack is not its own", () => {
  for ( const weapon of ["it", "this weapon", "this magic weapon", "the greatsword", "this light hammer", "the staff"] ) {
    assert.ok(read(`When you hit a creature with ${weapon}, it takes an extra 1d6 cold damage.`)?.attackRules, weapon);
  }
  for ( const weapon of ["it while raging", "this weapon twice", "this weapon underwater", "the ignited blade", "this", "a spell attack using this staff", "a ranged spell attack using this staff"] ) {
    assert.equal(read(`When you hit a creature with ${weapon}, it takes an extra 1d6 cold damage.`), null, weapon);
  }
  assert.equal(read("When you roll a 20 on an attack roll made with it while bloodied, the target takes an extra 1d6 cold damage."), null);
  assert.equal(read("When you hit a creature with this weapon on your turn, it takes an extra 1d6 cold damage.").trigger.ownTurn, true);
});

test("once a turn is counted once for all of a weapon's attacks", () => {
  const text = "Once per turn when you hit a creature with this weapon, it takes an extra 1d6 cold damage.";
  assert.equal(read(text).attackRules[0].data.once, "turn");
  const {attackRules, trigger, outcome} = read(text, {attacks: 2});
  assert.deepEqual([attackRules, trigger.once, trigger.ownAttack, trigger.policy, outcome.rider.damage.length], [undefined, "turn", true, "always", 1]);
  // A rule only an attack's own damage can read has no such Trigger.
  assert.equal(read("Once per turn when you hit a creature that's missing any of its hit points with this weapon, it takes an extra 1d6 cold damage.", {attacks: 2}), null);
});

test("a moment's Trigger on a by-hand Action asks for its gear, worn and attuned", () => {
  const {trigger: {predicate}} = read("When you roll initiative, you gain 5 temporary hit points.", {type: "equipment", attunement: "required", action: {}});
  const source = {identifier: "test-thing"};
  const holds = system => {
    const action = {id: "action", type: "action", system: {}, flags: {wildpath: {source, grantedBy: "gear"}}};
    return evaluatePredicate(predicate, {owner: action, actor: {items: [{id: "gear", type: "gear", system, flags: {wildpath: {source}}}, action]}}).ok;
  };
  assert.deepEqual([{attunement: "required"}, {attunement: "attuned"}, {attunement: "attuned", active: false}].map(holds), [false, true, false]);
});

test("a sentence that may limit what was read is never a rest", () => {
  const gear = {type: "equipment"}, reduce = "When you take fire damage, you can use your reaction to reduce the damage by 1d8.";
  for ( const more of ["This works only in sunlight.", "You must hold the ring aloft to do so.", "You need to be in sunlight for this benefit.", "This benefit applies in bright light.", "When you do, you can't do so again until the next dawn."] ) {
    assert.equal(read(`${reduce} ${more}`, gear), null, more);
    assert.equal(read(`When you hit a creature with this weapon, it takes an extra 1d6 cold damage. ${more}`), null, more);
    assert.equal(read(`When you roll initiative, you gain 5 temporary hit points. ${more}`, gear), null, more);
  }
  assert.equal(read(`${reduce} When you do, you gain 5 temporary hit points.`, gear).rest, "When you do, you gain 5 temporary hit points.");
});

test("only a hostile creature's hit, when the words say so", () => {
  const {trigger} = read("When a hostile creature within 5 feet of you hits you with a melee attack, it takes 1d6 cold damage.", {type: "equipment"});
  assert.deepEqual(trigger.triggerPredicate.all, [{equals: {path: "toSource.{self}.hostile", value: true}}, {atMost: {path: "toSource.{self}.distance", value: 5}}]);
  assert.deepEqual(trigger.match.tagsAll, ["melee"]);
});

test("damage each turn ends with the condition it comes with", () => {
  const text = "When you hit a creature with this weapon, it must succeed on a DC 14 Constitution saving throw or be poisoned for 1 minute. While poisoned in this way, the target takes 1d4 poison damage at the start of each of its turns.";
  assert.deepEqual(read(text).outcome.effects[1].endsWhen, {when: "statusEnds", status: "poisoned"});
  // One repeated save ends both.
  assert.deepEqual(read(`${text} The target can repeat the saving throw at the end of each of its turns, ending the effect on itself on a success.`).outcome.effects.map(effect => effect.repeatSave), ["turnEnd", "turnEnd"]);
});

test("an Action that gives by hand what is automatic now says so", () => {
  const slow = {schemaVersion: 1, id: "slow", type: "Modifier", data: {domains: ["resources.movement.max", "speed"], modifierType: "untyped", value: -5}};
  const item = (id, definition) => ({_id: id, type: "action", name: `Test Thing (${id})`, img: null, flags: {wildpath: {source: {identifier: "test-thing"}, conversion: {notes: []}}},
    system: {description: "<p>When you hit a creature with this weapon, its speed is reduced by 5 feet until the end of its next turn.</p>", ruleElements: [],
      definition: {schemaVersion: 1, id: `action:${id}`, label: id, costs: {allOf: []}, targeting: {type: "single", required: true, count: 1}, ...definition}}});
  const {items: [attack, twin, other]} = readItemText({_id: "test", name: "Test Thing", type: "weapon", system: {}}, {ok: true, notes: [], items: [item("Attack", {attack: {type: "melee", statistic: "weapon", defenseKey: "ac"}}),
    item("Slow", {effects: [{id: "effect-1", type: "effect", name: "Slow", ruleElements: [slow]}]}), item("Shine", {})]});
  assert.equal(attack.system.ruleElements[0].type, "Trigger");
  assert.deepEqual([twin, other].map(({flags}) => flags.wildpath.conversion.notes.length), [1, 0]);
});
